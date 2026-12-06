// ============================================================
// Two-step sign-in (TOTP), A-12. On the production route table
// (buildApp) with an in-memory database; Google is mocked, nothing leaves
// the machine.
//
// Codes come from the same algorithm an authenticator app runs
// (totpNow). A code is accepted once: the step after the one used at
// set-up is "now + 30 s", which the +/-1 step window accepts.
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
const { hashPassword, invalidateUserActive } = await import('../src/auth.js');
const { totpNow, verifyTotp, hotp, base32Encode, base32Decode, otpauthUrl } = await import('../src/services/mfa/totp.js');
const { mfaConfig, signChallenge, verifyChallenge } = await import('../src/services/mfa/mfa.js');
const { SECURITY_EVENT } = await import('../src/services/securityEvents.js');
const { getSystemHealth } = await import('../src/services/platform/systemHealth.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');
const T0 = '2026-01-01T00:00:00Z';
const OWNER = { email: 'owner@ironforge.in', password: 'Correct-Horse-42' };
const ADMIN = { email: 'founder@barbell.in', password: 'Platform-Owner-77' };
const MEMBER = { email: 'member@ironforge.in', password: 'Member-Pass-2026' };
const NEXT = () => Date.now() + 30_000;   // the next 30-second step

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
  // requireAuth caches each account's sign-out stamp for 30 s, process-wide;
  // every test reuses the same user ids on a fresh database.
  for (const u of ['u_own', 'u_adm', 'u_mem']) invalidateUserActive(u);
  const db = await memDb();
  await db.run(`INSERT INTO organizations (id, name, slug, type, created_at) VALUES ('o1', 'Iron Forge', 'ironforge', 'gym', ?)`, [T0]);
  for (const [uid, who, role, org] of [['u_own', OWNER, 'GYM_OWNER', 'o1'], ['u_adm', ADMIN, 'SUPER_ADMIN', null], ['u_mem', MEMBER, 'CLIENT', 'o1']]) {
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
    return { status: r.status, json: await r.json().catch(() => null), cookie: setCookie.split(';')[0] };
  };
  const login = (who) => call('POST', '/auth/login', { email: who.email, password: who.password });
  const events = async (type) => {
    await new Promise((r) => setTimeout(r, 30));
    return db.q('SELECT user_id, data_json FROM events WHERE type = ?', [type]);
  };
  return { db, call, login, events };
}

/** Owner turns two-step on from a fresh session; returns the secret and codes. */
async function enrolOwner(api) {
  const s = await api.login(OWNER);
  const setup = await api.call('POST', '/auth/mfa/setup', {}, s.cookie);
  assert.equal(setup.status, 200, JSON.stringify(setup.json));
  const en = await api.call('POST', '/auth/mfa/enable', { code: totpNow(setup.json.secret) }, s.cookie);
  assert.equal(en.status, 200, JSON.stringify(en.json));
  return { secret: setup.json.secret, recoveryCodes: en.json.recoveryCodes, session: en.cookie, oldSession: s.cookie };
}

