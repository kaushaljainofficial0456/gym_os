// ============================================================
// CONFIGURATION — a JSON file, with secrets overridable by environment.
//
// The file lives in the install directory, readable only by SYSTEM and
// Administrators (install.ps1 sets the ACL). Secrets may instead come
// from machine environment variables:
//   BARBELL_CONNECTOR_SECRET      connector signing secret
//   HIK_DEVICE_PASSWORD           password for every device without its own
//   HIK_DEVICE_PASSWORD_<n>       password for devices[n] (0-based)
// ============================================================
import fs from 'node:fs';
import path from 'node:path';

const HEX64 = /^[0-9a-f]{64}$/i;
/** What a terminal accepts as an Employee No. (same as the server). */
export const EMPLOYEE_NO = /^[A-Za-z0-9._-]{1,64}$/;

export function loadConfig(file, env = process.env) {
  // Windows PowerShell 5.1 writes UTF-8 with a byte-order mark.
  const raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  return normalizeConfig(raw, { env, baseDir: path.dirname(path.resolve(file)) });
}

/** The same rule CloudClient enforces when the service starts. */
function usableUrl(url, allowHttp) {
  try {
    const { protocol } = new URL(url);
    return protocol === 'https:' || (allowHttp && protocol === 'http:');
  } catch { return false; }
}

export function normalizeConfig(raw, { env = process.env, baseDir = process.cwd() } = {}) {
  const errors = [];
  const cloud = raw.barbell || {};
  const secret = env.BARBELL_CONNECTOR_SECRET || cloud.connectorSecret;
  if (!cloud.url) errors.push('barbell.url is required (e.g. https://your-barbell-domain)');
  else if (!usableUrl(cloud.url, !!cloud.allowInsecureHttp)) errors.push('barbell.url must be the full address, starting with https://');
  if (!cloud.connectionId) errors.push('barbell.connectionId is required (shown in Barbell when you connect Hikvision)');
  if (!secret) errors.push('barbell.connectorSecret (or BARBELL_CONNECTOR_SECRET) is required');
  else if (!HEX64.test(secret)) errors.push('the connector secret must be the 64-character code Barbell showed you');

  const devices = (Array.isArray(raw.devices) ? raw.devices : []).map((d, i) => ({
    name: d.name || `device-${i + 1}`,
    host: d.host,
    port: Number(d.port || (d.https ? 443 : 80)),
    https: !!d.https,
    verifyTls: d.verifyTls !== false,
    username: d.username || 'admin',
    password: env[`HIK_DEVICE_PASSWORD_${i}`] || d.password || env.HIK_DEVICE_PASSWORD || '',
    expectedSerial: d.expectedSerial || null,
  }));
  if (!devices.length) errors.push('at least one device is required under "devices"');
  devices.forEach((d, i) => {
    if (!d.host) errors.push(`devices[${i}].host is required`);
    if (!d.password) errors.push(`devices[${i}] has no password (set it in the file or HIK_DEVICE_PASSWORD)`);
    if (!Number.isInteger(d.port) || d.port < 1 || d.port > 65535) errors.push(`devices[${i}].port is invalid`);
  });

  const ev = raw.events || {};
  // A test filter: scans by anyone else never leave this PC. A filter that
  // cannot be read is an error, never "send everyone".
  const only = ev.onlyEmployeeNos ?? null;
  if (only !== null && !(Array.isArray(only) && only.length && only.every((x) => EMPLOYEE_NO.test(String(x))))) {
    errors.push('events.onlyEmployeeNos must be a list of Employee Nos., e.g. ["5"] (or null to send everyone)');
  }
  const dataDir = path.resolve(baseDir, raw.dataDir || 'data');
  const cfg = {
    barbell: {
      url: cloud.url,
      connectionId: cloud.connectionId,
      secret,
      allowInsecureHttp: !!cloud.allowInsecureHttp,
      timeoutMs: Number(cloud.timeoutMs || 20_000),
    },
    devices,
    events: {
      passMinorCodes: Array.isArray(ev.passMinorCodes) ? ev.passMinorCodes.map(Number) : null,
      denyMinorCodes: Array.isArray(ev.denyMinorCodes) ? ev.denyMinorCodes.map(Number) : null,
      onlyEmployeeNos: Array.isArray(only) ? only.map(String) : null,
      historicalWindowMs: Number(ev.historicalWindowMinutes || 10) * 60_000,
    },
    stream: {
      idleTimeoutMs: Number(raw.stream?.idleTimeoutSeconds || 120) * 1000,
      maxBackoffMs: Number(raw.stream?.maxBackoffSeconds || 300) * 1000,
      authBackoffMs: Number(raw.stream?.authFailureBackoffMinutes || 15) * 60_000,
      stableAfterMs: Number(raw.stream?.stableAfterSeconds || 60) * 1000,
    },
    heartbeatMs: Number(raw.heartbeatSeconds || 60) * 1000,
    batchSize: Math.min(200, Number(raw.batchSize || 50)),
    dataDir,
    logDir: path.resolve(baseDir, raw.logDir || 'logs'),
    logLevel: raw.logLevel || 'info',
  };
  return { config: cfg, errors };
}

/** A config safe to print. */
export function describeConfig(cfg) {
  return {
    barbell: { url: cfg.barbell.url, connectionId: cfg.barbell.connectionId, secret: cfg.barbell.secret ? '••••' + cfg.barbell.secret.slice(-4) : null },
    devices: cfg.devices.map((d) => ({ name: d.name, host: d.host, port: d.port, https: d.https, username: d.username, password: d.password ? '••••' : null, expectedSerial: d.expectedSerial })),
    onlyEmployeeNos: cfg.events.onlyEmployeeNos,
    dataDir: cfg.dataDir,
    logDir: cfg.logDir,
  };
}
