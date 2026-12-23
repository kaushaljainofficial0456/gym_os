// ============================================================
// Tenant isolation for backend/src/routes/admin.js's client_id-in-body
// write routes (subscriptions, payments, attendance).
//
// Unlike every other client-scoped write route in this codebase (which
// resolves the client from a URL :id param through resolveClient), these
// three take client_id from the JSON body. Before this fix, that value
// was used directly in INSERTs with no check that it belonged to the
// authenticated org -- an owner in one org could attach a subscription/
// payment/attendance row to a client id from a DIFFERENT org. See
// requireOrgClient in admin.js.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import express from 'express';
import { config } from '../src/config.js';
import { applyManagerPortalSqlite } from '../scripts/lib/managerPortalSchema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');

async function memDb() {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(schema);
  // lifecycle_status is an ADDITIVE column applied via init-db.js's guarded
  // migration at runtime, not part of the base schema.sql -- every other
  // test file that exercises subscription creation already applies it the
  // same way (see e.g. hardeningPass2.test.js, refunds.test.js). Needed
  // here since admin.js's POST /subscriptions now sets it on insert.
  db.exec(`ALTER TABLE subscriptions ADD COLUMN lifecycle_status TEXT CHECK (lifecycle_status IN ('PENDING_PAYMENT','ACTIVE','PAUSED','SUSPENDED','EXPIRED','CANCELLED','REFUND_PENDING','REFUNDED','TRANSFERRED'))`);
  applyManagerPortalSqlite(db); // the desk-payment columns, for the same reason
  const mk = () => ({
    driver: 'sqlite',
    async q(sql, params = []) { const stmt = db.prepare(sql); return params.length ? stmt.all(...params) : stmt.all(); },
    async q1(sql, params = []) { const rows = await mk().q(sql, params); return rows[0] || null; },
    async run(sql, params = []) { const stmt = db.prepare(sql); const res = params.length ? stmt.run(...params) : stmt.run(); return { changes: Number(res.changes) }; },
    exec(sql) { db.exec(sql); },
    // admin.js's subscription-creation route wraps its writes in db.tx() --
    // same BEGIN/COMMIT/ROLLBACK shape as every other memDb() in this test
    // suite that exercises a tx()-using route (see nutrition-api.test.js).
    async tx(fn) {
      db.exec('BEGIN');
      try { const out = await fn(mk()); db.exec('COMMIT'); return out; }
      catch (e) { try { db.exec('ROLLBACK'); } catch {} throw e; }
    },
    raw: db
  });
  return mk();
}

// Two orgs, one owner each, one client each -- the minimum shape needed to
// prove org A's owner cannot attach records to org B's client.
async function seedTwoOrgs(db) {
  for (const [oid, slug] of [['o1', 'gym-a'], ['o2', 'gym-b']]) {
    await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?, ?, ?, ?)', [oid, 'Org ' + oid, slug, '2026-01-01T00:00:00Z']);
  }
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?, ?, ?, ?, 'GYM_OWNER', ?, 1, ?)`,
    ['owner1', 'o1', 'owner1@a.in', 'x', 'Owner A', '2026-01-01T00:00:00Z']);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?, ?, ?, ?, 'CLIENT', ?, 1, ?)`,
    ['u1', 'o1', 'c1@a.in', 'x', 'Client A', '2026-01-01T00:00:00Z']);
  await db.run('INSERT INTO clients (id, user_id, org_id, goal, created_at) VALUES (?, ?, ?, ?, ?)', ['c1', 'u1', 'o1', 'FAT_LOSS', '2026-01-01T00:00:00Z']);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?, ?, ?, ?, 'CLIENT', ?, 1, ?)`,
    ['u2', 'o2', 'c2@b.in', 'x', 'Client B', '2026-01-01T00:00:00Z']);
  await db.run('INSERT INTO clients (id, user_id, org_id, goal, created_at) VALUES (?, ?, ?, ?, ?)', ['c2', 'u2', 'o2', 'FAT_LOSS', '2026-01-01T00:00:00Z']);
  await db.run('INSERT INTO packages (id, org_id, name, amount, currency, period_days) VALUES (?, ?, ?, ?, ?, ?)',
    ['pkg1', 'o1', 'Monthly', 2000, 'INR', 30]);
}

async function startAdminApi() {
  const db = await memDb();
  await seedTwoOrgs(db);
  const adminRoutes = (await import('../src/routes/admin.js')).default;
  const app = express();
  app.use(express.json());
  app.use('/api/business', adminRoutes(db));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}`;
  const token = jwt.sign({ sub: 'owner1', role: 'GYM_OWNER', org: 'o1', name: 'Owner A' }, config.jwtSecret, { expiresIn: '1h' });
  const call = async (method, p, body) => {
    const res = await fetch(`${base}${p}`, {
      method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body ? JSON.stringify(body) : undefined,
    });
    let json = null;
    try { json = await res.json(); } catch {}
    return { status: res.status, json };
  };
  const close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return { db, call, close };
}

