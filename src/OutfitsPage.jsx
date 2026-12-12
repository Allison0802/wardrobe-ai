import { useEffect, useImperativeHandle, useRef, useState } from 'react';
import { STYLE_LABELS, displayGarmentValue } from '../shared/garment-taxonomy.mjs';

export const presets = ['Everyday', 'Work', 'Going out'];
const styleFields = ['structure', 'expression', 'formality'];
const scoreNames = { Situation: 'Situation fit', Coordination: 'Garment coordination', Practicality: 'Practicality', Weather: 'Weather / temperature fit', PreferredStyle: 'Preferred-style fit' };

export function OutfitsPage({ ref, items, onOpenItem, looks, onSaveLook, savingLook }) {
  const [situation, setSituation] = useState('Everyday');
  const [custom, setCustom] = useState(false);
  const customInput = useRef(null);
  const form = useRef(null);
  const results = useRef(null);
  useEffect(() => { if (custom) customInput.current?.focus(); }, [custom]);
  const [temperature, setTemperature] = useState('');
  const [weather, setWeather] = useState('');
  const [weatherNote, setWeatherNote] = useState('');
  const [style, setStyle] = useState({});
  const [required, setRequired] = useState([]);
  const [search, setSearch] = useState('');
  const [result, setResult] = useState(null);
  const [offset, setOffset] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (result || error) results.current?.scrollIntoView({ block: 'start' });
  }, [result, error, offset]);
  const version = useRef(0);
  useEffect(() => {
    version.current++;
    setBusy(false);
    setResult(null);
    setError('');
    setRequired(current => current.filter(id => items.some(item => item.id === id)));
  }, [items]);
  const change = setter => value => { version.current++; setter(value); setResult(null); setError(''); };
  const toggle = id => change(setRequired)(required.includes(id) ? required.filter(value => value !== id) : [...required, id]);
  const evaluate = async (preset, batch = 0, fresh = false) => {
    if (preset) {
      setCustom(false);
      setSituation(preset);
    }
    const currentVersion = ++version.current; setBusy(true); setError('');
    if (!batch) setResult(null);
    const request = { situation: preset || situation.trim(), requiredItemIds: fresh ? [] : required, batch };
    if (!fresh) {
      if (temperature !== '') request.temperatureF = Number(temperature);
      if (weather || weatherNote.trim()) request.weather = { ...(weather ? { condition: weather } : {}), ...(weatherNote.trim() ? { note: weatherNote.trim() } : {}) };
      if (Object.keys(style).length) request.preferredStyle = style;
    }
    try {
      const response = await fetch('/api/outfits/rank', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not rank outfits.');
      if (version.current === currentVersion) { setOffset(0); setResult(data); }
    } catch (failure) { if (version.current === currentVersion) setError(failure.message); }
    finally { if (version.current === currentVersion) setBusy(false); }
  };
  useImperativeHandle(ref, () => ({
    start({ preset, itemId }) {
      version.current++;
      setBusy(false); setResult(null); setError(''); setSearch('');
      setTemperature(''); setWeather(''); setWeatherNote(''); setStyle({});
      setCustom(false); setSituation(preset || 'Everyday'); setRequired(itemId ? [itemId] : []);
      form.current.querySelector('details').open = false;
      if (preset) evaluate(preset, 0, true);
    },
  }));
  const visible = items.filter(item => `${item.metadata?.name || ''} ${item.metadata?.subcategory || ''}`.toLowerCase().includes(search.toLowerCase()));
  const setPreference = (field, value) => {
    const next = { ...style };
    if (value) next[field] = Number(value);
    else delete next[field];
    change(setStyle)(next);
  };
  const filters = [
    temperature !== '' && ['temp', `${temperature}°F`, () => change(setTemperature)('')],
    weather && ['weather', displayGarmentValue(weather), () => change(setWeather)('')],
    weatherNote.trim() && ['note', weatherNote.trim(), () => change(setWeatherNote)('')],
    ...Object.entries(style).map(([key, level]) => [key, `${displayGarmentValue(key)} · ${STYLE_LABELS[key][level - 1]}`, () => setPreference(key, '')]),
    ...items.filter(item => required.includes(item.id)).map(item => [`item-${item.id}`, item.metadata.name, () => toggle(item.id)]),
  ].filter(Boolean);
  return <main className="outfits-page">
    <header><p className="purchase-eyebrow">From your wardrobe</p><h1>Outfits</h1><p>Choose a situation to see looks from your closet.</p></header>
    <form ref={form} onSubmit={event => { event.preventDefault(); evaluate(); }}
      onInvalidCapture={event => { const details = event.target.closest('details'); if (details) details.open = true; }} className="outfit-form">
      <fieldset className="outfit-inputs" disabled={busy}>
        <div className="situations">
          {presets.map(label => <button type="button" key={label} disabled={!items.length}
            onClick={event => { if (event.currentTarget.form.reportValidity()) evaluate(label); }}
            aria-pressed={!custom && situation === label}>{label}<span aria-hidden="true">↗</span></button>)}
          <button type="button" aria-pressed={custom} onClick={() => {
            if (!custom) { setCustom(true); change(setSituation)(''); }
            else customInput.current.focus();
          }}>Custom<span aria-hidden="true">…</span></button>
        </div>
        {custom && <label className="custom-situation">Situation<input ref={customInput} value={situation} onChange={event => change(setSituation)(event.target.value)} maxLength={160} placeholder="Dinner, interview, class day…" /></label>}
        {!!filters.length && <div className="active-filters" aria-label="Active preferences">{filters.map(([key, label, remove]) =>
          <button type="button" key={key} aria-label={`Remove ${label}`} onClick={remove}>{label} ×</button>
        )}</div>}
        <details className="outfit-options">
          <summary>Weather, style & required pieces</summary>
          <section className="outfit-card"><h2>Weather</h2><div className="outfit-fields">
        <label>Temperature °F <span>optional</span><input type="number" value={temperature} onChange={event => change(setTemperature)(event.target.value)} step="any" min="-40" max="140" placeholder="e.g. 68" /></label>
        <label>Weather <span>optional</span><select value={weather} onChange={event => change(setWeather)(event.target.value)}><option value="">Not specified</option><option value="sunny">Sunny</option><option value="cloudy">Cloudy</option><option value="rainy">Rainy</option><option value="snowy">Snowy</option><option value="windy">Windy</option></select></label>
        <label>Weather note <span>optional</span><input value={weatherNote} onChange={event => change(setWeatherNote)(event.target.value)} maxLength={160} placeholder="e.g. walking outdoors" /></label>
      </div></section>
      <section className="outfit-card"><h2>Preferred style <small>optional</small></h2><div className="outfit-style">{styleFields.map(field => <label key={field}>{displayGarmentValue(field)}<select value={style[field] || ''} onChange={event => setPreference(field, event.target.value)}><option value="">No preference</option>{[1, 2, 3, 4, 5].map(value => <option key={value} value={value}>{value} — {STYLE_LABELS[field][value - 1]}</option>)}</select></label>)}</div></section>
      <section className="outfit-card"><h2>Wear these pieces <small>optional</small></h2><p>Select them from your wardrobe. Every result will include all selected pieces.</p><input className="outfit-search" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search your wardrobe" aria-label="Search wardrobe items" /><div className="outfit-picker">{visible.map(item => <label className={required.includes(item.id) ? 'selected' : ''} key={item.id}><input type="checkbox" checked={required.includes(item.id)} onChange={() => toggle(item.id)} /><img src={item.thumbnail || item.image} alt="" /><span>{item.metadata?.name || displayGarmentValue(item.metadata?.subcategory)}</span></label>)}</div></section>
        </details>
        {!items.length && <p>Add garments to your wardrobe to build outfits.</p>}
      </fieldset>
      <button type="submit" className="primary-button" disabled={busy || !situation.trim() || !items.length}>{busy ? 'Ranking…' : 'Find outfits'}</button>
    </form>
    <div ref={results} className="decision-anchor">
      {error && <p className="purchase-error" role="alert">{error}</p>}
      {result && <section className="outfit-results" aria-label="Ranked outfits">
        <h2>Looks for {situation.trim()}</h2>
        <div className="look-navigation">
          <span aria-live="polite">{offset + 1}–{Math.min(offset + 3, result.outfits.length)} of {result.outfits.length}</span>
          {offset > 0 && <button className="secondary-button" onClick={() => setOffset(offset - 3)}>Previous</button>}
          {offset + 3 < result.outfits.length
            ? <button className="primary-button" onClick={() => setOffset(offset + 3)}>Another</button>
            : <button className="primary-button" disabled={busy} onClick={() => {
              if (result.nextBatch != null) evaluate(null, result.nextBatch);
              else { setResult(null); form.current.scrollIntoView(); }
            }}>{busy ? 'Searching…' : 'New search'}</button>}
        </div>
        <div className="outfit-result-grid">{result.outfits.slice(offset, offset + 3).map((outfit, index) => {
          const uncertain = Object.keys(outfit.dimensions).filter(name => outfit.dimensions[name].uncertain);
          const saved = looks.some(look => look.id === outfit.id && !look.hidden);
          return <article className="outfit-result" key={outfit.id}>
            <div className="outfit-result-heading"><h3>Look {offset + index + 1}</h3><strong>Mean {outfit.mean.toFixed(2)} / 5</strong></div>
            <div className="outfit-pieces">{outfit.items.map(item =>
              <button type="button" key={item.id} onClick={() => onOpenItem(item.id)} aria-label={`Open ${item.name} in editor`}>
                <img src={item.image} alt={item.name} /><span>{item.name}</span>
              </button>)}</div>
            <p>{outfit.reason}</p>
            {!!uncertain.length && <p className="review-flags">Uncertain · {uncertain.map(key => scoreNames[key]).join(', ')}</p>}
            <button className="secondary-button save-look" disabled={saved || savingLook} onClick={async () => {
              try { await onSaveLook({ action: 'save', situation, itemIds: outfit.itemIds }); }
              catch (failure) { setError(failure.message); }
            }}>{saved ? 'Saved in wardrobe' : 'Save look'}</button>
            <details><summary>Scores and confidence</summary>
              <div className="outfit-scores">{Object.entries(outfit.dimensions).map(([name, score]) =>
                <span key={name}>{scoreNames[name]} <strong>{score.score.toFixed(2)} / 5</strong>
                  {Math.round(score.confidence * 100)}% confidence {score.uncertain && <em>Uncertain</em>}
                </span>)}</div>
            </details>
          </article>;
        })}</div>
        <p>{result.candidateCount} valid candidates considered</p>
      </section>}
    </div>
  </main>;
}
