// ============================================================
// REFUND ENGINE (Phase 1 production hardening) -- full or partial
// refunds against a payment_order, reusing the EXISTING payment
// primitives (paymentProvider.js's refundProviderPayment) and the
// EXISTING client-membership state machine (membershipLifecycle.js's
// transitionMembership -- its ACTIVE -> REFUND_PENDING -> REFUNDED
// edges already existed in the graph) rather than building parallel logic.
//
// Two ways a refund reaches Barbell, one set of rules:
//   1. initiateRefund() -- a founder or gym owner refunds from inside the
//      app; Barbell calls Razorpay's refund API.
//   2. applyRefundWebhook() -- Razorpay tells us about a refund
//      (refund.created / refund.processed / refund.failed), including
//      one issued straight from the Razorpay dashboard that Barbell never
//      asked for. Signature-verified before it gets here.
// Both write the same `refunds` row (one per Razorpay refund id -- see
// scripts/lib/paymentIntegritySchema.js) and both settle the order and
// subscription through settleOrderRefunds() below.
//
// REFUND STATES follow Razorpay's own (https://razorpay.com/docs/api/refunds/):
//   pending   -> PROCESSING  (money not yet back; order and subscription untouched)
//   processed -> SUCCESS     (the only state that counts as refunded)
//   failed    -> FAILED
// Razorpay has no "reversed" refund state (that word belongs to payouts),
// so there is none here. A terminal state (SUCCESS / FAILED) is never
// moved back to PROCESSING by a late or out-of-order event.
//
// Consequences, by subject_type, only once the order is FULLY refunded:
//   - CLIENT_MEMBERSHIP: membershipLifecycle.js's REFUND_PENDING -> REFUNDED.
//   - ORG_PACKAGE: the package's org_subscriptions row -> CANCELLED, and
//     the gym's billing state -> CANCELLED if that was its live package.
//     Existing clients/trainers/workouts are untouched.
//   - ORG_CAPACITY_ADDON: nothing to flip -- a REFUNDED add-on order is
//     already excluded from the capacity sum (getOrgBillingSnapshot).
// A PARTIAL refund never triggers a consequence: it is a price
// adjustment, not grounds to revoke something still in use.
//
// payment_orders.amount is NEVER mutated -- what has been refunded is
// always DERIVED from the order's own SUCCESS refund rows.
// ============================================================

import { id, now } from '../../ids.js';
import { refundProviderPayment, mapRefundStatus } from './paymentProvider.js';
import { transitionMembership } from '../enterprise/membershipLifecycle.js';
import { track } from '../events.js';
import { assertNotDemoOrg } from '../demo/session.js';

const TERMINAL = ['SUCCESS', 'FAILED', 'CANCELLED'];
const IN_FLIGHT = ['REQUESTED', 'PROCESSING'];
const round2 = (n) => Math.round(Number(n || 0) * 100) / 100;

/** A fresh CLIENT_MEMBERSHIP join order has client_id NULL at creation
 *  time (the clients row doesn't exist yet -- see enrollment.js's own
 *  activation handler comment) and it's never backfilled afterward. A
 *  renewal order has client_id set upfront. Resolve either shape the
 *  same way the activation handler itself does. */
async function resolveClientForOrder(db, order) {
  if (order.client_id) return order.client_id;
  if (order.subject_type !== 'CLIENT_MEMBERSHIP') return null;
  const tokenRow = await db.q1('SELECT consumed_by FROM enrollment_tokens WHERE id = ?', [order.subject_id]);
  if (!tokenRow?.consumed_by) return null;
  const client = await db.q1('SELECT id FROM clients WHERE user_id = ?', [tokenRow.consumed_by]);
  return client?.id || null;
}

async function sumRefunds(db, orderId, statuses) {
  const row = await db.q1(
    `SELECT COALESCE(SUM(amount), 0) AS total FROM refunds WHERE payment_order_id = ? AND status IN (${statuses.map(() => '?').join(',')})`,
    [orderId, ...statuses]);
  return round2(row?.total);
}

/** What is left to refund on an order. `refunded` counts only completed
 *  refunds; `inFlight` is pending ones, which still hold their amount so
 *  two refunds can never together exceed what was paid. */
export async function remainingRefundable(db, orderId) {
  const order = await db.q1('SELECT * FROM payment_orders WHERE id = ?', [orderId]);
  if (!order) return null;
  const refunded = await sumRefunds(db, orderId, ['SUCCESS']);
  const inFlight = await sumRefunds(db, orderId, IN_FLIGHT);
  return { order, refunded, inFlight, remaining: Math.max(0, round2(order.amount - refunded - inFlight)) };
}