// ---------------- the algorithm ----------------
test('TOTP matches RFC 6238 (SHA-1) and the window, format and base32 rules hold', () => {
  const key = Buffer.from('12345678901234567890');
  for (const [t, want] of [[59, '94287082'], [1111111109, '07081804'], [1111111111, '14050471'], [1234567890, '89005924'], [2000000000, '69279037'], [20000000000, '65353130']]) {
    assert.equal(hotp(key, Math.floor(t / 30), 8), want, `T=${t}`);
  }
  const secret = base32Encode(key);
  assert.equal(secret, 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
  assert.deepEqual(base32Decode(secret.toLowerCase().replace(/(.{4})/g, '$1 ')), key, 'spaces and case are ignored');
  const at = 1_700_000_000_000;
  const step = Math.floor(at / 30_000);
  assert.equal(verifyTotp(secret, totpNow(secret, at), { nowMs: at }), step);
  assert.equal(verifyTotp(secret, totpNow(secret, at - 30_000), { nowMs: at }), step - 1, 'one step of phone clock drift');
  assert.equal(verifyTotp(secret, totpNow(secret, at - 90_000), { nowMs: at }), null, 'three steps old is refused');
  for (const bad of ['', '12345', '1234567', 'abcdef', null]) assert.equal(verifyTotp(secret, bad, { nowMs: at }), null);
  assert.match(otpauthUrl({ secret, account: 'a@b.in' }), /^otpauth:\/\/totp\/Barbell:a%40b\.in\?secret=GEZ.*issuer=Barbell.*digits=6.*period=30/);
});

test('configuration: the key and required roles are read by name; only eligible roles can be required', () => {
  const c = mfaConfig({ MFA_SECRET_KEY: 'k'.repeat(40), MFA_REQUIRED_ROLES: 'super_admin, TRAINER ,GYM_OWNER' });
  assert.equal(c.configured, true);
  assert.equal(c.keySource, 'MFA_SECRET_KEY');
  assert.deepEqual(c.requiredRoles, ['SUPER_ADMIN', 'GYM_OWNER'], 'TRAINER is not an eligible role');
  assert.equal(c.problem, null);
  assert.equal(JSON.stringify(c).includes('k'.repeat(40)), false, 'never the value');
});

test('a challenge token is not a session: requireAuth refuses it, and a purpose cannot be swapped', async (t) => {
  const api = await boot(t);
  const challenge = signChallenge({ userId: 'u_own', purpose: 'mfa', method: 'password' });
  assert.equal((await api.call('GET', '/auth/me', null, challenge)).status, 401);
  assert.equal(verifyChallenge(challenge, 'mfa-enrol'), null);
  const forged = jwt.sign({ sub: 'u_own', purpose: 'mfa' }, config.jwtSecret, { algorithm: 'HS256' });
  assert.equal(verifyChallenge(forged, 'mfa'), null, 'a session-key signature is not a challenge');
});

// ---------------- turning it on ----------------
test('an owner turns it on: secret stored encrypted, ten recovery codes, other devices signed out', async (t) => {
  const api = await boot(t);
  const other = await api.login(OWNER);                     // another device
  const before = await api.call('GET', '/auth/mfa', null, other.cookie);
  assert.deepEqual(before.json, { enabled: false, enabledAt: null, recoveryCodesLeft: 0, eligible: true, required: false, available: true });

  const { secret, recoveryCodes, session } = await enrolOwner(api);
  assert.equal(recoveryCodes.length, 10);
  assert.equal(new Set(recoveryCodes).size, 10);
  for (const c of recoveryCodes) assert.match(c, /^[a-z2-9]{5}-[a-z2-9]{5}$/);

  const row = await api.db.q1('SELECT * FROM users WHERE id = ?', ['u_own']);
  assert.ok(row.mfa_enabled_at);
  assert.match(row.mfa_totp_secret_enc, /^m1:/);
  assert.equal(row.mfa_totp_secret_enc.includes(secret), false, 'not stored in the clear');
  assert.equal(row.mfa_pending_secret_enc, null);
  const stored = await api.db.q('SELECT code_hash FROM mfa_recovery_codes WHERE user_id = ?', ['u_own']);
  assert.equal(stored.length, 10);
  for (const s of stored) assert.equal(recoveryCodes.some((c) => s.code_hash.includes(c.replace('-', ''))), false);

  // Wait past the second the stamp was set in, so the old token is "before" it.
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal((await api.call('GET', '/auth/mfa', null, other.cookie)).status, 401, 'the other device is signed out');
  const mine = await api.call('GET', '/auth/mfa', null, session);
  assert.equal(mine.status, 200, 'this device got a fresh session');
  assert.equal(mine.json.enabled, true);
  assert.equal(mine.json.recoveryCodesLeft, 10);

  const ev = await api.events(SECURITY_EVENT.MFA_ENABLED);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].data_json.includes(secret), false);
});

test('setting up from an older session needs the password; a wrong first code is refused; members cannot', async (t) => {
  const api = await boot(t);
  const stale = jwt.sign({ sub: 'u_own', role: 'GYM_OWNER', org: 'o1', name: 'o', email: OWNER.email, iat: Math.floor(Date.now() / 1000) - 3600 },
    config.jwtSecret, { algorithm: 'HS256', expiresIn: '7d' });
  const noPw = await api.call('POST', '/auth/mfa/setup', {}, stale);
  assert.equal(noPw.status, 403);
  assert.equal(noPw.json.code, 'reauth_required');
  assert.equal((await api.call('POST', '/auth/mfa/setup', { password: 'wrong-password' }, stale)).status, 403);
  const ok = await api.call('POST', '/auth/mfa/setup', { password: OWNER.password }, stale);
  assert.equal(ok.status, 200);
  const wrong = await api.call('POST', '/auth/mfa/enable', { code: totpNow(ok.json.secret, Date.now() - 300_000) }, stale);
  assert.equal(wrong.status, 422);
  assert.equal((await api.db.q1('SELECT mfa_enabled_at FROM users WHERE id = ?', ['u_own'])).mfa_enabled_at, null);

  const member = await api.login(MEMBER);
  assert.equal((await api.call('POST', '/auth/mfa/setup', {}, member.cookie)).status, 403);
});

