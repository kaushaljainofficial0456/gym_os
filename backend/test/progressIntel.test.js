// ============================================================
// PROGRESS 2.0 — trend engine + intelligence assembly.
//
// The two failure modes this feature has to be protected against are
// (a) inventing a trend that the data does not support, and (b) showing
// wearable-derived metrics to a user who has no wearable. Most of the
// tests below are one or the other.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeSeries, normalizeSeries, streak, goalProgress, linearSlopePerDay,
} from '../src/services/progress/trendEngine.js';
import { getProgressIntel, exerciseHistory } from '../src/services/progress/progressIntel.js';
// The milestones the screen draws, to hold them to the totals sent for them.
import { ACHIEVEMENT_FAMILIES } from '../../frontend/src/achievements.js';
import { memDb } from './helpers/progressDb.js';

const dayKey = (offset) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);

async function seedClient(db, { targetWeight = null } = {}) {
  const ts = '2026-01-01T00:00:00Z';
  await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?,?,?,?)', ['o1', 'Org', 'org', ts]);
  await db.run('INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?,?,?,?,?,?,1,?)',
    ['u1', 'o1', 'c@test.com', 'x', 'CLIENT', 'Client', ts]);
  await db.run('INSERT INTO clients (id, user_id, org_id, goal, current_weight, target_weight, age, sex, height_cm, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    ['c1', 'u1', 'o1', 'FAT_LOSS', 90, targetWeight, 30, 'MALE', 178, ts]);
  return { userId: 'u1', orgId: 'o1', clientId: 'c1' };
}

const addWeight = (db, day, kg) => db.run(
  'INSERT INTO weight_logs (id, client_id, date, weight, source, created_at) VALUES (?,?,?,?,?,?)',
  [`w${day}${kg}`, 'c1', dayKey(day), kg, 'manual', new Date().toISOString()]);

/* ───────────────────────── trend engine ───────────────────────── */

test('normalizeSeries sorts, drops unusable rows, and collapses same-day duplicates to their mean', () => {
  const s = normalizeSeries([
    { date: '2026-03-03', value: 80 },
    { date: '2026-03-01', value: 82 },
    { date: '2026-03-03', value: 82 },     // same day as the first -> mean 81
    { date: '2026-03-02', value: null },   // unusable
    { date: null, value: 5 },              // unusable
  ]);
  assert.deepEqual(s.map((p) => p.date), ['2026-03-01', '2026-03-03']);
  assert.equal(s[1].value, 81, 'two weigh-ins on one day are ONE data point, not two points of trend');
});

test('a single reading is reported as insufficient, never as a trend', () => {
  const a = analyzeSeries([{ date: '2026-03-01', value: 90 }], { valueKey: 'value' });
  assert.equal(a.insufficient, true);
  assert.equal(a.reason, 'single_point');
  assert.equal(a.ratePerWeek, null, 'no rate can be honestly derived from one point');
  assert.equal(a.current, 90, 'the reading itself is still reported');
});

test('an empty series reports no_data rather than zeros', () => {
  const a = analyzeSeries([], { valueKey: 'value' });
  assert.equal(a.insufficient, true);
  assert.equal(a.reason, 'no_data');
  assert.equal(a.count, 0);
});

test('a per-week rate needs BOTH enough points and enough elapsed days', () => {
  // Four points, but all inside three days -- extrapolating to a week
  // would multiply noise into a confident-looking number.
  const tight = analyzeSeries([
    { date: '2026-03-01', value: 90 }, { date: '2026-03-02', value: 89.6 },
    { date: '2026-03-03', value: 89.2 }, { date: '2026-03-04', value: 88.8 },
  ], { valueKey: 'value' });
  assert.equal(tight.ratePerWeek, null, 'under a week of span -> no weekly rate');
  assert.ok(tight.slopePerDay < 0, 'the raw slope is still available');

  const spread = analyzeSeries([
    { date: '2026-03-01', value: 90 }, { date: '2026-03-05', value: 89.5 },
    { date: '2026-03-10', value: 89 }, { date: '2026-03-15', value: 88.5 },
  ], { valueKey: 'value' });
  assert.ok(spread.ratePerWeek != null && spread.ratePerWeek < 0, 'a fortnight of data supports a weekly rate');
});