/**
 * Brings an order -- and, on a full refund, what it paid for -- in line
 * with its COMPLETED refunds. Idempotent: run it after any refund change,
 * any number of times. Returns { orderStatus, changed, fullyRefunded,
 * orgSubscriptionCancelled, membership }.
 *
 * Partial or full is decided by the money, never by the event: refunded
 * >= paid is a full refund. A refunded order can never be (re)activated
 * afterwards: paymentActivation.js never moves an order out of REFUNDED /
 * PARTIALLY_REFUNDED.
 */
export async function settleOrderRefunds(db, orderId, { changedBy = null } = {}) {
  const outcome = await db.tx(async (tx) => {
    const order = await tx.q1('SELECT * FROM payment_orders WHERE id = ?', [orderId]);
    if (!order) return null;
    const refunded = await sumRefunds(tx, orderId, ['SUCCESS']);
    if (!(refunded > 0)) return { order, orderStatus: order.status, changed: false, fullyRefunded: false, orgSubscriptionCancelled: false };
    const fullyRefunded = refunded >= Number(order.amount) - 0.01;
    const target = fullyRefunded ? 'REFUNDED' : 'PARTIALLY_REFUNDED';
    // Never back out of REFUNDED; any other state (SUCCESS, a pending
    // order whose payment Razorpay auto-refunded, a disputed one) moves.
    const upd = await tx.run(
      `UPDATE payment_orders SET status = ?, updated_at = ? WHERE id = ? AND status NOT IN (?, 'REFUNDED')`,
      [target, now(), orderId, target]);

    let orgSubscriptionCancelled = false;
    if (fullyRefunded && order.subject_type === 'ORG_PACKAGE') {
      // The package this order bought: by payment_order_id, or the
      // order's own subject (an order whose payment never activated it).
      const orgSub = await tx.q1(
        `SELECT * FROM org_subscriptions WHERE (payment_order_id = ? OR id = ?) AND org_id = ?
          AND status IN ('ACTIVE', 'PENDING_PAYMENT') ORDER BY created_at DESC LIMIT 1`,
        [order.id, order.subject_id, order.org_id]);
      if (orgSub) {
        await tx.run(`UPDATE org_subscriptions SET status = 'CANCELLED', updated_at = ? WHERE id = ?`, [now(), orgSub.id]);
        if (orgSub.status === 'ACTIVE') {
          await tx.run(`UPDATE org_billing_state SET status = 'CANCELLED', updated_at = ? WHERE org_id = ? AND status != 'CANCELLED'`, [now(), order.org_id]);
        }
        orgSubscriptionCancelled = true;
      }
    }
    return { order, orderStatus: target, changed: upd.changes > 0, fullyRefunded, orgSubscriptionCancelled };
  });
  if (!outcome) return null;

  // Membership transitions run in their own transaction
  // (transitionMembership opens one), after the order is settled -- and
  // only the first time the order becomes fully refunded.
  let membership = null;
  if (outcome.changed && outcome.fullyRefunded && outcome.order.subject_type === 'CLIENT_MEMBERSHIP') {
    const clientId = await resolveClientForOrder(db, outcome.order);
    if (clientId) {
      const subscription = await db.q1(
        `SELECT * FROM subscriptions WHERE org_id = ? AND client_id = ? ORDER BY end_date DESC LIMIT 1`, [outcome.order.org_id, clientId]);
      if (subscription) {
        const toPending = await transitionMembership(db, { subscriptionId: subscription.id, orgId: outcome.order.org_id, toStatus: 'REFUND_PENDING', reason: 'refund_issued', changedBy });
        if (toPending.ok) {
          const done = await transitionMembership(db, { subscriptionId: subscription.id, orgId: outcome.order.org_id, toStatus: 'REFUNDED', reason: 'refund_completed', changedBy });
          membership = done.ok ? done.subscription : null;
        }
      }
    }
  }
  return { ...outcome, membership };
}

/**
 * Initiates a refund at the gateway and records it AS IT REALLY STANDS:
 * processed -> SUCCESS (and the order/subscription are settled now),
 * pending -> PROCESSING (settled later, when refund.processed arrives),
 * failed / API error -> FAILED (nothing else changes). `amount` omitted =
 * full refund of whatever remains. Returns
 * { ok, refund, pending, orderStatus, membership, orgSubscriptionCancelled }
 * or { ok: false, reason }.
 */
