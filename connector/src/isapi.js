// ============================================================
// HIKVISION ISAPI CLIENT — read-only, LAN-only.
//
// Endpoints used, all GET (the connector never writes to the terminal,
// never unlocks a door, never changes a setting):
//   /ISAPI/System/deviceInfo                 model, serial, firmware
//   /ISAPI/System/time                       device clock (offset only)
//   /ISAPI/Event/notification/alertStream    the live event stream
//
// /ISAPI/Event/notification/capabilities answered notSupport on the
// reference device (DS-K1T320EFWX, V3.5.2) and is deliberately not used.
//
// LOCKOUT CAUTION: Hikvision devices lock an account (or the client IP)
// after repeated failed logins. A rejected password is therefore an
// AuthError that the caller must back off from for minutes, never retry
// in a tight loop.
// ============================================================
import http from 'node:http';
import https from 'node:https';
import { pickChallenge, digestAuthorization } from './digest.js';

/* No keep-alive pool: an access terminal has few HTTP connection slots,
   and an idle pooled socket from deviceInfo would sit on one of them for
   as long as the stream runs. Each request gets its own connection. */
const httpAgent = new http.Agent({ keepAlive: false });
const httpsAgent = new https.Agent({ keepAlive: false });

export class AuthError extends Error {
  constructor(message) { super(message); this.code = 'auth_failed'; }
}
export class HttpError extends Error {
  constructor(status, message) { super(message || `HTTP ${status}`); this.code = 'http_error'; this.status = status; }
}

/**
 * One request with Digest auth. Resolves to the authenticated response
 * (an IncomingMessage) -- the caller consumes the body.
 */
export async function isapiRequest(device, path, { method = 'GET', timeoutMs = 10_000, signal } = {}) {
  const transport = device.https ? https : http;
  const once = (authorization) => new Promise((resolve, reject) => {
    const req = transport.request({
      host: device.host,
      port: device.port || (device.https ? 443 : 80),
      path,
      method,
      agent: device.https ? httpsAgent : httpAgent,
      headers: { Accept: '*/*', 'User-Agent': 'BarbellConnector', ...(authorization ? { Authorization: authorization } : {}) },
      // Device certificates are self-signed; pinning by fingerprint would
      // be the next step. HTTP on the LAN is the reference configuration.
      rejectUnauthorized: device.https ? device.verifyTls !== false : undefined,
      signal,
    }, resolve);
    req.setTimeout(timeoutMs, () => req.destroy(Object.assign(new Error(`no response from device within ${timeoutMs} ms`), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    req.end();
  });

  const first = await once(null);
  if (first.statusCode !== 401) return first;
  const challenge = pickChallenge(first.headers['www-authenticate']);
  first.resume();
  if (!challenge) throw new AuthError('device asked for authentication but offered no usable Digest challenge');
  const authorization = digestAuthorization({
    challenge, username: device.username, password: device.password, method, uri: path,
  });
  const second = await once(authorization);
  if (second.statusCode === 401) {
    second.resume();
    throw new AuthError('device rejected the username or password');
  }
  return second;
}

/** Buffered GET: resolves { status, contentType, text }. Throws on non-2xx. */
export async function isapiGet(device, path, opts = {}) {
  const res = await isapiRequest(device, path, opts);
  const chunks = [];
  let size = 0;
  for await (const c of res) {
    size += c.length;
    if (size > 1024 * 1024) { res.destroy(); throw new Error('device response too large'); }
    chunks.push(c);
  }
  const text = Buffer.concat(chunks).toString('utf8');
  if (res.statusCode < 200 || res.statusCode >= 300) {
    const sub = /<subStatusCode>([^<]+)</.exec(text)?.[1];
    throw new HttpError(res.statusCode, `device answered HTTP ${res.statusCode}${sub ? ` (${sub})` : ''} for ${path}`);
  }
  return { status: res.statusCode, contentType: res.headers['content-type'] || '', text };
}

const tag = (xml, name) => {
  const m = new RegExp(`<${name}>([^<]*)</${name}>`).exec(xml);
  return m ? m[1].trim() : null;
};

/** GET /ISAPI/System/deviceInfo -> the fields we use. MAC/IP are not kept. */
export async function getDeviceInfo(device, opts) {
  const { text } = await isapiGet(device, '/ISAPI/System/deviceInfo', opts);
  const info = {
    deviceName: tag(text, 'deviceName'),
    model: tag(text, 'model'),
    serialNumber: tag(text, 'serialNumber'),
    firmwareVersion: tag(text, 'firmwareVersion'),
    firmwareReleasedDate: tag(text, 'firmwareReleasedDate'),
    deviceType: tag(text, 'deviceType'),
  };
  if (!info.serialNumber) throw new Error('deviceInfo did not contain a serialNumber');
  return info;
}

/**
 * Device clock minus PC clock, in ms, or null when the device does not
 * answer /ISAPI/System/time (not verified on the reference device).
 */
export async function getClockOffsetMs(device, opts) {
  try {
    const t0 = Date.now();
    const { text } = await isapiGet(device, '/ISAPI/System/time', opts);
    const t1 = Date.now();
    const local = tag(text, 'localTime');
    const dev = local ? Date.parse(local) : NaN;
    if (!Number.isFinite(dev) || !/([zZ]|[+-]\d{2}:?\d{2})$/.test(local)) return null;
    return dev - Math.round((t0 + t1) / 2);
  } catch (e) {
    if (e instanceof AuthError) throw e;
    return null;
  }
}

/** Open the alert stream: resolves the authenticated 200 response. */
export async function openAlertStream(device, opts = {}) {
  const res = await isapiRequest(device, '/ISAPI/Event/notification/alertStream', { timeoutMs: opts.connectTimeoutMs || 10_000, signal: opts.signal });
  if (res.statusCode !== 200) {
    res.resume();
    throw new HttpError(res.statusCode, `alertStream answered HTTP ${res.statusCode}`);
  }
  // Once streaming, idle detection is the caller's (see deviceWorker).
  res.socket?.setTimeout(0);
  return res;
}
