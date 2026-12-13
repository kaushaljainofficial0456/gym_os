// ============================================================
// MULTI-LOCATION MEMBERSHIPS -- branches, plan and membership branch rules,
// home branches and transfer requests, manager branch scopes, and the
// eligibility service's branch answer (services/branches/*,
// services/eligibility/memberEligibility.js, routes/branches.js).
//
// Runs on in-memory SQLite by default; set TEST_DATABASE_URL to run the
// same tests on PostgreSQL (CI does), where the concurrency and row-level
// security tests at the bottom also run.
//
// Every fixture database is built the way production gets there: the
// schema and the Manager Portal columns first, members and memberships
// sold BEFORE this feature, and only then the multi-location migration.
// So "existing memberships" in these tests really are pre-migration rows.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { memDb, PG_URL, schemaSql, rlsSql } from './helpers/followupsDb.js';
import { applyManagerPortalSqlite, applyManagerPortalPg } from '../scripts/lib/managerPortalSchema.js';
import {
  applyGymOperationsSqlite, applyGymOperationsPg, GYM_DOCUMENTS_TRIGGERS_SQLITE, GYM_DOCUMENTS_TRIGGERS_PG,
  MULTI_LOCATION_COLUMNS, MULTI_LOCATION_TABLES, MULTI_LOCATION_ROLLBACK_SQLITE, MULTI_LOCATION_ROLLBACK_PG,
} from '../scripts/lib/gymOperationsSchema.js';
import { buildRequired } from '../scripts/db-check.js';
import { dayKey, shiftDayKey } from '../src/utils/time.js';
import { branchesForMembership, combinePermitted, setPlanBranchAccess, planBranchAccess, previewApplyToCurrent, applyPlanRuleToCurrent, membershipsBranchRules } from '../src/services/branches/branchAccess.js';
import { createBranch, updateBranch, setBranchStatus, branchImpact, listBranchesWithCounts, setManagerScope, managerScope, inScope } from '../src/services/branches/branches.js';
import { setHomeBranch, bulkAssignHome, listUnassigned, requestTransfer, cancelTransfer, decideTransfer, listTransfers, memberBranchView } from '../src/services/branches/homeBranch.js';
import { checkEligibility, coveringMemberships, membershipCoverage, ELIGIBILITY_CODES } from '../src/services/eligibility/memberEligibility.js';
import { createType, createSession } from '../src/services/classes/catalog.js';
import { bookSession } from '../src/services/classes/bookings.js';
import { seedDemoTenant } from '../src/services/demo/seed.js';

const TZ = 'Asia/Kolkata';
const TS = '2026-01-01T00:00:00.000Z';
const D = '2026-06-10'; // the fixed "today" of the service tests
const today = () => dayKey(new Date(), TZ);
const inDays = (n) => shiftDayKey(today(), n);
const OWNER = (org = 'A') => ({ id: `owner_${org}`, role: 'GYM_OWNER' });
const UNSCOPED = { role: 'GYM_OWNER', branchScope: null };
const codes = (r) => r.reasons.map((x) => x.code);

/* ─────────────── fixtures ─────────────── */

/** A database as it is BEFORE this feature: schema, Manager Portal columns,
 *  the documents triggers -- no multi-location columns or triggers. */
async function preFeatureDb({ dropTables = false } = {}) {
  const db = await memDb();
  if (db.driver === 'sqlite') {
    applyManagerPortalSqlite(db.raw);
    for (const s of GYM_DOCUMENTS_TRIGGERS_SQLITE) db.raw.exec(s);
    for (const [t, c] of [['notifications', `channel TEXT NOT NULL DEFAULT 'in_app'`], ['organizations', 'is_demo INTEGER NOT NULL DEFAULT 0']]) {
      try { db.raw.exec(`ALTER TABLE ${t} ADD COLUMN ${c}`); } catch { /* already there */ }
    }
    if (dropTables) for (const t of MULTI_LOCATION_TABLES) db.raw.exec(`DROP TABLE IF EXISTS ${t}`);
  } else {
    await applyManagerPortalPg((s) => db.exec(s));
    for (const s of GYM_DOCUMENTS_TRIGGERS_PG) await db.exec(s);
    await db.exec(`ALTER TABLE notifications ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'in_app'`);
    await db.exec('ALTER TABLE organizations ADD COLUMN IF NOT EXISTS is_demo INTEGER NOT NULL DEFAULT 0');
    if (dropTables) for (const t of MULTI_LOCATION_TABLES) await db.exec(`DROP TABLE IF EXISTS ${t}`);
  }
  return db;
}

/** The migration exactly as init-db runs it: schema.sql again (idempotent),
 *  then the gym operations module. */
async function migrate(db) {
  if (db.driver === 'sqlite') { db.raw.exec(schemaSql); applyGymOperationsSqlite(db.raw); } else { await db.exec(schemaSql); await applyGymOperationsPg((s) => db.exec(s)); }
}

const user = (db, org, uid, role, name, active = 1) => db.run(
  `INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?, ?, ?, 'x', ?, ?, ?, ?)`,
  [uid, org, `${uid}@${org.toLowerCase()}.in`, role, name, active, TS]);

/**
 * A gym: owner; managers (default permissions; with branches.transfers);
 * plans Monthly (never configured), and `members` members each holding a
 * Monthly membership sold before the migration (2020-01-01 .. 2030-12-31).
 */
async function seedGym(db, org, { members = 4 } = {}) {
  await db.run(`INSERT INTO organizations (id, name, slug, type, created_at) VALUES (?, ?, ?, 'gym', ?)`, [org, `Gym ${org}`, `gym-${org.toLowerCase()}`, TS]);
  await user(db, org, `owner_${org}`, 'GYM_OWNER', `Owner ${org}`);
  for (const [mid, perms] of [[`mgr_${org}`, null], [`mgrt_${org}`, JSON.stringify(['members.view', 'branches.transfers', 'branches.manage', 'bookings.manage', 'classes.manage'])]]) {
    await user(db, org, mid, 'MANAGER', `Manager ${mid}`);
    await db.run(`INSERT INTO gym_memberships (id, user_id, org_id, role, status, joined_at, created_at, updated_at, permissions_json) VALUES (?, ?, ?, 'MANAGER', 'ACTIVE', ?, ?, ?, ?)`,
      [`gm_${mid}`, mid, org, TS, TS, TS, perms]);
  }
  for (const p of ['monthly', 'home', 'sel', 'all']) {
    await db.run(`INSERT INTO packages (id, org_id, name, amount, period_days) VALUES (?, ?, ?, 1000, 30)`, [`pkg_${p}_${org}`, org, `Plan ${p}`]);
  }
  for (let n = 1; n <= members; n++) {
    await user(db, org, `m${n}_${org}`, 'CLIENT', `Member ${n} ${org}`);
    await db.run(`INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?, ?, ?, ?)`, [`c${n}_${org}`, `m${n}_${org}`, org, TS]);
    await db.run(`INSERT INTO subscriptions (id, org_id, client_id, package_id, plan_name, amount, start_date, end_date, status, lifecycle_status) VALUES (?, ?, ?, ?, 'Monthly', 1000, '2020-01-01', '2030-12-31', 'active', 'ACTIVE')`,
      [`sub${n}_${org}`, org, `c${n}_${org}`, `pkg_monthly_${org}`]);
  }
}

/** Two gyms seeded before the migration, then migrated, with branches
 *  Andheri, Bandra and Colaba at gym A (and one at gym B). */
async function world({ members = 4 } = {}) {
  const db = await preFeatureDb();
  await seedGym(db, 'A', { members });
  await seedGym(db, 'B', { members: 1 });
  await migrate(db);
  const tx = (fn) => db.tx(fn, { orgId: 'A' });
  const mk = (org, name) => db.tx((t) => createBranch(t, { orgId: org, input: { name }, actor: OWNER(org) }), { orgId: org });
  const b = { andheri: await mk('A', 'Andheri'), bandra: await mk('A', 'Bandra'), colaba: await mk('A', 'Colaba'), other: await mk('B', 'Elsewhere') };
  return { db, tx, b };
}

