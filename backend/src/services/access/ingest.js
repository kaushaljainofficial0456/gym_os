// ============================================================
// INGESTION — the one door every access event comes through.
//
// Webhook, poller, CSV import, manual correction and the demo provider
// all call ingestAccessEvent. There is deliberately no second path: the
// dedup key, the identity lookup, the presence state machine and the
// audit trail are the parts that are easy to get subtly wrong, and having
// them in one place is what stops a future vendor adapter from
// accidentally shipping its own slightly-different version.
//
// THE EVENT IS RECORDED EVEN WHEN IT CHANGES NOTHING. A duplicate, an
// unrecognised person, a refused card -- each is stored with the reason
// it did not move occupancy. That is what makes the owner's
// reconciliation queue possible, and it is the difference between "the
// count looks wrong" and "here are the fourteen events that explain why".
//
// BIOMETRIC BOUNDARY: this module accepts an opaque `externalUserId` that
// the vendor assigned, and nothing else about the person. Raw payloads
// are stored only after being passed through redactPayload, which drops
// any field whose name suggests a template, image or credential.
// ============================================================
import { randomUUID } from 'node:crypto';
import { applyAccessEvent, parseInstant } from './presence.js';
import { writeAudit } from './audit.js';
import { dayKey, getOrgTzCached } from '../../utils/time.js';
import { doorAttendanceEnabledFor } from './essl/feature.js';

/** Does this event's connection write daily attendance? (essl/feature.js) */
async function bridgeOn(db, providerId) {
  if (!providerId) return doorAttendanceEnabledFor(null);
  const p = await db.q1('SELECT provider_key FROM access_providers WHERE id = ?', [providerId]);
  return doorAttendanceEnabledFor(p?.provider_key || null);
}

const nowIso = () => new Date().toISOString();

/**
 * A processed door ENTRY is a visit, so it is also written to the gym's
 * daily `attendance` register -- the table the owner dashboard, the gym
 * pulse, member history and the renewal / follow-up workflow already read
 * "came in today" from. Without this, a gym on biometric terminals showed
 * zero attendance everywhere but the access screens.
 *
 * One row per member per GYM-LOCAL day, never two: the id is derived from
 * the member and the day, and a day that already has a row -- including
 * one staff marked by hand, present or absent -- is left exactly as it is.
 * Demo traffic never reaches it.
 */
export async function markDailyAttendance(db, { orgId, clientId, occurredAt }) {
  if (!orgId || !clientId || !occurredAt) return false;
  const tz = await getOrgTzCached(db, orgId);
  const date = dayKey(new Date(occurredAt), tz);
  const existing = await db.q1('SELECT id FROM attendance WHERE org_id = ? AND client_id = ? AND date = ?', [orgId, clientId, date]);
  if (existing) return false;
  try {
    await db.run('INSERT INTO attendance (id, org_id, client_id, date, present) VALUES (?, ?, ?, ?, 1)',
      [`att-door:${clientId}:${date}`, orgId, clientId, date]);
    return true;
  } catch (e) {
    if (/UNIQUE|duplicate key/i.test(String(e?.message || ''))) return false;   // a concurrent entry won
    throw e;
  }
}

/* Field names we refuse to persist even if a vendor sends them. Matched
   loosely on purpose -- the cost of dropping a field we could have kept
   is nothing; the cost of storing a fingerprint template is the whole
   privacy promise of this feature. */
const FORBIDDEN_FIELD = /(finger|biometr|template|minutia|face[_-]?(data|image|template|embedding)|iris|palm|vein|photo|image|base64|password|secret|token|api[_-]?key)/i;

/** Strip anything that looks like biometric or credential material. */
export function redactPayload(payload, depth = 0) {
  if (payload == null || depth > 4) return null;
  if (Array.isArray(payload)) return payload.slice(0, 50).map((v) => redactPayload(v, depth + 1));
  if (typeof payload !== 'object') {
    // A very long string in a payload is the shape a base64 template
    // arrives in. Truncated rather than kept.
    return typeof payload === 'string' && payload.length > 512 ? `${payload.slice(0, 64)}…[truncated]` : payload;
  }
  const out = {};
  for (const [k, v] of Object.entries(payload)) {
    if (FORBIDDEN_FIELD.test(k)) { out[k] = '[redacted]'; continue; }
    out[k] = redactPayload(v, depth + 1);
  }
  return out;
}

/**
 * Resolve an external identity to a person.
 *
 * Returns { userId, clientId, mapping } or nulls. A miss is not an error:
 * the event is kept as UNMATCHED so an owner can map the person later and
 * so the gym can see how many scans it is failing to attribute.
 */
