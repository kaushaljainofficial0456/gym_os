// ============================================================
// A DAY OF FOOD: the list and the total are one thing, on every screen, and
// a past day can be looked at and put right.
//
// Runs on SQLite, and on PostgreSQL with TEST_DATABASE_URL.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../src/config.js';
import meRoutes from '../src/routes/me.js';
import trackingRoutes from '../src/routes/tracking.js';
import nutritionRoutes from '../src/routes/nutrition.js';
import { dayMeals, eatenTotals } from '../src/services/nutrition/day.js';
import { resetRateLimits } from '../src/rateLimit.js';
import { dayKey, shiftDayKey } from '../src/utils/time.js';
import { memDb } from './helpers/progressDb.js';

const TZ = 'Asia/Kolkata';
const ts = '2026-01-01T00:00:00Z';
const TODAY = dayKey(new Date(), TZ);
const ago = (n) => shiftDayKey(TODAY, -n);

test.beforeEach(() => resetRateLimits());

async function world(t) {
  const db = await memDb();
  // Added by init-db.js's migrations, not by schema.sql.
  for (const c of ['ai_provider', 'ai_model', 'ai_confidence']) await db.run(`ALTER TABLE meal_logs ADD COLUMN ${c} TEXT`).catch(() => {});
  await db.run('INSERT INTO organizations (id, name, slug, timezone, created_at) VALUES (?,?,?,?,?)', ['o1', 'Gym', 'gym', TZ, ts]);
  for (const n of [1, 2]) {
    await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
                  VALUES (?,'o1',?,'x','CLIENT','Member',1,?)`, [`u${n}`, `m${n}@x.in`, ts]);
    await db.run('INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?,?,?,?)', [`c${n}`, `u${n}`, 'o1', ts]);
    // Calendar days, so TODAY here is the day the routes work out at any hour.
    await db.run('INSERT INTO client_profiles (client_id, day_start_hour, water_target_l) VALUES (?,0,3.5)', [`c${n}`]);
  }
  const plan = async (id, at, calories, meals) => {
    await db.run(`INSERT INTO nutrition_plans (id, org_id, trainer_id, client_id, name, calories, protein, carbs, fat, is_template, created_at)
                  VALUES (?,'o1','u1','c1','Plan',?,150,200,60,0,?)`, [id, calories, at]);
    for (const [i, [mid, name, kcal]] of meals.entries()) {
      await db.run(`INSERT INTO meals (id, plan_id, slot, name, calories, protein, carbs, fat, position) VALUES (?,?,'Breakfast',?,?,20,30,10,?)`, [mid, id, name, kcal, i]);
    }
  };
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.tz = TZ; next(); });
  app.use('/api/me', meRoutes(db));
  app.use('/api/tracking', trackingRoutes(db));
  app.use('/api/nutrition', nutritionRoutes(db));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const call = async (method, path, body, who = 1) => {
    const token = jwt.sign({ sub: `u${who}`, role: 'CLIENT', org: 'o1', name: 'Member', email: `m${who}@x.in` }, config.jwtSecret);
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const food = (over = {}) => ({ name: 'Dal', calories: 180, protein: 9.5, carbs: 24, fat: 5, quantity: 1.5, unit: 'katori', source: 'manual', ...over });
  const log = async (date, over, slot = 'lunch') => (await call('POST', '/me/nutrition/log-batch', { slot, ...(date ? { date } : {}), items: [food(over)] })).body.ids[0];
  const home = async () => (await call('GET', '/tracking/me/home')).body;
  const days = async (q = '') => (await call('GET', `/me/nutrition/days${q}`)).body;
  const row = (id) => db.q1('SELECT * FROM meal_logs WHERE id = ?', [id]);
  return { db, plan, call, food, log, home, days, row };
}

test('a meal ticked on a plan that was then replaced still counts today', async (t) => {
  const { plan, call, home, days } = await world(t);
  await plan('p1', '2026-02-01T00:00:00Z', 2000, [['a1', 'Oats', 400], ['a2', 'Rice', 600]]);
  await call('POST', '/nutrition/clients/c1/meals/toggle', { meal_id: 'a1', eaten: true });
  assert.equal((await home()).nutrition.eaten.calories, 400);

  await plan('p2', '2026-02-02T00:00:00Z', 2400, [['b1', 'Eggs', 350]]);
  const { nutrition, today } = await home();
  assert.equal(today, TODAY);
  assert.deepEqual(nutrition.meals.map((m) => [m.name, m.eaten]), [['Eggs', false], ['Oats', true]]);
  assert.equal(nutrition.eaten.calories, 400, 'the oats were eaten whatever the plan says now');
  const d = await days();
  assert.deepEqual(d.days[TODAY].eaten, nutrition.eaten, 'both screens say the same');
  assert.equal(d.target.calories, 2400);
});

test('the total is the sum of the list, and what was not eaten adds nothing', () => {
  const plan = [{ id: 'm1', name: 'Oats', calories: 400, protein: 12, carbs: 60, fat: 8 }, { id: 'm2', name: 'Rice', calories: 600, protein: 10, carbs: 120, fat: 2 }];
  const list = dayMeals(plan, [
    { id: 'mlg_1', meal_id: 'm1', name: 'Oats', calories: 380, protein: 12, carbs: 55, fat: 8, eaten: 1, source: 'plan' },
    { id: 'mlg_2', meal_id: null, name: 'Chai', calories: 90.4, protein: 2.25, carbs: 12, fat: 3, eaten: 1, source: 'manual' },
    { id: 'mlg_3', meal_id: 'gone', name: 'Old plan snack', calories: 200, protein: 5, carbs: 20, fat: 9, eaten: 0, source: 'plan' },
  ]);
  assert.deepEqual(list.map((m) => m.name), ['Oats', 'Rice', 'Chai']);
  assert.deepEqual(eatenTotals(list), { calories: 470, protein: 14.3, carbs: 67, fat: 11 });
});

test('days: a past day has its own food and water, and never the plan it was not eaten from', async (t) => {
  const { plan, call, log, days } = await world(t);
  await plan('p1', '2026-02-01T00:00:00Z', 2000, [['a1', 'Oats', 400]]);
  await log(ago(2), { name: 'Poha', calories: 250 }, 'breakfast');
  await log(null, { name: 'Idli', calories: 120 });
  await call('POST', '/tracking/clients/c1/water', { litres: 2.25, date: ago(2) });
  const d = await days(`?from=${ago(6)}`);
  assert.equal(d.today, TODAY);
  assert.equal(d.waterTarget, 3.5);
  assert.deepEqual(Object.keys(d.days).sort(), [ago(2), TODAY], 'only days with something on them');
  assert.deepEqual(d.days[ago(2)].meals.map((m) => m.name), ['Poha']);
  assert.equal(d.days[ago(2)].water, 2.25);
  assert.deepEqual(d.days[TODAY].meals.map((m) => m.name), ['Oats', 'Idli']);
  assert.equal(d.days[TODAY].eaten.calories, 120);
  assert.equal((await call('GET', `/me/nutrition/days?from=${ago(90)}`)).status, 400, 'bounded');
  assert.deepEqual((await call('GET', '/me/nutrition/days', undefined, 2)).body.days, {}, "another member's own");
});

test('a past meal, a saved meal and a repeat can go onto the day being filled in, never a future one', async (t) => {
  const { db, call, log, days } = await world(t);
  await log(ago(3), { name: 'Rajma', calories: 300 }, 'dinner');
  const again = await call('POST', '/me/nutrition/repeat', { date: ago(3), slot: 'dinner', to_date: ago(1) });
  assert.equal(again.status, 201);
  assert.equal(again.body.date, ago(1));
  await db.run(`INSERT INTO client_meal_templates (id, org_id, client_id, slot, name, calories, protein, carbs, fat, position) VALUES ('t1','o1','c1','Meal','Bowl',500,30,50,15,0)`);
  assert.equal((await call('POST', '/me/meals/t1/log', { servings: 2, date: ago(1) })).body.calories, 1000);
  const d = await days();
  assert.equal(d.days[ago(1)].eaten.calories, 1300);
  assert.equal(d.days[TODAY], undefined);
  const tomorrow = shiftDayKey(TODAY, 1);
  assert.equal((await call('POST', '/me/nutrition/repeat', { date: ago(3), slot: 'dinner', to_date: tomorrow })).status, 400);
  assert.equal((await call('POST', '/me/meals/t1/log', { date: tomorrow })).status, 400);
});

test('undoing a removal puts back the same entry: day, amount, estimate mark and all', async (t) => {
  const { call, log, row } = await world(t);
  const lid = await log(ago(4), { name: 'Thali', source: 'ai_estimated', confidence: 'medium', ai_provider: 'x', ai_model: 'y' }, 'dinner');
  const before = await row(lid);
  const gone = await call('DELETE', `/me/meal-logs/${lid}`);
  assert.equal(await row(lid), null);
  const { id: _i, ...entry } = gone.body.entry;
  assert.equal('client_id' in entry, false);
  assert.equal((await call('POST', `/me/meal-logs/${lid}/restore`, entry)).status, 201);
  assert.deepEqual({ ...await row(lid) }, { ...before });
  assert.equal((await call('POST', `/me/meal-logs/${lid}/restore`, entry)).status, 200, 'twice is once');
  assert.equal((await call('POST', `/me/meal-logs/${lid}/restore`, entry, 2)).status, 404, "never over someone else's");
  assert.equal((await row(lid)).client_id, 'c1');
});

test('an entry can change meal, amount or its numbers', async (t) => {
  const { call, log, row } = await world(t);
  const lid = await log(null, { source: 'ai_estimated' });
  await call('PUT', `/me/meal-logs/${lid}`, { slot: 'dinner' });
  let r = await row(lid);
  assert.deepEqual([r.slot, r.quantity, r.calories, r.estimate], ['dinner', 1.5, 180, 1], 'moving a meal changes nothing else');
  await call('PUT', `/me/meal-logs/${lid}`, { quantity: 3 });
  r = await row(lid);
  assert.deepEqual([r.quantity, r.calories, r.protein], [3, 360, 19]);
  await call('PUT', `/me/meal-logs/${lid}`, { quantity: 2, calories: 320, protein: 20, carbs: 30, fat: 10 });
  r = await row(lid);
  assert.deepEqual([r.quantity, r.calories, r.protein, r.estimate], [2, 320, 20, 0], 'typed numbers are kept as typed, and are no estimate');
  assert.equal((await call('PUT', `/me/meal-logs/${lid}`, {})).status, 422);
});

test('deleting a saved meal does not delete what was eaten', async (t) => {
  const { db, call, days } = await world(t);
  await db.run(`INSERT INTO client_meal_templates (id, org_id, client_id, slot, name, calories, protein, carbs, fat, position) VALUES ('t1','o1','c1','Meal','Bowl',500,30,50,15,0)`);
  await call('POST', '/me/meals/t1/log', {});
  assert.equal((await call('DELETE', '/me/meals/t1')).status, 200);
  assert.equal((await days()).days[TODAY].eaten.calories, 500);
});

test('a plate saved as a meal keeps its foods, and its total is theirs', async (t) => {
  const { call } = await world(t);
  const { body } = await call('POST', '/me/meals', { name: 'Usual lunch', calories: 9, items: [
    { name: 'Roti', quantity: 2, unit: 'roti', calories: 160, protein: 6, carbs: 30, fat: 2 },
    { name: 'Dal', quantity: 150, unit: 'g', calories: 180, protein: 9.5, carbs: 24, fat: 5 },
  ] });
  const { meals } = (await call('GET', '/me/meals')).body;
  assert.deepEqual([meals[0].name, meals[0].calories, meals[0].protein], ['Usual lunch', 340, 15.5]);
  const items = (await call('GET', `/me/meals/${body.id}/items`)).body.items;
  assert.deepEqual(items.map((i) => [i.name, i.quantity, i.unit, i.calories]), [['Roti', 2, 'roti', 160], ['Dal', 150, 'g', 180]]);

  // Saved again with other foods: those, and their total.
  assert.equal((await call('PUT', `/me/meals/${body.id}`, { calories: 9, items: [{ name: 'Curd', quantity: 1, unit: 'katori', calories: 90, protein: 5, carbs: 7, fat: 4 }] })).status, 200);
  const again = (await call('GET', `/me/meals/${body.id}/items`)).body;
  assert.deepEqual([again.meal.name, again.meal.calories, again.items.map((i) => i.name)], ['Usual lunch', 90, ['Curd']]);
  // Renamed: its foods stay.
  await call('PUT', `/me/meals/${body.id}`, { name: 'Light lunch' });
  assert.deepEqual([(await call('GET', `/me/meals/${body.id}/items`)).body.items.length, (await call('GET', '/me/meals')).body.meals[0].name], [1, 'Light lunch']);
  assert.equal((await call('PUT', `/me/meals/${body.id}`, { items: [] })).status, 422);
});

test('going over: each way of spreading it says what it comes to', async (t) => {
  const { plan, call, log } = await world(t);
  await plan('p1', '2026-02-01T00:00:00Z', 2000, []);
  await log(ago(1), { calories: 2400 });
  const { body } = await call('GET', '/me/nutrition/balance');
  assert.equal(body.promptEligible.surplusCalories, 400);
  assert.equal(body.promptEligible.sourceDate, ago(1));
  const o = body.promptEligible.options;
  assert.deepEqual(o.map((x) => [x.days, x.less, x.target]), [[2, 200, 1800], [3, 130, 1870], [4, 100, 1900], [5, 80, 1920], [7, 60, 1940], [10, 40, 1960], [14, 30, 1970]]);
  assert.equal(o[0].back, shiftDayKey(TODAY, 2), 'today and tomorrow, then back to normal');
  const applied = await call('POST', '/me/nutrition/balance/apply', { strategy: 'CUSTOM', customDays: 3, customProteinTarget: 150 });
  assert.equal(applied.body.plan.adjustedCalorieTarget, 1870, 'what was offered is what is applied');
});

test('energy: a day that is over can be asked for by date', async (t) => {
  const { call, log } = await world(t);
  await log(ago(2), { calories: 900 });
  const { body } = await call('GET', `/me/energy/balance?days=1&to=${ago(2)}`);
  assert.equal(body.today.date, ago(2));
  assert.equal(body.today.intakeKcal, 900);
  assert.equal(body.today.partialDay, false);
  assert.equal((await call('GET', '/me/energy/balance?days=1&to=2099-01-01')).body.today.date, TODAY);
});
