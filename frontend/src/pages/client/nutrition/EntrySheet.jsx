/**
 * ONE LOGGED FOOD: how much, which meal, or its numbers.
 *
 * An entry whose amount was never recorded is one serving, and its numbers
 * go with the change, so "two" doubles it instead of dividing it by fifty.
 */
import { useState } from 'react';
import { Sheet } from '../../../components/UI.jsx';
import { Glyph } from '../../../components/nutrition/logger/glyphs.jsx';
import { SLOTS, fromUsual, mealGroup, priceItem, stepQty } from '../../../components/nutrition/logger/plate.js';
import { Field, Numbers } from './bits.jsx';
import { MACROS, isPlanMeal, r1 } from './day.js';
import '../../../components/nutrition/logger/logger.css';

const KEYS = ['calories', 'protein', 'carbs', 'fat'];

export default function EntrySheet({ open, meal: m, onSave, onRemove, onTick, onClose }) {
  const plan = isPlanMeal(m);
  const [item, setItem] = useState(() => fromUsual(m));
  const [typing, setTyping] = useState(null);
  const [slot, setSlot] = useState(() => mealGroup(m.slot));
  const [own, setOwn] = useState(null); // typed numbers, as text
  const [error, setError] = useState('');

  if (plan) {
    return (
      <Sheet open={open} onClose={onClose} title={m.name} sub={m.eaten ? 'Eaten' : 'In your plan for today'}
        footer={onTick && <button type="button" className={m.eaten ? 'btn-secondary btn-lg btn-block' : 'btn-primary btn-lg btn-block'} onClick={() => { onTick(m); onClose(); }}>{m.eaten ? 'I did not eat this' : 'I ate this'}</button>}>
        <div className="nt-sheet"><Numbers food={m} />{m.foods && <p className="nt-foods">{m.foods}</p>}</div>
      </Sheet>
    );
  }

  const { grams: _g, ...scaled } = priceItem(item);
  const now = { ...scaled, protein: r1(scaled.protein), carbs: r1(scaled.carbs), fat: r1(scaled.fat) };
  const recorded = Number(m.quantity) > 0;
  const moved = item.qty !== (recorded ? Number(m.quantity) : 1);
  const refiled = slot !== mealGroup(m.slot);
  const qty = (q) => { setItem({ ...item, qty: q }); setOwn(null); setError(''); };

  const save = () => {
    let numbers = null;
    if (own) {
      numbers = Object.fromEntries(KEYS.map((k) => [k, Number(String(own[k]).trim().replace(',', '.') || 0)]));
      if (KEYS.some((k) => !(numbers[k] >= 0)) || numbers.calories > 10000 || MACROS.some((x) => numbers[x.key] > 1000)) { setError('Check those numbers.'); return; }
    } else if (moved && !recorded) numbers = now;
    const amount = moved || (own && !recorded) ? { quantity: item.qty, unit: m.unit || 'serving' } : {};
    const body = { ...amount, ...(refiled ? { slot } : {}), ...numbers };
    onClose();
    if (Object.keys(body).length) onSave(m, body, { ...body, ...(moved && !numbers ? now : {}) });
  };

  return (
    <Sheet open={open} onClose={onClose} title={m.name}
      footer={<div className="nt-log"><button type="button" className="btn-danger-quiet btn-lg" onClick={() => { onClose(); onRemove(m); }}>Remove</button><button type="button" className="btn-primary btn-lg" onClick={save}>Save</button></div>}>
      <div className="nt-sheet">
        {own ? (
          <div className="nt-form">
            <div className="nt-form-4">{[{ key: 'calories', label: 'Calories' }, ...MACROS].map((x) => <Field key={x.key} label={x.label} unit={x.key === 'calories' ? 'kcal' : 'g'} value={own[x.key]} onChange={(v) => { setOwn({ ...own, [x.key]: v }); setError(''); }} />)}</div>
            {error && <p data-tone="bad" role="alert">{error}</p>}
          </div>
        ) : <Numbers food={now} />}
        <div className="nt-howmuch">
          <button type="button" onClick={() => qty(stepQty(item, -1))} aria-label="Less"><Glyph name="minus" size={20} sw={2.4} /></button>
          <label>
            <input type="text" inputMode="decimal" aria-label={`Amount, ${m.unit || 'servings'}`} value={typing ?? String(Math.round(item.qty * 100) / 100)}
              onChange={(e) => { const v = e.target.value.replace(',', '.'); setTyping(v); if (Number(v) > 0 && Number(v) <= 9999) qty(Number(v)); }} onBlur={() => setTyping(null)} />
            <span>{m.unit || 'serving'}</span>
          </label>
          <button type="button" onClick={() => qty(stepQty(item, +1))} aria-label="More"><Glyph name="plus" size={20} sw={2.4} /></button>
        </div>
        <div className="nl-chips" role="radiogroup" aria-label="Meal">
          {SLOTS.map((s) => <button key={s.key} type="button" role="radio" aria-checked={slot === s.key} className="nl-chip" onClick={() => setSlot(s.key)}>{s.label}</button>)}
        </div>
        {!own && <button type="button" className="pg-link" onClick={() => setOwn(Object.fromEntries(KEYS.map((k) => [k, String(now[k])])))}>These numbers are wrong</button>}
      </div>
    </Sheet>
  );
}
