// ============================================================
// SECURITY EVENTS (2026-12 security hardening; OWASP ASVS V7).
//
// Until now nothing recorded who signed in, who failed to, or when a
// password changed: an account takeover, or a credential-stuffing run
// against every member of a gym, left no trace anywhere. These go into the
// existing `events` table (no migration) under a fixed set of `security.*`
// types, so they can be counted and investigated afterwards.
//
// What is stored, and what is not:
//   * the user id when there is an account; never the email address typed
//   * the network the request came from (IPv4 /24, IPv6 /48), not the full
//     address: enough to see "40 failures from one network", not enough to
//     point at one household (DPDP: collect the minimum)
//   * the kind of client (android / ios / web / other), not the full
//     user-agent string
//   * never a password, a token, or a reset link
//
// Recording never throws and never changes a response. It is not awaited
// on the sign-in path: a failed sign-in for a real account and for an
// unknown email are both recorded the same way (the unknown one without a
// user id), so neither the write nor its timing says which emails exist.
// ============================================================
import net from 'node:net';
import { track } from './events.js';

export const SECURITY_EVENT = Object.freeze({
  LOGIN_SUCCEEDED: 'security.login_succeeded',
  LOGIN_FAILED: 'security.login_failed',
  ACCOUNT_SLOWED: 'security.account_slowdown_started',
  PASSWORD_CHANGED: 'security.password_changed',
  PASSWORD_CHANGE_REFUSED: 'security.password_change_refused',
  PASSWORD_RESET_REQUESTED: 'security.password_reset_requested',
  PASSWORD_RESET: 'security.password_reset',
  // Two-step sign-in (A-12).
  MFA_ENABLED: 'security.mfa_enabled',
  MFA_DISABLED: 'security.mfa_disabled',
  MFA_FAILED: 'security.mfa_failed',
  MFA_RECOVERY_USED: 'security.mfa_recovery_code_used',
  MFA_RECOVERY_REGENERATED: 'security.mfa_recovery_codes_regenerated',
  MFA_RESET_BY_ADMIN: 'security.mfa_reset_by_admin',
  MFA_LOCKED: 'security.mfa_locked',
  MFA_RESET_REFUSED: 'security.mfa_reset_refused',
});
export const SECURITY_EVENT_TYPES = Object.values(SECURITY_EVENT);

/** '203.0.113.7' -> '203.0.113.0/24'; '2001:db8:1:2::9' -> '2001:db8:1::/48'. */
export function networkPrefix(ip) {
  let a = String(ip || '').trim();
  if (a.startsWith('::ffff:') && net.isIPv4(a.slice(7))) a = a.slice(7);
  if (net.isIPv4(a)) return `${a.split('.').slice(0, 3).join('.')}.0/24`;
  if (net.isIPv6(a)) {
    // Expand '::' so the first three groups are the real first three.
    const [head, tail = ''] = a.toLowerCase().split('::');
    const h = head ? head.split(':') : [];
    const t = tail ? tail.split(':') : [];
    const groups = a.includes('::') ? [...h, ...Array(8 - h.length - t.length).fill('0'), ...t] : h;
    return `${groups.slice(0, 3).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/48`;
  }
  return 'unknown';
}

/** A coarse client kind from the user agent; the string itself is not kept. */
export function clientKind(userAgent) {
  const ua = String(userAgent || '');
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Mozilla\//.test(ua)) return 'web';
  return ua ? 'other' : 'none';
}

/**
 * Record a security event. Never throws; returns the write's promise so a
 * test can wait for it, but the auth routes do not.
 */
export function securityEvent(db, type, { req, userId = null, orgId = null, data = {} } = {}) {
  if (!SECURITY_EVENT_TYPES.includes(type)) return Promise.resolve();
  const ip = req ? (req.ip || req.socket?.remoteAddress) : null;
  const ua = req?.get ? req.get('user-agent') : req?.headers?.['user-agent'];
  return track(db, {
    type, orgId, userId,
    data: { ...data, net: networkPrefix(ip), client: clientKind(ua) },
  }).catch(() => {});
}

/**
 * The last `hours` of security events, counted -- for System Health.
 * Counts only: no user ids, no networks leave this function except the
 * busiest failing networks, as prefixes.
 */
export async function securitySummary(db, { now = Date.now(), hours = 24 } = {}) {
  const since = new Date(now - hours * 3_600_000).toISOString();
  const placeholders = SECURITY_EVENT_TYPES.map(() => '?').join(',');
  const counts = Object.fromEntries(SECURITY_EVENT_TYPES.map((t) => [t, 0]));
  try {
    const rows = await db.q(
      `SELECT type, COUNT(*) AS n FROM events WHERE type IN (${placeholders}) AND created_at >= ? GROUP BY type`,
      [...SECURITY_EVENT_TYPES, since]);
    for (const r of rows) counts[r.type] = Number(r.n);
    const failures = await db.q(
      `SELECT data_json, user_id FROM events WHERE type = ? AND created_at >= ? ORDER BY created_at DESC LIMIT 5000`,
      [SECURITY_EVENT.LOGIN_FAILED, since]);
    const byNet = new Map();
    const accounts = new Set();
    let unknownAccount = 0;
    for (const f of failures) {
      let d = {};
      try { d = JSON.parse(f.data_json || '{}'); } catch { /* skip */ }
      byNet.set(d.net || 'unknown', (byNet.get(d.net || 'unknown') || 0) + 1);
      if (f.user_id) accounts.add(f.user_id); else unknownAccount += 1;
    }
    const topFailingNetworks = [...byNet.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5)
      .map(([network, failed]) => ({ network, failed }));
    return {
      windowHours: hours,
      counts,
      failedSignIns: counts[SECURITY_EVENT.LOGIN_FAILED],
      accountsWithFailures: accounts.size,
      failuresForUnknownEmails: unknownAccount,
      slowdownsStarted: counts[SECURITY_EVENT.ACCOUNT_SLOWED],
      topFailingNetworks,
      available: true,
    };
  } catch (e) {
    return { windowHours: hours, counts, available: false, error: 'events table unreadable' };
  }
}
