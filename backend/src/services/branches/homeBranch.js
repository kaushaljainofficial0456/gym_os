// ============================================================
// HOME BRANCHES -- each member's home branch (clients.home_branch_id) and
// the requests to change it (docs/GYM_OPERATIONS.md §5.5; Feature 3
// decisions D2 and D4).
//
//   * Staff set it: the owner, or a manager with branches.transfers. A
//     branch-scoped manager may only move a member between branches they
//     look after (both the current home branch and the new one).
//   * Members never change it themselves (D4). They ask
//     (branch_transfer_requests); staff who look after the requested branch
//     approve or reject. One pending request per member, enforced by a
//     partial unique index, so two taps or two devices still make one.
//   * Deciding is a conditional UPDATE on status = 'PENDING': of two staff
//     deciding the same request at once, exactly one wins and the other is
//     told it was already decided.
//
// A home branch matters for memberships whose plan rule is HOME (services/
// branches/branchAccess.js): approving a request moves that member's access
// with it. Nothing here creates or changes a membership.
// Every staff change and decision is audited; the member is notified.
// Services return `notices` for the router to send after the transaction
// commits (best-effort), like the class booking services.
// ============================================================
import { ServiceError } from '../../utils/serviceError.js';
import { id, now } from '../../ids.js';
import { audit } from '../manager/audit.js';
import { parseStoredPermissions } from '../manager/permissions.js';
import { inScope, managerScopes, requireScope } from './branches.js';
import { eligibilityContext, permittedBranchesOn } from '../eligibility/memberEligibility.js';
import { isUniqueViolation } from '../classes/shared.js';

/** Where each notice opens: the member's "Where you can train" card; staff's change requests. */
const MEMBER_LINK = '/app/client/membership';
const STAFF_LINK = '/manager/branches?tab=requests';

const MAX_BULK = 500;
const clean = (v, max) => {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
};
const placeholders = (n) => Array.from({ length: n }, () => '?').join(', ');

async function loadMember(q, orgId, clientId) {
  const m = await q.q1(
    `SELECT c.id, c.user_id, c.home_branch_id, u.name, u.active FROM clients c JOIN users u ON u.id = c.user_id
      WHERE c.id = ? AND c.org_id = ?`, [clientId, orgId]);
  if (!m) throw new ServiceError(404, 'member_not_found', 'Member not found.');
  return m;
}

/** An open branch of this gym, or a 422. */
async function openBranch(q, orgId, branchId) {
  const b = await q.q1('SELECT id, name, status FROM branches WHERE id = ? AND org_id = ?', [branchId, orgId]);
  if (!b) throw new ServiceError(422, 'invalid_branch', 'That branch does not belong to this gym.');
  if (b.status !== 'ACTIVE') throw new ServiceError(422, 'branch_inactive', 'That branch is not open.');
  return b;
}

const branchName = async (q, orgId, branchId) => (branchId
  ? (await q.q1('SELECT name FROM branches WHERE id = ? AND org_id = ?', [branchId, orgId]))?.name || null
  : null);

export const transferOut = (t) => ({
  id: t.id,
  clientId: t.client_id,
  memberName: t.member_name ?? undefined,
  fromBranch: t.from_branch_id ? { id: t.from_branch_id, name: t.from_name ?? null } : null,
  toBranch: { id: t.to_branch_id, name: t.to_name ?? null },
  status: t.status,
  reason: t.reason || null,
  decisionNote: t.decision_note || null,
  decidedAt: t.decided_at || null,
  createdAt: t.created_at,
});

const TRANSFER_SELECT = `SELECT t.*, u.name AS member_name, fb.name AS from_name, tb.name AS to_name
  FROM branch_transfer_requests t
  JOIN clients c ON c.id = t.client_id
  JOIN users u ON u.id = c.user_id
  LEFT JOIN branches fb ON fb.id = t.from_branch_id
  JOIN branches tb ON tb.id = t.to_branch_id`;

/** Staff who may decide a request for `branchId`: the owner(s), and active
 *  managers holding branches.transfers whose scope covers the branch. */
