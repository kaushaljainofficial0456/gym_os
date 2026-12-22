// ============================================================
// HIKVISION (ISAPI) — server side of the local-connector integration.
//
// A Hikvision access terminal (reference device: DS-K1T320EFWX, firmware
// V3.5.2) speaks ISAPI on the gym LAN only. It is never exposed to the
// internet. A connector service on a gym PC (see /connector) holds the
// device credentials, reads GET /ISAPI/Event/notification/alertStream,
// and forwards a NORMALIZED, NON-BIOMETRIC summary of each candidate event
// to Barbell over signed outbound HTTPS (routes/accessConnector.js).
//
// THIS FILE TRUSTS NOTHING THE CONNECTOR SAYS ABOUT MEANING. The connector
// pre-filters to keep traffic down, but every event is re-classified here
// from the raw device codes, the dedup key is recomputed here, the device
// serial is checked against this connection's registered devices, the
// branch is taken from the DEVICE row, and the person is resolved through
// an explicit owner-created access_member_mappings row. A tenant id or
// member id in the payload is never read -- the payload does not even
// have a field for one.
//
// WHAT COUNTS AS A VERIFICATION. The physical terminal's stream carries
// far more than verifications: door state, remote operations, tamper,
// heartbeats, historical replays after reconnect, and events whose
// currentVerifyMode is "invalid". Only an AccessControllerEvent with
//   - majorEventType 5 (EVENT),
//   - a subEventType in the configured PASS set (default: 1 card,
//     38 fingerprint, 75 face -- Hikvision's published minor codes; the set
//     is configurable per connection because firmware differs),
//   - a non-"invalid" verify mode,
//   - and a person reference (employeeNoString / employeeNo)
// is treated as a member verification. A FAIL code with a person
// reference is recorded as DENIED (never counted). Everything else is
// ignored and only counted for diagnostics.
//
// BIOMETRICS. The normalized event has no field for an image, a template,
// FaceRect coordinates or a name, and validateConnectorEvent drops any
// key it does not know. Nothing biometric can reach the database even if
// a future connector version sent it.
// ============================================================
import { createHash, randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ingestAccessEvent, resolveMember, redactPayload } from './ingest.js';
import { localToUtcIso } from './adms.js';
import { writeAudit } from './audit.js';
import { markPresentFromScan } from './dailyAttendance.js';
import { desiredAccessFor, syncMapping } from './membershipSync.js';
import { applyAccessEvent, RE_ENTRY_RECONCILE_MS } from './presence.js';
import { getOrgTzCached, dayKey } from '../../utils/time.js';

export const HIK_MAJOR_EVENT = 5;
/* Hikvision minor codes under major 5 (EVENT), from the ISAPI / HCNetSDK
   access-control event table. Defaults only: a connection can override
   them in its config (pass_minor_codes / deny_minor_codes) once the gym's
   own terminal has been observed. */
export const DEFAULT_PASS_MINORS = Object.freeze([1, 38, 75]);   // card, fingerprint, face passed
export const DEFAULT_DENY_MINORS = Object.freeze([39, 76]);      // fingerprint, face comparison failed

/* What an owner may set on a Hikvision connection. Strict on purpose: an
   unknown key is refused, not stored, so a terminal password sent here by
   mistake never lands in config_json (which is not encrypted). Null clears
   a setting back to its default. */
const minorCodes = z.array(z.number().int().min(0).max(65535)).min(1).max(32).nullish();
export const hikConfigSchema = z.strictObject({
  direction_mode: z.enum(['toggle', 'attendance_status']).nullish(),
  ineligible_policy: z.enum(['record', 'deny']).nullish(),
  pass_minor_codes: minorCodes,
  deny_minor_codes: minorCodes,
});

/** An event this much older than the moment the connector received it is
 *  a replay of the device's history, not a person at the door now. */
export const HISTORICAL_WINDOW_MS = 10 * 60 * 1000;
/** How far ahead of the server clock a device / connector clock may run. */
export const MAX_CLOCK_AHEAD_MS = 15 * 60 * 1000;
/** How long the connector may hold an event offline before it is refused. */
export const MAX_OFFLINE_AGE_MS = 7 * 24 * 60 * 60 * 1000;
/** Two passes by one member this close together are one arrival. Same
 *  value and reasoning as the ADMS toggle (routes/adms.js). */
