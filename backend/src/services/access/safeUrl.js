// ============================================================
// OUTBOUND REQUESTS TO OWNER-SUPPLIED URLS.
//
// The access-control feature lets an owner type a URL that SK OS will then
// call: a polling endpoint, a permission-update endpoint. That is a
// server-side request forgery primitive unless every call is checked, and
// "checked" has to mean more than it did in the first version:
//
//   1. AT CALL TIME, NOT JUST AT SAVE TIME. The URL was validated when the
//      connection was created and never again, but a connection's config
//      can be edited afterwards. The check now runs immediately before
//      every request.
//
//   2. NO REDIRECTS. A perfectly public URL could answer 302 Location:
//      http://169.254.169.254/ and we would fetch the cloud metadata
//      service. Redirects are refused outright; a vendor endpoint that
//      needs one can be given its final URL.
//
//   3. BOUNDED. A short timeout and a response-size cap, so a hostile or
//      broken endpoint cannot hold a serverless function open or exhaust
//      its memory.
//
//   4. THE ADDRESS, NOT THE NAME (2026-12 security hardening). The first
//      version checked only the hostname text, so three things got through:
//      a public DNS name that resolves to a private address (e.g.
//      127.0.0.1.nip.io, or DNS rebinding: public when checked, private
//      when connected); IPv4 written as IPv6 ([::ffff:127.0.0.1] parses to
//      [::ffff:7f00:1], which no pattern matched); and ranges the list
//      missed ([::], 0.0.0.0/8, multicast, reserved). Now every address is
//      classified with net.BlockList, names are resolved first and refused
//      if ANY address they resolve to is blocked, and the socket connects
//      to exactly the address that was checked (a pinned `lookup`), so the
//      answer cannot change between the check and the connection.
// ============================================================
import net from 'node:net';
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';

// Every range that is not the public internet (IANA special-purpose
// registries). IPv4-mapped (::ffff:0:0/96), NAT64 (64:ff9b::/96) and 6to4
// (2002::/16) IPv6 forms embed an IPv4 address and are refused whole: a real
// vendor endpoint is reached by its own IPv4 or IPv6 address, never these.
// Two lists, one per family: a single BlockList holding the IPv6 rule
// ::ffff:0:0/96 also matches every plain IPv4 address (Node compares IPv4 in
// its mapped form), which blocked the whole public IPv4 internet.
const BLOCKED_V4 = new net.BlockList();
const BLOCKED_V6 = new net.BlockList();
for (const [addr, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
  ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
  ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) BLOCKED_V4.addSubnet(addr, prefix, 'ipv4');
for (const [addr, prefix] of [
  ['::', 128], ['::1', 128], ['::ffff:0:0', 96], ['64:ff9b::', 96], ['64:ff9b:1::', 48],
  ['100::', 64], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16],
  ['fc00::', 7], ['fe80::', 10], ['fec0::', 10], ['ff00::', 8],
]) BLOCKED_V6.addSubnet(addr, prefix, 'ipv6');

/** Is this IP address off-limits? Anything that is not a valid IP is. */
export function isBlockedAddress(address) {
  const a = String(address || '').replace(/^\[|\]$/g, '');
  const family = net.isIP(a);
  if (family === 4) return BLOCKED_V4.check(a, 'ipv4');
  if (family === 6) return BLOCKED_V6.check(a, 'ipv6');
  return true;
}

// Names that only mean something inside a network. A single-label name
// ("intranet") is resolved through the host's search domains, so it is
// refused too.
const INTERNAL_NAME = [
  (h) => h === 'localhost' || h.endsWith('.localhost'),
  (h) => h.endsWith('.local') || h.endsWith('.internal') || h.endsWith('.home.arpa') || h.endsWith('.lan'),
  (h) => !h.includes('.'),
];

export class UnsafeUrlError extends Error {
  constructor(message) { super(message); this.status = 400; this.code = 'unsafe_url'; }
}
const PRIVATE_MESSAGE = 'That address is on a private or internal network, which Barbell will not call.';

function parseTarget(raw) {
  let u;
  try { u = new URL(String(raw)); } catch { throw new UnsafeUrlError('That is not a valid URL.'); }
  if (!/^https?:$/.test(u.protocol)) throw new UnsafeUrlError('Only http and https URLs are allowed.');
  if (u.username || u.password) {
    // Credentials in a URL end up in logs. They belong in the API-key field.
    throw new UnsafeUrlError('Put credentials in the API key field, not in the URL.');
  }
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  return { u, host, isIp: net.isIP(host) !== 0 };
}

