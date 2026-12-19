// ============================================================
// HIKVISION VIA THE LOCAL CONNECTOR — server side.
//
// /api/access/connector is public (a Windows service cannot log in), so
// most of what is pinned here is what must NOT happen:
//   * an unsigned, mis-signed, stale or replayed request changes nothing;
//   * one gym's connector secret cannot deliver into another gym;
//   * a device serial registered to another connection / gym is refused;
//   * door-state, heartbeat, "invalid verify mode" and historical events
//     never become attendance;
//   * a redelivered event never moves occupancy twice, even concurrently;
//   * nothing biometric (FaceRect, images, names) is stored.
// And the happy path: verified face pass -> mapped member -> visit.
//
// All device traffic here is MOCKED from the captured DS-K1T320EFWX
// (fw V3.5.2) event shape. No physical terminal is contacted.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  classifyHikEvent, validateConnectorEvent, hikTimeToIso, freshness, hikEventKey, sanitizeHeartbeat,
} from '../src/services/access/hikvision.js';
import { signConnectorRequest, connectorStringToSign } from '../src/routes/accessConnector.js';
import { encryptSecret } from '../src/services/access/secrets.js';
import { reprocessUnmatched } from '../src/services/access/ingest.js';
import { isStaleVisit } from '../src/services/access/hikvision.js';
import { dayKey } from '../src/utils/time.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');
const ts0 = '2026-01-01T00:00:00Z';
const SN = 'FV1234567';
const SECRET1 = 'a'.repeat(64);
const SECRET2 = 'b'.repeat(64);
const P1 = '11111111-1111-4111-8111-111111111111';
const P2 = '22222222-2222-4222-8222-222222222222';

/* ── pure rules ───────────────────────────────────────────────────── */

const base = (over = {}) => ({
  clientEventId: 'c1', deviceSerial: SN, occurredAt: new Date(Date.now() - 30_000).toISOString(),
  receivedAt: new Date(Date.now() - 20_000).toISOString(), majorEventType: 5, subEventType: 75,
  serialNo: 101, employeeNo: '1001', currentVerifyMode: 'cardOrFaceOrFp', attendanceStatus: 'undefined', ...over,
});

test('classification: only verified passes with a person reference count', () => {
  const c = (o, cfg) => classifyHikEvent(validateConnectorEvent(base(o)).event, cfg).kind;
  assert.equal(c({}), 'verified');
  assert.equal(c({ subEventType: 38 }), 'verified', 'fingerprint pass');
  assert.equal(c({ subEventType: 1 }), 'verified', 'card pass');
  assert.equal(c({ majorEventType: 2, subEventType: 1031 }), 'ignored', 'door / operation events');
  assert.equal(c({ subEventType: 21 }), 'ignored', 'door unlocked is not a person');
  assert.equal(c({ employeeNo: null }), 'ignored', 'no person reference');
  assert.equal(c({ currentVerifyMode: 'invalid' }), 'ignored', 'invalid verification mode');
  assert.equal(c({ subEventType: 76 }), 'denied', 'face comparison failed');
  assert.equal(c({ subEventType: 76, employeeNo: null }), 'ignored');
  assert.equal(c({ subEventType: 21 }, { pass_minor_codes: [21] }), 'verified', 'owner-configured codes');
});

test('validation drops unknown keys, so biometrics cannot be stored', () => {
  const v = validateConnectorEvent(base({ FaceRect: { x: 1 }, pictureURL: 'http://x', name: 'Rahul', faceTemplate: 'AAAA' }));
  assert.ok(v.ok);
  assert.deepEqual(Object.keys(v.event).sort(), [
    'attendanceStatus', 'clientEventId', 'currentVerifyMode', 'deviceClockOffsetMs', 'deviceSerial', 'doorNo', 'employeeNo',
    'majorEventType', 'occurredAt', 'receivedAt', 'serialNo', 'subEventType']);
  for (const bad of [null, [], 'x', base({ deviceSerial: '../etc' }), base({ majorEventType: 'five' }),
    base({ employeeNo: 'a b;drop' }), base({ receivedAt: 'nope' }), base({ occurredAt: '' })]) {
    assert.equal(validateConnectorEvent(bad).ok, false, JSON.stringify(bad));
  }
});

test('time: ISAPI offsets are honoured, wall times read in the gym timezone', () => {
  assert.equal(hikTimeToIso('2026-12-19T10:15:02+05:30', 'UTC'), '2026-12-19T04:45:02.000Z');
  assert.equal(hikTimeToIso('2026-12-19T10:15:02', 'Asia/Kolkata'), '2026-12-19T04:45:02.000Z');
  assert.equal(hikTimeToIso('garbage', 'Asia/Kolkata'), null);
});

