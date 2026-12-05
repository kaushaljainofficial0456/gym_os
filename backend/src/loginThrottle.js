// ============================================================
// PER-ACCOUNT LOGIN SLOW-DOWN (SEC-06, 2026-12 system audit, approved A-06).
//
// The existing guard (routes/auth.js, rateLimited/recordFailure) is keyed
// email+IP: 5 failures per minute per IP. An attacker with many IPs gets 5
// guesses per minute from EACH of them against one account. This counts
// sign-in failures per ACCOUNT, across every IP, and once an account has
// had about 20 in 15 minutes it is slowed down, not locked:
//
//   * failures 1..20       counted, nothing else (a person who mistypes a
//                          few times never notices)
//   * after the 20th       the next attempt must wait 1 s, then 2 s, 4 s,
//                          ... doubling per further failure, capped at
//                          5 minutes between attempts
//   * one attempt per gap  the first request after each opening is let
//                          through to the password check (an atomic claim
//                          in the store), so parallel requests cannot share
//                          a gap; the rest get 429 without a password check
//   * it ends              on a successful sign-in, on a password reset, or
//                          15 minutes after the last failure
//
// So the real owner can always get in: at worst they wait one gap (at most
// 5 minutes), or reset their password, which clears the slow-down. A
// sustained attack is held to about one guess per 5 minutes per account.
//
// Unknown emails are counted exactly like real ones and the gate runs
// before the account is looked up, so a 429 says nothing about whether an
// account exists. Keys hold a hash of the email, not the address.
//
// Works on whichever store rateLimit.js has (in-memory, or Upstash when
// configured): it needs only get/set/delete plus increment(), which both
// stores implement atomically. Like every limiter here it FAILS OPEN: a
// store outage must not stop everyone signing in.
// ============================================================
import crypto from 'node:crypto';
import { getRateLimitStore, noteRateLimitStoreError } from './rateLimit.js';

// Mutable only so tests can shorten the delays; production never changes it.
export const ACCOUNT_THROTTLE = {
  threshold: 20,             // failures before slowing down
  windowMs: 15 * 60_000,     // ...counted within 15 minutes of the first
  quietMs: 15 * 60_000,      // slow-down ends 15 minutes after the last failure
  baseDelayMs: 1_000,        // first gap once slowed; doubles per failure
  maxDelayMs: 5 * 60_000,    // never more than 5 minutes between attempts
};
const DEFAULTS = { ...ACCOUNT_THROTTLE };
/** Test hook: put the production values back. */
export function resetAccountThrottleConfig() { Object.assign(ACCOUNT_THROTTLE, DEFAULTS); }

const emailHash = (email) => crypto.createHash('sha256')
  .update(String(email ?? '').toLowerCase().trim()).digest('hex').slice(0, 32);
const failKey = (email) => `login-acct:fail:${emailHash(email)}`;
const slowKey = (email) => `login-acct:slow:${emailHash(email)}`;
const slotKey = (email, openingAt) => `login-acct:slot:${emailHash(email)}:${openingAt}`;
const secs = (ms) => Math.max(1, Math.ceil(ms / 1000));

/** The wait before the next attempt at a given slow-down level (0 = first). */
export function delayForLevel(level) {
  const { baseDelayMs, maxDelayMs } = ACCOUNT_THROTTLE;
  return Math.min(maxDelayMs, baseDelayMs * 2 ** Math.max(0, Math.min(Number(level) || 0, 30)));
}

// Atomic count with a window that starts at the first increment. Both real
// stores have increment(); a bare {get,set,delete} test double gets a
// get-then-set fallback, which is not atomic and exists only so it works.
async function bump(store, key, ttlMs) {
  if (typeof store.increment === 'function') return (await store.increment(key, ttlMs)).count;
  const now = Date.now();
  const rec = await store.get(key);
  const live = rec && rec.expiresAt && now < rec.expiresAt;
  const next = { count: (live ? Number(rec.count) : 0) + 1, expiresAt: live ? rec.expiresAt : now + ttlMs };
  await store.set(key, next, ttlMs);
  return next.count;
}

