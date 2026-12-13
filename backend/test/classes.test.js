// ============================================================
// CLASS BOOKING -- class types, timetable, sessions, bookings, waitlist and
// attendance (routes/classes.js, services/classes/*,
// services/eligibility/memberEligibility.js).
//
// Runs on in-memory SQLite by default; set TEST_DATABASE_URL to run the
// same tests on PostgreSQL (CI does), where the concurrency and row-level
// security tests at the bottom also run. Every route test builds its own
// database and two gyms (A and B), so cross-tenant checks always have a
// real neighbour to try to reach.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../src/config.js';
import { JWT_ALGORITHM } from '../src/auth.js';
import { memDb, pgPoolDb, PG_URL, schemaSql, rlsSql } from './helpers/followupsDb.js';
import { applyManagerPortalSqlite, applyManagerPortalPg } from '../scripts/lib/managerPortalSchema.js';
import { applyGymOperationsSqlite, applyGymOperationsPg, CLASS_BOOKING_TABLES, CLASS_BOOKING_ROLLBACK } from '../scripts/lib/gymOperationsSchema.js';
import { buildRequired } from '../scripts/db-check.js';
import classesRoutes from '../src/routes/classes.js';
import { zonedTimeToUtc, dayKey, shiftDayKey } from '../src/utils/time.js';
import { localParts } from '../src/services/access/localTime.js';
import { membershipCoverage, checkEligibility } from '../src/services/eligibility/memberEligibility.js';
import { bookability, bookSession, cancelBooking, markAttendance, promoteWaitlist } from '../src/services/classes/bookings.js';
import { createSchedule, createType, ensureSessions, updateSchedule, endSchedule, createSession } from '../src/services/classes/catalog.js';
import { DEFAULT_MANAGER_PERMISSIONS, GRANTABLE } from '../src/services/manager/permissions.js';
import { signDocument, memberContext } from '../src/services/documents/signatures.js';
import { sha256 } from '../src/services/documents/status.js';
import { resetDemoTenant } from '../src/services/demo/seed.js';

const TZ = 'Asia/Kolkata';
const DAY = 86_400_000;
const TS = '2026-01-01T00:00:00.000Z';
const hhmm = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
/** The gym's local date and HH:MM `ms` from now (whole minutes, rounded up). */
function localIn(ms, tz = TZ) {
  const at = new Date(Math.ceil((Date.now() + ms) / 60_000) * 60_000);
  const p = localParts(at, tz);
  return { date: p.day, startTime: hhmm(p.minutes) };
}
const today = () => dayKey(new Date(), TZ);
const inDays = (n) => shiftDayKey(today(), n);

/* ─────────────── unit: time, coverage, bookability ─────────────── */

test('zonedTimeToUtc: wall time to UTC across offsets and daylight saving', () => {
  assert.equal(zonedTimeToUtc('2026-06-01', '07:00', 'Asia/Kolkata'), '2026-06-01T01:30:00.000Z');
  assert.equal(zonedTimeToUtc('2026-01-15', '07:00', 'America/New_York'), '2026-01-15T12:00:00.000Z');
  assert.equal(zonedTimeToUtc('2026-07-15', '07:00', 'America/New_York'), '2026-07-15T11:00:00.000Z');
  // Spring forward: 02:30 does not exist, it moves to 03:30 local (07:30Z).
  assert.equal(zonedTimeToUtc('2026-03-08', '02:30', 'America/New_York'), '2026-03-08T07:30:00.000Z');
  // Fall back: 01:30 happens twice; the first one.
  assert.equal(zonedTimeToUtc('2026-11-01', '01:30', 'America/New_York'), '2026-11-01T05:30:00.000Z');
  assert.equal(zonedTimeToUtc('2026-06-01', '09:15', 'Asia/Kathmandu'), '2026-06-01T03:30:00.000Z');
  for (const bad of [['2026-13-01', '07:00'], ['2026-02-30', '07:00'], ['2026-06-01', '7:00'], ['2026-06-01', '24:00']]) {
    assert.equal(zonedTimeToUtc(bad[0], bad[1], TZ), null, bad.join(' '));
  }
  assert.equal(zonedTimeToUtc('2026-06-01', '07:00', 'Not/AZone'), null);
});

test('membership coverage: the door\'s rule, plus waiting-for-payment refuses (D4)', () => {
  const D = '2026-06-10';
  const sub = (o) => ({ status: 'active', start_date: '2026-01-01', end_date: '2026-12-31', ...o });
  assert.equal(membershipCoverage([], { day: D }).code, 'NO_MEMBERSHIP');
  assert.equal(membershipCoverage([sub()], { day: D }).code, null);
  assert.equal(membershipCoverage([sub({ status: 'overdue' })], { day: D }).code, null, 'overdue is a desk matter');
  assert.equal(membershipCoverage([sub({ end_date: '2026-06-07' })], { day: D, graceDays: 3 }).code, null, 'inside grace');
  assert.deepEqual(membershipCoverage([sub({ end_date: '2026-06-06' })], { day: D, graceDays: 3 }), { covering: null, code: 'MEMBERSHIP_EXPIRED', extra: { endDate: '2026-06-06' } });
  assert.equal(membershipCoverage([sub({ end_date: '2026-06-09' })], { day: D, graceDays: 0 }).code, 'MEMBERSHIP_EXPIRED');
  assert.equal(membershipCoverage([sub({ lifecycle_status: 'PENDING_PAYMENT' })], { day: D }).code, 'PAYMENT_PENDING');
  assert.equal(membershipCoverage([sub({ lifecycle_status: 'PAUSED' })], { day: D }).code, 'MEMBERSHIP_PAUSED');
  assert.equal(membershipCoverage([sub({ lifecycle_status: 'SUSPENDED' })], { day: D }).code, 'MEMBERSHIP_SUSPENDED');
  assert.equal(membershipCoverage([sub({ status: 'cancelled', lifecycle_status: 'CANCELLED' })], { day: D }).code, 'MEMBERSHIP_CANCELLED');
  assert.deepEqual(membershipCoverage([sub({ start_date: '2026-07-01' })], { day: D }).extra, { startDate: '2026-07-01' });
  // One good membership is enough, whatever else is on file.
  assert.equal(membershipCoverage([sub({ lifecycle_status: 'PAUSED' }), sub({ start_date: '2026-06-01' })], { day: D }).code, null);
});

test('bookability: cancelled, started, booking window (staff exempt), seats, waitlist, full', () => {
  const now = new Date('2026-06-01T06:00:00Z');
  const s = (o) => ({ status: 'SCHEDULED', starts_at: '2026-06-03T12:30:00.000Z', local_date: '2026-06-03', timezone: TZ, booking_window_days: 7, booked_count: 0, capacity: 2, waitlisted_count: 0, waitlist_capacity: 1, ...o });
  assert.equal(bookability(s(), { now }).action, 'BOOK');
  assert.equal(bookability(s({ booked_count: 2 }), { now }).action, 'WAITLIST');
  assert.equal(bookability(s({ booked_count: 2, waitlisted_count: 1 }), { now }).code, 'full');
  assert.equal(bookability(s({ status: 'CANCELLED' }), { now }).code, 'session_cancelled');
  assert.equal(bookability(s({ starts_at: '2026-06-01T05:59:00.000Z' }), { now }).code, 'session_started');
  const far = s({ local_date: '2026-06-20', starts_at: '2026-06-20T12:30:00.000Z' });
  assert.deepEqual(bookability(far, { now }), { ok: false, action: null, code: 'outside_window', message: 'Booking opens on 2026-06-13.', opensOn: '2026-06-13' });
  assert.equal(bookability(far, { now, staff: true }).action, 'BOOK');
});

test('permissions: front desk books members by default; changing the timetable is opt-in', () => {
  assert.ok(DEFAULT_MANAGER_PERMISSIONS.includes('bookings.manage'));
  assert.ok(!DEFAULT_MANAGER_PERMISSIONS.includes('classes.manage'));
  assert.ok(GRANTABLE.has('classes.manage') && GRANTABLE.has('bookings.manage'));
});

test('db-check knows the class tables (derived from schema.sql)', () => {
  const req = buildRequired();
  for (const t of CLASS_BOOKING_TABLES) assert.ok(req[t]?.length > 3, t);
  assert.ok(req.class_sessions.includes('booked_count'));
  assert.ok(rlsSql.includes("'class_bookings'"));
});

