// ============================================================
// PROGRESS -- everything the member's Progress screen shows, in one call.
//
// THREE RULES:
//
// 1. A figure follows the chosen period, or it is all-time and says so.
//    Streak, calendar and milestones are always all-time; weight, training,
//    strength and food compare the period with the one just before it. They
//    used to be mixed: "this week vs last week" was cut off at the period,
//    so on 7D last week was always zero.
// 2. A day is the MEMBER'S day (services/logDay.js), never the UTC one, and
//    a period of 7 days is 7 days. Today is not over, so it is drawn but
//    never averaged.
// 3. NO FABRICATION. Every number traces to a stored row; where there is
//    nothing to go on, the field is null and the screen says so.
// ============================================================
import { analyzeSeries, streak, goalProgress, normalizeSeries } from './trendEngine.js';
import { loadExerciseLogs, loadTrainingDays, summarizeTraining, musclesOf, buildLifts, within, round } from './training.js';
import { balanceRange } from '../energyBalance.js';
import { clientLogDay } from '../logDay.js';
import { DEFAULT_TZ, dayKey, shiftDayKey } from '../../utils/time.js';

export { exerciseHistory } from './training.js';

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const day = (v) => String(v).slice(0, 10);
const daysBetween = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / 86400000);
const mean = (rows, k) => (rows.length ? rows.reduce((s, r) => s + r[k], 0) / rows.length : null);

/** How far back the weight trend looks, whatever period is on screen: an
 *  estimate of when a goal is reached must not change with a filter. */
const TREND_DAYS = 42;
/** The calendar of active days. */
const CALENDAR_DAYS = 26 * 7;

// One meaning of "on target" for the whole screen.
const caloriesOnTarget = (d, t) => !!t?.calories && Math.abs(d.calories - t.calories) <= t.calories * 0.1;
const proteinOnTarget = (d, t) => !!t?.protein && d.protein >= t.protein * 0.9;

// ---------------------------------------------------------------
// Weight and goal
// ---------------------------------------------------------------

/** Which way this member wants to go, or null when nobody said. */
function wantedDirection(client, start) {
  const target = num(client?.target_weight);
  if (target && start && target !== start) return target < start ? 'down' : 'up';
  return { FAT_LOSS: 'down', MUSCLE_GAIN: 'up' }[client?.goal] || null;
}

function buildWeight(series, client, { since, today, first }) {
  const start = num(client?.start_weight) || first || null;
  const direction = wantedDirection(client, start);
  if (!series.length) return { series, current: null, direction, goal: null, trend: null };

  const last = series[series.length - 1];
  // What it was when the period began: the last weigh-in up to then, or the
  // first one inside it. The screen names the date it compares with.
  const from = series.filter((p) => p.date <= since).pop() || series.find((p) => p.date > since && p !== last) || null;
  const recent = analyzeSeries(series.filter((p) => p.date > shiftDayKey(last.date, -TREND_DAYS)));
  // A trend that ended a month ago says nothing about next month.
  const fresh = daysBetween(last.date, today) <= 21;
  const ratePerWeek = fresh ? recent.ratePerWeek ?? null : null;

  let goal = null;
  const target = num(client?.target_weight);
  if (target) {
    const reached = start != null && start !== target && (target < start ? last.value <= target : last.value >= target);
    goal = {
      ...goalProgress({ start, current: last.value, target, ratePerWeek }),
      reached,
      date: client.goal_date ? day(client.goal_date) : null,
    };
    if (reached) Object.assign(goal, { percent: 100, weeksToTarget: null });
  }
  return {
    series, direction, goal,
    current: last.value, currentDate: last.date,
    from: from === last ? null : from,
    change: from && from !== last ? round(last.value - from.value, 2) : null,
    trend: ratePerWeek == null ? null : { ratePerWeek: round(ratePerWeek, 2), days: Math.round(recent.spanDays), flat: Math.abs(ratePerWeek) < 0.05 },
  };
}

// ---------------------------------------------------------------
// Food
// ---------------------------------------------------------------

/** Averages over FINISHED days with food logged. */
function summarizeFood(days, targets) {
  return {
    loggedDays: days.length,
    calories: round(mean(days, 'calories'), 0), protein: round(mean(days, 'protein'), 0),
    carbs: round(mean(days, 'carbs'), 0), fat: round(mean(days, 'fat'), 0),
    caloriesOnTarget: days.filter((d) => caloriesOnTarget(d, targets)).length,
    proteinOnTarget: days.filter((d) => proteinOnTarget(d, targets)).length,
  };
}

