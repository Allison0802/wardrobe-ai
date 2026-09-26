import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeGarments } from '../scripts/gemini-garment-analysis.mjs';
import { GarmentValidationError } from '../shared/garment-taxonomy.mjs';

const image = { imageBytes: Buffer.from('mock image'), mimeType: 'image/png', model: 'gemini-3.1-flash-lite' };
const garment = () => ({
  name: ' Blue shirt ', category: 'top', subcategory: 'shirt',
  color: { hue: 'blue', accent_hues: [], saturation: 'moderate', value: 'medium' },
  style: { structure: 3, expression: 2, formality: 3 },
  physical: { fit: 'regular', material: ['cotton_like'], texture: [], pattern: 'solid', length: 'hip', warmth: 'light' },
  bounding_box: [100, 100, 900, 900], ai_description: ' Blue woven shirt ',
});

function mockedResponse(value, inspect = () => {}) {
  return { models: { async generateContent(request) { inspect(request); return { text: typeof value === 'string' ? value : JSON.stringify(value) }; } } };
}

test('Gemini request uses the normalized image and constrained schema; valid records are normalized', async () => {
  const oldKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-only-key';
  try {
    const records = await analyzeGarments(image, mockedResponse({ items: [garment()] }, (request) => {
      assert.equal(request.model, image.model);
      assert.deepEqual(request.contents[0].inlineData, { mimeType: 'image/png', data: image.imageBytes.toString('base64') });
      assert.equal(request.config.responseMimeType, 'application/json');
      assert.equal(request.config.responseJsonSchema.properties.items.maxItems, 8);
      assert.equal(request.config.responseJsonSchema.properties.items.minItems, 0);
      assert.equal(request.config.responseJsonSchema.properties.items.items.properties.confidence, undefined);
      assert.ok(request.config.responseJsonSchema.properties.items.items.properties.physical.properties.material.items.enum.includes('cotton_like'));
      assert.equal(request.config.responseJsonSchema.properties.items.items.properties.color.properties.hue.type, 'string');
      assert.match(request.contents[1], /\[ymin, xmin, ymax, xmax\]/);
      assert.match(request.contents[1], /1=very soft\/draped/);
      assert.match(request.contents[1], /Material = cotton_like \(cotton like\)/);
    }));
    assert.equal(records.length, 1);
    assert.equal(records[0].name, 'Blue shirt');
    assert.equal(records[0].ai_description, 'Blue woven shirt');
    assert.equal(records[0].ai_model, image.model);
    assert.ok(!Number.isNaN(Date.parse(records[0].tagged_at)));
  } finally {
    if (oldKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = oldKey;
  }
});

test('malformed, oversized, and out-of-taxonomy batches fail without partial results', async () => {
  const oldKey = process.env.GEMINI_API_KEY;
  process.env.GEMINI_API_KEY = 'test-only-key';
  try {
    for (const value of ['not json', { items: Array.from({ length: 9 }, garment) }, { items: [garment(), { ...garment(), category: 'invented' }] }]) {
      await assert.rejects(analyzeGarments(image, mockedResponse(value)), (error) =>
        error instanceof GarmentValidationError || /malformed JSON|invalid item list/.test(error.message));
    }
  } finally {
    if (oldKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = oldKey;
  }
});

test('functional objects are removed while clothing and fashion accessories remain', async () => {
  const response = { items: [
    garment(),
    { ...garment(), name: 'smartwatch', category: 'accessory', subcategory: 'jewelry', physical: { ...garment().physical, fit: 'not_applicable', length: 'not_applicable' } },
    { ...garment(), name: 'ID lanyard', category: 'accessory', subcategory: 'other_accessory', physical: { ...garment().physical, fit: 'not_applicable', length: 'not_applicable' } },
    { ...garment(), name: 'leather belt', category: 'accessory', subcategory: 'belt', physical: { ...garment().physical, fit: 'not_applicable', length: 'not_applicable' } },
    { ...garment(), name: 'backpack', category: 'accessory', subcategory: 'bag', physical: { ...garment().physical, fit: 'not_applicable', length: 'not_applicable' } },
    { ...garment(), name: 'phone crossbody bag', category: 'accessory', subcategory: 'bag', physical: { ...garment().physical, fit: 'not_applicable', length: 'not_applicable' } },
    { ...garment(), name: 'key pendant necklace', category: 'accessory', subcategory: 'jewelry', physical: { ...garment().physical, fit: 'not_applicable', length: 'not_applicable' } },
    { ...garment(), name: 'watch cap', category: 'accessory', subcategory: 'hat', physical: { ...garment().physical, fit: 'not_applicable', length: 'not_applicable' } },
  ] };
  const records = await analyzeGarments(image, mockedResponse(response, (request) => {
    assert.match(request.contents[1], /Exclude watches, smartwatches, fitness trackers, ID lanyards/);
  }));
  assert.deepEqual(records.map((item) => item.name), ['Blue shirt', 'leather belt', 'backpack', 'phone crossbody bag', 'key pendant necklace', 'watch cap']);
  const namedForDecoration = await analyzeGarments(image, mockedResponse({ items: [
    { ...garment(), name: 'shirt with watches', physical: { ...garment().physical, pattern: 'graphic' } },
    { ...garment(), name: 'bag with keys', category: 'accessory', subcategory: 'bag', physical: { ...garment().physical, fit: 'not_applicable', length: 'not_applicable' } },
    { ...garment(), name: 'necklace with keys', category: 'accessory', subcategory: 'jewelry', physical: { ...garment().physical, fit: 'not_applicable', length: 'not_applicable' } },
  ] }));
  assert.deepEqual(namedForDecoration.map((item) => item.name), ['shirt with watches', 'bag with keys', 'necklace with keys']);
  assert.deepEqual(await analyzeGarments(image, mockedResponse({ items: [] })), []);
});

test('retries one invalid taxonomy response before creating any garment jobs', async () => {
  let calls = 0;
  const records = await analyzeGarments(image, { models: { async generateContent(request) {
    calls++;
    if (calls === 2) assert.match(request.contents[1], /\$\.physical\.warmth/);
    return { text: JSON.stringify({ items: [{ ...garment(), physical: { ...garment().physical, warmth: calls === 1 ? 'hot' : 'light' } }] }) };
  } } });
  assert.equal(calls, 2);
  assert.equal(records[0].physical.warmth, 'light');
});

test('uses an injected server client without requiring process.env credentials', async () => {
  const oldKey = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const records = await analyzeGarments(image, mockedResponse({ items: [garment()] }));
    assert.equal(records.length, 1);
  } finally {
    if (oldKey !== undefined) process.env.GEMINI_API_KEY = oldKey;
  }
});
