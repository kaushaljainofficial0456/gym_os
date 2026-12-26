/**
 * ADD FOOD: the page's plate, with every way to put something on it.
 *
 *   plate      type or say it, scan it, or pick from what you usually have
 *   saved      your saved foods and meals
 *   own        a food by its numbers
 *   pack       a scanned pack nobody has added yet
 *   name       save the plate as a meal
 *   editFood, editMeal   correct a saved one
 *
 * Whatever it came from, it lands on the plate, where its amount is set, and
 * is logged from there, the same way as everything else.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../../../api.js';
import { Sheet, useConfirm } from '../../../components/UI.jsx';
import BarcodeScanner from '../../../components/BarcodeScanner.jsx';
import Icon from '../../../components/Icon.jsx';
import FoodResults from '../../../components/nutrition/logger/FoodResults.jsx';
import PlateInput from '../../../components/nutrition/logger/PlateInput.jsx';
import PlateList from '../../../components/nutrition/logger/PlateList.jsx';
import { Glyph, Wait } from '../../../components/nutrition/logger/glyphs.jsx';
import { fromBarcode, fromUsual, parseServing, slotLabel, toLogItems } from '../../../components/nutrition/logger/plate.js';
import { useGlide } from '../../../design/motion/glide.js';
import { Roll } from '../../../design/motion/roll.jsx';
import FoodForm from './FoodForm.jsx';
import Saved from './Saved.jsx';
import SlotPick from './SlotPick.jsx';
import { Field } from './bits.jsx';
import { MACROS, amountOf, dayName, grams, n0, onDay } from './day.js';

const TITLES = { plate: 'Add food', saved: 'Saved foods and meals', own: 'Your own numbers', pack: 'New product', name: 'Save as a meal', editFood: 'Edit food', editMeal: 'Edit meal' };
const send = (path, method, body) => api(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) });

export default function AddSheet({ open, start = 'plate', plate, slot, onSlot, usuals, recent, day, today, onRepeat, onClose, say }) {
  const [step, setStep] = useState(start);
  const [scanning, setScanning] = useState(false);
  const [code, setCode] = useState('');
  const [one, setOne] = useState(null);           // the saved food or meal being corrected
  const [confirm, confirmDialog] = useConfirm();
  const body = useRef(null);
  const glide = useGlide();
  const hold = useCallback((el) => { body.current = el; glide(el); }, [glide]);
  const { items, busy, totals } = plate;

  const go = (s) => { setStep(s); body.current?.parentElement?.scrollTo?.({ top: 0 }); };
  const put = (list) => { plate.add(list); go('plate'); };
  const past = recent.filter((m) => m.slot === slot && m.date !== day).slice(0, 2);
  const empty = !plate.open && !plate.text.trim();

  const log = () => { if (plate.log()) onClose(); };
  const scanned = (item, number) => {
    setScanning(false);
    if (item) put([fromBarcode(item)]); else { setCode(number); go('pack'); }
  };
  const remove = async (kind) => {
    if (!(await confirm({ title: `Delete ${one.name}?`, body: 'Days you already logged it on stay as they are.', confirmLabel: 'Delete' }))) return;
    try { await send(`/me/${kind}/${one.id}`, 'DELETE'); go('saved'); } catch (e) { say(e.message || 'Could not delete that.'); }
  };

  const footer = step === 'plate' && items.length > 0 ? (
    <div className="nt-log">
      <div><b><Roll value={totals.calories} from={totals.calories} format={n0} /> kcal</b><small>{MACROS.map((m) => `${grams(totals[m.key])} g ${m.label.toLowerCase()}`).join(', ')}</small></div>
      <button type="button" className="btn-primary btn-lg" onClick={log} disabled={!!busy}>Log</button>
    </div>
  ) : null;

  return (
    <>
      <Sheet open={open} onClose={onClose} title={TITLES[step]} sub={step === 'plate' && day !== today ? dayName(day, today) : null} footer={footer} wide
        onBack={step === 'plate' ? null : () => go(step.startsWith('edit') ? 'saved' : 'plate')}>
        <div className="nt-sheet nt-step" key={step} ref={hold} data-glides>
          {step === 'plate' && (
            <>
              <h3 className="nt-add-h">Add to <SlotPick value={slot} onChange={onSlot} /></h3>
              <PlateInput plate={plate} placeholder="2 roti, dal and curd" label="Search for a food, or describe your meal" />
              {plate.error && <p className="nl-err" role="alert">{plate.error}</p>}
              <FoodResults plate={plate} />
              <PlateList plate={plate} label="Your plate" />
              <div className="nt-ways" role="group" aria-label="Other ways to add food">
                <button type="button" onClick={() => setScanning(true)} aria-label="Scan a barcode"><Glyph name="barcode" size={21} sw={1.8} /><span>Barcode</span></button>
                <button type="button" onClick={() => go('saved')} aria-label="Saved foods and meals"><Glyph name="saved" size={21} sw={1.8} /><span>Saved</span></button>
                <button type="button" onClick={() => go('own')} aria-label="Your own numbers"><Icon name="numbers" size={21} /><span>Numbers</span></button>
              </div>
              {items.length > 1 && <button type="button" className="pg-link" onClick={() => go('name')}>Save as a meal</button>}
              {empty && past.length > 0 && (
                <ul className="nt-list">
                  {past.map((m) => (
                    <li key={m.date}>
                      <button type="button" disabled={!!busy} onClick={async () => { if (await onRepeat(m)) onClose(); }}>
                        <i aria-hidden="true">{busy === 'repeat' ? <Wait /> : <Glyph name="again" size={15} />}</i>
                        <span><b>Same {slotLabel(m.slot).toLowerCase()} as {onDay(m.date, today)}</b><small>{m.items.map((x) => x.name).join(', ')}</small></span><strong>{n0(m.total.calories)}</strong>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {empty && usuals.length > 0 && (
                <section><h3>Often at {slotLabel(slot).toLowerCase()}</h3>
                  <ul className="nt-list">
                    {usuals.slice(0, 8).map((u) => (
                      <li key={u.name}><button type="button" onClick={() => plate.add([fromUsual(u)])}><i aria-hidden="true"><Glyph name="plus" size={15} sw={2.4} /></i><span><b>{u.name}</b><small>{amountOf(u)}</small></span><strong>{n0(u.calories)}</strong></button></li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
          {step === 'saved' && <Saved onAdd={put} say={say} onEdit={(kind, x) => { setOne(x); go(kind === 'food' ? 'editFood' : 'editMeal'); }} />}
          {step === 'own' && <FoodForm onDone={(f) => put([{ ...fromUsual(f), origin: 'own' }])} />}
          {step === 'pack' && <FoodForm code={code} onDone={(_, made) => put([fromBarcode(made)])} />}
          {step === 'editFood' && <FoodForm food={{ ...one, ...parseServing(one.serving) }} onDone={() => go('saved')} onDelete={() => remove('foods')} />}
          {step === 'editMeal' && <MealForm meal={one} onDone={() => go('saved')} onDelete={() => remove('meals')} />}
          {step === 'name' && <MealForm items={toLogItems(items)} slot={slot} onDone={(name) => { say(`Saved ${name}`); go('plate'); }} />}
        </div>
      </Sheet>
      <BarcodeScanner open={scanning} onClose={() => setScanning(false)} onScanned={scanned} />
      {confirmDialog}
    </>
  );
}

/** Its name, and what is in it. */
function MealForm({ meal, items, slot, onDone, onDelete }) {
  const [name, setName] = useState(meal?.name || '');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // A plate saved under a name already there changes that meal's foods.
  const [saved, setSaved] = useState([]);
  useEffect(() => { if (!meal) api('/me/meals').then((r) => setSaved(r.meals || [])).catch(() => {}); }, [meal]);
  const twin = !meal && saved.find((m) => m.name.trim().toLowerCase() === name.trim().toLowerCase());
  const save = async (e) => {
    e.preventDefault();
    const clean = name.trim();
    if (!clean) { setError('Give it a name.'); return; }
    setBusy(true);
    try {
      if (meal) await send(`/me/meals/${meal.id}`, 'PUT', { name: clean });
      else await send(twin ? `/me/meals/${twin.id}` : '/me/meals', twin ? 'PUT' : 'POST', { name: clean, slot, foods: items.map((i) => i.name).join(', ').slice(0, 300), items: items.map(({ name: n, quantity, unit, calories, protein, carbs, fat }) => ({ name: n, quantity, unit, calories, protein, carbs, fat })) });
      onDone(clean);
    } catch (err) { setError(err.message || 'Could not save that. Try again.'); setBusy(false); }
  };
  return (
    <form className="nt-form" onSubmit={save} noValidate>
      <Field text label="Name" value={name} onChange={(v) => { setName(v); setError(''); }} placeholder={slot ? `Usual ${slotLabel(slot).toLowerCase()}` : ''} maxLength={80} />
      <p>{meal ? meal.foods : items.map((i) => `${amountOf(i)} ${i.name}`).join(', ')}</p>
      {twin && <p>Replaces the {twin.name} you saved before.</p>}
      {error && <p data-tone="bad" role="alert">{error}</p>}
      <button type="submit" className="btn-primary btn-lg" disabled={busy}>{busy ? <Wait /> : 'Save'}</button>
      {onDelete && <button type="button" className="btn-danger-quiet" disabled={busy} onClick={onDelete}>Delete this meal</button>}
    </form>
  );
}
