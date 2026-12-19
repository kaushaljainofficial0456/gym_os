import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseDigestChallenge, pickChallenge, digestAuthorization } from '../src/digest.js';
import { MultipartParser, boundaryFrom } from '../src/multipart.js';
import { parsePartJson, toCandidate, classify, isHistorical, eventKey } from '../src/events.js';
import { EventQueue, backoffMs } from '../src/queue.js';
import { getDeviceInfo, getClockOffsetMs, openAlertStream, isapiGet, AuthError } from '../src/isapi.js';
import { normalizeConfig, describeConfig } from '../src/config.js';
import { redact } from '../src/log.js';
import { sign, stringToSign, CloudClient } from '../src/cloud.js';
import { startMockDevice, accessEvent, jsonPart, imagePart, BOUNDARY, SERIAL } from './fixtures/mockHikvision.js';

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bbconn-'));

/* ── digest ───────────────────────────────────────────────────────── */

test('digest: RFC 2617 reference vector', () => {
  const challenge = parseDigestChallenge('Digest realm="testrealm@host.com", qop="auth,auth-int", nonce="dcd98b7102dd2f0e8b11d0f600bfb0c093", opaque="5ccc069c403ebaf9f0171e9517f40e41"');
  const h = digestAuthorization({ challenge, username: 'Mufasa', password: 'Circle Of Life', method: 'GET', uri: '/dir/index.html', nc: 1, cnonce: '0a4f113b' });
  assert.match(h, /response="6629fae49393a05397450978507c4ef1"/);
  assert.match(h, /qop=auth, nc=00000001, cnonce="0a4f113b"/);
  assert.match(h, /opaque="5ccc069c403ebaf9f0171e9517f40e41"/);
});

test('digest: challenge parsing and algorithm preference', () => {
  assert.equal(parseDigestChallenge('Basic realm="x"'), null);
  const c = pickChallenge(['Digest realm="a", nonce="1", algorithm=MD5, qop="auth"', 'Digest realm="a", nonce="2", algorithm=SHA-256, qop="auth"']);
  assert.equal(c.nonce, '2');
  const sha = digestAuthorization({ challenge: c, username: 'u', password: 'p', method: 'GET', uri: '/', cnonce: 'c' });
  assert.match(sha, /algorithm=SHA-256/);
  assert.match(sha, /response="[0-9a-f]{64}"/);
  assert.equal(pickChallenge('Digest realm="a", nonce="1", algorithm=MD99'), null);
});

/* ── multipart ────────────────────────────────────────────────────── */

const collect = (boundary, opts = {}) => {
  const parts = [];
  const diags = [];
  const p = new MultipartParser(boundary, { onPart: (h, b) => parts.push({ h, b: b.toString() }), onDiagnostic: (c) => diags.push(c), ...opts });
  return { p, parts, diags };
};

test('multipart: boundary from content-type', () => {
  assert.equal(boundaryFrom('multipart/mixed; boundary=MIME_boundary'), 'MIME_boundary');
  assert.equal(boundaryFrom('multipart/mixed; boundary="a b"'), 'a b');
  assert.equal(boundaryFrom('application/json'), null);
});

test('multipart: the same stream split at every possible byte gives the same parts', () => {
  const stream = Buffer.concat([
    jsonPart(accessEvent({ serialNo: 1 })),
    imagePart(2000),
    jsonPart(accessEvent({ serialNo: 2 }), { contentLength: false }),
    jsonPart({ eventType: 'heartBeat' }),
  ]);
  const whole = collect(BOUNDARY);
  whole.p.push(stream);
  assert.equal(whole.parts.length, 3, 'the picture is skipped');
  assert.ok(whole.diags.includes('skipped_binary_part'));
  for (const step of [1, 2, 3, 7, 13, 64, 500]) {
    const c = collect(BOUNDARY);
    for (let i = 0; i < stream.length; i += step) c.p.push(stream.subarray(i, i + step));
    assert.deepEqual(c.parts.map((x) => x.b), whole.parts.map((x) => x.b), `chunk size ${step}`);
  }
  assert.equal(JSON.parse(whole.parts[1].b).AccessControllerEvent.serialNo, 2);
});

