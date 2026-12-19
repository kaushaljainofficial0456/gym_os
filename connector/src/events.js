// ============================================================
// FROM A DEVICE EVENT TO WHAT BARBELL IS SENT.
//
// One alertStream part is a JSON envelope:
//   { "ipAddress": "...", "macAddress": "...", "dateTime": "2026-12-19T10:15:02+05:30",
//     "eventType": "AccessControllerEvent", "eventState": "active",
//     "AccessControllerEvent": { "majorEventType": 5, "subEventType": 75,
//        "employeeNoString": "1001", "name": "...", "serialNo": 123, "frontSerialNo": 122,
//        "verifyNo": 1, "currentVerifyMode": "cardOrFaceOrFp", "attendanceStatus": "undefined",
//        "statusValue": 0, "FaceRect": {...}, "picturesNumber": 1, ... } }
//
// toCandidate() keeps a WHITELIST of device codes. The person's name,
// FaceRect, picture references, MAC/IP addresses and anything else the
// firmware adds are never copied, so they cannot be queued or sent.
//
// The classification here is only a pre-filter to save bandwidth and
// make diagnostics useful: Barbell re-classifies every event itself and
// does not trust this one.
// ============================================================
import { createHash } from 'node:crypto';

export const HIK_MAJOR_EVENT = 5;
export const DEFAULT_PASS_MINORS = [1, 38, 75];   // card, fingerprint, face passed
export const DEFAULT_DENY_MINORS = [39, 76];      // fingerprint, face comparison failed
export const HISTORICAL_WINDOW_MS = 10 * 60 * 1000;
const INVALID_VERIFY = new Set(['invalid', 'none', '']);
const PERSON = /^[A-Za-z0-9._-]{1,64}$/;

const int = (v) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
};
const str = (v, max = 64) => (v === null || v === undefined || v === '' ? null : String(v).trim().slice(0, max) || null);

/** Parse a part body. Returns { ok, envelope } or { ok:false, reason }. */
export function parsePartJson(body) {
  const text = Buffer.isBuffer(body) ? body.toString('utf8') : String(body || '');
  const trimmed = text.trim();
  if (!trimmed) return { ok: false, reason: 'empty_part' };
  if (trimmed.startsWith('<')) return { ok: false, reason: 'xml_part' };     // legacy XML notifications: not used
  try {
    const v = JSON.parse(trimmed);
    if (!v || typeof v !== 'object' || Array.isArray(v)) return { ok: false, reason: 'not_an_object' };
    return { ok: true, envelope: v };
  } catch {
    return { ok: false, reason: 'malformed_json' };
  }
}

/**
 * Envelope -> candidate event (whitelisted fields), or { ignore: reason }.
 * `deviceSerial` comes from GET /ISAPI/System/deviceInfo, never from the event.
 */
export function toCandidate(envelope, { deviceSerial, receivedAt, clockOffsetMs = null }) {
  const type = String(envelope.eventType || '');
  if (/heartbeat/i.test(type)) return { ignore: 'heartbeat' };
  if (type !== 'AccessControllerEvent') return { ignore: 'not_access_event' };
  const ace = envelope.AccessControllerEvent && typeof envelope.AccessControllerEvent === 'object'
    ? envelope.AccessControllerEvent : {};
  // Field lookup: inside AccessControllerEvent first, envelope second
  // (the reference device reports some of them at both levels).
  const pick = (k) => (ace[k] !== undefined ? ace[k] : envelope[k]);
  const major = int(pick('majorEventType'));
  const minor = int(pick('subEventType'));
  if (major == null || minor == null) return { ignore: 'missing_event_codes' };
  const occurredAt = str(envelope.dateTime ?? ace.dateTime, 40);
  if (!occurredAt || !Number.isFinite(Date.parse(occurredAt))) return { ignore: 'missing_or_bad_time' };
  // First NON-EMPTY of employeeNoString, then employeeNo: firmware can
  // send employeeNoString as "" alongside a numeric employeeNo, and an
  // empty string must not hide the number.
  const present = (v) => v !== undefined && v !== null && String(v).trim() !== '';
  const pickPresent = (k) => (present(ace[k]) ? ace[k] : present(envelope[k]) ? envelope[k] : undefined);
  const empRaw = pickPresent('employeeNoString') ?? pickPresent('employeeNo');
  let employeeNo = str(empRaw);
  if (employeeNo && !PERSON.test(employeeNo)) employeeNo = null;
  return {
    event: {
      deviceSerial,
      occurredAt,
      receivedAt,
      majorEventType: major,
      subEventType: minor,
      serialNo: int(pick('serialNo')),
      employeeNo,
      currentVerifyMode: str(pick('currentVerifyMode')),
      attendanceStatus: str(pick('attendanceStatus')),
      doorNo: int(pick('doorNo')) ?? int(envelope.channelID),
      deviceClockOffsetMs: Number.isFinite(clockOffsetMs) ? Math.round(clockOffsetMs) : null,
    },
  };
}

/** Same rules as the server (backend/src/services/access/hikvision.js). */
export function classify(ev, cfg = {}) {
  if (ev.majorEventType !== HIK_MAJOR_EVENT) return { kind: 'ignored', reason: 'not_access_event' };
  const pass = new Set(cfg.passMinorCodes?.length ? cfg.passMinorCodes : DEFAULT_PASS_MINORS);
  const deny = new Set(cfg.denyMinorCodes?.length ? cfg.denyMinorCodes : DEFAULT_DENY_MINORS);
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

/**
 * Is this a replay of the device's history rather than a person now?
 * The device clock is corrected by the measured offset (device - PC) when
 * one is known, so a terminal whose clock is a few minutes off does not
 * have every live scan mistaken for history.
 */
export function isHistorical(ev, windowMs = HISTORICAL_WINDOW_MS) {
  const occ = Date.parse(ev.occurredAt);
  const rec = Date.parse(ev.receivedAt);
  const off = Number.isFinite(ev.deviceClockOffsetMs) && Math.abs(ev.deviceClockOffsetMs) <= 86400_000 ? ev.deviceClockOffsetMs : 0;
  return rec - (occ - off) > windowMs;
}

/** The local dedup key (the server computes its own, the same way). */
export function eventKey(ev) {
  const occ = new Date(Date.parse(ev.occurredAt)).toISOString();
  if (ev.serialNo != null) return `hik:${ev.deviceSerial}:${ev.serialNo}:${occ}`;
  const h = createHash('sha256')
    .update([ev.deviceSerial, ev.employeeNo, occ, ev.majorEventType, ev.subEventType].join('|'))
    .digest('hex').slice(0, 32);
  return `hik:${ev.deviceSerial}:h:${h}`;
}
