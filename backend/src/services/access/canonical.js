// ============================================================
// THE CANONICAL ATTENDANCE EVENT — what every provider is translated into.
//
// Adapters and LAN connectors speak their vendor's protocol (ISAPI, SOAP,
// ADMS ...) and hand the core THIS shape; the core never learns a vendor
// protocol (docs/integrations/UNIVERSAL_DEVICE_ARCHITECTURE.md).
//
//   providerEventId    the device's own event identity -> dedup key
//   providerDeviceId   the device's serial, as the device reports it
//   deviceUserId       the person's id ON THE DEVICE (opaque)
//   eventTimestamp     ISO-8601 with an offset, or a local wall time
//                      ("YYYY-MM-DD HH:MM:SS") read in the gym's timezone
//   kind               'granted' | 'denied' | 'unknown'
//   direction          'in' | 'out' | null
//   authMethod         face | fingerprint | card | pin | password | qr |
//                      palm | vein | combined | other | null
//   raw                a SMALL, already-reduced copy of the vendor record
//
// WHAT IS NOT IN IT, ON PURPOSE:
//   * gym / org id. A payload's word for which gym it belongs to is never
//     trusted; the gym comes from the authenticated connection.
//   * names, card numbers, photos, templates. The redaction in ingest.js
//     is the backstop, not the plan.
//
// NOTHING IS FILLED IN THAT THE DEVICE DID NOT SAY. A missing direction
// stays null (the connection's punch mode may decide it), a missing auth
// method stays null, a 'kind' the connector could not classify is
// 'unknown' -- which is stored and shown, and never counts as attendance.
// ============================================================
import { localToUtcIso, MAX_CLOCK_AHEAD_MS } from './adms.js';

export const KINDS = Object.freeze(['granted', 'denied', 'unknown']);
export const AUTH_METHODS = Object.freeze(['face', 'fingerprint', 'card', 'pin', 'password', 'qr', 'palm', 'vein', 'combined', 'other']);

const ID = /^[A-Za-z0-9._:@\-/]{1,200}$/;
const DEVICE_ID = /^[A-Za-z0-9._:\-/]{1,120}$/;
const USER_ID = /^[A-Za-z0-9._\-/]{1,64}$/;
const ISO_OFFSET = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}:?\d{2})$/;
const LOCAL = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(:\d{2})?$/;

/** An event time -> UTC ISO, or null. Offsets are honoured; bare wall times are the gym's. */
export function eventInstant(value, tz) {
  const s = String(value ?? '').trim();
  if (ISO_OFFSET.test(s)) {
    const t = Date.parse(s);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
  }
  if (LOCAL.test(s)) return localToUtcIso(s.replace('T', ' ').length === 16 ? `${s.replace('T', ' ')}:00` : s.replace('T', ' '), tz);
  return null;
}

/**
 * Validate one canonical event. Returns { ok: true, event } with the
 * values normalized, or { ok: false, reason } -- the reason is what the
 * owner sees on a refused event, so it is plain.
 */
export function validateCanonicalEvent(input, { tz, now = Date.now() } = {}) {
  const e = input && typeof input === 'object' ? input : {};
  const providerEventId = e.providerEventId == null ? null : String(e.providerEventId);
  if (!providerEventId || !ID.test(providerEventId)) return { ok: false, reason: 'missing or unreadable event id' };
  const providerDeviceId = e.providerDeviceId == null || e.providerDeviceId === '' ? null : String(e.providerDeviceId);
  if (providerDeviceId && !DEVICE_ID.test(providerDeviceId)) return { ok: false, reason: 'unreadable device id' };
  const deviceUserId = e.deviceUserId == null || e.deviceUserId === '' ? null : String(e.deviceUserId).trim();
  if (deviceUserId && !USER_ID.test(deviceUserId)) return { ok: false, reason: 'unreadable device user id' };
  const kind = KINDS.includes(e.kind) ? e.kind : 'unknown';
  const direction = e.direction === 'in' || e.direction === 'out' ? e.direction : null;
  const authMethod = AUTH_METHODS.includes(e.authMethod) ? e.authMethod : null;
  const occurredAt = eventInstant(e.eventTimestamp, tz);
  if (!occurredAt) return { ok: false, reason: 'unreadable event time' };
  const future = Date.parse(occurredAt) > now + MAX_CLOCK_AHEAD_MS;
  let raw = null;
  if (e.raw && typeof e.raw === 'object' && !Array.isArray(e.raw)) {
    // Small and flat: a debugging reference, not a second event store.
    raw = Object.fromEntries(Object.entries(e.raw).slice(0, 20)
      .filter(([, v]) => v == null || ['string', 'number', 'boolean'].includes(typeof v))
      .map(([k, v]) => [String(k).slice(0, 40), typeof v === 'string' ? v.slice(0, 120) : v]));
  }
  return {
    ok: true,
    future,
    event: { providerEventId, providerDeviceId, deviceUserId, occurredAt, kind, direction, authMethod, raw },
  };
}

export default { validateCanonicalEvent, eventInstant, KINDS, AUTH_METHODS };
