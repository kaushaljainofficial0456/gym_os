// ============================================================
// Shared rate-limit store: production readiness (2026-12 production review)
//
//  * Configuration: Upstash's own variable names, or the KV_REST_API_* names
//    Vercel's Upstash integration injects; never the read-only token, never
//    a redis:// URL, never one name from each pair. Problems name variables,
//    never values.
//  * A command that fails inside an HTTP-200 pipeline reply (a read-only
//    token's NOPERM) is an error, not a silent no-op.
//  * Every fail-open path counts the error, and system health turns a live
//    probe and those counts into one warning.
//  * Nothing personal (email address, IP) is written to the store.
// No network: every Upstash reply below comes from a fake fetch.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { hashPassword } from '../src/auth.js';
import {
  rateLimit, setRateLimitStore, resetToMemoryStore, classifyStoreError,
  rateLimitStoreErrors, resetRateLimitStoreErrors,
} from '../src/rateLimit.js';
import { UpstashRedisStore, upstashEnvConfig, upstashStoreFromEnv } from '../src/upstashRateLimitStore.js';
import { accountLoginGate, recordAccountFailure, clearAccountThrottle } from '../src/loginThrottle.js';
import {
  rateLimitHealth, probeRateLimitStore, RATE_LIMIT_MEMORY_WARNING, RATE_LIMIT_PROBE_FAILED_WARNING,
  RATE_LIMIT_ERRORS_WARNING, RATE_LIMIT_SLOW_WARNING,
} from '../src/services/platform/systemHealth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');
const ts = '2026-01-01T00:00:00Z';
const SECRET = 'tok-SECRET-value-123';

/* ---------------- configuration ---------------- */

test('env: Upstash names first, then the KV_REST_API_* names Vercel injects', () => {
  assert.deepEqual(upstashEnvConfig({}), { url: null, token: null, source: null, problem: null });

  const kv = upstashEnvConfig({ KV_REST_API_URL: 'https://kv.upstash.io', KV_REST_API_TOKEN: SECRET });
  assert.equal(kv.source, 'KV_REST_API_URL/KV_REST_API_TOKEN');
  const store = upstashStoreFromEnv({ KV_REST_API_URL: 'https://kv.upstash.io', KV_REST_API_TOKEN: SECRET });
  assert.ok(store instanceof UpstashRedisStore, 'the Vercel integration names now connect the store');
  assert.equal(store.url, 'https://kv.upstash.io');

  const both = upstashEnvConfig({
    UPSTASH_REDIS_REST_URL: 'https://own.upstash.io', UPSTASH_REDIS_REST_TOKEN: 'a',
    KV_REST_API_URL: 'https://kv.upstash.io', KV_REST_API_TOKEN: 'b',
  });
  assert.equal(both.source, 'UPSTASH_REDIS_REST_URL/UPSTASH_REDIS_REST_TOKEN');
  assert.equal(both.url, 'https://own.upstash.io');
});

test('env: unusable configurations are ignored and explained by variable name only', () => {
  const cases = [
    [{ KV_REST_API_URL: 'https://kv.upstash.io', KV_REST_API_READ_ONLY_TOKEN: SECRET }, /read-write KV_REST_API_TOKEN/],
    [{ UPSTASH_REDIS_REST_URL: 'rediss://default:pw@x.upstash.io:6379', UPSTASH_REDIS_REST_TOKEN: SECRET }, /https:\/\/ REST URL/],
    [{ UPSTASH_REDIS_REST_URL: 'https://x.upstash.io' }, /UPSTASH_REDIS_REST_URL is set without UPSTASH_REDIS_REST_TOKEN/],
    [{ KV_REST_API_TOKEN: SECRET }, /KV_REST_API_TOKEN is set without KV_REST_API_URL/],
    // one name from each pair is not a pair
    [{ UPSTASH_REDIS_REST_URL: 'https://x.upstash.io', KV_REST_API_TOKEN: SECRET }, /without/],
  ];
  for (const [env, why] of cases) {
    const c = upstashEnvConfig(env);
    assert.equal(c.url, null, JSON.stringify(Object.keys(env)));
    assert.equal(upstashStoreFromEnv(env), null);
    assert.match(c.problem, why);
    assert.ok(!c.problem.includes(SECRET) && !c.problem.includes('pw@') && !c.problem.includes('x.upstash.io'),
      'a problem names variables, never their values');
  }
});

/* ---------------- adapter: command errors inside a 200 reply ---------------- */

