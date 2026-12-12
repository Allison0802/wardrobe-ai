// Local, deterministic comparison; no provider calls. Run: node scripts/benchmark-outfits.mjs
import { performance } from 'node:perf_hooks';
import { buildOutfitCandidates } from './outfit-candidates.mjs';
import { buildOutfitRankingRequest } from './outfit-decision-api.mjs';

const subcategory = { top: 'shirt', bottom: 'trousers', one_piece: 'dress', outerwear: 'jacket', shoes: 'sneakers', accessory: 'bag' };
const hues = ['blue', 'red', 'green', 'yellow', 'purple'];
function item(role, index) {
  return { id: `${role}-${String(index).padStart(2, '0')}`, metadata: {
    category: role, subcategory: subcategory[role],
    color: { hue: hues[index % hues.length], accent_hues: [], saturation: 'moderate', value: 'medium' },
    style: { structure: 1 + index % 5, expression: 1 + index % 5, formality: 1 + index % 5 },
    physical: { fit: ['shoes', 'accessory'].includes(role) ? 'not_applicable' : 'regular', material: ['cotton_like'], texture: [], pattern: 'solid', length: ['shoes', 'accessory'].includes(role) ? 'not_applicable' : 'hip', warmth: index % 3 === 0 ? 'warm' : 'medium' },
  } };
}
const closet = Object.entries({ top: 20, bottom: 12, one_piece: 6, outerwear: 6, shoes: 8, accessory: 10 }).flatMap(([role, count]) => Array.from({ length: count }, (_, i) => item(role, i)));
const scenarios = [
  ['everyday', { situation: 'Everyday' }, closet],
  ['formal', { situation: 'Formal', preferredStyle: { formality: 5 } }, closet],
  ['hot', { situation: 'Everyday', temperatureF: 90 }, closet],
  ['cold', { situation: 'Everyday', temperatureF: 30 }, closet],
  ['required-piece', { situation: 'Everyday', requiredItemIds: ['outerwear-01'] }, closet],
  ['sparse', { situation: 'Everyday' }, [item('top', 0), item('bottom', 0), item('one_piece', 0), item('shoes', 0)]],
];
function describe(candidates, request) {
  const { state, questions } = buildOutfitRankingRequest({ request, candidates });
  const pieces = candidates.flatMap(candidate => candidate.items);
  return {
    candidates: candidates.length, questions: Object.keys(questions).length,
    payloadBytes: Buffer.byteLength(JSON.stringify({ state, questions })),
    distinctPieces: new Set(pieces.map(piece => piece.id)).size,
    bases: new Set(candidates.map(candidate => candidate.items.filter(piece => ['top', 'bottom', 'one_piece'].includes(piece.metadata.category)).map(piece => piece.id).join('+'))).size,
    onePieceLooks: candidates.filter(candidate => candidate.items.some(piece => piece.metadata.category === 'one_piece')).length,
    layeredLooks: candidates.filter(candidate => candidate.items.some(piece => piece.metadata.category === 'outerwear')).length,
    formalLooks: candidates.filter(candidate => candidate.items.filter(piece => ['top', 'bottom', 'one_piece'].includes(piece.metadata.category)).every(piece => piece.metadata.style.formality >= 4)).length,
  };
}
for (const [name, request, owned] of scenarios) {
  const timings = [];
  let candidates;
  for (let i = 0; i < 5; i++) {
    const started = performance.now();
    candidates = buildOutfitCandidates(request, owned);
    timings.push(Number((performance.now() - started).toFixed(2)));
  }
  const six = describe(candidates.slice(0, 6), request);
  const twentyFour = describe(candidates, request);
  console.log(JSON.stringify({ scenario: name, six, twentyFour, generationMs: timings, medianMs: [...timings].sort((a, b) => a - b)[2] }));
}
