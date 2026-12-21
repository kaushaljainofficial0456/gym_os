// ============================================================
// PER-ACCOUNT LOGIN SLOW-DOWN (SEC-06, 2026-12 system audit, approved A-06).
//
// Failures are counted per account across IPs; after about 20 in 15
// minutes each further attempt waits a growing gap (doubling, capped), one
// attempt per gap, and a successful sign-in or a password reset ends it.
// The same scenario runs on the in-memory store and on the real Upstash
// adapter (UpstashRedisStore) talking to a fake Upstash REST API -- no
// network, no real provider.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { hashPassword } from '../src/auth.js';
import { issueAccountToken } from '../src/services/accountTokens.js';
import { getRateLimitStore, setRateLimitStore, resetToMemoryStore, resetRateLimits } from '../src/rateLimit.js';
import { UpstashRedisStore } from '../src/upstashRateLimitStore.js';
import {
  ACCOUNT_THROTTLE, resetAccountThrottleConfig, delayForLevel, describeWait,
  accountLoginGate, recordAccountFailure, clearAccountThrottle,
} from '../src/loginThrottle.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');
const ts = '2026-01-01T00:00:00Z';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* A fake Upstash REST endpoint: the pipeline commands UpstashRedisStore
   sends, with Redis semantics (INCR, PEXPIRE [NX], GET, SET [PX], DEL, TTLs). */
function fakeUpstash() {
  const data = new Map();
  const live = (k) => {
    const e = data.get(k);
    if (e && e.expiresAt && Date.now() >= e.expiresAt) { data.delete(k); return null; }
    return e || null;
  };
  const exec = ([cmd, key, ...args]) => {
    switch (cmd) {
      case 'INCR': { const e = live(key); const n = (e ? Number(e.value) : 0) + 1; data.set(key, { value: String(n), expiresAt: e?.expiresAt ?? null }); return { result: n }; }
      case 'PEXPIRE': { const e = live(key); if (!e) return { result: 0 }; if (args[1] === 'NX' && e.expiresAt) return { result: 0 }; e.expiresAt = Date.now() + Number(args[0]); return { result: 1 }; }
      case 'GET': { const e = live(key); return { result: e ? e.value : null }; }
      case 'SET': { const px = args.indexOf('PX'); data.set(key, { value: args[0], expiresAt: px >= 0 ? Date.now() + Number(args[px + 1]) : null }); return { result: 'OK' }; }
      case 'DEL': return { result: data.delete(key) ? 1 : 0 };
      default: throw new Error(`fake upstash: unsupported ${cmd}`);
    }
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (!String(url).startsWith('https://fake-upstash.test/')) return realFetch(url, opts);
    const results = JSON.parse(opts.body).map(exec);
    return { ok: true, status: 200, json: async () => results, text: async () => JSON.stringify(results) };
  };
  return { data, restore: () => { globalThis.fetch = realFetch; } };
}

const STORES = {
  memory: () => { resetToMemoryStore(); return () => {}; },
  upstash: () => {
    const fake = fakeUpstash();
    setRateLimitStore(new UpstashRedisStore({ url: 'https://fake-upstash.test', token: 'test-token' }));
    return () => { fake.restore(); resetToMemoryStore(); };
  },
};

async function fail(email) {
  const gate = await accountLoginGate(email);
  if (gate.ok) await recordAccountFailure(email, gate.ticket);
  return gate;
}

