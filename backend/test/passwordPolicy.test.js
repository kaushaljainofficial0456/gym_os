// ============================================================
// NEW-PASSWORD POLICY (SEC-07, 2026-12 system audit, approved as A-07).
//
// Every place a person chooses a password needs 8+ characters and refuses a
// short common-password list. Signing in is untouched: an account whose
// password predates the rule (6 or 7 characters, or a common one) still
// signs in until its owner changes it.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../src/config.js';
import { hashPassword } from '../src/auth.js';
import { schemas } from '../src/validate.js';
import { resetRateLimits } from '../src/rateLimit.js';
import {
  PASSWORD_MIN_LENGTH, PASSWORD_MAX_LENGTH, TOO_SHORT_MESSAGE, TOO_COMMON_MESSAGE,
  isCommonPassword, newPasswordProblem, newPasswordSchema,
} from '../src/passwordPolicy.js';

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
    async q(s, p = []) { const st = raw.prepare(s); return p.length ? st.all(...p) : st.all(); },
    async q1(s, p = []) { const rows = await mk().q(s, p); return rows[0] || null; },
    async run(s, p = []) { const st = raw.prepare(s); const r = p.length ? st.run(...p) : st.run(); return { changes: Number(r.changes) }; },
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

/* ---------------- the rule itself ---------------- */

test('length boundaries: 7 refused, 8 accepted, 200 accepted, 201 refused', () => {
  assert.equal(PASSWORD_MIN_LENGTH, 8);
  assert.equal(newPasswordProblem('kx7#mvq'), TOO_SHORT_MESSAGE);
  assert.equal(newPasswordProblem('kx7#mvqa'), null);
  assert.equal(newPasswordProblem('k'.repeat(199) + 'x'), null);
  assert.ok(newPasswordProblem('kx'.repeat(100) + 'z'));
  assert.equal(PASSWORD_MAX_LENGTH, 200);
  assert.equal(newPasswordProblem(''), TOO_SHORT_MESSAGE);
  assert.equal(newPasswordProblem(undefined), TOO_SHORT_MESSAGE);
});

test('common passwords are refused case-insensitively; repeated characters too; ordinary ones pass', () => {
  for (const p of ['password', 'Password123', 'PASSWORD@123', '12345678', 'qwertyuiop', 'iloveyou', 'india@123', 'barbell123', ' 12345678 ']) {
    assert.equal(isCommonPassword(p), true, p);
  }
  assert.equal(isCommonPassword('aaaaaaaa'), true);
  assert.equal(isCommonPassword('zzzzzzzzzzzz'), true);
  for (const p of ['correct horse battery', 'trainer-pass-123', 'Meera@Squats2026', 'kx7#mvqa']) {
    assert.equal(isCommonPassword(p), false, p);
    assert.equal(newPasswordProblem(p), null, p);
  }
  assert.equal(newPasswordProblem('Password123'), TOO_COMMON_MESSAGE);
});

test('the zod schema carries the readable messages validate() returns in issues', () => {
  const s = newPasswordSchema();
  assert.equal(s.safeParse('kx7#mvq').error.issues[0].message, TOO_SHORT_MESSAGE);
  assert.equal(s.safeParse('password1').error.issues[0].message, TOO_COMMON_MESSAGE);
  assert.equal(s.safeParse('kx7#mvqa').success, true);
});

test('a member account created by a trainer or owner follows the same rule', () => {
  const base = { name: 'A', email: 'a@b.in' };
  assert.equal(schemas.clientCreate.safeParse({ ...base, password: 'abc1234' }).success, false, '7 characters');
  assert.equal(schemas.clientCreate.safeParse({ ...base, password: '12345678' }).success, false, 'common');
  assert.equal(schemas.clientCreate.safeParse({ ...base, password: 'abcd-1234' }).success, true);
  assert.equal(schemas.login.safeParse({ email: 'a@b.in', password: 'abcd' }).success, true, 'sign-in validation is unchanged');
});

