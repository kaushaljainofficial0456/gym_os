// The seeded demo accounts' passwords are public, so on a deployed server
// only DEMO_PASSWORD may open them (src/demoLogin.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import express from 'express';
import { resetRateLimits, resetToMemoryStore } from '../src/rateLimit.js';
import { config } from '../src/config.js';
import { demoLock, isSeededDemoEmail } from '../src/demoLogin.js';
import { finishSignIn } from '../src/routes/mfa.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');
const SECRET = 'Only-For-Guests-77';
const AT = '2026-01-01T00:00:00Z';

async function startApp(t) {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec(schema);
  const db = {
    driver: 'sqlite',
    async q(sql, p = []) { return raw.prepare(sql).all(...p); },
    async q1(sql, p = []) { return raw.prepare(sql).get(...p) || null; },
    async run(sql, p = []) { return { changes: Number(raw.prepare(sql).run(...p).changes) }; },
  };
  await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?, ?, ?, ?)', ['o1', 'IRONFORGE', 'ironforge-fitness', AT]);
  const hash = await bcrypt.hash('demo1234', 4);
  for (const [id, email, role] of [
    ['u1', 'owner@ironforge.in', 'GYM_OWNER'], ['u2', 'trainer1@ironforge.in', 'TRAINER'],
    ['u3', 'client1@ironforge.in', 'CLIENT'], ['u4', 'real@gym.in', 'CLIENT'],
  ]) {
    await db.run('INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)',
      [id, 'o1', email, hash, role, id, AT]);
  }
  const authRoutes = (await import('../src/routes/auth.js')).default;
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRoutes(db));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const login = async (email, password) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
    });
    return { status: res.status, json: await res.json() };
  };
  return { db, login };
}

function environment(t, { nodeEnv, password }) {
  const before = { nodeEnv: config.nodeEnv, password: process.env.DEMO_PASSWORD };
  config.nodeEnv = nodeEnv;
  if (password === undefined) delete process.env.DEMO_PASSWORD; else process.env.DEMO_PASSWORD = password;
  t.after(() => {
    config.nodeEnv = before.nodeEnv;
    if (before.password === undefined) delete process.env.DEMO_PASSWORD; else process.env.DEMO_PASSWORD = before.password;
  });
}

test.beforeEach(() => { resetRateLimits(); resetToMemoryStore(); });

test('locked: the published password is refused and DEMO_PASSWORD opens every role', async (t) => {
  environment(t, { nodeEnv: 'production', password: SECRET });
  const { db, login } = await startApp(t);
  for (const [email, role] of [['owner@ironforge.in', 'GYM_OWNER'], ['trainer1@ironforge.in', 'TRAINER'], ['client1@ironforge.in', 'CLIENT']]) {
    const old = await login(email, 'demo1234');
    assert.equal(old.status, 403, email);
    assert.equal(old.json.code, 'DEMO_PASSWORD_WRONG');
    assert.equal(old.json.token, undefined);
    const ok = await login(email.toUpperCase(), SECRET);
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    assert.equal(ok.json.user.role, role);
  }
  const { password_hash: stored } = await db.q1("SELECT password_hash FROM users WHERE id = 'u1'");
  assert.ok(await bcrypt.compare('demo1234', stored), 'the shared password is never written to the account');
});

test('locked: guessing is still slowed down', async (t) => {
  environment(t, { nodeEnv: 'production', password: SECRET });
  const { login } = await startApp(t);
  for (let i = 0; i < 5; i++) assert.equal((await login('owner@ironforge.in', `guess-${i}`)).status, 403);
  assert.equal((await login('owner@ironforge.in', SECRET)).status, 429);
});

test('deployed without a usable DEMO_PASSWORD: the demo is closed, real accounts are not', async (t) => {
  for (const password of [undefined, '   ', 'short', 'demo1234', 'Badass123']) {
    await t.test(String(password), async (tt) => {
      environment(tt, { nodeEnv: 'production', password });
      const { login } = await startApp(tt);
      const r = await login('owner@ironforge.in', password?.trim() || 'demo1234');
      assert.ok(r.status === 403 && r.json.code === 'DEMO_CLOSED', JSON.stringify(r));
      assert.equal((await login('real@gym.in', 'demo1234')).status, 200);
    });
  }
});

test('DEMO_PASSWORD never opens a real account', async (t) => {
  environment(t, { nodeEnv: 'production', password: SECRET });
  const { login } = await startApp(t);
  assert.equal((await login('real@gym.in', SECRET)).status, 401);
});

test('a developer machine without the variable keeps the seeded password', async (t) => {
  environment(t, { nodeEnv: 'development' });
  const { login } = await startApp(t);
  assert.equal((await login('client1@ironforge.in', 'demo1234')).status, 200);
});

test('Google sign-in does not go around the lock', async (t) => {
  environment(t, { nodeEnv: 'production', password: SECRET });
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await finishSignIn({}, {}, res, { id: 'u1', email: 'owner@ironforge.in', role: 'GYM_OWNER' }, { method: 'google' });
  assert.equal(res.code, 403);
  assert.equal(res.body.code, 'DEMO_CLOSED');
});

test('only seeded accounts count as demo accounts', () => {
  for (const e of ['owner@ironforge.in', ' Client12@ironforge.in', 'trainer3@ironforge.in', 'aarav@badassbuilders.demo']) assert.ok(isSeededDemoEmail(e), e);
  for (const e of ['member@ironforge.in', 'owner@ironforge.in.evil.com', 'xowner@ironforge.in', 'owner@gym.in', '', null]) assert.ok(!isSeededDemoEmail(e), String(e));
  assert.equal(demoLock('owner@ironforge.in', { password: '', nodeEnv: 'staging' }).mode, 'closed');
});
