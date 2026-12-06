// ============================================================
// THE GYM PAYWALL: may this gym use Barbell right now?
//
// Barbell is sold to gyms. A gym that has not paid sees one screen: "Get
// subscription" for its owner, "ask your gym owner" for everyone else.
// Paying (or the founder pressing Reactivate in the admin console) unlocks
// the whole product.
//
//   active   a paid package that has not run out, OR the console's manual
//            unlock (org_billing_state ACTIVE with no live package: pilot
//            and free gyms)
//   trial    a new gym, within GYM_TRIAL_DAYS of signing up and not yet paid
//   locked   everything else: trial over, package expired, never paid,
//            cancelled
//   open     not governed by this: not a gym (the independent-client org has
//            its own paywall, routes/plan.js), or a gym with no billing row
//            at all (see below)
//
// A GYM WITH NO BILLING ROW IS OPEN, NOT LOCKED. Gyms made before Enterprise
// onboarding, and every gym the tests seed, have no org_billing_state row;
// this has always meant "not in the billing system" (auth.js's suspension
// check reads it the same way). On deploy day the production migration
// (database/migrations/2026-12-06_gym_paywall.sql) gives every such gym a
// row with no trial, which locks it: the founder's decision was to lock
// every unpaid gym and unlock pilot gyms by hand. Gyms created after that
// always get a row (both sign-up routes write one).
//
// A LIVE PACKAGE IS THE TRUTH, the row is a cache (the same rule as
// subscriptionLifecycle.js's getOrgBillingSnapshot): a gym whose row says
// SETUP but which holds an ACTIVE, unexpired package is active. A package
// past its end date locks the gym even while the row still says ACTIVE;
// the snapshot marks both EXPIRED the next time the owner's billing screen
// reads it.
// ============================================================

export const GYM_TRIAL_DAYS = 7;
// Members a gym in its free trial can bring in by QR code before paying
// (a package's capacity replaces it from the moment it is paid for).
// Trainers are not counted: trainer seats are unlimited on every plan.
export const GYM_TRIAL_SEATS = 10;
const DAY_MS = 86_400_000;

// Is this billing row in its free trial right now? Unpaid (SETUP or
// PAYMENT_PENDING), a trial end in the future, and no ACTIVE package (a
// package's own capacity takes over; see getOrgBillingSnapshot).
export function inTrial(billingRow, hasActivePackage, nowMs = Date.now()) {
  if (!billingRow || hasActivePackage) return false;
  if (billingRow.status !== 'SETUP' && billingRow.status !== 'PAYMENT_PENDING') return false;
  const end = billingRow.trial_ends_at ? Date.parse(billingRow.trial_ends_at) : NaN;
  return end > nowMs;
}

export function trialEndsAtFrom(startMs = Date.now()) {
  return new Date(startMs + GYM_TRIAL_DAYS * DAY_MS).toISOString();
}

// Whole days left, rounded up: 6.2 days left reads "7 days", and the last
// partial day reads "1 day" until it is over.
export function daysLeft(untilIso, nowMs = Date.now()) {
  const ms = Date.parse(untilIso) - nowMs;
  return Number.isFinite(ms) && ms > 0 ? Math.ceil(ms / DAY_MS) : 0;
}

export async function resolveGymAccess(db, orgId, nowMs = Date.now()) {
  if (!orgId) return { state: 'open', reason: 'no_org' };
  const row = await db.q1(
    `SELECT o.type, b.org_id AS billing_org, b.status, b.trial_ends_at
       FROM organizations o LEFT JOIN org_billing_state b ON b.org_id = o.id
      WHERE o.id = ?`, [orgId]);
  if (!row) return { state: 'open', reason: 'no_org' };
  const sub = row.type === 'gym' && row.billing_org
    ? await db.q1(
      `SELECT end_date FROM org_subscriptions WHERE org_id = ? AND status = 'ACTIVE' ORDER BY created_at DESC LIMIT 1`,
      [orgId])
    : null;
  return decideGymAccess({ ...row, sub }, nowMs);
}

