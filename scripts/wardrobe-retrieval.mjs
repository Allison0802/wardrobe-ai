import { ordinal, validateGarmentMetadata } from '../shared/garment-taxonomy.mjs';

const COMPATIBLE_ROLES = {
  top: ['bottom', 'outerwear', 'shoes', 'accessory'],
  bottom: ['top', 'outerwear', 'shoes', 'accessory'],
  outerwear: ['top', 'bottom', 'one_piece', 'shoes', 'accessory'],
  one_piece: ['outerwear', 'shoes', 'accessory'],
  shoes: ['top', 'bottom', 'outerwear', 'one_piece', 'accessory'],
  accessory: ['top', 'bottom', 'outerwear', 'one_piece', 'shoes'],
};

export function decisionMetadata(metadata) {
  const { color = {}, style = {}, physical = {} } = metadata;
  const result = {
    category: metadata.category,
    subcategory: metadata.subcategory,
    color: { hue: color.hue, accent_hues: Array.isArray(color.accent_hues) ? [...color.accent_hues] : color.accent_hues, saturation: color.saturation, value: color.value },
    style: { structure: style.structure, expression: style.expression, formality: style.formality },
    physical: {
      fit: physical.fit,
      material: Array.isArray(physical.material) ? [...physical.material] : physical.material,
      texture: Array.isArray(physical.texture) ? [...physical.texture] : physical.texture,
      pattern: physical.pattern, length: physical.length, warmth: physical.warmth,
    },
  };
  validateGarmentMetadata({ ...result, name: 'Decision metadata', bounding_box: [0, 0, 1000, 1000] });
  return result;
}

function ranked(candidate, ownedItems, roles) {
  return ownedItems.filter((item) => roles.includes(item.metadata?.category)).map((item) => {
    if (typeof item.id !== 'string' || !item.id.trim()) throw new Error('Owned item ID is required');
    const metadata = decisionMetadata(item.metadata);
    const exactFields = ['hue', 'saturation', 'value'].filter((key) => candidate.color[key] === metadata.color[key]).map((key) => `color.${key}`)
      .concat(['pattern', 'length'].filter((key) => candidate.physical[key] === metadata.physical[key]).map((key) => `physical.${key}`));
    const nearbyStyleFields = ['structure', 'expression', 'formality'].filter((key) => Math.abs(candidate.style[key] - metadata.style[key]) <= 1);
    const warmthWithinOne = Math.abs(ordinal.warmth[candidate.physical.warmth] - ordinal.warmth[metadata.physical.warmth]) <= 1;
    const materials = candidate.physical.material.filter((value) => metadata.physical.material.includes(value));
    const textures = candidate.physical.texture.filter((value) => metadata.physical.texture.includes(value));
    return { id: item.id, metadata, matchFacts: {
      sameSubcategory: candidate.subcategory === metadata.subcategory,
      exactFields, exactMatchCount: exactFields.length,
      nearbyStyleFields, warmthWithinOne, nearbyMatchCount: nearbyStyleFields.length + Number(warmthWithinOne),
      materials, materialOverlapCount: materials.length, textures, textureOverlapCount: textures.length,
    } };
  }).sort((a, b) => {
    for (const key of ['sameSubcategory', 'exactMatchCount', 'nearbyMatchCount', 'materialOverlapCount', 'textureOverlapCount']) {
      const difference = Number(b.matchFacts[key]) - Number(a.matchFacts[key]);
      if (difference) return difference;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

function boundedLimit(limit, maximum) {
  if (!Number.isInteger(limit) || limit < 0) throw new Error('Retrieval limit must be a nonnegative integer');
  return Math.min(limit, maximum);
}

export function findSimilarOwned(candidate, ownedItems, { limit = 12 } = {}) {
  const count = boundedLimit(limit, 12);
  const metadata = decisionMetadata(candidate);
  return ranked(metadata, ownedItems, [metadata.category]).slice(0, count);
}

export function findCompatibilityContext(candidate, ownedItems, { limit = 30 } = {}) {
  const count = boundedLimit(limit, 30);
  const metadata = decisionMetadata(candidate);
  const roles = COMPATIBLE_ROLES[metadata.category];
  const items = ranked(metadata, ownedItems, roles);
  const groups = roles.map((role) => items.filter((item) => item.metadata.category === role));
  const result = [];
  for (let index = 0; result.length < count && groups.some((group) => index < group.length); index++) {
    for (const group of groups) {
      if (group[index] && result.length < count) result.push(group[index]);
    }
  }
  return result;
}