export async function resolveMember(db, { orgId, providerId, externalUserId }) {
  if (!externalUserId) return { userId: null, clientId: null, mapping: null };
  const mapping = await db.q1(
    `SELECT * FROM access_member_mappings
      WHERE org_id = ? AND external_user_id = ? AND (provider_id = ? OR provider_id IS NULL)
      ORDER BY CASE WHEN provider_id = ? THEN 0 ELSE 1 END
      LIMIT 1`,
    [orgId, String(externalUserId), providerId || null, providerId || null]);
  if (!mapping) return { userId: null, clientId: null, mapping: null };
  return { userId: mapping.user_id || null, clientId: mapping.client_id || null, mapping };
}

/**
 * What does this event mean, given the device it came from?
 *
 * A single-direction reader does not need to say: an "entry turnstile"
 * event IS an entry. A both-direction device that omits the direction is
 * genuinely ambiguous and becomes UNKNOWN rather than being guessed --
 * guessing is how a gym ends up with an occupancy that only ever rises.
 */
export function resolveEventType(rawType, device) {
  const t = String(rawType || '').toUpperCase();
  if (t === 'ENTRY' || t === 'IN' || t === 'CHECK_IN' || t === 'CHECKIN') return 'ENTRY';
  if (t === 'EXIT' || t === 'OUT' || t === 'CHECK_OUT' || t === 'CHECKOUT') return 'EXIT';
  if (t === 'DENIED' || t === 'REJECTED' || t === 'FAILED') return 'DENIED';
  if (device?.direction === 'entry') return 'ENTRY';
  if (device?.direction === 'exit') return 'EXIT';
  return 'UNKNOWN';
}

/**
 * Ingest one normalized event.
 *
 * @returns {{ status, eventId, outcome, duplicate, occupancyDelta }}
 */
