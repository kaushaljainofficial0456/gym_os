// ============================================================
// AFTER AN OUTAGE: scans reach Barbell in the order they happened, soon
// after the cause is gone, and nothing stops the connector for good.
// Same setup as e2e.test.js: mock terminal, real connector, real backend.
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
import { EventQueue } from '../src/queue.js';
import { normalizeConfig } from '../src/config.js';
import { startMockDevice, accessEvent, jsonPart, SERIAL } from './fixtures/mockHikvision.js';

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

const skip = !hasBackend && 'backend dependencies not installed';
const offline = () => Promise.reject(Object.assign(new TypeError('fetch failed'), { cause: { code: 'ENOTFOUND' } }));
const scan = (serialNo, at) => ({
  deviceSerial: SERIAL, occurredAt: new Date(at).toISOString(), receivedAt: new Date(at).toISOString(),
  majorEventType: 5, subEventType: 38, serialNo, employeeNo: '1001', currentVerifyMode: 'cardOrFaceOrFp',
});

test('an entry and an exit scanned during an outage arrive as one finished visit, however often delivery was tried', { skip }, async (t) => {
  const be = await startBackend();
  t.after(be.close);
  const real = Date.now();
  let clock = real - 31 * 60_000;
  const queue = new EventQueue(':memory:', { now: () => clock });
  let online = false;
  const svc = new ConnectorService(connectorConfig(be.url, null, tmp(), { devices: [] }),
    { log: silentLogger, queue, workers: [], fetchImpl: (u, i) => (online ? fetch(u, i) : offline()) });
  t.after(() => queue.close());
  queue.enqueue('entry', scan(1, clock));
  // The entry has been tried many times; the exit is new and has not.
  for (let i = 0; i < 12; i += 1) { clock += 120_000; await svc.deliverBatch(queue.due(50)); }
  queue.enqueue('exit', scan(2, clock));
  clock += 1_000;
  online = true;
  for (let i = 0; i < 400 && queue.stats().pending; i += 1) {
    const b = queue.due(50);
    if (b.length) await svc.deliverBatch(b);
    clock += 5_000;
  }
  const visits = await be.db.q('SELECT status, entered_at, exited_at FROM gym_presence_sessions');
  assert.equal(visits.length, 1);
  assert.equal(visits[0].status, 'CLOSED', 'the member has left');
  assert.ok(visits[0].exited_at > visits[0].entered_at);
});

test('scans held for an unregistered terminal are delivered in order once it is registered', { skip }, async (t) => {
  const be = await startBackend();
  t.after(be.close);
  await be.db.run("UPDATE access_devices SET status = 'DISABLED'");
  let clock = Date.now() - 20 * 60_000;
  const queue = new EventQueue(':memory:', { now: () => clock });
  const svc = new ConnectorService(connectorConfig(be.url, null, tmp(), { devices: [] }), { log: silentLogger, queue, workers: [] });
  t.after(() => queue.close());
  const step = async () => { const b = queue.due(50); if (b.length) await svc.deliverBatch(b); clock += 5_000; };
  queue.enqueue('entry', scan(1, clock));
  for (let i = 0; i < 120; i += 1) await step();       // ten minutes unregistered
  await be.db.run("UPDATE access_devices SET status = 'ACTIVE'");
  queue.enqueue('exit', scan(2, clock));
  const from = clock;
  while (queue.stats().pending && clock - from < 20 * 60_000) await step();
  assert.ok(clock - from <= 90_000, `delivered ${Math.round((clock - from) / 1000)} s after registration`);
  assert.equal((await be.db.q1('SELECT status FROM gym_presence_sessions')).status, 'CLOSED');
});

test('a scan Barbell fails on keeps the same person\'s later scans behind it, and nobody else\'s', { skip }, async (t) => {
  const be = await startBackend();
  t.after(be.close);
  let clock = Date.now() - 20 * 60_000;
  const queue = new EventQueue(':memory:', { now: () => clock });
  const svc = new ConnectorService(connectorConfig(be.url, null, tmp(), { devices: [] }), { log: silentLogger, queue, workers: [] });
  t.after(() => queue.close());
  // The database refuses the entry (serialNo 1) twice, then recovers.
  await be.db.run(`CREATE TRIGGER fail_one BEFORE INSERT ON access_events WHEN NEW.external_event_id LIKE '%:1:%'
                   BEGIN SELECT RAISE(ABORT, 'database unavailable'); END`);
  queue.enqueue('entry', scan(1, clock));
  queue.enqueue('exit', scan(2, clock + 5 * 60_000));
  queue.enqueue('other', { ...scan(3, clock), employeeNo: '2002' });
  await svc.deliverBatch(queue.due(50));
  assert.equal(queue.stats().pending, 2, 'the other person got through');
  assert.equal(queue.due(50).length, 0, 'the exit waits for the entry');
  clock += 6_000;
  await svc.deliverBatch(queue.due(50));
  await be.db.run('DROP TRIGGER fail_one');
  while (queue.stats().pending && clock < Date.now()) { const b = queue.due(50); if (b.length) await svc.deliverBatch(b); clock += 1_000; }
  const visits = await be.db.q("SELECT status FROM gym_presence_sessions WHERE user_id = 'u1'");
  assert.deepEqual(visits.map((v) => v.status), ['CLOSED']);
});