async function deciders(q, orgId, branchId) {
  const [owners, managers, scopes] = await Promise.all([
    q.q(`SELECT id FROM users WHERE org_id = ? AND role = 'GYM_OWNER' AND active = 1`, [orgId]),
    q.q(`SELECT gm.id, gm.user_id, gm.permissions_json FROM gym_memberships gm JOIN users u ON u.id = gm.user_id
          WHERE gm.org_id = ? AND gm.role = 'MANAGER' AND gm.status = 'ACTIVE' AND u.active = 1`, [orgId]),
    managerScopes(q, orgId),
  ]);
  const ids = owners.map((o) => o.id);
  for (const m of managers) {
    if (parseStoredPermissions(m.permissions_json).includes('branches.transfers') && inScope(scopes.get(m.id) || null, branchId)) ids.push(m.user_id);
  }
  return [...new Set(ids)];
}

/** Close a member's pending request because staff set the home branch directly. */
async function closePendingOnDirectChange(tx, { orgId, clientId, branchId, actor, ts }) {
  const pending = await tx.q1(`SELECT * FROM branch_transfer_requests WHERE org_id = ? AND client_id = ? AND status = 'PENDING'`, [orgId, clientId]);
  if (!pending) return null;
  const status = pending.to_branch_id === branchId ? 'APPROVED' : 'CANCELLED';
  const note = status === 'APPROVED' ? 'Home branch set by staff.' : 'Closed: staff set a different home branch.';
  await tx.run(
    `UPDATE branch_transfer_requests SET status = ?, decision_note = ?, decided_by = ?, decided_at = ?, updated_at = ?
      WHERE id = ? AND status = 'PENDING'`, [status, note, actor?.id || null, ts, ts, pending.id]);
  return { id: pending.id, status };
}

/* ─────────────── staff: set home branches ─────────────── */

/**
 * Set one member's home branch (staff). A scoped manager needs both the
 * member's current home branch (if any) and the new one in their scope.
 */
export async function setHomeBranch(tx, { orgId, clientId, branchId, portal, actor, ip = null }) {
  const member = await loadMember(tx, orgId, clientId);
  const branch = await openBranch(tx, orgId, branchId);
  requireScope(portal, branchId, 'that branch');
  if (member.home_branch_id && member.home_branch_id !== branchId) requireScope(portal, member.home_branch_id, 'this member’s home branch');
  if (member.home_branch_id === branchId) return { changed: false, homeBranch: { id: branch.id, name: branch.name }, notices: [] };
  const ts = now();
  await tx.run('UPDATE clients SET home_branch_id = ? WHERE id = ? AND org_id = ?', [branchId, clientId, orgId]);
  const closed = await closePendingOnDirectChange(tx, { orgId, clientId, branchId, actor, ts });
  await audit(tx, {
    orgId, actor, action: 'member.home_branch', entityType: 'client', entityId: clientId,
    before: { homeBranchId: member.home_branch_id || null }, after: { homeBranchId: branchId, closedRequest: closed }, ip,
  });
  return {
    changed: true,
    homeBranch: { id: branch.id, name: branch.name },
    notices: [{
      userId: member.user_id, type: 'home_branch_changed', title: `Your home branch is now ${branch.name}`,
      data: { link: MEMBER_LINK, branchId: branch.id },
    }],
  };
}

/**
 * Give every listed member WITHOUT a home branch this one (staff). Members
 * who already have a home branch are skipped, never moved: moving a member
 * is setHomeBranch's job. Safe against a concurrent change: the UPDATE only
 * touches rows still without a home branch.
 */
export async function bulkAssignHome(tx, { orgId, clientIds, branchId, portal, actor, ip = null }) {
  const ids = [...new Set(clientIds || [])];
  if (!ids.length) throw new ServiceError(422, 'members_required', 'Choose at least one member.');
  if (ids.length > MAX_BULK) throw new ServiceError(422, 'too_many', `Assign at most ${MAX_BULK} members at a time.`);
  const branch = await openBranch(tx, orgId, branchId);
  requireScope(portal, branchId, 'that branch');
  const rows = await tx.q(
    `SELECT c.id, c.user_id, c.home_branch_id FROM clients c WHERE c.org_id = ? AND c.id IN (${placeholders(ids.length)})`, [orgId, ...ids]);
  if (rows.length !== ids.length) throw new ServiceError(404, 'member_not_found', 'One of those members is not at this gym.');
  const assigned = [];
  const ts = now();
  for (const m of rows) {
    if (m.home_branch_id) continue;
    const r = await tx.run('UPDATE clients SET home_branch_id = ? WHERE id = ? AND org_id = ? AND home_branch_id IS NULL', [branchId, m.id, orgId]);
    if (r.changes) {
      assigned.push(m);
      await closePendingOnDirectChange(tx, { orgId, clientId: m.id, branchId, actor, ts });
    }
  }
  await audit(tx, {
    orgId, actor, action: 'member.home_branch.bulk', entityType: 'branch', entityId: branchId,
    after: { homeBranchId: branchId, assigned: assigned.map((m) => m.id), skipped: ids.length - assigned.length }, ip,
  });
  return {
    assigned: assigned.length,
    skipped: ids.length - assigned.length,
    notices: assigned.map((m) => ({
      userId: m.user_id, type: 'home_branch_changed', title: `Your home branch is now ${branch.name}`, data: { link: MEMBER_LINK, branchId },
    })),
  };
}

