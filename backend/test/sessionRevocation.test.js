// ============================================================
// SEC-02 SESSION REVOCATION (2026-12 system audit).
// NEEDS OWNER APPROVAL BEFORE MERGE: BARBELL_PENDING_APPROVALS.md A-05.
//
// Before: JWTs were stateless for 7 days, so a password reset did not sign
// out a device that already held a token -- the reset could not lock out the
// person it was meant to lock out. Now users.password_changed_at is stamped
// on change/reset and requireAuth refuses tokens issued before it, reading
// it in the same cached query it already made for users.active.
//
// The last test runs against a database WITHOUT the column (production
// before the migration) and must stay last: the fallback flag it trips is
// module-level, as it is in production, where there is one database.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../src/config.js';
import { hashPassword, tokenPredatesPasswordChange } from '../src/auth.js';
import { issueAccountToken } from '../src/services/accountTokens.js';
import { resetRateLimits } from '../src/rateLimit.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');
const ts = '2026-01-01T00:00:00Z';

async function memDb(sql = schema) {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec(sql);
  const mk = () => ({
    driver: 'sqlite',
    async q(s, p = []) { const st = raw.prepare(s); return p.length ? st.all(...p) : st.all(); },
    async q1(s, p = []) { const rows = await mk().q(s, p); return rows[0] || null; },
    async run(s, p = []) { const st = raw.prepare(s); const r = p.length ? st.run(...p) : st.run(); return { changes: Number(r.changes) }; },
    async tx(fn) { return fn(mk()); },
    raw,
  });
  return mk();
}

