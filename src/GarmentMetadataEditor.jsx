import { useId, useRef, useState } from 'react';
import {
  CATEGORIES, SUBCATEGORIES, HUES, SATURATIONS, VALUES, FITS, MATERIALS,
  TEXTURES, PATTERNS, LENGTHS, WARMTHS, STYLE_LABELS, displayGarmentValue, validateGarmentMetadata,
} from '../shared/garment-taxonomy.mjs';

const visibleHues = HUES.filter((hue) => hue !== 'unknown');
const visibleTextures = TEXTURES.filter(item => item !== 'unknown');
const labels = {
  cotton_like: 'Cotton', linen_like: 'Linen', wool_like: 'Wool', silk_satin_like: 'Silk/Satin',
  knitted: 'Knit',
};
const display = (option) => labels[option] || displayGarmentValue(option);
const fieldName = key => key === 'value' ? 'Brightness' : display(key);
const needsReview = confidence => typeof confidence === 'number' && confidence < 0.65;

export function reviewIssues(metadata, value) {
  try {
    validateGarmentMetadata({ ...metadata, ...value });
    return [];
  } catch (error) {
    if (!error.issues) throw error;
    return error.issues;
  }
}

function correction(issue, value) {
  const key = issue.path.split('.').pop().split('[')[0];
  if (issue.code === 'hue_saturation_mismatch') {
    return ['black', 'white', 'gray'].includes(value.color.hue)
      ? 'Choose Neutral saturation for this hue.'
      : 'Choose Muted, Moderate or Vivid saturation for this hue.';
  }
  if (issue.code === 'primary_duplicate') return 'Remove the main hue from Accent hues.';
  if (key === 'name') return 'Enter a name.';
  if (key === 'material') return 'Choose at least one material.';
  return `Choose a valid ${fieldName(key).toLowerCase()}.`;
}

export function GarmentReview({ metadata, value, onChange, image }) {
  const [editing, setEditing] = useState(false);
  const editor = useRef(null);
  const id = useId();
  const issues = reviewIssues(metadata, value);
  const open = editing || issues.length > 0;
  const flagged = Object.entries(metadata.confidence || {}).flatMap(([key, score]) => {
    if (key === 'bounding_box') return needsReview(score) ? ['Crop'] : [];
    if (needsReview(score)) return [fieldName(key)];
    return Object.entries(score || {}).filter(([, n]) => needsReview(n)).map(([field]) => fieldName(field));
  });
  const hue = value.color?.hue;
  return <div className="garment-review">
    <div className="review-summary">
      <img src={image} alt={`Crop of ${value.name || 'garment'}`} />
      <div>
        <strong>{value.name || 'Unnamed piece'}</strong>
        <span>{[value.category, value.subcategory].map(display).filter(Boolean).join(' · ')}</span>
        <span><i className={`metadata-swatch metadata-swatch--${hue}`} />{display(hue) || 'Choose a color'}</span>
      </div>
    </div>
    {flagged.length > 0 && <p className="review-flags">Check {flagged.join(', ').toLowerCase()}</p>}
    {issues.length > 0 && <div className="review-errors" role="alert">{issues.map((issue, index) => {
      const field = fieldName(issue.path.split('.').pop().split('[')[0]);
      return <button key={index} type="button" onClick={() => {
        const group = [...editor.current.querySelectorAll('[data-field]')].find(el => el.dataset.field === field);
        group?.querySelector('input, select, button:enabled')?.focus();
      }}>{correction(issue, value)}</button>;
    })}</div>}
    <button className="review-toggle" type="button" aria-expanded={open} aria-controls={id}
      disabled={issues.length > 0} onClick={() => setEditing(!editing)}>
      {open ? issues.length ? 'Edit details to continue' : 'Done editing' : 'Edit details'}
    </button>
    <div id={id} ref={editor} hidden={!open}>
      {open && <GarmentMetadataEditor value={value} onChange={onChange} confidence={metadata.confidence} aiDescription={metadata.ai_description} />}
    </div>
  </div>;
}

function FieldLabel({ label, review }) {
  return <>{label}{review && <small className="metadata-review">Review suggestion</small>}</>;
}

function SelectField({ label, value, options, onChange, review }) {
  const visible = options.filter((option) => option !== 'unknown');
  return <label className="metadata-field" data-field={label}>
    <span><FieldLabel label={label} review={review} /></span>
    <select value={visible.includes(value) ? value : ''} onChange={(event) => onChange(event.target.value)}>
      <option value="" disabled>Select {label.toLowerCase()}</option>
      {visible.map((option) => <option key={option} value={option}>{display(option)}</option>)}
    </select>
  </label>;
}

function MultiField({ label, value = [], options, onChange, review, disabledOption }) {
  return <fieldset className="metadata-field metadata-multi" data-field={label}>
    <legend><FieldLabel label={label} review={review} /></legend>
    <div className="metadata-options">
      {options.map((option) => <button key={option} type="button" className="metadata-chip"
        aria-pressed={value.includes(option)} disabled={option === disabledOption && !value.includes(option)}
        onClick={() => {
          const next = value.includes(option) ? value.filter((item) => item !== option) : [...value.filter((item) => item !== 'unknown'), option];
          onChange(label === 'Material' && !next.length ? ['unknown'] : next);
        }}>{label === 'Accent hues' && <span className={`metadata-swatch metadata-swatch--${option}`} aria-hidden="true" />}{display(option)}</button>)}
    </div>
  </fieldset>;
}