function fakeFetch(reply) {
  const real = globalThis.fetch;
  globalThis.fetch = async (url, opts) => {
    if (!String(url).startsWith('https://fake-upstash.test/')) return real(url, opts);
    const results = reply(JSON.parse(opts.body));
    return { ok: true, status: 200, json: async () => results, text: async () => JSON.stringify(results) };
  };
  return () => { globalThis.fetch = real; };
}
const NOPERM = { error: 'NOPERM this user has no permissions to run the command' };

test('adapter: a failed command in an HTTP-200 pipeline reply throws (read-only token)', async (t) => {
  t.after(fakeFetch((cmds) => cmds.map(([c]) => (c === 'GET' ? { result: null } : NOPERM))));
  const s = new UpstashRedisStore({ url: 'https://fake-upstash.test', token: SECRET });
  await assert.rejects(s.set('k', { a: 1 }, 1000), /Upstash command error NOPERM/, 'set used to succeed silently');
  await assert.rejects(s.delete('k'), /Upstash command error NOPERM/);
  await assert.rejects(s.increment('k', 1000), /Upstash command error NOPERM/);
  assert.equal(await s.get('k'), null, 'a read that works still works');
});

test('adapter: a PEXPIRE failure alone does not fail the count', async (t) => {
  t.after(fakeFetch((cmds) => cmds.map(([c]) => (c === 'INCR' ? { result: 3 } : { error: 'ERR syntax error' }))));
  const s = new UpstashRedisStore({ url: 'https://fake-upstash.test', token: SECRET });
  assert.equal((await s.increment('k', 1000)).count, 3);
});

test('classifyStoreError gives a short class, never the message', () => {
  const timeout = new Error('The operation was aborted due to timeout'); timeout.name = 'TimeoutError';
  assert.equal(classifyStoreError(timeout), 'timeout');
  assert.equal(classifyStoreError(new Error('Upstash pipeline 401: {"error":"Unauthorized"}')), 'http_401');
  assert.equal(classifyStoreError(new Error('Upstash command error NOPERM')), 'command_NOPERM');
  assert.equal(classifyStoreError(new Error('Upstash INCR returned a non-numeric result: []')), 'unexpected_response');
  assert.equal(classifyStoreError(new TypeError('fetch failed')), 'network');
  assert.equal(classifyStoreError(new Error(`something with ${SECRET}`)), 'error');
});

/* ---------------- fail-open paths are counted ---------------- */

const brokenStore = () => {
  const fail = async () => { throw new Error('Upstash pipeline 401: Unauthorized'); };
  return { get: fail, set: fail, delete: fail, increment: fail };
};

test('a failing store still fails open, and every fail-open path is counted', async (t) => {
  t.after(resetToMemoryStore);
  t.after(resetRateLimitStoreErrors);
  resetRateLimitStoreErrors();
  setRateLimitStore(brokenStore());

  const mw = rateLimit({ windowMs: 60_000, max: 1 });
  await new Promise((resolve, reject) => {
    const res = { set() { return res; }, status() { reject(new Error('must not answer 429')); return res; }, json() {} };
    mw({ ip: '10.0.0.1' }, res, resolve);
  });
  assert.equal(rateLimitStoreErrors().count, 1, 'the generic limiter counted its error');

  const gate = await accountLoginGate('someone@x.in');
  assert.equal(gate.ok, true, 'sign-in is never blocked by a store outage');
  await recordAccountFailure('someone@x.in', { count: 25 });
  await clearAccountThrottle('someone@x.in');
  const e = rateLimitStoreErrors();
  assert.ok(e.count >= 4, `every path counted (${e.count})`);
  assert.equal(e.lastReason, 'http_401');
  assert.ok(e.lastAt > 0);
});

/* ---------------- system health ---------------- */

