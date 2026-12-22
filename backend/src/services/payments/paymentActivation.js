// ============================================================
// PAYMENT ACTIVATION — the ONE place a payment_order's outcome gets
// finalized and, on success, the thing it paid for gets activated.
//
// Two independent inbound paths can reach this:
//   1. Checkout-return verification (recordCheckoutVerification) --
//      the frontend hands back { orderId, paymentId, signature } right
//      after the gateway's own checkout widget completes. The
//      signature is HMAC'd with a secret only SK OS's server holds, so
//      a VALID signature genuinely proves the payment happened -- it
//      is not "trusting the frontend", it's verifying a cryptographic
//      proof the frontend is merely relaying.
//   2. Webhook (recordWebhookEvent) -- the gateway's own server-to-
//      server callback, the durable channel that still arrives even if
//      the user's browser closed before the checkout redirect returned.
//
// Both are independently sufficient (spec: "Activation must happen
// only after verified payment confirmation from the payment provider/
// webhook/server verification") AND both funnel through the SAME
// _finalizeOrder() below, which is idempotent: whichever arrives
// FIRST activates; the second is a verified no-op. This is what
// prevents "duplicate webhook creates two memberships" and "checkout
// return + webhook both fire -> double activation".
//
// ACTIVATION CALLBACKS are registered per subject_type by the domain
// module that owns that subject (enterprise.js for ORG_PACKAGE/
// ORG_CAPACITY_ADDON, enrollment.js for CLIENT_MEMBERSHIP) via
// registerActivationHandler() -- this file stays domain-agnostic and
// never imports enterprise.js/enrollment.js directly, avoiding a
// circular import (they import FROM here).
// ============================================================

import { id, now } from '../../ids.js';
import { track } from '../events.js';
import {
  verifyCheckoutSignature, verifyWebhookSignature, parseWebhookPayload, mapProviderEventToStatus, isRefundEvent,
} from './paymentProvider.js';
import { issueInvoice } from './invoices.js';

const _activationHandlers = new Map(); // subject_type -> async (db, order, tx) => void
const _releaseHandlers = new Map();    // subject_type -> async (db, order, tx) => void

// How stale an unprocessed payment_events row must be before a NEW
// delivery of the same event is allowed to re-attempt finalize+activate
// (see recordWebhookEvent). Long enough that two genuinely-simultaneous
// deliveries of the same event (sub-second apart -- the provider double-
// sending, or our own concurrent-request handling) still see each other
// as "in flight" and correctly short-circuit as a duplicate rather than
// racing _finalizeOrder's transaction twice; short enough that a REAL
// crash (activation handler threw) recovers on the provider's own next
// webhook retry, not stuck forever.
const WEBHOOK_RETRY_STALE_MS = 30_000;

/** Registered by the domain module that owns a subject_type. Called
 *  exactly once, inside the SAME transaction that marks the order
 *  SUCCESS, the first time (and only the first time) an order for that
 *  subject_type is finalized as SUCCESS. */
export function registerActivationHandler(subjectType, handler) {
  _activationHandlers.set(subjectType, handler);
}

/** Registered by the domain module that owns a subject_type, for
 *  releasing whatever was provisionally held for an order (e.g. a
 *  reserved capacity slot -- see subscriptionLifecycle.js's
 *  reserveCapacitySlot) once that order is known to have DEFINITIVELY
 *  failed and can never still turn into a SUCCESS. Optional -- most
 *  subject types hold nothing that needs releasing. */
export function registerReleaseHandler(subjectType, handler) {
  _releaseHandlers.set(subjectType, handler);
}

