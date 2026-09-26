import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOutfitCandidates } from '../scripts/outfit-candidates.mjs';
import { buildOutfitRankingRequest, rankOutfits } from '../scripts/outfit-decision-api.mjs';

function item(id, category) { return { id, image: '/PRIVATE', metadata: { name: 'PRIVATE', category, subcategory: category === 'top' ? 'shirt' : 'trousers', color: { hue: 'blue', accent_hues: [], saturation: 'moderate', value: 'medium' }, style: { structure: 3, expression: 3, formality: 3 }, physical: { fit: 'regular', material: ['cotton_like'], texture: [], pattern: 'solid', length: 'hip', warmth: 'medium' }, bounding_box: [0, 0, 1000, 1000], ai_description: 'PRIVATE', ai_model: 'PRIVATE' } }; }
const owned = [item('a', 'top'), item('b', 'bottom'), item('c', 'bottom')];
const answer = (score, confidence = .9) => ({ type: 'score', score, confidence, probabilities: Object.fromEntries([0, 1, 2, 3, 4].map(value => [value, value === Math.floor(score) ? 1 : 0])) });

test('JEV state has only request and canonical metadata; optional questions are absent', () => {
  const request = { situation: 'dinner', requiredItemIds: ['a'] };
  const candidates = buildOutfitCandidates(request, owned);
  const minimal = buildOutfitRankingRequest({ request, candidates });
  assert.equal(Object.keys(minimal.questions).length, 6);
  assert.ok(!Object.keys(minimal.questions).some(key => /Weather|PreferredStyle/.test(key)));
  assert.deepEqual(Object.keys(minimal.state), ['request', 'candidates']);
  assert.deepEqual(minimal.state.request.requiredItemIds, ['a']);
  assert.equal(Object.keys(buildOutfitRankingRequest({ request: { ...request, weather: { note: ' ' } }, candidates }).questions).length, 6);
  assert.ok(!JSON.stringify(minimal.state).includes('PRIVATE'));
  assert.deepEqual(Object.keys(minimal.state.candidates[0].items[0].metadata), ['category', 'subcategory', 'color', 'style', 'physical']);
  const optional = buildOutfitRankingRequest({ request: { ...request, weather: { condition: 'rainy' }, preferredStyle: { formality: 4 } }, candidates });
  assert.equal(Object.keys(optional.questions).length, 10);
  assert.ok(Object.keys(optional.questions).some(key => key.endsWith('Weather')));
  assert.ok(Object.keys(optional.questions).some(key => key.endsWith('PreferredStyle')));
});

test('transparent arithmetic mean orders top N, retains required IDs and uncertainty', async () => {
  const request = { situation: 'dinner', requiredItemIds: ['a'] };
  const candidates = buildOutfitCandidates(request, owned);
  const client = { async systemOne(payload) { return { answers: Object.fromEntries(Object.keys(payload.questions).map(key => [key, answer(key.startsWith('outfit_0_') ? 1 : 3, key.endsWith('Situation') ? .69 : .9)])) }; } };
  const result = await rankOutfits({ request, candidates }, { client, limit: 2 });
  assert.equal(result.length, 2);
  assert.ok(result[0].mean > result[1].mean);
  assert.equal(result[0].mean, 4);
  assert.ok(result.every(outfit => outfit.itemIds.includes('a')));
  assert.ok(result.every(outfit => outfit.dimensions.Situation.uncertain));
  assert.deepEqual(Object.keys(result[0]), ['id', 'itemIds', 'dimensions', 'mean', 'reason']);
  assert.match(result[0].reason, /Strongest:.*Weakest:.*Garment colors:/);
});

test('malformed answers and invalid candidate sets fail closed', async () => {
  const request = { situation: 'travel' };
  const candidates = buildOutfitCandidates(request, owned);
  assert.throws(() => buildOutfitRankingRequest({ request, candidates: Array(25).fill(candidates[0]) }), /1 to 24/);
  assert.throws(() => buildOutfitRankingRequest({ request: { ...request, requiredItemIds: ['absent'] }, candidates }), /missing required item/);
  await assert.rejects(rankOutfits({ request, candidates }, { client: { async systemOne() { return { answers: {} }; } } }), /Missing JEV/);
});

test('default ranking returns five of a bounded candidate set', async () => {
  const request = { situation: 'class day' };
  const candidates = buildOutfitCandidates(request, Array.from({ length: 5 }, (_, index) => item(`top-${index}`, 'top')).concat(Array.from({ length: 5 }, (_, index) => item(`bottom-${index}`, 'bottom'))));
  const client = { async systemOne(payload) { return { answers: Object.fromEntries(Object.keys(payload.questions).map(key => [key, answer(2)])) }; } };
  assert.equal(candidates.length, 24);
  const results = await rankOutfits({ request, candidates }, { client });
  assert.equal(results.length, 5);
  assert.deepEqual(results.map(result => result.id), [...results.map(result => result.id)].sort());
});
