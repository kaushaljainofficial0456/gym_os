// ============================================================
// LAN CONNECTOR INGRESS — vendor-neutral.
//
// Some devices live only on a gym's (or school's) private network: a
// Hikvision terminal at 192.168.x.x behind NAT cannot be reached from the
// cloud, and must not be exposed to it. A Barbell connector runs INSIDE that
// network, reads the device with the vendor's protocol (for Hikvision, ISAPI
// -- tools/device-connector/), and pushes CANONICAL events (canonical.js)
// out over https. Nothing is opened inbound; the device password never
// leaves the LAN.
//
// What authenticates a batch (routes/access.js does the first two):
//   * the connection must exist, use a connector, be enabled and inside its
//     provider's rollout gate;
//   * HMAC-SHA256 over "<x-barbell-timestamp>.<exact raw body>" with the
//     connection's secret, timestamp within 5 minutes (a captured request
//     cannot be replayed later), compared in constant time;
// and, here:
//   * optional public-IP pin;
//   * the device serial in the batch must be a terminal registered to THIS
//     connection. Unknown -> every event kept as REJECTED (and replayed once
//     the owner registers it); registered to another connection -> refused,
//     so one punch is never counted by two connections;
//   * the gym is the connection's. A gym id in the payload is ignored.
//
// Every event then goes through the ONE ingestion path (ingest.js).
// ============================================================
import { createHmac, timingSafeEqual } from 'node:crypto';
import { getOrgTzCached } from '../../utils/time.js';
import { ingestAccessEvent } from './ingest.js';
import { writeAudit } from './audit.js';
import { allowedIps } from './adms.js';
import { validateCanonicalEvent } from './canonical.js';
import { decideEventType } from './direction.js';
import { upsertExternalMember, memberIndex } from './essl/directory.js';

export const CONNECTOR_MAX_SKEW_SEC = 300;
export const CONNECTOR_MAX_EVENTS = 500;
const SERIAL = /^[A-Za-z0-9._:\-/]{1,120}$/;
const safeParse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

export function signConnectorBody(secret, timestamp, rawBody) {
  return createHmac('sha256', secret).update(`${timestamp}.${rawBody}`).digest('hex');
}

/** { ok } or { ok: false, reason } -- constant-time, replay-windowed. */
export function verifyConnectorSignature(secret, headers, rawBody, { now = Date.now() } = {}) {
  if (!secret) return { ok: false, reason: 'no connector secret configured' };
  const ts = headers['x-barbell-timestamp'];
  const sig = String(headers['x-barbell-signature'] || '');
  if (!ts || !sig) return { ok: false, reason: 'missing signature or timestamp header' };
  const skew = Math.abs(now / 1000 - Number(ts));
  if (!Number.isFinite(skew) || skew > CONNECTOR_MAX_SKEW_SEC) return { ok: false, reason: 'timestamp outside the accepted window (possible replay)' };
  const expected = Buffer.from(signConnectorBody(secret, ts, rawBody), 'utf8');
  const given = Buffer.from(sig, 'utf8');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return { ok: false, reason: 'signature mismatch' };
  return { ok: true };
}

/**
 * One signed batch from a connector:
 *   { connector: { version }, device: { serial, model?, firmware? }, events: [canonical...] }
 * `events` may be empty: that is a heartbeat.
 */
