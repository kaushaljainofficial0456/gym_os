// ============================================================
// eBioServerNew WEB HOOK DELIVERIES -> access events.
//
// The route (routes/access.js, POST /api/access/essl/hook/:id/:token) has
// already checked the connection exists, is an eBioServerNew connection,
// is allowed by the rollout gate, and that the URL token matches. This
// does the rest, and hands every punch to the ONE ingestion path
// (ingest.js) -- there is no second attendance pipeline:
//
//   * optional public-IP pin, as on the terminal (ADMS) connection;
//   * decrypt when the body is encrypted; refuse plaintext when the
//     connection requires encryption (the default);
//   * a punch naming a terminal serial must name one registered to THIS
//     connection. An unknown serial is recorded as REJECTED -- visible to
//     the owner, who can register it -- and a serial that belongs to a
//     different connection is refused outright, because the same punch
//     arriving by two routes would be counted twice;
//   * device time is read in the gym's timezone; a punch timed more than
//     15 minutes in the future is refused (a fast terminal clock);
//   * each punch's id is serial-independent (code + device time), shared
//     with API polling, so the web hook and polling never double-count;
//   * a first sighting of an employee code adds it to the member directory
//     as UNMATCHED, so the owner sees who the terminals know.
// ============================================================
import { getOrgTzCached } from '../../../utils/time.js';
import { ingestAccessEvent } from '../ingest.js';
import { writeAudit } from '../audit.js';
import { readSecret } from '../secrets.js';
import { localToUtcIso, allowedIps, MAX_CLOCK_AHEAD_MS } from '../adms.js';
import { readDelivery, pickPunch } from './webhook.js';
import { parseLocalDateTime, directionOf, DATE_FORMATS, EMPLOYEE_CODE } from './formats.js';
import { esslPunchId } from './ebioserver.js';
import { upsertExternalMember, memberIndex } from './directory.js';

const safeParse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

export function encryptionRequired(config) {
  return String(config?.webhook_encryption || 'required') !== 'optional';
}

/**
 * @returns {{ status: number, text: string, summary?: object }}
 * `text` is what eBioServerNew reads: "Success" when the delivery was
 * taken (duplicates included -- a resend must stop resending).
 */
export async function ingestEbioserverDelivery(db, provider, rawBody, { ip = '', now = Date.now() } = {}) {
  const config = safeParse(provider.config_json) || {};
  const orgId = provider.org_id;

  const ips = allowedIps(config);
  if (ips && !ips.has(ip)) {
    await writeAudit(db, {
      orgId, action: 'access.essl.webhook_rejected', entityType: 'access_provider', entityId: provider.id,
      reason: `delivery from ${ip || 'an unknown address'}, not an allowed IP`, result: 'FAILED',
    });
    return { status: 403, text: 'Forbidden' };
  }

  const password = await readSecret(db, { providerId: provider.id, kind: 'webhook_secret' });
  const delivery = readDelivery(rawBody, { password, requireEncryption: encryptionRequired(config) });
  if (delivery.error) {
    await writeAudit(db, {
      orgId, action: 'access.essl.webhook_unreadable', entityType: 'access_provider', entityId: provider.id,
      reason: delivery.error, result: 'FAILED',
    });
    return { status: 400, text: 'Error' };
  }

  const tz = await getOrgTzCached(db, orgId);
  const devices = await db.q(
    "SELECT id, provider_id, device_identifier, status FROM access_devices WHERE org_id = ? AND status != 'REMOVED'", [orgId]);
  const bySerial = new Map(devices.map((d) => [String(d.device_identifier), d]));
  const dateFormat = DATE_FORMATS.includes(config.log_date_format) ? config.log_date_format : DATE_FORMATS[0];
  const summary = { received: delivery.punches.length, accepted: 0, duplicates: 0, rejected: 0, unmatched: 0, unknownSerials: [] };
  let index = null;
  const seenCodes = new Set();

  for (const raw of delivery.punches) {
    const p = pickPunch(raw);
    if (!p.code || !EMPLOYEE_CODE.test(p.code)) { summary.rejected += 1; continue; }
    const local = parseLocalDateTime(p.logDate, dateFormat);
    const occurredAt = local ? localToUtcIso(local, tz) : null;
    const payload = { sn: p.serial, code: p.code, local: p.logDate, direction: p.direction, deviceDirection: p.deviceDirection, workCode: p.workCode };

    let deviceId = null;
    let rejectReason = null;
    if (p.serial) {
      const d = bySerial.get(p.serial);
      if (!d) {
        rejectReason = `terminal ${p.serial} is not registered under Devices`;
        if (!summary.unknownSerials.includes(p.serial)) summary.unknownSerials.push(p.serial);
      } else if (d.provider_id !== provider.id) {
        rejectReason = `terminal ${p.serial} is registered to a different connection`;
      } else {
        deviceId = d.id;
      }
    }
    if (!rejectReason && occurredAt && Date.parse(occurredAt) > now + MAX_CLOCK_AHEAD_MS) {
      rejectReason = 'punch time is ahead of the server clock -- check the terminal date and time';
    }

    const out = await ingestAccessEvent(db, {
      orgId,
      providerId: provider.id,
      deviceId,
      branchId: provider.branch_id,
      externalUserId: p.code,
      // Without a readable time there is no stable identity for the punch.
      externalEventId: local ? esslPunchId(p.code, local) : null,
      eventType: directionOf(p.direction),
      occurredAt,
      verificationStatus: 'unverified',
      source: 'webhook',
      payload,
      rejectReason,
    });
    if (out.status === 'duplicate') summary.duplicates += 1;
    else if (out.status === 'rejected') summary.rejected += 1;
    else { summary.accepted += 1; if (out.outcome === 'unmatched') summary.unmatched += 1; }

    // Who the terminals know: first sighting of a code -> directory row.
    if (!seenCodes.has(p.code)) {
      seenCodes.add(p.code);
      const known = await db.q1('SELECT id FROM access_external_members WHERE org_id = ? AND provider_id = ? AND external_user_id = ?',
        [orgId, provider.id, p.code]);
      if (!known) {
        index = index || await memberIndex(db, orgId);
        await upsertExternalMember(db, { orgId, providerId: provider.id, externalUserId: p.code, source: 'webhook', index });
      }
    }
  }

  if (summary.unknownSerials.length) {
    await writeAudit(db, {
      orgId, action: 'access.essl.unknown_terminal', entityType: 'access_provider', entityId: provider.id,
      reason: `punches from unregistered terminal${summary.unknownSerials.length === 1 ? '' : 's'} ${summary.unknownSerials.slice(0, 5).join(', ')}`,
      result: 'FAILED',
    });
  }
  return { status: 200, text: 'Success', summary };
}

export default { ingestEbioserverDelivery, encryptionRequired };