// ---------------- signing in with it ----------------
test('sign-in with two-step on: no session until the code; wrong code 422; a code is accepted once', async (t) => {
  const api = await boot(t);
  const { secret } = await enrolOwner(api);

  const first = await api.login(OWNER);
  assert.equal(first.status, 200);
  assert.equal(first.json.mfaRequired, true);
  assert.equal(first.json.token, undefined, 'no session token');
  assert.equal(first.cookie, '', 'no session cookie');
  assert.ok(first.json.mfaToken);

  const bad = await api.call('POST', '/auth/mfa/verify', { mfaToken: first.json.mfaToken, code: '000000' === totpNow(secret, NEXT()) ? '111111' : '000000' });
  assert.equal(bad.status, 422);

  const code = totpNow(secret, NEXT());
  const good = await api.call('POST', '/auth/mfa/verify', { mfaToken: first.json.mfaToken, code });
  assert.equal(good.status, 200, JSON.stringify(good.json));
  assert.ok(good.json.token);
  assert.equal(good.json.user.role, 'GYM_OWNER');
  assert.match(good.cookie, /^sk_token=/);
  assert.equal((await api.call('GET', '/auth/me', null, good.cookie)).status, 200);

  const again = await api.login(OWNER);
  const replay = await api.call('POST', '/auth/mfa/verify', { mfaToken: again.json.mfaToken, code });
  assert.equal(replay.status, 422);
  assert.equal(replay.json.code, 'code_already_used');

  const ok = await api.events(SECURITY_EVENT.LOGIN_SUCCEEDED);
  assert.ok(ok.some((e) => JSON.parse(e.data_json).method === 'password+totp'));
  const failed = await api.events(SECURITY_EVENT.MFA_FAILED);
  assert.equal(failed.length, 2);
});

test('a recovery code signs in once; the count goes down', async (t) => {
  const api = await boot(t);
  const { recoveryCodes } = await enrolOwner(api);
  const c1 = await api.login(OWNER);
  const used = await api.call('POST', '/auth/mfa/verify', { mfaToken: c1.json.mfaToken, recoveryCode: recoveryCodes[3].toUpperCase().replace('-', ' ') });
  assert.equal(used.status, 200, 'case and separator do not matter');
  assert.equal(used.json.recoveryCodesLeft, 9);
  const c2 = await api.login(OWNER);
  assert.equal((await api.call('POST', '/auth/mfa/verify', { mfaToken: c2.json.mfaToken, recoveryCode: recoveryCodes[3] })).status, 422);
  assert.equal((await api.events(SECURITY_EVENT.MFA_RECOVERY_USED)).length, 1);
});

test('six wrong codes per account per 15 minutes, then 429; an expired or stale challenge is 410', async (t) => {
  const api = await boot(t);
  const { secret } = await enrolOwner(api);
  const c = await api.login(OWNER);
  const wrong = String((Number(totpNow(secret, NEXT())) + 500_000) % 1_000_000).padStart(6, '0');
  const statuses = [];
  for (let i = 0; i < 7; i += 1) statuses.push((await api.call('POST', '/auth/mfa/verify', { mfaToken: c.json.mfaToken, code: wrong })).status);
  assert.deepEqual(statuses, [422, 422, 422, 422, 422, 422, 429]);

  assert.equal((await api.call('POST', '/auth/mfa/verify', { mfaToken: 'not-a-token-at-all', code: '123456' })).status, 410);
  const expired = jwt.sign({ sub: 'u_own', purpose: 'mfa', method: 'password', exp: Math.floor(Date.now() / 1000) - 5 },
    (await import('node:crypto')).createHmac('sha256', config.jwtSecret).update('barbell:mfa-challenge:v1').digest(), { algorithm: 'HS256' });
  assert.equal((await api.call('POST', '/auth/mfa/verify', { mfaToken: expired, code: '123456' })).status, 410);
});

