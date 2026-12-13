// ============================================================
// MEMBER ELIGIBILITY -- "may this member use the gym on this day?", asked by
// class booking now and by QR self check-in (Feature 3) later, so both give
// the same answer for the same member (docs/GYM_OPERATIONS.md §5.4, D4).
//
// It REUSES the door's membership rule (services/access/membershipSync.js),
// it does not replace it: a membership covers a day when
//   * subscriptions.status is 'active' or 'overdue' (an overdue PAYMENT is a
//     desk matter, not a reason to refuse a member mid-contract), and
//   * lifecycle_status is not one of the states that end access, and
//   * start_date <= day and end_date >= day - access_grace_days (the gym's
//     own grace setting, default 3, the same column the door reads).
// One deliberate difference, approved as D4: a membership waiting for its
// first payment (lifecycle PENDING_PAYMENT) does NOT cover booking or QR
// check-in. The door's own rule is unchanged.
//
// BRANCHES (Feature 3, multi-location memberships). Asked about a branch,
// the answer also depends on WHERE the member's memberships let them train:
// every membership valid on the day is considered, and the member may use a
// branch when at least one of them permits it (services/branches/
// branchAccess.js interprets each membership's saved rule). A membership
// sold before branches existed keeps every branch. Asked about no branch (a
// gym without branches, a class with no branch), nothing about branches is
// checked -- exactly as before. Booking and QR check-in both ask here; no
// route checks branches itself.
//
// Read-only. Returns every reason that applies (not just the first), each
// with a stable code and a plain sentence, so a member sees all of what
// stands in their way and staff see why a booking was refused.
// ============================================================
import { shiftDayKey } from '../../utils/time.js';
import { pendingGates } from '../documents/signatures.js';
import { combinePermitted, loadBranchAccess } from '../branches/branchAccess.js';

/** Lifecycle states that end access regardless of dates (same set the door uses). */
const BLOCKING = {
  PAUSED: 'MEMBERSHIP_PAUSED',
  SUSPENDED: 'MEMBERSHIP_SUSPENDED',
  EXPIRED: 'MEMBERSHIP_EXPIRED',
  CANCELLED: 'MEMBERSHIP_CANCELLED',
  REFUND_PENDING: 'MEMBERSHIP_CANCELLED',
  REFUNDED: 'MEMBERSHIP_CANCELLED',
  TRANSFERRED: 'MEMBERSHIP_CANCELLED',
  PENDING_PAYMENT: 'PAYMENT_PENDING',
};

/** When more than one membership explains the refusal, the most actionable wins. */
const PRIORITY = ['PAYMENT_PENDING', 'MEMBERSHIP_PAUSED', 'MEMBERSHIP_SUSPENDED', 'MEMBERSHIP_CANCELLED', 'MEMBERSHIP_EXPIRED'];

export const ELIGIBILITY_CODES = [
  'NOT_A_MEMBER', 'USER_INACTIVE', 'NO_MEMBERSHIP', 'MEMBERSHIP_NOT_STARTED', 'MEMBERSHIP_EXPIRED',
  'MEMBERSHIP_PAUSED', 'MEMBERSHIP_SUSPENDED', 'MEMBERSHIP_CANCELLED', 'PAYMENT_PENDING',
  'BRANCH_INACTIVE', 'BRANCH_NOT_INCLUDED', 'HOME_BRANCH_NOT_SET', 'DOCUMENTS_PENDING',
];

