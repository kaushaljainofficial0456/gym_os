// ============================================================
// THE UNIVERSAL DEVICE PATH: the Hikvision LAN connector, the signed
// connector intake, and the contract every provider adapter must keep.
//
// SIMULATED, NOT HARDWARE. The "terminal" here is a local HTTP server that
// speaks Digest auth and answers the three ISAPI requests the connector
// makes, shaped from Hikvision's documented AcsEvent search. It proves
// Barbell's side -- signatures, tenancy, dedup, safety towards the device
// -- not that a DS-K1T320EFWX answers this way. That is the on-site test
// in docs/integrations/HIKVISION_DS-K1T320EFWX.md.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import {
  digestHeader, parseAuthenticate, createIsapiClient, AuthFailedError, parseDeviceInfo, maxResultsFrom,
  searchEvents, toCanonical, parseCodeList, parseAuthMap, runOnce, signBody, assertBarbellUrl, isapiTime,
} from '../../tools/device-connector/hikvision-connector.mjs';
import { startApi, addDevice } from './helpers/esslHarness.js';

const SERIAL = 'DS-K1T320EFWX20240101AAWRTEST0001';
const DEVICE_USER = 'admin';
const DEVICE_PASS = 'test-device-pass';
const md5 = (s) => createHash('md5').update(s).digest('hex');

/** A device time `minutesAgo` before now, in IST with offset, as ISAPI writes it. */
const devTime = (minutesAgo) => isapiTime(new Date(Date.now() - minutesAgo * 60_000), 330);

/* ── a simulated ISAPI terminal ───────────────────────────────────── */

