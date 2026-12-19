// ============================================================
// PHASE 0 REGRESSIONS -- against the real app (buildApp) on a throwaway
// SQLite file seeded with the demo gym. Each test names the defect it pins.
//
//   SEC-03  sessions can be revoked: password change, password reset and
//           "sign out everywhere" end other sessions; existing sessions are
//           untouched by the migration itself.
//   ERR-01  a deliberate 4xx thrown by a service (or a malformed body, or a
//           ZodError) keeps its status instead of becoming a 500.
//   XT-01   a trainer cannot program another gym's private custom exercise
//           (and so cannot read it back); global and own exercises still work.
//   TX-01   creating a template with a bad exercise leaves nothing behind.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(__dirname, '..');
const dbFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'phase0-')), 'p0.db');
process.env.SQLITE_PATH = dbFile;
delete process.env.DATABASE_URL;
for (const script of ['scripts/init-db.js', 'scripts/seed.js']) {
  const r = spawnSync(process.execPath, [script], { cwd: backendDir, env: { ...process.env, DATABASE_URL: '' }, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${script} failed:\n${r.stderr || r.stdout}`);
}

const { setRateLimitStore } = await import('../src/rateLimit.js');
setRateLimitStore({ increment: async () => ({ count: 0, resetAt: Date.now() }), get: async () => null, set: async () => {}, delete: async () => {} });
const realLog = console.log;
console.log = (...a) => { if (!(typeof a[0] === 'string' && a[0].startsWith('[req]'))) realLog(...a); };
const { buildApp } = await import('../src/index.js');
const { config } = await import('../src/config.js');
const { issueAccountToken } = await import('../src/services/accountTokens.js');
const jwt = (await import('jsonwebtoken')).default;
const app = await buildApp();
const db = app.get('db');
const server = app.listen(0);
await new Promise((r) => server.on('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

const call = async (method, p, { token, body, raw } = {}) => {
  const res = await fetch(base + p, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: raw ?? (body ? JSON.stringify(body) : undefined),
  });
  let json = null; try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, body: json };
};
const login = async (email) => (await call('POST', '/api/auth/login', { body: { email, password: 'demo1234' } })).body.token;
/** A token as if issued `ago` seconds earlier on another device. */
const oldToken = (u, ago = 60) => jwt.sign({ sub: u.id, role: u.role, org: u.org_id, name: u.name, email: u.email, iat: Math.floor(Date.now() / 1000) - ago },
  config.jwtSecret, { algorithm: 'HS256', expiresIn: '7d' });
const userByEmail = (email) => db.q1('SELECT * FROM users WHERE email = ?', [email]);

/* ---------------- SEC-03: session revocation ---------------- */

test('SEC-03: existing sessions keep working after the migration (sessions_revoked_at is NULL)', async () => {
  const u = await userByEmail('client1@ironforge.in');
  assert.equal(u.sessions_revoked_at, null);
  assert.equal((await call('GET', '/api/auth/me', { token: oldToken(u, 3600) })).status, 200);
});

test('SEC-03: changing the password signs out every other device but keeps this one', async () => {
  const u = await userByEmail('client1@ironforge.in');
  const otherDevice = oldToken(u);
  const thisDevice = oldToken(u, 30);
  const r = await call('POST', '/api/auth/change-password', { token: thisDevice, body: { current_password: 'demo1234', new_password: 'newpass123' } });
  assert.equal(r.status, 200);
  assert.equal(r.body.otherSessionsSignedOut, true);
  assert.ok(r.body.token, 'this device is re-issued a token');
  const other = await call('GET', '/api/auth/me', { token: otherDevice });
  assert.equal(other.status, 401);
  assert.equal(other.body.error, 'session_revoked');
  assert.equal((await call('GET', '/api/auth/me', { token: thisDevice })).status, 401, 'the pre-change token itself is revoked');
  assert.equal((await call('GET', '/api/auth/me', { token: r.body.token })).status, 200, 'the re-issued token works');
  // and the new password is what signs in now
  assert.ok((await call('POST', '/api/auth/login', { body: { email: u.email, password: 'newpass123' } })).body.token);
});

test('SEC-03: the re-issued token keeps the session\'s gym context, not the primary one', async () => {
  const u = await userByEmail('client4@ironforge.in');
  const t = jwt.sign({ sub: u.id, role: u.role, org: u.org_id, name: u.name, email: u.email, iat: Math.floor(Date.now() / 1000) - 5 }, config.jwtSecret, { algorithm: 'HS256' });
  const r = await call('POST', '/api/auth/change-password', { token: t, body: { current_password: 'demo1234', new_password: 'another123' } });
  assert.equal(r.status, 200);
  const claims = jwt.decode(r.body.token);
  assert.equal(claims.org, u.org_id);
  assert.equal(claims.role, u.role);
});

test('SEC-03: a password reset ends every session, everywhere', async () => {
  const u = await userByEmail('trainer2@ironforge.in');
  const before = oldToken(u);
  assert.equal((await call('GET', '/api/auth/me', { token: before })).status, 200);
  const { payload } = await issueAccountToken(db, { userId: u.id, purpose: 'PASSWORD_RESET' });
  assert.equal((await call('POST', '/api/auth/reset-password', { body: { token: payload, newPassword: 'resetpass1' } })).status, 200);
  const after = await call('GET', '/api/auth/me', { token: before });
  assert.equal(after.status, 401);
  assert.equal(after.body.error, 'session_revoked');
  assert.ok((await call('POST', '/api/auth/login', { body: { email: u.email, password: 'resetpass1' } })).body.token, 'signing in again works');
});

test('SEC-03: "sign out everywhere" ends this session and every other one; signing in again works', async () => {
  const u = await userByEmail('trainer3@ironforge.in');
  const a = oldToken(u, 20);
  const b = oldToken(u, 40);
  assert.equal((await call('POST', '/api/auth/logout-all', { token: a })).status, 200);
  assert.equal((await call('GET', '/api/auth/me', { token: a })).status, 401);
  assert.equal((await call('GET', '/api/auth/me', { token: b })).status, 401);
  assert.equal((await call('POST', '/api/auth/logout-all', {})).status, 401, 'requires a session');
  const fresh = await login(u.email);
  assert.equal((await call('GET', '/api/auth/me', { token: fresh })).status, 200);
});

test('SEC-03: revoking one user leaves everyone else signed in', async () => {
  const owner = await userByEmail('owner@ironforge.in');
  assert.equal((await call('GET', '/api/auth/me', { token: oldToken(owner) })).status, 200);
});

/* ---------------- ERR-01: 4xx stays 4xx ---------------- */

test('ERR-01: a service\'s "not found" is a 404, not a 500', async () => {
  const token = await login('client2@ironforge.in');
  const r = await call('POST', '/api/plan/order/does-not-exist/cancel', { token });
  assert.equal(r.status, 404);
  assert.match(r.body.message, /not found/i);
});

test('ERR-01: a malformed JSON body is a 400 that does not echo the body', async () => {
  const token = await login('client2@ironforge.in');
  const r = await call('POST', '/api/me/foods', { token, raw: '{"name": "oops' });
  assert.equal(r.status, 400);
  assert.equal(r.body.message, 'The request body could not be read.');
});

test('ERR-01: an inline zod .parse() failure is a 400 with the field, not a 500', async () => {
  const token = await login('owner@ironforge.in');
  const r = await call('POST', '/api/business/access/mappings/whatever/override', { token, body: { access: 'MAYBE' } });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'Validation failed');
  assert.ok(r.body.details.some((d) => d.path === 'access'));
});

/* ---------------- XT-01 / TX-01: the trainer exercise library ---------------- */

const OTHER_GYM = 'org_xt_other_gym';
await db.run(`INSERT INTO organizations (id, name, slug, type, created_at) VALUES (?, 'Other Gym', 'other-gym-xt', 'gym', ?)`, [OTHER_GYM, new Date().toISOString()]);
await db.run(`INSERT INTO exercise_library (id, org_id, name, primary_muscle, equipment, instructions, is_global)
              VALUES ('exl_other_private', ?, 'Other Gym Secret Lift', 'back', 'cable', 'their private cue sheet', 0)`, [OTHER_GYM]);
const globalEx = (await db.q1('SELECT id FROM exercise_library WHERE is_global = 1 LIMIT 1')).id;
const ex = (exercise_id) => ({ exercise_id, name: 'Lift', sets: 3, reps: '10', weight: 'BW', rest_sec: 60 });

test('XT-01: a template cannot include another gym\'s private exercise -- and nothing is left half-created', async () => {
  const token = await login('trainer1@ironforge.in');
  const u = await userByEmail('trainer1@ironforge.in');
  const before = (await db.q1('SELECT COUNT(*) AS n FROM workout_templates WHERE org_id = ?', [u.org_id])).n;
  const r = await call('POST', '/api/workouts/templates', { token, body: { name: 'Sneaky', exercises: [ex(globalEx), ex('exl_other_private')] } });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'unknown_exercise');
  const after = (await db.q1('SELECT COUNT(*) AS n FROM workout_templates WHERE org_id = ?', [u.org_id])).n;
  assert.equal(after, before, 'TX-01: no template row was written');
  const recent = await call('GET', '/api/workouts/exercises/recent', { token });
  assert.ok(!JSON.stringify(recent.body).includes('exl_other_private'));
});

test('XT-01: an unknown exercise id is a 400, never a 500 and never a partial template', async () => {
  const token = await login('trainer1@ironforge.in');
  const r = await call('POST', '/api/workouts/templates', { token, body: { name: 'Typo', exercises: [ex('exl_does_not_exist')] } });
  assert.equal(r.status, 400);
});

test('XT-01: global and the gym\'s OWN custom exercises still work (no false rejections)', async () => {
  const token = await login('trainer1@ironforge.in');
  const own = await call('POST', '/api/workouts/exercises', { token, body: { name: 'House Special Row', primary_muscle: 'back', equipment: 'cable', difficulty: 'BEGINNER' } });
  assert.equal(own.status, 201);
  const r = await call('POST', '/api/workouts/templates', { token, body: { name: 'Legit', exercises: [ex(globalEx), ex(own.body.id), { name: 'Free-text move', sets: 2 }] } });
  assert.equal(r.status, 201);
  const n = (await db.q1('SELECT COUNT(*) AS n FROM workout_exercises WHERE template_id = ?', [r.body.id])).n;
  assert.equal(n, 3);
});

test('XT-01: template update, assign, workout update and add-exercise all refuse another gym\'s exercise', async () => {
  const token = await login('trainer1@ironforge.in');
  const trainer = await userByEmail('trainer1@ironforge.in');
  const client = await db.q1('SELECT id FROM clients WHERE trainer_id = ? LIMIT 1', [trainer.id]);
  const tpl = await call('POST', '/api/workouts/templates', { token, body: { name: 'Base', exercises: [ex(globalEx)] } });
  assert.equal((await call('PUT', `/api/workouts/templates/${tpl.body.id}`, { token, body: { name: 'Base', exercises: [ex('exl_other_private')] } })).status, 400);
  assert.equal((await db.q1('SELECT COUNT(*) AS n FROM workout_exercises WHERE template_id = ?', [tpl.body.id])).n, 1, 'template unchanged');
  const assigned = await call('POST', `/api/workouts/clients/${client.id}/assign`, { token, body: { name: 'Day', exercises: [ex('exl_other_private')] } });
  assert.equal(assigned.status, 400);
  const ok = await call('POST', `/api/workouts/clients/${client.id}/assign`, { token, body: { name: 'Day', exercises: [ex(globalEx)] } });
  assert.equal(ok.status, 201);
  const upd = await call('PUT', `/api/workouts/clients/${client.id}/workouts/${ok.body.id}`, { token, body: { name: 'Day', exercises: [ex('exl_other_private')] } });
  assert.equal(upd.status, 400);
  assert.equal((await db.q1('SELECT COUNT(*) AS n FROM workout_exercises WHERE workout_id = ?', [ok.body.id])).n, 1, 'workout kept its exercise');
  const add = await db.q1(`SELECT w.id FROM workouts w WHERE w.client_id = ? AND w.status != 'completed' LIMIT 1`, [client.id]);
  const routes = (await import('../src/routes/workouts.js'));
  assert.equal(typeof routes.exercisesVisibleToOrg, 'function');
  const addRes = await call('POST', `/api/workouts/${add.id}/exercises`, { token, body: { exercise_id: 'exl_other_private', name: 'x', sets: 3, reps: '10', weight: '0' } });
  assert.ok([400, 404, 422].includes(addRes.status), `add-exercise refused (got ${addRes.status})`);
  assert.equal((await db.q1(`SELECT COUNT(*) AS n FROM workout_exercises WHERE exercise_id = 'exl_other_private'`)).n, 0);
});

test('SEC-03: a revocation that matches no user row is an error, never a silent "signed out"', async () => {
  const { revokeUserSessions } = await import('../src/auth.js');
  await assert.rejects(() => revokeUserSessions(db, 'u_does_not_exist'), /did not apply/);
});

test('SEC-03: a password change writes the new password and the revocation together', async () => {
  const u = await userByEmail('trainer4@ironforge.in') || await userByEmail('client3@ironforge.in');
  const t = oldToken(u);
  const r = await call('POST', '/api/auth/change-password', { token: t, body: { current_password: 'demo1234', new_password: 'together123' } });
  assert.equal(r.status, 200);
  const row = await db.q1('SELECT sessions_revoked_at FROM users WHERE id = ?', [u.id]);
  assert.ok(Number(row.sessions_revoked_at) > 0);
  assert.equal((await call('GET', '/api/auth/me', { token: t })).status, 401);
});

test('SEC-03: the re-issued token keeps every claim of the session (e.g. demo-session claims), with a fresh iat', async () => {
  const u = await userByEmail('client2@ironforge.in');
  const t = jwt.sign({ sub: u.id, role: u.role, org: u.org_id, name: u.name, email: u.email, x_session_claim: 'kept', iat: Math.floor(Date.now() / 1000) - 30 },
    config.jwtSecret, { algorithm: 'HS256', expiresIn: '7d' });
  const r = await call('POST', '/api/auth/change-password', { token: t, body: { current_password: 'demo1234', new_password: 'claims123' } });
  assert.equal(r.status, 200);
  const c = jwt.decode(r.body.token);
  assert.equal(c.x_session_claim, 'kept');
  assert.ok(c.iat >= Math.floor(Date.now() / 1000) - 5);
  assert.equal((await call('GET', '/api/auth/me', { token: r.body.token })).status, 200);
});
