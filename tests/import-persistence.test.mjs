import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import sharp from 'sharp';
import { wardrobeImportApi } from '../scripts/import-job-api.mjs';

const garment = (name, box) => ({
  name, category: 'top', subcategory: 'shirt',
  color: { hue: 'blue', accent_hues: [], saturation: 'moderate', value: 'medium' },
  style: { structure: 3, expression: 2, formality: 3 },
  physical: { fit: 'regular', material: ['cotton_like'], texture: [], pattern: 'solid', length: 'hip', warmth: 'light' },
  bounding_box: box, ai_description: 'Blue shirt',
});

async function fixture(response, overrides = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'wardrobe-api-'));
  const requests = [];
  const client = { models: { async generateContent(request) { requests.push(request); return { text: typeof response === 'string' ? response : JSON.stringify(response) }; } } };
  const env = { GEMINI_API_KEY: 'test-only-key', WARDROBE_DATA_DIR: 'data', WARDROBE_ENABLE_GENERATED_IMAGES: 'false', GEMINI_VISION_MODEL: 'fixture-model', ...overrides };
  const plugin = wardrobeImportApi({ env, geminiClient: client });
  await plugin.configResolved({ root });
  let handler;
  plugin.configureServer({ middlewares: { use(fn) { handler = fn; } } });
  async function request(method, url, payload) {
    const bytes = payload === undefined ? null : Buffer.from(JSON.stringify(payload));
    const req = Readable.from(bytes ? [bytes] : []);
    req.method = method;
    req.url = url;
    const headers = {};
    const res = { statusCode: 200, setHeader(name, value) { headers[name.toLowerCase()] = value; }, end(value) { this.value = value; } };
    await handler(req, res, () => { throw new Error('Unmatched route'); });
    const value = headers['content-type']?.startsWith('application/json') ? JSON.parse(res.value) : res.value;
    return { status: res.statusCode, value, headers };
  }
  return { root, request, env, requests, close: () => rm(root, { recursive: true, force: true }) };
}

const image = () => sharp({ create: { width: 20, height: 10, channels: 3, background: '#2255aa' } }).png().toBuffer();

async function upload(f, bytes) {
  return f.request('POST', '/api/import/jobs', { imageDataUrl: `data:image/png;base64,${bytes.toString('base64')}`, filename: 'source.png' });
}

test('one source keeps exact bytes for two jobs, and approval persists validated crop without OpenAI', async () => {
  const f = await fixture({ items: [garment('First', [0, 0, 500, 500]), garment('Second', [500, 500, 1000, 1000])] });
  try {
    const red = await sharp({ create: { width: 100, height: 50, channels: 3, background: 'red' } }).png().toBuffer();
    const bytes = await sharp({ create: { width: 200, height: 100, channels: 3, background: 'blue' } })
      .composite([{ input: red, left: 0, top: 0 }]).png().toBuffer();
    const created = await upload(f, bytes);
    assert.equal(created.status, 202);
    const { jobs, source } = created.value;
    assert.equal(jobs.length, 2);
    assert.equal(jobs[0].sourceId, jobs[1].sourceId);
    assert.equal(source.id, jobs[0].sourceId);
    assert.deepEqual(await readFile(path.join(f.root, 'data', 'sources', source.id, 'original.png')), bytes);
    assert.equal((await readdir(path.join(f.root, 'data', 'sources', source.id))).length, 3);
    assert.equal((await f.request('GET', source.originalAssetUrl)).headers['content-type'], 'image/png');
    for (const [index, job] of jobs.entries()) {
      assert.equal(job.stages.crop.status, 'review');
      const asset = await f.request('GET', job.cropAssetUrl);
      assert.equal(asset.headers['content-type'], 'image/webp');
      const metadata = await sharp(asset.value).metadata();
      assert.equal(metadata.format, 'webp');
      assert.equal(metadata.width, 100);
      assert.equal(metadata.height, 50);
      assert.equal(metadata.hasAlpha, false);
      const pixel = await sharp(asset.value).extract({ left: 50, top: 25, width: 1, height: 1 }).raw().toBuffer();
      assert.ok(index === 0 ? pixel[0] > 240 && pixel[2] < 15 : pixel[2] > 240 && pixel[0] < 15);
    }
    assert.equal(f.requests.length, 1, 'normal import only requests garment analysis');
    assert.equal(f.requests[0].model, 'fixture-model');
    assert.equal(jobs[0].metadata.ai_model, 'fixture-model');
    assert.ok(Date.parse(jobs[0].metadata.tagged_at));
    assert.equal((await f.request('POST', `/api/import/jobs/${jobs[0].id}/stages/garment/regenerate`)).status, 409);
    const approvals = await Promise.all(jobs.map((job) => f.request('POST', `/api/import/jobs/${job.id}/stages/crop/approve`)));
    assert.deepEqual(approvals.map((result) => result.status), [200, 200]);
    assert.deepEqual(approvals.map((result) => result.value.status), ['complete', 'complete']);
    const records = (await f.request('GET', '/api/import/wardrobe')).value;
    assert.equal(records.length, 2);
    assert.deepEqual(records.map((record) => record.sourceId), [source.id, source.id]);
    assert.deepEqual(records.map((record) => record.metadata.name).sort(), ['First', 'Second']);
    assert.equal((await f.request('GET', records[0].image)).headers['content-type'], 'image/png');
    for (const record of records) {
      const job = jobs.find((candidate) => candidate.id === record.importJobId);
      const crop = (await f.request('GET', job.cropAssetUrl)).value;
      const saved = (await f.request('GET', record.image)).value;
      assert.deepEqual(await sharp(saved).raw().toBuffer(), await sharp(crop).raw().toBuffer());
    }
    await f.request('DELETE', `/api/import/wardrobe/${records[0].id}`);
    assert.equal((await f.request('GET', source.originalAssetUrl)).status, 200);
    assert.equal((await f.request('GET', '/api/import/wardrobe')).value.length, 1);
  } finally { await f.close(); }
});

