// ============================================================
// MEMBERSHIP → DOOR ACCESS.
//
// When a membership lapses, the door should stop opening. That sentence
// hides three separate facts, and the design keeps them separate because
// collapsing any two of them is how an owner gets misled:
//
//   desired_access   what Barbell thinks this person's access SHOULD be,
//                    from their membership (or a human override).
//   access_status    what we know the DEVICE has been told -- ALLOWED or
//                    DENIED when a push succeeded, or why we could not
//                    say: PENDING_SYNC, SYNC_FAILED, NOT_SUPPORTED,
//                    MANUAL_REVIEW.
//   the door itself  which we never observe directly.
//
// RULES THIS FILE HOLDS TO:
//
//   * A failed push changes nothing at the door, so it must not be shown
//     as a revocation. The member stays whatever the device last had, the
//     row says SYNC_FAILED, and the next evaluation retries. The spec's
//     "do not revoke access solely because of a temporary network
//     failure" is satisfied by construction: a network failure cannot
//     revoke anything, because revoking IS the push.
//
//   * When the provider cannot be updated from SK OS (most door systems
//     today), the row says NOT_SUPPORTED and the owner is told plainly
//     that a lapsed member must be removed at the device by hand. We do
//     not pretend to enforce what we cannot reach.
//
//   * Lapse is judged by DATES, with a grace period. A subscription row
//     whose status still says 'active' but whose end date has passed is
//     lapsed -- the same rule the rest of this codebase learned the hard
//     way (see gymPulse.js: nothing in the app expires a subscription, so
//     the status column alone is not evidence).
//
//   * Staff (a mapping with no client row) are not membership-gated.
//
//   * A human override beats the rule, and records who, when and why.
// ============================================================
import { getProvider, effectiveCapabilities } from './providers/index.js';
import { writeAudit } from './audit.js';
import { dayKey, DEFAULT_TZ } from '../../utils/time.js';
import { ensureCommand, processDueCommands, accessStateFrom } from './essl/commands.js';
import { providerTrafficAllowed } from './essl/feature.js';
import { membershipSourceOf, currentSubscription } from './essl/validity.js';
import { isIsoDate } from './essl/formats.js';

/**
 * For providers that route changes through the device command queue
 * (eBioServerNew): make the queue say what this person's access should be
 * on every terminal of the connection, send what is due, and report what
 * is KNOWN -- which for eBioServer is at best "sent", never "applied".
 *
 * Restoring access is only ever a reply to a block Barbell itself sent.
 * Every member starts unblocked at the terminal, so an UNBLOCK for
 * someone Barbell never blocked would be hundreds of pointless commands
 * on the first evaluation of a gym.
 */
