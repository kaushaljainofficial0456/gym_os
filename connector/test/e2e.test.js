// ============================================================
// END TO END, WITHOUT HARDWARE:
//
//   mock Hikvision terminal  --ISAPI/Digest-->  connector (real code)
//     --signed HTTPS-shaped HTTP-->  Barbell backend routes (real code)
//     --> SQLite (real schema) --> access_events / presence sessions
//
// Only the terminal is simulated (test/fixtures/mockHikvision.js, modelled
// on the DS-K1T320EFWX V3.5.2 captures). Passing this proves the software
// path; it does NOT prove the physical terminal behaves like the mock.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { ConnectorService } from '../src/service.js';
import { silentLogger } from '../src/log.js';
import { startMockDevice, accessEvent, jsonPart, imagePart, SERIAL } from './fixtures/mockHikvision.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(__dirname, '..', '..', 'backend');
const hasBackend = fs.existsSync(path.join(backendDir, 'node_modules', 'express'));
const SECRET = 'c'.repeat(64);
const PID = '44444444-4444-4444-8444-444444444444';
const ts0 = '2026-01-01T00:00:00Z';

const until = async (fn, { timeoutMs = 8_000, stepMs = 50, what = 'condition' } = {}) => {
  const end = Date.now() + timeoutMs;
  // eslint-disable-next-line no-await-in-loop
  while (Date.now() < end) { if (await fn()) return; await new Promise((r) => setTimeout(r, stepMs)); }
  throw new Error(`timed out waiting for ${what}`);
};

async function startBackend() {
  const req = createRequire(path.join(backendDir, 'package.json'));
  const express = req('express');
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec(fs.readFileSync(path.resolve(backendDir, '..', 'database', 'schema.sql'), 'utf8'));
  raw.exec('ALTER TABLE subscriptions ADD COLUMN lifecycle_status TEXT');
  const mk = () => ({
    driver: 'sqlite',
    async q(sql, p = []) { const st = raw.prepare(sql); return p.length ? st.all(...p) : st.all(); },
    async q1(sql, p = []) { const rows = await mk().q(sql, p); return rows[0] || null; },
    async run(sql, p = []) { const st = raw.prepare(sql); const r = p.length ? st.run(...p) : st.run(); return { changes: Number(r.changes) }; },
    async tx(fn) { return fn(mk()); },
  });
  const db = mk();
  const { encryptSecret } = await import(path.join(backendDir, 'src/services/access/secrets.js'));
  const { resetRateLimits } = await import(path.join(backendDir, 'src/rateLimit.js'));
  const routes = (await import(path.join(backendDir, 'src/routes/accessConnector.js'))).default;
  resetRateLimits();
  await db.run("INSERT INTO organizations (id, name, slug, timezone, created_at) VALUES ('o1','Gym','gym','Asia/Kolkata',?)", [ts0]);
  await db.run("INSERT INTO gym_settings (org_id, crowd_capacity) VALUES ('o1', 100)");
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES ('u1','o1','u1@x.in','x','CLIENT','Member',1,?)`, [ts0]);
  await db.run("INSERT INTO clients (id, user_id, org_id, created_at) VALUES ('c1','u1','o1',?)", [ts0]);
  const end = new Date(Date.now() + 30 * 86400_000).toISOString().slice(0, 10);
  await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, start_date, end_date, status, lifecycle_status)
                VALUES ('s1','o1','c1','Monthly',1000,'2026-01-01',?,'active','ACTIVE')`, [end]);
  await db.run(`INSERT INTO access_providers (id, org_id, provider_key, display_name, status, auth_type, config_json, created_at, updated_at)
                VALUES (?,'o1','hikvision','Reception','CONFIGURED','hmac','{}',?,?)`, [PID, ts0, ts0]);
  await db.run(`INSERT INTO access_provider_secrets (id, org_id, provider_id, kind, ciphertext, created_at) VALUES ('sec','o1',?,'hmac_secret',?,?)`,
    [PID, encryptSecret(SECRET), ts0]);
  await db.run(`INSERT INTO access_devices (id, org_id, provider_id, device_name, device_identifier, device_type, direction, status, created_at, updated_at)
                VALUES ('d1','o1',?,'Reception',?,'face','both','ACTIVE',?,?)`, [PID, SERIAL, ts0, ts0]);
  await db.run(`INSERT INTO access_member_mappings (id, org_id, provider_id, external_user_id, user_id, client_id, created_at, updated_at)
                VALUES ('m1','o1',?,'1001','u1','c1',?,?)`, [PID, ts0, ts0]);
  const app = express();
  app.use('/api/access/connector', express.raw({ type: () => true, limit: '1mb' }));
  app.use('/api/access/connector', routes(db));
  app.use((err, _q, res, _n) => res.status(500).json({ error: String(err?.message || err) }));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.on('listening', r));
  return { db, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((r) => { server.closeAllConnections(); server.close(r); }) };
}