test('freshness: historical replays, clock skew and over-long offline holds are refused', () => {
  const now = Date.parse('2026-12-19T12:00:00Z');
  const iso = (ms) => new Date(ms).toISOString();
  assert.ok(freshness(iso(now - 60_000), iso(now - 50_000), now).ok);
  assert.ok(freshness(iso(now - 3 * 86400_000), iso(now - 3 * 86400_000 + 5_000), now).ok, 'queued offline, delivered later');
  assert.equal(freshness(iso(now - 3600_000), iso(now - 1000), now).reason, 'historical_replay');
  assert.equal(freshness(iso(now + 3600_000), iso(now), now).reason, 'device_clock_ahead');
  assert.equal(freshness(iso(now), iso(now + 3600_000), now).reason, 'connector_clock_ahead');
  assert.equal(freshness(iso(now - 9 * 86400_000), iso(now - 9 * 86400_000), now).reason, 'held_offline_too_long');
  // A device clock 20 minutes slow: a live scan is NOT history once the
  // measured offset is applied -- and is without it.
  const slow = -20 * 60_000;
  assert.equal(freshness(iso(now - 60_000 + slow), iso(now - 59_000), now).reason, 'historical_replay');
  assert.ok(freshness(iso(now - 60_000 + slow), iso(now - 59_000), now, slow).ok);
});

test('the dedup key is the device serial + event serial + time, never the connector id', () => {
  const ev = validateConnectorEvent(base()).event;
  const k1 = hikEventKey(ev, '2026-12-19T04:45:02.000Z');
  assert.equal(k1, `hik:${SN}:101:2026-12-19T04:45:02.000Z`);
  assert.equal(hikEventKey({ ...ev, clientEventId: 'other' }, '2026-12-19T04:45:02.000Z'), k1);
  assert.match(hikEventKey({ ...ev, serialNo: null }, '2026-12-19T04:45:02.000Z'), /^hik:FV1234567:h:[0-9a-f]{32}$/);
});

test('heartbeat is sanitized: unknown keys dropped, strings bounded', () => {
  const hb = sanitizeHeartbeat({
    version: '1.0.0', password: 'hunter2', devices: [{ serial: SN, online: true, host: '192.168.1.5', username: 'admin', lastError: 'x'.repeat(999) }],
    queue: { pending: -5, failed: '3' }, diagnostics: { ignoredByReason: { not_access_event: 4, 'BAD KEY': 9 } },
  });
  assert.equal(JSON.stringify(hb).includes('hunter2'), false);
  assert.equal(JSON.stringify(hb).includes('admin'), false);
  assert.equal(JSON.stringify(hb).includes('192.168'), false);
  assert.equal(hb.devices[0].lastError.length, 200);
  assert.equal(hb.queuePending, 0);
  assert.equal(hb.queueFailed, 3);
  assert.deepEqual(hb.diagnostics.ignoredByReason, { not_access_event: 4 });
});

/* ── the endpoint ─────────────────────────────────────────────────── */

async function memDb() {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec(schema);
  raw.exec('ALTER TABLE subscriptions ADD COLUMN lifecycle_status TEXT');   // guarded migration in init-db.js
  const mk = () => ({
    driver: 'sqlite',
    async q(sql, p = []) { const st = raw.prepare(sql); return p.length ? st.all(...p) : st.all(); },
    async q1(sql, p = []) { const rows = await mk().q(sql, p); return rows[0] || null; },
    async run(sql, p = []) { const st = raw.prepare(sql); const r = p.length ? st.run(...p) : st.run(); return { changes: Number(r.changes) }; },
    async tx(fn) { return fn(mk()); },
    raw,
  });
  return mk();
}

const today = () => new Date().toISOString().slice(0, 10);
const daysFromNow = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);

