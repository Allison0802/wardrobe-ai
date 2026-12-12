import { useState } from 'react';

export function SavedLooks({ looks, items, onOpen, onAction, busy }) {
  const [hidden, setHidden] = useState(false);
  const [selected, setSelected] = useState('');
  const byId = new Map(items.map(item => [item.id, item]));
  const visible = looks.filter(look => look.hidden === hidden);
  const active = visible.find(look => look.id === selected);
  const worn = active?.lastWorn && new Date(active.lastWorn);
  const today = worn && worn.toDateString() === new Date().toDateString();
  const missing = active?.itemIds.some(id => !byId.has(id));
  return <section className="saved-looks" aria-label="Saved looks">
    <div className="gallery-meta-row">
      <h2>{hidden ? 'Hidden looks' : 'Saved looks'}</h2>
      {(hidden || looks.some(look => look.hidden)) && <button className="review-toggle"
        onClick={() => { setSelected(''); setHidden(!hidden); }}>{hidden ? 'Back to saved' : 'Show hidden'}</button>}
    </div>
    <div className="saved-shelf">{visible.map(look =>
      <button key={look.id} aria-expanded={selected === look.id}
        onClick={() => setSelected(selected === look.id ? '' : look.id)}>
        <span>{look.itemIds.map(id => {
          const item = byId.get(id);
          return item && <img key={id} src={item.thumbnail || item.image} alt={item.metadata.name} />;
        })}{look.itemIds.some(id => !byId.has(id)) && <em>{look.itemIds.filter(id => !byId.has(id)).length} missing</em>}</span>
        {look.situation}
      </button>)}</div>
    {active && <article className="outfit-result">
      <div className="outfit-pieces">{active.itemIds.map((id, index) => {
        const item = byId.get(id);
        return item ? <button key={id} onClick={() => onOpen(id)}>
          <img src={item.thumbnail || item.image} alt="" /><span>{item.metadata.name}</span>
        </button> : <p key={id} className="review-flags">Missing · {active.names[index]}</p>;
      })}</div>
      {worn && <p>{today ? 'Worn today' : `Last worn ${worn.toLocaleDateString()}`}</p>}
      <div className="saved-actions">
        {!hidden && !missing && !today && <button className="primary-button" disabled={busy}
          onClick={() => onAction({ action: 'wear', id: active.id })}>Wore today</button>}
        <button className="secondary-button" disabled={busy} onClick={() => {
          onAction({ action: hidden ? 'restore' : 'hide', id: active.id });
          if (hidden && visible.length === 1) setHidden(false);
        }}>{hidden ? 'Restore' : 'Hide'}</button>
      </div>
    </article>}
  </section>;
}