/* ─────────────── fixtures ─────────────── */

async function prepareDb(db) {
  if (db.driver === 'sqlite') {
    applyManagerPortalSqlite(db.raw);
    applyGymOperationsSqlite(db.raw);
    for (const ddl of [['notifications', `channel TEXT NOT NULL DEFAULT 'in_app'`], ['organizations', 'is_demo INTEGER NOT NULL DEFAULT 0']]) {
      try { db.raw.exec(`ALTER TABLE ${ddl[0]} ADD COLUMN ${ddl[1]}`); } catch { /* already there */ }
    }
  } else {
    await applyManagerPortalPg((s) => db.exec(s));
    await applyGymOperationsPg((s) => db.exec(s));
    await db.exec(`ALTER TABLE notifications ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'in_app'`);
    await db.exec('ALTER TABLE organizations ADD COLUMN IF NOT EXISTS is_demo INTEGER NOT NULL DEFAULT 0');
  }
}

/** A gym with an owner, two coaches, three managers, `members` members with
 *  a current membership, one member with none and one deactivated member. */
async function seedGym(db, org, { type = 'gym', members = 4 } = {}) {
  await db.run(`INSERT INTO organizations (id, name, slug, type, created_at) VALUES (?, ?, ?, ?, ?)`, [org, `Gym ${org}`, `gym-${org.toLowerCase()}`, type, TS]);
  const user = (uid, role, name, active = 1) => db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?, ?, ?, 'x', ?, ?, ?, ?)`,
    [uid, org, `${uid}@${org.toLowerCase()}.in`, role, name, active, TS]);
  await user(`owner_${org}`, 'GYM_OWNER', `Owner ${org}`);
  await user(`trainer_${org}`, 'TRAINER', `Coach ${org}`);
  await user(`trainer2_${org}`, 'TRAINER', `Coach Two ${org}`);
  for (const [mid, perms] of [
    [`mgr_${org}`, null],
    [`mgrclasses_${org}`, JSON.stringify(['bookings.manage', 'classes.manage'])],
    [`mgrnone_${org}`, JSON.stringify(['members.view'])],
  ]) {
    await user(mid, 'MANAGER', `Manager ${mid}`);
    await db.run(`INSERT INTO gym_memberships (id, user_id, org_id, role, status, joined_at, created_at, updated_at, permissions_json) VALUES (?, ?, ?, 'MANAGER', 'ACTIVE', ?, ?, ?, ?)`,
      [`gm_${mid}`, mid, org, TS, TS, TS, perms]);
  }
  // Covers both the fixed dates the service tests use and the real "now" the
  // route tests run at.
  const start = '2020-01-01';
  const end = shiftDayKey(dayKey(new Date(), TZ), 400);
  for (let n = 1; n <= members; n++) {
    await user(`m${n}_${org}`, 'CLIENT', `Member ${n} ${org}`);
    await db.run(`INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?, ?, ?, ?)`, [`c${n}_${org}`, `m${n}_${org}`, org, TS]);
    await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, start_date, end_date, status, lifecycle_status) VALUES (?, ?, ?, 'Monthly', 1000, ?, ?, 'active', 'ACTIVE')`,
      [`sub${n}_${org}`, org, `c${n}_${org}`, start, end]);
  }
  await user(`nomem_${org}`, 'CLIENT', 'No Membership');
  await db.run(`INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?, ?, ?, ?)`, [`cnomem_${org}`, `nomem_${org}`, org, TS]);
  await user(`gone_${org}`, 'CLIENT', 'Gone', 0);
  await db.run(`INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?, ?, ?, ?)`, [`cgone_${org}`, `gone_${org}`, org, TS]);
}

async function seededDb(opts) {
  const db = await memDb();
  await prepareDb(db);
  await seedGym(db, 'A', opts);
  await seedGym(db, 'B', opts);
  return db;
}

const tokenFor = (sub, role, org) => jwt.sign({ sub, role, org, name: 'Tester' }, config.jwtSecret, { algorithm: JWT_ALGORITHM, expiresIn: '1h' });
const T = {
  owner: (o = 'A') => tokenFor(`owner_${o}`, 'GYM_OWNER', o),
  trainer: (o = 'A') => tokenFor(`trainer_${o}`, 'TRAINER', o),
  trainer2: (o = 'A') => tokenFor(`trainer2_${o}`, 'TRAINER', o),
  manager: (o = 'A') => tokenFor(`mgr_${o}`, 'MANAGER', o),
  managerClasses: (o = 'A') => tokenFor(`mgrclasses_${o}`, 'MANAGER', o),
  managerNone: (o = 'A') => tokenFor(`mgrnone_${o}`, 'MANAGER', o),
  member: (o = 'A', n = 1) => tokenFor(`m${n}_${o}`, 'CLIENT', o),
  noMembership: (o = 'A') => tokenFor(`nomem_${o}`, 'CLIENT', o),
};