async function startApi({ config = {}, deviceBranch = null, providerStatus = 'CONFIGURED' } = {}) {
  const express = (await import('express')).default;
  const { resetRateLimits } = await import('../src/rateLimit.js');
  const accessConnectorRoutes = (await import('../src/routes/accessConnector.js')).default;
  resetRateLimits();

  const db = await memDb();
  for (const [org, slug] of [['o1', 'gym-one'], ['o2', 'gym-two']]) {
    await db.run('INSERT INTO organizations (id, name, slug, timezone, created_at) VALUES (?,?,?,?,?)', [org, org, slug, 'Asia/Kolkata', ts0]);
    await db.run('INSERT INTO gym_settings (org_id, crowd_capacity) VALUES (?,?)', [org, 100]);
  }
  await db.run("INSERT INTO branches (id, org_id, name, created_at, updated_at) VALUES ('b1','o1','Main',?,?)", [ts0, ts0]).catch(async () => {
    await db.run("INSERT INTO branches (id, org_id, name, created_at) VALUES ('b1','o1','Main',?)", [ts0]);
  });
  await db.run("INSERT INTO branches (id, org_id, name, created_at, updated_at) VALUES ('b2','o2','Other',?,?)", [ts0, ts0]).catch(async () => {
    await db.run("INSERT INTO branches (id, org_id, name, created_at) VALUES ('b2','o2','Other',?)", [ts0]);
  });
  const people = [['u1', 'c1', 'o1', 'Active member', 30], ['u2', 'c2', 'o1', 'Lapsed member', -30], ['u9', 'c9', 'o2', 'Other gym', 30]];
  for (const [u, c, org, name, days] of people) {
    await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
                  VALUES (?,?,?,'x','CLIENT',?,1,?)`, [u, org, `${u}@x.in`, name, ts0]);
    await db.run('INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?,?,?,?)', [c, u, org, ts0]);
    await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, start_date, end_date, status, lifecycle_status)
                  VALUES (?,?,?,'Monthly',1000,?,?,'active','ACTIVE')`, [`s_${c}`, org, c, daysFromNow(-60), daysFromNow(days)]);
  }
  for (const [pid, org, secret] of [[P1, 'o1', SECRET1], [P2, 'o2', SECRET2]]) {
    await db.run(`INSERT INTO access_providers (id, org_id, provider_key, display_name, status, auth_type, config_json, created_at, updated_at)
                  VALUES (?,?,'hikvision','Front desk',?,'hmac',?,?,?)`, [pid, org, providerStatus, JSON.stringify(config), ts0, ts0]);
    await db.run(`INSERT INTO access_provider_secrets (id, org_id, provider_id, kind, ciphertext, hint, created_at)
                  VALUES (?,?,?,'hmac_secret',?,'aaaa',?)`, [`sec_${pid}`, org, pid, encryptSecret(secret), ts0]);
  }
  await db.run(`INSERT INTO access_devices (id, org_id, branch_id, provider_id, device_name, device_identifier, device_type, direction, status, created_at, updated_at)
                VALUES ('d1','o1',?,?,'Reception',?,'face','both','ACTIVE',?,?)`, [deviceBranch, P1, SN, ts0, ts0]);
  // Gym two has its own terminal with a different serial.
  await db.run(`INSERT INTO access_devices (id, org_id, provider_id, device_name, device_identifier, device_type, direction, status, created_at, updated_at)
                VALUES ('d9','o2',?,'Door','FV9999999','face','both','ACTIVE',?,?)`, [P2, ts0, ts0]);
  for (const [id, org, pid, ext, u, c] of [['m1', 'o1', P1, '1001', 'u1', 'c1'], ['m2', 'o1', P1, '1002', 'u2', 'c2'], ['m9', 'o2', P2, '1001', 'u9', 'c9']]) {
    await db.run(`INSERT INTO access_member_mappings (id, org_id, provider_id, external_user_id, user_id, client_id, created_at, updated_at)
                  VALUES (?,?,?,?,?,?,?,?)`, [id, org, pid, ext, u, c, ts0, ts0]);
  }

  const app = express();
  app.use('/api/access/connector', express.raw({ type: () => true, limit: '1mb' }));
  app.use(express.json());
  app.use('/api/access/connector', accessConnectorRoutes(db));
  app.use((err, _req, res, _next) => res.status(500).json({ error: String(err?.message || err) }));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const send = async (providerId, what, body, { secret = SECRET1, ts = Math.floor(Date.now() / 1000), nonce = randomBytes(16).toString('hex'), tamper = null, sign = true } = {}) => {
    const p = `/api/access/connector/${providerId}/${what}`;
    const raw = JSON.stringify(body);
    const headers = { 'content-type': 'application/json' };
    if (sign) {
      headers['x-skos-timestamp'] = String(ts);
      headers['x-skos-nonce'] = nonce;
      headers['x-skos-signature'] = signConnectorRequest(secret, { ts, nonce, method: 'POST', path: p, body: raw });
    }
    const r = await fetch(`${origin}${p}`, { method: 'POST', headers, body: tamper ? tamper(raw) : raw });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return { db, send, close };
}

const ev = (o = {}) => base({ clientEventId: randomBytes(6).toString('hex'), ...o });
const openSessions = async (db, org = 'o1') => (await db.q1("SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE org_id = ? AND status = 'OPEN'", [org])).n;

test('the string to sign covers method, path, nonce, time and the body hash', () => {
  const s = connectorStringToSign({ ts: 1, nonce: 'n', method: 'post', path: '/p', body: '{}' });
  assert.equal(s.split('\n').length, 6);
  assert.match(s, /^v1\n1\nn\nPOST\n\/p\n[0-9a-f]{64}$/);
});

test('unsigned, mis-signed, stale, tampered and replayed requests change nothing', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  const body = { events: [ev()] };
  assert.equal((await send(P1, 'events', body, { sign: false })).status, 401);
  assert.equal((await send(P1, 'events', body, { secret: 'c'.repeat(64) })).status, 401);
  assert.equal((await send(P1, 'events', body, { ts: Math.floor(Date.now() / 1000) - 3600 })).status, 401);
  assert.equal((await send(P1, 'events', body, { tamper: (r) => r.replace('1001', '1002') })).status, 401);
  assert.equal((await send(P1, 'events', body, { nonce: 'short' })).status, 401);
  assert.equal((await db.q1('SELECT COUNT(*) AS n FROM access_events')).n, 0);

  const nonce = randomBytes(16).toString('hex');
  assert.equal((await send(P1, 'events', body, { nonce })).status, 200);
  const replay = await send(P1, 'events', body, { nonce });
  assert.equal(replay.status, 401);
  assert.equal(replay.json.reason, 'replayed nonce');
  assert.equal((await db.q1('SELECT COUNT(*) AS n FROM access_events')).n, 1);
  const audits = await db.q1("SELECT COUNT(*) AS n FROM access_audit_logs WHERE action = 'access.webhook.rejected' AND org_id = 'o1'");
  assert.ok(audits.n >= 6, 'every refusal is audited for the owner');
});