let saleSeq = 0;
/** Sell a membership the way every sale path does: a plain INSERT (the
 *  migration's trigger copies the plan's rule). */
async function sell(db, { org = 'A', clientId, pkg, start = '2026-01-01', end = '2026-12-31', status = 'active', lifecycle = 'ACTIVE' }) {
  const subId = `sold_${++saleSeq}`;
  await db.run(`INSERT INTO subscriptions (id, org_id, client_id, package_id, plan_name, amount, start_date, end_date, status, lifecycle_status) VALUES (?, ?, ?, ?, 'Sold', 1000, ?, ?, ?, ?)`,
    [subId, org, clientId, pkg, start, end, status, lifecycle]);
  return subId;
}
const subRow = (db, id) => db.q1('SELECT * FROM subscriptions WHERE id = ?', [id]);
const subBranches = async (db, id) => (await db.q('SELECT branch_id FROM subscription_branches WHERE subscription_id = ? ORDER BY branch_id', [id])).map((r) => r.branch_id);
const setRule = (w, pkg, access, branchIds = []) => w.tx((t) => setPlanBranchAccess(t, { orgId: 'A', packageId: pkg, access, branchIds, actor: OWNER() }));
const elig = (db, clientId, branchId, day = D, org = 'A') => checkEligibility(db, { orgId: org, clientId, branchId, day, documents: false });
const home = (db, clientId) => db.q1('SELECT home_branch_id FROM clients WHERE id = ?', [clientId]).then((r) => r?.home_branch_id ?? null);
/** Make a member's only membership a new sale on `pkg` (the legacy one ends). */
async function moveToPlan(w, clientId, pkg) {
  await w.db.run(`UPDATE subscriptions SET end_date = '2025-12-31' WHERE client_id = ? AND id LIKE 'sub%'`, [clientId]);
  return sell(w.db, { clientId, pkg });
}

/* ─────────────── unit: the rules, pure ─────────────── */

const ACCESS = {
  branches: [{ id: 'a', name: 'Andheri', status: 'ACTIVE' }, { id: 'b', name: 'Bandra', status: 'ACTIVE' }, { id: 'c', name: 'Colaba', status: 'INACTIVE' }],
  homeBranchId: 'b',
  selected: new Map([['sel', ['a', 'c']], ['empty', []]]),
};

test('branchesForMembership: every rule, legacy NULL, inactive branches, missing home', () => {
  assert.deepEqual(branchesForMembership({ id: 'x', branch_access: null }, ACCESS), { all: true, ids: ['a', 'b'], homeMissing: false }, 'legacy: every open branch');
  assert.deepEqual(branchesForMembership({ id: 'x', branch_access: 'ALL' }, ACCESS), { all: true, ids: ['a', 'b'], homeMissing: false });
  assert.deepEqual(branchesForMembership({ id: 'x', branch_access: 'HOME' }, ACCESS), { all: false, ids: ['b'], homeMissing: false });
  assert.deepEqual(branchesForMembership({ id: 'x', branch_access: 'HOME' }, { ...ACCESS, homeBranchId: null }), { all: false, ids: [], homeMissing: true }, 'no home branch: nothing, never everything');
  assert.deepEqual(branchesForMembership({ id: 'x', branch_access: 'HOME' }, { ...ACCESS, homeBranchId: 'c' }), { all: false, ids: [], homeMissing: false }, 'closed home branch');
  assert.deepEqual(branchesForMembership({ id: 'sel', branch_access: 'SELECTED' }, ACCESS), { all: false, ids: ['a'], homeMissing: false }, 'closed branch dropped');
  assert.deepEqual(branchesForMembership({ id: 'empty', branch_access: 'SELECTED' }, ACCESS).ids, []);
  assert.deepEqual(branchesForMembership({ id: 'unsaved', branch_access: 'SELECTED' }, ACCESS).ids, [], 'a SELECTED rule whose list is missing permits nothing');
  assert.deepEqual(branchesForMembership({ id: 'x', branch_access: 'BOGUS' }, ACCESS), { all: false, ids: [], homeMissing: false });
});

test('combinePermitted: a branch is permitted when ANY valid membership permits it', () => {
  const home = { id: 'h', branch_access: 'HOME' };
  const sel = { id: 'sel', branch_access: 'SELECTED' };
  assert.deepEqual(combinePermitted([home, sel], ACCESS), { all: false, ids: ['a', 'b'], homeMissing: false });
  assert.deepEqual(combinePermitted([home, { id: 'l', branch_access: null }], ACCESS).all, true);
  assert.deepEqual(combinePermitted([], ACCESS), { all: false, ids: [], homeMissing: false });
  assert.deepEqual(combinePermitted([home], { ...ACCESS, homeBranchId: null }), { all: false, ids: [], homeMissing: true });
});

test('coveringMemberships agrees with membershipCoverage and lists every valid one', () => {
  const sub = (o) => ({ status: 'active', start_date: '2026-01-01', end_date: '2026-12-31', ...o });
  const subs = [sub({ id: 1 }), sub({ id: 2, lifecycle_status: 'PAUSED' }), sub({ id: 3, end_date: '2026-06-08' }), sub({ id: 4, start_date: '2026-07-01' }), sub({ id: 5, status: 'overdue' })];
  assert.deepEqual(coveringMemberships(subs, { day: D, graceDays: 3 }).map((s) => s.id), [1, 3, 5]);
  assert.deepEqual(coveringMemberships(subs, { day: D, graceDays: 0 }).map((s) => s.id), [1, 5]);
  assert.equal(membershipCoverage(subs, { day: D }).covering.id, 1);
  assert.ok(ELIGIBILITY_CODES.includes('BRANCH_NOT_INCLUDED') && ELIGIBILITY_CODES.includes('HOME_BRANCH_NOT_SET'));
  assert.equal(inScope(null, null), true);
  assert.equal(inScope(['a'], null), false, 'a whole-gym item is outside a branch scope');
  assert.equal(inScope(['a'], 'a'), true);
});

/* ─────────────── schema and migration ─────────────── */

test('db-check requires the new tables and columns; RLS covers the new tables', () => {
  const req = buildRequired();
  for (const t of MULTI_LOCATION_TABLES) assert.ok(req[t]?.length >= 3, t);
  for (const [t, c] of MULTI_LOCATION_COLUMNS) assert.ok(req[t].includes(c), `${t}.${c}`);
  for (const t of MULTI_LOCATION_TABLES) {
    assert.ok(rlsSql.includes(`ALTER TABLE ${t}`), `${t} has RLS enabled`);
    assert.ok(rlsSql.includes(`'${t}'`), `${t} has the tenant policy`);
  }
});

test('migration is additive and idempotent: run twice, existing rows untouched, nothing backfilled', async () => {
  const db = await preFeatureDb();
  await seedGym(db, 'A', { members: 3 });
  const before = await db.q('SELECT * FROM subscriptions ORDER BY id');
  await migrate(db);
  await migrate(db);
  const after = await db.q('SELECT * FROM subscriptions ORDER BY id');
  assert.equal(after.length, before.length);
  for (let i = 0; i < before.length; i++) {
    for (const [k, v] of Object.entries(before[i])) assert.deepEqual(after[i][k], v, `subscriptions.${k} unchanged`);
    assert.equal(after[i].branch_access, null, 'existing memberships keep no rule (= every branch)');
  }
  assert.deepEqual((await db.q('SELECT home_branch_id FROM clients')).map((r) => r.home_branch_id), [null, null, null], 'nobody is put in a branch');
  assert.deepEqual((await db.q('SELECT branch_access FROM packages')).map((r) => r.branch_access), [null, null, null, null], 'no plan gets a rule');
  assert.equal(Number((await db.q1('SELECT COUNT(*) AS n FROM subscription_branches')).n), 0);
});

