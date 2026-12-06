// ============================================================
// ORG SUBSCRIPTION LIFECYCLE — the gym's OWN SaaS subscription to SK OS.
//
// No cron/scheduled-job infrastructure exists in this codebase (checked
// before writing this), so expiry is a LAZY check: getOrgBillingSnapshot
// below is the one place that resolves "is this org's subscription
// actually still active" by comparing end_date to now every time it's
// read, and persists the EXPIRED transition the first time it notices
// one rather than leaving it to silently drift (a subsequent read
// short-circuits on the already-updated status). Every route that needs
// to know "is this gym allowed to do X" calls this function -- nothing
// else re-derives subscription state independently.
// ============================================================

import { id, now } from '../../ids.js';
import { registerActivationHandler } from '../payments/paymentActivation.js';
import { notifyOwners } from './notifications.js';
import { track } from '../events.js';
import { invalidateGymAccessCache, inTrial, GYM_TRIAL_SEATS } from './gymAccess.js';

/**
 * TOTAL PURCHASED CAPACITY / ACTIVE CLIENTS / AVAILABLE CAPACITY are
 * kept explicitly separate per the spec ("this prevents billing/
 * accounting confusion") -- purchased capacity is what the org paid
 * for (current subscription + any add-ons against it); active clients
 * is a live COUNT of clients table rows for this org; available is
 * simply purchased minus active. A client leaving does NOT free a
 * purchased slot on its own (spec: never automatically restore
 * capacity) -- it only reduces the ACTIVE count, which increases
 * available capacity as a natural side effect of the subtraction, not
 * because anything was "given back".
 */
export async function getOrgBillingSnapshot(db, orgId) {
  const billingState = await db.q1('SELECT * FROM org_billing_state WHERE org_id = ?', [orgId]);
  let subscription = await db.q1(
    `SELECT * FROM org_subscriptions WHERE org_id = ? AND status = 'ACTIVE' ORDER BY created_at DESC LIMIT 1`, [orgId]);

  if (subscription && subscription.end_date && Date.parse(subscription.end_date) <= Date.now()) {
    await db.run(`UPDATE org_subscriptions SET status = 'EXPIRED', updated_at = ? WHERE id = ?`, [now(), subscription.id]);
    await db.run(`UPDATE org_billing_state SET status = 'EXPIRED', updated_at = ? WHERE org_id = ?`, [now(), orgId]);
    subscription = { ...subscription, status: 'EXPIRED' };
    await track(db, { type: 'org_subscription_expired', orgId, data: { subscriptionId: subscription.id } }).catch(() => {});
  }

  // A FULLY refunded capacity add-on purchase no longer counts toward
  // purchased capacity -- joined through payment_orders rather than a
  // status column of its own on org_capacity_purchases (there isn't
  // one, and doesn't need to be: the refund is already the single
  // source of truth for "did this purchase actually happen"). A
  // PARTIAL refund is deliberately NOT excluded here, mirroring the
  // exact same rule refunds.js applies to client memberships: a
  // partial refund is a goodwill/price adjustment, not grounds to take
  // capacity away that a client may already be occupying.
  const addonRows = subscription
    ? await db.q(
        `SELECT COALESCE(SUM(ocp.increment), 0) AS total
           FROM org_capacity_purchases ocp
           LEFT JOIN payment_orders po ON po.id = ocp.payment_order_id
          WHERE ocp.subscription_id = ? AND (po.status IS NULL OR po.status != 'REFUNDED')`, [subscription.id])
    : [{ total: 0 }];
  // Number(...) is load-bearing, not defensive: Postgres reports SUM()/
  // COUNT() as `bigint`, and the `pg` driver deliberately returns bigint
  // values as STRINGS (not numbers) to avoid silently losing precision
  // beyond 2^53 -- SQLite's driver returns real numbers for the exact
  // same query, so this was invisible in every local/test run and only
  // surfaced against a real Postgres deployment. Without this, `+` on a
  // number and that string is JS string CONCATENATION, not addition --
  // 75 + "0" produced the string "750", not the number 75 (caught live:
  // a fresh 75-capacity purchase showed as "PURCHASED CAPACITY 750" and
  // blocked QR generation from a stale/loading availableCapacity of 0
  // in the frontend before this fetch even resolved -- see
  // EnterpriseQR.jsx's own fix for that half of it).
  // A gym in its free trial has GYM_TRIAL_SEATS member seats and no
  // package; the package's capacity replaces them once it is paid for.
  const trial = inTrial(billingState, subscription?.status === 'ACTIVE')
    ? { endsAt: billingState.trial_ends_at, seats: GYM_TRIAL_SEATS }
    : null;
  const purchasedCapacity = trial
    ? GYM_TRIAL_SEATS
    : (subscription?.client_capacity || 0) + Number(addonRows[0]?.total || 0);
  const activeClientsRow = await db.q1(`SELECT COUNT(*) AS n FROM clients WHERE org_id = ?`, [orgId]);
  const activeClients = Number(activeClientsRow?.n || 0);
  const reservedSlots = billingState?.reserved_slots || 0;

  /* A LIVE SUBSCRIPTION IS THE TRUTH; org_billing_state IS A CACHE.
   *
   * The two are written in separate steps, so they drift: this gym had an
   * ACTIVE subscription with 75 seats running to 2027 while its
   * billing_state row still said SETUP, and the Enterprise screen -- which
   * gates on that field alone -- greeted a gym with 26 paying clients,
   * three trainers and eight lakh of recorded revenue with "Let's get your
   * gym set up. Start setup." Not merely wrong: the button leads to an
   * onboarding wizard for a gym that finished onboarding in August.
   *
   * Deriving from the subscription makes the cache unable to lie in the
   * direction that locks a paying customer out of their own product. The
   * row is healed on the way past, so the drift is corrected rather than
   * routed around forever -- best-effort, because reporting the right
   * status matters more than persisting it this millisecond.
   *
   * The same shape of bug as trusting subscriptions.status over its end
   * date, which reported 23 active members for a gym with 2. */
  let status = billingState?.status || 'SETUP';

  /* The expiry branch above writes EXPIRED to both tables -- but
     `billingState` was read BEFORE it ran, so this function went on to
     report the stale ACTIVE it had loaded a few lines earlier. A gym
     whose package ran out therefore kept full access for the whole of
     the request that expired it, and every screen reading this snapshot
     was told it was live. Pre-existing, and surfaced only by asking what
     happens on the day a subscription ends. */
  if (subscription && subscription.status === 'EXPIRED') status = 'EXPIRED';

  if (subscription && subscription.status === 'ACTIVE' && status !== 'ACTIVE') {
    status = 'ACTIVE';
    await db.run(`UPDATE org_billing_state SET status = 'ACTIVE', updated_at = ? WHERE org_id = ?`, [now(), orgId])
      .catch(() => {});
  }

  return {
    status,
    subscription,
    trial,
    purchasedCapacity,
    activeClients,
    reservedSlots,
    // reservedSlots (in-flight, unresolved client joins -- see
    // reserveCapacitySlot below) counts against availability the same
    // as an active client does, so a second QR scan or a second join
    // racing the first can't see room that's already spoken for.
    availableCapacity: Math.max(0, purchasedCapacity - activeClients - reservedSlots),
  };
}

