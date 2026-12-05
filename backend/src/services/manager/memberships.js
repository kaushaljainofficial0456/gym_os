// ============================================================
// MEMBERSHIP & PAYMENT RULES for the Manager Portal -- pure functions, no
// database access, so the rules are tested directly and every route
// applies the same ones.
//
// MONEY IS COMPUTED IN PAISE. Amounts are stored as rupees (REAL), like
// every other money column in this schema, but every comparison and every
// sum here goes through integer paise first: 0.1 + 0.2 !== 0.3 is not a
// rounding error a gym's dues list can be allowed to show.
//
// PAYMENT STATUS AND MEMBERSHIP STATUS ARE DIFFERENT THINGS.
//   payment state   PAID | PARTIAL | UNPAID     -- money received vs owed
//   membership      ACTIVE | UPCOMING | EXPIRED | PENDING_PAYMENT |
//                   PAUSED | SUSPENDED | CANCELLED | ...
// A member can be ACTIVE with dues outstanding (the gym gives credit), or
// PENDING_PAYMENT because the gym's activation rule requires payment first.
// Neither is inferred from the other.
// ============================================================
import { effectiveMembershipStatus } from '../enterprise/membershipLifecycle.js';
import { shiftDayKey } from '../../utils/time.js';

export const toPaise = (rupees) => Math.round(Number(rupees || 0) * 100);
export const toRupees = (paise) => Math.round(Number(paise || 0)) / 100;

export const DURATION_UNITS = ['day', 'week', 'month', 'year'];
export const PAYMENT_METHODS = ['cash', 'upi', 'bank_transfer', 'card', 'other'];
export const PAYMENT_STATES = ['PAID', 'PARTIAL', 'UNPAID'];
export const ACTIVATION_POLICIES = ['ON_CREATE', 'ON_ANY_PAYMENT', 'ON_FULL_PAYMENT'];
export const EXPIRING_SOON_DAYS = 7;

const DAY = /^\d{4}-\d{2}-\d{2}$/;
export const isDayKey = (s) => typeof s === 'string' && DAY.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));

/** Add whole calendar months to a YYYY-MM-DD, clamping to the month's end
 *  (Jan 31 + 1 month = Feb 28/29, never Mar 3). */
function addMonths(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  const total = (y * 12 + (m - 1)) + n;
  const ny = Math.floor(total / 12);
  const nm = total % 12; // 0-based
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  const nd = Math.min(d, last);
  return `${String(ny).padStart(4, '0')}-${String(nm + 1).padStart(2, '0')}-${String(nd).padStart(2, '0')}`;
}

/**
 * The LAST day a membership covers, inclusive. A 1-month plan starting
 * 2026-01-15 runs to 2026-02-14: the member gets the whole of the 15th to
 * the 14th, and on 2026-02-15 it has lapsed -- which is exactly how
 * effectiveMembershipStatus reads end_date (expired once end_date < today).
 */
export function membershipEndDate(startKey, count, unit) {
  if (!isDayKey(startKey)) throw new Error('invalid start date');
  const n = Number(count);
  if (!Number.isInteger(n) || n < 1) throw new Error('invalid duration');
  let after;
  if (unit === 'day') after = shiftDayKey(startKey, n);
  else if (unit === 'week') after = shiftDayKey(startKey, n * 7);
  else if (unit === 'month') after = addMonths(startKey, n);
  else if (unit === 'year') after = addMonths(startKey, n * 12);
  else throw new Error('invalid duration unit');
  return shiftDayKey(after, -1);
}

/** Nearest day count for a duration -- kept in packages.period_days so the
 *  owner workspace and QR enrolment, which read period_days, keep working. */
export function approxDays(count, unit) {
  const n = Number(count) || 0;
  return Math.max(1, Math.round(n * ({ day: 1, week: 7, month: 30.4375, year: 365.25 }[unit] || 1)));
}

/** A plan's duration, from the new columns when set, otherwise its legacy
 *  period_days (every plan created before the Manager Portal). */
export function planDuration(pkg) {
  if (pkg?.duration_count && DURATION_UNITS.includes(pkg.duration_unit)) {
    return { count: Number(pkg.duration_count), unit: pkg.duration_unit };
  }
  return { count: Math.max(1, Number(pkg?.period_days) || 30), unit: 'day' };
}