export async function initiateRefund(db, { orderId, orgId, amount, reason, initiatedBy }) {
  await assertNotDemoOrg(db, orgId, 'issue refunds');
  const state = await remainingRefundable(db, orderId);
  if (!state || state.order.org_id !== orgId) return { ok: false, reason: 'order_not_found' };
  const { order, remaining } = state;
  if (!['SUCCESS', 'PARTIALLY_REFUNDED'].includes(order.status)) {
    return { ok: false, reason: 'order_not_refundable', status: order.status };
  }
  const refundAmount = amount == null ? remaining : Number(amount);
  if (!(refundAmount > 0)) return { ok: false, reason: 'invalid_amount', remaining };
  if (refundAmount > remaining + 0.01) return { ok: false, reason: 'exceeds_remaining_refundable', remaining };

  const payTxn = await db.q1(`SELECT * FROM payment_transactions WHERE order_id = ? AND status = 'SUCCESS' ORDER BY created_at DESC LIMIT 1`, [order.id]);
  if (!payTxn?.provider_payment_id) return { ok: false, reason: 'no_captured_payment_found' };

  const clientId = await resolveClientForOrder(db, order);
  const refundId = id('rfnd');
  const nowIso = now();
  const type = refundAmount >= round2(order.amount - state.refunded) - 0.01 ? 'FULL' : 'PARTIAL';
  await db.run(
    `INSERT INTO refunds (id, payment_order_id, org_id, client_id, type, amount, currency, status, reason, initiated_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'REQUESTED', ?, ?, ?, ?)`,
    [refundId, order.id, orgId, clientId, type, refundAmount, order.currency, reason || null, initiatedBy || null, nowIso, nowIso]);

  let providerResult;
  try {
    providerResult = await refundProviderPayment({
      providerPaymentId: payTxn.provider_payment_id, amount: refundAmount,
      // Lets the refund webhook find THIS row even if it arrives before
      // the API response below has been written.
      notes: { barbell_refund_id: refundId, barbell_order_id: order.id },
      idempotencyKey: refundId,
    });
  } catch (e) {
    await db.run(`UPDATE refunds SET status = 'FAILED', failure_reason = ?, updated_at = ? WHERE id = ? AND status IN ('REQUESTED','PROCESSING')`,
      [String(e.message || e).slice(0, 300), now(), refundId]);
    await track(db, { type: 'payment_refund_failed', orgId, userId: initiatedBy, data: { orderId: order.id, refundId, amount: refundAmount } }).catch(() => {});
    return { ok: false, reason: 'provider_refund_failed' };
  }

  const status = providerResult.status || mapRefundStatus(providerResult.providerStatus);
  // The webhook may already have recorded this refund (it can beat the API
  // response). Never move a terminal state backwards.
  await db.run(
    `UPDATE refunds SET provider_refund_id = COALESCE(provider_refund_id, ?), provider_status = COALESCE(provider_status, ?),
            status = CASE WHEN status IN ('SUCCESS','FAILED','CANCELLED') THEN status ELSE ? END,
            failure_reason = CASE WHEN ? = 'FAILED' AND failure_reason IS NULL THEN 'Razorpay reported the refund as failed' ELSE failure_reason END,
            updated_at = ?
      WHERE id = ?`,
    [providerResult.providerRefundId, providerResult.providerStatus || null, status, status, now(), refundId]);
  const refund = await db.q1('SELECT * FROM refunds WHERE id = ?', [refundId]);

  if (refund.status === 'FAILED') {
    await track(db, { type: 'payment_refund_failed', orgId, userId: initiatedBy, data: { orderId: order.id, refundId, amount: refundAmount } }).catch(() => {});
    return { ok: false, reason: 'provider_refund_failed', refund };
  }

  const settled = await settleOrderRefunds(db, order.id, { changedBy: initiatedBy });
  await track(db, {
    type: refund.status === 'SUCCESS' ? 'payment_refunded' : 'payment_refund_pending', orgId, userId: initiatedBy,
    data: { orderId: order.id, refundId, amount: refundAmount, type, subjectType: order.subject_type, membershipTransitioned: !!settled?.membership, orgSubscriptionCancelled: !!settled?.orgSubscriptionCancelled },
  }).catch(() => {});

  return {
    ok: true, refund, pending: refund.status !== 'SUCCESS',
    orderStatus: settled?.orderStatus || order.status,
    membership: settled?.membership || null,
    orgSubscriptionCancelled: !!settled?.orgSubscriptionCancelled,
  };
}

/**
 * A verified Razorpay refund webhook. `order` is the payment_order whose
 * gateway order the refund's payment belongs to (null if none);
 * `refund` / `payment` are parseWebhookPayload's normalized entities.
 *
 * Matches the refund to the right payment and gym before touching
 * anything: the payment entity must be the refund's own payment, it must
 * belong to this order, and if the order has a confirmed payment it must
 * be that one. A refund that does not match is logged and left alone.
 */