/** Active members with no home branch; `homePlan` marks those whose valid
 *  membership needs one before they can use any branch. */
export async function listUnassigned(q, { orgId, today, limit = 200 }) {
  const rows = await q.q(
    `SELECT c.id, u.name, u.email, u.phone FROM clients c JOIN users u ON u.id = c.user_id
      WHERE c.org_id = ? AND c.home_branch_id IS NULL AND u.active = 1 ORDER BY u.name, c.id`, [orgId]);
  const home = await q.q(
    `SELECT DISTINCT client_id FROM subscriptions
      WHERE org_id = ? AND branch_access = 'HOME' AND end_date >= ? AND LOWER(status) IN ('active', 'overdue')`, [orgId, today]);
  const needs = new Set(home.map((h) => h.client_id));
  const members = rows.map((m) => ({ id: m.id, name: m.name, email: m.email, phone: m.phone || null, homePlan: needs.has(m.id) }));
  members.sort((a, b) => Number(b.homePlan) - Number(a.homePlan));
  return { total: members.length, members: members.slice(0, Math.max(1, Math.min(Number(limit) || 200, 1000))) };
}

/**
 * A membership sold at the desk (registering a member, or selling one more
 * membership): the member's home branch, inside the sale's transaction.
 *   * `homeBranchId` given: it becomes the member's home branch, with the
 *     same checks as setHomeBranch (an open branch, inside the seller's
 *     branch scope -- and, to MOVE an existing member, their current one).
 *     Setting a FIRST home branch is part of the sale; moving a member who
 *     already has one is a home-branch change, so it also needs the
 *     branches.transfers permission (the owner holds it).
 *   * The plan's rule is HOME, the member would still have no home branch,
 *     and the gym has an open branch: refused (home_branch_required), so a
 *     desk sale never creates a home-branch membership that permits nothing.
 *     Online sales cannot ask; those members appear in listUnassigned().
 */
export async function prepareSaleHomeBranch(tx, { orgId, clientId, packageId, homeBranchId = null, portal, actor, ip = null }) {
  if (homeBranchId) {
    const member = await tx.q1('SELECT home_branch_id FROM clients WHERE id = ? AND org_id = ?', [clientId, orgId]);
    if (member?.home_branch_id && member.home_branch_id !== homeBranchId && !portal?.permissions?.includes('branches.transfers')) {
      throw new ServiceError(403, 'home_branch_change_forbidden', 'This member already has a home branch. Changing it needs permission to manage home branches.');
    }
    return (await setHomeBranch(tx, { orgId, clientId, branchId: homeBranchId, portal, actor, ip })).notices || [];
  }
  const [plan, member] = await Promise.all([
    tx.q1('SELECT branch_access FROM packages WHERE id = ? AND org_id = ?', [packageId, orgId]),
    tx.q1('SELECT home_branch_id FROM clients WHERE id = ? AND org_id = ?', [clientId, orgId]),
  ]);
  if (plan?.branch_access !== 'HOME' || member?.home_branch_id) return [];
  const open = await tx.q1(`SELECT COUNT(*) AS n FROM branches WHERE org_id = ? AND status = 'ACTIVE'`, [orgId]);
  if (Number(open?.n || 0) > 0) {
    throw new ServiceError(422, 'home_branch_required', 'This plan covers the member\u2019s home branch. Choose their home branch.');
  }
  return [];
}

/** Every member's home branch at this gym: Map(clientId -> branchId). */
export async function homeBranchMap(q, orgId) {
  const rows = await q.q('SELECT id, home_branch_id FROM clients WHERE org_id = ? AND home_branch_id IS NOT NULL', [orgId]);
  return new Map(rows.map((r) => [r.id, r.home_branch_id]));
}