function connectorConfig(url, device, dataDir, over = {}) {
  return {
    barbell: { url, connectionId: PID, secret: SECRET, allowInsecureHttp: true, timeoutMs: 3_000 },
    devices: [device],
    events: { historicalWindowMs: 10 * 60_000 },
    stream: { idleTimeoutMs: 5_000, maxBackoffMs: 200, authBackoffMs: 500 },
    heartbeatMs: 200, heartbeatInitialDelayMs: 0, deliveryRetryBaseMs: 50, idlePollMs: 100,
    batchSize: 50, dataDir, ...over,
  };
}
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'bbconn-e2e-'));
const count = async (db, sql, p = []) => Number((await db.q1(sql, p)).n);

test('a real verification event becomes attendance; everything else does not', { skip: !hasBackend && 'backend dependencies not installed' }, async (t) => {
  const be = await startBackend();
  t.after(be.close);
  const now = Date.now();
  const dev = await startMockDevice({
    script: (res) => {
      res.write(jsonPart({ eventType: 'heartBeat', dateTime: new Date().toISOString() }));
      res.write(jsonPart(accessEvent({ major: 2, minor: 1031, employeeNo: null, serialNo: 10, face: false })));   // door / operation
      res.write(jsonPart(accessEvent({ serialNo: 11, verifyMode: 'invalid' })));                               // invalid verify mode
      res.write(jsonPart(accessEvent({ serialNo: 12, at: now - 5 * 3600_000 })));                              // historical replay
      res.write(imagePart(8000));                                                                               // picture
      res.write(Buffer.from('--MIME_boundary\r\nContent-Type: application/json\r\n\r\n{"broken": \r\n'));      // malformed
      res.write(jsonPart(accessEvent({ serialNo: 13, minor: 75, employeeNo: '1001' })));                       // REAL face pass
      res.write(jsonPart(accessEvent({ serialNo: 14, minor: 38, employeeNo: '2002', face: false })));          // unmapped person
    },
  });
  t.after(dev.close);
  const dataDir = tmp();
  const svc = new ConnectorService(connectorConfig(be.url, dev.device, dataDir), { log: silentLogger });
  t.after(() => svc.stop({ timeoutMs: 3_000 }));
  await svc.start();

  await until(async () => (await count(be.db, 'SELECT COUNT(*) AS n FROM access_events')) === 2, { what: 'two events delivered' });
  const rows = await be.db.q('SELECT external_user_id, user_id, event_type, processing_status, verification_status, payload_json FROM access_events ORDER BY external_user_id');
  assert.equal(rows[0].external_user_id, '1001');
  assert.equal(rows[0].user_id, 'u1');
  assert.equal(rows[0].event_type, 'ENTRY');
  assert.equal(rows[0].processing_status, 'PROCESSED');
  assert.equal(rows[0].verification_status, 'verified');
  assert.equal(rows[1].processing_status, 'UNMATCHED');
  for (const r of rows) assert.doesNotMatch(r.payload_json, /FaceRect|Rahul|192\.168|picture/i);
  assert.equal(await count(be.db, "SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE status = 'OPEN' AND user_id = 'u1'"), 1);

  await until(async () => !!(await be.db.q1('SELECT * FROM access_connectors')), { what: 'heartbeat' });
  await until(async () => (await be.db.q1('SELECT events_ignored FROM access_connectors')).events_ignored >= 4, { what: 'ignored counts reported' });
  const c = await be.db.q1('SELECT * FROM access_connectors');
  const diag = JSON.parse(c.diagnostics_json);
  assert.ok(diag.ignoredByReason.historical_replay >= 1);
  assert.ok(diag.ignoredByReason.invalid_verify_mode >= 1);
  assert.ok(diag.ignoredByReason.malformed_json >= 1);
  assert.equal((await be.db.q1('SELECT status FROM access_providers')).status, 'ACTIVE');
  assert.ok((await be.db.q1("SELECT last_seen_at FROM access_devices WHERE id = 'd1'")).last_seen_at);
  // The first heartbeat can go out before the terminal has given its serial.
  await until(() => JSON.parse(fs.readFileSync(path.join(dataDir, 'status.json'), 'utf8')).devices[0].serial === SERIAL, { what: 'serial in status.json' });
});

