export const CATEGORIES = ['top', 'bottom', 'outerwear', 'one_piece', 'shoes', 'accessory'];

export const SUBCATEGORIES = {
  top: ['t_shirt', 'shirt', 'blouse', 'sweater', 'sweatshirt', 'cardigan', 'polo', 'tank', 'camisole', 'vest', 'other_top'],
  bottom: ['jeans', 'trousers', 'chinos', 'shorts', 'skirt', 'leggings', 'sweatpants', 'other_bottom'],
  outerwear: ['blazer', 'jacket', 'coat', 'trench', 'parka', 'puffer', 'overshirt', 'other_outerwear'],
  one_piece: ['dress', 'jumpsuit', 'romper', 'overalls', 'other_one_piece'],
  shoes: ['sneakers', 'loafers', 'boots', 'sandals', 'heels', 'flats', 'oxfords', 'other_shoes'],
  accessory: ['bag', 'belt', 'scarf', 'hat', 'jewelry', 'tie', 'sunglasses', 'gloves', 'other_accessory'],
};

export const HUES = ['black', 'white', 'gray', 'beige', 'brown', 'red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'pink', 'metallic', 'multicolor', 'unknown'];
export const SATURATIONS = ['neutral', 'muted', 'moderate', 'vivid'];
export const VALUES = ['very_dark', 'dark', 'medium', 'light', 'very_light'];
export const FITS = ['close_fitting', 'slim', 'regular', 'relaxed', 'oversized', 'not_applicable', 'unknown'];
export const MATERIALS = ['cotton_like', 'linen_like', 'wool_like', 'denim', 'leather', 'suede', 'silk_satin_like', 'velvet', 'corduroy', 'fleece', 'canvas', 'synthetic', 'mesh', 'unknown'];
export const TEXTURES = ['smooth', 'crisp', 'ribbed', 'knitted', 'fuzzy', 'napped', 'rough', 'quilted', 'pleated', 'sheer', 'glossy', 'matte', 'textured', 'unknown'];
export const PATTERNS = ['solid', 'stripe', 'check', 'plaid', 'floral', 'graphic', 'geometric', 'abstract', 'animal', 'color_block', 'other', 'unknown'];
export const LENGTHS = ['cropped', 'waist', 'hip', 'thigh', 'knee', 'midi', 'maxi', 'full_length', 'not_applicable', 'unknown'];
export const WARMTHS = ['very_light', 'light', 'medium', 'warm', 'very_warm'];

export const STYLE_LABELS = {
  structure: ['very soft/draped', 'soft', 'balanced', 'structured', 'highly structured/sharp'],
  expression: ['minimal/quiet', 'subtle', 'balanced', 'expressive', 'statement'],
  formality: ['very casual', 'casual', 'smart casual', 'dressy', 'formal'],
};

export const ordinal = {
  value: Object.fromEntries(VALUES.map((value, index) => [value, index + 1])),
  warmth: Object.fromEntries(WARMTHS.map((value, index) => [value, index + 1])),
  saturation: Object.fromEntries(SATURATIONS.map((value, index) => [value, index + 1])),
};

const enumField = (values) => ({ type: 'string', enum: values });
const arrayField = (values, minItems = 0) => ({ type: 'array', items: enumField(values), uniqueItems: true, minItems });
const objectField = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required, additionalProperties: false });
const scoreField = (labels) => ({ type: 'integer', minimum: 1, maximum: 5, description: labels.map((label, index) => `${index + 1}=${label}`).join('; ') });