test('health: one warning for the most serious problem; never a URL or token', () => {
  const now = Date.now();
  const okEnv = { url: 'https://x.upstash.io', token: SECRET, source: 'KV_REST_API_URL/KV_REST_API_TOKEN', problem: null };
  const noErrors = { count: 0, lastAt: null, lastReason: null };

  const fine = rateLimitHealth({ store: 'upstash', env: 'production', envConfig: okEnv, errors: noErrors, probe: { ok: true, latencyMs: 4, reason: null }, now });
  assert.equal(fine.warning, null);
  assert.equal(fine.shared, true);
  assert.equal(fine.configuredBy, 'KV_REST_API_URL/KV_REST_API_TOKEN');
  assert.ok(!JSON.stringify(fine).includes(SECRET) && !JSON.stringify(fine).includes('x.upstash.io'));

  assert.equal(rateLimitHealth({ store: 'upstash', env: 'production', envConfig: okEnv, errors: noErrors, probe: { ok: false, latencyMs: null, reason: 'command_NOPERM' }, now }).warning,
    RATE_LIMIT_PROBE_FAILED_WARNING, 'a store that does not answer is the worst case: every limit is open');
  assert.equal(rateLimitHealth({ store: 'upstash', env: 'production', envConfig: okEnv, errors: { count: 2, lastAt: now - 60_000, lastReason: 'timeout' }, probe: { ok: true, latencyMs: 4 }, now }).warning,
    RATE_LIMIT_ERRORS_WARNING);
  assert.equal(rateLimitHealth({ store: 'upstash', env: 'production', envConfig: okEnv, errors: { count: 2, lastAt: now - 60 * 60_000, lastReason: 'timeout' }, probe: { ok: true, latencyMs: 4 }, now }).warning,
    null, 'errors an hour old are history, not a current problem');
  assert.equal(rateLimitHealth({ store: 'upstash', env: 'production', envConfig: okEnv, errors: noErrors, probe: { ok: true, latencyMs: 180 }, now }).warning,
    RATE_LIMIT_SLOW_WARNING, 'a store in another region adds its latency to every limited request');

  const ignored = rateLimitHealth({ store: 'memory', env: 'production', envConfig: { url: null, token: null, source: null, problem: 'only KV_REST_API_READ_ONLY_TOKEN is set; rate limits need the read-write KV_REST_API_TOKEN' }, errors: noErrors, now });
  assert.ok(ignored.warning.startsWith(RATE_LIMIT_MEMORY_WARNING));
  assert.match(ignored.warning, /KV_REST_API_READ_ONLY_TOKEN/);
  assert.equal(ignored.configuredBy, null);
  assert.equal(rateLimitHealth({ store: 'memory', env: 'development', envConfig: { problem: null }, errors: noErrors, now }).warning, null);
});

test('health probe: live check only for Upstash, timed, with a short failure reason', async () => {
  assert.equal(await probeRateLimitStore({ increment: async () => ({ count: 1 }) }, 'memory'), null);
  const keys = [];
  const ok = await probeRateLimitStore({ increment: async (k) => { keys.push(k); return { count: keys.length }; } }, 'upstash');
  assert.equal(ok.ok, true);
  assert.equal(typeof ok.latencyMs, 'number');
  assert.deepEqual(keys, ['rl:health-probe', 'rl:health-probe']);
  const bad = await probeRateLimitStore(brokenStore(), 'upstash');
  assert.deepEqual(bad, { ok: false, latencyMs: null, reason: 'http_401' });
});

/* ---------------- nothing personal in the store ---------------- */

test('sign-in writes no email address or IP into the store', async (t) => {
  const written = new Map();
  const recording = {
    async get(k) { return written.get(k)?.v ?? null; },
    async set(k, v) { written.set(k, { v }); },
    async delete(k) { written.delete(k); },
    async increment(k) { const n = (written.get(k)?.v?.count || 0) + 1; written.set(k, { v: { count: n, expiresAt: Date.now() + 60_000 } }); return { count: n, resetAt: Date.now() }; },
  };
  setRateLimitStore(recording);
  t.after(resetToMemoryStore);

  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec(schema);
  const mk = () => ({
    driver: 'sqlite',
    async q(s, p = []) { const st = raw.prepare(s); return p.length ? st.all(...p) : st.all(); },
    async q1(s, p = []) { return (await mk().q(s, p))[0] || null; },
    async run(s, p = []) { const st = raw.prepare(s); const r = p.length ? st.run(...p) : st.run(); return { changes: Number(r.changes) }; },
    async tx(fn) { return fn(mk()); },
  });
  const db = mk();
  await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?,?,?,?)', ['o1', 'Gym', 'gym', ts]);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?,?,?,?,?,?,1,?)`,
    ['u1', 'o1', 'private.person@example.in', await hashPassword('right-pass-123'), 'CLIENT', 'P', ts]);

  const authRoutes = (await import('../src/routes/auth.js')).default;
  const app = express();
  app.set('trust proxy', true);
  app.set('db', db);
  app.use(express.json());
  app.use('/api/auth', authRoutes(db));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const login = (password) => fetch(`${base}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '203.0.113.77' },
    body: JSON.stringify({ email: 'private.person@example.in', password }),
  });

  assert.equal((await login('wrong-pass-1')).status, 401);
  assert.equal((await login('wrong-pass-2')).status, 401);
  assert.ok(written.size > 0, 'the guards did write to the store');
  for (const [k, { v }] of written) {
    const text = `${k} ${JSON.stringify(v)}`;
    assert.ok(!/private\.person|example\.in/.test(text), `no email address in ${k}`);
    assert.ok(!text.includes('203.0.113.77'), `no IP address in ${k}`);
  }
  assert.equal((await login('right-pass-123')).status, 200, 'the guards still work with hashed keys');
});