export async function ingestConnectorBatch(db, provider, body, { ip = '', now = Date.now() } = {}) {
  const orgId = provider.org_id;
  const config = safeParse(provider.config_json) || {};
  const ips = allowedIps(config);
  if (ips && !ips.has(ip)) {
    await writeAudit(db, {
      orgId, action: 'access.connector.rejected', entityType: 'access_provider', entityId: provider.id,
      reason: `batch from ${ip || 'an unknown address'}, not an allowed IP`, result: 'FAILED',
    });
    return { status: 403, body: { error: 'Forbidden.' } };
  }
  const serial = String(body?.device?.serial ?? '').trim();
  if (!SERIAL.test(serial)) return { status: 400, body: { error: 'device.serial is missing or unreadable.' } };
  const events = Array.isArray(body?.events) ? body.events : [];
  if (events.length > CONNECTOR_MAX_EVENTS) {
    return { status: 413, body: { error: `At most ${CONNECTOR_MAX_EVENTS} events per batch.` } };
  }

  const device = await db.q1(
    "SELECT * FROM access_devices WHERE org_id = ? AND device_identifier = ? AND status != 'REMOVED'", [orgId, serial]);
  let refuse = null;
  if (!device) refuse = `terminal ${serial} is not registered under Devices`;
  else if (device.provider_id !== provider.id) refuse = `terminal ${serial} is registered to a different connection`;

  const ts = new Date(now).toISOString();
  if (!refuse) {
    // Heartbeat: the connector reached the device and us.
    const model = String(body?.device?.model ?? '').slice(0, 60).replace(/[^\w .:/()-]/g, '');
    const fw = String(body?.device?.firmware ?? '').slice(0, 60).replace(/[^\w .:/()-]/g, '');
    const firmware = [model, fw].filter(Boolean).join(' ') || null;
    await db.run('UPDATE access_devices SET last_seen_at = ?, firmware = COALESCE(?, firmware), updated_at = ? WHERE id = ?',
      [ts, firmware, ts, device.id]);
  }

  const tz = await getOrgTzCached(db, orgId);
  const punchMode = config.punch_mode === 'status' ? 'status' : 'toggle';
  const summary = { received: events.length, accepted: 0, duplicates: 0, rejected: 0, unmatched: 0, unknownKind: 0, invalid: [] };
  // Oldest first: in toggle mode each punch's meaning depends on the last.
  const checked = events.map((e, i) => ({ i, v: validateCanonicalEvent(e, { tz, now }) }));
  checked.sort((a, b) => (a.v.ok && b.v.ok ? a.v.event.occurredAt.localeCompare(b.v.event.occurredAt) : 0));
  let index = null;
  const seenCodes = new Set();
  for (const { i, v } of checked) {
    if (!v.ok) { summary.rejected += 1; if (summary.invalid.length < 20) summary.invalid.push({ index: i, reason: v.reason }); continue; }
    const e = v.event;
    if (e.providerDeviceId && e.providerDeviceId !== serial) {
      summary.rejected += 1;
      if (summary.invalid.length < 20) summary.invalid.push({ index: i, reason: 'event names a different device than its batch' });
      continue;
    }
    let rejectReason = refuse;
    if (!rejectReason && v.future) rejectReason = 'punch time is ahead of the server clock -- check the device date and time';
    const eventType = rejectReason ? (e.kind === 'denied' ? 'DENIED' : 'UNKNOWN') : await decideEventType(db, {
      orgId, providerId: provider.id, branchId: provider.branch_id, deviceUserId: e.deviceUserId,
      occurredAt: e.occurredAt, device, kind: e.kind, direction: e.direction, punchMode,
    });
    if (eventType === 'UNKNOWN' && !rejectReason) summary.unknownKind += 1;
    const out = await ingestAccessEvent(db, {
      orgId,
      providerId: provider.id,
      deviceId: refuse ? null : device.id,
      branchId: provider.branch_id,
      externalUserId: e.deviceUserId,
      externalEventId: e.providerEventId,
      eventType,
      occurredAt: e.occurredAt,
      // Signed by a connector holding this connection's secret.
      verificationStatus: 'verified',
      source: 'poll',
      payload: { serial, kind: e.kind, direction: e.direction, ...(e.raw ? { raw: e.raw } : {}) },
      rejectReason,
      providerDeviceId: serial,
      authMethod: e.authMethod,
    });
    if (out.status === 'duplicate') summary.duplicates += 1;
    else if (out.status === 'rejected') summary.rejected += 1;
    else { summary.accepted += 1; if (out.outcome === 'unmatched') summary.unmatched += 1; }

    // Who the device knows: a first sighting of a device user id joins the
    // member directory as UNMATCHED (never auto-mapped by name).
    if (e.deviceUserId && !seenCodes.has(e.deviceUserId)) {
      seenCodes.add(e.deviceUserId);
      const known = await db.q1('SELECT id FROM access_external_members WHERE org_id = ? AND provider_id = ? AND external_user_id = ?',
        [orgId, provider.id, e.deviceUserId]);
      if (!known) {
        index = index || await memberIndex(db, orgId);
        await upsertExternalMember(db, { orgId, providerId: provider.id, externalUserId: e.deviceUserId, source: 'webhook', index });
      }
    }
  }
  if (refuse) {
    await writeAudit(db, {
      orgId, action: 'access.connector.unknown_terminal', entityType: 'access_provider', entityId: provider.id,
      reason: refuse, result: 'FAILED',
    });
  }
  await db.run('UPDATE access_providers SET last_polled_at = ?, updated_at = ? WHERE id = ?', [ts, ts, provider.id]);
  return { status: 200, body: { ok: true, deviceRegistered: !refuse, ...summary } };
}

export default { ingestConnectorBatch, verifyConnectorSignature, signConnectorBody, CONNECTOR_MAX_SKEW_SEC, CONNECTOR_MAX_EVENTS };
