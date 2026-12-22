// ============================================================
// HIKVISION SETUP, END TO END -- the owner's side joined to the gym PC's.
//
// hikvisionConnector.test.js seeds a connection straight into the tables
// and tests the endpoint; accessApi.test.js tests the owner API without a
// connector. Neither notices when the two halves disagree. Here the
// connection is made through the REAL owner API, the values it hands out
// go through the connector's REAL config loader, and the connector's REAL
// cloud client signs the requests.
//
// Runs on in-memory SQLite, or -- with TEST_DATABASE_URL -- on PostgreSQL as
// a NOSUPERUSER, NOBYPASSRLS role in a throwaway schema of its own.
//
// No secret is ever printed: assertions on secrets compare booleans.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { normalizeConfig } from '../../connector/src/config.js';
import { CloudClient } from '../../connector/src/cloud.js';
import { PG_URL, restrictedPgDb } from './helpers/followupsDb.js';
import { decryptSecret } from '../src/services/access/secrets.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');
const ts0 = '2026-01-01T00:00:00Z';
const SERIAL = 'DS-K1T320EFWX-TEST-0001';
const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

async function testDb(t) {
  if (!PG_URL) return memDb();
  const { db, admin, schema: s } = await restrictedPgDb({ t });
  await admin.query(`ALTER TABLE ${s}.subscriptions ADD COLUMN IF NOT EXISTS lifecycle_status TEXT`);
  return db;
}

async function memDb() {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec(schema);
  raw.exec('ALTER TABLE subscriptions ADD COLUMN lifecycle_status TEXT');   // guarded migration in init-db.js
  const db = {
    driver: 'sqlite',
    async q(sql, p = []) { return raw.prepare(sql).all(...p); },
    async q1(sql, p = []) { return raw.prepare(sql).all(...p)[0] || null; },
    async run(sql, p = []) { return { changes: Number(raw.prepare(sql).run(...p).changes) }; },
    async tx(fn) { return fn(db); },
  };
  return db;
}

