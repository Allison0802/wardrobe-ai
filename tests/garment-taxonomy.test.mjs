import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CATEGORIES, SUBCATEGORIES, HUES, SATURATIONS, VALUES, FITS, MATERIALS, TEXTURES, PATTERNS, LENGTHS, WARMTHS,
  GARMENT_JSON_SCHEMA, GarmentValidationError, validateGarmentMetadata, validateGarmentPatch, displayGarmentValue, ordinal,
} from '../shared/garment-taxonomy.mjs';

function garment() {
  return {
    name: ' Blue shirt ', category: 'top', subcategory: 'shirt',
    color: { hue: 'blue', accent_hues: [], saturation: 'moderate', value: 'medium' },
    style: { structure: 3, expression: 3, formality: 3 },
    physical: { fit: 'regular', material: ['cotton_like'], texture: [], pattern: 'solid', length: 'hip', warmth: 'light' },
    bounding_box: [100, 100, 900, 900],
  };
}

function reject(value, path, code) {
  assert.throws(() => validateGarmentMetadata(value), (error) =>
    error instanceof GarmentValidationError && error.issues.some((issue) => issue.path === path && issue.code === code));
}

test('schema is strict and includes the bounded Gemini items array', () => {
  assert.equal(GARMENT_JSON_SCHEMA.additionalProperties, false);
  assert.equal(GARMENT_JSON_SCHEMA.properties.items.maxItems, 8);
  assert.equal(GARMENT_JSON_SCHEMA.properties.items.items.additionalProperties, false);
  assert.equal(GARMENT_JSON_SCHEMA.properties.items.items.properties.style.properties.formality.maximum, 5);
});

test('all fixed vocabularies accept their listed values and reject invented values', () => {
  const fields = [
    ['category', CATEGORIES], ['color.hue', HUES], ['color.saturation', SATURATIONS], ['color.value', VALUES],
    ['physical.fit', FITS], ['physical.material', MATERIALS], ['physical.texture', TEXTURES],
    ['physical.pattern', PATTERNS], ['physical.length', LENGTHS], ['physical.warmth', WARMTHS],
  ];
  for (const [path, options] of fields) {
    for (const option of options) {
      const value = garment();
      const [parent, field] = path.includes('.') ? path.split('.') : [null, path];
      if (parent === 'physical' && ['fit', 'length'].includes(field) && option === 'not_applicable') {
        value.category = 'shoes'; value.subcategory = 'boots';
        value.physical.fit = value.physical.length = 'not_applicable';
      }
      if (parent === 'color' && field === 'hue' && ['black', 'white', 'gray'].includes(option)) value.color.saturation = 'neutral';
      if (parent === 'color' && field === 'saturation' && option === 'neutral') value.color.hue = 'gray';
      if (parent === null) {
        value.subcategory = SUBCATEGORIES[option][0];
        if (['shoes', 'accessory'].includes(option)) value.physical.fit = value.physical.length = 'not_applicable';
      }
      if (parent) value[parent][field] = ['material', 'texture'].includes(field) ? [option] : option;
      else value[field] = option;
      validateGarmentMetadata(value);
    }
    const invalid = garment();
    if (path.includes('.')) {
      const [parent, field] = path.split('.');
      invalid[parent][field] = ['material', 'texture'].includes(field) ? ['invented'] : 'invented';
    } else invalid[path] = 'invented';
    reject(invalid, `$.${path}${path.endsWith('material') || path.endsWith('texture') ? '[0]' : ''}`, 'value');
  }
  for (const [category, options] of Object.entries(SUBCATEGORIES)) {
    for (const subcategory of options) {
      const value = garment();
      value.category = category;
      value.subcategory = subcategory;
      if (['shoes', 'accessory'].includes(category)) value.physical.fit = value.physical.length = 'not_applicable';
      validateGarmentMetadata(value);
    }
  }
});

test('all Style scores accept 1 and 5, and reject fractional and out-of-range values', () => {
  for (const field of ['structure', 'expression', 'formality']) {
    for (const accepted of [1, 5]) {
      const value = garment(); value.style[field] = accepted;
      validateGarmentMetadata(value);
    }
    for (const rejected of [0, 1.5, 6, '3']) {
      const value = garment(); value.style[field] = rejected;
      reject(value, `$.style.${field}`, 'range');
    }
  }
});

