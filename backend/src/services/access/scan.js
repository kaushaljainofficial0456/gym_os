// ============================================================
// ONE SCAN, ONE SET OF RULES -- whatever the brand.
//
//   device -> adapter -> normalised scan -> THIS FILE -> ingest.js
//             (own protocol)               who? in or out? repeat?
//                                          lapsed?          -> visit + attendance
//
// An adapter (routes/adms.js for eSSL / ZKTeco, hikvision.js for Hikvision)
// proves a message is genuine, reads its own format, and calls processScan
// with the plain facts. It never decides entry or exit, never looks a member
// up and never writes a visit or an attendance row: a second copy of those
// rules is how eSSL gyms once got different answers from Hikvision gyms.
//
// What stays different per brand is TRUST. processScan stores the
// verificationStatus the adapter passes: 'verified' for a signed Hikvision
// connector, 'unverified' for ADMS, which cannot sign.
//
// Webhook, REST and CSV connections name the direction themselves, so they
// call ingestAccessEvent directly; its presence and attendance steps are the
// same ones used here, and an unmatched scan is reconciled here for them too.
// ============================================================
import { dayKey, getOrgTzCached } from '../../utils/time.js';
import { ingestAccessEvent, resolveMember, resumeEvent } from './ingest.js';
import { applyAccessEvent, RE_ENTRY_RECONCILE_MS } from './presence.js';
import { markPresentFromScan } from './dailyAttendance.js';
import { desiredAccessFor, syncMapping } from './membershipSync.js';
import { writeAudit } from './audit.js';

const safeParse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

/** Two scans by one member this close together are one scan. */
export const DOUBLE_SCAN_MS = 2 * 60 * 1000;
/** gym_settings.access_auto_close_hours when unset; same default and
 *  bounds as the stale-session sweep (tick.js). */
export const DEFAULT_AUTO_CLOSE_HOURS = 12;

/* Serialize processing per connection inside this process: in toggle mode
   an event's direction depends on the previous one, so two batches from
   the same gym must not interleave. (The connector sends one batch at a
   time; this protects against a retry overlapping a slow request.) */
const chains = new Map();
export function withProviderLock(providerId, fn) {
  const prev = chains.get(providerId) || Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  chains.set(providerId, next);
  next.finally(() => { if (chains.get(providerId) === next) chains.delete(providerId); }).catch(() => {});
  return next;
}

const branchClause = (branchId) => (branchId ? 'branch_id = ?' : 'branch_id IS NULL');
const branchArgs = (branchId) => (branchId ? [branchId] : []);

/* A person is their account or, for a member the gym imported who has no
   login yet, their member record. */
const personClause = ({ userId }) => (userId ? 'user_id = ?' : 'user_id IS NULL AND client_id = ?');
const personArg = ({ userId, clientId }) => userId || clientId;

async function openVisit(db, { orgId, branchId, userId, clientId }) {
  return db.q1(
    `SELECT entered_at FROM gym_presence_sessions
      WHERE org_id = ? AND ${personClause({ userId })} AND ${branchClause(branchId)} AND status = 'OPEN'`,
    [orgId, personArg({ userId, clientId }), ...branchArgs(branchId)]);
}

/** The member's last REAL scan-out at or before `at` (auto-closed and
 *  reconciled visits have no exit time and are not exits). */
async function lastExit(db, { orgId, branchId, userId, clientId, at }) {
  return db.q1(
    `SELECT exited_at FROM gym_presence_sessions
      WHERE org_id = ? AND ${personClause({ userId })} AND ${branchClause(branchId)} AND status = 'CLOSED'
        AND closure_reason = 'normal_exit' AND exited_at IS NOT NULL AND exited_at <= ?
      ORDER BY exited_at DESC LIMIT 1`,
    [orgId, personArg({ userId, clientId }), ...branchArgs(branchId), at]);
}

