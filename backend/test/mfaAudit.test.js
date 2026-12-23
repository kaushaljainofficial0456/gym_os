// ============================================================
// Two-step sign-in (A-12): the independent security audit of 2026-12-06.
//
// Negative tests, each written to find a way AROUND the second step: a
// session minted before the code, a token that looks fresher than it is, a
// challenge that outlives a password reset, a guess that never stops, two
// requests racing with one code, an administrator who removes someone
// else's second factor without proving their own. Every one of these
// failed (or had no test) before the audit's fixes.
//
// On the production route table (buildApp) with an in-memory database;
// Google is mocked and email goes to the mock provider: nothing leaves the
// machine.
// ============================================================
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';

process.env.GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || 'test-google-client-id-for-ci';
delete process.env.MFA_REQUIRED_ROLES;
const { OAuth2Client } = await import('google-auth-library');
const { buildApp } = await import('../src/index.js');
const { config } = await import('../src/config.js');
const { resetRateLimits } = await import('../src/rateLimit.js');
const { hashPassword, invalidateUserActive, tokenPredatesPasswordChange, signToken } = await import('../src/auth.js');
const { totpNow } = await import('../src/services/mfa/totp.js');
const { signChallenge, checkSecondFactor, sessionIsFresh, _internals, LOCK_AFTER_FAILURES } = await import('../src/services/mfa/mfa.js');
const { SECURITY_EVENT } = await import('../src/services/securityEvents.js');
const { _mockOutbox, _resetMockEmailStateForTests } = await import('../src/services/notifications/emailProvider.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');
const T0 = '2026-01-01T00:00:00Z';
const OWNER = { email: 'owner@ironforge.in', password: 'Correct-Horse-42' };
const ADMIN = { email: 'founder@barbell.in', password: 'Platform-Owner-77' };
const ADMIN2 = { email: 'cofounder@barbell.in', password: 'Platform-Second-88' };
const MEMBER = { email: 'member@ironforge.in', password: 'Member-Pass-2026' };
const TRAINER = { email: 'trainer@ironforge.in', password: 'Trainer-Pass-2026' };
const NEXT = () => Date.now() + 30_000;
const IDS = ['u_own', 'u_adm', 'u_adm2', 'u_mem', 'u_trn'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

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

async function boot(t) {
  resetRateLimits();
  _resetMockEmailStateForTests();
  for (const u of IDS) invalidateUserActive(u);
  const db = await memDb();
  await db.run(`INSERT INTO organizations (id, name, slug, type, created_at) VALUES ('o1', 'Iron Forge', 'ironforge', 'gym', ?)`, [T0]);
  await db.run(`INSERT INTO organizations (id, name, slug, type, created_at) VALUES ('o2', 'Second Gym', 'secondgym', 'gym', ?)`, [T0]);
  for (const [uid, who, role, org] of [
    ['u_own', OWNER, 'GYM_OWNER', 'o1'], ['u_adm', ADMIN, 'SUPER_ADMIN', null], ['u_adm2', ADMIN2, 'SUPER_ADMIN', null],
    ['u_mem', MEMBER, 'CLIENT', 'o1'], ['u_trn', TRAINER, 'TRAINER', 'o1'],
  ]) {
    await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?)`,
      [uid, org, who.email, await hashPassword(who.password), role, uid, T0]);
  }
  const app = await buildApp({ db });
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => { mock.restoreAll(); delete process.env.MFA_REQUIRED_ROLES; server.closeAllConnections(); server.close(r); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body, auth) => {
    const headers = { 'Content-Type': 'application/json' };
    if (auth?.startsWith?.('sk_token=')) headers.Cookie = auth;
    else if (auth) headers.Authorization = `Bearer ${auth}`;
    const r = await fetch(`${base}/api${p}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const setCookie = r.headers.get('set-cookie') || '';
    return { status: r.status, json: await r.json().catch(() => null), cookie: setCookie.split(';')[0], headers: r.headers };
  };
  const login = (who, password = who.password) => call('POST', '/auth/login', { email: who.email, password });
  const events = async (type) => {
    await sleep(30);
    return db.q('SELECT user_id, data_json FROM events WHERE type = ?', [type]);
  };
  return { db, app, call, login, events };
}

/** Turns two-step on for `who` from a fresh password sign-in. */
async function enrol(api, who = OWNER) {
  const s = await api.login(who);
  assert.equal(s.status, 200, JSON.stringify(s.json));
  const setup = await api.call('POST', '/auth/mfa/setup', {}, s.cookie);
  assert.equal(setup.status, 200, JSON.stringify(setup.json));
  const en = await api.call('POST', '/auth/mfa/enable', { code: totpNow(setup.json.secret) }, s.cookie);
  assert.equal(en.status, 200, JSON.stringify(en.json));
  return { secret: setup.json.secret, recoveryCodes: en.json.recoveryCodes, session: en.cookie };
}

/** A 6-digit code that is wrong at `at` (not any code in the +/-1 window). */
function wrongCode(secret, at = Date.now()) {
  const valid = new Set([-60_000, -30_000, 0, 30_000, 60_000].map((d) => totpNow(secret, at + d)));
  for (let i = 0; ; i += 1) {
    const c = String((i * 7919) % 1_000_000).padStart(6, '0');
    if (!valid.has(c)) return c;
  }
}