async function syncThroughQueue(db, { mapping, provider, config, caps, desired, actorUserId, now }) {
  const devices = caps.supportsAccessPermissionSync
    ? await db.q(
      "SELECT id FROM access_devices WHERE org_id = ? AND provider_id = ? AND status = 'ACTIVE' ORDER BY created_at",
      [mapping.org_id, provider.id])
    : [];
  if (caps.supportsAccessPermissionSync && !devices.length) {
    return { accessStatus: 'NOT_SUPPORTED', syncStatus: 'NEVER', syncError: null, sentNow: false,
      message: 'Register this connection\'s terminals under Devices so Barbell knows where to send access changes.' };
  }
  const op = desired === 'DENIED' ? 'BLOCK' : 'UNBLOCK';
  const latest = [];
  for (const d of devices) {
    if (op === 'UNBLOCK') {
      const prior = await db.q1(
        `SELECT operation, status FROM access_device_commands
          WHERE org_id = ? AND provider_id = ? AND mapping_id = ? AND device_id = ? AND operation IN ('BLOCK','UNBLOCK')
          ORDER BY created_at DESC, id DESC LIMIT 1`, [mapping.org_id, provider.id, mapping.id, d.id]);
      if (!prior || (prior.operation === 'BLOCK' && ['SUPERSEDED', 'CANCELLED', 'EXPIRED'].includes(prior.status))) continue;
      if (prior.operation === 'BLOCK' && prior.status === 'FAILED') continue;   // never reached the terminal
    }
    const { command } = await ensureCommand(db, {
      orgId: mapping.org_id, providerId: provider.id, deviceId: d.id, mappingId: mapping.id,
      externalUserId: mapping.external_user_id, operation: op, actorUserId, now: now.getTime(),
    });
    latest.push(command);
  }

  // Barbell-owned expiry, pushed as the terminal's own validity window --
  // which the terminal enforces itself, even with the internet down.
  if (caps.supportsValidityWrite && mapping.client_id && membershipSourceOf(config) === 'barbell') {
    const sub = await currentSubscription(db, mapping.org_id, mapping.client_id);
    const from = String(sub?.start_date || '').slice(0, 10);
    const to = String(sub?.end_date || '').slice(0, 10);
    if (sub && isIsoDate(from) && isIsoDate(to) && from <= to) {
      const user = await db.q1('SELECT name FROM users WHERE id = ?', [mapping.user_id]);
      await ensureCommand(db, {
        orgId: mapping.org_id, providerId: provider.id, deviceId: null, mappingId: mapping.id,
        externalUserId: mapping.external_user_id, operation: 'SET_VALIDITY',
        payload: { from, to, name: user?.name || null }, actorUserId, now: now.getTime(),
      });
    }
  }

  const before = await db.q('SELECT id FROM access_device_commands WHERE org_id = ? AND mapping_id = ? AND status = ?',
    [mapping.org_id, mapping.id, 'REQUESTED']);
  await processDueCommands(db, mapping.org_id, { mappingId: mapping.id, limit: devices.length + 1, now: now.getTime() });
  const fresh = [];
  for (const c of latest) fresh.push(await db.q1('SELECT * FROM access_device_commands WHERE id = ?', [c.id]));
  const wasWaiting = new Set(before.map((b) => b.id));
  const sentNow = fresh.some((c) => c && wasWaiting.has(c.id) && ['SENT', 'ACKNOWLEDGED'].includes(c.status));

  if (!caps.supportsAccessPermissionSync) {
    // Validity push only: door access itself is not changed from Barbell.
    return { accessStatus: 'NOT_SUPPORTED', syncStatus: 'NEVER', syncError: null, sentNow: false,
      message: desired === 'DENIED' ? 'Block / unblock is off for this connection. Remove this person at the device, or rely on the expiry date sent to eBioServer.' : null };
  }
  if (!fresh.length) {
    // Allowed, and Barbell never restricted them: nothing was sent, and
    // the row says so rather than claiming a confirmed "allowed".
    return { accessStatus: 'ALLOWED', syncStatus: 'NEVER', syncError: null, sentNow: false, message: null };
  }
  const state = accessStateFrom(fresh.filter(Boolean), desired);
  return { ...state, sentNow };
}

const nowIso = () => new Date().toISOString();
const safeParse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

/* Lifecycle states that end access regardless of dates -- taken from the
   actual CHECK on subscriptions.lifecycle_status (init-db.js), not from
   what the states might be called. A first draft listed FROZEN and
   BLOCKED, which that column cannot hold, and missed PAUSED -- so a
   paused membership would have kept its door access. */
const BLOCKING_LIFECYCLE = new Set([
  'PAUSED', 'SUSPENDED', 'EXPIRED', 'CANCELLED', 'REFUND_PENDING', 'REFUNDED', 'TRANSFERRED',
]);

/** YYYY-MM-DD, `days` before `from`, in the GYM's calendar.
 *
 * end_date is a local date somebody typed; deriving the cutoff from the
 * UTC date compared two different calendars. West of UTC that revoked a
 * member's door access up to a day early -- the turnstile refusing
 * someone whose membership still had a day left on it. */
function dayMinus(from, days, tz) {
  return dayKey(new Date(from.getTime() - days * 86400000), tz);
}

/**
 * Does this client hold a membership that should open the door today?
 *
 * 'overdue' counts as active: an overdue PAYMENT is a billing problem the
 * gym handles at the desk, not a reason for the turnstile to refuse
 * someone mid-contract. The end date, plus grace, is what ends access.
 */
export async function membershipAllowsAccess(db, { orgId, clientId, graceDays = 3, now = new Date(), tz = DEFAULT_TZ }) {
  const cutoff = dayMinus(now, Math.max(0, graceDays), tz);
  const rows = await db.q(
    `SELECT status, end_date, lifecycle_status FROM subscriptions
      WHERE org_id = ? AND client_id = ? AND status IN ('active','overdue')`, [orgId, clientId]);
  return rows.some((r) => {
    if (r.lifecycle_status && BLOCKING_LIFECYCLE.has(String(r.lifecycle_status).toUpperCase())) return false;
    if (!r.end_date) return true;
    return String(r.end_date).slice(0, 10) >= cutoff;
  });
}

export async function desiredAccessFor(db, mapping, { graceDays, now, tz = DEFAULT_TZ }) {
  if (mapping.override_access) return { desired: mapping.override_access, reason: 'override' };
  if (!mapping.client_id) return { desired: 'ALLOWED', reason: 'staff' };
  const ok = await membershipAllowsAccess(db, { orgId: mapping.org_id, clientId: mapping.client_id, graceDays, now, tz });
  return { desired: ok ? 'ALLOWED' : 'DENIED', reason: ok ? 'membership_active' : 'membership_lapsed' };
}