/** Hours after which the gym itself treats an open visit as abandoned. */
export function autoCloseHours(settings = {}) {
  const h = Number(settings.access_auto_close_hours);
  return Math.min(72, Math.max(1, Number.isFinite(h) && h > 0 ? h : DEFAULT_AUTO_CLOSE_HOURS));
}

/**
 * Is an open visit too old for the next pass to be its exit?
 *
 * Never younger than RE_ENTRY_RECONCILE_MS: that is presence.enter()'s
 * own "the exit was missed" threshold, so an ENTRY returned here always
 * closes the stale visit (as next_entry_reconciliation, exit unknown) and
 * opens the new one -- the two rules cannot disagree. Beyond that floor it
 * is stale when it is older than the gym's auto-close setting, or when it
 * began on an earlier local day (the evening visit whose exit was missed,
 * followed by the next morning's arrival). A 23:30 -> 00:30 visit at a
 * 24-hour gym stays a normal exit: it is younger than the floor.
 */
export function isStaleVisit(enteredAtIso, occurredAtIso, { tz, settings = {} } = {}) {
  const age = Date.parse(occurredAtIso) - Date.parse(enteredAtIso);
  if (!(age >= RE_ENTRY_RECONCILE_MS)) return false;
  if (age >= autoCloseHours(settings) * 3600_000) return true;
  return dayKey(new Date(enteredAtIso), tz) !== dayKey(new Date(occurredAtIso), tz);
}

/**
 * Entry or exit?
 *   - an entry-only / exit-only device says so itself;
 *   - toggle false: the adapter read it from the device (`hint`), or it is
 *     UNKNOWN -- never guessed;
 *   - toggle true (one terminal at reception, members scan both ways): it
 *     depends on the member's state at that moment:
 *       inside, within DOUBLE_SCAN_MS of arriving    -> ENTRY (repeat of the arrival)
 *       inside, visit stale (isStaleVisit)           -> ENTRY (exit was missed; new visit)
 *       inside                                       -> EXIT
 *       outside, within DOUBLE_SCAN_MS of a scan-out -> EXIT (repeat of the exit)
 *       outside                                      -> ENTRY
 *     A repeat resolves to a duplicate in presence.js and moves nothing.
 *   An unmatched person has no state; ingest stores ENTRY and processScan
 *   marks the direction pending, to be worked out at reconciliation.
 */
export async function scanDirection(db, { toggle, hint = null, device, orgId, branchId, userId, clientId = null, occurredAt, tz, settings = {} }) {
  if (device?.direction === 'entry') return 'ENTRY';
  if (device?.direction === 'exit') return 'EXIT';
  if (!toggle) return hint || 'UNKNOWN';
  if (!userId && !clientId) return 'ENTRY';
  const at = Date.parse(occurredAt);
  const open = await openVisit(db, { orgId, branchId, userId, clientId });
  if (open) {
    if (at - Date.parse(open.entered_at) < DOUBLE_SCAN_MS) return 'ENTRY';
    if (isStaleVisit(open.entered_at, occurredAt, { tz, settings })) return 'ENTRY';
    return 'EXIT';
  }
  const out = await lastExit(db, { orgId, branchId, userId, clientId, at: occurredAt });
  if (out && at - Date.parse(out.exited_at) < DOUBLE_SCAN_MS) return 'EXIT';
  return 'ENTRY';
}

/** The lapsed-member decision for an ENTRY, judged at `atMs`. */
async function entryEligibility(db, { mapping, orgId, settings, tz, atMs }) {
  const graceDays = Number.isFinite(Number(settings.access_grace_days)) ? Number(settings.access_grace_days) : 3;
  const d = await desiredAccessFor(db, { ...mapping, org_id: orgId }, { graceDays, now: new Date(atMs), tz });
  return { eligibility: d.desired === 'ALLOWED' ? 'eligible' : d.reason, denied: d.desired === 'DENIED' };
}

/** A mapping that points outside this gym is a data fault, not a member.
 *  A member is checked through their client row; staff (no client row)
 *  through their account's gym or an active gym membership, because a
 *  trainer can work at more than one gym. */
