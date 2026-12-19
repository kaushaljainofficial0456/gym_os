// ============================================================
// eSSL INTEGRATION STATUS — the numbers on the owner's eSSL panel.
//
// Every figure is a COUNT of something that happened, read from the
// tables, scoped to one gym. Nothing is green because it was configured:
// "connected" means a terminal or eBioServer actually talked to us
// recently, and device commands are split into sent and confirmed.
// ============================================================
import { getProvider, effectiveCapabilities } from '../providers/index.js';
import { ebioserverEnabledFor, EBIOSERVER_KEY, HIKVISION_KEY, providerEnabledFor } from './feature.js';
import { membershipSourceOf } from './validity.js';

// Every biometric connection the Biometric tab reports on: eSSL (terminal
// push and eBioServerNew) and the Hikvision LAN connector. (Name kept: the
// routes import it.)
export const ESSL_KEYS = Object.freeze(['essl', EBIOSERVER_KEY, HIKVISION_KEY]);
const METHOD = { essl: 'eSSL terminal push (ADMS)', [EBIOSERVER_KEY]: 'eSSL eBioServerNew', [HIKVISION_KEY]: 'Hikvision via LAN connector' };
const safeParse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };
const n = (v) => Number(v) || 0;

const UNREGISTERED = /^terminal (.+) is not registered under Devices$/;

