import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { TypeSafeClient } from '@typesafe-ai/sdk';
import { purchaseEvaluationApi } from '../scripts/purchase-evaluation-api.mjs';
import { wardrobeImportApi } from '../scripts/import-job-api.mjs';
import { cachedAnalyzeGarments } from '../scripts/gemini-garment-analysis.mjs';

const garment = (name, category = 'top', box = [0, 0, 1000, 1000]) => ({
  name, category, subcategory: category === 'bottom' ? 'trousers' : 'shirt',
  color: { hue: 'blue', accent_hues: [], saturation: 'moderate', value: 'medium' },
  style: { structure: 3, expression: 3, formality: 3 },
  physical: { fit: 'regular', material: ['cotton_like'], texture: [], pattern: 'solid', length: 'hip', warmth: 'medium' },
  bounding_box: box, ai_description: 'PRIVATE description',
});
const answersFor = (request) => Object.fromEntries(Object.entries(request.questions).map(([key, question]) => [key,
  question.type === 'noul' ? { type: 'noul', noul: 0.75 } : { type: 'score', score: 2.4, confidence: 0.69, legend: Object.fromEntries(question.criteria.map((label, index) => [index, label])), probabilities: { 0: 0, 1: 0, 2: 0.6, 3: 0.4, 4: 0 } },
]));

async function fixture({ jevClient, items } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'wardrobe-purchase-'));
  const dataDir = path.join(root, 'data');
  await mkdir(dataDir);
  const libraryBytes = Buffer.from(JSON.stringify([
    { id: 'owned-shirt', metadata: garment('PRIVATE shirt'), image: '/PRIVATE-shirt.png', sourceId: 'PRIVATE source' },
    { id: 'owned-bottom', metadata: garment('PRIVATE trousers', 'bottom'), image: '/PRIVATE-bottom.png' },
  ], null, 2));
  await writeFile(path.join(dataDir, 'library.json'), libraryBytes);
  const analysisRequests = [], evaluationRequests = [];
  const plugin = purchaseEvaluationApi({
    env: { WARDROBE_DATA_DIR: 'data', GEMINI_VISION_MODEL: 'test-vision' },
    geminiClient: { models: { async generateContent(request) {
      analysisRequests.push(request);
      return { text: JSON.stringify({ items: items ?? [garment('PRIVATE First', 'top', [0, 0, 500, 500]), garment('PRIVATE Second', 'top', [500, 500, 1000, 1000]), garment('Watch')] }) };
    } } },
    jevClient: jevClient ?? { async systemOne(request) { evaluationRequests.push(request); return { answers: answersFor(request) }; } },
  });
  await plugin.configResolved({ root });
  let handler, imports;
  plugin.configureServer({ middlewares: { use(fn) { handler = fn; } } });
  async function enableImports() {
    const importPlugin = wardrobeImportApi({
      env: { WARDROBE_DATA_DIR: 'data', GEMINI_VISION_MODEL: 'test-vision', GEMINI_API_KEY: 'mock', WARDROBE_ENABLE_GENERATED_IMAGES: 'false' },
      geminiClient: { models: { async generateContent() { throw new Error('Unexpected reanalysis'); } } },
    });
    await importPlugin.configResolved({ root });
    importPlugin.configureServer({ middlewares: { use(fn) { imports = fn; } } });
  }
  async function request(method, url, payload) {
    const req = Readable.from(payload === undefined ? [] : [Buffer.from(JSON.stringify(payload))]);
    req.method = method; req.url = url;
    const headers = {};
    const res = { statusCode: 200, setHeader(key, value) { headers[key.toLowerCase()] = value; }, end(value) { this.value = value; } };
    const route = url.startsWith('/api/import/') ? imports : handler;
    await route(req, res, () => { throw new Error('Unmatched route'); });
    return { status: res.statusCode, headers, value: headers['content-type']?.startsWith('application/json') ? JSON.parse(res.value) : res.value };
  }
  const red = await sharp({ create: { width: 100, height: 50, channels: 3, background: 'red' } }).png().toBuffer();
  const photo = await sharp({ create: { width: 200, height: 100, channels: 3, background: 'blue' } }).composite([{ input: red, left: 0, top: 0 }]).png().toBuffer();
  return { root, dataDir, libraryBytes, analysisRequests, evaluationRequests, request, photo, enableImports,
    upload: () => request('POST', '/api/purchase/candidates', { filename: 'PRIVATE photo.png', imageDataUrl: `data:image/png;base64,${photo.toString('base64')}` }),
    unchangedLibrary: async () => assert.deepEqual(await readFile(path.join(dataDir, 'library.json')), libraryBytes),
    close: () => rm(root, { recursive: true, force: true }),
  };
}

