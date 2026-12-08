// ============================================================
// Phase 0 (D-12) REGRESSION: distributed password guessing.
//
// The per email+IP lock (loginAttemptStore.test.js) does nothing against
// guesses spread across many addresses. These tests drive the real
// /api/auth/login route with a different client IP per request
// (X-Forwarded-For with trust proxy, as on Vercel) and check:
//   * an account cools down after 10 attempts in 15 minutes, from any IPs;
//   * the cooldown is never permanent: it ends with its window, and a
//     password reset lifts it at once;
//   * one IP failing against many accounts is stopped (stuffing), while
//     successful sign-ins from one shared IP are never counted;
//   * every refusal looks the same whether or not the account exists.
// ============================================================
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import express from 'express';
import { resetRateLimits, resetToMemoryStore } from '../src/rateLimit.js';
import { issueAccountToken } from '../src/services/accountTokens.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');

async function memDb() {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(schema);
  return {
    driver: 'sqlite',
    async q(sql, params = []) { const stmt = db.prepare(sql); return params.length ? stmt.all(...params) : stmt.all(); },
    async q1(sql, params = []) { const rows = await this.q(sql, params); return rows[0] || null; },
    async run(sql, params = []) { const stmt = db.prepare(sql); const res = params.length ? stmt.run(...params) : stmt.run(); return { changes: Number(res.changes) }; },
  };
}

const HASH = await bcrypt.hash('right-password', 4);
async function world(t, users = ['victim@x.in']) {
  resetToMemoryStore(); resetRateLimits();
  const db = await memDb();
  await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?, ?, ?, ?)', ['o1', 'Gym', 'gym-o1', '2026-01-01T00:00:00Z']);
  for (const [i, email] of users.entries()) {
    await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?, 'o1', ?, ?, 'CLIENT', 'X', 1, '2026-01-01T00:00:00Z')`, [`u${i}`, email, HASH]);
  }
  const authRoutes = (await import('../src/routes/auth.js')).default;
  const app = express();
  app.set('trust proxy', true); // as on Vercel: the client IP comes from X-Forwarded-For
  app.use(express.json());
  app.use('/api/auth', authRoutes(db));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  const port = server.address().port;
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const login = async (email, password, ip) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': ip }, body: JSON.stringify({ email, password }),
    });
    let json = null; try { json = await res.json(); } catch {}
    return { status: res.status, json };
  };
  const post = async (p, body) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/auth${p}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '198.51.100.250' }, body: JSON.stringify(body) });
    return { status: res.status };
  };
  return { db, login, post };
}
const ipOf = (i) => `203.0.113.${i + 1}`;

test('one account, one guess from each of 12 IPs: cooled down after 10, even with the right password', async (t) => {
  const w = await world(t);
  const codes = [];
  for (let i = 0; i < 12; i++) codes.push((await w.login('victim@x.in', `guess-${i}`, ipOf(i))).status);
  assert.deepEqual(codes.slice(0, 10), Array(10).fill(401), 'ten guesses reach the password check');
  assert.deepEqual(codes.slice(10), [429, 429], 'then the account cools down, whatever the IP');
  const right = await w.login('victim@x.in', 'right-password', ipOf(99));
  assert.equal(right.status, 429, 'the right password from a fresh IP waits too (no oracle for the attacker)');
  assert.match(right.json.error, /reset your password/);
});

test('an account that does not exist is refused exactly like one that does (no enumeration)', async (t) => {
  const w = await world(t);
  const real = []; const ghost = [];
  for (let i = 0; i < 11; i++) {
    real.push(await w.login('victim@x.in', `guess-${i}`, ipOf(i)));
    ghost.push(await w.login('nobody@x.in', `guess-${i}`, ipOf(i + 50)));
  }
  assert.deepEqual(real.map((r) => r.status), ghost.map((r) => r.status), 'same status sequence');
  assert.deepEqual(real.map((r) => r.json.error), ghost.map((r) => r.json.error), 'same messages');
});

test('the cooldown is never permanent: it ends with its 15-minute window', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 8, 10, 0, 0) });
  t.after(() => mock.timers.reset());
  const w = await world(t);
  for (let i = 0; i < 11; i++) await w.login('victim@x.in', `guess-${i}`, ipOf(i));
  assert.equal((await w.login('victim@x.in', 'right-password', ipOf(40))).status, 429);
  mock.timers.tick(15 * 60_000);
  const after = await w.login('victim@x.in', 'right-password', ipOf(41));
  assert.equal(after.status, 200, 'the owner signs in once the window is over');
});

test('a password reset lifts the cooldown at once', async (t) => {
  const w = await world(t);
  for (let i = 0; i < 11; i++) await w.login('victim@x.in', `guess-${i}`, ipOf(i));
  assert.equal((await w.login('victim@x.in', 'right-password', ipOf(40))).status, 429);
  const tok = await issueAccountToken(w.db, { userId: 'u0', purpose: 'PASSWORD_RESET' });
  const payload = typeof tok === 'string' ? tok : tok.payload;
  assert.equal((await w.post('/reset-password', { token: payload, newPassword: 'brand-new-pass' })).status, 200);
  assert.equal((await w.login('victim@x.in', 'brand-new-pass', ipOf(41))).status, 200, 'signed in right after the reset');
});

test('a successful sign-in clears the account counter', async (t) => {
  const w = await world(t);
  for (let i = 0; i < 8; i++) await w.login('victim@x.in', `typo-${i}`, ipOf(i));
  assert.equal((await w.login('victim@x.in', 'right-password', ipOf(20))).status, 200);
  for (let i = 0; i < 8; i++) assert.equal((await w.login('victim@x.in', `typo-again-${i}`, ipOf(30 + i))).status, 401, 'a fresh budget');
});

test('one IP failing against many accounts is stopped after 50 failures; other IPs are unaffected', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 8, 11, 0, 0) });
  t.after(() => mock.timers.reset());
  const w = await world(t, ['victim@x.in']);
  const stuffer = '192.0.2.66';
  for (let i = 0; i < 50; i++) {
    if (i && i % 25 === 0) mock.timers.tick(61_000); // stay under the separate 30/min per-IP ceiling
    assert.equal((await w.login(`user${i}@x.in`, 'Password1', stuffer)).status, 401);
  }
  mock.timers.tick(61_000);
  assert.equal((await w.login('user999@x.in', 'Password1', stuffer)).status, 429, 'the 51st failure from that IP is refused');
  assert.equal((await w.login('victim@x.in', 'right-password', '192.0.2.67')).status, 200, 'a different IP signs in normally');
});

test('successful sign-ins from one shared IP (gym Wi-Fi) are never counted against it', async (t) => {
  mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 11, 8, 12, 0, 0) });
  t.after(() => mock.timers.reset());
  const members = Array.from({ length: 60 }, (_, i) => `member${i}@x.in`);
  const w = await world(t, members);
  for (const [i, email] of members.entries()) {
    if (i && i % 25 === 0) mock.timers.tick(61_000);
    assert.equal((await w.login(email, 'right-password', '198.51.100.7')).status, 200, `member ${i}`);
  }
});
