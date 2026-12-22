// ============================================================
// HIKVISION SCANS AS DAILY ATTENDANCE, and members without a login.
//
// Real routes end to end: the owner imports members, connects a terminal and
// maps Employee Nos.; the connector's own client sends signed scans; the
// Attendance page, front desk, dashboard and member record are then read
// through their own endpoints. eSSL (ADMS) runs beside it to prove it is
// unchanged. SQLite by default, PostgreSQL under RLS with TEST_DATABASE_URL.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import { memDb, restrictedPgDb, PG_URL } from './helpers/followupsDb.js';
import { config } from '../src/config.js';
import { applyManagerPortalPg, applyManagerPortalSqlite } from '../scripts/lib/managerPortalSchema.js';
import { applyMemberOnboardingPg, applyMemberOnboardingSqlite } from '../scripts/lib/memberOnboardingSchema.js';
import { normalizeConfig } from '../../connector/src/config.js';
import { CloudClient } from '../../connector/src/cloud.js';
import accessRoutes from '../src/routes/access.js';
import connectorRoutes from '../src/routes/accessConnector.js';
import admsRoutes from '../src/routes/adms.js';
import managerRoutes from '../src/routes/manager.js';
import adminRoutes from '../src/routes/admin.js';
import clientRoutes from '../src/routes/clients.js';
import { claimMembership } from '../src/services/onboarding/memberInvites.js';
import { linkExistingAccount } from '../src/services/onboarding/linkAccount.js';
import { reprocessUnmatched, ingestAccessEvent } from '../src/services/access/ingest.js';
import { processConnectorBatch } from '../src/services/access/hikvision.js';
import { evaluateAlerts } from '../src/services/access/alerts.js';
import { evaluateOrgAccess } from '../src/services/access/membershipSync.js';
import { markPresentFromScan } from '../src/services/access/dailyAttendance.js';
import { normalizeRow, suggestMapping } from '../src/services/onboarding/normalize.js';
import { resetRateLimits } from '../src/rateLimit.js';
import { dayKey } from '../src/utils/time.js';
import { JWT_ALGORITHM } from '../src/auth.js';

const TZ = 'Asia/Kolkata';
const ts0 = '2026-01-01T00:00:00Z';
const SN = 'DS-K1T320EFWX-TEST-0001';
const day = (n) => new Date(Date.now() + n * 86400_000).toISOString().slice(0, 10);
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString();

async function testDb(t) {
  if (PG_URL) {
    const { db, admin, grant } = await restrictedPgDb({ t });
    await applyManagerPortalPg((s) => admin.query(s));
    await applyMemberOnboardingPg((s) => admin.query(s));
    for (const c of ['address TEXT', 'city TEXT', 'contact_phone TEXT']) await admin.query(`ALTER TABLE gym_settings ADD COLUMN IF NOT EXISTS ${c}`);
    await admin.query('ALTER TABLE organizations ADD COLUMN IF NOT EXISTS is_demo INTEGER NOT NULL DEFAULT 0');
    await grant();
    return db;
  }
  const db = await memDb();
  applyManagerPortalSqlite(db.raw);
  applyMemberOnboardingSqlite(db.raw);
  for (const sql of ['gym_settings ADD COLUMN address TEXT', 'gym_settings ADD COLUMN city TEXT', 'gym_settings ADD COLUMN contact_phone TEXT', 'organizations ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0']) {
    try { db.raw.exec(`ALTER TABLE ${sql}`); } catch { /* already there */ }
  }
  return db;
}