export const DOUBLE_SCAN_MS = 2 * 60 * 1000;
export const MAX_BATCH = 200;
/** gym_settings.access_auto_close_hours when unset; same default and
 *  bounds as the stale-session sweep (tick.js). */
export const DEFAULT_AUTO_CLOSE_HOURS = 12;

const SERIAL = /^[A-Za-z0-9._-]{1,64}$/;
const PERSON = /^[A-Za-z0-9._-]{1,64}$/;
const INVALID_VERIFY = new Set(['invalid', 'none', '']);
const ATTENDANCE_IN = new Set(['checkin', 'breakin', 'overtimein']);
const ATTENDANCE_OUT = new Set(['checkout', 'breakout', 'overtimeout']);

const intOrNull = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : NaN;
};
const strOrNull = (v, max = 64) => {
  if (v === null || v === undefined) return null;
  if (typeof v !== 'string' && typeof v !== 'number') return undefined;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
};

/**
 * The connector's event, reduced to the fields Barbell understands.
 * Returns { ok: true, event } or { ok: false, reason }. Unknown keys are
 * dropped, so nothing the connector adds later is ever stored by accident.
 */
export function validateConnectorEvent(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, reason: 'not an object' };
  const deviceSerial = strOrNull(raw.deviceSerial);
  if (!deviceSerial || !SERIAL.test(deviceSerial)) return { ok: false, reason: 'missing or malformed deviceSerial' };
  const occurredAt = strOrNull(raw.occurredAt, 40);
  if (!occurredAt) return { ok: false, reason: 'missing occurredAt' };
  const receivedAt = strOrNull(raw.receivedAt, 40);
  if (!receivedAt || !Number.isFinite(Date.parse(receivedAt))) return { ok: false, reason: 'missing or malformed receivedAt' };
  const major = intOrNull(raw.majorEventType);
  const minor = intOrNull(raw.subEventType);
  if (Number.isNaN(major) || Number.isNaN(minor) || major == null || minor == null) {
    return { ok: false, reason: 'majorEventType / subEventType must be integers' };
  }
  const serialNo = intOrNull(raw.serialNo);
  if (Number.isNaN(serialNo)) return { ok: false, reason: 'serialNo must be an integer' };
  const employeeNo = strOrNull(raw.employeeNo);
  if (employeeNo === undefined || (employeeNo && !PERSON.test(employeeNo))) {
    return { ok: false, reason: 'malformed employeeNo' };
  }
  const clientEventId = strOrNull(raw.clientEventId, 80);
  // Device clock minus PC clock, measured by the connector from
  // GET /ISAPI/System/time. Only used to judge "historical"; bounded.
  const off = Number(raw.deviceClockOffsetMs);
  const deviceClockOffsetMs = Number.isFinite(off) && Math.abs(off) <= 86400_000 ? Math.round(off) : null;
  return {
    ok: true,
    event: {
      clientEventId: clientEventId || null,
      deviceSerial,
      occurredAt,
      receivedAt: new Date(Date.parse(receivedAt)).toISOString(),
      majorEventType: major,
      subEventType: minor,
      serialNo,
      employeeNo: employeeNo || null,
      currentVerifyMode: strOrNull(raw.currentVerifyMode) ?? null,
      attendanceStatus: strOrNull(raw.attendanceStatus) ?? null,
      doorNo: raw.doorNo != null && Number.isInteger(Number(raw.doorNo)) ? Number(raw.doorNo) : null,
      deviceClockOffsetMs,
    },
  };
}

function codeSet(cfgValue, fallback) {
  if (Array.isArray(cfgValue) && cfgValue.length) {
    const nums = cfgValue.map(Number).filter((n) => Number.isInteger(n) && n >= 0 && n < 65536);
    if (nums.length) return new Set(nums);
  }
  return new Set(fallback);
}

/**
 * What a device event means, from the device's own codes.
 * -> { kind: 'verified' | 'denied' | 'ignored', reason }
 */
