/**
 * THE DAILY TARGET: calories and the three macros, typed, or the ones worked
 * out from height, weight, age and goal. Calories and macros are checked
 * against each other out loud; which one gives way is the person's choice.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../../api.js';
import { calculateCaloriesFromMacros } from '../../../nutritionCalc.js';
import { Sheet } from '../../../components/UI.jsx';
import { Wait } from '../../../components/nutrition/logger/glyphs.jsx';
import { Field } from './bits.jsx';
import { MACROS, n0, split } from './day.js';

const KEYS = ['calories', 'protein', 'carbs', 'fat'];
const LIMITS = { calories: [500, 10000, 'Calories', 'kcal'], protein: [20, 500, 'Protein', 'g'], carbs: [20, 800, 'Carbs', 'g'], fat: [15, 300, 'Fat', 'g'] };
const NEED = { current_weight: 'weight', height_cm: 'height', age: 'age', sex: 'sex' };
const text = (t) => Object.fromEntries(KEYS.map((k) => [k, t?.[k] ? String(Math.round(t[k])) : '']));
const num = (v) => Number(String(v).trim().replace(',', '.'));
const words = (a) => (a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}` : a[0]);

export default function TargetSheet({ open, current, onClose, onSaved }) {
  const [f, setF] = useState(() => text(current));
  const [ours, setOurs] = useState(null);      // worked out from the profile
  const [missing, setMissing] = useState([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let on = true;
    api('/me/nutrition/targets').then((r) => {
      if (!on) return;
      setOurs(r.targets || null); setMissing(r.missing || []);
      if (!current && r.targets) setF((cur) => (KEYS.some((k) => cur[k]) ? cur : text(r.targets)));
    }).catch(() => {});
    return () => { on = false; };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (k) => (v) => { setF((cur) => ({ ...cur, [k]: v })); setError(''); };
  const by449 = calculateCaloriesFromMacros({ protein: num(f.protein), carbs: num(f.carbs), fat: num(f.fat) });
  const off = by449 && num(f.calories) && Math.abs(by449 - num(f.calories)) > 40;
  const same = ours && KEYS.every((k) => num(f[k]) === Math.round(ours[k]));
  const parts = split({ protein: num(f.protein) || 0, carbs: num(f.carbs) || 0, fat: num(f.fat) || 0 });

  const save = async (e) => {
    e.preventDefault();
    for (const k of KEYS) { const [lo, hi, label, unit] = LIMITS[k]; const v = num(f[k]); if (!(v >= lo && v <= hi)) { setError(`${label}: between ${lo} and ${n0(hi)} ${unit}.`); return; } }
    setBusy(true);
    try {
      await api('/me/nutrition/targets', { method: 'PUT', body: JSON.stringify({ ...Object.fromEntries(KEYS.map((k) => [k, Math.round(num(f[k]))])), name: same ? 'My Nutrition Plan' : 'My Nutrition Plan (Manual)' }) });
      onSaved();
    } catch (err) { setError(err.message || 'Could not save that. Try again.'); setBusy(false); }
  };

  return (
    <Sheet open={open} onClose={onClose} title="Daily target">
      <form className="nt-sheet nt-form" onSubmit={save} noValidate>
        {missing.length > 0 && <p>Add your {words(missing.map((k) => NEED[k] || k))} and Barbell can work one out for you. <Link className="pg-link" to="/app/client/profile?section=goal">Open profile</Link></p>}
        <div className="nt-target"><Field label="Calories a day" unit="kcal" value={f.calories} onChange={set('calories')} /></div>
        <span className="nt-split" aria-hidden="true">{parts && MACROS.map((m, i) => <i key={m.key} style={{ flexGrow: parts[i], background: m.color }} />)}</span>
        <div className="nt-form-3">{MACROS.map((m, i) => <Field key={m.key} label={m.label} unit="g" value={f[m.key]} onChange={set(m.key)} note={parts ? `${Math.round(parts[i] * 100)}%` : ' '} />)}</div>
        {off && <p>These come to {n0(by449)} kcal. <button type="button" className="pg-link" onClick={() => set('calories')(String(by449))}>Use {n0(by449)}</button></p>}
        {ours && !same && <button type="button" className="nt-ours" onClick={() => { setF(text(ours)); setError(''); }}><span><b>Suggested for you</b><small>{n0(ours.calories)} kcal, {n0(ours.protein)} g protein, {n0(ours.carbs)} g carbs, {n0(ours.fat)} g fat</small></span><em>Use</em></button>}
        {error && <p data-tone="bad" role="alert">{error}</p>}
        <button type="submit" className="btn-primary btn-lg" disabled={busy}>{busy ? <Wait /> : 'Save target'}</button>
      </form>
    </Sheet>
  );
}
