// ============================================================
// AUTH EDGES (2026-12 system audit).
//
// SEC-03  Login answered "no such account" in a few milliseconds and "wrong
//         password" after a ~250 ms bcrypt comparison. Same message, but the
//         timing told an attacker which emails are registered. An unknown
//         email now spends one comparison against a dummy hash too.
//
// SEC-04  /auth/switch-gym copied gym_memberships.role into the token
//         verbatim, and that column's CHECK allows SUPER_ADMIN -- a
//         membership row could mint a platform-admin token scoped to a gym.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../src/config.js';
import { hashPassword, needsRehash, verifyLoginPassword, TIMING_DUMMY_HASH } from '../src/auth.js';
import { resetRateLimits } from '../src/rateLimit.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');
const ts = '2026-01-01T00:00:00Z';

async function memDb() {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec(schema);
  const mk = () => ({
    driver: 'sqlite',
    async q(sql, p = []) { const st = raw.prepare(sql); return p.length ? st.all(...p) : st.all(); },
    async q1(sql, p = []) { const rows = await mk().q(sql, p); return rows[0] || null; },
    async run(sql, p = []) { const st = raw.prepare(sql); const r = p.length ? st.run(...p) : st.run(); return { changes: Number(r.changes) }; },
    async tx(fn) { return fn(mk()); },
    raw,
  });
  return mk();
}

async function startAuthApp(db) {
  const authRoutes = (await import('../src/routes/auth.js')).default;
  const app = express();
  app.set('db', db);
  app.use(express.json());
  app.use('/api/auth', authRoutes(db));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, url, body, token) => {
    const res = await fetch(`${base}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  return { call, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

/* ---------------- SEC-03: login timing ---------------- */

test('the timing dummy is a real cost-12 bcrypt hash, so comparing against it does full work', () => {
  assert.match(TIMING_DUMMY_HASH, /^\$2[aby]\$12\$[./A-Za-z0-9]{53}$/);
  assert.equal(needsRehash(TIMING_DUMMY_HASH), false, 'must be at the current cost, or unknown emails would be cheaper again');
});

test('verifyLoginPassword: false for no account, and only the right password matches', async () => {
  const user = { password_hash: await hashPassword('right-password') };
  assert.equal(await verifyLoginPassword(null, 'anything'), false);
  assert.equal(await verifyLoginPassword(undefined, undefined), false);
  assert.equal(await verifyLoginPassword(user, 'wrong-password'), false);
  assert.equal(await verifyLoginPassword(user, 'right-password'), true);
});

test('an unknown email costs about as much as a wrong password (no timing oracle)', async () => {
  const user = { password_hash: await hashPassword('right-password') };
  const time = async (fn) => { const a = process.hrtime.bigint(); await fn(); return Number(process.hrtime.bigint() - a) / 1e6; };
  // Medians of a few runs each; before the fix the unknown-email path did no
  // bcrypt at all (well under 1 ms against ~250 ms), so the bound is loose.
  const known = []; const unknown = [];
  for (let i = 0; i < 3; i++) {
    known.push(await time(() => verifyLoginPassword(user, 'wrong-password')));
    unknown.push(await time(() => verifyLoginPassword(null, 'wrong-password')));
  }
  const med = (xs) => xs.sort((a, b) => a - b)[1];
  assert.ok(med(unknown) > med(known) * 0.4, `unknown ${med(unknown).toFixed(1)} ms vs known ${med(known).toFixed(1)} ms`);
});

test('POST /auth/login answers an unknown email and a wrong password identically', async (t) => {
  resetRateLimits();
  const db = await memDb();
  await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?,?,?,?)', ['o1', 'Gym', 'gym', ts]);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
                VALUES (?,?,?,?,?,?,1,?)`, ['u1', 'o1', 'member@x.in', await hashPassword('right-password'), 'CLIENT', 'M', ts]);
  const api = await startAuthApp(db); t.after(() => api.close());

  const wrong = await api.call('POST', '/api/auth/login', { email: 'member@x.in', password: 'wrong-password' });
  const unknown = await api.call('POST', '/api/auth/login', { email: 'nobody@x.in', password: 'wrong-password' });
  assert.equal(wrong.status, 401);
  assert.equal(unknown.status, 401);
  assert.deepEqual(unknown.json, wrong.json);
  const ok = await api.call('POST', '/api/auth/login', { email: 'member@x.in', password: 'right-password' });
  assert.equal(ok.status, 200);
});

/* ---------------- SEC-04: switch-gym never mints a platform role ---------------- */

test('/auth/switch-gym refuses a SUPER_ADMIN membership row and keeps gym roles working', async (t) => {
  resetRateLimits();
  const db = await memDb();
  for (const org of ['o1', 'o2', 'o3']) {
    await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?,?,?,?)', [org, org, org, ts]);
  }
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
                VALUES ('u1','o1','owner@x.in','x','GYM_OWNER','Owner',1,?)`, [ts]);
  const membership = (id, org, role) => db.run(
    `INSERT INTO gym_memberships (id, user_id, org_id, role, status, joined_at, created_at, updated_at)
     VALUES (?,?,?,?,'ACTIVE',?,?,?)`, [id, 'u1', org, role, ts, ts, ts]);
  await membership('gm2', 'o2', 'SUPER_ADMIN');
  await membership('gm3', 'o3', 'TRAINER');
  const api = await startAuthApp(db); t.after(() => api.close());
  const token = jwt.sign({ sub: 'u1', role: 'GYM_OWNER', org: 'o1', name: 'Owner', email: 'owner@x.in' }, config.jwtSecret, { algorithm: 'HS256' });

  const escalate = await api.call('POST', '/api/auth/switch-gym', { orgId: 'o2' }, token);
  assert.equal(escalate.status, 403, JSON.stringify(escalate.json));
  assert.equal(escalate.json.token, undefined);

  const ordinary = await api.call('POST', '/api/auth/switch-gym', { orgId: 'o3' }, token);
  assert.equal(ordinary.status, 200, JSON.stringify(ordinary.json));
  assert.equal(ordinary.json.user.role, 'TRAINER');
  assert.equal(jwt.verify(ordinary.json.token, config.jwtSecret).role, 'TRAINER');
});