async function start(t) {
  resetRateLimits();
  const db = await testDb(t);
  for (const org of ['o1', 'o2']) {
    await db.run('INSERT INTO organizations (id, name, slug, timezone, created_at) VALUES (?,?,?,?,?)', [org, org, `gym-${org}`, TZ, ts0]);
    await db.run('INSERT INTO gym_settings (org_id, crowd_capacity) VALUES (?,?)', [org, 100]);
    await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, email_verified, created_at) VALUES (?,?,?,'x','GYM_OWNER','Owner',1,1,?)`, [`own_${org}`, org, `own@${org}.in`, ts0]);
  }
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES ('trn','o1','trn@x.in','x','TRAINER','Coach',1,?)`, [ts0]);
  for (const [u, org, name] of [['asha', 'o1', 'Asha Rao'], ['vik', 'o1', 'Vikram Jain'], ['zoe', 'o2', 'Zoe Other']]) {
    await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, email_verified, created_at) VALUES (?,?,?,'x','CLIENT',?,1,1,?)`, [u, org, `${u}@x.in`, name, ts0]);
    await db.run('INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?,?,?,?)', [`c_${u}`, u, org, ts0]);
    await sub(db, org, `c_${u}`, 30);
  }
  const app = express();
  app.set('db', db);
  app.use('/api/access/connector', express.raw({ type: () => true, limit: '1mb' }));
  app.use('/iclock', express.text({ type: () => true }));
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/access/connector', connectorRoutes(db));
  app.use('/iclock', admsRoutes(db));
  app.use('/api/admin/access', accessRoutes(db));
  app.use('/api/admin', adminRoutes(db));
  app.use('/api/manager', managerRoutes(db));
  app.use('/api/clients', clientRoutes(db));
  app.use((err, _q, res, _n) => res.status(err.status || 500).json({ error: String(err?.stack || err) }));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const api = async (method, path, body, org = 'o1') => {
    const token = jwt.sign({ sub: `own_${org}`, role: 'GYM_OWNER', org, name: 'Owner' }, config.jwtSecret, { algorithm: JWT_ALGORITHM });
    const r = await fetch(`${origin}/api${path}`, {
      method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const ok = async (method, path, body, org) => {
    const r = await api(method, path, body, org);
    assert.ok(r.status < 300, `${method} ${path} -> ${r.status} ${JSON.stringify(r.json)}`);
    return r.json;
  };
  const connect = async ({ serial = SN, name = 'Hikvision', config: cfg = {}, device = {}, org = 'o1' } = {}) => {
    const c = await ok('POST', '/admin/access/providers', { providerKey: 'hikvision', displayName: name, config: cfg }, org);
    await ok('POST', '/admin/access/devices', { name: `${name} terminal`, deviceIdentifier: serial, deviceType: 'fingerprint', direction: 'both', providerId: c.provider.id, ...device }, org);
    const n = normalizeConfig({
      barbell: { url: origin, connectionId: c.provider.id, connectorSecret: c.connector.secretShownOnce, allowInsecureHttp: true },
      devices: [{ host: '192.0.2.10', password: 'unused' }],
    }, { env: {} });
    const pc = new CloudClient({ baseUrl: n.config.barbell.url, providerId: n.config.barbell.connectionId, secret: n.config.barbell.secret, allowInsecureHttp: true });
    return { id: c.provider.id, scan: async (employeeNo, min = 0, over = {}) => (await pc.sendEvents([scan({ employeeNo, deviceSerial: serial, occurredAt: ago(min), receivedAt: ago(min), ...over })])).results[0] };
  };
  /** An imported member: a gym record, no login. */
  const imported = async (cid, name, { org = 'o1', email = null, days = 30 } = {}) => {
    await db.run('INSERT INTO clients (id, user_id, org_id, display_name, email, created_at) VALUES (?, NULL, ?, ?, ?, ?)', [cid, org, name, email, ts0]);
    if (days != null) await sub(db, org, cid, days);
    return cid;
  };
  const map = (body) => api('POST', '/admin/access/mappings', body);
  /** eSSL: a terminal speaking ADMS to /iclock, as routes/adms.js serves it. */
  const essl = async (sn = 'ESSL0001') => {
    const c = await ok('POST', '/admin/access/providers', { providerKey: 'essl', displayName: `eSSL ${sn}`, config: {} });
    await ok('POST', '/admin/access/devices', { name: 'eSSL terminal', deviceIdentifier: sn, deviceType: 'fingerprint', direction: 'both', providerId: c.provider.id });
    const punch = async (pin, min = 0) => {
      const local = new Date(Date.now() - min * 60_000 + 330 * 60_000).toISOString().slice(0, 19).replace('T', ' ');
      const r = await fetch(`${origin}/iclock/cdata?SN=${sn}&table=ATTLOG&Stamp=1`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: `${pin}\t${local}\t0\t1\t0\n` });
      assert.equal(r.status, 200, await r.text());
    };
    return { id: c.provider.id, punch };
  };
  return { db, api, ok, connect, imported, map, essl };
}
const sub = (db, org, cid, days) => db.run(
  `INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, start_date, end_date, status, lifecycle_status) VALUES (?,?,?,'Monthly',1000,?,?,'active','ACTIVE')`,
  [`s_${cid}`, org, cid, day(-60), day(days)]);
let serialNo = 100;
const scan = (over = {}) => ({
  clientEventId: randomBytes(8).toString('hex'), deviceSerial: SN, occurredAt: new Date().toISOString(), receivedAt: new Date().toISOString(),
  majorEventType: 5, subEventType: 38, serialNo: serialNo++, employeeNo: '1001', currentVerifyMode: 'fp', ...over,
});
const register = (db, cid) => db.q('SELECT date, present FROM attendance WHERE client_id = ? ORDER BY date', [cid]);
const today = () => dayKey(new Date(), TZ);
const visits = (db, cid) => db.q('SELECT * FROM gym_presence_sessions WHERE client_id = ? ORDER BY entered_at', [cid]);

/* ─────────────── attendance ─────────────── */

test('a scan makes the member present on every screen that shows attendance', async (t) => {
  const { db, ok, connect, map } = await start(t);
  const hik = await connect();
  assert.equal((await map({ userId: 'asha', providerId: hik.id, externalUserId: '1001' })).status, 201);
  // Within the current gym day, so the test holds just after midnight too.
  assert.equal((await hik.scan('1001')).outcome, 'entered');

  assert.deepEqual((await register(db, 'c_asha')).map((a) => [a.date, Number(a.present)]), [[today(), 1]]);
  const att = await ok('GET', `/admin/attendance?date=${today()}`);
  const rows = att.attendance || att.clients || att.members || att;
  const mine = rows.find((r) => (r.client_id || r.clientId || r.id) === 'c_asha');
  assert.equal(Number(mine.present), 1, `Attendance page: ${JSON.stringify(mine)}`);
  const other = rows.find((r) => (r.client_id || r.clientId || r.id) === 'c_vik');
  assert.notEqual(Number(other.present ?? 0), 1, 'nobody else is marked');
  const desk = await ok('GET', '/manager/checkins');
  assert.deepEqual(desk.checkins.map((c) => c.memberId), ['c_asha'], 'front desk');
  const again = await ok('POST', '/manager/members/c_asha/checkin');
  assert.equal(again.already, true, 'the desk is told they already came');
  const record = await ok('GET', '/clients/c_asha/account');
  assert.deepEqual(record.attendance.recentDates, [today()], 'member record lists the visit');
  assert.equal(record.attendance.lastVisit, today());
  assert.equal((await register(db, 'c_asha')).length, 1);
});

test('one visit a day: repeat scans, exits, redelivery and a desk check-in add nothing', async (t) => {
  const { db, ok, connect, map } = await start(t);
  const hik = await connect();
  await map({ userId: 'asha', providerId: hik.id, externalUserId: '1001' });
  await map({ userId: 'vik', providerId: hik.id, externalUserId: '1002' });
  await ok('POST', '/manager/members/c_vik/checkin');
  await hik.scan('1002');
  assert.equal((await register(db, 'c_vik')).length, 1, 'checked in at the desk, then scanned');

  const base = Date.parse(`${today()}T06:30:00Z`) - 86400_000;            // yesterday noon IST
  const at = (min) => ({ occurredAt: new Date(base + min * 60_000).toISOString() });
  const first = scan({ ...at(0) });
  const provider = await db.q1('SELECT * FROM access_providers WHERE id = ?', [hik.id]);
  const send = (raw) => processConnectorBatch(db, { provider, config: {}, events: [raw], now: Date.parse(raw.occurredAt) + 1000 }).then((r) => r[0]);
  const live = (min, o = {}) => scan({ ...at(min), receivedAt: at(min).occurredAt, ...o });
  first.receivedAt = first.occurredAt;
  assert.equal((await send(first)).outcome, 'entered');
  assert.equal((await send(live(1))).outcome, 'duplicate_entry');
  assert.equal((await send(live(60))).outcome, 'exited');
  assert.equal((await send(live(120))).outcome, 'entered');
  assert.equal((await send(first)).status, 'duplicate');
  assert.deepEqual((await register(db, 'c_asha')).map((a) => a.date), [dayKey(new Date(base), TZ)]);
});

test('the day is the gym day of the scan, not of its arrival or of UTC', async (t) => {
  const { db, connect, map } = await start(t);
  const hik = await connect();
  await map({ userId: 'asha', providerId: hik.id, externalUserId: '1001' });
  const provider = await db.q1('SELECT * FROM access_providers WHERE id = ?', [hik.id]);
  // 00:20 IST two days ago = 18:50 UTC the day before; delivered a day later.
  const d = dayKey(new Date(Date.now() - 2 * 86400_000), TZ);
  const occurredAt = new Date(`${d}T00:20:00+05:30`).toISOString();
  const [r] = await processConnectorBatch(db, { provider, config: {}, events: [scan({ occurredAt, receivedAt: occurredAt })], now: Date.parse(occurredAt) + 86400_000 });
  assert.equal(r.outcome, 'entered');
  assert.notEqual(occurredAt.slice(0, 10), d);
  assert.deepEqual((await register(db, 'c_asha')).map((a) => a.date), [d]);
});

test('no attendance for unmapped people, refused scans, exits, staff or blocked members', async (t) => {
  const { db, ok, connect, map, imported } = await start(t);
  const hik = await connect({ config: { ineligible_policy: 'deny' } });
  await imported('c_old', 'Lapsed Larry', { days: -20 });
  await map({ userId: 'asha', providerId: hik.id, externalUserId: '1001' });
  await map({ userId: 'trn', providerId: hik.id, externalUserId: '9001' });
  await map({ clientId: 'c_old', providerId: hik.id, externalUserId: '1009' });
  assert.equal((await hik.scan('7777')).outcome, 'unmatched');
  assert.equal((await hik.scan('1001', 0, { subEventType: 39 })).outcome, 'denied');
  assert.equal((await hik.scan('9001')).outcome, 'entered', 'staff are inside');
  assert.equal((await hik.scan('1009')).outcome, 'denied', 'lapsed, and this gym refuses them');
  assert.equal(Number((await db.q1('SELECT COUNT(*) AS n FROM attendance')).n), 0);
  // An exit-only terminal lets people out; that is not a visit.
  const [dev] = (await ok('GET', '/admin/access/devices')).devices;
  await db.run("UPDATE access_devices SET direction = 'exit' WHERE id = ?", [dev.id]);
  await hik.scan('1001');
  assert.equal(Number((await db.q1('SELECT COUNT(*) AS n FROM attendance')).n), 0);
});

test('a lapsed member who is let in counts as a visit and raises the alert, login or not', async (t) => {
  const { db, connect, map, imported } = await start(t);
  const hik = await connect();
  await imported('c_old', 'Lapsed Larry', { days: -20 });
  await map({ clientId: 'c_old', providerId: hik.id, externalUserId: '1009' });
  const r = await hik.scan('1009');
  assert.equal(r.outcome, 'entered');
  assert.equal((await register(db, 'c_old')).length, 1);
  await evaluateOrgAccess(db, 'o1', { tz: TZ });
  await evaluateAlerts(db, 'o1', { tz: 'UTC' });
  // UTC: the alert compares the gym's day with the scan's UTC date (as for every provider).
  const alert = await db.q1("SELECT title FROM access_alerts WHERE org_id = 'o1' AND alert_key = 'lapsed_member_entered'");
  assert.match(alert?.title || '', /^1 member with a lapsed membership/);
});

test('marked absent by staff: a new arrival corrects it, a repeat or an old scan does not', async (t) => {
  const { db, connect, map } = await start(t);
  const hik = await connect();
  await map({ userId: 'asha', providerId: hik.id, externalUserId: '1001' });
  await db.run("INSERT INTO attendance (id, org_id, client_id, date, present) VALUES ('a1','o1','c_asha',?,0)", [today()]);
  await hik.scan('1001');
  assert.deepEqual((await register(db, 'c_asha')).map((a) => Number(a.present)), [1]);
  await db.run('UPDATE attendance SET present = 0');
  assert.equal((await hik.scan('1001')).outcome, 'duplicate_entry');
  assert.deepEqual((await register(db, 'c_asha')).map((a) => Number(a.present)), [0], 'staff corrected it after the scan: kept');
  await markPresentFromScan(db, { orgId: 'o1', clientId: 'c_asha', occurredAt: new Date().toISOString(), tz: TZ });
  assert.equal((await register(db, 'c_asha')).length, 1);
});

test('two servers recording the same visit at once write one row', async (t) => {
  const { db } = await start(t);
  const go = () => markPresentFromScan(db, { orgId: 'o1', clientId: 'c_asha', occurredAt: new Date().toISOString(), tz: TZ });
  await Promise.all(Array.from({ length: 6 }, go));
  assert.equal((await register(db, 'c_asha')).length, 1);
});

test('scans from before the member was mapped become visits when reprocessed', async (t) => {
  const { db, ok, connect, imported } = await start(t);
  const hik = await connect();
  await imported('c_new', 'Nisha Imported');
  const provider = await db.q1('SELECT * FROM access_providers WHERE id = ?', [hik.id]);
  const noon = Date.parse(`${today()}T06:30:00Z`);
  const past = (days, min = 0) => new Date(noon - days * 86400_000 + min * 60_000).toISOString();
  const send = (at) => processConnectorBatch(db, { provider, config: {}, events: [scan({ employeeNo: '2001', occurredAt: at, receivedAt: at })], now: Date.parse(at) + 1000 });
  for (const at of [past(3), past(3, 70), past(2), past(2, 70)]) assert.equal((await send(at))[0].outcome, 'unmatched');
  assert.equal((await register(db, 'c_new')).length, 0);
  await ok('POST', '/admin/access/mappings', { clientId: 'c_new', providerId: hik.id, externalUserId: '2001' });
  const s = await ok('POST', '/admin/access/events/reprocess-unmatched');
  assert.equal(s.matched, 4);
  assert.deepEqual((await register(db, 'c_new')).map((a) => a.date), [dayKey(new Date(past(3)), TZ), dayKey(new Date(past(2)), TZ)]);
  assert.deepEqual((await visits(db, 'c_new')).map((v) => v.status), ['CLOSED', 'CLOSED']);
});

test('mapped and already scanning live: older unmatched scans still count their day, but nobody reappears inside', async (t) => {
  const { db, ok, connect, map } = await start(t);
  const hik = await connect();
  const provider = await db.q1('SELECT * FROM access_providers WHERE id = ?', [hik.id]);
  const at = new Date(Date.parse(`${today()}T06:30:00Z`) - 2 * 86400_000).toISOString();
  const out = new Date(Date.parse(at) + 80 * 60_000).toISOString();
  for (const x of [at, out]) await processConnectorBatch(db, { provider, config: {}, events: [scan({ occurredAt: x, receivedAt: x })], now: Date.parse(x) + 1000 });
  await map({ userId: 'asha', providerId: hik.id, externalUserId: '1001' });
  await hik.scan('1001');
  await ok('POST', '/admin/access/events/reprocess-unmatched');
  assert.deepEqual((await register(db, 'c_asha')).map((a) => a.date), [dayKey(new Date(at), TZ), today()]);
  assert.equal((await visits(db, 'c_asha')).length, 1, 'only the live visit');
});

/* ─────────────── members without a login ─────────────── */

test('an imported member with no login is mapped, scans in and out, and is named everywhere', async (t) => {
  const { db, ok, connect, map, imported } = await start(t);
  await imported('c_new', 'Nisha Imported', { email: 'nisha@x.in' });
  const before = await ok('GET', '/admin/access/mappings');
  assert.equal(before.unmapped.some((u) => u.noLogin), false, 'no Hikvision connection yet: nothing they could be mapped on');
  const hik = await connect();
  const list = await ok('GET', '/admin/access/mappings');
  const row = list.unmapped.find((u) => u.clientId === 'c_new');
  assert.equal(row.name, 'Nisha Imported');
  assert.equal(row.noLogin, true);

  assert.equal((await map({ clientId: 'c_new', providerId: hik.id, externalUserId: '2001' })).status, 201);
  const mapped = (await ok('GET', '/admin/access/mappings'));
  assert.equal(mapped.mappings[0].userName, 'Nisha Imported');
  assert.equal(mapped.mappings[0].userId, null);
  assert.equal(mapped.unmapped.some((u) => u.clientId === 'c_new'), false);

  assert.equal((await hik.scan('2001', 40)).outcome, 'entered');
  assert.equal((await ok('GET', '/admin/access/sessions')).sessions[0].name, 'Nisha Imported');
  assert.equal((await hik.scan('2001')).outcome, 'exited');
  const events = (await ok('GET', '/admin/access/events')).events;
  assert.deepEqual([...new Set(events.map((e) => e.member))], ['Nisha Imported']);
  const [v] = await visits(db, 'c_new');
  assert.equal(v.status, 'CLOSED');
  assert.ok(Math.abs(v.duration_sec - 2400) < 5);
  assert.equal((await register(db, 'c_new')).length >= 1, true);

  const users = await db.q1("SELECT COUNT(*) AS n FROM users WHERE name = 'Nisha Imported'");
  assert.equal(Number(users.n), 0, 'no account was invented');
  assert.equal((await ok('DELETE', `/admin/access/mappings/${mapped.mappings[0].id}`)).ok, true);
  assert.equal((await hik.scan('2001')).outcome, 'unmatched');
});

test('mapping a member without a login is refused where it cannot work or does not belong', async (t) => {
  const { db, connect, map, imported, essl } = await start(t);
  const hik = await connect();
  const e = await essl();
  await imported('c_new', 'Nisha Imported');
  await imported('c_gone', 'Left Long Ago');
  await db.run("UPDATE clients SET status = 'INACTIVE' WHERE id = 'c_gone'");
  await imported('c_far', 'Other Gym', { org: 'o2' });
  for (const providerId of [e.id, null]) {
    const r = await map({ clientId: 'c_new', providerId, externalUserId: '2001' });
    assert.equal(r.status, 400); assert.equal(r.json.code, 'member_without_login');
  }
  assert.equal((await map({ clientId: 'c_far', providerId: hik.id, externalUserId: '2001' })).status, 404, 'another gym');
  assert.equal((await map({ clientId: 'c_gone', providerId: hik.id, externalUserId: '2001' })).status, 404, 'deactivated');
  assert.equal((await map({ clientId: 'c_new', providerId: hik.id, externalUserId: '20 01!' })).json.code, 'bad_employee_no');
  assert.equal(Number((await db.q1('SELECT COUNT(*) AS n FROM access_member_mappings')).n), 0);
  // A mapping planted across gyms is never honoured, login or not.
  await db.run(`INSERT INTO access_member_mappings (id, org_id, client_id, provider_id, external_user_id, created_at, updated_at) VALUES ('bad','o1','c_far',?,'3001',?,?)`, [hik.id, ts0, ts0]);
  assert.equal((await hik.scan('3001')).outcome, 'unmatched');
  assert.equal(Number((await db.q1('SELECT COUNT(*) AS n FROM attendance')).n), 0);
});

test('the member sets up their login mid-visit: same visit, same history', async (t) => {
  const { db, connect, map, imported } = await start(t);
  const hik = await connect();
  await imported('c_new', 'Nisha Imported', { email: 'nisha@x.in' });
  await map({ clientId: 'c_new', providerId: hik.id, externalUserId: '2001' });
  await hik.scan('2001', 30);
  await db.run(`INSERT INTO member_invites (id, org_id, client_id, token_hash, channel, status, expires_at, created_by, created_at)
                VALUES ('inv1','o1','c_new',?,'link','AVAILABLE',?,'own_o1',?)`, [createHash('sha256').update('s').digest('hex'), new Date(Date.now() + 86400_000).toISOString(), ts0]);
  const [invite, client] = [await db.q1("SELECT * FROM member_invites WHERE id = 'inv1'"), await db.q1("SELECT * FROM clients WHERE id = 'c_new'")];
  const out = await claimMembership(db, { invite, client, email: 'nisha@x.in', password: 'correct horse 42', ip: null });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal((await db.q1("SELECT user_id FROM access_member_mappings WHERE client_id = 'c_new'")).user_id, out.userId);
  assert.equal((await hik.scan('2001')).outcome, 'exited', 'the visit they were in the middle of');
  const v = await visits(db, 'c_new');
  assert.equal(v.length, 1);
  assert.equal(v[0].user_id, out.userId);
});

test('linking an existing account keeps the mapping; an account already inside keeps one visit', async (t) => {
  const { db, connect, map, imported } = await start(t);
  const hik = await connect();
  await imported('c_new', 'Asha Copy', { email: 'solo@x.in' });
  await map({ clientId: 'c_new', providerId: hik.id, externalUserId: '2001' });
  await hik.scan('2001', 30);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, email_verified, created_at) VALUES ('solo','o1','solo@x.in','x','CLIENT','Asha Solo',1,1,?)`, [ts0]);
  await db.run('INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?,?,?,?)', ['c_solo', 'solo', 'o1', ts0]);
  await db.run(`INSERT INTO gym_presence_sessions (id, org_id, user_id, client_id, entered_at, status, created_at, updated_at) VALUES ('own1','o1','solo','c_solo',?,'OPEN',?,?)`, [ago(10), ts0, ts0]);
  const out = await linkExistingAccount(db, { userId: 'solo', orgId: 'o1', clientId: 'c_new', via: 'test', ip: null });
  assert.equal(out.ok, true, JSON.stringify(out));
  const m = await db.q1("SELECT user_id, client_id FROM access_member_mappings WHERE external_user_id = '2001'");
  assert.deepEqual([m.user_id, m.client_id], ['solo', out.clientId]);
  const open = await db.q("SELECT id FROM gym_presence_sessions WHERE user_id = 'solo' AND status = 'OPEN'");
  assert.deepEqual(open.map((s) => s.id), ['own1']);
  assert.equal((await hik.scan('2001')).outcome, 'exited');
});

