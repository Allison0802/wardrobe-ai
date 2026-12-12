import { useEffect, useRef, useState } from 'react';
import { GarmentReview, reviewIssues } from './GarmentMetadataEditor.jsx';
import { EDITABLE_GARMENT_FIELDS, displayGarmentValue } from '../shared/garment-taxonomy.mjs';

const editable = metadata => Object.fromEntries(EDITABLE_GARMENT_FIELDS.map(key => [key, metadata[key]]));
async function request(route, payload) {
  const response = await fetch(`/api/${route}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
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
    <strong>{item.name}</strong>
    {item.score !== undefined && <span>Similarity {item.score.toFixed(2)} / 5{item.uncertain ? ' · Uncertain' : ''}</span>}
    {item.probability !== undefined && <span>{Math.round(item.probability * 100)}% compatibility probability</span>}
  </article>)}</div>;
}

export function PurchasePage({ items, onBought }) {
  const [candidates, setCandidates] = useState([]);
  const [selectedId, setSelectedId] = useState('');
  const [draft, setDraft] = useState(null);
  const [price, setPrice] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState(null);
  const [confirming, setConfirming] = useState(false);
  const candidate = candidates.find(item => item.id === selectedId);
  const owned = items.find(item => item.id === `import-${selectedId}`);
  const results = useRef(null);
  const confirmation = useRef(null);
  useEffect(() => {
    if (confirming) confirmation.current?.scrollIntoView({ block: 'nearest' });
  }, [confirming]);
  const wardrobeVersion = useRef(0);
  useEffect(() => {
    wardrobeVersion.current++;
    setResult(null);
  }, [items]);
  useEffect(() => {
    if (result || error) results.current?.scrollIntoView({ block: 'start' });
  }, [result, error]);
  const valid = candidate && draft && !reviewIssues(candidate.metadata, draft).length;
  const select = id => {
    setSelectedId(id);
    const selected = candidates.find(item => item.id === id);
    setDraft(selected.draft || editable(selected.metadata));
    setConfirming(false);
    setResult(null); setError('');
  };
  const upload = async event => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    setBusy('Analyzing photo…'); setError(''); setResult(null); setCandidates([]); setSelectedId(''); setDraft(null); setConfirming(false);
    try {
      const response = await request('purchase/candidates', { imageDataUrl: await fileData(file), filename: file.name });
      setCandidates(response.candidates);
      if (response.candidates.length === 1) {
        setSelectedId(response.candidates[0].id); setDraft(editable(response.candidates[0].metadata));
      } else if (!response.candidates.length) setError('No wardrobe garments were found in this photo.');
    } catch (failure) { setError(failure.message); }
    finally { setBusy(''); }
  };
  const evaluate = async event => {
    event.preventDefault(); setBusy('Evaluating…'); setResult(null); setError('');
    const version = wardrobeVersion.current;
    try {
      const evaluation = await request('purchase/evaluate', { candidateId: selectedId, metadata: draft, askingPrice: Number(price), currency });
      if (version === wardrobeVersion.current) setResult(evaluation);
      else setError('Your wardrobe changed. Evaluate again to compare the current pieces.');
    }
    catch (failure) { setError(failure.message); }
    finally { setBusy(''); }
  };
  const buy = async () => {
    setBusy('Adding to wardrobe…'); setError('');
    try {
      await request('import/purchase', { candidateId: selectedId, metadata: draft, confirmed: true });
      await onBought();
      setConfirming(false);
    } catch (failure) { setError(failure.message); }
    finally { setBusy(''); }
  };
  const purchaseAction = confirming ? <aside className="purchase-confirm" ref={confirmation}>
    <img src={candidate.cropAssetUrl} alt="" />
    <div><strong>Add {draft.name} to your wardrobe?</strong>
      <div className="saved-actions">
        <button type="button" className="primary-button" disabled={!!busy || !valid} onClick={buy}>Confirm addition</button>
        <button type="button" className="secondary-button" disabled={!!busy} onClick={() => setConfirming(false)}>Cancel</button>
      </div>
    </div>
  </aside> : <button type="button" className="secondary-button save-look" disabled={!!busy || !valid}
    onClick={() => setConfirming(true)}>I bought it</button>;
  const confirmed = result?.compatibility.items.filter(item => item.status === 'compatible') || [];
  const closest = result?.closestItems[0];
  const facts = closest?.matchFacts?.exactFields || [];
  return <main className="purchase-page">
    <header><p className="purchase-eyebrow">Before you buy</p><h1>Potential Purchase</h1><p>Compare a garment with your wardrobe. Only a confirmed purchase adds it to your closet.</p></header>
    <label className="purchase-upload">Choose a purchase photo<input type="file" accept="image/*,.heic,.heif" onChange={upload} disabled={!!busy} /></label>
    {busy && <p role="status">{busy}</p>}
    {candidates.length > 1 && <fieldset className="purchase-selection" disabled={!!busy}><legend>Select the garment you want to evaluate</legend>{candidates.map(item => <label key={item.id}><input type="radio" name="purchase-candidate" value={item.id} checked={selectedId === item.id} onChange={() => select(item.id)} /><img src={item.cropAssetUrl} alt="" /><span>{item.metadata.name}</span></label>)}</fieldset>}
    {owned && <p role="status">{owned.metadata.name} is in your wardrobe.</p>}
    {candidate && !owned && <form onSubmit={evaluate}>
      <fieldset className="purchase-review" disabled={!!busy}>
        <GarmentReview key={candidate.id} metadata={candidate.metadata} image={candidate.cropAssetUrl}
          value={draft} onChange={next => {
            setDraft(next); setResult(null); setError(''); setConfirming(false);
            setCandidates(current => current.map(item => item.id === selectedId ? { ...item, draft: next } : item));
          }} />
        <div className="purchase-price"><label>Asking price<input type="number" inputMode="decimal" min="0" step="any" value={price} onChange={event => { setPrice(event.target.value); setResult(null); }} required /></label>
          <label>Currency<input value={currency} maxLength={3} pattern="[A-Z]{3}" onChange={event => { setCurrency(event.target.value.toUpperCase()); setResult(null); }} required /></label></div>
        <button className="primary-button" type="submit" disabled={confirming || !valid || !Number.isFinite(Number(price)) || Number(price) <= 0 || !/^[A-Z]{3}$/.test(currency)}>Evaluate</button>
        <p className="purchase-note">Value measures what this adds to your wardrobe for the price. It excludes market price fairness and garment quality.</p>
      </fieldset>
    </form>}
    <div ref={results} className="decision-anchor">
    {error && <p className="purchase-error" role="alert">{error}</p>}
    {candidate && !owned && !result && purchaseAction}
    {result && <section className="purchase-results" aria-label="Purchase evaluation">
      <h2>At {result.askingPrice} {result.currency}</h2>
      <div className="purchase-lead">
        {closest && <img src={closest.image} alt={closest.name} />}
        <div>
          <strong>{closest ? `Closest match · ${closest.name}` : 'No owned pieces in this category'}</strong>
          {closest?.uncertain && <p className="review-flags">Similarity is uncertain.</p>}
          {closest && <p>{closest.matchFacts.sameSubcategory && `Both are in the ${displayGarmentValue(draft.subcategory).toLowerCase()} category. `}{facts.length ? 'Matching details include ' : 'No exact color, pattern or length matches.'}{facts.map(path => {
            const [group, key] = path.split('.');
            return `${displayGarmentValue(draft[group][key]).toLowerCase()} ${key === 'value' ? 'brightness' : key}`;
          }).join(', ')}{facts.length > 0 && '.'}</p>}
          <p>{result.compatibility.evaluatedCount ? `${result.compatibility.confirmedCount} of ${result.compatibility.evaluatedCount} pieces checked are compatible · ${result.compatibility.uncertainCount} uncertain` : 'No complementary pieces available to check.'}</p>
        </div>
      </div>
      {!!confirmed.length && <section className="pairings"><h3>Pairs with</h3><Matches items={confirmed.slice(0, 5)} /></section>}
      {purchaseAction}
      <h3>What it adds</h3><p>{result.dimensions.Distinctiveness.score >= 3.5 ? `The ${displayGarmentValue(draft.subcategory).toLowerCase()} adds a distinct look or role within the reviewed wardrobe context.` : result.dimensions.Distinctiveness.score < 2.5 ? 'This candidate largely overlaps the reviewed owned pieces.' : 'This candidate offers some difference alongside overlap with the reviewed owned pieces.'}{result.dimensions.Distinctiveness.uncertain ? ' This judgment is uncertain.' : ''}</p>
      <div className="purchase-scores">{dimensions.map(name => { const answer = result.dimensions[name]; return <article key={name}><h3>{name}</h3><strong>{answer.score.toFixed(2)} <small>/ 5</small></strong><p>{answer.uncertain ? 'Uncertain · ' : ''}{Math.round(answer.confidence * 100)}% confidence</p><details><summary>Scale and probabilities</summary>{Object.entries(answer.probabilities).map(([level, probability]) => <p key={level}>{level}: {Math.round(probability * 100)}%{answer.legend?.[level] ? ` — ${answer.legend[level]}` : ''}</p>)}</details></article>; })}</div>
      <h3>Closest owned items</h3><Matches items={result.closestItems} />
      {!!result.compatibility.uncertainCount && <><h3>Uncertain pairings</h3><Matches items={result.compatibility.items.filter(item => item.status === 'uncertain')} /></>}
      <p className="purchase-note">These results cover the retrieved wardrobe context. Edit the candidate or price above to evaluate again.</p>
    </section>}
    </div>
  </main>;
}
