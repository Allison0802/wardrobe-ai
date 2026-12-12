import { ordinal } from '../shared/garment-taxonomy.mjs';
import { decisionMetadata } from './wardrobe-retrieval.mjs';

export function validateOutfitRequest(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('An outfit request is required.');
  const situation = typeof request.situation === 'string' ? request.situation.trim() : '';
  if (!situation || situation.length > 160) throw new Error('Enter a short situation (up to 160 characters).');
  const temperatureF = request.temperatureF;
  if (temperatureF !== undefined && (typeof temperatureF !== 'number' || !Number.isFinite(temperatureF) || temperatureF < -40 || temperatureF > 140)) throw new Error('Enter a valid temperature in °F.');
  const weather = request.weather;
  if (weather !== undefined && (typeof weather !== 'object' || !weather || Array.isArray(weather) || !['condition', 'note'].every(key => weather[key] === undefined || typeof weather[key] === 'string') || Object.keys(weather).some(key => !['condition', 'note'].includes(key)) || JSON.stringify(weather).length > 240)) throw new Error('Enter a short weather selection or note.');
  const weatherValue = weather && Object.fromEntries(Object.entries(weather).filter(([, value]) => value.trim()).map(([key, value]) => [key, value.trim()]));
  const preferredStyle = request.preferredStyle || {};
  if (typeof preferredStyle !== 'object' || Array.isArray(preferredStyle) || Object.entries(preferredStyle).some(([key, value]) => !['structure', 'expression', 'formality'].includes(key) || !Number.isInteger(value) || value < 1 || value > 5)) throw new Error('Style targets must be integers from 1 to 5.');
  const requiredItemIds = request.requiredItemIds || [];
  if (!Array.isArray(requiredItemIds) || requiredItemIds.some(id => typeof id !== 'string' || !id.trim())) throw new Error('Required wardrobe items must be valid IDs.');
  return { situation, ...(temperatureF === undefined ? {} : { temperatureF }), ...(weatherValue && Object.keys(weatherValue).length ? { weather: weatherValue } : {}), ...(Object.keys(preferredStyle).length ? { preferredStyle } : {}), requiredItemIds: [...new Set(requiredItemIds)] };
}

const roleNames = ['top', 'bottom', 'one_piece', 'outerwear', 'shoes', 'accessory'];
const signature = items => items.map(item => item.id).sort().join('|');
const isWarm = item => ordinal.warmth[item.metadata.physical.warmth] >= ordinal.warmth.warm;

function prepare(rawRequest, ownedItems) {
  const request = validateOutfitRequest(rawRequest);
  if (!Array.isArray(ownedItems)) throw new Error('Owned wardrobe must be an array.');
  const roles = Object.fromEntries(roleNames.map(role => [role, []]));
  const byId = new Map();
  for (const item of ownedItems) {
    if (typeof item?.id !== 'string' || !item.id.trim() || byId.has(item.id)) throw new Error('Owned wardrobe IDs must be unique and nonempty.');
    const projected = { id: item.id, metadata: decisionMetadata(item.metadata) };
    byId.set(item.id, projected);
    roles[projected.metadata.category].push(projected);
  }
  const required = {};
  for (const id of request.requiredItemIds) {
    const item = byId.get(id);
    if (!item) throw new Error(`Required item ${id} is missing from the owned wardrobe.`);
    const role = item.metadata.category;
    if (required[role]) return { request, roles, conflict: 'Only one piece from each clothing category can be used in an outfit. Remove one of the required pieces.' };
    required[role] = item;
  }
  if (required.one_piece && (required.top || required.bottom)) return { request, roles, conflict: 'A one-piece cannot be combined with a required top or bottom. Remove one of those required pieces.' };
  for (const role of roleNames) {
    roles[role].sort((a, b) => a.id.localeCompare(b.id));
    if (required[role]) roles[role] = [required[role]];
    if (request.temperatureF >= 80 && ['top', 'bottom', 'one_piece', 'outerwear'].includes(role)) roles[role] = roles[role].filter(item => !isWarm(item));
    if (required[role] && !roles[role].length) return { request, roles, conflict: 'A required piece is too warm for the selected temperature. Remove it or change the temperature.' };
  }
  return { request, roles, required };
}