/** Subject-type-AGNOSTIC observers of an order's outcome, for things
 *  that ride along with a purchase rather than being the thing bought --
 *  today, coupon holds (services/coupons/couponEngine.js). Unlike the
 *  per-subject-type Maps above (one handler each, owned by the domain
 *  module), any number of these can exist, so adding one never displaces
 *  an activation/release handler.
 *
 *  Same transactional contract as those handlers: onConfirm and onSuccess
 *  run inside the SAME transaction that marks the order SUCCESS, exactly
 *  once per order -- onConfirm BEFORE the activation handler, onSuccess
 *  after it; onRelease runs inside the transaction that moves the order
 *  to FAILED/CANCELLED/DISPUTED/EXPIRED, once per transition. A hook that
 *  throws rolls the whole finalize back (and a webhook is retried), so
 *  hooks must only make writes that cannot fail on a constraint.
 *
 *  onConfirm may REFUSE activation by returning { ok: false, reason,
 *  message } -- today, a coupon that can no longer be honoured within
 *  its limits (couponEngine.redeemOrderCoupons). The payment is real, so
 *  the order is not failed: it becomes DISPUTED (money received, not
 *  activated, a human decides), exactly like an amount mismatch. */
const _outcomeHooks = [];
export function registerOrderOutcomeHook(hook) {
  if (hook?.name && _outcomeHooks.some((h) => h.name === hook.name)) return;
  _outcomeHooks.push(hook);
}

async function runConfirmHooks(db, order, tx) {
  for (const h of _outcomeHooks) {
    if (!h.onConfirm) continue;
    const r = await h.onConfirm(db, order, tx);
    if (r && r.ok === false) return r;
  }
  return { ok: true };
}

async function runSuccessHooks(db, order, tx) {
  for (const h of _outcomeHooks) if (h.onSuccess) await h.onSuccess(db, order, tx);
}

async function runReleaseHooks(db, order, tx, status) {
  for (const h of _outcomeHooks) if (h.onRelease) await h.onRelease(db, order, tx, status);
}

/**
 * Checkout-return path. `signature` must verify against
 * `providerOrderId|providerPaymentId` (see paymentProvider.js). Returns
 * { ok, order, alreadyFinalized } or { ok: false, reason }.
 */
export async function recordCheckoutVerification(db, { orderId, providerPaymentId, signature }) {
  const order = await db.q1('SELECT * FROM payment_orders WHERE id = ?', [orderId]);
  if (!order) return { ok: false, reason: 'order_not_found' };
  if (!verifyCheckoutSignature({ providerOrderId: order.provider_order_id, providerPaymentId, signature })) {
    return { ok: false, reason: 'invalid_signature' };
  }
  return _finalizeOrder(db, order, {
    providerPaymentId, amount: order.amount, currency: order.currency, status: 'SUCCESS', source: 'checkout_verification',
  });
}

/**
 * Webhook path. `rawBody` MUST be the exact raw request bytes (never a
 * re-serialized JSON.stringify of the parsed body -- that can silently
 * break the signature for a genuinely authentic webhook). Idempotent on
 * (provider, provider_event_id) via payment_events' UNIQUE constraint --
 * a duplicate delivery is detected and short-circuited before it can
 * touch payment_transactions/activation at all.
 */
