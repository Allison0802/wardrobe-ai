import { randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, readdir, rm, stat, writeFile } from "node:fs/promises";
import { atomicJson, withWardrobeWrite } from "./wardrobe-storage.mjs";
import path from "node:path";
import sharp from "sharp";
import { GoogleGenAI } from "@google/genai";
import { cachedAnalyzeGarments } from "./gemini-garment-analysis.mjs";
import { buildOutfitCandidates, validateOutfitRequest } from "./outfit-candidates.mjs";
import { cropNormalizedImage, normalizeUploadedImage } from "./image-normalization.mjs";
import { GarmentValidationError, validateGarmentMetadata, validateGarmentPatch } from "../shared/garment-taxonomy.mjs";

const API_ROOT = "/api/import/jobs";
const ASSET_ROOT = "/api/import/assets";
const LIBRARY_ASSET_ROOT = "/api/import/library";
const STAGES = new Set(["crop", "garment", "modeled"]);
const DECISIONS = new Set(["approve", "reject"]);
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

function json(res, status, value) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(value));
}

async function body(req, limit = 25 * 1024 * 1024) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw Object.assign(new Error("Request body too large"), { status: 413 });
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw Object.assign(new Error("Expected a JSON request body"), { status: 400 }); }
}

function publicJob(job) {
  const copy = structuredClone(job);
  delete copy.internal;
  return copy;
}

function mergeMetadata(metadata, patch) {
  const merged = { ...metadata, ...patch };
  for (const key of ["color", "style", "physical"]) {
    if (patch[key]) merged[key] = { ...metadata[key], ...patch[key] };
  }
  return validateGarmentMetadata(merged);
}

function decodeImage(input) {
  const raw = input.imageDataUrl || input.imageBase64;
  if (!raw || typeof raw !== "string") throw Object.assign(new Error("imageDataUrl or imageBase64 is required"), { status: 400 });
  const match = raw.match(/^data:([^;]+);base64,(.+)$/s);
  const mime = match?.[1] || input.mimeType || "";
  const data = Buffer.from(match?.[2] || raw, "base64");
  if (!data.length) throw Object.assign(new Error("Image payload is empty"), { status: 400 });
  return { data, mime, filename: input.filename || input.name || "" };
}

async function normalizeImage(bytes) {
  return sharp(bytes).rotate().toColorspace("srgb").png().toBuffer();
}

