// ============================================================
// HIKVISION CONNECTOR ON POSTGRESQL, under row-level security.
//
//   TEST_DATABASE_URL=postgres://... node --test test/hikvisionConnectorPg.test.js
//
// hikvisionConnector.test.js pins the behaviour on SQLite. This file runs
// the same signed endpoint against real Postgres as a NOSUPERUSER,
// NOBYPASSRLS role with plain DML grants -- the production runtime
// posture -- so it checks what SQLite cannot:
//   * the nonce replay guard recognises Postgres' unique-violation error;
//   * the heartbeat upsert and event ingest SQL run on Postgres;
//   * concurrent redelivery on a warm pool still moves occupancy once;
//   * the new tables' tenant_isolation policy hides and refuses other
//     gyms' connector rows inside a gym's transaction.
// Skips without TEST_DATABASE_URL. No physical terminal is contacted.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { PG_URL, restrictedPgDb } from './helpers/followupsDb.js';
import { signConnectorRequest } from '../src/routes/accessConnector.js';
import { encryptSecret } from '../src/services/access/secrets.js';

const skip = PG_URL ? false : 'set TEST_DATABASE_URL to run the Hikvision PostgreSQL suite';
const ts0 = '2026-01-01T00:00:00Z';
const SN = 'FV1234567';
const S1 = 'a'.repeat(64);
const S2 = 'b'.repeat(64);
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';
const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