/**
 * Atomically claims ONE capacity slot for an in-flight client join, as
 * a SINGLE conditional UPDATE -- the same "guard in the WHERE clause,
 * check rows-affected" pattern as enrollmentToken.js's consume. This is
 * what actually closes the race two simultaneous joins would otherwise
 * hit: computing availableCapacity via a plain SELECT and THEN issuing
 * a separate write has a gap between the two where another request's
 * own SELECT can read the same still-available count before either has
 * written anything (proven by test/enterpriseFlow.test.js's explicit
 * concurrent-join race test). Folding the capacity arithmetic into the
 * UPDATE's own WHERE clause means the read and the write happen as one
 * atomic statement, so a second concurrent UPDATE re-evaluates the
 * WHERE clause against the FIRST one's already-committed effect rather
 * than a stale snapshot. Returns true iff a slot was actually claimed.
 */
export async function reserveCapacitySlot(db, orgId) {
  // Two ways to have a seat, both inside the one atomic UPDATE: a paid
  // package's capacity (status ACTIVE), or the free trial's
  // GYM_TRIAL_SEATS (unpaid, trial not over, no ACTIVE package -- the same
  // test as gymAccess.js's inTrial). trial_ends_at and the clock are both
  // toISOString() text, so comparing them as text compares the times.
  const nowIso = now();
  const result = await db.run(
    `UPDATE org_billing_state
     SET reserved_slots = reserved_slots + 1, updated_at = ?
     WHERE org_id = ?
       AND (
         (status = 'ACTIVE'
          AND (
            COALESCE((
              SELECT os.client_capacity + COALESCE((
                SELECT SUM(ocp.increment) FROM org_capacity_purchases ocp
                LEFT JOIN payment_orders po ON po.id = ocp.payment_order_id
                WHERE ocp.subscription_id = os.id AND (po.status IS NULL OR po.status != 'REFUNDED')
              ), 0)
              FROM org_subscriptions os
              WHERE os.org_id = org_billing_state.org_id AND os.status = 'ACTIVE'
              ORDER BY os.created_at DESC LIMIT 1
            ), 0)
            - (SELECT COUNT(*) FROM clients c WHERE c.org_id = org_billing_state.org_id)
            - reserved_slots
          ) > 0)
         OR
         (status IN ('SETUP', 'PAYMENT_PENDING')
          AND trial_ends_at IS NOT NULL AND trial_ends_at > ?
          AND NOT EXISTS (SELECT 1 FROM org_subscriptions os WHERE os.org_id = org_billing_state.org_id AND os.status = 'ACTIVE')
          AND (?
            - (SELECT COUNT(*) FROM clients c WHERE c.org_id = org_billing_state.org_id)
            - reserved_slots
          ) > 0)
       )`,
    [nowIso, orgId, nowIso, GYM_TRIAL_SEATS]);
  return result.changes === 1;
}

