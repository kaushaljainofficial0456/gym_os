// Website visit counter: who is counted, once a day, and that nothing
// identifying is kept. SQLite, and PostgreSQL when TEST_DATABASE_URL is set.
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { parseCookieHeader } from '../src/index.js';
import { memDb } from './helpers/followupsDb.js';
import { resetRateLimits } from '../src/rateLimit.js';
import { recordVisit, visitSummary, visitSource, visitPage } from '../src/services/platform/visits.js';
import visitRoutes from '../src/routes/visit.js';

const PHONE = 'Mozilla/5.0 (Linux; Android 14) Chrome/140 Mobile';
const AT = new Date('2026-12-26T06:30:00Z');

test('source: the link label, then the linking site, then the in-app browser', () => {
  assert.equal(visitSource({ utm: 'IG', referrer: 'https://www.google.com/' }), 'instagram');
  assert.equal(visitSource({ referrer: 'https://l.instagram.com/' }), 'instagram');
  assert.equal(visitSource({ referrer: 'https://www.google.co.in/' }), 'google');
  assert.equal(visitSource({ referrer: 'https://notinstagram.com/' }), 'notinstagram.com');
  assert.equal(visitSource({ referrer: 'https://www.barbell.co.in/', userAgent: `${PHONE} Instagram 300` }), 'instagram');
  assert.equal(visitSource({ utm: '<script>' }), 'direct');
});

test('page: private link tokens are never kept', () => {
  assert.equal(visitPage('/'), 'home');
  assert.equal(visitPage('/invite/SECRET-token?x=1'), 'invite');
  assert.equal(visitPage('/Zx81TOKEN'), 'other');
});

test('one visitor a day; robots and the Android app are left out; no address is stored', async () => {
  const db = await memDb();
  const see = (o) => recordVisit(db, { ip: '203.0.113.7', userAgent: PHONE, path: '/', at: AT, ...o });
  await see({ utm: 'instagram' }); await see({ path: '/signup' });
  await see({ ip: '203.0.113.8', referrer: 'https://www.google.com/' });
  await see({ at: new Date('2026-12-25T06:30:00Z') });
  await see({ at: new Date('2026-10-20T06:30:00Z') });
  assert.equal(await see({ userAgent: 'Googlebot/2.1' }), false);
  assert.equal(await see({ userAgent: `${PHONE} GymOS-Android` }), false);
  assert.equal(await see({ userAgent: '' }), false);
  const s = await visitSummary(db, { days: 7, at: AT });
  assert.deepEqual([s.today, s.week, s.month], [2, 3, 3]);
  assert.deepEqual(s.bySource, { instagram: 1, google: 1, direct: 1 });
  assert.deepEqual(s.byPage, { home: 3 });
  assert.deepEqual(s.series.at(-1), { day: '2026-12-26', visits: 2 });
  assert.equal(s.since, '2026-10-20T06:30:00.000Z');
  assert.doesNotMatch(JSON.stringify(await db.q('SELECT * FROM events')), /203\.0\.113|Chrome/);
});

test('over HTTP: public, silent, and skips people who are signed in', async (t) => {
  resetRateLimits();
  const db = await memDb();
  const app = express(); app.use(express.json()); app.use((req, _res, next) => { req.cookies = parseCookieHeader(req.headers.cookie); next(); }); app.use('/api/visit', visitRoutes(db));
  const server = app.listen(0); await new Promise((r) => server.on('listening', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const post = (headers = {}, body = { path: '/' }) => fetch(`http://127.0.0.1:${server.address().port}/api/visit`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'User-Agent': PHONE, ...headers }, body: JSON.stringify(body) });
  const count = async () => Number((await db.q1("SELECT COUNT(*) AS n FROM events WHERE type = 'site_visit'")).n);
  assert.equal((await post({ Cookie: 'sk_token=abc' })).status, 204); assert.equal(await count(), 0);
  assert.equal((await post()).status, 204); await post(); assert.equal(await count(), 1);
  assert.equal((await post({}, { path: 'x'.repeat(400) })).status >= 400, true);
});
