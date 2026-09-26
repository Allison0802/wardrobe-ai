import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPurchaseRequest, evaluatePurchase } from '../scripts/jev-client.mjs';

function metadata(category = 'top') {
  return { category, subcategory: category === 'top' ? 'shirt' : 'trousers',
    color: { hue: 'blue', accent_hues: [], saturation: 'moderate', value: 'medium' },
    style: { structure: 3, expression: 3, formality: 3 },
    physical: { fit: 'regular', material: ['cotton_like'], texture: [], pattern: 'solid', length: 'hip', warmth: 'medium' } };
}
const item = (id, category) => ({ id, metadata: metadata(category) });
const input = () => ({ candidate: metadata(), askingPrice: 30, currency: 'USD', similarItems: [item('shirt')], compatibilityItems: [item('trousers', 'bottom')] });
const scoreAnswer = (value = 3, confidence = 0.9) => ({ type: 'score', score: value, confidence, legend: Object.fromEntries([0, 1, 2, 3, 4].map((i) => [i, String(i)])), probabilities: Object.fromEntries([0, 1, 2, 3, 4].map((i) => [i, i === value ? 1 : 0])) });
function mockClient(transform = () => {}) {
  const requests = [];
  return { requests, async systemOne(request) {
    requests.push(request);
    const answers = Object.fromEntries(Object.entries(request.questions).map(([key, question]) => [key, question.type === 'score' ? scoreAnswer() : { type: 'noul', noul: 0.8 }]));
    transform(answers, request);
    return { answers };
  } };
}

test('one metadata-only batch has exactly four dimensions and hard context bounds', async () => {
  const data = input();
  const forbidden = { name: 'PRIVATE', ai_description: 'PRIVATE', confidence: 1, image: 'PRIVATE', sourceId: 'PRIVATE', bounding_box: [0, 0, 1000, 1000], ai_model: 'PRIVATE' };
  Object.assign(data.candidate, forbidden);
  Object.assign(data.candidate.physical, forbidden);
  data.similarItems = Array.from({ length: 20 }, (_, i) => ({ ...item(`shirt-${i}`), ...forbidden, matchFacts: { image: 'PRIVATE' } }));
  data.compatibilityItems = Array.from({ length: 40 }, (_, i) => ({ id: `trousers-${i}`, metadata: { ...metadata('bottom'), ...forbidden } }));
  const client = mockClient();
  const result = await evaluatePurchase(data, { client });
  assert.equal(client.requests.length, 1);
  const request = client.requests[0];
  assert.equal(request.state.similarItems.length, 12);
  assert.equal(request.state.compatibilityItems.length, 30);
  assert.equal(Object.keys(request.questions).length, 46);
  assert.ok(!JSON.stringify(request).includes('PRIVATE'));
  assert.ok(!JSON.stringify(request.state).includes('matchFacts'));
  assert.deepEqual(Object.keys(result.dimensions), ['Compatibility', 'Use', 'Distinctiveness', 'Value']);
  assert.equal(result.closestItems.length, 5);
  assert.equal(result.compatibility.confirmedCount, 30);
  assert.equal(result.askingPrice, 30);
  assert.equal(result.currency, 'USD');
});

test('fractional SDK scores, confidence, probabilities and pair threshold boundaries survive mapping', async () => {
  const data = input();
  data.compatibilityItems = ['a', 'b', 'c', 'd'].map((id) => item(id, 'bottom'));
  const client = mockClient((answers) => {
    answers.Value = { ...scoreAnswer(), score: 2.4, confidence: 0.69, probabilities: { 0: 0, 1: 0, 2: 0.6, 3: 0.4, 4: 0 } };
    answers.Use.confidence = 0.7;
    [0.75, 0.25, 0.251, 0.749].forEach((noul, i) => { answers[`compatible_${i}`] = { type: 'noul', noul }; });
  });
  const result = await evaluatePurchase(data, { client });
  const { legend, ...value } = result.dimensions.Value;
  assert.deepEqual(value, { score: 3.4, confidence: 0.69, probabilities: { 1: 0, 2: 0, 3: 0.6, 4: 0.4, 5: 0 }, uncertain: true });
  assert.equal(legend[1], 'Very little incremental wardrobe benefit for the asking price');
  assert.equal(legend[5], 'Exceptionally strong wardrobe benefit for price');
  assert.equal(result.closestItems[0].legend[5], 'Near-duplicate');
  assert.equal(result.dimensions.Use.uncertain, false);
  assert.equal(result.compatibility.confirmedCount, 1);
  assert.equal(result.compatibility.uncertainCount, 2);
  assert.deepEqual(result.compatibility.items.map((entry) => entry.status), ['compatible', 'incompatible', 'uncertain', 'uncertain']);
});

