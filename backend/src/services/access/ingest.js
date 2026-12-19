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
// the vendor assigned, and nothing else about the person. What is stored
// of a raw payload is decided in two layers:
//
//   1. ALLOWLIST. Provider paths (webhook, poller, CSV, ADMS) pass the
//      adapter's payloadFields, and only those paths are kept -- see
//      retainPayload. Anything the adapter does not read is not stored,
//      whatever it is called.
//   2. BLOCKLIST. redactPayload then drops any field whose NAME suggests a
//      template, image, biometric identifier or credential. It runs over
//      everything stored, and is the whole of the protection for a direct
//      caller that passes no allowlist.
// ============================================================
import { createHash, randomUUID } from 'node:crypto';
import { applyAccessEvent, parseInstant } from './presence.js';
import { writeAudit } from './audit.js';

const nowIso = () => new Date().toISOString();

/* Field names we refuse to persist even if a vendor sends them. Matched
   loosely on purpose -- the cost of dropping a field we could have kept
   is nothing; the cost of storing a fingerprint template is the whole
   privacy promise of this feature.

   `face` and `picture` are matched on their own, not only as face_image
   and the like: access terminals name a capture link pictureURL or
   faceURL, and a fingerprint slot FPID or fpId, and the narrower pattern
   let all four through. */
const FORBIDDEN_FIELD = /(finger|fpid|fp[_-]id|biometr|template|minutia|face|iris|palm|vein|photo|picture|snapshot|image|base64|password|secret|token|api[_-]?key)/i;

/* Path segments that would reach an object's prototype rather than a
   field of it. Field maps are owner-typed, so a path of "__proto__.x" must
   be refused, not walked. */
const UNSAFE_SEGMENT = new Set(['__proto__', 'prototype', 'constructor']);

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
 * Keep only the allowlisted paths of a payload, then redact what is kept.
 *
 * `fields` are dotted paths (e.g. "data.user.id"). A path is kept only
 * when it resolves, through the payload's OWN properties, to a primitive
 * -- a string, number or boolean. An object or array at a path is not
 * kept wholesale, because a subtree is where an unexpected field would
 * hide. The result is rebuilt from nothing, so nothing that was not asked
 * for can come along with what was.
 *
 * Returns null when nothing on the list was present.
 */