test('unknown, malformed or disabled connections all answer 404', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  assert.equal((await send('33333333-3333-4333-8333-333333333333', 'events', { events: [] })).status, 404);
  assert.equal((await send('bad..id', 'events', { events: [] })).status, 404);
  await db.run(`UPDATE access_providers SET status = 'DISABLED' WHERE id = ?`, [P1]);
  assert.equal((await send(P1, 'events', { events: [] })).status, 404);
});

test('a verified face pass for a mapped, eligible member becomes a visit; the next pass is the exit', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  const r = await send(P1, 'events', { events: [ev({ serialNo: 1, occurredAt: new Date(Date.now() - 40 * 60_000).toISOString(), receivedAt: new Date(Date.now() - 40 * 60_000 + 500).toISOString() })] });
  assert.equal(r.status, 200);
  assert.equal(r.json.accepted, 1);
  assert.equal(r.json.results[0].outcome, 'entered');
  assert.equal(r.json.results[0].eligibility, 'eligible');
  assert.equal(await openSessions(db), 1);

  const row = await db.q1('SELECT * FROM access_events');
  assert.equal(row.user_id, 'u1');
  assert.equal(row.verification_status, 'verified');
  assert.equal(row.branch_id, null);
  assert.equal(row.device_id, 'd1');
  assert.doesNotMatch(row.payload_json, /FaceRect|picture|name/i);

  const out = await send(P1, 'events', { events: [ev({ serialNo: 2 })] });
  assert.equal(out.json.results[0].outcome, 'exited');
  assert.equal(await openSessions(db), 0);
});

test('a double scan within two minutes is one arrival', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  const at = (msAgo) => ({ occurredAt: new Date(Date.now() - msAgo).toISOString(), receivedAt: new Date(Date.now() - msAgo + 300).toISOString() });
  await send(P1, 'events', { events: [ev({ serialNo: 1, ...at(90_000) }), ev({ serialNo: 2, ...at(50_000) })] });
  assert.equal(await openSessions(db), 1);
});

test('redelivery is idempotent, including two concurrent deliveries of the same batch', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  const batch = { events: [ev({ serialNo: 7 })] };
  const [a, b] = await Promise.all([send(P1, 'events', batch), send(P1, 'events', batch)]);
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(a.json.accepted + b.json.accepted, 1);
  assert.equal(a.json.duplicates + b.json.duplicates, 1);
  // A third, later redelivery with a different connector-side id.
  const c = await send(P1, 'events', { events: [{ ...batch.events[0], clientEventId: 'retry-xyz' }] });
  assert.equal(c.json.duplicates, 1);
  assert.equal((await db.q1('SELECT COUNT(*) AS n FROM access_events')).n, 1);
  assert.equal(await openSessions(db), 1);
});

test('concurrent different members are all processed exactly once', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  const results = await Promise.all([
    send(P1, 'events', { events: [ev({ serialNo: 21, employeeNo: '1001' })] }),
    send(P1, 'events', { events: [ev({ serialNo: 22, employeeNo: '1002' })] }),
    send(P1, 'events', { events: [ev({ serialNo: 23, employeeNo: '5555' })] }),
  ]);
  assert.ok(results.every((r) => r.status === 200));
  assert.equal((await db.q1('SELECT COUNT(*) AS n FROM access_events')).n, 3);
  assert.equal(await openSessions(db), 2, 'the unmapped person is kept as UNMATCHED, not counted');
  assert.equal((await db.q1("SELECT processing_status FROM access_events WHERE external_user_id = '5555'")).processing_status, 'UNMATCHED');
});

test('non-verifications never become attendance', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  const r = await send(P1, 'events', { events: [
    ev({ serialNo: 31, majorEventType: 2, subEventType: 1031, employeeNo: null }),   // operation / door
    ev({ serialNo: 32, subEventType: 21, employeeNo: null }),                         // door unlocked
    ev({ serialNo: 33, currentVerifyMode: 'invalid' }),                               // invalid verify mode
    ev({ serialNo: 34, employeeNo: null }),                                           // pass with no person
    ev({ serialNo: 35, subEventType: 76 }),                                           // face comparison failed
    { garbage: true },                                                                 // malformed
  ] });
  assert.equal(r.status, 200);
  assert.equal(r.json.ignored, 4);
  assert.equal(r.json.rejected, 1);
  assert.equal(r.json.accepted, 1, 'the failed comparison is recorded as DENIED');
  assert.equal((await db.q1("SELECT event_type FROM access_events")).event_type, 'DENIED');
  assert.equal(await openSessions(db), 0);
});