test('multi-candidate purchase import preserves pixels and source, excludes objects, evaluates edits without owning candidates', async () => {
  const f = await fixture();
  try {
    const uploaded = await f.upload();
    assert.equal(uploaded.status, 201);
    const candidates = uploaded.value.candidates;
    assert.equal(candidates.length, 2, 'watch excluded by the existing garment analysis pipeline');
    assert.equal(f.analysisRequests.length, 1);
    assert.equal(f.analysisRequests[0].model, 'test-vision');
    assert.equal(f.analysisRequests[0].contents[0].inlineData.mimeType, 'image/webp');
    const [sourceId] = await readdir(path.join(f.dataDir, 'purchase-sources'));
    assert.deepEqual(await readFile(path.join(f.dataDir, 'purchase-sources', sourceId, 'original.png')), f.photo);
    for (const [index, candidate] of candidates.entries()) {
      const saved = JSON.parse(await readFile(path.join(f.dataDir, 'purchase-candidates', candidate.id, 'candidate.json')));
      assert.equal(saved.sourceId, sourceId);
      assert.equal(saved.filename, 'PRIVATE photo.png');
      const asset = await f.request('GET', candidate.cropAssetUrl);
      assert.equal(asset.headers['content-type'], 'image/webp');
      const dimensions = await sharp(asset.value).metadata();
      assert.deepEqual([dimensions.width, dimensions.height], [100, 50]);
      const pixel = await sharp(asset.value).extract({ left: 50, top: 25, width: 1, height: 1 }).raw().toBuffer();
      assert.ok(index === 0 ? pixel[0] > 240 && pixel[2] < 15 : pixel[2] > 240 && pixel[0] < 15);
    }
    await f.unchangedLibrary();
    const evaluation = { candidateId: candidates[1].id, metadata: { name: 'PRIVATE correction', color: { hue: 'red' }, physical: { fit: 'slim' } }, askingPrice: 50, currency: 'USD' };
    const first = await f.request('POST', '/api/purchase/evaluate', evaluation);
    assert.equal(first.status, 200);
    const saved = JSON.parse(await readFile(path.join(f.dataDir, 'purchase-candidates', candidates[1].id, 'candidate.json')));
    assert.equal(saved.metadata.name, 'PRIVATE correction');
    assert.equal(saved.metadata.color.hue, 'red');
    assert.equal(saved.sourceId, sourceId);
    assert.deepEqual(Object.keys(first.value.dimensions), ['Compatibility', 'Use', 'Distinctiveness', 'Value']);
    assert.equal(first.value.dimensions.Value.score, 3.4);
    assert.equal(first.value.closestItems[0].name, 'PRIVATE shirt', 'display metadata joined only after evaluation');
    assert.equal(first.value.compatibility.confirmedCount, 1);
    assert.equal(f.evaluationRequests[0].state.candidate.color.hue, 'red');
    assert.equal(f.evaluationRequests[0].state.candidate.physical.fit, 'slim');
    assert.ok(!JSON.stringify(f.evaluationRequests).includes('PRIVATE'));
    assert.ok(!JSON.stringify(f.evaluationRequests).includes('bounding_box'));
    assert.ok(!JSON.stringify(f.evaluationRequests).includes('data:image'));
    await f.unchangedLibrary();
    const rerun = await f.request('POST', '/api/purchase/evaluate', { ...evaluation, askingPrice: 100, metadata: { style: { formality: 5 } } });
    assert.equal(rerun.status, 200);
    assert.equal(f.evaluationRequests[1].state.askingPrice, 100);
    assert.equal(f.evaluationRequests[1].state.candidate.style.formality, 5);
    await f.unchangedLibrary();
    assert.deepEqual((await readdir(f.dataDir)).sort(), ['library.json', 'purchase-candidates', 'purchase-sources']);
  } finally { await f.close(); }
});

