// ============================================================
// MONEY TAKEN AT THE DESK, BOOKED AGAINST A MEMBERSHIP.
//
// Two screens record a payment: the Manager Portal (which names the
// membership) and the owner's "Record payment" (which names only the
// member). Both end here, so both refuse the same things, clear the same
// label and start the same waiting memberships.
//
// What is owed comes from the payments and adjustments recorded so far
// (ledger.js), never from subscriptions.payment_status: that label is
// written here, after the money, and is not read back to decide anything.
// ============================================================
import { id, now } from '../../ids.js';
import { isValidTransition } from '../enterprise/membershipLifecycle.js';
import {
  toPaise, toRupees, validateAdditionalPayment, paymentStateFor, legacyPaymentStatus, activationSatisfied, ACTIVATION_POLICIES,
} from './memberships.js';
import { owedMemberships } from './ledger.js';
import { audit } from './audit.js';

const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const inr = (rupees) => `₹${Number(rupees).toLocaleString('en-IN')}`;

// Coarse status kept in step with lifecycle_status -- the same map
// membershipLifecycle.js uses, so every existing screen reads these rows
// the same way it reads every other subscription.
export const COARSE = {
  ACTIVE: 'active', PAUSED: 'active', SUSPENDED: 'active', REFUND_PENDING: 'active',
  EXPIRED: 'expired', CANCELLED: 'cancelled', REFUNDED: 'cancelled', TRANSFERRED: 'cancelled',
  PENDING_PAYMENT: 'overdue', // a membership awaiting payment is money owed, which is what 'overdue' means to the owner views
};

/** Move a membership to another state inside `tx`, with its history row. */
export async function applyTransition(tx, { orgId, sub, to, reason, changedBy }) {
  const from = sub.lifecycle_status || 'ACTIVE';
  if (!isValidTransition(from, to)) return { ok: false, error: `A ${from.toLowerCase().replace('_', ' ')} membership can't be changed to ${to.toLowerCase().replace('_', ' ')}.` };
  await tx.run('UPDATE subscriptions SET lifecycle_status = ?, status = ? WHERE id = ? AND org_id = ?', [to, COARSE[to] || sub.status, sub.id, orgId]);
  await tx.run(
    `INSERT INTO membership_status_history (id, subscription_id, org_id, previous_status, new_status, reason, changed_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [id('msh'), sub.id, orgId, from, to, reason, changedBy, now()]);
  return { ok: true };
}

/** The gym's rule for when an unpaid membership counts as active. */
export async function activationPolicyOf(q, orgId) {
  const row = await q.q1('SELECT membership_activation FROM gym_settings WHERE org_id = ?', [orgId]).catch(() => null);
  return ACTIVATION_POLICIES.includes(row?.membership_activation) ? row.membership_activation : 'ON_CREATE';
}

/** Paid so far on one membership, in paise: payments + adjustments. */
export async function paidOn(q, orgId, subId) {
  const [p, a] = await Promise.all([
    q.q1(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE org_id = ? AND subscription_id = ? AND status = 'paid'`, [orgId, subId]),
    q.q1(`SELECT COALESCE(SUM(amount), 0) AS s FROM payment_adjustments WHERE org_id = ? AND subscription_id = ?`, [orgId, subId]),
  ]);
  return toPaise(n(p?.s)) + toPaise(n(a?.s));
}

/** One member's payments, one at a time. Both callers read what has been
 *  recorded and then write; two requests in flight together would each miss
 *  the other's row, so a double tap booked the money twice. Held until the
 *  transaction ends, and safe to take twice in one. SQLite already allows
 *  only one writer at a time. */
export async function lockMemberPayments(tx, clientId) {
  if (tx.driver === 'postgres') await tx.q1('SELECT pg_advisory_xact_lock(hashtext(?))', [`member-payment:${clientId}`]);
}

/**
 * Which membership a payment from this member is for, when nobody said:
 * the oldest one still owed that the payment fits in. `member` is a row
 * from loadLedger().
 *
 * One payment is one membership and one receipt. A sum that only fits
 * across several is refused with what is owed on each, rather than booked
 * in part and the rest lost sight of.
 *
 * Returns { ok: true, membership } -- null when the member owes nothing --
 * or { ok: false, error }.
 */
export function membershipToPay(member, amountPaise) {
  const owed = [...(member ? owedMemberships(member) : [])]
    .sort((a, b) => a.startDate.localeCompare(b.startDate) || a.endDate.localeCompare(b.endDate) || a.id.localeCompare(b.id));
  if (!owed.length) return { ok: true, membership: null };
  const membership = owed.find((v) => toPaise(v.outstanding) >= amountPaise);
  if (membership) return { ok: true, membership };
  if (owed.length === 1) return validateAdditionalPayment({ outstandingPaise: toPaise(owed[0].outstanding), amountPaise });
  return {
    ok: false,
    error: `This member owes ${owed.map((v) => `${inr(v.outstanding)} for ${v.planName}`).join(' and ')}. Record one payment for each, so each gets its own receipt.`,
  };
}