export async function ingestAccessEvent(db, {
  orgId,
  providerId = null,
  deviceIdentifier = null,
  deviceId = null,
  branchId = null,
  externalUserId = null,
  externalEventId = null,
  eventType,
  occurredAt,
  verificationStatus = 'unverified',
  source = 'webhook',
  payload = null,
  actorUserId = null,
  // Set by a caller that has already decided the event cannot count (an
  // unregistered terminal, a clock running fast). Recorded as REJECTED
  // with this reason rather than dropped, so the owner can see -- and,
  // for an unregistered terminal, replay -- it.
  rejectReason = null,
  // Canonical-event fields (canonical.js). Stored as given; null when the
  // provider did not say -- never inferred.
  providerDeviceId = null,
  authMethod = null,
}) {
  const receivedAt = nowIso();
  const at = parseInstant(occurredAt);

  /* An event with no usable timestamp cannot be ordered, and ordering is
     the whole basis of the state machine. Recorded as REJECTED so it
     shows up in the owner's queue rather than vanishing.

     A rejected event with a vendor id is deduplicated like any other: a
     device resending a batch it was never told was accepted would
     otherwise trip the unique index and turn into a server error. */
  if (!at || rejectReason) {
    if (externalEventId) {
      const existing = await db.q1(
        `SELECT id FROM access_events
          WHERE org_id = ? AND external_event_id = ? AND (provider_id = ? OR (provider_id IS NULL AND CAST(? AS TEXT) IS NULL))`,
        [orgId, String(externalEventId), providerId, providerId]);
      if (existing) return { status: 'duplicate', eventId: existing.id, outcome: 'duplicate_event', duplicate: true, occupancyDelta: 0 };
    }
    const id = randomUUID();
    try {
      await db.run(
        `INSERT INTO access_events (id, org_id, branch_id, provider_id, device_id, external_user_id, external_event_id,
           event_type, occurred_at, received_at, verification_status, source, processing_status, error_reason,
           affected_occupancy, payload_json, provider_device_id, auth_method, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'REJECTED',?,0,?,?,?,?)`,
        [id, orgId, branchId, providerId, deviceId, externalUserId, externalEventId,
          rejectReason ? resolveEventType(eventType, null) : 'UNKNOWN', at || receivedAt, receivedAt, verificationStatus, source,
          rejectReason ? String(rejectReason).slice(0, 200) : 'unparseable timestamp', JSON.stringify(redactPayload(payload)),
          providerDeviceId, authMethod, receivedAt]);
    } catch (e) {
      if (/UNIQUE|duplicate key/i.test(String(e?.message || ''))) {
        return { status: 'duplicate', eventId: null, outcome: 'duplicate_event', duplicate: true, occupancyDelta: 0 };
      }
      throw e;
    }
    return { status: 'rejected', eventId: id, outcome: 'invalid', duplicate: false, occupancyDelta: 0 };
  }

  // Resolve the device from the vendor's identifier when we were not
  // handed one directly. An unknown device is not fatal -- the event is
  // still real -- but it is worth surfacing.
  let device = null;
  if (deviceId) {
    device = await db.q1('SELECT * FROM access_devices WHERE id = ? AND org_id = ?', [deviceId, orgId]);
  } else if (deviceIdentifier) {
    device = await db.q1('SELECT * FROM access_devices WHERE org_id = ? AND device_identifier = ?',
      [orgId, String(deviceIdentifier)]);
  }
  const resolvedDeviceId = device?.id || null;
  // A device knows which branch it is bolted to; that beats whatever the
  // payload claims, because the payload is the thing that gets mis-
  // configured.
  const resolvedBranchId = device?.branch_id ?? branchId ?? null;

  const type = resolveEventType(eventType, device);

  /* IDEMPOTENCY. Providers retry, and a retry must never move the count.
     Checked before insert so the common case is a cheap read, and backed
     by a unique index so a genuinely concurrent redelivery still cannot
     get through. */
  if (externalEventId) {
    const existing = await db.q1(
      `SELECT id, processing_status FROM access_events
        WHERE org_id = ? AND external_event_id = ? AND (provider_id = ? OR (provider_id IS NULL AND CAST(? AS TEXT) IS NULL))`,
      [orgId, String(externalEventId), providerId, providerId]);
    if (existing) {
      return { status: 'duplicate', eventId: existing.id, outcome: 'duplicate_event', duplicate: true, occupancyDelta: 0 };
    }
  }

  const { userId, clientId } = await resolveMember(db, { orgId, providerId, externalUserId });
  const eventId = randomUUID();

  /* THE EVENT ROW IS WRITTEN FIRST, then processed.
     Not a style choice: gym_presence_sessions.entry_event_id references
     access_events(id), so creating the session first fails the foreign
     key outright. Recording before processing is also what makes the
     dedup index do the work -- a concurrent redelivery loses the INSERT
     race here, before any presence change exists to undo, so there is no
     window in which a phantom session can be observed. */
  try {
    await db.run(
      `INSERT INTO access_events (id, org_id, branch_id, provider_id, device_id, external_user_id, external_event_id,
         user_id, client_id, event_type, occurred_at, received_at, verification_status, source,
         processing_status, affected_occupancy, payload_json, provider_device_id, auth_method, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'PENDING',0,?,?,?,?)`,
      [eventId, orgId, resolvedBranchId, providerId, resolvedDeviceId, externalUserId, externalEventId,
        userId, clientId, type, at, receivedAt, verificationStatus, source,
        JSON.stringify(redactPayload(payload)), providerDeviceId ?? device?.device_identifier ?? null, authMethod, receivedAt]);
  } catch (e) {
    if (/UNIQUE|duplicate key/i.test(String(e?.message || ''))) {
      const existing = await db.q1(
        'SELECT id FROM access_events WHERE org_id = ? AND external_event_id = ?',
        [orgId, String(externalEventId)]);
      return { status: 'duplicate', eventId: existing?.id || null, outcome: 'duplicate_event', duplicate: true, occupancyDelta: 0 };
    }
    throw e;
  }

  const result = await applyAccessEvent(db, {
    id: eventId, orgId, branchId: resolvedBranchId, userId, clientId,
    eventType: type, occurredAt: at,
    // Tagged on the SESSION, not just the event: occupancy counts sessions.
    isDemo: source === 'demo',
  });

  const processing = {
    entered: 'PROCESSED',
    exited: 'PROCESSED',
    duplicate_entry: 'IGNORED_DUPLICATE',
    duplicate_exit: 'IGNORED_DUPLICATE',
    denied: 'PROCESSED',
    unmatched: 'UNMATCHED',
    invalid: 'REJECTED',
  }[result.outcome] || 'ERROR';

  await db.run(
    `UPDATE access_events SET processing_status = ?, error_reason = ?, affected_occupancy = ? WHERE id = ?`,
    [processing, result.reason || null, result.affectedOccupancy || 0, eventId]);

  if (result.outcome === 'entered' && source !== 'demo' && await bridgeOn(db, providerId)) {
    await markDailyAttendance(db, { orgId, clientId, occurredAt: at });
  }

  // Devices are considered alive because they spoke, not because they
  // were configured.
  if (resolvedDeviceId) {
    await db.run('UPDATE access_devices SET last_seen_at = ?, last_event_at = ?, updated_at = ? WHERE id = ?',
      [receivedAt, at, receivedAt, resolvedDeviceId]);
  }
  if (providerId) {
    await db.run('UPDATE access_providers SET last_event_at = ?, updated_at = ? WHERE id = ?',
      [at, receivedAt, providerId]);
  }

  // Manual events are somebody's decision and are audited as such.
  // Machine traffic is not: an audit row per door scan would bury the
  // entries that actually need review under a million that do not.
  if (source === 'manual') {
    await writeAudit(db, {
      orgId, actorUserId, action: 'access.event.manual',
      entityType: 'access_event', entityId: eventId, branchId: resolvedBranchId,
      after: { eventType: type, occurredAt: at, userId, outcome: result.outcome },
    });
  }

  return {
    status: 'accepted',
    eventId,
    outcome: result.outcome,
    duplicate: result.outcome.startsWith('duplicate'),
    occupancyDelta: result.affectedOccupancy || 0,
    processingStatus: processing,
  };
}

