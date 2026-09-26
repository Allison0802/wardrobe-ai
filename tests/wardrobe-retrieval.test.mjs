import test from 'node:test';
import assert from 'node:assert/strict';
import { decisionMetadata, findSimilarOwned, findCompatibilityContext } from '../scripts/wardrobe-retrieval.mjs';

function metadata(category = 'top') {
  return {
    category, subcategory: { top: 'shirt', bottom: 'trousers', outerwear: 'jacket', one_piece: 'dress', shoes: 'sneakers', accessory: 'bag' }[category],
    color: { hue: 'blue', accent_hues: [], saturation: 'moderate', value: 'medium' },
    style: { structure: 3, expression: 3, formality: 3 },
    physical: { fit: ['shoes', 'accessory'].includes(category) ? 'not_applicable' : 'regular', material: ['cotton_like', 'linen_like'], texture: ['smooth', 'crisp'], pattern: 'solid', length: ['shoes', 'accessory'].includes(category) ? 'not_applicable' : 'hip', warmth: 'medium' },
  };
}
const owned = (id, category) => ({ id, metadata: metadata(category) });

test('similarity orders the frozen tuple lexicographically, then stable IDs', () => {
  const candidate = metadata();
  const items = ['a', 'b', 'texture', 'material', 'nearby', 'exact', 'subcategory'].map((id) => owned(id));
  items[2].metadata.physical.texture = ['smooth'];
  items[3].metadata.physical.material = ['cotton_like'];
  items[4].metadata.physical.warmth = 'very_warm';
  items[5].metadata.color.hue = 'red';
  items[6].metadata.subcategory = 'blouse';
  items.push(owned('wrong-role', 'bottom'));
  const snapshot = structuredClone(items);
  const result = findSimilarOwned(candidate, items.toReversed());
  assert.deepEqual(result.map((item) => item.id), ['a', 'b', 'texture', 'material', 'nearby', 'exact', 'subcategory']);
  assert.deepEqual(result, findSimilarOwned(candidate, items));
  assert.deepEqual(items, snapshot);
  assert.deepEqual(result[0].matchFacts, {
    sameSubcategory: true,
    exactFields: ['color.hue', 'color.saturation', 'color.value', 'physical.pattern', 'physical.length'], exactMatchCount: 5,
    nearbyStyleFields: ['structure', 'expression', 'formality'], warmthWithinOne: true, nearbyMatchCount: 4,
    materials: ['cotton_like', 'linen_like'], materialOverlapCount: 2,
    textures: ['smooth', 'crisp'], textureOverlapCount: 2,
  });
});

test('Style and Warmth proximity include exactly one ordinal step', () => {
  const item = owned('near');
  item.metadata.style = { structure: 2, expression: 4, formality: 5 };
  item.metadata.physical.warmth = 'warm';
  const facts = findSimilarOwned(metadata(), [item])[0].matchFacts;
  assert.deepEqual(facts.nearbyStyleFields, ['structure', 'expression']);
  assert.equal(facts.warmthWithinOne, true);
  assert.equal(facts.nearbyMatchCount, 3);
});

test('compatibility uses the exact role matrix and round-robins ranked category queues', () => {
  const matrix = {
    top: ['bottom', 'outerwear', 'shoes', 'accessory'],
    bottom: ['top', 'outerwear', 'shoes', 'accessory'],
    outerwear: ['top', 'bottom', 'one_piece', 'shoes', 'accessory'],
    one_piece: ['outerwear', 'shoes', 'accessory'],
    shoes: ['top', 'bottom', 'outerwear', 'one_piece', 'accessory'],
    accessory: ['top', 'bottom', 'outerwear', 'one_piece', 'shoes'],
  };
  const items = Object.keys(matrix).flatMap((category) => [owned(`${category}-a`, category), owned(`${category}-b`, category)]);
  for (const [category, roles] of Object.entries(matrix)) {
    assert.deepEqual(findCompatibilityContext(metadata(category), items.toReversed()).map((item) => item.id),
      ['a', 'b'].flatMap((suffix) => roles.map((role) => `${role}-${suffix}`)));
  }
  const bottoms = Array.from({ length: 40 }, (_, index) => owned(`bottom-${String(index).padStart(2, '0')}`, 'bottom'));
  bottoms[39].metadata.color.hue = 'red';
  const context = findCompatibilityContext(metadata(), [...bottoms.toReversed(), owned('shoe', 'shoes'), owned('coat', 'outerwear')], { limit: 100 });
  assert.equal(context.length, 30);
  assert.deepEqual(context.slice(0, 5).map((item) => item.id), ['bottom-00', 'coat', 'shoe', 'bottom-01', 'bottom-02']);
  assert.equal(context.at(-1).id, 'bottom-27');
});

test('bounds are enforced even when the caller requests more, with empty and zero results supported', () => {
  const items = Array.from({ length: 40 }, (_, index) => owned(String(index).padStart(2, '0')));
  assert.equal(findSimilarOwned(metadata(), items, { limit: 999 }).length, 12);
  assert.deepEqual(findSimilarOwned(metadata(), items, { limit: 2 }).map((item) => item.id), ['00', '01']);
  assert.deepEqual(findSimilarOwned(metadata(), items, { limit: 0 }), []);
  assert.deepEqual(findCompatibilityContext(metadata(), [], { limit: 30 }), []);
  assert.throws(() => findSimilarOwned(metadata(), items, { limit: -1 }), /limit/);
});

test('projection strips forbidden fields at every level and rejects malformed canonical values', () => {
  const plain = metadata();
  const secret = { name: 'private', ai_description: 'private', confidence: 0.9, ai_model: 'private', tagged_at: 'private', bounding_box: [0, 0, 1000, 1000], image: 'data:image/png;base64,private', sourceId: 'private' };
  const dirty = { ...plain, ...secret, color: { ...plain.color, ...secret }, style: { ...plain.style, ...secret }, physical: { ...plain.physical, ...secret } };
  assert.deepEqual(decisionMetadata(dirty), plain);
  const result = findSimilarOwned(dirty, [{ ...secret, id: 'safe-id', metadata: dirty }])[0];
  assert.deepEqual(Object.keys(result), ['id', 'metadata', 'matchFacts']);
  assert.deepEqual(result.metadata, plain);
  assert.ok(!JSON.stringify(result).includes('private'));
  result.metadata.physical.material.push('wool_like');
  assert.deepEqual(dirty.physical.material, plain.physical.material);
  assert.throws(() => decisionMetadata({ ...plain, color: { ...plain.color, hue: { image: 'private' } } }), /Invalid garment metadata/);
});