export function durationLabel({ count, unit }) {
  if (unit === 'month' && count === 1) return 'Monthly';
  if (unit === 'month' && count === 3) return 'Quarterly';
  if (unit === 'month' && count === 6) return 'Half-yearly';
  if ((unit === 'year' && count === 1) || (unit === 'month' && count === 12)) return 'Annual';
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

/**
 * Validate what the desk says was paid against what the server computed is
 * owed. NOTHING the client computed is trusted: the plan price comes from
 * the database, the discount is bounded by it, and the status the manager
 * picked must agree with the amount they entered.
 *
 * Returns { ok: true, payablePaise, receivedPaise, state } or
 * { ok: false, error }.
 */
export function settleRegistration({ listPricePaise, discountPaise = 0, status, amountPaise = 0 }) {
  if (!Number.isInteger(listPricePaise) || listPricePaise < 0) return { ok: false, error: 'The plan has no valid price.' };
  if (!Number.isInteger(discountPaise) || discountPaise < 0) return { ok: false, error: 'Discount cannot be negative.' };
  if (discountPaise > listPricePaise) return { ok: false, error: 'Discount cannot be more than the plan price.' };
  const payable = listPricePaise - discountPaise;
  if (!PAYMENT_STATES.includes(status)) return { ok: false, error: 'Choose whether the member paid in full, partly, or not yet.' };
  if (!Number.isInteger(amountPaise) || amountPaise < 0) return { ok: false, error: 'Amount received cannot be negative.' };
  if (status === 'UNPAID') {
    if (amountPaise !== 0) return { ok: false, error: 'An unpaid membership cannot have an amount received. Choose "Partially paid" instead.' };
    return { ok: true, payablePaise: payable, receivedPaise: 0, state: payable === 0 ? 'PAID' : 'UNPAID' };
  }
  if (status === 'PAID') {
    if (amountPaise !== payable) {
      return { ok: false, error: `Paid in full means the full ₹${toRupees(payable).toLocaleString('en-IN')} was received. Enter that amount, or choose "Partially paid".` };
    }
    return { ok: true, payablePaise: payable, receivedPaise: amountPaise, state: 'PAID' };
  }
  // PARTIAL
  if (amountPaise <= 0) return { ok: false, error: 'Enter the amount received, or choose "Unpaid".' };
  if (amountPaise >= payable) return { ok: false, error: 'That covers the whole amount -- choose "Paid in full".' };
  return { ok: true, payablePaise: payable, receivedPaise: amountPaise, state: 'PARTIAL' };
}

/** Validate an additional payment against what is still outstanding.
 *  Overpaying is refused: money the gym does not owe back is a liability
 *  the front desk should not be able to create by a typo. */
export function validateAdditionalPayment({ outstandingPaise, amountPaise }) {
  if (!Number.isInteger(amountPaise) || amountPaise <= 0) return { ok: false, error: 'Enter an amount greater than zero.' };
  if (outstandingPaise <= 0) return { ok: false, error: 'Nothing is outstanding on this membership.' };
  if (amountPaise > outstandingPaise) {
    return { ok: false, error: `Only ₹${toRupees(outstandingPaise).toLocaleString('en-IN')} is outstanding. Enter that or less.` };
  }
  return { ok: true };
}

export function paymentStateFor(payablePaise, paidPaise) {
  if (paidPaise >= payablePaise) return 'PAID';
  if (paidPaise > 0) return 'PARTIAL';
  return 'UNPAID';
}

/** The legacy coarse payment_status every existing screen reads. */
export const legacyPaymentStatus = (state) => (state === 'PAID' ? 'paid' : 'pending');

/** Does the gym's activation rule let this membership be active yet? */
export function activationSatisfied(policy, state) {
  if (policy === 'ON_FULL_PAYMENT') return state === 'PAID';
  if (policy === 'ON_ANY_PAYMENT') return state !== 'UNPAID';
  return true; // ON_CREATE (default): the gym gives credit
}

/**
 * Everything the portal shows about one membership, derived from the row
 * plus the money recorded against it. `paidPaise` is SUM(payments) +
 * SUM(adjustments) for this membership.
 */
export function membershipView(sub, paidPaise, { tz, today }) {
  const payable = toPaise(sub.amount);
  const paid = Math.max(0, paidPaise);
  const outstanding = Math.max(0, payable - paid);
  const state = paymentStateFor(payable, paid);
  let status = effectiveMembershipStatus(sub, { tz, today });
  const start = String(sub.start_date || '').slice(0, 10);
  const end = String(sub.end_date || '').slice(0, 10);
  if (status === 'ACTIVE' && start && start > today) status = 'UPCOMING';
  const daysLeft = end ? Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000) : null;
  const expiringSoon = status === 'ACTIVE' && daysLeft != null && daysLeft >= 0 && daysLeft <= EXPIRING_SOON_DAYS;
  return {
    id: sub.id,
    planId: sub.package_id || null,
    planName: sub.plan_name,
    kind: sub.kind || 'NEW',
    startDate: start,
    endDate: end,
    status,
    expiringSoon,
    daysLeft,
    listPrice: toRupees(sub.list_price != null ? toPaise(sub.list_price) : payable + toPaise(sub.discount_amount)),
    discount: toRupees(toPaise(sub.discount_amount)),
    payable: toRupees(payable),
    paid: toRupees(paid),
    outstanding: toRupees(outstanding),
    paymentState: state,
    createdAt: sub.created_at || null,
    createdBy: sub.created_by || null,
    notes: sub.notes || null,
    previousId: sub.previous_subscription_id || null,
  };
}

const TERMINAL = new Set(['CANCELLED', 'REFUNDED', 'TRANSFERRED']);

/**
 * Which of a member's memberships is "the" membership right now:
 *   1. one that covers today (active, paused, pending...), latest start first
 *   2. otherwise the next one that has not started yet
 *   3. otherwise the most recent one that ended
 * Cancelled memberships are only chosen when nothing else exists.
 */
export function pickCurrent(views) {
  if (!views.length) return null;
  const live = views.filter((v) => !TERMINAL.has(v.status));
  const covering = live.filter((v) => v.status !== 'UPCOMING' && v.status !== 'EXPIRED')
    .sort((a, b) => b.startDate.localeCompare(a.startDate));
  if (covering.length) return covering[0];
  const upcoming = live.filter((v) => v.status === 'UPCOMING').sort((a, b) => a.startDate.localeCompare(b.startDate));
  if (upcoming.length) return upcoming[0];
  const ended = live.filter((v) => v.status === 'EXPIRED').sort((a, b) => b.endDate.localeCompare(a.endDate));
  if (ended.length) return ended[0];
  return [...views].sort((a, b) => b.endDate.localeCompare(a.endDate))[0];
}

/** The member-level status the directory filters on. */
export function memberStatus({ active, current }) {
  if (!active) return 'DEACTIVATED';
  if (!current) return 'NO_MEMBERSHIP';
  if (current.status === 'ACTIVE') return current.expiringSoon ? 'EXPIRING' : 'ACTIVE';
  return current.status; // UPCOMING, EXPIRED, PENDING_PAYMENT, PAUSED, SUSPENDED, CANCELLED...
}
