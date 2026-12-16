// ============================================================
// QR SELF-SERVICE CHECK-IN -- signed codes, staff scan and admit (method A),
// member self check-in at the gym's entrance code (method B), and what they
// record (services/checkins/*, routes/checkins.js).
//
// Runs on in-memory SQLite by default; set TEST_DATABASE_URL to run the same
// tests on PostgreSQL (CI does), where the concurrency and row-level security
// tests at the bottom also run.
//
// Security properties are tested at the HTTP layer, the way anyone with a
// network tab would go at them: tampered, expired, replayed, wrong-kind and
// other-gym codes, members who may not come in, and staff without the right
// permission. The trainer attendance QR and enrollment QR are exercised
// against the new codes to show neither accepts the other's.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../src/config.js';
import { JWT_ALGORITHM } from '../src/auth.js';
import checkinsRoutes from '../src/routes/checkins.js';
import attendanceRoutes from '../src/routes/attendance.js';
import managerRoutes from '../src/routes/manager.js';
import adminRoutes from '../src/routes/admin.js';
import { memDb, pgPoolDb, PG_URL, schemaSql, rlsSql } from './helpers/followupsDb.js';
import { applyManagerPortalSqlite, applyManagerPortalPg } from '../scripts/lib/managerPortalSchema.js';
import {
  applyGymOperationsSqlite, applyGymOperationsPg, QR_CHECKIN_COLUMNS, QR_CHECKIN_TABLES,
  QR_CHECKIN_ROLLBACK_SQLITE, QR_CHECKIN_ROLLBACK_PG,
  ensureAttendanceUniqueSqlite, ensureAttendanceUniquePg, ATTENDANCE_UNIQUE_ROLLBACK,
} from '../scripts/lib/gymOperationsSchema.js';
import { markMemberAttendance } from '../src/services/attendance/memberAttendance.js';
import { ingestAccessEvent } from '../src/services/access/ingest.js';
import { liveOccupancy, occupancyByBranch } from '../src/services/access/presence.js';
import { liveCrowd } from '../src/services/access/liveCrowd.js';
import { tallyToday } from '../src/services/access/analytics.js';
import { buildRequired } from '../scripts/db-check.js';
import { signQr, verifyQr, sniffQr, MEMBER_PASS_TTL_SEC } from '../src/services/checkins/qrTokens.js';
import { createBranch } from '../src/services/branches/branches.js';
import { setPlanBranchAccess } from '../src/services/branches/branchAccess.js';
import { issueEnrollmentToken, verifyEnrollmentToken } from '../src/services/enterprise/enrollmentToken.js';
import { invalidateOrgKindCache } from '../src/services/orgKind.js';
import { DEFAULT_MANAGER_PERMISSIONS } from '../src/services/manager/permissions.js';

const TS = '2026-01-01T00:00:00.000Z';
const OWNER = (org = 'A') => ({ id: `owner_${org}`, role: 'GYM_OWNER' });
const sec = () => Math.floor(Date.now() / 1000);

/* ─────────────── fixtures ─────────────── */

async function freshDb() {
  const db = await memDb();
  if (db.driver === 'sqlite') {
    applyManagerPortalSqlite(db.raw);
    for (const [t, c] of [['notifications', `channel TEXT NOT NULL DEFAULT 'in_app'`], ['organizations', 'is_demo INTEGER NOT NULL DEFAULT 0']]) {
      try { db.raw.exec(`ALTER TABLE ${t} ADD COLUMN ${c}`); } catch { /* already there */ }
    }
    applyGymOperationsSqlite(db.raw);
  } else {
    await applyManagerPortalPg((s) => db.exec(s));
    await db.exec(`ALTER TABLE notifications ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'in_app'`);
    await db.exec('ALTER TABLE organizations ADD COLUMN IF NOT EXISTS is_demo INTEGER NOT NULL DEFAULT 0');
    await applyGymOperationsPg((s) => db.exec(s));
  }
  return db;
}

const user = (db, org, uid, role, name) => db.run(
  `INSERT INTO users (id, org_id, email, password_hash, role, name, phone, active, created_at) VALUES (?, ?, ?, 'x', ?, ?, '+91 98765 43210', 1, ?)`,
  [uid, org, `${uid}@${org.toLowerCase()}.in`, role, name, TS]);

/**
 * A gym: owner; managers mgr (default permissions), mgro (checkin.record +
 * checkin.override), mgrx (no checkin permission); a trainer; members
 * m1..m6 with a current Monthly membership, except
 *   m4  awaiting first payment (PENDING_PAYMENT)
 *   m5  ended last year
 */
async function seedGym(db, org) {
  await db.run(`INSERT INTO organizations (id, name, slug, type, created_at) VALUES (?, ?, ?, 'gym', ?)`, [org, `Gym ${org}`, `gym-${org.toLowerCase()}`, TS]);
  await db.run('INSERT INTO gym_settings (org_id) VALUES (?)', [org]);
  await user(db, org, `owner_${org}`, 'GYM_OWNER', `Owner ${org}`);
  for (const [mid, perms] of [[`mgr_${org}`, null], [`mgro_${org}`, JSON.stringify(['checkin.record', 'checkin.override'])], [`mgrx_${org}`, JSON.stringify(['members.view'])]]) {
    await user(db, org, mid, 'MANAGER', `Manager ${mid}`);
    await db.run(`INSERT INTO gym_memberships (id, user_id, org_id, role, status, joined_at, created_at, updated_at, permissions_json) VALUES (?, ?, ?, 'MANAGER', 'ACTIVE', ?, ?, ?, ?)`,
      [`gm_${mid}`, mid, org, TS, TS, TS, perms]);
  }
  await user(db, org, `tr_${org}`, 'TRAINER', `Trainer ${org}`);
  await db.run('INSERT INTO trainers (user_id, org_id, max_clients) VALUES (?, ?, 50)', [`tr_${org}`, org]);
  await db.run(`INSERT INTO packages (id, org_id, name, amount, period_days) VALUES (?, ?, 'Monthly', 1000, 30)`, [`pkg_${org}`, org]);
  await db.run(`INSERT INTO packages (id, org_id, name, amount, period_days) VALUES (?, ?, 'One branch', 800, 30)`, [`pkg_sel_${org}`, org]);
  for (let n = 1; n <= 6; n++) {
    await user(db, org, `m${n}_${org}`, 'CLIENT', `Member ${n} ${org}`);
    await db.run(`INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?, ?, ?, ?)`, [`c${n}_${org}`, `m${n}_${org}`, org, TS]);
    const [start, end, status, life] = n === 4 ? ['2020-01-01', '2030-12-31', 'active', 'PENDING_PAYMENT']
      : n === 5 ? ['2020-01-01', '2025-01-31', 'expired', 'EXPIRED'] : ['2020-01-01', '2030-12-31', 'active', 'ACTIVE'];
    await db.run(`INSERT INTO subscriptions (id, org_id, client_id, package_id, plan_name, amount, start_date, end_date, status, lifecycle_status) VALUES (?, ?, ?, ?, 'Monthly', 1000, ?, ?, ?, ?)`,
      [`sub${n}_${org}`, org, `c${n}_${org}`, `pkg_${org}`, start, end, status, life]);
  }
}

/** Gym A with branches Andheri and Bandra, gym B with one, gym C with none. */
async function world(dbIn = null) {
  const db = dbIn || await freshDb();
  for (const org of ['A', 'B', 'C']) await seedGym(db, org);
  const mk = (org, name) => db.tx((t) => createBranch(t, { orgId: org, input: { name }, actor: OWNER(org) }), { orgId: org });
  const b = { andheri: await mk('A', 'Andheri'), bandra: await mk('A', 'Bandra'), other: await mk('B', 'Elsewhere') };
  invalidateOrgKindCache();
  return { db, b, tx: (fn, org = 'A') => db.tx(fn, { orgId: org }) };
}

const tokenFor = (sub, role, org) => jwt.sign({ sub, role, org, name: 'Tester' }, config.jwtSecret, { algorithm: JWT_ALGORITHM, expiresIn: '1h' });
const T = {
  owner: (o = 'A') => tokenFor(`owner_${o}`, 'GYM_OWNER', o),
  mgr: (o = 'A') => tokenFor(`mgr_${o}`, 'MANAGER', o),
  mgro: (o = 'A') => tokenFor(`mgro_${o}`, 'MANAGER', o),
  mgrx: (o = 'A') => tokenFor(`mgrx_${o}`, 'MANAGER', o),
  trainer: (o = 'A') => tokenFor(`tr_${o}`, 'TRAINER', o),
  member: (n = 1, o = 'A') => tokenFor(`m${n}_${o}`, 'CLIENT', o),
};

async function serve(t, w) {
  const app = express();
  app.set('db', w.db);
  app.use(express.json());
  app.use('/api/checkins', checkinsRoutes(w.db));
  app.use('/api/attendance', attendanceRoutes(w.db));
  app.use('/api/manager', managerRoutes(w.db));
  app.use('/api/admin', adminRoutes(w.db));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => res.status(500).json({ error: String(err?.message || err) }));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  return async (method, path, { token, body, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const type = res.headers.get('content-type') || '';
    return { status: res.status, body: type.includes('json') ? await res.json() : null, headers: res.headers };
  };
}