async function start(t) {
  const r = await restrictedPgDb({ t });
  const { db, admin, schema } = r;
  // Guarded migration column (init-db.js), not in schema.sql's CREATE TABLE.
  await admin.query(`ALTER TABLE ${schema}.subscriptions ADD COLUMN IF NOT EXISTS lifecycle_status TEXT`);

  for (const org of ['o1', 'o2']) {
    await db.run('INSERT INTO organizations (id, name, slug, timezone, created_at) VALUES (?,?,?,?,?)', [org, org, `gym-${org}`, 'Asia/Kolkata', ts0]);
    await db.run('INSERT INTO gym_settings (org_id, crowd_capacity) VALUES (?,?)', [org, 100]);
  }
  for (const [u, c, org] of [['u1', 'c1', 'o1'], ['u9', 'c9', 'o2']]) {
    await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?,?,?,'x','CLIENT','M',1,?)`, [u, org, `${u}@x.in`, ts0]);
    await db.run('INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?,?,?,?)', [c, u, org, ts0]);
    await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, start_date, end_date, status, lifecycle_status)
                  VALUES (?,?,?,'Monthly',1000,?,?,'active','ACTIVE')`, [`s_${c}`, org, c, day(-30), day(30)]);
  }
  for (const [pid, org, secret, serial] of [[P1, 'o1', S1, SN], [P2, 'o2', S2, 'FV9999999']]) {
    await db.run(`INSERT INTO access_providers (id, org_id, provider_key, display_name, status, auth_type, config_json, created_at, updated_at)
                  VALUES (?,?,'hikvision','Front desk','CONFIGURED','hmac','{}',?,?)`, [pid, org, ts0, ts0]);
    await db.run(`INSERT INTO access_provider_secrets (id, org_id, provider_id, kind, ciphertext, hint, created_at)
                  VALUES (?,?,?,'hmac_secret',?,'aaaa',?)`, [`sec_${pid}`, org, pid, encryptSecret(secret), ts0]);
    await db.run(`INSERT INTO access_devices (id, org_id, provider_id, device_name, device_identifier, device_type, direction, status, created_at, updated_at)
                  VALUES (?,?,?,'Reception',?,'face','both','ACTIVE',?,?)`, [`d_${org}`, org, pid, serial, ts0, ts0]);
  }
  await db.run(`INSERT INTO access_member_mappings (id, org_id, provider_id, external_user_id, user_id, client_id, created_at, updated_at)
                VALUES ('m1','o1',?,'1001','u1','c1',?,?)`, [P1, ts0, ts0]);

  const express = (await import('express')).default;
  const { resetRateLimits } = await import('../src/rateLimit.js');
  const routes = (await import('../src/routes/accessConnector.js')).default;
  resetRateLimits();
  const app = express();
  app.use('/api/access/connector', express.raw({ type: () => true, limit: '1mb' }));
  app.use('/api/access/connector', routes(db));
  app.use((err, _req, res, _next) => res.status(500).json({ error: String(err?.message || err) }));
  const server = app.listen(0);
  await new Promise((res) => server.on('listening', res));
  t.after(() => new Promise((res) => { server.closeAllConnections(); server.close(res); }));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const send = async (pid, what, body, { secret = S1, nonce = randomBytes(16).toString('hex'), ts = Math.floor(Date.now() / 1000), tamper = null } = {}) => {
    const p = `/api/access/connector/${pid}/${what}`;
    const raw = JSON.stringify(body);
    const res = await fetch(origin + p, {
      method: 'POST',
      headers: {
        'content-type': 'application/json', 'x-skos-timestamp': String(ts), 'x-skos-nonce': nonce,
        'x-skos-signature': signConnectorRequest(secret, { ts, nonce, method: 'POST', path: p, body: raw }),
      },
      body: tamper ? tamper(raw) : raw,
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  return { ...r, send };
}

let serial = 0;
const ev = (o = {}) => {
  const at = Date.now() - 30 * 60_000 + (++serial) * 1000;
  return {
    clientEventId: randomBytes(6).toString('hex'), deviceSerial: SN, occurredAt: new Date(at).toISOString(),
    receivedAt: new Date(at + 400).toISOString(), majorEventType: 5, subEventType: 75, serialNo: serial,
    employeeNo: '1001', currentVerifyMode: 'cardOrFaceOrFp', attendanceStatus: 'undefined', ...o,
  };
};
const count = async (db, sql, p = []) => Number((await db.q1(sql, p)).n);

test('postgres: the runtime role really is subject to RLS', { skip }, async (t) => {
  const { whoami } = await start(t);
  const me = await whoami();
  assert.equal(me.super, false);
  assert.equal(me.bypass, false);
});

test('postgres: signature auth -- bad, stale, tampered, cross-gym and replayed requests are refused', { skip }, async (t) => {
  const { db, send } = await start(t);
  const body = { events: [ev()] };
  assert.equal((await send(P1, 'events', body, { secret: 'c'.repeat(64) })).status, 401);
  assert.equal((await send(P1, 'events', body, { secret: S2 })).status, 401, "gym two's secret cannot post into gym one");
  assert.equal((await send(P1, 'events', body, { ts: Math.floor(Date.now() / 1000) - 3600 })).status, 401);
  assert.equal((await send(P1, 'events', body, { tamper: (r) => r.replace('1001', '1002') })).status, 401);
  assert.equal(await count(db, 'SELECT COUNT(*) AS n FROM access_events'), 0);

  const nonce = randomBytes(16).toString('hex');
  assert.equal((await send(P1, 'events', body, { nonce })).status, 200);
  const replay = await send(P1, 'events', body, { nonce });
  assert.equal(replay.status, 401);
  assert.equal(replay.json.reason, 'replayed nonce', "Postgres' duplicate-key error is recognised as a replay");
  assert.equal(await count(db, 'SELECT COUNT(*) AS n FROM access_events'), 1);
});

test('postgres: entry, exit, heartbeat upsert and concurrent redelivery', { skip }, async (t) => {
  const { db, send } = await start(t);
  const r1 = await send(P1, 'events', { events: [ev()] });
  assert.equal(r1.status, 200, JSON.stringify(r1.json));
  assert.equal(r1.json.results[0].outcome, 'entered', JSON.stringify(r1.json));
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE status = 'OPEN'"), 1);
  const r2 = await send(P1, 'events', { events: [ev({ occurredAt: new Date(Date.now() - 60_000).toISOString(), receivedAt: new Date(Date.now() - 59_000).toISOString() })] });
  assert.equal(r2.json.results[0].outcome, 'exited');
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE status = 'OPEN'"), 0);

  // The same scan delivered ten times at once, as a retrying connector could.
  const one = ev();
  const all = await Promise.all(Array.from({ length: 10 }, () => send(P1, 'events', { events: [one] })));
  assert.ok(all.every((x) => x.status === 200));
  assert.equal(all.filter((x) => x.json.accepted === 1).length, 1);
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE status = 'OPEN'"), 1);

  const hb = { version: '1.0.0', hostname: 'FRONTDESK', queue: { pending: 2, failed: 0 }, devices: [{ serial: SN, online: true, streamConnected: true }] };
  assert.equal((await send(P1, 'heartbeat', hb)).status, 200);
  assert.equal((await send(P1, 'heartbeat', { ...hb, queue: { pending: 0, failed: 0 } })).status, 200);
  const c = await db.q1('SELECT * FROM access_connectors WHERE provider_id = ?', [P1]);
  assert.equal(c.org_id, 'o1');
  assert.equal(Number(c.queue_pending), 0);
  assert.equal((await db.q1('SELECT status FROM access_providers WHERE id = ?', [P1])).status, 'ACTIVE');
});

test('postgres RLS: inside a gym\'s transaction the connector tables hide and refuse other gyms\' rows', { skip }, async (t) => {
  const { db, send } = await start(t);
  assert.equal((await send(P1, 'heartbeat', { version: '1.0.0' })).status, 200);
  assert.equal((await send(P2, 'heartbeat', { version: '1.0.0' }, { secret: S2 })).status, 200);
  assert.equal(await count(db, 'SELECT COUNT(*) AS n FROM access_connectors'), 2);

  await db.tx(async (tx) => {
    assert.equal(await count(tx, 'SELECT COUNT(*) AS n FROM access_connectors'), 1);
    assert.equal((await tx.q1('SELECT org_id FROM access_connectors')).org_id, 'o2');
    assert.equal(await count(tx, "SELECT COUNT(*) AS n FROM access_connector_nonces WHERE org_id = 'o1'"), 0);
    assert.ok(await count(tx, "SELECT COUNT(*) AS n FROM access_connector_nonces WHERE org_id = 'o2'") >= 1);
    const upd = await tx.run("UPDATE access_connectors SET hostname = 'x' WHERE provider_id = ?", [P1]);
    assert.equal(upd.changes, 0, "gym two cannot touch gym one's connector");
  }, { orgId: 'o2' });

  await assert.rejects(db.tx((tx) => tx.run(
    "INSERT INTO access_connector_nonces (provider_id, org_id, nonce, created_at) VALUES (?, 'o1', 'zzzzzzzzzzzzzzzz', ?)", [P1, ts0]), { orgId: 'o2' }),
  /row-level security/i);
  assert.equal((await db.q1('SELECT hostname FROM access_connectors WHERE provider_id = ?', [P1])).hostname, null);
});

test('postgres: the shared ingest door de-duplicates with and without a connection (all providers)', { skip }, async (t) => {
  // Before the CAST in ingest.js's idempotency read, every event carrying an
  // external id failed on Postgres with "could not determine data type of
  // parameter $4" -- webhooks and eSSL included, not only Hikvision.
  const { db } = await start(t);
  const { ingestAccessEvent } = await import('../src/services/access/ingest.js');
  const at = new Date(Date.now() - 5 * 60_000).toISOString();
  for (const providerId of [P1, null]) {
    const args = { orgId: 'o1', providerId, externalUserId: '1001', externalEventId: `ext-${providerId || 'manual'}`, eventType: 'ENTRY', occurredAt: at };
    const first = await ingestAccessEvent(db, args);
    assert.notEqual(first.status, 'duplicate', JSON.stringify(first));
    const again = await ingestAccessEvent(db, args);
    assert.equal(again.status, 'duplicate');
  }
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM access_events WHERE external_event_id LIKE 'ext-%'"), 2);
});

/* ── toggle direction and reconciliation on Postgres (audit risks A-D) ── */

const HR = 3600_000;
let pgSn = 50_000;
const scanAt = (ms, o = {}) => ({
  clientEventId: randomBytes(6).toString('hex'), deviceSerial: SN, occurredAt: new Date(ms).toISOString(),
  receivedAt: new Date(ms + 300).toISOString(), majorEventType: 5, subEventType: 38, serialNo: ++pgSn,
  employeeNo: '1001', currentVerifyMode: 'cardOrFaceOrFp', attendanceStatus: 'undefined', ...o,
});
const outs = (r) => r.json.results.map((x) => x.outcome);
const mapTo = (db, id, ext, u, c) => db.run(
  `INSERT INTO access_member_mappings (id, org_id, provider_id, external_user_id, user_id, client_id, created_at, updated_at)
   VALUES (?, 'o1', ?, ?, ?, ?, ?, ?)`, [id, P1, ext, u, c, ts0, ts0]);

test('postgres A+B: repeat exit is not a visit; yesterday\'s open visit does not swallow today\'s arrival', { skip }, async (t) => {
  const { db, send } = await start(t);
  const t0 = Date.now() - 50 * HR;
  const a = await send(P1, 'events', { events: [scanAt(t0), scanAt(t0 + HR), scanAt(t0 + HR + 20_000)] });
  assert.deepEqual(outs(a), ['entered', 'exited', 'duplicate_exit']);
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE status = 'OPEN'"), 0);

  const b = await send(P1, 'events', { events: [scanAt(t0 + 2 * HR), scanAt(t0 + 26 * HR)] });
  assert.deepEqual(outs(b), ['entered', 'entered']);
  const reconciled = await db.q1("SELECT exited_at, closure_reason FROM gym_presence_sessions WHERE closure_reason = 'next_entry_reconciliation'");
  assert.equal(reconciled.exited_at, null);
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE status = 'OPEN'"), 1);
});

test('postgres C+D: reconciliation replays direction, guards newer activity and applies the lapsed policy', { skip }, async (t) => {
  const { db, admin, schema, send } = await start(t);
  await admin.query(`UPDATE ${schema}.access_providers SET config_json = '{"ineligible_policy":"deny"}' WHERE id = $1`, [P1]);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES ('u3','o1','u3@x.in','x','CLIENT','A',1,?)`, [ts0]);
  await db.run("INSERT INTO clients (id, user_id, org_id, created_at) VALUES ('c3','u3','o1',?)", [ts0]);
  await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, start_date, end_date, status, lifecycle_status)
                VALUES ('s_c3','o1','c3','Monthly',1000,?,?,'active','ACTIVE')`, [day(-30), day(30)]);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES ('u2','o1','u2@x.in','x','CLIENT','L',1,?)`, [ts0]);
  await db.run("INSERT INTO clients (id, user_id, org_id, created_at) VALUES ('c2','u2','o1',?)", [ts0]);
  await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, start_date, end_date, status, lifecycle_status)
                VALUES ('s_c2','o1','c2','Monthly',1000,?,?,'active','ACTIVE')`, [day(-90), day(-30)]);

  const t0 = Date.now() - 6 * HR;
  await send(P1, 'events', { events: [
    scanAt(t0, { employeeNo: '1004' }), scanAt(t0 + HR, { employeeNo: '1004' }), scanAt(t0 + HR + 20_000, { employeeNo: '1004' }),
    scanAt(t0 + 2 * HR, { employeeNo: '1005' }),
    scanAt(t0 + 3 * HR, { employeeNo: '1007' }),
  ] });
  await mapTo(db, 'm4', '1004', 'u3', 'c3');   // active member
  await mapTo(db, 'm5', '1005', 'u2', 'c2');   // lapsed member
  await mapTo(db, 'm7', '1007', 'u1', 'c1');   // u1 again, but u1 will have newer activity first
  // u1 scans live (as 1001) after the 1007 scan but before reconciliation.
  await send(P1, 'events', { events: [scanAt(t0 + 4 * HR)] });

  const { reprocessUnmatched } = await import('../src/services/access/ingest.js');
  const sum = await reprocessUnmatched(db, 'o1');
  assert.equal(sum.examined, 5);
  assert.equal(sum.matched, 5);

  const rows = await db.q(`SELECT external_user_id AS ext, event_type, processing_status, error_reason FROM access_events
                            WHERE external_user_id <> '1001' ORDER BY occurred_at`);
  assert.deepEqual(rows.map((r) => [r.ext, r.event_type, r.processing_status, r.error_reason]), [
    ['1004', 'ENTRY', 'PROCESSED', null],
    ['1004', 'EXIT', 'PROCESSED', null],
    ['1004', 'EXIT', 'IGNORED_DUPLICATE', null],
    ['1005', 'DENIED', 'PROCESSED', 'membership_lapsed'],
    ['1007', 'ENTRY', 'REJECTED', 'superseded_by_later_activity'],
  ]);
  const visits = await db.q("SELECT user_id, status, closure_reason FROM gym_presence_sessions ORDER BY entered_at");
  assert.deepEqual(visits.map((v) => [v.user_id, v.status, v.closure_reason]), [
    ['u3', 'CLOSED', 'normal_exit'],   // 1004's replayed visit
    ['u1', 'OPEN', null],              // u1's live 1001 visit, untouched by the older 1007 scan
  ]);
});
