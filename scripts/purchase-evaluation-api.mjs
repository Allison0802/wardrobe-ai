import { randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { GoogleGenAI } from '@google/genai';
import { analyzeGarments } from './gemini-garment-analysis.mjs';
import { normalizeUploadedImage, cropNormalizedImage } from './image-normalization.mjs';
import { validateGarmentMetadata, validateGarmentPatch, GarmentValidationError } from '../shared/garment-taxonomy.mjs';
import { findSimilarOwned, findCompatibilityContext } from './wardrobe-retrieval.mjs';
import { evaluatePurchase } from './jev-client.mjs';

const ROOT = '/api/purchase';
const UUID = '[a-f0-9-]{36}';
const json = (res, status, value) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(value));
};
async function body(req) {
  const chunks = []; let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 25 * 1024 * 1024) throw Object.assign(new Error('Image request too large'), { status: 413 });
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString());
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw Object.assign(new Error('Expected a JSON object'), { status: 400 }); }
}

export function purchaseEvaluationApi(options = {}) {
  let dataDir, candidatesDir;
  const setting = (key, fallback = '') => options.env?.[key] || process.env[key] || fallback;
  async function middleware(req, res, next) {
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith(`${ROOT}/`)) return next();
    try {
      const asset = url.pathname.match(new RegExp(`^${ROOT}/assets/(${UUID})/crop.webp$`));
      if (asset && req.method === 'GET') {
        const bytes = await readFile(path.join(candidatesDir, asset[1], 'crop.webp'));
        res.setHeader('Content-Type', 'image/webp');
        res.setHeader('Cache-Control', 'no-store');
        return res.end(bytes);
      }
      if (url.pathname === `${ROOT}/candidates` && req.method === 'POST') {
        if (!setting('GEMINI_API_KEY') && !options.geminiClient) return json(res, 503, { error: 'Photo analysis unavailable: configure GEMINI_API_KEY.' });
        const input = await body(req);
        const match = typeof input.imageDataUrl === 'string' && input.imageDataUrl.match(/^data:([^;]*);base64,(.+)$/s);
        if (!match || typeof input.filename !== 'string') return json(res, 400, { error: 'An image and filename are required.' });
        const original = Buffer.from(match[2], 'base64');
        let normalized;
        try { normalized = await normalizeUploadedImage({ bytes: original, filename: input.filename, mimeType: match[1] }); }
        catch (error) { return json(res, 400, { error: error.message }); }
        const metadata = await analyzeGarments({ imageBytes: normalized.bytes, mimeType: normalized.mimeType, model: setting('GEMINI_VISION_MODEL', 'gemini-3.1-flash-lite') }, options.geminiClient || new GoogleGenAI({ apiKey: setting('GEMINI_API_KEY') }));
        const sourceId = randomUUID();
        const sourceDir = path.join(dataDir, 'purchase-sources', sourceId);
        await mkdir(sourceDir, { recursive: true });
        await writeFile(path.join(sourceDir, `original.${normalized.sourceType}`), original);
        await writeFile(path.join(sourceDir, 'normalized.webp'), normalized.bytes);
        const candidates = [];
        for (const garment of metadata) {
          const id = randomUUID();
          const dir = path.join(candidatesDir, id);
          await mkdir(dir, { recursive: true });
          await writeFile(path.join(dir, 'crop.webp'), await cropNormalizedImage(normalized.bytes, garment.bounding_box));
          const candidate = { id, metadata: garment, cropAssetUrl: `${ROOT}/assets/${id}/crop.webp` };
          await writeFile(path.join(dir, 'candidate.json'), JSON.stringify({ ...candidate, sourceId }));
          candidates.push(candidate);
        }
        return json(res, 201, { candidates });
      }
      if (url.pathname === `${ROOT}/evaluate` && req.method === 'POST') {
        const input = await body(req);
        if (typeof input.candidateId !== 'string' || !new RegExp(`^${UUID}$`).test(input.candidateId)) return json(res, 400, { error: 'Select a detected garment before evaluation.' });
        const saved = JSON.parse(await readFile(path.join(candidatesDir, input.candidateId, 'candidate.json')));
        const patch = input.metadata === undefined ? {} : validateGarmentPatch(input.metadata);
        const merged = { ...saved.metadata, ...patch };
        for (const group of ['color', 'style', 'physical']) if (patch[group]) merged[group] = { ...saved.metadata[group], ...patch[group] };
        const candidate = validateGarmentMetadata(merged);
        if (!Number.isFinite(input.askingPrice) || input.askingPrice <= 0 || typeof input.currency !== 'string' || !/^[A-Z]{3}$/.test(input.currency)) return json(res, 400, { error: 'Enter a positive asking price and a three-letter currency code.' });
        let owned;
        try { owned = JSON.parse(await readFile(path.join(dataDir, 'library.json'))); }
        catch (error) { if (error.code === 'ENOENT') owned = []; else throw error; }
        const similarItems = findSimilarOwned(candidate, owned);
        const compatibilityItems = findCompatibilityContext(candidate, owned);
        let result;
        try { result = await evaluatePurchase({ candidate, askingPrice: input.askingPrice, currency: input.currency, similarItems, compatibilityItems }, { client: options.jevClient, apiKey: setting('TYPESAFE_API_KEY') }); }
        catch { return json(res, 503, { error: 'Purchase evaluation unavailable. Check the TypeSafe service and TYPESAFE_API_KEY, then try again.' }); }
        // Display fields are joined only after JEV returns; they never enter its request.
        const display = (item) => {
          const record = owned.find(record => record.id === item.id);
          return { ...item, name: record.metadata.name, image: record.image };
        };
        return json(res, 200, { ...result, closestItems: result.closestItems.map(display), compatibility: { ...result.compatibility, items: result.compatibility.items.map(display) } });
      }
      return json(res, 404, { error: 'Purchase route not found.' });
    } catch (error) {
      return json(res, error.status || (error instanceof GarmentValidationError ? 400 : error.code === 'ENOENT' ? 404 : 500), { error: error instanceof GarmentValidationError ? error.message : error.code === 'ENOENT' ? 'Candidate or crop not found.' : 'Purchase request failed.' });
    }
  }
  return {
    name: 'purchase-evaluation-api',
    async configResolved(config) {
      dataDir = path.resolve(config.root, setting('WARDROBE_DATA_DIR', 'data'));
      candidatesDir = path.join(dataDir, 'purchase-candidates');
      await mkdir(candidatesDir, { recursive: true });
    },
    configureServer(server) { server.middlewares.use(middleware); },
    configurePreviewServer(server) { server.middlewares.use(middleware); },
  };
}