const count = async (db, sql, p = []) => Number((await db.q1(sql, p)).n);
const counts = async (db, clientId, org = 'A') => ({
  attendance: await count(db, 'SELECT COUNT(*) AS n FROM attendance WHERE org_id = ? AND client_id = ?', [org, clientId]),
  events: await count(db, `SELECT COUNT(*) AS n FROM access_events WHERE org_id = ? AND client_id = ?`, [org, clientId]),
  entries: await count(db, `SELECT COUNT(*) AS n FROM access_events WHERE org_id = ? AND client_id = ? AND event_type = 'ENTRY' AND processing_status = 'PROCESSED'`, [org, clientId]),
  denied: await count(db, `SELECT COUNT(*) AS n FROM access_events WHERE org_id = ? AND client_id = ? AND event_type = 'DENIED'`, [org, clientId]),
  open: await count(db, `SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE org_id = ? AND client_id = ? AND status = 'OPEN'`, [org, clientId]),
  ledger: await count(db, 'SELECT COUNT(*) AS n FROM qr_token_uses WHERE org_id = ? AND client_id = ?', [org, clientId]),
});
const auditCount = (db, action, org = 'A') => count(db, 'SELECT COUNT(*) AS n FROM gym_audit_logs WHERE org_id = ? AND action = ?', [org, action]);
const pass = (clientId, org = 'A', opts = {}) => signQr('MEMBER_PASS', { orgId: org, clientId, ...opts }).token;
const gymCode = (branchId, org = 'A', opts = {}) => signQr('GYM_CODE', { orgId: org, branchId, ...opts }).token;
const enableSelf = (w, org = 'A') => w.db.run('UPDATE gym_settings SET qr_self_checkin_enabled = 1 WHERE org_id = ?', [org]);
const requireDoc = (db, { org = 'A', flag = 'required_for_checkin', id = 'd1' } = {}) => db.run(
  `INSERT INTO gym_documents (id, org_id, kind, title, status, requirement, ${flag}, current_version_id, created_at, updated_at) VALUES (?, ?, 'WAIVER', 'Gym floor waiver', 'ACTIVE', 'ALL_MEMBERS', 1, ?, ?, ?)`,
  [id, org, `${id}_v1`, TS, TS]).then(() => db.run(
  `INSERT INTO gym_document_versions (id, org_id, document_id, version_number, format, body_text, content_sha256, status, created_at, updated_at) VALUES (?, ?, ?, 1, 'TEXT', 'Rules', ?, 'PUBLISHED', ?, ?)`,
  [`${id}_v1`, org, id, 'x'.repeat(64), TS, TS]));

/* ─────────────── unit: the codes ─────────────── */

test('codes: signed, short-lived, purpose-bound, and carry no personal data', () => {
  const { token, expiresAt } = signQr('MEMBER_PASS', { orgId: 'A', clientId: 'c1_A' });
  assert.match(token, /^SKQ1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.ok(Date.parse(expiresAt) - Date.now() <= MEMBER_PASS_TTL_SEC * 1000 + 1000);
  const v = verifyQr(token, 'MEMBER_PASS');
  assert.equal(v.ok, true);
  assert.equal(v.payload.clientId, 'c1_A');
  // Only opaque ids and times are inside: no name, phone, email or plan.
  const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
  assert.deepEqual(Object.keys(payload).sort(), ['c', 'e', 'i', 'j', 'o', 'p']);
  assert.ok(!/Member|@|98765|Monthly/.test(Buffer.from(token.split('.')[1], 'base64url').toString()));
  // Every code is unique, even issued in the same second.
  assert.notEqual(signQr('MEMBER_PASS', { orgId: 'A', clientId: 'c1_A' }).token, token);
});

test('codes: tampering, expiry, wrong kind, other QR formats and other keys are all refused', () => {
  const t = pass('c1_A');
  const [p, body, sig] = t.split('.');
  // Change one character of the payload (claim another member): signature fails.
  const forged = JSON.parse(Buffer.from(body, 'base64url').toString());
  forged.c = 'c2_A';
  assert.equal(verifyQr(`${p}.${Buffer.from(JSON.stringify(forged)).toString('base64url')}.${sig}`, 'MEMBER_PASS').code, 'qr_invalid');
  assert.equal(verifyQr(`${t.slice(0, -2)}xx`, 'MEMBER_PASS').code, 'qr_invalid');
  // Expired (beyond the 5 s leeway), and not yet valid.
  assert.equal(verifyQr(pass('c1_A', 'A', { at: sec() - 120 }), 'MEMBER_PASS').code, 'qr_expired');
  assert.equal(verifyQr(pass('c1_A', 'A', { at: sec() - 48 }), 'MEMBER_PASS').ok, true, 'inside the leeway');
  assert.equal(verifyQr(pass('c1_A', 'A', { at: sec() + 60 }), 'MEMBER_PASS').code, 'qr_invalid');
  // A member pass is not a gym code, and the other way round.
  assert.equal(verifyQr(t, 'GYM_CODE').code, 'qr_wrong_kind');
  assert.equal(verifyQr(gymCode('b1'), 'MEMBER_PASS').code, 'qr_wrong_kind');
  // The same body re-signed with the raw secret (how the trainer QR signs) or
  // with another kind's key is refused: the keys are domain-separated.
  const raw = crypto.createHmac('sha256', config.jwtSecret).update(`SKQ1.${body}`).digest('base64url');
  assert.equal(verifyQr(`SKQ1.${body}.${raw}`, 'MEMBER_PASS').code, 'qr_invalid');
  const gBody = Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(body, 'base64url').toString()), p: 'G' })).toString('base64url');
  assert.equal(verifyQr(`SKQ1.${gBody}.${sig}`, 'GYM_CODE').code, 'qr_invalid');
  // Other QR codes in this app.
  assert.equal(sniffQr('enr_abc123.secretsecret'), 'enrollment');
  assert.equal(verifyQr('enr_abc123.secretsecret', 'MEMBER_PASS').code, 'qr_unrecognised');
  const trainerLike = `${Buffer.from(JSON.stringify({ o: 'A', p: 'TRAINER_IN', e: sec() + 60, n: 'x' })).toString('base64url')}.sig`;
  assert.equal(verifyQr(trainerLike, 'GYM_CODE').code, 'qr_unrecognised');
  assert.equal(verifyQr('https://example.com/?x=1', 'GYM_CODE').code, 'qr_unrecognised');
  assert.equal(verifyQr('', 'GYM_CODE').code, 'qr_unrecognised');
  assert.equal(verifyQr(`SKQ1.${'a'.repeat(700)}.b`, 'GYM_CODE').code, 'qr_invalid');
  assert.equal(verifyQr('SKQ1.notjson.sig', 'GYM_CODE').code, 'qr_invalid');
});

/* ─────────────── schema ─────────────── */

test('migration: additive and idempotent; self check-in off by default; db-check and RLS cover it; rollback re-applies', async () => {
  const db = await freshDb();
  await seedGym(db, 'A');
  // Twice, as init-db would on every deploy.
  if (db.driver === 'sqlite') { db.raw.exec(schemaSql); applyGymOperationsSqlite(db.raw); } else { await db.exec(schemaSql); await applyGymOperationsPg((s) => db.exec(s)); }
  assert.equal(Number((await db.q1('SELECT qr_self_checkin_enabled AS v FROM gym_settings WHERE org_id = ?', ['A'])).v), 0, 'off until the owner turns it on');
  const required = buildRequired();
  for (const [t, c] of QR_CHECKIN_COLUMNS) assert.ok(required[t].includes(c), `${t}.${c}`);
  for (const t of QR_CHECKIN_TABLES) { assert.ok(required[t], t); assert.ok(rlsSql.includes(`ON ${t}`), `RLS on ${t}`); }
  // Rollback, then the migration applies cleanly again.
  if (db.driver === 'sqlite') {
    for (const s of QR_CHECKIN_ROLLBACK_SQLITE) db.raw.exec(s);
    assert.equal(db.raw.prepare(`SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'qr_token_uses'`).get().n, 0);
    db.raw.exec(schemaSql); applyGymOperationsSqlite(db.raw);
  } else {
    for (const s of QR_CHECKIN_ROLLBACK_PG) await db.exec(s);
    await db.exec(schemaSql); await applyGymOperationsPg((s) => db.exec(s));
  }
  assert.equal(Number((await db.q1('SELECT qr_self_checkin_enabled AS v FROM gym_settings WHERE org_id = ?', ['A'])).v), 0);
  assert.equal(await count(db, 'SELECT COUNT(*) AS n FROM qr_token_uses'), 0);
  // The manager permission catalogue gains checkin.override, off by default.
  assert.ok(!DEFAULT_MANAGER_PERMISSIONS.includes('checkin.override'));
});

/* ─────────────── method A: staff scan the member's personal code ─────────────── */