function generate(prepared) {
  const { request, roles, required } = prepared;
  if (prepared.conflict) return [];
  const allowPair = !required.one_piece;
  const allowOne = !required.top && !required.bottom;
  const outer = required.outerwear ? roles.outerwear : [null, ...roles.outerwear];
  const shoes = required.shoes ? roles.shoes : [null, ...roles.shoes];
  const accessories = required.accessory ? roles.accessory : [null, ...roles.accessory];
  if (request.temperatureF <= 50 && !outer.some(Boolean)) {
    for (const role of ['top', 'bottom', 'one_piece']) roles[role].sort((a, b) => Number(isWarm(b)) - Number(isWarm(a)) || a.id.localeCompare(b.id));
  }
  const bases = [];
  // Diagonal traversal covers different tops and bottoms before filling out pairs.
  const pairCount = allowPair ? roles.top.length * roles.bottom.length : 0;
  const oneCount = allowOne ? roles.one_piece.length : 0;
  const totalBases = pairCount + oneCount;
  const exhaustive = totalBases * outer.length * shoes.length * accessories.length <= 2000;
  const baseLimit = exhaustive ? totalBases : 256;
  let pairIndex = 0, oneIndex = 0;
  while (bases.length < baseLimit && (pairIndex < pairCount || oneIndex < oneCount)) {
    if (oneIndex < oneCount) bases.push([roles.one_piece[oneIndex++]]);
    if (bases.length >= baseLimit) break;
    if (pairIndex < pairCount) {
      const row = Math.floor(pairIndex / roles.top.length);
      const col = pairIndex % roles.top.length;
      bases.push([roles.top[col], roles.bottom[(col + row) % roles.bottom.length]]);
      pairIndex++;
    }
  }
  const legal = (base, layer) => {
    if (request.temperatureF <= 35 && !layer) return false;
    if (request.temperatureF <= 50 && !layer && !base.some(isWarm)) return false;
    return true;
  };
  const feasibleBases = bases.filter(base => outer.some(layer => legal(base, layer)));
  const candidates = new Map();
  const add = (base, layer, shoe, accessory) => {
    if (!legal(base, layer)) return;
    const items = [...base, layer, shoe, accessory].filter(Boolean);
    const id = signature(items);
    candidates.set(id, { id, itemIds: items.map(item => item.id), items });
  };
  if (exhaustive) {
    for (const base of feasibleBases) for (const layer of outer) for (const shoe of shoes) for (const accessory of accessories) add(base, layer, shoe, accessory);
  } else {
    // Choose bases first; cap optional combinations independently of closet size.
    const selectedBases = diversify(feasibleBases.map(items => ({ id: signature(items), items })), 24);
    for (let i = 0; i < selectedBases.length; i++) {
      const base = selectedBases[i].items;
      for (let j = 0; j < 48; j++) {
        const layer = outer[(i + j) % outer.length];
        const shoe = shoes[(i + j) % shoes.length];
        const accessory = accessories[(i + j + Math.floor(j / shoes.length)) % accessories.length];
        add(base, layer, shoe, accessory);
        add(base, outer[0], shoe, accessories[0]);
        add(base, layer, shoes[0], accessories[0]);
        add(base, outer[0], shoes[0], accessory);
      }
      // Ensure cold requests find a feasible layer even when sampling wraps badly.
      const layer = outer.find(layer => legal(base, layer));
      add(base, layer, shoes[0], accessories[0]);
    }
  }
  const all = [...candidates.values()].sort((a, b) => a.id.localeCompare(b.id));
  return diversify(all, 24);
}

function diversify(candidates, limit) {
  const remaining = candidates.map(candidate => {
    const categories = candidate.items.map(item => item.metadata.category);
    const markers = [categories.includes('one_piece') ? 'one-piece' : 'separates', categories.includes('outerwear') ? 'layered' : 'unlayered'];
    const styleMarkers = new Set(candidate.items.flatMap(item => [`hue:${item.metadata.color.hue}`, `formality:${item.metadata.style.formality}`]));
    return { candidate, markers, styleMarkers: [...styleMarkers] };
  });
  const selected = [], uses = new Map(), features = new Map();
  while (selected.length < limit && remaining.length) {
    let best = 0, bestScore = -Infinity;
    for (let i = 0; i < remaining.length; i++) {
      const { candidate, markers, styleMarkers } = remaining[i];
      const score = candidate.items.reduce((sum, item) => sum + 1 / (1 + (uses.get(item.id) || 0)), 0) / Math.sqrt(candidate.items.length)
        + markers.reduce((sum, marker) => sum + 1 / (1 + (features.get(marker) || 0)), 0)
        + styleMarkers.reduce((sum, marker) => sum + 0.5 / (1 + (features.get(marker) || 0)), 0);
      if (score > bestScore) { bestScore = score; best = i; }
    }
    const [{ candidate, markers, styleMarkers }] = remaining.splice(best, 1);
    selected.push(candidate);
    for (const marker of [...markers, ...styleMarkers]) features.set(marker, (features.get(marker) || 0) + 1);
    for (const item of candidate.items) uses.set(item.id, (uses.get(item.id) || 0) + 1);
  }
  return selected;
}

export function buildOutfitCandidates(request, ownedItems) {
  return generate(prepare(request, ownedItems));
}

export function explainOutfitConflict(request, ownedItems) {
  const prepared = prepare(request, ownedItems);
  if (prepared.conflict) return prepared.conflict;
  if (generate(prepared).length) return '';
  const { roles } = prepared;
  if ((prepared.required.top || prepared.required.bottom) && (!roles.top.length || !roles.bottom.length)) return 'The required top or bottom needs a matching bottom or top. Add the missing piece or remove the requirement.';
  if (prepared.required.one_piece && !roles.one_piece.length) return 'The required one-piece cannot be used at the selected temperature. Change the temperature or remove the requirement.';
  if (!roles.one_piece.length && (!roles.top.length || !roles.bottom.length)) return 'Add a one-piece or both a top and a bottom that suit the selected temperature.';
  if (prepared.request.temperatureF <= 35 && !roles.outerwear.length) return 'The selected temperature needs an outer layer. Add one or change the temperature.';
  if (prepared.request.temperatureF <= 50) return 'The selected temperature needs a warm piece or an outer layer. Add one or change the temperature.';
  return 'No outfit can use those required pieces together. Remove a required piece or change the temperature.';
}