export function classifyHikEvent(ev, config = {}) {
  if (ev.majorEventType !== HIK_MAJOR_EVENT) return { kind: 'ignored', reason: 'not_access_event' };
  const pass = codeSet(config.pass_minor_codes, DEFAULT_PASS_MINORS);
  const deny = codeSet(config.deny_minor_codes, DEFAULT_DENY_MINORS);
  const isPass = pass.has(ev.subEventType);
  const isDeny = deny.has(ev.subEventType);
  if (!isPass && !isDeny) return { kind: 'ignored', reason: 'unsupported_event' };
  if (!ev.employeeNo) return { kind: 'ignored', reason: 'no_person_reference' };
  if (isPass) {
    const mode = String(ev.currentVerifyMode ?? '').trim().toLowerCase();
    if (ev.currentVerifyMode != null && INVALID_VERIFY.has(mode)) return { kind: 'ignored', reason: 'invalid_verify_mode' };
    return { kind: 'verified', reason: 'verification_passed' };
  }
  return { kind: 'denied', reason: 'verification_failed' };
}

/** Device time -> UTC ISO. ISAPI sends an offset; an offset-less wall time
 *  is read in the gym's timezone, exactly as the ADMS path does. */
export function hikTimeToIso(value, tz) {
  const s = String(value || '').trim();
  if (/([zZ]|[+-]\d{2}:?\d{2})$/.test(s)) {
    const t = Date.parse(s);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  }
  return localToUtcIso(s.replace('T', ' '), tz);
}

/** Freshness against the connector's receive time and the server clock. */
export function freshness(occurredAtIso, receivedAtIso, now = Date.now(), deviceClockOffsetMs = null) {
  const occ = Date.parse(occurredAtIso);
  const off = Number.isFinite(deviceClockOffsetMs) ? deviceClockOffsetMs : 0;
  const rec = Date.parse(receivedAtIso);
  if (rec > now + MAX_CLOCK_AHEAD_MS) return { ok: false, reason: 'connector_clock_ahead' };
  if (occ > now + MAX_CLOCK_AHEAD_MS) return { ok: false, reason: 'device_clock_ahead' };
  if (now - rec > MAX_OFFLINE_AGE_MS) return { ok: false, reason: 'held_offline_too_long' };
  // Compared on the connector PC's timeline: device time minus its offset.
  if (rec - (occ - off) > HISTORICAL_WINDOW_MS) return { ok: false, reason: 'historical_replay' };
  return { ok: true };
}

/** The dedup key, computed HERE from device facts -- never the connector's. */
export function hikEventKey(ev, occurredAtIso) {
  if (ev.serialNo != null) return `hik:${ev.deviceSerial}:${ev.serialNo}:${occurredAtIso}`;
  const h = createHash('sha256')
    .update([ev.deviceSerial, ev.employeeNo, occurredAtIso, ev.majorEventType, ev.subEventType].join('|'))
    .digest('hex').slice(0, 32);
  return `hik:${ev.deviceSerial}:h:${h}`;
}

/** Only the device codes we keep. No name, no image, no FaceRect. */
function storedPayload(ev, extra = {}) {
  return redactPayload({
    deviceSerial: ev.deviceSerial, serialNo: ev.serialNo, major: ev.majorEventType, minor: ev.subEventType,
    employeeNo: ev.employeeNo, verifyMode: ev.currentVerifyMode, attendanceStatus: ev.attendanceStatus,
    doorNo: ev.doorNo, deviceTime: ev.occurredAt, connectorReceivedAt: ev.receivedAt,
    deviceClockOffsetMs: ev.deviceClockOffsetMs, ...extra,
  });
}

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

/** Toggle mode applies: no fixed device direction, no attendance status. */
export function isToggleMode(device, config = {}) {
  return device?.direction !== 'entry' && device?.direction !== 'exit' && config.direction_mode !== 'attendance_status';
}

/**
 * Direction of a verified pass.
 *   - an entry-only / exit-only device says so itself;
 *   - direction_mode 'attendance_status' reads the device's checkIn/checkOut;
 *   - otherwise (default 'toggle', one terminal at reception) it depends on
 *     the member's state at that moment:
 *       inside, within DOUBLE_SCAN_MS of arriving   -> ENTRY (repeat of the arrival)
 *       inside, visit stale (isStaleVisit)          -> ENTRY (exit was missed; new visit)
 *       inside                                      -> EXIT
 *       outside, within DOUBLE_SCAN_MS of a scan-out -> EXIT (repeat of the exit)
 *       outside                                     -> ENTRY
 *     A repeat resolves to a duplicate in presence.js and moves nothing.
 *   An unmatched person has no state; ingest stores ENTRY and the caller
 *   marks the direction pending, to be worked out at reconciliation.
 */