test('offline cloud: events wait on disk and are delivered exactly once when it returns', { skip: !hasBackend && 'backend dependencies not installed' }, async (t) => {
  const be = await startBackend();
  t.after(be.close);
  const dev = await startMockDevice({ script: (res) => res.write(jsonPart(accessEvent({ serialNo: 21 }))) });
  t.after(dev.close);
  let online = false;
  const flaky = (url, init) => (online ? fetch(url, init) : Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } })));
  const svc = new ConnectorService(connectorConfig(be.url, dev.device, tmp()), { log: silentLogger, fetchImpl: flaky });
  t.after(() => svc.stop({ timeoutMs: 3_000 }));
  await svc.start();
  await until(() => svc.queue.stats().pending === 1, { what: 'event queued while offline' });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(svc.queue.stats().pending, 1, 'still pending, not dropped');
  assert.ok(svc.stats.deliveryFailures >= 1);
  online = true;
  await until(() => svc.queue.stats().pending === 0, { what: 'delivery after reconnect' });
  assert.equal(await count(be.db, 'SELECT COUNT(*) AS n FROM access_events'), 1);
  assert.equal(await count(be.db, "SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE status = 'OPEN'"), 1);
});

test('stream drop: the connector reconnects, and the device replaying the same event is not double-counted', { skip: !hasBackend && 'backend dependencies not installed' }, async (t) => {
  const be = await startBackend();
  t.after(be.close);
  const ev = accessEvent({ serialNo: 31 });
  const dev = await startMockDevice({ script: (res) => res.write(jsonPart(ev)) });   // every stream opens with the same event
  t.after(dev.close);
  const svc = new ConnectorService(connectorConfig(be.url, dev.device, tmp()), { log: silentLogger });
  t.after(() => svc.stop({ timeoutMs: 3_000 }));
  await svc.start();
  await until(async () => (await count(be.db, 'SELECT COUNT(*) AS n FROM access_events')) === 1, { what: 'first delivery' });
  dev.dropStreams();
  await until(() => dev.state.streams >= 2, { what: 'reconnect' });
  await until(() => svc.workers[0].counts.duplicates >= 1, { what: 'replay recognised' });
  assert.ok(svc.workers[0].state.reconnects >= 1);
  assert.equal(await count(be.db, 'SELECT COUNT(*) AS n FROM access_events'), 1);
});

test('restart recovery: events queued before a crash are delivered by the next process', { skip: !hasBackend && 'backend dependencies not installed' }, async (t) => {
  const be = await startBackend();
  t.after(be.close);
  const dev = await startMockDevice({ script: (res) => res.write(jsonPart(accessEvent({ serialNo: 41 }))) });
  t.after(dev.close);
  const dataDir = tmp();
  const offline = () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNRESET' } }));
  const a = new ConnectorService(connectorConfig(be.url, dev.device, dataDir), { log: silentLogger, fetchImpl: offline });
  await a.start();
  await until(() => a.queue.stats().pending === 1, { what: 'queued' });
  await a.stop({ timeoutMs: 2_000 });
  assert.equal(await count(be.db, 'SELECT COUNT(*) AS n FROM access_events'), 0);

  const b = new ConnectorService(connectorConfig(be.url, { ...dev.device, host: '127.0.0.1', port: 1 }, dataDir), { log: silentLogger });
  t.after(() => b.stop({ timeoutMs: 3_000 }));
  await b.start();     // device now unreachable -- the backlog still goes out
  await until(async () => (await count(be.db, 'SELECT COUNT(*) AS n FROM access_events')) === 1, { what: 'backlog delivered after restart' });
});