/**
 * Give unmatched scans a second chance, once their person is mapped.
 *
 * This is the other half of "keep unknown events for reconciliation": an
 * event stored as UNMATCHED is a real arrival we could not attribute, and
 * the moment an owner maps that card to a member it becomes attributable.
 * Processed in occurred_at order, so an entry and the exit that followed it
 * replay as a visit rather than as an exit with nobody inside.
 *
 * Old arrivals replayed now can open sessions that the stale-session sweep
 * will then close as estimated -- which is correct: we know when they came
 * in, and we still do not know when they left.
 */
export async function reprocessUnmatched(db, orgId, { limit = 500, externalUserId = null } = {}) {
  const rows = externalUserId
    ? await db.q(`SELECT * FROM access_events WHERE org_id = ? AND processing_status = 'UNMATCHED'
                    AND external_user_id = ? ORDER BY occurred_at LIMIT ?`, [orgId, externalUserId, limit])
    : await db.q(`SELECT * FROM access_events WHERE org_id = ? AND processing_status = 'UNMATCHED'
                    ORDER BY occurred_at LIMIT ?`, [orgId, limit]);
  const summary = { examined: rows.length, matched: 0, stillUnmatched: 0 };
  /* A CANONICAL event (canonical.js) keeps what the device said -- granted
     or denied, in, out or neither -- in its payload. Stored while the person
     was unknown, its direction could only be guessed as an arrival; now that
     they are known it is decided again, in time order, exactly as a live
     punch would be: in one-terminal (toggle) mode the second punch of a visit
     is the departure, not a second arrival. Other providers' events keep the
     type they were stored with. */
  const punchModes = new Map();
  const modeFor = async (providerId) => {
    if (!punchModes.has(providerId)) {
      const p = providerId ? await db.q1('SELECT config_json FROM access_providers WHERE id = ? AND org_id = ?', [providerId, orgId]) : null;
      let mode = 'toggle';
      try { if (JSON.parse(p?.config_json || '{}').punch_mode === 'status') mode = 'status'; } catch { /* default */ }
      punchModes.set(providerId, mode);
    }
    return punchModes.get(providerId);
  };
  let decide = null;
  for (const e of rows) {
    const { userId, clientId } = await resolveMember(db, { orgId, providerId: e.provider_id, externalUserId: e.external_user_id });
    if (!userId) { summary.stillUnmatched += 1; continue; }
    let eventType = e.event_type;
    let canonical = null;
    try { canonical = JSON.parse(e.payload_json || 'null'); } catch { canonical = null; }
    if (canonical && typeof canonical.kind === 'string') {
      decide = decide || (await import('./direction.js')).decideEventType;
      const device = e.device_id ? await db.q1('SELECT * FROM access_devices WHERE id = ? AND org_id = ?', [e.device_id, orgId]) : null;
      eventType = await decide(db, {
        orgId, providerId: e.provider_id, branchId: e.branch_id, deviceUserId: e.external_user_id, occurredAt: e.occurred_at,
        device, kind: canonical.kind, direction: canonical.direction ?? null, punchMode: await modeFor(e.provider_id),
      });
      if (eventType !== e.event_type) await db.run('UPDATE access_events SET event_type = ? WHERE id = ?', [eventType, e.id]);
    }
    const result = await applyAccessEvent(db, {
      id: e.id, orgId, branchId: e.branch_id, userId, clientId,
      eventType, occurredAt: e.occurred_at, isDemo: e.source === 'demo',
    });
    const processing = {
      entered: 'PROCESSED', exited: 'PROCESSED', denied: 'PROCESSED',
      duplicate_entry: 'IGNORED_DUPLICATE', duplicate_exit: 'IGNORED_DUPLICATE',
      unmatched: 'UNMATCHED', invalid: 'REJECTED',
    }[result.outcome] || 'ERROR';
    await db.run(
      `UPDATE access_events SET user_id = ?, client_id = ?, processing_status = ?, error_reason = ?, affected_occupancy = ?
        WHERE id = ?`,
      [userId, clientId, processing, result.reason || null, result.affectedOccupancy || 0, e.id]);
    if (result.outcome === 'entered' && e.source !== 'demo' && await bridgeOn(db, e.provider_id)) {
      await markDailyAttendance(db, { orgId, clientId, occurredAt: e.occurred_at });
    }
    summary.matched += 1;
  }
  return summary;
}