test('POST /business/subscriptions rejects a client_id from another org', async (t) => {
  const { db, call, close } = await startAdminApi();
  t.after(() => close());
  const r = await call('POST', '/api/business/subscriptions', { client_id: 'c2', package_id: 'pkg1' });
  assert.equal(r.status, 404, 'cross-org client_id must be rejected, not silently accepted');
  const rows = await db.q('SELECT * FROM subscriptions WHERE client_id = ?', ['c2']);
  assert.equal(rows.length, 0, 'no subscription must be attached to another org\'s client');
});

test('POST /business/subscriptions succeeds for a same-org client_id (regression check)', async (t) => {
  const { db, call, close } = await startAdminApi();
  t.after(() => close());
  const r = await call('POST', '/api/business/subscriptions', { client_id: 'c1', package_id: 'pkg1' });
  assert.equal(r.status, 201, 'legitimate same-org subscription must still work');
  const rows = await db.q('SELECT * FROM subscriptions WHERE client_id = ?', ['c1']);
  assert.equal(rows.length, 1);
});

/* ------------------------------------------------------------------ */
/*  Regression tests for the audit-session fixes below:                 */
/*   1. POST /subscriptions now sets lifecycle_status = 'ACTIVE' on     */
/*      insert (was NULL until init-db.js's next server-restart         */
/*      backfill -- see that route's own comment).                     */
/*   2. POST /subscriptions now retires any OTHER active subscription   */
/*      for the same client first, so GET /members' own                */
/*      `LEFT JOIN subscriptions ON status = 'active'` can never match  */
/*      two rows for one client (which showed the client TWICE).       */
/*   3. The membership-action and -history routes' subscription lookup  */
/*      now prefers an active/non-terminal row over a cancelled one     */
/*      with a later (or tied) end_date.                               */
/* ------------------------------------------------------------------ */

test('POST /business/subscriptions sets lifecycle_status=ACTIVE on insert (not NULL)', async (t) => {
  const { db, call, close } = await startAdminApi();
  t.after(() => close());
  const r = await call('POST', '/api/business/subscriptions', { client_id: 'c1', package_id: 'pkg1' });
  assert.equal(r.status, 201);
  const sub = await db.q1('SELECT * FROM subscriptions WHERE id = ?', [r.json.id]);
  assert.equal(sub.lifecycle_status, 'ACTIVE', 'must be ACTIVE immediately, not left NULL until a server restart backfills it');
});

test('POST /business/subscriptions retires a client\'s prior active subscription instead of stacking it', async (t) => {
  const { db, call, close } = await startAdminApi();
  t.after(() => close());
  const first = await call('POST', '/api/business/subscriptions', { client_id: 'c1', package_id: 'pkg1' });
  const second = await call('POST', '/api/business/subscriptions', { client_id: 'c1', package_id: 'pkg1' });
  assert.equal(first.status, 201);
  assert.equal(second.status, 201);

  const active = await db.q(`SELECT * FROM subscriptions WHERE client_id = 'c1' AND status = 'active'`);
  assert.equal(active.length, 1, 'only the newest subscription may still be active -- otherwise GET /members\' LEFT JOIN ... status=active matches both and the client appears twice');
  assert.equal(active[0].id, second.json.id);

  const firstRow = await db.q1('SELECT * FROM subscriptions WHERE id = ?', [first.json.id]);
  assert.equal(firstRow.status, 'cancelled');
  assert.equal(firstRow.lifecycle_status, 'CANCELLED');

  const members = await call('GET', '/api/business/members');
  const rows = members.json.members.filter((m) => m.id === 'c1');
  assert.equal(rows.length, 1, 'client must appear exactly once in the members list');
  assert.equal(rows[0].subscription_id, second.json.id, 'must show the newest (active) subscription, not the retired one');
});