async function mappingBelongsToOrg(db, orgId, { userId, clientId }) {
  if (clientId) {
    const c = await db.q1('SELECT user_id FROM clients WHERE id = ? AND org_id = ?', [clientId, orgId]);
    if (!c) return false;
    return !userId || !c.user_id || c.user_id === userId;
  }
  if (!userId) return false;
  const u = await db.q1('SELECT id FROM users WHERE id = ? AND org_id = ?', [userId, orgId]);
  if (u) return true;
  const m = await db.q1(
    "SELECT id FROM gym_memberships WHERE user_id = ? AND org_id = ? AND status = 'ACTIVE'", [userId, orgId]);
  return !!m;
}

/**
 * Employee No. -> the person it is mapped to on this connection, checked to
 * belong to this gym. A member the gym imported may have no login: then
 * userId is null and clientId says who it is.
 */
export async function resolvePerson(db, { orgId, providerId, employeeNo }) {
  const { userId, clientId, mapping } = await resolveMember(db, { orgId, providerId, externalUserId: employeeNo });
  if (!mapping) return { userId: null, clientId: null, mapping: null };
  if (!(await mappingBelongsToOrg(db, orgId, { userId, clientId }))) {
    await writeAudit(db, {
      orgId, action: 'access.mapping.rejected', entityType: 'access_member_mapping', entityId: mapping.id,
      reason: 'mapping points at a person outside this gym', result: 'FAILED',
    });
    return { userId: null, clientId: null, mapping: null };
  }
  return { userId, clientId, mapping };
}

/**
 * Process one scan from an authenticated / registered terminal.
 *
 * scan: {
 *   employeeNo, externalEventId, occurredAt (UTC ISO),
 *   denied   the terminal refused this person,
 *   toggle   direction depends on the member's state (see scanDirection),
 *   hint     'ENTRY' | 'EXIT' | 'UNKNOWN' when the device said so,
 *   payload  the device's own codes -- never a name, image or template }
 * @returns {{ status: 'accepted'|'duplicate'|'rejected', outcome?, eventId, eligibility? }}
 */
export async function processScan(db, { provider, config = {}, device, branchId = null, scan, verificationStatus, tz, settings, now = Date.now() }) {
  const orgId = provider.org_id;
  const { employeeNo, externalEventId, occurredAt, denied = false, toggle = false, hint = null } = scan;

  // Cheap duplicate check before any state is read for direction.
  const dup = await db.q1(
    'SELECT * FROM access_events WHERE org_id = ? AND provider_id = ? AND external_event_id = ?',
    [orgId, provider.id, externalEventId]);
  if (dup) {
    await resumeEvent(db, dup, { tz });
    return { status: 'duplicate', eventId: dup.id };
  }

  const { userId, clientId, mapping } = await resolvePerson(db, { orgId, providerId: provider.id, employeeNo });
  const known = !!(userId || clientId);
  let eventType;
  let eligibility = null;
  // Toggle direction needs the person's state; for an unmatched scan it is
  // worked out when the scan is reconciled (reconcileScan), not now.
  let directionPending = false;
  if (denied) {
    eventType = 'DENIED';
  } else {
    eventType = await scanDirection(db, { toggle, hint, device, orgId, branchId, userId, clientId, occurredAt, tz, settings });
    directionPending = !known && toggle && device?.direction !== 'entry' && device?.direction !== 'exit';
    if (mapping && eventType === 'ENTRY') {
      const e = await entryEligibility(db, { mapping, orgId, settings, tz, atMs: now });
      eligibility = e.eligibility;
      if (e.denied && config.ineligible_policy === 'deny') eventType = 'DENIED';
    }
  }

  const result = await ingestAccessEvent(db, {
    orgId,
    providerId: provider.id,
    deviceId: device.id,
    branchId,
    externalUserId: employeeNo,
    externalEventId,
    eventType,
    occurredAt,
    verificationStatus,
    source: 'webhook',
    resolvedMember: known ? { userId, clientId } : null,
    payload: { ...scan.payload, eligibility, ...(directionPending ? { directionPending: true } : {}) },
  });

  if (result.status === 'accepted' && eligibility && eligibility !== 'eligible') {
    if (eventType === 'DENIED') {
      await db.run('UPDATE access_events SET error_reason = ? WHERE id = ?', [eligibility, result.eventId]);
    }
    // Keep the mapping's desired_access current so the owner's existing
    // "lapsed member came in" alert and access screens reflect it.
    if (mapping.desired_access !== 'DENIED') {
      await syncMapping(db, mapping, { settings, tz }).catch(() => {});
    }
  }
  return { status: result.status, outcome: result.outcome, eventId: result.eventId, eligibility };
}

