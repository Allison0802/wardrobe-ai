# Wardrobe AI Domain Context

- **Source photo** — The exact user-uploaded image bytes. Preserved unchanged and never used as the long-term decision input to JEV.
- **Normalized image** — An auto-oriented RGB derivative used for consistent previewing, Gemini analysis, and cropping.
- **Garment crop** — A local per-item derivative cut from the normalized image using Gemini's bounding box.
- **Owned item** — A reviewed garment record committed to `data/library.json`.
- **Candidate purchase** — A garment being evaluated in V2. It uses the same metadata schema as an owned item but is not added to the wardrobe unless explicitly imported.
- **Garment metadata** — Category/subcategory plus the canonical Color, Style, and Physical-attribute dimensions.
- **Relevant wardrobe context** — A bounded subset of owned-item metadata selected deterministically before JEV evaluation.
- **Outfit candidate** — A programmatically valid combination of owned item IDs considered by JEV in V3.
- **Purchase dimensions** — Four interpretable JEV judgments: Compatibility, Use, Distinctiveness, and Value. Value means incremental wardrobe benefit relative to the candidate's asking price, not a market-price or product-quality appraisal.
- **JEV** — TypeSafe's decision model. It receives structured metadata and narrow typed questions; it does not inspect garment photos or generate prose.