test('reuses successful analysis and evaluation, refreshing display fields and invalidating decision changes', async () => {
  const f = await fixture();
  try {
    const first = await f.upload();
    await f.upload();
    assert.equal(f.analysisRequests.length, 1);
    const candidateId = first.value.candidates[0].id;
    const input = { candidateId, askingPrice: 25, currency: 'USD' };
    assert.equal((await f.request('POST', '/api/purchase/evaluate', input)).status, 200);
    const library = JSON.parse(f.libraryBytes);
    library[0].metadata.name = 'Renamed shirt';
    library[0].image = '/new.png';
    await writeFile(path.join(f.dataDir, 'library.json'), JSON.stringify(library));
    const again = await f.request('POST', '/api/purchase/evaluate', input);
    assert.equal(again.value.closestItems[0].name, 'Renamed shirt');
    assert.equal(again.value.closestItems[0].image, '/new.png');
    assert.equal(f.evaluationRequests.length, 1);
    await f.request('POST', '/api/purchase/evaluate', { ...input, askingPrice: 26 });
    assert.equal(f.evaluationRequests.length, 2);
    library[0].metadata.color.hue = 'red';
    await writeFile(path.join(f.dataDir, 'library.json'), JSON.stringify(library));
    await f.request('POST', '/api/purchase/evaluate', input);
    assert.equal(f.evaluationRequests.length, 3);
    library.splice(0, 1);
    await writeFile(path.join(f.dataDir, 'library.json'), JSON.stringify(library));
    const afterDelete = await f.request('POST', '/api/purchase/evaluate', input);
    assert.equal(afterDelete.value.closestItems.length, 0);
    assert.equal(f.evaluationRequests.length, 4);
    const changed = await f.request('POST', '/api/purchase/evaluate', { ...input, currency: 'CAD' });
    assert.equal(changed.value.currency, 'CAD');
    assert.equal(f.evaluationRequests.length, 5);
    assert.equal(f.analysisRequests.length, 1);
  } finally { await f.close(); }
});

test('failed evaluations are retryable and stale comparisons are rejected', async () => {
  let calls = 0, during;
  const f = await fixture({ jevClient: { async systemOne(request) {
    calls++;
    if (calls === 1) throw new Error('offline');
    if (during) await during();
    return { answers: answersFor(request) };
  } } });
  try {
    const candidateId = (await f.upload()).value.candidates[0].id;
    const input = { candidateId, askingPrice: 25, currency: 'USD' };
    assert.equal((await f.request('POST', '/api/purchase/evaluate', input)).status, 503);
    during = async () => { await writeFile(path.join(f.dataDir, 'library.json'), '[]'); during = undefined; };
    assert.equal((await f.request('POST', '/api/purchase/evaluate', input)).status, 409);
    assert.equal((await f.request('POST', '/api/purchase/evaluate', input)).status, 200);
    assert.equal(calls, 3);
  } finally { await f.close(); }
});

test('analysis failures retry and image, model, and data directory changes invalidate reuse', async () => {
  let calls = 0;
  const client = { models: { async generateContent() {
    calls++;
    if (calls === 1) throw new Error('offline');
    return { text: JSON.stringify({ items: [garment('shirt')] }) };
  } } };
  const args = { original: Buffer.from('original'), dataDir: '/tmp/analysis-test-a', imageBytes: Buffer.from('normalized'), mimeType: 'image/webp', model: 'test' };
  await assert.rejects(cachedAnalyzeGarments(args, client));
  await cachedAnalyzeGarments(args, client);
  await cachedAnalyzeGarments(args, client);
  assert.equal(calls, 2);
  await cachedAnalyzeGarments({ ...args, original: Buffer.from('different') }, client);
  await cachedAnalyzeGarments({ ...args, model: 'different' }, client);
  await cachedAnalyzeGarments({ ...args, dataDir: '/tmp/analysis-test-b' }, client);
  assert.equal(calls, 5);
});