/* ─────────────── member: requests ─────────────── */

/** The member's own pending request, if any. */
export async function pendingRequest(q, { orgId, clientId }) {
  const t = await q.q1(`${TRANSFER_SELECT} WHERE t.org_id = ? AND t.client_id = ? AND t.status = 'PENDING'`, [orgId, clientId]);
  return t ? transferOut(t) : null;
}

/**
 * Ask to change home branch (the member, for themselves -- the route takes
 * clientId from the signed-in member, never from the request).
 */
export async function requestTransfer(tx, { orgId, clientId, userId, toBranchId, reason = null }) {
  const member = await loadMember(tx, orgId, clientId);
  const to = await openBranch(tx, orgId, toBranchId);
  if (member.home_branch_id === toBranchId) throw new ServiceError(422, 'already_home', `${to.name} is already your home branch.`);
  if (await pendingRequest(tx, { orgId, clientId })) {
    throw new ServiceError(409, 'transfer_pending', 'You already have a request waiting. Withdraw it first to ask for a different branch.');
  }
  const reqId = id('btr');
  const ts = now();
  try {
    await tx.run(
      `INSERT INTO branch_transfer_requests (id, org_id, client_id, from_branch_id, to_branch_id, status, reason, requested_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?)`,
      [reqId, orgId, clientId, member.home_branch_id || null, toBranchId, clean(reason, 300), userId, ts, ts]);
  } catch (e) {
    // A second tap or device got there first (the partial unique index).
    if (isUniqueViolation(e)) throw new ServiceError(409, 'transfer_pending', 'You already have a request waiting.');
    throw e;
  }
  await audit(tx, {
    orgId, actor: { id: userId, role: 'CLIENT' }, action: 'member.home_branch.requested', entityType: 'branch_transfer', entityId: reqId,
    after: { clientId, fromBranchId: member.home_branch_id || null, toBranchId },
  });
  const staff = await deciders(tx, orgId, toBranchId);
  const request = transferOut(await tx.q1(`${TRANSFER_SELECT} WHERE t.id = ?`, [reqId]));
  return {
    request,
    notices: staff.map((u) => ({
      userId: u, type: 'home_branch_request', title: `${member.name} asked to move to ${to.name}`,
      body: request.fromBranch ? `From ${request.fromBranch.name}.` : 'They have no home branch yet.',
      data: { link: STAFF_LINK, requestId: reqId, branchId: toBranchId },
    })),
  };
}

/** Withdraw the member's own pending request. */
export async function cancelTransfer(tx, { orgId, clientId, requestId, userId }) {
  const ts = now();
  const r = await tx.run(
    `UPDATE branch_transfer_requests SET status = 'CANCELLED', decided_by = ?, decided_at = ?, updated_at = ?
      WHERE id = ? AND org_id = ? AND client_id = ? AND status = 'PENDING'`, [userId, ts, ts, requestId, orgId, clientId]);
  if (!r.changes) {
    const t = await tx.q1('SELECT status FROM branch_transfer_requests WHERE id = ? AND org_id = ? AND client_id = ?', [requestId, orgId, clientId]);
    if (!t) throw new ServiceError(404, 'transfer_not_found', 'Request not found.');
    throw new ServiceError(409, 'transfer_decided', 'This request has already been decided.');
  }
  await audit(tx, {
    orgId, actor: { id: userId, role: 'CLIENT' }, action: 'member.home_branch.request_cancelled', entityType: 'branch_transfer', entityId: requestId,
  });
  return transferOut(await tx.q1(`${TRANSFER_SELECT} WHERE t.id = ?`, [requestId]));
}

/* ─────────────── staff: decide requests ─────────────── */

/** Requests staff can see: every one for an unscoped user, else those to
 *  their branches. Newest first; PENDING by default. */
export async function listTransfers(q, { orgId, status = 'PENDING', scope = null, limit = 200 }) {
  const params = [orgId];
  let where = 't.org_id = ?';
  if (status && status !== 'ALL') { where += ' AND t.status = ?'; params.push(status); }
  if (scope != null) {
    if (!scope.length) return [];
    where += ` AND t.to_branch_id IN (${placeholders(scope.length)})`;
    params.push(...scope);
  }
  const rows = await q.q(`${TRANSFER_SELECT} WHERE ${where} ORDER BY t.created_at DESC, t.id LIMIT ${Math.max(1, Math.min(Number(limit) || 200, 500))}`, params);
  return rows.map(transferOut);
}