test('rollback removes every table, column and trigger, and the migration re-applies cleanly', async () => {
  const w = await world();
  await setRule(w, 'pkg_sel_A', 'SELECTED', [w.b.andheri.id]);
  await sell(w.db, { clientId: 'c1_A', pkg: 'pkg_sel_A' });
  const rollback = w.db.driver === 'sqlite' ? MULTI_LOCATION_ROLLBACK_SQLITE : MULTI_LOCATION_ROLLBACK_PG;
  for (const s of rollback) await w.db.exec(s);
  const cols = async (t) => (w.db.driver === 'sqlite'
    ? (await w.db.q(`PRAGMA table_info(${t})`)).map((r) => r.name)
    : (await w.db.q(`SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ?`, [t])).map((r) => r.name));
  for (const [t, c] of MULTI_LOCATION_COLUMNS) assert.ok(!(await cols(t)).includes(c), `${t}.${c} dropped`);
  for (const t of MULTI_LOCATION_TABLES) assert.equal((await cols(t)).length, 0, `${t} dropped`);
  // Sales still work with the feature gone, and the data that was there before it stays.
  await w.db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, start_date, end_date) VALUES ('after_rb', 'A', 'c2_A', 'X', 1, '2026-01-01', '2026-12-31')`);
  assert.equal(Number((await w.db.q1(`SELECT COUNT(*) AS n FROM subscriptions WHERE org_id = 'A'`)).n), 6);
  await migrate(w.db);
  assert.ok((await cols('clients')).includes('home_branch_id'));
});

test('a new membership always saves its plan’s rule at sale; a plan with no rule saves ALL (never left empty)', async () => {
  const w = await world();
  const legacy = await subRow(w.db, 'sub1_A');
  assert.equal(legacy.branch_access, null, 'sold before the migration');
  const plain = await sell(w.db, { clientId: 'c1_A', pkg: 'pkg_monthly_A' });
  assert.equal((await subRow(w.db, plain)).branch_access, 'ALL', 'unconfigured plan -> ALL, written down');
  await w.db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, start_date, end_date) VALUES ('custom1', 'A', 'c1_A', 'Custom', 1, '2026-01-01', '2026-12-31')`);
  assert.equal((await subRow(w.db, 'custom1')).branch_access, 'ALL', 'no plan at all -> ALL');
  await setRule(w, 'pkg_home_A', 'HOME');
  await setRule(w, 'pkg_sel_A', 'SELECTED', [w.b.bandra.id, w.b.andheri.id]);
  const h = await sell(w.db, { clientId: 'c2_A', pkg: 'pkg_home_A' });
  const s = await sell(w.db, { clientId: 'c3_A', pkg: 'pkg_sel_A' });
  assert.equal((await subRow(w.db, h)).branch_access, 'HOME');
  assert.equal((await subRow(w.db, s)).branch_access, 'SELECTED');
  assert.deepEqual(await subBranches(w.db, s), [w.b.andheri.id, w.b.bandra.id].sort());
  assert.deepEqual(await subBranches(w.db, h), []);
  // Another gym's plan id cannot leak its rule into this gym's sale.
  await w.db.tx((t) => setPlanBranchAccess(t, { orgId: 'B', packageId: 'pkg_sel_B', access: 'SELECTED', branchIds: [w.b.other.id], actor: OWNER('B') }), { orgId: 'B' });
  const cross = await sell(w.db, { clientId: 'c1_A', pkg: 'pkg_sel_B' });
  assert.equal((await subRow(w.db, cross)).branch_access, 'ALL');
  assert.deepEqual(await subBranches(w.db, cross), []);
  // No membership sold after the migration is left without a rule.
  const unsaved = await w.db.q(`SELECT id FROM subscriptions WHERE branch_access IS NULL AND id NOT LIKE 'sub%'`);
  assert.deepEqual(unsaved, []);
});

test('a saved rule cannot be cleared back to "every branch"; an explicit rule given at insert is kept', async () => {
  const w = await world();
  await setRule(w, 'pkg_sel_A', 'SELECTED', [w.b.andheri.id]);
  const s = await sell(w.db, { clientId: 'c1_A', pkg: 'pkg_sel_A' });
  await assert.rejects(w.db.run('UPDATE subscriptions SET branch_access = NULL WHERE id = ?', [s]), /cannot be cleared/);
  assert.equal((await subRow(w.db, s)).branch_access, 'SELECTED');
  await w.db.run('UPDATE subscriptions SET branch_access = ? WHERE id = ?', ['ALL', s]); // changing a rule is fine
  await w.db.run(`INSERT INTO subscriptions (id, org_id, client_id, package_id, plan_name, amount, start_date, end_date, branch_access) VALUES ('expl', 'A', 'c1_A', 'pkg_sel_A', 'X', 1, '2026-01-01', '2026-12-31', 'HOME')`);
  assert.equal((await subRow(w.db, 'expl')).branch_access, 'HOME');
  assert.deepEqual(await subBranches(w.db, 'expl'), []);
  await assert.rejects(w.db.run(`UPDATE subscriptions SET branch_access = 'EVERYWHERE' WHERE id = ?`, [s]), /CHECK|check/);
});

/* ─────────────── branches ─────────────── */

test('branches: create, edit, unique names, valid time zones, timezone is the owner’s, other gyms unreachable', async () => {
  const w = await world();
  await assert.rejects(w.tx((t) => createBranch(t, { orgId: 'A', input: { name: ' andheri ' }, actor: OWNER() })), { code: 'branch_name_taken' });
  await assert.rejects(w.tx((t) => createBranch(t, { orgId: 'A', input: { name: 'Dadar', timezone: 'Mars/Olympus' }, actor: OWNER() })), { code: 'invalid_timezone' });
  await assert.rejects(w.tx((t) => createBranch(t, { orgId: 'A', input: { name: '   ' }, actor: OWNER() })), { code: 'name_required' });
  const d = await w.tx((t) => createBranch(t, { orgId: 'A', input: { name: 'Dadar', address: '1 Road', phone: '+91 1', timezone: 'Asia/Kolkata' }, actor: OWNER() }));
  assert.equal(d.timezone, 'Asia/Kolkata');
  const e = await w.tx((t) => updateBranch(t, { orgId: 'A', branchId: d.id, input: { name: 'Dadar West', phone: '' }, actor: OWNER() }));
  assert.equal(e.name, 'Dadar West');
  assert.equal(e.phone, null);
  await assert.rejects(w.tx((t) => updateBranch(t, { orgId: 'A', branchId: d.id, input: { timezone: 'Europe/London' }, actor: { id: 'mgrt_A', role: 'MANAGER' } })), { code: 'owner_only' });
  const same = await w.tx((t) => updateBranch(t, { orgId: 'A', branchId: d.id, input: { timezone: 'Asia/Kolkata' } }));
  assert.equal(same.timezone, 'Asia/Kolkata', 'sending the unchanged time zone is not a change');
  const tz = await w.tx((t) => updateBranch(t, { orgId: 'A', branchId: d.id, input: { timezone: 'Europe/London' }, canChangeTimezone: true, actor: OWNER() }));
  assert.equal(tz.timezone, 'Europe/London');
  await assert.rejects(w.tx((t) => updateBranch(t, { orgId: 'A', branchId: d.id, input: { name: 'Bandra' } })), { code: 'branch_name_taken' });
  await assert.rejects(w.tx((t) => updateBranch(t, { orgId: 'A', branchId: w.b.other.id, input: { name: 'Mine now' } })), { code: 'branch_not_found' });
  await assert.rejects(w.tx((t) => setBranchStatus(t, { orgId: 'A', branchId: w.b.other.id, status: 'INACTIVE' })), { code: 'branch_not_found' });
  const audits = await w.db.q(`SELECT action FROM gym_audit_logs WHERE org_id = 'A' AND entity_type = 'branch' ORDER BY created_at`);
  assert.ok(audits.filter((a) => a.action === 'branch.create').length >= 4);
  assert.ok(audits.some((a) => a.action === 'branch.update'));
});

