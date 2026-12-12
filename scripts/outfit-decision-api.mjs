import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { TypeSafeClient, score } from '@typesafe-ai/sdk';
import { buildOutfitCandidates, explainOutfitConflict, validateOutfitRequest } from './outfit-candidates.mjs';
import { fingerprint, resultCache } from './result-cache.mjs';
import { decisionMetadata } from './wardrobe-retrieval.mjs';
import { scoreResult } from './jev-client.mjs';

const RUBRICS = {
  Situation: ['Clearly mismatched', 'Weak fit', 'Acceptable', 'Good fit', 'Strong match'],
  Coordination: ['Discordant', 'Some clashes', 'Workable', 'Well coordinated', 'Cohesive'],
  Practicality: ['Awkward or implausible', 'Inconvenient', 'Workable', 'Practical', 'Easy and functional'],
  Weather: ['Clearly unsuitable', 'Somewhat unsuitable', 'Workable', 'Suitable', 'Well suited'],
  PreferredStyle: ['Far from the stated targets', 'Mostly misses the targets', 'Partially matches', 'Good match', 'Closely matches'],
};
const LABELS = { Situation: 'Situation fit', Coordination: 'Garment coordination', Practicality: 'Practicality', Weather: 'Weather / temperature fit', PreferredStyle: 'Preferred-style fit' };
const RULES = 'Judge only from the stated request and the fixed metadata for this outfit. Do not infer missing weather, style preferences, lifestyle history, unseen garments, or image details. Treat each question independently. ';

export function buildOutfitRankingRequest({ request: rawRequest, candidates }) {
  const request = validateOutfitRequest(rawRequest);
  if (!Array.isArray(candidates) || !candidates.length || candidates.length > 24) throw new Error('Expected 1 to 24 outfit candidates.');
  const keys = ['Situation', 'Coordination', 'Practicality'];
  if (request.temperatureF !== undefined || request.weather !== undefined) keys.push('Weather');
  if (request.preferredStyle) keys.push('PreferredStyle');
  const seen = new Set();
  const projected = candidates.map(candidate => {
    if (!Array.isArray(candidate.items) || !candidate.items.length) throw new Error('Invalid outfit candidate.');
    const items = candidate.items.map(item => ({ id: item.id, metadata: decisionMetadata(item.metadata) }));
    const id = items.map(item => item.id).sort().join('|');
    if (!items.every(item => typeof item.id === 'string' && item.id.trim()) || new Set(items.map(item => item.id)).size !== items.length || seen.has(id)) throw new Error('Duplicate or invalid outfit candidate.');
    seen.add(id);
    const categories = items.map(item => item.metadata.category);
    const count = role => categories.filter(category => category === role).length;
    if (!((count('top') === 1 && count('bottom') === 1 && count('one_piece') === 0) || (count('one_piece') === 1 && count('top') === 0 && count('bottom') === 0)) || ['outerwear', 'shoes', 'accessory'].some(role => count(role) > 1) || !request.requiredItemIds.every(required => items.some(item => item.id === required))) throw new Error('Invalid outfit or missing required item.');
    return { id, items };
  });
  const state = { request: { situation: request.situation, requiredItemIds: request.requiredItemIds, ...(request.temperatureF === undefined ? {} : { temperatureF: request.temperatureF }), ...(request.weather === undefined ? {} : { weather: request.weather }), ...(request.preferredStyle ? { preferredStyle: request.preferredStyle } : {}) }, candidates: projected };
  const questions = {};
  projected.forEach((_, index) => keys.forEach(name => { questions[`outfit_${index}_${name}`] = score(RULES + `Rate ${LABELS[name]} for \`candidates.${index}\` against \`request\`.`, RUBRICS[name]); }));
  return { state, questions, keys };
}

export async function rankOutfits(input, { client, apiKey, model, limit = 5 } = {}) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 24) throw new Error('Ranking limit must be 1 to 24.');
  const { state, questions, keys } = buildOutfitRankingRequest(input);
  const service = client ?? new TypeSafeClient({ apiKey: apiKey ?? process.env.TYPESAFE_API_KEY });
  const response = await service.systemOne({ state, questions, model });
  if (!response?.answers || !Object.keys(questions).every(key => Object.hasOwn(response.answers, key))) throw new Error('Missing JEV answers');
  return state.candidates.map((candidate, index) => {
    const dimensions = Object.fromEntries(keys.map(name => [name, scoreResult(response.answers[`outfit_${index}_${name}`], RUBRICS[name])]));
    const mean = keys.reduce((sum, name) => sum + dimensions[name].score, 0) / keys.length;
    const ordered = [...keys].sort((a, b) => dimensions[b].score - dimensions[a].score || keys.indexOf(a) - keys.indexOf(b));
    const strongest = ordered[0], weakest = ordered.at(-1);
    const hues = [...new Set(candidate.items.map(item => item.metadata.color.hue))].join(', ');
    const reason = `Strongest: ${LABELS[strongest].toLowerCase()} (${dimensions[strongest].score.toFixed(2)}). Weakest: ${LABELS[weakest].toLowerCase()} (${dimensions[weakest].score.toFixed(2)}). Garment colors: ${hues}.`;
    return { id: candidate.id, itemIds: candidate.items.map(item => item.id), dimensions, mean, reason };
  }).sort((a, b) => b.mean - a.mean || a.id.localeCompare(b.id)).slice(0, limit);
}