test('a scan that never goes through does not hold the same person back for ever', () => {
  let clock = 1e12;
  const queue = new EventQueue(':memory:', { now: () => clock });
  const bad = queue.enqueue('bad', scan(1, clock)).id;
  const good = queue.enqueue('good', scan(2, clock)).id;
  let tries = 0;
  const start = clock;
  for (; clock - start < 60 * 60_000; clock += 1_000) {
    const ids = queue.due(50).map((e) => e.id);
    if (ids.includes(bad)) { queue.markRetry(bad, 'x'); tries += 1; } else if (ids.includes(good)) break;
  }
  assert.equal(tries, 8);
  assert.ok(clock - start < 25 * 60_000, `released after ${Math.round((clock - start) / 60_000)} min`);
  queue.close();
});

test('order and delivery survive the PC clock being set back', () => {
  let clock = 1e12;
  const queue = new EventQueue(':memory:', { now: () => clock });
  queue.enqueue('entry', scan(1, clock));
  clock -= 3600_000;
  queue.enqueue('exit', scan(2, clock));
  assert.deepEqual(queue.due(50).map((e) => e.event.serialNo), [1, 2]);
  queue.close();
});

test('one failed read of the local queue does not end delivery', async (t) => {
  const queue = new EventQueue(':memory:');
  const due = queue.due.bind(queue);
  let calls = 0;
  queue.due = (n) => { calls += 1; if (calls === 2) throw new Error('database is locked'); return due(n); };
  const sent = [];
  const svc = new ConnectorService(connectorConfig('https://barbell.invalid', null, tmp(), { devices: [], heartbeatInitialDelayMs: 60_000, idlePollMs: 20 }), {
    log: silentLogger, queue, workers: [],
    fetchImpl: async (_u, i) => {
      const { events } = JSON.parse(i.body);
      sent.push(...events);
      return { ok: true, status: 200, json: async () => ({ results: events.map((e) => ({ clientEventId: e.clientEventId, status: 'accepted' })) }) };
    },
  });
  t.after(() => svc.stop({ timeoutMs: 2_000 }));
  await svc.start();
  await until(() => calls >= 2, { what: 'the failed read' });
  queue.enqueue('k', scan(1, Date.now()));
  await until(() => sent.length === 1, { what: 'delivery after the failure' });
});

test('delivery resumes with the first good heartbeat, not when the long retry wait ends', async (t) => {
  let online = false;
  let posts = 0;
  const queue = new EventQueue(':memory:');
  const svc = new ConnectorService(connectorConfig('https://barbell.invalid', null, tmp(), { devices: [], deliveryRetryBaseMs: 60_000, heartbeatMs: 100 }), {
    log: silentLogger, queue, workers: [],
    fetchImpl: async (u, i) => {
      if (u.endsWith('/events')) posts += 1;
      if (!online) return { ok: false, status: 503, json: async () => ({}) };        // a server error, not a dead network
      const events = JSON.parse(i.body).events || [];
      return { ok: true, status: 200, json: async () => ({ results: events.map((e) => ({ clientEventId: e.clientEventId, status: 'accepted' })) }) };
    },
  });
  t.after(() => svc.stop({ timeoutMs: 2_000 }));
  queue.enqueue('k', scan(1, Date.now()));
  await svc.start();
  await until(() => posts === 1, { what: 'first failed delivery' });
  online = true;
  await until(() => queue.stats().pending === 0, { timeoutMs: 3_000, what: 'delivery after the first good heartbeat' });
});

test('config: a Barbell address the service could not start with is refused up front', () => {
  const errs = (url, more = {}) => normalizeConfig({
    barbell: { url, connectionId: 'c', connectorSecret: SECRET, ...more }, devices: [{ host: 'h', password: 'p' }],
  }, { env: {} }).errors;
  assert.deepEqual(errs('https://gym.example'), []);
  assert.match(errs('gym.example')[0], /https:\/\//);
  assert.match(errs('http://gym.example')[0], /https:\/\//);
  assert.deepEqual(errs('http://127.0.0.1:4400', { allowInsecureHttp: true }), []);
});