test('membership suspend/resume act on the active subscription, not a cancelled one with a later end_date', async (t) => {
  const { db, call, close } = await startAdminApi();
  t.after(() => close());
  // A cancelled subscription with an end_date far in the future, created
  // BEFORE the active one -- reproduces the exact scenario found live:
  // a plain `ORDER BY end_date DESC LIMIT 1` picks this row over the
  // genuinely active one below.
  await db.run(
    `INSERT INTO subscriptions (id, org_id, client_id, package_id, plan_name, amount, currency, start_date, end_date, status, payment_status, lifecycle_status)
     VALUES ('sub_old','o1','c1','pkg1','Old Plan',2000,'INR','2026-01-01','2099-01-01','cancelled','paid','CANCELLED')`);
  const created = await call('POST', '/api/business/subscriptions', { client_id: 'c1', package_id: 'pkg1' });
  assert.equal(created.status, 201);

  const suspend = await call('POST', `/api/business/members/c1/membership/suspend`, {});
  assert.equal(suspend.status, 200, JSON.stringify(suspend.json));
  assert.equal(suspend.json.subscription.id, created.json.id, 'must act on the ACTIVE subscription, not the old cancelled one');
  assert.equal(suspend.json.subscription.lifecycle_status, 'SUSPENDED');

  const resume = await call('POST', `/api/business/members/c1/membership/resume`, {});
  assert.equal(resume.status, 200);
  assert.equal(resume.json.subscription.lifecycle_status, 'ACTIVE');

  const history = await call('GET', `/api/business/members/c1/membership/history`);
  assert.equal(history.status, 200);
  assert.ok(history.json.history.every((h) => h.subscription_id === created.json.id), 'history must belong to the active subscription, not the stale one');
});

test('POST /business/payments rejects a client_id from another org', async (t) => {
  const { db, call, close } = await startAdminApi();
  t.after(() => close());
  const r = await call('POST', '/api/business/payments', { client_id: 'c2', amount: 500 });
  assert.equal(r.status, 404);
  const rows = await db.q('SELECT * FROM payments WHERE client_id = ?', ['c2']);
  assert.equal(rows.length, 0, 'no payment must be attached to another org\'s client');
});

test('POST /business/payments succeeds for a same-org client_id (regression check)', async (t) => {
  const { call, close } = await startAdminApi();
  t.after(() => close());
  const r = await call('POST', '/api/business/payments', { client_id: 'c1', amount: 500 });
  assert.equal(r.status, 201);
});

test('POST /business/attendance rejects a client_id from another org', async (t) => {
  const { db, call, close } = await startAdminApi();
  t.after(() => close());
  const r = await call('POST', '/api/business/attendance', { client_id: 'c2', present: true });
  assert.equal(r.status, 404);
  const rows = await db.q('SELECT * FROM attendance WHERE client_id = ?', ['c2']);
  assert.equal(rows.length, 0, 'no attendance row must be attached to another org\'s client');
});

test('POST /business/attendance succeeds for a same-org client_id (regression check)', async (t) => {
  const { call, close } = await startAdminApi();
  t.after(() => close());
  const r = await call('POST', '/api/business/attendance', { client_id: 'c1', present: true });
  assert.equal(r.status, 201);
});

/* ------------------------------------------------------------------ */
/*  GET /admin/errors -- read side of the observability wiring in       */
/*  src/index.js's global error handler (that handler itself isn't      */
/*  unit-testable here: buildApp() always opens the real getDb(), not   */
/*  an injectable one, so this proves the READ path -- org-scoping,     */
/*  shape, ordering -- using events rows shaped exactly as the error    */
/*  handler writes them).                                               */
/* ------------------------------------------------------------------ */