const listNames = (names) => (names.length <= 1 ? names.join('')
  : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

function message(code, extra = {}) {
  switch (code) {
    case 'NOT_A_MEMBER': return 'Not a member of this gym.';
    case 'USER_INACTIVE': return 'This member account is deactivated.';
    case 'NO_MEMBERSHIP': return 'There is no membership on file.';
    case 'MEMBERSHIP_NOT_STARTED': return `The membership starts on ${extra.startDate}.`;
    case 'MEMBERSHIP_EXPIRED': return extra.endDate ? `The membership ended on ${extra.endDate}.` : 'The membership has ended.';
    case 'MEMBERSHIP_PAUSED': return 'The membership is paused.';
    case 'MEMBERSHIP_SUSPENDED': return 'The membership is suspended.';
    case 'MEMBERSHIP_CANCELLED': return 'The membership was cancelled.';
    case 'PAYMENT_PENDING': return 'The membership is waiting for its first payment.';
    case 'BRANCH_INACTIVE': return 'This branch is not open.';
    case 'BRANCH_NOT_INCLUDED': {
      const names = (extra.permittedBranches || []).map((b) => b.name);
      return `The membership does not include ${extra.branch?.name || 'this branch'}.${names.length ? ` It covers ${listNames(names)}.` : ''}`;
    }
    case 'HOME_BRANCH_NOT_SET': return 'The membership is for a home branch, and no home branch is set yet. Ask the gym to set one.';
    case 'DOCUMENTS_PENDING': return `Sign ${extra.documents.map((d) => `"${d.title}"`).join(', ')} first.`;
    default: return 'Not allowed.';
  }
}

const reason = (code, extra = {}) => ({ code, message: message(code, extra), ...extra });
const day10 = (v) => (v ? String(v).slice(0, 10) : '');

/** Does this one membership cover `day` (cutoff = day minus the grace period)? */
function covers(s, cutoff, day) {
  const start = day10(s.start_date);
  const end = day10(s.end_date);
  const lifecycle = s.lifecycle_status ? String(s.lifecycle_status).toUpperCase() : null;
  const coarse = String(s.status || '').toLowerCase();
  const datesCover = (!start || start <= day) && (!end || end >= cutoff);
  return datesCover && !(lifecycle && BLOCKING[lifecycle]) && (coarse === 'active' || coarse === 'overdue');
}

/** Every membership that covers `day`. Pure. Their branch rules are combined:
 *  a member may use a branch when any one of them permits it. */
export function coveringMemberships(subs, { day, graceDays = 3 }) {
  const cutoff = shiftDayKey(day, -Math.max(0, Number(graceDays) || 0));
  return subs.filter((s) => covers(s, cutoff, day));
}

/**
 * Does one of these memberships cover `day`? Pure: rows in, verdict out.
 * Returns { covering, code, extra }: covering is the row that covers the
 * day (or null); code explains why none does.
 */
export function membershipCoverage(subs, { day, graceDays = 3 }) {
  const cutoff = shiftDayKey(day, -Math.max(0, Number(graceDays) || 0));
  const found = [];
  let covering = null;
  for (const s of subs) {
    const start = day10(s.start_date);
    const end = day10(s.end_date);
    const lifecycle = s.lifecycle_status ? String(s.lifecycle_status).toUpperCase() : null;
    const coarse = String(s.status || '').toLowerCase();
    const datesCover = (!start || start <= day) && (!end || end >= cutoff);
    const blocked = lifecycle && BLOCKING[lifecycle];
    if (covers(s, cutoff, day)) {
      if (!covering || end > day10(covering.end_date)) covering = s;
      continue;
    }
    if (datesCover) {
      // The dates fit; the membership's own state is what refuses.
      if (blocked) found.push({ code: blocked, sub: s });
      else if (coarse === 'cancelled') found.push({ code: 'MEMBERSHIP_CANCELLED', sub: s });
      else if (coarse === 'expired') found.push({ code: 'MEMBERSHIP_EXPIRED', sub: s });
    } else if (start && start > day && !blocked && coarse !== 'cancelled') {
      found.push({ code: 'MEMBERSHIP_NOT_STARTED', sub: s });
    } else if (end && end < cutoff) {
      found.push({ code: 'MEMBERSHIP_EXPIRED', sub: s });
    }
  }
  if (covering) return { covering, code: null, extra: {} };
  if (!subs.length) return { covering: null, code: 'NO_MEMBERSHIP', extra: {} };
  for (const code of PRIORITY) {
    const hit = found.filter((f) => f.code === code);
    if (hit.length) {
      const latest = hit.sort((a, b) => day10(b.sub.end_date).localeCompare(day10(a.sub.end_date)))[0].sub;
      return { covering: null, code, extra: code === 'MEMBERSHIP_EXPIRED' ? { endDate: day10(latest.end_date) || null } : {} };
    }
  }
  const upcoming = found.filter((f) => f.code === 'MEMBERSHIP_NOT_STARTED')
    .sort((a, b) => day10(a.sub.start_date).localeCompare(day10(b.sub.start_date)))[0];
  if (upcoming) return { covering: null, code: 'MEMBERSHIP_NOT_STARTED', extra: { startDate: day10(upcoming.sub.start_date) } };
  // Only cancelled/blocked rows that do not reach this day.
  const last = [...subs].sort((a, b) => day10(b.end_date).localeCompare(day10(a.end_date)))[0];
  return { covering: null, code: 'MEMBERSHIP_EXPIRED', extra: { endDate: day10(last.end_date) || null } };
}

/** The gym's grace period, read the way the door reads it. */
export async function graceDaysFor(q, orgId) {
  const s = await q.q1('SELECT * FROM gym_settings WHERE org_id = ?', [orgId]);
  const n = Number(s?.access_grace_days);
  return Number.isFinite(n) && n >= 0 ? n : 3;
}

/**
 * Everything eligibility needs about ONE member, loaded once: the member,
 * their memberships and the gym's grace period (and, the first time a
 * branch is asked about, the gym's branches and the members' branch rules).
 * A screen that asks about many sessions (a week of classes) loads this
 * once and evaluates each date with evaluateEligibility(), instead of
 * re-reading per session. `orgId` must come from the verified token.
 */
export async function eligibilityContext(q, { orgId, clientId, purpose = 'BOOKING', documents = true, graceDays = null }) {
  // c.* rather than named columns: home_branch_id is a migration column, and
  // a database not yet migrated must still answer (no home branch).
  const member = await q.q1(
    `SELECT c.*, u.name, u.email, u.active FROM clients c JOIN users u ON u.id = c.user_id
      WHERE c.id = ? AND c.org_id = ?`, [clientId, orgId]);
  const [subs, grace] = member
    ? await Promise.all([
      q.q('SELECT * FROM subscriptions WHERE org_id = ? AND client_id = ?', [orgId, clientId]),
      graceDays == null ? graceDaysFor(q, orgId) : Promise.resolve(graceDays),
    ])
    : [[], 0];
  return { q, orgId, clientId, purpose, documents, member, subs, grace, branchAccess: null, docs: new Map() };
}

/** The gym's branches and this member's branch rules, loaded once per context. */
function branchData(ctx) {
  if (!ctx.branchAccess) {
    ctx.branchAccess = loadBranchAccess(ctx.q, { orgId: ctx.orgId, homeBranchId: ctx.member?.home_branch_id || null, subs: ctx.subs })
      .then((a) => ({ ...a, byId: new Map(a.branches.map((b) => [b.id, b])) }));
  }
  return ctx.branchAccess;
}

/**
 * Which branches may the context's member use on `day`? The union of what
 * every membership valid that day permits; nothing when none is valid.
 * Returns { valid, all, branches: [{ id, name }], homeMissing }.
 */
export async function permittedBranchesOn(ctx, { day }) {
  const access = await branchData(ctx);
  const cov = membershipCoverage(ctx.subs, { day, graceDays: ctx.grace });
  if (!ctx.member || !cov.covering) return { valid: false, all: false, branches: [], homeMissing: false };
  const p = combinePermitted(coveringMemberships(ctx.subs, { day, graceDays: ctx.grace }), access);
  return {
    valid: true,
    all: p.all,
    branches: p.ids.map((id) => ({ id, name: access.byId.get(id).name })),
    homeMissing: p.homeMissing,
  };
}

/**
 * May the context's member book (or check in) on `day` (YYYY-MM-DD in the
 * gym's / branch's calendar), at `branchId` (or anywhere when null)?
 * Returns { ok, reasons, member, membership }.
 */
export async function evaluateEligibility(ctx, { day, branchId = null }) {
  const { q, orgId, clientId, member } = ctx;
  if (!member) return { ok: false, reasons: [reason('NOT_A_MEMBER')], member: null, membership: null };
  const reasons = [];
  if (!Number(member.active)) reasons.push(reason('USER_INACTIVE'));

  const cov = membershipCoverage(ctx.subs, { day, graceDays: ctx.grace });
  let branchRefusal = null;
  if (branchId) {
    const access = await branchData(ctx);
    const b = access.byId.get(branchId);
    if (!b || b.status !== 'ACTIVE') {
      reasons.push(reason('BRANCH_INACTIVE'));
    } else if (cov.covering) {
      // Only a valid membership has branches to compare; without one, the
      // membership reason below already says why.
      const p = combinePermitted(coveringMemberships(ctx.subs, { day, graceDays: ctx.grace }), access);
      if (!p.all && !p.ids.includes(branchId)) {
        const branch = { id: b.id, name: b.name };
        branchRefusal = !p.ids.length && p.homeMissing
          ? reason('HOME_BRANCH_NOT_SET', { branch })
          : reason('BRANCH_NOT_INCLUDED', { branch, permittedBranches: p.ids.map((id) => ({ id, name: access.byId.get(id).name })) });
      }
    }
  }

  if (cov.code) reasons.push(reason(cov.code, cov.extra));
  if (branchRefusal) reasons.push(branchRefusal);

  if (ctx.documents && ctx.purpose) {
    const key = branchId || '';
    if (!ctx.docs.has(key)) ctx.docs.set(key, await pendingGates(q, { orgId, clientId, branchId, purpose: ctx.purpose }));
    const pending = ctx.docs.get(key);
    if (pending.length) reasons.push(reason('DOCUMENTS_PENDING', { documents: pending }));
  }

  const m = cov.covering;
  return {
    ok: reasons.length === 0,
    reasons,
    member: { id: member.id, userId: member.user_id, name: member.name, email: member.email },
    membership: m ? { id: m.id, planName: m.plan_name, startDate: day10(m.start_date), endDate: day10(m.end_date) } : null,
  };
}

/**
 * One question, one answer: may this member book (purpose 'BOOKING') or
 * check in ('CHECKIN') on `day` at `branchId`? Pass documents: false to
 * skip the signed-documents gate.
 */
export async function checkEligibility(q, { orgId, clientId, branchId = null, day, purpose = 'BOOKING', documents = true, graceDays = null }) {
  const ctx = await eligibilityContext(q, { orgId, clientId, purpose, documents, graceDays });
  return evaluateEligibility(ctx, { day, branchId });
}
