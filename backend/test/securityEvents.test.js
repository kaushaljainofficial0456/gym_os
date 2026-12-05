// ============================================================
// Security events (2026-12 security hardening): sign-ins, failures,
// slow-downs and password changes leave a record -- and the record holds
// no email address, password, token or full IP address.
// Runs on the production route table (buildApp) with the mock email
// provider; nothing leaves the machine.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

process.env.EMAIL_PROVIDER = 'mock';
delete process.env.RESEND_API_KEY;
const { buildApp } = await import('../src/index.js');
const { resetRateLimits } = await import('../src/rateLimit.js');
const { hashPassword } = await import('../src/auth.js');
const { ACCOUNT_THROTTLE, resetAccountThrottleConfig } = await import('../src/loginThrottle.js');
const { issueAccountToken } = await import('../src/services/accountTokens.js');
const { networkPrefix, clientKind, securitySummary, SECURITY_EVENT } = await import('../src/services/securityEvents.js');
const { getSystemHealth } = await import('../src/services/platform/systemHealth.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');
const T0 = '2026-01-01T00:00:00Z';
const EMAIL = 'owner@ironforge.in';
const PASSWORD = 'Correct-Horse-42';

async function memDb() {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec(schema);
  // users columns that exist only as init-db.js migrations
  const initDb = fs.readFileSync(path.resolve(__dirname, '..', 'scripts', 'init-db.js'), 'utf8');
  for (const m of initDb.matchAll(/\['users',\s*'([a-z_]+)',\s*`([^`]+)`\]/g)) {
    try { raw.exec(`ALTER TABLE users ADD COLUMN ${m[2]}`); } catch { /* already in schema.sql */ }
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

async function boot(t) {
  resetRateLimits();
  resetAccountThrottleConfig();
  const db = await memDb();
  await db.run(`INSERT INTO organizations (id, name, slug, type, created_at) VALUES ('o1', 'Iron Forge', 'ironforge', 'gym', ?)`, [T0]);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES ('u1', 'o1', ?, ?, 'GYM_OWNER', 'Owner', 1, ?)`,
    [EMAIL, await hashPassword(PASSWORD), T0]);
  const app = await buildApp({ db });
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => { resetAccountThrottleConfig(); server.closeAllConnections(); server.close(r); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = async (p, body, cookie) => {
    const r = await fetch(`${base}/api${p}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': 'Mozilla/5.0 (Linux; Android 14; wv) Barbell', ...(cookie ? { Cookie: cookie } : {}) },
      body: JSON.stringify(body),
    });
    return { status: r.status, json: await r.json().catch(() => null), cookie: (r.headers.get('set-cookie') || '').split(';')[0] };
  };
  const events = async (type) => {
    await new Promise((r) => setTimeout(r, 30));   // the writes are not awaited by the routes
    const rows = await db.q('SELECT user_id, org_id, data_json FROM events WHERE type = ? ORDER BY created_at', [type]);
    return rows.map((r) => ({ ...r, data: JSON.parse(r.data_json) }));
  };
  return { db, post, events };
}

test('network prefix and client kind keep the minimum', () => {
  assert.equal(networkPrefix('203.0.113.77'), '203.0.113.0/24');
  assert.equal(networkPrefix('::ffff:203.0.113.77'), '203.0.113.0/24');
  assert.equal(networkPrefix('2001:db8:1:2:3:4:5:6'), '2001:db8:1::/48');
  assert.equal(networkPrefix('2001:db8::9'), '2001:db8:0::/48');
  assert.equal(networkPrefix('::1'), '0:0:0::/48');
  assert.equal(networkPrefix(undefined), 'unknown');
  assert.equal(clientKind('Mozilla/5.0 (Linux; Android 14; wv)'), 'android');
  assert.equal(clientKind('Mozilla/5.0 (iPhone; CPU iPhone OS 17_0)'), 'ios');
  assert.equal(clientKind('Mozilla/5.0 (Windows NT 10.0)'), 'web');
  assert.equal(clientKind('curl/8.0'), 'other');
  assert.equal(clientKind(''), 'none');
});

test('sign-in failures are recorded for real and unknown accounts alike; a success is recorded too', async (t) => {
  const { post, events } = await boot(t);
  assert.equal((await post('/auth/login', { email: EMAIL, password: 'wrong-guess-1' })).status, 401);
  assert.equal((await post('/auth/login', { email: 'nobody@nowhere.in', password: 'wrong-guess-2' })).status, 401);
  assert.equal((await post('/auth/login', { email: EMAIL, password: PASSWORD })).status, 200);

  const failed = await events(SECURITY_EVENT.LOGIN_FAILED);
  assert.equal(failed.length, 2);
  assert.deepEqual(failed.map((f) => [f.user_id, f.data.reason]), [['u1', 'wrong_password'], [null, 'unknown_account']]);
  assert.equal(failed[0].data.net, '127.0.0.0/24');
  assert.equal(failed[0].data.client, 'android');
  const ok = await events(SECURITY_EVENT.LOGIN_SUCCEEDED);
  assert.deepEqual(ok.map((e) => [e.user_id, e.org_id, e.data.method]), [['u1', 'o1', 'password']]);

  for (const e of [...failed, ...ok]) {
    for (const secret of [EMAIL, 'nobody@nowhere.in', PASSWORD, 'wrong-guess', '127.0.0.1', 'Barbell']) {
      assert.ok(!e.data_json.includes(secret), `event data must not hold ${secret}`);
    }
  }
});

test('a disabled account is recorded as a refused sign-in', async (t) => {
  const { db, post, events } = await boot(t);
  await db.run("UPDATE users SET active = 0 WHERE id = 'u1'");
  assert.equal((await post('/auth/login', { email: EMAIL, password: PASSWORD })).status, 403);
  assert.deepEqual((await events(SECURITY_EVENT.LOGIN_FAILED)).map((e) => e.data.reason), ['account_disabled']);
  assert.equal((await events(SECURITY_EVENT.LOGIN_SUCCEEDED)).length, 0);
});

test('the failure that starts an account slow-down is recorded once', async (t) => {
  const { post, events } = await boot(t);
  ACCOUNT_THROTTLE.threshold = 3;
  const statuses = [];
  // Three wrong passwords stay under the email+IP limit (5 a minute), so
  // the 429s that follow are the per-ACCOUNT slow-down.
  const bodies = [];
  for (let i = 0; i < 5; i += 1) {
    const r = await post('/auth/login', { email: EMAIL, password: `wrong-${i}` });
    statuses.push(r.status);
    bodies.push(r.json);
  }
  assert.deepEqual(statuses, [401, 401, 401, 429, 429]);
  assert.equal(bodies[3].code, 'ACCOUNT_SLOWDOWN');
  const slowed = await events(SECURITY_EVENT.ACCOUNT_SLOWED);
  assert.equal(slowed.length, 1);
  assert.equal(slowed[0].user_id, 'u1');
});

test('password change: a wrong current password and a change are both recorded', async (t) => {
  const { post, events } = await boot(t);
  const login = await post('/auth/login', { email: EMAIL, password: PASSWORD });
  assert.equal((await post('/auth/change-password', { current_password: 'not-it', new_password: 'Brand-New-Pass-77' }, login.cookie)).status, 403);
  assert.equal((await post('/auth/change-password', { current_password: PASSWORD, new_password: 'Brand-New-Pass-77' }, login.cookie)).status, 200);
  assert.deepEqual((await events(SECURITY_EVENT.PASSWORD_CHANGE_REFUSED)).map((e) => e.user_id), ['u1']);
  const changed = await events(SECURITY_EVENT.PASSWORD_CHANGED);
  assert.deepEqual(changed.map((e) => e.user_id), ['u1']);
  assert.ok(!changed[0].data_json.includes('Brand-New-Pass-77'));
});

test('password reset: requested (real accounts only) and completed', async (t) => {
  const { db, post, events } = await boot(t);
  assert.equal((await post('/auth/forgot-password', { email: EMAIL })).status, 200);
  assert.equal((await post('/auth/forgot-password', { email: 'nobody@nowhere.in' })).status, 200);
  assert.deepEqual((await events(SECURITY_EVENT.PASSWORD_RESET_REQUESTED)).map((e) => e.user_id), ['u1']);

  const { payload } = await issueAccountToken(db, { userId: 'u1', purpose: 'PASSWORD_RESET' });
  assert.equal((await post('/auth/reset-password', { token: payload, newPassword: 'Reset-Pass-2026!' })).status, 200);
  const reset = await events(SECURITY_EVENT.PASSWORD_RESET);
  assert.deepEqual(reset.map((e) => [e.user_id, e.org_id]), [['u1', 'o1']]);
  assert.ok(!reset[0].data_json.includes(payload.slice(0, 12)), 'no token in the record');
});

test('System Health counts the last 24 hours, with no ids or emails', async (t) => {
  const { db, post } = await boot(t);
  await post('/auth/login', { email: EMAIL, password: 'wrong-a' });
  await post('/auth/login', { email: 'ghost@nowhere.in', password: 'wrong-b' });
  await post('/auth/login', { email: EMAIL, password: PASSWORD });
  await new Promise((r) => setTimeout(r, 30));
  // An old failure, outside the window.
  await db.run(`INSERT INTO events (id, user_id, type, data_json, created_at) VALUES ('evt_old', 'u1', ?, '{}', ?)`,
    [SECURITY_EVENT.LOGIN_FAILED, new Date(Date.now() - 2 * 86_400_000).toISOString()]);

  const s = await securitySummary(db);
  assert.equal(s.available, true);
  assert.equal(s.failedSignIns, 2);
  assert.equal(s.accountsWithFailures, 1);
  assert.equal(s.failuresForUnknownEmails, 1);
  assert.equal(s.counts[SECURITY_EVENT.LOGIN_SUCCEEDED], 1);
  assert.deepEqual(s.topFailingNetworks, [{ network: '127.0.0.0/24', failed: 2 }]);
  const text = JSON.stringify(s);
  assert.ok(!text.includes('u1') && !text.includes(EMAIL) && !text.includes('ghost@'));

  const health = await getSystemHealth(db);
  assert.equal(health.security.failedSignIns, 2);
});