test('closing a branch: the impact first, nothing cancelled, never permitted afterwards; reopening', async () => {
  const w = await world();
  await w.tx((t) => setHomeBranch(t, { orgId: 'A', clientId: 'c1_A', branchId: w.b.bandra.id, portal: UNSCOPED, actor: OWNER() }));
  await setRule(w, 'pkg_sel_A', 'SELECTED', [w.b.bandra.id, w.b.andheri.id]);
  await w.tx((t) => setManagerScope(t, { orgId: 'A', membershipId: 'gm_mgrt_A', branchIds: [w.b.bandra.id], actor: OWNER() }));
  const type = await w.tx((t) => createType(t, { orgId: 'A', actor: OWNER(), input: { name: 'Spin' } }));
  const s = await w.tx((t) => createSession(t, { orgId: 'A', actor: OWNER(), input: { classTypeId: type.id, date: inDays(2), startTime: '18:00', capacity: 5, branchId: w.b.bandra.id } }));
  await w.tx((t) => bookSession(t, { orgId: 'A', sessionId: s.id, clientId: 'c2_A', actor: { id: 'm2_A' } }));
  const impact = await branchImpact(w.db, { orgId: 'A', branchId: w.b.bandra.id });
  assert.deepEqual({ ...impact, branch: undefined }, {
    branch: undefined, homeMembers: 1, plansListing: 1, upcomingSessions: 1, upcomingBookings: 1,
    activeTimetables: 0, pendingTransfers: 0, scopedManagers: 1, lastOpenBranch: false,
  });
  const r = await w.tx((t) => setBranchStatus(t, { orgId: 'A', branchId: w.b.bandra.id, status: 'INACTIVE', actor: OWNER() }));
  assert.equal(r.branch.status, 'INACTIVE');
  assert.equal((await w.db.q1('SELECT status FROM class_sessions WHERE id = ?', [s.id])).status, 'SCHEDULED', 'nothing cancelled');
  assert.equal(await home(w.db, 'c1_A'), w.b.bandra.id, 'home branch kept');
  assert.deepEqual(codes(await elig(w.db, 'c2_A', w.b.bandra.id)), ['BRANCH_INACTIVE']);
  const log = await w.db.q1(`SELECT after_json FROM gym_audit_logs WHERE action = 'branch.deactivate'`);
  assert.equal(JSON.parse(log.after_json).impact.upcomingBookings, 1);
  assert.equal((await w.tx((t) => setBranchStatus(t, { orgId: 'A', branchId: w.b.bandra.id, status: 'INACTIVE' }))).changed, false);
  await w.tx((t) => setBranchStatus(t, { orgId: 'A', branchId: w.b.bandra.id, status: 'ACTIVE', actor: OWNER() }));
  assert.equal((await elig(w.db, 'c2_A', w.b.bandra.id)).ok, true);
  const list = await listBranchesWithCounts(w.db, { orgId: 'A' });
  assert.deepEqual(list.branches.map((b) => b.name), ['Andheri', 'Bandra', 'Colaba']);
  assert.equal(list.branches[1].homeMembers, 1);
  assert.equal(list.unassignedMembers, 3);
});

test('manager branch scope: none = every branch; set, validated, audited; a scoped branch cannot be deleted from under it', async () => {
  const w = await world();
  assert.equal(await managerScope(w.db, { orgId: 'A', membershipId: 'gm_mgrt_A' }), null);
  await assert.rejects(w.tx((t) => setManagerScope(t, { orgId: 'A', membershipId: 'gm_mgrt_A', branchIds: [], actor: OWNER() })), { code: 'branches_required' });
  await assert.rejects(w.tx((t) => setManagerScope(t, { orgId: 'A', membershipId: 'gm_mgrt_A', branchIds: [w.b.other.id], actor: OWNER() })), { code: 'invalid_branch' });
  await assert.rejects(w.tx((t) => setManagerScope(t, { orgId: 'A', membershipId: 'gm_mgr_B', branchIds: [w.b.andheri.id], actor: OWNER() })), { code: 'manager_not_found' });
  await w.tx((t) => setManagerScope(t, { orgId: 'A', membershipId: 'gm_mgrt_A', branchIds: [w.b.andheri.id, w.b.andheri.id], actor: OWNER() }));
  assert.deepEqual(await managerScope(w.db, { orgId: 'A', membershipId: 'gm_mgrt_A' }), [w.b.andheri.id]);
  await assert.rejects(w.db.run('DELETE FROM branches WHERE id = ?', [w.b.andheri.id]), /FOREIGN KEY|foreign key/);
  await w.tx((t) => setManagerScope(t, { orgId: 'A', membershipId: 'gm_mgrt_A', branchIds: null, actor: OWNER() }));
  assert.equal(await managerScope(w.db, { orgId: 'A', membershipId: 'gm_mgrt_A' }), null);
  assert.equal(Number((await w.db.q1(`SELECT COUNT(*) AS n FROM gym_audit_logs WHERE action = 'staff.branch_scope'`)).n), 2);
});

/* ─────────────── plan rules (D1) ─────────────── */

test('plan rules: validated; HOME/SELECTED need an open branch; only the owner’s rule change is recorded', async () => {
  const w = await world();
  await assert.rejects(setRule(w, 'pkg_sel_A', 'SELECTED', []), { code: 'branches_required' });
  await assert.rejects(setRule(w, 'pkg_sel_A', 'SELECTED', [w.b.other.id]), { code: 'invalid_branch' });
  await assert.rejects(setRule(w, 'pkg_sel_B', 'ALL'), { code: 'plan_not_found' });
  await assert.rejects(setRule(w, 'pkg_sel_A', 'EVERYWHERE'), { code: 'invalid_rule' });
  await w.tx((t) => setBranchStatus(t, { orgId: 'A', branchId: w.b.colaba.id, status: 'INACTIVE' }));
  await assert.rejects(setRule(w, 'pkg_sel_A', 'SELECTED', [w.b.colaba.id]), { code: 'branch_inactive' });
  const r = await setRule(w, 'pkg_sel_A', 'SELECTED', [w.b.colaba.id, w.b.bandra.id]);
  assert.deepEqual(r.branchIds, [w.b.bandra.id, w.b.colaba.id], 'kept in the gym’s order; a closed branch may stay listed');
  assert.deepEqual(await planBranchAccess(w.db, { orgId: 'A', packageId: 'pkg_monthly_A' }), { planId: 'pkg_monthly_A', planName: 'Plan monthly', access: 'ALL', configured: false, branchIds: [] });
  // A gym without branches cannot limit a plan to branches.
  const db = await preFeatureDb();
  await seedGym(db, 'Z', { members: 1 });
  await migrate(db);
  await assert.rejects(db.tx((t) => setPlanBranchAccess(t, { orgId: 'Z', packageId: 'pkg_home_Z', access: 'HOME', actor: OWNER('Z') }), { orgId: 'Z' }), { code: 'no_branches' });
  const log = await w.db.q(`SELECT before_json, after_json FROM gym_audit_logs WHERE action = 'plan.branch_access' AND entity_id = 'pkg_sel_A'`);
  assert.equal(log.length, 1);
  assert.equal(JSON.parse(log[0].before_json).access, null);
});

