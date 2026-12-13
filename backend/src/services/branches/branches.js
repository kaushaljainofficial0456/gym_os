// ============================================================
// BRANCHES -- a gym's locations: create, edit, open and close them, what
// closing one would affect, and which branches each manager looks after
// (docs/GYM_OPERATIONS.md §5.5; Feature 3 decision D2).
//
// One implementation: /api/branches (Manager Portal) and the owner
// workspace's older /api/admin/branches both call these functions.
//
// Branches are never deleted -- a closed branch is INACTIVE. Closing one
// cancels nothing: the impact counts let the owner decide what to move
// first. An inactive branch is never permitted for booking or check-in
// (services/branches/branchAccess.js), so closing one is immediately safe.
//
// MANAGER BRANCH SCOPE (D2). A manager with no rows in manager_branch_scopes
// looks after every branch: every manager before this feature, and the
// default. A scope limits only what belongs to a branch -- the branch's
// details, home-branch changes and requests, and classes and bookings at
// that branch (later, check-ins). Members, memberships, payments, plans and
// documents stay gym-wide. Something that belongs to no branch (a class with
// no branch) is outside every scope: only the owner or an unscoped manager
// manages it.
// ============================================================
import { ServiceError } from '../../utils/serviceError.js';
import { id, now } from '../../ids.js';
import { audit } from '../manager/audit.js';
import { isValidTimeZone } from '../coupons/couponTime.js';

const clean = (v, max) => {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
};
const placeholders = (n) => Array.from({ length: n }, () => '?').join(', ');

/* ─────────────── migration state ─────────────── */

const migrated = new WeakSet();
/**
 * Has this database been migrated for multi-location (the three columns
 * exist)? Existing routes (routes/manager.js) only touch branch data when it
 * has, so they keep working, unchanged, on a database migrated by an older
 * release. Asked OUTSIDE any transaction (a failed probe must not abort one
 * on PostgreSQL); once true it is remembered, so a migrated database pays
 * for the probe once.
 */
export async function multiLocationReady(db) {
  if (migrated.has(db)) return true;
  try {
    await db.q('SELECT home_branch_id FROM clients WHERE 1 = 0');
    await db.q('SELECT branch_access FROM packages WHERE 1 = 0');
    await db.q('SELECT branch_access FROM subscriptions WHERE 1 = 0');
  } catch {
    return false;
  }
  migrated.add(db);
  return true;
}

/* ─────────────── scope ─────────────── */

/** Is `branchId` inside this scope? null scope = every branch. A missing
 *  branch (whole-gym item) is inside only the unlimited scope. */
export function inScope(scope, branchId) {
  if (scope == null) return true;
  return branchId != null && scope.includes(branchId);
}

/** 403 unless the portal user's scope covers this branch. */
export function requireScope(portal, branchId, what = 'this branch') {
  if (!inScope(portal?.branchScope ?? null, branchId)) {
    throw new ServiceError(403, 'branch_out_of_scope', `You manage other branches, not ${what}. Ask the gym owner.`);
  }
}

/** A manager's branches (gym_memberships.id), or null for every branch. */
export async function managerScope(q, { orgId, membershipId }) {
  const rows = await q.q('SELECT branch_id FROM manager_branch_scopes WHERE org_id = ? AND membership_id = ?', [orgId, membershipId]);
  return rows.length ? rows.map((r) => r.branch_id) : null;
}

/** Every manager's scope at this gym: Map(membershipId -> [branchId]). */
export async function managerScopes(q, orgId) {
  const rows = await q.q('SELECT membership_id, branch_id FROM manager_branch_scopes WHERE org_id = ?', [orgId]);
  const out = new Map();
  for (const r of rows) {
    if (!out.has(r.membership_id)) out.set(r.membership_id, []);
    out.get(r.membership_id).push(r.branch_id);
  }
  return out;
}

/**
 * Set which branches a manager looks after (owner only -- the route
 * checks). `branchIds` null = every branch; otherwise one or more of this
 * gym's branches.
 */
export async function setManagerScope(tx, { orgId, membershipId, branchIds, actor, ip = null }) {
  const m = await tx.q1(
    `SELECT gm.id, gm.user_id, u.name FROM gym_memberships gm JOIN users u ON u.id = gm.user_id
      WHERE gm.id = ? AND gm.org_id = ? AND gm.role = 'MANAGER'`, [membershipId, orgId]);
  if (!m) throw new ServiceError(404, 'manager_not_found', 'Manager not found.');
  let ids = null;
  if (branchIds != null) {
    ids = [...new Set(branchIds)];
    if (!ids.length) throw new ServiceError(422, 'branches_required', 'Choose at least one branch, or all branches.');
    const known = await tx.q(`SELECT id FROM branches WHERE org_id = ? AND id IN (${placeholders(ids.length)})`, [orgId, ...ids]);
    if (known.length !== ids.length) throw new ServiceError(422, 'invalid_branch', 'That branch does not belong to this gym.');
  }
  const before = await managerScope(tx, { orgId, membershipId });
  await tx.run('DELETE FROM manager_branch_scopes WHERE org_id = ? AND membership_id = ?', [orgId, membershipId]);
  for (const branchId of ids || []) {
    await tx.run('INSERT INTO manager_branch_scopes (org_id, membership_id, branch_id) VALUES (?, ?, ?)', [orgId, membershipId, branchId]);
  }
  await audit(tx, {
    orgId, actor, action: 'staff.branch_scope', entityType: 'manager', entityId: m.user_id,
    before: { branchIds: before }, after: { branchIds: ids }, ip,
  });
  return { branchIds: ids };
}