const PROCESSING = {
  entered: 'PROCESSED', exited: 'PROCESSED', denied: 'PROCESSED',
  duplicate_entry: 'IGNORED_DUPLICATE', duplicate_exit: 'IGNORED_DUPLICATE',
  unmatched: 'UNMATCHED', invalid: 'REJECTED',
};

/**
 * A scan too old to be replayed as a visit (the person has later activity)
 * still proves they came that day -- typically the days between fitting the
 * terminal and mapping the members. Not an exit: an exit-only reader, or in
 * toggle mode a scan shortly after another one by the same person, may be
 * someone leaving after midnight, which is not a visit on the new day.
 */
async function provesVisit(db, row, { mapping, config, settings, tz, pending }) {
  if (row.event_type !== 'ENTRY') return false;
  if (pending) {
    const earlier = await db.q1(
      `SELECT id FROM access_events
        WHERE org_id = ? AND provider_id = ? AND external_user_id = ? AND event_type IN ('ENTRY','EXIT')
          AND occurred_at < ? AND occurred_at >= ? LIMIT 1`,
      [row.org_id, row.provider_id, row.external_user_id, row.occurred_at,
        new Date(Date.parse(row.occurred_at) - RE_ENTRY_RECONCILE_MS).toISOString()]);
    if (earlier) return false;
  }
  if (config.ineligible_policy !== 'deny') return true;
  return !(await entryEligibility(db, { mapping, orgId: row.org_id, settings, tz, atMs: Date.parse(row.occurred_at) })).denied;
}

/** An eSSL / ZKTeco scan stored before pending directions were recorded: a
 *  both-way terminal without In / Out keys had every scan saved as ENTRY. */
async function wasToggleScan(db, row, config) {
  if (row.provider_key !== 'essl' || config.punch_mode === 'status' || row.event_type !== 'ENTRY') return false;
  const d = row.device_id ? await db.q1('SELECT direction FROM access_devices WHERE id = ?', [row.device_id]) : null;
  return d?.direction !== 'entry' && d?.direction !== 'exit';
}

/**
 * Give one UNMATCHED scan its second chance, now that its person
 * may be mapped. Called by ingest.reprocessUnmatched, in occurred_at order.
 *
 * The same rules as a live scan, applied as of the moment of the scan:
 *   - the mapping must belong to this gym (mappingBelongsToOrg);
 *   - a toggle-mode direction left pending is worked out now, from the
 *     person's state as replayed so far (scanDirection: double scans, stale
 *     visits) -- so an unmatched in + out replays as one visit, not two
 *     arrivals;
 *   - an ENTRY passes the same eligibility check and ineligible_policy,
 *     judged at the scan's own time.
 * One thing a live scan never meets: the person may ALREADY have later
 * activity (they were mapped, then scanned, before anyone reconciled).
 * Replaying an older scan onto that state would open a visit in the past
 * that then reads as "inside now", or close the wrong visit. Such a scan
 * is attributed but not applied, and says why.
 *
 * Returns { matched, applied, processing }.
 */
