import { GoogleGenAI } from '@google/genai';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fingerprint, resultCache } from './result-cache.mjs';
import {
  GARMENT_JSON_SCHEMA, CATEGORIES, SUBCATEGORIES, HUES, SATURATIONS, VALUES,
  FITS, MATERIALS, TEXTURES, PATTERNS, LENGTHS, WARMTHS, STYLE_LABELS,
  GarmentValidationError, validateGarmentMetadata,
} from '../shared/garment-taxonomy.mjs';

const options = (values) => values.map((value) => value.includes('_') ? `${value} (${value.replaceAll('_', ' ')})` : value).join(', ');
const styleScale = (labels) => labels.map((label, index) => `${index + 1}=${label}`).join(', ');
const NON_WARDROBE_NAME = /^(?:(?:black|white|gray|grey|brown|red|orange|yellow|green|blue|purple|pink|silver|gold|digital|leather|plastic|metal|branded)\s+){0,3}(?:smart\s?watch(?:es)?|wrist\s?watch(?:es)?|watch(?:es)?|fitness\s?trackers?|(?:id\s+)?lanyards?|(?:id|identity|work|event)\s+(?:badges?|credentials?)|key\s?chains?|keys?|head\s?phones?|ear\s?buds?|(?:mobile\s?)?phones?)(?:\s+with\s+.+)?$/i;

const PROMPT = `Identify every distinct wardrobe garment or intentional fashion accessory in this normalized image, up to 8 items. Include tops, bottoms, outerwear, one-piece garments, shoes, and fashion accessories such as bags, belts, scarves, hats, jewelry, ties, sunglasses, and gloves. Return one item per distinct garment or fashion accessory, including layered garments and separate shoes where visually distinct. Exclude watches, smartwatches, fitness trackers, ID lanyards, badges, credentials, keys or keychains, headphones or earbuds, phones, and other functional objects worn or carried incidentally. Return an empty items array if there are no wardrobe items. Ignore the person's body and background. Give each item a tight bounding_box [ymin, xmin, ymax, xmax], with integer coordinates normalized to 0–1000 on this image.

Use only the schema-listed values. Persist machine keys with underscores; the following are their plain-English meanings. When uncertain, choose the listed unknown or category-specific other_* option instead of inventing a tag. Never assert exact fiber composition from appearance; choose only a visually defensible material family or unknown. Keep ai_description short, visually grounded, and for human review only. Do not infer unseen details.

Category: ${options(CATEGORIES)}. Subcategory must belong to its category: ${Object.entries(SUBCATEGORIES).map(([category, values]) => `${category}: ${options(values)}`).join('; ')}.
Color uses fixed plain-English H/S/V options: Hue = ${options(HUES)}; accent_hues = distinct secondary Hue options, never the primary Hue; Saturation = ${options(SATURATIONS)}. Use neutral only with black, white, gray, or unknown hue; all other hues must use muted, moderate, or vivid. Value = ${options(VALUES)}.
Style uses exactly three integer 1–5 scores: Structure ${styleScale(STYLE_LABELS.structure)}; Expression ${styleScale(STYLE_LABELS.expression)}; Formality ${styleScale(STYLE_LABELS.formality)}.
Physical attributes use only these fixed options: Fit = ${options(FITS)}; Material = ${options(MATERIALS)} (one or more); Texture = ${options(TEXTURES)}; Pattern = ${options(PATTERNS)}; Length = ${options(LENGTHS)}; Warmth = ${options(WARMTHS)}. Use not_applicable for fit and length of shoes and accessories; do not use it for clothing.`;

// Gemini rejects the full taxonomy schema as INVALID_ARGUMENT; prompt and local validation enforce its enums.
const responseSchema = JSON.parse(JSON.stringify(GARMENT_JSON_SCHEMA, (key, value) =>
  key === 'minLength' || key === 'uniqueItems' || key === 'enum' ? undefined : value));
responseSchema.properties.items.minItems = 0;
delete responseSchema.properties.items.items.properties.confidence;
const garmentProperties = responseSchema.properties.items.items.properties;
garmentProperties.color.properties.value.enum = VALUES;
garmentProperties.physical.properties.material.items.enum = MATERIALS;
garmentProperties.physical.properties.length.enum = LENGTHS;
garmentProperties.physical.properties.warmth.enum = WARMTHS;

const cachedAnalysis = resultCache();
export function cachedAnalyzeGarments({ original, dataDir, imageBytes, mimeType, model }, client) {
  if (!(original instanceof Uint8Array) || !original.length || typeof dataDir !== 'string' || !dataDir) {
    throw new Error('Original image bytes and data directory are required');
  }
  const digest = createHash('sha256').update(original).digest('hex');
  const key = fingerprint([path.resolve(dataDir), digest, mimeType, model, PROMPT, GARMENT_JSON_SCHEMA, responseSchema]);
  return cachedAnalysis(key, () => analyzeGarments({ imageBytes, mimeType, model }, client));
}

export async function analyzeGarments({ imageBytes, mimeType, model }, client) {
  if (!client && !process.env.GEMINI_API_KEY?.trim()) throw new Error('GEMINI_API_KEY is required for garment analysis');
  if (!(imageBytes instanceof Uint8Array) || !imageBytes.length || !/^image\/(jpeg|png|webp)$/.test(mimeType) || !model?.trim()) {
    throw new Error('A normalized image, supported MIME type, and Gemini model are required');
  }

  const ai = client ?? new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
  let correction = '';
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await ai.models.generateContent({
      model,
      contents: [{ inlineData: { mimeType, data: Buffer.from(imageBytes).toString('base64') } }, PROMPT + correction],
      config: { responseMimeType: 'application/json', responseJsonSchema: responseSchema },
    });

    let result;
    try { result = JSON.parse(response.text); }
    catch { throw new Error('Gemini garment analysis returned malformed JSON'); }
    if (!result || typeof result !== 'object' || Array.isArray(result) || Object.keys(result).length !== 1 || !Array.isArray(result.items) || result.items.length > 8) {
      throw new Error('Gemini garment analysis returned an invalid item list');
    }

    const tagged_at = new Date().toISOString();
    try {
      const items = result.items.map((item) => validateGarmentMetadata({ ...item, ai_model: model, tagged_at }));
      return items.filter((item) => !NON_WARDROBE_NAME.test(item.name.trim()));
    }
    catch (error) {
      if (!(error instanceof GarmentValidationError) || attempt) throw error;
      correction = `\nYour previous answer violated these rules: ${error.issues.map((issue) => `${issue.path}: ${issue.message}`).join('; ')}. Reanalyze the image and use only the exact machine keys listed above for every field.`;
    }
  }
}
