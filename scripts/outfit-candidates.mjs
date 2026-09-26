import { ordinal } from '../shared/garment-taxonomy.mjs';
import { decisionMetadata } from './wardrobe-retrieval.mjs';

export function validateOutfitRequest(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) throw new Error('An outfit request is required.');
  const situation = typeof request.situation === 'string' ? request.situation.trim() : '';
  if (typeof situation !== 'string' || !situation || situation.length > 160) throw new Error('Enter a short situation (up to 160 characters).');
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

const signature = items => items.map(item => item.id).sort().join('|');
const tokens = candidate => {
  const items = candidate.items;
  return new Set([
    ...items.map(item => `hue:${item.metadata.color.hue}`),
    ...items.map(item => `formality:${item.metadata.style.formality}`),
    ...items.map(item => `expression:${item.metadata.style.expression}`),
    `outerwear:${items.some(item => item.metadata.category === 'outerwear')}`,
  ]);
};

export function buildOutfitCandidates(rawRequest, ownedItems) {
  const request = validateOutfitRequest(rawRequest);
  if (!Array.isArray(ownedItems)) throw new Error('Owned wardrobe must be an array.');
  const ids = new Set();
  const roles = Object.fromEntries(['top', 'bottom', 'one_piece', 'outerwear', 'shoes', 'accessory'].map(role => [role, []]));
  for (const item of ownedItems) {
    if (typeof item?.id !== 'string' || !item.id.trim() || ids.has(item.id)) throw new Error('Owned wardrobe IDs must be unique and nonempty.');
    ids.add(item.id);
    const metadata = decisionMetadata(item.metadata);
    roles[metadata.category].push({ id: item.id, metadata });
  }
  for (const id of request.requiredItemIds) if (!ids.has(id)) throw new Error(`Required item ${id} is missing from the owned wardrobe.`);
  for (const group of Object.values(roles)) group.sort((a, b) => a.id.localeCompare(b.id));
  const required = new Set(request.requiredItemIds);
  const choices = group => [null, ...group];
  const all = new Map();
  const add = items => {
    const present = items.filter(Boolean);
    if (!request.requiredItemIds.every(id => present.some(item => item.id === id))) return;
    const temp = request.temperatureF;
    if (temp !== undefined) {
      const clothing = present.filter(item => ['top', 'bottom', 'one_piece', 'outerwear'].includes(item.metadata.category));
      if (temp >= 80 && clothing.some(item => ordinal.warmth[item.metadata.physical.warmth] >= ordinal.warmth.warm)) return;
      if (temp <= 50 && !clothing.some(item => ordinal.warmth[item.metadata.physical.warmth] >= ordinal.warmth.warm || item.metadata.category === 'outerwear')) return;
      if (temp <= 35 && !present.some(item => item.metadata.category === 'outerwear')) return;
    }
    const key = signature(present);
    if (!all.has(key)) all.set(key, { id: key, itemIds: present.map(item => item.id), items: present });
  };
  for (const top of roles.top) for (const bottom of roles.bottom) for (const outerwear of choices(roles.outerwear)) for (const shoes of choices(roles.shoes)) for (const accessory of choices(roles.accessory)) add([top, bottom, outerwear, shoes, accessory]);
  for (const onePiece of roles.one_piece) for (const outerwear of choices(roles.outerwear)) for (const shoes of choices(roles.shoes)) for (const accessory of choices(roles.accessory)) add([onePiece, outerwear, shoes, accessory]);
  const remaining = [...all.values()].sort((a, b) => a.id.localeCompare(b.id));
  if (remaining.length <= 24) return remaining;
  const selected = [], seen = new Set();
  while (selected.length < 24) {
    let best = 0, gain = -1;
    for (let i = 0; i < remaining.length; i++) {
      const next = [...tokens(remaining[i])].filter(token => !seen.has(token)).length;
      if (next > gain) { gain = next; best = i; }
    }
    const [candidate] = remaining.splice(best, 1);
    selected.push(candidate);
    for (const token of tokens(candidate)) seen.add(token);
  }
  return selected;
}