/* ---------------- every route that sets a password ---------------- */

const SETTERS = [
  ['/api/auth/register', (pw) => ({ name: 'M', email: 'm@x.in', password: pw })],
  ['/api/auth/register-trainer', (pw) => ({ name: 'T', email: 't@x.in', password: pw })],
  ['/api/auth/register-independent', (pw) => ({ name: 'I', email: 'i@x.in', password: pw })],
  ['/api/auth/setup-org', (pw) => ({ orgName: 'Gym', ownerName: 'Owner', email: 'o@x.in', password: pw })],
  ['/api/auth/reset-password', (pw) => ({ token: 'atk_x.secret1234567890', newPassword: pw })],
];

test('sign-up, gym setup and reset refuse a 7-character or common password with a readable reason', async (t) => {
  resetRateLimits();
  const api = await startAuthApp(await memDb()); t.after(() => api.close());
  for (const [url, body] of SETTERS) {
    const short = await api.call('POST', url, body('kx7#mvq'));
    assert.equal(short.status, 422, `${url} short: ${JSON.stringify(short.json)}`);
    assert.ok(short.json.issues.some((i) => i.includes(TOO_SHORT_MESSAGE)), url);
    const common = await api.call('POST', url, body('Password123'));
    assert.equal(common.status, 422, `${url} common`);
    assert.ok(common.json.issues.some((i) => i.includes(TOO_COMMON_MESSAGE)), url);
  }
});

test('an 8-character password is accepted at sign-up', async (t) => {
  resetRateLimits();
  const api = await startAuthApp(await memDb()); t.after(() => api.close());
  const ok = await api.call('POST', '/api/auth/register-trainer', { name: 'T', email: 'eight@x.in', password: 'kx7#mvqa' });
  assert.equal(ok.status, 201, JSON.stringify(ok.json));
  const login = await api.call('POST', '/api/auth/login', { email: 'eight@x.in', password: 'kx7#mvqa' });
  assert.equal(login.status, 200);
});

test('change-password refuses a weak new password and leaves the old one working', async (t) => {
  resetRateLimits();
  const db = await memDb();
  await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?,?,?,?)', ['o1', 'Gym', 'gym', ts]);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
                VALUES (?,?,?,?,?,?,1,?)`, ['u-cp', 'o1', 'cp@x.in', await hashPassword('old-pass-99'), 'CLIENT', 'M', ts]);
  const api = await startAuthApp(db); t.after(() => api.close());
  const token = jwt.sign({ sub: 'u-cp', role: 'CLIENT', org: 'o1', name: 'M', email: 'cp@x.in' }, config.jwtSecret, { algorithm: 'HS256' });

  for (const weak of ['kx7#mvq', '12345678']) {
    const res = await api.call('POST', '/api/auth/change-password', { current_password: 'old-pass-99', new_password: weak }, token);
    assert.equal(res.status, 422, weak);
  }
  assert.equal((await api.call('POST', '/api/auth/login', { email: 'cp@x.in', password: 'old-pass-99' })).status, 200);
});

test('existing accounts with old 6-character or common passwords still sign in', async (t) => {
  resetRateLimits();
  const db = await memDb();
  await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?,?,?,?)', ['o1', 'Gym', 'gym', ts]);
  const legacy = [['u-six', 'six@x.in', 'abc123'], ['u-com', 'com@x.in', 'password123']];
  for (const [uid, email, pw] of legacy) {
    await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
                  VALUES (?,?,?,?,?,?,1,?)`, [uid, 'o1', email, await hashPassword(pw), 'CLIENT', 'M', ts]);
  }
  const api = await startAuthApp(db); t.after(() => api.close());
  for (const [, email, pw] of legacy) {
    const login = await api.call('POST', '/api/auth/login', { email, password: pw });
    assert.equal(login.status, 200, `${email}: ${JSON.stringify(login.json)}`);
  }
});