for (const [kind, install] of Object.entries(STORES)) {
  test(`[${kind}] 20 failures pass; then growing gaps, one attempt per gap; a success ends it`, async (t) => {
    t.after(install());
    t.after(resetAccountThrottleConfig);
    Object.assign(ACCOUNT_THROTTLE, { baseDelayMs: 40, maxDelayMs: 160 });
    const victim = 'victim@x.in';

    for (let i = 1; i <= 20; i++) assert.equal((await fail(victim)).ok, true, `failure ${i} is an ordinary failure`);
    const slowed = await accountLoginGate('Victim@X.in');
    assert.equal(slowed.ok, false, 'the 21st attempt waits -- and the address is matched case-insensitively');
    assert.ok(slowed.waitMs > 0 && slowed.waitMs <= 40, `first gap ${slowed.waitMs} ms`);
    assert.equal((await accountLoginGate('someone-else@x.in')).ok, true, 'other accounts are untouched');

    await sleep(50);
    const pair = await Promise.all([accountLoginGate(victim), accountLoginGate(victim)]);
    assert.equal(pair.filter((g) => g.ok).length, 1, 'two requests at the same opening: exactly one is let through');
    await recordAccountFailure(victim, pair.find((g) => g.ok).ticket);

    const second = await accountLoginGate(victim);
    assert.equal(second.ok, false);
    assert.ok(second.waitMs > 40 && second.waitMs <= 80, `gap doubles: ${second.waitMs} ms`);
    await sleep(90);
    assert.equal((await fail(victim)).ok, true);
    const third = await accountLoginGate(victim);
    assert.ok(!third.ok && third.waitMs > 80 && third.waitMs <= 160, `and again: ${third.waitMs} ms`);
    await sleep(170);
    assert.equal((await fail(victim)).ok, true);
    const capped = await accountLoginGate(victim);
    assert.ok(!capped.ok && capped.waitMs <= 160, `capped at maxDelayMs: ${capped.waitMs} ms`);

    // The real owner waits one gap and signs in; that ends the slow-down.
    await sleep(170);
    const owner = await accountLoginGate(victim);
    assert.equal(owner.ok, true, 'never a hard lockout: the next opening is usable');
    await clearAccountThrottle(victim);
    for (let i = 1; i <= 5; i++) assert.equal((await fail(victim)).ok, true, `after success, failure ${i} is ordinary again`);
  });

  test(`[${kind}] a burst of parallel attempts cannot exceed the threshold`, async (t) => {
    t.after(install());
    t.after(resetAccountThrottleConfig);
    const gates = await Promise.all(Array.from({ length: 60 }, () => accountLoginGate('burst@x.in')));
    assert.equal(gates.filter((g) => g.ok).length, 20, 'only the first 20 reach a password check');
  });
}

test('delays: 1 s, doubling, never more than 5 minutes', () => {
  resetAccountThrottleConfig();
  assert.equal(ACCOUNT_THROTTLE.threshold, 20);
  assert.equal(ACCOUNT_THROTTLE.windowMs, 15 * 60_000);
  assert.deepEqual([0, 1, 2, 8].map(delayForLevel), [1_000, 2_000, 4_000, 256_000]);
  assert.equal(delayForLevel(9), 300_000);
  assert.equal(delayForLevel(500), 300_000);
  assert.deepEqual([1, 5, 59, 60, 61, 300].map(describeWait), ['1 second', '5 seconds', '59 seconds', '1 minute', '2 minutes', '5 minutes']);
});

test('in-memory cleanup by a short limiter does not erase a 15-minute account count', async (t) => {
  resetToMemoryStore(); t.after(resetToMemoryStore);
  for (let i = 0; i < 20; i++) await fail('kept@x.in');
  getRateLimitStore().cleanup(1);
  assert.equal((await accountLoginGate('kept@x.in')).ok, false, 'still slowed after a cleanup pass');
});

test('a store outage fails open: sign-in keeps working', async (t) => {
  const boom = async () => { throw new Error('store down'); };
  setRateLimitStore({ get: boom, set: boom, delete: boom, increment: boom });
  t.after(resetToMemoryStore);
  const gate = await accountLoginGate('x@x.in');
  assert.equal(gate.ok, true);
  await recordAccountFailure('x@x.in', { count: 99 });
  await clearAccountThrottle('x@x.in');
});