export async function recordWebhookEvent(db, { rawBody, signature }) {
  if (!verifyWebhookSignature(rawBody, signature)) return { ok: false, reason: 'invalid_webhook_signature' };
  let parsed;
  try {
    parsed = parseWebhookPayload(rawBody);
  } catch {
    // Genuinely malformed JSON -- nothing to retry, not the same as the
    // "activation crashed" case below. Returned (not thrown) so the
    // webhook route can tell the two apart and answer 400 vs 500
    // correctly (a 500 is what makes the provider retry the delivery).
    return { ok: false, reason: 'malformed_webhook_payload' };
  }
  // Refund events (refund.created / refund.processed / refund.failed /
  // refund.speed_changed) carry a refund entity and are about money going
  // BACK -- they never go near _finalizeOrder's activation path.
  if (isRefundEvent(parsed.eventType)) return recordRefundWebhookEvent(db, parsed, rawBody);
  const status = mapProviderEventToStatus(parsed.eventType);
  if (!status) return { ok: false, reason: 'unrecognized_event_type', eventType: parsed.eventType };

  const order = parsed.providerOrderId
    ? await db.q1('SELECT * FROM payment_orders WHERE provider_order_id = ?', [parsed.providerOrderId])
    : null;
  // Not a gym or Enterprise order: it may be an independent client buying
  // the Barbell plan, which keeps its own table (barbell_plan_orders).
  const planOrder = !order && parsed.providerOrderId
    ? await db.q1('SELECT * FROM barbell_plan_orders WHERE provider_order_id = ?', [parsed.providerOrderId])
    : null;
  // Or a gym buying AI Communication capacity (followup_orders).
  const commsOrder = !order && !planOrder && parsed.providerOrderId
    ? await db.q1('SELECT * FROM followup_orders WHERE provider_order_id = ?', [parsed.providerOrderId])
    : null;
  const provider = order?.provider || planOrder?.provider || commsOrder?.provider || 'unknown';
  const eventKey = parsed.providerOrderId ? `${parsed.eventType}:${parsed.providerOrderId}:${parsed.providerPaymentId || ''}` : null;

  // Log the raw event FIRST, unconditionally -- this is the
  // reconciliation source of truth even for an order we can't resolve
  // or a duplicate we're about to skip. The UNIQUE(provider, provider_event_id)
  // constraint is the actual duplicate-delivery guard.
  //
  // payment_events.processed_at is NULL until successfully handled (see
  // its own schema comment: "a crash mid-handling leaves this NULL so a
  // retry is safe") -- but the ORIGINAL code here never honored that: it
  // treated ANY existing row for this event key as "already handled,
  // skip", so a delivery whose activation handler threw was silently
  // swallowed on every subsequent retry forever, never actually
  // recovering. Check processed_at first; only a STALE unprocessed row
  // (older than WEBHOOK_RETRY_STALE_MS) is safe to re-attempt -- a
  // FRESH one (younger than that) is presumed still genuinely in flight
  // (e.g. a near-simultaneous duplicate delivery) and is reported as a
  // duplicate exactly as before, rather than racing a second
  // _finalizeOrder transaction against the one still running.
  const claim = await claimWebhookEvent(db, { provider, eventKey, eventType: parsed.eventType, orderId: order?.id || null, rawBody });
  if (claim.duplicate) return { ok: true, duplicate: true, reason: 'duplicate_webhook_delivery' };
  const { eventId } = claim;

  if (!order && planOrder) {
    // Loaded here, not imported at the top: barbellPlan.js imports the
    // coupon engine, which imports THIS file to register its outcome
    // hook. A static import would make that a cycle in which, whenever
    // this file is the first of the three to load, the hook registers
    // before _outcomeHooks exists. By the time a webhook arrives the
    // module is loaded and cached, so this costs nothing.
    const { confirmPlanFromWebhook } = await import('../plans/barbellPlan.js');
    const planResult = await confirmPlanFromWebhook(db, planOrder, {
      status, providerPaymentId: parsed.providerPaymentId, amount: parsed.amount, currency: parsed.currency,
    });
    await db.run('UPDATE payment_events SET processed_at = ? WHERE id = ?', [now(), eventId]);
    return planResult;
  }
  if (!order && commsOrder) {
    // Loaded lazily for the same reason as barbellPlan.js above.
    const { confirmFromWebhook } = await import('../followups/orders.js');
    const commsResult = await confirmFromWebhook(db, commsOrder, {
      status, providerPaymentId: parsed.providerPaymentId, amount: parsed.amount, currency: parsed.currency,
    });
    await db.run('UPDATE payment_events SET processed_at = ? WHERE id = ?', [now(), eventId]);
    return commsResult;
  }
  if (!order) return { ok: false, reason: 'order_not_found', eventType: parsed.eventType };

  const result = await _finalizeOrder(db, order, {
    providerPaymentId: parsed.providerPaymentId, amount: parsed.amount, currency: parsed.currency, status, source: 'webhook',
  });
  await db.run('UPDATE payment_events SET processed_at = ? WHERE id = ?', [now(), eventId]);
  return result;
}

