// ============================================================
// HIKVISION — the adapter (thin, by design).
//
// Barbell reaches a Hikvision access terminal through the LAN connector
// (tools/device-connector/hikvision-connector.mjs), which speaks ISAPI to the
// device inside the gym's network and pushes canonical events here
// (services/access/connector.js). So this adapter holds NO protocol code:
// it declares what the connection can do, generates its signing secret,
// and reports health from what the connector has actually done.
//
// What is and is not claimed (docs/integrations/HIKVISION_DS-K1T320EFWX.md):
//   attendance        via connector polling ISAPI AcsEvent    simulated tests only
//   device health     connector heartbeat + device firmware   simulated tests only
//   event meaning     which event codes are a verified face / fingerprint /
//                     card is NOT public -- configured per device after a
//                     hardware test; until then events arrive as 'unknown'
//                     and never count as attendance
//   member sync, access control, validity   not built (unverified ISAPI)
// Rollout-gated: HIKVISION_ISAPI_ENABLED / HIKVISION_PILOT_ORG_IDS.
// ============================================================
import { randomBytes } from 'node:crypto';
import { registerProvider } from '../providers/index.js';
import { HIKVISION_KEY } from '../essl/feature.js';

const HEARTBEAT_FRESH_MS = 10 * 60 * 1000;

export const hikvisionAdapter = {
  key: HIKVISION_KEY,
  name: 'Hikvision terminal (LAN connector, pilot)',
  kind: 'vendor',
  authType: 'hmac',
  manufacturer: 'hikvision',
  connectionMethod: 'lan_connector',
  docsUrl: 'https://tpp.hikvision.com/Wiki/ISAPI/',
  description:
    'For Hikvision face / fingerprint terminals on the gym\'s own network (for example DS-K1T320EFWX). '
    + 'A small Barbell connector runs on a computer at the gym, reads the terminal over ISAPI and sends each '
    + 'punch to Barbell. No port is opened to the internet and the terminal password stays at the gym. '
    + 'Pilot: confirm it on your own terminal before relying on it.',
  requiredFields: [
    { key: 'punch_mode', label: 'How members punch', secret: false, optional: true,
      options: [
        ['toggle', 'One terminal, in and out'],
        ['status', 'The terminal records check-in / check-out'],
      ],
      help: 'In and out: each punch alternates. Choose the second only if the terminal is set to record attendance status.' },
    { key: 'allowed_ips', label: 'Gym public IP (optional)', secret: false, optional: true,
      help: 'Only accept the connector from this address. Comma-separate several.' },
  ],
  capabilities: {
    supportsWebhooks: true,          // the connector pushes
    supportsDeviceStatus: true,
    supportsEntryExitEvents: true,
    supportsTestConnection: true,
    supportsBranchMapping: true,
  },

  /** The connector's signing secret: shown once at connect and on rotation. */
  generatedSecrets() {
    return { webhook_secret: randomBytes(32).toString('hex') };
  },

  /** The generic signed-webhook route is not the connector's route. */
  async verifyWebhook() {
    return { ok: false, reason: 'Hikvision connectors post to /api/access/connector/:id/events' };
  },

  async testConnection(ctx) {
    const devices = await ctx.db.q(
      `SELECT device_name, device_identifier, last_seen_at, last_event_at, firmware FROM access_devices
        WHERE org_id = ? AND provider_id = ? AND status = 'ACTIVE' ORDER BY last_seen_at DESC`, [ctx.orgId, ctx.provider.id]);
    if (!devices.length) {
      return { ok: false, message: 'Register the terminal under Devices with the serial number the connector reports (run its "probe" command).' };
    }
    const d = devices.find((x) => x.last_seen_at);
    if (!d) {
      return { ok: false, message: 'The connector has not reported yet. Start it on a computer at the gym ("run" command).', details: { awaitingConnector: true } };
    }
    const age = Date.now() - Date.parse(d.last_seen_at);
    if (age > HEARTBEAT_FRESH_MS) {
      return { ok: false, message: `The connector last reported ${d.last_seen_at}. Check that it is still running and the terminal is reachable from it.` };
    }
    return {
      ok: true,
      message: `${d.device_name || d.device_identifier} reported through the connector at ${d.last_seen_at}`
        + (d.firmware ? ` (${d.firmware})` : '') + (d.last_event_at ? `; last punch ${d.last_event_at}.` : '; no punch yet.'),
    };
  },

  async getDeviceStatus(ctx, serial) {
    const d = await ctx.db.q1('SELECT last_seen_at FROM access_devices WHERE org_id = ? AND provider_id = ? AND device_identifier = ?',
      [ctx.orgId, ctx.provider.id, String(serial)]);
    return { online: !!d?.last_seen_at && Date.now() - Date.parse(d.last_seen_at) < HEARTBEAT_FRESH_MS, lastSeenAt: d?.last_seen_at || null };
  },
};

registerProvider(hikvisionAdapter);

export default hikvisionAdapter;