/* ---------------- through POST /auth/login ---------------- */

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
  const db = mk();
  await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?,?,?,?)', ['o1', 'Gym', 'gym', ts]);
  return db;
}
async function addUser(db, id, email, pw) {
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
                VALUES (?,?,?,?,?,?,1,?)`, [id, 'o1', email, await hashPassword(pw), 'CLIENT', 'M', ts]);
}
async function startAuthApp(db) {
  const authRoutes = (await import('../src/routes/auth.js')).default;
  const app = express();
  app.set('trust proxy', true); // each attempt below comes from a different IP
  app.set('db', db);
  app.use(express.json());
  app.use('/api/auth', authRoutes(db));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  let ipSeq = 0;
  const login = async (email, password) => {
    ipSeq += 1;
    const res = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': `10.0.${ipSeq >> 8}.${ipSeq & 255}` },
      body: JSON.stringify({ email, password }),
    });
    return { status: res.status, json: await res.json().catch(() => null), retryAfter: res.headers.get('retry-after') };
  };
  const post = async (url, body) => {
    const res = await fetch(`${base}${url}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  return { login, post, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

test('login: 20 failures from 20 IPs slow the account, and the owner still gets in', async (t) => {
  resetToMemoryStore(); resetRateLimits();
  t.after(resetAccountThrottleConfig);
  Object.assign(ACCOUNT_THROTTLE, { baseDelayMs: 300 });
  const db = await memDb();
  await addUser(db, 'u1', 'owner@x.in', 'right-pass-1');
  const api = await startAuthApp(db); t.after(() => api.close());

  for (let i = 1; i <= 20; i++) {
    assert.equal((await api.login('owner@x.in', `guess-${i}-wrong`)).status, 401, `guess ${i}`);
  }
  const slowed = await api.login('owner@x.in', 'right-pass-1');
  assert.equal(slowed.status, 429, 'even the right password waits for the gap -- it is not checked');
  assert.equal(slowed.json.code, 'ACCOUNT_SLOWDOWN');
  assert.match(slowed.json.error, /Try again in 1 second, or reset your password/);
  assert.equal(slowed.retryAfter, '1');

  await sleep(350);
  assert.equal((await api.login('owner@x.in', 'right-pass-1')).status, 200, 'a successful sign-in is not blocked for good');
  assert.equal((await api.login('owner@x.in', 'one-typo')).status, 401, 'and it cleared the count: an ordinary 401, not 429');
  assert.equal((await api.login('owner@x.in', 'right-pass-1')).status, 200);
});

test('login: an email with no account is slowed exactly like a real one (no enumeration)', async (t) => {
  resetToMemoryStore(); resetRateLimits();
  t.after(resetAccountThrottleConfig);
  Object.assign(ACCOUNT_THROTTLE, { threshold: 3 });
  const db = await memDb();
  await addUser(db, 'u1', 'real@x.in', 'right-pass-1');
  const api = await startAuthApp(db); t.after(() => api.close());
  const run = async (email) => { const out = []; for (let i = 0; i < 4; i++) out.push(await api.login(email, 'nope-nope')); return out; };
  const real = await run('real@x.in');
  const ghost = await run('ghost@x.in');
  assert.deepEqual(real.map((r) => r.status), [401, 401, 401, 429]);
  assert.deepEqual(ghost.map((r) => r.status), real.map((r) => r.status));
  assert.deepEqual(ghost[3].json, real[3].json);
});

test('login: a password reset ends the slow-down so the new password works at once', async (t) => {
  resetToMemoryStore(); resetRateLimits();
  t.after(resetAccountThrottleConfig);
  Object.assign(ACCOUNT_THROTTLE, { threshold: 3, baseDelayMs: 60_000 });
  const db = await memDb();
  await addUser(db, 'u1', 'reset@x.in', 'right-pass-1');
  const api = await startAuthApp(db); t.after(() => api.close());
  for (let i = 0; i < 3; i++) await api.login('reset@x.in', 'nope-nope');
  assert.equal((await api.login('reset@x.in', 'right-pass-1')).status, 429);

  const { payload } = await issueAccountToken(db, { userId: 'u1', purpose: 'PASSWORD_RESET' });
  assert.equal((await api.post('/api/auth/reset-password', { token: payload, newPassword: 'fresh-pass-2' })).status, 200);
  assert.equal((await api.login('reset@x.in', 'fresh-pass-2')).status, 200);
});
