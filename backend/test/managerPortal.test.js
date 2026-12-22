// ============================================================
// MANAGER PORTAL -- end-to-end tests against the real routes.
//
// Runs on in-memory SQLite by default; set TEST_DATABASE_URL to run the
// same tests on PostgreSQL (CI does), where the row-level-security tests at
// the bottom also run. Every test builds its own database and its own two
// gyms (A and B), so cross-tenant checks always have a real neighbour to
// try to reach.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../src/config.js';
import { memDb, pgPoolDb, restrictedPgDb, PG_URL } from './helpers/followupsDb.js';
import { applyManagerPortalSqlite, applyManagerPortalPg, widenUsersRoleSqlite } from '../scripts/lib/managerPortalSchema.js';
import { applyMemberOnboardingSqlite, applyMemberOnboardingPg } from '../scripts/lib/memberOnboardingSchema.js';
import managerRoutes from '../src/routes/manager.js';
import authRoutes from '../src/routes/auth.js';
import meRoutes from '../src/routes/me.js';
import messageRoutes from '../src/routes/messages.js';
import communityRoutes from '../src/routes/community.js';
import { endGymMembership } from '../src/services/enterprise/gymExit.js';
import { checkSubmission, declarationStatus, QUESTIONS, WAIVER_VERSION, VALID_DAYS } from '../src/services/manager/healthDeclaration.js';
import { hashPassword, JWT_ALGORITHM } from '../src/auth.js';
import { dayKey, shiftDayKey } from '../src/utils/time.js';
import {
  membershipEndDate, settleRegistration, validateAdditionalPayment, toPaise, activationSatisfied, membershipView, pickCurrent,
} from '../src/services/manager/memberships.js';
import { parseStoredPermissions, storedPermissions, sanitizePermissions, DEFAULT_MANAGER_PERMISSIONS } from '../src/services/manager/permissions.js';
import { _mockOutbox as outbox } from '../src/services/notifications/emailProvider.js';

const TZ = 'Asia/Kolkata';
const today = dayKey(new Date(), TZ);
const K = (d) => shiftDayKey(today, d);

/* ─────────────── unit: the rules ─────────────── */

test('end dates: calendar months, inclusive last day, month-end clamping', () => {
  assert.equal(membershipEndDate('2026-01-15', 1, 'month'), '2026-02-14');
  assert.equal(membershipEndDate('2026-11-01', 3, 'month'), '2027-01-31');
  assert.equal(membershipEndDate('2026-01-31', 1, 'month'), '2026-02-27'); // Feb has no 31st: clamped to the 28th, minus the day
  assert.equal(membershipEndDate('2026-03-01', 6, 'month'), '2026-08-31');
  assert.equal(membershipEndDate('2026-03-01', 1, 'year'), '2027-02-28');
  assert.equal(membershipEndDate('2026-03-01', 30, 'day'), '2026-03-30');
  assert.equal(membershipEndDate('2026-03-01', 2, 'week'), '2026-03-14');
  assert.throws(() => membershipEndDate('2026-02-30x', 1, 'month'));
  assert.throws(() => membershipEndDate('2026-03-01', 0, 'month'));
  assert.throws(() => membershipEndDate('2026-03-01', 1, 'decade'));
});

test('settlement: the server decides, the status must agree with the money', () => {
  // The spec's own example: ₹3,000 plan, ₹200 discount, ₹2,000 received.
  const ok = settleRegistration({ listPricePaise: 300000, discountPaise: 20000, status: 'PARTIAL', amountPaise: 200000 });
  assert.deepEqual(ok, { ok: true, payablePaise: 280000, receivedPaise: 200000, state: 'PARTIAL' });
  assert.equal(settleRegistration({ listPricePaise: 300000, status: 'PAID', amountPaise: 300000 }).state, 'PAID');
  assert.equal(settleRegistration({ listPricePaise: 300000, status: 'PAID', amountPaise: 299999 }).ok, false, 'paid in full means in full');
  assert.equal(settleRegistration({ listPricePaise: 300000, status: 'UNPAID', amountPaise: 100 }).ok, false, 'unpaid with money is a contradiction');
  assert.equal(settleRegistration({ listPricePaise: 300000, status: 'PARTIAL', amountPaise: 300000 }).ok, false, 'partial that covers everything is paid');
  assert.equal(settleRegistration({ listPricePaise: 300000, status: 'PARTIAL', amountPaise: 0 }).ok, false);
  assert.equal(settleRegistration({ listPricePaise: 300000, discountPaise: 300001, status: 'UNPAID' }).ok, false, 'discount above price');
  assert.equal(settleRegistration({ listPricePaise: 300000, discountPaise: -1, status: 'UNPAID' }).ok, false);
  assert.equal(settleRegistration({ listPricePaise: 300000, status: 'BOGUS' }).ok, false);
  assert.equal(settleRegistration({ listPricePaise: 300000, discountPaise: 300000, status: 'UNPAID' }).state, 'PAID', 'a free membership owes nothing');
  assert.equal(toPaise(0.1 + 0.2), 30, 'paise, not floating rupees');
  assert.equal(validateAdditionalPayment({ outstandingPaise: 80000, amountPaise: 80001 }).ok, false, 'no overpaying');
  assert.equal(validateAdditionalPayment({ outstandingPaise: 0, amountPaise: 100 }).ok, false);
  assert.equal(validateAdditionalPayment({ outstandingPaise: 80000, amountPaise: 80000 }).ok, true);
});

test('membership status is not payment status', () => {
  const sub = { id: 's', amount: 2800, discount_amount: 200, list_price: 3000, start_date: K(-10), end_date: K(20), lifecycle_status: 'ACTIVE' };
  const v = membershipView(sub, 200000, { tz: TZ, today });
  assert.equal(v.status, 'ACTIVE');
  assert.equal(v.paymentState, 'PARTIAL', 'active WITH dues outstanding');
  assert.equal(v.outstanding, 800);
  assert.equal(membershipView({ ...sub, end_date: K(-1) }, 280000, { tz: TZ, today }).status, 'EXPIRED', 'paid in full and still expired');
  assert.equal(membershipView({ ...sub, start_date: K(3), end_date: K(33) }, 0, { tz: TZ, today }).status, 'UPCOMING');
  assert.equal(membershipView({ ...sub, end_date: K(5) }, 0, { tz: TZ, today }).expiringSoon, true);
  assert.equal(activationSatisfied('ON_CREATE', 'UNPAID'), true);
  assert.equal(activationSatisfied('ON_ANY_PAYMENT', 'UNPAID'), false);
  assert.equal(activationSatisfied('ON_ANY_PAYMENT', 'PARTIAL'), true);
  assert.equal(activationSatisfied('ON_FULL_PAYMENT', 'PARTIAL'), false);
  const cur = pickCurrent([
    membershipView({ ...sub, id: 'old', start_date: K(-60), end_date: K(-31) }, 0, { tz: TZ, today }),
    membershipView({ ...sub, id: 'now' }, 0, { tz: TZ, today }),
    membershipView({ ...sub, id: 'next', start_date: K(21), end_date: K(50) }, 0, { tz: TZ, today }),
  ]);
  assert.equal(cur.id, 'now');
});

test('permissions: defaults exclude money corrections; staff.manage is never grantable', () => {
  assert.deepEqual(parseStoredPermissions(null), [...DEFAULT_MANAGER_PERMISSIONS]);
  assert.ok(!DEFAULT_MANAGER_PERMISSIONS.includes('payments.adjust'));
  assert.ok(!DEFAULT_MANAGER_PERMISSIONS.includes('reports.financial'));
  assert.ok(!DEFAULT_MANAGER_PERMISSIONS.includes('plans.manage'));
  assert.deepEqual(sanitizePermissions(['staff.manage', 'members.view', '*', 'nope']), ['members.view']);
  // A list saved before the biometric keys existed gets their defaults; one saved since is exact.
  assert.deepEqual(parseStoredPermissions(JSON.stringify(['staff.manage', 'reports.financial'])), ['reports.financial', 'access.view', 'access.manage']);
  assert.deepEqual(parseStoredPermissions(storedPermissions(['reports.financial'])), ['reports.financial'], 'the owner took them away');
  assert.ok(!DEFAULT_MANAGER_PERMISSIONS.includes('access.connect'), 'connecting devices is granted, never assumed');
  assert.deepEqual(parseStoredPermissions('not json'), [...DEFAULT_MANAGER_PERMISSIONS]);
});

test('sqlite: a database made before the portal is upgraded to allow MANAGER (defensive mode on)', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec(`CREATE TABLE users (id TEXT PRIMARY KEY, role          TEXT NOT NULL CHECK (role IN ('SUPER_ADMIN','GYM_OWNER','TRAINER','CLIENT')))`);
  raw.exec(`INSERT INTO users VALUES ('u1', 'CLIENT')`);
  assert.throws(() => raw.exec(`INSERT INTO users VALUES ('u2', 'MANAGER')`));
  assert.equal(widenUsersRoleSqlite(raw), true);
  raw.exec(`INSERT INTO users VALUES ('u2', 'MANAGER')`);
  assert.throws(() => raw.exec(`INSERT INTO users VALUES ('u3', 'NOBODY')`));
  assert.equal(widenUsersRoleSqlite(raw), false); // idempotent
  // Defensive mode is back on afterwards -- where this Node's node:sqlite has
  // it at all. Node 22.23 has no enableDefensive() and opens databases with
  // it off, so there is nothing to restore (the helper only toggles it when
  // the API exists); asserting it unconditionally failed CI on main.
  if (typeof raw.enableDefensive === 'function') {
    assert.throws(() => { raw.exec('PRAGMA writable_schema = ON'); raw.exec(`UPDATE sqlite_schema SET sql = sql WHERE name = 'users'`); });
  }
});

/* ─────────────── harness ─────────────── */

async function prepareDb(db) {
  if (db.driver === 'sqlite') {
    applyManagerPortalSqlite(db.raw);
    applyMemberOnboardingSqlite(db.raw);
    // Columns other migrations own that the routes read.
    for (const ddl of ['address TEXT', 'city TEXT', 'contact_phone TEXT']) {
      try { db.raw.exec(`ALTER TABLE gym_settings ADD COLUMN ${ddl}`); } catch { /* already there */ }
    }
    try { db.raw.exec('ALTER TABLE organizations ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0'); } catch { /* */ }
  } else {
    await applyManagerPortalPg((s) => db.exec(s));
    await applyMemberOnboardingPg((s) => db.exec(s));
    for (const ddl of ['address TEXT', 'city TEXT', 'contact_phone TEXT']) await db.exec(`ALTER TABLE gym_settings ADD COLUMN IF NOT EXISTS ${ddl}`);
    await db.exec('ALTER TABLE organizations ADD COLUMN IF NOT EXISTS is_demo INTEGER NOT NULL DEFAULT 0');
  }
}

async function seedGym(db, org) {
  const ts = '2026-01-01T00:00:00Z';
  await db.run(`INSERT INTO organizations (id, name, slug, created_at) VALUES (?, ?, ?, ?)`, [org, `Gym ${org}`, org, ts]);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?, ?, ?, 'x', 'GYM_OWNER', ?, 1, ?)`,
    [`owner_${org}`, org, `owner@${org}.in`, `Owner ${org}`, ts]);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?, ?, ?, 'x', 'TRAINER', ?, 1, ?)`,
    [`trainer_${org}`, org, `trainer@${org}.in`, `Trainer ${org}`, ts]);
  for (const [pid, name, amount, count, unit] of [['monthly', 'Monthly', 1200, 1, 'month'], ['quarterly', 'Quarterly', 3000, 3, 'month'], ['annual', 'Annual', 10000, 1, 'year']]) {
    await db.run(`INSERT INTO packages (id, org_id, name, amount, currency, period_days, duration_count, duration_unit, status) VALUES (?, ?, ?, ?, 'INR', 30, ?, ?, 'active')`,
      [`${pid}_${org}`, org, name, amount, count, unit]);
  }
}

const tokenFor = (claims) => jwt.sign({ name: 'Tester', ...claims }, config.jwtSecret, { algorithm: JWT_ALGORITHM, expiresIn: '1h' });
const owner = (org) => tokenFor({ sub: `owner_${org}`, role: 'GYM_OWNER', org });

async function world(t, { dbOverride } = {}) {
  const db = dbOverride || await memDb();
  if (!dbOverride) {
    await prepareDb(db);
    await seedGym(db, 'A');
    await seedGym(db, 'B');
  }
  const app = express();
  app.set('db', db);
  app.use(express.json());
  app.use('/api/auth', authRoutes(db));
  app.use('/api/manager', managerRoutes(db));
  app.use('/api/me', meRoutes(db));
  app.use('/api/messages', messageRoutes(db));
  app.use('/api/community', communityRoutes(db));
  app.use((err, _req, res, _next) => { res.status(500).json({ error: String(err?.message || err) }); });
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (method, path, { token, body } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, body: data, headers: res.headers };
  };
  return { db, call, base };
}