export async function esslOverview(db, orgId, { now = Date.now() } = {}) {
  const day = new Date(now - 86400000).toISOString();
  const week = new Date(now - 7 * 86400000).toISOString();
  const recent = new Date(now - 30 * 60000).toISOString();
  const providers = await db.q(
    `SELECT * FROM access_providers WHERE org_id = ? AND status != 'DISABLED' AND provider_key IN (${ESSL_KEYS.map(() => '?').join(',')})
      ORDER BY created_at`, [orgId, ...ESSL_KEYS]);
  const ids = providers.map((p) => p.id);
  const inIds = ids.length ? `(${ids.map(() => '?').join(',')})` : '(NULL)';

  const connections = [];
  for (const p of providers) {
    const config = safeParse(p.config_json) || {};
    const caps = effectiveCapabilities(getProvider(p.provider_key), config);
    const dev = await db.q1(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN last_seen_at >= ? THEN 1 ELSE 0 END) AS online
         FROM access_devices WHERE org_id = ? AND provider_id = ? AND status = 'ACTIVE'`, [recent, orgId, p.id]);
    const ev = await db.q1(
      `SELECT COUNT(*) AS total,
              SUM(CASE WHEN received_at >= ? THEN 1 ELSE 0 END) AS day,
              SUM(CASE WHEN processing_status = 'REJECTED' AND received_at >= ? THEN 1 ELSE 0 END) AS rejected_day,
              SUM(CASE WHEN processing_status = 'UNMATCHED' THEN 1 ELSE 0 END) AS unmatched
         FROM access_events WHERE org_id = ? AND provider_id = ?`, [day, day, orgId, p.id]);
    const lastOk = await db.q1(
      `SELECT MAX(completed_at) AS at FROM access_sync_jobs WHERE org_id = ? AND provider_id = ? AND status = 'SUCCEEDED'`, [orgId, p.id]);
    const lastFail = await db.q1(
      `SELECT job_type, error_message, completed_at FROM access_sync_jobs
        WHERE org_id = ? AND provider_id = ? AND status = 'FAILED' ORDER BY completed_at DESC LIMIT 1`, [orgId, p.id]);
    const failedJobs = await db.q1(
      `SELECT COUNT(*) AS n FROM access_sync_jobs WHERE org_id = ? AND provider_id = ? AND status = 'FAILED' AND created_at >= ?`,
      [orgId, p.id, day]);
    const talkedRecently = (p.last_event_at && p.last_event_at >= day) || n(dev?.online) > 0;
    connections.push({
      id: p.id,
      name: p.display_name,
      providerKey: p.provider_key,
      method: METHOD[p.provider_key] || p.provider_key,
      status: p.status,
      // "Connected" is observed, never configured.
      connection: p.status === 'ERROR' ? 'error' : talkedRecently ? 'connected' : (p.last_event_at ? 'quiet' : 'waiting'),
      pilotEnabled: providerEnabledFor(p.provider_key, orgId),
      membershipSource: p.provider_key === EBIOSERVER_KEY ? membershipSourceOf(config) : 'barbell',
      capabilities: caps,
      devices: { total: n(dev?.total), online: n(dev?.online) },
      events: { total: n(ev?.total), last24h: n(ev?.day), rejected24h: n(ev?.rejected_day), unmatched: n(ev?.unmatched) },
      lastEventAt: p.last_event_at,
      lastPolledAt: p.last_polled_at,
      lastSuccessfulSyncAt: lastOk?.at || null,
      failedJobs24h: n(failedJobs?.n),
      lastError: p.status === 'ERROR' ? (p.last_test_error || null) : (lastFail ? `${lastFail.job_type}: ${lastFail.error_message}` : null),
      lastErrorAt: p.status === 'ERROR' ? p.last_tested_at : (lastFail?.completed_at || null),
    });
  }

  const dir = await db.q(
    `SELECT match_status, COUNT(*) AS n FROM access_external_members WHERE org_id = ? AND provider_id IN ${inIds} GROUP BY match_status`,
    [orgId, ...ids]);
  const directory = Object.fromEntries(['MATCHED', 'SUGGESTED', 'UNMATCHED', 'CONFLICT', 'IGNORED'].map((s) => [s, n(dir.find((r) => r.match_status === s)?.n)]));

  const ch = await db.q(
    `SELECT status, COUNT(*) AS n FROM access_membership_changes WHERE org_id = ? AND provider_id IN ${inIds} GROUP BY status`, [orgId, ...ids]);
  const changes = Object.fromEntries(['PROPOSED', 'APPLIED', 'REJECTED', 'SUPERSEDED', 'INFO'].map((s) => [s, n(ch.find((r) => r.status === s)?.n)]));

  const cm = await db.q(
    `SELECT status, COUNT(*) AS n FROM access_device_commands WHERE org_id = ? AND provider_id IN ${inIds} GROUP BY status`, [orgId, ...ids]);
  const commands = Object.fromEntries(['REQUESTED', 'SENT', 'ACKNOWLEDGED', 'FAILED', 'EXPIRED', 'SUPERSEDED', 'CANCELLED'].map((s) => [s, n(cm.find((r) => r.status === s)?.n)]));

  const unreg = await db.q(
    `SELECT error_reason, provider_id, COUNT(*) AS n, MAX(received_at) AS last FROM access_events
      WHERE org_id = ? AND provider_id IN ${inIds} AND processing_status = 'REJECTED' AND received_at >= ?
        AND error_reason LIKE 'terminal % is not registered under Devices'
      GROUP BY error_reason, provider_id ORDER BY last DESC LIMIT 20`, [orgId, ...ids, week]);
  const unregisteredTerminals = unreg.map((r) => ({
    serial: (UNREGISTERED.exec(r.error_reason) || [])[1] || null, providerId: r.provider_id, punches: n(r.n), lastSeenAt: r.last,
  })).filter((x) => x.serial);

  return {
    connections,
    totals: {
      connectedDevices: connections.reduce((s, c) => s + c.devices.online, 0),
      devices: connections.reduce((s, c) => s + c.devices.total, 0),
      importedMembers: Object.values(directory).reduce((s, v) => s + v, 0),
      attendanceEvents24h: connections.reduce((s, c) => s + c.events.last24h, 0),
      failedImports24h: connections.reduce((s, c) => s + c.failedJobs24h, 0),
      pendingMappings: directory.SUGGESTED + directory.UNMATCHED + directory.CONFLICT,
      pendingMembershipChanges: changes.PROPOSED,
    },
    directory,
    membershipChanges: changes,
    commands,
    unregisteredTerminals,
    pilot: { ebioserverEnabled: ebioserverEnabledFor(orgId) },
  };
}

export default { esslOverview, ESSL_KEYS };