test('member pass: only a gym member gets one; fresh every time; never cached', async (t) => {
  const w = await world();
  const call = await serve(t, w);
  const a = await call('GET', '/checkins/mine/pass', { token: T.member(1) });
  assert.equal(a.status, 200);
  assert.equal(a.body.enabled, true);
  assert.equal(verifyQr(a.body.token, 'MEMBER_PASS').payload.clientId, 'c1_A');
  assert.equal(a.body.refreshInSec, 30);
  assert.equal(a.body.selfCheckinEnabled, false);
  assert.equal(a.headers.get('cache-control'), 'no-store');
  assert.equal(a.body.permitted.valid, true);
  const b = await call('GET', '/checkins/mine/pass', { token: T.member(1) });
  assert.notEqual(a.body.token, b.body.token);
  // Not a member of this gym (a staff account), and roles other than CLIENT.
  await w.db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES ('stray', 'A', 'stray@a.in', 'x', 'CLIENT', 'Stray', 1, ?)`, [TS]);
  assert.deepEqual((await call('GET', '/checkins/mine/pass', { token: tokenFor('stray', 'CLIENT', 'A') })).body, { enabled: false, reason: 'not_a_member' });
  assert.equal((await call('GET', '/checkins/mine/pass', { token: T.owner() })).status, 403);
  assert.equal((await call('GET', '/checkins/mine/pass')).status, 401);
});

test('staff scan: inspect shows who and why without recording; Admit records attendance and the access event once', async (t) => {
  const w = await world();
  const call = await serve(t, w);
  const code = pass('c1_A');
  const before = await counts(w.db, 'c1_A');
  const seen = await call('POST', '/checkins/inspect', { token: T.mgr(), body: { token: code, branchId: w.b.andheri.id } });
  assert.equal(seen.status, 200, JSON.stringify(seen.body));
  assert.equal(seen.body.member.name, 'Member 1 A');
  assert.equal(seen.body.member.phone, '•••• 3210', 'the phone is masked: enough to confirm, no more');
  assert.equal(seen.body.eligible, true);
  assert.deepEqual(seen.body.reasons, []);
  assert.equal(seen.body.alreadyInside, null);
  assert.equal(seen.body.canOverride, false, 'default managers cannot override');
  assert.deepEqual(await counts(w.db, 'c1_A'), before, 'inspecting writes nothing');

  const ok = await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: code, branchId: w.b.andheri.id } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.result, 'ADMITTED');
  assert.deepEqual(ok.body.branch, { id: w.b.andheri.id, name: 'Andheri' });
  const after = await counts(w.db, 'c1_A');
  assert.deepEqual(after, { attendance: 1, events: 1, entries: 1, denied: 0, open: 1, ledger: 1 });
  const ev = await w.db.q1(`SELECT * FROM access_events WHERE client_id = 'c1_A'`);
  assert.equal(ev.branch_id, w.b.andheri.id);
  assert.equal(ev.source, 'manual');
  assert.equal(ev.user_id, 'm1_A');
  assert.equal(ev.provider_id, null, 'no access provider is created: the gym’s crowd source is unchanged');
  assert.equal(JSON.parse(ev.payload_json).method, 'qr_staff');
  assert.equal(await auditCount(w.db, 'checkin.qr_admitted'), 1);
  assert.equal(await count(w.db, `SELECT COUNT(*) AS n FROM access_providers WHERE org_id = 'A'`), 0);

  // REPLAY: the same code again, to inspect or to admit.
  assert.equal((await call('POST', '/checkins/inspect', { token: T.mgr(), body: { token: code, branchId: w.b.andheri.id } })).body.code, 'qr_replayed');
  const again = await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: code, branchId: w.b.andheri.id } });
  assert.equal(again.status, 409);
  assert.equal(again.body.code, 'qr_replayed');
  assert.deepEqual(await counts(w.db, 'c1_A'), after, 'a replay changes nothing');

  // DUPLICATE: a fresh code, but the member is already inside.
  const dupSeen = await call('POST', '/checkins/inspect', { token: T.mgr(), body: { token: pass('c1_A'), branchId: w.b.andheri.id } });
  assert.ok(dupSeen.body.alreadyInside?.since);
  const dup = await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: pass('c1_A'), branchId: w.b.andheri.id } });
  assert.equal(dup.status, 200);
  assert.equal(dup.body.result, 'DUPLICATE');
  const d = await counts(w.db, 'c1_A');
  assert.equal(d.attendance, 1, 'no second attendance row');
  assert.equal(d.entries, 1, 'no second counted entry');
  assert.equal(d.open, 1, 'still one person inside');
  assert.equal(await count(w.db, `SELECT COUNT(*) AS n FROM access_events WHERE client_id = 'c1_A' AND processing_status = 'IGNORED_DUPLICATE'`), 1, 'the second scan is kept, as the access engine keeps every scan');

  // The same member at the other branch is a real arrival there.
  const elsewhere = await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: pass('c1_A'), branchId: w.b.bandra.id } });
  assert.equal(elsewhere.body.result, 'ADMITTED');
  assert.equal((await counts(w.db, 'c1_A')).attendance, 1, 'still one attendance row for the day');
});

test('staff scan: expired, tampered, other-gym and wrong-kind codes are refused with a clear reason', async (t) => {
  const w = await world();
  const call = await serve(t, w);
  const at = (token) => call('POST', '/checkins/inspect', { token: T.mgr(), body: { token, branchId: w.b.andheri.id } });
  const expired = await at(pass('c1_A', 'A', { at: sec() - 70 }));
  assert.equal(expired.status, 410);
  assert.equal(expired.body.code, 'qr_expired');
  assert.match(expired.body.error, /refresh/);
  const t1 = pass('c1_A');
  assert.equal((await at(`${t1.slice(0, -3)}abc`)).body.code, 'qr_invalid');
  // A member of gym B shows their code at gym A.
  const other = await at(pass('c1_B', 'B'));
  assert.equal(other.status, 403);
  assert.equal(other.body.code, 'qr_other_gym');
  assert.ok(!JSON.stringify(other.body).includes('Member 1 B'), 'nothing about the other gym’s member is revealed');
  // The gym's entrance code, an enrollment QR, junk.
  assert.equal((await at(gymCode(w.b.andheri.id))).body.code, 'qr_wrong_kind');
  assert.equal((await at('enr_tok_1.abcdef')).body.code, 'qr_unrecognised');
  assert.equal((await at('x'.repeat(601))).status, 422, 'oversized input fails validation');
  // A decision is allowed a short grace after the code expires (staff were
  // looking at it); long after, it is refused.
  assert.equal((await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: pass('c2_A', 'A', { at: sec() - 70 }), branchId: w.b.andheri.id } })).status, 201);
  assert.equal((await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: pass('c3_A', 'A', { at: sec() - 600 }), branchId: w.b.andheri.id } })).body.code, 'qr_expired');
  for (const c of ['c1_A', 'c3_A']) assert.equal((await counts(w.db, c)).events, 0);
});

test('staff scan: awaiting payment, expired membership, restricted branch and unsigned waiver are refused by the shared eligibility service', async (t) => {
  const w = await world();
  const call = await serve(t, w);
  const look = async (clientId, branchId) => (await call('POST', '/checkins/inspect', { token: T.mgr(), body: { token: pass(clientId), branchId } })).body;
  const codesOf = (b) => b.reasons.map((r) => r.code);
  assert.deepEqual(codesOf(await look('c4_A', w.b.andheri.id)), ['PAYMENT_PENDING']);
  assert.deepEqual(codesOf(await look('c5_A', w.b.andheri.id)), ['MEMBERSHIP_EXPIRED']);
  // A one-branch plan (Feature 3): Andheri yes, Bandra no.
  await w.tx((x) => setPlanBranchAccess(x, { orgId: 'A', packageId: 'pkg_sel_A', access: 'SELECTED', branchIds: [w.b.andheri.id], actor: OWNER() }));
  await w.db.run(`UPDATE subscriptions SET end_date = '2025-12-31' WHERE id = 'sub6_A'`);
  await w.db.run(`INSERT INTO subscriptions (id, org_id, client_id, package_id, plan_name, amount, start_date, end_date, status, lifecycle_status) VALUES ('sold6', 'A', 'c6_A', 'pkg_sel_A', 'One branch', 800, '2026-01-01', '2030-12-31', 'active', 'ACTIVE')`);
  assert.equal((await look('c6_A', w.b.andheri.id)).eligible, true);
  const bandra = await look('c6_A', w.b.bandra.id);
  assert.deepEqual(codesOf(bandra), ['BRANCH_NOT_INCLUDED']);
  assert.match(bandra.reasons[0].message, /does not include Bandra\. It covers Andheri/);
  // A document required for CHECK-IN (one required only for booking does not count).
  await requireDoc(w.db, { flag: 'required_for_booking', id: 'dbook' });
  assert.equal((await look('c2_A', w.b.andheri.id)).eligible, true, 'a booking-only document does not stop check-in');
  await requireDoc(w.db, { id: 'dcheck' });
  const doc = await look('c2_A', w.b.andheri.id);
  assert.deepEqual(codesOf(doc), ['DOCUMENTS_PENDING']);
  assert.match(doc.reasons[0].message, /Gym floor waiver/);

  // Admit refuses, records nothing and does not use up the code, so staff can still decide.
  const code = pass('c4_A');
  const no = await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: code, branchId: w.b.andheri.id } });
  assert.equal(no.status, 403);
  assert.equal(no.body.code, 'not_eligible');
  // Every reason that applies: unpaid, and the check-in waiver added above.
  assert.deepEqual(no.body.reasons.map((r) => r.code), ['PAYMENT_PENDING', 'DOCUMENTS_PENDING']);
  assert.deepEqual(await counts(w.db, 'c4_A'), { attendance: 0, events: 0, entries: 0, denied: 0, open: 0, ledger: 0 });
  // Override needs the permission AND a reason.
  assert.equal((await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: code, branchId: w.b.andheri.id, override: { reason: 'Paying now' } } })).body.code, 'override_forbidden');
  assert.equal((await call('POST', '/checkins/admit', { token: T.mgro(), body: { token: code, branchId: w.b.andheri.id, override: { reason: '' } } })).status, 422);
  const over = await call('POST', '/checkins/admit', { token: T.mgro(), body: { token: code, branchId: w.b.andheri.id, override: { reason: 'Paying at the desk now' } } });
  assert.equal(over.status, 201, JSON.stringify(over.body));
  assert.equal(over.body.result, 'OVERRIDDEN');
  assert.equal(await auditCount(w.db, 'checkin.qr_override'), 1);
  const log = await w.db.q1(`SELECT after_json FROM gym_audit_logs WHERE action = 'checkin.qr_override'`);
  assert.match(log.after_json, /Paying at the desk now/);
  assert.match(log.after_json, /PAYMENT_PENDING/);
  assert.match(log.after_json, /DOCUMENTS_PENDING/);

  // Deny: the code is used up, a refused entry is logged, audited.
  const denyCode = pass('c5_A');
  const den = await call('POST', '/checkins/deny', { token: T.mgr(), body: { token: denyCode, branchId: w.b.andheri.id, reason: 'Membership ended' } });
  assert.equal(den.status, 200);
  assert.equal(den.body.result, 'DENIED');
  assert.deepEqual(await counts(w.db, 'c5_A'), { attendance: 0, events: 1, entries: 0, denied: 1, open: 0, ledger: 1 });
  assert.equal(await auditCount(w.db, 'checkin.qr_denied'), 1);
  assert.equal((await call('POST', '/checkins/admit', { token: T.mgro(), body: { token: denyCode, branchId: w.b.andheri.id, override: { reason: 'Changed my mind' } } })).body.code, 'qr_replayed');
});

test('staff permissions: checkin.record to scan, override separately, branch scope respected, members and other gyms kept out', async (t) => {
  const w = await world();
  const call = await serve(t, w);
  const body = { token: pass('c1_A'), branchId: w.b.andheri.id };
  assert.equal((await call('POST', '/checkins/inspect', { token: T.mgrx(), body })).status, 403, 'no checkin.record');
  assert.equal((await call('GET', '/checkins', { token: T.mgrx() })).status, 403);
  assert.equal((await call('POST', '/checkins/inspect', { token: T.member(2), body })).status, 403, 'a member cannot use the staff scanner');
  assert.equal((await call('POST', '/checkins/admit', { token: T.trainer(), body })).status, 403, 'nor can a trainer');
  // A gym with branches: the branch must be named, and must be this gym's.
  assert.equal((await call('POST', '/checkins/inspect', { token: T.mgr(), body: { token: pass('c1_A') } })).body.code, 'branch_required');
  assert.equal((await call('POST', '/checkins/inspect', { token: T.mgr(), body: { token: pass('c1_A'), branchId: w.b.other.id } })).body.code, 'branch_not_found');
  // A manager limited to Andheri (Feature 3, D2) cannot check members in at Bandra.
  await w.db.run(`INSERT INTO manager_branch_scopes (org_id, membership_id, branch_id) VALUES ('A', 'gm_mgr_A', ?)`, [w.b.andheri.id]);
  assert.equal((await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: pass('c1_A'), branchId: w.b.bandra.id } })).body.code, 'branch_out_of_scope');
  assert.equal((await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: pass('c1_A'), branchId: w.b.andheri.id } })).status, 201);
  // Gym B's owner holding gym A's code.
  assert.equal((await call('POST', '/checkins/admit', { token: T.owner('B'), body: { token: pass('c2_A'), branchId: w.b.other.id } })).body.code, 'qr_other_gym');
  assert.equal((await counts(w.db, 'c2_A')).events, 0);
  // The desk's list: today's QR check-ins, only this gym's, only in scope.
  const list = await call('GET', '/checkins', { token: T.owner() });
  assert.equal(list.status, 200);
  assert.equal(list.body.recent.length, 1);
  assert.equal(list.body.recent[0].member.name, 'Member 1 A');
  assert.equal(list.body.recent[0].outcome, 'CHECKED_IN');
  assert.equal(list.body.canChangeSettings, true);
  assert.equal((await call('GET', '/checkins', { token: T.owner('B') })).body.recent.length, 0);
});

/* ─────────────── method B: members scan the gym's entrance code ─────────────── */

test('self check-in: off by default; only the owner turns it on (audited); the entrance code is staff-only', async (t) => {
  const w = await world();
  const call = await serve(t, w);
  const disp = await call('GET', `/checkins/display-code?branchId=${w.b.andheri.id}`, { token: T.mgr() });
  assert.equal(disp.status, 409);
  assert.equal(disp.body.code, 'self_checkin_disabled');
  const self = await call('POST', '/checkins/mine/self', { token: T.member(1), body: { code: gymCode(w.b.andheri.id) } });
  assert.equal(self.status, 403);
  assert.equal(self.body.code, 'self_checkin_disabled', 'even a validly signed code is refused while it is off');
  assert.equal((await counts(w.db, 'c1_A')).events, 0);

  assert.equal((await call('PUT', '/checkins/settings', { token: T.mgr(), body: { selfCheckinEnabled: true } })).body.code, 'owner_only');
  const on = await call('PUT', '/checkins/settings', { token: T.owner(), body: { selfCheckinEnabled: true } });
  assert.deepEqual(on.body, { selfCheckinEnabled: true });
  assert.equal(await auditCount(w.db, 'checkin.self_enabled'), 1);
  assert.equal((await call('GET', '/checkins/settings', { token: T.owner() })).body.selfCheckinEnabled, true);
  assert.equal((await call('GET', '/checkins/settings', { token: T.owner('B') })).body.selfCheckinEnabled, false, 'other gyms unaffected');

  const code = await call('GET', `/checkins/display-code?branchId=${w.b.andheri.id}`, { token: T.mgr() });
  assert.equal(code.status, 200);
  assert.equal(code.headers.get('cache-control'), 'no-store');
  assert.equal(code.body.refreshInSec, 15);
  assert.deepEqual(code.body.branch, { id: w.b.andheri.id, name: 'Andheri' });
  assert.equal(verifyQr(code.body.token, 'GYM_CODE').payload.branchId, w.b.andheri.id);
  assert.equal((await call('GET', '/checkins/display-code', { token: T.mgr() })).body.code, 'branch_required');
  assert.equal((await call('GET', `/checkins/display-code?branchId=${w.b.andheri.id}`, { token: T.member(1) })).status, 403, 'members cannot mint entrance codes');
  assert.equal((await call('GET', `/checkins/display-code?branchId=${w.b.andheri.id}`, { token: T.mgrx() })).status, 403);

  await call('PUT', '/checkins/settings', { token: T.owner(), body: { selfCheckinEnabled: false } });
  assert.equal(await auditCount(w.db, 'checkin.self_disabled'), 1);
  assert.equal((await call('POST', '/checkins/mine/self', { token: T.member(1), body: { code: code.body.token } })).body.code, 'self_checkin_disabled');
});

test('self check-in: records attendance and the access event; replay and duplicate scans count once', async (t) => {
  const w = await world();
  const call = await serve(t, w);
  await enableSelf(w);
  const code = gymCode(w.b.andheri.id);
  const ok = await call('POST', '/checkins/mine/self', { token: T.member(1), body: { code } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  assert.equal(ok.body.result, 'CHECKED_IN');
  assert.deepEqual(ok.body.branch, { id: w.b.andheri.id, name: 'Andheri' });
  const after = await counts(w.db, 'c1_A');
  assert.deepEqual(after, { attendance: 1, events: 1, entries: 1, denied: 0, open: 1, ledger: 1 });
  assert.equal(JSON.parse((await w.db.q1(`SELECT payload_json FROM access_events WHERE client_id = 'c1_A'`)).payload_json).method, 'qr_self');
  // The access engine audits manual events, so every self check-in has an audit row.
  assert.equal(await count(w.db, `SELECT COUNT(*) AS n FROM access_audit_logs WHERE org_id = 'A' AND action = 'access.event.manual'`), 1);

  // The same code again: replayed, nothing changes.
  const replay = await call('POST', '/checkins/mine/self', { token: T.member(1), body: { code } });
  assert.equal(replay.status, 409);
  assert.equal(replay.body.code, 'qr_replayed');
  assert.deepEqual(await counts(w.db, 'c1_A'), after);
  // The same code is still good for the next member in the queue.
  assert.equal((await call('POST', '/checkins/mine/self', { token: T.member(2), body: { code } })).body.result, 'CHECKED_IN');
  // A fresh code, already inside: told so, counted once.
  const dup = await call('POST', '/checkins/mine/self', { token: T.member(1), body: { code: gymCode(w.b.andheri.id) } });
  assert.equal(dup.status, 200);
  assert.equal(dup.body.result, 'DUPLICATE');
  const d = await counts(w.db, 'c1_A');
  assert.equal(d.attendance, 1);
  assert.equal(d.entries, 1);
  assert.equal(d.open, 1);
  // The member's own history.
  const mine = await call('GET', '/checkins/mine/pass', { token: T.member(1) });
  assert.deepEqual(mine.body.recent.map((r) => r.outcome), ['DUPLICATE', 'CHECKED_IN']);
  assert.equal(mine.body.selfCheckinEnabled, true);
});

test('self check-in: expired, tampered, other-gym and member codes refused; ineligible members and closed branches refused and logged', async (t) => {
  const w = await world();
  const call = await serve(t, w);
  await enableSelf(w);
  await enableSelf(w, 'B');
  const self = (n, code, org = 'A') => call('POST', '/checkins/mine/self', { token: T.member(n, org), body: { code } });
  assert.equal((await self(1, gymCode(w.b.andheri.id, 'A', { at: sec() - 70 }))).body.code, 'qr_expired');
  const good = gymCode(w.b.andheri.id);
  assert.equal((await self(1, `${good.slice(0, -3)}zzz`)).body.code, 'qr_invalid');
  // A photo of gym B's entrance code, sent to a member of gym A.
  const other = await self(1, gymCode(w.b.other.id, 'B'));
  assert.equal(other.status, 403);
  assert.equal(other.body.code, 'qr_other_gym');
  // A member scanning someone's personal code, or the trainer's.
  assert.equal((await self(1, pass('c2_A'))).body.code, 'qr_wrong_kind');
  assert.equal((await self(1, 'enr_tok_1.secret')).body.code, 'qr_unrecognised');
  assert.equal((await counts(w.db, 'c1_A')).events, 0, 'none of that recorded anything');

  // A member awaiting payment, and one whose membership ended: refused, and the refusal is logged.
  const pay = await self(4, gymCode(w.b.andheri.id));
  assert.equal(pay.status, 403);
  assert.equal(pay.body.code, 'not_eligible');
  assert.equal(pay.body.result, 'REFUSED');
  assert.deepEqual(pay.body.reasons.map((r) => r.code), ['PAYMENT_PENDING']);
  assert.deepEqual(await counts(w.db, 'c4_A'), { attendance: 0, events: 1, entries: 0, denied: 1, open: 0, ledger: 1 });
  assert.deepEqual((await self(5, gymCode(w.b.andheri.id))).body.reasons.map((r) => r.code), ['MEMBERSHIP_EXPIRED']);
  // A restricted branch (Feature 3).
  await w.tx((x) => setPlanBranchAccess(x, { orgId: 'A', packageId: 'pkg_sel_A', access: 'SELECTED', branchIds: [w.b.andheri.id], actor: OWNER() }));
  await w.db.run(`UPDATE subscriptions SET end_date = '2025-12-31' WHERE id = 'sub6_A'`);
  await w.db.run(`INSERT INTO subscriptions (id, org_id, client_id, package_id, plan_name, amount, start_date, end_date, status, lifecycle_status) VALUES ('sold6', 'A', 'c6_A', 'pkg_sel_A', 'One branch', 800, '2026-01-01', '2030-12-31', 'active', 'ACTIVE')`);
  const restricted = await self(6, gymCode(w.b.bandra.id));
  assert.deepEqual(restricted.body.reasons.map((r) => r.code), ['BRANCH_NOT_INCLUDED']);
  assert.equal((await self(6, gymCode(w.b.andheri.id))).body.result, 'CHECKED_IN');
  // An unsigned waiver required for check-in.
  await requireDoc(w.db);
  const doc = await self(3, gymCode(w.b.andheri.id));
  assert.deepEqual(doc.body.reasons.map((r) => r.code), ['DOCUMENTS_PENDING']);
  assert.equal((await counts(w.db, 'c3_A')).attendance, 0);
  // The desk sees refusals alongside check-ins.
  const list = (await call('GET', '/checkins', { token: T.owner() })).body.recent;
  assert.ok(list.some((r) => r.outcome === 'REFUSED' && r.reasons.includes('PAYMENT_PENDING') && r.method === 'qr_self'));
  assert.ok(list.some((r) => r.outcome === 'CHECKED_IN' && r.member.id === 'c6_A'));
  // A code shown at a branch that has since closed.
  const early = gymCode(w.b.bandra.id);
  await w.db.run(`UPDATE branches SET status = 'INACTIVE' WHERE id = ?`, [w.b.bandra.id]);
  const closed = await self(1, early);
  assert.equal(closed.status, 403);
  assert.equal(closed.body.result, 'REFUSED');
  assert.ok(closed.body.reasons.some((r) => r.code === 'BRANCH_INACTIVE'));
});

test('a gym without branches: both methods work with no branch, as before branches existed', async (t) => {
  const w = await world();
  const call = await serve(t, w);
  await enableSelf(w, 'C');
  const disp = await call('GET', '/checkins/display-code', { token: T.owner('C') });
  assert.equal(disp.status, 200);
  assert.equal(disp.body.branch, null);
  assert.equal((await call('POST', '/checkins/mine/self', { token: T.member(1, 'C'), body: { code: disp.body.token } })).body.result, 'CHECKED_IN');
  const staff = await call('POST', '/checkins/admit', { token: T.owner('C'), body: { token: pass('c2_C', 'C') } });
  assert.equal(staff.body.result, 'ADMITTED');
  assert.equal((await w.db.q1(`SELECT branch_id FROM access_events WHERE client_id = 'c2_C'`)).branch_id, null);
});

/* ─────────────── consistency and regressions ─────────────── */

test('attendance and access events agree: one attendance row per member per day, one counted entry per arrival', async (t) => {
  const w = await world();
  const call = await serve(t, w);
  await enableSelf(w);
  for (const n of [1, 2, 3]) await call('POST', '/checkins/mine/self', { token: T.member(n), body: { code: gymCode(w.b.andheri.id) } });
  for (const n of [1, 2, 3]) await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: pass(`c${n}_A`), branchId: w.b.andheri.id } }); // duplicates
  await call('POST', '/checkins/mine/self', { token: T.member(4), body: { code: gymCode(w.b.andheri.id) } }); // refused
  const att = await w.db.q(`SELECT client_id, COUNT(*) AS n FROM attendance WHERE org_id = 'A' GROUP BY client_id ORDER BY client_id`);
  assert.deepEqual(att.map((r) => [r.client_id, Number(r.n)]), [['c1_A', 1], ['c2_A', 1], ['c3_A', 1]]);
  const entries = await w.db.q(`SELECT client_id FROM access_events WHERE org_id = 'A' AND event_type = 'ENTRY' AND processing_status = 'PROCESSED' ORDER BY client_id`);
  assert.deepEqual(entries.map((r) => r.client_id), ['c1_A', 'c2_A', 'c3_A'], 'every attendance row has exactly one counted entry');
  assert.equal(await count(w.db, `SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE org_id = 'A' AND status = 'OPEN'`), 3);
  assert.equal(await count(w.db, `SELECT COUNT(*) AS n FROM access_events WHERE org_id = 'A' AND event_type = 'DENIED'`), 1);
  assert.equal(await count(w.db, `SELECT COUNT(*) AS n FROM attendance WHERE client_id = 'c4_A'`), 0, 'a refused member has no attendance');
});

/* ─────────────── one attendance row per member per day (audit fix 1) ─────────────── */

const attRows = (db, clientId, org = 'A') => count(db, 'SELECT COUNT(*) AS n FROM attendance WHERE org_id = ? AND client_id = ?', [org, clientId]);
const indexExists = async (db) => (db.driver === 'sqlite'
  ? !!(await db.q1(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'uq_attendance_member_day'`))
  : !!(await db.q1(`SELECT indexname FROM pg_indexes WHERE indexname = 'uq_attendance_member_day' AND schemaname = current_schema()`)));

