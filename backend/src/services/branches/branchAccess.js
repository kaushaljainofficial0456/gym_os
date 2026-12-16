// ============================================================
// MEMBERSHIP BRANCH RULES -- which branches a membership lets its member
// use (docs/GYM_OPERATIONS.md §5.5; Feature 3 decisions D1 and D5).
//
// A plan carries a rule (packages.branch_access):
//   ALL       every open branch;
//   HOME      the member's home branch (clients.home_branch_id);
//   SELECTED  the branches listed in package_branches (one or several);
//   NULL      never configured -- every open branch.
// A membership carries the rule its plan had WHEN IT WAS SOLD
// (subscriptions.branch_access + subscription_branches), copied by a
// database trigger on every new membership (scripts/lib/gymOperationsSchema.js),
// so changing a plan later never changes what current members already have
// (D1). Only the owner's explicit "apply to current members" does that,
// after a preview of how many members it touches, and it is audited.
// A membership with no saved rule (NULL) is one sold before this feature
// existed: it keeps every branch (D5). New memberships always have a rule.
//
// Inactive branches are never permitted, whatever the rule. A HOME
// membership whose member has no home branch yet keeps every open branch
// until one is assigned (D5, as approved in the Feature 3 plan), and is
// flagged homeMissing so staff see it in "members without a home branch"
// and the member is asked to choose one. The desk cannot sell a HOME plan
// without a home branch (homeBranch.js#prepareSaleHomeBranch), so this
// covers online sales and the owner's "apply to current members".
//
// This module only interprets rules. Whether a member may book or check in
// is decided in ONE place, services/eligibility/memberEligibility.js, which
// combines the rules of every membership that is valid on the day (a member
// may use a branch when at least one of them permits it).
// ============================================================
import { ServiceError } from '../../utils/serviceError.js';
import { now } from '../../ids.js';
import { audit } from '../manager/audit.js';

export const BRANCH_RULES = ['ALL', 'HOME', 'SELECTED'];

/** Membership lifecycle states that have ended for good (no future access). */
const ENDED_LIFECYCLE = ['CANCELLED', 'REFUND_PENDING', 'REFUNDED', 'TRANSFERRED', 'EXPIRED'];
const MAX_IDS_PER_QUERY = 400;

const placeholders = (n) => Array.from({ length: n }, () => '?').join(', ');
const chunks = (arr, size = MAX_IDS_PER_QUERY) => {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};
const sameSet = (a, b) => a.length === b.length && [...a].sort().join('|') === [...b].sort().join('|');

/* ─────────────── pure: rule -> branches ─────────────── */

/**
 * Which branches does ONE membership permit? Pure.
 *   access = { branches: [{ id, name, status }], homeBranchId, selected: Map(subscriptionId -> [branchId]) }
 * Returns { all, ids, homeMissing }: all = every open branch (ids then lists
 * them); homeMissing = a HOME rule with no home branch set (every open
 * branch until one is, D5).
 */
export function branchesForMembership(sub, access) {
  const open = access.branches.filter((b) => b.status === 'ACTIVE').map((b) => b.id);
  const openSet = new Set(open);
  const rule = sub.branch_access == null ? null : String(sub.branch_access).toUpperCase();
  if (rule === null || rule === 'ALL') return { all: true, ids: open, homeMissing: false };
  if (rule === 'HOME') {
    const home = access.homeBranchId || null;
    if (!home) return { all: true, ids: open, homeMissing: true };
    return { all: false, ids: openSet.has(home) ? [home] : [], homeMissing: false };
  }
  if (rule === 'SELECTED') {
    const listed = access.selected.get(sub.id) || [];
    return { all: false, ids: open.filter((id) => listed.includes(id)), homeMissing: false };
  }
  return { all: false, ids: [], homeMissing: false }; // unknown rule: permit nothing
}

/**
 * The branches a member may use through ANY of these memberships (the ones
 * valid on the day -- the caller decides which). Pure. If at least one
 * membership permits a branch, the member may use it.
 * Returns { all, ids, homeMissing } with ids in the gym's branch order.
 */
export function combinePermitted(subs, access) {
  const ids = new Set();
  let all = false;
  let homeMissing = false;
  for (const s of subs) {
    const p = branchesForMembership(s, access);
    if (p.all) all = true;
    if (p.homeMissing) homeMissing = true;
    for (const id of p.ids) ids.add(id);
  }
  const ordered = access.branches.filter((b) => ids.has(b.id)).map((b) => b.id);
  return { all, ids: ordered, homeMissing };
}

/* ─────────────── loading ─────────────── */

/** The gym's branches, in a stable order (name, then id). */
export function gymBranches(q, orgId) {
  return q.q('SELECT id, name, status, timezone FROM branches WHERE org_id = ? ORDER BY name, id', [orgId]);
}

/** Saved branch lists of these SELECTED memberships: Map(subscriptionId -> [branchId]). */
export async function selectedBranchesFor(q, orgId, subscriptionIds) {
  const map = new Map(subscriptionIds.map((id) => [id, []]));
  for (const part of chunks(subscriptionIds)) {
    const rows = await q.q(
      `SELECT subscription_id, branch_id FROM subscription_branches WHERE org_id = ? AND subscription_id IN (${placeholders(part.length)})`,
      [orgId, ...part]);
    for (const r of rows) map.get(r.subscription_id)?.push(r.branch_id);
  }
  return map;
}