test('historical replays are recorded as rejected diagnostics, once, and never counted', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  const old = ev({ serialNo: 41, occurredAt: new Date(Date.now() - 5 * 3600_000).toISOString(), receivedAt: new Date().toISOString() });
  const r = await send(P1, 'events', { events: [old] });
  assert.equal(r.json.rejected, 1);
  assert.equal(r.json.results[0].reason, 'historical_replay');
  assert.equal(r.json.results[0].retryable, false);
  await send(P1, 'events', { events: [old] });
  const rows = await db.q('SELECT processing_status, error_reason FROM access_events');
  assert.equal(rows.length, 1, 'a replayed replay is not stored twice');
  assert.equal(rows[0].processing_status, 'REJECTED');
  assert.equal(await openSessions(db), 0);
});

test('tenant isolation: one gym\'s connector cannot deliver into another gym', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  // Gym one's secret against gym two's connection.
  assert.equal((await send(P2, 'events', { events: [ev({ deviceSerial: 'FV9999999' })] }, { secret: SECRET1 })).status, 401);
  // Gym two's own connector naming gym one's terminal serial.
  const r = await send(P2, 'events', { events: [ev({ deviceSerial: SN })] }, { secret: SECRET2 });
  assert.equal(r.json.rejected, 1);
  assert.equal(r.json.results[0].reason, 'device_not_registered');
  // Gym two, own device, member 1001 -> gym two's own mapping (u9), never u1.
  const ok = await send(P2, 'events', { events: [ev({ deviceSerial: 'FV9999999', serialNo: 900 })] }, { secret: SECRET2 });
  assert.equal(ok.json.accepted, 1);
  const rows = (await db.q('SELECT org_id, user_id FROM access_events')).map((x) => ({ ...x }));
  assert.deepEqual(rows, [{ org_id: 'o2', user_id: 'u9' }]);
  assert.equal(await openSessions(db, 'o1'), 0);
});

test('a mapping that points outside the gym is not trusted', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  // A corrupted mapping in gym one pointing at gym two's member.
  await db.run(`INSERT INTO access_member_mappings (id, org_id, provider_id, external_user_id, user_id, client_id, created_at, updated_at)
                VALUES ('mx','o1',?,'7777','u9','c9',?,?)`, [P1, ts0, ts0]);
  const r = await send(P1, 'events', { events: [ev({ employeeNo: '7777' })] });
  assert.equal(r.json.results[0].outcome, 'unmatched');
  assert.equal(await openSessions(db, 'o1'), 0);
  assert.equal(await openSessions(db, 'o2'), 0);
});

test('branch: the device\'s branch is used, and a cross-tenant branch is refused', async (t) => {
  const a = await startApi({ deviceBranch: 'b1' });
  t.after(a.close);
  await a.send(P1, 'events', { events: [ev()] });
  assert.equal((await a.db.q1('SELECT branch_id FROM gym_presence_sessions')).branch_id, 'b1');

  const b = await startApi({ deviceBranch: 'b2' });   // gym one's device pointing at gym two's branch
  t.after(b.close);
  const r = await b.send(P1, 'events', { events: [ev()] });
  assert.equal(r.json.results[0].reason, 'branch_mismatch');
  assert.equal((await b.db.q1('SELECT COUNT(*) AS n FROM gym_presence_sessions')).n, 0);
});

test('membership eligibility: a lapsed member is recorded and flagged by default, not counted under "deny"', async (t) => {
  const a = await startApi();
  t.after(a.close);
  const r = await a.send(P1, 'events', { events: [ev({ employeeNo: '1002' })] });
  assert.equal(r.json.results[0].outcome, 'entered', 'existing rule: they are physically inside');
  assert.equal(r.json.results[0].eligibility, 'membership_lapsed');
  assert.equal((await a.db.q1("SELECT desired_access FROM access_member_mappings WHERE id = 'm2'")).desired_access, 'DENIED',
    'the mapping is updated so the lapsed-member alert fires');

  const b = await startApi({ config: { ineligible_policy: 'deny' } });
  t.after(b.close);
  const d = await b.send(P1, 'events', { events: [ev({ employeeNo: '1002' })] });
  assert.equal(d.json.results[0].outcome, 'denied');
  assert.equal((await b.db.q1('SELECT error_reason FROM access_events')).error_reason, 'membership_lapsed');
  assert.equal(await openSessions(b.db), 0);

  // A human block (override) is honoured the same way.
  await b.db.run("UPDATE access_member_mappings SET override_access = 'DENIED' WHERE id = 'm1'");
  const blocked = await b.send(P1, 'events', { events: [ev({ serialNo: 555 })] });
  assert.equal(blocked.json.results[0].outcome, 'denied');
  assert.equal(blocked.json.results[0].eligibility, 'override');
});

