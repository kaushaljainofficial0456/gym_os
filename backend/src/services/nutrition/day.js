/**
 * ONE DAY OF FOOD, the same on every screen.
 *
 * Home and Nutrition used to list the CURRENT plan's meals plus the member's
 * own foods. So the moment a trainer assigned a new plan (or the member set
 * their own target, which is a new plan too), every meal already ticked on
 * the old one vanished from both, while Progress, the calendar and the energy
 * balance went on counting it. Now there is one list, and the day's total is
 * the sum of that list.
 */
const n = (v) => Number(v) || 0;
const r1 = (v) => Math.round(n(v) * 10) / 10;

/** The plan in force: the newest one this member has. */
export const currentPlan = (db, clientId) => db.q1(
  'SELECT * FROM nutrition_plans WHERE client_id = ? ORDER BY created_at DESC LIMIT 1', [clientId]);

export const planTarget = (plan) => (plan
  ? { calories: n(plan.calories), protein: n(plan.protein), carbs: n(plan.carbs), fat: n(plan.fat) }
  : null);

const asLogged = (l) => ({
  id: l.id, name: l.name, slot: l.slot || 'Logged',
  calories: n(l.calories), protein: n(l.protein), carbs: n(l.carbs), fat: n(l.fat),
  eaten: !!l.eaten, source: l.source, estimate: !!l.estimate,
  meal_template_id: l.meal_template_id || null, quantity: l.quantity ?? null, unit: l.unit ?? null,
});

/**
 * @param planMeals the current plan's meals, or [] for a day that is over:
 *                  what was planned and not eaten is no part of a past day
 * @param logs      every meal_logs row of that day
 */
export function dayMeals(planMeals, logs) {
  const byMeal = new Map(logs.filter((l) => l.meal_id).map((l) => [l.meal_id, l]));
  const listed = new Set();
  const planned = planMeals.map((m) => {
    const l = byMeal.get(m.id);
    if (l) listed.add(l.id);
    // Once ticked, the row that was written is what counts.
    return { ...m, ...(l?.eaten ? { calories: n(l.calories), protein: n(l.protein), carbs: n(l.carbs), fat: n(l.fat) } : {}), eaten: !!l?.eaten };
  });
  // A ticked meal of a plan that has since been replaced was still eaten; one
  // un-ticked before the change has nothing left to say.
  const rest = logs.filter((l) => !listed.has(l.id) && (l.eaten || !l.meal_id));
  return [...planned, ...rest.map(asLogged)];
}

export const eatenTotals = (meals) => {
  const t = { calories: 0, protein: 0, carbs: 0, fat: 0 };
  for (const m of meals) if (m.eaten) for (const k of Object.keys(t)) t[k] += n(m[k]);
  return { calories: Math.round(t.calories), protein: r1(t.protein), carbs: r1(t.carbs), fat: r1(t.fat) };
};

/**
 * Every day from `from` to `to` that has anything on it. The plan's meals
 * appear on `today` only.
 */
export async function foodDays(db, clientId, { from, to, today }) {
  const [plan, logs, water, profile] = await Promise.all([
    currentPlan(db, clientId),
    db.q('SELECT * FROM meal_logs WHERE client_id = ? AND date >= ? AND date <= ? ORDER BY date', [clientId, from, to]),
    db.q('SELECT date, litres FROM water_logs WHERE client_id = ? AND date >= ? AND date <= ?', [clientId, from, to]),
    db.q1('SELECT water_target_l FROM client_profiles WHERE client_id = ?', [clientId]),
  ]);
  const planMeals = plan && today >= from && today <= to
    ? await db.q('SELECT * FROM meals WHERE plan_id = ? ORDER BY position', [plan.id]) : [];
  const byDate = new Map();
  for (const l of logs) { if (!byDate.has(l.date)) byDate.set(l.date, []); byDate.get(l.date).push(l); }
  const litres = new Map(water.map((w) => [w.date, n(w.litres)]));
  if (planMeals.length && !byDate.has(today)) byDate.set(today, []);

  const days = {};
  for (const date of new Set([...byDate.keys(), ...litres.keys()])) {
    const meals = dayMeals(date === today ? planMeals : [], byDate.get(date) || []);
    days[date] = { meals, eaten: eatenTotals(meals), water: litres.get(date) || 0 };
  }
  return { clientId, from, to, today, target: planTarget(plan), waterTarget: n(profile?.water_target_l) || 3, days };
}