export function retainPayload(payload, fields) {
  if (payload == null || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const out = {};
  let kept = 0;
  for (const path of fields || []) {
    const parts = String(path).split('.');
    if (!parts.length || parts.some((p) => !p || UNSAFE_SEGMENT.has(p))) continue;
    let v = payload;
    for (const k of parts) {
      v = v != null && typeof v === 'object' && !Array.isArray(v) && Object.hasOwn(v, k) ? v[k] : undefined;
    }
    if (v == null || typeof v === 'object' || typeof v === 'function') continue;
    let node = out;
    for (const k of parts.slice(0, -1)) {
      if (!Object.hasOwn(node, k)) node[k] = {};
      node = node[k];
    }
    node[parts.at(-1)] = v;
    kept += 1;
  }
  return kept ? redactPayload(out) : null;
}

/** What of `payload` is written to access_events.payload_json. */
function storedPayload(payload, payloadFields) {
  const kept = Array.isArray(payloadFields) ? retainPayload(payload, payloadFields) : redactPayload(payload);
  return JSON.stringify(kept);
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
 * The stored copy of an event, scoped exactly like the dedup index
 * (org, provider, external id): two providers may legitimately share an
 * event id.
 *
 * A NULL provider is matched with IS NULL, and the choice is made here
 * rather than in SQL. The previous `(provider_id = ? OR (provider_id IS
 * NULL AND ? IS NULL))` worked on SQLite and failed on every call on
 * PostgreSQL ("could not determine data type of parameter", 42P18: a
 * parameter that is only tested for NULL has no type to infer) -- so on
 * PostgreSQL every event that carried an id was refused before storage.
 */
function findStoredEvent(db, { orgId, providerId, externalEventId }) {
  return providerId == null
    ? db.q1(`SELECT id, processing_status FROM access_events
              WHERE org_id = ? AND provider_id IS NULL AND external_event_id = ?`, [orgId, String(externalEventId)])
    : db.q1(`SELECT id, processing_status FROM access_events
              WHERE org_id = ? AND provider_id = ? AND external_event_id = ?`, [orgId, providerId, String(externalEventId)]);
}

const isUniqueViolation = (e) => e?.code === '23505' || /UNIQUE|duplicate key/i.test(String(e?.message || ''));

/**
 * The access_events.id for a new row.
 *
 * Random, except for an event that carries an id but no provider. The
 * dedup index is (org_id, provider_id, external_event_id), and NULLs are
 * distinct in a unique index on both SQLite and PostgreSQL -- so for those
 * events the index never fired, and simultaneous copies were ALL stored
 * (and each moved occupancy). Deriving the row id from (org, event id)
 * makes the primary key do what the index cannot: a second copy collides
 * on the key, on both engines, with no schema change.
 *
 * Why not a unique index on the provider-less rows instead:
 * access_events.provider_id is ON DELETE SET NULL. Deleting a provider
 * would turn its events into provider-less ones, and two providers that
 * reused an event id would then collide -- the delete would fail. A row's
 * id never changes, so the primary key carries no such trap.
 *
 * Shaped as a UUID (version 8, RFC 9562's application-defined layout) so
 * anything that expects a UUID-looking id still gets one.
 */
function newEventRowId({ orgId, providerId, eventKey }) {
  if (providerId != null || eventKey == null) return randomUUID();
  const h = createHash('sha256').update(`access_event\u0000no_provider\u0000${orgId}\u0000${eventKey}`).digest('hex');
  const variant = (8 | (parseInt(h[16], 16) & 3)).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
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
  // The adapter's storage allowlist (payloadFieldsFor). Given: only these
  // paths of `payload` are kept. Omitted: name-based redaction only.
  payloadFields = null,
  actorUserId = null,
}) {
  const receivedAt = nowIso();
  const at = parseInstant(occurredAt);
  /* A MISSING PROVIDER IS ONE THING. Omitted, null and '' all mean "no
     provider", and all get the provider-less dedup scope below -- an empty
     string must not become a scope of its own (it would also fail the
     foreign key on insert, refusing a real event). */
  providerId = providerId == null || String(providerId).trim() === '' ? null : String(providerId);
  /* ONE FORM OF THE EVENT ID, for the dedup lookup and the stored row
     alike -- so the unique index and the lookup compare the same thing.
     A vendor id can arrive as a JSON number (Hikvision's serialNo is one).
     Bound as a number, SQLite stores 8812 in a TEXT column as '8812.0',
     which the lookup for '8812' never finds; and a numeric 0 would have
     skipped the dedup check altogether. */
  const eventKey = externalEventId == null || externalEventId === '' ? null : String(externalEventId);

  /* An event with no usable timestamp cannot be ordered, and ordering is
     the whole basis of the state machine. Recorded as REJECTED so it
     shows up in the owner's queue rather than vanishing. */
  if (!at) {
    const id = newEventRowId({ orgId, providerId, eventKey });
    try {
      await db.run(
        `INSERT INTO access_events (id, org_id, branch_id, provider_id, device_id, external_user_id, external_event_id,
           event_type, occurred_at, received_at, verification_status, source, processing_status, error_reason,
           affected_occupancy, payload_json, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,'REJECTED',?,0,?,?)`,
        [id, orgId, branchId, providerId, deviceId, externalUserId, eventKey,
          'UNKNOWN', receivedAt, receivedAt, verificationStatus, source,
          'unparseable timestamp', storedPayload(payload, payloadFields), receivedAt]);
    } catch (e) {
      // A redelivery of an event already stored under this id: answered as
      // the duplicate it is. This path used to throw, and the provider
      // would keep retrying an event that can never be stored twice.
      if (!eventKey || !isUniqueViolation(e)) throw e;
      const existing = await findStoredEvent(db, { orgId, providerId, externalEventId: eventKey });
      return { status: 'duplicate', eventId: existing?.id || null, outcome: 'duplicate_event', duplicate: true, occupancyDelta: 0 };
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
     get through.

     A stored copy whose processing FAILED (ERROR) or was abandoned (PENDING
     past the lease: its processor crashed) is not a reason to drop the
     redelivery -- it is the retry the failure asked for. retryStoredEvent
     claims it atomically, so of N simultaneous redeliveries one processes
     it and the rest are duplicates. */
  if (eventKey) {
    const existing = await findStoredEvent(db, { orgId, providerId, externalEventId: eventKey });
    if (existing) {
      if (RETRYABLE.has(existing.processing_status)) {
        const retried = await retryStoredEvent(db, existing.id, { now: receivedAt });
        if (retried) return retried;
      }
      return { status: 'duplicate', eventId: existing.id, outcome: 'duplicate_event', duplicate: true, occupancyDelta: 0 };
    }
  }

  const { userId, clientId } = await resolveMember(db, { orgId, providerId, externalUserId });
  const eventId = newEventRowId({ orgId, providerId, eventKey });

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
         processing_status, affected_occupancy, payload_json, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,'PENDING',0,?,?)`,
      [eventId, orgId, resolvedBranchId, providerId, resolvedDeviceId, externalUserId, eventKey,
        userId, clientId, type, at, receivedAt, verificationStatus, source,
        storedPayload(payload, payloadFields), receivedAt]);
  } catch (e) {
    // The dedup index fired -- or, for a provider-less event, the primary
    // key did (see newEventRowId). Either way a concurrent copy won.
    if (eventKey && isUniqueViolation(e)) {
      // Scoped exactly like the dedup index and the check above: the copy
      // that won the race is the one from THIS provider.
      const existing = await findStoredEvent(db, { orgId, providerId, externalEventId: eventKey });
      return { status: 'duplicate', eventId: existing?.id || null, outcome: 'duplicate_event', duplicate: true, occupancyDelta: 0 };
    }
    throw e;
  }

  /* PROCESSING CAN FAIL after the row is stored: a dropped connection, a
     timeout, a crash. The row then records the failure (ERROR) instead of
     sitting PENDING forever, and the error still propagates, so the
     provider -- which saw no success -- delivers the event again, and that
     redelivery retries it (above). If even the ERROR mark cannot be
     written, the row stays PENDING and is retried once its lease lapses. */
  let result;
  let processing;
  try {
    result = await applyAccessEvent(db, {
      id: eventId, orgId, branchId: resolvedBranchId, userId, clientId,
      eventType: type, occurredAt: at,
      // Tagged on the SESSION, not just the event: occupancy counts sessions.
      isDemo: source === 'demo',
    });
    processing = processingStatusFor(result.outcome);
    await db.run(
      `UPDATE access_events SET processing_status = ?, error_reason = ?, affected_occupancy = ? WHERE id = ?`,
      [processing, result.reason || null, result.affectedOccupancy || 0, eventId]);
  } catch (e) {
    await markFailed(db, eventId, e);
    throw e;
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

/* ── retries ───────────────────────────────────────────────────────────
   The event row is written before it is processed (see above), so a
   failure in between leaves a stored event whose effect never happened.
   Without a retry, every redelivery of it is answered "duplicate" and the
   visit is never recorded. These functions retry it -- once at a time,
   and idempotently. */

/* How long a PENDING row is presumed to be still in progress. Processing
   is a handful of short statements (a pool connection is given up after
   8 s), so two minutes without an outcome means its processor died. A
   processor that did overrun is harmless too: presence changes are
   guarded by the open-visit indexes and conditional updates, and a retry
   first checks whether the event's effect already exists. */
export const PROCESSING_LEASE_MS = 2 * 60 * 1000;
/* A poison event (one that fails every time) stops being retried after
   this many retries, and stays ERROR in the owner's queue. */
export const MAX_PROCESSING_RETRIES = 5;
const RETRYABLE = new Set(['PENDING', 'ERROR']);

const PROCESSING_STATUS = {
  entered: 'PROCESSED',
  exited: 'PROCESSED',
  denied: 'PROCESSED',
  duplicate_entry: 'IGNORED_DUPLICATE',
  duplicate_exit: 'IGNORED_DUPLICATE',
  superseded: 'IGNORED_DUPLICATE',
  unmatched: 'UNMATCHED',
  invalid: 'REJECTED',
};
const processingStatusFor = (outcome) => PROCESSING_STATUS[outcome] || 'ERROR';

// The retry columns arrive with db:init. Until it has run, a retry is
// simply not attempted -- the behaviour before they existed.
const isMissingColumn = (e) => e?.code === '42703' || /no such column/i.test(String(e?.message || ''));

/** Record that processing failed. Best effort: the database may be what failed. */
async function markFailed(db, eventId, err) {
  console.error(`[access] processing failed for event ${eventId}; kept for retry:`, err?.message || err);
  try {
    await db.run(
      `UPDATE access_events SET processing_status = 'ERROR', error_reason = ?
        WHERE id = ? AND processing_status = 'PENDING'`,
      ['processing failed; retried when the event is delivered again, or by maintenance', eventId]);
  } catch { /* the row stays PENDING, and is retried once its lease lapses */ }
}

/**
 * Take the right to retry one stored event. A single conditional UPDATE,
 * so it is atomic on both engines: of several simultaneous callers exactly
 * one gets changes = 1 (on PostgreSQL the others wait on the row lock, then
 * re-check the WHERE against the claimed row, which no longer matches).
 */
async function claimForRetry(db, eventId, now) {
  const staleBefore = new Date(Date.parse(now) - PROCESSING_LEASE_MS).toISOString();
  try {
    const r = await db.run(
      `UPDATE access_events
          SET processing_status = 'PENDING', processing_started_at = ?, retry_count = retry_count + 1, error_reason = NULL
        WHERE id = ? AND retry_count < ?
          AND (processing_status = 'ERROR'
               OR (processing_status = 'PENDING' AND COALESCE(processing_started_at, received_at) < ?))`,
      [now, eventId, MAX_PROCESSING_RETRIES, staleBefore]);
    return Number(r?.changes) === 1;
  } catch (e) {
    if (isMissingColumn(e)) return false;
    throw e;
  }
}

const storedEventInput = (e) => ({
  id: e.id, orgId: e.org_id, branchId: e.branch_id, userId: e.user_id, clientId: e.client_id,
  eventType: e.event_type, occurredAt: e.occurred_at, isDemo: e.source === 'demo',
});

/* Did the failed attempt get further than its status says? A crash after
   the visit was written but before the status was leaves exactly this:
   a visit that names the event. Re-applying would answer "duplicate" and
   mislabel the event that actually opened (or closed) it. */
async function effectAlreadyApplied(db, e) {
  const s = await db.q1(
    `SELECT id, entry_event_id FROM gym_presence_sessions
      WHERE org_id = ? AND (entry_event_id = ? OR exit_event_id = ?) LIMIT 1`, [e.org_id, e.id, e.id]);
  if (!s) return null;
  return s.entry_event_id === e.id
    ? { outcome: 'entered', sessionId: s.id, affectedOccupancy: 1 }
    : { outcome: 'exited', sessionId: s.id, affectedOccupancy: -1 };
}

/* AN ENTRY RETRIED AFTER THE MEMBER HAS MOVED ON must not open a visit.
   If a later entry or exit of theirs has already been processed, opening
   a visit at this entry's time would leave them "inside" from a moment
   they have demonstrably passed -- inflating the live count until the
   stale-visit sweep. The entry stays on record, with that reason. */
async function laterActivityProcessed(db, e) {
  return db.q1(
    `SELECT id FROM access_events
      WHERE org_id = ? AND user_id = ? AND occurred_at > ? AND id <> ?
        AND processing_status = 'PROCESSED' AND event_type IN ('ENTRY','EXIT')
      LIMIT 1`, [e.org_id, e.user_id, e.occurred_at, e.id]);
}

/* THE EVENTS THAT WERE ONLY DUPLICATES BECAUSE THIS ONE WAS MISSING.
   A failed entry leaves the member "outside", so their exit an hour later
   was answered duplicate_exit; a failed exit leaves them "inside", so
   their next entry was answered duplicate_entry. Once the failed event is
   applied, those later events of the same member are applied again, in
   order -- a genuine duplicate is still a duplicate, and the visit the
   member actually made is recorded. */
async function replayLaterDuplicates(db, e) {
  const later = await db.q(
    `SELECT * FROM access_events
      WHERE org_id = ? AND user_id = ? AND occurred_at > ?
        AND processing_status = 'IGNORED_DUPLICATE' AND event_type IN ('ENTRY','EXIT')
      ORDER BY occurred_at LIMIT 50`, [e.org_id, e.user_id, e.occurred_at]);
  let replayed = 0;
  for (const l of later) {
    const r = await applyAccessEvent(db, storedEventInput(l));
    const status = processingStatusFor(r.outcome);
    if (status === 'IGNORED_DUPLICATE') continue;
    await db.run(
      `UPDATE access_events SET processing_status = ?, error_reason = ?, affected_occupancy = ?
        WHERE id = ? AND processing_status = 'IGNORED_DUPLICATE'`,
      [status, r.reason || null, r.affectedOccupancy || 0, l.id]);
    replayed += 1;
  }
  return replayed;
}

/**
 * Retry one stored event whose processing failed (ERROR) or was abandoned
 * (PENDING past the lease). Returns null when it is not retryable now --
 * being processed by someone else, already done, or out of retries.
 */
export async function retryStoredEvent(db, eventId, { now = nowIso() } = {}) {
  if (!(await claimForRetry(db, eventId, now))) return null;
  const e = await db.q1('SELECT * FROM access_events WHERE id = ?', [eventId]);
  let result;
  try {
    result = await effectAlreadyApplied(db, e);
    if (!result && e.event_type === 'ENTRY' && e.user_id && await laterActivityProcessed(db, e)) {
      result = { outcome: 'superseded', affectedOccupancy: 0, reason: 'superseded: a later entry or exit of this member was already processed' };
    }
    if (!result) result = await applyAccessEvent(db, storedEventInput(e));
    await db.run(
      `UPDATE access_events SET processing_status = ?, error_reason = ?, affected_occupancy = ? WHERE id = ?`,
      [processingStatusFor(result.outcome), result.reason || null, result.affectedOccupancy || 0, eventId]);
  } catch (err) {
    await markFailed(db, eventId, err);
    throw err;
  }
  // Best effort: the retried event itself is done and recorded either way.
  let replayed = 0;
  if ((result.outcome === 'entered' || result.outcome === 'exited') && e.user_id) {
    try { replayed = await replayLaterDuplicates(db, e); } catch (err) {
      console.error(`[access] replay after retrying event ${eventId} stopped:`, err?.message || err);
    }
  }
  return {
    status: 'accepted',
    eventId,
    outcome: result.outcome,
    duplicate: result.outcome.startsWith('duplicate'),
    occupancyDelta: result.affectedOccupancy || 0,
    processingStatus: processingStatusFor(result.outcome),
    retried: true,
    replayed,
  };
}

/**
 * Maintenance: retry stored events left ERROR, or PENDING past the lease,
 * for events received in the last `windowHours`. The provider's own
 * redelivery is the first retry; this is the one for a crash it never
 * hears about. Older stuck rows stay in the owner's queue for review
 * rather than being replayed into today's occupancy.
 */
export async function retryStuckEvents(db, orgId, { now = new Date(), limit = 50, windowHours = 24 } = {}) {
  const nowStr = now.toISOString();
  const since = new Date(now.getTime() - windowHours * 3600 * 1000).toISOString();
  const staleBefore = new Date(now.getTime() - PROCESSING_LEASE_MS).toISOString();
  let rows;
  try {
    rows = await db.q(
      `SELECT id FROM access_events
        WHERE org_id = ? AND received_at >= ? AND retry_count < ?
          AND (processing_status = 'ERROR'
               OR (processing_status = 'PENDING' AND COALESCE(processing_started_at, received_at) < ?))
        ORDER BY occurred_at LIMIT ?`,
      [orgId, since, MAX_PROCESSING_RETRIES, staleBefore, limit]);
  } catch (e) {
    if (isMissingColumn(e)) return { examined: 0, retried: 0, failed: 0, skipped: 'retry columns missing: run db:init' };
    throw e;
  }
  const summary = { examined: rows.length, retried: 0, failed: 0 };
  for (const { id } of rows) {
    try {
      if (await retryStoredEvent(db, id, { now: nowStr })) summary.retried += 1;
    } catch {
      summary.failed += 1; // recorded on the row (ERROR) by retryStoredEvent
    }
  }
  return summary;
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
  for (const e of rows) {
    const { userId, clientId } = await resolveMember(db, { orgId, providerId: e.provider_id, externalUserId: e.external_user_id });
    if (!userId) { summary.stillUnmatched += 1; continue; }
    const result = await applyAccessEvent(db, {
      id: e.id, orgId, branchId: e.branch_id, userId, clientId,
      eventType: e.event_type, occurredAt: e.occurred_at, isDemo: e.source === 'demo',
    });
    const processing = processingStatusFor(result.outcome);
    await db.run(
      `UPDATE access_events SET user_id = ?, client_id = ?, processing_status = ?, error_reason = ?, affected_occupancy = ?
        WHERE id = ?`,
      [userId, clientId, processing, result.reason || null, result.affectedOccupancy || 0, e.id]);
    summary.matched += 1;
  }
  return summary;
}

export default {
  ingestAccessEvent, resolveMember, resolveEventType, redactPayload, retainPayload, reprocessUnmatched,
  retryStoredEvent, retryStuckEvents,
};