test('Google sign-in of an owner with two-step on also asks for the code', async (t) => {
  const api = await boot(t);
  const { secret } = await enrolOwner(api);
  mock.method(OAuth2Client.prototype, 'verifyIdToken', async () => ({ getPayload: () => ({ email: OWNER.email, name: 'Owner', email_verified: true }) }));
  for (const route of ['/auth/google/signin', '/auth/google/enterprise']) {
    const r = await api.call('POST', route, { credential: 'fake-credential-token-000000' });
    assert.equal(r.status, 200, route);
    assert.equal(r.json.mfaRequired, true, route);
    assert.equal(r.json.token, undefined, route);
    assert.equal(r.cookie, '', route);
  }
  const r = await api.call('POST', '/auth/google/signin', { credential: 'fake-credential-token-000000' });
  const v = await api.call('POST', '/auth/mfa/verify', { mfaToken: r.json.mfaToken, code: totpNow(secret, NEXT()) });
  assert.equal(v.status, 200);
  const ev = await api.events(SECURITY_EVENT.LOGIN_SUCCEEDED);
  assert.ok(ev.some((e) => JSON.parse(e.data_json).method === 'google+totp'));
});

test('accounts without two-step sign in exactly as before', async (t) => {
  const api = await boot(t);
  const r = await api.login(OWNER);
  assert.equal(r.status, 200);
  assert.ok(r.json.token);
  assert.equal(r.json.mfaRequired, undefined);
  assert.deepEqual(Object.keys(r.json.user).sort(), ['email', 'id', 'name', 'orgId', 'orgName', 'orgSlug', 'role']);
});

// ---------------- required for a role ----------------
test('MFA_REQUIRED_ROLES=SUPER_ADMIN: the administrator must set it up at sign-in; owners are unaffected; it cannot be turned off', async (t) => {
  const api = await boot(t);
  process.env.MFA_REQUIRED_ROLES = 'SUPER_ADMIN';
  assert.ok((await api.login(OWNER)).json.token, 'owners still sign straight in');

  const r = await api.login(ADMIN);
  assert.equal(r.json.mfaEnrollmentRequired, true);
  assert.equal(r.json.token, undefined);
  assert.equal(r.cookie, '');
  assert.equal((await api.call('POST', '/auth/mfa/verify', { mfaToken: r.json.mfaToken, code: '123456' })).status, 410, 'a set-up challenge is not a sign-in challenge');

  const setup = await api.call('POST', '/auth/mfa/setup', { mfaToken: r.json.mfaToken });
  assert.equal(setup.status, 200);
  const en = await api.call('POST', '/auth/mfa/enable', { mfaToken: r.json.mfaToken, code: totpNow(setup.json.secret) });
  assert.equal(en.status, 200, JSON.stringify(en.json));
  assert.ok(en.json.token, 'the session comes only now');
  assert.equal(en.json.user.role, 'SUPER_ADMIN');
  assert.equal(en.json.recoveryCodes.length, 10);
  assert.match(en.cookie, /^sk_token=/);

  const off = await api.call('POST', '/auth/mfa/disable', { code: totpNow(setup.json.secret, NEXT()) }, en.cookie);
  assert.equal(off.status, 409);
  assert.equal(off.json.code, 'mfa_required');
});

// ---------------- managing it ----------------
test('turning it off needs a current code; new recovery codes replace the old ones', async (t) => {
  const api = await boot(t);
  const { secret, recoveryCodes, session } = await enrolOwner(api);
  const fresh = await api.call('POST', '/auth/mfa/recovery-codes', { code: totpNow(secret, NEXT()) }, session);
  assert.equal(fresh.status, 200);
  assert.equal(fresh.json.recoveryCodes.length, 10);
  assert.equal(fresh.json.recoveryCodes.includes(recoveryCodes[0]), false);
  await api.db.run('UPDATE users SET mfa_last_step = NULL WHERE id = ?', ['u_own']);   // let the same step be used again in this test

  assert.equal((await api.call('POST', '/auth/mfa/disable', { recoveryCode: recoveryCodes[0] }, session)).status, 422, 'old recovery codes are void');
  assert.equal((await api.call('POST', '/auth/mfa/disable', { code: '000000' === totpNow(secret) ? '111111' : '000000' }, session)).status, 422);
  const off = await api.call('POST', '/auth/mfa/disable', { recoveryCode: fresh.json.recoveryCodes[0] }, session);
  assert.equal(off.status, 200);
  const row = await api.db.q1('SELECT mfa_enabled_at, mfa_totp_secret_enc FROM users WHERE id = ?', ['u_own']);
  assert.deepEqual([row.mfa_enabled_at, row.mfa_totp_secret_enc], [null, null]);
  assert.equal(Number((await api.db.q1('SELECT COUNT(*) AS n FROM mfa_recovery_codes WHERE user_id = ?', ['u_own'])).n), 0);
  assert.ok((await api.login(OWNER)).json.token, 'signs straight in again');
  assert.equal((await api.events(SECURITY_EVENT.MFA_DISABLED)).length, 1);
});