test('entry-only / exit-only devices and attendance-status mode', async (t) => {
  const a = await startApi({ config: { direction_mode: 'attendance_status' } });
  t.after(a.close);
  await a.send(P1, 'events', { events: [ev({ serialNo: 1, attendanceStatus: 'checkIn' })] });
  assert.equal(await openSessions(a.db), 1);
  await a.send(P1, 'events', { events: [ev({ serialNo: 2, attendanceStatus: 'checkOut' })] });
  assert.equal(await openSessions(a.db), 0);
  const u = await a.send(P1, 'events', { events: [ev({ serialNo: 3, attendanceStatus: 'undefined' })] });
  assert.equal(u.json.results[0].outcome, 'invalid', 'no direction is never guessed');

  await a.db.run("UPDATE access_devices SET direction = 'exit' WHERE id = 'd1'");
  const x = await a.send(P1, 'events', { events: [ev({ serialNo: 4, attendanceStatus: 'checkIn' })] });
  assert.equal(x.json.results[0].outcome, 'duplicate_exit', 'an exit-only reader is always an exit');
});

test('an unregistered serial is retryable so the connector keeps it until the owner adds the device', async (t) => {
  const { send, close } = await startApi();
  t.after(close);
  const r = await send(P1, 'events', { events: [ev({ deviceSerial: 'NEWDEVICE1' })] });
  assert.equal(r.json.results[0].retryable, true);
});

test('batch limits and body shape', async (t) => {
  const { send, close } = await startApi();
  t.after(close);
  assert.equal((await send(P1, 'events', { nope: 1 })).status, 400);
  assert.equal((await send(P1, 'events', { events: Array.from({ length: 201 }, () => ev()) })).status, 413);
});

test('heartbeat records connector health, activates the connection and marks registered devices seen', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  const r = await send(P1, 'heartbeat', {
    version: '1.0.0', hostname: 'FRONTDESK-PC', startedAt: new Date().toISOString(),
    queue: { pending: 3, failed: 1 },
    devices: [
      { serial: SN, model: 'DS-K1T320EFWX', firmware: 'V3.5.2', online: true, streamConnected: true, reconnects: 2 },
      { serial: 'NOTMINE', online: true },
    ],
    diagnostics: { ignoredByReason: { not_access_event: 12, historical_replay: 3 } },
  });
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.unregisteredDevices, ['NOTMINE']);
  const c = await db.q1('SELECT * FROM access_connectors WHERE provider_id = ?', [P1]);
  assert.equal(c.queue_pending, 3);
  assert.equal(c.events_ignored, 15);
  assert.equal(c.reconnect_count, 2);
  assert.equal((await db.q1('SELECT status FROM access_providers WHERE id = ?', [P1])).status, 'ACTIVE');
  const d = await db.q1("SELECT last_seen_at, firmware FROM access_devices WHERE id = 'd1'");
  assert.ok(d.last_seen_at);
  assert.equal(d.firmware, 'V3.5.2');
  assert.equal((await db.q1("SELECT last_seen_at FROM access_devices WHERE id = 'd9'")).last_seen_at, null, 'other gym untouched');
});

test('connector offline and unreachable-device alerts', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  await send(P1, 'heartbeat', { version: '1', devices: [{ serial: SN, online: false, lastError: 'connect ETIMEDOUT' }] });
  const { detectConditions } = await import('../src/services/access/alerts.js');
  let kinds = (await detectConditions(db, 'o1')).map((c) => c.kind);
  assert.ok(kinds.includes('device_offline'));
  await db.run('UPDATE access_connectors SET last_heartbeat_at = ?', [new Date(Date.now() - 20 * 60_000).toISOString()]);
  kinds = (await detectConditions(db, 'o1')).map((c) => c.kind);
  assert.ok(kinds.includes('connector_offline'));
  assert.equal((await detectConditions(db, 'o2')).some((c) => c.kind === 'connector_offline'), false);
});

/* ── toggle direction and reconciliation (audit risks A-D) ────────── */

let sno = 10_000;
const atMs = (ms) => ({ occurredAt: new Date(ms).toISOString(), receivedAt: new Date(ms + 300).toISOString() });
const scan = (ms, o = {}) => ev({ serialNo: ++sno, ...atMs(ms), ...o });
/** A wall-clock time in the gym's zone (Asia/Kolkata), `days` from today. */
const ist = (days, hhmm) => Date.parse(`${dayKey(new Date(Date.now() + days * 86400_000), 'Asia/Kolkata')}T${hhmm}:00+05:30`);
const sessionsOf = async (db) => (await db.q(
  'SELECT status, entered_at, exited_at, closure_reason FROM gym_presence_sessions ORDER BY entered_at')).map((r) => ({ ...r }));
const outcomes = (r) => r.json.results.map((x) => x.outcome);
const H = 3600_000;
const MIN = 60_000;

