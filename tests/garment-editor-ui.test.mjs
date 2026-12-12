import test from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { HUES } from '../shared/garment-taxonomy.mjs';

test('shared editor keeps fixed hue choices and clean visible labels across garments', async () => {
  const vite = await createServer({ configFile: false, plugins: [react()], optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } });
  try {
    const { GarmentMetadataEditor } = await vite.ssrLoadModule('/src/GarmentMetadataEditor.jsx');
    const garment = {
      name: 'Test dress', category: 'one_piece', subcategory: 'dress',
      color: { hue: 'yellow', accent_hues: [], saturation: 'muted', value: 'light' },
      style: { structure: 2, expression: 3, formality: 4 },
      physical: { fit: 'regular', material: ['cotton_like'], texture: ['crisp', 'smooth'], pattern: 'solid', length: 'knee', warmth: 'light' },
    };
    const render = (hue) => renderToStaticMarkup(React.createElement(GarmentMetadataEditor, {
      value: { ...garment, color: { ...garment.color, hue } }, onChange: () => {},
    }));
    const yellow = render('yellow');
    const blue = render('blue');
    const hueOptions = (html) => [...html.match(/<span>Hue<\/span><select[^>]*>(.*?)<\/select>/)?.[1].matchAll(/<option value="([^"]+)"/g) || []].map((match) => match[1]);
    assert.deepEqual(hueOptions(yellow), HUES.filter((hue) => hue !== 'unknown'));
    assert.deepEqual(hueOptions(blue), hueOptions(yellow));
    assert.match(yellow, /<span>Brightness<\/span>/);
    assert.doesNotMatch(yellow, />Unknown</);
    assert.doesNotMatch(yellow, /Cotton-like|Linen-like|Wool-like|Silk\/Satin-like/);
    for (const label of ['Cotton', 'Linen', 'Wool', 'Silk/Satin', 'Knit', 'Textured', 'Matte', 'Glossy', 'Fuzzy', 'Sheer', 'Quilted']) assert.match(yellow, new RegExp(`>${label}</button>`));
    assert.equal((yellow.match(/class="metadata-style-row"/g) || []).length, 3);
    assert.equal((yellow.match(/class="metadata-segments"/g) || []).length, 3);
    assert.match(yellow, /Fit[\s\S]*Pattern[\s\S]*Warmth[\s\S]*Material[\s\S]*Length[\s\S]*Texture/);
  } finally {
    await vite.close();
  }
});

test('compact review shows the crop and review flags, expanding for invalid hidden details', async t => {
  const vite = await createServer({ configFile: false, plugins: [react()], optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true } });
  t.after(() => vite.close());
  const { GarmentReview, reviewIssues } = await vite.ssrLoadModule('/src/GarmentMetadataEditor.jsx');
  const value = {
    name: 'Long linen shirt', category: 'top', subcategory: 'shirt',
    color: { hue: 'blue', accent_hues: [], saturation: 'muted', value: 'medium' },
    physical: { fit: 'regular', material: ['linen_like'], texture: ['crisp'], pattern: 'solid', length: 'hip', warmth: 'light' },
    style: { structure: 3, expression: 1, formality: 2 },
  };
  const metadata = { ...value, bounding_box: [0, 0, 500, 500], confidence: {
    name: 0.65, physical: { warmth: 0.64 }, color: { value: 0.5 }, style: { expression: 0.9 },
  } };
  const render = draft => renderToStaticMarkup(React.createElement(GarmentReview, {
    metadata, value: draft, image: '/crop.webp', onChange: () => {},
  }));
  const compact = render(value);
  assert.match(compact, /src="\/crop.webp".*Long linen shirt.*Top · Shirt.*Blue/);
  assert.match(compact, /Check warmth, brightness</);
  assert.match(compact, /aria-expanded="false".*Edit details/);
  assert.doesNotMatch(compact, /metadata-editor/);
  assert.deepEqual(reviewIssues(metadata, value), []);
  const mismatch = { ...value, color: { ...value.color, hue: 'black' } };
  assert.equal(reviewIssues(metadata, mismatch)[0].code, 'hue_saturation_mismatch');
  assert.match(render(mismatch), /Choose Neutral saturation.*aria-expanded="true".*metadata-editor.*data-field="Saturation"/);
  const missing = { ...value, physical: { ...value.physical, material: [] } };
  assert.match(render(missing), /Choose at least one material.*data-field="Material"/);
  assert.match(render({ ...value, name: ' ' }), /Enter a name.*data-field="Name"/);
});