test('price-only rerun preserves candidate and wardrobe while mapping lower mocked Value independently', async () => {
  const data = input();
  const client = mockClient((answers, request) => {
    answers.Value = scoreAnswer(request.state.askingPrice === 50 ? 3 : 1);
  });
  const low = await evaluatePurchase({ ...data, askingPrice: 50 }, { client });
  const high = await evaluatePurchase({ ...data, askingPrice: 200 }, { client });
  const { askingPrice: lowPrice, ...lowState } = client.requests[0].state;
  const { askingPrice: highPrice, ...highState } = client.requests[1].state;
  assert.deepEqual([lowPrice, highPrice], [50, 200]);
  assert.deepEqual(highState, lowState, 'price is the only request-state change');
  assert.deepEqual(client.requests[1].questions, client.requests[0].questions);
  assert.deepEqual([low.dimensions.Value.score, high.dimensions.Value.score], [4, 2]);
  for (const dimension of ['Compatibility', 'Use', 'Distinctiveness']) assert.deepEqual(high.dimensions[dimension], low.dimensions[dimension]);
  assert.deepEqual(high.closestItems, low.closestItems);
  assert.deepEqual(high.compatibility, low.compatibility);
});

test('candidate-only novelty comparison preserves price and wardrobe and maps Distinctiveness separately', async () => {
  const duplicate = input();
  const novel = structuredClone(duplicate);
  novel.candidate.color.hue = 'red';
  const client = mockClient((answers, request) => {
    const isNovel = request.state.candidate.color.hue === 'red';
    answers.Distinctiveness = scoreAnswer(isNovel ? 4 : 0);
    answers.similar_0 = scoreAnswer(isNovel ? 1 : 4);
  });
  const first = await evaluatePurchase(duplicate, { client });
  const second = await evaluatePurchase(novel, { client });
  const changedState = structuredClone(client.requests[1].state);
  changedState.candidate.color.hue = 'blue';
  assert.deepEqual(changedState, client.requests[0].state, 'candidate hue is the only state change');
  assert.deepEqual([first.dimensions.Distinctiveness.score, second.dimensions.Distinctiveness.score], [1, 5]);
  assert.deepEqual([first.closestItems[0].score, second.closestItems[0].score], [5, 2]);
  for (const dimension of ['Compatibility', 'Use', 'Value']) assert.deepEqual(second.dimensions[dimension], first.dimensions[dimension]);
});

test('wardrobe-only rich versus hard pairing preserves candidate and price and maps Compatibility separately', async () => {
  const rich = input();
  rich.compatibilityItems.push(item('second-bottom', 'bottom'));
  const hard = { ...rich, compatibilityItems: [] };
  const client = mockClient((answers, request) => {
    answers.Compatibility = scoreAnswer(request.state.compatibilityItems.length ? 4 : 0);
  });
  const first = await evaluatePurchase(rich, { client });
  const second = await evaluatePurchase(hard, { client });
  const { compatibilityItems: richItems, ...richState } = client.requests[0].state;
  const { compatibilityItems: hardItems, ...hardState } = client.requests[1].state;
  assert.deepEqual([richItems.length, hardItems.length], [2, 0]);
  assert.deepEqual(hardState, richState, 'compatible wardrobe context is the only state change');
  assert.deepEqual([first.dimensions.Compatibility.score, second.dimensions.Compatibility.score], [5, 1]);
  for (const dimension of ['Use', 'Distinctiveness', 'Value']) assert.deepEqual(second.dimensions[dimension], first.dimensions[dimension]);
  assert.deepEqual(second.closestItems, first.closestItems);
});

test('closest items use semantic score then stable ID and safe recomputed match facts', async () => {
  const data = input();
  data.similarItems = ['c', 'b', 'a'].map((id) => ({ ...item(id), matchFacts: { injected: 'PRIVATE' } }));
  const client = mockClient((answers) => { answers.similar_2 = scoreAnswer(4); });
  const result = await evaluatePurchase(data, { client });
  assert.deepEqual(result.closestItems.map((entry) => entry.id), ['c', 'a', 'b']);
  assert.equal(result.closestItems[0].matchFacts.sameSubcategory, true);
  assert.ok(!JSON.stringify(result).includes('PRIVATE'));
});

test('invalid price/currency, service failures and missing or malformed answers fail without fallback', async () => {
  for (const askingPrice of [0, -1, NaN, Infinity, '30']) assert.throws(() => buildPurchaseRequest({ ...input(), askingPrice }), /askingPrice/);
  for (const currency of ['usd', 'US', '', 123]) assert.throws(() => buildPurchaseRequest({ ...input(), currency }), /currency/);
  await assert.rejects(evaluatePurchase(input(), { client: { async systemOne() { throw new Error('service unavailable'); } } }), /service unavailable/);
  for (const corrupt of [
    (answers) => { delete answers.Value; },
    (answers) => { answers.Value.score = 5; },
    (answers) => { answers.Value.confidence = NaN; },
    (answers) => { delete answers.Value.probabilities[0]; },
    (answers) => { answers.compatible_0.noul = 1.1; },
    (answers) => { answers.compatible_0 = { type: 'score', score: 1 }; },
  ]) await assert.rejects(evaluatePurchase(input(), { client: mockClient(corrupt) }), /Missing JEV|Malformed JEV/);
});