/** The payment row itself. `sub` is null for money that is not for a
 *  membership (a day pass, a locker). Every desk payment is audited. */
export async function insertDeskPayment(tx, { orgId, clientId, subscriptionId = null, amountPaise, method, paidAt, reference = null, notes = null, idempotencyKey = null, actor, ip = null, paymentState }) {
  const payId = id('pay');
  await tx.run(
    `INSERT INTO payments (id, org_id, client_id, subscription_id, amount, currency, method, status, paid_at, recorded_by, reference, notes, created_at, idempotency_key)
     VALUES (?, ?, ?, ?, ?, 'INR', ?, 'paid', ?, ?, ?, ?, ?, ?)`,
    [payId, orgId, clientId, subscriptionId, toRupees(amountPaise), method, paidAt, actor.id, reference, notes, now(), idempotencyKey]);
  await audit(tx, { orgId, actor, action: 'payment.recorded', entityType: 'member', entityId: clientId, ip,
    after: { paymentId: payId, membershipId: subscriptionId, amount: toRupees(amountPaise), method, reference, paymentState } });
  return payId;
}

/**
 * Book one payment against one membership, inside `tx`: refuse a cancelled
 * membership, a repeat, or more than is owed; write the payment; mark the
 * membership paid once its payments and adjustments cover the price; and
 * start it if the gym was waiting for this money.
 *
 * `clientId`, when given, must be the member the membership belongs to.
 * Returns { status: 201, payId, clientId, state, activated, outstanding },
 * { status: 200, payId } for a request already saved, or { status, error }.
 */
export async function recordMembershipPayment(tx, { orgId, subscriptionId, clientId = null, amount, method, paidAt, reference = null, notes = null, idempotencyKey = null, activationPolicy, actor, ip = null }) {
  const find = () => tx.q1('SELECT * FROM subscriptions WHERE id = ? AND org_id = ?', [subscriptionId, orgId]);
  let sub = await find();
  if (!sub || (clientId && sub.client_id !== clientId)) return { status: 404, error: 'Membership not found' };
  await lockMemberPayments(tx, sub.client_id);
  sub = await find(); // as it stands now that nobody else is paying it
  if (['CANCELLED', 'REFUNDED', 'TRANSFERRED'].includes(sub.lifecycle_status)) return { status: 422, error: 'This membership is cancelled. Payments cannot be added to it.' };
  // The same request, sent again while the first was still being saved.
  const same = idempotencyKey ? await tx.q1('SELECT id, subscription_id FROM payments WHERE org_id = ? AND idempotency_key = ?', [orgId, idempotencyKey]) : null;
  if (same) {
    return same.subscription_id === sub.id ? { status: 200, payId: same.id }
      : { status: 409, error: 'That request id was already used for a different payment.' };
  }
  const amountPaise = toPaise(amount);
  // A second tab or a second person entering the same payment: the
  // same amount on the same membership seconds apart.
  const since = new Date(Date.now() - 30_000).toISOString();
  const recent = await tx.q1(`SELECT id FROM payments WHERE org_id = ? AND subscription_id = ? AND amount = ? AND created_at >= ?`, [orgId, sub.id, toRupees(amountPaise), since]);
  if (recent) return { status: 409, error: 'The same amount was recorded on this membership a few seconds ago. Check the payment history before recording it again.', existingPaymentId: recent.id };
  const paid = await paidOn(tx, orgId, sub.id);
  const payable = toPaise(sub.amount);
  const check = validateAdditionalPayment({ outstandingPaise: Math.max(0, payable - paid), amountPaise });
  if (!check.ok) return { status: 422, error: check.error };
  const state = paymentStateFor(payable, paid + amountPaise);
  const payId = await insertDeskPayment(tx, { orgId, clientId: sub.client_id, subscriptionId: sub.id, amountPaise, method, paidAt, reference, notes, idempotencyKey, actor, ip, paymentState: state });
  await tx.run('UPDATE subscriptions SET payment_status = ? WHERE id = ? AND org_id = ?', [legacyPaymentStatus(state), sub.id, orgId]);
  let activated = false;
  if (sub.lifecycle_status === 'PENDING_PAYMENT' && activationSatisfied(activationPolicy, state)) {
    activated = (await applyTransition(tx, { orgId, sub, to: 'ACTIVE', reason: 'Payment received', changedBy: actor.id })).ok;
  }
  return { status: 201, payId, clientId: sub.client_id, state, activated, outstanding: toRupees(Math.max(0, payable - paid - amountPaise)) };
}