// ---------------------------------------------------------------
// Milestones
// ---------------------------------------------------------------

/** The most new bests ever set inside any 30 days in a row. */
function mostIn30Days(dates) {
  const at = dates.map((d) => Date.parse(d) / 86400000).sort((a, b) => a - b);
  let most = 0; let i = 0;
  for (let j = 0; j < at.length; j += 1) {
    while (at[j] - at[i] >= 30) i += 1;
    most = Math.max(most, j - i + 1);
  }
  return most;
}

// ---------------------------------------------------------------
// Assembly
// ---------------------------------------------------------------

export async function getProgressIntel(db, { userId, clientId, days = 30, tz = DEFAULT_TZ, now = new Date() }) {
  const today = await clientLogDay(db, clientId, tz, now);
  const since = shiftDayKey(today, -(days - 1));
  const beforeUntil = shiftDayKey(since, -1);
  const beforeSince = shiftDayKey(since, -days);
  // Workouts and weigh-ins are dated by the clock. Between midnight and the
  // start of the member's day those already say tomorrow; count them today.
  const clockToday = dayKey(now, tz);
  const onDay = (rows) => (clockToday === today ? rows : rows.map((r) => (r.date === clockToday ? { ...r, date: today } : r)));

  const [client, weightRows, rawLogs, mealRows, plan, measurementRows, photoRow, healthDays, connections] = await Promise.all([
    db.q1('SELECT * FROM clients WHERE id = ?', [clientId]),
    db.q('SELECT date, weight FROM weight_logs WHERE client_id = ? ORDER BY date', [clientId]),
    loadExerciseLogs(db, clientId),
    db.q(`SELECT date, SUM(calories) AS calories, SUM(protein) AS protein, SUM(carbs) AS carbs, SUM(fat) AS fat
            FROM meal_logs WHERE client_id = ? AND eaten = 1 GROUP BY date ORDER BY date`, [clientId]),
    db.q1('SELECT calories, protein, carbs, fat FROM nutrition_plans WHERE client_id = ? ORDER BY created_at DESC LIMIT 1', [clientId]),
    db.q('SELECT taken_at, waist, chest, arms, thighs, hips, neck FROM measurements WHERE client_id = ? ORDER BY taken_at', [clientId]),
    db.q1('SELECT COUNT(*) AS n FROM progress_photos WHERE client_id = ?', [clientId]),
    db.q(`SELECT date, sleep_duration_seconds, recovery_score, readiness_score, steps, active_energy
            FROM health_daily_summaries WHERE user_id = ? AND date >= ? ORDER BY date`, [userId, shiftDayKey(today, -120)]),
    db.q('SELECT provider FROM health_provider_connections WHERE user_id = ? AND status = ?', [userId, 'connected']),
  ]);

  // --- weight ---
  // One a day, and the newest is the one that counts (services/weighIns.js).
  // So a weigh-in after midnight takes the place of the one the running day
  // already has: averaging the two shows a weight nobody had. Only on screen,
  // though. Both were weighed, so the milestones and the start of the goal
  // read them as they are stored.
  const weighIns = normalizeSeries(weightRows, { valueKey: 'weight' });
  const series = [...new Map(onDay(weighIns).map((p) => [p.date, p])).values()];
  const weight = buildWeight(series, client, { since, today, first: weighIns[0]?.value });

  // --- training and strength ---
  const logs = onDay(rawLogs);
  const loaded = await loadTrainingDays(db, clientId, logs);
  const trainingDays = loaded.days;
  const trainedDays = trainingDays.filter((d) => d.trained).map((d) => d.date);
  const compareTraining = trainingDays.length > 0 && trainingDays[0].date <= beforeUntil;
  const { lifts, newBests } = buildLifts(logs, since);
  const bestsIn = (from, to) => within(newBests, from, to);

  // --- food ---
  const targets = plan ? { calories: num(plan.calories), protein: num(plan.protein), carbs: num(plan.carbs), fat: num(plan.fat) } : null;
  const food = mealRows
    .map((d) => ({ date: day(d.date), calories: round(num(d.calories), 0), protein: round(num(d.protein), 0), carbs: round(num(d.carbs), 0), fat: round(num(d.fat), 0) }))
    .filter((d) => d.calories > 0 || d.protein > 0);
  const yesterday = shiftDayKey(today, -1);
  const foodBefore = within(food, beforeSince, beforeUntil);
  const balance = client
    ? await balanceRange(db, client, { fromKey: since, toKey: today, tz, now })
    : { days: [], missing: [] };
  // Only days whose food was logged: a workout on a day without any food
  // logged is not a 2,500 kcal deficit, it is a day we know half of.
  const balanceDays = balance.days.filter((d) => d.foodLogged && d.netKcal != null)
    .map((d) => ({ date: d.date, net: d.netKcal, eaten: d.intakeKcal, burned: d.burn.totalKcal }));
  const settled = balanceDays.filter((d) => d.date < today);

  // --- consistency, always all-time ---
  const foodDays = food.map((d) => d.date);
  const trainedSet = new Set(trainedDays);
  const active = [...new Set([...trainedDays, ...foodDays])];
  const run = streak(active, { today });
  const calendarFrom = shiftDayKey(today, -(CALENDAR_DAYS - 1));

  // --- body ---
  const measurements = {};
  for (const field of ['waist', 'chest', 'arms', 'thighs', 'hips', 'neck']) {
    const rows = normalizeSeries(measurementRows.map((r) => ({ date: day(r.taken_at), value: r[field] })));
    if (rows.length) measurements[field] = rows;
  }

  const has = (field) => healthDays.some((r) => r[field] != null);
  const source = connections.map((c) => c.provider).join(', ') || null;
  const values = weighIns.map((p) => p.value);
  const weighedFrom = num(client?.start_weight) || values[0] || 0;

  return {
    today,
    period: { days, since, beforeSince, beforeUntil },
    capabilities: {
      weight: { available: series.length > 0 },
      workouts: { available: trainingDays.length > 0 },
      nutrition: { available: food.length > 0 },
      measurements: { available: Object.keys(measurements).length > 0 },
      progressPhotos: { available: num(photoRow?.n) > 0 },
      sleep: { available: has('sleep_duration_seconds'), source },
      recovery: { available: has('recovery_score'), source },
      readiness: { available: has('readiness_score'), source },
      steps: { available: has('steps'), source },
      energy: { available: has('active_energy'), source },
    },
    weight,
    training: {
      days: within(trainingDays, since, today),
      now: summarizeTraining(within(trainingDays, since, today)),
      before: compareTraining ? summarizeTraining(within(trainingDays, beforeSince, beforeUntil)) : null,
      muscles: musclesOf(within(logs, since, today)),
    },
    strength: {
      lifts,
      latestBest: bestsIn(since, today)[0] || null,
      bestDays: bestsIn(since, today).map((b) => b.date),
      newBestCount: bestsIn(since, today).length,
      newBestsBefore: compareTraining ? bestsIn(beforeSince, beforeUntil).length : null,
    },
    food: {
      days: within(food, since, today),
      targets,
      now: summarizeFood(within(food, since, yesterday), targets),
      before: foodBefore.length ? summarizeFood(foodBefore, targets) : null,
      balance: {
        days: balanceDays,
        average: settled.length ? Math.round(mean(settled, 'net')) : null,
        loggedDays: settled.length,
        missing: balance.missing,
      },
    },
    measurements,
    consistency: {
      streak: run,
      trainedDays: trainedDays.filter((d) => d >= calendarFrom),
      foodDays: foodDays.filter((d) => d >= calendarFrom),
    },
    // What the milestones are measured on (frontend/src/achievements.js).
    lifetime: {
      sessions: loaded.sessions,
      trainedDays: trainedDays.length,
      ...(({ sets, volume }) => ({ sets, volume }))(summarizeTraining(trainingDays)),
      hourLong: loaded.hourLong,
      muscles: musclesOf(logs).length,
      newBests: newBests.length,
      liftsWithBest: new Set(newBests.map((b) => b.exerciseId)).size,
      newBestsInMonth: mostIn30Days(newBests.map((b) => b.date)),
      bestStreak: run.best,
      activeDays: active.length,
      bothDays: foodDays.filter((d) => trainedSet.has(d)).length,
      activeMonths: new Set(active.map((d) => d.slice(0, 7))).size,
      foodDays: foodDays.length,
      proteinDays: food.filter((d) => proteinOnTarget(d, targets)).length,
      calorieDays: food.filter((d) => caloriesOnTarget(d, targets)).length,
      weightDown: values.length ? round(Math.max(0, weighedFrom - Math.min(...values)), 1) : 0,
      weightUp: values.length ? round(Math.max(0, Math.max(...values) - weighedFrom), 1) : 0,
      weighIns: weighIns.length,
      sitesMeasured: Object.values(measurements).filter((s) => s.length >= 2).length,
    },
    health: { days: healthDays.filter((d) => d.date >= since) },
  };
}