const isUniqueViolation = (e) => e?.code === '23505' || /UNIQUE|duplicate key/i.test(String(e?.message || ''));

/** Logs a webhook delivery to payment_events and claims it for
 *  processing. { duplicate: true } when the same event is already handled
 *  or still in flight; otherwise { eventId } (a fresh row, or a stale
 *  unprocessed one left by a crashed attempt, reused). */
async function claimWebhookEvent(db, { provider, eventKey, eventType, orderId, rawBody }) {
  if (eventKey) {
    const existing = await db.q1('SELECT id, processed_at, created_at FROM payment_events WHERE provider = ? AND provider_event_id = ?', [provider, eventKey]);
    if (existing) {
      const stale = !existing.processed_at && (Date.now() - Date.parse(existing.created_at)) >= WEBHOOK_RETRY_STALE_MS;
      if (!stale) return { duplicate: true };
      return { eventId: existing.id }; // a past attempt crashed before finishing -- reuse the row, don't insert a second one
    }
  }
  const eventId = id('pevt');
  try {
    await db.run(
      `INSERT INTO payment_events (id, provider, provider_event_id, event_type, order_id, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [eventId, provider, eventKey || eventId, eventType, orderId, rawBody, now()]);
  } catch (e) {
    if (!isUniqueViolation(e)) throw e;
    // Lost a race against a concurrent delivery of the exact same
    // event -- by construction this is sub-second-fresh, well under
    // the staleness threshold, so it's always a genuine duplicate.
    return { duplicate: true };
  }
  return { eventId };
}

/**
 * Refund webhooks (refund.created, refund.processed, refund.failed,
 * refund.speed_changed -- Razorpay's own names, see
 * https://razorpay.com/docs/webhooks/payloads/refunds/). The signature was
 * verified by recordWebhookEvent before this runs; nothing here acts on
 * an unverified body.
 *
 * Deduplicated per (event, refund id): two partial refunds on one payment
 * are two refunds, while the same refund.processed delivered three times
 * is one. Matching the refund to its payment and gym, and what it does to
 * the order and subscription, is services/payments/refunds.js.
 */
async function recordRefundWebhookEvent(db, parsed, rawBody) {
  const refund = parsed.refund;
  if (!refund?.id) return { ok: false, reason: 'malformed_refund_event', eventType: parsed.eventType };
  const order = parsed.providerOrderId
    ? await db.q1('SELECT * FROM payment_orders WHERE provider_order_id = ?', [parsed.providerOrderId])
    : null;
  const provider = order?.provider || 'razorpay';
  const claim = await claimWebhookEvent(db, {
    provider, eventKey: `${parsed.eventType}:${refund.id}`, eventType: parsed.eventType, orderId: order?.id || null, rawBody,
  });
  if (claim.duplicate) return { ok: true, duplicate: true, reason: 'duplicate_webhook_delivery' };
  // Loaded lazily: refunds.js is only needed when a refund arrives.
  const { applyRefundWebhook } = await import('./refunds.js');
  const result = await applyRefundWebhook(db, {
    order, eventType: parsed.eventType, refund, payment: parsed.payment,
  });
  await db.run('UPDATE payment_events SET processed_at = ? WHERE id = ?', [now(), claim.eventId]);
  return result;
}

/**
 * THIRD entry point to the same idempotent _finalizeOrder path below --
 * used only by the reconciliation sweep (services/payments/
 * reconciliation.js) when it finds an order the PROVIDER confirms
 * succeeded but SK OS still shows stuck in a non-terminal state (e.g. a
 * webhook whose activation handler crashed and was never successfully
 * retried, or a checkout-return that never made it back to the
 * browser). Deliberately doesn't touch payment_events at all -- this
 * isn't a webhook delivery, there's no event to dedup against.
 * _finalizeOrder's own idempotency guard on payment_orders.status is
 * what keeps this safe to call even if a genuine webhook is racing it.
 */
export async function recoverOrderFromProvider(db, order, { providerPaymentId, amount, currency, status }) {
  return _finalizeOrder(db, order, { providerPaymentId, amount, currency, status, source: 'reconciliation_recovery' });
}

/**
 * The one idempotent finalize path every entry point above shares.
 * Amount/currency from the provider are compared against what the
 * ORDER was created with (server-resolved at order-creation time,
 * never from this call) -- a mismatch is flagged, never silently
 * accepted (spec: "confirm amount, confirm currency... then activate").
 *
 * Exactly-once, whatever arrives and however often:
 *  - The guarded UPDATE that moves an order to SUCCESS is the lock. Under
 *    PostgreSQL a second transaction racing it waits on the row and then
 *    sees changes === 0; it is reported as alreadyFinalized and writes
 *    NOTHING -- no second payment_transactions row, no second activation,
 *    no second invoice.
 *  - The winner writes the transaction row, activates, and issues the
 *    invoice in the SAME transaction, so a failure anywhere (activation,
 *    invoice) rolls all of it back and the order stays unpaid in our
 *    records until the next confirmation (a webhook retry, the browser's
 *    retry, or the reconciliation sweep) completes it.
 *  - payment_transactions rows are additionally unique per (order,
 *    gateway payment, outcome) -- see scripts/lib/paymentIntegritySchema.js
 *    -- and inserted with ON CONFLICT DO NOTHING, so a duplicate failure
 *    or dispute delivery cannot add history either.
 */
async function _finalizeOrder(db, order, { providerPaymentId, amount, currency, status, source }) {
  const mismatch = status === 'SUCCESS' && (
    (amount != null && Math.abs(amount - order.amount) > 0.01) ||
    (currency != null && currency !== order.currency)
  );

  const logTransaction = (tx, txnStatus, { failureReason = null, verified = true } = {}) => tx.run(
    `INSERT INTO payment_transactions (id, order_id, provider, provider_payment_id, amount, currency, status, failure_reason, verified_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT DO NOTHING`,
    [id('ptxn'), order.id, order.provider, providerPaymentId || null, amount ?? order.amount, currency || order.currency,
      txnStatus, failureReason, verified ? now() : null, now()]);

  return db.tx(async (tx) => {
    if (mismatch) {
      await logTransaction(tx, 'DISPUTED', { failureReason: 'amount_or_currency_mismatch', verified: false });
      const upd = await tx.run(
        `UPDATE payment_orders SET status = 'DISPUTED', updated_at = ?
          WHERE id = ? AND status NOT IN ('DISPUTED','SUCCESS','REFUNDED','PARTIALLY_REFUNDED')`, [now(), order.id]);
      if (upd.changes > 0) {
        const release = _releaseHandlers.get(order.subject_type);
        if (release) await release(db, order, tx);
        await runReleaseHooks(db, order, tx, 'DISPUTED');
      }
      await track(db, { type: 'payment_amount_mismatch', orgId: order.org_id, data: { orderId: order.id, expected: { amount: order.amount, currency: order.currency }, got: { amount, currency }, source } }).catch(() => {});
      return { ok: false, reason: 'amount_or_currency_mismatch' };
    }

    if (status === 'SUCCESS') {
      // Never out of REFUNDED / PARTIALLY_REFUNDED either: a refunded
      // order's payment can still produce a later, distinct callback
      // (order.paid after payment.captured, or a reconciliation recovery),
      // and that must not re-activate what was refunded.
      const upd = await tx.run(
        `UPDATE payment_orders SET status = 'SUCCESS', updated_at = ? WHERE id = ? AND status NOT IN ('SUCCESS','REFUNDED','PARTIALLY_REFUNDED')`,
        [now(), order.id]);
      if (upd.changes === 0) {
        // Already finalized: write nothing new. The one exception is an
        // order paid before invoices were issued here (a webhook-first
        // payment under the old code), which gets its missing invoice now
        // -- issueInvoice is a no-op when the invoice exists.
        const current = await tx.q1('SELECT * FROM payment_orders WHERE id = ?', [order.id]);
        if (current?.status === 'SUCCESS') await issueInvoice(tx, current);
        return { ok: true, order: current || order, alreadyFinalized: true };
      }
      await logTransaction(tx, 'SUCCESS');
      // Before anything is activated: a coupon that can no longer be
      // honoured within its limits holds the order for review instead.
      const confirm = await runConfirmHooks(db, order, tx);
      if (!confirm.ok) {
        await tx.run(`UPDATE payment_orders SET status = 'DISPUTED', updated_at = ? WHERE id = ?`, [now(), order.id]);
        const release = _releaseHandlers.get(order.subject_type);
        if (release) await release(db, order, tx);
        await track(db, { type: 'payment_held_for_review', orgId: order.org_id, data: { orderId: order.id, subjectType: order.subject_type, reason: confirm.detail || confirm.reason, source } }).catch(() => {});
        return { ok: false, reason: 'payment_held_for_review', heldForReview: true, message: confirm.message };
      }
      const handler = _activationHandlers.get(order.subject_type);
      if (handler) await handler(db, order, tx);
      // A provisional hold (e.g. a reserved capacity slot) converts
      // into the real thing the activation handler just created --
      // release it in the SAME transaction so it's never
      // double-counted against availability.
      const release = _releaseHandlers.get(order.subject_type);
      if (release) await release(db, order, tx);
      await runSuccessHooks(db, order, tx);
      // The invoice, in the same transaction: every way a payment can be
      // confirmed (browser, webhook, reconciliation) produces exactly one.
      const paid = await tx.q1('SELECT * FROM payment_orders WHERE id = ?', [order.id]);
      await issueInvoice(tx, paid, { providerPaymentId });
      await track(db, { type: 'payment_success', orgId: order.org_id, data: { orderId: order.id, subjectType: order.subject_type, amount: order.amount, currency: order.currency, source } }).catch(() => {});
      return { ok: true, order: paid, alreadyFinalized: false };
    }

    // Any non-SUCCESS status just updates the order's status -- no
    // activation. Never out of SUCCESS (a failed attempt after a captured
    // one) or out of a refund state (refunds are refunds.js's to record),
    // and never to the SAME status it is already at, so a duplicate
    // delivery of the same failure/cancellation can't fire the release
    // handler twice for one reservation.
    const upd = await tx.run(
      `UPDATE payment_orders SET status = ?, updated_at = ?
        WHERE id = ? AND status NOT IN ('SUCCESS','REFUNDED','PARTIALLY_REFUNDED', ?)`, [status, now(), order.id, status]);
    if (upd.changes > 0) await logTransaction(tx, status, { verified: false });
    if (upd.changes > 0 && ['FAILED', 'CANCELLED', 'DISPUTED'].includes(status)) {
      const release = _releaseHandlers.get(order.subject_type);
      if (release) await release(db, order, tx);
    }
    if (upd.changes > 0 && ['FAILED', 'CANCELLED', 'DISPUTED', 'EXPIRED'].includes(status)) {
      await runReleaseHooks(db, order, tx, status);
    }
    await track(db, { type: `payment_${status.toLowerCase()}`, orgId: order.org_id, data: { orderId: order.id, subjectType: order.subject_type, source } }).catch(() => {});
    return { ok: true, order, alreadyFinalized: false };
  });
}