/* ─────────────── reading ─────────────── */

export async function loadBranch(q, orgId, branchId) {
  const b = await q.q1('SELECT * FROM branches WHERE id = ? AND org_id = ?', [branchId, orgId]);
  if (!b) throw new ServiceError(404, 'branch_not_found', 'Branch not found.');
  return b;
}

export const branchOut = (b) => ({
  id: b.id, name: b.name, address: b.address || null, phone: b.phone || null,
  timezone: b.timezone || null, status: b.status, createdAt: b.created_at, updatedAt: b.updated_at,
});

const countBy = (rows) => new Map(rows.map((r) => [r.branch_id, Number(r.n)]));

/** The gym's branches with what each holds now. */
export async function listBranchesWithCounts(q, { orgId, nowIso = now() }) {
  const [branches, home, sessions, transfers, unassigned] = await Promise.all([
    q.q('SELECT * FROM branches WHERE org_id = ? ORDER BY name, id', [orgId]),
    q.q(`SELECT home_branch_id AS branch_id, COUNT(*) AS n FROM clients
          WHERE org_id = ? AND home_branch_id IS NOT NULL GROUP BY home_branch_id`, [orgId]),
    q.q(`SELECT branch_id, COUNT(*) AS n FROM class_sessions
          WHERE org_id = ? AND branch_id IS NOT NULL AND status = 'SCHEDULED' AND starts_at >= ? GROUP BY branch_id`, [orgId, nowIso]),
    q.q(`SELECT to_branch_id AS branch_id, COUNT(*) AS n FROM branch_transfer_requests
          WHERE org_id = ? AND status = 'PENDING' GROUP BY to_branch_id`, [orgId]),
    q.q1(`SELECT COUNT(*) AS n FROM clients c JOIN users u ON u.id = c.user_id
           WHERE c.org_id = ? AND c.home_branch_id IS NULL AND u.active = 1`, [orgId]),
  ]);
  const h = countBy(home);
  const s = countBy(sessions);
  const t = countBy(transfers);
  return {
    branches: branches.map((b) => ({
      ...branchOut(b),
      homeMembers: h.get(b.id) || 0,
      upcomingSessions: s.get(b.id) || 0,
      pendingTransfers: t.get(b.id) || 0,
    })),
    unassignedMembers: Number(unassigned?.n || 0),
  };
}

/**
 * What closing this branch would affect. Nothing is changed: the owner sees
 * the numbers before confirming.
 */
export async function branchImpact(q, { orgId, branchId, nowIso = now() }) {
  const b = await loadBranch(q, orgId, branchId);
  const one = (sql, p) => q.q1(sql, p).then((r) => Number(r?.n || 0));
  const [homeMembers, plans, sessions, bookings, schedules, transfers, managers, openBranches] = await Promise.all([
    one('SELECT COUNT(*) AS n FROM clients WHERE org_id = ? AND home_branch_id = ?', [orgId, branchId]),
    one(`SELECT COUNT(*) AS n FROM package_branches pb JOIN packages p ON p.id = pb.package_id
          WHERE pb.org_id = ? AND pb.branch_id = ? AND p.branch_access = 'SELECTED'`, [orgId, branchId]),
    one(`SELECT COUNT(*) AS n FROM class_sessions WHERE org_id = ? AND branch_id = ? AND status = 'SCHEDULED' AND starts_at >= ?`, [orgId, branchId, nowIso]),
    one(`SELECT COUNT(*) AS n FROM class_bookings bk JOIN class_sessions s ON s.id = bk.session_id
          WHERE bk.org_id = ? AND s.branch_id = ? AND s.status = 'SCHEDULED' AND s.starts_at >= ? AND bk.status IN ('BOOKED','WAITLISTED')`,
    [orgId, branchId, nowIso]),
    one(`SELECT COUNT(*) AS n FROM class_schedules WHERE org_id = ? AND branch_id = ? AND status = 'ACTIVE'`, [orgId, branchId]),
    one(`SELECT COUNT(*) AS n FROM branch_transfer_requests WHERE org_id = ? AND to_branch_id = ? AND status = 'PENDING'`, [orgId, branchId]),
    one('SELECT COUNT(*) AS n FROM manager_branch_scopes WHERE org_id = ? AND branch_id = ?', [orgId, branchId]),
    one(`SELECT COUNT(*) AS n FROM branches WHERE org_id = ? AND status = 'ACTIVE'`, [orgId]),
  ]);
  return {
    branch: branchOut(b),
    homeMembers,
    plansListing: plans,
    upcomingSessions: sessions,
    upcomingBookings: bookings,
    activeTimetables: schedules,
    pendingTransfers: transfers,
    scopedManagers: managers,
    lastOpenBranch: b.status === 'ACTIVE' && openBranches === 1,
  };
}