/* ─────────────── two terminals, one number ─────────────── */

test('the same number on eSSL and Hikvision is two people, and each scan goes to the right one', async (t) => {
  const { db, connect, map, essl } = await start(t);
  const e = await essl();
  const hik = await connect();
  assert.equal((await map({ userId: 'asha', providerId: e.id, externalUserId: '1001' })).status, 201);
  assert.equal((await map({ userId: 'vik', providerId: hik.id, externalUserId: '1001' })).status, 201, 'different connection');
  await hik.scan('1001');
  assert.equal((await visits(db, 'c_vik')).length, 1);
  assert.equal((await visits(db, 'c_asha')).length, 0);
  await e.punch('1001');
  assert.equal((await visits(db, 'c_asha')).length, 1);
  assert.equal((await visits(db, 'c_vik')).length, 1);
  // Same connection: still one number, one person.
  const clash = await map({ userId: 'asha', providerId: hik.id, externalUserId: '1001' });
  assert.equal(clash.status, 409);
  assert.equal(clash.json.code, 'mapping_conflict');
  assert.match(clash.json.error, /Vikram Jain/);
});

test('conflicts that must stay: "any connection" mappings, and two eSSL connections', async (t) => {
  const { connect, map, essl, imported } = await start(t);
  const [e1, e2] = [await essl('ESSL0001'), await essl('ESSL0002')];
  const hik = await connect();
  assert.equal((await map({ userId: 'asha', providerId: e1.id, externalUserId: '5' })).status, 201);
  assert.equal((await map({ userId: 'vik', providerId: e2.id, externalUserId: '5' })).status, 409, 'eSSL rule unchanged');
  assert.equal((await map({ userId: 'asha', providerId: e2.id, externalUserId: '5' })).status, 201, 'same person on two readers, as before');
  assert.equal((await map({ userId: 'asha', providerId: null, externalUserId: '6' })).status, 201);
  assert.equal((await map({ userId: 'vik', providerId: hik.id, externalUserId: '6' })).status, 409, 'an any-connection number is taken everywhere');
  await imported('c_new', 'Nisha Imported');
  assert.equal((await map({ clientId: 'c_new', providerId: hik.id, externalUserId: '7' })).status, 201);
  const r = await map({ userId: 'vik', providerId: null, externalUserId: '7' });
  assert.equal(r.status, 409);
  assert.match(r.json.error, /Nisha Imported/);
});