test('startup recovers an approved crop whose library write was interrupted', async () => {
  const f = await fixture({ items: [garment('Recover me', [0, 0, 1000, 1000])] });
  try {
    const { jobs } = (await upload(f, await image())).value;
    const jobPath = path.join(f.root, 'data', 'jobs', jobs[0].id, 'job.json');
    const job = JSON.parse(await readFile(jobPath, 'utf8'));
    job.stages.crop.status = 'approved';
    job.stages.crop.decision = 'approved';
    await writeFile(jobPath, JSON.stringify(job));
    const restart = wardrobeImportApi({ env: f.env, geminiClient: { models: { async generateContent() { throw new Error('unexpected'); } } } });
    await restart.configResolved({ root: f.root });
    const records = (await f.request('GET', '/api/import/wardrobe')).value;
    assert.equal(records.length, 1);
    assert.equal(records[0].metadata.name, 'Recover me');
    assert.equal(JSON.parse(await readFile(jobPath, 'utf8')).status, 'complete');
  } finally { await f.close(); }
});

test('metadata PATCH validates, saves full record, and serializes concurrent edits', async () => {
  const f = await fixture({ items: [garment('First', [0, 0, 1000, 1000])] });
  try {
    const { jobs } = (await upload(f, await image())).value;
    await f.request('POST', `/api/import/jobs/${jobs[0].id}/stages/crop/approve`);
    const id = `import-${jobs[0].id}`;
    const [color, style] = await Promise.all([
      f.request('PATCH', `/api/import/wardrobe/${id}`, { metadata: { color: { hue: 'red' } } }),
      f.request('PATCH', `/api/import/wardrobe/${id}`, { metadata: { style: { formality: 5 } } }),
    ]);
    assert.equal(color.status, 200);
    assert.equal(style.status, 200);
    assert.equal(color.value.id, id);
    const saved = (await f.request('GET', '/api/import/wardrobe')).value[0];
    assert.equal(saved.metadata.color.hue, 'red');
    assert.equal(saved.metadata.color.saturation, 'moderate');
    assert.equal(saved.metadata.style.formality, 5);
    assert.equal((await f.request('PATCH', `/api/import/wardrobe/${id}`, { metadata: { category: 'invented' } })).status, 400);
    assert.equal((await f.request('GET', '/api/import/wardrobe')).value[0].metadata.category, 'top');
  } finally { await f.close(); }
});

test('malformed Gemini output and corrupt or unsupported images create no jobs or sources', async () => {
  const f = await fixture('{bad JSON');
  try {
    assert.equal((await upload(f, await image())).status, 502);
    assert.deepEqual(await readdir(path.join(f.root, 'data', 'jobs')), []);
    assert.deepEqual(await readdir(path.join(f.root, 'data', 'sources')), []);
    assert.equal((await f.request('POST', '/api/import/jobs', { imageBase64: Buffer.from('not an image').toString('base64'), mimeType: 'image/png' })).status, 400);
    assert.equal((await f.request('POST', '/api/import/jobs', { imageBase64: Buffer.from('text').toString('base64'), mimeType: 'text/plain' })).status, 400);
  } finally { await f.close(); }
});

test('opt-in modeled generation reads only its model reference and garment asset', async () => {
  const f = await fixture({ items: [garment('Optional', [0, 0, 1000, 1000])] }, {
    WARDROBE_ENABLE_GENERATED_IMAGES: 'true',
    WARDROBE_MODEL_REFERENCE: 'data/model-reference.png',
    OPENAI_API_KEY: 'test-only-key',
  });
  const oldFetch = globalThis.fetch;
  let calls = 0;
  try {
    const png = await image();
    await writeFile(path.join(f.root, 'data', 'model-reference.png'), png);
    globalThis.fetch = async () => {
      calls += 1;
      return { ok: true, async json() { return { data: [{ b64_json: png.toString('base64') }] }; } };
    };
    const { jobs } = (await upload(f, png)).value;
    const id = jobs[0].id;
    const jobPath = path.join(f.root, 'data', 'jobs', id, 'job.json');
    const job = JSON.parse(await readFile(jobPath, 'utf8'));
    const garmentFile = 'garment-1.png';
    await writeFile(path.join(f.root, 'data', 'jobs', id, garmentFile), png);
    job.stages.crop.status = 'approved';
    job.stages.garment.status = 'approved';
    job.stages.garment.assetUrl = `/api/import/assets/${id}/${garmentFile}`;
    job.stages.garment.attempts = 1;
    job.stages.modeled.status = 'pending';
    await writeFile(jobPath, JSON.stringify(job));
    assert.equal((await f.request('POST', `/api/import/jobs/${id}/stages/modeled/regenerate`, {})).status, 202);
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const fresh = JSON.parse(await readFile(jobPath, 'utf8'));
      if (['review', 'failed'].includes(fresh.stages.modeled.status)) {
        assert.equal(fresh.stages.modeled.status, 'review', fresh.stages.modeled.error);
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (attempt === 99) assert.fail('modeled generation did not finish');
    }
    assert.equal(calls, 1);
  } finally {
    globalThis.fetch = oldFetch;
    await f.close();
  }
});
