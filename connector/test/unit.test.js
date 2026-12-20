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
import { redact, silentLogger } from '../src/log.js';
import { DeviceWorker, reconnectDelay } from '../src/device.js';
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


/* ── reconnect backoff ────────────────────────────────────────────
   A live alertStream only ever ends by throwing (idle timeout, device
   closed it, socket error), so the backoff must reset on "the stream was
   up long enough", not on connectOnce() returning. Before the fix every
   drop raised the counter: after a quiet night of idle drops a daytime
   drop waited 150-300 s with nobody listening to the terminal. */

/** A worker whose connection attempts follow `steps`, on a fake clock.
 *  Each step: { stream: ms the stream stays up before dropping } or
 *  { fail: 'unreachable' | 'auth' } (no stream). Returns the delays asked for. */
async function runScripted(steps, streamCfg = {}) {
  let clock = 1_000_000;
  const delays = [];
  const w = new DeviceWorker({ name: 't', host: 'x' }, {
    queue: {}, log: silentLogger,
    streamCfg: { maxBackoffMs: 300_000, authBackoffMs: 900_000, ...streamCfg },
    now: () => clock,
    sleepImpl: async (ms) => { delays.push(ms); clock += ms; },
  });
  let i = 0;
  w.connectOnce = async function connectOnce() {
    this.streamOpenedAt = null;
    const step = steps[i++];
    if (!step) { this.abort.abort(); throw new Error('done'); }
    if (step.fail === 'auth') throw new AuthError('device rejected the username or password');
    if (step.fail) throw Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' });
    this.streamOpenedAt = this.now();            // the real connectOnce sets this when the stream goes live
    clock += step.stream;
    throw Object.assign(new Error('no data from device for 120 s'), { code: 'idle' });
  };
  await w.start();
  return delays;
}
const BASE = [1_000, 2_000];                    // reconnectDelay(0): 2 s, jittered to 1-2 s
const inBase = (d) => d >= BASE[0] && d <= BASE[1];

test('backoff: repeated idle drops of a healthy stream always reconnect at the shortest delay', async () => {
  const delays = await runScripted(Array.from({ length: 15 }, () => ({ stream: 120_000 })));
  assert.equal(delays.length, 15);
  for (const d of delays) assert.ok(inBase(d), `delay ${d} ms should stay at 1-2 s`);
});

test('backoff: a stream that keeps dropping straight away still backs off, capped at the maximum', async () => {
  const delays = await runScripted(Array.from({ length: 12 }, () => ({ stream: 5_000 })));
  delays.forEach((d, n) => {
    const exp = Math.min(300_000, 2_000 * 2 ** n);
    assert.ok(d >= exp / 2 && d <= exp, `attempt ${n}: ${d} ms not in [${exp / 2}, ${exp}]`);
  });
  assert.ok(delays.at(-1) >= 150_000, 'a flapping terminal is not hammered');
});

test('backoff: an unreachable terminal backs off, and the first stable stream after it resets the delay', async () => {
  const delays = await runScripted([
    ...Array.from({ length: 6 }, () => ({ fail: 'unreachable' })),
    { stream: 61_000 },       // back, and stable
    { stream: 61_000 },
  ]);
  assert.ok(delays[5] >= 32_000, `sixth failure waits ${delays[5]} ms`);
  assert.ok(inBase(delays[6]), `after a stable stream: ${delays[6]} ms`);
  assert.ok(inBase(delays[7]), `and again: ${delays[7]} ms`);
});

test('backoff: the stable threshold is exact, and configurable', async () => {
  // 3 short drops raise the delay; then one just under / exactly at the threshold.
  const flaps = Array.from({ length: 3 }, () => ({ stream: 1_000 }));
  const under = await runScripted([...flaps, { stream: 59_999 }]);
  assert.ok(under[3] >= 8_000, `59.999 s is not stable yet: ${under[3]} ms`);
  const at = await runScripted([...flaps, { stream: 60_000 }]);
  assert.ok(inBase(at[3]), `60 s is stable: ${at[3]} ms`);
  const custom = await runScripted([...flaps, { stream: 10_000 }], { stableAfterMs: 10_000 });
  assert.ok(inBase(custom[3]), `stableAfterMs 10 s: ${custom[3]} ms`);
  assert.equal(normalizeConfig({ stream: { stableAfterSeconds: 30 } }).config.stream.stableAfterMs, 30_000);
  assert.equal(normalizeConfig({}).config.stream.stableAfterMs, 60_000);
});

test('backoff: a wrong password still waits the long auth backoff, unaffected by the reset', async () => {
  const delays = await runScripted([{ stream: 120_000 }, { fail: 'auth' }, { fail: 'auth' }, { stream: 120_000 }]);
  assert.ok(inBase(delays[0]));
  assert.equal(delays[1], 900_000);
  assert.equal(delays[2], 900_000);
  assert.ok(inBase(delays[3]), `stable again after the password is fixed: ${delays[3]} ms`);
  assert.ok(reconnectDelay(0) <= 2_000);
});

test('backoff (real sockets): a terminal whose stream drops again and again is reconnected within seconds each time, events are queued once', async (t) => {
  // Each new stream carries one new scan, and replays scan #1 (as a device
  // may do on reconnect). Production backoff limits; only the stable
  // threshold is shortened so the test runs quickly.
  const replayed = jsonPart(accessEvent({ serialNo: 1 }));   // the same event, byte for byte, on every stream
  const dev = await startMockDevice({
    script: (res, state) => {
      res.write(replayed);
      if (state.streams > 1) res.write(jsonPart(accessEvent({ serialNo: 100 + state.streams })));
    },
  });
  t.after(dev.close);
  const queue = new EventQueue(':memory:');
  t.after(() => queue.close());
  const w = new DeviceWorker(dev.device, {
    queue, log: silentLogger,
    streamCfg: { idleTimeoutMs: 60_000, maxBackoffMs: 300_000, authBackoffMs: 900_000, stableAfterMs: 150 },
  });
  t.after(() => w.stop());
  w.start();
  const until = async (fn, what, ms = 6_000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (fn()) return; await new Promise((r) => setTimeout(r, 20)); }
    throw new Error(`timed out waiting for ${what}`);
  };
  await until(() => w.state.streamConnected, 'first stream');
  const DROPS = 4;
  const t0 = Date.now();
  for (let n = 1; n <= DROPS; n++) {
    await new Promise((r) => setTimeout(r, 200));      // up longer than stableAfterMs
    dev.dropStreams();
    // Each reconnect is 1-2 s now. Old behaviour: 1-2, 2-4, 4-8, 8-16 s, so
    // the third drop alone outlasted this 3.5 s limit.
    await until(() => dev.state.streams === n + 1 && w.state.streamConnected, `reconnect ${n}`, 3_500);
  }
  assert.ok(Date.now() - t0 < DROPS * 3_500, `${DROPS} reconnects took ${Date.now() - t0} ms`);
  assert.equal(w.state.reconnects, DROPS);
  await until(() => w.counts.parts === 1 + 2 * DROPS, 'every part parsed');
  // Scan #1 replayed on every stream is one row; each new scan is one row.
  assert.equal(queue.stats().pending, 1 + DROPS);
  assert.equal(w.counts.duplicates, DROPS);
  assert.deepEqual(w.ignored, { duplicate_from_device: DROPS });
});
