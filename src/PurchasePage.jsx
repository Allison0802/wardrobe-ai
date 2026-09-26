import { useState } from 'react';
import { GarmentMetadataEditor } from './GarmentMetadataEditor.jsx';
import { EDITABLE_GARMENT_FIELDS, validateGarmentMetadata, displayGarmentValue } from '../shared/garment-taxonomy.mjs';

const editable = metadata => Object.fromEntries(EDITABLE_GARMENT_FIELDS.map(key => [key, metadata[key]]));
async function request(route, payload) {
  const response = await fetch(`/api/purchase/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Purchase request failed.');
  return result;
}
const fileData = file => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(new Error('Could not read the photo.'));
  reader.readAsDataURL(file);
});
const dimensions = ['Compatibility', 'Use', 'Distinctiveness', 'Value'];

function Matches({ items }) {
  return <div className="purchase-matches">{items.map(item => <article key={item.id}>
    <img src={item.image} alt={item.name} />
    <strong>{item.name}</strong><small>{item.id}</small>
    {item.score !== undefined && <span>Similarity {item.score.toFixed(2)} / 5{item.uncertain ? ' · Uncertain' : ''}</span>}
    {item.probability !== undefined && <span>{Math.round(item.probability * 100)}% compatibility probability</span>}
  </article>)}</div>;
}

export function PurchasePage() {
  const [candidates, setCandidates] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [draft, setDraft] = useState(null);
  const [price, setPrice] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const candidate = candidates.find(item => item.id === selectedId);
  let valid = false;
  if (candidate && draft) {
    try { validateGarmentMetadata({ ...candidate.metadata, ...draft }); valid = true; } catch { /* editor can temporarily be incomplete */ }
  }
  const select = id => {
    setSelectedId(id);
    setDraft(editable(candidates.find(item => item.id === id).metadata));
    setResult(null); setError('');
  };
  const upload = async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy('Analyzing photo…'); setError(''); setResult(null); setCandidates([]); setSelectedId(''); setDraft(null);
    try {
      const response = await request('candidates', { imageDataUrl: await fileData(file), filename: file.name });
      setCandidates(response.candidates);
      if (response.candidates.length === 1) {
        setSelectedId(response.candidates[0].id); setDraft(editable(response.candidates[0].metadata));
      } else if (!response.candidates.length) setError('No wardrobe garments were found in this photo.');
    } catch (failure) { setError(failure.message); }
    finally { setBusy(''); }
  };
  const evaluate = async event => {
    event.preventDefault(); setBusy('Evaluating…'); setResult(null); setError('');
    try { setResult(await request('evaluate', { candidateId: selectedId, metadata: draft, askingPrice: Number(price), currency })); }
    catch (failure) { setError(failure.message); }
    finally { setBusy(''); }
  };
  const confirmed = result?.compatibility.items.filter(item => item.status === 'compatible') || [];
  const closest = result?.closestItems[0];
  const facts = closest?.matchFacts?.exactFields || [];
  return <main className="purchase-page">
    <header><p className="purchase-eyebrow">Before you buy</p><h1>Potential Purchase</h1><p>Review a garment against your wardrobe. It stays separate from your owned pieces.</p></header>
    <label className="purchase-upload">Choose a purchase photo<input type="file" accept="image/*,.heic,.heif" onChange={upload} disabled={!!busy} /></label>
    {busy && <p role="status">{busy}</p>}
    {error && <p className="purchase-error" role="alert">{error}</p>}
    {candidates.length > 1 && <fieldset className="purchase-selection" disabled={!!busy}><legend>Select the garment you want to evaluate</legend>{candidates.map(item => <label key={item.id}><input type="radio" name="purchase-candidate" value={item.id} checked={selectedId === item.id} onChange={() => select(item.id)} /><img src={item.cropAssetUrl} alt="" /><span>{item.metadata.name}</span></label>)}</fieldset>}
    {candidate && <form onSubmit={evaluate}>
      <fieldset className="purchase-review" disabled={!!busy}>
        <legend>Review the candidate</legend>
        <div className="purchase-candidate"><img className="purchase-crop" src={candidate.cropAssetUrl} alt={draft.name} /><div>
          <GarmentMetadataEditor value={draft} onChange={next => { setDraft(next); setResult(null); setError(''); }} confidence={candidate.metadata.confidence} aiDescription={candidate.metadata.ai_description} />
        </div></div>
        <div className="purchase-price"><label>Asking price<input type="number" min="0" step="any" value={price} onChange={event => { setPrice(event.target.value); setResult(null); }} required /></label>
          <label>Currency<input value={currency} maxLength={3} pattern="[A-Z]{3}" onChange={event => { setCurrency(event.target.value.toUpperCase()); setResult(null); }} required /></label></div>
        <p className="purchase-note">Value means personal wardrobe benefit for this price, not market-price fairness or garment quality.</p>
        {!valid && <p className="purchase-error">Complete the metadata using the listed options before evaluating.</p>}
        <button className="primary-button" type="submit" disabled={!valid || !Number.isFinite(Number(price)) || Number(price) <= 0 || !/^[A-Z]{3}$/.test(currency)}>Evaluate purchase</button>
      </fieldset>
    </form>}
    {result && <section className="purchase-results" aria-label="Purchase evaluation">
      <h2>Your wardrobe, this purchase</h2><p>At {result.askingPrice} {result.currency}</p>
      <div className="purchase-scores">{dimensions.map(name => { const answer = result.dimensions[name]; return <article key={name}><h3>{name}</h3><strong>{answer.score.toFixed(2)} <small>/ 5</small></strong><p>{answer.uncertain ? 'Uncertain · ' : ''}{Math.round(answer.confidence * 100)}% confidence</p><details><summary>Scale and probabilities</summary>{Object.entries(answer.probabilities).map(([level, probability]) => <p key={level}>{level}: {Math.round(probability * 100)}%{answer.legend?.[level] ? ` — ${answer.legend[level]}` : ''}</p>)}</details></article>; })}</div>
      <h3>What it adds</h3><p>{result.dimensions.Distinctiveness.score >= 3.5 ? `The ${displayGarmentValue(draft.subcategory).toLowerCase()} adds a distinct look or role within the reviewed wardrobe context.` : result.dimensions.Distinctiveness.score < 2.5 ? 'This candidate largely overlaps the reviewed owned pieces.' : 'This candidate offers some difference alongside overlap with the reviewed owned pieces.'}{result.dimensions.Distinctiveness.uncertain ? ' This judgment is uncertain.' : ''}</p>
      <h3>Overlap</h3><p>{closest ? `${closest.name} is the closest retrieved piece.${facts.length ? ` Exact matches: ${facts.map(field => field.split('.').pop()).join(', ')}.` : ' No exact color, pattern, or length matches in the retrieval facts.'}` : 'No owned items in the same garment role were found.'}</p>
      <h3>Closest owned items</h3><Matches items={result.closestItems} />
      <h3>Compatible owned pieces</h3><p>{result.compatibility.confirmedCount} confirmed · {result.compatibility.uncertainCount} uncertain among {result.compatibility.evaluatedCount} retrieved pieces.</p><Matches items={confirmed.slice(0, 5)} />
      <p className="purchase-note">These results cover the retrieved wardrobe context. Edit the candidate or price above to evaluate again.</p>
    </section>}
  </main>;
}