const colorSchema = objectField({ hue: enumField(HUES), accent_hues: arrayField(HUES), saturation: enumField(SATURATIONS), value: enumField(VALUES) });
const styleSchema = objectField(Object.fromEntries(Object.entries(STYLE_LABELS).map(([key, labels]) => [key, scoreField(labels)])));
const physicalSchema = objectField({
  fit: enumField(FITS), material: arrayField(MATERIALS, 1), texture: arrayField(TEXTURES),
  pattern: enumField(PATTERNS), length: enumField(LENGTHS), warmth: enumField(WARMTHS),
});
const confidenceNumber = { type: 'number', minimum: 0, maximum: 1 };
const confidenceSchema = objectField({
  name: confidenceNumber, category: confidenceNumber, subcategory: confidenceNumber,
  color: objectField(Object.fromEntries(Object.keys(colorSchema.properties).map((key) => [key, confidenceNumber])), []),
  style: objectField(Object.fromEntries(Object.keys(styleSchema.properties).map((key) => [key, confidenceNumber])), []),
  physical: objectField(Object.fromEntries(Object.keys(physicalSchema.properties).map((key) => [key, confidenceNumber])), []),
  bounding_box: confidenceNumber,
}, []);

export const GARMENT_ITEM_JSON_SCHEMA = objectField({
  name: { type: 'string', minLength: 1 },
  category: enumField(CATEGORIES),
  subcategory: enumField(Object.values(SUBCATEGORIES).flat()),
  color: colorSchema,
  style: styleSchema,
  physical: physicalSchema,
  bounding_box: { type: 'array', items: { type: 'integer', minimum: 0, maximum: 1000 }, minItems: 4, maxItems: 4 },
  ai_description: { type: 'string' },
  confidence: confidenceSchema,
}, ['name', 'category', 'subcategory', 'color', 'style', 'physical', 'bounding_box']);

export const GARMENT_JSON_SCHEMA = objectField({
  items: { type: 'array', items: GARMENT_ITEM_JSON_SCHEMA, minItems: 1, maxItems: 8 },
});

export const EDITABLE_GARMENT_FIELDS = ['name', 'category', 'subcategory', 'color', 'style', 'physical'];

export class GarmentValidationError extends Error {
  constructor(issues) {
    super('Invalid garment metadata');
    this.name = 'GarmentValidationError';
    this.issues = issues;
  }
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

function inspect(value, schema, path, issues, partial = false) {
  if (schema.type === 'object') {
    if (!isObject(value)) { issues.push({ path, code: 'type', message: 'Expected an object' }); return; }
    for (const key of Object.keys(value)) {
      if (!Object.hasOwn(schema.properties, key)) issues.push({ path: `${path}.${key}`, code: 'unknown_key', message: 'Unknown field' });
    }
    if (!partial) {
      for (const key of schema.required ?? []) {
        if (!Object.hasOwn(value, key)) issues.push({ path: `${path}.${key}`, code: 'required', message: 'Required field' });
      }
    }
    for (const [key, child] of Object.entries(schema.properties)) {
      if (Object.hasOwn(value, key)) inspect(value[key], child, `${path}.${key}`, issues, partial);
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(value)) { issues.push({ path, code: 'type', message: 'Expected an array' }); return; }
    if (value.length < (schema.minItems ?? 0) || value.length > (schema.maxItems ?? Infinity)) issues.push({ path, code: 'length', message: 'Invalid array length' });
    if (schema.uniqueItems && new Set(value).size !== value.length) issues.push({ path, code: 'duplicate', message: 'Duplicate values' });
    value.forEach((item, index) => inspect(item, schema.items, `${path}[${index}]`, issues));
  } else if (schema.type === 'integer') {
    if (!Number.isInteger(value) || value < schema.minimum || value > schema.maximum) issues.push({ path, code: 'range', message: `Expected an integer from ${schema.minimum} to ${schema.maximum}` });
  } else if (schema.type === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value) || value < schema.minimum || value > schema.maximum) issues.push({ path, code: 'range', message: `Expected a number from ${schema.minimum} to ${schema.maximum}` });
  } else if (typeof value !== 'string' || (schema.enum && !schema.enum.includes(value)) || (schema.minLength && !value.trim())) {
    issues.push({ path, code: 'value', message: schema.enum ? 'Value is outside the fixed vocabulary' : 'Expected a nonempty string' });
  }
}