test('D1: changing a plan’s rule leaves current members as they are; "apply to current members" shows the count, applies it, audits it', async () => {
  const w = await world({ members: 5 });
  await setRule(w, 'pkg_sel_A', 'SELECTED', [w.b.andheri.id]);
  const s1 = await moveToPlan(w, 'c1_A', 'pkg_sel_A');
  const s2 = await moveToPlan(w, 'c2_A', 'pkg_sel_A');
  await sell(w.db, { clientId: 'c2_A', pkg: 'pkg_sel_A', start: '2027-01-01', end: '2027-12-31' }); // upcoming, same member
  await sell(w.db, { clientId: 'c3_A', pkg: 'pkg_sel_A', start: '2025-01-01', end: '2025-12-31' }); // ended
  await sell(w.db, { clientId: 'c4_A', pkg: 'pkg_sel_A', status: 'cancelled', lifecycle: 'CANCELLED' });
  assert.equal((await elig(w.db, 'c1_A', w.b.bandra.id)).ok, false);
  // The owner widens the plan to Bandra: current members keep Andheri only.
  await setRule(w, 'pkg_sel_A', 'SELECTED', [w.b.bandra.id]);
  assert.deepEqual(await subBranches(w.db, s1), [w.b.andheri.id]);
  assert.equal((await elig(w.db, 'c1_A', w.b.andheri.id)).ok, true);
  assert.deepEqual(codes(await elig(w.db, 'c1_A', w.b.bandra.id)), ['BRANCH_NOT_INCLUDED']);
  const fresh = await sell(w.db, { clientId: 'c5_A', pkg: 'pkg_sel_A' });
  assert.deepEqual(await subBranches(w.db, fresh), [w.b.bandra.id], 'new sales take the new rule');
  const preview = await previewApplyToCurrent(w.db, { orgId: 'A', packageId: 'pkg_sel_A', today: D });
  assert.deepEqual({ ...preview, plan: undefined }, { plan: undefined, currentMemberships: 4, affectedMemberships: 3, affectedMembers: 2 });
  await assert.rejects(w.tx((t) => applyPlanRuleToCurrent(t, { orgId: 'A', packageId: 'pkg_sel_A', today: D, confirmMembers: 5, actor: OWNER() })),
    (e) => e.code === 'preview_changed' && e.extra.affectedMembers === 2);
  assert.deepEqual(await subBranches(w.db, s1), [w.b.andheri.id], 'a refused apply writes nothing');
  const done = await w.tx((t) => applyPlanRuleToCurrent(t, { orgId: 'A', packageId: 'pkg_sel_A', today: D, confirmMembers: 2, actor: OWNER() }));
  assert.deepEqual(done, { affectedMembers: 2, affectedMemberships: 3, access: 'SELECTED', branchIds: [w.b.bandra.id] });
  assert.deepEqual(await subBranches(w.db, s1), [w.b.bandra.id]);
  assert.deepEqual(await subBranches(w.db, s2), [w.b.bandra.id]);
  assert.equal((await elig(w.db, 'c1_A', w.b.bandra.id)).ok, true);
  const ended = await w.db.q1(`SELECT id FROM subscriptions WHERE client_id = 'c3_A' AND id LIKE 'sold_%'`);
  assert.deepEqual(await subBranches(w.db, ended.id), [w.b.andheri.id], 'ended memberships are history: untouched');
  const log = await w.db.q1(`SELECT before_json, after_json FROM gym_audit_logs WHERE action = 'plan.branch_access.applied'`);
  assert.equal(JSON.parse(log.after_json).affectedMembers, 2);
  assert.equal(JSON.parse(log.before_json).memberships.length, 3);
  assert.equal((await previewApplyToCurrent(w.db, { orgId: 'A', packageId: 'pkg_sel_A', today: D })).affectedMembers, 0, 'applying again changes nothing');
});

test('apply to current members also covers memberships sold before the feature (legacy -> the plan’s rule)', async () => {
  const w = await world({ members: 3 });
  await setRule(w, 'pkg_monthly_A', 'HOME');
  assert.equal((await elig(w.db, 'c1_A', w.b.colaba.id)).ok, true, 'legacy members keep every branch after a rule change');
  const preview = await previewApplyToCurrent(w.db, { orgId: 'A', packageId: 'pkg_monthly_A', today: D });
  assert.equal(preview.affectedMembers, 3);
  await w.tx((t) => setHomeBranch(t, { orgId: 'A', clientId: 'c1_A', branchId: w.b.andheri.id, portal: UNSCOPED, actor: OWNER() }));
  await w.tx((t) => applyPlanRuleToCurrent(t, { orgId: 'A', packageId: 'pkg_monthly_A', today: D, confirmMembers: 3, actor: OWNER() }));
  assert.equal((await subRow(w.db, 'sub1_A')).branch_access, 'HOME');
  assert.equal((await elig(w.db, 'c1_A', w.b.andheri.id)).ok, true);
  assert.deepEqual(codes(await elig(w.db, 'c1_A', w.b.colaba.id)), ['BRANCH_NOT_INCLUDED']);
  assert.deepEqual(codes(await elig(w.db, 'c2_A', w.b.colaba.id)), ['HOME_BRANCH_NOT_SET']);
  // An ALL rule on a plan whose current members are legacy changes nobody.
  await setRule(w, 'pkg_all_A', 'ALL');
  assert.equal((await previewApplyToCurrent(w.db, { orgId: 'A', packageId: 'pkg_all_A', today: D })).affectedMembers, 0);
});

/* ─────────────── eligibility with branches ─────────────── */

test('eligibility: single-branch / no-branch gyms answer exactly as before; no branch asked = no branch check', async () => {
  const db = await preFeatureDb();
  await seedGym(db, 'S', { members: 2 });
  await migrate(db);
  assert.deepEqual(await elig(db, 'c1_S', null, D, 'S'), (await elig(db, 'c1_S', null, D, 'S')));
  assert.equal((await elig(db, 'c1_S', null, D, 'S')).ok, true);
  const b = await db.tx((t) => createBranch(t, { orgId: 'S', input: { name: 'Only' }, actor: OWNER('S') }), { orgId: 'S' });
  assert.equal((await elig(db, 'c1_S', b.id, D, 'S')).ok, true, 'a legacy member at the single branch');
  const sold = await sell(db, { org: 'S', clientId: 'c2_S', pkg: 'pkg_monthly_S' });
  assert.equal((await subRow(db, sold)).branch_access, 'ALL');
  assert.equal((await elig(db, 'c2_S', b.id, D, 'S')).ok, true);
  const w = await world();
  await setRule(w, 'pkg_home_A', 'HOME');
  await moveToPlan(w, 'c1_A', 'pkg_home_A');
  assert.equal((await elig(w.db, 'c1_A', null)).ok, true, 'a class with no branch: membership checks only (Feature 2 behaviour)');
});