test('an administrator can reset an owner who lost their phone (audited, signs the owner out), never themselves', async (t) => {
  const api = await boot(t);
  const { session: ownerSession } = await enrolOwner(api);
  const admin = await api.login(ADMIN);
  const gym = await api.call('GET', '/console/gyms/o1', null, admin.cookie);
  assert.ok(gym.json.owner.mfa_enabled_at, 'the console can see it is on');
  const why = 'lost phone, identity checked by call';

  assert.equal((await api.call('POST', '/console/users/u_own/mfa/reset', {}, admin.cookie)).status, 422, 'a reason is required');
  assert.equal((await api.call('POST', '/console/users/u_own/mfa/reset', { reason: why }, admin.cookie)).status, 422, 'and the administrator’s own code (2026-12-06 audit)');
  assert.equal((await api.call('POST', '/console/users/u_adm/mfa/reset', { reason: 'testing', code: '123456' }, admin.cookie)).status, 403);
  assert.equal((await api.call('POST', '/console/users/u_own/mfa/reset', { reason: why, code: '123456' }, ownerSession)).status, 403, 'owners cannot');
  const noMfa = await api.call('POST', '/console/users/u_own/mfa/reset', { reason: why, code: '123456' }, admin.cookie);
  assert.equal(noMfa.status, 403, 'an administrator without two-step cannot remove anyone else’s');
  assert.equal(noMfa.json.code, 'actor_without_mfa');

  // The administrator turns it on, then resets with a current code.
  const adminSetup = await api.call('POST', '/auth/mfa/setup', {}, admin.cookie);
  const adminOn = await api.call('POST', '/auth/mfa/enable', { code: totpNow(adminSetup.json.secret) }, admin.cookie);
  assert.equal(adminOn.status, 200);
  const adminSession = adminOn.cookie;
  const wrong = String((Number(totpNow(adminSetup.json.secret, NEXT())) + 500_000) % 1_000_000).padStart(6, '0');
  const bad = await api.call('POST', '/console/users/u_own/mfa/reset', { reason: why, code: wrong }, adminSession);
  assert.equal(bad.status, 422, 'a wrong administrator code resets nothing');
  assert.ok((await api.db.q1('SELECT mfa_enabled_at FROM users WHERE id = ?', ['u_own'])).mfa_enabled_at);

  await new Promise((r) => setTimeout(r, 1100));
  const reset = await api.call('POST', '/console/users/u_own/mfa/reset', { reason: why, code: totpNow(adminSetup.json.secret, NEXT()) }, adminSession);
  assert.equal(reset.status, 200, JSON.stringify(reset.json));
  assert.equal((await api.db.q1('SELECT mfa_enabled_at FROM users WHERE id = ?', ['u_own'])).mfa_enabled_at, null);
  const audit = await api.db.q1(`SELECT admin_id, entity_id FROM admin_audit_logs WHERE action = 'user_mfa_reset'`);
  assert.deepEqual([audit.admin_id, audit.entity_id], ['u_adm', 'u_own']);
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal((await api.call('GET', '/auth/me', null, ownerSession)).status, 401, 'the owner is signed out everywhere');
  assert.equal((await api.events(SECURITY_EVENT.MFA_RESET_BY_ADMIN)).length, 1);
});

test('System Health reports two-step: configured, required roles, adoption', async (t) => {
  const api = await boot(t);
  await enrolOwner(api);
  const h = await getSystemHealth(api.db);
  assert.equal(h.mfa.configured, true);
  assert.deepEqual(h.mfa.requiredRoles, []);
  assert.deepEqual(h.mfa.adoption.GYM_OWNER, { active: 1, enabled: 1 });
  assert.deepEqual(h.mfa.adoption.SUPER_ADMIN, { active: 1, enabled: 0 });
});