async function start(t) {
  const express = (await import('express')).default;
  const jwt = (await import('jsonwebtoken')).default;
  const { config } = await import('../src/config.js');
  const { default: accessRoutes } = await import('../src/routes/access.js');
  const { default: connectorRoutes } = await import('../src/routes/accessConnector.js');
  const { resetRateLimits } = await import('../src/rateLimit.js');
  resetRateLimits();
  const db = await testDb(t);
  for (const org of ['o1', 'o2']) {
    await db.run('INSERT INTO organizations (id, name, slug, timezone, created_at) VALUES (?,?,?,?,?)', [org, org, org, 'Asia/Kolkata', ts0]);
    await db.run('INSERT INTO gym_settings (org_id, crowd_capacity) VALUES (?,?)', [org, 100]);
    await db.run('INSERT INTO branches (id, org_id, name, created_at, updated_at) VALUES (?,?,?,?,?)', [`b-${org}`, org, 'Main', ts0, ts0]);
  }
  const people = { own1: ['o1', 'GYM_OWNER'], own2: ['o2', 'GYM_OWNER'], trn1: ['o1', 'TRAINER'], cli1: ['o1', 'CLIENT'], cli3: ['o1', 'CLIENT'], cli2: ['o2', 'CLIENT'] };
  for (const [id, [org, role]] of Object.entries(people)) {
    await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?,?,?,'x',?,?,1,?)`,
      [id, org, `${id}@x.in`, role, id, ts0]);
    if (role !== 'CLIENT') continue;
    await db.run('INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?,?,?,?)', [`c-${id}`, id, org, ts0]);
    await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, start_date, end_date, status, lifecycle_status)
                  VALUES (?,?,?,'Monthly',1000,?,?,'active','ACTIVE')`, [`s-${id}`, org, `c-${id}`, day(-30), day(30)]);
  }
  const app = express();
  app.use('/api/access/connector', express.raw({ type: () => true, limit: '1mb' }));
  app.use(express.json());
  app.use('/api/access/connector', connectorRoutes(db));
  app.use('/api/admin/access', accessRoutes(db));
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.message, code: err.code }));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const api = async (who, method, url, body) => {
    const [org, role] = people[who];
    const token = jwt.sign({ sub: who, role, org, name: who, email: `${who}@x.in` }, config.jwtSecret);
    const r = await fetch(`${origin}/api/admin/access${url}`, {
      method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  /** The gym PC: config.json -> the connector's own loader -> its own client. */
  const connector = (connectionId, connectorSecret) => {
    const { config: cfg, errors } = normalizeConfig({
      barbell: { url: origin, connectionId, connectorSecret, allowInsecureHttp: true },
      devices: [{ host: '192.0.2.10', password: 'unused' }],
    }, { env: {} });
    assert.deepEqual(errors, [], 'the connector accepts what Barbell handed out');
    return new CloudClient({ baseUrl: cfg.barbell.url, providerId: cfg.barbell.connectionId, secret: cfg.barbell.secret, allowInsecureHttp: true });
  };
  const connect = async (who = 'own1', body = {}) => {
    const r = await api(who, 'POST', '/providers', { providerKey: 'hikvision', displayName: 'Reception', ...body });
    assert.equal(r.status, 201, r.json?.error);
    return { id: r.json.provider.id, secret: r.json.connector.secretShownOnce, res: r.json };
  };
  const addDevice = (providerId, over = {}) => api('own1', 'POST', '/devices',
    { name: 'Reception terminal', deviceIdentifier: SERIAL, deviceType: 'fingerprint', direction: 'both', providerId, ...over });
  return { db, api, connector, connect, addDevice };
}

let serialNo = 100;
const scan = (over = {}) => ({
  clientEventId: randomBytes(8).toString('hex'), deviceSerial: SERIAL,
  occurredAt: new Date().toISOString(), receivedAt: new Date().toISOString(),
  majorEventType: 5, subEventType: 38, serialNo: serialNo++, employeeNo: '1001', currentVerifyMode: 'fp', ...over,
});
const beat = (over = {}) => ({ version: '1.0.0', hostname: 'GYM-PC', devices: [{ serial: SERIAL, online: true, streamConnected: true }], queue: { pending: 0, failed: 0 }, ...over });
const visits = (db, status) => db.q('SELECT * FROM gym_presence_sessions WHERE status = ?', [status]);
const refused = (code) => (e) => e.status === code;

test('setup to attendance: connect, register terminal, map Employee No., scan in, scan out', async (t) => {
  const { db, api, connector, connect, addDevice } = await start(t);
  const c = await connect('own1', { branchId: 'b-o1', config: { direction_mode: 'toggle' } });
  const row = await db.q1('SELECT * FROM access_providers WHERE id = ?', [c.id]);
  assert.equal(row.provider_key, 'hikvision');
  assert.equal(row.org_id, 'o1');
  assert.equal(row.branch_id, 'b-o1');
  assert.equal(c.res.connector.providerId, c.id, 'the connection ID is the provider id');
  assert.equal(c.res.webhookUrl, null, 'not the generic webhook');

  const secrets = await db.q('SELECT * FROM access_provider_secrets WHERE provider_id = ?', [c.id]);
  assert.deepEqual(secrets.map((s) => s.kind), ['hmac_secret']);
  assert.equal(secrets[0].ciphertext.includes(c.secret), false, 'encrypted at rest');
  assert.equal(decryptSecret(secrets[0].ciphertext) === c.secret, true);

  const pc = connector(c.id, c.secret);
  assert.deepEqual((await pc.heartbeat(beat())).unregisteredDevices, [SERIAL]);
  assert.equal((await addDevice(c.id, { branchId: 'b-o1' })).status, 201);

  // Unmapped first: kept for review, no attendance.
  let r = await pc.sendEvents([scan({ occurredAt: new Date(Date.now() - 8 * 60_000).toISOString(), employeeNo: '7777' })]);
  assert.equal(r.results[0].outcome, 'unmatched');
  assert.equal((await visits(db, 'OPEN')).length, 0);

  assert.equal((await api('own1', 'POST', '/mappings', { userId: 'cli1', providerId: c.id, externalUserId: '1001' })).status, 201);
  const arrive = scan({ occurredAt: new Date(Date.now() - 5 * 60_000).toISOString() });
  r = await pc.sendEvents([arrive]);
  assert.equal(r.results[0].outcome, 'entered');
  const open = await visits(db, 'OPEN');
  assert.equal(open.length, 1);
  assert.equal(open[0].user_id, 'cli1');
  assert.equal(open[0].branch_id, 'b-o1');
  assert.equal((await pc.sendEvents([arrive])).duplicates, 1, 'a redelivered scan is not a second visit');
  assert.equal((await pc.sendEvents([scan()])).results[0].outcome, 'exited');
  assert.equal((await visits(db, 'OPEN')).length, 0);
  assert.equal((await visits(db, 'CLOSED')).length, 1);
});

test('settings saved in the Connector sheet are really saved, and change what a scan means', async (t) => {
  const { api, connector, connect, addDevice } = await start(t);
  const c = await connect('own1', { config: { direction_mode: 'toggle', ineligible_policy: 'record' } });
  await addDevice(c.id);
  await api('own1', 'POST', '/mappings', { userId: 'cli1', providerId: c.id, externalUserId: '1001' });
  const p = await api('own1', 'PATCH', `/providers/${c.id}`, { config: { direction_mode: 'attendance_status', ineligible_policy: 'deny' } });
  assert.equal(p.status, 200);
  assert.deepEqual(p.json.provider.config, { direction_mode: 'attendance_status', ineligible_policy: 'deny' });
  // attendance_status: a first scan marked checkOut is an exit; toggle would call it an entry.
  const r = await connector(c.id, c.secret).sendEvents([scan({ attendanceStatus: 'checkOut' })]);
  assert.notEqual(r.results[0].outcome, 'entered');
});

test('connection settings are validated: nothing unknown (a terminal password, say) is stored', async (t) => {
  const { db, api, connect } = await start(t);
  for (const config of [{ direction_mode: 'sideways' }, { device_password: 'x' }, { pass_minor_codes: ['38; DROP'] }]) {
    assert.equal((await api('own1', 'POST', '/providers', { providerKey: 'hikvision', displayName: 'X', config })).status, 400, Object.keys(config)[0]);
  }
  assert.equal((await db.q('SELECT id FROM access_providers')).length, 0, 'nothing half-made');
  const c = await connect('own1', { config: { pass_minor_codes: [38, 75] } });
  assert.equal((await api('own1', 'PATCH', `/providers/${c.id}`, { config: { device_password: 'x' } })).status, 400);
});

test('rotation: the old secret stops, the new one works, and only the connector secret exists', async (t) => {
  const { db, api, connector, connect } = await start(t);
  const c = await connect();
  await connector(c.id, c.secret).heartbeat(beat());
  const r = await api('own1', 'POST', `/providers/${c.id}/rotate-secret`, {});
  assert.equal(r.status, 200);
  assert.equal(r.json.shownOnce === c.secret, false);
  await assert.rejects(connector(c.id, c.secret).heartbeat(beat()), refused(401));
  await connector(c.id, r.json.shownOnce).heartbeat(beat());
  assert.equal((await api('own1', 'POST', `/providers/${c.id}/rotate-secret`, { kind: 'webhook_secret' })).status, 400);
  assert.deepEqual((await db.q('SELECT kind FROM access_provider_secrets WHERE provider_id = ?', [c.id])).map((x) => x.kind), ['hmac_secret']);
});

test('a failed secret save leaves no half-made connection behind', async (t) => {
  const { db, api } = await start(t);
  const run = db.run;
  db.run = async (sql, p) => { if (/INTO access_provider_secrets/.test(sql)) throw new Error('simulated'); return run(sql, p); };
  const r = await api('own1', 'POST', '/providers', { providerKey: 'hikvision', displayName: 'X' });
  db.run = run;
  assert.equal(r.status >= 400, true);
  assert.equal((await db.q('SELECT id FROM access_providers')).length, 0);
});

test('disconnect: the connector is refused at once and the connection cannot be revived', async (t) => {
  const { db, api, connector, connect } = await start(t);
  const c = await connect();
  const pc = connector(c.id, c.secret);
  await pc.heartbeat(beat());
  assert.equal((await api('own1', 'DELETE', `/providers/${c.id}`)).status, 200);
  await assert.rejects(pc.heartbeat(beat()), refused(404));
  await assert.rejects(pc.sendEvents([scan()]), refused(404));
  assert.equal((await db.q('SELECT id FROM access_provider_secrets WHERE provider_id = ?', [c.id])).length, 0);
  assert.equal((await api('own1', 'POST', `/providers/${c.id}/test`)).status, 409);
  assert.equal((await api('own1', 'POST', `/providers/${c.id}/rotate-secret`, { kind: 'hmac_secret' })).status, 409);
  assert.equal((await api('own1', 'PATCH', `/providers/${c.id}`, { displayName: 'Y' })).status, 409);
  assert.equal((await db.q1('SELECT status FROM access_providers WHERE id = ?', [c.id])).status, 'DISABLED');
});

test('a heartbeat already in flight when the owner disconnects does not re-enable the connection', async (t) => {
  const { db, api, connect } = await start(t);
  const { recordHeartbeat } = await import('../src/services/access/hikvision.js');
  const c = await connect();
  const loadedBefore = await db.q1('SELECT * FROM access_providers WHERE id = ?', [c.id]);
  await api('own1', 'DELETE', `/providers/${c.id}`);
  await recordHeartbeat(db, loadedBefore, beat());
  assert.equal((await db.q1('SELECT status FROM access_providers WHERE id = ?', [c.id])).status, 'DISABLED');
});

test('reconnecting: the same terminal can be registered to the new connection, and members mapped again', async (t) => {
  const { db, api, connector, connect, addDevice } = await start(t);
  const a = await connect();
  assert.equal((await addDevice(a.id)).status, 201);
  await api('own1', 'POST', '/mappings', { userId: 'cli1', providerId: a.id, externalUserId: '1001' });
  await api('own1', 'DELETE', `/providers/${a.id}`);
  const b = await connect();
  const again = await addDevice(b.id);
  assert.equal(again.status, 201, again.json?.error);
  assert.equal((await db.q('SELECT id FROM access_devices')).length, 1, 'the same device row, so its history stays attached');
  const list = await api('own1', 'GET', '/mappings');
  assert.ok(list.json.unmapped.some((u) => u.id === 'cli1'), 'a mapping on a disconnected connection does not count as mapped');
  assert.equal((await api('own1', 'POST', '/mappings', { userId: 'cli1', providerId: b.id, externalUserId: '1001' })).status, 201);
  assert.equal((await connector(b.id, b.secret).sendEvents([scan()])).results[0].outcome, 'entered');
});

test('a terminal in use by another live connection is not silently taken over; removed, it can be re-added', async (t) => {
  const { api, connect, addDevice } = await start(t);
  const hook = await api('own1', 'POST', '/providers', { providerKey: 'generic_webhook', displayName: 'Webhook' });
  assert.equal(hook.status, 201, hook.json?.error);
  const dev = await addDevice(hook.json.provider.id);
  const c = await connect();
  assert.equal((await addDevice(c.id)).status, 409);
  await api('own1', 'DELETE', `/devices/${dev.json.device.id}`);
  assert.equal((await addDevice(c.id)).status, 201);
});

test('tenant isolation of setup: another gym cannot see, change, map to or impersonate the connection', async (t) => {
  const { db, api, connector, connect, addDevice } = await start(t);
  const one = await connect('own1');
  const two = await connect('own2');
  for (const [m, u, b] of [['GET', '/connector'], ['POST', '/test'], ['POST', '/rotate-secret', { kind: 'hmac_secret' }], ['PATCH', '', { displayName: 'Z' }], ['DELETE', '']]) {
    assert.equal((await api('own2', m, `/providers/${one.id}${u}`, b)).status, 404, `${m} ${u}`);
  }
  await assert.rejects(connector(one.id, two.secret).sendEvents([scan()]), refused(401));
  assert.equal((await api('own1', 'POST', '/providers', { providerKey: 'hikvision', displayName: 'X', branchId: 'b-o2' })).status, 400);
  assert.equal((await addDevice(two.id)).status, 400);
  assert.equal((await api('own1', 'POST', '/mappings', { userId: 'cli2', providerId: one.id, externalUserId: '1001' })).status, 404);
  assert.equal((await api('own1', 'POST', '/mappings', { userId: 'cli1', providerId: two.id, externalUserId: '1001' })).status, 400,
    'a mapping cannot point at another gym\'s connection');
  assert.equal((await db.q('SELECT id FROM access_member_mappings')).length, 0);
  assert.equal((await api('trn1', 'POST', '/providers', { providerKey: 'hikvision', displayName: 'X' })).status, 403);
});

test('one Employee No. is one person', async (t) => {
  const { api, connect } = await start(t);
  const c = await connect();
  assert.equal((await api('own1', 'POST', '/mappings', { userId: 'cli1', providerId: c.id, externalUserId: '1001' })).status, 201);
  assert.equal((await api('own1', 'POST', '/mappings', { userId: 'cli3', providerId: c.id, externalUserId: '1001' })).status, 409);
});

test('Test connection tells the truth at every stage, including an unregistered terminal', async (t) => {
  const { api, connector, connect, addDevice } = await start(t);
  const c = await connect();
  const run = async () => (await api('own1', 'POST', `/providers/${c.id}/test`)).json;
  assert.match((await run()).message, /has not contacted/);
  await connector(c.id, c.secret).heartbeat(beat());
  const r = await run();
  assert.equal(r.ok, false, 'its scans would wait on the PC, so this is not working yet');
  assert.match(r.message, new RegExp(SERIAL));
  const st = await api('own1', 'GET', `/providers/${c.id}/connector`);
  assert.deepEqual(st.json.unregisteredDevices, [SERIAL]);
  await addDevice(c.id);
  assert.equal((await run()).ok, true);
  assert.deepEqual((await api('own1', 'GET', `/providers/${c.id}/connector`)).json.unregisteredDevices, []);
});
