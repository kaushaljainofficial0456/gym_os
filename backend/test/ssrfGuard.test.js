// ============================================================
// SSRF guard for owner-supplied URLs (2026-12 security hardening).
//
// The guard used to compare hostname text against patterns. These tests
// hold the three ways around that -- a public name that resolves to a
// private address (DNS rebinding), IPv4 written as IPv6, and ranges the
// patterns missed -- and the request path itself: the socket connects to
// the address that was checked, redirects are not followed, responses are
// capped, slow endpoints time out. No network: names are resolved by a
// fake resolver and requests go to a local server.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { isBlockedAddress, assertSafeUrl, makeSafeFetch, safeFetch } from '../src/services/access/safeUrl.js';

test('every non-public address is blocked, public ones are not', () => {
  const blocked = ['127.0.0.1', '10.1.2.3', '172.16.0.9', '192.168.1.1', '169.254.169.254', '100.64.0.1',
    '0.1.2.3', '224.0.0.1', '255.255.255.255', '198.18.0.1', '192.0.2.10',
    '::', '::1', '::ffff:7f00:1', '::ffff:127.0.0.1', '::ffff:8.8.8.8', 'fd00::1', 'fe80::1', 'ff02::1',
    '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1', 'not-an-address'];
  for (const a of blocked) assert.equal(isBlockedAddress(a), true, `${a} must be blocked`);
  for (const a of ['8.8.8.8', '1.1.1.1', '13.235.0.1', '2606:4700:4700::1111', '2404:6800:4009::200e']) {
    assert.equal(isBlockedAddress(a), false, `${a} is public`);
  }
});

test('the URL check refuses the forms that slipped past the old patterns', () => {
  for (const url of [
    'http://[::ffff:127.0.0.1]/',          // IPv4 written as IPv6 (parses to [::ffff:7f00:1])
    'http://[::ffff:169.254.169.254]/latest/meta-data/',
    'http://[::]/',
    'http://0.1.2.3/',
    'http://2130706433/',                   // 127.0.0.1 as a decimal
    'http://0x7f.1/',
    'http://localhost./',                   // trailing dot
    'http://intranet/',                     // single label: resolved via search domains
    'http://router.home.arpa/',
  ]) {
    assert.throws(() => assertSafeUrl(url), /private or internal/, `${url} must be refused`);
  }
  assert.equal(assertSafeUrl('https://panel.example.com/api/events'), 'https://panel.example.com/api/events');
});

async function localServer(handler) {
  let hits = 0;
  const server = http.createServer((req, res) => { hits += 1; handler(req, res); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { port: server.address().port, hits: () => hits, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}
const resolveTo = (...addresses) => {
  const calls = [];
  const fn = async (host) => { calls.push(host); return addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 })); };
  fn.calls = calls;
  return fn;
};

test('a public name that resolves to a private address is refused before any connection (DNS rebinding)', async (t) => {
  const srv = await localServer((_q, s) => s.end('secret'));
  t.after(srv.close);
  const guarded = makeSafeFetch({ resolve: resolveTo('127.0.0.1') });   // the real policy
  await assert.rejects(guarded(`http://127.0.0.1.nip.io:${srv.port}/`), (e) => e.code === 'unsafe_url');
  const mixed = makeSafeFetch({ resolve: resolveTo('93.184.216.34', '10.0.0.5') });
  await assert.rejects(mixed('https://vendor.example/events'), (e) => e.code === 'unsafe_url', 'refused if ANY answer is private');
  assert.equal(srv.hits(), 0, 'nothing reached the private address');
  await assert.rejects(safeFetch(`http://127.0.0.1:${srv.port}/`), /private or internal/, 'the production guard refuses a literal too');
});

// The request path, against a local server. The policy admits only that
// loopback server; DNS answers come from the fake resolver.
const admitLoopback = (a) => a !== '127.0.0.1' && isBlockedAddress(a);

test('the socket connects to the checked address; DNS is asked once', async (t) => {
  const srv = await localServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ host: req.headers.host, method: req.method, body, len: req.headers['content-length'] }));
    });
  });
  t.after(srv.close);
  const resolve = resolveTo('127.0.0.1');
  const guarded = makeSafeFetch({ blocked: admitLoopback, resolve });
  const out = await guarded(`http://vendor.example:${srv.port}/push?x=1`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"a":1}' });
  assert.equal(out.ok, true);
  assert.equal(out.status, 200);
  assert.deepEqual(out.json, { host: `vendor.example:${srv.port}`, method: 'POST', body: '{"a":1}', len: '7' });
  assert.deepEqual(resolve.calls, ['vendor.example'], 'resolved once, by the guard; the socket reused that answer');
});

test('redirects are returned, never followed', async (t) => {
  const target = await localServer((_q, s) => s.end('metadata'));
  t.after(target.close);
  const srv = await localServer((_q, res) => { res.writeHead(302, { Location: `http://127.0.0.1:${target.port}/latest/meta-data/` }); res.end(); });
  t.after(srv.close);
  const guarded = makeSafeFetch({ blocked: admitLoopback, resolve: resolveTo('127.0.0.1') });
  const out = await guarded(`http://vendor.example:${srv.port}/`);
  assert.deepEqual(out, { ok: false, status: 302, redirected: true, json: null, text: '' });
  assert.equal(target.hits(), 0);
});

test('responses are capped and slow endpoints time out', async (t) => {
  const big = await localServer((_q, res) => { res.write(Buffer.alloc(1024 * 1024)); res.write(Buffer.alloc(1024 * 1024)); res.end(Buffer.alloc(1024)); });
  t.after(big.close);
  const slow = await localServer(() => { /* never answers */ });
  t.after(slow.close);
  const guarded = makeSafeFetch({ blocked: admitLoopback, resolve: resolveTo('127.0.0.1') });
  const out = await guarded(`http://vendor.example:${big.port}/`);
  assert.equal(out.tooLarge, true);
  assert.equal(out.ok, false);
  await assert.rejects(guarded(`http://vendor.example:${slow.port}/`, { timeoutMs: 150 }), (e) => e.name === 'AbortError');
});

test('an unresolvable name fails like fetch does (the callers read cause.code)', async () => {
  const guarded = makeSafeFetch({ resolve: async () => { throw Object.assign(new Error('nope'), { code: 'ENOTFOUND' }); } });
  await assert.rejects(guarded('https://no-such-vendor.example/'), (e) => e.message === 'fetch failed' && e.cause?.code === 'ENOTFOUND');
});
