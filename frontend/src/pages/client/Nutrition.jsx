/**
 * NUTRITION: what is left today, and the fastest way to log food.
 *
 * One day at a time, chosen on the strip (?day=2026-12-23), today unless
 * asked. Any day can be looked at and corrected; food added there is filed
 * on that day. Everything on the page is one answer from the server
 * (GET /me/nutrition/days), so the strip, the rings, the list and the totals
 * cannot disagree, and a change is on screen before it is saved.
 *
 * ONE PLATE. What is being put together belongs to the page, not to a card:
 * the food box and the "Add food" sheet are two views of it (closing the
 * sheet loses nothing), and the rings show what it would come to.
 */
import { Suspense, memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useOutletContext, useSearchParams } from 'react-router-dom';
import { lazyWithReload as lazy } from '../../lazyWithReload.js';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { ErrorState } from '../../components/UI.jsx';
import Icon from '../../components/Icon.jsx';
import { AnimatePresence, motion, useReducedMotion } from '../../design/motion/index.jsx';
import { useGlide } from '../../design/motion/glide.js';
import { useLater } from '../../design/motion/later.js';
import { usePlate } from '../../components/nutrition/logger/usePlate.js';
import { slotForTime, slotLabel } from '../../components/nutrition/logger/plate.js';
import { shiftDay } from './progress/model.js';
import { EMPTY_DAY, dayName, eatenOf, ahead, n0, openSlot, windowFor, withDay } from './nutrition/day.js';
import DayStrip from './nutrition/DayStrip.jsx';
import Hero from './nutrition/Hero.jsx';
import Composer from './nutrition/Composer.jsx';
import Meals from './nutrition/Meals.jsx';
import Water from './nutrition/Water.jsx';
import EnergyCard from './nutrition/Energy.jsx';
import BalanceCard from './nutrition/Balance.jsx';
import SupplementsCard from './nutrition/Supplements.jsx';
import MoreCard from './nutrition/More.jsx';
import Toast, { useToast } from './nutrition/Toast.jsx';
import './nutrition/nutrition.css';

const AddSheet = lazy(() => import('./nutrition/AddSheet.jsx'));
const EntrySheet = lazy(() => import('./nutrition/EntrySheet.jsx'));
const BreakdownSheet = lazy(() => import('./nutrition/BreakdownSheet.jsx'));
const TargetSheet = lazy(() => import('./nutrition/TargetSheet.jsx'));
const SupplementsSheet = lazy(() => import('./nutrition/SupplementsSheet.jsx'));
const ShareMealsSheet = lazy(() => import('../../components/nutrition/ShareMealsSheet.jsx'));

// The page draws again with every letter typed into the food box. These have
// nothing to do with that.
const Balance = memo(BalanceCard);
const Supplements = memo(SupplementsCard);
const Energy = memo(EnergyCard);
const More = memo(MoreCard);

const DAYS = '/me/nutrition/days';
const KEY = /^\d{4}-\d{2}-\d{2}$/;
const send = (path, method, body) => api(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) });

/** Today as Home already has it, while the three weeks are on their way. */
function fromHome(home) {
  if (!home?.today || !home.nutrition) return null;
  const meals = home.nutrition.meals || [];
  const plan = home.nutrition.plan;
  return {
    clientId: home.client.id, from: shiftDay(home.today, -20), to: home.today, today: home.today, partial: true,
    target: plan ? { calories: plan.calories, protein: plan.protein, carbs: plan.carbs, fat: plan.fat } : null,
    waterTarget: home.water?.target || 3,
    days: { [home.today]: { meals, eaten: eatenOf(meals), water: home.water?.litres || 0 } },
  };
}