test('eSSL is unchanged: visits as before, no daily register row, nobody without a login', async (t) => {
  const { db, map, essl, imported, connect } = await start(t);
  const e = await essl();
  await map({ userId: 'asha', providerId: e.id, externalUserId: '1001' });
  await e.punch('1001', 40);
  await e.punch('1001');
  const v = await visits(db, 'c_asha');
  assert.deepEqual(v.map((x) => x.status), ['CLOSED']);
  assert.equal((await register(db, 'c_asha')).length, 0, 'the register is written for Hikvision only');
  // Even a client-only row planted on eSSL is not applied there.
  await imported('c_new', 'Nisha Imported');
  await db.run(`INSERT INTO access_member_mappings (id, org_id, client_id, provider_id, external_user_id, created_at, updated_at) VALUES ('m9','o1','c_new',?,'77',?,?)`, [e.id, ts0, ts0]);
  await e.punch('77');
  assert.equal((await visits(db, 'c_new')).length, 0);
  assert.equal((await db.q1("SELECT processing_status FROM access_events WHERE external_user_id = '77'")).processing_status, 'UNMATCHED');
  await connect();
  await reprocessUnmatched(db, 'o1', { limit: 50 });
  assert.equal((await visits(db, 'c_new')).length, 0);
  const r = await ingestAccessEvent(db, { orgId: 'o1', providerId: e.id, externalUserId: '77', externalEventId: 'x1', eventType: 'ENTRY', occurredAt: new Date().toISOString(), source: 'webhook' });
  assert.equal(r.outcome, 'unmatched');
});