test('GET /admin/errors returns only this org\'s server_error + client_error events, newest first, with parsed data', async (t) => {
  const { db, call, close } = await startAdminApi();
  t.after(() => close());
  await db.run(`INSERT INTO events (id, org_id, user_id, type, data_json, created_at) VALUES (?,?,?,?,?,?)`,
    ['evt_old', 'o1', 'u1', 'server_error', JSON.stringify({ path: '/api/me/old', method: 'GET', status: 500, message: 'first failure' }), '2026-01-01T00:00:00Z']);
  await db.run(`INSERT INTO events (id, org_id, user_id, type, data_json, created_at) VALUES (?,?,?,?,?,?)`,
    ['evt_new', 'o1', 'u1', 'server_error', JSON.stringify({ path: '/api/me/new', method: 'POST', status: 500, message: 'second, later failure' }), '2026-01-02T00:00:00Z']);
  // A frontend crash report -- must show up here too, tagged as client-sourced.
  await db.run(`INSERT INTO events (id, org_id, user_id, type, data_json, created_at) VALUES (?,?,?,?,?,?)`,
    ['evt_client', 'o1', 'u1', 'client_error', JSON.stringify({ message: 'Cannot read properties of undefined', path: '/app/client/nutrition' }), '2026-01-03T00:00:00Z']);
  // A different org's error -- must never leak into org 1's list.
  await db.run(`INSERT INTO events (id, org_id, user_id, type, data_json, created_at) VALUES (?,?,?,?,?,?)`,
    ['evt_other_org', 'o2', 'u2', 'server_error', JSON.stringify({ path: '/api/me/secret', method: 'GET', status: 500, message: 'another gym\'s failure' }), '2026-01-02T00:00:00Z']);
  // A non-error event -- must never show up here either.
  await db.run(`INSERT INTO events (id, org_id, user_id, type, data_json, created_at) VALUES (?,?,?,?,?,?)`,
    ['evt_unrelated', 'o1', 'u1', 'meal_logged', JSON.stringify({ client_id: 'c1' }), '2026-01-02T00:00:00Z']);

  const r = await call('GET', '/api/business/errors');
  assert.equal(r.status, 200);
  assert.equal(r.json.count, 3, 'this org\'s 2 server_error + 1 client_error, never the other org\'s or the unrelated event type');
  assert.deepEqual(r.json.errors.map((e) => e.id), ['evt_client', 'evt_new', 'evt_old'], 'newest first');
  assert.equal(r.json.errors[0].source, 'client');
  assert.equal(r.json.errors[0].message, 'Cannot read properties of undefined');
  assert.equal(r.json.errors[1].source, 'server');
  assert.equal(r.json.errors[1].message, 'second, later failure');
  assert.equal(r.json.errors[1].path, '/api/me/new');
  assert.equal(r.json.errors[1].status, 500);
});

test('GET /admin/errors requires GYM_OWNER/SUPER_ADMIN -- a CLIENT role is rejected outright', async (t) => {
  const db = await memDb();
  await seedTwoOrgs(db);
  const adminRoutes = (await import('../src/routes/admin.js')).default;
  const app = express();
  app.use(express.json());
  app.use('/api/business', adminRoutes(db));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const port = server.address().port;
  const clientToken = jwt.sign({ sub: 'u1', role: 'CLIENT', org: 'o1', name: 'Client A' }, config.jwtSecret, { expiresIn: '1h' });
  const res = await fetch(`http://127.0.0.1:${port}/api/business/errors`, { headers: { Authorization: `Bearer ${clientToken}` } });
  assert.equal(res.status, 403, 'requireRole must reject a CLIENT before the route ever runs');
});

test('GET /business/members shows a member whose only subscription is overdue, not "no plan"', async (t) => {
  const { db, call, close } = await startAdminApi();
  t.after(() => close());
  await db.run(
    `INSERT INTO subscriptions (id, org_id, client_id, package_id, plan_name, amount, currency, start_date, end_date, status, payment_status, lifecycle_status)
     VALUES ('sub_due','o1','c1','pkg1','Quarterly',4999,'INR','2026-01-05','2026-04-05','overdue','overdue','ACTIVE')`);
  const members = await call('GET', '/api/business/members');
  const row = members.json.members.find((m) => m.id === 'c1');
  assert.equal(row.subscription_id, 'sub_due', 'the member who owes money is exactly who the owner needs to see');
  assert.equal(row.plan_name, 'Quarterly');
  assert.equal(row.payment_status, 'overdue');
});

test('member check-ins list every member for the day, and a past day is marked on that day', async (t) => {
  const { db, call, close } = await startAdminApi();
  t.after(() => close());
  const list = await call('GET', '/api/business/attendance?date=2026-03-02');
  assert.equal(list.status, 200);
  const row = list.json.attendance.find((a) => a.client_id === 'c1');
  assert.ok(row, 'a member with no mark yet is still listed, so they can be marked');
  assert.equal(row.marked, false);
  assert.ok(!list.json.attendance.some((a) => a.client_id === 'c2'), 'never another gym\'s member');

  const mark = await call('POST', '/api/business/attendance', { client_id: 'c1', present: true, date: '2026-03-02' });
  assert.equal(mark.status, 201);
  const stored = await db.q('SELECT date, present FROM attendance WHERE client_id = ?', ['c1']);
  assert.deepEqual(stored.map((r) => [r.date, Number(r.present)]), [['2026-03-02', 1]], 'marked on the day shown, not today');

  const future = await call('POST', '/api/business/attendance', { client_id: 'c1', present: true, date: '2999-01-01' });
  assert.equal(future.status, 422);
});