export async function reconcileScan(db, row, { config = {}, tz, settings = {} }) {
  const orgId = row.org_id;
  const { userId, clientId, mapping } = await resolvePerson(db, { orgId, providerId: row.provider_id, employeeNo: row.external_user_id });
  if (!userId && !clientId) return { matched: false, applied: false, processing: 'UNMATCHED' };

  const payload = safeParse(row.payload_json) || {};
  payload.directionPending ??= await wasToggleScan(db, row, config);
  const branchId = row.branch_id ?? null;
  const occurredAt = row.occurred_at;
  const update = (eventType, processing, errorReason, affected, newPayload) => db.run(
    `UPDATE access_events SET user_id = ?, client_id = ?, event_type = ?, processing_status = ?, error_reason = ?,
            affected_occupancy = ?, payload_json = ?
      WHERE id = ? AND org_id = ?`,
    [userId, clientId, eventType, processing, errorReason, affected, JSON.stringify(newPayload), row.id, orgId]);

  if (row.event_type !== 'DENIED') {
    const later = await db.q1(
      `SELECT id FROM gym_presence_sessions
        WHERE org_id = ? AND ${personClause({ userId })} AND ${branchClause(branchId)}
          AND (entered_at > ? OR (exited_at IS NOT NULL AND exited_at > ?))
        LIMIT 1`,
      [orgId, personArg({ userId, clientId }), ...branchArgs(branchId), occurredAt, occurredAt]);
    if (later) {
      if (await provesVisit(db, row, { mapping, config, settings, tz, pending: !!payload.directionPending })) {
        await markPresentFromScan(db, { orgId, clientId, occurredAt, tz });
      }
      await update(row.event_type, 'REJECTED', 'superseded_by_later_activity', 0, { ...payload, reconciled: true });
      return { matched: true, applied: false, processing: 'REJECTED' };
    }
  }

  let eventType = row.event_type;
  if (payload.directionPending) {
    // The rule in force when the person scanned: toggle.
    eventType = await scanDirection(db, {
      toggle: true, device: { direction: 'both' }, orgId, branchId, userId, clientId, occurredAt, tz, settings,
    });
  }
  let eligibility = payload.eligibility ?? null;
  if (mapping && eventType === 'ENTRY') {
    const e = await entryEligibility(db, { mapping, orgId, settings, tz, atMs: Date.parse(occurredAt) });
    eligibility = e.eligibility;
    if (e.denied && config.ineligible_policy === 'deny') eventType = 'DENIED';
  }

  // Before the visit is applied: if this fails the scan is still UNMATCHED
  // and the next reprocess does both.
  if (eventType === 'ENTRY') await markPresentFromScan(db, { orgId, clientId, occurredAt, tz });
  const result = await applyAccessEvent(db, { id: row.id, orgId, branchId, userId, clientId, eventType, occurredAt });
  const processing = PROCESSING[result.outcome] || 'ERROR';
  const errorReason = eventType === 'DENIED' && eligibility && eligibility !== 'eligible' ? eligibility : (result.reason || null);
  const { directionPending: _done, ...rest } = payload;
  await update(eventType, processing, errorReason, result.affectedOccupancy || 0, { ...rest, eligibility, reconciled: true });
  return { matched: true, applied: true, processing };
}

/** reprocessUnmatched's entry point: per-connection
 *  context loaded once, and serialized with live batches of the same
 *  connection so toggle state is never read mid-batch. */
export async function reconcileUnmatched(db, row, cache = new Map()) {
  let ctx = cache.get(row.provider_id);
  if (!ctx) {
    const provider = await db.q1('SELECT * FROM access_providers WHERE id = ? AND org_id = ?', [row.provider_id, row.org_id]);
    ctx = {
      provider,
      config: safeParse(provider?.config_json) || {},
      tz: await getOrgTzCached(db, row.org_id),
      settings: (await db.q1('SELECT * FROM gym_settings WHERE org_id = ?', [row.org_id])) || {},
    };
    cache.set(row.provider_id, ctx);
  }
  if (!ctx.provider) return { matched: false, applied: false, processing: 'UNMATCHED' };
  return withProviderLock(ctx.provider.id, () => reconcileScan(db, row, ctx));
}
