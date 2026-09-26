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