async function readMarker(store, email, now) {
  const m = await store.get(slowKey(email));
  return m && typeof m === 'object' && Number(m.expiresAt) > now ? m : null;
}

async function writeMarker(store, email, level, now) {
  const { quietMs } = ACCOUNT_THROTTLE;
  // expiresAt is read back here (the in-memory store ignores TTLs) and lets
  // the in-memory cleanup drop the entry; Upstash expires it by PX itself.
  const marker = { level, nextAllowedAt: now + delayForLevel(level), expiresAt: now + quietMs };
  await store.set(slowKey(email), marker, quietMs);
  return marker;
}

/**
 * Call before checking the password.
 *   { ok: true, ticket }                    check the password; hand ticket to recordAccountFailure
 *   { ok: false, retryAfterSec, waitMs }    answer 429 without checking it
 */
export async function accountLoginGate(email) {
  const now = Date.now();
  try {
    const store = getRateLimitStore();
    const marker = await readMarker(store, email, now);
    if (marker) {
      if (now < marker.nextAllowedAt) {
        const waitMs = marker.nextAllowedAt - now;
        return { ok: false, waitMs, retryAfterSec: secs(waitMs) };
      }
      // Claim this opening. Of several requests that arrive after it, only
      // the first gets count 1; the key names the opening, so each one can
      // be used exactly once even across serverless instances (Upstash).
      const nextWait = delayForLevel(Number(marker.level) + 1);
      const claimed = await bump(store, slotKey(email, marker.nextAllowedAt), Math.max(60_000, nextWait));
      if (claimed > 1) return { ok: false, waitMs: nextWait, retryAfterSec: secs(nextWait) };
      return { ok: true, ticket: { slowLevel: Number(marker.level) } };
    }
    // Counted before the password check (and cleared on success), so a
    // burst of parallel requests cannot all slip in under the threshold.
    const n = await bump(store, failKey(email), ACCOUNT_THROTTLE.windowMs);
    if (n > ACCOUNT_THROTTLE.threshold) {
      const m = await writeMarker(store, email, 0, now);
      const waitMs = m.nextAllowedAt - now;
      return { ok: false, waitMs, retryAfterSec: secs(waitMs) };
    }
    return { ok: true, ticket: { count: n } };
  } catch (e) {
    console.error('[auth] account login throttle store error, failing open:', e?.message || e);
    noteRateLimitStoreError(e);
    return { ok: true, ticket: null };
  }
}

/** After a wrong password (or unknown email). */
export async function recordAccountFailure(email, ticket) {
  if (!ticket) return;
  const now = Date.now();
  try {
    const store = getRateLimitStore();
    if (Number.isFinite(ticket.slowLevel)) await writeMarker(store, email, ticket.slowLevel + 1, now);
    else if (ticket.count >= ACCOUNT_THROTTLE.threshold) await writeMarker(store, email, 0, now);
  } catch (e) {
    console.error('[auth] account login throttle store error (recording failure), failing open:', e?.message || e);
    noteRateLimitStoreError(e);
  }
}

/** After a successful sign-in or a password reset: start from zero. */
export async function clearAccountThrottle(email) {
  try {
    const store = getRateLimitStore();
    await store.delete(failKey(email));
    await store.delete(slowKey(email));
  } catch (e) {
    console.error('[auth] account login throttle store error (clearing), non-fatal:', e?.message || e);
    noteRateLimitStoreError(e);
  }
}

/** "5 seconds", "1 second", "3 minutes" -- for the 429 message. */
export function describeWait(retryAfterSec) {
  const s = Math.max(1, Math.round(retryAfterSec));
  if (s < 60) return `${s} second${s === 1 ? '' : 's'}`;
  const m = Math.ceil(s / 60);
  return `${m} minute${m === 1 ? '' : 's'}`;
}