test('eligibility: HOME and SELECTED plans enforced the same way; refusals name the branches that ARE included', async () => {
  const w = await world({ members: 4 });
  await setRule(w, 'pkg_home_A', 'HOME');
  await setRule(w, 'pkg_sel_A', 'SELECTED', [w.b.andheri.id, w.b.bandra.id]);
  await moveToPlan(w, 'c1_A', 'pkg_home_A');
  await moveToPlan(w, 'c2_A', 'pkg_sel_A');
  await w.tx((t) => setHomeBranch(t, { orgId: 'A', clientId: 'c1_A', branchId: w.b.bandra.id, portal: UNSCOPED, actor: OWNER() }));
  // HOME: only the home branch.
  assert.equal((await elig(w.db, 'c1_A', w.b.bandra.id)).ok, true);
  const refused = await elig(w.db, 'c1_A', w.b.colaba.id);
  assert.deepEqual(codes(refused), ['BRANCH_NOT_INCLUDED']);
  assert.equal(refused.reasons[0].message, 'The membership does not include Colaba. It covers Bandra.');
  assert.deepEqual(refused.reasons[0].permittedBranches, [{ id: w.b.bandra.id, name: 'Bandra' }]);
  // SELECTED: one or several.
  assert.equal((await elig(w.db, 'c2_A', w.b.andheri.id)).ok, true);
  assert.equal((await elig(w.db, 'c2_A', w.b.bandra.id)).ok, true);
  assert.equal((await elig(w.db, 'c2_A', w.b.colaba.id)).reasons[0].message, 'The membership does not include Colaba. It covers Andheri and Bandra.');
  // A HOME membership with no home branch: refused everywhere with a clear reason, never "every branch".
  await moveToPlan(w, 'c3_A', 'pkg_home_A');
  for (const b of [w.b.andheri, w.b.bandra, w.b.colaba]) assert.deepEqual(codes(await elig(w.db, 'c3_A', b.id)), ['HOME_BRANCH_NOT_SET']);
  // Closing the home branch: refused there as closed, elsewhere as not included.
  await w.tx((t) => setBranchStatus(t, { orgId: 'A', branchId: w.b.bandra.id, status: 'INACTIVE' }));
  assert.deepEqual(codes(await elig(w.db, 'c1_A', w.b.bandra.id)), ['BRANCH_INACTIVE']);
  assert.equal((await elig(w.db, 'c1_A', w.b.andheri.id)).reasons[0].message, 'The membership does not include Andheri.');
  assert.deepEqual(codes(await elig(w.db, 'c2_A', w.b.colaba.id)), ['BRANCH_NOT_INCLUDED']);
  // Another gym's branch is "not open" to this member (unknown here).
  assert.deepEqual(codes(await elig(w.db, 'c2_A', w.b.other.id)), ['BRANCH_INACTIVE']);
});

test('eligibility: several valid memberships combine; an expired, paused or unpaid one adds nothing', async () => {
  const w = await world({ members: 2 });
  await setRule(w, 'pkg_sel_A', 'SELECTED', [w.b.andheri.id]);
  await setRule(w, 'pkg_home_A', 'HOME');
  await moveToPlan(w, 'c1_A', 'pkg_sel_A');
  await w.tx((t) => setHomeBranch(t, { orgId: 'A', clientId: 'c1_A', branchId: w.b.colaba.id, portal: UNSCOPED, actor: OWNER() }));
  assert.equal((await elig(w.db, 'c1_A', w.b.colaba.id)).ok, false);
  await sell(w.db, { clientId: 'c1_A', pkg: 'pkg_home_A' });
  assert.equal((await elig(w.db, 'c1_A', w.b.colaba.id)).ok, true, 'the HOME membership adds Colaba');
  assert.equal((await elig(w.db, 'c1_A', w.b.andheri.id)).ok, true, 'the SELECTED one still gives Andheri');
  assert.deepEqual(codes(await elig(w.db, 'c1_A', w.b.bandra.id)), ['BRANCH_NOT_INCLUDED']);
  assert.match((await elig(w.db, 'c1_A', w.b.bandra.id)).reasons[0].message, /It covers Andheri and Colaba\./);
  // Memberships that do not cover the day contribute no branch.
  await moveToPlan(w, 'c2_A', 'pkg_sel_A');
  await sell(w.db, { clientId: 'c2_A', pkg: 'pkg_all_A', start: '2025-01-01', end: '2025-12-31' });
  await sell(w.db, { clientId: 'c2_A', pkg: 'pkg_all_A', lifecycle: 'PAUSED' });
  await sell(w.db, { clientId: 'c2_A', pkg: 'pkg_all_A', lifecycle: 'PENDING_PAYMENT' });
  await sell(w.db, { clientId: 'c2_A', pkg: 'pkg_all_A', start: '2026-07-01' });
  assert.deepEqual(codes(await elig(w.db, 'c2_A', w.b.bandra.id)), ['BRANCH_NOT_INCLUDED']);
  assert.equal((await elig(w.db, 'c2_A', w.b.bandra.id, '2026-07-02')).ok, true, 'once the ALL membership starts, every branch');
  // With no valid membership at all, the membership reason alone explains it.
  assert.deepEqual(codes(await elig(w.db, 'c2_A', w.b.bandra.id, '2031-02-01')), ['MEMBERSHIP_EXPIRED']);
});

test('class booking asks the same service: permitted branch books, restricted branch refused, branchless class open', async () => {
  const w = await world({ members: 3 });
  await setRule(w, 'pkg_sel_A', 'SELECTED', [w.b.andheri.id]);
  await moveToPlan(w, 'c1_A', 'pkg_sel_A');
  const type = await w.tx((t) => createType(t, { orgId: 'A', actor: OWNER(), input: { name: 'Spin' } }));
  const at = (branchId, startTime) => w.tx((t) => createSession(t, { orgId: 'A', actor: OWNER(), input: { classTypeId: type.id, date: inDays(2), startTime, capacity: 5, ...(branchId ? { branchId } : {}) } }));
  const [andheri, bandra, none] = [await at(w.b.andheri.id, '07:00'), await at(w.b.bandra.id, '09:00'), await at(null, '11:00')];
  const book = (sessionId, clientId = 'c1_A') => w.tx((t) => bookSession(t, { orgId: 'A', sessionId, clientId, actor: { id: 'm1_A' } }));
  assert.equal((await book(andheri.id)).booking.status, 'BOOKED');
  await assert.rejects(book(bandra.id), (e) => e.status === 403 && e.code === 'not_eligible' && e.extra?.reasons?.[0]?.code === 'BRANCH_NOT_INCLUDED');
  assert.equal((await book(none.id)).booking.status, 'BOOKED');
  assert.equal((await book(bandra.id, 'c2_A')).booking.status, 'BOOKED', 'a legacy member books anywhere');
});

/* ─────────────── home branches and requests (D4) ─────────────── */

test('staff set home branches: scope checked on both ends, pending request closed, audited, member notified', async () => {
  const w = await world();
  const scoped = { role: 'MANAGER', branchScope: [w.b.andheri.id] };
  const set = (clientId, branchId, portal = UNSCOPED) => w.tx((t) => setHomeBranch(t, { orgId: 'A', clientId, branchId, portal, actor: { id: 'mgrt_A', role: 'MANAGER' } }));
  const r = await set('c1_A', w.b.andheri.id, scoped);
  assert.equal(r.changed, true);
  assert.equal(r.notices[0].userId, 'm1_A');
  assert.equal((await set('c1_A', w.b.andheri.id, scoped)).changed, false);
  await assert.rejects(set('c1_A', w.b.bandra.id, scoped), { code: 'branch_out_of_scope' });
  await set('c2_A', w.b.bandra.id);
  await assert.rejects(set('c2_A', w.b.andheri.id, scoped), { code: 'branch_out_of_scope' }, 'cannot take a member from a branch they do not run');
  await assert.rejects(set('c1_B', w.b.andheri.id), { code: 'member_not_found' });
  await assert.rejects(set('c1_A', w.b.other.id), { code: 'invalid_branch' });
  await w.tx((t) => setBranchStatus(t, { orgId: 'A', branchId: w.b.colaba.id, status: 'INACTIVE' }));
  await assert.rejects(set('c1_A', w.b.colaba.id), { code: 'branch_inactive' });
  // A pending request is closed by a direct change: approved if it matches.
  await w.tx((t) => requestTransfer(t, { orgId: 'A', clientId: 'c3_A', userId: 'm3_A', toBranchId: w.b.bandra.id }));
  await set('c3_A', w.b.bandra.id);
  assert.equal((await w.db.q1(`SELECT status FROM branch_transfer_requests WHERE client_id = 'c3_A'`)).status, 'APPROVED');
  await w.tx((t) => requestTransfer(t, { orgId: 'A', clientId: 'c4_A', userId: 'm4_A', toBranchId: w.b.bandra.id }));
  await set('c4_A', w.b.andheri.id);
  assert.equal((await w.db.q1(`SELECT status FROM branch_transfer_requests WHERE client_id = 'c4_A'`)).status, 'CANCELLED');
  assert.ok(Number((await w.db.q1(`SELECT COUNT(*) AS n FROM gym_audit_logs WHERE action = 'member.home_branch'`)).n) >= 4);
});