test('attendance: desk, QR and the owner screen share one writer; any order gives one row per member per day', async (t) => {
  const w = await world();
  const call = await serve(t, w);
  assert.equal(await indexExists(w.db), true, 'a clean database gets the unique index');
  // Desk first, then a QR admit: one row, QR reports "already".
  const d1 = await call('POST', '/manager/members/c1_A/checkin', { token: T.mgr() });
  assert.equal(d1.status, 201, JSON.stringify(d1.body));
  const q1 = await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: pass('c1_A'), branchId: w.b.andheri.id } });
  assert.equal(q1.status, 201, JSON.stringify(q1.body));
  assert.equal(await attRows(w.db, 'c1_A'), 1);
  // QR first, then the desk: the desk says already checked in.
  await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: pass('c2_A'), branchId: w.b.andheri.id } });
  const d2 = await call('POST', '/manager/members/c2_A/checkin', { token: T.mgr() });
  assert.equal(d2.status, 200);
  assert.equal(d2.body.already, true);
  assert.equal(await attRows(w.db, 'c2_A'), 1);
  // The owner's attendance screen: absent then present again updates the same row.
  for (const present of [false, true, true]) {
    const r = await call('POST', '/admin/attendance', { token: T.owner(), body: { client_id: 'c2_A', present } });
    assert.equal(r.status, 201, JSON.stringify(r.body));
  }
  assert.equal(await attRows(w.db, 'c2_A'), 1);
  assert.equal(Number((await w.db.q1(`SELECT present FROM attendance WHERE client_id = 'c2_A'`)).present), 1);
  // Marking yesterday is a different day: its own row.
  const yday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  await call('POST', '/admin/attendance', { token: T.owner(), body: { client_id: 'c2_A', present: true, date: yday } });
  assert.equal(await attRows(w.db, 'c2_A'), 2);
  // The database refuses a second row for the same member and day outright.
  const day = (await w.db.q1(`SELECT date FROM attendance WHERE client_id = 'c1_A'`)).date;
  await assert.rejects(w.db.run(`INSERT INTO attendance (id, org_id, client_id, date, present) VALUES ('att_dupe', 'A', 'c1_A', ?, 1)`, [day]), /unique|UNIQUE|duplicate/);
  // The helper itself: idempotent, reports what it did, and is per gym.
  const again = await w.tx((tx) => markMemberAttendance(tx, { orgId: 'A', clientId: 'c3_A', day }));
  assert.deepEqual(again, { already: false, created: true });
  assert.deepEqual(await w.tx((tx) => markMemberAttendance(tx, { orgId: 'A', clientId: 'c3_A', day })), { already: true, created: false });
  assert.deepEqual(await w.tx((tx) => markMemberAttendance(tx, { orgId: 'B', clientId: 'c3_B', day }), 'B'), { already: false, created: true });
});