test('concurrent conflicting candidate reviews cannot overwrite each other', async t => {
  let release, calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const f = await fixture({ jevClient: { async systemOne(request) {
    if (++calls === 2) release();
    await gate;
    return { answers: answersFor(request) };
  } } });
  t.after(f.close);
  const candidateId = (await f.upload()).value.candidates[0].id;
  const review = hue => f.request('POST', '/api/purchase/evaluate', {
    candidateId, metadata: { color: { hue } }, askingPrice: 40, currency: 'USD',
  });
  const results = await Promise.all([review('red'), review('green')]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  const stored = JSON.parse(await readFile(path.join(f.dataDir, 'purchase-candidates', candidateId, 'candidate.json')));
  assert.equal(stored.metadata.color.hue, results[0].status === 200 ? 'red' : 'green');
  await f.unchangedLibrary();
});

test('confirmed purchase reuses the source, exact crop and review, even under duplicate requests', async t => {
  const f = await fixture();
  t.after(f.close);
  await f.enableImports();
  const candidate = (await f.upload()).value.candidates[1];
  const candidateId = candidate.id;
  const evaluate = await f.request('POST', '/api/purchase/evaluate', {
    candidateId, metadata: { name: 'Reviewed', color: { hue: 'green' } }, askingPrice: 25, currency: 'USD',
  });
  assert.equal(evaluate.status, 200);
  const buy = payload => f.request('POST', '/api/import/purchase', { candidateId, ...payload });
  assert.equal((await buy({})).status, 400);
  assert.equal((await buy({ confirmed: true, metadata: { bounding_box: [0, 0, 1, 1] } })).status, 400);
  await f.unchangedLibrary();
  const confirm = () => buy({ confirmed: true, metadata: { name: 'Final review' } });
  const [first, second] = await Promise.all([confirm(), confirm()]);
  assert.equal(first.status, 200);
  assert.deepEqual(second.value, first.value);
  const record = first.value;
  assert.equal(record.metadata.color.hue, 'green');
  assert.equal(record.metadata.name, 'Final review');
  assert.deepEqual(record.metadata.bounding_box, candidate.metadata.bounding_box);
  const source = await f.request('GET', '/api/import/sources/' + record.sourceId + '/original.png');
  assert.deepEqual(source.value, f.photo);
  const job = (await f.request('GET', '/api/import/jobs/' + record.importJobId)).value;
  assert.equal(job.status, 'complete');
  assert.deepEqual((await f.request('GET', job.cropAssetUrl)).value, (await f.request('GET', candidate.cropAssetUrl)).value);
  const idPath = '/api/import/wardrobe/' + record.id;
  await f.request('PATCH', idPath, { metadata: { name: 'Later edit' } });
  await f.enableImports();
  assert.equal((await confirm()).value.metadata.name, 'Later edit');
  assert.equal((await f.request('GET', '/api/import/wardrobe')).value.length, 3);
  const upload = await f.request('POST', '/api/import/jobs', { filename: 'renamed.png', imageDataUrl: 'data:image/png;base64,' + f.photo.toString('base64') });
  assert.equal(upload.status, 202);
  assert.equal(upload.value.jobs[1].metadata.color.hue, 'blue', 'reused analysis is independent of reviewed edits');
  assert.equal((await f.request('DELETE', idPath)).status, 200);
  assert.equal((await confirm()).status, 409);
  assert.equal(f.analysisRequests.length, 1);
  assert.equal(f.evaluationRequests.length, 1);
});

test('saved looks reopen by ID, retain missing labels, and support wear and reversible hiding', async t => {
  const f = await fixture();
  t.after(f.close);
  await f.enableImports();
  const url = '/api/import/looks';
  const post = payload => f.request('POST', url, payload);
  const save = itemIds => post({ action: 'save', itemIds, situation: 'Work' });
  assert.equal((await save(['owned-shirt'])).status, 400);
  assert.equal((await save(['missing'])).status, 400);
  const saved = await save(['owned-shirt', 'owned-bottom']);
  assert.equal(saved.status, 200);
  const [{ id }] = saved.value;
  assert.equal((await save(['owned-bottom', 'owned-shirt'])).value.length, 1);
  const action = action => post({ id, action });
  assert.ok((await action('wear')).value[0].lastWorn);
  assert.equal((await action('hide')).value[0].hidden, true);
  assert.equal((await action('restore')).value[0].hidden, false);
  await f.enableImports();
  await writeFile(path.join(f.dataDir, 'library.json'), '[]');
  const [reopened] = (await f.request('GET', url)).value;
  assert.equal(reopened.id, id);
  assert.deepEqual(reopened.names, ['PRIVATE trousers', 'PRIVATE shirt']);
  assert.equal((await action('wear')).status, 400);
  assert.equal(f.analysisRequests.length + f.evaluationRequests.length, 0);
});

test('selection, price, currency and metadata errors never call JEV or alter owned data', async () => {
  const f = await fixture();
  try {
    const candidateId = (await f.upload()).value.candidates[0].id;
    const valid = { candidateId, metadata: { name: 'Reviewed' }, askingPrice: 25, currency: 'USD' };
    for (const patch of [{ candidateId: undefined }, { candidateId: '../library' }, { askingPrice: 0 }, { askingPrice: '25' }, { currency: 'usd' }, { metadata: { color: { hue: 'invented' } } }]) {
      assert.equal((await f.request('POST', '/api/purchase/evaluate', { ...valid, ...patch })).status, 400);
    }
    assert.equal((await f.request('POST', '/api/purchase/evaluate', { ...valid, candidateId: '00000000-0000-0000-0000-000000000000' })).status, 404);
    assert.equal(f.evaluationRequests.length, 0);
    await f.unchangedLibrary();
  } finally { await f.close(); }
});

test('JEV outage and malformed answers return 503 without fabricated dimensions', async () => {
  for (const jevClient of [{ async systemOne() { throw new Error('offline'); } }, { async systemOne() { return { answers: {} }; } }]) {
    const f = await fixture({ jevClient });
    try {
      const candidateId = (await f.upload()).value.candidates[0].id;
      const response = await f.request('POST', '/api/purchase/evaluate', { candidateId, askingPrice: 25, currency: 'USD' });
      assert.equal(response.status, 503);
      assert.deepEqual(Object.keys(response.value), ['error']);
      await f.unchangedLibrary();
    } finally { await f.close(); }
  }
});

test('installed TypeSafe SDK serializes the actual wire request and maps a mocked transport response', async () => {
  const wire = [];
  const client = new TypeSafeClient({ apiKey: 'test-only-key', baseURL: 'https://typesafe.invalid', logLevel: 'off', fetch: async (url, options) => {
    const request = JSON.parse(options.body);
    wire.push({ url, method: options.method, request });
    return new Response(JSON.stringify({ model: 'test-jev', usage: { input_tokens: 1, output_tokens: 1 }, answers: answersFor(request) }), { status: 200, headers: { 'content-type': 'application/json' } });
  } });
  const f = await fixture({ jevClient: client });
  try {
    const candidateId = (await f.upload()).value.candidates[0].id;
    const response = await f.request('POST', '/api/purchase/evaluate', { candidateId, askingPrice: 25, currency: 'USD' });
    assert.equal(response.status, 200, JSON.stringify(response.value));
    assert.equal(wire.length, 1);
    assert.equal(wire[0].method, 'POST');
    assert.equal(wire[0].url, 'https://typesafe.invalid/v1/systemone');
    assert.equal(typeof wire[0].request.model, 'string');
    assert.equal(wire[0].request.questions.Compatibility.type, 'score');
    assert.equal(wire[0].request.questions.compatible_0.type, 'noul');
    assert.equal(wire[0].request.questions.Value.criteria.length, 5);
    assert.ok(!JSON.stringify(wire).includes('PRIVATE'));
    assert.equal(response.value.dimensions.Value.score, 3.4);
    assert.equal(response.value.dimensions.Value.probabilities[3], 0.6);
    assert.equal(response.value.dimensions.Value.uncertain, true);
    assert.equal(response.value.compatibility.items[0].probability, 0.75);
    await f.unchangedLibrary();
  } finally { await f.close(); }
});
