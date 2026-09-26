import {
  CATEGORIES, SUBCATEGORIES, HUES, SATURATIONS, VALUES, FITS, MATERIALS,
  PATTERNS, LENGTHS, WARMTHS, STYLE_LABELS, displayGarmentValue,
} from '../shared/garment-taxonomy.mjs';

const visibleHues = HUES.filter((hue) => hue !== 'unknown');
const visibleTextures = ['smooth', 'knitted', 'textured', 'matte', 'glossy', 'fuzzy', 'sheer', 'quilted'];
const labels = {
  cotton_like: 'Cotton', linen_like: 'Linen', wool_like: 'Wool', silk_satin_like: 'Silk/Satin',
  knitted: 'Knit',
};
const display = (option) => labels[option] || displayGarmentValue(option);

function FieldLabel({ label, review }) {
  return <>{label}{review && <small className="metadata-review">Review suggestion</small>}</>;
}

function SelectField({ label, value, options, onChange, review }) {
  const visible = options.filter((option) => option !== 'unknown');
  return <label className="metadata-field">
    <span><FieldLabel label={label} review={review} /></span>
    <select value={visible.includes(value) ? value : ''} onChange={(event) => onChange(event.target.value)}>
      <option value="" disabled>Select {label.toLowerCase()}</option>
      {visible.map((option) => <option key={option} value={option}>{display(option)}</option>)}
    </select>
  </label>;
}

function MultiField({ label, value = [], options, onChange, review, disabledOption }) {
  return <fieldset className="metadata-field metadata-multi">
    <legend><FieldLabel label={label} review={review} /></legend>
    <div className="metadata-options">
      {options.map((option) => <button key={option} type="button" className="metadata-chip"
        aria-pressed={value.includes(option)} disabled={option === disabledOption}
        onClick={() => {
          const next = value.includes(option) ? value.filter((item) => item !== option) : [...value.filter((item) => item !== 'unknown'), option];
          onChange(label === 'Material' && !next.length ? ['unknown'] : next);
        }}>{label === 'Accent hues' && <span className={`metadata-swatch metadata-swatch--${option}`} aria-hidden="true" />}{display(option)}</button>)}
    </div>
  </fieldset>;
}

function StyleField({ name, labels, value, onChange, review }) {
  return <div className="metadata-style-row" role="group" aria-label={display(name)}>
    <div className="metadata-style-heading"><span><FieldLabel label={display(name)} review={review} /></span><span className="metadata-style-value">{value || '—'} / 5</span></div>
    <div className="metadata-segments">{labels.map((label, index) => <button key={index} type="button" aria-label={`${display(name)} ${index + 1}: ${label}`} aria-pressed={value === index + 1} onClick={() => onChange(index + 1)}>{index + 1}</button>)}</div>
    <div className="metadata-style-endpoints"><span>{labels[0]}</span><span>{labels[4]}</span></div>
  </div>;
}

export function GarmentMetadataEditor({ value, onChange, confidence = {}, aiDescription = '' }) {
  const color = value.color || {};
  const style = value.style || {};
  const physical = value.physical || {};
  const review = (section, key) => typeof (section ? confidence[section]?.[key] : confidence[key]) === 'number'
    && (section ? confidence[section][key] : confidence[key]) < 0.65;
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
    <section className="metadata-section" aria-labelledby="metadata-basic"><h3 id="metadata-basic">Basic details</h3><div className="metadata-grid metadata-basic-grid">
      <label className="metadata-field metadata-name"><span><FieldLabel label="Name" review={review(null, 'name')} /></span><input value={value.name ?? ''} onChange={(event) => onChange({ ...value, name: event.target.value })} required /></label>
      <SelectField label="Category" value={value.category} options={CATEGORIES} onChange={changeCategory} review={review(null, 'category')} />
      <SelectField label="Subcategory" value={value.subcategory} options={SUBCATEGORIES[value.category] || []} onChange={(subcategory) => onChange({ ...value, subcategory })} review={review(null, 'subcategory')} />
    </div></section>

    <section className="metadata-section" aria-labelledby="metadata-color"><h3 id="metadata-color">Color</h3><div className="metadata-grid metadata-color-grid">
      <SelectField label="Hue" value={color.hue} options={visibleHues} onChange={(hue) => onChange({ ...value, color: { ...color, hue, accent_hues: (color.accent_hues || []).filter((item) => item !== hue) } })} review={review('color', 'hue')} />
      <SelectField label="Saturation" value={color.saturation} options={SATURATIONS} onChange={(next) => changeGroup('color', 'saturation', next)} review={review('color', 'saturation')} />
      <SelectField label="Brightness" value={color.value} options={VALUES} onChange={(next) => changeGroup('color', 'value', next)} review={review('color', 'value')} />
      <MultiField label="Accent hues" value={color.accent_hues} options={visibleHues} disabledOption={color.hue} onChange={(next) => changeGroup('color', 'accent_hues', next)} review={review('color', 'accent_hues')} />
    </div></section>

    <section className="metadata-section" aria-labelledby="metadata-style"><h3 id="metadata-style">Style</h3><div className="metadata-style-grid">
      {Object.entries(STYLE_LABELS).map(([key, labels]) => <StyleField key={key} name={key} labels={labels} value={style[key]} onChange={(next) => changeGroup('style', key, next)} review={review('style', key)} />)}
    </div></section>

    <section className="metadata-section" aria-labelledby="metadata-physical"><h3 id="metadata-physical">Physical attributes</h3><div className="metadata-physical-grid">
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
