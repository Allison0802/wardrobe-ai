import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOutfitCandidates } from '../scripts/outfit-candidates.mjs';

const subcategory = { top: 'shirt', bottom: 'trousers', one_piece: 'dress', outerwear: 'jacket', shoes: 'sneakers', accessory: 'bag' };
function item(id, category, warmth = 'medium', hue = 'blue') {
  return { id, name: 'PRIVATE', image: '/PRIVATE.jpg', metadata: {
    name: 'PRIVATE', category, subcategory: subcategory[category],
    color: { hue, accent_hues: [], saturation: 'moderate', value: 'medium' },
    style: { structure: 3, expression: 3, formality: 3 },
    physical: { fit: ['shoes', 'accessory'].includes(category) ? 'not_applicable' : 'regular', material: ['cotton_like'], texture: [], pattern: 'solid', length: ['shoes', 'accessory'].includes(category) ? 'not_applicable' : 'hip', warmth },
    bounding_box: [0, 0, 1000, 1000], ai_description: 'PRIVATE', confidence: { category: 1 }, ai_model: 'PRIVATE',
  } };
}
const wardrobe = () => [item('top', 'top'), item('bottom', 'bottom'), item('dress', 'one_piece'), item('coat', 'outerwear', 'warm'), item('shoes', 'shoes'), item('bag', 'accessory')];
const request = { situation: 'class day' };

test('both outfit grammars and optional roles are valid, unique, and metadata-only', () => {
  const candidates = buildOutfitCandidates(request, wardrobe());
  assert.ok(candidates.some(candidate => candidate.itemIds.join(',') === 'top,bottom'));
  assert.ok(candidates.some(candidate => candidate.itemIds.join(',') === 'dress'));
  assert.ok(candidates.some(candidate => candidate.itemIds.join(',') === 'top,bottom,coat,shoes,bag'));
  assert.equal(new Set(candidates.map(candidate => candidate.id)).size, candidates.length);
  assert.ok(!JSON.stringify(candidates).includes('PRIVATE'));
});

test('each required role is honored and missing IDs are rejected explicitly', () => {
  for (const id of ['top', 'bottom', 'coat', 'dress', 'shoes', 'bag']) {
    const candidates = buildOutfitCandidates({ ...request, requiredItemIds: [id] }, wardrobe());
    assert.ok(candidates.length);
    assert.ok(candidates.every(candidate => candidate.itemIds.includes(id)));
  }
  assert.deepEqual(buildOutfitCandidates({ ...request, requiredItemIds: ['top', 'dress'] }, wardrobe()), []);
  assert.throws(() => buildOutfitCandidates({ ...request, requiredItemIds: ['missing'] }, wardrobe()), /missing from the owned wardrobe/);
});

test('warm and cool constraints alter candidates, and the 24 cap is deterministic', () => {
  const owned = wardrobe();
  const warm = buildOutfitCandidates({ ...request, temperatureF: 90 }, owned);
  const cool = buildOutfitCandidates({ ...request, temperatureF: 30 }, owned);
  assert.ok(warm.every(candidate => !candidate.itemIds.includes('coat')));
  assert.ok(cool.every(candidate => candidate.itemIds.includes('coat')));
  assert.ok(warm.length && cool.length);
  const many = Array.from({ length: 5 }, (_, i) => item(`top-${i}`, 'top', 'medium', ['blue', 'red', 'green', 'yellow', 'purple'][i])).concat(Array.from({ length: 5 }, (_, i) => item(`bottom-${i}`, 'bottom')));
  const first = buildOutfitCandidates(request, many);
  assert.equal(first.length, 24);
  assert.deepEqual(first, buildOutfitCandidates(request, [...many].reverse()));
  const required = buildOutfitCandidates({ ...request, requiredItemIds: ['top-0'] }, many);
  assert.ok(required.every(candidate => candidate.itemIds.includes('top-0')));
  assert.throws(() => buildOutfitCandidates(request, [...owned, owned[0]]), /unique/);
});
