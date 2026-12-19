// ============================================================
// BARBELL CLOUD CLIENT — outbound HTTPS only, every request signed.
//
//   x-skos-timestamp  Unix seconds
//   x-skos-nonce      random, single use
//   x-skos-signature  hex HMAC-SHA256(secret,
//                       "v1\n<ts>\n<nonce>\n<METHOD>\n<path>\n<sha256(body)>")
//
// Must match backend/src/routes/accessConnector.js exactly. The secret is
// the one Barbell showed once when the Hikvision connection was created.
// ============================================================
import { createHash, createHmac, randomBytes } from 'node:crypto';

export class CloudError extends Error {
  constructor(message, { status = null, retryable = true, code = 'cloud_error' } = {}) {
    super(message);
    this.status = status;
    this.retryable = retryable;
    this.code = code;
  }
}

export function stringToSign({ ts, nonce, method, path, body }) {
  const bodyHash = createHash('sha256').update(body || '').digest('hex');
  return `v1\n${ts}\n${nonce}\n${String(method).toUpperCase()}\n${path}\n${bodyHash}`;
}

export function sign(secret, parts) {
  return createHmac('sha256', secret).update(stringToSign(parts)).digest('hex');
}

export class CloudClient {
  /**
   * @param {{ baseUrl: string, providerId: string, secret: string, timeoutMs?: number,
   *           fetchImpl?: typeof fetch, allowInsecureHttp?: boolean }} opts
   */
  constructor({ baseUrl, providerId, secret, timeoutMs = 20_000, fetchImpl = globalThis.fetch, allowInsecureHttp = false }) {
    const u = new URL(baseUrl);
    if (u.protocol !== 'https:' && !(allowInsecureHttp && u.protocol === 'http:')) {
      throw new Error('Barbell URL must be https:// (set allowInsecureHttp only for local development)');
    }
    this.origin = u.origin;
    this.basePath = u.pathname.replace(/\/+$/, '');
    this.providerId = providerId;
    this.secret = secret;
    this.timeoutMs = timeoutMs;
    this.fetch = fetchImpl;
  }

  path(what) { return `${this.basePath}/api/access/connector/${this.providerId}/${what}`; }

  async post(what, payload) {
    const path = this.path(what);
    const body = JSON.stringify(payload);
    const ts = Math.floor(Date.now() / 1000);
    const nonce = randomBytes(18).toString('base64url');
    const headers = {
      'content-type': 'application/json',
      'x-skos-timestamp': String(ts),
      'x-skos-nonce': nonce,
      'x-skos-signature': sign(this.secret, { ts, nonce, method: 'POST', path, body }),
      'user-agent': 'BarbellConnector',
    };
    let res;
    try {
      res = await this.fetch(`${this.origin}${path}`, {
        method: 'POST', headers, body, redirect: 'error', signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      throw new CloudError(`cannot reach Barbell: ${e?.cause?.code || e?.name || e?.message || 'network error'}`, { code: 'network' });
    }
    let json = null;
    try { json = await res.json(); } catch { json = null; }
    if (res.ok) return json || {};
    const reason = json?.reason || json?.error || `HTTP ${res.status}`;
    if (res.status === 401) throw new CloudError(`Barbell refused the connector's signature: ${reason}`, { status: 401, code: 'auth', retryable: true });
    if (res.status === 404) throw new CloudError('Barbell does not know this connection id (deleted or disabled?)', { status: 404, code: 'not_found' });
    if (res.status === 429) throw new CloudError('rate limited by Barbell', { status: 429, code: 'rate_limited' });
    if (res.status === 413) throw new CloudError('batch too large', { status: 413, code: 'too_large', retryable: false });
    if (res.status >= 500) throw new CloudError(`Barbell server error: ${reason}`, { status: res.status, code: 'server' });
    throw new CloudError(`Barbell rejected the request: ${reason}`, { status: res.status, code: 'rejected', retryable: false });
  }

  heartbeat(payload) { return this.post('heartbeat', payload); }
  sendEvents(events) { return this.post('events', { events }); }
}