/**
 * Approve or reject a request (staff whose scope covers the requested
 * branch). Approving moves the member's home branch there.
 */
export async function decideTransfer(tx, { orgId, requestId, decision, note = null, portal, actor, ip = null }) {
  if (!['APPROVE', 'REJECT'].includes(decision)) throw new ServiceError(422, 'invalid_decision', 'Approve or reject.');
  const t = await tx.q1(`${TRANSFER_SELECT} WHERE t.id = ? AND t.org_id = ?`, [requestId, orgId]);
  if (!t) throw new ServiceError(404, 'transfer_not_found', 'Request not found.');
  requireScope(portal, t.to_branch_id, 'the branch this member asked for');
  if (t.status !== 'PENDING') throw new ServiceError(409, 'transfer_decided', 'This request has already been decided.');
  if (decision === 'APPROVE') {
    const to = await tx.q1('SELECT status FROM branches WHERE id = ? AND org_id = ?', [t.to_branch_id, orgId]);
    if (to?.status !== 'ACTIVE') throw new ServiceError(409, 'branch_inactive', 'That branch is closed now. Reject the request instead.');
  }
  const status = decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
  const ts = now();
  const r = await tx.run(
    `UPDATE branch_transfer_requests SET status = ?, decision_note = ?, decided_by = ?, decided_at = ?, updated_at = ?
      WHERE id = ? AND org_id = ? AND status = 'PENDING'`, [status, clean(note, 300), actor?.id || null, ts, ts, requestId, orgId]);
  if (!r.changes) throw new ServiceError(409, 'transfer_decided', 'This request has already been decided.');
  const member = await loadMember(tx, orgId, t.client_id);
  if (status === 'APPROVED') {
    await tx.run('UPDATE clients SET home_branch_id = ? WHERE id = ? AND org_id = ?', [t.to_branch_id, t.client_id, orgId]);
  }
  await audit(tx, {
    orgId, actor, action: status === 'APPROVED' ? 'member.home_branch.transfer_approved' : 'member.home_branch.transfer_rejected',
    entityType: 'branch_transfer', entityId: requestId,
    before: { homeBranchId: member.home_branch_id || null, status: 'PENDING' },
    after: { homeBranchId: status === 'APPROVED' ? t.to_branch_id : (member.home_branch_id || null), status, note: clean(note, 300) },
    ip,
  });
  const updated = transferOut(await tx.q1(`${TRANSFER_SELECT} WHERE t.id = ?`, [requestId]));
  return {
    request: updated,
    notices: [{
      userId: member.user_id,
      type: status === 'APPROVED' ? 'home_branch_changed' : 'home_branch_request_rejected',
      title: status === 'APPROVED' ? `Your home branch is now ${t.to_name}` : `Your request to move to ${t.to_name} was not approved`,
      body: clean(note, 300),
      data: { link: MEMBER_LINK, requestId, branchId: t.to_branch_id },
    }],
  };
}

/* ─────────────── views ─────────────── */

/**
 * What a member sees: their home branch, the branches they may use today
 * (the eligibility service's answer, so it always matches booking), the
 * gym's open branches (to ask for one), their pending request and recent
 * history.
 */
export async function memberBranchView(q, { orgId, clientId, day }) {
  const ctx = await eligibilityContext(q, { orgId, clientId, documents: false });
  if (!ctx.member) throw new ServiceError(404, 'member_not_found', 'Member not found.');
  const [permitted, branches, pending, history] = await Promise.all([
    permittedBranchesOn(ctx, { day }),
    q.q(`SELECT id, name, address FROM branches WHERE org_id = ? AND status = 'ACTIVE' ORDER BY name, id`, [orgId]),
    pendingRequest(q, { orgId, clientId }),
    q.q(`${TRANSFER_SELECT} WHERE t.org_id = ? AND t.client_id = ? AND t.status <> 'PENDING' ORDER BY t.updated_at DESC LIMIT 5`, [orgId, clientId]),
  ]);
  const homeId = ctx.member.home_branch_id || null;
  return {
    hasBranches: branches.length > 0,
    homeBranch: homeId ? { id: homeId, name: await branchName(q, orgId, homeId) } : null,
    permitted,
    branches: branches.map((b) => ({ id: b.id, name: b.name, address: b.address || null })),
    pendingRequest: pending,
    recentRequests: history.map(transferOut),
  };
}