async function fakeTerminal({ events = [], maxPage = 3 } = {}) {
  const state = { events, requests: [], unauthorized: 0, nonce: 'n0nce-1' };
  const realm = 'DS-K1T320EFWX';
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      state.requests.push({ method: req.method, url: req.url });
      const auth = parseAuthenticate(req.headers.authorization || '');
      const challenge = () => {
        state.unauthorized += 1;
        res.writeHead(401, { 'WWW-Authenticate': `Digest qop="auth", realm="${realm}", nonce="${state.nonce}", stale="FALSE"` });
        res.end();
      };
      if (!auth || auth.scheme !== 'digest') return challenge();
      const ha1 = md5(`${DEVICE_USER}:${realm}:${DEVICE_PASS}`);
      const ha2 = md5(`${req.method}:${auth.uri}`);
      const expected = md5(`${ha1}:${auth.nonce}:${auth.nc}:${auth.cnonce}:${auth.qop}:${ha2}`);
      if (auth.username !== DEVICE_USER || auth.response !== expected || auth.uri !== req.url) return challenge();
      if (req.method === 'GET' && req.url === '/ISAPI/System/deviceInfo') {
        res.writeHead(200, { 'Content-Type': 'application/xml' });
        return res.end(`<?xml version="1.0" encoding="UTF-8"?><DeviceInfo><deviceName>Front desk</deviceName>`
          + `<model>DS-K1T320EFWX</model><serialNumber>${SERIAL}</serialNumber><macAddress>aa:bb:cc:dd:ee:ff</macAddress>`
          + `<firmwareVersion>V3.2.30</firmwareVersion><firmwareReleasedDate>build 240101</firmwareReleasedDate><deviceType>ACS</deviceType></DeviceInfo>`);
      }
      if (req.method === 'GET' && req.url === '/ISAPI/AccessControl/AcsEvent/capabilities?format=json') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ AcsEvent: { AcsEventCond: { maxResults: { '@min': 1, '@max': maxPage } } } }));
      }
      if (req.method === 'POST' && req.url === '/ISAPI/AccessControl/AcsEvent?format=json') {
        const cond = JSON.parse(body).AcsEventCond;
        const inRange = state.events.filter((e) => Date.parse(e.time) >= Date.parse(cond.startTime) && Date.parse(e.time) <= Date.parse(cond.endTime));
        const page = inRange.slice(cond.searchResultPosition, cond.searchResultPosition + Math.min(cond.maxResults, maxPage));
        const more = cond.searchResultPosition + page.length < inRange.length;
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ AcsEvent: {
          searchID: cond.searchID, responseStatusStrg: page.length ? (more ? 'MORE' : 'OK') : 'NO MATCH',
          numOfMatches: page.length, totalMatches: inRange.length, InfoList: page,
        } }));
      }
      res.writeHead(404); res.end();
    });
  });
  server.listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  return { state, url, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

const ev = (serialNo, minutesAgo, user, minor = 75, extra = {}) => ({
  major: 5, minor, time: devTime(minutesAgo), employeeNoString: user, name: `Person ${user}`, cardNo: `9${user}`,
  serialNo, currentVerifyMode: 'cardOrFaceOrFp', attendanceStatus: 'undefined', pictureURL: 'http://x/y.jpg', ...extra,
});

/* ── the connector, unit by unit ──────────────────────────────────── */

test('Digest: the RFC 2617 worked example produces the published response', () => {
  const h = digestHeader({
    method: 'GET', uri: '/dir/index.html', user: 'Mufasa', password: 'Circle Of Life', nc: 1, cnonce: '0a4f113b',
    challenge: { realm: 'testrealm@host.com', nonce: 'dcd98b7102dd2f0e8b11d0f600bfb0c093', qop: 'auth,auth-int', opaque: '5ccc069c403ebaf9f0171e9517f40e41' },
  });
  assert.match(h, /response="6629fae49393a05397450978507c4ef1"/);
  assert.match(h, /nc=00000001/);
});

test('the connector can only READ the terminal: anything else is refused before it is sent', async (t) => {
  const dev = await fakeTerminal();
  t.after(dev.close);
  const c = createIsapiClient({ baseUrl: dev.url, user: DEVICE_USER, password: DEVICE_PASS });
  for (const [m, p] of [['GET', '/ISAPI/System/reboot'], ['POST', '/ISAPI/AccessControl/UserInfo/Delete?format=json'], ['GET', '/ISAPI/Security/users']]) {
    await assert.rejects(m === 'GET' ? c.get(p) : c.postJson(p, {}), /not one of the connector's read-only requests/);
  }
  assert.equal(dev.state.requests.length, 0, 'nothing reached the terminal');
});

test('a wrong password stops at the first refusal -- the account is never hammered into a lockout', async (t) => {
  const dev = await fakeTerminal();
  t.after(dev.close);
  const c = createIsapiClient({ baseUrl: dev.url, user: DEVICE_USER, password: 'wrong' });
  await assert.rejects(c.get('/ISAPI/System/deviceInfo'), AuthFailedError);
  await assert.rejects(c.get('/ISAPI/System/deviceInfo'), AuthFailedError);
  await assert.rejects(c.postJson('/ISAPI/AccessControl/AcsEvent?format=json', {}), AuthFailedError);
  assert.equal(c.stats.authAttempts, 1, 'exactly one authenticated attempt');
  assert.equal(dev.state.requests.length, 2, 'one challenge, one failed answer, then silence');
});

test('probe and search: device info without MAC, page size from capabilities, every page read', async (t) => {
  const events = Array.from({ length: 7 }, (_, i) => ev(100 + i, 50 - i, String(1001 + (i % 2))));
  const dev = await fakeTerminal({ events, maxPage: 3 });
  t.after(dev.close);
  const c = createIsapiClient({ baseUrl: dev.url, user: DEVICE_USER, password: DEVICE_PASS });
  const info = parseDeviceInfo((await c.get('/ISAPI/System/deviceInfo')).text);
  assert.deepEqual([info.model, info.serialNumber, info.firmwareVersion], ['DS-K1T320EFWX', SERIAL, 'V3.2.30']);
  assert.equal(Object.keys(info).includes('macAddress'), false);
  const caps = JSON.parse((await c.get('/ISAPI/AccessControl/AcsEvent/capabilities?format=json')).text);
  assert.equal(maxResultsFrom(caps), 3);
  const { events: got } = await searchEvents(c, { start: new Date(Date.now() - 3600_000), end: new Date(), offsetMinutes: 330, maxResults: 3 });
  assert.equal(got.length, 7, 'MORE, MORE, OK: all seven read');
  assert.equal(c.stats.authAttempts, 5, 'one digest round per request, nonce reused');
});

test('ISAPI event -> canonical: no names, cards or pictures; unknown until codes are confirmed', () => {
  const raw = ev(7, 5, '1001', 75, { attendanceStatus: 'checkIn' });
  const unknown = toCanonical(raw, { serial: SERIAL });
  assert.equal(unknown.kind, 'unknown', 'no codes configured: nothing guessed');
  assert.equal(unknown.authMethod, null);
  assert.equal(unknown.direction, 'in');
  const s = JSON.stringify(unknown);
  for (const leak of ['Person 1001', '91001', 'y.jpg']) assert.ok(!s.includes(leak), `${leak} must not leave the gym`);
  const known = toCanonical(raw, { serial: SERIAL, passMinors: parseCodeList('75,38'), authByMinor: parseAuthMap('75:face,38:fingerprint,9:nonsense') });
  assert.deepEqual([known.kind, known.authMethod], ['granted', 'face']);
  assert.equal(toCanonical({ ...raw, minor: 76 }, { serial: SERIAL, passMinors: new Set([75]), denyMinors: new Set([76]) }).kind, 'denied');
  assert.equal(toCanonical({ major: 2, minor: 1027, time: devTime(1) }, { serial: SERIAL }), null, 'a door-contact event names nobody');
  // The same punch spelled with a different offset is the same event.
  const z = toCanonical({ ...raw, time: new Date(Date.parse(raw.time)).toISOString().replace('.000Z', 'Z') }, { serial: SERIAL });
  assert.equal(z.providerEventId, unknown.providerEventId);
  assert.throws(() => assertBarbellUrl('http://barbell.example.com'), /https/);
  assert.equal(assertBarbellUrl('http://127.0.0.1:4000'), 'http://127.0.0.1:4000');
});

/* ── end to end: terminal -> connector -> Barbell ─────────────────── */

async function hikvisionSetup(t, { who = 'own1', register = true, config = {} } = {}) {
  const api = await startApi();
  t.after(api.close);
  const res = await api.call(who, 'POST', '/api/admin/access/providers', { providerKey: 'hikvision_isapi', displayName: `Hik ${who}`, config });
  assert.equal(res.status, 201, res.text);
  const conn = res.json.connectorShownOnce;
  if (register) await addDevice(api.call, conn.connectionId, SERIAL, who);
  return { ...api, conn, providerId: conn.connectionId };
}

function connectorCfg(api, conn, extra = {}) {
  return {
    barbellUrl: `http://127.0.0.1:${api.port}`, connectionId: conn.connectionId, secret: conn.secret, offsetMinutes: 330,
    maxResults: 3, passMinors: new Set(), denyMinors: new Set(), authByMinor: new Map(), state: { lastEventTime: null, sentIds: [] }, ...extra,
  };
}

test('connect: the connector secret is shown once and never again; only the owner may connect', async (t) => {
  const { call, conn, providerId } = await hikvisionSetup(t);
  assert.match(conn.secret, /^[0-9a-f]{64}$/);
  assert.equal(conn.ingestPath, `/api/access/connector/${providerId}/events`);
  for (const url of ['/api/admin/access/providers', '/api/admin/access/devices']) {
    const r = await call('own1', 'GET', url);
    assert.ok(!r.text.includes(conn.secret), `${url} must not repeat the secret`);
  }
  assert.equal((await call('mgr1', 'POST', '/api/admin/access/providers', { providerKey: 'hikvision_isapi', displayName: 'x' })).status, 403);
  const bad = await call('own1', 'POST', '/api/admin/access/providers', { providerKey: 'hikvision_isapi', displayName: 'y', config: { punch_mode: 'sometimes' } });
  assert.equal(bad.status, 400, 'settings are validated');
  const cat = await call('own1', 'GET', '/api/admin/access/providers/catalogue');
  assert.equal(cat.json.providers.find((p) => p.key === 'hikvision_isapi').manufacturer, 'hikvision');
  const comp = await call('stf1', 'GET', '/api/admin/access/compatibility');
  assert.equal(comp.status, 200);
  const model = comp.json.manufacturers.find((m) => m.key === 'hikvision').models.find((m) => m.model === 'DS-K1T320EFWX');
  assert.ok(model.methods.every((x) => comp.json.statuses.includes(x.status)));
  const claims = comp.json.manufacturers.flatMap((m) => m.models.flatMap((x) => [...x.methods.map((y) => y.status), ...Object.values(x.capabilities || {})]));
  assert.ok(!claims.includes('REAL_HARDWARE_VERIFIED'), 'nothing claims hardware verification yet');
});

test('unclassified punches are stored and shown, never counted as attendance', async (t) => {
  const s = await hikvisionSetup(t);
  const dev = await fakeTerminal({ events: [ev(1, 30, '1001'), ev(2, 20, '1001')] });
  t.after(dev.close);
  const client = createIsapiClient({ baseUrl: dev.url, user: DEVICE_USER, password: DEVICE_PASS });
  const r = await runOnce(connectorCfg(s, s.conn), { client });
  assert.deepEqual([r.read, r.forwarded, r.unknownKind], [2, 2, 2]);
  const rows = await s.db.q('SELECT event_type, processing_status, provider_device_id, verification_status FROM access_events ORDER BY occurred_at');
  assert.ok(rows.every((x) => x.event_type === 'UNKNOWN' && x.provider_device_id === SERIAL && x.verification_status === 'verified'));
  assert.equal((await s.db.q1('SELECT COUNT(*) AS n FROM attendance')).n, 0);
  assert.equal((await s.db.q1("SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE status = 'OPEN'")).n, 0);
  const dev2 = await s.db.q1('SELECT last_seen_at, firmware FROM access_devices WHERE device_identifier = ?', [SERIAL]);
  assert.ok(dev2.last_seen_at);
  assert.equal(dev2.firmware, 'DS-K1T320EFWX V3.2.30', 'heartbeat records model and firmware');
  assert.equal((await s.db.q1("SELECT match_status FROM access_external_members WHERE external_user_id = '1001'")).match_status, 'UNMATCHED');
});

test('with confirmed codes: arrival, departure, attendance, auth method -- and a re-run sends nothing twice', async (t) => {
  const s = await hikvisionSetup(t);
  await s.call('own1', 'POST', '/api/admin/access/mappings', { userId: 'cli1', providerId: s.providerId, externalUserId: '1001' });
  const dev = await fakeTerminal({ events: [ev(1, 40, '1001'), ev(2, 10, '1001', 38), ev(3, 5, '2002', 76), ev(4, 4, '3003')] });
  t.after(dev.close);
  const client = createIsapiClient({ baseUrl: dev.url, user: DEVICE_USER, password: DEVICE_PASS });
  const cfg = connectorCfg(s, s.conn, { passMinors: new Set([75, 38]), denyMinors: new Set([76]), authByMinor: parseAuthMap('75:face,38:fingerprint') });
  const r = await runOnce(cfg, { client });
  assert.equal(r.forwarded, 4);
  const rows = await s.db.q('SELECT external_user_id, event_type, processing_status, auth_method FROM access_events ORDER BY occurred_at');
  assert.deepEqual(rows.map((x) => [x.external_user_id, x.event_type, x.processing_status, x.auth_method]), [
    ['1001', 'ENTRY', 'PROCESSED', 'face'],
    ['1001', 'EXIT', 'PROCESSED', 'fingerprint'],
    ['2002', 'DENIED', 'PROCESSED', null],
    ['3003', 'ENTRY', 'UNMATCHED', 'face'],
  ]);
  assert.equal((await s.db.q1("SELECT COUNT(*) AS n FROM attendance WHERE client_id = 'c1'")).n, 1);
  // Restarted with its state: nothing new to send.
  const again = await runOnce(cfg, { client });
  assert.equal(again.forwarded, 0);
  // Restarted WITHOUT its state (state file lost): Barbell drops the repeats.
  const fresh = await runOnce({ ...cfg, state: { lastEventTime: null, sentIds: [] } }, { client });
  assert.equal(fresh.forwarded, 4);
  assert.equal((await s.db.q1('SELECT COUNT(*) AS n FROM access_events')).n, 4, 'no duplicate events');
  assert.equal((await s.db.q1("SELECT COUNT(*) AS n FROM attendance WHERE client_id = 'c1'")).n, 1);
});

/* ── the intake route, attacked ───────────────────────────────────── */

function signedPost(api, providerId, payload, { secret, ts = Math.floor(Date.now() / 1000), sig = null } = {}) {
  const body = JSON.stringify(payload);
  return fetch(`http://127.0.0.1:${api.port}/api/access/connector/${providerId}/events`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'x-barbell-timestamp': String(ts), 'x-barbell-signature': sig ?? signBody(secret, String(ts), body) },
    body,
  }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
}
const canon = (id, minutesAgo, user = '1001', extra = {}) => ({
  providerEventId: `hik:${SERIAL}:${id}`, providerDeviceId: SERIAL, deviceUserId: user,
  eventTimestamp: devTime(minutesAgo), kind: 'granted', direction: null, authMethod: 'face', ...extra,
});
const batch = (events, serial = SERIAL) => ({ connector: { version: 'test' }, device: { serial, model: 'DS-K1T320EFWX', firmware: 'V3.2.30' }, events });

test('intake: unsigned, wrongly signed, stale and other-gym-signed batches are all refused', async (t) => {
  const s = await hikvisionSetup(t);
  const other = await s.call('own2', 'POST', '/api/admin/access/providers', { providerKey: 'hikvision_isapi', displayName: 'Gym two' });
  const otherSecret = other.json.connectorShownOnce.secret;
  const p = batch([canon(1, 5)]);
  assert.equal((await signedPost(s, s.providerId, p, { secret: s.conn.secret, sig: 'nope' })).status, 401);
  assert.equal((await signedPost(s, s.providerId, p, { secret: s.conn.secret, ts: Math.floor(Date.now() / 1000) - 600 })).status, 401, 'a captured batch cannot be replayed later');
  assert.equal((await signedPost(s, s.providerId, p, { secret: otherSecret })).status, 401, 'gym two\'s secret does not open gym one');
  assert.equal((await s.db.q1('SELECT COUNT(*) AS n FROM access_events')).n, 0);
  assert.equal((await s.db.q1("SELECT COUNT(*) AS n FROM access_audit_logs WHERE action = 'access.connector.rejected'")).n, 1, 'recorded, at most once a minute');
  // Unknown ids and non-connector connections look the same.
  const adms = await s.call('own1', 'POST', '/api/admin/access/providers', { providerKey: 'essl', displayName: 'Terminal' });
  for (const id of ['does-not-exist', adms.json.provider.id]) {
    assert.equal((await signedPost(s, id, p, { secret: s.conn.secret })).status, 404);
  }
  assert.equal((await signedPost(s, s.providerId, p, { secret: s.conn.secret })).status, 200);
});

test('intake: the gym comes from the connection, never the payload; a device must belong to this connection', async (t) => {
  const s = await hikvisionSetup(t, { register: false });
  // Payload claims another gym: ignored.
  const forged = { ...batch([canon(1, 30)]), org_id: 'o2', gym_id: 'o2' };
  const first = await signedPost(s, s.providerId, forged, { secret: s.conn.secret });
  assert.equal(first.json.deviceRegistered, false);
  const row = await s.db.q1('SELECT org_id, processing_status, error_reason FROM access_events');
  assert.deepEqual([row.org_id, row.processing_status], ['o1', 'REJECTED']);
  assert.match(row.error_reason, /not registered under Devices/);
  // Registering the serial replays the kept punch, toggle-direction included.
  const reg = await addDevice(s.call, s.providerId, SERIAL);
  assert.equal(reg.json.replayed.replayed, 1);
  assert.equal((await s.db.q1('SELECT event_type, processing_status FROM access_events')).event_type, 'ENTRY');
  // A serial registered to a different connection of the same gym is refused.
  const adms = await s.call('own1', 'POST', '/api/admin/access/providers', { providerKey: 'essl', displayName: 'Terminal' });
  await addDevice(s.call, adms.json.provider.id, 'SN-ADMS-1');
  const cross = await signedPost(s, s.providerId, batch([{ ...canon(9, 3), providerDeviceId: 'SN-ADMS-1', providerEventId: 'hik:SN-ADMS-1:9' }], 'SN-ADMS-1'), { secret: s.conn.secret });
  assert.equal(cross.json.deviceRegistered, false);
  assert.match((await s.db.q1('SELECT error_reason FROM access_events WHERE external_event_id = ?', ['hik:SN-ADMS-1:9'])).error_reason,
    /different connection/, 'one punch is never counted by two connections');
  // An event naming a different device than its batch is refused.
  const mixed = await signedPost(s, s.providerId, batch([{ ...canon(10, 2), providerDeviceId: 'SOMEONE-ELSE' }]), { secret: s.conn.secret });
  assert.equal(mixed.json.rejected, 1);
});

test('intake: duplicates, delayed and out-of-order punches, clock drift, oversize, concurrency', async (t) => {
  const s = await hikvisionSetup(t);
  await s.call('own1', 'POST', '/api/admin/access/mappings', { userId: 'cli1', providerId: s.providerId, externalUserId: '1001' });
  // Out of order in the batch, and one two days late: sorted, all kept.
  const r1 = await signedPost(s, s.providerId, batch([canon(3, 10), canon(1, 2 * 24 * 60), canon(2, 40)]), { secret: s.conn.secret });
  assert.equal(r1.json.accepted, 3);
  const types = (await s.db.q('SELECT event_type FROM access_events ORDER BY occurred_at')).map((x) => x.event_type);
  assert.deepEqual(types, ['ENTRY', 'ENTRY', 'EXIT'], 'two days ago an arrival; today in, then out');
  const dup = await signedPost(s, s.providerId, batch([canon(3, 10)]), { secret: s.conn.secret });
  assert.equal(dup.json.duplicates, 1);
  const future = await signedPost(s, s.providerId, batch([canon(4, -120)]), { secret: s.conn.secret });
  assert.equal(future.json.rejected, 1, 'two hours in the future: a drifting clock, refused');
  const bad = await signedPost(s, s.providerId, batch([canon(5, 1, '1001', { eventTimestamp: 'yesterday' }), canon(6, 1, 'a,b')]), { secret: s.conn.secret });
  assert.equal(bad.json.rejected, 2);
  const huge = await signedPost(s, s.providerId, batch(Array.from({ length: 501 }, (_, i) => canon(1000 + i, 1))), { secret: s.conn.secret });
  assert.equal(huge.status, 413);
  const before = (await s.db.q1('SELECT COUNT(*) AS n FROM access_events')).n;
  const same = batch([canon(50, 1, '4004'), canon(51, 1, '4005')]);
  const results = await Promise.all(Array.from({ length: 6 }, () => signedPost(s, s.providerId, same, { secret: s.conn.secret })));
  assert.ok(results.every((x) => x.status === 200));
  assert.equal((await s.db.q1('SELECT COUNT(*) AS n FROM access_events')).n - before, 2, 'six concurrent copies, two events');
});

test('mapped after the fact: two punches of one visit replay as an arrival and a departure', async (t) => {
  const s = await hikvisionSetup(t);
  await signedPost(s, s.providerId, batch([canon(1, 40, '7007'), canon(2, 10, '7007')]), { secret: s.conn.secret });
  assert.deepEqual((await s.db.q('SELECT processing_status FROM access_events ORDER BY occurred_at')).map((x) => x.processing_status), ['UNMATCHED', 'UNMATCHED']);
  const row = await s.db.q1("SELECT id FROM access_external_members WHERE external_user_id = '7007'");
  const map = await s.call('own1', 'POST', `/api/admin/access/essl/directory/${row.id}/map`, { userId: 'cli4' });
  assert.equal(map.status, 200);
  const after = await s.db.q('SELECT event_type, processing_status FROM access_events ORDER BY occurred_at');
  assert.deepEqual(after.map((x) => [x.event_type, x.processing_status]), [['ENTRY', 'PROCESSED'], ['EXIT', 'PROCESSED']]);
  assert.equal((await s.db.q1("SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE status = 'OPEN'")).n, 0, 'they came and went');
  assert.equal((await s.db.q1("SELECT COUNT(*) AS n FROM attendance WHERE client_id = 'c4'")).n, 1);
});

test('intake: the rollout gate closes the door without deleting anything', async (t) => {
  const s = await hikvisionSetup(t);
  const prev = process.env.HIKVISION_ISAPI_ENABLED;
  t.after(() => { if (prev === undefined) delete process.env.HIKVISION_ISAPI_ENABLED; else process.env.HIKVISION_ISAPI_ENABLED = prev; });
  process.env.HIKVISION_ISAPI_ENABLED = 'false';
  assert.equal((await signedPost(s, s.providerId, batch([canon(1, 1)]), { secret: s.conn.secret })).status, 404);
  const cat = await s.call('own1', 'GET', '/api/admin/access/providers/catalogue');
  assert.equal(cat.json.providers.find((p) => p.key === 'hikvision_isapi').pilotLocked, true);
  assert.equal((await s.call('own1', 'POST', '/api/admin/access/providers', { providerKey: 'hikvision_isapi', displayName: 'z' })).status, 403);
  assert.equal((await s.db.q1('SELECT COUNT(*) AS n FROM access_providers WHERE provider_key = ?', ['hikvision_isapi'])).n, 1, 'the existing connection is kept');
});

test('tenant isolation: gym two sees and touches nothing of gym one\'s Hikvision connection', async (t) => {
  const s = await hikvisionSetup(t);
  await signedPost(s, s.providerId, batch([canon(1, 5)]), { secret: s.conn.secret });
  for (const url of ['/api/admin/access/providers', '/api/admin/access/devices', '/api/admin/access/events']) {
    const r = await s.call('own2', 'GET', url);
    assert.ok(!r.text.includes(SERIAL) && !r.text.includes(s.providerId), `${url} leaks nothing`);
  }
  for (const [m, url, body] of [
    ['POST', `/api/admin/access/providers/${s.providerId}/rotate-secret`, { kind: 'webhook_secret' }],
    ['POST', `/api/admin/access/providers/${s.providerId}/test`],
    ['PATCH', `/api/admin/access/providers/${s.providerId}`, { config: { punch_mode: 'status' } }],
    ['DELETE', `/api/admin/access/providers/${s.providerId}`],
  ]) {
    assert.equal((await s.call('own2', m, url, body)).status, 404, `${m} ${url}`);
  }
  // A mapping cannot be attached to another gym's connection.
  const cross = await s.call('own2', 'POST', '/api/admin/access/mappings', { userId: 'cli21', providerId: s.providerId, externalUserId: '1001' });
  assert.equal(cross.status, 400);
});

test('test connection reports what the connector actually did; rotation invalidates the old secret', async (t) => {
  const s = await hikvisionSetup(t);
  const before = await s.call('own1', 'POST', `/api/admin/access/providers/${s.providerId}/test`);
  assert.equal(before.json.ok, false, 'nothing has reported: not green');
  await signedPost(s, s.providerId, batch([]), { secret: s.conn.secret });   // heartbeat
  const after = await s.call('own1', 'POST', `/api/admin/access/providers/${s.providerId}/test`);
  assert.equal(after.json.ok, true);
  assert.match(after.json.message, /DS-K1T320EFWX V3.2.30/);
  const rot = await s.call('own1', 'POST', `/api/admin/access/providers/${s.providerId}/rotate-secret`, { kind: 'webhook_secret' });
  assert.match(rot.json.shownOnce, /^[0-9a-f]{64}$/);
  assert.equal((await signedPost(s, s.providerId, batch([]), { secret: s.conn.secret })).status, 401, 'the old secret stops working at once');
  assert.equal((await signedPost(s, s.providerId, batch([]), { secret: rot.json.shownOnce })).status, 200);
});

/* ── the contract every adapter keeps ─────────────────────────────── */

test('every registered adapter implements what it declares, and declares nothing it lacks', async () => {
  const { listProviders, getProvider, invoke, DEFAULT_CAPABILITIES } = await import('../src/services/access/providers/index.js');
  await import('../src/services/access/providers/builtin.js');
  const { MANUFACTURERS, STATUSES } = await import('../src/services/access/compatibility.js');
  const needs = {
    supportsTestConnection: ['testConnection'],
    supportsDeviceStatus: ['getDeviceStatus'],
    supportsAccessPermissionSync: ['updateAccessPermission', 'executeCommand'],
    supportsMemberSync: ['listEmployeeCodes', 'fetchMembers'],
    supportsPolling: ['fetchEvents', 'fetchEventPage'],
    supportsWebhooks: ['verifyWebhook'],
  };
  const FORBIDDEN = /finger|template|face_?image|biometric|photo/i;
  for (const p of listProviders()) {
    const a = getProvider(p.key);
    assert.deepEqual(Object.keys(a.capabilities).sort(), Object.keys(DEFAULT_CAPABILITIES).sort(), `${p.key}: full capability shape`);
    if (!p.implemented) {
      assert.ok(Object.values(a.capabilities).every((v) => v === false), `${p.key}: unbuilt adapters claim nothing`);
      continue;
    }
    for (const [cap, methods] of Object.entries(needs)) {
      if (a.capabilities[cap]) assert.ok(methods.some((m) => typeof a[m] === 'function'), `${p.key} declares ${cap} but implements none of ${methods}`);
    }
    for (const f of a.requiredFields || []) assert.ok(!FORBIDDEN.test(f.key), `${p.key} asks for ${f.key}`);
  }
  await assert.rejects(invoke('csv_import', 'supportsAccessPermissionSync', 'updateAccessPermission', {}), { code: 'capability_unsupported' });
  for (const m of MANUFACTURERS) {
    for (const model of m.models) {
      for (const meth of model.methods) {
        assert.ok(STATUSES.includes(meth.status), `${m.key} ${model.model} ${meth.method}`);
        if (meth.provider) assert.ok(getProvider(meth.provider), `${meth.provider} exists`);
        if (meth.status === 'REAL_HARDWARE_VERIFIED') assert.ok(model.firmware.length, 'hardware verification names a firmware');
      }
      for (const v of Object.values(model.capabilities || {})) assert.ok(STATUSES.includes(v));
    }
  }
  assert.equal(MANUFACTURERS.find((m) => m.key === 'eskilight').verified, false);
});
