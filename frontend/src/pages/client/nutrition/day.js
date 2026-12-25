/**
 * The Nutrition page's arithmetic. Pure, so it is tested
 * (test/nutritionDay.test.js) and no card works out its own.
 *
 * A DAY is what the server calls the day (it starts at 4am unless the member
 * changed it): `today` arrives with the food, and nothing here asks the
 * phone's clock which day it is.
 */
import { shiftDay, daysBetween, fmtDay } from '../progress/model.js';
import { SLOTS, mealGroup } from '../../../components/nutrition/logger/plate.js';
import { calculateCaloriesFromMacros, sumEatenTotals } from '../../../nutritionCalc.js';

const n = (v) => Number(v) || 0;
export const r1 = (v) => Math.round(n(v) * 10) / 10;
export const n0 = (v) => Math.round(n(v)).toLocaleString('en-IN');
/** 98.4 → "98", 4.6 → "4.6": a decimal only where it says something. */
export const grams = (v) => (n(v) >= 10 || n(v) % 1 === 0 ? n0(v) : String(r1(v)));

export const MACROS = [
  { key: 'protein', label: 'Protein', color: 'var(--mac-p)' },
  { key: 'carbs', label: 'Carbs', color: 'var(--mac-c)' },
  { key: 'fat', label: 'Fat', color: 'var(--mac-f)' },
];
const KEYS = ['calories', 'protein', 'carbs', 'fat'];

/** Water in quarter litres, never below none or above 20 L. */
export function nextWaterLitres(current, delta) {
  return Math.max(0, Math.min(20, Math.round((n(current) + delta) * 100) / 100));
}

/* ── which days are on screen ── */
export const WEEKS = 3;
/** Three weeks that hold `day`, counted back from today so that today is
 *  always the last of its row. A day further back brings its own three. */
export function windowFor(day, today) {
  const back = Math.floor(Math.max(0, daysBetween(day, today)) / 7);
  const to = shiftDay(today, -7 * (back < WEEKS ? 0 : back - 1));
  return { from: shiftDay(to, 1 - 7 * WEEKS), to };
}
export function weeksOf(from, to) {
  const out = [];
  for (let k = from; k <= to; k = shiftDay(k, 7)) out.push(Array.from({ length: 7 }, (_, i) => shiftDay(k, i)));
  return out;
}
const LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
export const weekday = (key) => LONG[new Date(`${key}T00:00:00Z`).getUTCDay()];
/** "Today", "Yesterday", "Wednesday 23 Dec". */
export function dayName(key, today) {
  const back = daysBetween(key, today);
  return back === 0 ? 'Today' : back === 1 ? 'Yesterday' : `${weekday(key)} ${fmtDay(key, today)}`;
}
/** The same inside a sentence: "today", "yesterday", "on 23 Dec". */
export function onDay(key, today) {
  const back = daysBetween(key, today);
  return back === 0 ? 'today' : back === 1 ? 'yesterday' : `on ${fmtDay(key, today)}`;
}

/** A day to come: "Saturday" within the week, "8 Jan" after it. */
export const ahead = (key, today) => (daysBetween(today, key) < 7 ? weekday(key) : fmtDay(key, today));

/* ── one day's food ── */
export const EMPTY_DAY = { meals: [], eaten: { calories: 0, protein: 0, carbs: 0, fat: 0 }, water: 0 };
export const isPlanMeal = (m) => (!m.source || m.source === 'plan') && !String(m.id || '').startsWith('mlg_');

/** The same sum the server makes (services/nutrition/day.js), for a change
 *  that is on screen before it is saved. */
export function eatenOf(meals) {
  const t = sumEatenTotals(meals);
  return { calories: Math.round(t.calories), protein: r1(t.protein), carbs: r1(t.carbs), fat: r1(t.fat) };
}

/** `data` with one of its days changed and that day's total worked out again. */
export function withDay(data, key, change) {
  if (!data) return data;
  const was = data.days[key] || EMPTY_DAY;
  const next = { ...was, ...change(was) };
  next.eaten = eatenOf(next.meals);
  return { ...data, days: { ...data.days, [key]: next } };
}

/** The day's food under the meals it was eaten at, in the order a day
 *  happens. Only the meals that have something in them. */