function StyleField({ name, labels, value, onChange, review }) {
  return <div className="metadata-style-row" data-field={display(name)} role="group" aria-label={display(name)}>
    <div className="metadata-style-heading"><span><FieldLabel label={display(name)} review={review} /></span><span className="metadata-style-value">{value || '—'} / 5</span></div>
    <div className="metadata-segments">{labels.map((label, index) => <button key={index} type="button" aria-label={`${display(name)} ${index + 1}: ${label}`} aria-pressed={value === index + 1} onClick={() => onChange(index + 1)}>{index + 1}</button>)}</div>
    <div className="metadata-style-endpoints"><span>{labels[0]}</span><span>{labels[4]}</span></div>
  </div>;
}

export function GarmentMetadataEditor({ value, onChange, confidence = {}, aiDescription = '' }) {
  const sectionId = useId();
  const color = value.color || {};
  const style = value.style || {};
  const physical = value.physical || {};
  const review = (section, key) => needsReview(section ? confidence[section]?.[key] : confidence[key]);
  const changeGroup = (group, key, next) => onChange({ ...value, [group]: { ...value[group], [key]: next } });
  const changeCategory = (category) => onChange({
    ...value, category, subcategory: SUBCATEGORIES[category][0],
    physical: { ...physical, ...(['shoes', 'accessory'].includes(category)
      ? { fit: 'not_applicable', length: 'not_applicable' }
      : { fit: physical.fit === 'not_applicable' ? 'unknown' : physical.fit, length: physical.length === 'not_applicable' ? 'unknown' : physical.length }) },
  });
  const fitOptions = ['shoes', 'accessory'].includes(value.category) ? ['not_applicable'] : FITS.filter((item) => item !== 'not_applicable');
  const lengthOptions = ['shoes', 'accessory'].includes(value.category) ? ['not_applicable'] : LENGTHS.filter((item) => item !== 'not_applicable');

  return <div className="metadata-editor">
    <section className="metadata-section" aria-labelledby={sectionId + "-basic"}><h3 id={sectionId + "-basic"}>Basic details</h3><div className="metadata-grid metadata-basic-grid">
      <label className="metadata-field metadata-name" data-field="Name"><span><FieldLabel label="Name" review={review(null, 'name')} /></span><input value={value.name ?? ''} onChange={(event) => onChange({ ...value, name: event.target.value })} required /></label>
      <SelectField label="Category" value={value.category} options={CATEGORIES} onChange={changeCategory} review={review(null, 'category')} />
      <SelectField label="Subcategory" value={value.subcategory} options={SUBCATEGORIES[value.category] || []} onChange={(subcategory) => onChange({ ...value, subcategory })} review={review(null, 'subcategory')} />
    </div></section>

    <section className="metadata-section" aria-labelledby={sectionId + "-color"}><h3 id={sectionId + "-color"}>Color</h3><div className="metadata-grid metadata-color-grid">
      <SelectField label="Hue" value={color.hue} options={visibleHues} onChange={(hue) => onChange({ ...value, color: { ...color, hue, accent_hues: (color.accent_hues || []).filter((item) => item !== hue) } })} review={review('color', 'hue')} />
      <SelectField label="Saturation" value={color.saturation} options={SATURATIONS} onChange={(next) => changeGroup('color', 'saturation', next)} review={review('color', 'saturation')} />
      <SelectField label="Brightness" value={color.value} options={VALUES} onChange={(next) => changeGroup('color', 'value', next)} review={review('color', 'value')} />
      <MultiField label="Accent hues" value={color.accent_hues} options={visibleHues} disabledOption={color.hue} onChange={(next) => changeGroup('color', 'accent_hues', next)} review={review('color', 'accent_hues')} />
    </div></section>

    <section className="metadata-section" aria-labelledby={sectionId + "-style"}><h3 id={sectionId + "-style"}>Style</h3><div className="metadata-style-grid">
      {Object.entries(STYLE_LABELS).map(([key, labels]) => <StyleField key={key} name={key} labels={labels} value={style[key]} onChange={(next) => changeGroup('style', key, next)} review={review('style', key)} />)}
    </div></section>

    <section className="metadata-section" aria-labelledby={sectionId + "-physical"}><h3 id={sectionId + "-physical"}>Physical attributes</h3><div className="metadata-physical-grid">
      <div className="metadata-physical-column">
        <SelectField label="Fit" value={physical.fit} options={fitOptions} onChange={(next) => changeGroup('physical', 'fit', next)} review={review('physical', 'fit')} />
        <SelectField label="Pattern" value={physical.pattern} options={PATTERNS} onChange={(next) => changeGroup('physical', 'pattern', next)} review={review('physical', 'pattern')} />
        <SelectField label="Warmth" value={physical.warmth} options={WARMTHS} onChange={(next) => changeGroup('physical', 'warmth', next)} review={review('physical', 'warmth')} />
      </div>
      <div className="metadata-physical-column">
        <MultiField label="Material" value={physical.material} options={MATERIALS.filter((item) => item !== 'unknown')} onChange={(next) => changeGroup('physical', 'material', next)} review={review('physical', 'material')} />
        <SelectField label="Length" value={physical.length} options={lengthOptions} onChange={(next) => changeGroup('physical', 'length', next)} review={review('physical', 'length')} />
      </div>
      <MultiField label="Texture" value={physical.texture} options={visibleTextures} onChange={(next) => changeGroup('physical', 'texture', next)} review={review('physical', 'texture')} />
    </div></section>
    {aiDescription && <div className="metadata-description"><strong>AI description</strong><p>{aiDescription}</p></div>}
  </div>;
}