// The rule itself, on one gym's facts: { type, billing_org (null when there
// is no billing row), status, trial_ends_at, sub (the latest ACTIVE package
// as { end_date }, or null) }. The console's gym list feeds it the same
// facts from one query for every gym.
export function decideGymAccess(row, nowMs = Date.now()) {
  if (row.type !== 'gym') return { state: 'open', reason: 'not_a_gym' };
  if (!row.billing_org) return { state: 'open', reason: 'not_billed' };
  const sub = row.sub || null;
  const subEnd = sub?.end_date ? Date.parse(sub.end_date) : NaN;
  if (sub && (!sub.end_date || subEnd > nowMs)) {
    return { state: 'active', reason: 'paid', paidUntil: sub.end_date || null };
  }
  if (row.status === 'SUSPENDED') return { state: 'locked', reason: 'suspended' };
  // The console's manual unlock: ACTIVE with no package behind it.
  if (row.status === 'ACTIVE' && !sub) return { state: 'active', reason: 'manual', paidUntil: null };

  const trialEnd = row.trial_ends_at ? Date.parse(row.trial_ends_at) : NaN;
  const unpaid = row.status === 'SETUP' || row.status === 'PAYMENT_PENDING';
  if (unpaid && trialEnd > nowMs) {
    return { state: 'trial', reason: 'trial', trialEndsAt: new Date(trialEnd).toISOString() };
  }
  let reason = 'unpaid';
  if (sub || row.status === 'EXPIRED') reason = 'expired';
  else if (row.status === 'CANCELLED') reason = 'cancelled';
  else if (Number.isFinite(trialEnd)) reason = 'trial_ended';
  return { state: 'locked', reason, trialEndsAt: Number.isFinite(trialEnd) ? new Date(trialEnd).toISOString() : null };
}

// ---- per-instance cache -------------------------------------------------
// requireAuth asks on every request, so the answer is cached like the
// timezone and suspension lookups beside it. A locked answer is kept only
// briefly: on serverless, the payment may be verified on another instance,
// and an owner who has just paid must not wait a minute to get in. A trial
// is never cached past its own end.
const ACTIVE_TTL_MS = 60_000;
const LOCKED_TTL_MS = 10_000;
const cache = new Map(); // orgId -> { access, until }

function ttlFor(access, nowMs) {
  if (access.state === 'locked') return LOCKED_TTL_MS;
  if (access.state === 'trial') return Math.max(0, Math.min(ACTIVE_TTL_MS, Date.parse(access.trialEndsAt) - nowMs));
  return ACTIVE_TTL_MS;
}

export async function getGymAccessCached(db, orgId, { fresh = false } = {}) {
  const nowMs = Date.now();
  const hit = cache.get(orgId);
  if (!fresh && hit && hit.until > nowMs) return hit.access;
  const access = await resolveGymAccess(db, orgId, nowMs);
  cache.set(orgId, { access, until: nowMs + ttlFor(access, nowMs) });
  return access;
}

// After any change to a gym's billing: payment verified or confirmed by the
// webhook, console suspend/reactivate.
export function invalidateGymAccessCache(orgId) {
  if (orgId) cache.delete(orgId);
  else cache.clear();
}

// ---- what a locked gym can still reach ----------------------------------
// Only signed-in requests reach this check (it runs inside requireAuth), so
// public routes (health check, webhooks, legal pages) never meet it. Open:
// signing in and out, accepting the terms, two-step, switching to another
// gym (all /api/auth); buying a package and its invoices (not the gym's
// payout account, which is a feature); the user's own data rights
// (profile, export, account deletion); notifications and Barbell's own
// announcements. Everything else answers 402 gym_plan_required.
const OPEN_PATHS = [
  /^\/api\/auth\//,
  /^\/api\/enterprise\/(status|onboarding|packages|billing\/quote|payment\/(order|verify)|invoices)(\/|$)/,
  /^\/api\/me\/(profile|export|delete-account|announcements)(\/|$)/,
  /^\/api\/notifications(\/|$)/,
];

export function isGymAccessOpenPath(url) {
  const path = String(url || '').split('?')[0];
  return OPEN_PATHS.some((re) => re.test(path));
}

const OWNER_MESSAGE = {
  trial_ended: 'Your free trial has ended. Get a subscription to keep using Barbell.',
  expired: 'Your Barbell subscription has ended. Renew it to keep using Barbell.',
  cancelled: 'Your Barbell subscription was cancelled. Get a subscription to use Barbell again.',
  unpaid: 'Get a subscription to start using Barbell.',
};

export function gymLockedBody(access, role) {
  const owner = role === 'GYM_OWNER';
  return {
    error: 'gym_plan_required',
    message: owner
      ? (OWNER_MESSAGE[access.reason] || OWNER_MESSAGE.unpaid)
      : 'Your gym\'s Barbell subscription is not active. Ask your gym owner to renew it.',
    gymAccess: { state: 'locked', reason: access.reason, canSubscribe: owner },
  };
}

// What the app shows: the lock screen, or a trial countdown. Not a gym, a
// demo, or the platform admin: applies false and nothing is shown.
export function gymAccessView(access, role) {
  if (!access || access.state === 'open') return { applies: false, state: 'open' };
  const view = {
    applies: true,
    state: access.state,
    reason: access.reason,
    canSubscribe: role === 'GYM_OWNER',
  };
  if (access.state === 'trial') {
    view.trialEndsAt = access.trialEndsAt;
    view.trialDaysLeft = daysLeft(access.trialEndsAt);
  }
  if (access.state === 'active') view.paidUntil = access.paidUntil || null;
  return view;
}