export async function applyRefundWebhook(db, { order, eventType, refund, payment }) {
  if (eventType === 'refund.speed_changed') return { ok: true, ignored: true, reason: 'refund_speed_changed' };
  if (!order) return { ok: false, reason: 'order_not_found', eventType };
  if (!payment?.id || refund.paymentId !== payment.id || (payment.orderId && payment.orderId !== order.provider_order_id)) {
    return refundMismatch(db, order, refund, 'refund_payment_mismatch');
  }
  const confirmed = await db.q1(
    `SELECT provider_payment_id FROM payment_transactions WHERE order_id = ? AND status = 'SUCCESS' AND provider_payment_id IS NOT NULL
      ORDER BY created_at DESC LIMIT 1`, [order.id]);
  if (confirmed && confirmed.provider_payment_id !== payment.id) return refundMismatch(db, order, refund, 'refund_payment_mismatch');
  if (!(refund.amount > 0) || (refund.currency && refund.currency !== order.currency)) return refundMismatch(db, order, refund, 'refund_amount_or_currency_invalid');

  const status = mapRefundStatus(refund.status);
  const clientId = await resolveClientForOrder(db, order);
  const notedId = typeof refund.notes?.barbell_refund_id === 'string' ? refund.notes.barbell_refund_id : null;

  const row = await db.tx(async (tx) => {
    // The refund Barbell already knows: by Razorpay's refund id, or (an
    // app-initiated refund whose API response is not written yet) by the
    // id Barbell put in the refund's notes -- only if it is this order's.
    let existing = await tx.q1('SELECT * FROM refunds WHERE provider_refund_id = ?', [refund.id]);
    if (!existing && notedId) {
      existing = await tx.q1('SELECT * FROM refunds WHERE id = ? AND payment_order_id = ? AND (provider_refund_id IS NULL OR provider_refund_id = ?)',
        [notedId, order.id, refund.id]);
    }
    if (existing) {
      if (TERMINAL.includes(existing.status) && existing.status !== status) {
        // A late refund.created after refund.processed (Razorpay does not
        // guarantee order): keep the final state.
        await tx.run(`UPDATE refunds SET provider_refund_id = COALESCE(provider_refund_id, ?), updated_at = ? WHERE id = ?`, [refund.id, now(), existing.id]);
      } else {
        await tx.run(
          `UPDATE refunds SET provider_refund_id = ?, provider_status = ?, status = ?,
                  failure_reason = CASE WHEN ? = 'FAILED' THEN COALESCE(failure_reason, 'Razorpay reported the refund as failed') ELSE failure_reason END,
                  updated_at = ? WHERE id = ?`,
          [refund.id, refund.status, status, status, now(), existing.id]);
      }
      return tx.q1('SELECT * FROM refunds WHERE id = ?', [existing.id]);
    }
    // A refund Barbell did not start (the Razorpay dashboard, or an
    // automatic refund of an uncaptured payment): record it.
    const refundedOrHeld = await sumRefunds(tx, order.id, ['SUCCESS', ...IN_FLIGHT]);
    const type = refund.amount >= round2(order.amount - refundedOrHeld) - 0.01 ? 'FULL' : 'PARTIAL';
    const newId = id('rfnd');
    const ts = now();
    await tx.run(
      `INSERT INTO refunds (id, payment_order_id, org_id, client_id, type, amount, currency, status, provider_refund_id, provider_status, reason, failure_reason, initiated_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
       ON CONFLICT DO NOTHING`,
      [newId, order.id, order.org_id, clientId, type, refund.amount, refund.currency || order.currency, status, refund.id, refund.status,
        payment.captured === false ? 'Automatic refund by Razorpay (payment was not captured)' : 'Refunded in the Razorpay dashboard',
        status === 'FAILED' ? 'Razorpay reported the refund as failed' : null, ts, ts]);
    return tx.q1('SELECT * FROM refunds WHERE provider_refund_id = ?', [refund.id]);
  });

  const settled = await settleOrderRefunds(db, order.id);
  await track(db, {
    type: `payment_refund_webhook_${status.toLowerCase()}`, orgId: order.org_id,
    data: { orderId: order.id, refundId: row?.id, providerRefundId: refund.id, amount: refund.amount, eventType, orderStatus: settled?.orderStatus },
  }).catch(() => {});
  return { ok: true, refund: row, orderStatus: settled?.orderStatus || order.status, orgSubscriptionCancelled: !!settled?.orgSubscriptionCancelled };
}

async function refundMismatch(db, order, refund, reason) {
  await track(db, {
    type: 'payment_refund_mismatch', orgId: order.org_id,
    data: { orderId: order.id, providerRefundId: refund.id, refundPaymentId: refund.paymentId, reason },
  }).catch(() => {});
  return { ok: false, reason };
}

export async function listRefunds(db, { orgId, orderId = null }) {
  const conds = ['org_id = ?']; const params = [orgId];
  if (orderId) { conds.push('payment_order_id = ?'); params.push(orderId); }
  return db.q(`SELECT * FROM refunds WHERE ${conds.join(' AND ')} ORDER BY created_at DESC`, params);
}