/**
 * Releases a previously-claimed slot -- called exactly once per
 * reservation, either when the payment that would have consumed it
 * definitively fails/cancels (the slot goes back to the pool for a
 * future join) or when it succeeds (the slot converts into a real
 * `clients` row inside the SAME activation transaction, so the
 * reservation must be released in that same moment or it would be
 * double-counted against availableCapacity forever). Floored at 0 via
 * the WHERE guard so a stray extra call is a harmless no-op, never a
 * negative counter.
 */
export async function releaseCapacitySlot(db, orgId) {
  await db.run(
    `UPDATE org_billing_state SET reserved_slots = reserved_slots - 1, updated_at = ? WHERE org_id = ? AND reserved_slots > 0`,
    [now(), orgId]);
}

export async function getActiveTrainerCount(db, orgId) {
  const row = await db.q1(`SELECT COUNT(*) AS n FROM trainers WHERE org_id = ? AND status = 'ACTIVE'`, [orgId]);
  // See getOrgBillingSnapshot's comment above -- Postgres COUNT() comes
  // back as a bigint string via the pg driver ("0", "1", ...), and "0"
  // is a TRUTHY string in JS, so the old `row?.n || 0` fallback never
  // even fired -- it returned the STRING "0" straight through.
  return Number(row?.n || 0);
}

/**
 * ORG_PACKAGE activation -- registered with paymentActivation.js, called
 * inside the SAME transaction that marks the payment_order SUCCESS. The
 * order's subject_id is an org_subscriptions.id already inserted in
 * PENDING_PAYMENT status at order-creation time (see enterprise.js);
 * this just flips it ACTIVE and stamps real start/end dates, computed
 * from the org_subscriptions.package_id's duration_days (never a
 * default -- see the caller's own resolution).
 */
/**
 * Activates a PENDING_PAYMENT org_subscriptions row: supersedes any
 * other row still ACTIVE for the org (an upgrade/downgrade/renewal
 * purchase mid-cycle -- history is preserved, never deleted), stamps
 * real start/end dates from the package's duration, flips the org's
 * billing state to ACTIVE. Shared by two callers: the ORG_PACKAGE
 * activation handler below (a real payment just succeeded) and
 * enterprise.js's zero-amount quote path (a downgrade fully covered by
 * unused credit has nothing to charge, so there's no payment_order to
 * activate FROM -- but the actual state change is identical, so it
 * must not be reimplemented a second time).
 */