/* ─────────────── import ─────────────── */

const COLS = ['name', 'phone', 'startDate', 'endDate', 'employeeNo'];
const person = (i, employeeNo, name = `Member ${i}`) => ({ name, phone: `98765${String(10000 + i)}`, startDate: '01/12/2026', endDate: '30/11/2027', employeeNo });
async function runImport(w, rows, options = {}, expect = 200) {
  const b = await w.ok('POST', '/manager/onboarding/imports/manual', { rows });
  const v = await w.api('POST', `/manager/onboarding/imports/${b.batchId}/validate`, { mapping: Object.fromEntries(COLS.map((c) => [c, c])), options: { dateOrder: 'DMY', ...options } });
  assert.equal(v.status, expect, JSON.stringify(v.json));
  return { id: b.batchId, v: v.json, go: () => w.ok('POST', `/manager/onboarding/imports/${b.batchId}/import`, {}), get: () => w.ok('GET', `/manager/onboarding/imports/${b.batchId}`) };
}

test('Employee No. column: recognised, cleaned and checked', () => {
  assert.equal(suggestMapping(['Name', 'Mobile', 'Employee No.', 'Member ID']).employeeNo, 'Employee No.');
  assert.equal(suggestMapping(['Name', 'Mobile', 'Member ID']).employeeNo, undefined, "the gym's own ID is not assumed to be the terminal's");
  const ctx = { plans: [], trainers: [], today: '2026-12-17', dateOrder: 'DMY' };
  const no = (v) => normalizeRow({ name: 'Riya', phone: '9876543210', employeeNo: v }, ctx);
  assert.equal(no(' 1001 ').data.employeeNo, '1001');
  assert.equal(no('1001.0').data.employeeNo, '1001');
  assert.equal(no('00012').data.employeeNo, '00012', 'leading zeros are part of the number');
  assert.equal(no('').data.employeeNo, null);
  for (const bad of ['1.0E+10', '=1+1', '10 01', 'x'.repeat(65)]) {
    assert.ok(no(bad).issues.some((i) => i.level === 'error' && i.field === 'employeeNo'), bad);
  }
});

