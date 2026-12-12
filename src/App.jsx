import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Trash, X } from '@phosphor-icons/react';
import { WardrobeImportFlow } from './import-flow.jsx';
import { OptimizedImage } from './OptimizedImage.jsx';
import { GarmentMetadataEditor } from './GarmentMetadataEditor.jsx';
import { PurchasePage } from './PurchasePage.jsx';
import { OutfitsPage, presets } from './OutfitsPage.jsx';
import { SavedLooks } from './SavedLooks.jsx';
import { CATEGORIES, EDITABLE_GARMENT_FIELDS, displayGarmentValue, validateGarmentPatch } from '../shared/garment-taxonomy.mjs';

const categories = ['all', ...CATEGORIES];
const categoryOrder = Object.fromEntries(CATEGORIES.map((category, index) => [category, index]));
const editable = (metadata) => Object.fromEntries(EDITABLE_GARMENT_FIELDS.map((key) => [key, metadata?.[key]]));

function ItemViewer({ item, onClose, onSave, onDelete, onStyle }) {
  const [draft, setDraft] = useState(() => editable(item.metadata));
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);
  const [closeBlocked, setCloseBlocked] = useState(false);
  const dirty = JSON.stringify(draft) !== JSON.stringify(editable(item.metadata));

  useEffect(() => { setDraft(editable(item.metadata)); setError(''); }, [item]);
  useEffect(() => {
    document.body.classList.add('viewer-open');
    return () => document.body.classList.remove('viewer-open');
  }, []);
  const requestClose = () => { if (dirty) setCloseBlocked(true); else onClose(); };
  useEffect(() => {
    const onKeyDown = (event) => { if (event.key === 'Escape') requestClose(); };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  });
  const save = async () => {
    try {
      validateGarmentPatch(draft);
      setSaving(true);
      setError('');
      await onSave(item.id, draft);
      setCloseBlocked(false);
    } catch (requestError) {
      setError(requestError.issues?.map((issue) => `${issue.path}: ${issue.message}`).join('; ') || requestError.message);
    } finally { setSaving(false); }
  };

  return <div className="viewer-overlay" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && requestClose()}>
    <div className="viewer-entry"><aside className={`viewer editing${item.modeledImage ? ' has-modeled-image' : ''}`} role="dialog" aria-modal="true" aria-label="Selected wardrobe item">
      <button className="viewer-icon-close" type="button" onClick={requestClose} aria-label="Close viewer"><X size={24} weight="light" /></button>
      {item.modeledImage && <div className="modeled-hero"><OptimizedImage className="modeled-hero-photo" src={item.modeledImage} alt={`${draft.name || 'Garment'} worn by a model`} sizes="(max-width: 860px) 100vw, 520px" breakpoints={[320, 480, 640, 800, 1040]} /></div>}
      <div className="viewer-heading"><h2>{draft.name || displayGarmentValue(draft.subcategory || draft.category)}</h2></div>
      <div className="viewer-art"><OptimizedImage src={item.image} alt={draft.name || 'Selected garment'} sizes="(max-width: 520px) 40vw, 300px" breakpoints={[160, 240, 320, 480, 640]} priority /></div>
      <div className="viewer-details editing">
        <button type="button" className="primary-button style-this" disabled={saving}
          onClick={() => dirty ? setCloseBlocked(true) : onStyle(item.id)}>Style this</button>
        {closeBlocked && <p className="unsaved-notice" role="status">Save or cancel changes before leaving this piece.</p>}
        <GarmentMetadataEditor value={draft} onChange={setDraft} confidence={item.metadata?.confidence} aiDescription={item.metadata?.ai_description} />
        {error && <p className="status error" role="alert">{error}</p>}
        <div className="viewer-actions">
          <button className="delete-button" type="button" disabled={saving} onClick={() => onDelete(item.id)}><Trash size={15} /> Delete</button>
          <span className="action-spacer" />
          <button className="secondary-button" type="button" disabled={saving} onClick={onClose}>Cancel</button>
          <button className="primary-button" type="button" disabled={saving || !dirty || !draft.name?.trim() || !draft.physical?.material?.length} onClick={save}><Check size={15} weight="bold" /> {saving ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </aside></div>
  </div>;
}

