// ============================================================
// eSSL / ZKTeco PUNCHES ON POSTGRESQL.
//
// admsTerminal.test.js runs on SQLite only, and SQLite accepted a query in
// ingestAccessEvent() that PostgreSQL refuses ("could not determine data
// type of parameter $4"). Every punch carries an event id, so on PostgreSQL
// every punch failed with a 500 while the suite stayed green. These drive
// the real /iclock route on a real server, as a restricted role under RLS.
//
// Needs TEST_DATABASE_URL (CI sets it); skipped without it.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { PG_URL, restrictedPgDb } from './helpers/followupsDb.js';

const skip = PG_URL ? false : 'TEST_DATABASE_URL not set';
const ts = '2026-01-01T00:00:00Z';
const SN = 'BJ2C201460001';
/** The terminal's own wall clock (IST), `min` minutes ago. */
const wall = (min) => new Date(Date.now() - min * 60_000 + 330 * 60_000).toISOString().slice(0, 19).replace('T', ' ');

async function start(t) {
  const express = (await import('express')).default;
  const { default: admsRoutes } = await import('../src/routes/adms.js');
  const { resetRateLimits } = await import('../src/rateLimit.js');
  resetRateLimits();
  const { db, admin, whoami } = await restrictedPgDb({ t });
  // Added by init-db.js on every real database.
  await admin.query('ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS lifecycle_status TEXT');
  const me = await whoami();
  assert.equal(me.super || me.bypass, false, 'runs as a role that RLS applies to');
  await db.run(`INSERT INTO organizations (id, name, slug, timezone, created_at) VALUES ('o1','o1','o1','Asia/Kolkata',?)`, [ts]);
  await db.run(`INSERT INTO gym_settings (org_id, crowd_capacity) VALUES ('o1',100)`);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES ('u1','o1','u1@x.in','x','CLIENT','Member',1,?)`, [ts]);
  await db.run(`INSERT INTO clients (id, user_id, org_id, created_at) VALUES ('c1','u1','o1',?)`, [ts]);
  for (const [id, key] of [['p1', 'essl'], ['p2', 'hikvision']]) {
    await db.run(`INSERT INTO access_providers (id, org_id, provider_key, display_name, status, auth_type, config_json, created_at, updated_at)
                  VALUES (?,'o1',?,?,'ACTIVE','none','{}',?,?)`, [id, key, key, ts, ts]);
  }
  await db.run(`INSERT INTO access_devices (id, org_id, provider_id, device_name, device_identifier, device_type, direction, status, created_at, updated_at)
                VALUES ('d1','o1','p1','Reception',?,'fingerprint','both','ACTIVE',?,?)`, [SN, ts, ts]);
  await db.run(`INSERT INTO access_member_mappings (id, org_id, provider_id, external_user_id, user_id, client_id, created_at, updated_at)
                VALUES ('m1','o1','p1','101','u1','c1',?,?)`, [ts, ts]);
  // Known only to the Hikvision connection: must mean nothing to eSSL.
  await db.run(`INSERT INTO access_member_mappings (id, org_id, provider_id, external_user_id, user_id, client_id, created_at, updated_at)
                VALUES ('m2','o1','p2','202','u1','c1',?,?)`, [ts, ts]);
  const app = express();
  app.use('/iclock', express.text({ type: () => true, limit: '1mb' }));
  app.use('/iclock', admsRoutes(db));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const punch = async (pin, at) => {
    const r = await fetch(`http://127.0.0.1:${server.address().port}/iclock/cdata?SN=${SN}&table=ATTLOG&Stamp=1`,
      { method: 'POST', headers: { 'content-type': 'text/plain' }, body: `${pin}\t${at}\t0\t1\t0\t0\n` });
    return { status: r.status, text: await r.text() };
  };
  return { db, punch };
}

test('eSSL on PostgreSQL: a punch in, a punch out, and a resend that changes nothing', { skip }, async (t) => {
  const { db, punch } = await start(t);
  const [inAt, outAt] = [wall(40), wall(10)];
  const first = await punch('101', inAt);
  assert.equal(first.status, 200, first.text);
  assert.match(first.text, /^OK/);
  let s = await db.q('SELECT * FROM gym_presence_sessions');
  assert.equal(s.length, 1);
  assert.equal(s[0].user_id, 'u1');
  assert.equal(s[0].status, 'OPEN');
  assert.equal((await db.q("SELECT id FROM attendance WHERE client_id = 'c1'")).length, 1, 'on the Attendance page');

  assert.equal((await punch('101', outAt)).status, 200);
  assert.equal((await punch('101', inAt)).status, 200, 'the firmware resends batches');
  assert.equal((await punch('101', outAt)).status, 200);
  s = await db.q('SELECT * FROM gym_presence_sessions');
  assert.equal(s.length, 1, 'one visit, however often it is sent');
  assert.notEqual(s[0].status, 'OPEN');
  const e = await db.q('SELECT event_type, processing_status FROM access_events ORDER BY occurred_at');
  assert.deepEqual(e.map((x) => [x.event_type, x.processing_status]), [['ENTRY', 'PROCESSED'], ['EXIT', 'PROCESSED']]);
});

test('eSSL on PostgreSQL: a PIN mapped only on the Hikvision connection stays unmatched', { skip }, async (t) => {
  const { db, punch } = await start(t);
  assert.equal((await punch('202', wall(5))).status, 200);
  const e = await db.q('SELECT provider_id, user_id, processing_status FROM access_events');
  assert.deepEqual(e.map((x) => [x.provider_id, x.user_id, x.processing_status]), [['p1', null, 'UNMATCHED']]);
  assert.equal((await db.q('SELECT id FROM gym_presence_sessions')).length, 0);
});
