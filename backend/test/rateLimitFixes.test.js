// ============================================================
// Rate-limit fixes (2026-12 security hardening):
//   SEC-13  the owner router was built twice (/api/business and its
//           /api/admin alias), each copy with its own limiters, so every
//           owner limit allowed double by alternating paths.
//   SEC-13  Retry-After counted a whole window from the first hit instead
//           of to the end of the fixed window the count lives in.
//   new     /auth/change-password had no limit: a session holder could test
//           guesses at the current password without end.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../src/config.js';
import { buildApp } from '../src/index.js';
import { rateLimit, resetRateLimits } from '../src/rateLimit.js';
import { hashPassword } from '../src/auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');
const T0 = '2026-01-01T00:00:00Z';

async function memDb() {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec(schema);
  const initDb = fs.readFileSync(path.resolve(__dirname, '..', 'scripts', 'init-db.js'), 'utf8');
  for (const m of initDb.matchAll(/\['([a-z_]+)',\s*'([a-z_]+)',\s*`([^`]+)`\]/g)) {
    try { raw.exec(`ALTER TABLE ${m[1]} ADD COLUMN ${m[3]}`); } catch { /* already in schema.sql */ }
  }
  const mk = () => ({
    driver: 'sqlite',
    async q(sql, p = []) { const st = raw.prepare(sql); return p.length ? st.all(...p) : st.all(); },
    async q1(sql, p = []) { const rows = await mk().q(sql, p); return rows[0] || null; },
    async run(sql, p = []) { const st = raw.prepare(sql); const r = p.length ? st.run(...p) : st.run(); return { changes: Number(r.changes) }; },
    exec(sql) { raw.exec(sql); },
    async tx(fn) { return fn(mk()); },
    poolStats() { return { total: 1, idle: 1, waiting: 0 }; },
    raw,
  });
  return mk();
}

async function listen(t, app) {
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  return `http://127.0.0.1:${server.address().port}`;
}

async function bootOwner(t) {
  resetRateLimits();
  const db = await memDb();
  await db.run(`INSERT INTO organizations (id, name, slug, type, created_at) VALUES ('o1', 'Iron Forge', 'ironforge', 'gym', ?)`, [T0]);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES ('u1', 'o1', 'owner@x.in', ?, 'GYM_OWNER', 'Owner', 1, ?)`,
    [await hashPassword('Correct-Horse-42'), T0]);
  const base = await listen(t, await buildApp({ db }));
  const token = jwt.sign({ sub: 'u1', role: 'GYM_OWNER', org: 'o1', name: 'Owner', email: 'owner@x.in' }, config.jwtSecret, { algorithm: 'HS256' });
  return { base, auth: { Authorization: `Bearer ${token}` } };
}

test('Retry-After runs to the end of the fixed window, not a whole window from the first hit', async (t) => {
  resetRateLimits();
  const HOUR = 3_600_000;
  const app = express();
  app.get('/x', rateLimit({ windowMs: HOUR, max: 1, keyFn: () => 'one' }), (_q, s) => s.json({ ok: true }));
  const base = await listen(t, app);
  assert.equal((await fetch(`${base}/x`)).status, 200);
  const before = Date.now();
  const r = await fetch(`${base}/x`);
  assert.equal(r.status, 429);
  const toWindowEnd = Math.ceil(((Math.floor(before / HOUR) + 1) * HOUR - before) / 1000);
  const got = Number(r.headers.get('retry-after'));
  assert.ok(Math.abs(got - toWindowEnd) <= 2, `Retry-After ${got}s, window ends in ${toWindowEnd}s`);
});

test('the owner limits are counted once across /api/business and its /api/admin alias', async (t) => {
  const { base, auth } = await bootOwner(t);
  const statuses = [];
  for (let i = 0; i < 12; i += 1) {   // export limit: 10 a minute
    const prefix = i % 2 ? '/api/admin' : '/api/business';
    statuses.push((await fetch(`${base}${prefix}/export/members.csv`, { headers: auth })).status);
  }
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(200));
  assert.deepEqual(statuses.slice(10), [429, 429], 'the alias does not double the allowance');
  // ...and both paths still serve the same routes.
  assert.equal((await fetch(`${base}/api/admin/settings`, { headers: auth })).status === 404, false);
});

test('change-password is limited per account: no endless guessing of the current password', async (t) => {
  const { base, auth } = await bootOwner(t);
  const statuses = [];
  for (let i = 0; i < 11; i += 1) {
    const r = await fetch(`${base}/api/auth/change-password`, {
      method: 'POST', headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ current_password: `guess-${i}`, new_password: 'Brand-New-Pass-77' }),
    });
    statuses.push(r.status);
  }
  assert.deepEqual(statuses.slice(0, 10), Array(10).fill(403), 'wrong current password, as before');
  assert.equal(statuses[10], 429);
});
