// ============================================================
// MANAGER PORTAL PERMISSIONS.
//
// What one person may do at one gym through the Manager Portal. Resolved
// on EVERY request from the database (never from the token, never from the
// request), so an owner revoking a permission -- or the whole account --
// takes effect on the manager's very next click.
//
//   GYM_OWNER  every permission, always.
//   MANAGER    the permissions stored on their gym_memberships row
//              (permissions_json), or DEFAULT_MANAGER_PERMISSIONS when the
//              owner never customised them. Only keys in GRANTABLE are
//              honoured: a stored key outside it is ignored, so a manager
//              can never hold, or be given, staff.manage.
//
// Deliberately separate from permissions.js's role matrix: that one answers
// "what can this ROLE do" for the owner workspace and access control; this
// answers "what has THIS gym allowed THIS manager to do", which is per
// person and owner-controlled.
//
// BRANCH SCOPE (multi-location, docs/GYM_OPERATIONS.md §5.5, D2). A manager
// may also be limited to some branches (manager_branch_scopes): branchScope
// is then their branch ids, otherwise null = every branch (the owner, and
// every manager the owner has not limited). It limits only branch-owned
// work; services/branches/branches.js#requireScope enforces it.
// ============================================================
import { managerScope, multiLocationReady } from '../branches/branches.js';

export const PERMISSION_CATALOGUE = [
  { key: 'dashboard.view', label: 'View the dashboard', group: 'General' },
  { key: 'members.view', label: 'View members', group: 'Members' },
  { key: 'members.create', label: 'Register new members', group: 'Members' },
  { key: 'members.edit', label: 'Edit member details', group: 'Members' },
  { key: 'members.deactivate', label: 'Deactivate and reactivate members', group: 'Members' },
  { key: 'memberships.manage', label: 'Renew, change, extend, freeze and cancel memberships', group: 'Memberships' },
  { key: 'plans.manage', label: 'Create and edit membership plans', group: 'Memberships' },
  { key: 'payments.record', label: 'Record payments', group: 'Payments' },
  { key: 'payments.adjust', label: 'Refunds and corrections', group: 'Payments' },
  { key: 'receipts.generate', label: 'Download receipts', group: 'Payments' },
  { key: 'reports.financial', label: 'See collections, dues and financial reports', group: 'Reports' },
  { key: 'attendance.view', label: 'See check-ins', group: 'General' },
  { key: 'checkin.record', label: 'Check members in at the desk', group: 'General' },
  // QR check-in (routes/checkins.js): admit a member the check finds not
  // eligible, with a reason. Off by default (D7).
  { key: 'checkin.override', label: 'Admit a member at the desk even when their QR check fails (with a reason)', group: 'General' },
  { key: 'leads.manage', label: 'Manage enquiries and follow-ups', group: 'Members' },
  // Gym documents (waivers, contracts, policies -- routes/documents.js).
  { key: 'documents.view', label: 'See who has signed documents and download signed records', group: 'Documents' },
  { key: 'documents.manage', label: 'Create, publish, assign and revoke documents', group: 'Documents' },
  // Class booking (routes/classes.js).
  { key: 'bookings.manage', label: 'Book and cancel members into classes and mark class attendance', group: 'Classes' },
  { key: 'classes.manage', label: 'Create and edit class types, timetables and sessions; cancel sessions', group: 'Classes' },
  // Multi-location (routes/branches.js). Limited to the manager's own
  // branches when the owner gives them a branch scope.
  { key: 'branches.manage', label: 'Edit the details of their branches', group: 'Branches' },
  { key: 'branches.transfers', label: 'Set members\u2019 home branches and approve or reject home-branch change requests', group: 'Branches' },
  // Health declarations (services/manager/healthDeclaration.js). Health
  // information is special-category data: off for managers by default, and
  // NOT implied by members.view / members.edit. Without health.view staff
  // see only whether a member's form is current, due or not submitted.
  { key: 'health.view', label: 'See members\u2019 health declarations: answers, health flags and history', group: 'Health' },
  { key: 'health.record', label: 'Take a member\u2019s health declaration at the desk (the member answers and signs themselves)', group: 'Health' },
  // Owner-only. Listed so the UI can explain it; never grantable.
  { key: 'staff.manage', label: 'Invite and manage managers', group: 'Staff', ownerOnly: true },
];

export const ALL_PERMISSIONS = PERMISSION_CATALOGUE.map((p) => p.key);
export const GRANTABLE = new Set(PERMISSION_CATALOGUE.filter((p) => !p.ownerOnly).map((p) => p.key));

/** What a new manager can do until the owner says otherwise: run the front
 *  desk. Not money corrections, not plan prices, not the gym's financials,
 *  not removing members. Seeing who has signed the gym's documents is part
 *  of the front desk; writing or revoking them is not (least privilege --
 *  docs/GYM_OPERATIONS.md D7). Booking members into classes is front desk
 *  too; changing the timetable or cancelling a class is not. */
export const DEFAULT_MANAGER_PERMISSIONS = Object.freeze([
  'dashboard.view', 'members.view', 'members.create', 'members.edit',
  'memberships.manage', 'payments.record', 'receipts.generate', 'attendance.view',
  'checkin.record', 'leads.manage', 'documents.view', 'bookings.manage',
  // Deliberately NOT here: health.view, health.record (owner grants them).
]);

/** Parse a stored permissions_json, keeping only grantable keys. */
export function parseStoredPermissions(json) {
  if (json == null || json === '') return [...DEFAULT_MANAGER_PERMISSIONS];
  let arr;
  try { arr = JSON.parse(json); } catch { return [...DEFAULT_MANAGER_PERMISSIONS]; }
  if (!Array.isArray(arr)) return [...DEFAULT_MANAGER_PERMISSIONS];
  return [...new Set(arr.filter((k) => typeof k === 'string' && GRANTABLE.has(k)))];
}

/** Clean a permission list an owner submitted: grantable keys only. */
export function sanitizePermissions(list) {
  return [...new Set((list || []).filter((k) => GRANTABLE.has(k)))];
}

/**
 * Who is this request, at this gym, for the Manager Portal?
 * Returns { role, permissions, membership, branchScope } or null when the
 * person has no portal access at all (wrong role, no active manager membership).
 * `orgId` is the org from the VERIFIED token -- never from the request.
 */
export async function resolvePortalAccess(db, { userId, role, orgId }) {
  if (!userId || !orgId) return null;
  if (role === 'GYM_OWNER') {
    // The token says owner; the database must agree it is this gym's owner.
    const u = await db.q1(`SELECT id FROM users WHERE id = ? AND org_id = ? AND role = 'GYM_OWNER' AND active = 1`, [userId, orgId]);
    if (!u) return null;
    return { role: 'GYM_OWNER', permissions: [...ALL_PERMISSIONS], membership: null, branchScope: null };
  }
  if (role === 'MANAGER') {
    const m = await db.q1(
      `SELECT * FROM gym_memberships WHERE user_id = ? AND org_id = ? AND role = 'MANAGER' AND status = 'ACTIVE'`,
      [userId, orgId]);
    if (!m) return null;
    // No multi-location migration yet = no scopes can exist = every branch.
    const branchScope = (await multiLocationReady(db)) ? await managerScope(db, { orgId, membershipId: m.id }) : null;
    return { role: 'MANAGER', permissions: parseStoredPermissions(m.permissions_json), membership: m, branchScope };
  }
  return null;
}