test('A: a second scan just after leaving is a repeat of the exit, not a new visit', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  const t0 = Date.now() - 2 * H;
  const r = await send(P1, 'events', { events: [scan(t0), scan(t0 + 60 * MIN), scan(t0 + 60 * MIN + 20_000)] });
  assert.deepEqual(outcomes(r), ['entered', 'exited', 'duplicate_exit']);
  assert.equal(await openSessions(db), 0, 'no phantom visit');
  assert.equal((await sessionsOf(db)).length, 1);
  const rows = await db.q('SELECT event_type, processing_status FROM access_events ORDER BY occurred_at');
  assert.equal(rows[2].event_type, 'EXIT');
  assert.equal(rows[2].processing_status, 'IGNORED_DUPLICATE');

  // Coming back a few minutes later is a real new visit.
  const back = await send(P1, 'events', { events: [scan(t0 + 66 * MIN)] });
  assert.deepEqual(outcomes(back), ['entered']);
  assert.equal(await openSessions(db), 1);
});

test('A: an auto-closed visit is not an exit, so the next scan is an arrival', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  const t0 = Date.now() - 3 * H;
  await send(P1, 'events', { events: [scan(t0)] });
  // The sweep closed it with no exit time (presence.reconcileStaleSessions).
  await db.run("UPDATE gym_presence_sessions SET status = 'CLOSED', closure_reason = 'auto_closed', confidence = 'estimated'");
  const r = await send(P1, 'events', { events: [scan(t0 + 30_000 + 2 * MIN)] });
  assert.deepEqual(outcomes(r), ['entered']);
});

test('B: a visit left open from yesterday does not swallow today\'s arrival', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  const r = await send(P1, 'events', { events: [scan(ist(-2, '09:00')), scan(ist(-1, '09:00'))] });
  assert.deepEqual(outcomes(r), ['entered', 'entered']);
  const [old, today] = await sessionsOf(db);
  assert.equal(old.status, 'CLOSED');
  assert.equal(old.closure_reason, 'next_entry_reconciliation');
  assert.equal(old.exited_at, null, 'the missed exit stays unknown, not invented');
  assert.equal(today.status, 'OPEN');
  assert.equal(today.entered_at, new Date(ist(-1, '09:00')).toISOString());
});

test('B: evening visit with a missed exit, next morning (under 12 h but across midnight) is a new visit', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  const r = await send(P1, 'events', { events: [scan(ist(-2, '20:00')), scan(ist(-1, '06:00'))] });
  assert.deepEqual(outcomes(r), ['entered', 'entered']);
  assert.equal(await openSessions(db), 1);
});

test('B: normal exits are unchanged -- a 5 h visit, and a 24-hour gym\'s visit across midnight', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  const r = await send(P1, 'events', { events: [
    scan(ist(-3, '09:00')), scan(ist(-3, '14:00')),          // long same-day visit
    scan(ist(-2, '23:30')), scan(ist(-1, '00:30')),          // short visit across midnight
  ] });
  assert.deepEqual(outcomes(r), ['entered', 'exited', 'entered', 'exited']);
  assert.equal(await openSessions(db), 0);
  assert.ok((await sessionsOf(db)).every((s) => s.closure_reason === 'normal_exit'));
});

test('B: the gym\'s own auto-close hours decide staleness, never below the presence engine\'s 4 h floor', () => {
  const tz = 'Asia/Kolkata';
  const t0 = '2026-12-10T03:30:00.000Z';   // 09:00 IST
  const plus = (h) => new Date(Date.parse(t0) + h * H).toISOString();
  assert.equal(isStaleVisit(t0, plus(5), { tz }), false, 'same day, under 12 h');
  assert.equal(isStaleVisit(t0, plus(13), { tz }), true, 'over the default 12 h');
  assert.equal(isStaleVisit(t0, plus(7), { tz, settings: { access_auto_close_hours: 6 } }), true);
  assert.equal(isStaleVisit(t0, plus(3), { tz, settings: { access_auto_close_hours: 1 } }), false,
    'never under 4 h, where presence.enter() would not close the old visit');
});