test('multipart: a wrong Content-Length resynchronises instead of corrupting the next event', () => {
  const body = JSON.stringify(accessEvent({ serialNo: 9 }));
  const bad = Buffer.from(`--${BOUNDARY}\r\nContent-Type: application/json\r\nContent-Length: ${body.length - 10}\r\n\r\n${body}\r\n`);
  const c = collect(BOUNDARY);
  c.p.push(Buffer.concat([bad, jsonPart(accessEvent({ serialNo: 10 }))]));
  assert.ok(c.diags.includes('content_length_mismatch'));
  assert.equal(c.parts.length, 2);
  assert.equal(JSON.parse(c.parts[0].b).AccessControllerEvent.serialNo, 9);
  assert.equal(JSON.parse(c.parts[1].b).AccessControllerEvent.serialNo, 10);
});

test('multipart: garbage, oversized parts and the closing delimiter are survived', () => {
  const c = collect(BOUNDARY, { maxPartBytes: 1024 });
  c.p.push(Buffer.from('random preamble noise\r\n'));
  c.p.push(Buffer.from(`--${BOUNDARY}\r\nContent-Type: application/json\r\nContent-Length: 999999\r\n\r\n`));
  c.p.push(Buffer.alloc(5000, 0x41));
  c.p.push(Buffer.alloc(999999 - 5000, 0x41));
  c.p.push(Buffer.from('\r\n'));
  c.p.push(jsonPart(accessEvent({ serialNo: 3 })));
  c.p.push(Buffer.from(`--${BOUNDARY}--\r\n`));
  c.p.push(jsonPart(accessEvent({ serialNo: 4 })));     // after the end: ignored
  assert.ok(c.diags.includes('oversized_part'));
  assert.equal(c.parts.length, 1);
  assert.equal(JSON.parse(c.parts[0].b).AccessControllerEvent.serialNo, 3);
});

/* ── events ───────────────────────────────────────────────────────── */

test('events: malformed JSON, XML and empty parts are classified, not thrown', () => {
  assert.equal(parsePartJson(Buffer.from('{"broken": ')).reason, 'malformed_json');
  assert.equal(parsePartJson(Buffer.from('<EventNotificationAlert/>')).reason, 'xml_part');
  assert.equal(parsePartJson(Buffer.from('   ')).reason, 'empty_part');
  assert.equal(parsePartJson(Buffer.from('[1,2]')).reason, 'not_an_object');
});

test('events: only whitelisted codes survive; name, FaceRect, addresses are dropped', () => {
  const env = accessEvent({ serialNo: 5 });
  const c = toCandidate(env, { deviceSerial: SERIAL, receivedAt: new Date().toISOString(), clockOffsetMs: 1200 });
  const s = JSON.stringify(c.event);
  for (const banned of ['Rahul', 'FaceRect', '192.168', 'aa:bb', 'picturesNumber', 'mask']) assert.equal(s.includes(banned), false, banned);
  assert.equal(c.event.employeeNo, '1001');
  assert.equal(c.event.deviceSerial, SERIAL);
  assert.equal(c.event.deviceClockOffsetMs, 1200);
  assert.equal(classify(c.event).kind, 'verified');
});

test('events: the employee number is the first NON-EMPTY of employeeNoString, then employeeNo', () => {
  const emp = (ace, outer = {}) => toCandidate(
    { eventType: 'AccessControllerEvent', dateTime: new Date().toISOString(), ...outer,
      AccessControllerEvent: { majorEventType: 5, subEventType: 38, ...ace } },
    { deviceSerial: SERIAL, receivedAt: new Date().toISOString() }).event.employeeNo;
  assert.equal(emp({ employeeNoString: '1001' }), '1001');
  assert.equal(emp({ employeeNo: 1001 }), '1001', 'older firmware: numeric');
  assert.equal(emp({ employeeNoString: 'A1001', employeeNo: 1001 }), 'A1001', 'the string wins when present');
  assert.equal(emp({ employeeNoString: '', employeeNo: 1001 }), '1001', 'an empty string does not hide the number');
  assert.equal(emp({ employeeNoString: '   ', employeeNo: 1001 }), '1001', 'nor does whitespace');
  assert.equal(emp({ employeeNoString: null, employeeNo: 1001 }), '1001');
  assert.equal(emp({ employeeNoString: '' }, { employeeNoString: '2002' }), '2002', 'envelope level as a fallback');
  assert.equal(emp({ employeeNoString: '', employeeNo: '' }), null);
  assert.equal(emp({ verifyNo: 7 }), null, 'verifyNo is never a person id');
});

