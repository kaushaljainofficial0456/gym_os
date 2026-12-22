// ============================================================
// ONE SET OF RULES FOR EVERY BRAND, and who may do what.
//
// The same day at the gym is played through a Hikvision terminal (signed
// batches from the connector) and an eSSL / ZKTeco one (ADMS punches), and
// must end in the same visits and the same daily register. Then the owner's
// and manager's screens, through the real routes. SQLite by default,
// PostgreSQL under RLS with TEST_DATABASE_URL.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import express from 'express';
import jwt from 'jsonwebtoken';
import { memDb, restrictedPgDb, PG_URL } from './helpers/followupsDb.js';
import { config } from '../src/config.js';
import { applyManagerPortalPg, applyManagerPortalSqlite } from '../scripts/lib/managerPortalSchema.js';
import { applyMemberOnboardingPg, applyMemberOnboardingSqlite } from '../scripts/lib/memberOnboardingSchema.js';
import accessRoutes from '../src/routes/access.js';
import admsRoutes from '../src/routes/adms.js';
import connectorRoutes from '../src/routes/accessConnector.js';
import { CloudClient } from '../../connector/src/cloud.js';
import { processConnectorBatch } from '../src/services/access/hikvision.js';
import { storedPermissions } from '../src/services/manager/permissions.js';
import { resetRateLimits } from '../src/rateLimit.js';
import { dayKey } from '../src/utils/time.js';
import { JWT_ALGORITHM } from '../src/auth.js';

const TZ = 'Asia/Kolkata';
const ts0 = '2026-01-01T00:00:00Z';
const HIK = 'DS-K1T320EFWX-TEST-0001';
const ESSL = 'BJ2C201460001';
const MIN = 60_000;
const DAY = 86_400_000;

