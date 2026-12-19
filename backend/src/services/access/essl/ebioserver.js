// ============================================================
// eSSL eBioServerNew — the adapter.
//
// eBioServerNew is eSSL's Windows/IIS middleware that sits between a
// gym's terminals and other software. It offers two documented surfaces
// (docs/integrations/ESSL_API_CAPABILITIES.md has the method-by-method
// classification):
//
//   * a WEB HOOK it pushes punches to -- works even when the gym's server
//     is only on the local network, because the gym's server calls US;
//   * a SOAP WEB API Barbell can call -- only when the gym has published
//     its eBioServer on the internet over https.
//
// So a connection can be webhook-only (attendance), API-only, or both.
// Everything that needs the API is turned on by its config (see
// requiresConfig) and every capability flag below says only what eSSL's
// documentation actually supports:
//
//   attendance          webhook push; API polling by log id (cursor)
//   member import       GetEmployeeCodes + GetEmployeeDetails (name,
//                       location) -- the documented details carry NO
//                       validity dates, so supportsValidityRead is false
//   validity write      UpdateEmployeewithExpiryDates -- the DATE FORMAT
//                       is undocumented, so it stays off until the owner
//                       names one and turns it on
//   block / unblock     DeviceCommand_BlockUnBlockUser -- answered by the
//                       server; there is no documented way to learn
//                       whether the terminal applied it, so
//                       supportsCommandAck is false and commands stop at
//                       SENT
//
// Never fetched or stored: fingerprint / face templates, photos, card
// numbers, GPS. The methods that would move them (EnrollUserFP,
// UpdateEmployeePhoto, ...) are not called anywhere.
// ============================================================
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { registerProvider } from '../providers/index.js';
import { readSecret } from '../secrets.js';
import { soapCall } from './soap.js';
import {
  DATE_FORMATS, classifyResult, splitRecords, parseDeviceLogs, directionOf, formatDateAs, EMPLOYEE_CODE,
} from './formats.js';
import { generateWebhookPassword } from './webhook.js';
import { EBIOSERVER_KEY } from './feature.js';

const on = (v) => v === true || v === 'on' || v === 'true' || v === 1 || v === '1';
const hasApi = (c) => !!c.baseUrl && !!c.username;

export const EBIOSERVER_CONFIG_KEYS = Object.freeze([
  'baseUrl', 'username', 'location_code', 'membership_source', 'access_control', 'validity_push',
  'expiry_date_format', 'log_date_format', 'polling', 'pollIntervalSec', 'webhook_encryption', 'allowed_ips',
]);

/** The eSSL "Punch" -> Barbell event identity, shared by webhook and polling so one punch is one event. */
export function esslPunchId(code, local) {
  return `essl:${String(code).trim()}:${String(local).trim()}`;
}

async function creds(ctx) {
  const password = await readSecret(ctx.db, { providerId: ctx.provider.id, kind: 'password' });
  if (!password) throw Object.assign(new Error('No eBioServer password is saved for this connection.'), { code: 'no_credentials' });
  return { UserName: ctx.provider.config.username, Password: password };
}

/** Replace any echo of the login in text eBioServer sent back. */
function scrub(text, c) {
  if (text == null) return text;
  let s = String(text);
  for (const v of [c.Password, c.UserName]) {
    if (v && String(v).length >= 3) s = s.split(String(v)).join('••••');
  }
  return s;
}

/**
 * One SOAP call with the connection's credentials prepended, as every
 * eBioServerNew method expects. Faults and results are scrubbed of the
 * login before anything else sees them: an ASP.NET error that echoes a
 * parameter must not put the gym's password into a message, a log or the
 * owner's screen.
 */
async function call(ctx, method, params = [], opts = {}) {
  const c = await creds(ctx);
  const res = await soapCall({
    url: ctx.provider.config.baseUrl,
    method,
    params: [['UserName', c.UserName], ['Password', c.Password], ...params],
    ...opts,
    fetchImpl: ctx.fetchImpl || opts.fetchImpl,
  });
  return { ...res, fault: scrub(res.fault, c), result: scrub(res.result, c) };
}

/** A transport / HTTP / SOAP failure -> a message that never includes the request. */
function failureMessage(res) {
  if (res.fault) return `eBioServer did not answer the request (${String(res.fault).slice(0, 160)}).`;
  return `eBioServer answered HTTP ${res.status}.`;
}

/** Is a failure worth retrying (network, timeout, 5xx) or final (refusal, 4xx)? */
function transient(res) {
  return !res || res.status === 0 || res.status >= 500 || res.status === 429;
}