/**
 * Everything the pure functions need for one member: the gym's branches,
 * the member's home branch and the saved lists of their SELECTED
 * memberships. `subs` are the member's subscription rows (SELECT *).
 */
export async function loadBranchAccess(q, { orgId, homeBranchId = null, subs = [] }) {
  const selectedIds = subs.filter((s) => String(s.branch_access || '').toUpperCase() === 'SELECTED').map((s) => s.id);
  const [branches, selected] = await Promise.all([
    gymBranches(q, orgId),
    selectedIds.length ? selectedBranchesFor(q, orgId, selectedIds) : Promise.resolve(new Map()),
  ]);
  return { branches, homeBranchId, selected };
}

/* ─────────────── plan rules ─────────────── */

async function requirePlan(q, orgId, packageId) {
  const p = await q.q1('SELECT * FROM packages WHERE id = ? AND org_id = ?', [packageId, orgId]);
  if (!p) throw new ServiceError(404, 'plan_not_found', 'Plan not found.');
  return p;
}

/** Every plan's rule: Map(packageId -> { access, configured, branchIds }). */
export async function plansBranchAccess(q, orgId) {
  const [plans, links] = await Promise.all([
    q.q('SELECT id, branch_access FROM packages WHERE org_id = ?', [orgId]),
    q.q('SELECT package_id, branch_id FROM package_branches WHERE org_id = ?', [orgId]),
  ]);
  const out = new Map();
  for (const p of plans) {
    out.set(p.id, { access: p.branch_access || 'ALL', configured: p.branch_access != null, branchIds: [] });
  }
  for (const l of links) {
    const p = out.get(l.package_id);
    if (p && p.access === 'SELECTED') p.branchIds.push(l.branch_id);
  }
  return out;
}

/** One plan's rule. */
export async function planBranchAccess(q, { orgId, packageId }) {
  const p = await requirePlan(q, orgId, packageId);
  const links = p.branch_access === 'SELECTED'
    ? await q.q('SELECT branch_id FROM package_branches WHERE org_id = ? AND package_id = ?', [orgId, packageId])
    : [];
  return { planId: p.id, planName: p.name, access: p.branch_access || 'ALL', configured: p.branch_access != null, branchIds: links.map((l) => l.branch_id) };
}

/**
 * Set a plan's branch rule (owner only -- the route checks). Applies to
 * memberships sold from now on; memberships already sold keep theirs (D1).
 * The plan row is updated FIRST: on PostgreSQL that row lock is what a
 * concurrent sale's snapshot waits on, so it copies the whole old rule or
 * the whole new one.
 */
export async function setPlanBranchAccess(tx, { orgId, packageId, access, branchIds = [], actor, ip = null }) {
  if (!BRANCH_RULES.includes(access)) throw new ServiceError(422, 'invalid_rule', 'Choose all branches, the member’s home branch, or selected branches.');
  const before = await planBranchAccess(tx, { orgId, packageId });
  const branches = await gymBranches(tx, orgId);
  const open = branches.filter((b) => b.status === 'ACTIVE');
  let ids = [];
  if (access !== 'ALL' && !open.length) {
    throw new ServiceError(422, 'no_branches', 'Add a branch before limiting a plan to branches.');
  }
  if (access === 'SELECTED') {
    ids = [...new Set(branchIds || [])];
    if (!ids.length) throw new ServiceError(422, 'branches_required', 'Choose at least one branch.');
    const known = new Map(branches.map((b) => [b.id, b]));
    if (ids.some((id) => !known.has(id))) throw new ServiceError(422, 'invalid_branch', 'That branch does not belong to this gym.');
    if (!ids.some((id) => known.get(id).status === 'ACTIVE')) {
      throw new ServiceError(422, 'branch_inactive', 'Choose at least one open branch.');
    }
    ids = branches.filter((b) => ids.includes(b.id)).map((b) => b.id); // gym order
  }
  await tx.run('UPDATE packages SET branch_access = ?, updated_at = ? WHERE id = ? AND org_id = ?', [access, now(), packageId, orgId]);
  await tx.run('DELETE FROM package_branches WHERE org_id = ? AND package_id = ?', [orgId, packageId]);
  for (const branchId of ids) {
    await tx.run('INSERT INTO package_branches (org_id, package_id, branch_id) VALUES (?, ?, ?)', [orgId, packageId, branchId]);
  }
  const after = { planId: packageId, planName: before.planName, access, configured: true, branchIds: ids };
  await audit(tx, {
    orgId, actor, action: 'plan.branch_access', entityType: 'plan', entityId: packageId,
    before: { access: before.configured ? before.access : null, branchIds: before.branchIds },
    after: { access, branchIds: ids }, ip,
  });
  return after;
}

/* ─────────────── applying a plan's rule to current members ─────────────── */