test('slope uses real calendar gaps, so missing days do not distort the trend', () => {
  // Same values; the second series has a long gap before the last point.
  const even = linearSlopePerDay([
    { date: '2026-03-01', value: 10 }, { date: '2026-03-02', value: 11 }, { date: '2026-03-03', value: 12 },
  ]);
  const gapped = linearSlopePerDay([
    { date: '2026-03-01', value: 10 }, { date: '2026-03-02', value: 11 }, { date: '2026-03-31', value: 12 },
  ]);
  assert.equal(Math.round(even * 100) / 100, 1, 'one unit per day');
  assert.ok(gapped < even, 'the same rise spread over a month is a gentler slope, not the same one');
});

test('a current streak only counts when it reaches today or yesterday', () => {
  const live = streak([dayKey(0), dayKey(1), dayKey(2)]);
  assert.equal(live.current, 3);

  // A three-day run that ended a fortnight ago is a PAST streak.
  const stale = streak([dayKey(14), dayKey(15), dayKey(16)]);
  assert.equal(stale.current, 0, 'a broken streak is not a current streak');
  assert.equal(stale.best, 3, 'but it is still the best run so far');
});

test('goal ETA is withheld when the trend moves AWAY from the target', () => {
  const towards = goalProgress({ start: 95, current: 90, target: 85, ratePerWeek: -0.5 });
  assert.ok(towards.weeksToTarget > 0);
  assert.equal(Math.round(towards.percent), 50, 'halfway from 95 to 85');

  const away = goalProgress({ start: 95, current: 90, target: 85, ratePerWeek: +0.5 });
  assert.equal(away.weeksToTarget, null, 'gaining weight gives no ETA to a lower target');

  const noTrend = goalProgress({ start: 95, current: 90, target: 85, ratePerWeek: null });
  assert.equal(noTrend.weeksToTarget, null);
  assert.equal(noTrend.remaining, -5);
});

/* ───────────────────── what the screen is given ───────────────────── */

// Friday 25 December 2026, 6 pm in India.
const NOW = new Date('2026-12-25T12:30:00Z');
const TODAY = '2026-12-25';
const back = (n, from = TODAY) => new Date(Date.parse(from) - n * 86400000).toISOString().slice(0, 10);
const load = (db, days = 30, now = NOW) => getProgressIntel(db, { userId: 'u1', clientId: 'c1', days, now });

let seq = 0;
const nid = (p) => `${p}${++seq}`;

async function addExercise(db, id, { name = id, muscle = 'CHEST', tracking = 'weight_reps' } = {}) {
  await db.run(`INSERT INTO exercise_library (id, org_id, name, primary_muscle, equipment, movement, ex_type, tracking_type, is_global)
                VALUES (?,NULL,?,?,'barbell','horizontal_push','compound',?,1)`, [id, name, muscle, tracking]);
}

/** One exercise in one session, stored the way routes/workouts.js stores it:
 *  the heaviest weight and the most reps on the summary row, each set below. */
async function addSets(db, date, exerciseId, sets, { minutes = 45, completedAt = `${date}T12:00:00Z`, kcal = null } = {}) {
  const w = nid('w'); const l = nid('l');
  await db.run(`INSERT INTO workouts (id, client_id, org_id, name, status, scheduled_date, started_at, completed_at, duration_min, estimated_active_kcal, created_at)
                VALUES (?,'c1','o1','Session','completed',?,?,?,?,?,?)`, [w, date, completedAt, completedAt, minutes, kcal, completedAt]);
  await db.run(`INSERT INTO workout_logs (id, client_id, workout_id, exercise_id, date, sets_done, reps, weight, created_at) VALUES (?,'c1',?,?,?,?,?,?,?)`,
    [l, w, exerciseId, date, sets.length, Math.max(...sets.map((s) => s[1])), Math.max(...sets.map((s) => s[0])), completedAt]);
  for (const [i, [weight, reps, done = 1]] of sets.entries()) {
    await db.run(`INSERT INTO exercise_set_logs (id, workout_log_id, client_id, exercise_id, set_number, actual_weight, actual_reps, completed)
                  VALUES (?,?,'c1',?,?,?,?,?)`, [nid('s'), l, exerciseId, i + 1, weight, reps, done]);
  }
}
const addMeal = (db, date, calories, protein = 100) => db.run(
  "INSERT INTO meal_logs (id, client_id, date, name, calories, protein, carbs, fat, eaten) VALUES (?,'c1',?,'Meal',?,?,0,0,1)", [nid('m'), date, calories, protein]);
const weigh = (db, date, kg) => db.run(
  "INSERT INTO weight_logs (id, client_id, date, weight, source, created_at) VALUES (?,'c1',?,?,'manual',?)", [nid('k'), date, kg, date]);