const ORDER = ['breakfast', 'lunch', 'snack', 'dinner'];
export function mealsOfDay(meals) {
  return ORDER.map((key) => {
    const items = meals.filter((m) => mealGroup(m.slot) === key);
    return { key, label: SLOTS.find((s) => s.key === key).label, items, calories: eatenOf(items).calories };
  }).filter((g) => g.items.length);
}

/** The meal to file food under on a day that is over: the first with nothing
 *  in it. Today goes by the clock (slotForTime). */
export const openSlot = (meals) => ORDER.filter((k) => k !== 'snack').find((k) => !meals.some((m) => m.eaten && mealGroup(m.slot) === k)) || 'snack';

/** "2 roti", "150 g"; nothing when the amount was never recorded. */
export function amountOf(m) {
  if (!(n(m.quantity) > 0)) return '';
  return `${Math.round(n(m.quantity) * 100) / 100} ${m.unit || 'serving'}`;
}

/** What is left of a target, and by how much it is passed. */
export function left(target, eaten) {
  const gap = Math.round(n(target)) - Math.round(n(eaten));
  return { has: n(target) > 0, over: gap < 0, amount: Math.abs(gap), share: n(target) > 0 ? n(eaten) / n(target) : 0 };
}

/** Foods by how much of one figure they brought, the same food added up. */
export function ranked(meals, key) {
  const by = new Map();
  for (const m of meals) {
    if (!m.eaten) continue;
    const id = m.name.trim().toLowerCase();
    const row = by.get(id) || { id, name: m.name, value: 0, times: 0 };
    row.value += n(m[key]); row.times += 1;
    by.set(id, row);
  }
  const rows = [...by.values()].filter((r) => r.value > 0).sort((a, b) => b.value - a.value);
  const total = rows.reduce((s, r) => s + r.value, 0);
  return { total, rows: rows.map((r) => ({ ...r, share: r.value / total })) };
}

/** Where a food's (or a day's) calories come from: shares of protein, carbs
 *  and fat, by 4/4/9. Null when it has none. */
export function split(m) {
  const kcal = [n(m.protein) * 4, n(m.carbs) * 4, n(m.fat) * 9];
  const sum = kcal[0] + kcal[1] + kcal[2];
  return sum > 0 ? kcal.map((k) => k / sum) : null;
}

/* ── a month of food ── */
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthName = (month) => MONTHS[Number(month.slice(5, 7)) - 1];
export function shiftMonth(month, by) {
  const at = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + by;
  return `${Math.floor(at / 12)}-${String((at % 12) + 1).padStart(2, '0')}`;
}
/** Its days, and how many places are empty before the 1st (weeks start on Sunday). */
export function monthDays(month) {
  const first = `${month}-01`;
  const length = daysBetween(first, `${shiftMonth(month, 1)}-01`);
  return { lead: new Date(`${first}T00:00:00Z`).getUTCDay(), days: Array.from({ length }, (_, i) => shiftDay(first, i)) };
}
/**
 * What a month comes to. Averages are over the days with food, and never
 * today's, which is not over. "On target" is within 10% of the calories.
 * @param rows  days from the history route: {date, calories, ..., logs}
 */
export function monthFacts(rows, target, today) {
  const eaten = rows.filter((d) => n(d.calories) > 0);
  const over = eaten.filter((d) => d.date !== today);
  const foods = new Map();
  for (const f of eaten.flatMap((d) => d.logs || [])) {
    if (!f.eaten) continue;
    const key = f.name.trim().toLowerCase();
    const was = foods.get(key) || { name: f.name, times: 0, calories: 0 };
    was.times += 1; was.calories += n(f.calories);
    foods.set(key, was);
  }
  return {
    average: over.length ? Object.fromEntries(KEYS.map((k) => [k, over.reduce((s, d) => s + n(d[k]), 0) / over.length])) : null,
    counted: over.length,
    logged: eaten.length,
    onTarget: target?.calories ? over.filter((d) => Math.abs(n(d.calories) / target.calories - 1) <= 0.1).length : null,
    most: [...foods.values()].map((f) => ({ ...f, calories: f.calories / f.times })).sort((a, b) => b.times - a.times || b.calories - a.calories).slice(0, 5),
  };
}

