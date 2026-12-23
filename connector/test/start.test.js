// The guided start (RUN-CONNECTOR.cmd): questions, checks, wrong answers, the test
// filter, and what a person watching is told. The terminal is simulated.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { guidedStart, consolePrompt, lockFile, saveConfig, explainCloud, explainDevice, describeResult } from '../src/start.js';
import { normalizeConfig } from '../src/config.js';
import { startMockDevice, accessEvent, jsonPart, SERIAL } from './fixtures/mockHikvision.js';

const SECRET = 'a'.repeat(64);
const PID = '44444444-4444-4444-8444-444444444444';
const until = async (fn, what) => {
  const end = Date.now() + 8000;
  while (Date.now() < end) { if (fn()) return; await new Promise((r) => setTimeout(r, 25)); }
  throw new Error(`timed out: ${what}`);
};
const reply = (status, body) => ({ ok: status < 400, status, json: async () => body });

/** A pretend Barbell: remembers every body it was sent. */
function barbell({ onHeartbeat = null } = {}) {
  const seen = { urls: [], bodies: [], events: [] };
  let beats = 0;
  const fetchImpl = async (url, opts) => {
    seen.urls.push(url);
    seen.bodies.push(opts.body);
    const b = JSON.parse(opts.body);
    if (url.endsWith('/heartbeat')) {
      beats += 1;
      const forced = onHeartbeat?.(beats);
      if (forced) return forced;
      return reply(200, { ok: true, serverTime: 'now', unregisteredDevices: [] });
    }
    seen.events.push(...b.events);
    return reply(200, { results: b.events.map((e) => ({ clientEventId: e.clientEventId, status: 'accepted', outcome: 'entered' })) });
  };
  return { seen, fetchImpl };
}

async function begin(t, { answers, cloud = barbell(), device, fresh, file = null, lock }) {
  const dir = file ? path.dirname(file) : fs.mkdtempSync(path.join(os.tmpdir(), 'bb-start-'));
  const asked = [];
  const lines = [];
  const queue = [...answers];
  const f = file || path.join(dir, 'config.json');
  // The mock listens on its own port; the saved file normally says 80.
  const run = guidedStart({
    file: f, defaults: { url: 'https://app.example.test' }, fresh, lock,
    ask: async (q, o) => { asked.push({ q, secret: !!o?.secret }); if (!queue.length) throw new Error(`unexpected question: ${q}`); return queue.shift(); },
    print: (l) => lines.push(l), fetchImpl: cloud.fetchImpl,
  });
  const svc = await run;
  t.after(() => svc.stop({ timeoutMs: 2000 }));
  return { svc, asked, lines, cloud, file: f, left: queue, device };
}
/** A saved file pointing at the mock terminal (its port is not 80). */
function savedFor(dev, over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bb-start-'));
  const file = path.join(dir, 'config.json');
  fs.writeFileSync(file, JSON.stringify({
    barbell: { url: 'https://app.example.test', connectionId: PID, connectorSecret: SECRET },
    devices: [{ name: 'Reception terminal', host: dev.device.host, port: dev.device.port, username: dev.device.username, password: dev.device.password, expectedSerial: null }],
    events: { onlyEmployeeNos: null }, heartbeatSeconds: 20, ...over,
  }));
  return file;
}

test('guided start: with the test filter, only that person ever leaves the PC', async (t) => {
  const dev = await startMockDevice({});
  t.after(() => dev.close());
  const x = await begin(t, { answers: [], file: savedFor(dev, { events: { onlyEmployeeNos: ['5'] } }) });
  await until(() => dev.state.openStreams.size, 'stream');
  await until(() => x.lines.some((l) => /READY/.test(l)), 'ready line');
  let n = 0;
  for (const no of ['1001', '5', '55', '1002']) {
    for (const s of dev.state.openStreams) s.write(jsonPart(accessEvent({ minor: 38, employeeNo: no, serialNo: ++n, verifyMode: 'fp' })));
  }
  for (const s of dev.state.openStreams) s.write(jsonPart(accessEvent({ minor: 39, employeeNo: '1001', serialNo: ++n, verifyMode: 'fp' })));
  await until(() => x.svc.workers[0].ignored.not_in_test_filter === 4, 'four filtered');
  await until(() => x.cloud.seen.events.length === 1, 'delivery');
  await until(() => x.lines.some((l) => /Employee No\. 5: ENTRY recorded/.test(l)), 'result line');
  const sent = x.cloud.seen.bodies.join('\n');
  assert.ok(!/1001|1002|"55"/.test(sent), 'nobody else is mentioned in anything sent');
  assert.ok(!/Rahul|FaceRect|picture|template|test-pass-123/i.test(sent), 'no name, picture, template or password');
  assert.equal(x.svc.queue.stats().pending, 0);
  assert.ok(x.lines.some((l) => /TEST FILTER ON: only Employee No\. 5/.test(l)));
  const saved = JSON.parse(fs.readFileSync(x.file, 'utf8'));
  assert.equal(saved.devices[0].expectedSerial, SERIAL, 'the terminal is pinned for next time');
});

