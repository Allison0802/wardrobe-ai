import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { outfitDecisionApi } from '../scripts/outfit-decision-api.mjs';

function item(id, name) { return { id, image: `/PRIVATE/${id}.png`, metadata: { name, category: 'one_piece', subcategory: 'dress', color: { hue: 'blue', accent_hues: [], saturation: 'moderate', value: 'medium' }, style: { structure: 3, expression: 3, formality: 3 }, physical: { fit: 'regular', material: ['cotton_like'], texture: [], pattern: 'solid', length: 'knee', warmth: 'medium' }, bounding_box: [0, 0, 1000, 1000], ai_description: 'PRIVATE', ai_model: 'PRIVATE' } }; }
const responseFor = request => ({ answers: Object.fromEntries(Object.keys(request.questions).map(key => [key, { type: 'score', score: 3, confidence: .8, probabilities: { 0: 0, 1: 0, 2: 0, 3: 1, 4: 0 } }])) });

test('outfit API rejects conflicts before JEV and joins display images only after scoring', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'wardrobe-outfits-'));
  try {
    const dataDir = path.join(root, 'data'); await mkdir(dataDir);
    const original = Buffer.from(JSON.stringify([item('dress-a', 'Blue dress'), item('dress-b', 'Another dress')]));
    await writeFile(path.join(dataDir, 'library.json'), original);
    const calls = [];
    const plugin = outfitDecisionApi({ env: { WARDROBE_DATA_DIR: 'data' }, jevClient: { async systemOne(request) { calls.push(request); return responseFor(request); } } });
    plugin.configResolved({ root });
    let handler; plugin.configureServer({ middlewares: { use(fn) { handler = fn; } } });
    const call = async payload => {
      const req = Readable.from([Buffer.from(JSON.stringify(payload))]); req.url = '/api/outfits/rank'; req.method = 'POST';
      const res = { statusCode: 200, setHeader() {}, end(value) { this.value = JSON.parse(value); } };
      await handler(req, res, () => { throw new Error('Route missed'); });
      return res;
    };
    const conflict = await call({ situation: 'dinner', requiredItemIds: ['dress-a', 'dress-b'] });
    assert.equal(conflict.statusCode, 422); assert.match(conflict.value.error, /No outfit satisfies/); assert.equal(calls.length, 0);
    const missing = await call({ situation: 'dinner', requiredItemIds: ['missing'] });
    assert.equal(missing.statusCode, 400); assert.match(missing.value.error, /missing/); assert.equal(calls.length, 0);
    const okay = await call({ situation: 'dinner', requiredItemIds: ['dress-a'] });
    assert.equal(okay.statusCode, 200); assert.equal(calls.length, 1); assert.equal(okay.value.candidateCount, 1);
    assert.equal(okay.value.outfits[0].items[0].image, '/PRIVATE/dress-a.png');
    assert.ok(!JSON.stringify(calls[0].state).includes('PRIVATE'));
    assert.deepEqual(await readFile(path.join(dataDir, 'library.json')), original);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('normalized searches share one batch, rejoin display data and reject stale results', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'wardrobe-cache-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const owned = Array.from({ length: 9 }, (_, i) => item('dress-' + i, 'Dress ' + i));
  const save = () => writeFile(path.join(root, 'library.json'), JSON.stringify(owned));
  await save();
  const calls = [];
  const env = { WARDROBE_DATA_DIR: root, TYPESAFE_DEFAULT_MODEL: 'fixture-1' };
  let fail = true, remove = false;
  const plugin = outfitDecisionApi({ env, jevClient: { async systemOne(request) {
    calls.push(request);
    if (fail) throw new Error('temporary outage');
    if (remove) { owned.pop(); await save(); }
    return responseFor(request);
  } } });
  plugin.configResolved({ root });
  let handler;
  plugin.configureServer({ middlewares: { use(fn) { handler = fn; } } });
  const call = async (changes = {}) => {
    const payload = { situation: 'Everyday', ...changes };
    const req = Readable.from([Buffer.from(JSON.stringify(payload))]);
    req.url = '/api/outfits/rank'; req.method = 'POST';
    const res = { setHeader() {}, end(value) { this.value = JSON.parse(value); } };
    await handler(req, res);
    return res;
  };
  assert.equal((await call()).statusCode, 503);
  fail = false;
  const [first, same] = await Promise.all([call(), call({ situation: ' Everyday ', weather: { note: ' ' } })]);
  assert.equal(calls.length, 2);
  assert.equal(first.value.outfits.length, 6);
  assert.deepEqual(first.value, same.value);
  assert.equal(Object.keys(calls[1].questions).length, 18);
  const other = await call({ batch: first.value.nextBatch });
  assert.equal(other.value.outfits.length, 3);
  assert.equal(new Set([...first.value.outfits, ...other.value.outfits].map(o => o.id)).size, 9);
  owned.reverse();
  for (const garment of owned) { garment.metadata.name = 'Renamed'; garment.thumbnail = '/new.png'; }
  await save();
  const updated = await call();
  assert.equal(calls.length, 3);
  assert.ok(updated.value.outfits.every(o => o.items[0].name === 'Renamed' && o.items[0].image === '/new.png'));
  owned[0].metadata.style.expression = 4;
  await save(); await call();
  env.TYPESAFE_DEFAULT_MODEL = 'fixture-2';
  await call();
  assert.equal(calls.length, 5);
  assert.equal(calls.at(-1).model, 'fixture-2');
  remove = true;
  assert.equal((await call({ temperatureF: 60 })).statusCode, 409);
  remove = false;
  const refreshed = await call({ temperatureF: 60 });
  assert.equal(refreshed.statusCode, 200);
  assert.ok(refreshed.value.outfits.every(o => !o.itemIds.includes('dress-0')));
  const formal = await call({ situation: 'Formal', preferredStyle: { formality: 5 } });
  assert.equal(formal.value.candidateCount, 6, 'no closer style matches to recover');
  for (const piece of owned) piece.metadata.style.formality = 5;
  await save();
  assert.equal((await call({ preferredStyle: { formality: 5 } })).value.candidateCount, 6);
  owned[0].metadata.style.structure = 5;
  await save();
  const wider = await call({ preferredStyle: { structure: 5 } });
  assert.equal(wider.value.outfits.length, 8, 'recover a closer style match beyond six');
  assert.equal(wider.value.nextBatch, null);
  owned.splice(0, owned.length, ...Array.from({ length: 16 }, (_, i) => {
    const piece = item('i' + i, 'Piece ' + i);
    if (i >= 8) Object.assign(piece.metadata, { category: 'outerwear', subcategory: 'jacket' });
    return piece;
  }));
  await save();
  const hot = await call({ temperatureF: 90 });
  assert.equal(hot.value.outfits.length, 24, 'recover more unlayered choices in hot weather');
  assert.ok(hot.value.outfits.filter(o => o.items.length === 1).length >= 3);
  assert.equal(Object.keys(calls.at(-1).questions).length, 96);
});