test('import with Employee Nos.: members arrive mapped, and their first scan is attendance', async (t) => {
  const w = await start(t);
  const hik = await w.connect();
  await w.map({ userId: 'asha', providerId: hik.id, externalUserId: '1001' });
  const f = await w.ok('GET', '/manager/onboarding/fields');
  assert.ok(f.fields.some((x) => x.key === 'employeeNo'));
  assert.deepEqual(f.hikvisionConnections, [{ id: hik.id, name: 'Hikvision' }]);

  const b = await runImport(w, [person(1, '3001', 'Kabir Das'), person(2, ''), person(3, '3001'), person(4, '1001'), person(5, '30 05')]);
  assert.equal(b.v.counts.withEmployeeNo, 1);
  let rows = (await b.get()).rows;
  assert.deepEqual(rows.map((r) => r.status), ['READY', 'READY', 'ERROR', 'ERROR', 'ERROR']);
  assert.match(rows[2].issues[0].message, /Same Employee No\. as row 2/);
  assert.match(rows[3].issues[0].message, /already belongs to Asha Rao/);
  await b.go();
  assert.equal((await w.db.q("SELECT id FROM access_member_mappings WHERE external_user_id = '3001'")).length, 1);

  // Fixed on screen: checked against the list and the terminal again.
  const cells = (o) => { const h = rowsHeaders; return h.map((k) => o[k] ?? ''); };
  const rowsHeaders = (await b.get()).batch.headers;
  let fix = await w.ok('PUT', `/manager/onboarding/imports/${b.id}/rows/4`, { cells: cells(person(3, '3001')) });
  assert.equal(fix.status, 'ERROR');
  fix = await w.ok('PUT', `/manager/onboarding/imports/${b.id}/rows/4`, { cells: cells(person(3, '3003')) });
  assert.equal(fix.status, 'READY');
  await b.go();
  rows = (await b.get()).rows;
  const kabir = rows[0].memberId;
  assert.equal((await hik.scan('3001')).outcome, 'entered');
  assert.equal((await hik.scan('3003')).outcome, 'entered');
  assert.deepEqual((await w.ok('GET', '/manager/checkins')).checkins.map((c) => c.name).sort(), ['Kabir Das', 'Member 3']);
  assert.equal((await visits(w.db, kabir))[0].user_id, null);
});