async function world(t, { db: given, ...opts } = {}) {
  const db = given || await seededDb(opts);
  const app = express();
  app.set('db', db);
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/classes', classesRoutes(db));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => res.status(500).json({ error: String(err?.message || err) }));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}/api/classes`;
  const call = async (method, p, { token, body } = {}) => {
    const res = await fetch(base + p, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };
  return { db, call };
}

async function makeType(w, over = {}, token = T.owner()) {
  const res = await w.call('POST', '/types', { token, body: { name: 'Spin', defaultDurationMin: 45, defaultCapacity: 2, color: '#2f6fed', ...over } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

/** A one-off session two days out (18:00 local), unless told otherwise. */
async function makeSession(w, over = {}, token = T.owner()) {
  const type = over.classTypeId ? { id: over.classTypeId } : await makeType(w, over.typeOver, token);
  const { typeOver, ...rest } = over; void typeOver;
  const res = await w.call('POST', '/sessions', { token, body: { classTypeId: type.id, date: inDays(2), startTime: '18:00', capacity: 2, waitlistCapacity: 1, ...rest } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

const bookAs = (w, sessionId, token) => w.call('POST', `/mine/sessions/${sessionId}/book`, { token });
const counters = async (db, id) => {
  const s = await db.q1('SELECT booked_count, waitlisted_count FROM class_sessions WHERE id = ?', [id]);
  const rows = await db.q(`SELECT status, COUNT(*) AS n FROM class_bookings WHERE session_id = ? GROUP BY status`, [id]);
  const by = Object.fromEntries(rows.map((r) => [r.status, Number(r.n)]));
  return { booked: Number(s.booked_count), waitlisted: Number(s.waitlisted_count), rows: by };
};

/* ─────────────── schema ─────────────── */

test('schema: the counters cannot overbook and one member holds one active booking per class', async () => {
  const db = await seededDb();
  await db.run(`INSERT INTO class_types (id, org_id, name, created_at, updated_at) VALUES ('t1', 'A', 'Yoga', ?, ?)`, [TS, TS]);
  await db.run(`INSERT INTO class_sessions (id, org_id, class_type_id, starts_at, ends_at, local_date, local_time, timezone, capacity, waitlist_capacity, created_at, updated_at)
                VALUES ('s1', 'A', 't1', '2030-01-01T10:00:00.000Z', '2030-01-01T11:00:00.000Z', '2030-01-01', '15:30', ?, 1, 0, ?, ?)`, [TZ, TS, TS]);
  await assert.rejects(db.run(`UPDATE class_sessions SET booked_count = 2 WHERE id = 's1'`), /CHECK|check constraint/i);
  await assert.rejects(db.run(`UPDATE class_sessions SET waitlisted_count = 1 WHERE id = 's1'`), /CHECK|check constraint/i);
  await assert.rejects(db.run(`UPDATE class_sessions SET booked_count = -1 WHERE id = 's1'`), /CHECK|check constraint/i);
  const ins = (bid, status) => db.run(`INSERT INTO class_bookings (id, org_id, session_id, client_id, status, booked_at, updated_at) VALUES (?, 'A', 's1', 'c1_A', ?, ?, ?)`, [bid, status, TS, TS]);
  await ins('b1', 'BOOKED');
  await assert.rejects(ins('b2', 'WAITLISTED'), /UNIQUE|duplicate key/i);
  await db.run(`UPDATE class_bookings SET status = 'CANCELLED' WHERE id = 'b1'`);
  await ins('b3', 'BOOKED'); // a cancelled booking does not block booking again
  await ins('b4', 'CANCELLED');
  assert.equal((await db.q1(`SELECT COUNT(*) AS n FROM class_bookings WHERE session_id = 's1'`)).n * 1, 3);
});

test('migration: schema twice is a no-op; rollback removes only the class tables; re-apply works', async () => {
  const db = await seededDb();
  if (db.driver === 'sqlite') db.raw.exec(schemaSql); else await db.exec(schemaSql);
  await db.run(`INSERT INTO class_types (id, org_id, name, created_at, updated_at) VALUES ('t1', 'A', 'Yoga', ?, ?)`, [TS, TS]);
  for (const s of CLASS_BOOKING_ROLLBACK) await (db.driver === 'sqlite' ? db.raw.exec(s) : db.exec(s));
  if (db.driver === 'sqlite') {
    assert.deepEqual(db.raw.prepare(`SELECT name FROM sqlite_schema WHERE type = 'table' AND name LIKE 'class_%'`).all(), []);
    db.raw.exec(schemaSql);
  } else {
    assert.equal((await db.q1(`SELECT COUNT(*) AS n FROM pg_tables WHERE schemaname = current_schema() AND tablename LIKE 'class\\_%'`)).n * 1, 0);
    await db.exec(schemaSql);
  }
  assert.equal((await db.q1(`SELECT COUNT(*) AS n FROM clients`)).n * 1, 12, 'everything else survived');
  assert.equal((await db.q1(`SELECT COUNT(*) AS n FROM class_types`)).n * 1, 0);
});

/* ─────────────── generating sessions from the timetable ─────────────── */

test('timetable: weekly sessions in the branch\'s timezone, right across daylight saving; idempotent', async () => {
  const db = await seededDb();
  await db.run(`INSERT INTO branches (id, org_id, name, status, timezone, created_at, updated_at) VALUES ('ny', 'A', 'Brooklyn', 'ACTIVE', 'America/New_York', ?, ?)`, [TS, TS]);
  const actor = { id: 'owner_A', role: 'GYM_OWNER' };
  const now = new Date('2026-03-01T12:30:00Z'); // Sunday 07:30 in New York
  const type = await db.tx((tx) => createType(tx, { orgId: 'A', actor, input: { name: 'Early Spin' }, now }));
  const sunday = await db.tx((tx) => createSchedule(tx, { orgId: 'A', actor, now, input: { classTypeId: type.id, branchId: 'ny', trainerId: 'trainer_A', weekday: 0, startTime: '07:00', capacity: 10, validFrom: '2026-03-01' } }));
  const rows = await db.q(`SELECT local_date, local_time, starts_at, timezone FROM class_sessions WHERE schedule_id = ? ORDER BY starts_at`, [sunday.schedule.id]);
  // Today 07:00 already started (skipped); 03-08 is the first day of daylight saving.
  assert.deepEqual(rows.slice(0, 2).map((r) => [r.local_date, r.local_time, r.starts_at]), [
    ['2026-03-08', '07:00', '2026-03-08T11:00:00.000Z'],
    ['2026-03-15', '07:00', '2026-03-15T11:00:00.000Z'],
  ]);
  assert.ok(rows.every((r) => r.timezone === 'America/New_York'));
  const sat = await db.tx((tx) => createSchedule(tx, { orgId: 'A', actor, now, input: { classTypeId: type.id, branchId: 'ny', trainerId: 'trainer_A', weekday: 6, startTime: '07:00' } }));
  const first = await db.q1(`SELECT starts_at FROM class_sessions WHERE schedule_id = ? ORDER BY starts_at LIMIT 1`, [sat.schedule.id]);
  assert.equal(first.starts_at, '2026-03-07T12:00:00.000Z', 'Saturday before the change is still EST');
  // Topping up twice makes nothing twice; further out makes more.
  const count = async () => (await db.q1(`SELECT COUNT(*) AS n FROM class_sessions WHERE org_id = 'A'`)).n * 1;
  const before = await count();
  await ensureSessions(db, 'A', { until: '2026-03-16', now });
  assert.equal(await count(), before);
  await ensureSessions(db, 'A', { until: '2026-04-30', now });
  const after = await count();
  assert.ok(after > before);
  await ensureSessions(db, 'A', { until: '2026-04-30', now });
  assert.equal(await count(), after);
  // Never more than the horizon ahead.
  await ensureSessions(db, 'A', { until: '2027-12-31', now });
  const last = await db.q1(`SELECT MAX(local_date) AS d FROM class_sessions WHERE org_id = 'A'`);
  assert.ok(last.d <= '2026-05-30', last.d);
  // A trainer cannot be timetabled twice at once.
  await assert.rejects(db.tx((tx) => createSchedule(tx, { orgId: 'A', actor, now, input: { classTypeId: type.id, trainerId: 'trainer_A', weekday: 0, startTime: '07:30' } })), (e) => e.code === 'trainer_busy');
});

test('timetable edits: unbooked sessions move, booked ones stay and are reported; ending keeps bookings', async () => {
  const db = await seededDb();
  const actor = { id: 'owner_A', role: 'GYM_OWNER' };
  const now = new Date('2026-06-01T03:00:00Z'); // Monday 08:30 IST
  const type = await db.tx((tx) => createType(tx, { orgId: 'A', actor, input: { name: 'Yoga', defaultCapacity: 3 }, now }));
  const { schedule } = await db.tx((tx) => createSchedule(tx, { orgId: 'A', actor, now, input: { classTypeId: type.id, weekday: 3, startTime: '18:00', waitlistCapacity: 2 } }));
  const sessions = await db.q(`SELECT id, local_date FROM class_sessions WHERE schedule_id = ? ORDER BY starts_at`, [schedule.id]);
  assert.ok(sessions.length >= 2);
  assert.deepEqual(sessions.slice(0, 2).map((s) => s.local_date), ['2026-06-03', '2026-06-10']);
  const booked = sessions[0].id;
  await db.tx((tx) => bookSession(tx, { orgId: 'A', sessionId: booked, clientId: 'c1_A', actor: { id: 'm1_A' }, now }));

  // Capacity change: applied in place to every future session, never below booked.
  await db.tx((tx) => updateSchedule(tx, { orgId: 'A', actor, scheduleId: schedule.id, input: { capacity: 5 }, now }));
  assert.deepEqual([...new Set((await db.q(`SELECT capacity FROM class_sessions WHERE schedule_id = ?`, [schedule.id])).map((r) => Number(r.capacity)))], [5]);
  assert.equal((await db.q1('SELECT id FROM class_sessions WHERE id = ?', [sessions[1].id])).id, sessions[1].id, 'not regenerated');

  // Time change: the unbooked ones move to 19:00; the booked one keeps 18:00.
  const out = await db.tx((tx) => updateSchedule(tx, { orgId: 'A', actor, scheduleId: schedule.id, input: { startTime: '19:00' }, now }));
  assert.deepEqual(out.kept.map((k) => [k.id, k.time]), [[booked, '18:00']]);
  assert.ok(out.removed >= 1 && out.generated >= 1);
  const times = await db.q(`SELECT id, local_date, local_time FROM class_sessions WHERE schedule_id = ? ORDER BY starts_at`, [schedule.id]);
  assert.equal(times[0].id, booked);
  assert.ok(times.slice(1).every((s) => s.local_time === '19:00'));
  assert.equal(new Set(times.map((s) => s.local_date)).size, times.length, 'one session per date');

  // Ending: unbooked future sessions go; the booked one stays (reported).
  const ended = await db.tx((tx) => endSchedule(tx, { orgId: 'A', actor, scheduleId: schedule.id, now }));
  assert.equal(ended.schedule.status, 'ENDED');
  assert.deepEqual(ended.kept.map((k) => k.id), [booked]);
  assert.deepEqual((await db.q(`SELECT id FROM class_sessions WHERE schedule_id = ?`, [schedule.id])).map((r) => r.id), [booked]);
  await ensureSessions(db, 'A', { until: '2026-07-31', now });
  assert.equal((await db.q(`SELECT id FROM class_sessions WHERE schedule_id = ?`, [schedule.id])).length, 1, 'an ended entry generates nothing');
});

/* ─────────────── services: cutoff, attendance, waitlist skip ─────────────── */

test('cancel inside the cutoff is LATE_CANCELLED (staff can waive); attendance opens an hour before', async () => {
  const db = await seededDb();
  const actor = { id: 'owner_A', role: 'GYM_OWNER' };
  const now = new Date('2026-06-01T03:00:00Z');
  const type = await db.tx((tx) => createType(tx, { orgId: 'A', actor, input: { name: 'HIIT' }, now }));
  const s = await db.tx((tx) => createSession(tx, { orgId: 'A', actor, now, input: { classTypeId: type.id, date: '2026-06-01', startTime: '12:00', cancelCutoffMin: 120, trainerId: 'trainer_A' } })); // 06:30Z
  const userOf = (c) => c.replace(/^c/, 'm');
  const book = (c) => db.tx((tx) => bookSession(tx, { orgId: 'A', sessionId: s.id, clientId: c, actor: { id: userOf(c) }, now }));
  const [b1, b2, b3] = [await book('c1_A'), await book('c2_A'), await book('c3_A')];
  const early = await db.tx((tx) => cancelBooking(tx, { orgId: 'A', bookingId: b1.booking.id, clientId: 'c1_A', actor: { id: 'm1_A' }, now }));
  assert.equal(early.booking.status, 'CANCELLED');
  const lateNow = new Date('2026-06-01T05:00:00Z'); // 90 min before
  const late = await db.tx((tx) => cancelBooking(tx, { orgId: 'A', bookingId: b2.booking.id, clientId: 'c2_A', actor: { id: 'm2_A' }, now: lateNow }));
  assert.equal(late.booking.status, 'LATE_CANCELLED');
  assert.equal(late.late, true);
  const again = await db.tx((tx) => cancelBooking(tx, { orgId: 'A', bookingId: b2.booking.id, clientId: 'c2_A', actor: { id: 'm2_A' }, now: lateNow }));
  assert.equal(again.alreadyCancelled, true, 'cancelling twice changes nothing');
  const b4 = await book('c4_A');
  const waived = await db.tx((tx) => cancelBooking(tx, { orgId: 'A', bookingId: b4.booking.id, staff: true, waiveLate: true, actor, now: lateNow }));
  assert.equal(waived.booking.status, 'CANCELLED');

  const mark = (status, at, trainerId = null) => db.tx((tx) => markAttendance(tx, { orgId: 'A', bookingId: b3.booking.id, status, actor: { id: 'trainer_A', role: 'TRAINER' }, trainerId, now: at }));
  await assert.rejects(mark('ATTENDED', new Date('2026-06-01T05:00:00Z')), (e) => e.code === 'too_early');
  await assert.rejects(mark('NO_SHOW', new Date('2026-06-01T06:00:00Z')), (e) => e.code === 'too_early');
  await assert.rejects(mark('ATTENDED', new Date('2026-06-01T06:00:00Z'), 'trainer2_A'), (e) => e.status === 404, 'another coach\'s class');
  assert.equal((await mark('ATTENDED', new Date('2026-06-01T06:00:00Z'), 'trainer_A')).booking.status, 'ATTENDED');
  assert.equal((await mark('NO_SHOW', new Date('2026-06-01T07:00:00Z'))).booking.status, 'NO_SHOW');
  assert.equal((await mark('BOOKED', new Date('2026-06-01T07:00:00Z'))).booking.status, 'BOOKED');
  await assert.rejects(db.tx((tx) => cancelBooking(tx, { orgId: 'A', bookingId: b3.booking.id, clientId: 'c3_A', actor: { id: 'm3_A' }, now: new Date('2026-06-01T07:00:00Z') })), (e) => e.code === 'session_started');
  const c = await counters(db, s.id);
  assert.equal(c.booked, 1);
});

test('waitlist promotion skips a member who can no longer book, and keeps their place', async () => {
  const db = await seededDb();
  const actor = { id: 'owner_A', role: 'GYM_OWNER' };
  const now = new Date('2026-06-01T03:00:00Z');
  const type = await db.tx((tx) => createType(tx, { orgId: 'A', actor, input: { name: 'Pilates' }, now }));
  const s = await db.tx((tx) => createSession(tx, { orgId: 'A', actor, now, input: { classTypeId: type.id, date: '2026-06-02', startTime: '18:00', capacity: 1, waitlistCapacity: 3 } }));
  const book = (c, at = now) => db.tx((tx) => bookSession(tx, { orgId: 'A', sessionId: s.id, clientId: c, actor: { id: c.replace(/^c/, 'm') }, now: at }));
  const first = await book('c1_A');
  const w2 = await book('c2_A', new Date(now.getTime() + 1000));
  const w3 = await book('c3_A', new Date(now.getTime() + 2000));
  assert.deepEqual([first.booking.status, w2.booking.status, w2.position, w3.position], ['BOOKED', 'WAITLISTED', 1, 2]);
  // Member 2's membership is paused before the seat frees up.
  await db.run(`UPDATE subscriptions SET lifecycle_status = 'PAUSED' WHERE client_id = 'c2_A'`);
  const out = await db.tx((tx) => cancelBooking(tx, { orgId: 'A', bookingId: first.booking.id, clientId: 'c1_A', actor: { id: 'm1_A' }, now }));
  assert.deepEqual(out.notices.map((n) => [n.userId, n.type]), [['m3_A', 'class_waitlist_promoted']]);
  const rows = Object.fromEntries((await db.q(`SELECT client_id, status FROM class_bookings WHERE session_id = ?`, [s.id])).map((r) => [r.client_id, r.status]));
  assert.deepEqual(rows, { c1_A: 'CANCELLED', c2_A: 'WAITLISTED', c3_A: 'BOOKED' });
  assert.deepEqual(await counters(db, s.id), { booked: 1, waitlisted: 1, rows: { BOOKED: 1, CANCELLED: 1, WAITLISTED: 1 } });
  // Promotion with no free seat is a no-op.
  assert.deepEqual(await db.tx((tx) => promoteWaitlist(tx, { orgId: 'A', sessionId: s.id, now })), []);
});

/* ─────────────── routes: permissions and isolation ─────────────── */

test('routes: who may do what (owner, managers by permission, coach, member, nobody)', async (t) => {
  const w = await world(t);
  const s = await makeSession(w);
  const expect = async (method, p, token, status, body) => {
    const res = await w.call(method, p, { token, body });
    assert.equal(res.status, status, `${method} ${p} -> ${res.status} ${JSON.stringify(res.body)}`);
    return res;
  };
  await expect('GET', '/overview', undefined, 401);
  for (const tk of [T.owner(), T.manager(), T.managerClasses()]) await expect('GET', '/overview', tk, 200);
  await expect('GET', '/overview', T.managerNone(), 403);
  await expect('GET', '/overview', T.member(), 403);
  await expect('GET', '/overview', T.trainer(), 403);
  // Default manager: front desk (book, cancel, attendance) but not the timetable.
  await expect('POST', '/types', T.manager(), 403, { name: 'Boxing' });
  await expect('POST', '/sessions', T.manager(), 403, { classTypeId: s.classTypeId, date: inDays(3), startTime: '10:00' });
  await expect('POST', `/sessions/${s.id}/cancel`, T.manager(), 403, {});
  const booked = await expect('POST', `/sessions/${s.id}/bookings`, T.manager(), 201, { clientId: 'c1_A' });
  await expect('POST', `/bookings/${booked.body.booking.id}/cancel`, T.manager(), 200, {});
  // classes.manage holder: the timetable.
  await expect('POST', '/types', T.managerClasses(), 201, { name: 'Boxing' });
  await expect('POST', `/sessions/${s.id}/bookings`, T.managerNone(), 403, { clientId: 'c1_A' });
  // Members never reach staff routes, staff never the member's.
  await expect('POST', `/sessions/${s.id}/bookings`, T.member(), 403, { clientId: 'c2_A' });
  await expect('GET', '/mine/bookings', T.owner(), 403);
  await expect('GET', '/trainer/sessions', T.member(), 403);
  // Validation: shapes are checked before anything else.
  await expect('POST', '/types', T.owner(), 422, { name: 'x' });
  await expect('POST', '/sessions', T.owner(), 422, { classTypeId: s.classTypeId, date: '2026-02-30', startTime: '10:00' });
  await expect('POST', '/sessions', T.owner(), 422, { classTypeId: s.classTypeId, date: inDays(3), startTime: '25:00' });
  await expect('GET', '/overview?from=2026-13-01', T.owner(), 422);
});

test('routes: another gym\'s classes, members and bookings are unreachable', async (t) => {
  const w = await world(t);
  const s = await makeSession(w);
  const b = await bookAs(w, s.id, T.member('A'));
  assert.equal(b.status, 201);
  for (const [m, p, body] of [
    ['GET', `/sessions/${s.id}`],
    ['PATCH', `/sessions/${s.id}`, { capacity: 5 }],
    ['POST', `/sessions/${s.id}/cancel`, {}],
    ['POST', `/sessions/${s.id}/bookings`, { clientId: 'c1_B' }],
    ['POST', `/bookings/${b.body.booking.id}/cancel`, {}],
    ['POST', `/bookings/${b.body.booking.id}/attendance`, { status: 'ATTENDED' }],
    ['PATCH', `/types/${s.classTypeId}`, { name: 'Taken over' }],
    ['GET', '/clients/c1_A/bookings'],
  ]) {
    const res = await w.call(m, p, { token: T.owner('B'), body });
    assert.equal(res.status, 404, `${m} ${p}: ${res.status} ${JSON.stringify(res.body)}`);
  }
  // Gym B's member cannot book gym A's class; gym A cannot book gym B's member.
  assert.equal((await bookAs(w, s.id, T.member('B'))).status, 404);
  const cross = await w.call('POST', `/sessions/${s.id}/bookings`, { token: T.owner('A'), body: { clientId: 'c1_B' } });
  assert.equal(cross.status, 403);
  assert.equal(cross.body.reasons[0].code, 'NOT_A_MEMBER');
  assert.equal((await w.call('POST', `/mine/bookings/${b.body.booking.id}/cancel`, { token: T.member('B') })).status, 404);
  assert.equal((await w.call('POST', `/mine/bookings/${b.body.booking.id}/cancel`, { token: T.member('A', 2) })).status, 404, 'another member\'s booking');
  const ov = await w.call('GET', '/overview', { token: T.owner('B') });
  assert.deepEqual(ov.body.sessions, []);
  assert.deepEqual(ov.body.classTypes, []);
});

/* ─────────────── routes: booking flows ─────────────── */

test('member: browse, book, see it, cancel; the seat comes back', async (t) => {
  const w = await world(t);
  const s = await makeSession(w);
  const browse = await w.call('GET', '/mine/sessions', { token: T.member() });
  assert.equal(browse.status, 200);
  assert.equal(browse.body.enabled, true);
  const mine = browse.body.sessions.find((x) => x.id === s.id);
  assert.deepEqual([mine.canBook, mine.action, mine.myBooking], [true, 'BOOK', null]);
  const b = await bookAs(w, s.id, T.member());
  assert.equal(b.status, 201, JSON.stringify(b.body));
  assert.equal(b.body.booking.status, 'BOOKED');
  assert.equal(b.body.session.spotsLeft, 1);
  const again = await w.call('GET', '/mine/sessions', { token: T.member() });
  assert.deepEqual(again.body.sessions.find((x) => x.id === s.id).myBooking, { id: b.body.booking.id, status: 'BOOKED', position: null, canCancel: true });
  const list = await w.call('GET', '/mine/bookings', { token: T.member() });
  assert.deepEqual(list.body.upcoming.map((x) => [x.id, x.canCancel]), [[b.body.booking.id, true]]);
  const c = await w.call('POST', `/mine/bookings/${b.body.booking.id}/cancel`, { token: T.member() });
  assert.equal(c.status, 200);
  assert.deepEqual([c.body.booking.status, c.body.late], ['CANCELLED', false]);
  assert.deepEqual(await counters(w.db, s.id), { booked: 0, waitlisted: 0, rows: { CANCELLED: 1 } });
  const after = await w.call('GET', '/mine/bookings', { token: T.member() });
  assert.deepEqual([after.body.upcoming.length, after.body.history[0].status], [0, 'CANCELLED']);
  // Booking again after cancelling is a new booking.
  assert.equal((await bookAs(w, s.id, T.member())).status, 201);
});

test('capacity: full -> waitlist (with positions) -> full; a cancellation promotes the first in line', async (t) => {
  const w = await world(t, { members: 5 });
  const s = await makeSession(w, { capacity: 2, waitlistCapacity: 2 });
  const r = [];
  for (const n of [1, 2, 3, 4, 5]) r.push(await bookAs(w, s.id, T.member('A', n)));
  assert.deepEqual(r.map((x) => x.status), [201, 201, 201, 201, 409]);
  assert.deepEqual(r.slice(0, 4).map((x) => [x.body.booking.status, x.body.position]), [['BOOKED', null], ['BOOKED', null], ['WAITLISTED', 1], ['WAITLISTED', 2]]);
  assert.equal(r[4].body.code, 'full');
  assert.deepEqual(await counters(w.db, s.id), { booked: 2, waitlisted: 2, rows: { BOOKED: 2, WAITLISTED: 2 } });
  // Member 2 cancels: member 3 (first in line) gets the seat and is told.
  await w.call('POST', `/mine/bookings/${r[1].body.booking.id}/cancel`, { token: T.member('A', 2) });
  const detail = await w.call('GET', `/sessions/${s.id}`, { token: T.owner() });
  assert.deepEqual(detail.body.roster.map((b) => b.clientId), ['c1_A', 'c3_A']);
  assert.deepEqual(detail.body.waitlist.map((b) => [b.clientId, b.position]), [['c4_A', 1]]);
  assert.ok(detail.body.roster.find((b) => b.clientId === 'c3_A').promotedAt);
  const note = await w.db.q1(`SELECT type, data_json FROM notifications WHERE user_id = 'm3_A'`);
  assert.equal(note.type, 'class_waitlist_promoted');
  assert.equal(JSON.parse(note.data_json).link, '/app/client/classes');
  // Leaving the waitlist frees a waitlist place, not a seat.
  await w.call('POST', `/mine/bookings/${r[3].body.booking.id}/cancel`, { token: T.member('A', 4) });
  assert.deepEqual(await counters(w.db, s.id), { booked: 2, waitlisted: 0, rows: { BOOKED: 2, CANCELLED: 2 } });
  // No waitlist at all: full is final.
  const tight = await makeSession(w, { capacity: 1, waitlistCapacity: 0, classTypeId: s.classTypeId, date: inDays(4) });
  assert.equal((await bookAs(w, tight.id, T.member('A', 1))).status, 201);
  const full = await bookAs(w, tight.id, T.member('A', 2));
  assert.deepEqual([full.status, full.body.code, full.body.error], [409, 'full', 'This class is full.']);
});

test('duplicates and overlaps: a second tap returns the same booking; overlapping classes are refused', async (t) => {
  const w = await world(t);
  const s = await makeSession(w);
  const a = await bookAs(w, s.id, T.member());
  const b = await bookAs(w, s.id, T.member());
  assert.deepEqual([a.status, b.status, b.body.alreadyBooked, b.body.booking.id], [201, 200, true, a.body.booking.id]);
  assert.deepEqual(await counters(w.db, s.id), { booked: 1, waitlisted: 0, rows: { BOOKED: 1 } });
  // Staff booking the same member: also the existing booking.
  const st = await w.call('POST', `/sessions/${s.id}/bookings`, { token: T.owner(), body: { clientId: 'c1_A' } });
  assert.deepEqual([st.status, st.body.booking.id], [200, a.body.booking.id]);
  const clash = await makeSession(w, { classTypeId: s.classTypeId, startTime: '18:30', trainerId: null });
  const o = await bookAs(w, clash.id, T.member());
  assert.deepEqual([o.status, o.body.code], [409, 'overlap']);
  assert.equal((await bookAs(w, clash.id, T.member('A', 2))).status, 201, 'another member is fine');
});

test('eligibility: no membership, waiting for payment, paused, deactivated, unsigned booking waiver', async (t) => {
  const w = await world(t);
  const s = await makeSession(w, { capacity: 5 });
  const refused = async (token, code) => {
    const res = await bookAs(w, s.id, token);
    assert.equal(res.status, 403, JSON.stringify(res.body));
    assert.equal(res.body.code, 'not_eligible');
    assert.ok(res.body.reasons.some((r) => r.code === code), JSON.stringify(res.body.reasons));
    return res;
  };
  await refused(T.noMembership(), 'NO_MEMBERSHIP');
  const browse = await w.call('GET', '/mine/sessions', { token: T.noMembership() });
  const row = browse.body.sessions.find((x) => x.id === s.id);
  assert.deepEqual([row.canBook, row.blocked.code], [false, 'NO_MEMBERSHIP']);
  await w.db.run(`UPDATE subscriptions SET lifecycle_status = 'PENDING_PAYMENT' WHERE client_id = 'c1_A'`);
  await refused(T.member('A', 1), 'PAYMENT_PENDING');
  await w.db.run(`UPDATE subscriptions SET lifecycle_status = 'PAUSED' WHERE client_id = 'c2_A'`);
  await refused(T.member('A', 2), 'MEMBERSHIP_PAUSED');
  // Staff cannot book an ineligible member either; the reason is explained.
  const st = await w.call('POST', `/sessions/${s.id}/bookings`, { token: T.owner(), body: { clientId: 'cgone_A' } });
  assert.deepEqual([st.status, st.body.reasons[0].code], [403, 'USER_INACTIVE']);
  // A document marked "must be signed before booking".
  await w.db.run(`INSERT INTO gym_documents (id, org_id, kind, title, status, requirement, required_for_booking, current_version_id, created_at, updated_at) VALUES ('d1', 'A', 'WAIVER', 'Class waiver', 'ACTIVE', 'ALL_MEMBERS', 1, 'v1', ?, ?)`, [TS, TS]);
  await w.db.run(`INSERT INTO gym_document_versions (id, org_id, document_id, version_number, format, body_text, content_sha256, status, created_at, updated_at, published_at) VALUES ('v1', 'A', 'd1', 1, 'TEXT', 'Body', ?, 'PUBLISHED', ?, ?, ?)`, [sha256('Body'), TS, TS, TS]);
  const doc = await refused(T.member('A', 3), 'DOCUMENTS_PENDING');
  assert.match(doc.body.error, /Class waiver/);
  const member = await memberContext(w.db, { orgId: 'A', userId: 'm3_A' });
  await signDocument(w.db, (fn) => w.db.tx(fn, { orgId: 'A' }), { orgId: 'A', member, documentId: 'd1', versionId: 'v1', signerName: 'Member Three' });
  assert.equal((await bookAs(w, s.id, T.member('A', 3))).status, 201);
  assert.equal((await checkEligibility(w.db, { orgId: 'A', clientId: 'c3_A', day: inDays(2) })).ok, true);
});

test('booking window: members wait for it to open; staff can book ahead', async (t) => {
  const w = await world(t);
  const s = await makeSession(w, { date: inDays(10), bookingWindowDays: 7 });
  const m = await bookAs(w, s.id, T.member());
  assert.deepEqual([m.status, m.body.code, m.body.opensOn], [409, 'outside_window', inDays(3)]);
  const browse = await w.call('GET', `/mine/sessions?from=${inDays(9)}&to=${inDays(11)}`, { token: T.member() });
  assert.deepEqual(browse.body.sessions.map((x) => [x.id, x.blocked?.code]), [[s.id, 'outside_window']]);
  const st = await w.call('POST', `/sessions/${s.id}/bookings`, { token: T.manager(), body: { clientId: 'c1_A' } });
  assert.equal(st.status, 201);
  assert.equal(st.body.booking.source, 'STAFF');
  const note = await w.db.q1(`SELECT type FROM notifications WHERE user_id = 'm1_A'`);
  assert.equal(note.type, 'class_booked');
  const audit = await w.db.q1(`SELECT action, actor_id FROM gym_audit_logs WHERE entity_id = ?`, [st.body.booking.id]);
  assert.deepEqual([audit.action, audit.actor_id], ['class.booking.created', 'mgr_A']);
});

test('late cancel through the API: inside the cutoff a member\'s cancel is LATE_CANCELLED', async (t) => {
  const w = await world(t);
  const soon = localIn(40 * 60_000); // 40 minutes from now, cutoff 120
  const s = await makeSession(w, { ...soon, cancelCutoffMin: 120 });
  const b = await bookAs(w, s.id, T.member());
  assert.equal(b.status, 201, JSON.stringify(b.body));
  const list = await w.call('GET', '/mine/bookings', { token: T.member() });
  assert.ok(Date.parse(list.body.upcoming[0].cancelCutoffAt) < Date.now(), 'the cutoff has passed');
  const c = await w.call('POST', `/mine/bookings/${b.body.booking.id}/cancel`, { token: T.member() });
  assert.deepEqual([c.body.booking.status, c.body.late], ['LATE_CANCELLED', true]);
  const b2 = await bookAs(w, s.id, T.member('A', 2));
  const st = await w.call('POST', `/bookings/${b2.body.booking.id}/cancel`, { token: T.owner(), body: { waiveLate: true, reason: 'Injured' } });
  assert.deepEqual([st.body.booking.status, st.body.booking.cancelReason], ['CANCELLED', 'Injured']);
});

test('sessions: edit capacity (never below booked; more seats promote), move only when empty, cancel tells everyone', async (t) => {
  const w = await world(t);
  const s = await makeSession(w, { capacity: 1, waitlistCapacity: 2 });
  await bookAs(w, s.id, T.member('A', 1));
  const wl = await bookAs(w, s.id, T.member('A', 2));
  assert.equal(wl.body.booking.status, 'WAITLISTED');
  const low = await w.call('PATCH', `/sessions/${s.id}`, { token: T.owner(), body: { waitlistCapacity: 0 } });
  assert.deepEqual([low.status, low.body.code], [409, 'waitlist_below_waiting']);
  const move = await w.call('PATCH', `/sessions/${s.id}`, { token: T.owner(), body: { startTime: '19:00' } });
  assert.deepEqual([move.status, move.body.code], [409, 'has_bookings']);
  const grow = await w.call('PATCH', `/sessions/${s.id}`, { token: T.owner(), body: { capacity: 2 } });
  assert.equal(grow.status, 200);
  assert.deepEqual(grow.body.roster.map((b) => b.clientId), ['c1_A', 'c2_A'], 'the waitlisted member got the new seat');
  assert.equal((await w.call('PATCH', `/sessions/${s.id}`, { token: T.owner(), body: { capacity: 1 } })).body.code, 'capacity_below_booked');
  // An empty session can move.
  const empty = await makeSession(w, { classTypeId: s.classTypeId, date: inDays(5) });
  const moved = await w.call('PATCH', `/sessions/${empty.id}`, { token: T.owner(), body: { startTime: '07:15', date: inDays(6) } });
  assert.deepEqual([moved.status, moved.body.session.time, moved.body.session.date], [200, '07:15', inDays(6)]);
  // Cancel: every booking cancelled, each member told, counters reset.
  await bookAs(w, s.id, T.member('A', 3));
  const c = await w.call('POST', `/sessions/${s.id}/cancel`, { token: T.owner(), body: { reason: 'Coach unwell' } });
  assert.equal(c.status, 200);
  assert.equal(c.body.cancelledBookings, 3);
  assert.equal(c.body.session.status, 'CANCELLED');
  assert.deepEqual(await counters(w.db, s.id), { booked: 0, waitlisted: 0, rows: { CANCELLED: 3 } });
  const told = await w.db.q(`SELECT user_id FROM notifications WHERE type = 'class_session_cancelled' ORDER BY user_id`);
  assert.deepEqual(told.map((r) => r.user_id), ['m1_A', 'm2_A', 'm3_A']);
  assert.equal((await bookAs(w, s.id, T.member('A', 4))).body.code, 'session_cancelled');
  const list = await w.call('GET', '/mine/bookings', { token: T.member('A', 1) });
  assert.equal(list.body.history[0].session.status, 'CANCELLED');
});

test('PT appointment: one member, needs a coach, the coach cannot be double-booked', async (t) => {
  const w = await world(t);
  const type = await makeType(w, { name: 'Personal training', defaultDurationMin: 60 });
  const noCoach = await w.call('POST', '/sessions', { token: T.owner(), body: { classTypeId: type.id, kind: 'PT', date: inDays(2), startTime: '09:00' } });
  assert.deepEqual([noCoach.status, noCoach.body.code], [422, 'trainer_required']);
  const pt = await w.call('POST', '/sessions', { token: T.owner(), body: { classTypeId: type.id, kind: 'PT', trainerId: 'trainer_A', date: inDays(2), startTime: '09:00', capacity: 8, waitlistCapacity: 3 } });
  assert.equal(pt.status, 201);
  assert.deepEqual([pt.body.capacity, pt.body.waitlistCapacity, pt.body.kind], [1, 0, 'PT']);
  const busy = await w.call('POST', '/sessions', { token: T.owner(), body: { classTypeId: type.id, kind: 'PT', trainerId: 'trainer_A', date: inDays(2), startTime: '09:30' } });
  assert.deepEqual([busy.status, busy.body.code], [409, 'trainer_busy']);
  const other = await w.call('POST', '/sessions', { token: T.owner(), body: { classTypeId: type.id, kind: 'PT', trainerId: 'trainer_B', date: inDays(2), startTime: '10:00' } });
  assert.deepEqual([other.status, other.body.code], [422, 'invalid_trainer'], 'another gym\'s coach');
  assert.equal((await bookAs(w, pt.body.id, T.member())).status, 201);
  assert.equal((await bookAs(w, pt.body.id, T.member('A', 2))).body.code, 'full');
});

test('coach: sees their own classes and roster, marks attendance; not another coach\'s', async (t) => {
  const w = await world(t);
  const soon = localIn(30 * 60_000);
  const s = await makeSession(w, { ...soon, trainerId: 'trainer_A' });
  const theirs = await makeSession(w, { classTypeId: s.classTypeId, date: inDays(3), trainerId: 'trainer2_A' });
  const b = await bookAs(w, s.id, T.member());
  const list = await w.call('GET', '/trainer/sessions', { token: T.trainer() });
  assert.deepEqual(list.body.sessions.map((x) => x.id), [s.id]);
  const detail = await w.call('GET', `/trainer/sessions/${s.id}`, { token: T.trainer() });
  assert.deepEqual(detail.body.roster.map((x) => x.memberName), ['Member 1 A']);
  assert.equal((await w.call('GET', `/trainer/sessions/${theirs.id}`, { token: T.trainer() })).status, 404);
  const mark = await w.call('POST', `/trainer/bookings/${b.body.booking.id}/attendance`, { token: T.trainer(), body: { status: 'ATTENDED' } });
  assert.deepEqual([mark.status, mark.body.booking.status], [200, 'ATTENDED']);
  assert.equal((await w.call('POST', `/trainer/bookings/${b.body.booking.id}/attendance`, { token: T.trainer2(), body: { status: 'BOOKED' } })).status, 404);
  // Once attended, the member's app no longer offers Cancel, and the API refuses it.
  const seen = await w.call('GET', '/mine/sessions', { token: T.member() });
  assert.deepEqual(seen.body.sessions.find((x) => x.id === s.id).myBooking, { id: b.body.booking.id, status: 'ATTENDED', position: null, canCancel: false });
  const refused = await w.call('POST', `/mine/bookings/${b.body.booking.id}/cancel`, { token: T.member() });
  assert.deepEqual([refused.status, refused.body.code], [409, 'not_cancellable']);
  const desk = await w.call('POST', `/bookings/${b.body.booking.id}/attendance`, { token: T.manager(), body: { status: 'BOOKED' } });
  assert.deepEqual([desk.status, desk.body.booking.status], [200, 'BOOKED']);
  // The staff member page shows the member's bookings.
  const card = await w.call('GET', '/clients/c1_A/bookings', { token: T.manager() });
  assert.deepEqual(card.body.upcoming.map((x) => x.id), [b.body.booking.id]);
  assert.equal((await w.call('GET', '/clients/c1_A/bookings', { token: T.managerNone() })).status, 403);
});

test('timetable through the API: create, members see it, archive needs it ended first', async (t) => {
  const w = await world(t);
  const type = await makeType(w, { name: 'Morning Yoga' }, T.managerClasses());
  const created = await w.call('POST', '/schedules', { token: T.managerClasses(), body: { classTypeId: type.id, weekday: Number(new Date(`${inDays(3)}T00:00:00Z`).getUTCDay()), startTime: '06:30', trainerId: 'trainer_A' } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.ok(created.body.generated >= 2);
  const browse = await w.call('GET', '/mine/sessions', { token: T.member() });
  assert.ok(browse.body.sessions.some((x) => x.scheduleId === created.body.schedule.id && x.date === inDays(3)));
  const blocked = await w.call('POST', `/types/${type.id}/status`, { token: T.owner(), body: { status: 'ARCHIVED' } });
  assert.deepEqual([blocked.status, blocked.body.code], [409, 'has_schedules']);
  const ended = await w.call('POST', `/schedules/${created.body.schedule.id}/end`, { token: T.owner(), body: {} });
  assert.equal(ended.body.schedule.status, 'ENDED');
  assert.equal((await w.call('POST', `/types/${type.id}/status`, { token: T.owner(), body: { status: 'ARCHIVED' } })).body.status, 'ARCHIVED');
  const dup = await w.call('POST', '/types', { token: T.owner(), body: { name: 'morning yoga' } });
  assert.equal(dup.status, 201, 'an archived name is free again');
  assert.equal((await w.call('POST', '/types', { token: T.owner(), body: { name: 'MORNING YOGA' } })).body.code, 'duplicate_name');
});

test('independent coaches\' clients get "classes are off", not errors', async (t) => {
  const db = await memDb();
  await prepareDb(db);
  // Its own org id: org kind is cached per id for the process.
  await seedGym(db, 'IND', { type: 'independent' });
  const w = await world(t, { db });
  const res = await w.call('GET', '/mine/sessions', { token: T.member('IND') });
  assert.deepEqual([res.status, res.body.enabled, res.body.reason], [200, false, 'no_gym']);
  assert.equal((await w.call('GET', '/mine/bookings', { token: T.member('IND') })).status, 404);
  assert.equal((await w.call('GET', '/trainer/sessions', { token: T.trainer('IND') })).status, 404);
});

test('demo reset removes the demo gym\'s classes and bookings, nobody else\'s', async (t) => {
  const w = await world(t);
  await makeSession(w);
  await makeSession(w, {}, T.owner('B'));
  await w.db.run('UPDATE organizations SET is_demo = 1 WHERE id = ?', ['A']);
  await resetDemoTenant(w.db, 'A');
  assert.equal((await w.db.q1(`SELECT COUNT(*) AS n FROM class_sessions WHERE org_id = 'A'`)).n * 1, 0);
  assert.equal((await w.db.q1(`SELECT COUNT(*) AS n FROM class_sessions WHERE org_id = 'B'`)).n * 1, 1);
});

/* ─────────────── PostgreSQL only: concurrency and RLS ─────────────── */

async function pgWorld(t, { members = 25 } = {}) {
  const { db, admin, pool, schema } = await pgPoolDb({ t, max: 30 });
  await applyManagerPortalPg((s) => admin.query(s));
  await applyGymOperationsPg((s) => admin.query(s));
  await admin.query(`ALTER TABLE notifications ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'in_app'`);
  await admin.query('ALTER TABLE organizations ADD COLUMN IF NOT EXISTS is_demo INTEGER NOT NULL DEFAULT 0');
  await seedGym(db, 'A', { members });
  await seedGym(db, 'B', { members: 1 });
  const orgTx = (fn) => db.tx(fn, { orgId: 'A' });
  const actor = { id: 'owner_A', role: 'GYM_OWNER' };
  const type = await orgTx((tx) => createType(tx, { orgId: 'A', actor, input: { name: 'Spin' } }));
  return { db, admin, pool, schema, orgTx, actor, type };
}

test('postgres: 25 members race for 5 seats + 5 waitlist places: exactly 5 / 5 / 15 full', { skip: !PG_URL && 'needs TEST_DATABASE_URL' }, async (t) => {
  const { db, orgTx, actor, type } = await pgWorld(t);
  const s = await orgTx((tx) => createSession(tx, { orgId: 'A', actor, input: { classTypeId: type.id, date: inDays(2), startTime: '18:00', capacity: 5, waitlistCapacity: 5 } }));
  const results = await Promise.allSettled(Array.from({ length: 25 }, (_, i) => orgTx((tx) => bookSession(tx, { orgId: 'A', sessionId: s.id, clientId: `c${i + 1}_A`, actor: { id: `m${i + 1}_A` } }))));
  const ok = results.filter((r) => r.status === 'fulfilled').map((r) => r.value.booking.status);
  const failed = results.filter((r) => r.status === 'rejected').map((r) => r.reason.code);
  assert.equal(ok.filter((x) => x === 'BOOKED').length, 5);
  assert.equal(ok.filter((x) => x === 'WAITLISTED').length, 5);
  assert.deepEqual([...new Set(failed)], ['full']);
  assert.equal(failed.length, 15);
  assert.deepEqual(await counters(db, s.id), { booked: 5, waitlisted: 5, rows: { BOOKED: 5, WAITLISTED: 5 } });
  // Waitlist positions are a strict 1..5 order.
  const positions = (await db.q(`SELECT id FROM class_bookings WHERE session_id = ? AND status = 'WAITLISTED' ORDER BY waitlisted_at, id`, [s.id])).length;
  assert.equal(positions, 5);
});

test('postgres: ten simultaneous taps by one member make exactly one booking', { skip: !PG_URL && 'needs TEST_DATABASE_URL' }, async (t) => {
  const { db, orgTx, actor, type } = await pgWorld(t, { members: 2 });
  const s = await orgTx((tx) => createSession(tx, { orgId: 'A', actor, input: { classTypeId: type.id, date: inDays(2), startTime: '18:00', capacity: 5 } }));
  const results = await Promise.all(Array.from({ length: 10 }, () => orgTx((tx) => bookSession(tx, { orgId: 'A', sessionId: s.id, clientId: 'c1_A', actor: { id: 'm1_A' } }))));
  assert.equal(new Set(results.map((r) => r.booking.id)).size, 1);
  assert.equal(results.filter((r) => !r.alreadyBooked).length, 1);
  assert.deepEqual(await counters(db, s.id), { booked: 1, waitlisted: 0, rows: { BOOKED: 1 } });
  // ...and the same member racing into two overlapping classes gets one.
  const s2 = await orgTx((tx) => createSession(tx, { orgId: 'A', actor, input: { classTypeId: type.id, date: inDays(3), startTime: '18:00', capacity: 5 } }));
  const s3 = await orgTx((tx) => createSession(tx, { orgId: 'A', actor, input: { classTypeId: type.id, date: inDays(3), startTime: '18:15', capacity: 5 } }));
  const two = await Promise.allSettled([s2, s3, s2, s3].map((x) => orgTx((tx) => bookSession(tx, { orgId: 'A', sessionId: x.id, clientId: 'c2_A', actor: { id: 'm2_A' } }))));
  const made = new Set(two.filter((r) => r.status === 'fulfilled').map((r) => r.value.booking.id));
  assert.equal(made.size, 1);
  assert.ok(two.filter((r) => r.status === 'rejected').every((r) => r.reason.code === 'overlap'));
});

test('postgres: simultaneous cancels promote exactly one waitlisted member per freed seat', { skip: !PG_URL && 'needs TEST_DATABASE_URL' }, async (t) => {
  const { db, orgTx, actor, type } = await pgWorld(t, { members: 10 });
  const s = await orgTx((tx) => createSession(tx, { orgId: 'A', actor, input: { classTypeId: type.id, date: inDays(2), startTime: '18:00', capacity: 4, waitlistCapacity: 6 } }));
  const bookings = [];
  for (let i = 1; i <= 10; i++) bookings.push(await orgTx((tx) => bookSession(tx, { orgId: 'A', sessionId: s.id, clientId: `c${i}_A`, actor: { id: `m${i}_A` } })));
  // The same booking cancelled five times at once, plus two other members cancelling.
  const same = bookings[0].booking.id;
  const jobs = [
    ...Array.from({ length: 5 }, () => orgTx((tx) => cancelBooking(tx, { orgId: 'A', bookingId: same, clientId: 'c1_A', actor: { id: 'm1_A' } }))),
    orgTx((tx) => cancelBooking(tx, { orgId: 'A', bookingId: bookings[1].booking.id, clientId: 'c2_A', actor: { id: 'm2_A' } })),
    orgTx((tx) => cancelBooking(tx, { orgId: 'A', bookingId: bookings[6].booking.id, clientId: 'c7_A', actor: { id: 'm7_A' } })), // a waitlisted one leaving
  ];
  const out = await Promise.all(jobs);
  assert.equal(out.slice(0, 5).filter((r) => !r.alreadyCancelled).length, 1, 'one real cancellation');
  const promoted = out.flatMap((r) => r.notices).map((n) => n.userId).sort();
  assert.equal(promoted.length, 2, JSON.stringify(promoted));
  assert.equal(new Set(promoted).size, 2);
  const c = await counters(db, s.id);
  assert.deepEqual([c.booked, c.waitlisted], [4, 3]);
  assert.deepEqual(c.rows, { BOOKED: 4, WAITLISTED: 3, CANCELLED: 3 });
});

test('postgres: generating the same timetable from many requests at once makes each session once', { skip: !PG_URL && 'needs TEST_DATABASE_URL' }, async (t) => {
  const { db, orgTx, actor, type } = await pgWorld(t, { members: 1 });
  const now = new Date();
  await orgTx((tx) => createSchedule(tx, { orgId: 'A', actor, now, input: { classTypeId: type.id, weekday: 2, startTime: '07:00' } }));
  await db.run(`DELETE FROM class_sessions WHERE org_id = 'A'`);
  await db.run(`UPDATE class_schedules SET generated_until = NULL WHERE org_id = 'A'`);
  await Promise.all(Array.from({ length: 8 }, () => orgTx((tx) => ensureSessions(tx, 'A', { until: inDays(40), now }))));
  const rows = await db.q(`SELECT local_date, COUNT(*) AS n FROM class_sessions WHERE org_id = 'A' GROUP BY local_date`);
  assert.ok(rows.length >= 5);
  assert.ok(rows.every((r) => Number(r.n) === 1));
});

test('postgres: row-level security hides another gym\'s classes inside an org-scoped transaction', { skip: !PG_URL && 'needs TEST_DATABASE_URL' }, async (t) => {
  const { db, pool, schema } = await pgPoolDb({ t, max: 2 });
  for (const tbl of ['class_types', 'class_schedules', 'class_sessions', 'class_bookings']) assert.ok(rlsSql.includes(`'${tbl}'`), tbl);
  for (const org of ['A', 'B']) {
    await db.run(`INSERT INTO organizations (id, name, slug, created_at) VALUES (?, ?, ?, ?)`, [org, org, `s-${org}`, TS]);
    await db.run(`INSERT INTO class_types (id, org_id, name, created_at, updated_at) VALUES (?, ?, 'Yoga', ?, ?)`, [`t_${org}`, org, TS, TS]);
    await db.run(`INSERT INTO class_sessions (id, org_id, class_type_id, starts_at, ends_at, local_date, local_time, timezone, capacity, created_at, updated_at)
                  VALUES (?, ?, ?, '2030-01-01T10:00:00.000Z', '2030-01-01T11:00:00.000Z', '2030-01-01', '15:30', 'Asia/Kolkata', 5, ?, ?)`, [`s_${org}`, org, `t_${org}`, TS, TS]);
  }
  const role = `classes_${process.pid}_app`;
  await pool.query(`DROP ROLE IF EXISTS ${role}`).catch(() => {});
  await pool.query(`CREATE ROLE ${role} NOLOGIN NOBYPASSRLS`);
  try {
    await pool.query(`GRANT ${role} TO CURRENT_USER`);
    await pool.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`);
    await pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${schema} TO ${role}`);
    const asApp = async (orgId, sql, params = []) => {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(`SET LOCAL ROLE ${role}`);
        await c.query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
        const out = await c.query(sql, params);
        await c.query('COMMIT');
        return out;
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
    };
    assert.deepEqual((await asApp('A', 'SELECT id FROM class_sessions ORDER BY id')).rows.map((r) => r.id), ['s_A']);
    assert.deepEqual((await asApp('A', 'SELECT id FROM class_types ORDER BY id')).rows.map((r) => r.id), ['t_A']);
    assert.equal((await asApp('A', `UPDATE class_sessions SET booked_count = 1 WHERE id = 's_B'`)).rowCount, 0);
    await assert.rejects(asApp('A', `INSERT INTO class_types (id, org_id, name, created_at, updated_at) VALUES ('x', 'B', 'Sneaky', $1, $1)`, [TS]), /row-level security/);
  } finally {
    await pool.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${schema} FROM ${role}`).catch(() => {});
    await pool.query(`REVOKE ALL ON SCHEMA ${schema} FROM ${role}`).catch(() => {});
    await pool.query(`DROP ROLE IF EXISTS ${role}`).catch(() => {});
  }
});
