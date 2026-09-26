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