function chooseChromaKey(primary = "#808080") {
  const value = HEX_COLOR.test(primary) ? primary : "#808080";
  const source = [1, 3, 5].map((offset) => Number.parseInt(value.slice(offset, offset + 2), 16));
  const candidates = [[0, 255, 0], [255, 0, 255], [0, 255, 255]];
  const selected = candidates.sort((a, b) => {
    const distance = (color) => color.reduce((total, channel, index) => total + ((channel - source[index]) ** 2), 0);
    return distance(b) - distance(a);
  })[0];
  return `#${selected.map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;
}

export function buildGarmentPrompt(metadata = {}, chromaKey = "#00ff00") {
  const name = metadata.name || "clothing item";
  const category = metadata.category || metadata.part || "wardrobe item";
  const primary = typeof metadata.color === "string" ? metadata.color : metadata.color?.hue || "the exact visible color";
  const secondary = metadata.secondaryColor ? ` with distinct secondary color ${metadata.secondaryColor}` : metadata.color?.accent_hues?.length ? ` with distinct accents ${metadata.color.accent_hues.join(", ")}` : "";
  const details = metadata.physical ? `${metadata.physical.pattern} pattern, ${metadata.physical.material.join(", ")} material, ${metadata.physical.texture.join(", ")} texture` : Array.isArray(metadata.tags) && metadata.tags.length
    ? metadata.tags.join(", ")
    : "all visible construction and design details";

  return `Use case: background-extraction
Asset type: ecommerce catalog product cutout source

Input image: The reference photograph shows the exact garment, either by itself or worn by a person. Use it only to identify and reconstruct the garment.

Primary request: Reconstruct ONLY the complete empty ${name} (${category}) as a clean, front-facing ecommerce catalog product photograph. If a wearer is present, remove them. Remove every other garment, object, and background element. Show the complete item naturally arranged and symmetrical, with no person, body, mannequin, or hanger visible.

Garment fidelity: Preserve the reference garment's exact primary color ${primary}${secondary}, material and texture, silhouette, neckline, sleeves, fastenings, pattern, and distinctive details (${details}). Preserve any clearly legible existing graphic or logo exactly, but do not invent or reinterpret uncertain logos, text, pockets, seams, hardware, colors, or decoration.

Composition: Centered straight-on product view. Keep the entire garment inside the frame with generous, even padding on every side. No cropping or truncation.

Background: Perfectly flat, absolutely uniform solid ${chromaKey} chroma-key color, edge-to-edge. No shadows, gradient, texture, vignette, floor, horizon, reflection, or lighting variation.

Lighting: Neutral diffuse product lighting contained on the garment only.

Avoid: person, body, skin, hair, mannequin, hanger, props, other garments, retail tags, cast shadow, contact shadow, reflection, watermark, caption, border, background variation, or chroma spill.

Critical: Use no ${chromaKey} anywhere in the garment. Produce exactly one complete garment with a crisp, separable outer silhouette.`;
}

function cleanupTolerance(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(18, Math.min(110, Math.round(parsed))) : 46;
}

function removeKeyedSpill(data, index, keyedChannels, neutralLevel) {
  let remaining = Math.ceil(keyedChannels.reduce((total, channel) => total + data[index + channel], 0) - (neutralLevel * keyedChannels.length));
  let active = keyedChannels.filter((channel) => data[index + channel] > 0);
  while (remaining > 0 && active.length) {
    const share = Math.ceil(remaining / active.length);
    const next = [];
    for (const channel of active) {
      const reduction = Math.min(data[index + channel], share, remaining);
      data[index + channel] -= reduction;
      remaining -= reduction;
      if (data[index + channel] > 0) next.push(channel);
    }
    active = next;
  }
}

export async function processChromaBackground(bytes, key, options = {}) {
  const tolerance = cleanupTolerance(options.tolerance);
  const feather = 80;
  const target = [1, 3, 5].map((offset) => Number.parseInt(key.slice(offset, offset + 2), 16));
  const keyedChannels = target.map((channel, index) => channel > 200 ? index : null).filter((index) => index !== null);
  const neutralChannels = target.map((channel, index) => channel < 55 ? index : null).filter((index) => index !== null);
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let index = 0; index < data.length; index += 4) {
    const distance = Math.sqrt(
      ((data[index] - target[0]) ** 2)
      + ((data[index + 1] - target[1]) ** 2)
      + ((data[index + 2] - target[2]) ** 2),
    );
    if (distance <= tolerance) {
      data[index] = 0;
      data[index + 1] = 0;
      data[index + 2] = 0;
      data[index + 3] = 0;
    } else {
      if (distance < tolerance + feather) data[index + 3] = Math.round(data[index + 3] * ((distance - tolerance) / feather));
      const keyedLevel = keyedChannels.reduce((total, channel) => total + data[index + channel], 0) / keyedChannels.length;
      const neutralLevel = neutralChannels.reduce((total, channel) => total + data[index + channel], 0) / neutralChannels.length;
      const spill = Math.max(0, keyedLevel - neutralLevel);
      if (spill > 0) {
        const spillAlpha = Math.max(0, 1 - (Math.max(0, spill - 4) / 150));
        data[index + 3] = Math.round(data[index + 3] * spillAlpha);
        removeKeyedSpill(data, index, keyedChannels, neutralLevel);
      }
      if (data[index + 3] <= 8) {
        data[index] = 0;
        data[index + 1] = 0;
        data[index + 2] = 0;
        data[index + 3] = 0;
      }
    }
  }
  for (let index = 0; index < data.length; index += 4) {
    if (data[index + 3] === 0) continue;
    const keyedLevel = keyedChannels.reduce((total, channel) => total + data[index + channel], 0) / keyedChannels.length;
    const neutralLevel = neutralChannels.reduce((total, channel) => total + data[index + channel], 0) / neutralChannels.length;
    const residualSpill = Math.max(0, keyedLevel - neutralLevel);
    if (residualSpill > 0) {
      removeKeyedSpill(data, index, keyedChannels, neutralLevel);
    }
  }
  const keyedOutput = await sharp(data, { raw: info }).png().toBuffer();
  const framedOutput = await frameTransparentGarment(keyedOutput);
  const { data: framedData, info: framedInfo } = await sharp(framedOutput).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  for (let index = 0; index < framedData.length; index += 4) {
    if (framedData[index + 3] === 0) continue;
    const keyedLevel = keyedChannels.reduce((total, channel) => total + framedData[index + channel], 0) / keyedChannels.length;
    const neutralLevel = neutralChannels.reduce((total, channel) => total + framedData[index + channel], 0) / neutralChannels.length;
    const residualSpill = Math.max(0, keyedLevel - neutralLevel);
    if (residualSpill <= 0) continue;
    removeKeyedSpill(framedData, index, keyedChannels, neutralLevel);
  }
  const output = await sharp(framedData, { raw: framedInfo }).png().toBuffer();
  const verification = await verifyNoChromaSpill(output, key);
  return { bytes: output, verification, tolerance };
}

export async function removeChromaBackground(bytes, key, options = {}) {
  const result = await processChromaBackground(bytes, key, options);
  if (options.strict !== false && result.verification.contaminatedPixels > 1) {
    throw new Error(`Background cleanup left ${result.verification.contaminatedPixels} chroma-contaminated pixels`);
  }
  return result.bytes;
}

export async function frameTransparentGarment(bytes, canvasSize = 1024, occupancy = 0.88) {
  const { data, info } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let minX = info.width;
  let minY = info.height;
  let maxX = -1;
  let maxY = -1;
  for (let index = 0, pixel = 0; index < data.length; index += 4, pixel += 1) {
    if (data[index + 3] <= 8) continue;
    const x = pixel % info.width;
    const y = Math.floor(pixel / info.width);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  if (maxX < minX || maxY < minY) throw new Error("Background removal did not leave a visible garment");

  const trimmed = await sharp(data, { raw: info })
    .extract({ left: minX, top: minY, width: maxX - minX + 1, height: maxY - minY + 1 })
    .png()
    .toBuffer();
  const targetSize = Math.max(1, Math.round(canvasSize * Math.max(0.5, Math.min(0.96, occupancy))));
  const resized = await sharp(trimmed)
    .resize(targetSize, targetSize, { fit: "inside", withoutEnlargement: false })
    .png()
    .toBuffer({ resolveWithObject: true });
  const left = Math.floor((canvasSize - resized.info.width) / 2);
  const top = Math.floor((canvasSize - resized.info.height) / 2);
  return sharp({ create: { width: canvasSize, height: canvasSize, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: resized.data, left, top }])
    .png()
    .toBuffer();
}

async function verifyNoChromaSpill(bytes, key) {
  const target = [1, 3, 5].map((offset) => Number.parseInt(key.slice(offset, offset + 2), 16));
  const keyedChannels = target.map((channel, index) => channel > 200 ? index : null).filter((index) => index !== null);
  const neutralChannels = target.map((channel, index) => channel < 55 ? index : null).filter((index) => index !== null);
  const { data } = await sharp(bytes).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let contaminatedPixels = 0;
  let maxSpill = 0;
  for (let index = 0; index < data.length; index += 4) {
    if (data[index + 3] === 0) continue;
    const keyedLevel = keyedChannels.reduce((total, channel) => total + data[index + channel], 0) / keyedChannels.length;
    const neutralLevel = neutralChannels.reduce((total, channel) => total + data[index + channel], 0) / neutralChannels.length;
    const spill = Math.max(0, keyedLevel - neutralLevel);
    maxSpill = Math.max(maxSpill, spill);
    if (spill > 1.5) contaminatedPixels += 1;
  }
  return { contaminatedPixels, maxSpill };
}

function stageState() {
  return { status: "pending", decision: null, attempts: 0, assetUrl: null, failedAssetUrl: null, cleanupPreviewUrl: null, cleanupTolerance: 46, cleanupDiagnostics: null, error: null, prompt: null, updatedAt: null };
}

async function openAIEdit({ key, baseUrl, model, prompt, images, size, background, quality }) {
  const form = new FormData();
  form.set("model", model);
  form.set("prompt", prompt);
  form.set("size", size);
  form.set("quality", quality || "high");
  form.set("output_format", "png");
  if (background) form.set("background", background);
  for (const [index, image] of images.entries()) {
    const normalized = await normalizeImage(image.data);
    form.append("image[]", new Blob([normalized], { type: "image/png" }), image.name?.replace(/\.[^.]+$/, ".png") || `image-${index + 1}.png`);
  }
  const response = await fetch(`${baseUrl}/images/edits`, {
    method: "POST", headers: { Authorization: `Bearer ${key}` }, body: form,
  });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error?.message || `OpenAI image request failed (${response.status})`);
  const encoded = result.data?.[0]?.b64_json;
  if (!encoded) throw new Error("OpenAI response did not contain image data");
  return Buffer.from(encoded, "base64");
}

export function wardrobeImportApi(options = {}) {
  let root;
  let dataDir;
  let jobsDir;
  let sourcesDir;
  let importedFile;
  let libraryAssetDir;
  const running = new Map();
  const withLibraryWrite = task => withWardrobeWrite(dataDir, task);
  const setting = (name, fallback = "") => options.env?.[name] || process.env[name] || fallback;
  const apiBaseUrl = () => setting("OPENAI_API_BASE_URL", "https://api.openai.com/v1").replace(/\/$/, "");

  async function setupStatus() {
    const hasGeminiApiKey = Boolean(setting("GEMINI_API_KEY").trim());
    const generatedImagesEnabled = setting("WARDROBE_ENABLE_GENERATED_IMAGES", "false").toLowerCase() === "true";
    const hasApiKey = Boolean(setting("OPENAI_API_KEY").trim());
    const referenceSetting = setting("WARDROBE_MODEL_REFERENCE", "data/model-reference.png");
    let hasModelReference = false;
    if (generatedImagesEnabled) {
      try {
        hasModelReference = (await stat(path.resolve(root, referenceSetting))).isFile();
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    return {
      ready: hasGeminiApiKey && (!generatedImagesEnabled || (hasApiKey && hasModelReference)),
      hasGeminiApiKey,
      generatedImagesEnabled,
      hasApiKey,
      hasModelReference,
      modelReference: referenceSetting,
    };
  }

  async function loadJob(id) {
    if (!/^[a-f0-9-]{36}$/i.test(id)) return null;
    try { return JSON.parse(await readFile(path.join(jobsDir, id, "job.json"), "utf8")); }
    catch (error) { if (error.code === "ENOENT") return null; throw error; }
  }

  async function saveJob(job) {
    job.metadata = validateGarmentMetadata(job.metadata);
    job.updatedAt = new Date().toISOString();
    await atomicJson(path.join(jobsDir, job.id, "job.json"), job);
  }

  async function loadImported() {
    try { return JSON.parse(await readFile(importedFile, "utf8")); }
    catch (error) { if (error.code === "ENOENT") return []; throw error; }
  }

  function persistImported(job, includeModeled = false) {
    return withLibraryWrite(() => writeImported(job, includeModeled));
  }

  async function writeImported(job, includeModeled = false) {
    const id = `import-${job.id}`;
    await mkdir(libraryAssetDir, { recursive: true });
    const garmentName = `${id}-garment.png`;
    const sourceStage = includeModeled || job.stages.garment.status === "approved" ? job.stages.garment : job.stages.crop;
    const garmentSource = sourceStage.assetUrl
      ? path.basename(new URL(sourceStage.assetUrl, "http://localhost").pathname)
      : "crop.webp";
    const sourceBytes = await readFile(path.join(jobsDir, job.id, garmentSource));
    const garmentBytes = await sharp(sourceBytes).png().toBuffer();
    await writeFile(path.join(libraryAssetDir, garmentName), garmentBytes);
    let modeledImage = null;
    if (includeModeled) {
      const modeledName = `${id}-modeled.png`;
      const modeledSource = job.stages.modeled.assetUrl
        ? path.basename(new URL(job.stages.modeled.assetUrl, "http://localhost").pathname)
        : `modeled-${job.stages.modeled.attempts}.png`;
      await copyFile(path.join(jobsDir, job.id, modeledSource), path.join(libraryAssetDir, modeledName));
      modeledImage = `${LIBRARY_ASSET_ROOT}/${modeledName}`;
    }
    const metadata = validateGarmentMetadata(job.metadata);
    const records = await loadImported();
    const existing = records.find((record) => record.id === id);
    const record = {
      ...existing, id, metadata, name: metadata.name,
      image: `${LIBRARY_ASSET_ROOT}/${garmentName}`,
      thumbnail: `${LIBRARY_ASSET_ROOT}/${garmentName}`,
      modeledImage: modeledImage || existing?.modeledImage || null,
      sourceId: job.sourceId, importJobId: job.id,
    };
    await atomicJson(importedFile, [...records.filter((item) => item.id !== id), record]);
    return record;
  }

  // Candidate IDs double as import IDs. The library queue covers the check,
  // asset handoff and write, so two confirmations cannot replace later edits.
  async function confirmPurchase({ candidateId: id, confirmed, metadata: edits }) {
    if (confirmed !== true || typeof id !== "string" || !/^[a-f0-9-]{36}$/.test(id)) {
      throw Object.assign(new Error("Confirm the selected purchase first."), { status: 400 });
    }
    const candidateDir = path.join(dataDir, "purchase-candidates", id);
    const saved = JSON.parse(await readFile(path.join(candidateDir, "candidate.json"), "utf8"));
    const existing = (await loadImported()).find(record => record.id === `import-${id}`);
    if (existing) return existing;
    if (await loadJob(id)) throw Object.assign(new Error("This purchase was already imported and removed."), { status: 409 });
    const metadata = mergeMetadata(saved.metadata, edits === undefined ? {} : validateGarmentPatch(edits));
    const sourceId = saved.sourceId;
    const from = path.join(dataDir, "purchase-sources", sourceId);
    const original = (await readdir(from)).find(file => /^original\.(jpeg|png|webp|heic|heif)$/.test(file));
    if (!original) throw Object.assign(new Error("Purchase source is missing."), { status: 404 });
    const to = path.join(sourcesDir, sourceId);
    await mkdir(to, { recursive: true });
    for (const file of [original, "normalized.webp"]) await copyFile(path.join(from, file), path.join(to, file));
    const now = new Date().toISOString();
    await atomicJson(path.join(to, "source.json"), {
      id: sourceId, originalAssetUrl: `/api/import/sources/${sourceId}/${original}`,
      normalizedAssetUrl: `/api/import/sources/${sourceId}/normalized.webp`,
      originalMimeType: `image/${path.extname(original).slice(1)}`, normalizedMimeType: "image/webp",
      filename: saved.filename || original, createdAt: now,
    });
    const dir = path.join(jobsDir, id);
    await mkdir(dir, { recursive: true });
    await copyFile(path.join(candidateDir, "crop.webp"), path.join(dir, "crop.webp"));
    const cropAssetUrl = `${ASSET_ROOT}/${id}/crop.webp`;
    const crop = { ...stageState(), status: "approved", decision: "approved", assetUrl: cropAssetUrl, updatedAt: now };
    const job = { id, sourceId, status: "complete", metadata, cropAssetUrl, createdAt: now,
      stages: { crop, garment: stageState(), modeled: stageState() }, internal: { cropFile: "crop.webp" } };
    const record = await writeImported(job);
    await saveJob(job);
    return record;
  }

  async function savedLooks(input) {
    const file = path.join(dataDir, "saved-looks.json");
    let looks;
    try { looks = JSON.parse(await readFile(file, "utf8")); }
    catch (error) { if (error.code !== "ENOENT") throw error; looks = []; }
    if (input === undefined) return looks;
    const invalid = message => Object.assign(new Error(message), { status: 400 });
    const owned = new Map((await loadImported()).map(item => [item.id, item]));
    if (input?.action === "save") {
      const { itemIds, situation } = input;
      if (!Array.isArray(itemIds) || !itemIds.length || itemIds.length > 5 || new Set(itemIds).size !== itemIds.length ||
          !itemIds.every(id => owned.has(id))) throw invalid("Choose an outfit made of current wardrobe pieces.");
      const pieces = itemIds.map(id => owned.get(id));
      let request;
      try { request = validateOutfitRequest({ situation, requiredItemIds: itemIds }); }
      catch (error) { throw invalid(error.message); }
      if (!buildOutfitCandidates(request, pieces).length) throw invalid("These pieces no longer form an outfit.");
      const id = [...itemIds].sort().join("|");
      const previous = looks.find(look => look.id === id);
      const look = { ...previous, id, situation: request.situation, itemIds, hidden: false,
        names: pieces.map(item => item.metadata.name) };
      looks = [look, ...looks.filter(entry => entry.id !== id)];
    } else {
      const look = looks.find(entry => entry.id === input?.id);
      if (!look) throw invalid("Saved look not found.");
      if (input.action === "wear") {
        if (!look.itemIds.every(id => owned.has(id))) throw invalid("This look is missing a piece.");
        look.lastWorn = new Date().toISOString();
      } else if (input.action === "hide" || input.action === "restore") {
        look.hidden = input.action === "hide";
      } else throw invalid("Choose a saved look action.");
    }
    await atomicJson(file, looks);
    return looks;
  }

  async function generate(job, stageName) {
    if (setting("WARDROBE_ENABLE_GENERATED_IMAGES", "false").toLowerCase() !== "true") {
      throw Object.assign(new Error("Generated images are disabled"), { status: 409 });
    }
    const lock = `${job.id}:${stageName}`;
    if (running.has(lock)) return running.get(lock);
    const task = (async () => {
      const current = await loadJob(job.id);
      const stage = current.stages[stageName];
      stage.status = "processing"; stage.decision = null; stage.error = null; stage.attempts += 1; stage.updatedAt = new Date().toISOString();
      await saveJob(current);
      let failedAssetUrl = null;
      let chromaKeyUsed = null;
      try {
        const dir = path.join(jobsDir, current.id);
        const output = path.join(dir, `${stageName}-${stage.attempts}.png`);
        const key = setting("OPENAI_API_KEY");
        if (!key) throw new Error("OPENAI_API_KEY is not configured");
        let bytes;
        if (stageName === "garment") {
          const sourceFile = current.internal.cropFile;
          const original = { data: await readFile(path.join(dir, sourceFile)), mime: sourceFile.endsWith(".webp") ? "image/webp" : "image/png", name: sourceFile };
          chromaKeyUsed = chooseChromaKey(current.metadata.color);
          const basePrompt = options.garmentPrompt || buildGarmentPrompt(current.metadata, chromaKeyUsed);
          bytes = await openAIEdit({ key, baseUrl: apiBaseUrl(), model: setting("OPENAI_GARMENT_MODEL", setting("OPENAI_IMAGE_MODEL", "gpt-image-2")), quality: setting("OPENAI_IMAGE_QUALITY", "high"), size: "1024x1024", images: [original], prompt: current.stages.garment.prompt ? `${basePrompt}\nUser regeneration direction: ${current.stages.garment.prompt}` : basePrompt });
          const rawName = `${stageName}-${stage.attempts}-source.png`;
          await writeFile(path.join(dir, rawName), bytes);
          failedAssetUrl = `${ASSET_ROOT}/${current.id}/${rawName}`;
          bytes = await removeChromaBackground(bytes, chromaKeyUsed);
        } else {
          const garmentName = current.stages.garment.assetUrl
            ? path.basename(new URL(current.stages.garment.assetUrl, "http://localhost").pathname)
            : `garment-${current.stages.garment.attempts}.png`;
          const garmentFile = path.join(dir, garmentName);
          const garment = { data: await readFile(garmentFile), mime: "image/png", name: "garment.png" };
          const modelPath = path.resolve(root, setting("WARDROBE_MODEL_REFERENCE", "data/model-reference.png"));
          let modelData;
          try {
            modelData = await readFile(modelPath);
          } catch (error) {
            if (error.code === "ENOENT") throw new Error(`Model reference not found at ${modelPath}. Set WARDROBE_MODEL_REFERENCE or add data/model-reference.png.`);
            throw error;
          }
          const model = { data: modelData, mime: "image/png", name: "model.png" };
          const basePrompt = options.modeledPrompt || "Create a professional horizontal 3:2 editorial fashion photograph of the person in Image 1 wearing the exact garment from Image 2. Preserve the person's recognizable identity, face, hair, age and proportions. Preserve every garment color, material, fit, construction, graphic, logo and distinctive detail. Keep the complete featured item clearly visible and unobstructed, use understated neutral supporting clothes, realistic anatomy, natural light, authentic fabric, a tasteful real-world setting, and leave environmental space around the model. No text, watermark, product mockup, or synthetic appearance.";
          bytes = await openAIEdit({ key, baseUrl: apiBaseUrl(), model: setting("OPENAI_MODELED_MODEL", setting("OPENAI_IMAGE_MODEL", "gpt-image-2")), quality: setting("OPENAI_IMAGE_QUALITY", "high"), size: "1536x1024", images: [model, garment], prompt: current.stages.modeled.prompt ? `${basePrompt}\nUser regeneration direction: ${current.stages.modeled.prompt}` : basePrompt });
        }
        await writeFile(output, bytes);
        const fresh = await loadJob(current.id);
        fresh.stages[stageName].status = "review";
        fresh.stages[stageName].assetUrl = `${ASSET_ROOT}/${fresh.id}/${path.basename(output)}`;
        fresh.stages[stageName].failedAssetUrl = null;
        fresh.stages[stageName].cleanupPreviewUrl = null;
        fresh.stages[stageName].cleanupDiagnostics = null;
        if (chromaKeyUsed) fresh.stages[stageName].chromaKey = chromaKeyUsed;
        fresh.stages[stageName].updatedAt = new Date().toISOString();
        await saveJob(fresh);
      } catch (error) {
        const fresh = await loadJob(current.id);
        fresh.stages[stageName].status = "failed"; fresh.stages[stageName].error = error.message; fresh.stages[stageName].updatedAt = new Date().toISOString();
        if (typeof failedAssetUrl === "string") fresh.stages[stageName].failedAssetUrl = failedAssetUrl;
        if (chromaKeyUsed) fresh.stages[stageName].chromaKey = chromaKeyUsed;
        await saveJob(fresh);
      }
    })().finally(() => running.delete(lock));
    running.set(lock, task);
    return task;
  }

  async function handler(req, res, next) {
    const url = new URL(req.url, "http://localhost");
    if (!url.pathname.startsWith("/api/import/")) return next();
    try {
      if (url.pathname === "/api/import/looks") {
        if (req.method === "GET") return json(res, 200, await savedLooks());
        if (req.method !== "POST") return json(res, 405, { error: "Method not allowed." });
        const input = await body(req, 8192);
        return json(res, 200, await withLibraryWrite(() => savedLooks(input)));
      }
      if (url.pathname === "/api/import/purchase" && req.method === "POST") {
        const input = await body(req);
        return json(res, 200, await withLibraryWrite(() => confirmPurchase(input || {})));
      }
      if (url.pathname === "/api/import/wardrobe" && req.method === "GET") {
        return json(res, 200, await loadImported());
      }
      if (url.pathname === "/api/import/config" && req.method === "GET") {
        return json(res, 200, await setupStatus());
      }
      const wardrobeDeleteMatch = url.pathname.match(/^\/api\/import\/wardrobe\/(import-[a-f0-9-]{36})$/i);
      if (wardrobeDeleteMatch && req.method === "PATCH") {
        const input = await body(req);
        const patch = validateGarmentPatch(input.metadata);
        const saved = await withLibraryWrite(async () => {
          const records = await loadImported();
          const index = records.findIndex((record) => record.id === wardrobeDeleteMatch[1]);
          if (index < 0) return null;
          const updated = { ...records[index], metadata: mergeMetadata(records[index].metadata, patch) };
          updated.name = updated.metadata.name;
          records[index] = updated;
          await atomicJson(importedFile, records);
          return updated;
        });
        return saved ? json(res, 200, saved) : json(res, 404, { error: "Imported wardrobe item not found" });
      }
      if (wardrobeDeleteMatch && req.method === "DELETE") {
        const id = wardrobeDeleteMatch[1];
        const deleted = await withLibraryWrite(async () => {
          const records = await loadImported();
          const next = records.filter((record) => record.id !== id);
          if (next.length === records.length) return false;
          await atomicJson(importedFile, next);
          return true;
        });
        if (!deleted) return json(res, 404, { error: "Imported wardrobe item not found" });
        await Promise.all([
          rm(path.join(libraryAssetDir, `${id}-garment.png`), { force: true }),
          rm(path.join(libraryAssetDir, `${id}-modeled.png`), { force: true }),
        ]);
        return json(res, 200, { deleted: true, id });
      }
      const libraryAssetMatch = url.pathname.match(/^\/api\/import\/library\/([\w.-]+)$/i);
      if (libraryAssetMatch && req.method === "GET") {
        const file = path.join(libraryAssetDir, path.basename(libraryAssetMatch[1]));
        await stat(file);
        res.setHeader("Content-Type", "image/png");
        res.setHeader("Cache-Control", "public, max-age=31536000, immutable");
        return res.end(await readFile(file));
      }
      const assetMatch = url.pathname.match(/^\/api\/import\/assets\/([a-f0-9-]{36})\/([\w.-]+)$/i);
      if (assetMatch && req.method === "GET") {
        const file = path.join(jobsDir, assetMatch[1], path.basename(assetMatch[2]));
        await stat(file);
        res.setHeader("Content-Type", file.endsWith(".webp") ? "image/webp" : file.endsWith(".svg") ? "image/svg+xml" : "image/png");
        res.setHeader("Cache-Control", "no-store");
        return res.end(await readFile(file));
      }
      const sourceAssetMatch = url.pathname.match(/^\/api\/import\/sources\/([a-f0-9-]{36})\/([\w.-]+)$/i);
      if (sourceAssetMatch && req.method === "GET") {
        const source = JSON.parse(await readFile(path.join(sourcesDir, sourceAssetMatch[1], "source.json"), "utf8"));
        const filename = sourceAssetMatch[2];
        const kind = source.originalAssetUrl.endsWith(`/${filename}`) ? "original" : source.normalizedAssetUrl.endsWith(`/${filename}`) ? "normalized" : null;
        if (!kind) return json(res, 404, { error: "Source asset not found" });
        res.setHeader("Content-Type", kind === "normalized" ? "image/webp" : source.originalMimeType);
        res.setHeader("Cache-Control", "no-store");
        return res.end(await readFile(path.join(sourcesDir, sourceAssetMatch[1], filename)));
      }
      if (url.pathname === API_ROOT && req.method === "POST") {
        const setup = await setupStatus();
        if (!setup.ready) {
          const missing = [
            !setup.hasGeminiApiKey && "GEMINI_API_KEY in .env",
            setup.generatedImagesEnabled && !setup.hasApiKey && "OPENAI_API_KEY in .env",
            setup.generatedImagesEnabled && !setup.hasModelReference && `a PNG photo of yourself at ${setup.modelReference}`,
          ].filter(Boolean).join(" and ");
          return json(res, 503, { error: `Setup required: add ${missing}, then restart the app.` });
        }
        const input = await body(req);
        const image = decodeImage(input);
        let normalized;
        try { normalized = await normalizeUploadedImage({ bytes: image.data, filename: image.filename, mimeType: image.mime }); }
        catch (error) { throw Object.assign(error, { status: 400 }); }
        const model = setting("GEMINI_VISION_MODEL", "gemini-3.1-flash-lite");
        let detected;
        try { detected = await cachedAnalyzeGarments({ original: image.data, dataDir, imageBytes: normalized.bytes, mimeType: normalized.mimeType, model }, options.geminiClient || new GoogleGenAI({ apiKey: setting("GEMINI_API_KEY") })); }
        catch (error) {
          if (error instanceof GarmentValidationError || /malformed JSON|invalid item list/.test(error.message)) error.status = 502;
          throw error;
        }
        const sourceId = randomUUID();
        const sourceDir = path.join(sourcesDir, sourceId);
        await mkdir(sourceDir, { recursive: true });
        const originalFile = `original.${normalized.sourceType}`;
        await writeFile(path.join(sourceDir, originalFile), image.data);
        await writeFile(path.join(sourceDir, "normalized.webp"), normalized.bytes);
        const source = {
          id: sourceId,
          originalAssetUrl: `/api/import/sources/${sourceId}/${originalFile}`,
          normalizedAssetUrl: `/api/import/sources/${sourceId}/normalized.webp`,
          originalMimeType: `image/${normalized.sourceType === "jpeg" ? "jpeg" : normalized.sourceType}`,
          normalizedMimeType: normalized.mimeType,
          filename: image.filename,
          createdAt: new Date().toISOString(),
        };
        await atomicJson(path.join(sourceDir, "source.json"), source);
        const jobs = [];
        for (const metadata of detected) {
          const id = randomUUID();
          const dir = path.join(jobsDir, id); await mkdir(dir, { recursive: true });
          const cropFile = "crop.webp";
          await writeFile(path.join(dir, cropFile), await cropNormalizedImage(normalized.bytes, metadata.bounding_box));
          const now = new Date().toISOString();
          const cropStage = { ...stageState(), status: "review", assetUrl: `${ASSET_ROOT}/${id}/${cropFile}`, updatedAt: now };
          const job = { id, sourceId, status: "active", metadata, cropAssetUrl: cropStage.assetUrl, stages: { crop: cropStage, garment: stageState(), modeled: stageState() }, createdAt: now, updatedAt: now, internal: { cropFile } };
          await saveJob(job); jobs.push(publicJob(job));
        }
        return json(res, 202, { jobs, source, noClothingDetected: jobs.length === 0 });
      }
      if (url.pathname === API_ROOT && req.method === "GET") {
        const ids = await readdir(jobsDir).catch(() => []);
        const loadedJobs = (await Promise.all(ids.map((id) => loadJob(id)))).filter(Boolean);
        const hiddenJobs = loadedJobs.filter((job) => job.status === "complete" || job.stages.crop?.status === "rejected" || job.stages.garment.status === "rejected" || job.stages.modeled.status === "rejected");
        const jobs = loadedJobs.filter((job) => !hiddenJobs.includes(job)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        return json(res, 200, jobs.map(publicJob));
      }
      const match = url.pathname.match(/^\/api\/import\/jobs\/([a-f0-9-]{36})(?:\/(.*))?$/i);
      if (!match) return json(res, 404, { error: "Not found" });
      const job = await loadJob(match[1]);
      if (!job) return json(res, 404, { error: "Job not found" });
      const action = match[2] || "";
      if (!action && req.method === "GET") return json(res, 200, publicJob(job));
      if (!action && req.method === "DELETE") {
        await rm(path.join(jobsDir, job.id), { recursive: true, force: true });
        return json(res, 200, { deleted: true, id: job.id });
      }
      if (action === "metadata" && (req.method === "PATCH" || req.method === "PUT")) {
        const input = await body(req);
        const patch = validateGarmentPatch(input.metadata);
        job.metadata = mergeMetadata(job.metadata, patch); await saveJob(job);
        return json(res, 200, publicJob(job));
      }
      const cleanupAction = action.match(/^stages\/garment\/(cleanup-preview|cleanup-accept)$/);
      if (cleanupAction && req.method === "POST") {
        const stage = job.stages.garment;
        if (stage.status !== "failed" || !stage.failedAssetUrl) {
          throw Object.assign(new Error("No failed garment source is available for cleanup"), { status: 409 });
        }
        const input = await body(req);
        const tolerance = cleanupTolerance(input.tolerance);
        const sourceName = path.basename(new URL(stage.failedAssetUrl, "http://localhost").pathname);
        const source = await readFile(path.join(jobsDir, job.id, sourceName));
        const key = stage.chromaKey || chooseChromaKey(job.metadata?.color);
        const cleaned = await processChromaBackground(source, key, { tolerance });
        const previewName = `garment-${stage.attempts}-cleanup-${tolerance}.png`;
        const previewUrl = `${ASSET_ROOT}/${job.id}/${previewName}`;
        await writeFile(path.join(jobsDir, job.id, previewName), cleaned.bytes);
        stage.chromaKey = key;
        stage.cleanupTolerance = cleaned.tolerance;
        stage.cleanupDiagnostics = cleaned.verification;
        stage.cleanupPreviewUrl = previewUrl;
        stage.updatedAt = new Date().toISOString();
        if (cleanupAction[1] === "cleanup-accept") {
          stage.status = "review";
          stage.decision = null;
          stage.error = null;
          stage.assetUrl = previewUrl;
        }
        await saveJob(job);
        return json(res, 200, publicJob(job));
      }
      const stageMatch = action.match(/^stages\/(crop|garment|modeled)\/(approve|reject|regenerate)$/);
      if (stageMatch && req.method === "POST") {
        const [, stageName, decision] = stageMatch;
        if (!STAGES.has(stageName)) throw Object.assign(new Error("Invalid stage"), { status: 400 });
        if (stageName !== "crop" && setting("WARDROBE_ENABLE_GENERATED_IMAGES", "false").toLowerCase() !== "true") {
          throw Object.assign(new Error("Generated images are disabled"), { status: 409 });
        }
        if (decision === "regenerate") {
          if (stageName === "crop") throw Object.assign(new Error("Upload the image again to create new crops"), { status: 400 });
          const input = await body(req);
          job.stages[stageName].prompt = typeof input.prompt === "string" ? input.prompt.trim().slice(0, 1200) || null : null;
          job.stages[stageName].status = "queued";
          job.stages[stageName].decision = null;
          await saveJob(job);
          void generate(job, stageName);
          return json(res, 202, publicJob(job));
        }
        if (!DECISIONS.has(decision) || job.stages[stageName].status !== "review") throw Object.assign(new Error("Stage is not ready for review"), { status: 409 });
        const previousStatus = job.stages[stageName].status;
        const previousDecision = job.stages[stageName].decision;
        const previousJobStatus = job.status;
        job.stages[stageName].decision = decision === "approve" ? "approved" : "rejected";
        job.stages[stageName].status = job.stages[stageName].decision;
        job.stages[stageName].error = null;
        job.stages[stageName].updatedAt = new Date().toISOString();
        const generatedImagesEnabled = setting("WARDROBE_ENABLE_GENERATED_IMAGES", "false").toLowerCase() === "true";
        const startGarment = generatedImagesEnabled && stageName === "crop" && decision === "approve" && job.stages.garment.status === "pending";
        const startModeled = generatedImagesEnabled && stageName === "garment" && decision === "approve" && job.stages.modeled.status === "pending";
        const completeAfterPersist = decision === "approve"
          && ((stageName === "crop" && !generatedImagesEnabled) || stageName === "modeled");
        await saveJob(job);
        if (decision === "approve" && (stageName !== "crop" || !generatedImagesEnabled)) {
          try {
            await persistImported(job, stageName === "modeled");
          } catch (error) {
            job.stages[stageName].status = previousStatus;
            job.stages[stageName].decision = previousDecision;
            job.status = previousJobStatus;
            await saveJob(job);
            throw error;
          }
          if (completeAfterPersist) {
            job.status = "complete";
            await saveJob(job);
          }
        }
        if (decision === "reject") await rm(path.join(jobsDir, job.id), { recursive: true, force: true });
        if (startGarment) void generate(job, "garment");
        if (startModeled) void generate(job, "modeled");
        const response = publicJob(job);
        return json(res, 200, response);
      }
      return json(res, 404, { error: "Not found" });
    } catch (error) {
      const statusCode = error instanceof GarmentValidationError ? 400 : error.code === "ENOENT" ? 404 : error.status || 500;
      return json(res, statusCode, { error: statusCode === 500 ? "Internal server error" : error.message, ...(error instanceof GarmentValidationError ? { issues: error.issues } : {}), ...(process.env.NODE_ENV === "development" && statusCode === 500 ? { detail: error.message } : {}) });
    }
  }

  return {
    name: "wardrobe-import-job-api",
    apply: "serve",
    async configResolved(config) {
      root = config.root;
      dataDir = path.resolve(root, setting("WARDROBE_DATA_DIR", "data"));
      jobsDir = path.join(dataDir, "jobs");
      sourcesDir = path.join(dataDir, "sources");
      importedFile = path.join(dataDir, "library.json");
      libraryAssetDir = path.join(dataDir, "imported");
      await mkdir(jobsDir, { recursive: true });
      await mkdir(sourcesDir, { recursive: true });
      await mkdir(libraryAssetDir, { recursive: true });
      const ids = await readdir(jobsDir).catch(() => []);
      for (const id of ids) {
        const job = await loadJob(id);
        if (!job) continue;
        if (job.status === "complete") continue;
        if (job.stages.crop?.status === "rejected" || job.stages.garment.status === "rejected" || job.stages.modeled.status === "rejected") {
          await rm(path.join(jobsDir, job.id), { recursive: true, force: true });
          continue;
        }
        if (job.stages.crop && job.stages.crop.status !== "approved") continue;
        const generatedImagesEnabled = setting("WARDROBE_ENABLE_GENERATED_IMAGES", "false").toLowerCase() === "true";
        if (!generatedImagesEnabled) {
          if (job.stages.crop?.status === "approved") {
            await persistImported(job);
            job.status = "complete";
            await saveJob(job);
          }
          continue;
        }
        if (job.stages.modeled?.status === "approved") {
          await persistImported(job, true);
          job.status = "complete";
          await saveJob(job);
          continue;
        }
        if (["processing", "queued"].includes(job.stages.garment.status)) {
          job.stages.garment.status = "pending";
          await saveJob(job);
          void generate(job, "garment");
        } else if (job.stages.garment.status === "approved" && ["pending", "processing", "queued"].includes(job.stages.modeled.status)) {
          job.stages.modeled.status = "pending";
          await saveJob(job);
          void generate(job, "modeled");
        }
      }
    },
    configureServer(server) { server.middlewares.use(handler); },
    configurePreviewServer(server) { server.middlewares.use(handler); },
  };
}