/**
 * Bring one mapping into line with what it should be.
 *
 * Returns { desired, accessStatus, pushed, changed, message }.
 */
export async function syncMapping(db, mapping, { settings = {}, actorUserId = null, now = new Date(), force = false, tz = DEFAULT_TZ } = {}) {
  const graceDays = Number.isFinite(Number(settings.access_grace_days)) ? Number(settings.access_grace_days) : 3;
  const syncEnabled = settings.access_sync_enabled !== 0;
  const { desired, reason } = await desiredAccessFor(db, mapping, { graceDays, now, tz });

  const provider = mapping.provider_id
    ? await db.q1('SELECT * FROM access_providers WHERE id = ? AND org_id = ?', [mapping.provider_id, mapping.org_id])
    : null;
  const config = safeParse(provider?.config_json) || {};
  const adapter = provider ? getProvider(provider.provider_key) : null;
  const caps = effectiveCapabilities(adapter, config);
  const pushable = !!adapter && provider.status !== 'DISABLED' && caps.supportsAccessPermissionSync;
  // Queue-based providers may carry block/unblock, a validity window, or
  // both -- each switched on separately by the owner.
  const queueable = !!adapter?.commandQueue && provider.status !== 'DISABLED'
    && (caps.supportsAccessPermissionSync || caps.supportsValidityWrite);

  let accessStatus = mapping.access_status;
  let syncStatus = mapping.sync_status;
  let syncError = mapping.sync_error;
  let pushed = false;
  let message = null;

  // The device already has what it should: nothing to push unless forced.
  const deviceHasDesired = mapping.access_status === desired && mapping.sync_status === 'OK';

  if (queueable && !providerTrafficAllowed(provider)) {
    // Rollout gate off for this gym: say so; change nothing at the door.
    accessStatus = 'MANUAL_REVIEW';
    message = 'eBioServer access control is not switched on for this gym yet.';
  } else if (queueable && syncEnabled) {
    const q = await syncThroughQueue(db, { mapping, provider, config, caps, desired, actorUserId, now });
    accessStatus = q.accessStatus; syncStatus = q.syncStatus; syncError = q.syncError;
    message = q.message; pushed = q.sentNow;
  } else if (!pushable) {
    accessStatus = 'NOT_SUPPORTED';
    syncStatus = 'NEVER';
    message = desired === 'DENIED'
      ? 'This connection cannot be updated from Barbell. Remove this person at the device.'
      : null;
  } else if (!syncEnabled) {
    // Automatic sync is off: say what SHOULD happen, do not do it.
    if (!deviceHasDesired) { accessStatus = 'MANUAL_REVIEW'; message = 'Automatic access sync is off for this gym.'; }
  } else if (!deviceHasDesired || force) {
    try {
      const res = await adapter.updateAccessPermission(
        { db, orgId: mapping.org_id, provider: { ...provider, config } },
        { externalUserId: mapping.external_user_id, allowed: desired === 'ALLOWED' });
      if (res?.ok) {
        accessStatus = desired; syncStatus = 'OK'; syncError = null; pushed = true;
        message = res.message || null;
      } else {
        // The device keeps whatever it had. SYNC_FAILED says so.
        accessStatus = 'SYNC_FAILED'; syncStatus = 'FAILED';
        syncError = String(res?.message || 'The provider refused the update.').slice(0, 300);
        message = syncError;
      }
    } catch (e) {
      accessStatus = 'SYNC_FAILED'; syncStatus = 'FAILED';
      syncError = String(e?.message || 'Could not reach the provider.').slice(0, 300);
      message = syncError;
    }
  }

  const changed = mapping.desired_access !== desired || mapping.access_status !== accessStatus
    || mapping.sync_status !== syncStatus;

  if (changed || pushed) {
    /* Computed here rather than with `CASE WHEN ? THEN` in SQL: SQLite
       accepts an integer parameter as a boolean and Postgres rejects it
       ("argument of CASE/WHEN must be type boolean"), so the SQL version
       passed every local test and would have failed on the first
       production sync. */
    const ts = nowIso();
    const lastSyncedAt = pushed ? ts : mapping.last_synced_at;
    const revokedAt = accessStatus === 'DENIED' && pushed ? ts
      : accessStatus === 'ALLOWED' ? null : mapping.revoked_at;
    await db.run(
      `UPDATE access_member_mappings
          SET desired_access = ?, access_status = ?, sync_status = ?, sync_error = ?,
              last_synced_at = ?, revoked_at = ?, updated_at = ?
        WHERE id = ?`,
      [desired, accessStatus, syncStatus, syncError, lastSyncedAt, revokedAt, ts, mapping.id]);
  }

  // Audit only real transitions. Re-evaluating an unchanged member every
  // tick must not bury the log.
  if (mapping.desired_access !== desired || pushed || (changed && accessStatus === 'SYNC_FAILED')) {
    await writeAudit(db, {
      orgId: mapping.org_id, actorUserId,
      action: pushed ? 'access.permission.pushed' : 'access.permission.evaluated',
      entityType: 'user', entityId: mapping.user_id,
      reason,
      before: { desired: mapping.desired_access, accessStatus: mapping.access_status },
      after: { desired, accessStatus, pushed },
      result: accessStatus === 'SYNC_FAILED' ? 'FAILED' : 'OK',
    });
  }

  return { desired, accessStatus, pushed, changed, message, reason };
}

