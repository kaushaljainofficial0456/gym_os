// ============================================================
// WEIGH-INS: one a day, correctable, and the profile's weight follows.
//
// Two in one day used to be stored side by side and drawn as their average,
// and a wrong one could never be removed. Runs on SQLite, and on PostgreSQL
// with TEST_DATABASE_URL.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../src/config.js';
import clientRoutes from '../src/routes/clients.js';
import { getProgressIntel } from '../src/services/progress/progressIntel.js';
import { dayKey, shiftDayKey } from '../src/utils/time.js';
import { memDb } from './helpers/progressDb.js';

const ts = '2026-01-01T00:00:00Z';
const TODAY = dayKey();

async function world(t) {
  const db = await memDb();
  await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?,?,?,?)', ['o1', 'Gym', 'gym', ts]);
  for (const n of [1, 2]) {
    await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
                  VALUES (?,'o1',?,'x','CLIENT','Member',1,?)`, [`u${n}`, `m${n}@x.in`, ts]);
    await db.run('INSERT INTO clients (id, user_id, org_id, current_weight, created_at) VALUES (?,?,?,?,?)', [`c${n}`, `u${n}`, 'o1', 87.4, ts]);
    await db.run("INSERT INTO weight_logs (id, client_id, date, weight, source, created_at) VALUES (?,?,?,87.4,'manual',?)",
      [`old${n}`, `c${n}`, shiftDayKey(TODAY, -5), ts]);
  }
  const app = express();
  app.use(express.json());
  app.use('/api/clients', clientRoutes(db));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const token = jwt.sign({ sub: 'u1', role: 'CLIENT', org: 'o1', name: 'Member', email: 'm1@x.in' }, config.jwtSecret);
  const call = async (method, path, body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/clients${path}`, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body && JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  const profile = async () => (await db.q1('SELECT current_weight FROM clients WHERE id = ?', ['c1'])).current_weight;
  const shown = async () => (await getProgressIntel(db, { userId: 'u1', clientId: 'c1', days: 30 })).weight.current;
  return { db, call, profile, shown };
}

test('weighing in again on the same day replaces, it is not averaged', async (t) => {
  const { call, profile, shown } = await world(t);
  assert.equal((await call('POST', '/c1/weights', { weight: 78.4 })).status, 201);
  assert.equal((await call('POST', '/c1/weights', { weight: 86.9 })).status, 201);
  const { weights } = (await call('GET', '/c1/weights')).body;
  assert.deepEqual(weights.map((w) => w.weight), [86.9, 87.4], 'newest first, one for each day');
  assert.equal(await shown(), 86.9, 'not 82.65, which nobody weighed');
  assert.equal(await profile(), 86.9);
});

test('a weigh-in for an earlier day does not become the current weight', async (t) => {
  const { call, profile } = await world(t);
  await call('POST', '/c1/weights', { weight: 91, date: shiftDayKey(TODAY, -40) });
  assert.equal(await profile(), 87.4);
});

test('a wrong weigh-in can be corrected or deleted, and every screen follows', async (t) => {
  const { call, profile, shown } = await world(t);
  await call('POST', '/c1/weights', { weight: 70 }); // the wizard's old starting point
  const wrong = (await call('GET', '/c1/weights')).body.weights[0];
  assert.equal(wrong.weight, 70);

  assert.equal((await call('PATCH', `/c1/weights/${wrong.id}`, { weight: 86.5 })).status, 200);
  assert.equal(await profile(), 86.5);
  assert.equal(await shown(), 86.5);

  assert.equal((await call('DELETE', `/c1/weights/${wrong.id}`)).status, 200);
  assert.equal(await profile(), 87.4, 'back to the weigh-in before it');
  assert.equal(await shown(), 87.4);
});

test('nonsense is refused, and so is anyone else’s weigh-in', async (t) => {
  const { db, call } = await world(t);
  assert.equal((await call('PATCH', '/c1/weights/old1', { weight: 0 })).status, 422);
  // Their own path with another member's row, and the other member's path.
  for (const path of ['/c1/weights/old2', '/c2/weights/old2']) {
    assert.ok([403, 404].includes((await call('PATCH', path, { weight: 60 })).status), path);
    assert.ok([403, 404].includes((await call('DELETE', path)).status), path);
  }
  assert.equal((await db.q1("SELECT weight FROM weight_logs WHERE id = 'old2'")).weight, 87.4);
});