export function App() {
  const [page, setPage] = useState('wardrobe');
  const [items, setItems] = useState([]);
  const [activeCategory, setActiveCategory] = useState('all');
  const [selectedId, setSelectedId] = useState(null);
  const [loading, setLoading] = useState(true);
  const outfits = useRef(null);
  const [looks, setLooks] = useState([]);
  const [savingLook, setSavingLook] = useState(false);
  const [lookError, setLookError] = useState('');
  const startOutfits = options => {
    setSelectedId(null);
    setPage('outfits');
    outfits.current.start(options);
    window.scrollTo(0, 0);
  };
  const updateLooks = async action => {
    setSavingLook(true);
    try {
      const response = await fetch('/api/import/looks', action ? {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action),
      } : { cache: 'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not load saved looks.');
      setLooks(data); setLookError('');
    } finally { setSavingLook(false); }
  };
  const [error, setError] = useState('');

  const refreshWardrobe = async () => {
    const response = await fetch('/api/import/wardrobe', { cache: 'no-store' });
    if (!response.ok) throw new Error('Could not load the wardrobe.');
    setItems(await response.json());
  };
  useEffect(() => {
    updateLooks().catch(failure => setLookError(failure.message));
    refreshWardrobe().catch((requestError) => setError(requestError.message)).finally(() => setLoading(false));
  }, []);

  const selectedItem = items.find((item) => item.id === selectedId);
  const visibleItems = useMemo(() => items
    .filter((item) => activeCategory === 'all' || item.metadata?.category === activeCategory)
    .sort((a, b) => (categoryOrder[a.metadata?.category] ?? 99) - (categoryOrder[b.metadata?.category] ?? 99) || a.id.localeCompare(b.id)),
  [items, activeCategory]);
  const saveItem = async (id, metadata) => {
    const response = await fetch(`/api/import/wardrobe/${encodeURIComponent(id)}`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ metadata }),
    });
    const saved = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(saved.error || 'Could not save this item.');
    setItems((current) => current.map((item) => item.id === id ? saved : item));
  };
  const deleteItem = async (id) => {
    try {
      const response = await fetch(`/api/import/wardrobe/${encodeURIComponent(id)}`, { method: 'DELETE' });
      if (!response.ok) throw new Error('Could not delete this item.');
      setItems((current) => current.filter((item) => item.id !== id));
      setSelectedId(null);
    } catch (requestError) { setError(requestError.message); }
  };
  const imported = () => refreshWardrobe().catch((requestError) => setError(requestError.message));

  return <div className={`app-shell${selectedItem ? ' has-selection' : ''}`}>
    <nav className="app-navigation" aria-label="Main navigation"><button type="button" aria-pressed={page === 'wardrobe'} onClick={() => setPage('wardrobe')}>Wardrobe</button><button type="button" aria-pressed={page === 'purchase'} onClick={() => { setPage('purchase'); setSelectedId(null); }}>Potential Purchase</button><button type="button" aria-pressed={page === 'outfits'} onClick={() => setPage('outfits')}>Outfits</button></nav>
    <div hidden={page !== 'purchase'}><PurchasePage items={items} onBought={refreshWardrobe} /></div>
    <div hidden={page !== 'outfits'}><OutfitsPage ref={outfits} items={items} onOpenItem={setSelectedId} looks={looks} onSaveLook={updateLooks} savingLook={savingLook} /></div>
    <div hidden={page !== 'wardrobe'}>
    <main className="gallery-pane"><header className="gallery-header">
      <div className="gallery-meta-row"><p className="piece-count">{items.length} {items.length === 1 ? 'piece' : 'pieces'}</p></div>
      {!!items.length && <section className="quick-looks">
        <h2>What are you dressing for?</h2>
        <div className="situations">{presets.map(preset => <button key={preset} onClick={() => startOutfits({ preset })}>{preset}<span aria-hidden="true">↗</span></button>)}</div>
      </section>}
      {!loading && !!looks.length && <SavedLooks looks={looks} items={items} onOpen={setSelectedId} busy={savingLook}
        onAction={action => updateLooks(action).catch(failure => setLookError(failure.message))} />}
      {lookError && <p role="alert" className="status error">{lookError}</p>}
      <nav className="category-nav" aria-label="Filter wardrobe by category">{categories.map((category) => <button key={category} type="button" className={activeCategory === category ? 'active' : ''} onClick={() => { setActiveCategory(category); setSelectedId(null); }} aria-pressed={activeCategory === category}>{displayGarmentValue(category)}</button>)}</nav>
    </header>
      {error && <p className="status error" role="alert">{error}</p>}
      {!error && loading && <p className="status">Loading wardrobe</p>}
      {!error && !loading && !items.length && <p className="status empty">Drop, paste, or add a photo to import your first piece.</p>}
      {!!items.length && <section className="gallery-grid" aria-label={`${displayGarmentValue(activeCategory)} wardrobe items`}>{visibleItems.map((item) => <button className={`gallery-item${selectedId === item.id ? ' selected' : ''}`} key={item.id} type="button" onClick={() => setSelectedId(item.id)} aria-label={`View ${item.metadata?.name || displayGarmentValue(item.metadata?.subcategory)}`} aria-pressed={selectedId === item.id} data-testid={`wardrobe-item-${item.id}`}><OptimizedImage src={item.thumbnail || item.image} alt="" sizes="(max-width: 520px) calc(50vw - 16px), (max-width: 860px) calc(33vw - 18px), 180px" breakpoints={[120, 180, 240, 320, 480]} /></button>)}</section>}
    </main>
    {page === 'wardrobe' && <WardrobeImportFlow empty={!loading && !items.length} onGarmentApproved={imported} onModeledApproved={imported} />}
    </div>
    {selectedItem && <ItemViewer item={selectedItem} onStyle={itemId => startOutfits({ itemId })} onClose={() => setSelectedId(null)} onSave={saveItem} onDelete={deleteItem} />}
  </div>;
}