test('relationships, boxes, confidence and unknown keys are rejected', () => {
  const mismatch = garment(); mismatch.subcategory = 'boots'; reject(mismatch, '$.subcategory', 'category_mismatch');
  const chromaticNeutral = garment(); chromaticNeutral.color.hue = 'red'; chromaticNeutral.color.saturation = 'neutral';
  reject(chromaticNeutral, '$.color.saturation', 'hue_saturation_mismatch');
  const achromaticVivid = garment(); achromaticVivid.color.hue = 'gray'; achromaticVivid.color.saturation = 'vivid';
  reject(achromaticVivid, '$.color.saturation', 'hue_saturation_mismatch');
  const unknownNeutral = garment(); unknownNeutral.color.hue = 'unknown'; unknownNeutral.color.saturation = 'neutral';
  validateGarmentMetadata(unknownNeutral);
  const duplicate = garment(); duplicate.color.accent_hues = ['blue']; reject(duplicate, '$.color.accent_hues', 'primary_duplicate');
  const repeated = garment(); repeated.color.accent_hues = ['red', 'red']; reject(repeated, '$.color.accent_hues', 'duplicate');
  for (const box of [[100, 100, 100, 200], [100, 200, 900, 100], [-1, 0, 500, 500], [0, 0, 1001, 500], [0, 0, 500], [0, 0, 500.5, 500]]) {
    const value = garment(); value.bounding_box = box;
    assert.throws(() => validateGarmentMetadata(value), GarmentValidationError);
  }
  for (const confidence of [-0.1, 1.1, NaN, '0.5']) {
    const value = garment(); value.confidence = { color: { hue: confidence } };
    reject(value, '$.confidence.color.hue', 'range');
  }
  const unknown = garment(); unknown.tags = ['new tag']; reject(unknown, '$.tags', 'unknown_key');
  const shoes = garment(); shoes.category = 'shoes'; shoes.subcategory = 'boots';
  reject(shoes, '$.physical.fit', 'not_applicable_required');
  shoes.physical.fit = shoes.physical.length = 'not_applicable';
  validateGarmentMetadata(shoes);
  const top = garment(); top.physical.length = 'not_applicable'; reject(top, '$.physical.length', 'not_applicable_invalid');
});

test('normalization, editable patches, display labels and ordinals', () => {
  assert.equal(validateGarmentMetadata(garment()).name, 'Blue shirt');
  assert.deepEqual(validateGarmentPatch({ name: ' New name ', color: { hue: 'red' } }), { name: 'New name', color: { hue: 'red' } });
  assert.deepEqual(validateGarmentPatch({ color: { hue: 'gray' } }), { color: { hue: 'gray' } });
  assert.throws(() => validateGarmentMetadata({ ...garment(), color: { ...garment().color, hue: 'gray' } }), (error) =>
    error.issues.some((issue) => issue.code === 'hue_saturation_mismatch'));
  assert.throws(() => validateGarmentPatch({ bounding_box: [0, 0, 500, 500] }), (error) => error.issues[0].code === 'unknown_key');
  assert.throws(() => validateGarmentPatch({}), (error) => error.issues[0].code === 'empty_patch');
  assert.equal(displayGarmentValue('t_shirt'), 'T-shirt');
  assert.equal(displayGarmentValue('very_dark'), 'Very dark');
  assert.equal(ordinal.value.very_dark, 1);
  assert.equal(ordinal.warmth.very_warm, 5);
});

test('prototype property names are rejected at every object depth', () => {
  for (const key of ['constructor', 'toString', '__proto__']) {
    const metadata = JSON.parse(JSON.stringify(garment()));
    Object.defineProperty(metadata, key, { value: 'unexpected', enumerable: true });
    assert.throws(() => validateGarmentMetadata(metadata), GarmentValidationError, key);
    assert.throws(() => validateGarmentPatch(JSON.parse(`{"${key}":"unexpected"}`)), GarmentValidationError, key);
  }
  const nested = JSON.parse(JSON.stringify(garment()));
  Object.defineProperty(nested.color, '__proto__', { value: 'unexpected', enumerable: true });
  assert.throws(() => validateGarmentMetadata(nested), GarmentValidationError);
});
