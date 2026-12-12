import test from 'node:test';
import assert from 'node:assert/strict';
import { buildOutfitCandidates, explainOutfitConflict } from '../scripts/outfit-candidates.mjs';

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

test('small closets match an independent exhaustive oracle across constraints', () => {
  const owned = [...wardrobe(), item('hot-top', 'top', 'warm'), item('bottom-2', 'bottom')];
  const groups = Object.fromEntries(Object.keys(subcategory).map(role => [role, owned.filter(piece => piece.metadata.category === role)]));
  const optional = role => [null, ...groups[role]];
  const exhaustive = input => {
    const results = [];
    const bases = [...groups.one_piece.map(piece => [piece]), ...groups.top.flatMap(top => groups.bottom.map(bottom => [top, bottom]))];
    for (const base of bases) for (const layer of optional('outerwear')) for (const shoe of optional('shoes')) for (const bag of optional('accessory')) {
      const pieces = [...base, layer, shoe, bag].filter(Boolean);
      if (!(input.requiredItemIds || []).every(id => pieces.some(piece => piece.id === id))) continue;
      const clothes = pieces.filter(piece => ['top', 'bottom', 'one_piece', 'outerwear'].includes(piece.metadata.category));
      if (input.temperatureF >= 80 && clothes.some(piece => ['warm', 'very_warm'].includes(piece.metadata.physical.warmth))) continue;
      if (input.temperatureF <= 50 && !clothes.some(piece => ['warm', 'very_warm'].includes(piece.metadata.physical.warmth) || piece.metadata.category === 'outerwear')) continue;
      if (input.temperatureF <= 35 && !layer) continue;
      results.push(pieces.map(piece => piece.id).sort().join('|'));
    }
    return results.sort();
  };
  for (const temperatureF of [undefined, 30, 50, 51, 80, 90]) for (const requiredItemIds of [[], ['top'], ['coat'], ['dress', 'top'], ['shoes', 'bag'], ['top', 'hot-top']]) {
    const input = { ...request, temperatureF, requiredItemIds };
    const expected = exhaustive(input);
    const actual = buildOutfitCandidates(input, owned).map(candidate => candidate.id);
    assert.ok(actual.every(id => expected.includes(id)));
    assert.equal(actual.length, Math.min(24, expected.length));
    if (expected.length <= 24) assert.deepEqual([...actual].sort(), expected);
  }
});

test('finds a sole feasible outfit and gives actionable conflicts', () => {
  const sparse = [item('t', 'top'), item('b', 'bottom'), item('c', 'outerwear', 'warm')];
  const input = { ...request, temperatureF: 30, requiredItemIds: ['t', 'b', 'c'] };
  assert.deepEqual(buildOutfitCandidates(input, sparse).map(candidate => candidate.itemIds), [['t', 'b', 'c']]);
  assert.equal(explainOutfitConflict(input, sparse), '');
  assert.match(explainOutfitConflict({ ...request, temperatureF: 30 }, sparse.slice(0, 2)), /outer layer/i);
  assert.match(explainOutfitConflict({ ...request, requiredItemIds: ['top', 'dress'] }, wardrobe()), /one-piece/i);
  assert.match(explainOutfitConflict({ ...request, temperatureF: 90, requiredItemIds: ['coat'] }, wardrobe()), /too warm/i);
  assert.match(explainOutfitConflict(request, []), /one-piece.*top.*bottom/i);
  assert.match(explainOutfitConflict({ ...request, requiredItemIds: ['top'] }, [item('top', 'top'), item('dress', 'one_piece')]), /missing piece/i);
});

test('small shortlists diversify bases and large optional groups remain available', () => {
  const pieces = [item('t1', 'top'), item('t2', 'top'), item('b', 'bottom'), item('d', 'one_piece'), item('c', 'outerwear'), item('s', 'shoes')];
  const first = buildOutfitCandidates(request, pieces).slice(0, 6);
  assert.ok(first.some(candidate => candidate.itemIds.includes('d')));
  assert.ok(first.some(candidate => candidate.itemIds.includes('t1') || candidate.itemIds.includes('t2')));
  assert.ok(first.some(candidate => candidate.itemIds.includes('c')));
  assert.ok(first.some(candidate => !candidate.itemIds.includes('c')));
  const many = [item('t', 'top'), item('b', 'bottom'), ...Array.from({ length: 2001 }, (_, i) => item(`s${i.toString().padStart(4, '0')}`, 'shoes'))];
  assert.equal(buildOutfitCandidates(request, many).length, 24);
});

test('rare colors and independent optional roles survive bounded selection', () => {
  const dresses = [...Array.from({ length: 25 }, (_, i) => item(`dress-${String(i).padStart(2, '0')}`, 'one_piece', 'medium', 'blue')), item('dress-25', 'one_piece', 'medium', 'red')];
  assert.ok(buildOutfitCandidates(request, dresses).some(candidate => candidate.itemIds.includes('dress-25')));
  const pieces = [item('dress', 'one_piece'), ...Array.from({ length: 45 }, (_, i) => item(`coat-${i}`, 'outerwear')), ...Array.from({ length: 45 }, (_, i) => item(`shoe-${i}`, 'shoes'))];
  const candidates = buildOutfitCandidates(request, pieces);
  assert.ok(candidates.some(candidate => candidate.items.some(piece => piece.metadata.category === 'shoes') && !candidate.items.some(piece => piece.metadata.category === 'outerwear')));
});