async function start(t) {
  resetRateLimits();
  let db;
  if (PG_URL) {
    const made = await restrictedPgDb({ t });
    await applyManagerPortalPg((s) => made.admin.query(s));
    await applyMemberOnboardingPg((s) => made.admin.query(s));
    await made.grant();
    db = made.db;
  } else {
    db = await memDb();
    applyManagerPortalSqlite(db.raw);
    applyMemberOnboardingSqlite(db.raw);
  }
  for (const org of ['o1', 'o2']) {
    await db.run('INSERT INTO organizations (id, name, slug, timezone, created_at) VALUES (?,?,?,?,?)', [org, org, org, TZ, ts0]);
    await db.run('INSERT INTO gym_settings (org_id, crowd_capacity) VALUES (?,100)', [org]);
  }
  const user = (id, org, role, name, phone = null) => db.run(
    `INSERT INTO users (id, org_id, email, password_hash, role, name, phone, active, email_verified, created_at) VALUES (?,?,?,'x',?,?,?,1,1,?)`,
    [id, org, `${id}@x.in`, role, name, phone, ts0]);
  await user('own', 'o1', 'GYM_OWNER', 'Owner');
  await user('own2', 'o2', 'GYM_OWNER', 'Other owner');
  await user('mgr', 'o1', 'MANAGER', 'Manager');
  await user('trn', 'o1', 'TRAINER', 'Coach');
  for (const [u, name, phone] of [['asha', 'Asha Rao', '+91 98765 00001'], ['vik', 'Vikram Jain', '9876500002']]) {
    await user(u, 'o1', 'CLIENT', name, phone);
    await db.run('INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?,?,?,?)', [`c_${u}`, u, 'o1', ts0]);
  }
  const imported = (id, name, phone = null) => db.run(
    'INSERT INTO clients (id, user_id, org_id, display_name, phone, created_at) VALUES (?,NULL,?,?,?,?)', [id, 'o1', name, phone, ts0]);
  await imported('c_nisha', 'Nisha Imported', '9876500003');
  const grant = async (list, { status = 'ACTIVE' } = {}) => {
    await db.run("DELETE FROM gym_memberships WHERE user_id = 'mgr'");
    await db.run(`INSERT INTO gym_memberships (id, user_id, org_id, role, status, joined_at, created_at, updated_at, permissions_json)
                  VALUES ('gm1','mgr','o1','MANAGER',?,?,?,?,?)`, [status, ts0, ts0, ts0, list && storedPermissions(list)]);
  };
  await grant(null);

  const app = express();
  app.set('db', db);
  app.use('/api/access/connector', express.raw({ type: () => true, limit: '1mb' }));
  app.use('/iclock', express.text({ type: () => true }));
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/access/connector', connectorRoutes(db));
  app.use('/iclock', admsRoutes(db));
  app.use('/api/admin/access', accessRoutes(db));
  app.use((err, _q, res, _n) => res.status(err.status || 500).json({ error: String(err?.stack || err) }));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const roles = { own: ['GYM_OWNER', 'o1'], own2: ['GYM_OWNER', 'o2'], mgr: ['MANAGER', 'o1'], trn: ['TRAINER', 'o1'] };
  const call = async (who, method, path, body) => {
    const [role, org] = roles[who];
    const token = jwt.sign({ sub: who, role, org, name: who }, config.jwtSecret, { algorithm: JWT_ALGORITHM });
    const r = await fetch(`${origin}/api/admin/access${path}`, {
      method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };
  const ok = async (method, path, body, who = 'own') => {
    const r = await call(who, method, path, body);
    assert.ok(r.status < 300, `${method} ${path} -> ${r.status} ${JSON.stringify(r.json)}`);
    return r.json;
  };
  const punch = async (pin, at = Date.now(), sn = ESSL, status = 0) => {
    const local = new Date(at + 330 * MIN).toISOString().slice(0, 19).replace('T', ' ');
    return (await fetch(`${origin}/iclock/cdata?SN=${sn}&table=ATTLOG&Stamp=1`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: `${pin}\t${local}\t${status}\t1\t0\n` })).status;
  };
  const connect = async (key, serial, name = key, extra = {}) => {
    const c = await ok('POST', '/providers', { providerKey: key, displayName: name, config: {} });
    const d = await ok('POST', '/devices', { name: `${name} door`, deviceIdentifier: serial, deviceType: 'fingerprint', direction: 'both', providerId: c.provider.id, ...extra });
    return { id: c.provider.id, deviceId: d.device.id, secret: c.connector?.secretShownOnce, previous: d.previousMappings };
  };
  /** The same scan, on either brand, at any time in the past. */
  const brands = {
    hikvision: {
      connect: () => connect('hikvision', HIK),
      scan: async (conn, no, at) => {
        const provider = await db.q1('SELECT * FROM access_providers WHERE id = ?', [conn.id]);
        const iso = new Date(at).toISOString();
        await processConnectorBatch(db, {
          provider, config: {}, now: at + 1000,
          events: [{ clientEventId: `${no}-${at}`, deviceSerial: HIK, occurredAt: iso, receivedAt: iso, majorEventType: 5, subEventType: 38, serialNo: Math.floor(at / 1000) % 1e9, employeeNo: no, currentVerifyMode: 'fp' }],
        });
      },
    },
    essl: { connect: () => connect('essl', ESSL), scan: async (_c, no, at) => assert.equal(await punch(no, at), 200) },
  };
  return { db, call, ok, punch, connect, brands, grant, imported, origin };
}
const visits = (db, cid) => db.q('SELECT * FROM gym_presence_sessions WHERE client_id = ? ORDER BY entered_at', [cid]);
const register = async (db, cid) => (await db.q('SELECT date FROM attendance WHERE client_id = ? ORDER BY date', [cid])).map((a) => a.date);
/** Noon at the gym, `n` days ago. */
const noon = (n) => Date.parse(`${dayKey(new Date(Date.now() - n * DAY), TZ)}T06:30:00Z`);
const day = (ms) => dayKey(new Date(ms), TZ);

/* ─────────────── the same day, on every brand ─────────────── */

for (const brand of ['hikvision', 'essl']) {
  test(`${brand}: in, out, double touch and re-entry end in the same visits and one register row`, async (t) => {
    const { db, ok, brands } = await start(t);
    const conn = await brands[brand].connect();
    await ok('POST', '/mappings', { userId: 'asha', providerId: conn.id, externalUserId: '1001' });
    const base = noon(1);
    const scan = (m) => brands[brand].scan(conn, '1001', base + m * MIN);
    await scan(0);
    await scan(0.5);                      // the same finger again
    await scan(60);                       // out
    await scan(60.5);                     // and again: must not re-open the visit
    let v = await visits(db, 'c_asha');
    assert.deepEqual(v.map((x) => x.status), ['CLOSED']);
    assert.equal(Math.round(v[0].duration_sec / 60), 60);
    await scan(180);
    v = await visits(db, 'c_asha');
    assert.deepEqual(v.map((x) => x.status), ['CLOSED', 'OPEN']);
    assert.deepEqual(await register(db, 'c_asha'), [day(base)]);
  });

  test(`${brand}: a forgotten exit does not turn the next day's entry into an exit`, async (t) => {
    const { db, ok, brands } = await start(t);
    const conn = await brands[brand].connect();
    await ok('POST', '/mappings', { userId: 'asha', providerId: conn.id, externalUserId: '1001' });
    await brands[brand].scan(conn, '1001', noon(2));
    await brands[brand].scan(conn, '1001', noon(1));
    const v = await visits(db, 'c_asha');
    assert.equal(v.length, 2);
    assert.equal(v[0].status !== 'OPEN' && v[0].duration_sec == null, true, 'no invented 24-hour visit');
    assert.equal(v[1].status, 'OPEN');
    assert.deepEqual(await register(db, 'c_asha'), [day(noon(2)), day(noon(1))]);
  });

  test(`${brand}: an unmapped number gives nobody attendance until it is mapped, login or not`, async (t) => {
    const { db, ok, brands } = await start(t);
    const conn = await brands[brand].connect();
    const base = noon(1);
    await brands[brand].scan(conn, '2001', base);
    await brands[brand].scan(conn, '2001', base + 70 * MIN);
    assert.equal(Number((await db.q1('SELECT COUNT(*) AS n FROM attendance')).n), 0);
    assert.equal(Number((await db.q1('SELECT COUNT(*) AS n FROM gym_presence_sessions')).n), 0);
    const r = await ok('POST', '/mappings', { clientId: 'c_nisha', providerId: conn.id, externalUserId: '2001' });
    assert.equal(r.matchedEarlier, 2);
    const v = await visits(db, 'c_nisha');
    assert.deepEqual(v.map((x) => [x.status, Math.round(x.duration_sec / 60)]), [['CLOSED', 70]], 'in then out, nobody left inside');
    assert.deepEqual(await register(db, 'c_nisha'), [day(base)]);
  });

  test(`${brand}: removed and disconnected, then added again under the same name and serial`, async (t) => {
    const { db, ok, call, brands } = await start(t);
    const first = await brands[brand].connect();
    await ok('POST', '/mappings', { userId: 'asha', providerId: first.id, externalUserId: '1001' });
    await brands[brand].scan(first, '1001', noon(1));
    assert.equal((await ok('DELETE', `/devices/${first.deviceId}?disconnect=1`)).disconnected, true);
    for (const [m, p, b] of [['POST', `/providers/${first.id}/test`], ['PATCH', `/providers/${first.id}`, { displayName: 'x' }], ['POST', `/providers/${first.id}/rotate-secret`, {}]]) {
      assert.equal((await call('own', m, p, b)).status, 409, `${m} ${p} must not revive it`);
    }
    const again = await brands[brand].connect();
    assert.notEqual(again.id, first.id);
    assert.equal(again.deviceId, first.deviceId, 'same machine, same history');
    assert.deepEqual(again.previous, { providerId: first.id, count: 1 });
    assert.deepEqual(await ok('POST', `/providers/${again.id}/restore-mappings`, { fromProviderId: first.id }), { mapped: 1, skipped: 0 });
    await brands[brand].scan(again, '1001', noon(0) > Date.now() ? noon(1) + 600 * MIN : noon(0));
    assert.ok((await visits(db, 'c_asha')).length >= 1);
    assert.equal(Number((await db.q1("SELECT COUNT(*) AS n FROM access_events WHERE processing_status = 'UNMATCHED'")).n), 0);
  });
}

test('the same scan delivered again changes nothing; one cut off half way is finished', async (t) => {
  const { db, ok, brands, punch } = await start(t);
  const conn = await brands.essl.connect();
  await ok('POST', '/mappings', { userId: 'asha', providerId: conn.id, externalUserId: '1001' });
  const at = noon(1);
  await punch('1001', at);
  await punch('1001', at);
  assert.equal((await visits(db, 'c_asha')).length, 1);
  // The server died after storing the scan and before acting on it.
  await db.run("UPDATE access_events SET processing_status = 'PENDING', affected_occupancy = 0");
  await db.run('DELETE FROM attendance');
  await db.run('DELETE FROM gym_presence_sessions');
  await punch('1001', at);
  assert.equal((await visits(db, 'c_asha')).length, 1);
  assert.deepEqual(await register(db, 'c_asha'), [day(at)]);
  assert.equal((await db.q('SELECT id FROM access_events')).length, 1);
});

test('two brands in one gym: one member on both gets one register row and one visit; number 5 is two people', async (t) => {
  const { db, ok, brands } = await start(t);
  const hik = await brands.hikvision.connect();
  const essl = await brands.essl.connect();
  await ok('POST', '/mappings', { userId: 'asha', providerId: hik.id, externalUserId: '1001' });
  await ok('POST', '/mappings', { userId: 'asha', providerId: essl.id, externalUserId: '7' });
  await ok('POST', '/mappings', { userId: 'vik', providerId: hik.id, externalUserId: '7' });
  const base = noon(1);
  await brands.hikvision.scan(hik, '1001', base);
  await brands.essl.scan(essl, '7', base + 60 * MIN);
  assert.deepEqual((await visits(db, 'c_asha')).map((v) => v.status), ['CLOSED'], 'in at one door, out at the other');
  assert.deepEqual(await register(db, 'c_asha'), [day(base)]);
  assert.equal((await visits(db, 'c_vik')).length, 0);
});

test('a paused device is refused, and says so', async (t) => {
  const { db, ok, punch, brands } = await start(t);
  const conn = await brands.essl.connect();
  await ok('PATCH', `/devices/${conn.deviceId}`, { status: 'DISABLED' });
  assert.equal(await punch('1001'), 404);
  assert.equal((await db.q('SELECT id FROM access_events')).length, 0);
  const o = await ok('GET', '/overview');
  assert.equal(o.devices.list[0].health.state, 'paused');
  assert.match(o.devices.list[0].health.problem, /not accepted/);
});

/* ─────────────── settings and screens ─────────────── */

test('eSSL settings are saved, checked, and brand/model stay with the serial', async (t) => {
  const { ok, call, connect } = await start(t);
  const conn = await connect('essl', ESSL, 'Reception', { brand: 'essl', model: 'X990' });
  const saved = await ok('PATCH', `/providers/${conn.id}`, { config: { punch_mode: 'status', allowed_ips: '203.0.113.7' } });
  assert.equal(saved.provider.config.punch_mode, 'status');
  assert.equal(saved.provider.config.allowed_ips, '203.0.113.7');
  for (const bad of [{ allowed_ips: 'not-an-ip' }, { punch_mode: 'guess' }, { surprise: 1 }]) {
    assert.equal((await call('own', 'PATCH', `/providers/${conn.id}`, { config: bad })).status, 400, JSON.stringify(bad));
  }
  assert.equal((await ok('PATCH', `/providers/${conn.id}`, { config: { allowed_ips: null } })).provider.config.allowed_ips, undefined);
  const [d] = (await ok('GET', '/devices')).devices;
  assert.deepEqual([d.brand, d.model, d.health.state], ['essl', 'X990', 'waiting']);
  await ok('PATCH', `/devices/${conn.deviceId}`, { name: 'Front door' });
  const [e] = (await ok('GET', '/devices')).devices;
  assert.deepEqual([e.name, e.type, e.direction, e.model], ['Front door', 'fingerprint', 'both', 'X990'], 'only what was sent changed');
  const cat = await ok('GET', '/providers/catalogue');
  assert.equal(cat.brands.find((b) => b.key === 'matrix').adapter, null, 'not offered as working');
});

test('overview and member mapping: counts, search, change number, unmap', async (t) => {
  const { ok, call, punch, brands } = await start(t);
  const conn = await brands.essl.connect();
  await ok('POST', '/mappings', { userId: 'asha', providerId: conn.id, externalUserId: '1001' });
  const now = Date.now();
  await punch('1001', now - 1000);
  await punch('555', now - 1000);
  const o = await ok('GET', '/overview');
  assert.deepEqual([o.devices.total, o.devices.online], [1, 1]);
  assert.deepEqual(o.members, { mapped: 1, unmapped: 3 }, 'Vikram, Nisha and the coach');
  assert.equal(o.today.present, 1);
  assert.equal(o.today.inside, 1);
  assert.ok(o.warnings.some((w) => w.key === 'unmatched'));

  const find = async (q) => (await ok('GET', `/people?${q}`)).people.map((p) => p.name);
  assert.deepEqual(await find('q=98765 00001'), ['Asha Rao'], 'by phone');
  assert.deepEqual(await find('q=1001'), ['Asha Rao'], 'by Employee No.');
  assert.deepEqual(await find('q=nisha'), ['Nisha Imported']);
  assert.deepEqual(await find('status=mapped'), ['Asha Rao']);
  assert.deepEqual(await find('status=unmapped'), ['Coach', 'Nisha Imported', 'Vikram Jain']);

  await ok('POST', '/mappings', { userId: 'vik', providerId: conn.id, externalUserId: '1002' });
  const vik = (await ok('GET', '/people?q=vikram')).people[0];
  assert.equal((await call('own', 'PATCH', `/mappings/${vik.mappings[0].id}`, { externalUserId: '1001' })).status, 409);
  assert.equal((await call('own2', 'PATCH', `/mappings/${vik.mappings[0].id}`, { externalUserId: '9' })).status, 404, 'another gym');
  assert.equal((await ok('PATCH', `/mappings/${vik.mappings[0].id}`, { externalUserId: '555' })).matchedEarlier, 1, 'the scan that was waiting');
  await ok('DELETE', `/mappings/${vik.mappings[0].id}`);
  assert.deepEqual((await ok('GET', '/overview')).members, { mapped: 1, unmapped: 3 });
});

test('mapping a list: previewed first, nothing uncertain is mapped', async (t) => {
  const { db, ok, call, imported, brands } = await start(t);
  const conn = await brands.essl.connect();
  await imported('c_twin1', 'Same Name');
  await imported('c_twin2', 'Same Name');
  await ok('POST', '/mappings', { userId: 'vik', providerId: conn.id, externalUserId: '1002' });
  const rows = [
    { employeeNo: '1001', phone: '09876500001' }, { employeeNo: 1003, name: ' nisha  imported ' },
    { employeeNo: '1004', name: 'Same Name' }, { employeeNo: '1005', name: 'Nobody Here' },
    { employeeNo: '1006', name: 'Vikram Jain' }, { employeeNo: 'bad no!', name: 'Asha Rao' }, { employeeNo: '1001', name: 'Coach' },
  ];
  const want = ['ready', 'ready', 'ambiguous', 'not_found', 'conflict', 'invalid', 'conflict'];
  const dry = await ok('POST', `/providers/${conn.id}/map-list`, { rows });
  assert.deepEqual(dry.results.map((r) => r.status), want);
  assert.equal(Number((await db.q1('SELECT COUNT(*) AS n FROM access_member_mappings')).n), 1, 'a preview writes nothing');
  const done = await ok('POST', `/providers/${conn.id}/map-list`, { rows, dryRun: false });
  assert.deepEqual(done.summary, { ready: 0, mapped: 2, already: 0, problems: 5 });
  assert.equal((await ok('POST', `/providers/${conn.id}/map-list`, { rows, dryRun: false })).summary.already, 2, 'safe to repeat');
  assert.equal((await call('own2', 'POST', `/providers/${conn.id}/map-list`, { rows })).status, 404);
});

test('attendance: search, dates in gym days, and pages that lose nothing within one second', async (t) => {
  const { ok, brands, punch } = await start(t);
  const conn = await brands.essl.connect();
  await ok('POST', '/mappings', { userId: 'asha', providerId: conn.id, externalUserId: '1001' });
  const late = noon(2) + 11 * 60 * MIN;                 // 23:00 IST
  await punch('1001', late);
  for (const pin of ['a', 'b', 'c', 'd', 'e']) await punch(pin, noon(1));
  const ev = async (q) => (await ok('GET', `/events?${q}`)).events;
  assert.deepEqual((await ev('q=asha')).map((e) => e.member), ['Asha Rao']);
  assert.equal((await ev('q=%25')).length, 0, 'a % is a character, not a wildcard');
  assert.equal((await ev(`from=${day(late)}&to=${day(late)}`)).length, 1, '11pm belongs to that day');
  assert.equal((await ev('status=UNMATCHED')).length, 5);
  assert.equal((await ev(`providerId=${conn.id}`)).length, 6);
  const seen = [];
  let before = '';
  for (let i = 0; i < 9; i += 1) {
    const p = await ok('GET', `/events?limit=2${before && `&before=${encodeURIComponent(before)}`}`);
    seen.push(...p.events.map((e) => e.id));
    if (!p.nextBefore) break;
    before = p.nextBefore;
  }
  assert.equal(new Set(seen).size, 6);
});

/* ─────────────── who may do what ─────────────── */

test('manager: sees, maps, edits details and tests by default; connecting needs the owner to allow it', async (t) => {
  const { db, call, grant, brands } = await start(t);
  const conn = await brands.hikvision.connect();
  const st = async (m, p, b) => (await call('mgr', m, p, b)).status;
  const secrets = async () => JSON.stringify(await db.q('SELECT * FROM access_provider_secrets ORDER BY id'));
  const before = await secrets();
  const connecting = async (want) => {
    const out = [];
    out.push(await st('PATCH', `/devices/${conn.deviceId}`, { status: 'DISABLED' }), await st('PATCH', `/devices/${conn.deviceId}`, { status: 'ACTIVE' }));
    out.push(await st('PATCH', `/providers/${conn.id}`, { config: { direction_mode: 'toggle' } }));
    out.push(await st('POST', `/providers/${conn.id}/rotate-secret`, {}));
    out.push(await st('POST', '/providers', { providerKey: 'essl', displayName: 'By manager' }));
    out.push(await st('DELETE', `/devices/${conn.deviceId}`));
    out.push(await st('DELETE', `/providers/${conn.id}`));
    assert.deepEqual(out, want);
  };
  for (const url of ['/overview', '/devices', '/people', '/events', '/providers', `/providers/${conn.id}/connector`, '/health', '/alerts', '/settings']) assert.equal(await st('GET', url), 200, url);
  assert.deepEqual((await call('mgr', 'GET', '/me')).json.can, { view: true, manage: true, connect: false });
  assert.equal(await st('POST', '/mappings', { userId: 'asha', providerId: conn.id, externalUserId: '1001' }), 201);
  assert.equal(await st('DELETE', `/mappings/${(await db.q1('SELECT id FROM access_member_mappings')).id}`), 200);
  assert.equal(await st('PATCH', `/devices/${conn.deviceId}`, { name: 'Side door' }), 200);
  assert.equal(await st('POST', `/providers/${conn.id}/test`), 200);
  assert.equal(await st('PUT', '/settings', { access_grace_days: 5 }), 403);
  assert.equal(await st('POST', '/devices', { name: 'x', deviceIdentifier: 'NEW1', providerId: conn.id }), 403);
  await connecting([403, 200, 403, 403, 403, 403, 403]);   // 200: it is already active, nothing changes
  assert.equal(await secrets(), before);

  await grant(['access.view']);
  assert.equal(await st('GET', '/overview'), 200);
  assert.equal(await st('POST', '/mappings', { userId: 'asha', providerId: conn.id, externalUserId: '1001' }), 403);
  assert.equal(await st('POST', `/providers/${conn.id}/test`), 403);
  await grant(['members.view']);
  assert.equal(await st('GET', '/overview'), 403);
  await grant(['access.connect']);
  await connecting([200, 200, 200, 200, 201, 200, 200]);
  await grant(['access.view', 'access.manage', 'access.connect'], { status: 'REVOKED' }).catch(() => db.run("DELETE FROM gym_memberships WHERE user_id = 'mgr'"));
  assert.equal(await st('GET', '/overview'), 403, 'no longer a manager here');
  assert.equal((await call('trn', 'GET', '/overview')).status, 403);
});

test('one gym never reaches another gym\'s devices, people or scans', async (t) => {
  const { call, brands } = await start(t);
  const conn = await brands.essl.connect();
  const st = async (m, p, b) => (await call('own2', m, p, b)).status;
  assert.equal(await st('DELETE', `/devices/${conn.deviceId}?disconnect=1`), 404);
  assert.equal(await st('GET', `/devices/${conn.deviceId}/impact`), 404);
  assert.equal(await st('POST', `/providers/${conn.id}/restore-mappings`, { fromProviderId: conn.id }), 404);
  assert.equal(await st('POST', '/mappings', { userId: 'asha', providerId: conn.id, externalUserId: '1' }), 400);
  const o = (await call('own2', 'GET', '/overview')).json;
  assert.deepEqual([o.devices.total, o.members], [0, { mapped: 0, unmapped: 0 }]);
  assert.equal((await call('own2', 'GET', '/people')).json.total, 0);
});

test('the connector secret works for its own connection only, and dies with it', async (t) => {
  const { ok, brands, origin } = await start(t);
  const conn = await brands.hikvision.connect();
  const pc = new CloudClient({ baseUrl: origin, providerId: conn.id, secret: conn.secret, allowInsecureHttp: true });
  const beat = { version: '1.0.1', hostname: 'PC', devices: [], queue: { pending: 0, failed: 0 } };
  await pc.heartbeat(beat);
  await assert.rejects(new CloudClient({ baseUrl: origin, providerId: conn.id, secret: randomBytes(32).toString('hex'), allowInsecureHttp: true }).heartbeat(beat));
  await ok('DELETE', `/devices/${conn.deviceId}?disconnect=1`);
  await assert.rejects(pc.heartbeat(beat));
});