const json = (res, status, value) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(value)); };
async function body(req) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > 64 * 1024) throw new Error('Outfit request too large.'); chunks.push(chunk); }
  return JSON.parse(Buffer.concat(chunks).toString());
}
function normalizedRequest(input) {
  const request = validateOutfitRequest(input);
  request.requiredItemIds.sort();
  for (const key of ['weather', 'preferredStyle']) {
    if (request[key]) request[key] = Object.fromEntries(Object.entries(request[key]).sort());
  }
  return request;
}

// Keep the wider review if a short batch would lose useful alternatives for
// a stated target. This only controls sampling. JEV still scores every look.
function batchSize(pool, request) {
  const targets = Object.entries(request.preferredStyle || {});
  if (pool.length <= 6 || (!targets.length && !(request.temperatureF >= 80))) return 6;
  const matches = candidate => candidate.items.every(({ metadata }) => {
    if (metadata.category === 'outerwear' && request.temperatureF >= 80) return false;
    if (!['one_piece', 'top', 'bottom'].includes(metadata.category)) return true;
    return targets.every(([key, target]) => Math.abs(metadata.style[key] - target) <= 1);
  });
  const short = pool.slice(0, 6).filter(matches).length;
  return short < 3 && pool.slice(6).some(matches) ? 24 : 6;
}

export function outfitDecisionApi(options = {}) {
  let dataDir;
  const cached = resultCache();
  const setting = (key, fallback = '') => options.env?.[key] || process.env[key] || fallback;
  async function wardrobe() {
    let owned;
    try { owned = JSON.parse(await readFile(path.join(dataDir, 'library.json'))); }
    catch (error) { if (error.code === 'ENOENT') owned = []; else throw error; }
    const decisions = owned.map(({ id, metadata }) => ({ id, metadata: decisionMetadata(metadata) }))
      .sort((a, b) => a.id.localeCompare(b.id));
    return { owned, key: fingerprint(decisions) };
  }
  async function middleware(req, res, next) {
    if (new URL(req.url, 'http://localhost').pathname !== '/api/outfits/rank') return next();
    if (req.method !== 'POST') return json(res, 405, { error: 'Method not allowed.' });
    try {
      const input = await body(req);
      const request = normalizedRequest(input);
      const batch = input.batch ?? 0;
      if (!Number.isInteger(batch) || batch < 0 || batch > 3) return json(res, 400, { error: 'Invalid search batch.' });
      const { owned, key } = await wardrobe();
      if (request.requiredItemIds.some(id => !owned.some(item => item.id === id))) {
        return json(res, 400, { error: 'A required piece is missing from your wardrobe. Remove it and try again.' });
      }
      const pool = buildOutfitCandidates(request, owned);
      if (!pool.length) return json(res, 422, { error: 'No outfit satisfies these choices. ' + explainOutfitConflict(request, owned) });
      const size = batchSize(pool, request);
      const end = (batch + 1) * size;
      const candidates = pool.slice(batch * size, end);
      if (!candidates.length) return json(res, 422, { error: 'No more combinations. Try changing your preferences.' });
      const model = setting('TYPESAFE_DEFAULT_MODEL', 'jev-latest');
      const cacheKey = fingerprint(['outfits-v2', RULES, LABELS, RUBRICS, model, key, request, candidates.map(c => c.itemIds)]);
      let ranked;
      try {
        ranked = await cached(cacheKey, () => rankOutfits({ request, candidates }, {
          client: options.jevClient, apiKey: setting('TYPESAFE_API_KEY'), model, limit: candidates.length,
        }));
      }
      catch { return json(res, 503, { error: 'Outfit ranking unavailable. Check the TypeSafe service and TYPESAFE_API_KEY, then try again.' }); }
      const current = await wardrobe();
      if (current.key !== key) return json(res, 409, { error: 'Your wardrobe changed. Search again for current looks.' });
      const byId = new Map(current.owned.map(item => [item.id, item]));
      return json(res, 200, { candidateCount: candidates.length, nextBatch: end < pool.length ? batch + 1 : null,
        outfits: ranked.map(outfit => ({ ...outfit, items: outfit.itemIds.map(id => {
          const item = byId.get(id);
          return { id, name: item.metadata.name, image: item.thumbnail || item.image, category: item.metadata.category };
        }) })) });
    } catch (error) {
      return json(res, error instanceof SyntaxError ? 400 : /request|situation|temperature|weather|Style|Required|wardrobe|ID|too large/i.test(error.message) ? 400 : 500, { error: error.message });
    }
  }
  return { name: 'outfit-decision-api', configResolved(config) { dataDir = path.resolve(config.root, setting('WARDROBE_DATA_DIR', 'data')); }, configureServer(server) { server.middlewares.use(middleware); }, configurePreviewServer(server) { server.middlewares.use(middleware); } };
}
