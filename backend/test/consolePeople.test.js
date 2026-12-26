// Admin Console > People: who signed up and who is using Barbell, and the
// once-a-day "last seen" row behind it. Runs on SQLite, and on PostgreSQL
// when TEST_DATABASE_URL is set.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import express from 'express';
import { memDb } from './helpers/followupsDb.js';
import { signToken, requireAuth } from '../src/auth.js';
import { resetRateLimits } from '../src/rateLimit.js';
import { touchActivity, resetActivityThrottle } from '../src/services/platform/activity.js';
import { peopleSummary, listPeople, getPerson } from '../src/services/platform/people.js';
import consoleRoutes from '../src/routes/console.js';

const AT = new Date('2026-12-26T06:30:00Z'); // noon in India
const initDb = fs.readFileSync(new URL('../scripts/init-db.js', import.meta.url), 'utf8');

async function setup() {
  resetActivityThrottle(); resetRateLimits();
  const db = await memDb();
  for (const m of initDb.matchAll(/\['(users|organizations)',\s*'([a-z_]+)',\s*`([^`]+)`\]/g)) {
    if (/username|google_id|auth_provider|is_demo/.test(m[2])) await db.exec(`ALTER TABLE ${m[1]} ADD COLUMN ${m[3]}`);
  }
  const org = (id, name, type = 'gym', demo = 0) => db.run('INSERT INTO organizations (id, name, slug, type, is_demo, created_at) VALUES (?,?,?,?,?,?)', [id, name, id, type, demo, '2026-10-01T00:00:00Z']);
  const user = (id, orgId, role, name, created, extra = {}) => db.run(
    'INSERT INTO users (id, org_id, email, password_hash, role, name, phone, auth_provider, active, created_at) VALUES (?,?,?,?,?,?,?,?,1,?)',
    [id, orgId, extra.email || `${id}@x.in`, 'secret-hash', role, name, extra.phone || null, extra.via || 'local', created]);
  const ev = (userId, type, at, data = {}) => db.run('INSERT INTO events (id, user_id, type, data_json, created_at) VALUES (?,?,?,?,?)', [`${userId}-${type}-${at}`, userId, type, JSON.stringify(data), at]);
  await org('g1', 'Iron House'); await org('ind', 'Independent', 'independent'); await org('demo', 'Demo', 'gym', 1);
  await user('admin', null, 'SUPER_ADMIN', 'Admin', '2026-10-01T00:00:00Z');
  await user('owner', 'g1', 'GYM_OWNER', 'Olive Owner', '2026-10-01T00:00:00Z', { phone: '9812345678' });
  await user('asha', 'ind', 'CLIENT', 'Asha 100%', '2026-12-25T18:45:00Z', { via: 'google' }); // 00:15 on the 26th in India
  await user('added', 'g1', 'CLIENT', '=HYPERLINK("x")', '2026-12-20T06:00:00Z');
  await user('fake', 'demo', 'CLIENT', 'Demo Person', '2026-12-26T01:00:00Z');
  await user('gone', 'ind', 'CLIENT', 'Deleted member', '2026-12-01T00:00:00Z', { email: 'deleted-gone@deleted.invalid' });
  await ev('asha', 'client_google_registered', '2026-12-25T18:45:00Z');
  await ev('asha', 'meal_logged', '2026-12-26T05:00:00Z');
  await ev('owner', 'security.login_succeeded', '2026-12-10T06:00:00Z', { client: 'web', method: 'password', net: '203.0.113.0/24' });
  await ev('added', 'security.login_failed', '2026-12-26T05:00:00Z'); // somebody trying: not a visit
  await ev('fake', 'app_active', '2026-12-26T05:00:00Z');
  return db;
}

test('summary counts real people only, by Indian days, and a failed sign-in is not use', async () => {
  const s = await peopleSummary(await setup(), { days: 7, at: AT });
  assert.equal(s.total, 3);
  assert.deepEqual(s.byRole, { CLIENT: 2, TRAINER: 0, GYM_OWNER: 1, MANAGER: 0 });
  assert.deepEqual(s.byMethod, { local: 2, google: 1 });
  assert.deepEqual(s.signups, { today: 1, week: 2, month: 2 });
  assert.deepEqual(s.active, { today: 1, week: 1, month: 2 });
  assert.equal(s.neverUsed, 1);
  assert.equal(s.deletedAccounts, 1);
  assert.equal(s.series.length, 7);
  assert.deepEqual(s.series.at(-1), { day: '2026-12-26', signups: 1, active: 1 });
});

test('list: filters, search with wildcard characters, paging', async () => {
  const db = await setup();
  const ids = async (o) => (await listPeople(db, { at: AT, ...o })).people.map((p) => p.id);
  assert.deepEqual(await ids({}), ['asha', 'added', 'owner'], 'newest first; no admin, demo or deleted');
  assert.deepEqual(await ids({ status: 'active7' }), ['asha']);
  assert.deepEqual(await ids({ status: 'quiet' }), ['owner']);
  assert.deepEqual(await ids({ status: 'never' }), ['added']);
  assert.deepEqual(await ids({ role: 'GYM_OWNER' }), ['owner']);
  assert.deepEqual(await ids({ search: 'ASHA' }), ['asha']);
  assert.deepEqual(await ids({ search: '%' }), ['asha'], '% is a character here, not a wildcard');
  assert.deepEqual(await ids({ search: '98123' }), ['owner']);
  assert.deepEqual(await ids({ search: 'iron' }), ['added', 'owner']);
  const page = await listPeople(db, { at: AT, limit: 1, offset: 1 });
  assert.equal(page.total, 3); assert.equal(page.people[0].id, 'added');
  const [asha, added] = (await listPeople(db, { at: AT })).people;
  assert.equal(asha.joinedSelf, true); assert.equal(asha.signupMethod, 'google'); assert.equal(asha.independent, true);
  assert.equal(added.joinedSelf, false); assert.equal(added.lastActiveAt, null);
});

test('one person: usage counts and sign-ins; hidden accounts are not found', async () => {
  const db = await setup();
  const asha = await getPerson(db, 'asha', { at: AT });
  assert.deepEqual(asha.usage, [{ label: 'Meals', count: 1 }]);
  assert.equal(asha.days.filter((d) => d.active).length, 1);
  const owner = await getPerson(db, 'owner', { at: AT });
  assert.deepEqual(owner.recentSignIns, [{ at: '2026-12-10T06:00:00Z', client: 'web', method: 'password' }]);
  for (const id of ['admin', 'fake', 'gone', 'nobody']) assert.equal(await getPerson(db, id, { at: AT }), null);
});

test('last seen: one row a day, moved forward, at most every ten minutes', async () => {
  const db = await setup();
  const rows = () => db.q("SELECT * FROM events WHERE type = 'app_active' AND user_id = 'owner' ORDER BY created_at");
  const see = (iso) => touchActivity(db, { userId: 'owner', orgId: 'g1', userAgent: 'Mozilla/5.0 (Linux; Android 14)', at: new Date(iso) });
  await see('2026-12-26T06:00:00Z'); await see('2026-12-26T06:05:00Z');
  assert.deepEqual((await rows()).map((r) => r.created_at), ['2026-12-26T06:00:00.000Z']);
  await see('2026-12-26T06:20:00Z');
  assert.deepEqual((await rows()).map((r) => r.created_at), ['2026-12-26T06:20:00.000Z']);
  await see('2026-12-26T18:31:00Z'); // past midnight in India
  assert.equal((await rows()).length, 2);
  assert.equal(JSON.parse((await rows())[0].data_json).client, 'android');
  await assert.doesNotReject(touchActivity({ run: async () => { throw new Error('down'); } }, { userId: 'x' }));
});

test('over HTTP: administrators only, no secrets, a safe audited export, visits recorded', async (t) => {
  const db = await setup();
  const app = express(); app.set('db', db); app.use(express.json());
  app.get('/ping', requireAuth, (req, res) => res.json({ ok: true }));
  app.use('/api/console', consoleRoutes(db));
  const server = app.listen(0); await new Promise((r) => server.on('listening', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const token = async (id) => signToken(await db.q1('SELECT id, org_id, role, name, email FROM users WHERE id = ?', [id]));
  const get = async (p, id) => fetch(`http://127.0.0.1:${server.address().port}${p}`, { headers: id ? { Authorization: `Bearer ${await token(id)}` } : {} });
  for (const p of ['', '/summary', '/asha', '/export.csv']) {
    assert.equal((await get(`/api/console/users${p}`)).status, 401);
    assert.equal((await get(`/api/console/users${p}`, 'owner')).status, 403);
  }
  assert.equal((await get('/ping', 'added')).status, 200);
  assert.equal((await get('/ping', 'admin')).status, 200);
  for (let i = 0; i < 50 && !(await getPerson(db, 'added')).lastActiveAt; i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok((await getPerson(db, 'added')).lastActiveAt, 'a visit is recorded');
  assert.equal(Number((await db.q1("SELECT COUNT(*) AS n FROM events WHERE type = 'app_active' AND user_id = 'admin'")).n), 0);

  for (const p of ['', '/asha', '/owner']) {
    const res = await get(`/api/console/users${p}`, 'admin'); const body = await res.text();
    assert.equal(res.status, 200, body); assert.doesNotMatch(body, /secret-hash|password_hash|203\.0/);
  }
  assert.equal((await get('/api/console/users/fake', 'admin')).status, 404);
  const csv = await (await get('/api/console/users/export.csv', 'admin')).text();
  assert.match(csv, /'=HYPERLINK/); assert.doesNotMatch(csv, /secret-hash|Demo Person/);
  const audit = await db.q1("SELECT * FROM admin_audit_logs WHERE action = 'data_export'");
  assert.deepEqual(JSON.parse(audit.after_json), { export: 'people', rowCount: 3 });
});
