<div align="center">

# Wardrobe AI

A local-first AI-assisted wardrobe: Gemini turns clothing photos into constrained metadata, while JEV evaluates purchases and ranks outfits from metadata only.

[![License: MIT](https://img.shields.io/badge/license-MIT-191919?style=flat-square)](LICENSE)
[![Node 22+](https://img.shields.io/badge/node-22%2B-191919?style=flat-square)](package.json)

[See the original post →](https://x.com/cdngdev/status/2076812846793650485)

</div>

![Wardrobe gallery](docs/screenshots/gallery.png)

![Modeled wardrobe editor](docs/screenshots/editor.png)

## Quick start

```bash
git clone https://github.com/Allison0802/wardrobe-ai.git
cd wardrobe-ai
npm ci
cp .env.example .env
npm run dev
```

Set `GEMINI_API_KEY` in `.env` for photo analysis. Set `TYPESAFE_API_KEY` for Potential Purchase evaluation. Keep keys local; restart the server after configuration changes. Normal import needs no OpenAI key or model-reference photo. Copy `.env.example` only when creating a new `.env`; preserve existing credentials.

Open [localhost:5173](http://localhost:5173).

## Review and evaluate

Use Wardrobe to upload JPEG, PNG, WebP, HEIC, or HEIF photos. Review the detected garments and fixed metadata before choosing Add to wardrobe. Original bytes are preserved; ordinary rectangular crops are the display images. Background and overlapping garments may remain. Automatic segmentation is deferred.

Use Potential Purchase to upload a candidate separately, select a garment when the photo contains more than one, review its metadata, and enter a positive asking price plus currency (USD by default). Evaluate shows Compatibility, Use, Distinctiveness, and Value independently, closest owned items, and compatible/uncertain counts. Value means personal wardrobe benefit relative to price. Scores below 70% confidence are marked uncertain; service errors produce no fallback scores.

Candidates never enter `data/library.json` through evaluation. To own a piece, use the normal Wardrobe import flow separately. JEV receives only canonical metadata, item IDs, and price/currency; no names, descriptions, confidence hints, provenance, images, or photo references.

Use Outfits to describe a situation, optionally add weather/temperature and Style targets, and require specific wardrobe pieces. The app deterministically builds at most 24 valid combinations, then asks JEV to score situation fit, coordination, practicality, and only the optional dimensions you supplied. The top outfits show real wardrobe crops, component scores, confidence, a transparent mean, and concise local explanations.

The upstream generation skills and opt-in OpenAI image path are retained legacy features, outside the normal V1/V2 workflow. The screenshots above are upstream illustrations.

## What it does

- Analyzes garments with Gemini and validates a fixed metadata taxonomy
- Preserves original photos and creates source-derived rectangular crops
- Persists reviewed wardrobe metadata in local JSON
- Retrieves owned metadata deterministically before bounded JEV evaluation
- Keeps purchase candidates separate from owned items
- Builds bounded outfit candidates in code and ranks them with metadata-only JEV scoring
- Lets you require specific wardrobe pieces and add optional weather and Style preferences

## Configuration

| Variable | Default |
| --- | --- |
| `GEMINI_API_KEY` | Required for photo analysis |
| `GEMINI_VISION_MODEL` | `gemini-3.1-flash-lite` |
| `TYPESAFE_API_KEY` | Required for purchase evaluation |
| `WARDROBE_ENABLE_GENERATED_IMAGES` | `false` |
| `OPENAI_API_KEY` | Optional legacy generation only |
| `OPENAI_IMAGE_MODEL` | `gpt-image-2` |
| `OPENAI_IMAGE_QUALITY` | `high` |
| `WARDROBE_MODEL_REFERENCE` | `data/model-reference.png` |
| `WARDROBE_DATA_DIR` | `data` |

## Verification

Run `node --test tests/*.test.mjs`, `npm run build`, and `git diff --check`. Automated tests use mocked providers and include the installed SDK's wire transport.

## Credits

Built on the MIT-licensed [`tandpfun/wardrobe`](https://github.com/tandpfun/wardrobe) project and its local-first wardrobe UI/import foundations.

## License

[MIT](LICENSE)