async function seed(db, userId, email, password) {
  await db.run('INSERT OR IGNORE INTO organizations (id, name, slug, created_at) VALUES (?,?,?,?)', ['o1', 'Gym', 'gym', ts]);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
                VALUES (?,?,?,?,?,?,1,?)`, [userId, 'o1', email, await hashPassword(password), 'GYM_OWNER', 'Owner', ts]);
}

/** A token as if issued two minutes ago (iat is in whole seconds, so a token
 *  minted in the same second as the change would legitimately survive). */
function oldToken(userId, email) {
  const iat = Math.floor(Date.now() / 1000) - 120;
  return jwt.sign({ sub: userId, role: 'GYM_OWNER', org: 'o1', name: 'Owner', email, iat }, config.jwtSecret, { algorithm: 'HS256', expiresIn: '7d' });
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
    return { status: res.status, json: await res.json().catch(() => null), cookie: res.headers.get('set-cookie') || '' };
  };
  return { call, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

test('tokenPredatesPasswordChange: only a token from an earlier second is refused', () => {
  const changedAtMs = Date.parse('2026-12-05T10:00:00.700Z');
  const changedSec = Math.floor(changedAtMs / 1000);
  assert.equal(tokenPredatesPasswordChange(changedSec - 1, changedAtMs), true);
  assert.equal(tokenPredatesPasswordChange(changedSec, changedAtMs), false, 'the token change-password re-issues in the same second must survive');
  assert.equal(tokenPredatesPasswordChange(changedSec + 5, changedAtMs), false);
  assert.equal(tokenPredatesPasswordChange(changedSec - 1, null), false, 'never changed: nothing to refuse');
  assert.equal(tokenPredatesPasswordChange(undefined, changedAtMs), false, 'a token with no iat is not judged here (jwt.verify issues iat on every token we sign)');
});

test('change-password signs out every other session and keeps this device signed in', async (t) => {
  resetRateLimits();
  const db = await memDb();
  await seed(db, 'u-chg', 'chg@x.in', 'old-password-1');
  const api = await startAuthApp(db); t.after(() => api.close());
  const otherDevice = oldToken('u-chg', 'chg@x.in');
  const thisDevice = oldToken('u-chg', 'chg@x.in');

  assert.equal((await api.call('GET', '/api/auth/me', undefined, otherDevice)).status, 200, 'warm the cache: revocation must not wait for it to expire');

  const changed = await api.call('POST', '/api/auth/change-password',
    { current_password: 'old-password-1', new_password: 'new-password-2' }, thisDevice);
  assert.equal(changed.status, 200, JSON.stringify(changed.json));
  assert.equal(changed.json.ok, true);
  assert.ok(changed.json.token, 'Bearer clients (Android) need the replacement token in the body');
  assert.match(changed.cookie, /sk_token=/, 'the browser gets the replacement as its cookie');

  const stale = await api.call('GET', '/api/auth/me', undefined, otherDevice);
  assert.equal(stale.status, 401);
  assert.equal(stale.json.error, 'session_revoked');
  assert.match(stale.cookie, /sk_token=;/, 'the refused session cookie is cleared');
  assert.equal((await api.call('GET', '/api/auth/me', undefined, thisDevice)).status, 401, 'the token used to make the change is replaced, not kept');

  const fresh = await api.call('GET', '/api/auth/me', undefined, changed.json.token);
  assert.equal(fresh.status, 200, JSON.stringify(fresh.json));
  const claims = jwt.verify(changed.json.token, config.jwtSecret);
  assert.deepEqual([claims.sub, claims.role, claims.org], ['u-chg', 'GYM_OWNER', 'o1'], 'same session context, nothing widened');

  const row = await db.q1('SELECT password_changed_at FROM users WHERE id = ?', ['u-chg']);
  assert.ok(Number.isFinite(Date.parse(row.password_changed_at)));
});

test('a wrong current password changes nothing and revokes nothing', async (t) => {
  resetRateLimits();
  const db = await memDb();
  await seed(db, 'u-wrong', 'wrong@x.in', 'old-password-1');
  const api = await startAuthApp(db); t.after(() => api.close());
  const token = oldToken('u-wrong', 'wrong@x.in');
  const res = await api.call('POST', '/api/auth/change-password',
    { current_password: 'not-it', new_password: 'new-password-2' }, token);
  assert.equal(res.status, 403);
  assert.equal((await api.call('GET', '/api/auth/me', undefined, token)).status, 200);
  assert.equal((await db.q1('SELECT password_changed_at FROM users WHERE id = ?', ['u-wrong'])).password_changed_at, null);
});

test('reset-password signs out every existing session; the new password signs in', async (t) => {
  resetRateLimits();
  const db = await memDb();
  await seed(db, 'u-rst', 'rst@x.in', 'old-password-1');
  const api = await startAuthApp(db); t.after(() => api.close());
  const attacker = oldToken('u-rst', 'rst@x.in');
  assert.equal((await api.call('GET', '/api/auth/me', undefined, attacker)).status, 200);

  const { payload } = await issueAccountToken(db, { userId: 'u-rst', purpose: 'PASSWORD_RESET' });
  const reset = await api.call('POST', '/api/auth/reset-password', { token: payload, newPassword: 'new-password-2' });
  assert.equal(reset.status, 200, JSON.stringify(reset.json));

  const stale = await api.call('GET', '/api/auth/me', undefined, attacker);
  assert.equal(stale.status, 401);
  assert.equal(stale.json.error, 'session_revoked');

  const login = await api.call('POST', '/api/auth/login', { email: 'rst@x.in', password: 'new-password-2' });
  assert.equal(login.status, 200, JSON.stringify(login.json));
  assert.equal((await api.call('GET', '/api/auth/me', undefined, login.json.token)).status, 200);
});

test('a user who never changed their password keeps every session (NULL stamp)', async (t) => {
  resetRateLimits();
  const db = await memDb();
  await seed(db, 'u-null', 'null@x.in', 'old-password-1');
  const api = await startAuthApp(db); t.after(() => api.close());
  const ancient = jwt.sign({ sub: 'u-null', role: 'GYM_OWNER', org: 'o1', name: 'Owner', email: 'null@x.in', iat: Math.floor(Date.now() / 1000) - 6 * 86400 },
    config.jwtSecret, { algorithm: 'HS256', expiresIn: '7d' });
  assert.equal((await api.call('GET', '/api/auth/me', undefined, ancient)).status, 200);
});

// Keep LAST -- see the header.
test('a database without password_changed_at: passwords still change, deactivation still enforced, nothing revoked', async (t) => {
  resetRateLimits();
  const legacy = schema.replace(/^\s*password_changed_at TEXT,\s*$/m, '');
  assert.notEqual(legacy, schema, 'the column line must be found to build the legacy schema');
  const db = await memDb(legacy);
  await seed(db, 'u-leg', 'leg@x.in', 'old-password-1');
  await seed(db, 'u-off', 'off@x.in', 'old-password-1');
  const api = await startAuthApp(db); t.after(() => api.close());
  const otherDevice = oldToken('u-leg', 'leg@x.in');

  const changed = await api.call('POST', '/api/auth/change-password',
    { current_password: 'old-password-1', new_password: 'new-password-2' }, otherDevice);
  assert.equal(changed.status, 200, JSON.stringify(changed.json));
  assert.equal((await api.call('POST', '/api/auth/login', { email: 'leg@x.in', password: 'new-password-2' })).status, 200);
  assert.equal((await api.call('GET', '/api/auth/me', undefined, otherDevice)).status, 200, 'the old behaviour, until the column exists');

  await db.run('UPDATE users SET active = 0 WHERE id = ?', ['u-off']);
  const off = await api.call('GET', '/api/auth/me', undefined, oldToken('u-off', 'off@x.in'));
  assert.equal(off.status, 401, 'the deactivation check must survive the missing column');
  assert.match(off.json.error, /no longer active/);
});