/* ── a food typed in by hand ── */
export const UNITS = ['serving', 'g', 'ml', 'piece', 'bowl', 'cup', 'plate', 'slice', 'scoop', 'roti', 'katori', 'glass', 'tbsp'];
const typed = (v) => { const x = String(v ?? '').trim().replace(',', '.'); return x === '' ? null : Number(x); };
/**
 * What was typed, checked. Macros left empty are none; calories left empty
 * are what the macros come to (4/4/9).
 * @returns {{food?, error?}} the food at the amount its numbers are for
 */
export function readFood(f) {
  const name = String(f.name || '').trim();
  const amount = typed(f.amount);
  const v = Object.fromEntries(KEYS.map((k) => [k, typed(f[k])]));
  if (!name) return { error: 'Give it a name.' };
  if (!(amount > 0) || amount > 100000) return { error: 'Say what amount the numbers are for.' };
  if (KEYS.some((k) => v[k] != null && !(v[k] >= 0))) return { error: 'Use numbers only, 0 or more.' };
  if (KEYS.every((k) => v[k] == null)) return { error: 'Add the calories, or the protein, carbs and fat.' };
  if (v.calories > 10000 || ['protein', 'carbs', 'fat'].some((k) => v[k] > 1000)) return { error: 'Those numbers look too big. Check them.' };
  return { food: { name: name.slice(0, 80), quantity: amount, unit: f.unit || 'serving', calories: Math.round(v.calories ?? calculateCaloriesFromMacros(v)), protein: r1(v.protein), carbs: r1(v.carbs), fat: r1(v.fat) } };
}
/** Calories typed that are far from what the macros come to: said, never
 *  corrected (labels round, and fibre and alcohol count differently). */
export function calorieHint(f) {
  const kcal = typed(f.calories);
  const by449 = calculateCaloriesFromMacros({ protein: typed(f.protein), carbs: typed(f.carbs), fat: typed(f.fat) });
  if (!by449) return null;
  if (kcal == null) return `The macros come to ${n0(by449)} kcal`;
  return Math.abs(kcal - by449) > Math.max(25, by449 * 0.15) ? `The macros come to ${n0(by449)} kcal, not ${n0(kcal)}` : null;
}
/** As a saved food: weighed ones are kept per 100, like the rest of the app. */
export function asSavedFood({ quantity, unit, ...f }) {
  if (!/^(g|ml)$/.test(unit)) return { ...f, unit, serving: `${quantity} ${unit}` };
  const k = 100 / quantity;
  return { name: f.name, unit, serving: `100 ${unit}`, calories: Math.round(f.calories * k), protein: r1(f.protein * k), carbs: r1(f.carbs * k), fat: r1(f.fat * k) };
}

/**
 * Eaten against burned. A day still running is held against what the whole
 * day will burn: comparing breakfast with the burn since midnight said
 * "+1,275 surplus" at noon to someone about to finish the day under.
 */
export function energy(balance) {
  const d = balance?.today;
  if (!d || d.burn.restingKcal == null) return null;
  const { workoutKcal, cardioKcal } = d.burn;
  const resting = d.partialDay ? balance.bmrPerDay : d.burn.restingKcal;
  const burn = Math.round(n(resting) + n(workoutKcal) + n(cardioKcal));
  return { running: d.partialDay, eaten: Math.round(n(d.intakeKcal)), burn, resting: Math.round(n(resting)), moved: Math.round(n(workoutKcal)), cardio: Math.round(n(cardioKcal)), gap: burn - Math.round(n(d.intakeKcal)) };
}

/* ── supplements taken today: kept on this phone, one day at a time ── */
const SUP = (clientId) => `skos.sup.${clientId}`;
export function takenOn(clientId, today) {
  try { const s = JSON.parse(localStorage.getItem(SUP(clientId)) || 'null'); return s?.day === today ? s.taken : []; } catch { return []; }
}
export function saveTaken(clientId, today, taken) {
  try { localStorage.setItem(SUP(clientId), JSON.stringify({ day: today, taken })); } catch { /* private mode: it lasts as long as the page */ }
}