test('a wrong connector secret keeps events queued (never dropped) and reports auth failure', { skip: !hasBackend && 'backend dependencies not installed' }, async (t) => {
  const be = await startBackend();
  t.after(be.close);
  const dev = await startMockDevice({ script: (res) => res.write(jsonPart(accessEvent({ serialNo: 51 }))) });
  t.after(dev.close);
  const cfg = connectorConfig(be.url, dev.device, tmp());
  cfg.barbell.secret = 'd'.repeat(64);
  const svc = new ConnectorService(cfg, { log: silentLogger });
  t.after(() => svc.stop({ timeoutMs: 3_000 }));
  await svc.start();
  await until(() => svc.stats.cloudAuthOk === false, { what: 'auth failure noticed' });
  // The heartbeat can be refused before the scan has been read and queued.
  await until(() => svc.queue.stats().pending === 1, { what: 'scan kept in the queue' });
  assert.equal(svc.queue.stats().failed, 0);
  assert.equal(await count(be.db, 'SELECT COUNT(*) AS n FROM access_events'), 0);
  assert.ok(await count(be.db, "SELECT COUNT(*) AS n FROM access_audit_logs WHERE action = 'access.webhook.rejected'") >= 1);
});

test('an unregistered terminal: events are held for retry until the owner registers it', { skip: !hasBackend && 'backend dependencies not installed' }, async (t) => {
  const be = await startBackend();
  t.after(be.close);
  await be.db.run("UPDATE access_devices SET status = 'DISABLED'");
  const dev = await startMockDevice({ script: (res) => res.write(jsonPart(accessEvent({ serialNo: 61 }))) });
  t.after(dev.close);
  const svc = new ConnectorService(connectorConfig(be.url, dev.device, tmp()), { log: silentLogger });
  t.after(() => svc.stop({ timeoutMs: 3_000 }));
  await svc.start();
  await until(async () => (await svc.queue.due(1)).length === 0 && svc.stats.lastDeliveryAt, { what: 'first attempt' });
  assert.equal(svc.queue.stats().pending, 1, 'kept, not failed');
  await be.db.run("UPDATE access_devices SET status = 'ACTIVE'");
  svc.queue.retryNow(); svc.nudge();
  await until(async () => (await count(be.db, 'SELECT COUNT(*) AS n FROM access_events')) === 1, { what: 'delivered once registered' });
});

test('wrong device password: backs off instead of hammering the terminal', async (t) => {
  const dev = await startMockDevice();
  t.after(dev.close);
  const svc = new ConnectorService(connectorConfig('https://barbell.invalid', { ...dev.device, password: 'wrong' }, tmp(),
    { stream: { idleTimeoutMs: 5_000, maxBackoffMs: 50, authBackoffMs: 60_000 } }),
  { log: silentLogger, fetchImpl: () => Promise.reject(new TypeError('offline')) });
  t.after(() => svc.stop({ timeoutMs: 3_000 }));
  await svc.start();
  await new Promise((r) => setTimeout(r, 700));
  assert.equal(dev.state.authFailures, 1, 'one failed login, then a long back-off');
  assert.match(svc.workers[0].state.lastError, /username or password/);
  assert.equal(svc.workers[0].state.online, false);
});

test('graceful shutdown with an open stream: prompt, status written, queue closed', async (t) => {
  const dev = await startMockDevice();   // holds the stream open, sends nothing
  t.after(dev.close);
  const dataDir = tmp();
  const svc = new ConnectorService(connectorConfig('https://barbell.invalid', dev.device, dataDir),
    { log: silentLogger, fetchImpl: () => Promise.reject(new TypeError('offline')) });
  await svc.start();
  await until(() => svc.workers[0].state.streamConnected, { what: 'stream open' });
  const t0 = Date.now();
  await svc.stop();
  assert.ok(Date.now() - t0 < 3_000, `stopped in ${Date.now() - t0} ms`);
  assert.equal(svc.workers[0].state.streamConnected, false);
  assert.ok(fs.existsSync(path.join(dataDir, 'status.json')));
  assert.throws(() => svc.queue.stats(), /closed|not open/i);
});

test('idle stream: a device that stops sending is reconnected', async (t) => {
  const dev = await startMockDevice();
  t.after(dev.close);
  const svc = new ConnectorService(connectorConfig('https://barbell.invalid', dev.device, tmp(),
    { stream: { idleTimeoutMs: 300, maxBackoffMs: 50, authBackoffMs: 1_000 } }),
  { log: silentLogger, fetchImpl: () => Promise.reject(new TypeError('offline')) });
  t.after(() => svc.stop({ timeoutMs: 3_000 }));
  await svc.start();
  await until(() => dev.state.streams >= 2, { what: 'idle reconnect' });
  assert.match(svc.workers[0].state.lastDisconnectReason || '', /no data from device/);
});