test('guided start: a wrong code, a wrong ID and a wrong password are each asked for again', async (t) => {
  const dev = await startMockDevice({});
  t.after(() => dev.close());
  const cloud = barbell({ onHeartbeat: (n) => (n === 1 ? reply(404, {}) : n === 2 ? reply(401, { reason: 'signature mismatch' }) : null) });
  const file = savedFor(dev);
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.devices[0].password = 'wrong';
  fs.writeFileSync(file, JSON.stringify(raw));
  const x = await begin(t, { cloud, file, answers: [PID, 'too short', 'b'.repeat(64), '', dev.device.password] });
  assert.equal(x.left.length, 0);
  assert.equal(dev.state.authFailures, 1, 'one login per typed password');
  assert.deepEqual(x.asked.map((a) => a.secret), [false, true, true, false, true]);
  assert.ok(!x.lines.join('\n').includes('b'.repeat(64)) && !x.lines.join('\n').includes(dev.device.password), 'secrets are never printed');
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.barbell.connectorSecret, 'b'.repeat(64));
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o077, 0);
});

test('guided start: first run asks everything, and refuses an address that is not https', async (t) => {
  const asked = [];
  const answers = ['http://app.example.test', 'https://app.example.test/login', PID, SECRET, '127.0.0.1', '', 'pw', '5 bad!', '5, 7'];
  // Nothing listens on port 80 here, so it stops at the terminal: enough to see what was asked and sent.
  const cloud = barbell();
  await assert.rejects(guidedStart({
    file: path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'bb-start-')), 'config.json'),
    ask: async (q) => { asked.push(q); if (!answers.length) throw new Error('stop here'); return answers.shift(); },
    print: () => {}, fetchImpl: cloud.fetchImpl,
  }), /stop here/);
  assert.equal(cloud.seen.urls[0], `https://app.example.test/api/access/connector/${PID}/heartbeat`);
  assert.match(asked.at(-1), /Terminal IP address/);
});

test('guided start: settings that cannot be protected are not written', async (t) => {
  const dev = await startMockDevice({});
  t.after(() => dev.close());
  const x = await begin(t, { answers: [], file: savedFor(dev), lock: () => { throw new Error('denied'); } });
  assert.equal(fs.existsSync(x.file), false);
  assert.ok(x.lines.some((l) => /asked again next time/.test(l)));
  const calls = [];
  lockFile('C:\\x\\config.json', { platform: 'win32', env: { USERDOMAIN: 'PC', USERNAME: 'front desk' }, exec: (...a) => calls.push(a) });
  assert.deepEqual(calls[0].slice(0, 2), ['icacls', ['C:\\x\\config.json', '/inheritance:r', '/grant:r', 'PC\\front desk:F']]);
  const f = path.join(os.tmpdir(), `bb-${process.pid}.json`);
  let atLock = null;
  saveConfig(f, { a: SECRET }, (p) => { atLock = fs.readFileSync(p, 'utf8'); });
  assert.equal(atLock, '', 'locked before the secret is in it');
  fs.rmSync(f);
});

test('a test filter that cannot be read is an error, never "send everyone"', () => {
  const base = { barbell: { url: 'https://x.test', connectionId: PID, connectorSecret: SECRET }, devices: [{ host: 'h', password: 'p' }] };
  for (const bad of [[], '5', ['a b'], {}]) assert.match(normalizeConfig({ ...base, events: { onlyEmployeeNos: bad } }).errors.join(), /onlyEmployeeNos/);
  assert.equal(normalizeConfig({ ...base, events: { onlyEmployeeNos: null } }).config.events.onlyEmployeeNos, null);
  assert.deepEqual(normalizeConfig({ ...base, events: { onlyEmployeeNos: [5] } }).config.events.onlyEmployeeNos, ['5']);
});

test('every failure says what to do', () => {
  assert.equal(explainCloud({ code: 'auth', message: 'signature mismatch' }).ask, 'secret');
  assert.match(explainCloud({ code: 'auth', message: 'timestamp outside the accepted window' }).text, /clock/);
  assert.equal(explainCloud({ code: 'not_found', message: '' }).ask, 'connectionId');
  assert.match(explainCloud({ code: 'network', message: 'cannot reach Barbell: SELF_SIGNED_CERT_IN_CHAIN' }).text, /re-signs/);
  assert.equal(explainDevice({ code: 'auth_failed' }).ask, 'password');
  assert.equal(explainDevice({ code: 'ETIMEDOUT' }).ask, 'host');
  assert.match(describeResult({ status: 'accepted', outcome: 'unmatched' }), /not mapped/);
  assert.match(describeResult({ status: 'rejected', reason: 'device_not_registered', retryable: true }), /Waiting/);
});

test('the prompt never echoes a secret, and handles paste, backspace and Ctrl+C', async () => {
  const mk = () => {
    const input = new PassThrough(); input.isTTY = true; input.setRawMode = () => {};
    const output = new PassThrough(); let out = ''; output.on('data', (c) => { out += c; });
    return { input, ask: consolePrompt({ input, output }), out: () => out };
  };
  const a = mk();
  const p = a.ask('Code', { secret: true, count: true });
  a.input.write(`\u001b[200~${SECRET}x\u001b[201~`); a.input.write('\u007f\r');
  assert.equal(await p, SECRET);
  assert.ok(!a.out().includes('aaa') && /64 characters/.test(a.out()));
  const b = mk();
  const q = b.ask('IP'); b.input.write('192.168.1.6x\b4\r\n');
  assert.equal(await q, '192.168.1.64');
  const c = mk();
  const r = c.ask('IP'); c.input.write('\u0003');
  await assert.rejects(r, { code: 'stopped' });
});
