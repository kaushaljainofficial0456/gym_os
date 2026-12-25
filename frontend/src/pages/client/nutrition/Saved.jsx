/**
 * SAVED FOODS AND MEALS. Tap one and it is on the plate, at the amount it
 * was saved for, where the amount can still be changed. The pencil corrects
 * the saved one itself; what was already logged from it stays as logged.
 */
import { useEffect, useState } from 'react';
import { api } from '../../../api.js';
import { useFetch } from '../../../utils.js';
import { Empty, ErrorState } from '../../../components/UI.jsx';
import Icon from '../../../components/Icon.jsx';
import { Glyph, Wait } from '../../../components/nutrition/logger/glyphs.jsx';
import { fromMealItem, fromSavedFood, fromUsual } from '../../../components/nutrition/logger/plate.js';
import { grams, n0 } from './day.js';

export default function Saved({ onAdd, onEdit, say }) {
  const foods = useFetch(() => api('/me/foods'), [], { keep: '/me/foods' });
  const meals = useFetch(() => api('/me/meals'), [], { keep: '/me/meals' });
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(null);
  // A meal someone shared, added while this is open (SharedInboxSheet).
  useEffect(() => {
    const again = () => meals.reload({ silent: true });
    window.addEventListener('skos:meals-changed', again);
    return () => window.removeEventListener('skos:meals-changed', again);
  }, [meals.reload]);

  if (foods.error || meals.error) return <ErrorState error={foods.error || meals.error} onRetry={() => { foods.reload(); meals.reload(); }} />;
  if (!foods.data || !meals.data) return <div className="skeleton" style={{ height: 220, borderRadius: 18 }} aria-label="Loading what you saved" />;

  const like = (x) => x.name.toLowerCase().includes(q.trim().toLowerCase());
  const mine = foods.data.mine || [];
  const all = mine.length + meals.data.meals.length;
  if (!all) return <Empty art="bowl" title="Nothing saved yet" hint="Put a few foods on the plate, then tap “Save as a meal”." />;

  const addMeal = async (m) => {
    setBusy(m.id);
    try {
      const { items } = m.item_count > 0 ? await api(`/me/meals/${m.id}/items`) : { items: [] };
      onAdd(items.length ? items.map(fromMealItem) : [{ ...fromUsual({ ...m, quantity: 1, unit: 'serving' }), origin: 'saved' }]);
    } catch (e) { say(e.message || 'Could not open that meal.'); setBusy(null); }
  };
  const Row = ({ x, kind, note, onTap }) => (
    <li>
      <button type="button" disabled={!!busy} onClick={onTap}><i aria-hidden="true">{busy === x.id ? <Wait /> : <Glyph name="plus" size={15} sw={2.4} />}</i><span><b>{x.name}</b><small>{note}</small></span></button>
      <button type="button" className="nt-pen" onClick={() => onEdit(kind, x)} aria-label={`Edit ${x.name}`}><Icon name="note" size={17} /></button>
    </li>
  );
  const M = meals.data.meals.filter(like); const F = mine.filter(like);
  return (
    <div className="nt-saved">
      {all > 8 && <input className="input" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search what you saved" aria-label="Search what you saved" />}
      {M.length > 0 && <section><h3>Meals</h3><ul>{M.map((m) => <Row key={m.id} x={m} kind="meal" note={`${m.item_count > 1 ? `${m.item_count} foods, ` : ''}${n0(m.calories)} kcal, ${grams(m.protein)} g protein`} onTap={() => addMeal(m)} />)}</ul></section>}
      {F.length > 0 && <section><h3>Foods</h3><ul>{F.map((f) => <Row key={f.id} x={f} kind="food" note={`${f.serving || '100 g'}: ${n0(f.calories)} kcal, ${grams(f.protein)} g protein`} onTap={() => onAdd([fromSavedFood(f)])} />)}</ul></section>}
      {!M.length && !F.length && <p>Nothing saved called “{q.trim()}”.</p>}
    </div>
  );
}