test('attendance migration: the unique index is skipped (nothing changed) when existing data already has duplicates', async () => {
  const db = await freshDb();
  await seedGym(db, 'A');
  // Production-style data from before the fix: a duplicate member-day.
  const drop = db.driver === 'sqlite' ? (s) => db.raw.exec(s) : (s) => db.exec(s);
  await drop(ATTENDANCE_UNIQUE_ROLLBACK);
  for (const [i, present] of [['att_old1', 1], ['att_old2', 0], ['att_old3', 1]]) {
    await db.run(`INSERT INTO attendance (id, org_id, client_id, date, present) VALUES (?, 'A', 'c1_A', '2025-06-01', ?)`, [i, present]);
  }
  await db.run(`INSERT INTO attendance (id, org_id, client_id, date, present) VALUES ('att_ok', 'A', 'c2_A', '2025-06-01', 1)`);
  const before = await db.q(`SELECT id, present FROM attendance ORDER BY id`);
  const logs = [];
  const res = db.driver === 'sqlite'
    ? ensureAttendanceUniqueSqlite(db.raw, (m) => logs.push(m))
    : await ensureAttendanceUniquePg((s) => db.q(s), (m) => logs.push(m));
  assert.deepEqual(res, { created: false, duplicates: 1 });
  assert.match(logs.join('\n'), /1 member-day\(s\).*NOT created \(no data was changed\)/);
  assert.equal(await indexExists(db), false);
  assert.deepEqual(await db.q(`SELECT id, present FROM attendance ORDER BY id`), before, 'existing rows untouched');
  // The writer still works on such data: it updates the first row, adds none.
  const day = '2025-06-01';
  const r = await db.tx((tx) => markMemberAttendance(tx, { orgId: 'A', clientId: 'c1_A', day }), { orgId: 'A' });
  assert.equal(r.created, false);
  assert.equal(await attRows(db, 'c1_A'), 3);
  // Once the gym has cleaned up by hand, the next init-db adds the index.
  await db.run(`DELETE FROM attendance WHERE id IN ('att_old2', 'att_old3')`);
  const res2 = db.driver === 'sqlite' ? ensureAttendanceUniqueSqlite(db.raw, () => {}) : await ensureAttendanceUniquePg((s) => db.q(s), () => {});
  assert.deepEqual(res2, { created: true, duplicates: 0 });
  assert.equal(await indexExists(db), true);
});

