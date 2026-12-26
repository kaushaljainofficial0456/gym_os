/**
 * A FOOD BY ITS NUMBERS: typed in, or read off a photo of the label.
 *
 * One form for the three times this happens: something you know the numbers
 * of, a scanned pack nobody has added yet (`code`), and correcting a food
 * you saved. What a photo is read as is only filled in; it is never saved
 * until the person has looked at it and pressed the button.
 */
import { useEffect, useRef, useState } from 'react';
import { api } from '../../../api.js';
import Icon from '../../../components/Icon.jsx';
import { Wait } from '../../../components/nutrition/logger/glyphs.jsx';
import { Field } from './bits.jsx';
import { MACROS, UNITS, asSavedFood, calorieHint, readFood } from './day.js';
import { SelectField } from '../../../components/pick/index.js';

const send = (path, method, body) => api(path, { method, body: JSON.stringify(body) });
const asText = (o) => Object.fromEntries(['name', 'amount', 'calories', 'protein', 'carbs', 'fat'].map((k) => [k, o?.[k] == null ? '' : String(o[k])]));
const readFile = (file) => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(file); });

/**
 * @param food  a saved food being corrected ({id, name, amount, unit, ...})
 * @param code  the barcode this product was scanned with
 * @param onDone(food, envelope)  the food at the amount typed; for a pack,
 *              what the server made of it
 */
export default function FoodForm({ food, code, onDone, onDelete }) {
  const [f, setF] = useState(() => ({ ...asText({ amount: code ? '' : 1, ...food }), brand: '', unit: code ? 'g' : food?.unit || 'serving' }));
  const [keep, setKeep] = useState(false);
  const [mine, setMine] = useState([]);
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const photo = useRef(null);
  const set = (k) => (v) => { setF((cur) => ({ ...cur, [k]: v })); setError(''); };
  const fresh = !food && !code;
  useEffect(() => { if (fresh) api('/me/foods').then((r) => setMine(r.mine || [])).catch(() => {}); }, [fresh]);
  const twin = fresh && mine.find((m) => m.name.trim().toLowerCase() === f.name.trim().toLowerCase());

  const readLabel = async (file) => {
    if (!file) return;
    if (!/^image\/(png|jpe?g|webp|gif)$/.test(file.type)) { setError('Choose a photo: PNG, JPEG, WebP or GIF.'); return; }
    if (file.size > 5 * 1024 * 1024) { setError('That photo is over 5 MB. Take a smaller one.'); return; }
    setBusy('photo'); setError(''); setNote('');
    try {
      const { fields: r = {}, note: said } = await send('/intel/label-scan', 'POST', { image: await readFile(file) });
      const got = (k, v) => (v || v === 0 ? { [k]: String(v) } : {});
      // Only a weight fills in the amount: "1 bar" is not 1 g.
      const weighed = /^(g|gm|gms|grams?)$/i.test(r?.unit || '') && r?.serving_size;
      setF((cur) => ({ ...cur, ...got('name', r?.name), ...got('brand', r?.brand), ...(weighed ? { amount: String(r.serving_size), unit: 'g' } : {}), ...got('calories', r?.calories), ...got('protein', r?.protein), ...got('carbs', r?.carbs), ...got('fat', r?.fat) }));
      setNote(r?.name || r?.calories ? 'Filled in from the photo. Check every number.' : said || 'Could not read that label. Type the numbers in.');
    } catch (e) { setError(e.message || 'Could not read that label. Type the numbers in.'); }
    setBusy(null);
  };

  const save = async (e) => {
    e.preventDefault();
    const { food: read, error: wrong } = readFood(f);
    if (wrong) { setError(wrong); return; }
    setBusy('save'); setError('');
    try {
      let envelope = null;
      if (code) {
        envelope = await send(`/intel/foods/barcode/${encodeURIComponent(code)}/manual`, 'POST', {
          name: read.name, ...(f.brand.trim() ? { brand: f.brand.trim().slice(0, 80) } : {}), serving_grams: read.quantity,
          calories: read.calories, protein: read.protein, carbs: read.carbs, fat: read.fat,
        });
      } else if (food) await send(`/me/foods/${food.id}`, 'PUT', asSavedFood(read));
      else if (keep) await (twin ? send(`/me/foods/${twin.id}`, 'PUT', asSavedFood(read)) : send('/me/foods', 'POST', asSavedFood(read)));
      onDone(read, envelope);
    } catch (err) { setError(err.message || 'Could not save that. Try again.'); setBusy(null); }
  };

  const hint = calorieHint(f);
  return (
    <form className="nt-form" onSubmit={save} noValidate>
      {code && <p>Nobody has added this pack yet. Copy one serving from the label and it will be known next time.</p>}
      {!food && (
        <button type="button" className="btn-secondary nt-photo" disabled={!!busy} onClick={() => photo.current.click()}>
          {busy === 'photo' ? <Wait /> : <Icon name="camera" size={18} />}{busy === 'photo' ? 'Reading the label…' : 'Fill in from a photo of the label'}
        </button>
      )}
      <input ref={photo} type="file" accept="image/png,image/jpeg,image/webp,image/gif" capture="environment" hidden aria-label="Photo of the label" onChange={(e) => { readLabel(e.target.files?.[0]); e.target.value = ''; }} />
      {note && <p role="status">{note}</p>}
      <Field text label="Name" value={f.name} onChange={set('name')} placeholder={code ? 'Name on the pack' : 'Protein shake'} maxLength={80} />
      {code && <Field text label="Brand (optional)" value={f.brand} onChange={set('brand')} maxLength={80} />}
      <div className="nt-form-for">
        <Field label={code ? 'One serving weighs' : 'For how much'} unit={code ? 'g' : null} value={f.amount} onChange={set('amount')} />
        {!code && (
          <label className="nt-field"><span>Unit</span>
            <SelectField value={f.unit} onChange={(e) => set('unit')(e.target.value)}>{[...new Set([...UNITS, f.unit])].map((u) => <option key={u}>{u}</option>)}</SelectField>
          </label>
        )}
      </div>
      <div className="nt-form-4">
        <Field label="Calories" unit="kcal" value={f.calories} onChange={set('calories')} />
        {MACROS.map((m) => <Field key={m.key} label={m.label} unit="g" value={f[m.key]} onChange={set(m.key)} />)}
      </div>
      {hint && <p>{hint}.</p>}
      {fresh && (
        <label className="nt-keep"><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
          <span>Save it for next time{keep && twin && <small>Replaces the {twin.name} you saved before</small>}</span></label>
      )}
      {error && <p data-tone="bad" role="alert">{error}</p>}
      <button type="submit" className="btn-primary btn-lg" disabled={!!busy}>{busy === 'save' ? <Wait /> : food ? 'Save' : 'Add to plate'}</button>
      {onDelete && <button type="button" className="btn-danger-quiet" disabled={!!busy} onClick={onDelete}>Delete this food</button>}
    </form>
  );
}