/**
 * Re-evaluate the mappings in a gym. Bounded, so it fits in a request.
 *
 * ROTATED, NOT FIXED. This used to take the first `limit` rows ordered by
 * status and updated_at -- but a row that does not change is not written,
 * so its updated_at never moves and the SAME rows came first every tick.
 * A gym with more mappings than the limit had members who were never
 * re-evaluated at all: a lapse past row 200 never ended door access, a
 * renewal never restored it. With eBioServer (whose blocks stay
 * PENDING_SYNC, unconfirmed, by design) the starvation was certain.
 *
 * Now: failed pushes still go first, but capped to a quarter of the
 * batch; the rest is the least-recently-evaluated rows; and every row
 * evaluated is stamped, so the next tick continues where this one ended.
 */
export async function evaluateOrgAccess(db, orgId, { settings = null, limit = 300, now = new Date(), actorUserId = null, tz = DEFAULT_TZ } = {}) {
  const s = settings || (await db.q1('SELECT * FROM gym_settings WHERE org_id = ?', [orgId])) || {};
  const failedCap = Math.max(1, Math.floor(limit / 4));
  const failed = await db.q(
    `SELECT * FROM access_member_mappings WHERE org_id = ? AND access_status = 'SYNC_FAILED'
      ORDER BY COALESCE(last_evaluated_at, ''), id LIMIT ?`, [orgId, failedCap]);
  const rest = await db.q(
    `SELECT * FROM access_member_mappings WHERE org_id = ? AND access_status != 'SYNC_FAILED'
      ORDER BY COALESCE(last_evaluated_at, ''), id LIMIT ?`, [orgId, Math.max(0, limit - failed.length)]);
  const mappings = [...failed, ...rest];
  const summary = { evaluated: 0, pushed: 0, failed: 0, notSupported: 0, denied: 0, changed: 0 };
  for (const m of mappings) {
    const r = await syncMapping(db, m, { settings: s, now, actorUserId, tz });
    summary.evaluated += 1;
    if (r.pushed) summary.pushed += 1;
    if (r.accessStatus === 'SYNC_FAILED') summary.failed += 1;
    if (r.accessStatus === 'NOT_SUPPORTED') summary.notSupported += 1;
    if (r.desired === 'DENIED') summary.denied += 1;
    if (r.changed) summary.changed += 1;
  }
  // One statement per 200 rows, not one per row: stamp what was evaluated.
  const stamp = now.toISOString();
  for (let i = 0; i < mappings.length; i += 200) {
    const ids = mappings.slice(i, i + 200).map((m) => m.id);
    await db.run(`UPDATE access_member_mappings SET last_evaluated_at = ? WHERE org_id = ? AND id IN (${ids.map(() => '?').join(',')})`,
      [stamp, orgId, ...ids]);
  }
  return summary;
}

/** A human decision that beats the membership rule. `access: null` clears it. */
export async function setOverride(db, { orgId, mappingId, access, reason, actorUserId, actorRole }) {
  const m = await db.q1('SELECT * FROM access_member_mappings WHERE id = ? AND org_id = ?', [mappingId, orgId]);
  if (!m) return null;
  await db.run(
    `UPDATE access_member_mappings
        SET override_access = ?, override_reason = ?, override_by = ?, override_at = ?, updated_at = ?
      WHERE id = ?`,
    [access, access ? reason : null, access ? actorUserId : null, access ? nowIso() : null, nowIso(), m.id]);
  await writeAudit(db, {
    orgId, actorUserId, actorRole,
    action: access ? 'access.permission.overridden' : 'access.permission.override_cleared',
    entityType: 'user', entityId: m.user_id, reason: reason || null,
    before: { override: m.override_access }, after: { override: access },
  });
  const fresh = await db.q1('SELECT * FROM access_member_mappings WHERE id = ?', [m.id]);
  const settings = (await db.q1('SELECT * FROM gym_settings WHERE org_id = ?', [orgId])) || {};
  return syncMapping(db, fresh, { settings, actorUserId });
}

export default { membershipAllowsAccess, desiredAccessFor, syncMapping, evaluateOrgAccess, setOverride };