/**
 * Punches refused because they named a terminal nobody had registered yet
 * -- replayed once the owner registers it. The other half of "record the
 * rejection rather than drop it": nothing a terminal sent before its
 * owner finished setup is lost. Only that one reason is replayed; a punch
 * refused for a fast clock stays refused.
 */
export async function replayUnregisteredTerminal(db, orgId, device, { limit = 2000 } = {}) {
  if (!device?.provider_id || !device?.device_identifier) return { examined: 0, replayed: 0 };
  const reason = `terminal ${device.device_identifier} is not registered under Devices`;
  const rows = await db.q(
    `SELECT * FROM access_events WHERE org_id = ? AND provider_id = ? AND processing_status = 'REJECTED' AND error_reason = ?
      ORDER BY occurred_at LIMIT ?`, [orgId, device.provider_id, reason, limit]);
  const summary = { examined: rows.length, replayed: 0, unmatched: 0 };
  const provider = await db.q1('SELECT config_json FROM access_providers WHERE id = ? AND org_id = ?', [device.provider_id, orgId]);
  let punchMode = 'toggle';
  try { if (JSON.parse(provider?.config_json || '{}').punch_mode === 'status') punchMode = 'status'; } catch { /* default */ }
  const { decideEventType } = await import('./direction.js');
  for (const e of rows) {
    const { userId, clientId } = await resolveMember(db, { orgId, providerId: e.provider_id, externalUserId: e.external_user_id });
    const branchId = device.branch_id ?? e.branch_id ?? null;
    let canonical = null;
    try { canonical = JSON.parse(e.payload_json || '{}'); } catch { canonical = null; }
    const type = canonical && typeof canonical.kind === 'string'
      ? await decideEventType(db, {
        orgId, providerId: e.provider_id, branchId, deviceUserId: e.external_user_id, occurredAt: e.occurred_at,
        device, kind: canonical.kind, direction: canonical.direction ?? null, punchMode,
      })
      : resolveEventType(e.event_type, device);
    const result = await applyAccessEvent(db, {
      id: e.id, orgId, branchId, userId, clientId, eventType: type, occurredAt: e.occurred_at, isDemo: false,
    });
    const processing = {
      entered: 'PROCESSED', exited: 'PROCESSED', denied: 'PROCESSED',
      duplicate_entry: 'IGNORED_DUPLICATE', duplicate_exit: 'IGNORED_DUPLICATE',
      unmatched: 'UNMATCHED', invalid: 'REJECTED',
    }[result.outcome] || 'ERROR';
    await db.run(
      `UPDATE access_events SET device_id = ?, branch_id = ?, user_id = ?, client_id = ?, event_type = ?, processing_status = ?,
         error_reason = ?, affected_occupancy = ? WHERE id = ?`,
      [device.id, branchId, userId, clientId, type, processing, result.reason || null, result.affectedOccupancy || 0, e.id]);
    if (result.outcome === 'entered' && await bridgeOn(db, device.provider_id)) {
      await markDailyAttendance(db, { orgId, clientId, occurredAt: e.occurred_at });
    }
    if (processing === 'UNMATCHED') summary.unmatched += 1;
    summary.replayed += 1;
  }
  if (rows.length) {
    // The terminal and its connection did speak; say so, as a live punch would.
    const newest = rows[rows.length - 1].occurred_at;
    const ts = nowIso();
    await db.run('UPDATE access_devices SET last_event_at = ?, updated_at = ? WHERE id = ? AND (last_event_at IS NULL OR last_event_at < ?)',
      [newest, ts, device.id, newest]);
    await db.run('UPDATE access_providers SET last_event_at = ?, updated_at = ? WHERE id = ? AND (last_event_at IS NULL OR last_event_at < ?)',
      [newest, ts, device.provider_id, newest]);
  }
  return summary;
}

export default { ingestAccessEvent, resolveMember, resolveEventType, redactPayload, reprocessUnmatched, replayUnregisteredTerminal, markDailyAttendance };