const decode = (token) => jwt.decode(token);
const tokenOf = (cookie) => cookie.replace(/^sk_token=/, '');

async function resetPasswordByEmail(api, who, newPassword) {
  resetRateLimits();
  assert.equal((await api.call('POST', '/auth/forgot-password', { email: who.email })).status, 200);
  const mail = _mockOutbox().filter((m) => m.to === who.email && /Reset your Barbell password/.test(m.subject)).pop();
  assert.ok(mail, 'a reset email was sent');
  const token = decodeURIComponent(mail.text.match(/token=([^\s"&]+)/)[1]);
  const r = await api.call('POST', '/auth/reset-password', { token, newPassword });
  assert.equal(r.status, 200, JSON.stringify(r.json));
}

// ======================================================================
// 1. No path issues a session before the second step
// ======================================================================

test('every session-issuing call site is known: a new one must be reviewed against A-12', () => {
  /* A static guard. Each line below was audited on 2026-12-06 (see
     BARBELL_SECURITY_AUDIT.md, "A-12 independent audit"): sign-ins of
     existing accounts go through finishSignIn; the rest re-sign an
     ALREADY authenticated session (auth_time carried) or create a brand
     new CLIENT/TRAINER account, which cannot have two-step on. If this
     fails, a place that mints a session was added or removed: check it
     cannot skip the second step, then update the map. */
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"`])\/\/.*$/gm, '$1');
  const found = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith('.js')) {
        const src = strip(fs.readFileSync(p, 'utf8'));
        const rel = path.relative(path.resolve(__dirname, '..'), p).split(path.sep).join('/');
        for (const m of src.matchAll(/(?<!function\s)\b(signToken|signServerSession|signDemoToken|setAuthCookie|reissueToken|finishSignIn|jwt\.sign)\(/g)) {
          found[rel] ??= {};
          found[rel][m[1]] = (found[rel][m[1]] || 0) + 1;
        }
      }
    }
  };
  walk(path.resolve(__dirname, '..', 'src'));
  assert.deepEqual(found, {
    // signToken / signDemoToken / signServerSession themselves, and reissueToken's re-sign
    'src/auth.js': { signToken: 1, 'jwt.sign': 3 },
    // Jarvis's morning briefing (2026-12-23 review): not a session. Its own
    // key, taken only from an in-process request, reads only (tests below).
    'src/services/jarvis/briefing.js': { signServerSession: 1 },
    // finishSignIn: login, /google, /google/enterprise (existing + new owner),
    // /google/signin, /setup-org. signToken: /register (x2: independent and
    // gym invite, both CLIENT), /register-trainer (TRAINER), the
    // /independent re-sign (CLIENT, auth_time carried), /switch-gym (role
    // checked against MFA_REQUIRED_ROLES). reissueToken: /change-password.
    'src/routes/auth.js': { finishSignIn: 6, signToken: 5, setAuthCookie: 6, reissueToken: 1 },
    // Member invite claim (2026-12-19 review): /claim creates a brand-new
    // CLIENT account; /link re-signs an already signed-in CLIENT (role
    // checked, auth_time carried). Neither role can have two-step on.
    'src/routes/memberClaim.js': { signToken: 2, setAuthCookie: 2 },
    // Synthetic demo personas: no real account, requireAuth exempts them.
    'src/routes/demo.js': { signDemoToken: 2, setAuthCookie: 2 },
    // Re-signs of an existing session on joining a gym (auth_time carried).
    'src/routes/enrollment.js': { signToken: 3, setAuthCookie: 3 },
    // issueSession (after the code) and enable's re-sign.
    'src/routes/mfa.js': { signToken: 1, setAuthCookie: 2, reissueToken: 1 },
    // The challenge token, under its own derived key.
    'src/services/mfa/mfa.js': { 'jwt.sign': 1 },
  });
});

test('the briefing credential is not a session: over HTTP it signs nobody in, and in process it only reads', async (t) => {
  const { signServerSession, SERVER_SESSION } = await import('../src/auth.js');
  const { inject, makeTokenCaller } = await import('../src/services/jarvis/inject.js');
  const api = await boot(t);
  const credential = signServerSession({ id: 'u_own', org_id: 'o1', role: 'GYM_OWNER', name: 'u_own', email: OWNER.email });

  // stolen, it opens nothing: header or cookie, reading or writing
  assert.equal((await api.call('GET', '/auth/me', null, credential)).status, 401);
  assert.equal((await api.call('GET', '/auth/me', null, `sk_token=${credential}`)).status, 401);
  assert.equal((await api.call('POST', '/auth/mfa/setup', {}, credential)).status, 401);
  assert.equal(sessionIsFresh(decode(credential)), false, 'and it never counts as a fresh sign-in');

  // in process: reads as the owner, and is refused any change by the server itself
  const read = makeTokenCaller(api.app, credential, { readOnly: true, serverSession: true });
  assert.equal((await read('GET', '/auth/me')).status, 200);
  await assert.rejects(read('POST', '/auth/change-password', { body: {} }), /only reads/);
  const write = await inject(api.app, { method: 'POST', url: '/api/auth/change-password', headers: { authorization: `Bearer ${credential}` }, body: {}, serverSession: true });
  assert.equal(write.status, 403);
  // an ordinary in-process request does not accept it either, and a real session is not taken as one
  assert.equal((await inject(api.app, { url: '/api/auth/me', headers: { authorization: `Bearer ${credential}` } })).status, 401);
  assert.equal((await inject(api.app, { url: '/api/auth/me', headers: { authorization: `Bearer ${tokenOf((await api.login(OWNER)).cookie)}` }, serverSession: true })).status, 401);
  assert.equal(typeof SERVER_SESSION, 'symbol');

  // two-step required and not on: the briefing stops too
  process.env.MFA_REQUIRED_ROLES = 'GYM_OWNER';
  assert.equal((await read('GET', '/auth/me')).status, 401);
});

test('once a role is required, an existing session of it without two-step stops working (requireAuth)', async (t) => {
  /* Before the audit, MFA_REQUIRED_ROLES was checked only at sign-in: a
     7-day owner session issued the day before it was set kept working for
     a week without a second factor. */
  const api = await boot(t);
  const owner = await api.login(OWNER);
  const member = await api.login(MEMBER);
  assert.equal((await api.call('GET', '/auth/me', null, owner.cookie)).status, 200);

  process.env.MFA_REQUIRED_ROLES = 'GYM_OWNER';
  const refused = await api.call('GET', '/auth/me', null, owner.cookie);
  assert.equal(refused.status, 401);
  assert.equal(refused.json.error, 'mfa_enrolment_required');
  assert.match(refused.headers.get('set-cookie') || '', /sk_token=;/, 'the cookie is cleared');
  assert.equal((await api.call('GET', '/auth/me', null, tokenOf(owner.cookie))).status, 401, 'as a Bearer token too');
  assert.equal((await api.call('GET', '/auth/me', null, member.cookie)).status, 200, 'members are unaffected');

  // Signing in again leads to setting it up, and only then to a session.
  const r = await api.login(OWNER);
  assert.equal(r.json.mfaEnrollmentRequired, true);
  assert.equal(r.cookie, '');
  const setup = await api.call('POST', '/auth/mfa/setup', { mfaToken: r.json.mfaToken });
  const en = await api.call('POST', '/auth/mfa/enable', { mfaToken: r.json.mfaToken, code: totpNow(setup.json.secret) });
  assert.equal(en.status, 200);
  invalidateUserActive('u_own');
  assert.equal((await api.call('GET', '/auth/me', null, en.cookie)).status, 200, 'an enrolled owner works');
});

test('fail closed: in production without MFA_SECRET_KEY, a required or enrolled account gets no session at all', async (t) => {
  /* Before the audit, a required account was let in on its password alone
     whenever the key was missing. */
  const api = await boot(t);
  const { secret } = await enrol(api, ADMIN);   // enrolled while the key worked
  const savedEnv = config.nodeEnv;
  const savedKey = process.env.MFA_SECRET_KEY;
  try {
    config.nodeEnv = 'production';
    delete process.env.MFA_SECRET_KEY;
    process.env.MFA_REQUIRED_ROLES = 'GYM_OWNER';
    for (const who of [OWNER, ADMIN]) {
      resetRateLimits();
      const r = await api.login(who);
      assert.equal(r.status, 503, who.email);
      assert.equal(r.json.code, 'mfa_unavailable');
      assert.equal(r.json.token, undefined);
      assert.equal(r.json.mfaToken, undefined, 'not even a challenge');
      assert.equal(r.cookie, '');
    }
    assert.ok((await api.login(MEMBER)).json.token, 'accounts outside the policy sign in as before');
  } finally {
    config.nodeEnv = savedEnv;
    if (savedKey === undefined) delete process.env.MFA_SECRET_KEY; else process.env.MFA_SECRET_KEY = savedKey;
  }
  // With the key back, the administrator signs in with a code as before.
  resetRateLimits();
  const c = await api.login(ADMIN);
  assert.equal((await api.call('POST', '/auth/mfa/verify', { mfaToken: c.json.mfaToken, code: totpNow(secret, NEXT()) })).status, 200);
});

test('a new owner (setup-org, Google) in a required role sets two-step up before any session', async (t) => {
  /* Before the audit, /setup-org and new-account /google/enterprise signed
     a GYM_OWNER token directly, skipping finishSignIn. */
  const api = await boot(t);
  process.env.MFA_REQUIRED_ROLES = 'GYM_OWNER';
  const org = await api.call('POST', '/auth/setup-org', { orgName: 'New Gym', ownerName: 'New Owner', email: 'new@gym.in', password: 'Strong-Owner-Pass-1' });
  assert.equal(org.status, 200, JSON.stringify(org.json));
  assert.equal(org.json.mfaEnrollmentRequired, true);
  assert.equal(org.json.token, undefined);
  assert.equal(org.cookie, '');
  const created = await api.db.q1('SELECT id, role FROM users WHERE email = ?', ['new@gym.in']);
  assert.equal(created.role, 'GYM_OWNER', 'the gym and the account exist; only the session waits');
  const setup = await api.call('POST', '/auth/mfa/setup', { mfaToken: org.json.mfaToken });
  const en = await api.call('POST', '/auth/mfa/enable', { mfaToken: org.json.mfaToken, code: totpNow(setup.json.secret) });
  assert.equal(en.status, 200);
  assert.equal(en.json.user.role, 'GYM_OWNER');
  assert.match(en.cookie, /^sk_token=/);

  mock.method(OAuth2Client.prototype, 'verifyIdToken', async () => ({ getPayload: () => ({ email: 'google-owner@gym.in', name: 'G Owner', email_verified: true }) }));
  const g = await api.call('POST', '/auth/google/enterprise', { credential: 'fake-credential-token-000000', orgName: 'Google Gym' });
  assert.equal(g.status, 200, JSON.stringify(g.json));
  assert.equal(g.json.mfaEnrollmentRequired, true);
  assert.equal(g.json.token, undefined);
  assert.equal(g.cookie, '');
});

test('without the requirement, a new owner is signed in exactly as before (201, same shape)', async (t) => {
  const api = await boot(t);
  const org = await api.call('POST', '/auth/setup-org', { orgName: 'New Gym', ownerName: 'New Owner', email: 'new@gym.in', password: 'Strong-Owner-Pass-1' });
  assert.equal(org.status, 201);
  assert.ok(org.json.token);
  assert.deepEqual(Object.keys(org.json.user).sort(), ['email', 'id', 'name', 'orgId', 'orgName', 'orgSlug', 'role']);
  assert.equal(org.json.user.orgName, 'New Gym');
  assert.match(org.cookie, /^sk_token=/);
});

test('switch-gym cannot mint a required role for an account without two-step', async (t) => {
  /* A trainer who is also listed as owner of another gym signs in with a
     password only; switching to that gym must not produce an owner session
     that skipped the requirement. */
  const api = await boot(t);
  await api.db.run(`INSERT INTO gym_memberships (id, user_id, org_id, role, status, joined_at, created_at, updated_at)
    VALUES ('gm_trn_o2', 'u_trn', 'o2', 'GYM_OWNER', 'ACTIVE', ?, ?, ?)`, [T0, T0, T0]);
  const trn = await api.login(TRAINER);
  assert.ok(trn.json.token);

  const allowed = await api.call('POST', '/auth/switch-gym', { orgId: 'o2' }, trn.cookie);
  assert.equal(allowed.status, 200, 'without the requirement nothing changed');
  assert.equal(allowed.json.user.role, 'GYM_OWNER');

  process.env.MFA_REQUIRED_ROLES = 'GYM_OWNER';
  const refused = await api.call('POST', '/auth/switch-gym', { orgId: 'o2' }, trn.cookie);
  assert.equal(refused.status, 403);
  assert.equal(refused.json.code, 'mfa_required');
  assert.equal(refused.json.token, undefined);
  assert.equal(refused.cookie, '');
  assert.equal((await api.call('GET', '/auth/me', null, allowed.cookie)).status, 401, 'and the owner token minted earlier stops working');
});

// ======================================================================
// 2. Freshness: re-signed tokens do not look like a new sign-in
// ======================================================================

test('a re-signed token keeps its auth_time: switch-gym and change-password cannot make a stolen session "fresh"', async (t) => {
  /* Before the audit, sessionIsFresh read `iat`, which every re-sign renews:
     a stolen session could call /switch-gym and then set up two-step
     without the password, binding the thief's phone. */
  const api = await boot(t);
  await api.db.run(`INSERT INTO gym_memberships (id, user_id, org_id, role, status, joined_at, created_at, updated_at)
    VALUES ('gm_own_o1', 'u_own', 'o1', 'GYM_OWNER', 'ACTIVE', ?, ?, ?)`, [T0, T0, T0]);
  const hourAgo = Math.floor(Date.now() / 1000) - 3600;
  const stolen = jwt.sign({ sub: 'u_own', role: 'GYM_OWNER', org: 'o1', name: 'o', email: OWNER.email, auth_time: hourAgo, iat_ms: Date.now() },
    config.jwtSecret, { algorithm: 'HS256', expiresIn: '7d' });

  const switched = await api.call('POST', '/auth/switch-gym', { orgId: 'o1' }, stolen);
  assert.equal(switched.status, 200);
  assert.equal(decode(switched.json.token).auth_time, hourAgo, 'switching gym is not signing in');
  const viaSwitch = await api.call('POST', '/auth/mfa/setup', {}, switched.json.token);
  assert.equal(viaSwitch.status, 403);
  assert.equal(viaSwitch.json.code, 'reauth_required');

  const legacy = jwt.sign({ sub: 'u_own', role: 'GYM_OWNER', org: 'o1', name: 'o', email: OWNER.email }, config.jwtSecret, { algorithm: 'HS256', expiresIn: '7d' });
  assert.equal((await api.call('POST', '/auth/mfa/setup', {}, legacy)).json.code, 'reauth_required', 'a token from before auth_time existed is never fresh');

  const changed = await api.call('POST', '/auth/change-password', { current_password: OWNER.password, new_password: 'Another-Strong-Pass-9' }, stolen);
  assert.equal(changed.status, 200);
  assert.equal(decode(changed.json.token).auth_time, hourAgo, 'a password change re-signs, it does not refresh');

  const fresh = await api.login({ ...OWNER, password: 'Another-Strong-Pass-9' });
  const at = decode(tokenOf(fresh.cookie)).auth_time;
  assert.ok(Math.abs(at - Date.now() / 1000) < 10, 'a real sign-in stamps now');
  assert.equal((await api.call('POST', '/auth/mfa/setup', {}, fresh.cookie)).status, 200);
});

test('sessionIsFresh and tokenPredatesPasswordChange: the edges', () => {
  const nowS = Math.floor(Date.now() / 1000);
  assert.equal(sessionIsFresh({ auth_time: nowS - 60 }), true);
  assert.equal(sessionIsFresh({ auth_time: nowS - 16 * 60 }), false);
  assert.equal(sessionIsFresh({ iat: nowS }), false, 'iat alone is not proof of a sign-in');
  assert.equal(sessionIsFresh({ auth_time: 0 }), false);
  assert.equal(sessionIsFresh({ auth_time: String(nowS) }), false, 'only a number counts');

  const stamp = Date.parse('2026-12-06T10:00:00.500Z');
  const sameSecondBefore = Date.parse('2026-12-06T10:00:00.200Z');
  // In the same second: the millisecond claim decides (this is the gap
  // the audit found -- a device signed in 300 ms before "sign out other
  // devices" stayed signed in).
  assert.equal(tokenPredatesPasswordChange(Math.floor(sameSecondBefore / 1000), stamp, sameSecondBefore), true);
  assert.equal(tokenPredatesPasswordChange(Math.floor(stamp / 1000), stamp, stamp + 1), false);
  // A token from before iat_ms existed: whole seconds, as before.
  assert.equal(tokenPredatesPasswordChange(Math.floor(stamp / 1000) - 1, stamp), true);
  assert.equal(tokenPredatesPasswordChange(Math.floor(stamp / 1000), stamp), false);
  assert.equal(tokenPredatesPasswordChange(123, null, 5), false, 'never revoked without a stamp');

  const t = decode(signToken({ id: 'u', role: 'CLIENT', org_id: 'o', name: 'n', email: 'e' }));
  assert.equal(typeof t.iat_ms, 'number');
  assert.equal(typeof t.auth_time, 'number');
});

// ======================================================================
// 3. Challenges
// ======================================================================

test('a challenge issued before a password reset is dead: sign-in and set-up', async (t) => {
  /* Whoever holds a challenge proved the OLD password. After the owner
     resets it, that challenge must not finish a sign-in, nor bind a phone. */
  const api = await boot(t);
  const { secret } = await enrol(api, OWNER);
  const c = await api.login(OWNER);
  assert.ok(c.json.mfaToken);
  await sleep(5);
  await resetPasswordByEmail(api, OWNER, 'Owner-Reset-Pass-77');
  const late = await api.call('POST', '/auth/mfa/verify', { mfaToken: c.json.mfaToken, code: totpNow(secret, NEXT()) });
  assert.equal(late.status, 410);
  assert.equal(late.json.code, 'mfa_challenge_expired');
  assert.equal(late.cookie, '');

  process.env.MFA_REQUIRED_ROLES = 'SUPER_ADMIN';
  const e = await api.login(ADMIN);
  assert.equal(e.json.mfaEnrollmentRequired, true);
  await sleep(5);
  await resetPasswordByEmail(api, ADMIN, 'Admin-Reset-Pass-77');
  assert.equal((await api.call('POST', '/auth/mfa/setup', { mfaToken: e.json.mfaToken })).status, 410, 'set-up refused');
  assert.equal((await api.call('POST', '/auth/mfa/enable', { mfaToken: e.json.mfaToken, code: '123456' })).status, 410, 'enable refused');
  assert.equal((await api.db.q1('SELECT mfa_pending_secret_enc FROM users WHERE id = ?', ['u_adm'])).mfa_pending_secret_enc, null, 'no secret was bound');
});

test('forged and misused challenges are refused', async (t) => {
  const api = await boot(t);
  const { secret } = await enrol(api, OWNER);
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const nowS = Math.floor(Date.now() / 1000);
  const algNone = `${b64({ alg: 'none', typ: 'JWT' })}.${b64({ sub: 'u_own', purpose: 'mfa', iat: nowS, exp: nowS + 300 })}.`;
  const sessionKeySigned = jwt.sign({ sub: 'u_own', purpose: 'mfa' }, config.jwtSecret, { algorithm: 'HS256', expiresIn: 300 });
  const owner = await api.login(OWNER);
  const sessionToken = (await api.call('POST', '/auth/mfa/verify', { mfaToken: owner.json.mfaToken, code: totpNow(secret, NEXT()) })).json.token;
  for (const [what, token] of [['alg none', algNone], ['signed with the session key', sessionKeySigned], ['a session token', sessionToken]]) {
    const r = await api.call('POST', '/auth/mfa/verify', { mfaToken: token, code: '123456' });
    assert.equal(r.status, 410, what);
  }
  // A sign-in challenge cannot be used to set two-step up (nor the reverse,
  // covered in mfa.test.js).
  const signIn = signChallenge({ userId: 'u_adm', purpose: 'mfa', method: 'password' });
  assert.equal((await api.call('POST', '/auth/mfa/setup', { mfaToken: signIn })).status, 410);
  // A challenge is never a session: not as a Bearer token, not as the cookie.
  const adminChallenge = signChallenge({ userId: 'u_adm', purpose: 'mfa', method: 'password' });
  assert.equal((await api.call('GET', '/console/gyms', null, adminChallenge)).status, 401);
  assert.equal((await api.call('GET', '/auth/me', null, `sk_token=${adminChallenge}`)).status, 401);
  // Two-step turned off after the challenge was issued: the challenge describes nothing.
  const pending = await api.login(OWNER);
  await api.db.run('UPDATE users SET mfa_enabled_at = NULL WHERE id = ?', ['u_own']);
  assert.equal((await api.call('POST', '/auth/mfa/verify', { mfaToken: pending.json.mfaToken, code: totpNow(secret, NEXT() + 30_000) })).status, 410);
});

// ======================================================================
// 4. Guessing: the lockout
// ======================================================================

test('ten wrong codes lock the second step (429 + Retry-After), even for the right code; the owner is told; a password reset unlocks', async (t) => {
  const api = await boot(t);
  const { secret, session } = await enrol(api, OWNER);
  _resetMockEmailStateForTests();
  const stepBefore = (await api.db.q1('SELECT mfa_last_step FROM users WHERE id = ?', ['u_own'])).mfa_last_step;
  const c = await api.login(OWNER);
  const bad = wrongCode(secret);
  const statuses = [];
  let last;
  for (let i = 0; i < LOCK_AFTER_FAILURES; i += 1) {
    resetRateLimits();   // past the per-instance limiter: this is what the database lock is for
    last = await api.call('POST', '/auth/mfa/verify', { mfaToken: c.json.mfaToken, code: bad });
    statuses.push(last.status);
  }
  assert.deepEqual(statuses, [...Array(LOCK_AFTER_FAILURES - 1).fill(422), 429]);
  assert.equal(last.json.code, 'mfa_locked');
  assert.equal(last.headers.get('retry-after'), '900');
  const row = await api.db.q1('SELECT mfa_failed_attempts, mfa_locked_until FROM users WHERE id = ?', ['u_own']);
  assert.equal(Number(row.mfa_failed_attempts), 10);
  assert.ok(Date.parse(row.mfa_locked_until) > Date.now() + 14 * 60_000);

  resetRateLimits();
  const right = await api.call('POST', '/auth/mfa/verify', { mfaToken: c.json.mfaToken, code: totpNow(secret, NEXT()) });
  assert.equal(right.status, 429, 'not even the right code while locked');
  assert.equal(right.cookie, '');
  assert.equal((await api.db.q1('SELECT mfa_last_step FROM users WHERE id = ?', ['u_own'])).mfa_last_step, stepBefore, 'the code was not even checked');
  resetRateLimits();
  assert.equal((await api.call('POST', '/auth/mfa/disable', { code: totpNow(secret, NEXT()) }, session)).status, 429, 'turning it off is locked too');

  assert.equal((await api.events(SECURITY_EVENT.MFA_LOCKED)).length, 1);
  const notice = _mockOutbox().filter((m) => m.to === OWNER.email && /trying to sign in/.test(m.subject));
  assert.equal(notice.length, 1, 'the owner is told once');
  assert.equal(notice[0].text.includes(bad), false);

  await resetPasswordByEmail(api, OWNER, 'Owner-Unlock-Pass-55');
  const cleared = await api.db.q1('SELECT mfa_failed_attempts, mfa_locked_until FROM users WHERE id = ?', ['u_own']);
  assert.deepEqual([Number(cleared.mfa_failed_attempts), cleared.mfa_locked_until], [0, null]);
  resetRateLimits();
  const again = await api.login({ ...OWNER, password: 'Owner-Unlock-Pass-55' });
  const ok = await api.call('POST', '/auth/mfa/verify', { mfaToken: again.json.mfaToken, code: totpNow(secret, NEXT()) });
  assert.equal(ok.status, 200, 'the owner is back in with the new password and a code');
});

test('the lock doubles with each further miss, caps at 24 h, and a right code after it clears the count', async (t) => {
  const api = await boot(t);
  const { secret } = await enrol(api, OWNER);
  const t0 = Date.now();
  let r;
  for (let i = 0; i < LOCK_AFTER_FAILURES; i += 1) r = await checkSecondFactor(api.db, 'u_own', { code: wrongCode(secret, t0) }, { nowMs: t0 });
  assert.deepEqual([r.ok, r.lockedNow, r.retryAfterSec], [false, true, 900]);
  const t1 = t0 + 15 * 60_000 + 1000;
  r = await checkSecondFactor(api.db, 'u_own', { code: wrongCode(secret, t1) }, { nowMs: t1 });
  assert.deepEqual([r.lockedNow, r.retryAfterSec], [true, 1800], 'the eleventh: 30 minutes');
  r = await checkSecondFactor(api.db, 'u_own', { code: totpNow(secret, t1) }, { nowMs: t1 + 1000 });
  assert.equal(r.reason, 'locked');
  const t2 = t1 + 31 * 60_000;
  r = await checkSecondFactor(api.db, 'u_own', { code: totpNow(secret, t2) }, { nowMs: t2 });
  assert.equal(r.ok, true);
  const row = await api.db.q1('SELECT mfa_failed_attempts, mfa_locked_until FROM users WHERE id = ?', ['u_own']);
  assert.deepEqual([Number(row.mfa_failed_attempts), row.mfa_locked_until], [0, null]);

  await api.db.run('UPDATE users SET mfa_failed_attempts = 40 WHERE id = ?', ['u_own']);
  r = await checkSecondFactor(api.db, 'u_own', { code: wrongCode(secret, t2) }, { nowMs: t2 + 60_000 });
  assert.equal(r.retryAfterSec, 24 * 3600, 'never longer than a day');
});

// ======================================================================
// 5. Races: one code, one use
// ======================================================================

test('racing requests: one TOTP code, one recovery code, one enable -- each wins exactly once', async (t) => {
  const api = await boot(t);
  const { secret, recoveryCodes } = await enrol(api, OWNER);
  const [a, b] = [await api.login(OWNER), await api.login(OWNER)];
  const code = totpNow(secret, NEXT());
  const totp = await Promise.all([a, b].map((c) => api.call('POST', '/auth/mfa/verify', { mfaToken: c.json.mfaToken, code })));
  assert.deepEqual(totp.map((x) => x.status).sort(), [200, 422]);
  assert.equal(totp.filter((x) => x.cookie.startsWith('sk_token=')).length, 1, 'one session, not two');

  resetRateLimits();
  const [c1, c2] = [await api.login(OWNER), await api.login(OWNER)];
  const rec = await Promise.all([c1, c2].map((c) => api.call('POST', '/auth/mfa/verify', { mfaToken: c.json.mfaToken, recoveryCode: recoveryCodes[0] })));
  assert.deepEqual(rec.map((x) => x.status).sort(), [200, 422]);
  assert.equal(Number((await api.db.q1('SELECT COUNT(*) AS n FROM mfa_recovery_codes WHERE user_id = ? AND used_at IS NOT NULL', ['u_own'])).n), 1);

  // Two "turn on" requests for the same set-up at once (a double tap).
  const s = await api.login(ADMIN);
  const setup = await api.call('POST', '/auth/mfa/setup', {}, s.cookie);
  const adminCode = totpNow(setup.json.secret);
  const en = await Promise.all([1, 2].map(() => api.call('POST', '/auth/mfa/enable', { code: adminCode }, s.cookie)));
  // The loser is 409 (already on) or 401: the winner signed every OTHER
  // session out, the one the loser came in on included. Never two 200s.
  const [won, lost] = en.map((x) => x.status).sort();
  assert.equal(won, 200);
  assert.ok([401, 409].includes(lost), `the second is refused (${lost})`);
  assert.equal(Number((await api.db.q1('SELECT COUNT(*) AS n FROM mfa_recovery_codes WHERE user_id = ?', ['u_adm'])).n), 10, 'one set of recovery codes');
});

// ======================================================================
// 6. Recovery codes at rest
// ======================================================================

test('recovery codes are stored salted and keyed (r2), never as a plain hash; codes from the first version still work', async (t) => {
  const api = await boot(t);
  const { recoveryCodes } = await enrol(api, OWNER);
  const rows = await api.db.q('SELECT code_hash FROM mfa_recovery_codes WHERE user_id = ?', ['u_own']);
  const salts = new Set();
  for (const r of rows) {
    assert.match(r.code_hash, /^r2:[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$/);
    salts.add(r.code_hash.split(':')[1]);
  }
  assert.equal(salts.size, 10, 'a salt per code');
  const stored = rows.map((r) => r.code_hash);
  for (const c of recoveryCodes) {
    assert.equal(stored.includes(_internals.legacyHashRecovery(c)), false, 'not the unsalted hash');
    assert.equal(stored.some((s) => _internals.recoveryMatches(s, c, Buffer.alloc(32, 7))), false, 'useless without the key');
  }

  // A code stored by the first version (unsalted SHA-256) is still accepted, once.
  await api.db.run('INSERT INTO mfa_recovery_codes (id, user_id, code_hash, created_at) VALUES (?, ?, ?, ?)',
    ['mrc_legacy', 'u_own', _internals.legacyHashRecovery('abcde-fghjk'), T0]);
  const c = await api.login(OWNER);
  assert.equal((await api.call('POST', '/auth/mfa/verify', { mfaToken: c.json.mfaToken, recoveryCode: 'ABCDE FGHJK' })).status, 200);
  assert.ok((await api.db.q1('SELECT used_at FROM mfa_recovery_codes WHERE id = ?', ['mrc_legacy'])).used_at);
  const c2 = await api.login(OWNER);
  assert.equal((await api.call('POST', '/auth/mfa/verify', { mfaToken: c2.json.mfaToken, recoveryCode: 'abcde-fghjk' })).status, 422);
});

test('recovery codes can only be replaced with a current authenticator code, never with a recovery code', async (t) => {
  const api = await boot(t);
  const { recoveryCodes, session } = await enrol(api, OWNER);
  const viaRecovery = await api.call('POST', '/auth/mfa/recovery-codes', { recoveryCode: recoveryCodes[0] }, session);
  assert.equal(viaRecovery.status, 422, JSON.stringify(viaRecovery.json));
  assert.equal(viaRecovery.json.error, 'Validation failed');
  const noCode = await api.call('POST', '/auth/mfa/recovery-codes', {}, session);
  assert.equal(noCode.status, 422);
  assert.equal(Number((await api.db.q1('SELECT COUNT(*) AS n FROM mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL', ['u_own'])).n), 10, 'nothing replaced');
});

// ======================================================================
// 7. Nothing happens silently: notices
// ======================================================================

test('the account holder is emailed on every change to the second factor; no email carries a secret or a code', async (t) => {
  const api = await boot(t);
  const { secret, recoveryCodes, session } = await enrol(api, OWNER);
  const c = await api.login(OWNER);
  await api.call('POST', '/auth/mfa/verify', { mfaToken: c.json.mfaToken, recoveryCode: recoveryCodes[1] });
  const fresh = await api.call('POST', '/auth/mfa/recovery-codes', { code: totpNow(secret, NEXT()) }, session);
  assert.equal(fresh.status, 200);
  await api.db.run('UPDATE users SET mfa_last_step = NULL WHERE id = ?', ['u_own']);
  assert.equal((await api.call('POST', '/auth/mfa/disable', { code: totpNow(secret, NEXT()) }, session)).status, 200);
  await sleep(50);

  const mine = _mockOutbox().filter((m) => m.to === OWNER.email);
  const subjects = mine.map((m) => m.subject);
  for (const want of [/turned on/, /recovery code was used/, /New recovery codes/, /turned off/]) {
    assert.ok(subjects.some((s) => want.test(s)), `a notice matching ${want}: got ${JSON.stringify(subjects)}`);
  }
  const all = JSON.stringify(mine);
  assert.equal(all.includes(secret), false, 'never the secret');
  for (const code of [...recoveryCodes, ...fresh.json.recoveryCodes]) assert.equal(all.includes(code), false, 'never a recovery code');
  assert.equal(/https?:\/\//.test(all), false, 'no link that grants anything');
});

// ======================================================================
// 8. The administrator's reset
// ======================================================================

test('console reset: never of an administrator, never without the acting admin’s own code; refusals are recorded; the owner is told', async (t) => {
  const api = await boot(t);
  await enrol(api, OWNER);
  await enrol(api, ADMIN2);
  const admin = await api.login(ADMIN);
  const why = 'lost phone, identity checked by video call';

  // Not enrolled itself: refused and recorded.
  const noMfa = await api.call('POST', '/console/users/u_own/mfa/reset', { reason: why, code: '123456' }, admin.cookie);
  assert.equal(noMfa.json.code, 'actor_without_mfa');

  const { secret: adminSecret } = await enrol(api, ADMIN);
  const c = await api.login(ADMIN);
  const adminSession = (await api.call('POST', '/auth/mfa/verify', { mfaToken: c.json.mfaToken, code: totpNow(adminSecret, NEXT()) })).cookie;

  const other = await api.call('POST', '/console/users/u_adm2/mfa/reset', { reason: why, code: totpNow(adminSecret) }, adminSession);
  assert.equal(other.status, 403);
  assert.equal(other.json.code, 'admin_target', 'another administrator: break-glass only');
  assert.ok((await api.db.q1('SELECT mfa_enabled_at FROM users WHERE id = ?', ['u_adm2'])).mfa_enabled_at);
  const self = await api.call('POST', '/console/users/u_adm/mfa/reset', { reason: why, code: '123456' }, adminSession);
  assert.equal(self.json.code, 'self');

  const refusals = (await api.events(SECURITY_EVENT.MFA_RESET_REFUSED)).map((e) => JSON.parse(e.data_json).why).sort();
  assert.deepEqual(refusals, ['actor_without_mfa', 'admin_target', 'self']);

  // A wrong code from the administrator counts towards THEIR lock.
  const bad = wrongCode(adminSecret);
  for (let i = 0; i < LOCK_AFTER_FAILURES - 1; i += 1) {
    resetRateLimits();
    assert.equal((await api.call('POST', '/console/users/u_own/mfa/reset', { reason: why, code: bad }, adminSession)).status, 422);
  }
  resetRateLimits();
  const locked = await api.call('POST', '/console/users/u_own/mfa/reset', { reason: why, code: bad }, adminSession);
  assert.equal(locked.status, 429);
  assert.equal(locked.json.code, 'mfa_locked');
  assert.ok((await api.db.q1('SELECT mfa_enabled_at FROM users WHERE id = ?', ['u_own'])).mfa_enabled_at, 'the owner keeps two-step');

  // Unlocked (as the break-glass runbook does), a right code resets, and the owner is told.
  // (mfa_last_step cleared too, so this test can use the current step again.)
  await api.db.run('UPDATE users SET mfa_failed_attempts = 0, mfa_locked_until = NULL, mfa_last_step = NULL WHERE id = ?', ['u_adm']);
  _resetMockEmailStateForTests();
  resetRateLimits();
  const reset = await api.call('POST', '/console/users/u_own/mfa/reset', { reason: why, code: totpNow(adminSecret, NEXT()) }, adminSession);
  assert.equal(reset.status, 200, JSON.stringify(reset.json));
  await sleep(50);
  assert.ok(_mockOutbox().some((m) => m.to === OWNER.email && /administrator reset your two-step/.test(m.subject)));
});