test('bulk assign only fills members without a home branch; the unassigned list puts members who need one first', async () => {
  const w = await world({ members: 4 });
  await setRule(w, 'pkg_home_A', 'HOME');
  await moveToPlan(w, 'c4_A', 'pkg_home_A');
  const list = await listUnassigned(w.db, { orgId: 'A', today: D });
  assert.equal(list.total, 4);
  assert.equal(list.members[0].id, 'c4_A');
  assert.equal(list.members[0].homePlan, true);
  await w.tx((t) => setHomeBranch(t, { orgId: 'A', clientId: 'c1_A', branchId: w.b.bandra.id, portal: UNSCOPED, actor: OWNER() }));
  const r = await w.tx((t) => bulkAssignHome(t, { orgId: 'A', clientIds: ['c1_A', 'c2_A', 'c4_A'], branchId: w.b.andheri.id, portal: UNSCOPED, actor: OWNER() }));
  assert.equal(r.assigned, 2);
  assert.equal(r.skipped, 1);
  assert.equal(await home(w.db, 'c1_A'), w.b.bandra.id, 'never moved by a bulk assign');
  assert.equal(await home(w.db, 'c4_A'), w.b.andheri.id);
  assert.equal((await elig(w.db, 'c4_A', w.b.andheri.id)).ok, true, 'their HOME membership now works at Andheri');
  await assert.rejects(w.tx((t) => bulkAssignHome(t, { orgId: 'A', clientIds: ['c3_A', 'c1_B'], branchId: w.b.andheri.id, portal: UNSCOPED, actor: OWNER() })), { code: 'member_not_found' });
  await assert.rejects(w.tx((t) => bulkAssignHome(t, { orgId: 'A', clientIds: ['c3_A'], branchId: w.b.bandra.id, portal: { branchScope: [w.b.andheri.id] }, actor: OWNER() })), { code: 'branch_out_of_scope' });
  assert.equal((await listUnassigned(w.db, { orgId: 'A', today: D })).total, 1);
});

test('member requests: one pending at a time, withdraw, approve moves access with it, reject keeps it; a decided request stays decided', async () => {
  const w = await world({ members: 3 });
  await setRule(w, 'pkg_home_A', 'HOME');
  await moveToPlan(w, 'c1_A', 'pkg_home_A');
  await w.tx((t) => setHomeBranch(t, { orgId: 'A', clientId: 'c1_A', branchId: w.b.andheri.id, portal: UNSCOPED, actor: OWNER() }));
  const ask = (to, clientId = 'c1_A', userId = 'm1_A') => w.tx((t) => requestTransfer(t, { orgId: 'A', clientId, userId, toBranchId: to, reason: 'Moved house' }));
  await assert.rejects(ask(w.b.andheri.id), { code: 'already_home' });
  await assert.rejects(ask(w.b.other.id), { code: 'invalid_branch' });
  const first = await ask(w.b.bandra.id);
  assert.equal(first.request.status, 'PENDING');
  assert.deepEqual(first.request.fromBranch, { id: w.b.andheri.id, name: 'Andheri' });
  assert.ok(first.notices.some((n) => n.userId === 'owner_A') && first.notices.some((n) => n.userId === 'mgrt_A'), 'owner and the manager who can decide are told');
  assert.ok(!first.notices.some((n) => n.userId === 'mgr_A'), 'a manager without branches.transfers is not');
  await assert.rejects(ask(w.b.colaba.id), { code: 'transfer_pending' });
  await w.tx((t) => cancelTransfer(t, { orgId: 'A', clientId: 'c1_A', requestId: first.request.id, userId: 'm1_A' }));
  await assert.rejects(w.tx((t) => cancelTransfer(t, { orgId: 'A', clientId: 'c1_A', requestId: first.request.id, userId: 'm1_A' })), { code: 'transfer_decided' });
  await assert.rejects(w.tx((t) => cancelTransfer(t, { orgId: 'A', clientId: 'c2_A', requestId: first.request.id, userId: 'm2_A' })), { code: 'transfer_not_found' });
  const second = await ask(w.b.bandra.id);
  // Members cannot change their home branch directly: still Andheri.
  assert.equal(await home(w.db, 'c1_A'), w.b.andheri.id);
  assert.deepEqual(codes(await elig(w.db, 'c1_A', w.b.bandra.id)), ['BRANCH_NOT_INCLUDED']);
  await assert.rejects(w.tx((t) => decideTransfer(t, { orgId: 'A', requestId: second.request.id, decision: 'APPROVE', portal: { branchScope: [w.b.andheri.id] }, actor: OWNER() })), { code: 'branch_out_of_scope' }, 'scope is over the requested branch');
  await assert.rejects(w.tx((t) => decideTransfer(t, { orgId: 'B', requestId: second.request.id, decision: 'APPROVE', portal: UNSCOPED, actor: OWNER('B') }), { orgId: 'B' }), { code: 'transfer_not_found' });
  const ok = await w.tx((t) => decideTransfer(t, { orgId: 'A', requestId: second.request.id, decision: 'APPROVE', note: 'Welcome', portal: { branchScope: [w.b.bandra.id] }, actor: { id: 'mgrt_A', role: 'MANAGER' } }));
  assert.equal(ok.request.status, 'APPROVED');
  assert.equal(ok.notices[0].userId, 'm1_A');
  assert.equal(await home(w.db, 'c1_A'), w.b.bandra.id);
  assert.equal((await elig(w.db, 'c1_A', w.b.bandra.id)).ok, true, 'access follows the approved home branch');
  assert.deepEqual(codes(await elig(w.db, 'c1_A', w.b.andheri.id)), ['BRANCH_NOT_INCLUDED']);
  await assert.rejects(w.tx((t) => decideTransfer(t, { orgId: 'A', requestId: second.request.id, decision: 'REJECT', portal: UNSCOPED, actor: OWNER() })), { code: 'transfer_decided' });
  // Reject: nothing moves. A member with no home branch may ask for a first one.
  const third = await ask(w.b.colaba.id, 'c2_A', 'm2_A');
  assert.equal(third.request.fromBranch, null);
  await w.tx((t) => decideTransfer(t, { orgId: 'A', requestId: third.request.id, decision: 'REJECT', note: 'Full', portal: UNSCOPED, actor: OWNER() }));
  assert.equal(await home(w.db, 'c2_A'), null);
  // A request to a branch that has since closed cannot be approved.
  const fourth = await ask(w.b.colaba.id, 'c3_A', 'm3_A');
  await w.tx((t) => setBranchStatus(t, { orgId: 'A', branchId: w.b.colaba.id, status: 'INACTIVE' }));
  await assert.rejects(w.tx((t) => decideTransfer(t, { orgId: 'A', requestId: fourth.request.id, decision: 'APPROVE', portal: UNSCOPED, actor: OWNER() })), { code: 'branch_inactive' });
  assert.deepEqual((await listTransfers(w.db, { orgId: 'A' })).map((r) => r.id), [fourth.request.id]);
  assert.deepEqual(await listTransfers(w.db, { orgId: 'A', scope: [w.b.andheri.id] }), []);
  assert.equal((await listTransfers(w.db, { orgId: 'A', status: 'ALL' })).length, 4);
  const actions = (await w.db.q(`SELECT action FROM gym_audit_logs WHERE entity_type = 'branch_transfer'`)).map((r) => r.action);
  for (const a of ['member.home_branch.requested', 'member.home_branch.request_cancelled', 'member.home_branch.transfer_approved', 'member.home_branch.transfer_rejected']) assert.ok(actions.includes(a), a);
});

