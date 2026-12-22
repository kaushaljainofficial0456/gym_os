// ============================================================
// HTTP DIGEST AUTHENTICATION (RFC 7616 / RFC 2617), client side.
//
// Hikvision ISAPI answers an unauthenticated request with
//   401  WWW-Authenticate: Digest realm="...", qop="auth", nonce="...",
//        opaque="...", algorithm="MD5" (newer firmware may offer SHA-256)
// and expects the request to be repeated with an Authorization header.
// The password never crosses the network; only the hash does.
// ============================================================
import { createHash, randomBytes } from 'node:crypto';

/** Parse one Digest challenge. Returns null if the header is not Digest. */
export function parseDigestChallenge(header) {
  const h = String(header || '');
  const m = /^\s*Digest\s+(.*)$/is.exec(h);
  if (!m) return null;
  const params = {};
  const re = /([a-zA-Z0-9_-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/g;
  let x;
  while ((x = re.exec(m[1]))) params[x[1].toLowerCase()] = x[2] !== undefined ? x[2].replace(/\\(.)/g, '$1') : x[3];
  if (!params.nonce || params.realm === undefined) return null;
  return params;
}

/** When a server sends several challenges, prefer SHA-256, then MD5. */
export function pickChallenge(headers) {
  const list = (Array.isArray(headers) ? headers : [headers]).flatMap((h) => String(h || '').split(/,(?=\s*Digest\s)/i));
  const parsed = list.map(parseDigestChallenge).filter(Boolean);
  const supported = parsed.filter((c) => /^(MD5|SHA-256)(-sess)?$/i.test(c.algorithm || 'MD5'));
  return supported.find((c) => /^SHA-256/i.test(c.algorithm || '')) || supported[0] || null;
}

const H = (alg, s) => createHash(/^SHA-256/i.test(alg) ? 'sha256' : 'md5').update(s).digest('hex');

/**
 * Build the Authorization header for one request.
 * `nc` is the nonce count (increment per request on the same nonce).
 */
export function digestAuthorization({ challenge, username, password, method, uri, nc = 1, cnonce = randomBytes(8).toString('hex') }) {
  const alg = challenge.algorithm || 'MD5';
  const qops = String(challenge.qop || '').split(',').map((s) => s.trim()).filter(Boolean);
  const qop = qops.includes('auth') ? 'auth' : (qops.length ? null : undefined);
  if (qop === null) throw new Error(`unsupported digest qop "${challenge.qop}"`);
  let ha1 = H(alg, `${username}:${challenge.realm}:${password}`);
  if (/-sess$/i.test(alg)) ha1 = H(alg, `${ha1}:${challenge.nonce}:${cnonce}`);
  const ha2 = H(alg, `${method.toUpperCase()}:${uri}`);
  const ncHex = Number(nc).toString(16).padStart(8, '0');
  const response = qop
    ? H(alg, `${ha1}:${challenge.nonce}:${ncHex}:${cnonce}:${qop}:${ha2}`)
    : H(alg, `${ha1}:${challenge.nonce}:${ha2}`);
  const q = (v) => `"${String(v).replace(/(["\\])/g, '\\$1')}"`;
  const parts = [
    `username=${q(username)}`, `realm=${q(challenge.realm)}`, `nonce=${q(challenge.nonce)}`, `uri=${q(uri)}`,
    `algorithm=${alg}`, `response=${q(response)}`,
  ];
  if (challenge.opaque !== undefined) parts.push(`opaque=${q(challenge.opaque)}`);
  if (qop) parts.push(`qop=${qop}`, `nc=${ncHex}`, `cnonce=${q(cnonce)}`);
  return `Digest ${parts.join(', ')}`;
}