/* ─────────────── writing ─────────────── */

async function assertNameFree(q, orgId, name, exceptId = null) {
  const rows = await q.q('SELECT id, name FROM branches WHERE org_id = ?', [orgId]);
  const key = name.toLowerCase();
  if (rows.some((r) => r.id !== exceptId && String(r.name).trim().toLowerCase() === key)) {
    throw new ServiceError(409, 'branch_name_taken', 'This gym already has a branch with that name.');
  }
}

function checkTimezone(tz) {
  if (tz != null && !isValidTimeZone(tz)) throw new ServiceError(422, 'invalid_timezone', 'Unknown time zone.');
}

/** Add a branch (owner only -- the route checks). */
export async function createBranch(tx, { orgId, input, actor, ip = null }) {
  const name = clean(input.name, 120);
  if (!name) throw new ServiceError(422, 'name_required', 'Give the branch a name.');
  const timezone = clean(input.timezone, 60);
  checkTimezone(timezone);
  await assertNameFree(tx, orgId, name);
  const branchId = id('brch');
  const ts = now();
  await tx.run(
    `INSERT INTO branches (id, org_id, name, address, phone, timezone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [branchId, orgId, name, clean(input.address, 300), clean(input.phone, 30), timezone, ts, ts]);
  const b = await loadBranch(tx, orgId, branchId);
  await audit(tx, { orgId, actor, action: 'branch.create', entityType: 'branch', entityId: branchId, after: branchOut(b), ip });
  return branchOut(b);
}

/**
 * Edit a branch's details. Only the fields given change. The time zone is
 * the owner's alone (`canChangeTimezone`): classes already generated keep
 * the times they were created with.
 */
export async function updateBranch(tx, { orgId, branchId, input, canChangeTimezone = false, actor, ip = null }) {
  const b = await loadBranch(tx, orgId, branchId);
  const next = { name: b.name, address: b.address, phone: b.phone, timezone: b.timezone };
  if (input.name !== undefined) {
    next.name = clean(input.name, 120);
    if (!next.name) throw new ServiceError(422, 'name_required', 'Give the branch a name.');
    await assertNameFree(tx, orgId, next.name, branchId);
  }
  if (input.address !== undefined) next.address = clean(input.address, 300);
  if (input.phone !== undefined) next.phone = clean(input.phone, 30);
  if (input.timezone !== undefined) {
    const tz = clean(input.timezone, 60);
    if ((tz || null) !== (b.timezone || null)) {
      if (!canChangeTimezone) throw new ServiceError(403, 'owner_only', 'Only the gym owner can change a branch’s time zone.');
      checkTimezone(tz);
      next.timezone = tz;
    }
  }
  await tx.run('UPDATE branches SET name = ?, address = ?, phone = ?, timezone = ?, updated_at = ? WHERE id = ? AND org_id = ?',
    [next.name, next.address, next.phone, next.timezone, now(), branchId, orgId]);
  const after = await loadBranch(tx, orgId, branchId);
  await audit(tx, { orgId, actor, action: 'branch.update', entityType: 'branch', entityId: branchId, before: branchOut(b), after: branchOut(after), ip });
  return branchOut(after);
}

/**
 * Open or close a branch (owner only -- the route checks). Closing cancels
 * nothing; the impact at that moment is written to the audit row.
 */
export async function setBranchStatus(tx, { orgId, branchId, status, actor, ip = null }) {
  if (!['ACTIVE', 'INACTIVE'].includes(status)) throw new ServiceError(422, 'invalid_status', 'Status must be ACTIVE or INACTIVE.');
  const b = await loadBranch(tx, orgId, branchId);
  if (b.status === status) return { branch: branchOut(b), changed: false };
  const impact = status === 'INACTIVE' ? await branchImpact(tx, { orgId, branchId }) : null;
  await tx.run('UPDATE branches SET status = ?, updated_at = ? WHERE id = ? AND org_id = ?', [status, now(), branchId, orgId]);
  const after = await loadBranch(tx, orgId, branchId);
  const { branch: _b, ...counts } = impact || {}; void _b;
  await audit(tx, {
    orgId, actor, action: status === 'INACTIVE' ? 'branch.deactivate' : 'branch.reactivate', entityType: 'branch', entityId: branchId,
    before: { status: b.status }, after: { status, ...(impact ? { impact: counts } : {}) }, ip,
  });
  return { branch: branchOut(after), changed: true };
}