test('the member view: home branch, branches usable today (the eligibility answer), open branches, pending request', async () => {
  const w = await world({ members: 2 });
  await setRule(w, 'pkg_sel_A', 'SELECTED', [w.b.andheri.id, w.b.colaba.id]);
  await moveToPlan(w, 'c1_A', 'pkg_sel_A');
  await w.tx((t) => requestTransfer(t, { orgId: 'A', clientId: 'c1_A', userId: 'm1_A', toBranchId: w.b.bandra.id }));
  const v = await memberBranchView(w.db, { orgId: 'A', clientId: 'c1_A', day: D });
  assert.equal(v.hasBranches, true);
  assert.equal(v.homeBranch, null);
  assert.deepEqual(v.permitted, { valid: true, all: false, branches: [{ id: w.b.andheri.id, name: 'Andheri' }, { id: w.b.colaba.id, name: 'Colaba' }], homeMissing: false });
  assert.deepEqual(v.branches.map((b) => b.name), ['Andheri', 'Bandra', 'Colaba']);
  assert.equal(v.pendingRequest.toBranch.name, 'Bandra');
  const legacy = await memberBranchView(w.db, { orgId: 'A', clientId: 'c2_A', day: D });
  assert.equal(legacy.permitted.all, true);
  assert.equal(legacy.permitted.branches.length, 3);
  const expired = await memberBranchView(w.db, { orgId: 'A', clientId: 'c2_A', day: '2031-06-01' });
  assert.deepEqual(expired.permitted, { valid: false, all: false, branches: [], homeMissing: false });
  const rules = await membershipsBranchRules(w.db, { orgId: 'A', clientId: 'c1_A' });
  assert.deepEqual(rules.find((r) => r.rule === 'SELECTED').branchIds.sort(), [w.b.andheri.id, w.b.colaba.id].sort());
  assert.equal(rules.find((r) => r.legacy).all, true);
});

/* ─────────────── backward compatibility: before and after the migration ─────────────── */

/**
 * Every existing member's eligibility, before the migration, after it, and
 * after the gym starts using branches (new branches, plan rules, home
 * branches), must be the same answer. Uses the demo gym (87 members,
 * memberships in every state) plus hand-made edge cases.
 */
test('existing members: identical eligibility before and after the migration, and after branches are configured', { timeout: 240_000 }, async () => {
  const db = await preFeatureDb({ dropTables: true });
  const { orgId } = await seedDemoTenant(db);
  const tx = (fn) => db.tx(fn, { orgId });
  // Edge cases the demo data may not have: paused, waiting for payment,
  // upcoming, overdue, ended in the grace period, two memberships.
  const t0 = today();
  const edge = [
    ['paused', 'active', 'PAUSED', inDays(-30), inDays(30)],
    ['unpaid', 'active', 'PENDING_PAYMENT', inDays(-1), inDays(60)],
    ['upcoming', 'active', 'ACTIVE', inDays(5), inDays(40)],
    ['overdue', 'overdue', 'ACTIVE', inDays(-20), inDays(10)],
    ['grace', 'active', 'ACTIVE', inDays(-60), inDays(-2)],
    ['two', 'active', 'ACTIVE', inDays(-10), inDays(20)],
  ];
  for (const [key, status, lifecycle, start, end] of edge) {
    await user(db, orgId, `edge_${key}`, 'CLIENT', `Edge ${key}`);
    await db.run(`INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?, ?, ?, ?)`, [`cedge_${key}`, `edge_${key}`, orgId, TS]);
    await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, start_date, end_date, status, lifecycle_status) VALUES (?, ?, ?, 'Edge', 1, ?, ?, ?, ?)`,
      [`sedge_${key}`, orgId, `cedge_${key}`, start, end, status, lifecycle]);
  }
  await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, start_date, end_date, status, lifecycle_status) VALUES ('sedge_two_b', ?, 'cedge_two', 'Edge', 1, ?, ?, 'cancelled', 'CANCELLED')`, [orgId, inDays(-100), inDays(100)]);
  // Branches could already exist before this feature (an owner workspace API).
  const ts = new Date().toISOString();
  await db.run(`INSERT INTO branches (id, org_id, name, status, created_at, updated_at) VALUES ('pre_open', ?, 'Old Town', 'ACTIVE', ?, ?), ('pre_closed', ?, 'Closed Annex', 'INACTIVE', ?, ?)`, [orgId, ts, ts, orgId, ts, ts]);

  const clients = (await db.q('SELECT id FROM clients WHERE org_id = ? ORDER BY id', [orgId])).map((r) => r.id);
  assert.ok(clients.length >= 90, `demo gym + edge members (${clients.length})`);
  const days = [inDays(-45), t0, inDays(7), inDays(200)];
  const branches = [null, 'pre_open', 'pre_closed'];
  const snapshot = async () => {
    const out = {};
    for (const clientId of clients) {
      for (const day of days) {
        for (const branchId of branches) {
          const r = await checkEligibility(db, { orgId, clientId, branchId, day, documents: false });
          out[`${clientId}|${day}|${branchId}`] = `${r.ok}:${r.reasons.map((x) => x.code).join(',')}:${r.membership?.id || ''}`;
        }
      }
    }
    return out;
  };
  const before = await snapshot();
  const okBefore = Object.values(before).filter((v) => v.startsWith('true')).length;
  assert.ok(okBefore > 100, `a real mix of answers (${okBefore} allowed)`);

  await migrate(db);
  assert.deepEqual(await snapshot(), before, 'the migration alone changes no answer');

  // The owner starts using branches: new branches, every plan restricted,
  // half the members given a home branch.
  const nb = await tx((t) => createBranch(t, { orgId, input: { name: 'New Branch' }, actor: { id: null, role: 'GYM_OWNER' } }));
  const plans = await db.q('SELECT id FROM packages WHERE org_id = ? ORDER BY id', [orgId]);
  for (const [i, p] of plans.entries()) {
    await tx((t) => setPlanBranchAccess(t, { orgId, packageId: p.id, access: i % 2 ? 'HOME' : 'SELECTED', branchIds: [nb.id], actor: { role: 'GYM_OWNER' } }));
  }
  for (const [i, clientId] of clients.entries()) {
    if (i % 2) await db.run('UPDATE clients SET home_branch_id = ? WHERE id = ?', [nb.id, clientId]);
  }
  assert.deepEqual(await snapshot(), before, 'configuring branches and plan rules changes no existing member’s answer');
  // And every existing member with a valid membership may use the new branch too.
  for (const clientId of clients) {
    const at = await checkEligibility(db, { orgId, clientId, branchId: nb.id, day: t0, documents: false });
    assert.equal(at.ok, before[`${clientId}|${t0}|pre_open`].startsWith('true'), `${clientId} at the new branch`);
  }
  // A membership sold now takes its plan's rule (here: the new branch only).
  const soldId = 'sold_after_rules';
  await db.run(`INSERT INTO subscriptions (id, org_id, client_id, package_id, plan_name, amount, start_date, end_date, status, lifecycle_status) VALUES (?, ?, ?, ?, 'X', 1, ?, ?, 'active', 'ACTIVE')`,
    [soldId, orgId, 'cedge_paused', plans[0].id, inDays(-1), inDays(30)]);
  assert.equal((await subRow(db, soldId)).branch_access, 'SELECTED');
  assert.equal((await checkEligibility(db, { orgId, clientId: 'cedge_paused', branchId: nb.id, day: t0, documents: false })).ok, true);
  assert.deepEqual(codes(await checkEligibility(db, { orgId, clientId: 'cedge_paused', branchId: 'pre_open', day: t0, documents: false })), ['BRANCH_NOT_INCLUDED']);
});