test('a number taken after the preview: the member is still added, unmapped, and the row says so', async (t) => {
  const w = await start(t);
  const hik = await w.connect();
  const b = await runImport(w, [person(1, '3001')]);
  await w.map({ userId: 'asha', providerId: hik.id, externalUserId: '3001' });
  const out = await b.go();
  assert.equal(out.imported, 1);
  const [row] = (await b.get()).rows;
  assert.equal(row.status, 'IMPORTED');
  assert.match(row.issues.at(-1).message, /was given to Asha Rao/);
  assert.equal((await w.db.q1("SELECT user_id FROM access_member_mappings WHERE external_user_id = '3001'")).user_id, 'asha');
});

test('members imported before the terminal: numbers kept, mapped in one step, never brought back after an unmap', async (t) => {
  const w = await start(t);
  const b = await runImport(w, [person(1, '3001', 'Kabir Das'), person(2, '3002', 'Isha Bose')]);
  await b.go();
  assert.equal((await w.db.q('SELECT id FROM access_member_mappings')).length, 0);
  assert.equal((await w.ok('GET', '/admin/access/mappings')).importedNumbersPending, 0, 'nothing to offer without a terminal');
  const hik = await w.connect();
  await w.map({ userId: 'asha', providerId: hik.id, externalUserId: '3002' });
  assert.equal((await w.ok('GET', '/admin/access/mappings')).importedNumbersPending, 2);
  const r = await w.ok('POST', `/admin/access/providers/${hik.id}/map-imported`);
  assert.equal(r.mapped, 1);
  assert.deepEqual(r.conflicts, [{ name: 'Isha Bose', employeeNo: '3002', heldBy: 'Asha Rao' }]);
  assert.equal((await hik.scan('3001')).outcome, 'entered');
  const m = (await w.ok('GET', '/admin/access/mappings')).mappings.find((x) => x.externalUserId === '3001');
  await w.ok('DELETE', `/admin/access/mappings/${m.id}`);
  assert.equal((await w.ok('POST', `/admin/access/providers/${hik.id}/map-imported`)).mapped, 0);
  assert.equal((await w.api('POST', `/admin/access/providers/${hik.id}/map-imported`, undefined, 'o2')).status, 404, 'another gym');
});

