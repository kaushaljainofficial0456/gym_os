/**
 * A PLATE BEING PUT TOGETHER: everything the food box on the page and the
 * full "Add food" sheet both do. It used to be written out twice, and the
 * two had already drifted (only the sheet could swap a food).
 *
 *   type or say it    a food name searches; a described meal is read
 *   check it          the foods, each with its amount
 *   log it            one call, one meal
 *
 * `slot` and `date` are where it will be filed; the caller owns them.
 *
 * LOGGING DOES NOT WAIT. The food is on the day the moment it is logged
 * (onSend), under ids made up here, while it is being saved. The real ids
 * follow (onSaved), or it is taken off again and put back on the plate
 * (onLost).
 */
import { useCallback, useRef, useState } from 'react';
import { api } from '../../../api.js';
import { fromPlateItem, fromSearchFood, plateTotals, toLogItems, looksLikeMeal, unitOf } from './plate.js';
import { useFoodSearch } from './FoodResults.jsx';
import { aiEstimateItem } from './ai.js';
import { useSpeech } from './useSpeech.js';

let made = 0;

export function usePlate({ slot, date, onSend, onSaved, onLost, enabled = true, initial }) {
  const [text, setText] = useState('');
  const [items, setItems] = useState(() => initial || []);
  const [unresolved, setUnresolved] = useState([]);
  const [busy, setBusy] = useState(null); // 'describe' | 'ai' | 'log' | 'swap' | a key of the caller's
  const [error, setError] = useState('');
  const [showAll, setShowAll] = useState(false);
  const search = useFoodSearch(text, { enabled });

  const type = useCallback((v) => { setText(v); setShowAll(false); setError(''); }, []);
  const add = (list) => setItems((cur) => [...cur, ...list]);
  const update = (id, next) => setItems((cur) => cur.map((x) => (x.id === id ? next : x)));
  const remove = (id) => setItems((cur) => cur.filter((x) => x.id !== id));
  const clear = () => { setItems([]); setUnresolved([]); setError(''); };

  /** Runs one thing at a time; what goes wrong is said, not swallowed. */
  const run = async (key, work, sorry) => {
    if (busy) return false;
    setBusy(key); setError('');
    try { return (await work()) ?? true; } catch (e) { setError(e.message || sorry); return false; } finally { setBusy(null); }
  };

  const describe = (raw) => {
    const q = String(raw || '').trim();
    if (!q) return undefined;
    return run('describe', async () => {
      const r = await api('/me/nutrition/describe', { method: 'POST', body: JSON.stringify({ text: q }) });
      const found = (r.items || []).map(fromPlateItem);
      add(found);
      setUnresolved(r.unresolved || []);
      if (!found.length && !(r.unresolved || []).length) throw new Error('No food found in that. Try its name.');
      type('');
    }, 'Could not read that. Try again.');
  };
  const speech = useSpeech({ onFinal: describe });

  const askAI = (query, key = 'ai') => run(key, async () => { const it = await aiEstimateItem(query); add([it]); }, 'No estimate came back.');
  const askAbout = async (q) => { if (await askAI(q)) type(''); };
  const askUnresolved = async (u, i) => { if (await askAI(u.fragment, `ai:u${i}`)) setUnresolved((cur) => cur.filter((x) => x !== u)); };
  const askInstead = async (it) => { if (await askAI(it.matchedFrom || it.name, `ai:${it.id}`)) remove(it.id); };

  const pick = (f) => { add([fromSearchFood(f)]); type(''); };

  /** Enter: a food name shows every match (the first two show while typing);
   *  a described meal is read as a meal. */
  const submit = () => {
    const q = text.trim();
    if (!q) return;
    if (!looksLikeMeal(q) && (search.results.length || search.searching) && !showAll) setShowAll(true);
    else describe(q);
  };

  const swap = (item, alt) => run('swap', async () => {
    const r = await api('/me/nutrition/item', { method: 'POST', body: JSON.stringify({ source_id: alt.source_id, ...(alt.staple_key ? { staple_key: alt.staple_key } : {}) }) });
    const next = fromPlateItem(r.item);
    // Keep the amount: 200 ml of milk swapped to buffalo milk is still
    // 200 ml, and 2 eggs swapped to fried eggs are still 2 eggs.
    const was = unitOf(item);
    const same = next.units.find((u) => u.label === was?.label);
    let kept = next;
    if (same) kept = { ...next, unitKey: same.key, qty: item.qty };
    else if (was?.key === 'typed' && was.grams) kept = { ...next, units: [was, ...next.units], unitKey: 'typed', qty: item.qty };
    else if (was?.grams) kept = { ...next, unitKey: 'g', qty: Math.round(was.grams * item.qty) };
    // The food swapped out is offered back, so a wrong tap is one tap to undo.
    kept.alternatives = [{ source_id: item.sourceId, staple_key: item.stapleKey, name: item.name }, ...next.alternatives.filter((a) => a.source_id !== item.sourceId)].filter((a) => a.source_id).slice(0, 3);
    update(item.id, { ...kept, id: item.id, assumed: item.assumed });
  }, 'Could not switch that food.');

  /** Logs the plate, or `list` straight away (one usual food). */
  const latest = useRef(items);
  latest.current = items;
  const log = (list) => {
    const mine = !list;
    const foods = list || items;
    if (!foods.length) return false;
    const sent = toLogItems(foods);
    // The rows as the day will list them.
    const rows = sent.map((x) => ({ ...x, id: `mlg_new_${made += 1}`, slot, eaten: true }));
    const saving = api('/me/nutrition/log-batch', { method: 'POST', body: JSON.stringify({ slot, ...(date ? { date } : {}), items: sent }) }).then((r) => r.ids);
    onSend?.({ rows, calories: plateTotals(foods).calories, saving });
    if (mine) clear();
    setError('');
    saving.then((ids) => onSaved?.({ rows, ids }), (e) => {
      onLost?.({ rows });
      if (mine && !latest.current.length) setItems(foods);
      setError(e.message || 'Could not log that. Try again.');
    });
    return true;
  };

  return {
    text, type, items, setItems, add, update, remove, clear, unresolved, busy, run, error: error || speech.error || '',
    search, showAll, setShowAll, pick, submit, describe, speech, askAbout, askUnresolved, askInstead, swap, log,
    totals: plateTotals(items), open: items.length > 0 || unresolved.length > 0,
  };
}