test('C: unmatched in / out / repeat-out, reconciled after mapping, replays as one visit', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  const t0 = Date.now() - 5 * H;
  const r = await send(P1, 'events', { events: [
    scan(t0, { employeeNo: '1004' }), scan(t0 + 60 * MIN, { employeeNo: '1004' }), scan(t0 + 60 * MIN + 20_000, { employeeNo: '1004' }),
  ] });
  assert.deepEqual(outcomes(r), ['unmatched', 'unmatched', 'unmatched']);
  assert.ok((await db.q('SELECT payload_json FROM access_events')).every((x) => JSON.parse(x.payload_json).directionPending === true));

  await db.run(`INSERT INTO access_member_mappings (id, org_id, provider_id, external_user_id, user_id, client_id, created_at, updated_at)
                VALUES ('m4','o1',?,'1004','u1','c1',?,?)`, [P1, ts0, ts0]);
  const sum = await reprocessUnmatched(db, 'o1');
  assert.deepEqual({ ...sum }, { examined: 3, matched: 3, stillUnmatched: 0 });

  const ss = await sessionsOf(db);
  assert.equal(ss.length, 1);
  assert.equal(ss[0].status, 'CLOSED');
  assert.equal(ss[0].closure_reason, 'normal_exit');
  assert.equal(ss[0].entered_at, new Date(t0).toISOString());
  assert.equal(ss[0].exited_at, new Date(t0 + 60 * MIN).toISOString());
  const rows = await db.q('SELECT event_type, processing_status, user_id, payload_json FROM access_events ORDER BY occurred_at');
  assert.deepEqual(rows.map((x) => [x.event_type, x.processing_status]),
    [['ENTRY', 'PROCESSED'], ['EXIT', 'PROCESSED'], ['EXIT', 'IGNORED_DUPLICATE']]);
  assert.ok(rows.every((x) => x.user_id === 'u1' && JSON.parse(x.payload_json).directionPending === undefined));
  assert.equal(await openSessions(db), 0);
});

test('C: an old unmatched scan is not replayed onto newer activity -- attributed, not applied', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  await send(P1, 'events', { events: [scan(Date.now() - 3 * H, { employeeNo: '1004' })] });
  // Mapped, then the member scanned live before anyone reconciled.
  await db.run(`INSERT INTO access_member_mappings (id, org_id, provider_id, external_user_id, user_id, client_id, created_at, updated_at)
                VALUES ('m4','o1',?,'1004','u1','c1',?,?)`, [P1, ts0, ts0]);
  await send(P1, 'events', { events: [scan(Date.now() - 1 * H)] });
  assert.equal(await openSessions(db), 1);

  await reprocessUnmatched(db, 'o1');
  const old = await db.q1("SELECT user_id, processing_status, error_reason FROM access_events WHERE external_user_id = '1004'");
  assert.equal(old.user_id, 'u1');
  assert.equal(old.processing_status, 'REJECTED');
  assert.equal(old.error_reason, 'superseded_by_later_activity');
  const ss = await sessionsOf(db);
  assert.equal(ss.length, 1, 'no visit opened in the past');
  assert.equal(ss[0].status, 'OPEN', 'the live visit is untouched');
  assert.ok(Date.parse(ss[0].entered_at) > Date.now() - 2 * H, 'it is the live scan\'s visit, not the old one');
});

test('D: reconciliation applies the lapsed-member policy exactly as a live scan does', async (t) => {
  for (const [config, expect] of [[{ ineligible_policy: 'deny' }, 'DENIED'], [{}, 'ENTRY']]) {
    const { db, send, close } = await startApi({ config });
    t.after(close);
    await send(P1, 'events', { events: [scan(Date.now() - 2 * H, { employeeNo: '1005' })] });
    await db.run(`INSERT INTO access_member_mappings (id, org_id, provider_id, external_user_id, user_id, client_id, created_at, updated_at)
                  VALUES ('m5','o1',?,'1005','u2','c2',?,?)`, [P1, ts0, ts0]);   // u2: lapsed
    await reprocessUnmatched(db, 'o1');
    const row = await db.q1("SELECT event_type, processing_status, error_reason, payload_json FROM access_events WHERE external_user_id = '1005'");
    assert.equal(row.event_type, expect);
    assert.equal(row.processing_status, 'PROCESSED');
    assert.equal(JSON.parse(row.payload_json).eligibility, 'membership_lapsed');
    if (expect === 'DENIED') {
      assert.equal(row.error_reason, 'membership_lapsed');
      assert.equal(await openSessions(db), 0, 'deny policy: not counted');
    } else {
      assert.equal(await openSessions(db), 1, 'record policy (existing rule): counted and flagged');
    }
  }
});

test('reconciliation never attributes a scan to a person outside the gym', async (t) => {
  const { db, send, close } = await startApi();
  t.after(close);
  await send(P1, 'events', { events: [scan(Date.now() - 2 * H, { employeeNo: '1006' })] });
  // A data fault: a gym-one mapping row pointing at gym two's member.
  await db.run(`INSERT INTO access_member_mappings (id, org_id, provider_id, external_user_id, user_id, client_id, created_at, updated_at)
                VALUES ('m6','o1',?,'1006','u9','c9',?,?)`, [P1, ts0, ts0]);
  const sum = await reprocessUnmatched(db, 'o1');
  assert.equal(sum.stillUnmatched, 1);
  const row = await db.q1("SELECT user_id, processing_status FROM access_events WHERE external_user_id = '1006'");
  assert.equal(row.user_id, null);
  assert.equal(row.processing_status, 'UNMATCHED');
  assert.equal((await db.q1('SELECT COUNT(*) AS n FROM gym_presence_sessions')).n, 0);
  assert.equal((await db.q1("SELECT COUNT(*) AS n FROM access_audit_logs WHERE action = 'access.hikvision.mapping_rejected'")).n, 1);
});