const targets = (db, calories, protein) => db.run(
  `INSERT INTO nutrition_plans (id, org_id, trainer_id, client_id, name, calories, protein, carbs, fat, created_at)
   VALUES (?,'o1','u1','c1','Plan',?,?,200,60,'2026-01-01')`, [nid('p'), calories, protein]);

test('a brand-new member gets nothing made up', async () => {
  const db = await memDb();
  await seedClient(db);
  const p = await load(db);
  for (const key of Object.keys(p.capabilities)) assert.equal(p.capabilities[key].available, false, `${key} must not claim to be there`);
  assert.equal(p.weight.current, null);
  assert.equal(p.training.before, null, 'nothing before, so nothing to compare with');
  assert.equal(p.food.now.calories, null, 'an average of no days is not zero');
  assert.equal(p.food.balance.average, null);
  assert.deepEqual(p.strength.lifts, []);
  assert.ok(Object.values(p.lifetime).every((v) => v === 0));
});

test('health figures are offered one by one, only where values exist', async () => {
  const db = await memDb();
  const ids = await seedClient(db);
  await db.run(`INSERT INTO health_daily_summaries (id, user_id, org_id, date, sleep_duration_seconds, steps, computed_at, created_at, updated_at)
                VALUES ('h1',?,?,?,27000,8000,'x','x','x')`, [ids.userId, ids.orgId, back(1)]);
  const { capabilities } = await load(db);
  assert.equal(capabilities.sleep.available, true);
  assert.equal(capabilities.steps.available, true);
  assert.equal(capabilities.recovery.available, false, 'no recovery score was ever recorded');
});

test('volume and the best set come from the sets that were done, not from the summary row', async () => {
  const db = await memDb();
  await seedClient(db);
  await addExercise(db, 'bench', { name: 'Bench Press' });
  // 720 + 640 + 400 = 1,760 kg. Heaviest x most reps x sets would say 3,600.
  await addSets(db, back(2), 'bench', [[60, 12], [80, 8], [100, 4]]);
  const p = await load(db);
  assert.equal(p.training.now.volume, 1760);
  assert.equal(p.training.now.sets, 3);
  // 100x4 is worth 113.3; "100x12" would be worth 140 and never happened.
  assert.deepEqual(p.strength.lifts[0].best, { date: back(2), weight: 100, reps: 4, value: 113.3 });

  const [h] = await exerciseHistory(db, { clientId: 'c1', exerciseId: 'bench' });
  assert.equal(h.est1rm, 113.3);
  assert.equal(h.volume, 1760);
});

test('a set left unticked is not work done', async () => {
  const db = await memDb();
  await seedClient(db);
  await addExercise(db, 'bench');
  await addSets(db, back(1), 'bench', [[60, 10], [60, 10], [60, 10], [200, 10, 0]]);
  const p = await load(db);
  assert.equal(p.training.now.volume, 1800);
  assert.equal(p.training.now.sets, 3);
  assert.equal(p.strength.lifts[0].best.weight, 60);
});

test('old logs that never had sets recorded still count', async () => {
  const db = await memDb();
  await seedClient(db);
  await addExercise(db, 'bench');
  await db.run("INSERT INTO workout_logs (id, client_id, exercise_id, date, sets_done, reps, weight, created_at) VALUES ('old','c1','bench',?,4,8,50,'x')", [back(3)]);
  const p = await load(db);
  assert.equal(p.training.now.volume, 1600);
  assert.equal(p.training.now.trained, 1);
});