/**
 * The check that needs no network: syntax, scheme, credentials, IP literals
 * and internal names. Used when a URL is saved and again before every call.
 * Throws UnsafeUrlError, or returns the normalized URL string.
 */
export function assertSafeUrl(raw) {
  const { u, host, isIp } = parseTarget(raw);
  if (isIp ? isBlockedAddress(host) : INTERNAL_NAME.some((test) => test(host))) {
    throw new UnsafeUrlError(PRIVATE_MESSAGE);
  }
  return u.toString();
}

const lookupAll = (host) => dns.promises.lookup(host, { all: true, verbatim: true });

const MAX_BYTES = 2 * 1024 * 1024;

function abortError(message) {
  const e = new Error(message);
  e.name = 'AbortError';
  return e;
}

/**
 * Builds a guarded fetch. Production uses the default (`safeFetch` below);
 * tests build one with a fake resolver, or a policy that admits their own
 * loopback server, to exercise the request path without the network.
 */
export function makeSafeFetch({ blocked = isBlockedAddress, resolve = lookupAll } = {}) {
  return async function guardedFetch(url, { method = 'GET', headers = {}, body, timeoutMs = 8000 } = {}) {
    const { u, host, isIp } = parseTarget(url);
    if (!isIp && INTERNAL_NAME.some((test) => test(host))) throw new UnsafeUrlError(PRIVATE_MESSAGE);

    // Resolve once, refuse if ANY answer is blocked, then connect to the
    // first vetted address only.
    let addresses;
    if (isIp) addresses = [{ address: host, family: net.isIP(host) }];
    else {
      try { addresses = await resolve(host); }
      catch (e) { throw Object.assign(new TypeError('fetch failed'), { cause: { code: e?.code || 'ENOTFOUND' } }); }
    }
    if (!addresses?.length || addresses.some((a) => blocked(a.address))) throw new UnsafeUrlError(PRIVATE_MESSAGE);
    const pinned = addresses[0];

    const lib = u.protocol === 'https:' ? https : http;
    const payload = body == null ? null : Buffer.from(typeof body === 'string' ? body : String(body));
    const sendHeaders = { ...headers };
    if (payload && !Object.keys(sendHeaders).some((k) => k.toLowerCase() === 'content-length')) {
      sendHeaders['Content-Length'] = String(payload.length);
    }

    return new Promise((resolvePromise, reject) => {
      let settled = false;
      const done = (fn, v) => { if (!settled) { settled = true; clearTimeout(timer); fn(v); } };
      const req = lib.request({
        protocol: u.protocol,
        hostname: isIp ? pinned.address : host,
        port: u.port || undefined,
        path: `${u.pathname}${u.search}`,
        method,
        headers: sendHeaders,
        servername: isIp ? undefined : host,     // TLS certificate checked against the NAME
        agent: false,
        // The socket connects to the address checked above, never to a
        // second answer from DNS. Handles both lookup call shapes.
        lookup: (_name, opts, cb) => {
          const callback = typeof opts === 'function' ? opts : cb;
          if (opts && opts.all) callback(null, [{ address: pinned.address, family: pinned.family }]);
          else callback(null, pinned.address, pinned.family);
        },
      }, (res) => {
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400) {
          res.destroy();
          return done(resolvePromise, { ok: false, status, redirected: true, json: null, text: '' });
        }
        const chunks = [];
        let size = 0;
        res.on('data', (c) => {
          size += c.length;
          if (size > MAX_BYTES) {
            res.destroy();
            return done(resolvePromise, { ok: false, status, tooLarge: true, json: null, text: '' });
          }
          chunks.push(c);
        });
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try { json = text ? JSON.parse(text) : null; } catch { json = null; }
          done(resolvePromise, { ok: status >= 200 && status < 300, status, json, text });
        });
        res.on('error', (e) => done(reject, Object.assign(new TypeError('fetch failed'), { cause: { code: e?.code || 'ERESET' } })));
      });
      const timer = setTimeout(() => {
        req.destroy();
        done(reject, abortError('The request timed out.'));
      }, timeoutMs);
      req.on('error', (e) => done(reject, Object.assign(new TypeError('fetch failed'), { cause: { code: e?.code || 'ECONNERROR' } })));
      if (payload) req.write(payload);
      req.end();
    });
  };
}

/**
 * The guarded request every owner-supplied URL goes through: the checks
 * above, redirects refused, a timeout, and a size cap. Returns
 * { ok, status, json, text } -- never throws for an HTTP status, always
 * throws UnsafeUrlError for a URL or address we will not call.
 */
export const safeFetch = makeSafeFetch();

export default { assertSafeUrl, safeFetch, UnsafeUrlError };