let keySeq = 0;
const key = () => `test-key-${Date.now()}-${++keySeq}`;
const registration = (over = {}) => ({
  name: 'Riya Sharma', email: `riya${++keySeq}@example.com`, phone: `98${String(10000000 + keySeq).slice(-8)}`,
  gender: 'female', planId: 'quarterly_A', startDate: today, discount: 0,
  payment: { status: 'PAID', amount: 3000, method: 'upi', reference: 'UPI123' },
  sendInvite: true, idempotencyKey: key(), ...over,
});

/** Provision a manager through the real owner flow and the real invite, and
 *  sign in through the real /auth/login. Returns their token. */
async function managerOf(w, org, { permissions } = {}) {
  const email = `mgr${++keySeq}@${org.toLowerCase()}.in`;
  const created = await w.call('POST', '/manager/staff', { token: owner(org), body: { name: `Manager ${org}`, email, ...(permissions ? { permissions } : {}) } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const mail = outbox().filter((m) => m.to === email).pop();
  assert.ok(mail, 'an invite email was produced');
  const token = decodeURIComponent(/token=([^\s"<]+)/.exec(mail.text)[1]);
  const accepted = await w.call('POST', '/manager/invites/accept', { body: { token, password: 'correct horse 42' } });
  assert.equal(accepted.status, 200, JSON.stringify(accepted.body));
  const login = await w.call('POST', '/auth/login', { body: { email, password: 'correct horse 42' } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  assert.equal(login.body.user.role, 'MANAGER');
  return { token: login.body.token, membershipId: created.body.id, email };
}

/* ─────────────── authentication & access ─────────────── */

test('access: only the gym owner and its managers get in; everyone else is refused', async (t) => {
  const w = await world(t);
  assert.equal((await w.call('GET', '/manager/session')).status, 401);
  assert.equal((await w.call('GET', '/manager/session', { token: tokenFor({ sub: 'trainer_A', role: 'TRAINER', org: 'A' }) })).status, 403);
  assert.equal((await w.call('GET', '/manager/session', { token: tokenFor({ sub: 'nobody', role: 'CLIENT', org: 'A' }) })).status, 403);
  const s = await w.call('GET', '/manager/session', { token: owner('A') });
  assert.equal(s.status, 200);
  assert.equal(s.body.role, 'GYM_OWNER');
  assert.ok(s.body.permissions.includes('staff.manage'));
  // A token naming the wrong gym for this owner is refused -- the database
  // must agree the person owns the gym in the claim.
  assert.equal((await w.call('GET', '/manager/session', { token: tokenFor({ sub: 'owner_A', role: 'GYM_OWNER', org: 'B' }) })).status, 403);
});

test('managers: provisioned by invite (no temporary password), sign in, default permissions only', async (t) => {
  const w = await world(t);
  const m = await managerOf(w, 'A');
  const s = await w.call('GET', '/manager/session', { token: m.token });
  assert.equal(s.status, 200);
  assert.equal(s.body.role, 'MANAGER');
  assert.equal(s.body.gym.id, 'A');
  assert.deepEqual([...s.body.permissions].sort(), [...DEFAULT_MANAGER_PERMISSIONS].sort());
  // The invite link is single-use.
  const mail = outbox().filter((x) => x.to === m.email).pop();
  const tok = decodeURIComponent(/token=([^\s"<]+)/.exec(mail.text)[1]);
  assert.equal((await w.call('POST', '/manager/invites/accept', { body: { token: tok, password: 'another pass 1' } })).status, 422);
  // Before accepting, nobody could have logged in: the stored hash is unusable.
  const row = await w.db.q1('SELECT password_hash FROM users WHERE email = ?', [m.email]);
  assert.ok(row.password_hash.startsWith('$2'));
  // Public registration as a manager does not exist; managers come only from an owner.
  assert.equal((await w.call('POST', '/manager/staff', { token: m.token, body: { name: 'X', email: 'x@y.in' } })).status, 403);
  // Owner-only screens stay owner-only.
  assert.equal((await w.call('GET', '/manager/staff', { token: m.token })).status, 403);
  assert.equal((await w.call('PUT', '/manager/settings', { token: m.token, body: { activationPolicy: 'ON_FULL_PAYMENT' } })).status, 403);
});

test('managers: permissions are enforced on the server, and revocation is immediate', async (t) => {
  const w = await world(t);
  const m = await managerOf(w, 'A');
  const plan = { name: 'Student', price: 900, durationCount: 1, durationUnit: 'month' };
  assert.equal((await w.call('POST', '/manager/plans', { token: m.token, body: plan })).status, 403, 'no plans.manage by default');
  assert.equal((await w.call('GET', '/manager/reports', { token: m.token })).status, 403, 'no financial reports by default');
  // The owner grants plans.manage -- and tries to grant staff.manage, which is stripped.
  const patched = await w.call('PATCH', `/manager/staff/${m.membershipId}`, { token: owner('A'), body: { permissions: [...DEFAULT_MANAGER_PERMISSIONS, 'plans.manage', 'staff.manage'] } });
  assert.equal(patched.status, 200);
  assert.equal((await w.call('POST', '/manager/plans', { token: m.token, body: plan })).status, 201, 'granted takes effect on the next request');
  assert.equal((await w.call('GET', '/manager/staff', { token: m.token })).status, 403, 'staff.manage was never granted');
  // Revoke and deactivate.
  await w.call('PATCH', `/manager/staff/${m.membershipId}`, { token: owner('A'), body: { permissions: ['members.view'] } });
  assert.equal((await w.call('POST', '/manager/members', { token: m.token, body: registration() })).status, 403);
  assert.equal((await w.call('POST', `/manager/staff/${m.membershipId}/deactivate`, { token: owner('A') })).status, 200);
  const after = await w.call('GET', '/manager/session', { token: m.token });
  assert.equal(after.status, 401, 'a deactivated manager loses their open session at once');
  assert.equal((await w.call('POST', '/auth/login', { body: { email: m.email, password: 'correct horse 42' } })).status, 403, 'and cannot sign in again');
  // The owner of gym B cannot touch gym A's manager.
  assert.equal((await w.call('POST', `/manager/staff/${m.membershipId}/reactivate`, { token: owner('B') })).status, 404);
  assert.equal((await w.call('POST', `/manager/staff/${m.membershipId}/reactivate`, { token: owner('A') })).status, 200);
  assert.equal((await w.call('GET', '/manager/session', { token: m.token })).status, 200);

  // ANOTHER SERVER INSTANCE: its account-active cache (30 s, per process)
  // was never invalidated, so requireAuth still lets the token through.
  // Simulated by switching the manager off directly in the database, which
  // skips invalidateUserActive(). The portal gate re-reads the membership
  // on every request, uncached, so every portal route still refuses at once:
  // no member data, no writes, no money.
  assert.equal((await w.call('GET', '/manager/members', { token: m.token })).status, 200, 'cache warm: the manager is in');
  await w.db.run(`UPDATE gym_memberships SET status = 'SUSPENDED' WHERE id = ?`, [m.membershipId]);
  await w.db.run(`UPDATE users SET active = 0 WHERE email = ?`, [m.email]);
  for (const [method, path, body] of [
    ['GET', '/manager/members'], ['GET', '/manager/today'], ['GET', '/manager/dashboard'],
    ['GET', '/manager/payments'], ['POST', '/manager/members', registration()],
  ]) {
    const res = await w.call(method, path, { token: m.token, body });
    assert.equal(res.status, 403, `${method} ${path} refused while the account cache is stale`);
  }
});

test('managers: a token for another gym is useless without a membership there', async (t) => {
  const w = await world(t);
  const m = await managerOf(w, 'A');
  const sub = jwt.decode(m.token).sub;
  const forged = tokenFor({ sub, role: 'MANAGER', org: 'B' }); // what a mis-minted or switch-gym token would carry
  assert.equal((await w.call('GET', '/manager/members', { token: forged })).status, 403);
});

test('managers: no back door into members\' private coaching messages or the community', async (t) => {
  const w = await world(t);
  // Narrowest possible manager: dashboard only. The refusal must not depend
  // on which portal permissions the owner granted.
  const m = await managerOf(w, 'A', { permissions: ['dashboard.view'] });
  const reg = await w.call('POST', '/manager/members', { token: owner('A'), body: registration() });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  const clientId = reg.body.memberId || reg.body.id || reg.body.member?.id;
  assert.ok(clientId, `registration returns the member id: ${JSON.stringify(reg.body)}`);
  await w.db.run(`INSERT INTO messages (id, org_id, from_user, to_user, client_id, type, body, channel, read, created_at)
                  VALUES ('msg_private', 'A', 'trainer_A', NULL, ?, 'message', 'private coaching note', 'inapp', 0, '2026-01-02T00:00:00Z')`, [clientId]);

  const thread = await w.call('GET', `/messages?client_id=${clientId}`, { token: m.token });
  assert.equal(thread.status, 403, 'a manager cannot read a coaching thread');
  assert.ok(!JSON.stringify(thread.body).includes('private coaching note'));
  assert.equal((await w.call('POST', '/messages', { token: m.token, body: { client_id: clientId, type: 'message', body: 'hi' } })).status, 403, 'nor write into one');
  assert.equal((await w.call('POST', '/messages/read', { token: m.token, body: { client_id: clientId } })).status, 403);
  assert.equal((await w.call('GET', '/messages/unread', { token: m.token })).status, 403);
  assert.equal((await w.call('GET', '/community/feed', { token: m.token })).status, 403, 'nor the trainer/owner view of the community');

  // Today opens with dashboard.view, but its member lists (names, phones,
  // birthdays, dues) follow members.view and the money permissions.
  const narrow = await w.call('GET', '/manager/today', { token: m.token });
  assert.equal(narrow.status, 200);
  assert.equal(narrow.body.renewals, null);
  assert.equal(narrow.body.dues, null);
  assert.equal(narrow.body.birthdays, null);
  assert.equal(typeof narrow.body.checkinsToday, 'number', 'the aggregate count is still shown');
  await w.call('PATCH', `/manager/staff/${m.membershipId}`, { token: owner('A'), body: { permissions: ['dashboard.view', 'members.view'] } });
  const viewer = await w.call('GET', '/manager/today', { token: m.token });
  assert.ok(Array.isArray(viewer.body.renewals) && Array.isArray(viewer.body.birthdays), 'members.view shows the lists');
  assert.equal(viewer.body.dues, null, 'but not dues without a money permission');
  assert.ok(viewer.body.renewals.every((r) => r.outstanding === null), 'nor amounts owed inside other lists');

  // Unchanged for the roles that own these threads: the gym's owner and trainer.
  assert.equal((await w.call('GET', `/messages?client_id=${clientId}`, { token: owner('A') })).status, 200);
  assert.equal((await w.call('GET', `/messages?client_id=${clientId}`, { token: tokenFor({ sub: 'trainer_A', role: 'TRAINER', org: 'A' }) })).status, 403, 'a trainer still sees only their own clients');
});

test('manager invites: switching an account off kills its open set-up link, and no new link is sent', async (t) => {
  const w = await world(t);
  const email = `pending${++keySeq}@a.in`;
  const created = await w.call('POST', '/manager/staff', { token: owner('A'), body: { name: 'Pending Manager', email } });
  assert.equal(created.status, 201);
  const mail = outbox().filter((x) => x.to === email).pop();
  const link = decodeURIComponent(/token=([^\s"<]+)/.exec(mail.text)[1]);
  assert.equal((await w.call('GET', `/manager/invites/preview?token=${encodeURIComponent(link)}`)).status, 200, 'the link works before deactivation');

  assert.equal((await w.call('POST', `/manager/staff/${created.body.id}/deactivate`, { token: owner('A') })).status, 200);
  const preview = await w.call('GET', `/manager/invites/preview?token=${encodeURIComponent(link)}`);
  assert.equal(preview.status, 422);
  assert.equal(preview.body.reason, 'revoked');
  const accept = await w.call('POST', '/manager/invites/accept', { body: { token: link, password: 'correct horse 42' } });
  assert.equal(accept.status, 422, 'a deactivated manager cannot claim the account');
  const row = await w.db.q1('SELECT email_verified FROM users WHERE email = ?', [email]);
  assert.equal(Number(row.email_verified), 0, 'nothing about the account changed');
  assert.equal((await w.call('POST', `/manager/staff/${created.body.id}/invite`, { token: owner('A') })).status, 409, 'no fresh link for a deactivated manager');

  // Reactivated, the owner can send a new link and it works.
  assert.equal((await w.call('POST', `/manager/staff/${created.body.id}/reactivate`, { token: owner('A') })).status, 200);
  assert.equal((await w.call('POST', `/manager/staff/${created.body.id}/invite`, { token: owner('A') })).status, 200);
  const fresh = outbox().filter((x) => x.to === email).pop();
  const freshLink = decodeURIComponent(/token=([^\s"<]+)/.exec(fresh.text)[1]);
  assert.notEqual(freshLink, link);
  assert.equal((await w.call('POST', '/manager/invites/accept', { body: { token: freshLink, password: 'correct horse 42' } })).status, 200);
});

test('member invites: a link issued before the account was switched off cannot claim it', async (t) => {
  const w = await world(t);
  const body = registration({ sendInvite: true });
  const reg = await w.call('POST', '/manager/members', { token: owner('A'), body });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  const clientId = reg.body.memberId || reg.body.id || reg.body.member?.id;
  const mail = outbox().filter((x) => x.to === body.email).pop();
  const link = decodeURIComponent(/token=([^\s"<]+)/.exec(mail.text)[1]);
  // Simulate an account switched off by some other path (not the portal's
  // deactivate, which also revokes the link): the link must still refuse.
  await w.db.run('UPDATE users SET active = 0 WHERE email = ?', [body.email]);
  const accept = await w.call('POST', '/manager/invites/accept', { body: { token: link, password: 'correct horse 42' } });
  assert.equal(accept.status, 422);
  assert.equal(accept.body.reason, 'inactive');
  await w.db.run('UPDATE users SET active = 1 WHERE email = ?', [body.email]);
  // The portal's own deactivate revokes the open link outright.
  assert.equal((await w.call('POST', `/manager/members/${clientId}/deactivate`, { token: owner('A'), body: { reason: 'left the gym' } })).status, 200);
  assert.equal((await w.call('GET', `/manager/invites/preview?token=${encodeURIComponent(link)}`)).body.reason, 'revoked');
  assert.equal((await w.call('POST', `/manager/members/${clientId}/invite`, { token: owner('A') })).status, 409);
});

/* ─────────────── members ─────────────── */

test('registration: paid in full creates member, membership, payment, receipt and invite atomically', async (t) => {
  const w = await world(t);
  const body = registration();
  const res = await w.call('POST', '/manager/members', { token: owner('A'), body: { ...body, price: 1, amount: 1, orgId: 'B' } });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  assert.ok(res.body.receiptNumber, 'a receipt number was issued');
  assert.equal(res.body.paymentState, 'PAID');
  assert.equal(res.body.invite.attempted, true);
  assert.equal(res.body.invite.delivered, false, 'no email provider in tests: honestly reported as not delivered');
  const sub = await w.db.q1('SELECT * FROM subscriptions WHERE id = ?', [res.body.membershipId]);
  assert.equal(sub.org_id, 'A', 'the gym comes from the token, never the body');
  assert.equal(Number(sub.amount), 3000, 'the price comes from the plan, never the body');
  assert.equal(sub.end_date, membershipEndDate(today, 3, 'month'));
  assert.equal(sub.lifecycle_status, 'ACTIVE');
  const user = await w.db.q1('SELECT u.* FROM users u JOIN clients c ON c.user_id = u.id WHERE c.id = ?', [res.body.memberId]);
  assert.equal(user.role, 'CLIENT');
  assert.equal(user.org_id, 'A');
  const gm = await w.db.q1('SELECT * FROM gym_memberships WHERE user_id = ?', [user.id]);
  assert.equal(gm.role, 'CLIENT', 'linked into the ecosystem like any other member');
  const pays = await w.db.q('SELECT * FROM payments WHERE subscription_id = ?', [sub.id]);
  assert.equal(pays.length, 1);
  assert.equal(pays[0].recorded_by, 'owner_A');
  const audits = await w.db.q('SELECT action FROM gym_audit_logs WHERE org_id = ? ORDER BY created_at', ['A']);
  assert.ok(audits.some((a) => a.action === 'member.registered'));
  assert.ok(audits.some((a) => a.action === 'payment.recorded'));
  const list = await w.call('GET', '/manager/members', { token: owner('A') });
  assert.equal(list.body.total, 1);
  assert.equal(list.body.members[0].status, 'ACTIVE');
  assert.equal(list.body.members[0].paymentState, 'PAID');
  // The member can claim the account and sign in to the normal member app.
  const mail = outbox().filter((x) => x.to === body.email).pop();
  const tok = decodeURIComponent(/token=([^\s"<]+)/.exec(mail.text)[1]);
  const preview = await w.call('GET', `/manager/invites/preview?token=${encodeURIComponent(tok)}`);
  assert.equal(preview.body.gymName, 'Gym A');
  assert.equal((await w.call('POST', '/manager/invites/accept', { body: { token: tok, password: 'member pass 99' } })).status, 200);
  const login = await w.call('POST', '/auth/login', { body: { email: body.email, password: 'member pass 99' } });
  assert.equal(login.status, 200);
  assert.equal(login.body.user.role, 'CLIENT');
  assert.equal(login.body.user.orgId, 'A');
});

test('registration: partial and unpaid are recorded honestly, invalid combinations are refused', async (t) => {
  const w = await world(t);
  const partial = await w.call('POST', '/manager/members', { token: owner('A'), body: registration({ discount: 200, payment: { status: 'PARTIAL', amount: 2000, method: 'cash' } }) });
  assert.equal(partial.status, 201, JSON.stringify(partial.body));
  const detail = await w.call('GET', `/manager/members/${partial.body.memberId}`, { token: owner('A') });
  assert.equal(detail.body.current.payable, 2800);
  assert.equal(detail.body.current.paid, 2000);
  assert.equal(detail.body.current.outstanding, 800);
  assert.equal(detail.body.current.paymentState, 'PARTIAL');
  assert.equal(detail.body.current.status, 'ACTIVE', 'the gym gives credit by default: active with dues');

  const unpaid = await w.call('POST', '/manager/members', { token: owner('A'), body: registration({ payment: { status: 'UNPAID' } }) });
  assert.equal(unpaid.status, 201);
  assert.equal((await w.db.q('SELECT * FROM payments WHERE subscription_id = ?', [unpaid.body.membershipId])).length, 0, 'no payment row for money not received');
  const sub = await w.db.q1('SELECT payment_status FROM subscriptions WHERE id = ?', [unpaid.body.membershipId]);
  assert.equal(sub.payment_status, 'pending', 'never marked paid just because a plan was chosen');

  for (const [why, over] of [
    ['unpaid with money', { payment: { status: 'UNPAID', amount: 500, method: 'cash' } }],
    ['paid in full short', { payment: { status: 'PAID', amount: 2999, method: 'cash' } }],
    ['discount above price', { discount: 5000, payment: { status: 'UNPAID' } }],
    ['no method', { payment: { status: 'PAID', amount: 3000 } }],
    ['future payment date', { payment: { status: 'PAID', amount: 3000, method: 'cash', paidOn: K(2) } }],
    ['other gym plan', { planId: 'quarterly_B' }],
    ['bad email', { email: 'not-an-email' }],
    ['missing name', { name: '' }],
    ['amount as text', { payment: { status: 'PAID', amount: '3000', method: 'cash' } }],
  ]) {
    const r = await w.call('POST', '/manager/members', { token: owner('A'), body: registration(over) });
    assert.ok([400, 422].includes(r.status), `${why}: expected a validation error, got ${r.status}`);
  }
  assert.equal((await w.call('GET', '/manager/members', { token: owner('A') })).body.total, 2, 'nothing half-created by the refusals');
});

test('registration: duplicates are prevented (email, retried submit, phone) without leaking other gyms', async (t) => {
  const w = await world(t);
  const body = registration();
  const first = await w.call('POST', '/manager/members', { token: owner('A'), body });
  assert.equal(first.status, 201);
  const replay = await w.call('POST', '/manager/members', { token: owner('A'), body });
  assert.equal(replay.status, 200, 'a retried submit with the same key returns the first result');
  assert.equal(replay.body.memberId, first.body.memberId);
  assert.equal((await w.db.q('SELECT id FROM payments WHERE org_id = ?', ['A'])).length, 1, 'and books the money once');
  const sameEmail = await w.call('POST', '/manager/members', { token: owner('A'), body: { ...registration(), email: body.email } });
  assert.equal(sameEmail.status, 409);
  assert.equal(sameEmail.body.code, 'member_exists');
  assert.equal(sameEmail.body.memberId, first.body.memberId);
  // Gym B registering gym A's member: refused, and told nothing about gym A.
  const crossGym = await w.call('POST', '/manager/members', { token: owner('B'), body: { ...registration({ planId: 'quarterly_B' }), email: body.email } });
  assert.equal(crossGym.status, 409);
  assert.equal(crossGym.body.code, 'email_in_use');
  assert.ok(!JSON.stringify(crossGym.body).includes('Gym A'));
  // An independent Barbell account is not attached by the desk.
  await w.db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES ('indie', NULL, 'indie@example.com', 'x', 'CLIENT', 'Indie', 1, ?)`, [new Date().toISOString()]);
  const indie = await w.call('POST', '/manager/members', { token: owner('A'), body: { ...registration(), email: 'indie@example.com' } });
  assert.equal(indie.status, 409);
  assert.equal(indie.body.code, 'existing_account');
  assert.equal((await w.db.q1(`SELECT org_id FROM users WHERE id = 'indie'`)).org_id, null, 'their account was left alone');
  // Same phone: warned, then allowed when confirmed (families share numbers).
  const phoneDupe = await w.call('POST', '/manager/members', { token: owner('A'), body: registration({ phone: body.phone }) });
  assert.equal(phoneDupe.status, 409);
  assert.equal(phoneDupe.body.code, 'phone_duplicate');
  assert.equal((await w.call('POST', '/manager/members', { token: owner('A'), body: registration({ phone: body.phone, confirmDuplicatePhone: true }) })).status, 201);
});

test('directory: search, filters, sorting and pagination', async (t) => {
  const w = await world(t);
  const mk = (over) => w.call('POST', '/manager/members', { token: owner('A'), body: registration(over) });
  await mk({ name: 'Aarav Mehta', planId: 'monthly_A', payment: { status: 'PAID', amount: 1200, method: 'cash' } });
  await mk({ name: 'Zoya Khan', payment: { status: 'UNPAID' } });
  await mk({ name: 'Kabir Rao', startDate: K(-200), planId: 'monthly_A', payment: { status: 'PAID', amount: 1200, method: 'cash', paidOn: K(-200) } }); // long expired
  for (let i = 0; i < 4; i += 1) await mk({ name: `Bulk ${i}` });
  const get = (qs) => w.call('GET', `/manager/members?${qs}`, { token: owner('A') }).then((r) => r.body);
  assert.equal((await get('q=zoya')).total, 1);
  assert.equal((await get('q=MEHTA')).members[0].name, 'Aarav Mehta');
  assert.equal((await get('status=EXPIRED')).members[0].name, 'Kabir Rao');
  assert.equal((await get('payment=UNPAID')).members[0].name, 'Zoya Khan');
  assert.equal((await get('plan=monthly_A')).total, 2);
  assert.equal((await get('sort=name&dir=asc')).members[0].name, 'Aarav Mehta');
  const p1 = await get('pageSize=3&page=1&sort=name&dir=asc');
  const p3 = await get('pageSize=3&page=3&sort=name&dir=asc');
  assert.equal(p1.pages, 3);
  assert.equal(p1.members.length, 3);
  assert.equal(p3.members.length, 1);
  assert.equal((await get(`from=${K(1)}`)).total, 0, 'registration-date filter');
});

test('member edit: details change with an audit trail; a claimed email belongs to the member', async (t) => {
  const w = await world(t);
  const reg = await w.call('POST', '/manager/members', { token: owner('A'), body: registration() });
  const id = reg.body.memberId;
  const ok = await w.call('PATCH', `/manager/members/${id}`, { token: owner('A'), body: { address: '12 MG Road', emergencyContactName: 'Mom', email: 'new.address@example.com' } });
  assert.equal(ok.status, 200);
  const d = await w.call('GET', `/manager/members/${id}`, { token: owner('A') });
  assert.equal(d.body.member.address, '12 MG Road');
  assert.equal(d.body.member.email, 'new.address@example.com');
  assert.equal(d.body.member.account.invite.status, 'REVOKED', 'the link sent to the old address stops working');
  await w.db.run(`UPDATE users SET email_verified = 1 WHERE email = 'new.address@example.com'`);
  assert.equal((await w.call('PATCH', `/manager/members/${id}`, { token: owner('A'), body: { email: 'other@example.com' } })).status, 409);
  const audit = await w.db.q1(`SELECT * FROM gym_audit_logs WHERE action = 'member.updated'`);
  assert.ok(JSON.parse(audit.before_json).address === null && JSON.parse(audit.after_json).address === '12 MG Road');
});

test('member edit: the desk cannot move the sign-in of a member who uses their own account (takeover guard)', async (t) => {
  const w = await world(t);
  // Registered at the desk, then the member signed in and accepted the terms
  // -- but never clicked a verification link.
  const reg = await w.call('POST', '/manager/members', { token: owner('A'), body: registration() });
  const id = reg.body.memberId;
  await w.db.run(`UPDATE users SET terms_accepted_at = '2026-12-01T00:00:00Z', email_verified = 0 WHERE id = (SELECT user_id FROM clients WHERE id = ?)`, [id]);
  assert.equal((await w.call('PATCH', `/manager/members/${id}`, { token: owner('A'), body: { email: 'desk.takeover@example.com' } })).status, 409);
  // A member who created their own account (no registered_by) is theirs too.
  await w.db.run(`UPDATE users SET terms_accepted_at = NULL WHERE id = (SELECT user_id FROM clients WHERE id = ?)`, [id]);
  await w.db.run('UPDATE clients SET registered_by = NULL WHERE id = ?', [id]);
  assert.equal((await w.call('PATCH', `/manager/members/${id}`, { token: owner('A'), body: { email: 'desk.takeover@example.com' } })).status, 409);
  // Other details stay editable.
  assert.equal((await w.call('PATCH', `/manager/members/${id}`, { token: owner('A'), body: { address: '7 Park St' } })).status, 200);
});

test('deactivation keeps history and ends the member\'s sessions', async (t) => {
  const w = await world(t);
  const reg = await w.call('POST', '/manager/members', { token: owner('A'), body: registration() });
  const m = await managerOf(w, 'A');
  assert.equal((await w.call('POST', `/manager/members/${reg.body.memberId}/deactivate`, { token: m.token, body: { reason: 'Moved away' } })).status, 403, 'not a default manager permission');
  assert.equal((await w.call('POST', `/manager/members/${reg.body.memberId}/deactivate`, { token: owner('A'), body: { reason: 'Moved away' } })).status, 200);
  const d = await w.call('GET', `/manager/members/${reg.body.memberId}`, { token: owner('A') });
  assert.equal(d.body.member.status, 'DEACTIVATED');
  assert.equal(d.body.memberships.length, 1, 'membership history kept');
  assert.equal(d.body.payments.length, 1, 'payment history kept');
  const renew = await w.call('POST', `/manager/members/${reg.body.memberId}/memberships`, { token: owner('A'), body: { planId: 'monthly_A', kind: 'RENEWAL', payment: { status: 'UNPAID' }, idempotencyKey: key() } });
  assert.equal(renew.status, 422);
});

/* ─────────────── memberships ─────────────── */

test('renewal: starts the day after the current one ends; overlaps are refused; expired renews from today', async (t) => {
  const w = await world(t);
  const reg = await w.call('POST', '/manager/members', { token: owner('A'), body: registration({ planId: 'monthly_A', payment: { status: 'PAID', amount: 1200, method: 'cash' } }) });
  const id = reg.body.memberId;
  const end = membershipEndDate(today, 1, 'month');
  const q = await w.call('POST', `/manager/members/${id}/memberships/quote`, { token: owner('A'), body: { planId: 'quarterly_A', kind: 'RENEWAL' } });
  assert.equal(q.body.startDate, shiftDayKey(end, 1));
  const overlap = await w.call('POST', `/manager/members/${id}/memberships`, { token: owner('A'), body: { planId: 'quarterly_A', kind: 'RENEWAL', startDate: end, payment: { status: 'UNPAID' }, idempotencyKey: key() } });
  assert.equal(overlap.status, 422);
  const renew = await w.call('POST', `/manager/members/${id}/memberships`, { token: owner('A'), body: { planId: 'quarterly_A', kind: 'RENEWAL', payment: { status: 'PARTIAL', amount: 1000, method: 'upi' }, idempotencyKey: key() } });
  assert.equal(renew.status, 201, JSON.stringify(renew.body));
  const d = await w.call('GET', `/manager/members/${id}`, { token: owner('A') });
  assert.equal(d.body.memberships.length, 2);
  assert.equal(d.body.current.planName, 'Monthly', 'the current one is still the one covering today');
  assert.equal(d.body.memberships.find((v) => v.kind === 'RENEWAL').status, 'UPCOMING');
  assert.equal(d.body.outstanding, 2000);
  // An expired member renews from today.
  const old = await w.call('POST', '/manager/members', { token: owner('A'), body: registration({ planId: 'monthly_A', startDate: K(-90), payment: { status: 'PAID', amount: 1200, method: 'cash', paidOn: K(-90) } }) });
  assert.equal((await w.call('GET', `/manager/members/${old.body.memberId}`, { token: owner('A') })).body.current.status, 'EXPIRED');
  const q2 = await w.call('POST', `/manager/members/${old.body.memberId}/memberships/quote`, { token: owner('A'), body: { planId: 'monthly_A', kind: 'RENEWAL' } });
  assert.equal(q2.body.startDate, today);
});

test('plan change: the old membership is cancelled with history, a credit is suggested from what was paid', async (t) => {
  const w = await world(t);
  const reg = await w.call('POST', '/manager/members', { token: owner('A'), body: registration({ planId: 'quarterly_A' }) });
  const id = reg.body.memberId;
  const q = await w.call('POST', `/manager/members/${id}/memberships/quote`, { token: owner('A'), body: { planId: 'annual_A', kind: 'UPGRADE' } });
  assert.equal(q.status, 200);
  assert.ok(q.body.suggestedCredit > 2900 && q.body.suggestedCredit <= 3000, `credit ${q.body.suggestedCredit} ~ almost all of the 3000 paid`);
  const up = await w.call('POST', `/manager/members/${id}/memberships`, { token: owner('A'), body: { planId: 'annual_A', kind: 'UPGRADE', discount: q.body.suggestedCredit, payment: { status: 'UNPAID' }, idempotencyKey: key() } });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  const d = await w.call('GET', `/manager/members/${id}`, { token: owner('A') });
  assert.equal(d.body.current.planName, 'Annual');
  assert.equal(d.body.memberships.find((v) => v.planName === 'Quarterly').status, 'CANCELLED');
  assert.ok(d.body.statusHistory.some((h) => h.to === 'CANCELLED' && /Changed to Annual/.test(h.reason)));
  assert.equal((await w.call('POST', `/manager/members/${id}/memberships`, { token: owner('A'), body: { planId: 'monthly_A', kind: 'NEW', payment: { status: 'UNPAID' }, idempotencyKey: key() } })).status, 422, 'a second concurrent membership is refused');
});

test('lifecycle: extend, freeze/unfreeze, cancel, and invalid jumps refused', async (t) => {
  const w = await world(t);
  const reg = await w.call('POST', '/manager/members', { token: owner('A'), body: registration() });
  const sid = reg.body.membershipId;
  const before = await w.db.q1('SELECT end_date FROM subscriptions WHERE id = ?', [sid]);
  const ext = await w.call('POST', `/manager/memberships/${sid}/extend`, { token: owner('A'), body: { days: 7, reason: 'Gym closed for repairs' } });
  assert.equal(ext.body.endDate, shiftDayKey(before.end_date, 7));
  assert.equal((await w.call('POST', `/manager/memberships/${sid}/unfreeze`, { token: owner('A') })).status, 422, 'not frozen');
  assert.equal((await w.call('POST', `/manager/memberships/${sid}/freeze`, { token: owner('A'), body: { reason: 'Travelling' } })).status, 200);
  assert.equal((await w.db.q1('SELECT lifecycle_status FROM subscriptions WHERE id = ?', [sid])).lifecycle_status, 'PAUSED');
  await w.db.run('UPDATE subscriptions SET paused_at = ? WHERE id = ?', [K(-5), sid]); // frozen five days ago
  const unf = await w.call('POST', `/manager/memberships/${sid}/unfreeze`, { token: owner('A') });
  assert.equal(unf.body.daysAdded, 5, 'frozen days are given back');
  assert.equal((await w.call('POST', `/manager/memberships/${sid}/cancel`, { token: owner('A'), body: { reason: 'Requested by member' } })).status, 200);
  assert.equal((await w.call('POST', `/manager/memberships/${sid}/freeze`, { token: owner('A'), body: { reason: 'x y z' } })).status, 422, 'cancelled is terminal');
  assert.equal((await w.call('POST', `/manager/memberships/${sid}/payments`, { token: owner('A'), body: { amount: 10, method: 'cash', idempotencyKey: key() } })).status, 422);
  const hist = await w.db.q('SELECT new_status FROM membership_status_history WHERE subscription_id = ? ORDER BY created_at', [sid]);
  assert.deepEqual(hist.map((h) => h.new_status), ['ACTIVE', 'PAUSED', 'ACTIVE', 'CANCELLED']);
});

test('activation policy: pay-first gyms hold an unpaid membership until it is paid', async (t) => {
  const w = await world(t);
  assert.equal((await w.call('PUT', '/manager/settings', { token: owner('A'), body: { activationPolicy: 'ON_FULL_PAYMENT' } })).status, 200);
  const reg = await w.call('POST', '/manager/members', { token: owner('A'), body: registration({ payment: { status: 'PARTIAL', amount: 1000, method: 'cash' } }) });
  assert.equal(reg.body.lifecycle, 'PENDING_PAYMENT');
  const list = await w.call('GET', '/manager/members?status=PENDING_PAYMENT', { token: owner('A') });
  assert.equal(list.body.total, 1);
  const pay = await w.call('POST', `/manager/memberships/${reg.body.membershipId}/payments`, { token: owner('A'), body: { amount: 2000, method: 'upi', idempotencyKey: key() } });
  assert.equal(pay.status, 201);
  assert.equal(pay.body.activated, true);
  assert.equal(pay.body.paymentState, 'PAID');
  assert.equal((await w.db.q1('SELECT lifecycle_status, status FROM subscriptions WHERE id = ?', [reg.body.membershipId])).lifecycle_status, 'ACTIVE');
});

/* ─────────────── payments ─────────────── */

test('payments: multiple payments settle the balance; overpaying, zero and duplicates are refused', async (t) => {
  const w = await world(t);
  const reg = await w.call('POST', '/manager/members', { token: owner('A'), body: registration({ payment: { status: 'UNPAID' } }) });
  const sid = reg.body.membershipId;
  const pay = (amount, k = key()) => w.call('POST', `/manager/memberships/${sid}/payments`, { token: owner('A'), body: { amount, method: 'cash', idempotencyKey: k } });
  assert.equal((await pay(0)).status, 422);
  assert.equal((await pay(-5)).status, 422);
  assert.equal((await pay(3000.01)).status, 422, 'more than is owed');
  const k1 = key();
  const p1 = await pay(1000, k1);
  assert.equal(p1.status, 201);
  assert.equal(p1.body.outstanding, 2000);
  assert.equal(p1.body.paymentState, 'PARTIAL');
  assert.ok(p1.body.receiptNumber);
  const again = await pay(1000, k1);
  assert.equal(again.status, 200, 'same key: the same payment, not a second');
  assert.equal(again.body.paymentId, p1.body.paymentId);
  assert.equal((await pay(1000)).status, 409, 'same amount seconds later from a second tab: stopped');
  await w.db.run(`UPDATE payments SET created_at = ? WHERE id = ?`, [new Date(Date.now() - 120_000).toISOString(), p1.body.paymentId]);
  const p2 = await pay(2000);
  assert.equal(p2.status, 201);
  assert.equal(p2.body.paymentState, 'PAID');
  assert.equal((await pay(1)).status, 422, 'nothing left to pay');
  const d = await w.call('GET', `/manager/members/${reg.body.memberId}`, { token: owner('A') });
  assert.equal(d.body.payments.length, 2);
  assert.ok(d.body.payments.every((p) => p.manual && p.recordedBy === 'Owner A'));
  assert.equal(d.body.current.outstanding, 0);
});

test('adjustments: refunds and corrections are audited, bounded, and owner-controlled', async (t) => {
  const w = await world(t);
  const reg = await w.call('POST', '/manager/members', { token: owner('A'), body: registration() });
  const d = await w.call('GET', `/manager/members/${reg.body.memberId}`, { token: owner('A') });
  const payId = d.body.payments[0].id;
  const m = await managerOf(w, 'A');
  const refund = (token, amount, over = {}) => w.call('POST', `/manager/payments/${payId}/adjust`, { token, body: { kind: 'REFUND', amount, reason: 'Member relocated', idempotencyKey: key(), ...over } });
  assert.equal((await refund(m.token, 500)).status, 403, 'managers cannot refund unless granted');
  assert.equal((await refund(owner('A'), 3001)).status, 422, 'cannot refund more than was paid');
  assert.equal((await refund(owner('A'), 500, { reason: 'no' })).status, 422, 'a reason is required');
  const ok = await refund(owner('A'), 500);
  assert.equal(ok.status, 201);
  assert.equal(ok.body.paymentState, 'PARTIAL');
  const after = await w.call('GET', `/manager/members/${reg.body.memberId}`, { token: owner('A') });
  assert.equal(after.body.current.paid, 2500);
  assert.equal(after.body.adjustments[0].amount, -500);
  const pay = await w.db.q1('SELECT amount FROM payments WHERE id = ?', [payId]);
  assert.equal(Number(pay.amount), 3000, 'the original payment row is never edited');
  assert.equal((await refund(owner('B'), 100)).status, 404, 'another gym cannot reach it');
  assert.ok(await w.db.q1(`SELECT id FROM gym_audit_logs WHERE action = 'payment.refunded'`));
});

test('receipts: a printable PDF for permitted staff, 404 across gyms', async (t) => {
  const w = await world(t);
  const reg = await w.call('POST', '/manager/members', { token: owner('A'), body: registration({ discount: 200, payment: { status: 'PARTIAL', amount: 2000, method: 'upi', reference: 'UTR-77' } }) });
  const pays = await w.db.q('SELECT id FROM payments WHERE subscription_id = ?', [reg.body.membershipId]);
  const pdf = await w.call('GET', `/manager/payments/${pays[0].id}/receipt`, { token: owner('A') });
  assert.equal(pdf.status, 200);
  assert.equal(pdf.headers.get('content-type'), 'application/pdf');
  assert.equal(pdf.body.subarray(0, 4).toString(), '%PDF');
  assert.equal((await w.call('GET', `/manager/payments/${pays[0].id}/receipt`, { token: owner('B') })).status, 404);
  const noReceipts = await managerOf(w, 'A', { permissions: ['members.view'] });
  assert.equal((await w.call('GET', `/manager/payments/${pays[0].id}/receipt`, { token: noReceipts.token })).status, 403);
});

/* ─────────────── cross-tenant ─────────────── */

test('tenant isolation: gym A\'s manager cannot see or touch anything of gym B', async (t) => {
  const w = await world(t);
  const b = await w.call('POST', '/manager/members', { token: owner('B'), body: registration({ planId: 'quarterly_B' }) });
  const bPay = (await w.db.q1('SELECT id FROM payments WHERE org_id = ?', ['B'])).id;
  const m = await managerOf(w, 'A', { permissions: [...DEFAULT_MANAGER_PERMISSIONS, 'payments.adjust', 'plans.manage', 'members.deactivate', 'reports.financial'] });
  const tries = [
    ['GET', `/manager/members/${b.body.memberId}`],
    ['PATCH', `/manager/members/${b.body.memberId}`, { name: 'Hacked' }],
    ['POST', `/manager/members/${b.body.memberId}/notes`, { body: 'x' }],
    ['POST', `/manager/members/${b.body.memberId}/deactivate`, { reason: 'because' }],
    ['POST', `/manager/members/${b.body.memberId}/memberships`, { planId: 'monthly_A', kind: 'RENEWAL', payment: { status: 'UNPAID' }, idempotencyKey: key() }],
    ['POST', `/manager/memberships/${b.body.membershipId}/payments`, { amount: 1, method: 'cash', idempotencyKey: key() }],
    ['POST', `/manager/memberships/${b.body.membershipId}/extend`, { days: 30, reason: 'free month' }],
    ['POST', `/manager/memberships/${b.body.membershipId}/cancel`, { reason: 'sabotage' }],
    ['POST', `/manager/payments/${bPay}/adjust`, { kind: 'REFUND', amount: 1, reason: 'stealing', idempotencyKey: key() }],
    ['GET', `/manager/payments/${bPay}/receipt`],
    ['PATCH', '/manager/plans/quarterly_B', { price: 1 }],
    ['POST', '/manager/plans/quarterly_B/archive'],
    ['POST', `/manager/members/${b.body.memberId}/photo`, { image: 'data:image/png;base64,iVBORw0KGgo=' }],
    ['DELETE', `/manager/members/${b.body.memberId}/photo`],
    ['POST', `/manager/members/${b.body.memberId}/checkin`],
  ];
  for (const [method, path, body] of tries) {
    const r = await w.call(method, path, { token: m.token, body });
    assert.ok([404, 422].includes(r.status), `${method} ${path} -> ${r.status} (must not succeed or reveal)`);
  }
  const list = await w.call('GET', '/manager/members', { token: m.token });
  assert.equal(list.body.total, 0);
  const pays = await w.call('GET', '/manager/payments', { token: m.token });
  assert.equal(pays.body.total, 0);
  const rep = await w.call('GET', '/manager/reports', { token: m.token });
  assert.equal(rep.body.finance.collected, 0);
  // And gym B's data is untouched.
  const bSub = await w.db.q1('SELECT * FROM subscriptions WHERE id = ?', [b.body.membershipId]);
  assert.equal(bSub.lifecycle_status, 'ACTIVE');
  assert.equal((await w.db.q1('SELECT name FROM users u JOIN clients c ON c.user_id = u.id WHERE c.id = ?', [b.body.memberId])).name, 'Riya Sharma');
  assert.equal(Number((await w.db.q1(`SELECT amount FROM packages WHERE id = 'quarterly_B'`)).amount), 3000);
});

/* ─────────────── dashboard, reports, exports ─────────────── */

test('dashboard and reports come from the database; financials need permission', async (t) => {
  const w = await world(t);
  const mk = (over) => w.call('POST', '/manager/members', { token: owner('A'), body: registration(over) });
  await mk({ payment: { status: 'PAID', amount: 3000, method: 'upi' } });
  await mk({ discount: 200, payment: { status: 'PARTIAL', amount: 2000, method: 'cash' } });
  await mk({ payment: { status: 'UNPAID' } });
  await mk({ planId: 'monthly_A', startDate: K(-60), payment: { status: 'PAID', amount: 1200, method: 'cash', paidOn: K(-60) } }); // expired
  await w.call('POST', '/manager/members', { token: owner('B'), body: registration({ planId: 'annual_B', payment: { status: 'PAID', amount: 10000, method: 'card' } }) });

  const dash = await w.call('GET', `/manager/dashboard?from=${K(-90)}&to=${today}`, { token: owner('A') });
  assert.equal(dash.status, 200);
  assert.equal(dash.body.membership.total, 4);
  assert.equal(dash.body.membership.active, 3);
  assert.equal(dash.body.membership.expired, 1);
  assert.equal(dash.body.finance.pendingAmount, 3800, '800 partial + 3000 unpaid');
  assert.equal(dash.body.finance.partiallyPaid, 1);
  assert.equal(dash.body.finance.totalCollected, 6200, 'gym B\'s 10000 is not here');
  const methods = Object.fromEntries(dash.body.finance.byMethod.map((x) => [x.key, x.amount]));
  assert.equal(methods.upi, 3000);
  assert.equal(methods.cash, 3200);
  // Comparison with the same-length window before, and the 14-day visits.
  assert.equal(dash.body.membership.owing, 2, 'the partly paid and the unpaid member owe money');
  assert.deepEqual(dash.body.previous.range, { from: K(-181), to: K(-91) });
  assert.equal(dash.body.previous.newInRange, 0);
  assert.equal(dash.body.previous.collectedInRange, 0);
  assert.equal(dash.body.visits.length, 14);
  assert.equal(dash.body.visits[13].date, today);
  // The member list's tab counts and "owes money" filter agree with it.
  const owes = await w.call('GET', '/manager/members?owes=1', { token: owner('A') });
  assert.equal(owes.body.total, 2);
  assert.ok(owes.body.members.every((x) => x.outstanding > 0));
  assert.equal(owes.body.counts.ALL, 4, 'gym B\'s member is not counted');
  assert.equal(owes.body.counts.OWES, 2);
  assert.equal(owes.body.counts.EXPIRED, 1);

  const m = await managerOf(w, 'A');
  const mDash = await w.call('GET', '/manager/dashboard', { token: m.token });
  assert.equal(mDash.status, 200);
  assert.equal(mDash.body.finance, undefined, 'no financial overview without reports.financial');

  const rep = await w.call('GET', `/manager/reports?from=${K(-90)}&to=${today}`, { token: owner('A') });
  assert.equal(rep.body.finance.collected, 6200);
  assert.equal(rep.body.members.newRegistrations, 4);
  assert.equal(rep.body.members.expirations, 1);
  assert.equal(rep.body.members.renewalRate, 0);

  await mk({ name: '=HYPERLINK("http://evil")', payment: { status: 'UNPAID' } });
  const csv = await w.call('GET', '/manager/reports/export/members.csv', { token: owner('A') });
  assert.equal(csv.status, 200);
  const text = csv.body.toString('utf8');
  assert.ok(text.includes(`"'=HYPERLINK(""http://evil"")"`), 'a formula is neutralised, not executed');
  assert.ok(!text.includes('Gym B'));
});

/* ─────────────── PostgreSQL row-level security ─────────────── */

test('RLS: inside a gym-scoped transaction the database itself hides other gyms\' rows', { skip: !PG_URL && 'set TEST_DATABASE_URL to run against PostgreSQL' }, async (t) => {
  // Every statement below runs as a NOSUPERUSER, NOBYPASSRLS role (the
  // server's test user is usually a superuser, which skips RLS and would
  // make this test pass whatever the policies say).
  const { db, admin, grant, whoami, role } = await restrictedPgDb({ t });
  await applyManagerPortalPg((s) => admin.query(s));
  await admin.query(`ALTER TABLE gym_settings ADD COLUMN IF NOT EXISTS address TEXT, ADD COLUMN IF NOT EXISTS city TEXT, ADD COLUMN IF NOT EXISTS contact_phone TEXT`);
  await admin.query(`ALTER TABLE organizations ADD COLUMN IF NOT EXISTS is_demo INTEGER NOT NULL DEFAULT 0`);
  await grant(); // the tables the portal migration just added
  const me = await whoami();
  assert.equal(me.name, role, 'statements run as the restricted role');
  assert.equal(me.super, false, 'not a superuser');
  assert.equal(me.bypass, false, 'not BYPASSRLS');

  // RLS applies to the table owner too (FORCE), so seed with it unset.
  await seedGym(db, 'A');
  await seedGym(db, 'B');
  const ts = new Date().toISOString();
  for (const org of ['A', 'B']) {
    await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?, ?, ?, 'x', 'CLIENT', 'M', 1, ?)`, [`u_${org}`, org, `m@${org}.in`, ts]);
    await db.run(`INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?, ?, ?, ?)`, [`c_${org}`, `u_${org}`, org, ts]);
    await db.run(`INSERT INTO gym_audit_logs (id, org_id, action, created_at) VALUES (?, ?, 'x', ?)`, [`g_${org}`, org, ts]);
    await db.run(`INSERT INTO member_notes (id, org_id, client_id, body, created_at) VALUES (?, ?, ?, 'n', ?)`, [`n_${org}`, org, `c_${org}`, ts]);
    await db.run(`INSERT INTO payment_adjustments (id, org_id, client_id, kind, amount, reason, created_by, created_at) VALUES (?, ?, ?, 'CORRECTION', 1, 'r', ?, ?)`, [`a_${org}`, org, `c_${org}`, `owner_${org}`, ts]);
    // Health declarations can only be written inside their own gym's context.
    await db.tx((tx) => tx.run(`INSERT INTO health_declarations (id, org_id, client_id, answers_json, details, flagged, waiver_version, waiver_text, signed_name, source, created_at)
      VALUES (?, ?, ?, '{}', 'secret ${org}', 1, 'v1', 'w', 'Signed ${org}', 'MEMBER', ?)`, [`h_${org}`, org, `c_${org}`, ts]), { orgId: org });
  }
  for (const table of ['gym_audit_logs', 'member_notes', 'payment_adjustments', 'clients', 'packages', 'health_declarations']) {
    // A query with NO org filter at all -- the miswritten query RLS exists for.
    const seen = await db.tx((tx) => tx.q(`SELECT org_id FROM ${table}`), { orgId: 'A' });
    assert.ok(seen.length > 0, `${table}: gym A sees its own rows`);
    assert.ok(seen.every((r) => r.org_id === 'A'), `${table}: gym B's rows are invisible inside gym A's transaction`);
  }
  await assert.rejects(
    db.tx((tx) => tx.run(`INSERT INTO member_notes (id, org_id, client_id, body, created_at) VALUES ('evil', 'B', 'c_B', 'x', ?)`, [ts]), { orgId: 'A' }),
    /row-level security/i, 'cannot write into another gym from gym A\'s transaction');

  // HEALTH DECLARATIONS ARE STRICT (audit F2): a missing, empty or unknown
  // gym context sees nothing and writes nothing -- never "every gym".
  const count = (orgId) => db.tx((tx) => tx.q1('SELECT COUNT(*) AS n FROM health_declarations'), { orgId }).then((r) => Number(r.n));
  assert.equal(Number((await db.q1('SELECT COUNT(*) AS n FROM health_declarations')).n), 0, 'no context at all: nothing');
  assert.equal(await count(''), 0, 'empty context: nothing');
  assert.equal(await count('no_such_gym'), 0, 'a gym that does not exist: nothing');
  assert.equal(await count('A'), 1, 'gym A: exactly its own');
  assert.equal(await count('B'), 1, 'gym B: exactly its own');
  const insert = (org, ctx, idv) => db.tx((tx) => tx.run(`INSERT INTO health_declarations (id, org_id, client_id, answers_json, details, flagged, waiver_version, waiver_text, signed_name, source, created_at)
      VALUES (?, ?, ?, '{}', '', 0, 'v1', 'w', 'x', 'MEMBER', ?)`, [idv, org, `c_${org}`, ts]), ctx === undefined ? {} : { orgId: ctx });
  await assert.rejects(insert('A', undefined, 'h_noctx'), /row-level security/i, 'no context: cannot write');
  await assert.rejects(insert('A', '', 'h_empty'), /row-level security/i, 'empty context: cannot write');
  await assert.rejects(insert('B', 'A', 'h_cross'), /row-level security/i, 'gym A cannot write a declaration for gym B');
  const crossUpd = await db.tx((tx) => tx.run(`UPDATE health_declarations SET details = 'tampered' WHERE org_id = 'B'`), { orgId: 'A' });
  assert.equal(crossUpd.changes, 0, 'gym A cannot alter gym B\'s');
  const crossDel = await db.tx((tx) => tx.run(`DELETE FROM health_declarations WHERE org_id = 'B'`), { orgId: 'A' });
  assert.equal(crossDel.changes, 0, 'gym A cannot delete gym B\'s');
  const noCtxDel = await db.run('DELETE FROM health_declarations');
  assert.equal(noCtxDel.changes, 0, 'a delete with no context removes nothing');
  await assert.rejects(
    db.tx((tx) => tx.run(`UPDATE health_declarations SET org_id = 'B' WHERE id = 'h_A'`), { orgId: 'A' }),
    /row-level security/i, 'a declaration cannot be moved to another gym');
  assert.equal(await count('B'), 1);
  assert.equal((await db.tx((tx) => tx.q1(`SELECT details FROM health_declarations WHERE id = 'h_B'`), { orgId: 'B' })).details, 'secret B', 'gym B\'s row unchanged');

  // The member-self exception (audit N1): only that member's own rows, only
  // for reading and deleting -- never another member's, never a write.
  const selfSees = await db.tx((tx) => tx.q('SELECT client_id FROM health_declarations'), { selfClientId: 'c_A' });
  assert.deepEqual(selfSees.map((r) => r.client_id), ['c_A'], 'self context: exactly their own row, from no gym context');
  assert.equal((await db.tx((tx) => tx.run(`DELETE FROM health_declarations WHERE client_id = 'c_B'`), { selfClientId: 'c_A' })).changes, 0,
    'self context cannot delete another member\'s');
  await assert.rejects(
    db.tx((tx) => tx.run(`INSERT INTO health_declarations (id, org_id, client_id, answers_json, details, flagged, waiver_version, waiver_text, signed_name, source, created_at)
      VALUES ('h_self', 'A', 'c_A', '{}', '', 0, 'v1', 'w', 'x', 'MEMBER', ?)`, [ts]), { selfClientId: 'c_A' }),
    /row-level security/i, 'nothing is written through the self exception');
  // Nor moved into another gym through it. The exception lives only in the
  // SELECT and DELETE policies, so an UPDATE never sees the member's rows
  // from another gym: it matches nothing (no error -- there is no row for
  // WITH CHECK to reject). This once succeeded when the exception sat in
  // the FOR ALL policy, and moved gym A's medical answers into gym B.
  const crossMove = await db.tx((tx) => tx.run(`UPDATE health_declarations SET org_id = 'B' WHERE id = 'h_A'`), { selfClientId: 'c_A', orgId: 'B' });
  assert.equal(crossMove.changes, 0, 'nor moved into another gym through it');
  const selfEdit = await db.tx((tx) => tx.run(`UPDATE health_declarations SET details = 'edited' WHERE client_id = 'c_A'`), { selfClientId: 'c_A' });
  assert.equal(selfEdit.changes, 0, 'the self exception is read and delete only: no UPDATE through it');
  const stillA = await db.tx((tx) => tx.q1(`SELECT org_id, details FROM health_declarations WHERE id = 'h_A'`), { orgId: 'A' });
  assert.deepEqual({ ...stillA }, { org_id: 'A', details: 'secret A' }, 'gym A\'s declaration is where it was, untouched');
  assert.equal(await count('A'), 1);

  // And the real routes run on this database too, with legitimate access intact.
  const w = await world(t, { dbOverride: db });
  const reg = await w.call('POST', '/manager/members', { token: owner('A'), body: registration() });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  assert.equal((await w.call('GET', '/manager/members', { token: owner('B') })).body.total, 1, 'gym B sees only its own seeded member');
  const mid = reg.body.memberId;
  const desk = await w.call('POST', `/manager/members/${mid}/health`, { token: owner('A'), body: declaration() });
  assert.equal(desk.status, 201, JSON.stringify(desk.body));
  assert.equal(desk.body.health.recordedBy, 'Owner A');
  const read = await w.call('GET', `/manager/members/${mid}/health`, { token: owner('A') });
  assert.equal(read.status, 200);
  assert.equal(read.body.current.status, 'CURRENT', 'the gym reads its own declaration through the portal');
  assert.equal((await w.call('GET', `/manager/members/${mid}/health`, { token: owner('B') })).status, 404, 'another gym cannot');
  assert.equal((await w.call('GET', '/manager/members?waiver=missing', { token: owner('A') })).body.members.some((m) => m.id === mid), false);

  // The member's own app, export and account deletion -- each runs inside the gym's context.
  const uid = (await db.q1('SELECT user_id FROM clients WHERE id = ?', [mid])).user_id;
  const email = (await db.q1('SELECT email FROM users WHERE id = ?', [uid])).email;
  const member = tokenFor({ sub: uid, role: 'CLIENT', org: 'A' });
  assert.equal((await w.call('PUT', '/manager/settings', { token: owner('A'), body: { healthFormInApp: true } })).status, 200);
  const mine = await w.call('GET', '/me/health-declaration', { token: member });
  assert.equal(mine.body.current.status, 'CURRENT', JSON.stringify(mine.body));
  assert.equal((await w.call('POST', '/me/health-declaration', { token: member, body: declaration() })).status, 201);
  const exp = await w.call('GET', '/me/export', { token: member });
  assert.equal(exp.status, 200);
  const exported = Buffer.isBuffer(exp.body) ? JSON.parse(exp.body.toString('utf8')) : exp.body;
  assert.equal(exported.data.health_declarations.length, 2, 'the export includes their declarations');
  assert.equal(await count('A'), 3);

  // Deletion that cannot remove them fails honestly (audit F1): revoke the
  // app role's DELETE on the table, as a broken grant would.
  await admin.query(`REVOKE DELETE ON health_declarations FROM ${role}`);
  const failed = await w.call('POST', '/me/delete-account', { token: member, body: { confirm: email } });
  assert.equal(failed.status, 500, JSON.stringify(failed.body));
  assert.equal((await db.q1('SELECT name, active FROM users WHERE id = ?', [uid])).active, 1, 'not closed');
  assert.notEqual((await db.q1('SELECT name FROM users WHERE id = ?', [uid])).name, 'Deleted member', 'not anonymised');
  assert.equal(await count('A'), 3, 'their declarations are still there, and the account says so');
  await admin.query(`GRANT DELETE ON health_declarations TO ${role}`);
  const done = await w.call('POST', '/me/delete-account', { token: member, body: { confirm: email } });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(await count('A'), 1, 'both of their declarations are gone; the other member\'s stays');
  const left = await admin.query(`SELECT COUNT(*)::int AS n FROM health_declarations WHERE client_id = $1`, [mid]);
  assert.equal(left.rows[0].n, 0, 'checked as the superuser too: nothing left behind');
  assert.equal((await db.q1('SELECT name FROM users WHERE id = ?', [uid])).name, 'Deleted member');

  // AUDIT N1/N2: a member who signed at gym A, then LEFT the gym (their row
  // moves to the independent org; the declaration stays gym A's), still
  // gets it in their export, and deleting their account removes it.
  const mover = await w.call('POST', '/manager/members', { token: owner('A'), body: registration() });
  assert.equal(mover.status, 201);
  const moverEmail = (await db.q1('SELECT u.email, u.id FROM clients c JOIN users u ON u.id = c.user_id WHERE c.id = ?', [mover.body.memberId]));
  assert.equal((await w.call('POST', `/manager/members/${mover.body.memberId}/health`, { token: owner('A'), body: declaration({ details: '' }) })).status, 201);
  const moved = await endGymMembership(db, { clientId: mover.body.memberId, reason: 'left', endedBy: moverEmail.id });
  assert.equal(moved.ok, true, JSON.stringify(moved));
  const nowOrg = (await db.q1('SELECT org_id FROM clients WHERE id = ?', [mover.body.memberId])).org_id;
  assert.notEqual(nowOrg, 'A', 'the member left gym A');
  const moverToken = tokenFor({ sub: moverEmail.id, role: 'CLIENT', org: nowOrg });
  const moverExport = await w.call('GET', '/me/export', { token: moverToken });
  assert.equal(moverExport.status, 200, JSON.stringify(moverExport.body));
  assert.equal(moverExport.body.data.health_declarations.length, 1, 'their declaration from the gym they left is in their export');
  const moverDel = await w.call('POST', '/me/delete-account', { token: moverToken, body: { confirm: moverEmail.email } });
  assert.equal(moverDel.status, 200, JSON.stringify(moverDel.body));
  const moverLeft = await admin.query('SELECT COUNT(*)::int AS n FROM health_declarations WHERE client_id = $1', [mover.body.memberId]);
  assert.equal(moverLeft.rows[0].n, 0, 'checked as the superuser: nothing left at the gym they left');

  // Removing a gym's member (cascade) still removes their declarations.
  await db.tx(async (tx) => {
    await tx.run("DELETE FROM member_notes WHERE client_id = 'c_B'");
    await tx.run("DELETE FROM payment_adjustments WHERE client_id = 'c_B'");
    await tx.run("DELETE FROM clients WHERE id = 'c_B'");
  }, { orgId: 'B' });
  assert.equal(await count('B'), 0, 'ON DELETE CASCADE removes them beneath row-level security');
});

test('member photo: set and removed at the desk, shared with the member’s own profile photo', async (t) => {
  const w = await world(t);
  const reg = await w.call('POST', '/manager/members', { token: owner('A'), body: registration() });
  const id = reg.body.memberId;
  const png = 'data:image/png;base64,' + Buffer.alloc(64, 7).toString('base64');
  assert.equal((await w.call('POST', `/manager/members/${id}/photo`, { token: owner('A'), body: { image: 'data:text/html;base64,PGI+' } })).status, 422, 'only images');
  assert.equal((await w.call('POST', `/manager/members/${id}/photo`, { token: owner('A'), body: { image: png } })).status, 200);
  const d = await w.call('GET', `/manager/members/${id}`, { token: owner('A') });
  assert.equal(d.body.member.photo, png);
  const u = await w.db.q1('SELECT u.avatar FROM users u JOIN clients c ON c.user_id = u.id WHERE c.id = ?', [id]);
  assert.equal(u.avatar, png, 'one photo: the same column the member app reads');
  const viewer = await managerOf(w, 'A', { permissions: ['members.view'] });
  assert.equal((await w.call('DELETE', `/manager/members/${id}/photo`, { token: viewer.token })).status, 403);
  assert.equal((await w.call('DELETE', `/manager/members/${id}/photo`, { token: owner('A') })).status, 200);
  assert.equal((await w.call('GET', `/manager/members/${id}`, { token: owner('A') })).body.member.photo, null);
});

/* ─────────────── front desk: enquiries, check-in, today, search ─────────────── */
test('enquiries: captured, followed up, lost with a reason, and converted by registering', async (t) => {
  const w = await world(t);
  const o = owner('A');
  const bad = await w.call('POST', '/manager/leads', { token: o, body: { name: 'X', phone: '12' } });
  assert.equal(bad.status, 422);
  const made = await w.call('POST', '/manager/leads', { token: o, body: { name: 'Kabir Rao', phone: '9876500001', source: 'instagram', interest: 'Weight loss' } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const lead = made.body.lead;
  assert.equal(lead.status, 'NEW');
  assert.equal(lead.nextFollowUp, today, 'a new enquiry is due today');
  // A partial edit leaves everything else alone.
  const edited = await w.call('PATCH', `/manager/leads/${lead.id}`, { token: o, body: { status: 'CONTACTED', nextFollowUp: '2099-01-01' } });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.lead.source, 'instagram');
  assert.equal(edited.body.lead.interest, 'Weight loss');
  assert.equal(edited.body.lead.status, 'CONTACTED');
  let list = await w.call('GET', '/manager/leads?status=DUE', { token: o });
  assert.equal(list.body.leads.length, 0, 'not due until its follow-up date');
  // Lost needs a reason.
  const other = (await w.call('POST', '/manager/leads', { token: o, body: { name: 'Nisha', phone: '9876500002' } })).body.lead;
  assert.equal((await w.call('PATCH', `/manager/leads/${other.id}`, { token: o, body: { status: 'LOST' } })).status, 422);
  assert.equal((await w.call('PATCH', `/manager/leads/${other.id}`, { token: o, body: { status: 'LOST', lostReason: 'Too far away' } })).status, 200);
  // Registering from the enquiry converts it in the same transaction.
  const reg = await w.call('POST', '/manager/members', { token: o, body: registration({ name: 'Kabir Rao', phone: '9876500001', leadId: lead.id }) });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  list = await w.call('GET', '/manager/leads', { token: o });
  const conv = list.body.leads.find((l) => l.id === lead.id);
  assert.equal(conv.status, 'CONVERTED');
  assert.equal(conv.convertedMemberId, reg.body.memberId);
  assert.equal(list.body.counts.CONVERTED, 1);
  assert.equal(list.body.conversionRate, 50);
  assert.equal((await w.call('PATCH', `/manager/leads/${lead.id}`, { token: o, body: { status: 'NEW' } })).status, 422, 'a converted enquiry is closed');
  // An existing member's phone is flagged, not silently duplicated.
  const dup = await w.call('POST', '/manager/leads', { token: o, body: { name: 'Kabir again', phone: '+91 98765 00001' } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.code, 'is_member');
  // Another gym sees none of it.
  assert.equal((await w.call('GET', '/manager/leads', { token: owner('B') })).body.leads.length, 0);
  assert.equal((await w.call('PATCH', `/manager/leads/${other.id}`, { token: owner('B'), body: { name: 'Hacked' } })).status, 404);
  // Without the permission: refused.
  const viewer = await managerOf(w, 'A', { permissions: ['members.view'] });
  assert.equal((await w.call('GET', '/manager/leads', { token: viewer.token })).status, 403);
});

test('check-in: one per day into attendance, with honest warnings, never for a deactivated member', async (t) => {
  const w = await world(t);
  const o = owner('A');
  const paid = await w.call('POST', '/manager/members', { token: o, body: registration() });
  const owes = await w.call('POST', '/manager/members', { token: o, body: registration({ payment: { status: 'PARTIAL', amount: 1000, method: 'cash' } }) });
  const first = await w.call('POST', `/manager/members/${paid.body.memberId}/checkin`, { token: o });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  assert.equal(first.body.already, false);
  assert.deepEqual(first.body.warnings, []);
  const again = await w.call('POST', `/manager/members/${paid.body.memberId}/checkin`, { token: o });
  assert.equal(again.status, 200);
  assert.equal(again.body.already, true);
  const rows = await w.db.q('SELECT * FROM attendance WHERE client_id = ?', [paid.body.memberId]);
  assert.equal(rows.length, 1, 'one attendance row per day');
  const o2 = await w.call('POST', `/manager/members/${owes.body.memberId}/checkin`, { token: o });
  assert.ok(o2.body.warnings.some((x) => x.code === 'owes'), 'money owed is flagged at the desk');
  const list = await w.call('GET', '/manager/checkins', { token: o });
  assert.equal(list.body.count, 2);
  await w.call('POST', `/manager/members/${owes.body.memberId}/deactivate`, { token: o, body: { reason: 'left town' } });
  await w.db.run('DELETE FROM attendance WHERE client_id = ?', [owes.body.memberId]);
  assert.equal((await w.call('POST', `/manager/members/${owes.body.memberId}/checkin`, { token: o })).status, 422);
  const viewer = await managerOf(w, 'A', { permissions: ['members.view'] });
  assert.equal((await w.call('POST', `/manager/members/${paid.body.memberId}/checkin`, { token: viewer.token })).status, 403);
});

test('today: renewals, dues, due enquiries and birthdays, from live data', async (t) => {
  const w = await world(t);
  const o = owner('A');
  const shift = (d) => new Date(Date.parse(`${today}T00:00:00Z`) + d * 86_400_000).toISOString().slice(0, 10);
  // Ends in 3 days (monthly plan started a month ago minus 3 days).
  const ending = await w.call('POST', '/manager/members', { token: o, body: registration({ planId: 'monthly_A', payment: { status: 'PAID', amount: 1200, method: 'cash' } }) });
  await w.db.run('UPDATE subscriptions SET end_date = ? WHERE client_id = ?', [shift(3), ending.body.memberId]);
  const owing = await w.call('POST', '/manager/members', { token: o, body: registration({ payment: { status: 'UNPAID' }, dateOfBirth: `1990-${today.slice(5)}` }) });
  await w.call('POST', '/manager/leads', { token: o, body: { name: 'Due Today', phone: '9000000001' } });
  const d = await w.call('GET', '/manager/today', { token: o });
  assert.equal(d.status, 200, JSON.stringify(d.body));
  assert.ok(d.body.renewals.some((m) => m.id === ending.body.memberId));
  assert.ok(d.body.dues.some((m) => m.id === owing.body.memberId && m.outstanding === 3000));
  assert.ok(d.body.birthdays.some((m) => m.id === owing.body.memberId && m.today));
  assert.equal(d.body.leads.length, 1);
  assert.equal((await w.call('GET', '/manager/today', { token: owner('B') })).body.renewals.length, 0);
  // Money and enquiries only for those allowed to see them.
  const viewer = await managerOf(w, 'A', { permissions: ['dashboard.view', 'members.view'] });
  const v = await w.call('GET', '/manager/today', { token: viewer.token });
  assert.equal(v.body.dues, null);
  assert.equal(v.body.leads, null);
});

test('search: finds members and enquiries in this gym only', async (t) => {
  const w = await world(t);
  await w.call('POST', '/manager/members', { token: owner('A'), body: registration({ name: 'Zoravar Singh', phone: '9811122233' }) });
  await w.call('POST', '/manager/members', { token: owner('B'), body: registration({ name: 'Zoravar Other', planId: 'quarterly_B' }) });
  await w.call('POST', '/manager/leads', { token: owner('A'), body: { name: 'Zoya Enquiry', phone: '9822233344' } });
  const r = await w.call('GET', '/manager/search?q=zo', { token: owner('A') });
  assert.deepEqual(r.body.members.map((m) => m.name), ['Zoravar Singh']);
  assert.deepEqual(r.body.leads.map((l) => l.name), ['Zoya Enquiry']);
  const byPhone = await w.call('GET', '/manager/search?q=11122', { token: owner('A') });
  assert.equal(byPhone.body.members.length, 1);
});

/* ─────────────── health declaration and waiver ─────────────── */
const allNo = () => Object.fromEntries(QUESTIONS.map((q) => [q.id, false]));
const declaration = (over = {}) => ({ answers: allNo(), details: '', agree: true, signedName: 'Riya Sharma', version: WAIVER_VERSION, ...over });

test('health declaration rules: every question answered, a yes explained, the waiver agreed and signed', () => {
  assert.ok(checkSubmission(declaration()).value);
  const { [QUESTIONS[0].id]: _, ...missingOne } = allNo();
  assert.match(checkSubmission(declaration({ answers: missingOne })).error, /every question/);
  assert.match(checkSubmission(declaration({ answers: { ...allNo(), heart: 'no' } })).error, /yes or no/, 'a string is not an answer');
  assert.match(checkSubmission(declaration({ answers: { ...allNo(), joints: true } })).error, /Tell us/, 'a yes needs detail');
  const flagged = checkSubmission(declaration({ answers: { ...allNo(), joints: true }, details: 'Old knee injury, 2024' }));
  assert.equal(flagged.value.flagged, true);
  assert.match(checkSubmission(declaration({ agree: false })).error, /agree/);
  assert.match(checkSubmission(declaration({ signedName: ' ' })).error, /full name/);
  assert.match(checkSubmission(declaration({ version: 'v0' })).error, /changed/);
  const nowMs = Date.parse('2026-06-01T00:00:00Z');
  assert.equal(declarationStatus(null, nowMs), 'NONE');
  assert.equal(declarationStatus({ waiver_version: WAIVER_VERSION, created_at: '2026-05-01T00:00:00Z' }, nowMs), 'CURRENT');
  assert.equal(declarationStatus({ waiver_version: WAIVER_VERSION, created_at: new Date(nowMs - (VALID_DAYS + 1) * 86_400_000).toISOString() }, nowMs), 'EXPIRED');
  assert.equal(declarationStatus({ waiver_version: 'v0', created_at: '2026-05-01T00:00:00Z' }, nowMs), 'EXPIRED', 'an older waiver must be signed again');
});

test('health declaration: taken at the desk, signed in the app, private to the gym', async (t) => {
  const w = await world(t);
  const reg = await w.call('POST', '/manager/members', { token: owner('A'), body: registration() });
  const id = reg.body.memberId;

  // Before signing: the desk sees it is missing, everywhere it matters.
  const form = await w.call('GET', `/manager/members/${id}/health`, { token: owner('A') });
  assert.equal(form.status, 200, JSON.stringify(form.body));
  assert.equal(form.body.current.status, 'NONE');
  assert.equal(form.body.form.questions.length, QUESTIONS.length);
  assert.match(form.body.form.waiver, /Gym A/, 'the waiver names the gym');
  const listed = await w.call('GET', '/manager/members?waiver=missing', { token: owner('A') });
  assert.ok(listed.body.members.some((m) => m.id === id && m.waiver === 'NONE'));
  const missingBefore = listed.body.counts.NO_WAIVER;
  assert.ok(missingBefore >= 1);
  assert.equal((await w.call('GET', '/manager/dashboard', { token: owner('A') })).body.membership.noWaiver, missingBefore);

  // Bad submissions are refused; a manager who can only view cannot record one.
  assert.equal((await w.call('POST', `/manager/members/${id}/health`, { token: owner('A'), body: declaration({ answers: { ...allNo(), heart: true } }) })).status, 400);
  const viewer = await managerOf(w, 'A', { permissions: ['members.view'] });
  assert.equal((await w.call('POST', `/manager/members/${id}/health`, { token: viewer.token, body: declaration() })).status, 403);
  assert.equal((await w.call('GET', `/manager/members/${id}/health`, { token: viewer.token })).status, 403, 'members.view alone never opens the medical answers');

  // Signed at the desk, with a flag.
  const signed = await w.call('POST', `/manager/members/${id}/health`, { token: owner('A'),
    body: declaration({ answers: { ...allNo(), joints: true }, details: 'Lower back pain when deadlifting' }) });
  assert.equal(signed.status, 201, JSON.stringify(signed.body));
  assert.equal(signed.body.health.recordedBy, 'Owner A', 'the save names who took it at the desk, as the GET does');
  const detail = await w.call('GET', `/manager/members/${id}`, { token: owner('A') });
  assert.equal(detail.body.health.status, 'CURRENT');
  assert.equal(detail.body.health.flagged, true);
  assert.equal(detail.body.health.source, 'DESK');
  const full = (await w.call('GET', `/manager/members/${id}/health`, { token: owner('A') })).body.current;
  assert.equal(full.answers.find((a) => a.id === 'joints').yes, true);
  assert.equal(full.details, 'Lower back pain when deadlifting');
  assert.match(full.waiverText, /Gym A/, 'the exact words signed are kept');
  const after = await w.call('GET', '/manager/members', { token: owner('A') });
  assert.equal(after.body.counts.NO_WAIVER, missingBefore - 1);
  const log = await w.db.q1(`SELECT after_json FROM gym_audit_logs WHERE action = 'member.health_declared' AND entity_id = ?`, [id]);
  assert.ok(log, 'audited');
  assert.doesNotMatch(log.after_json, /back pain|joints/, 'health answers never go into the audit log');

  // Another gym cannot read or write it.
  assert.equal((await w.call('GET', `/manager/members/${id}/health`, { token: owner('B') })).status, 404);
  assert.equal((await w.call('POST', `/manager/members/${id}/health`, { token: owner('B'), body: declaration() })).status, 404);

  // The member signs again in their own app.
  const userId = (await w.db.q1('SELECT user_id FROM clients WHERE id = ?', [id])).user_id;
  const member = tokenFor({ sub: userId, role: 'CLIENT', org: 'A' });
  assert.equal((await w.call('GET', '/me/health-declaration', { token: member })).body.required, false, 'off until the owner turns it on');
  assert.equal((await w.call('PUT', '/manager/settings', { token: viewer.token, body: { healthFormInApp: true } })).status, 403, 'owner only');
  const turnedOn = await w.call('PUT', '/manager/settings', { token: owner('A'), body: { healthFormInApp: true } });
  assert.equal(turnedOn.status, 200, JSON.stringify(turnedOn.body));
  const settings = (await w.call('GET', '/manager/settings', { token: owner('A') })).body;
  assert.deepEqual(settings, { activationPolicy: 'ON_CREATE', healthFormInApp: true }, 'the activation policy is untouched');
  const mine = await w.call('GET', '/me/health-declaration', { token: member });
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  assert.equal(mine.body.required, true);
  assert.equal(mine.body.current.status, 'CURRENT');
  assert.equal((await w.call('POST', '/me/health-declaration', { token: member, body: declaration({ agree: false }) })).status, 400);
  const resigned = await w.call('POST', '/me/health-declaration', { token: member, body: declaration() });
  assert.equal(resigned.status, 201, JSON.stringify(resigned.body));
  const latest = (await w.call('GET', `/manager/members/${id}`, { token: owner('A') })).body.health;
  assert.equal(latest.source, 'MEMBER');
  assert.equal(latest.flagged, false, 'the newest declaration is the one that counts');
  const rows = await w.db.q('SELECT org_id FROM health_declarations WHERE client_id = ?', [id]);
  assert.equal(rows.length, 2, 'signing again adds a row; history is kept');

  // A member the gym switched off can still sign at the desk; a member who
  // DELETED their account cannot be signed back in (audit N3).
  const other = await w.call('POST', '/manager/members', { token: owner('A'), body: registration() });
  const otherUser = (await w.db.q1('SELECT user_id FROM clients WHERE id = ?', [other.body.memberId])).user_id;
  await w.db.run('UPDATE users SET active = 0 WHERE id = ?', [otherUser]);
  assert.equal((await w.call('POST', `/manager/members/${other.body.memberId}/health`, { token: owner('A'), body: declaration() })).status, 201,
    'switched off by the gym: still their account');
  const email = (await w.db.q1('SELECT email FROM users WHERE id = ?', [userId])).email;
  assert.equal((await w.call('POST', '/me/delete-account', { token: member, body: { confirm: email } })).status, 200);
  assert.equal((await w.db.q('SELECT id FROM health_declarations WHERE client_id = ?', [id])).length, 0);
  const afterDelete = await w.call('POST', `/manager/members/${id}/health`, { token: owner('A'), body: declaration() });
  assert.equal(afterDelete.status, 409, JSON.stringify(afterDelete.body));
  assert.equal((await w.db.q('SELECT id FROM health_declarations WHERE client_id = ?', [id])).length, 0, 'nothing saved for a deleted account');
  assert.ok(rows.every((r) => r.org_id === 'A'));
});

test('health.view is separate from members.view: medical answers only for those the owner allowed', async (t) => {
  const w = await world(t);
  const id = (await w.call('POST', '/manager/members', { token: owner('A'), body: registration() })).body.memberId;
  const signed = await w.call('POST', `/manager/members/${id}/health`, { token: owner('A'),
    body: declaration({ answers: { ...allNo(), heart: true }, details: 'Arrhythmia, on medication' }) });
  assert.equal(signed.status, 201, JSON.stringify(signed.body));
  const leaks = (body) => /Arrhythmia|"flagged"|"answers"|"details"/.test(JSON.stringify(body));

  // Defaults: a new manager gets neither health permission.
  const deflt = await managerOf(w, 'A');
  const session = (await w.call('GET', '/manager/session', { token: deflt.token })).body;
  assert.ok(!session.permissions.includes('health.view') && !session.permissions.includes('health.record'), 'not a default');
  assert.equal((await w.call('GET', `/manager/members/${id}/health`, { token: deflt.token })).status, 403);

  // 1. members.view only: the profile yes, the answers and the flag no -- on every path.
  const viewer = await managerOf(w, 'A', { permissions: ['members.view'] });
  const profile = await w.call('GET', `/manager/members/${id}`, { token: viewer.token });
  assert.equal(profile.status, 200);
  assert.equal(profile.body.health.status, 'CURRENT', 'they may know the waiver is signed');
  assert.ok(!leaks(profile.body.health), 'no flag, answers or words in the profile');
  assert.equal((await w.call('GET', `/manager/members/${id}/health`, { token: viewer.token })).status, 403);
  const list = await w.call('GET', '/manager/members', { token: viewer.token });
  assert.ok(!/Arrhythmia/.test(JSON.stringify(list.body)) && !list.body.members.some((m) => 'flagged' in m), 'the list never carries medical data');
  const search = await w.call('GET', '/manager/search?q=' + encodeURIComponent('Arrhythmia'), { token: viewer.token });
  assert.ok(!/Arrhythmia/.test(JSON.stringify(search.body)), 'search does not reach the answers');

  // 2. health.view: the full answers, and the opening is audit-logged without content.
  const nurse = await managerOf(w, 'A', { permissions: ['members.view', 'health.view'] });
  const full = await w.call('GET', `/manager/members/${id}/health`, { token: nurse.token });
  assert.equal(full.status, 200, JSON.stringify(full.body));
  assert.equal(full.body.canRead, true);
  assert.equal(full.body.current.details, 'Arrhythmia, on medication');
  assert.equal(full.body.current.answers.find((a) => a.id === 'heart').yes, true);
  assert.equal((await w.call('GET', `/manager/members/${id}`, { token: nurse.token })).body.health.flagged, true);
  const viewed = await w.db.q('SELECT actor_id, after_json, before_json FROM gym_audit_logs WHERE action = ? AND entity_id = ?', ['member.health_viewed', id]);
  assert.equal(viewed.length, 1, 'who read it is recorded');
  assert.ok(viewed.every((v) => !/Arrhythmia|heart/.test(`${v.after_json}${v.before_json}`)), 'never what it said');

  // health.record without health.view: may take a new one at the desk, still cannot read answers.
  const desk = await managerOf(w, 'A', { permissions: ['health.record'] });
  const form = await w.call('GET', `/manager/members/${id}/health`, { token: desk.token });
  assert.equal(form.status, 200);
  assert.equal(form.body.canRead, false);
  assert.ok(!leaks(form.body.current) && form.body.history.length === 0, 'status only');
  const taken = await w.call('POST', `/manager/members/${id}/health`, { token: desk.token, body: declaration({ answers: { ...allNo(), heart: true }, details: 'Arrhythmia, on medication' }) });
  assert.equal(taken.status, 201, JSON.stringify(taken.body));
  assert.ok(!leaks(taken.body.health), 'the save does not echo the answers back to someone who cannot read them');
  assert.equal((await w.call('POST', `/manager/members/${id}/health`, { token: nurse.token, body: declaration() })).status, 403, 'health.view alone cannot record');

  // 3. neither: no profile, no answers.
  const none = await managerOf(w, 'A', { permissions: ['dashboard.view'] });
  assert.equal((await w.call('GET', `/manager/members/${id}`, { token: none.token })).status, 403);
  assert.equal((await w.call('GET', `/manager/members/${id}/health`, { token: none.token })).status, 403);

  // 4. another gym, even with health.view there: not found.
  const otherNurse = await managerOf(w, 'B', { permissions: ['members.view', 'health.view'] });
  assert.equal((await w.call('GET', `/manager/members/${id}/health`, { token: otherNurse.token })).status, 404);
  assert.equal((await w.call('GET', `/manager/members/${id}`, { token: otherNurse.token })).status, 404);

  // 5. revoked: the very next request is refused (permissions are read from the DB per request).
  const revoke = await w.call('PATCH', `/manager/staff/${nurse.membershipId}`, { token: owner('A'), body: { permissions: ['members.view'] } });
  assert.equal(revoke.status, 200, JSON.stringify(revoke.body));
  assert.equal((await w.call('GET', `/manager/members/${id}/health`, { token: nurse.token })).status, 403);
  assert.ok(!leaks((await w.call('GET', `/manager/members/${id}`, { token: nurse.token })).body.health));

  // A manager cannot grant themselves health.view.
  assert.equal((await w.call('PATCH', `/manager/staff/${viewer.membershipId}`, { token: viewer.token, body: { permissions: ['members.view', 'health.view'] } })).status, 403);

  // 8. the owner keeps full access.
  assert.equal((await w.call('GET', `/manager/members/${id}/health`, { token: owner('A') })).body.current.details, 'Arrhythmia, on medication');
});

test('manager invites: owner-only, one live link at a time, single use, expiry, and a status the owner can see', async (t) => {
  const w = await world(t);
  const email = `inv${++keySeq}@a.in`;
  // Only the owner creates or resends; bad input is refused.
  const mgr = await managerOf(w, 'A', { permissions: [...DEFAULT_MANAGER_PERMISSIONS] });
  assert.equal((await w.call('POST', '/manager/staff', { token: mgr.token, body: { name: 'Sneaky', email } })).status, 403, 'a manager cannot create managers');
  assert.equal((await w.call('POST', '/manager/staff', { token: owner('A'), body: { name: 'Bad', email: 'not-an-email' } })).status, 422, 'invalid email refused');
  const created = await w.call('POST', '/manager/staff', { token: owner('A'), body: { name: 'Asha', email } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.invite.delivered, false, 'the mock outbox is honestly not a delivery');
  assert.equal((await w.call('POST', '/manager/staff', { token: owner('A'), body: { name: 'Asha again', email } })).status, 409, 'no duplicate manager for one email');
  const staffId = created.body.id;
  assert.equal((await w.call('POST', `/manager/staff/${staffId}/invite`, { token: mgr.token })).status, 403, 'a manager cannot resend');
  assert.equal((await w.call('POST', `/manager/staff/${staffId}/invite`, { token: owner('B') })).status, 404, 'another gym cannot resend');

  const stateOf = async () => (await w.call('GET', '/manager/staff', { token: owner('A') })).body.staff.find((s) => s.id === staffId).invite;
  assert.equal((await stateOf()).state, 'NOT_DELIVERED', 'the owner sees the email did not go out');
  const linkOf = () => decodeURIComponent(/token=([^\s"<]+)/.exec(outbox().filter((m) => m.to === email).pop().text)[1]);
  const first = linkOf();

  // Resending replaces the link: the old one stops working.
  assert.equal((await w.call('POST', `/manager/staff/${staffId}/invite`, { token: owner('A') })).status, 200);
  const second = linkOf();
  assert.notEqual(first, second);
  assert.equal((await w.call('GET', `/manager/invites/preview?token=${encodeURIComponent(first)}`)).body.reason, 'revoked');
  assert.equal((await w.call('POST', '/manager/invites/accept', { body: { token: first, password: 'correct horse 42' } })).status, 422);
  const live = await w.db.q(`SELECT status FROM account_invites WHERE user_id = (SELECT user_id FROM gym_memberships WHERE id = ?) AND status = 'AVAILABLE'`, [staffId]);
  assert.equal(live.length, 1, 'exactly one live link');
  // Only a hash is stored.
  const stored = await w.db.q('SELECT token_hash FROM account_invites');
  assert.ok(stored.every((r) => !second.includes(r.token_hash) && /^[0-9a-f]{64}$/.test(r.token_hash)));
  // A forged secret for a real invite id is refused the same way as garbage.
  const forged = `${second.split('.')[0]}.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`;
  assert.equal((await w.call('GET', `/manager/invites/preview?token=${encodeURIComponent(forged)}`)).body.reason, 'invalid');

  // Expired links are refused and shown as expired.
  await w.db.run(`UPDATE account_invites SET expires_at = '2000-01-01T00:00:00.000Z' WHERE status = 'AVAILABLE' AND user_id = (SELECT user_id FROM gym_memberships WHERE id = ?)`, [staffId]);
  assert.equal((await stateOf()).state, 'EXPIRED');
  assert.equal((await w.call('GET', `/manager/invites/preview?token=${encodeURIComponent(second)}`)).body.reason, 'expired');
  assert.equal((await w.call('POST', '/manager/invites/accept', { body: { token: second, password: 'correct horse 42' } })).status, 422);

  // A fresh link works once; the second use is refused; the owner sees it accepted.
  await w.call('POST', `/manager/staff/${staffId}/invite`, { token: owner('A') });
  const third = linkOf();
  assert.equal((await w.call('POST', '/manager/invites/accept', { body: { token: third, password: 'correct horse 42' } })).status, 200);
  assert.equal((await w.call('POST', '/manager/invites/accept', { body: { token: third, password: 'another pass 99' } })).status, 422, 'single use');
  assert.equal((await stateOf()).state, 'ACCEPTED');
  assert.equal((await w.call('POST', `/manager/staff/${staffId}/invite`, { token: owner('A') })).status, 409, 'nothing to resend once set up');
  const login = await w.call('POST', '/auth/login', { body: { email, password: 'correct horse 42' } });
  assert.equal(login.status, 200, 'the password from the first use is the one that works');

  // Every send is in the owner's activity log, with the outcome and never the link.
  const sends = await w.db.q(`SELECT after_json FROM gym_audit_logs WHERE action = 'manager.invite_sent' AND entity_id = ?`, [staffId]);
  assert.equal(sends.length, 3);
  assert.ok(sends.every((s) => /"delivered":false/.test(s.after_json) && !/token|secret|account\/setup/.test(s.after_json)));
});