test('two Hikvision connections: the list says which; an empty column asks nothing', async (t) => {
  const w = await start(t);
  const [a, c] = [await w.connect(), await w.connect({ serial: 'DS-SECOND-01', name: 'Second floor' })];
  await runImport(w, [person(1, '')]);
  const asked = await runImport(w, [person(2, '3002')], {}, 422);
  assert.match(asked.v.error, /Choose which Hikvision connection/);
  await runImport(w, [person(3, '3003')], { accessProviderId: 'nope' }, 422);
  const b = await runImport(w, [person(4, '3004')], { accessProviderId: c.id });
  await b.go();
  assert.equal((await w.db.q1("SELECT provider_id FROM access_member_mappings WHERE external_user_id = '3004'")).provider_id, c.id);
  assert.equal((await a.scan('3004')).outcome, 'unmatched');
  assert.equal((await c.scan('3004', 0, { deviceSerial: 'DS-SECOND-01' })).outcome, 'entered');
});

test('a Hikvision connection is recognised without the Access routes loaded', async () => {
  // Own process: this file's imports would hide a missing registration.
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync(process.execPath, ['--no-warnings', '--input-type=module', '-e',
    "import { usesConnector } from './src/services/access/identity.js'; console.log(usesConnector({ provider_key: 'hikvision' }), usesConnector({ provider_key: 'essl' }), usesConnector(null))"],
  { cwd: new URL('..', import.meta.url), encoding: 'utf8' });
  assert.equal(out.trim(), 'true false false');
});

/* ─────────────── the demo gym ─────────────── */

test('a real connector can sign in to the demo gym', { skip: PG_URL ? 'SQLite only, by design' : false }, async () => {
  const { seedHikvisionDemo, DEMO } = await import('../scripts/lib/hikvisionDemo.js');
  const { storeSecret } = await import('../src/services/access/secrets.js');
  resetRateLimits();
  const db = await testDb();
  await seedHikvisionDemo(db);
  const secret = randomBytes(32).toString('hex');
  await storeSecret(db, { providerId: DEMO.providerId, orgId: DEMO.orgId, kind: 'hmac_secret', value: secret });
  const app = express();
  app.use('/api/access/connector', express.raw({ type: '*/*' }), connectorRoutes(db));
  const server = app.listen(0, '127.0.0.1');
  await new Promise((r) => { server.on('listening', r); });
  try {
    const cloud = new CloudClient({ baseUrl: `http://127.0.0.1:${server.address().port}`, providerId: DEMO.providerId, secret, allowInsecureHttp: true });
    assert.equal((await cloud.heartbeat({ version: '1.0.0', devices: [], queue: { pending: 0, failed: 0 } })).ok, true);
  } finally { server.close(); }
});

test('the demo gym: built by the real import and scan code, safe to rebuild, local only', { skip: PG_URL ? 'SQLite only, by design' : false }, async () => {
  const { seedHikvisionDemo, demoScan, DEMO } = await import('../scripts/lib/hikvisionDemo.js');
  const db = await testDb();
  await db.run("INSERT INTO organizations (id, name, slug, created_at) VALUES ('mine','My real gym','mine',?)", [ts0]);
  // Two different moments, one of them just after midnight in India.
  for (const now of [Date.parse('2026-12-22T08:30:00Z'), Date.parse('2026-12-22T18:40:00Z')]) {
    const r = await seedHikvisionDemo(db, { now });
    assert.equal(r.imported, 12);
    assert.equal((await db.q1('SELECT COUNT(*) AS n FROM access_member_mappings WHERE org_id = ?', [DEMO.orgId])).n, 14, '3 with a login, 10 imported, the trainer');
    assert.equal(r.outcomes.entered > 30, true, JSON.stringify(r.outcomes));
    assert.equal(r.outcomes.unmatched > 0 && r.outcomes.denied === 1 && !r.outcomes.rejected && !r.outcomes.error, true, JSON.stringify(r.outcomes));
    const open = await db.q1("SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE org_id = ? AND status = 'OPEN'", [DEMO.orgId]);
    assert.equal(open.n, 4, 'three members and the trainer are inside');
    const twice = await db.q('SELECT client_id, date, COUNT(*) AS n FROM attendance WHERE org_id = ? GROUP BY client_id, date HAVING COUNT(*) > 1', [DEMO.orgId]);
    assert.equal(twice.length, 0);
    const tomorrow = await db.q1('SELECT COUNT(*) AS n FROM attendance WHERE org_id = ? AND date > ?', [DEMO.orgId, r.today]);
    assert.equal(tomorrow.n, 0);
    assert.equal((await demoScan(db, '1021', { now: now + 60_000 })).outcome, 'unmatched');
    // The gym gets used before it is rebuilt: rows pointing at its people.
    await db.run("INSERT INTO messages (id, org_id, from_user, to_user, body, created_at) VALUES ('msg1', ?, 'usr_hikdemo_owner', 'usr_hikdemo_asha', 'Welcome', ?)", [DEMO.orgId, ts0]);
  }
  assert.equal((await db.q1("SELECT name FROM organizations WHERE id = 'mine'")).name, 'My real gym');
  await assert.rejects(seedHikvisionDemo({ driver: 'postgres' }), /local SQLite/);
});