function inspectRelationships(value, issues) {
  if (!isObject(value)) return;
  if (CATEGORIES.includes(value.category) && typeof value.subcategory === 'string' && !SUBCATEGORIES[value.category].includes(value.subcategory)) {
    issues.push({ path: '$.subcategory', code: 'category_mismatch', message: 'Subcategory does not belong to category' });
  }
  if (isObject(value.color) && Array.isArray(value.color.accent_hues) && value.color.accent_hues.includes(value.color.hue)) {
    issues.push({ path: '$.color.accent_hues', code: 'primary_duplicate', message: 'Accent hue duplicates primary hue' });
  }
  if (isObject(value.color) && Object.hasOwn(value.color, 'hue') && Object.hasOwn(value.color, 'saturation') && ['black', 'white', 'gray'].includes(value.color.hue) && value.color.saturation !== 'neutral') {
    issues.push({ path: '$.color.saturation', code: 'hue_saturation_mismatch', message: 'Achromatic hues require neutral saturation' });
  }
  if (isObject(value.color) && Object.hasOwn(value.color, 'hue') && Object.hasOwn(value.color, 'saturation') && value.color.saturation === 'neutral' && !['black', 'white', 'gray', 'unknown'].includes(value.color.hue)) {
    issues.push({ path: '$.color.saturation', code: 'hue_saturation_mismatch', message: 'Neutral saturation requires an achromatic or unknown hue' });
  }
  if (Array.isArray(value.bounding_box) && value.bounding_box.length === 4) {
    const [ymin, xmin, ymax, xmax] = value.bounding_box;
    if (!(ymin < ymax && xmin < xmax)) issues.push({ path: '$.bounding_box', code: 'box_order', message: 'Bounding box must have positive height and width' });
  }
  if (isObject(value.physical) && ['shoes', 'accessory'].includes(value.category)) {
    for (const field of ['fit', 'length']) {
      if (value.physical[field] !== undefined && value.physical[field] !== 'not_applicable') {
        issues.push({ path: `$.physical.${field}`, code: 'not_applicable_required', message: `${field} must be not_applicable for this category` });
      }
    }
  }
  if (isObject(value.physical) && CATEGORIES.includes(value.category) && !['shoes', 'accessory'].includes(value.category)) {
    for (const field of ['fit', 'length']) {
      if (value.physical[field] === 'not_applicable') issues.push({ path: `$.physical.${field}`, code: 'not_applicable_invalid', message: `${field} applies to this category` });
    }
  }
}

export function validateGarmentMetadata(value) {
  const issues = [];
  const schema = objectField({ ...GARMENT_ITEM_JSON_SCHEMA.properties,
    ai_model: { type: 'string', minLength: 1 }, tagged_at: { type: 'string', minLength: 1 },
  }, GARMENT_ITEM_JSON_SCHEMA.required);
  inspect(value, schema, '$', issues);
  inspectRelationships(value, issues);
  if (issues.length) throw new GarmentValidationError(issues);
  return { ...value, name: value.name.trim(), ...(value.ai_description === undefined ? {} : { ai_description: value.ai_description.trim() }) };
}

export function validateGarmentPatch(value) {
  const issues = [];
  const properties = Object.fromEntries(EDITABLE_GARMENT_FIELDS.map((key) => [key, GARMENT_ITEM_JSON_SCHEMA.properties[key]]));
  inspect(value, objectField(properties, []), '$', issues, true);
  if (isObject(value) && Object.keys(value).length === 0) issues.push({ path: '$', code: 'empty_patch', message: 'Patch must change at least one field' });
  inspectRelationships(value, issues);
  if (issues.length) throw new GarmentValidationError(issues);
  return { ...value, ...(value.name === undefined ? {} : { name: value.name.trim() }) };
}

const labels = { t_shirt: 'T-shirt', one_piece: 'One piece', close_fitting: 'Close fitting', not_applicable: 'Not applicable' };
export function displayGarmentValue(key) {
  if (typeof key === 'number') return String(key);
  if (typeof key !== 'string') return '';
  return labels[key] ?? key.replaceAll('_', ' ').replace(/^./, (character) => character.toUpperCase());
}