export async function hikDirection(db, { ev, device, config, orgId, branchId, userId, clientId = null, occurredAt, tz, settings = {} }) {
  if (device?.direction === 'entry') return 'ENTRY';
  if (device?.direction === 'exit') return 'EXIT';
  if (config.direction_mode === 'attendance_status') {
    const s = String(ev.attendanceStatus || '').toLowerCase();
    if (ATTENDANCE_IN.has(s)) return 'ENTRY';
    if (ATTENDANCE_OUT.has(s)) return 'EXIT';
    return 'UNKNOWN';
  }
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

/** A diagnostic row for a person event we will not count (stale, clock). */
async function recordRejected(db, { orgId, provider, device, branchId, ev, occurredAt, externalEventId, reason }) {
  const id = randomUUID();
  const ts = new Date().toISOString();
  try {
    await db.run(
      `INSERT INTO access_events (id, org_id, branch_id, provider_id, device_id, external_user_id, external_event_id,
         event_type, occurred_at, received_at, verification_status, source, processing_status, error_reason,
         affected_occupancy, payload_json, created_at)
       VALUES (?,?,?,?,?,?,?,'UNKNOWN',?,?,'verified','webhook','REJECTED',?,0,?,?)`,
      [id, orgId, branchId, provider.id, device.id, ev.employeeNo, externalEventId,
        occurredAt || ts, ts, reason, JSON.stringify(storedPayload(ev)), ts]);
  } catch (e) {
    if (/UNIQUE|duplicate key/i.test(String(e?.message || ''))) return { status: 'duplicate', reason };
    throw e;
  }
  return { status: 'rejected', eventId: id, reason };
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
async function resolvePerson(db, { orgId, providerId, employeeNo }) {
  const { userId, clientId, mapping } = await resolveMember(db, { orgId, providerId, externalUserId: employeeNo });
  if (!mapping) return { userId: null, clientId: null, mapping: null };
  if (!(await mappingBelongsToOrg(db, orgId, { userId, clientId }))) {
    await writeAudit(db, {
      orgId, action: 'access.hikvision.mapping_rejected', entityType: 'access_member_mapping', entityId: mapping.id,
      reason: 'mapping points at a person outside this gym', result: 'FAILED',
    });
    return { userId: null, clientId: null, mapping: null };
  }
  return { userId, clientId, mapping };
}

/**
 * Process one connector event for an authenticated connection.
 *
 * @returns {{ status: 'accepted'|'duplicate'|'rejected'|'ignored', retryable?: boolean, reason?, outcome? }}
 *   retryable:true tells the connector to keep the event and try later
 *   (only for conditions an owner can fix: an unregistered device).
 */
export async function processConnectorEvent(db, { provider, config = {}, raw, devicesBySerial, tz, settings: settingsIn = null, now = Date.now() }) {
  const v = validateConnectorEvent(raw);
  if (!v.ok) return { status: 'rejected', retryable: false, reason: `invalid: ${v.reason}` };
  const ev = v.event;
  const orgId = provider.org_id;

  const cls = classifyHikEvent(ev, config);
  if (cls.kind === 'ignored') return { status: 'ignored', retryable: false, reason: cls.reason };

  // The device must be registered to THIS connection at THIS gym.
  const device = devicesBySerial.get(ev.deviceSerial);
  if (!device) return { status: 'rejected', retryable: true, reason: 'device_not_registered' };
  const branchId = device.branch_id ?? provider.branch_id ?? null;
  if (branchId && !device._branchOk) return { status: 'rejected', retryable: false, reason: 'branch_mismatch' };

  const occurredAt = hikTimeToIso(ev.occurredAt, tz);
  if (!occurredAt) return { status: 'rejected', retryable: false, reason: 'unparseable occurredAt' };
  const externalEventId = hikEventKey(ev, occurredAt);

  const fresh = freshness(occurredAt, ev.receivedAt, now, ev.deviceClockOffsetMs);
  if (!fresh.ok) {
    return { ...(await recordRejected(db, { orgId, provider, device, branchId, ev, occurredAt, externalEventId, reason: fresh.reason })), retryable: false };
  }

  // Cheap duplicate check before any state is read for direction.
  const dup = await db.q1(
    'SELECT id, client_id, event_type, processing_status, occurred_at FROM access_events WHERE org_id = ? AND provider_id = ? AND external_event_id = ?',
    [orgId, provider.id, externalEventId]);
  if (dup) {
    // A redelivery is also the second chance for the attendance row, in case
    // the first attempt recorded the scan and then failed.
    if (dup.event_type === 'ENTRY' && ['PROCESSED', 'IGNORED_DUPLICATE'].includes(dup.processing_status)) {
      await markPresentFromScan(db, { orgId, clientId: dup.client_id, occurredAt: dup.occurred_at, tz });
    }
    return { status: 'duplicate', retryable: false, eventId: dup.id };
  }

  const { userId, clientId, mapping } = await resolvePerson(db, { orgId, providerId: provider.id, employeeNo: ev.employeeNo });
  const known = !!(userId || clientId);

  const settings = settingsIn || (await db.q1('SELECT * FROM gym_settings WHERE org_id = ?', [orgId])) || {};
  let eventType;
  let eligibility = null;
  // Toggle direction needs the person's state; for an unmatched scan it is
  // worked out when the scan is reconciled (reconcileHikEvent), not now.
  let directionPending = false;
  if (cls.kind === 'denied') {
    eventType = 'DENIED';
  } else {
    eventType = await hikDirection(db, { ev, device, config, orgId, branchId, userId, clientId, occurredAt, tz, settings });
    directionPending = !known && isToggleMode(device, config);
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
    externalUserId: ev.employeeNo,
    externalEventId,
    eventType,
    occurredAt,
    // Signed by the connector's per-connection secret and re-validated here.
    verificationStatus: 'verified',
    source: 'webhook',
    resolvedMember: known ? { userId, clientId } : null,
    payload: storedPayload(ev, { classification: cls.reason, eligibility, ...(directionPending ? { directionPending: true } : {}) }),
  });

  // The visit, for every screen that reads the daily attendance register.
  if (result.outcome === 'entered' || result.outcome === 'duplicate_entry') {
    await markPresentFromScan(db, { orgId, clientId, occurredAt, tz, overrideAbsent: result.outcome === 'entered' });
  }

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
  return { status: result.status, retryable: false, outcome: result.outcome, eventId: result.eventId, eligibility };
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

/**
 * Give one UNMATCHED Hikvision scan its second chance, now that its person
 * may be mapped. Called by ingest.reprocessUnmatched, in occurred_at order.
 *
 * The same rules as a live scan, applied as of the moment of the scan:
 *   - the mapping must belong to this gym (mappingBelongsToOrg);
 *   - a toggle-mode direction left pending is worked out now, from the
 *     person's state as replayed so far (hikDirection: double scans, stale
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
export async function reconcileHikEvent(db, row, { config = {}, tz, settings = {} }) {
  const orgId = row.org_id;
  const { userId, clientId, mapping } = await resolvePerson(db, { orgId, providerId: row.provider_id, employeeNo: row.external_user_id });
  if (!userId && !clientId) return { matched: false, applied: false, processing: 'UNMATCHED' };

  const payload = safeParse(row.payload_json) || {};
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
    eventType = await hikDirection(db, {
      ev: { attendanceStatus: payload.attendanceStatus }, device: { direction: 'both' },
      config: { ...config, direction_mode: 'toggle' }, orgId, branchId, userId, clientId, occurredAt, tz, settings,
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
  const result = await applyAccessEvent(db, { id: row.id, orgId, branchId, userId, clientId, eventType, occurredAt, clientOnly: true });
  const processing = PROCESSING[result.outcome] || 'ERROR';
  const errorReason = eventType === 'DENIED' && eligibility && eligibility !== 'eligible' ? eligibility : (result.reason || null);
  const { directionPending: _done, ...rest } = payload;
  await update(eventType, processing, errorReason, result.affectedOccupancy || 0, { ...rest, eligibility, reconciled: true });
  return { matched: true, applied: true, processing };
}

/** reprocessUnmatched's entry point for a Hikvision row: per-connection
 *  context loaded once, and serialized with live batches of the same
 *  connection so toggle state is never read mid-batch. */
export async function reconcileUnmatchedHik(db, row, cache = new Map()) {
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
  return withProviderLock(ctx.provider.id, () => reconcileHikEvent(db, row, ctx));
}

/** Load this connection's registered devices once per batch. */
export async function loadDevices(db, provider) {
  const rows = await db.q(
    `SELECT d.*, b.org_id AS branch_org_id FROM access_devices d
       LEFT JOIN branches b ON b.id = d.branch_id
      WHERE d.org_id = ? AND d.provider_id = ? AND d.status = 'ACTIVE'`, [provider.org_id, provider.id]);
  const map = new Map();
  for (const d of rows) map.set(d.device_identifier, { ...d, _branchOk: !d.branch_id || d.branch_org_id === provider.org_id });
  return map;
}

/** Terminals the connector last reported that are not registered to this
 *  connection. Their scans wait on the gym PC until the owner adds them. */
export async function unregisteredSerials(db, provider, reported) {
  const serials = (reported || []).map((d) => d?.serial).filter((s) => s && !s.startsWith('unidentified:'));
  if (!serials.length) return [];
  const known = await loadDevices(db, provider);
  return serials.filter((s) => !known.has(s));
}

/** Process a batch in order. When one scan fails, the same person's later
 *  scans wait for its retry: in or out is worked out from their order. */
export async function processConnectorBatch(db, { provider, config, events, now = Date.now() }) {
  return withProviderLock(provider.id, async () => {
    const tz = await getOrgTzCached(db, provider.org_id);
    const devicesBySerial = await loadDevices(db, provider);
    const settings = (await db.q1('SELECT * FROM gym_settings WHERE org_id = ?', [provider.org_id])) || {};
    const results = [];
    const failedFor = new Set();
    for (const raw of events.slice(0, MAX_BATCH)) {
      const person = raw?.employeeNo == null ? null : String(raw.employeeNo).trim();
      if (person && failedFor.has(person)) {
        results.push({ clientEventId: typeof raw.clientEventId === 'string' ? raw.clientEventId.slice(0, 80) : null, status: 'error', retryable: true, reason: 'waiting_for_earlier_scan' });
        continue;
      }
      try {
        results.push({
          clientEventId: typeof raw?.clientEventId === 'string' ? raw.clientEventId.slice(0, 80) : null,
          ...(await processConnectorEvent(db, { provider, config, raw, devicesBySerial, tz, settings, now })),
        });
      } catch (e) {
        // One bad event must not lose the rest; the connector retries this one.
        console.error('[hikvision] event processing failed:', e?.message || e);
        if (person) failedFor.add(person);
        results.push({ clientEventId: raw?.clientEventId || null, status: 'error', retryable: true, reason: 'server_error' });
      }
    }
    return results;
  });
}

const CONNECTOR_ONLINE_MS = 3 * 60 * 1000;
export const isConnectorOnline = (c, now = Date.now()) =>
  !!c?.last_heartbeat_at && now - Date.parse(c.last_heartbeat_at) < CONNECTOR_ONLINE_MS;

const safeParse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

/** What an owner may see about a connector. */
export function publicConnector(c, now = Date.now()) {
  if (!c) return null;
  return {
    online: isConnectorOnline(c, now),
    version: c.connector_version,
    hostname: c.hostname,
    startedAt: c.started_at,
    lastHeartbeatAt: c.last_heartbeat_at,
    lastDeliveryAt: c.last_delivery_at,
    lastEventAt: c.last_event_at,
    queuePending: Number(c.queue_pending) || 0,
    queueFailed: Number(c.queue_failed) || 0,
    eventsIgnored: Number(c.events_ignored) || 0,
    reconnectCount: Number(c.reconnect_count) || 0,
    devices: safeParse(c.devices_json) || [],
    diagnostics: safeParse(c.diagnostics_json) || {},
  };
}

const clampInt = (v, max = 1e9) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.min(Math.floor(n), max) : 0;
};
const isoOrNull = (v) => (typeof v === 'string' && Number.isFinite(Date.parse(v)) ? new Date(Date.parse(v)).toISOString() : null);
const shortStr = (v, max = 120) => (typeof v === 'string' ? v.slice(0, max) : null);

/** Heartbeat body -> sanitized row values. Unknown keys dropped. */
export function sanitizeHeartbeat(body) {
  const b = body && typeof body === 'object' ? body : {};
  const devices = Array.isArray(b.devices) ? b.devices.slice(0, 20).map((d) => ({
    serial: shortStr(d?.serial, 64),
    name: shortStr(d?.name, 80),
    model: shortStr(d?.model, 64),
    firmware: shortStr(d?.firmware, 64),
    online: !!d?.online,
    streamConnected: !!d?.streamConnected,
    lastContactAt: isoOrNull(d?.lastContactAt),
    lastEventAt: isoOrNull(d?.lastEventAt),
    reconnects: clampInt(d?.reconnects),
    lastError: shortStr(d?.lastError, 200),
  })).filter((d) => d.serial) : [];
  const diag = b.diagnostics && typeof b.diagnostics === 'object' ? b.diagnostics : {};
  const ignored = {};
  for (const [k, v] of Object.entries(diag.ignoredByReason || {}).slice(0, 20)) {
    if (/^[a-z_]{1,40}$/.test(k)) ignored[k] = clampInt(v);
  }
  return {
    version: shortStr(b.version, 40),
    hostname: shortStr(b.hostname, 80),
    startedAt: isoOrNull(b.startedAt),
    lastDeliveryAt: isoOrNull(b.lastDeliveryAt),
    lastEventAt: isoOrNull(b.lastEventAt),
    queuePending: clampInt(b.queue?.pending),
    queueFailed: clampInt(b.queue?.failed),
    eventsIgnored: Object.values(ignored).reduce((a, n) => a + n, 0),
    reconnects: devices.reduce((a, d) => a + d.reconnects, 0),
    devices,
    diagnostics: {
      ignoredByReason: ignored,
      deliveryFailures: clampInt(diag.deliveryFailures),
      lastDeliveryError: shortStr(diag.lastDeliveryError, 200),
    },
  };
}

/** Store a heartbeat; mark the devices it reports as seen. */
export async function recordHeartbeat(db, provider, body, now = new Date()) {
  const hb = sanitizeHeartbeat(body);
  const ts = now.toISOString();
  const existing = await db.q1('SELECT provider_id FROM access_connectors WHERE provider_id = ?', [provider.id]);
  const vals = [hb.version, hb.hostname, hb.startedAt, ts, hb.lastDeliveryAt, hb.lastEventAt, hb.queuePending,
    hb.queueFailed, hb.eventsIgnored, hb.reconnects, JSON.stringify(hb.devices), JSON.stringify(hb.diagnostics), ts];
  if (existing) {
    await db.run(
      `UPDATE access_connectors SET connector_version = ?, hostname = ?, started_at = ?, last_heartbeat_at = ?,
         last_delivery_at = ?, last_event_at = ?, queue_pending = ?, queue_failed = ?, events_ignored = ?,
         reconnect_count = ?, devices_json = ?, diagnostics_json = ?, updated_at = ?
       WHERE provider_id = ?`, [...vals, provider.id]);
  } else {
    await db.run(
      `INSERT INTO access_connectors (connector_version, hostname, started_at, last_heartbeat_at, last_delivery_at,
         last_event_at, queue_pending, queue_failed, events_ignored, reconnect_count, devices_json, diagnostics_json,
         updated_at, provider_id, org_id, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [...vals, provider.id, provider.org_id, ts]);
    await writeAudit(db, {
      orgId: provider.org_id, action: 'access.connector.first_contact', entityType: 'access_provider',
      entityId: provider.id, after: { version: hb.version, hostname: hb.hostname },
    });
  }
  // A signed heartbeat IS an end-to-end test of the connection.
  if (provider.status === 'CONFIGURED' || provider.status === 'ERROR') {
    await db.run(
      `UPDATE access_providers SET status = 'ACTIVE', last_tested_at = ?, last_test_ok = 1, last_test_error = NULL, updated_at = ?
        WHERE id = ? AND status IN ('CONFIGURED','ERROR')`, [ts, ts, provider.id]);   // never revives one disconnected meanwhile
  }
  // Devices are "seen" when the connector can reach them, and only the
  // devices registered to this connection are touched.
  const unknown = [];
  for (const d of hb.devices) {
    const row = await db.q1(
      `SELECT id FROM access_devices WHERE org_id = ? AND provider_id = ? AND device_identifier = ? AND status = 'ACTIVE'`,
      [provider.org_id, provider.id, d.serial]);
    if (!row) { unknown.push(d.serial); continue; }
    if (d.online) {
      await db.run('UPDATE access_devices SET last_seen_at = ?, firmware = COALESCE(?, firmware), updated_at = ? WHERE id = ?',
        [ts, d.firmware, ts, row.id]);
    }
  }
  return { ok: true, unregisteredDevices: unknown };
}

export default {
  validateConnectorEvent, classifyHikEvent, hikTimeToIso, freshness, hikEventKey,
  processConnectorEvent, reconcileHikEvent, processConnectorBatch, recordHeartbeat, sanitizeHeartbeat, publicConnector,
};