function constantTimeEqual(a, b) {
  const x = Buffer.from(String(a || ''), 'utf8');
  const y = Buffer.from(String(b || ''), 'utf8');
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
}

export const ebioserverAdapter = {
  key: EBIOSERVER_KEY,
  name: 'eSSL eBioServerNew (pilot)',
  kind: 'vendor',
  authType: 'basic',
  // Access changes go through the device command queue (commands.js), so
  // they are tracked REQUESTED -> SENT, never assumed applied.
  commandQueue: true,
  docsUrl: 'https://www.esslsecurity.com/eSSL-eBioserver-New',
  description:
    'For gyms whose terminals report to eSSL eBioServerNew. eBioServerNew pushes every punch to Barbell (web hook), '
    + 'and -- if your eBioServer is published on the internet over https -- Barbell can also import your member list '
    + 'and send block / unblock to your terminals. Fingerprints and faces never leave eSSL.',
  requiredFields: [
    { key: 'base_url', label: 'eBioServer web service address (optional)', secret: false, optional: true,
      help: 'Only if your eBioServer is reachable from the internet over https, e.g. https://ebio.yourgym.in/webservice.asmx. Leave blank to use the web hook only.' },
    { key: 'username', label: 'eBioServer user name (optional)', secret: false, optional: true,
      help: 'The eBioServer login the web service accepts. Needed only with the address above.' },
    { key: 'password', label: 'eBioServer password (optional)', secret: true, optional: true,
      help: 'Stored encrypted. Never shown again.' },
    { key: 'location_code', label: 'eBioServer location code (optional)', secret: false, optional: true,
      help: 'Limit this connection to one eBioServer location. Blank = every location the login can see.' },
    { key: 'membership_source', label: 'Who owns membership expiry dates', secret: false, optional: true,
      options: [
        ['barbell', 'Barbell (memberships are managed in Barbell)'],
        ['essl', 'My eSSL software (Barbell follows it)'],
        ['off', 'Do not compare expiry dates'],
      ],
      help: 'Barbell: eSSL dates are compared and differences listed, never applied. eSSL: later expiry dates are applied; earlier ones wait for your approval.' },
  ],
  capabilities: {
    supportsApiKey: false,
    supportsWebhooks: true,
    supportsPolling: true,
    supportsDeviceStatus: true,
    supportsHistoricalImport: true,
    supportsMemberSync: true,
    supportsAccessPermissionSync: true,
    supportsBranchMapping: true,
    supportsEntryExitEvents: true,
    supportsTestConnection: true,
    supportsValidityRead: false,
    supportsValidityWrite: true,
    supportsCommandAck: false,
  },
  requiresConfig: {
    supportsPolling: (c) => hasApi(c) && on(c.polling),
    supportsHistoricalImport: hasApi,
    supportsMemberSync: hasApi,
    // The owner's explicit opt-in, on top of a reachable API.
    supportsAccessPermissionSync: (c) => hasApi(c) && on(c.access_control),
    supportsValidityWrite: (c) => hasApi(c) && on(c.validity_push) && DATE_FORMATS.includes(c.expiry_date_format) && !!c.location_code,
  },

  /** Generated at connect time and on rotation: shown to the owner once. */
  generatedSecrets() {
    return {
      // The URL token: what actually authenticates a delivery.
      bearer: randomBytes(32).toString('base64url'),
      // The 32-character key typed into eBioServerNew's web hook password.
      webhook_secret: generateWebhookPassword(),
    };
  },

  /** The generic HMAC webhook route is not how eBioServerNew delivers. */
  async verifyWebhook() {
    return { ok: false, reason: 'eBioServerNew deliveries use the eSSL web hook address shown on the connection' };
  },

  /** Constant-time check of the token in the web hook URL. */
  async verifyHookToken(ctx, token) {
    const stored = await readSecret(ctx.db, { providerId: ctx.provider.id, kind: 'bearer' });
    return constantTimeEqual(stored, token);
  },

  async testConnection(ctx) {
    const c = ctx.provider.config || {};
    if (hasApi(c)) {
      let res;
      try {
        res = await call(ctx, 'GetDeviceList', [['Location', c.location_code || '']]);
      } catch (e) {
        if (e.code === 'no_credentials' || e.code === 'unsafe_url') return { ok: false, message: e.message };
        return { ok: false, message: `Could not reach eBioServer: ${e?.cause?.code || e?.name || 'network error'}.` };
      }
      if (!res.ok) return { ok: false, message: failureMessage(res) };
      const verdict = classifyResult(res.result);
      if (!verdict.ok) return { ok: false, message: `eBioServer refused: ${verdict.message}` };
      const records = splitRecords(res.result);
      return {
        ok: true,
        message: `eBioServer answered and listed ${records.length} device record${records.length === 1 ? '' : 's'}. `
          + 'Register each terminal under Devices by its serial number.',
        // Raw, because the field order of GetDeviceList is not documented:
        // shown to the owner to read, never parsed into devices by guesswork.
        details: { deviceRecords: records.slice(0, 20).map((r) => r.join(', ')) },
      };
    }
    // Web hook only: traffic flows eBioServer -> Barbell, so the test is
    // whether anything has actually arrived.
    if (!ctx.provider.last_event_at) {
      return {
        ok: false,
        message: 'Waiting for the first delivery. In eBioServerNew, open Utilities -> Web Hook, paste this connection\'s web hook address and key, and save.',
        details: { awaitingFirstEvent: true },
      };
    }
    return { ok: true, message: `Last punch received ${ctx.provider.last_event_at}.` };
  },

  async getDeviceStatus(ctx, serial) {
    const c = ctx.provider.config || {};
    const d = await ctx.db.q1('SELECT last_seen_at FROM access_devices WHERE org_id = ? AND provider_id = ? AND device_identifier = ?',
      [ctx.orgId, ctx.provider.id, String(serial)]);
    if (!hasApi(c)) return { online: null, lastSeenAt: d?.last_seen_at || null };
    const res = await call(ctx, 'GetDeviceLastPing', [['DeviceSerialNumber', String(serial)]]);
    const verdict = res.ok ? classifyResult(res.result) : { ok: false, message: failureMessage(res) };
    // The answer's format is undocumented: reported as eSSL wrote it, not
    // turned into an "online" verdict nobody can vouch for.
    return { online: null, lastSeenAt: d?.last_seen_at || null, lastPingRaw: verdict.ok ? verdict.message : null, error: verdict.ok ? null : verdict.message };
  },

  /**
   * One page of punches after `cursor` (an eBioServer log id), via
   * GetDeviceLogsByLogId -- documented to return log id, time, employee
   * code, device, location and direction. Returns normalized events plus
   * the next cursor; `done` when the page came back short or did not move.
   */
  async fetchEventPage(ctx, { cursor = '0', limit = 200 } = {}) {
    const c = ctx.provider.config || {};
    const res = await call(ctx, 'GetDeviceLogsByLogId', [
      ['Location', c.location_code || ''], ['LogId', String(cursor || '0')], ['LogCount', String(limit)],
    ], { timeoutMs: 15000 });
    if (!res.ok) throw Object.assign(new Error(failureMessage(res)), { code: transient(res) ? 'transient' : 'http_error' });
    const raw = String(res.result || '').trim();
    // An empty answer is "nothing newer", not an error.
    if (raw && !splitRecords(raw).length) return { events: [], nextCursor: cursor, done: true, unreadable: 0 };
    if (raw) {
      const verdict = classifyResult(raw);
      if (!verdict.ok && !/^\d/.test(raw)) throw Object.assign(new Error(`eBioServer refused: ${verdict.message}`), { code: 'refused' });
    }
    const { punches, bad } = parseDeviceLogs(raw, { dateFormat: c.log_date_format || DATE_FORMATS[0] });
    const devices = await ctx.db.q(
      "SELECT id, device_name, device_identifier FROM access_devices WHERE org_id = ? AND provider_id = ? AND status = 'ACTIVE'",
      [ctx.orgId, ctx.provider.id]);
    let next = Number(cursor) || 0;
    const events = punches.map((p) => {
      next = Math.max(next, Number(p.logId));
      // The log names the device, not its serial; attributed only on an
      // exact, unique name match, otherwise left to the connection's branch.
      const named = devices.filter((d) => d.device_name && p.deviceName
        && d.device_name.trim().toLowerCase() === p.deviceName.trim().toLowerCase());
      return {
        externalUserId: p.code,
        externalEventId: esslPunchId(p.code, p.local),
        local: p.local,
        eventType: directionOf(p.direction),
        deviceId: named.length === 1 ? named[0].id : null,
        payload: { logId: p.logId, code: p.code, local: p.local, device: p.deviceName, direction: p.direction },
      };
    });
    const done = punches.length + bad < limit || String(next) === String(cursor);
    return { events, nextCursor: String(next), done, unreadable: bad };
  },

  /** Every employee code the login can see (GetEmployeeCodes). */
  async listEmployeeCodes(ctx) {
    const c = ctx.provider.config || {};
    const res = await call(ctx, 'GetEmployeeCodes', [['EmployeeLocation', c.location_code || '']], { timeoutMs: 20000 });
    if (!res.ok) throw Object.assign(new Error(failureMessage(res)), { code: transient(res) ? 'transient' : 'http_error' });
    const raw = String(res.result || '');
    const codes = [...new Set(raw.split(/[;,\r\n]+/).map((x) => x.trim()).filter((x) => EMPLOYEE_CODE.test(x)))];
    if (!codes.length && raw.trim()) {
      const verdict = classifyResult(raw);
      if (!verdict.ok) throw Object.assign(new Error(`eBioServer refused: ${verdict.message}`), { code: 'refused' });
    }
    return codes;
  },

  /**
   * One employee (GetEmployeeDetails). eSSL documents the details as code,
   * name, card number, location code, role and verification type; only the
   * code, name and location are kept. The card number -- an access
   * credential -- is dropped here and never stored. If the first field is
   * not the code asked for, the format is not the documented one and the
   * name is not trusted.
   */
  async getEmployee(ctx, code) {
    const res = await call(ctx, 'GetEmployeeDetails', [['EmployeeCode', code]]);
    if (!res.ok) throw Object.assign(new Error(failureMessage(res)), { code: transient(res) ? 'transient' : 'http_error' });
    const [fields] = splitRecords(res.result);
    if (!fields || fields[0] !== code) {
      const verdict = classifyResult(res.result);
      return { code, name: null, branchCode: null, unrecognised: true, refused: !verdict.ok };
    }
    return { code, name: fields[1] || null, branchCode: fields[3] || null };
  },

  /** Send one queued command. Never claims more than eSSL told us. */
  async executeCommand(ctx, cmd) {
    const c = ctx.provider.config || {};
    if (!hasApi(c)) return { outcome: 'rejected', message: 'This connection has no eBioServer web service address.' };
    let res;
    if (cmd.operation === 'BLOCK' || cmd.operation === 'UNBLOCK') {
      if (!on(c.access_control)) return { outcome: 'rejected', message: 'Access control is turned off for this connection.' };
      if (!cmd.deviceIdentifier) return { outcome: 'rejected', message: 'The terminal for this command is no longer registered.' };
      res = await call(ctx, 'DeviceCommand_BlockUnBlockUser', [
        ['DeviceSerialNumber', cmd.deviceIdentifier], ['EmployeeCode', cmd.external_user_id], ['BlockUser', cmd.operation === 'BLOCK'],
      ]);
    } else if (cmd.operation === 'SET_VALIDITY') {
      const fmt = c.expiry_date_format;
      if (!on(c.validity_push) || !DATE_FORMATS.includes(fmt) || !c.location_code) {
        return { outcome: 'rejected', message: 'Expiry push is not fully configured for this connection.' };
      }
      const from = formatDateAs(cmd.payload.from, fmt);
      const to = formatDateAs(cmd.payload.to, fmt);
      if (!from || !to) return { outcome: 'rejected', message: 'The membership dates are not valid.' };
      res = await call(ctx, 'UpdateEmployeewithExpiryDates', [
        ['EmployeeCode', cmd.external_user_id],
        ['EmployeeName', String(cmd.payload.name || cmd.external_user_id).slice(0, 60)],
        ['EmployeeLocation', c.location_code],
        // 0 = normal user per eSSL's glossary. Gym members are never
        // terminal administrators; staff mappings never reach here.
        ['EmployeeRole', '0'],
        // Optional per the manual; left for eBioServer to keep as it is.
        ['EmployeeVerificationType', ''],
        ['EmployeeExpiryFrom', from],
        ['EmployeeExpiryTo', to],
      ]);
    } else {
      return { outcome: 'rejected', message: `Unknown command ${cmd.operation}.` };
    }
    if (!res.ok) return { outcome: transient(res) ? 'retry' : 'rejected', message: failureMessage(res) };
    const verdict = classifyResult(res.result);
    if (!verdict.ok) return { outcome: 'rejected', message: `eBioServer refused: ${verdict.message}` };
    // Accepted by eBioServer. eSSL documents no way to confirm the
    // terminal applied it, so this is SENT -- not ACKNOWLEDGED.
    return { outcome: 'sent', message: `eBioServer accepted: ${verdict.message}` };
  },
};

registerProvider(ebioserverAdapter);

export default ebioserverAdapter;