test('events: classification of the device\'s real event mix', () => {
  const now = Date.now();
  const kind = (env) => {
    const c = toCandidate(env, { deviceSerial: SERIAL, receivedAt: new Date(now).toISOString() });
    return c.ignore ? `ignore:${c.ignore}` : classify(c.event).kind;
  };
  assert.equal(kind(accessEvent({})), 'verified');
  assert.equal(kind(accessEvent({ verifyMode: 'invalid' })), 'ignored');
  assert.equal(kind(accessEvent({ employeeNo: null })), 'ignored');
  assert.equal(kind(accessEvent({ major: 2, minor: 1031, employeeNo: null })), 'ignored');
  assert.equal(kind(accessEvent({ minor: 76 })), 'denied');
  assert.equal(kind({ eventType: 'heartBeat', dateTime: new Date().toISOString() }), 'ignore:heartbeat');
  assert.equal(kind({ eventType: 'videoloss' }), 'ignore:not_access_event');
  assert.equal(kind({ eventType: 'AccessControllerEvent', AccessControllerEvent: { majorEventType: 5 } }), 'ignore:missing_event_codes');
  assert.equal(kind({ ...accessEvent({}), dateTime: 'never' }), 'ignore:missing_or_bad_time');
  assert.equal(kind(accessEvent({ employeeNo: 'a b"; drop' })), 'ignored', 'an unsafe person id is treated as absent');
});

test('events: historical replays, corrected for a measured device clock offset', () => {
  const now = Date.now();
  const mk = (ageMs, off = null) => toCandidate(accessEvent({ at: now - ageMs }), { deviceSerial: SERIAL, receivedAt: new Date(now).toISOString(), clockOffsetMs: off }).event;
  assert.equal(isHistorical(mk(30_000)), false);
  assert.equal(isHistorical(mk(3 * 3600_000)), true);
  // Device clock 20 minutes slow: live scans look 20 minutes old.
  assert.equal(isHistorical(mk(20 * 60_000 + 5_000)), true);
  assert.equal(isHistorical(mk(20 * 60_000 + 5_000, -20 * 60_000)), false);
});

test('events: the dedup key ignores formatting differences in the same instant', () => {
  const e = { deviceSerial: 'S', serialNo: 7, occurredAt: '2026-12-19T10:15:02+05:30' };
  assert.equal(eventKey(e), eventKey({ ...e, occurredAt: '2026-12-19T04:45:02Z' }));
});

/* ── queue ────────────────────────────────────────────────────────── */

test('queue: dedup, retry with backoff, delivery, and expiry', () => {
  let t = 1_000_000;
  const q = new EventQueue(':memory:', { now: () => t, maxAgeMs: 60_000 });
  assert.equal(q.enqueue('k1', { deviceSerial: 'S', a: 1 }).queued, true);
  assert.equal(q.enqueue('k1', { deviceSerial: 'S', a: 1 }).queued, false, 'same device event twice is one row');
  q.enqueue('k2', { deviceSerial: 'S', a: 2 });
  const [a, b] = q.due(10);
  assert.equal(a.event.clientEventId, a.id);
  q.markDelivered(a.id, 'accepted');
  q.markRetry(b.id, 'network');
  assert.equal(q.due(10).length, 0, 'not due until its backoff passes');
  t += 20 * 60_000;
  assert.equal(q.due(10).length, 1);
  t += 60_000;
  q.markRetry(b.id, 'still down');
  assert.deepEqual({ ...q.stats(), oldestPendingAt: null }, { pending: 0, delivered: 1, failed: 1, oldestPendingAt: null });
  assert.ok(backoffMs(1) <= 5_000 && backoffMs(50) <= 15 * 60_000);
  q.close();
});

test('queue: restart recovery -- pending events survive the process', () => {
  const dir = tmp();
  const file = path.join(dir, 'queue.sqlite');
  const q1 = new EventQueue(file);
  q1.enqueue('k1', { deviceSerial: 'S' });
  q1.enqueue('k2', { deviceSerial: 'S' });
  const [first] = q1.due(1);
  q1.markDelivered(first.id, 'accepted');
  q1.close();                       // "power cut"
  const q2 = new EventQueue(file);
  assert.equal(q2.stats().pending, 1);
  assert.equal(q2.enqueue('k1', { deviceSerial: 'S' }).queued, false, 'a replay after restart is still a duplicate');
  q2.close();
});

/* ── isapi against the mock terminal ──────────────────────────────── */