export async function activateOrgSubscription(db, tx, { orgId, subscriptionId }) {
  const subscription = await tx.q1('SELECT * FROM org_subscriptions WHERE id = ?', [subscriptionId]);
  if (!subscription) return null; // defensive -- should be unreachable if the caller's own order/quote creation is correct
  const pkg = await tx.q1('SELECT * FROM sk_packages WHERE id = ?', [subscription.package_id]);
  const startDate = now();
  const durationMs = (pkg?.duration_days || 365) * 86_400_000;

  /* RENEWING EARLY ADDS TIME; IT DOES NOT REPLACE IT. A same-capacity
     purchase while the current period is still running is a renewal, and
     it carries no credit for the unused time (an upgrade's quote does, so
     an upgrade rightly starts its period today). Counting from today would
     charge a full year and quietly delete whatever was left of the old
     one. Capacity includes add-ons, because that is what the renewal is
     priced on and what the gym has now. */
  let periodFrom = Date.now();
  const running = await tx.q1(
    `SELECT id, client_capacity, end_date FROM org_subscriptions
      WHERE org_id = ? AND status = 'ACTIVE' AND id != ? ORDER BY created_at DESC LIMIT 1`,
    [orgId, subscription.id]);
  if (running && Date.parse(running.end_date) > periodFrom) {
    const addons = await tx.q1(
      `SELECT COALESCE(SUM(ocp.increment), 0) AS total
         FROM org_capacity_purchases ocp
         LEFT JOIN payment_orders po ON po.id = ocp.payment_order_id
        WHERE ocp.subscription_id = ? AND (po.status IS NULL OR po.status != 'REFUNDED')`, [running.id]);
    const runningCapacity = Number(running.client_capacity) + Number(addons?.total || 0);
    if (Number(subscription.client_capacity) === runningCapacity) periodFrom = Date.parse(running.end_date);
  }
  const endDate = new Date(periodFrom + durationMs).toISOString();

  await tx.run(`UPDATE org_subscriptions SET status = 'SUPERSEDED', updated_at = ? WHERE org_id = ? AND status = 'ACTIVE' AND id != ?`,
    [now(), orgId, subscription.id]);
  await tx.run(`UPDATE org_subscriptions SET status = 'ACTIVE', start_date = ?, end_date = ?, updated_at = ? WHERE id = ?`,
    [startDate, endDate, now(), subscription.id]);
  await tx.run(`UPDATE org_billing_state SET status = 'ACTIVE', updated_at = ? WHERE org_id = ?`, [now(), orgId]);
  // Paid: the gym paywall lets everyone in on their next request. (The
  // verify route clears it again once the transaction has committed; this
  // covers the webhook, which may be the only confirmation that arrives.)
  invalidateGymAccessCache(orgId);

  await notifyOwners(db, orgId, {
    type: 'gym_package_activated',
    title: 'Your Barbell package is active',
    body: `${subscription.client_capacity} client capacity, active until ${endDate.slice(0, 10)}.`,
    data: { subscriptionId: subscription.id },
  });
  return tx.q1('SELECT * FROM org_subscriptions WHERE id = ?', [subscription.id]);
}

registerActivationHandler('ORG_PACKAGE', async (db, order, tx) => {
  await activateOrgSubscription(db, tx, { orgId: order.org_id, subscriptionId: order.subject_id });
});

/**
 * ORG_CAPACITY_ADDON activation -- the subject_id is an
 * org_capacity_purchases.id already inserted (amount/capacity locked
 * at order-creation time); this just confirms it happened. Capacity
 * math itself (getOrgBillingSnapshot's SUM over org_capacity_purchases)
 * doesn't need a separate "apply" step -- a capacity_purchases row
 * existing IS the applied state, so there's nothing else to flip here
 * besides notifying the owner.
 */
registerActivationHandler('ORG_CAPACITY_ADDON', async (db, order, tx) => {
  const purchase = await tx.q1('SELECT * FROM org_capacity_purchases WHERE id = ?', [order.subject_id]);
  if (!purchase) return;
  await notifyOwners(db, order.org_id, {
    type: 'gym_capacity_purchased',
    title: `+${purchase.increment} client capacity added`,
    data: { purchaseId: purchase.id },
  });
});

/**
 * Creates the NEXT org_subscriptions row for a renewal or an upgrade --
 * always a NEW row (never mutates the current one in place), so
 * history/invoices for the OLD period are untouched. Returns the new
 * (PENDING_PAYMENT) row; the caller creates a payment_order against it
 * exactly like the initial purchase.
 */
export async function createPendingOrgSubscription(db, { orgId, packageId, clientCapacity, price, currency }) {
  const subId = id('osub');
  const nowIso = now();
  await db.run(
    `INSERT INTO org_subscriptions (id, org_id, package_id, client_capacity, price, currency, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 'PENDING_PAYMENT', ?, ?)`,
    [subId, orgId, packageId, clientCapacity, price, currency, nowIso, nowIso]);
  return db.q1('SELECT * FROM org_subscriptions WHERE id = ?', [subId]);
}

export async function createPendingCapacityPurchase(db, { orgId, subscriptionId, addonId, increment, price, currency }) {
  const purchaseId = id('ocap');
  await db.run(
    `INSERT INTO org_capacity_purchases (id, org_id, subscription_id, addon_id, increment, price, currency, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    [purchaseId, orgId, subscriptionId, addonId, increment, price, currency, now()]);
  return db.q1('SELECT * FROM org_capacity_purchases WHERE id = ?', [purchaseId]);
}