test('totals are numbers even when the driver hands them back as text (PostgreSQL)', async () => {
  // node-pg returns SUM()/COUNT() as strings; adding those once joined them
  // into 1,71,71,71,73...
  const db = await memDb();
  await seedClient(db);
  await addExercise(db, 'bench');
  for (let i = 1; i <= 3; i++) await addSets(db, back(i), 'bench', [[60, 10], [60, 10], [60, 10], [60, 10]]);
  const { q } = db;
  db.q = async (sql, params) => (await q.call(db, sql, params)).map((r) => Object.fromEntries(Object.entries(r)
    .map(([k, v]) => [k, typeof v === 'number' && /SUM\(|COUNT\(/.test(sql) ? String(v) : v])));
  const p = await load(db);
  assert.equal(p.training.now.sets, 12);
  assert.equal(p.training.now.volume, 7200);
  assert.deepEqual(p.training.muscles, [{ muscle: 'CHEST', sets: 12 }]);
});

test('a period of 7 days is 7 days, compared with the 7 before it', async () => {
  const db = await memDb();
  await seedClient(db);
  await addExercise(db, 'bench');
  for (let i = 0; i < 14; i++) await addSets(db, back(i), 'bench', [[60, 10], [60, 10], [60, 10]]);
  const p = await load(db, 7);
  assert.equal(p.period.since, back(6));
  assert.equal(p.training.days.length, 7);
  assert.equal(p.training.now.trained, 7);
  assert.equal(p.training.before.trained, 7);
});

test('streak, calendar and milestones do not change with the period', async () => {
  const db = await memDb();
  await seedClient(db);
  for (let i = 0; i < 40; i++) await addMeal(db, back(i), 2000);
  const [week, year] = [await load(db, 7), await load(db, 365)];
  assert.deepEqual(week.consistency.streak, { current: 40, best: 40 });
  assert.deepEqual(week.consistency, year.consistency);
  assert.deepEqual(week.lifetime, year.lifetime);
  assert.equal(week.lifetime.foodDays, 40);
});

test('nothing is compared with a time before the member had started', async () => {
  const db = await memDb();
  await seedClient(db);
  await addExercise(db, 'bench');
  await addSets(db, back(3), 'bench', [[60, 10], [60, 10], [60, 10]]);
  const p = await load(db, 30);
  assert.equal(p.training.before, null, '"0 last month" would read as a jump from nothing');
  assert.equal(p.strength.newBestsBefore, null);
});

test('one light day is not lost strength', async () => {
  const db = await memDb();
  await seedClient(db);
  await addExercise(db, 'squat', { name: 'Squat', muscle: 'QUADS' });
  await addSets(db, back(40), 'squat', [[80, 5]]);
  await addSets(db, back(12), 'squat', [[95, 5]]);
  await addSets(db, back(6), 'squat', [[100, 5]]);
  await addSets(db, back(1), 'squat', [[60, 5]]);      // planned light day
  const [lift] = (await load(db, 30)).strength.lifts;
  assert.equal(lift.now.weight, 100);
  assert.equal(lift.from.weight, 80, 'against the best before the period, not inside it');
  assert.equal(lift.change, 25);
  assert.equal(lift.newBest, true);
  assert.equal(lift.lastDate, back(1));
});

test('a lift done for the first time has no change to report and is not a new best', async () => {
  const db = await memDb();
  await seedClient(db);
  await addExercise(db, 'row');
  await addSets(db, back(2), 'row', [[50, 10]]);
  const { strength } = await load(db);
  assert.equal(strength.lifts[0].change, null);
  assert.equal(strength.newBestCount, 0);
});

test('exercises without weight are followed by reps, and holds are left out', async () => {
  const db = await memDb();
  await seedClient(db);
  await addExercise(db, 'pushup', { name: 'Push-up', tracking: 'bodyweight_reps' });
  await addExercise(db, 'plank', { name: 'Plank', tracking: 'time' });
  await addSets(db, back(9), 'pushup', [[0, 20]]);
  await addSets(db, back(2), 'pushup', [[0, 26]]);
  await addSets(db, back(2), 'plank', [[0, 45]]);
  const { lifts } = (await load(db)).strength;
  assert.deepEqual(lifts.map((l) => [l.exercise, l.kind, l.now.reps, l.change]), [['Push-up', 'reps', 26, 30]]);
});

test('weight is compared with what it was when the period began', async () => {
  const db = await memDb();
  await seedClient(db);
  await weigh(db, back(60), 84);
  await weigh(db, back(35), 82);
  await weigh(db, back(10), 80.5);
  await weigh(db, back(1), 80);
  const { weight } = await load(db, 30);
  assert.deepEqual(weight.from, { date: back(35), value: 82 });
  assert.equal(weight.change, -2);
  // Nothing weighed this week: say when it was, do not claim "no change".
  const db2 = await memDb();
  await seedClient(db2);
  await weigh(db2, back(20), 90);
  const old = (await load(db2, 7)).weight;
  assert.equal(old.current, 90);
  assert.equal(old.currentDate, back(20));
  assert.equal(old.change, null);
});

test('a goal without a declared start begins at the first weigh-in, not at 0 kg', async () => {
  const db = await memDb();
  await seedClient(db, { targetWeight: 80 });
  await weigh(db, back(20), 90);
  await weigh(db, back(1), 85);
  const { goal, direction } = (await load(db)).weight;
  assert.equal(goal.start, 90);
  assert.equal(goal.percent, 50);
  assert.equal(direction, 'down');
});

test('the goal estimate is the same on every period, and stops when the goal is reached', async () => {
  const db = await memDb();
  await seedClient(db, { targetWeight: 85 });
  for (let i = 40; i >= 0; i -= 4) await weigh(db, back(i), 90 - (40 - i) * 0.05);
  const [week, year] = [(await load(db, 7)).weight, (await load(db, 365)).weight];
  assert.ok(week.goal.weeksToTarget > 0);
  assert.equal(week.goal.weeksToTarget, year.goal.weeksToTarget);
  assert.equal(week.trend.ratePerWeek, -0.35);

  await weigh(db, TODAY, 80);  // averages with today's other reading: 84
  const done = (await load(db, 7)).weight.goal;
  assert.equal(done.reached, true);
  assert.equal(done.percent, 100);
  assert.equal(done.weeksToTarget, null);
});

test('a month without change is called flat, and an old trend is not carried on', async () => {
  const db = await memDb();
  await seedClient(db, { targetWeight: 85 });
  for (let i = 28; i >= 0; i -= 4) await weigh(db, back(i), 90);
  assert.equal((await load(db)).weight.trend.flat, true);
  const db2 = await memDb();
  await seedClient(db2, { targetWeight: 85 });
  for (let i = 90; i >= 60; i -= 5) await weigh(db2, back(i), 90 - (90 - i) * 0.05);
  const { weight } = await load(db2, 365);
  assert.equal(weight.trend, null, 'the last weigh-in was two months ago');
  assert.equal(weight.goal.weeksToTarget, null);
});

test('today is not over, so it is left out of the food averages', async () => {
  const db = await memDb();
  await seedClient(db);
  await targets(db, 2000, 150);
  await addMeal(db, back(2), 2100, 150);
  await addMeal(db, back(1), 1900, 100);
  await addMeal(db, TODAY, 300, 20);
  const { food } = await load(db, 7);
  assert.equal(food.days.length, 3, 'still drawn');
  assert.deepEqual([food.now.loggedDays, food.now.calories, food.now.protein], [2, 2000, 125]);
  assert.deepEqual([food.now.caloriesOnTarget, food.now.proteinOnTarget], [2, 1]);
});

test('a workout on a day without food logged is not a huge deficit', async () => {
  const db = await memDb();
  await seedClient(db);
  await addExercise(db, 'bench');
  await addSets(db, back(3), 'bench', [[60, 10]], { kcal: 400 });
  await addMeal(db, back(2), 2500);
  const { balance } = (await load(db, 7)).food;
  assert.deepEqual(balance.days.map((d) => d.date), [back(2)]);
  assert.equal(balance.loggedDays, 1);
  assert.equal(balance.average, balance.days[0].net);
});

test('a 6 am workout in India is burned that day, not the day before', async () => {
  const db = await memDb();
  await seedClient(db);
  await addExercise(db, 'bench');
  const d = back(2);
  await addSets(db, d, 'bench', [[60, 10]], { kcal: 400, completedAt: `${back(3)}T00:30:00Z` }); // 06:00 IST on back(3)
  await addMeal(db, back(3), 2000);
  await addMeal(db, back(4), 2000);
  const { days } = (await load(db, 7)).food.balance;
  const burned = Object.fromEntries(days.map((x) => [x.date, x.burned]));
  assert.equal(burned[back(3)] - burned[back(4)], 400);
});

test('a session after midnight counts on the day that is still running', async () => {
  const db = await memDb();
  await seedClient(db);
  await addExercise(db, 'bench');
  // 01:00 IST on the 26th: the member's day is still the 25th.
  await addSets(db, back(-1), 'bench', [[60, 10], [60, 10], [60, 10]]);
  const p = await load(db, 7, new Date('2026-12-25T19:30:00Z'));
  assert.equal(p.today, TODAY);
  assert.deepEqual(p.training.days.map((x) => x.date), [TODAY]);
});

// The night of the 25th to the 26th in India, with a weigh-in on each date.
// The member's day changes at 4 am, the date at midnight.
const NIGHT = [
  ['00:05', '2026-12-25T18:35:00Z', TODAY],
  ['03:00', '2026-12-25T21:30:00Z', TODAY],
  ['06:00', '2026-12-26T00:30:00Z', back(-1)],
  ['12:00', '2026-12-26T06:30:00Z', back(-1)],
];

test('a weigh-in after midnight is shown as it is, not averaged with the one before it', async () => {
  const db = await memDb();
  await seedClient(db);
  await weigh(db, back(10), 82);
  await weigh(db, TODAY, 80);
  await weigh(db, back(-1), 77.5);
  for (const [clock, at, today] of NIGHT) {
    const p = await load(db, 30, new Date(at));
    assert.equal(p.today, today, clock);
    assert.equal(p.weight.current, 77.5, `${clock}: not 78.75, which nobody weighed`);
    assert.equal(p.weight.currentDate, today, `${clock}: the screen draws nothing later than today`);
    assert.equal(p.weight.change, -4.5, clock);
    // One point a day: while the 25th is still running the newest one is its.
    assert.deepEqual(p.weight.series, [
      { date: back(10), value: 82 },
      ...(today === TODAY ? [] : [{ date: TODAY, value: 80 }]),
      { date: today, value: 77.5 },
    ], clock);
  }
});

test('a weigh-in after midnight takes nothing away from the milestones or the goal', async () => {
  const db = await memDb();
  await seedClient(db);
  await weigh(db, back(10), 90);
  await weigh(db, TODAY, 79);
  await weigh(db, back(-1), 81);
  // The first weigh-in ever was yesterday, and the goal starts from it.
  const db2 = await memDb();
  await seedClient(db2, { targetWeight: 78 });
  await weigh(db2, TODAY, 80);
  await weigh(db2, back(-1), 77.5);
  for (const [clock, at] of NIGHT) {
    const { lifetime } = await load(db, 30, new Date(at));
    assert.equal(lifetime.weightDown, 11, `${clock}: 79 was really weighed`);
    assert.equal(lifetime.weighIns, 3, clock);
    const { goal, direction } = (await load(db2, 30, new Date(at))).weight;
    assert.equal(goal.start, 80, clock);
    assert.equal(goal.reached, true, clock);
    assert.equal(direction, 'down', clock);
  }
});

test('a mis-tapped session is kept but is not a training day', async () => {
  const db = await memDb();
  await seedClient(db);
  await addExercise(db, 'bench');
  await addSets(db, back(1), 'bench', [[60, 10]], { minutes: 0.5 });
  await addSets(db, back(2), 'bench', [[60, 10]], { minutes: 25 });
  const { training, lifetime } = await load(db, 7);
  assert.equal(training.days.length, 2);
  assert.equal(training.now.trained, 1);
  assert.equal(lifetime.trainedDays, 1);
});

test('every milestone reads a total that is really sent', async () => {
  // "Hour-long sessions" read a field the server never sent, so nobody could
  // ever earn it and nothing failed.
  const db = await memDb();
  await seedClient(db);
  const { lifetime } = await load(db);
  assert.deepEqual(ACHIEVEMENT_FAMILIES.map((f) => f.total).sort(), Object.keys(lifetime).sort());
});

test('milestones count hour-long sessions and the best month', async () => {
  const db = await memDb();
  await seedClient(db);
  await addExercise(db, 'bench');
  await addSets(db, back(100), 'bench', [[60, 10]], { minutes: 70 });
  for (const [ago, kg] of [[98, 62], [96, 64], [94, 66], [10, 68]]) await addSets(db, back(ago), 'bench', [[kg, 10]]);
  const { lifetime } = await load(db, 7);
  assert.equal(lifetime.hourLong, 1);
  assert.equal(lifetime.newBests, 4);
  assert.equal(lifetime.newBestsInMonth, 3);
  assert.equal(lifetime.liftsWithBest, 1);
});

test('a year of data stays correct and fast', async () => {
  const db = await memDb();
  await seedClient(db, { targetWeight: 80 });
  await addExercise(db, 'bench');
  for (let d = 364; d >= 0; d--) {
    if (d % 2 === 0) await weigh(db, back(d), 95 - (364 - d) * 0.03);
    if (d % 3 === 0) await addSets(db, back(d), 'bench', [[60 + Math.floor((364 - d) / 30), 8], [60, 8], [60, 8]]);
    await addMeal(db, back(d), 2000);
  }
  const started = Date.now();
  const p = await load(db, 365);
  const elapsed = Date.now() - started;
  assert.ok(p.weight.series.length > 150);
  assert.ok(p.training.now.trained > 100);
  assert.equal(p.strength.lifts.length, 1, 'one entry per exercise, not one per session');
  assert.ok(p.strength.lifts[0].change > 0);
  assert.ok(p.strength.lifts[0].spark.length <= 24);
  assert.ok(elapsed < 5000, `a year took ${elapsed}ms -- something is superlinear`);
});