/** Memberships of this plan that have not ended (current, paused, unpaid or upcoming). */
function currentOnPlan(q, { orgId, packageId, today }) {
  return q.q(
    `SELECT id, client_id, branch_access FROM subscriptions
      WHERE org_id = ? AND package_id = ? AND end_date >= ?
        AND LOWER(status) NOT IN ('expired', 'cancelled')
        AND (lifecycle_status IS NULL OR lifecycle_status NOT IN (${placeholders(ENDED_LIFECYCLE.length)}))
      ORDER BY id`,
    [orgId, packageId, today, ...ENDED_LIFECYCLE]);
}

/** Which current memberships would change if the plan's rule were applied. */
async function pendingChanges(q, { orgId, packageId, today }) {
  const plan = await planBranchAccess(q, { orgId, packageId });
  const subs = await currentOnPlan(q, { orgId, packageId, today });
  const selected = await selectedBranchesFor(q, orgId, subs.filter((s) => s.branch_access === 'SELECTED').map((s) => s.id));
  const changing = subs.filter((s) => {
    const rule = s.branch_access || 'ALL'; // a membership with no saved rule has every branch
    if (rule !== plan.access) return true;
    return rule === 'SELECTED' && !sameSet(selected.get(s.id) || [], plan.branchIds);
  });
  return { plan, current: subs, changing };
}

/**
 * What "apply to current members" would do: how many members and
 * memberships it changes. Nothing is written.
 */
export async function previewApplyToCurrent(q, { orgId, packageId, today }) {
  const { plan, current, changing } = await pendingChanges(q, { orgId, packageId, today });
  return {
    plan: { id: plan.planId, name: plan.planName, access: plan.access, branchIds: plan.branchIds },
    currentMemberships: current.length,
    affectedMemberships: changing.length,
    affectedMembers: new Set(changing.map((s) => s.client_id)).size,
  };
}

/**
 * Give every current membership on this plan the plan's current rule (owner
 * only -- the route checks). `confirmMembers` must equal the affected-member
 * count the owner was shown: if it changed in between, nothing is written and
 * the new preview comes back with a 409, so the owner always confirms the
 * number that is actually applied. One audit row lists every membership
 * changed and its rule before.
 */
export async function applyPlanRuleToCurrent(tx, { orgId, packageId, today, confirmMembers, actor, ip = null }) {
  // Lock the plan row (PostgreSQL; a no-op write on SQLite): a concurrent
  // rule change or apply waits for this one.
  const locked = await tx.run('UPDATE packages SET branch_access = branch_access WHERE id = ? AND org_id = ?', [packageId, orgId]);
  if (!locked.changes) throw new ServiceError(404, 'plan_not_found', 'Plan not found.');
  const { plan, changing } = await pendingChanges(tx, { orgId, packageId, today });
  const members = new Set(changing.map((s) => s.client_id)).size;
  if (Number(confirmMembers) !== members) {
    throw new ServiceError(409, 'preview_changed', 'The number of members affected has changed. Check it and confirm again.', {
      affectedMembers: members, affectedMemberships: changing.length,
    });
  }
  const ids = changing.map((s) => s.id);
  for (const part of chunks(ids)) {
    const ph = placeholders(part.length);
    await tx.run(`UPDATE subscriptions SET branch_access = ? WHERE org_id = ? AND id IN (${ph})`, [plan.access, orgId, ...part]);
    await tx.run(`DELETE FROM subscription_branches WHERE org_id = ? AND subscription_id IN (${ph})`, [orgId, ...part]);
  }
  if (plan.access === 'SELECTED') {
    for (const subId of ids) {
      for (const branchId of plan.branchIds) {
        await tx.run('INSERT INTO subscription_branches (org_id, subscription_id, branch_id) VALUES (?, ?, ?)', [orgId, subId, branchId]);
      }
    }
  }
  await audit(tx, {
    orgId, actor, action: 'plan.branch_access.applied', entityType: 'plan', entityId: packageId,
    before: { memberships: changing.map((s) => ({ id: s.id, access: s.branch_access || null })) },
    after: { access: plan.access, branchIds: plan.branchIds, affectedMembers: members, affectedMemberships: ids.length },
    ip,
  });
  return { affectedMembers: members, affectedMemberships: ids.length, access: plan.access, branchIds: plan.branchIds };
}

/* ─────────────── one member, for staff screens ─────────────── */

/**
 * Each of a member's memberships with the branches its saved rule names
 * (staff screen). Whether the member may use a branch TODAY is the
 * eligibility service's answer, not this list's.
 */
export async function membershipsBranchRules(q, { orgId, clientId, homeBranchId = null }) {
  const subs = await q.q('SELECT * FROM subscriptions WHERE org_id = ? AND client_id = ?', [orgId, clientId]);
  const access = await loadBranchAccess(q, { orgId, homeBranchId, subs });
  return subs.map((s) => {
    const p = branchesForMembership(s, access);
    return {
      membershipId: s.id,
      rule: s.branch_access || null,
      legacy: s.branch_access == null,
      all: p.all,
      homeMissing: p.homeMissing,
      branchIds: s.branch_access === 'SELECTED' ? (access.selected.get(s.id) || []) : p.ids,
    };
  });
}