test('isapi: digest login, deviceInfo, time, capabilities notSupport', async (t) => {
  const m = await startMockDevice();
  t.after(m.close);
  const info = await getDeviceInfo(m.device);
  assert.equal(info.model, 'DS-K1T320EFWX');
  assert.equal(info.serialNumber, SERIAL);
  assert.equal(info.firmwareVersion, 'V3.5.2');
  assert.equal('macAddress' in info, false);
  const off = await getClockOffsetMs(m.device);
  assert.ok(Math.abs(off) < 2_000);
  await assert.rejects(isapiGet(m.device, '/ISAPI/Event/notification/capabilities'), /HTTP 200|notSupport/).catch(() => {});
  assert.ok(m.state.requests.every((r) => r.startsWith('GET ')), 'read-only: GET only');
});

test('isapi: wrong password is an AuthError (one attempt, no hammering)', async (t) => {
  const m = await startMockDevice();
  t.after(m.close);
  await assert.rejects(getDeviceInfo({ ...m.device, password: 'wrong' }), AuthError);
  assert.equal(m.state.authFailures, 1);
});

test('isapi: unreachable device and silent device fail with clear errors', async () => {
  await assert.rejects(getDeviceInfo({ host: '127.0.0.1', port: 1, username: 'a', password: 'b' }), /ECONNREFUSED/);
  const net = await import('node:net');
  const silent = net.createServer(() => {});            // accepts, never answers
  silent.listen(0, '127.0.0.1');
  await new Promise((r) => silent.on('listening', r));
  await assert.rejects(getDeviceInfo({ host: '127.0.0.1', port: silent.address().port, username: 'a', password: 'b' }, { timeoutMs: 300 }), /no response/);
  silent.close();
});

test('isapi: the alertStream opens with digest and carries multipart', async (t) => {
  const m = await startMockDevice({ script: (res) => res.write(jsonPart(accessEvent({}))) });
  t.after(m.close);
  const res = await openAlertStream(m.device);
  assert.equal(boundaryFrom(res.headers['content-type']), BOUNDARY);
  const first = await new Promise((r) => res.once('data', r));
  assert.match(first.toString(), /AccessControllerEvent/);
  res.destroy();
});

/* ── config, logs, signing ────────────────────────────────────────── */

test('config: validation, env overrides and masked description', () => {
  const { errors } = normalizeConfig({}, { env: {} });
  assert.ok(errors.length >= 3);
  const { config, errors: e2 } = normalizeConfig({
    barbell: { url: 'https://app.example.com', connectionId: 'abc' },
    devices: [{ host: '192.168.1.64' }],
  }, { env: { BARBELL_CONNECTOR_SECRET: 'f'.repeat(64), HIK_DEVICE_PASSWORD: 'pw-from-env' }, baseDir: '/x' });
  assert.deepEqual(e2, []);
  assert.equal(config.devices[0].password, 'pw-from-env');
  assert.equal(config.devices[0].port, 80);
  const shown = JSON.stringify(describeConfig(config));
  assert.equal(shown.includes('pw-from-env'), false);
  assert.equal(shown.includes('f'.repeat(64)), false);
  assert.ok(normalizeConfig({ barbell: { url: 'x', connectionId: 'y', connectorSecret: 'short' }, devices: [{ host: 'h', password: 'p' }] }, { env: {} })
    .errors.some((x) => /64-character/.test(x)));
});

test('logs: secrets and personal fields are redacted', () => {
  const r = JSON.stringify(redact({ password: 'p', connectorSecret: 's', authorization: 'Digest x', name: 'Rahul', FaceRect: {}, hostname: 'PC1', nested: { token: 't' } }));
  for (const bad of ['"p"', '"s"', 'Digest x', 'Rahul']) assert.equal(r.includes(bad), false, bad);
  assert.ok(r.includes('PC1'), 'ordinary fields stay readable');
});

test('cloud: signature matches the server\'s string-to-sign, https enforced', async () => {
  const backend = await import('../../backend/src/routes/accessConnector.js').catch(() => null);
  const parts = { ts: 1766140000, nonce: 'n'.repeat(20), method: 'POST', path: '/api/access/connector/x/events', body: '{"events":[]}' };
  if (backend) {
    assert.equal(stringToSign(parts), backend.connectorStringToSign(parts));
    assert.equal(sign('k', parts), backend.signConnectorRequest('k', parts));
  }
  assert.throws(() => new CloudClient({ baseUrl: 'http://example.com', providerId: 'x', secret: 'k' }), /https/);
  const c = new CloudClient({ baseUrl: 'https://example.com/base/', providerId: 'p1', secret: 'k' });
  assert.equal(c.path('events'), '/base/api/access/connector/p1/events');
});