export default function Nutrition() {
  const home = useOutletContext();
  const [params, setParams] = useSearchParams();
  const seed = useMemo(() => fromHome(home?.data), [home?.data]);
  const [known, setKnown] = useState(null); // the server's today, once it has said

  const now = known || seed?.today;
  const asked = KEY.test(params.get('day') || '') && now && params.get('day') < now ? params.get('day') : null;
  const win = asked && windowFor(asked, now);
  const url = win && win.to !== now ? `${DAYS}?from=${win.from}&to=${win.to}` : DAYS;
  const fetched = useFetch(() => api(url), [url], { keep: url });
  const data = fetched.data || seed;
  useEffect(() => { if (fetched.data) setKnown(fetched.data.today); }, [fetched.data]);

  if (!data) return fetched.error ? <div className="nt"><h1>Nutrition</h1><ErrorState error={fetched.error} onRetry={fetched.reload} /></div> : <Loading />;
  return (
    <Page home={home} data={data} fetched={fetched} day={asked || data.today}
      setDay={(k) => setParams(k === data.today ? {} : { day: k }, { replace: true, preventScrollReset: true })} />
  );
}

function Page({ home, data, fetched, day, setDay }) {
  const { today, clientId } = data;
  const past = day !== today;
  const here = data.days[day] || EMPTY_DAY;
  const loading = !data.days[day] && (data.partial || day < data.from || day > data.to);
  const reduced = useReducedMotion();
  const [note, say] = useToast();
  const [sheet, setSheet] = useState(null); // { kind, open, meal? }
  const show = useCallback((kind, more) => { say(null); setSheet({ kind, open: true, ...more }); }, [say]);
  const shut = useCallback(() => setSheet((s) => s && { ...s, open: false }), []);
  // Gone from the page once it has slid away.
  useEffect(() => {
    if (!sheet || sheet.open) return undefined;
    const t = setTimeout(() => setSheet((s) => (s && !s.open ? null : s)), 320);
    return () => clearTimeout(t);
  }, [sheet]);

  // Home's "Log food" and "Set your daily target" open what they name. The
  // question leaves the address, so Back and a reload do not ask it again.
  const [params, setParams] = useSearchParams();
  const ask = params.get('add') ? 'add' : params.get('target') ? 'target' : null;
  useEffect(() => {
    if (!ask) return;
    show(ask);
    setParams((p) => { p.delete('add'); p.delete('target'); return p; }, { replace: true, preventScrollReset: true });
  }, [ask, show, setParams]);

  // What a handler that outlives a render works from.
  const live = useRef(null);
  live.current = { data, day, fetched, home };
  /** On screen now; `day` as it was when the thing was tapped. */
  const change = useCallback((key, how) => { const l = live.current; l.fetched.put(withDay(l.data, key, how)); }, []);
  // Read again once nothing is still being saved: an answer from between two
  // saves would take the second one off the screen for a moment.
  const pending = useRef(0); const stale = useRef(false);
  const refresh = useCallback(() => {
    if (pending.current) { stale.current = true; return; }
    stale.current = false;
    live.current.fetched.reload({ silent: true }); live.current.home?.reload?.({ silent: true });
  }, []);
  const during = useCallback(async (saving) => {
    pending.current += 1;
    try { return await saving; } finally { pending.current -= 1; if (!pending.current && stale.current) refresh(); }
  }, [refresh]);

  const balance = useFetch(() => api('/me/nutrition/balance'), [], { keep: '/me/nutrition/balance' });
  const energyUrl = `/me/energy/balance?days=1${past ? `&to=${day}` : ''}`;
  const burn = useFetch(() => api(energyUrl), [energyUrl], { keep: energyUrl });
  const supplements = useFetch(() => (clientId ? api(`/tracking/clients/${clientId}/supplements`) : Promise.resolve({ supplements: [] })), [clientId], { keep: clientId && `/tracking/clients/${clientId}/supplements` });

  // Left open overnight, or for an hour: bring it up to date on coming back.
  useEffect(() => {
    let away = 0;
    const seen = () => { if (document.hidden) away = Date.now(); else if (away && Date.now() - away > 60_000) { refresh(); setClock(slotForTime()); } };
    document.addEventListener('visibilitychange', seen);
    return () => document.removeEventListener('visibilitychange', seen);
  }, [refresh]);

  /* ── which meal ── */
  const [clock, setClock] = useState(slotForTime);
  useEffect(() => { const t = setInterval(() => setClock(slotForTime()), 5 * 60_000); return () => clearInterval(t); }, []);
  const guess = past ? openSlot(here.meals) : clock;
  const [chosen, setChosen] = useState(null);
  const why = `${day}|${past ? '' : clock}`;
  const slot = chosen?.why === why ? chosen.slot : guess;
  const setSlot = (s) => setChosen({ why, slot: s });

  /* ── what they usually have at that meal ── */
  const [ticks, setTicks] = useState(0);
  const usuals = useFetch(() => api(`/me/nutrition/usuals?slot=${slot}`), [slot, ticks], { keep: `/me/nutrition/usuals?slot=${slot}` });
  const recent = useFetch(() => api('/me/nutrition/recent-meals'), [ticks], { keep: '/me/nutrition/recent-meals' });
  const has = here.meals.some((m) => m.eaten && slotLabel(m.slot) === slotLabel(slot));
  const again = has ? null : (recent.data?.meals || []).find((m) => m.slot === slot && m.date !== day);

  /* ── logging ── */
  // A food logged a moment ago is the same row once it has its real id: by
  // the name it was first drawn under, so it does not leave and come back.
  const drawnAs = useRef(new Map());
  const keyOf = useCallback((m) => drawnAs.current.get(m.id) || m.id, []);
  // And what is done to it before that waits for the id, unseen.
  const born = useRef(new Map());
  const idOf = useCallback((m) => born.current.get(m.id) || Promise.resolve(m.id), []);
  const place = useCallback((rows, saving, key) => {
    rows.forEach((r, i) => { const p = saving.then((ids) => ids[i]); p.catch(() => {}); born.current.set(r.id, p); });
    change(key, (d) => ({ meals: [...d.meals, ...rows] }));
    during(saving).catch(() => {});
  }, [change, during]);
  const lift = useCallback((rows, key) => change(key, (d) => ({ meals: d.meals.filter((m) => !rows.some((r) => r.id === m.id)) })), [change]);
  const said = useCallback((text, saving, rows, key) => {
    say(text, async () => {
      const gone = new Set(rows.map((r) => r.id));
      change(key, (d) => ({ meals: d.meals.filter((m) => !gone.has(keyOf(m))) }));
      await during(saving.then((ids) => Promise.all(ids.map((id) => send(`/me/meal-logs/${id}`, 'DELETE')))));
      refresh();
    });
  }, [say, change, keyOf, during, refresh]);
  const saved = useCallback((rows, ids, key) => {
    rows.forEach((r, i) => drawnAs.current.set(ids[i], r.id));
    change(key, (d) => ({ meals: d.meals.map((m) => { const i = rows.findIndex((r) => r.id === m.id); return i < 0 ? m : { ...m, id: ids[i] }; }) }));
    refresh(); setTicks((n) => n + 1);
    if (key !== live.current.data.today) balance.reload({ silent: true });
  }, [change, refresh, balance.reload]);

  const plate = usePlate({
    slot, date: past ? day : undefined,
    onSend: ({ rows, calories, saving }) => {
      place(rows, saving, day);
      said(rows.length === 1 ? `${rows[0].name}, ${n0(calories)} kcal` : `${rows.length} foods, ${n0(calories)} kcal`, saving, rows, day);
    },
    onSaved: ({ rows, ids }) => saved(rows, ids, day),
    onLost: ({ rows }) => { lift(rows, day); say(null); },
  });
  // The same meal again: what it was made of is already here.
  const repeat = (m) => {
    const rows = m.items.map((x, i) => ({ ...x, id: `mlg_new_${m.date}_${i}_${Date.now()}`, slot, eaten: true, source: x.source || 'manual' }));
    const saving = send('/me/nutrition/repeat', 'POST', { date: m.date, slot: m.slot, to_slot: slot, ...(past ? { to_date: day } : {}) }).then((r) => r.ids);
    place(rows, saving, day);
    saving.then((ids) => saved(rows, ids, day), (e) => { lift(rows, day); say(e.message || 'Could not log that again.'); });
    said(`${slotLabel(slot)}, ${n0(m.total.calories)} kcal`, saving, rows, day);
    return true;
  };
  const after = useMemo(() => (plate.items.length ? eatenOf([...here.meals, { ...plate.totals, eaten: true }]) : here.eaten), [here, plate.items]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ── changing what is there ── */
  const failed = useCallback((e) => { say(e.message || 'That did not save. Try again.'); refresh(); }, [say, refresh]);
  const settled = useCallback((key) => { refresh(); if (key !== live.current.data.today) balance.reload({ silent: true }); }, [refresh, balance.reload]);

  const tick = useCallback(async (m) => {
    const key = live.current.day; const eaten = !m.eaten;
    change(key, (d) => ({ meals: d.meals.map((x) => (x.id === m.id ? { ...x, eaten } : x)) }));
    try { await send(`/nutrition/clients/${clientId}/meals/toggle`, 'POST', { meal_id: m.id, eaten }); settled(key); } catch (e) { failed(e); }
  }, [change, clientId, failed, settled]);

  const remove = useCallback(async (m) => {
    const key = live.current.day;
    change(key, (d) => ({ meals: d.meals.filter((x) => keyOf(x) !== keyOf(m)) }));
    try {
      const { entry: { id, ...entry } } = await during(idOf(m).then((real) => send(`/me/meal-logs/${real}`, 'DELETE')));
      settled(key);
      say(`Removed ${m.name}`, async () => {
        change(key, (d) => ({ meals: [...d.meals, { ...m, id }] }));
        await send(`/me/meal-logs/${id}/restore`, 'POST', entry);
        settled(key);
      });
    } catch (e) { failed(e); }
  }, [change, during, failed, idOf, keyOf, say, settled]);

  const edit = async (m, body, shown) => {
    const key = day;
    change(key, (d) => ({ meals: d.meals.map((x) => (keyOf(x) === keyOf(m) ? { ...x, ...shown } : x)) }));
    try { await during(idOf(m).then((real) => send(`/me/meal-logs/${real}`, 'PUT', body))); say('Saved'); settled(key); } catch (e) { failed(e); }
  };

  // Tap, tap, tap: the last amount is the one that is saved, one at a time.
  const next = useRef(null); const saving = useRef(false);
  const water = useCallback(async (litres) => {
    const key = live.current.day;
    change(key, () => ({ water: litres }));
    next.current = { date: key, litres };
    if (saving.current) return;
    saving.current = true;
    try {
      while (next.current) { const w = next.current; next.current = null; await send(`/tracking/clients/${clientId}/water`, 'POST', w); }
      refresh();
    } catch (e) { next.current = null; failed(e); }
    saving.current = false;
  }, [change, clientId, failed, refresh]);

  /* ── the target in force: lowered for a few days when evening out ── */
  const even = past ? null : balance.data?.activePlan;
  const target = useMemo(() => (even
    ? { calories: even.adjustedCalorieTarget, protein: even.adjustedProteinTarget, carbs: even.adjustedCarbsTarget, fat: even.adjustedFatTarget }
    : data.target), [even, data.target]);
  const evening = even && !even.targetChanged ? `${n0(even.dailyAdjustmentCalories)} less until ${ahead(shiftDay(today, Math.max(0, even.remainingDays - 1)), today)}` : null;

  // Which way the food comes in from when another day is chosen.
  const from = useRef(day);
  const way = useRef(1);
  if (from.current !== day) { way.current = day > from.current ? 1 : -1; from.current = day; }

  const openMeal = useCallback((meal) => show('entry', { meal }), [show]);
  const openBreakdown = useCallback(() => show('breakdown'), [show]);
  const openTarget = useCallback(() => show('target'), [show]);
  const glide = useGlide();
  const rest = useLater();
  const kind = sheet?.kind;
  const shown = day < data.from || day > data.to ? windowFor(day, today) : data;

  return (
    <div className="nt" ref={glide}>
      <header className="nt-head">
        <div>
          <h1>Nutrition</h1>
          {past && <p>{dayName(day, today)}<button type="button" onClick={() => setDay(today)}>Back to today</button></p>}
        </div>
        <Link to="/app/client/nutrition-tracker" className="btn-icon nt-cal" aria-label="Food history"><Icon name="calendar" size={20} /></Link>
      </header>
      <DayStrip from={shown.from} to={shown.to} day={day} today={today} days={data.days} target={data.target} onPick={setDay} />

      <div className="nt-cols">
        <Hero eaten={here.eaten} after={after} target={target} past={past} note={evening} onOpen={openBreakdown} onTarget={openTarget} />
        <div className="nt-main" data-glides>
          <Composer plate={plate} slot={slot} onSlot={setSlot} usuals={usuals.data?.usuals || []} again={again} today={today}
            away={(kind === 'add' || kind === 'saved') && sheet.open} onRepeat={repeat} onOpen={() => show('add')} />
          <Water value={here.water} target={data.waterTarget} onChange={water} />
          {rest && <AnimatePresence mode="popLayout" initial={false} custom={way.current}>
            <motion.div key={day} custom={way.current} data-still
              variants={reduced ? {} : { in: (w) => ({ opacity: 0, x: 46 * w }), here: { opacity: 1, x: 0 }, out: (w) => ({ opacity: 0, x: -46 * w }) }}
              initial="in" animate="here" exit="out" transition={{ type: 'spring', stiffness: 420, damping: 38 }}>
              <Meals day={day} today={today} meals={here.meals} loading={loading} keyOf={keyOf} onOpen={openMeal} onTick={tick} onRemove={remove} />
            </motion.div>
          </AnimatePresence>}
        </div>
        <div className="nt-side" data-glides>
          {rest && !past && <Balance balance={balance} base={data.target} today={today} say={say} />}
          {rest && !past && <Supplements key={today} clientId={clientId} today={today} list={supplements.data?.supplements} />}
          {rest && <Energy balance={burn.loading && burn.data?.today?.date !== day ? null : burn.data} eaten={here.eaten.calories} />}
          {rest && <More target={data.target} supplements={supplements.data?.supplements} onOpen={show} />}
        </div>
      </div>

      <Toast note={note} say={say} />
      <Suspense fallback={null}>
        {(kind === 'add' || kind === 'saved') && (
          <AddSheet key={kind} open={sheet.open} start={kind === 'saved' ? 'saved' : 'plate'} plate={plate} slot={slot} onSlot={setSlot}
            usuals={usuals.data?.usuals || []} recent={recent.data?.meals || []} day={day} today={today} onRepeat={repeat} onClose={shut} say={say} />
        )}
        {kind === 'entry' && <EntrySheet key={sheet.meal.id} open={sheet.open} meal={sheet.meal} onSave={edit} onRemove={remove} onTick={past ? null : tick} onClose={shut} />}
        {kind === 'breakdown' && <BreakdownSheet open={sheet.open} day={day} today={today} meals={here.meals} eaten={here.eaten} target={target} onClose={shut} onTarget={openTarget} />}
        {kind === 'target' && <TargetSheet open={sheet.open} current={data.target} onClose={shut} onSaved={() => { shut(); refresh(); balance.reload({ silent: true }); say('Target saved'); }} />}
        {kind === 'supplements' && <SupplementsSheet open={sheet.open} clientId={clientId} list={supplements.data?.supplements || []} onChanged={() => supplements.reload({ silent: true })} onClose={shut} />}
        {kind === 'share' && <ShareMealsSheet open={sheet.open} onClose={shut} />}
      </Suspense>
    </div>
  );
}

function Loading() {
  return (
    <div className="nt" aria-busy="true" aria-label="Loading your food">
      <header className="nt-head"><h1>Nutrition</h1></header>
      <div className="skeleton" style={{ height: 76, borderRadius: 20, marginTop: 14 }} />
      <div className="nt-cols">
        <div className="skeleton" style={{ height: 268, borderRadius: 22 }} />
        <div className="nt-main"><div className="skeleton" style={{ height: 130, borderRadius: 22 }} /><div className="skeleton" style={{ height: 92, borderRadius: 22 }} /><div className="skeleton" style={{ height: 300, borderRadius: 22 }} /></div>
      </div>
    </div>
  );
}