/* ─────────────── live occupancy at a gym with a door feed (audit fix 2) ─────────────── */

async function doorFeed(w, org = 'A') {
  await w.db.run(`INSERT INTO access_providers (id, org_id, provider_key, display_name, status, created_at, updated_at) VALUES (?, ?, 'generic_webhook', 'Main door', 'ACTIVE', ?, ?)`, [`door_${org}`, org, TS, TS]);
  for (const n of [1, 2, 3]) {
    await w.db.run(`INSERT INTO access_member_mappings (id, org_id, user_id, client_id, provider_id, external_user_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [`map${n}_${org}`, org, `m${n}_${org}`, `c${n}_${org}`, `door_${org}`, `card${n}`, TS, TS]);
  }
}
const door = (w, type, n, branchId, org = 'A') => w.tx((tx) => ingestAccessEvent(tx, {
  orgId: org, providerId: `door_${org}`, externalUserId: `card${n}`, branchId, eventType: type,
  occurredAt: new Date().toISOString(), verificationStatus: 'verified', source: 'webhook',
}), org);

test('live occupancy: at a door-feed gym QR admissions keep attendance but do not add people the door will never let out', async (t) => {
  const w = await world();
  const call = await serve(t, w);
  await enableSelf(w);
  await doorFeed(w);
  const inside = () => liveOccupancy(w.db, 'A');
  // Member 1 comes through the door: the door counts them.
  assert.equal((await door(w, 'ENTRY', 1, w.b.andheri.id)).outcome, 'entered');
  assert.equal(await inside(), 1);
  // Member 2 is admitted by QR at the desk, member 3 checks themselves in.
  const a = await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: pass('c2_A'), branchId: w.b.andheri.id } });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal(a.body.result, 'ADMITTED');
  const sc = await call('POST', '/checkins/mine/self', { token: T.member(3), body: { code: gymCode(w.b.andheri.id) } });
  assert.equal(sc.body.result, 'CHECKED_IN');
  // The door's figure is unchanged everywhere it is read...
  assert.equal(await inside(), 1, 'live occupancy is the door\'s count');
  assert.deepEqual((await occupancyByBranch(w.db, 'A')).map((r) => [r.branch_id, Number(r.occupancy)]), [[w.b.andheri.id, 1]]);
  const crowd = await liveCrowd(w.db, 'A', 'Asia/Kolkata', null, { showExactCount: true });
  assert.equal(crowd.source, 'access_control');
  assert.equal(crowd.current, 1);
  const recent = await w.db.q(`SELECT event_type, affected_occupancy, processing_status, occurred_at, source FROM access_events WHERE org_id = 'A'`);
  assert.equal(tallyToday(recent, 'UTC').entries, 1, 'today\'s door entries are door entries');
  // ...while attendance and the QR history are all there.
  for (const c of ['c2_A', 'c3_A']) {
    assert.equal(await attRows(w.db, c), 1);
    const k = await counts(w.db, c);
    assert.equal(k.entries, 1, 'the QR arrival is recorded as an entry event');
    assert.equal(k.open, 0, 'and leaves no open presence session');
  }
  const closed = await w.db.q1(`SELECT closure_reason, confidence, exited_at FROM gym_presence_sessions WHERE client_id = 'c2_A'`);
  assert.deepEqual({ ...closed }, { closure_reason: 'unknown', confidence: 'estimated', exited_at: null });
  const hist = await call('GET', '/checkins', { token: T.mgr() });
  assert.deepEqual(hist.body.recent.map((e) => e.outcome).sort(), ['CHECKED_IN', 'CHECKED_IN']);
  // A second scan of the same arrival is still a duplicate, and adds nothing.
  const again = await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: pass('c2_A'), branchId: w.b.andheri.id } });
  assert.equal(again.body.result, 'DUPLICATE');
  const ins = await call('POST', '/checkins/inspect', { token: T.mgr(), body: { token: pass('c2_A'), branchId: w.b.andheri.id } });
  assert.ok(ins.body.alreadyInside, JSON.stringify(ins.body));
  assert.equal((await counts(w.db, 'c2_A')).events, 1);
  // A member the door already counted who also shows a QR code: the door's
  // session is left alone, and the QR scan is a duplicate.
  const d1 = await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: pass('c1_A'), branchId: w.b.andheri.id } });
  assert.equal(d1.body.result, 'DUPLICATE');
  assert.equal(await inside(), 1);
  // The QR-admitted member then badges through the door: counted as usual,
  // and let out by the door as usual. Door behaviour is unchanged.
  assert.equal((await door(w, 'ENTRY', 2, w.b.andheri.id)).outcome, 'entered');
  assert.equal(await inside(), 2);
  assert.equal((await door(w, 'EXIT', 2, w.b.andheri.id)).outcome, 'exited');
  assert.equal((await door(w, 'EXIT', 1, w.b.andheri.id)).outcome, 'exited');
  assert.equal(await inside(), 0);
});

test('live occupancy: a gym without a door feed is unchanged (QR opens a presence session; the crowd figure comes from the manual log)', async (t) => {
  const w = await world();
  const call = await serve(t, w);
  await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: pass('c1_A'), branchId: w.b.andheri.id } });
  assert.equal((await counts(w.db, 'c1_A')).open, 1);
  assert.equal(Number((await w.db.q1(`SELECT affected_occupancy AS n FROM access_events WHERE client_id = 'c1_A'`)).n), 1);
  const crowd = await liveCrowd(w.db, 'A', 'Asia/Kolkata', null, { showExactCount: true });
  assert.notEqual(crowd.source, 'access_control', 'no provider: the manual log is the crowd source, as before');
  // Gym B with its own door feed does not change gym A's behaviour.
  await doorFeed(w, 'B');
  await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: pass('c2_A'), branchId: w.b.andheri.id } });
  assert.equal((await counts(w.db, 'c2_A')).open, 1);
});

/* ─────────────── entrance screens: a display-only key (audit fix 3) ─────────────── */

test('entrance screen: a display key returns only the entrance code for its branch, and works nowhere else', async (t) => {
  const w = await world();
  const call = await serve(t, w);
  await enableSelf(w);
  // Some activity, so there are member names that must NOT leak.
  await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: pass('c1_A'), branchId: w.b.andheri.id } });
  const made = await call('POST', '/checkins/displays', { token: T.mgr(), body: { branchId: w.b.andheri.id, label: 'Front door' } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  assert.equal(made.headers.get('cache-control'), 'no-store');
  const key = made.body.key;
  assert.match(key, /^SKD1\.A\.dsp_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/);
  // Only a hash is stored, never the secret.
  const row = await w.db.q1('SELECT * FROM checkin_displays WHERE id = ?', [made.body.display.id]);
  assert.ok(!JSON.stringify(row).includes(key.split('.')[3]));
  assert.equal(await auditCount(w.db, 'checkin.display_created'), 1);
  // The listing never shows the key again.
  const list = await call('GET', '/checkins/displays', { token: T.mgr() });
  assert.deepEqual(list.body.displays.map((d) => [d.label, d.branch.name]), [['Front door', 'Andheri']]);
  assert.ok(!JSON.stringify(list.body).includes('SKD1'));

  // The screen: no login, just the key. A fresh signed entrance code for ITS branch.
  const code = await call('GET', '/checkins/display/code', { headers: { 'x-display-key': key } });
  assert.equal(code.status, 200, JSON.stringify(code.body));
  assert.equal(code.headers.get('cache-control'), 'no-store');
  assert.deepEqual(Object.keys(code.body).sort(), ['branch', 'expiresAt', 'gym', 'refreshInSec', 'token']);
  assert.deepEqual(code.body.branch, { name: 'Andheri' });
  assert.equal(verifyQr(code.body.token, 'GYM_CODE').payload.branchId, w.b.andheri.id);
  assert.ok(!/Member|Manager|Owner|98765|@/.test(JSON.stringify(code.body)), 'no names, phones or emails');
  // A member scans it: a normal self check-in.
  const self = await call('POST', '/checkins/mine/self', { token: T.member(2), body: { code: code.body.token } });
  assert.equal(self.body.result, 'CHECKED_IN');

  // The key is NOT a login: every other route refuses it, as a bearer token or as the header.
  for (const [method, path] of [['GET', '/checkins'], ['GET', '/checkins/display-code'], ['GET', '/checkins/displays'], ['POST', '/checkins/inspect'],
    ['GET', '/manager/checkins'], ['GET', '/manager/members'], ['GET', '/checkins/mine/pass']]) {
    const asBearer = await fetchWithBearer(call, method, path, key);
    assert.equal(asBearer.status, 401, `${method} ${path} with the key as a bearer token`);
    const asHeader = await call(method, path, { headers: { 'x-display-key': key } });
    assert.equal(asHeader.status, 401, `${method} ${path} with the key as the display header`);
  }

  // Tampered, truncated, another gym's id, garbage: refused alike.
  const [p, org, did, secret] = key.split('.');
  for (const bad of [`${p}.${org}.${did}.${secret.slice(0, -1)}x`, `${p}.B.${did}.${secret}`, `${p}.${org}.dsp_nope.${secret}`, 'nonsense', '', `${p}.${org}.${did}`]) {
    const r = await call('GET', '/checkins/display/code', { headers: { 'x-display-key': bad } });
    assert.equal(r.status, 401, bad);
    assert.equal(r.body.code, 'display_invalid');
  }

  // Self check-in off: the screen says so (and gets no code); on again: back.
  await w.db.run('UPDATE gym_settings SET qr_self_checkin_enabled = 0 WHERE org_id = ?', ['A']);
  assert.equal((await call('GET', '/checkins/display/code', { headers: { 'x-display-key': key } })).body.code, 'self_checkin_disabled');
  await enableSelf(w);
  // The branch closes: refused.
  await w.db.run(`UPDATE branches SET status = 'INACTIVE' WHERE id = ?`, [w.b.andheri.id]);
  assert.equal((await call('GET', '/checkins/display/code', { headers: { 'x-display-key': key } })).body.code, 'branch_inactive');
  await w.db.run(`UPDATE branches SET status = 'ACTIVE' WHERE id = ?`, [w.b.andheri.id]);

  // Revoked: refused at the next refresh; audited; gone from the list.
  const rv = await call('DELETE', `/checkins/displays/${made.body.display.id}`, { token: T.mgr() });
  assert.equal(rv.status, 200, JSON.stringify(rv.body));
  assert.equal(await auditCount(w.db, 'checkin.display_revoked'), 1);
  const after = await call('GET', '/checkins/display/code', { headers: { 'x-display-key': key } });
  assert.equal(after.status, 401);
  assert.equal(after.body.code, 'display_revoked');
  assert.deepEqual((await call('GET', '/checkins/displays', { token: T.mgr() })).body.displays, []);
});

async function fetchWithBearer(call, method, path, bearer) {
  return call(method, path, { headers: { authorization: `Bearer ${bearer}` }, body: method === 'POST' ? {} : undefined });
}

test('entrance screen: who may set one up -- checkin.record, own branches only; other gyms and members kept out', async (t) => {
  const w = await world();
  const call = await serve(t, w);
  await enableSelf(w);
  // No checkin.record: refused. Members: refused. Trainers: refused.
  for (const token of [T.mgrx(), T.member(1), T.trainer()]) {
    assert.equal((await call('POST', '/checkins/displays', { token, body: { branchId: w.b.andheri.id } })).status, 403);
    assert.equal((await call('GET', '/checkins/displays', { token })).status, 403);
  }
  // A gym with branches must name one; a closed branch or another gym's branch is refused.
  assert.equal((await call('POST', '/checkins/displays', { token: T.owner(), body: {} })).body.code, 'branch_required');
  assert.equal((await call('POST', '/checkins/displays', { token: T.owner(), body: { branchId: w.b.other.id } })).body.code, 'branch_required');
  // A manager limited to Bandra cannot set up (or remove) Andheri's screen.
  await w.db.run(`INSERT INTO manager_branch_scopes (org_id, membership_id, branch_id) VALUES ('A', 'gm_mgro_A', ?)`, [w.b.bandra.id]);
  assert.equal((await call('POST', '/checkins/displays', { token: T.mgro(), body: { branchId: w.b.andheri.id } })).body.code, 'branch_out_of_scope');
  const own = await call('POST', '/checkins/displays', { token: T.mgro(), body: { branchId: w.b.bandra.id } });
  assert.equal(own.status, 201);
  const andheri = await call('POST', '/checkins/displays', { token: T.owner(), body: { branchId: w.b.andheri.id } });
  assert.equal((await call('DELETE', `/checkins/displays/${andheri.body.display.id}`, { token: T.mgro() })).body.code, 'branch_out_of_scope');
  assert.deepEqual((await call('GET', '/checkins/displays', { token: T.mgro() })).body.displays.map((d) => d.branch.name), ['Bandra'], 'a scoped manager sees only their branches');
  // Gym B cannot see or remove gym A's screens.
  assert.deepEqual((await call('GET', '/checkins/displays', { token: T.owner('B') })).body.displays, []);
  assert.equal((await call('DELETE', `/checkins/displays/${own.body.display.id}`, { token: T.owner('B') })).status, 404);
  // A gym with no branches: one screen for the whole gym.
  await enableSelf(w, 'C');
  const c = await call('POST', '/checkins/displays', { token: T.owner('C'), body: {} });
  assert.equal(c.status, 201, JSON.stringify(c.body));
  const cc = await call('GET', '/checkins/display/code', { headers: { 'x-display-key': c.body.key } });
  assert.equal(cc.status, 200);
  assert.equal(cc.body.branch, null);
  assert.equal(verifyQr(cc.body.token, 'GYM_CODE').payload.orgId, 'C');
});

test('trainer attendance QR and enrollment QR are unchanged and do not accept the new codes (and vice versa)', async (t) => {
  const w = await world();
  const call = await serve(t, w);
  await enableSelf(w);
  // The trainer's own flow still works end to end with its own codes.
  const codes = await call('GET', '/attendance/qr', { token: T.owner() });
  assert.equal(codes.status, 200, JSON.stringify(codes.body));
  // A member's personal code and the gym entrance code are refused by the trainer QR...
  for (const qr of [pass('c1_A'), gymCode(w.b.andheri.id)]) {
    const r = await call('POST', '/attendance/me/check-in', { token: T.trainer(), body: { qr } });
    assert.equal(r.status, 422, JSON.stringify(r.body));
  }
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM trainer_attendance'), 0);
  const inTr = await call('POST', '/attendance/me/check-in', { token: T.trainer(), body: { qr: codes.body.in } });
  assert.equal(inTr.status, 200, 'the trainer QR still works');
  // ...and the trainer's code is refused by both check-in flows.
  assert.equal((await call('POST', '/checkins/mine/self', { token: T.member(1), body: { code: codes.body.in } })).body.code, 'qr_unrecognised');
  assert.equal((await call('POST', '/checkins/inspect', { token: T.mgr(), body: { token: codes.body.in, branchId: w.b.andheri.id } })).body.code, 'qr_unrecognised');
  // Enrollment QR: issued and verified as before; refused as a check-in code.
  const enr = await issueEnrollmentToken(w.db, { orgId: 'A', createdBy: 'owner_A', purpose: 'CLIENT' });
  assert.equal((await verifyEnrollmentToken(w.db, enr.payload, { expectedPurpose: 'CLIENT' })).ok, true);
  assert.equal((await call('POST', '/checkins/mine/self', { token: T.member(1), body: { code: enr.payload } })).body.code, 'qr_unrecognised');
  assert.equal((await call('POST', '/checkins/inspect', { token: T.mgr(), body: { token: enr.payload, branchId: w.b.andheri.id } })).body.code, 'qr_unrecognised');
  assert.equal((await verifyEnrollmentToken(w.db, pass('c1_A'), { expectedPurpose: 'CLIENT' })).ok, false, 'and enrollment refuses a check-in code');
});

test('rate limits: a member cannot hammer self check-in', async (t) => {
  const w = await world();
  const call = await serve(t, w);
  await enableSelf(w);
  const statuses = [];
  for (let i = 0; i < 12; i++) statuses.push((await call('POST', '/checkins/mine/self', { token: T.member(5), body: { code: 'junk' } })).status);
  assert.ok(statuses.slice(0, 10).every((s) => s === 422));
  assert.equal(statuses[11], 429);
});

/* ─────────────── PostgreSQL only: concurrency and row-level security ─────────────── */

async function pgWorld(t) {
  const { db, admin, pool, schema } = await pgPoolDb({ t, max: 24 });
  await applyManagerPortalPg((s) => admin.query(s));
  await admin.query(`ALTER TABLE notifications ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'in_app'`);
  await admin.query('ALTER TABLE organizations ADD COLUMN IF NOT EXISTS is_demo INTEGER NOT NULL DEFAULT 0');
  await applyGymOperationsPg((s) => admin.query(s));
  const w = await world(db);
  return { ...w, admin, pool, schema };
}

test('postgres: ten simultaneous Admits of one code admit once; ten simultaneous self check-ins by one member count once', { skip: !PG_URL && 'needs TEST_DATABASE_URL' }, async (t) => {
  const w = await pgWorld(t);
  const call = await serve(t, w);
  await enableSelf(w);
  const code = pass('c1_A');
  const admits = await Promise.all(Array.from({ length: 10 }, () => call('POST', '/checkins/admit', { token: T.mgr(), body: { token: code, branchId: w.b.andheri.id } })));
  const st = admits.map((r) => r.status).sort();
  assert.deepEqual(st, [201, 409, 409, 409, 409, 409, 409, 409, 409, 409], JSON.stringify(admits.map((r) => r.body)));
  assert.deepEqual(await counts(w.db, 'c1_A'), { attendance: 1, events: 1, entries: 1, denied: 0, open: 1, ledger: 1 });

  // One member, ten different fresh entrance codes at once (two phones, a double tap...).
  const selfs = await Promise.all(Array.from({ length: 10 }, () => call('POST', '/checkins/mine/self', { token: T.member(2), body: { code: gymCode(w.b.andheri.id) } })));
  const results = selfs.map((r) => r.body.result).sort();
  assert.equal(results.filter((r) => r === 'CHECKED_IN').length, 1, JSON.stringify(selfs.map((r) => r.body)));
  assert.equal(results.filter((r) => r === 'DUPLICATE').length, 9);
  const c2 = await counts(w.db, 'c2_A');
  assert.equal(c2.attendance, 1);
  assert.equal(c2.entries, 1);
  assert.equal(c2.open, 1);

  // One member, the SAME code ten times at once: one use, nine replays.
  const one = gymCode(w.b.andheri.id);
  const same = await Promise.all(Array.from({ length: 10 }, () => call('POST', '/checkins/mine/self', { token: T.member(3), body: { code: one } })));
  assert.deepEqual(same.map((r) => r.status).sort(), [201, 409, 409, 409, 409, 409, 409, 409, 409, 409]);
  assert.equal((await counts(w.db, 'c3_A')).ledger, 1);

  // Twenty members through the same entrance code at once: twenty check-ins.
  for (let n = 7; n <= 26; n++) {
    await user(w.db, 'A', `m${n}_A`, 'CLIENT', `Member ${n} A`);
    await w.db.run(`INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?, ?, 'A', ?)`, [`c${n}_A`, `m${n}_A`, TS]);
    await w.db.run(`INSERT INTO subscriptions (id, org_id, client_id, package_id, plan_name, amount, start_date, end_date, status, lifecycle_status) VALUES (?, 'A', ?, 'pkg_A', 'Monthly', 1000, '2020-01-01', '2030-12-31', 'active', 'ACTIVE')`, [`sub${n}_A`, `c${n}_A`]);
  }
  const crowd = gymCode(w.b.bandra.id);
  const many = await Promise.all(Array.from({ length: 20 }, (_, i) => call('POST', '/checkins/mine/self', { token: T.member(i + 7), body: { code: crowd } })));
  assert.ok(many.every((r) => r.status === 201), JSON.stringify(many.filter((r) => r.status !== 201).map((r) => r.body)));
  assert.equal(await count(w.db, `SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE org_id = 'A' AND branch_id = ? AND status = 'OPEN'`, [w.b.bandra.id]), 20);
});

test('postgres: a desk check-in racing a QR check-in (or another desk, or the owner screen) writes one attendance row', { skip: !PG_URL && 'needs TEST_DATABASE_URL' }, async (t) => {
  const w = await pgWorld(t);
  const call = await serve(t, w);
  await enableSelf(w);
  const reset = () => w.db.run(`DELETE FROM attendance WHERE org_id = 'A' AND client_id IN ('c1_A', 'c2_A', 'c3_A')`);
  const failures = [];
  for (let round = 0; round < 8; round++) {
    await reset();
    // Desk by name + staff QR admit for the same member at the same moment.
    // Desk by name + the member's own self check-in.
    // Desk + desk (two staff at two counters) + the owner's attendance screen.
    const rs = await Promise.all([
      call('POST', '/manager/members/c1_A/checkin', { token: T.mgr() }),
      call('POST', '/checkins/admit', { token: T.mgro(), body: { token: pass('c1_A'), branchId: w.b.andheri.id } }),
      call('POST', '/manager/members/c2_A/checkin', { token: T.mgro() }),
      call('POST', '/checkins/mine/self', { token: T.member(2), body: { code: gymCode(w.b.andheri.id) } }),
      call('POST', '/manager/members/c3_A/checkin', { token: T.mgr() }),
      call('POST', '/manager/members/c3_A/checkin', { token: T.mgro() }),
      call('POST', '/admin/attendance', { token: T.owner(), body: { client_id: 'c3_A', present: true } }),
    ]);
    for (const r of rs) if (r.status >= 300 && r.status !== 409) failures.push([round, r.status, r.body]);
    for (const c of ['c1_A', 'c2_A', 'c3_A']) {
      const n = await attRows(w.db, c);
      if (n !== 1) failures.push([round, c, n]);
    }
  }
  assert.deepEqual(failures, [], 'every round: one row per member, no request failed');
  assert.equal(await indexExists(w.db), true);
});

test('postgres: row-level security hides another gym’s code uses and entrance screens', { skip: !PG_URL && 'needs TEST_DATABASE_URL' }, async (t) => {
  const w = await pgWorld(t);
  const call = await serve(t, w);
  await call('POST', '/checkins/admit', { token: T.mgr(), body: { token: pass('c1_A'), branchId: w.b.andheri.id } });
  await call('POST', '/checkins/admit', { token: T.owner('B'), body: { token: pass('c1_B', 'B'), branchId: w.b.other.id } });
  await call('POST', '/checkins/displays', { token: T.owner(), body: { branchId: w.b.andheri.id } });
  await call('POST', '/checkins/displays', { token: T.owner('B'), body: { branchId: w.b.other.id } });
  const role = `checkins_${process.pid}_app`;
  await w.pool.query(`DROP ROLE IF EXISTS ${role}`).catch(() => {});
  await w.pool.query(`CREATE ROLE ${role} NOLOGIN NOBYPASSRLS`);
  try {
    await w.pool.query(`GRANT ${role} TO CURRENT_USER`);
    await w.pool.query(`GRANT USAGE ON SCHEMA ${w.schema} TO ${role}`);
    await w.pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${w.schema} TO ${role}`);
    const asApp = async (orgId, sql, params = []) => {
      const c = await w.pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(`SET LOCAL ROLE ${role}`);
        await c.query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
        const out = await c.query(sql, params);
        await c.query('COMMIT');
        return out;
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
    };
    assert.deepEqual((await asApp('A', 'SELECT DISTINCT org_id FROM qr_token_uses')).rows.map((r) => r.org_id), ['A']);
    assert.equal((await asApp('A', `DELETE FROM qr_token_uses WHERE org_id = 'B'`)).rowCount, 0, 'gym A cannot erase gym B’s replay ledger');
    assert.deepEqual((await asApp('A', 'SELECT DISTINCT org_id FROM checkin_displays')).rows.map((r) => r.org_id), ['A'], 'entrance screens are per gym');
    assert.equal((await asApp('A', `UPDATE checkin_displays SET revoked_at = 'x' WHERE org_id = 'B'`)).rowCount, 0, 'gym A cannot switch off gym B’s screens');
    await assert.rejects(asApp('A', `INSERT INTO checkin_displays (id, org_id, label, secret_hash, created_at) VALUES ('dsp_x', 'B', 'x', 'x', $1)`, [TS]), /row-level security/);
    await assert.rejects(asApp('A', `INSERT INTO qr_token_uses (id, org_id, purpose, outcome, used_at, expires_at) VALUES ('M:x', 'B', 'MEMBER_PASS', 'ADMITTED', $1, $1)`, [TS]), /row-level security/);
  } finally {
    await w.pool.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${w.schema} FROM ${role}`).catch(() => {});
    await w.pool.query(`REVOKE ALL ON SCHEMA ${w.schema} FROM ${role}`).catch(() => {});
    await w.pool.query(`REVOKE ${role} FROM CURRENT_USER`).catch(() => {});
    await w.pool.query(`DROP ROLE IF EXISTS ${role}`).catch(() => {});
  }
});
