import { useEffect, useRef, useState } from 'react';
import { STYLE_LABELS, displayGarmentValue } from '../shared/garment-taxonomy.mjs';

const styleFields = ['structure', 'expression', 'formality'];
const scoreNames = { Situation: 'Situation fit', Coordination: 'Garment coordination', Practicality: 'Practicality', Weather: 'Weather / temperature fit', PreferredStyle: 'Preferred-style fit' };

export function OutfitsPage({ items, onOpenItem }) {
  const [situation, setSituation] = useState('');
  const [temperature, setTemperature] = useState('');
  const [weather, setWeather] = useState('');
  const [weatherNote, setWeatherNote] = useState('');
  const [style, setStyle] = useState({});
  const [required, setRequired] = useState([]);
  const [search, setSearch] = useState('');
  const [result, setResult] = useState(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const version = useRef(0);
  useEffect(() => {
    version.current++;
    setResult(null);
    setRequired(current => current.filter(id => items.some(item => item.id === id)));
  }, [items]);
  const change = setter => value => { version.current++; setter(value); setResult(null); setError(''); };
  const toggle = id => change(setRequired)(required.includes(id) ? required.filter(value => value !== id) : [...required, id]);
  const evaluate = async event => {
    event.preventDefault(); const currentVersion = ++version.current; setBusy(true); setResult(null); setError('');
    const request = { situation: situation.trim(), requiredItemIds: required };
    if (temperature !== '') request.temperatureF = Number(temperature);
    if (weather || weatherNote.trim()) request.weather = { ...(weather ? { condition: weather } : {}), ...(weatherNote.trim() ? { note: weatherNote.trim() } : {}) };
    if (Object.keys(style).length) request.preferredStyle = style;
    try {
      const response = await fetch('/api/outfits/rank', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not rank outfits.');
      if (version.current === currentVersion) setResult(data);
    } catch (failure) { if (version.current === currentVersion) setError(failure.message); }
    finally { setBusy(false); }
  };
  const visible = items.filter(item => `${item.metadata?.name || ''} ${item.metadata?.subcategory || ''}`.toLowerCase().includes(search.toLowerCase()));
  return <main className="outfits-page">
    <header><p className="purchase-eyebrow">From your wardrobe</p><h1>Outfits</h1><p>Choose a situation and any pieces you want to wear. Your wardrobe metadata guides the ranking.</p></header>
    <form onSubmit={evaluate} className="outfit-form"><fieldset className="outfit-inputs" disabled={busy}>
      <section className="outfit-card"><h2>The plan</h2><div className="outfit-fields">
        <label>Situation<input value={situation} onChange={event => change(setSituation)(event.target.value)} maxLength={160} placeholder="Dinner, interview, class day…" required /></label>
        <label>Temperature °F <span>optional</span><input type="number" value={temperature} onChange={event => change(setTemperature)(event.target.value)} min="-40" max="140" placeholder="e.g. 68" /></label>
        <label>Weather <span>optional</span><select value={weather} onChange={event => change(setWeather)(event.target.value)}><option value="">Not specified</option><option value="sunny">Sunny</option><option value="cloudy">Cloudy</option><option value="rainy">Rainy</option><option value="snowy">Snowy</option><option value="windy">Windy</option></select></label>
        <label>Weather note <span>optional</span><input value={weatherNote} onChange={event => change(setWeatherNote)(event.target.value)} maxLength={160} placeholder="e.g. walking outdoors" /></label>
      </div></section>
      <section className="outfit-card"><h2>Preferred style <small>optional</small></h2><div className="outfit-style">{styleFields.map(field => <label key={field}>{displayGarmentValue(field)}<select value={style[field] || ''} onChange={event => { const next = { ...style }; if (event.target.value) next[field] = Number(event.target.value); else delete next[field]; change(setStyle)(next); }}><option value="">No preference</option>{[1, 2, 3, 4, 5].map(value => <option key={value} value={value}>{value} — {STYLE_LABELS[field][value - 1]}</option>)}</select></label>)}</div></section>
      <section className="outfit-card"><h2>Wear these pieces <small>optional</small></h2><p>Select them from your wardrobe. Every result will include all selected pieces.</p><input className="outfit-search" type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search your wardrobe" aria-label="Search wardrobe items" /><div className="outfit-picker">{visible.map(item => <label className={required.includes(item.id) ? 'selected' : ''} key={item.id}><input type="checkbox" checked={required.includes(item.id)} onChange={() => toggle(item.id)} /><img src={item.thumbnail || item.image} alt="" /><span>{item.metadata?.name || displayGarmentValue(item.metadata?.subcategory)}</span></label>)}</div>{!items.length && <p>Add garments to your wardrobe to build outfits.</p>}</section>
      </fieldset><button className="primary-button" disabled={busy || !situation.trim() || !items.length}>{busy ? 'Ranking…' : 'Find outfits'}</button>
    </form>
    {error && <p className="purchase-error" role="alert">{error}</p>}
    {result && <section className="outfit-results" aria-label="Ranked outfits"><h2>Ranked outfits</h2><p>{result.candidateCount} valid candidates considered</p><div className="outfit-result-grid">{result.outfits.map((outfit, index) => <article className="outfit-result" key={outfit.id}><div className="outfit-result-heading"><h3>Outfit {index + 1}</h3><strong>Mean {outfit.mean.toFixed(2)} / 5</strong></div><div className="outfit-pieces">{outfit.items.map(item => <button type="button" key={item.id} onClick={() => onOpenItem(item.id)} aria-label={`Open ${item.name} in editor`}><img src={item.image} alt={item.name} /><span>{item.name}</span></button>)}</div><div className="outfit-scores">{Object.entries(outfit.dimensions).map(([name, score]) => <span key={name}>{scoreNames[name]} <strong>{score.score.toFixed(2)} / 5</strong>{score.uncertain && <em>Uncertain</em>}</span>)}</div><p>{outfit.reason}</p></article>)}</div></section>}
  </main>;
}
