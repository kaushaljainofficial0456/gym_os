// Self sign-up creates an account only for an address that can receive
// mail and whose owner read the code sent to it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { config } from '../src/config.js';
import { resetRateLimits } from '../src/rateLimit.js';
import { _mockOutbox, _resetMockEmailStateForTests } from '../src/services/notifications/emailProvider.js';
import { domainAcceptsMail } from '../src/services/signupVerification.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(here, '..', '..', 'database', 'schema.sql'), 'utf8');

async function start(t) {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec(schema);
  const db = {
    driver: 'sqlite',
    async q(sql, p = []) { return raw.prepare(sql).all(...p); },
    async q1(sql, p = []) { return (await this.q(sql, p))[0] || null; },
    async run(sql, p = []) { return { changes: Number(raw.prepare(sql).run(...p).changes) }; },
    async tx(fn) { return fn(db); },
  };
  const authRoutes = (await import('../src/routes/auth.js')).default;
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRoutes(db));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const post = async (p, body) => {
    resetRateLimits(); // the per-IP ceiling is not what these tests are about
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/auth${p}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  const users = () => db.q('SELECT email, role, email_verified FROM users');
  return { db, post, users };
}

test.beforeEach(() => { _resetMockEmailStateForTests(); process.env.REQUIRE_EMAIL_CODE = 'true'; });
test.after(() => { delete process.env.REQUIRE_EMAIL_CODE; });

const trainer = { name: 'Coach', email: 'coach@example.in', password: 'secret12' };
const lastCode = () => _mockOutbox().at(-1).text.match(/\b\d{6}\b/)[0];
const otherThan = (code) => (code === '000000' ? '111111' : '000000');
const cool = (db) => db.run("UPDATE email_otps SET last_sent_at = '2000-01-01T00:00:00.000Z'");

const ROUTES = [
  ['member', '/register', 'CLIENT', { name: 'Mem', password: 'secret12' }],
  ['trainer', '/register-trainer', 'TRAINER', { name: 'Tra', password: 'secret12' }],
  ['independent', '/register-independent', 'CLIENT', { name: 'Ind', password: 'secret12' }],
  ['gym owner', '/setup-org', 'GYM_OWNER', { orgName: 'Iron', ownerName: 'Own', password: 'secret12' }],
];

for (const [label, route, role, fields] of ROUTES) {
  test(`${label}: no account until the right code, then one verified account`, async (t) => {
    const { db, post, users } = await start(t);
    const body = { ...fields, email: '  Person@Example.in ' };

    const first = await post(route, body);
    assert.equal(first.status, 428);
    assert.equal(first.json.code, 'EMAIL_CODE_REQUIRED');
    assert.equal(first.json.retryAfter, 60);
    const code = lastCode();
    assert.ok(!JSON.stringify(first.json).includes(code), 'the code is never in a response');
    assert.ok(!_mockOutbox().at(-1).subject.includes(code));
    const row = await db.q1('SELECT * FROM email_otps');
    assert.equal(row.email, 'person@example.in');
    assert.ok(!Object.values(row).includes(code), 'only a hash is stored');

    assert.equal((await post(route, { ...body, emailCode: otherThan(code) })).status, 422);
    assert.equal((await users()).length, 0);

    const done = await post(route, { ...body, emailCode: code });
    assert.equal(done.status, 201);
    assert.deepEqual((await users()).map((u) => [u.email, u.role, u.email_verified]), [['person@example.in', role, 1]]);
    assert.equal(_mockOutbox().length, 1, 'no second verification email');

    const login = await post('/login', { email: 'person@example.in', password: 'secret12' });
    assert.equal(login.status, 200);
  });
}

test('extra fields cannot mark a request as verified', async (t) => {
  const { post, users } = await start(t);
  const res = await post('/register-trainer', { ...trainer, emailProven: true, email_verified: 1 });
  assert.equal(res.status, 428);
  assert.equal((await users()).length, 0);
});

test('an expired code is refused', async (t) => {
  const { db, post, users } = await start(t);
  await post('/register-trainer', trainer);
  await db.run("UPDATE email_otps SET expires_at = '2000-01-01T00:00:00.000Z'");
  const res = await post('/register-trainer', { ...trainer, emailCode: lastCode() });
  assert.equal(res.json.code, 'EMAIL_CODE_EXPIRED');
  assert.equal((await users()).length, 0);
});

test('a used code cannot be used again', async (t) => {
  const { db, post } = await start(t);
  await post('/register-trainer', trainer);
  const code = lastCode();
  assert.equal((await post('/register-trainer', { ...trainer, emailCode: code })).status, 201);
  await db.run("UPDATE users SET email = 'moved@example.in'");
  const again = await post('/register-trainer', { ...trainer, emailCode: code });
  assert.equal(again.json.code, 'EMAIL_CODE_EXPIRED');
});

test('two requests with the same code make one account', async (t) => {
  const { post, users } = await start(t);
  await post('/register-trainer', trainer);
  const body = { ...trainer, emailCode: lastCode() };
  const results = await Promise.all([post('/register-trainer', body), post('/register-trainer', body)]);
  assert.equal(results.filter((r) => r.status === 201).length, 1);
  assert.equal((await users()).length, 1);
});

test('five wrong guesses lock the code, even against the right one, until a new code', async (t) => {
  const { db, post, users } = await start(t);
  await post('/register-trainer', trainer);
  const code = lastCode();
  for (let i = 0; i < 5; i += 1) assert.equal((await post('/register-trainer', { ...trainer, emailCode: otherThan(code) })).status, 422);
  assert.equal((await post('/register-trainer', { ...trainer, emailCode: code })).status, 429);
  assert.equal((await users()).length, 0);
  await cool(db);
  await post('/register-trainer', trainer);
  assert.equal((await post('/register-trainer', { ...trainer, emailCode: lastCode() })).status, 201);
});

test('resend waits 60 seconds, then replaces the old code', async (t) => {
  const { db, post } = await start(t);
  await post('/register-trainer', trainer);
  const old = lastCode();
  const early = await post('/register-trainer', trainer);
  assert.equal(early.status, 428);
  assert.ok(early.json.retryAfter > 0 && early.json.retryAfter <= 60);
  assert.equal(_mockOutbox().length, 1, 'nothing sent during the cooldown');
  await cool(db);
  await post('/register-trainer', trainer);
  assert.equal(_mockOutbox().length, 2);
  const fresh = lastCode();
  if (old !== fresh) assert.equal((await post('/register-trainer', { ...trainer, emailCode: old })).status, 422);
  assert.equal((await post('/register-trainer', { ...trainer, emailCode: fresh })).status, 201);
});

test('one address gets at most five codes an hour', async (t) => {
  const { db, post } = await start(t);
  for (let i = 0; i < 5; i += 1) { assert.equal((await post('/register-trainer', trainer)).status, 428); await cool(db); }
  assert.equal((await post('/register-trainer', trainer)).status, 429);
  assert.equal(_mockOutbox().length, 5);
});

test('a registered address answers exactly like a new one, and gets no code', async (t) => {
  const { db, post, users } = await start(t);
  await post('/register-trainer', trainer);
  await post('/register-trainer', { ...trainer, emailCode: lastCode() });
  await cool(db);
  _resetMockEmailStateForTests();

  const taken = await post('/register-independent', { ...trainer, email: 'COACH@example.in' });
  const fresh = await post('/register-independent', { ...trainer, email: 'nobody@example.in' });
  assert.equal(taken.status, fresh.status);
  assert.equal(taken.json.error.replace('coach@example.in', ''), fresh.json.error.replace('nobody@example.in', ''));
  assert.doesNotMatch(_mockOutbox()[0].text, /\d{6}/);
  assert.match(_mockOutbox()[0].text, /already have one/);
  assert.equal((await users()).length, 1);
});

test('a code for one address does not open another', async (t) => {
  const { post, users } = await start(t);
  await post('/register-trainer', trainer);
  const res = await post('/register-trainer', { ...trainer, email: 'other@example.in', emailCode: lastCode() });
  assert.equal(res.status, 422);
  assert.equal((await users()).length, 0);
});

test('a wrong gym code is reported before any code is sent', async (t) => {
  const { post } = await start(t);
  const res = await post('/register', { ...trainer, gymCode: 'no-such-gym' });
  assert.equal(res.status, 404);
  assert.equal(_mockOutbox().length, 0);
});

test('in production, with no Resend setup, sign-up is closed rather than unverified', async (t) => {
  const { post, users } = await start(t);
  const tier = config.nodeEnv;
  config.nodeEnv = 'production';
  t.after(() => { config.nodeEnv = tier; });
  delete process.env.REQUIRE_EMAIL_CODE;
  const res = await post('/register-trainer', { ...trainer, email: 'a@gmail.com' });
  assert.equal(res.status, 503);
  assert.ok(['EMAIL_NOT_CONFIGURED', 'EMAIL_UNDELIVERABLE'].includes(res.json.code));
  assert.equal((await users()).length, 0);
  assert.equal(_mockOutbox().length, 0);
});

test('a disposable inbox is refused by the route', async (t) => {
  const { post } = await start(t);
  process.env.EMAIL_DOMAIN_CHECK = 'on';
  t.after(() => { delete process.env.EMAIL_DOMAIN_CHECK; });
  for (const email of ['x@mailinator.com', 'x@sub.yopmail.com']) {
    assert.equal((await post('/register-trainer', { ...trainer, email })).json.code, 'EMAIL_UNDELIVERABLE');
  }
  assert.equal((await post('/register-trainer', { ...trainer, email: 'not-an-email' })).status, 422);
  assert.equal(_mockOutbox().length, 0);
});

test('domain check: needs real MX records and tolerates DNS outages', async () => {
  const fail = (code) => async () => { throw Object.assign(new Error(code), { code }); };
  assert.equal(await domainAcceptsMail('ok.in', async () => [{ exchange: 'mx.ok.in' }]), true);
  assert.equal(await domainAcceptsMail('fake.invalidd', fail('ENOTFOUND')), false);
  assert.equal(await domainAcceptsMail('nomx.in', async () => []), false);
  assert.equal(await domainAcceptsMail('nullmx.in', async () => [{ exchange: '' }]), false);
  assert.equal(await domainAcceptsMail('slow.in', fail('ETIMEOUT')), true);
});

test('Google creates no account for an address it has not verified, once codes are required', async (t) => {
  const { OAuth2Client } = await import('google-auth-library');
  process.env.GOOGLE_CLIENT_ID = 'test-client.apps.googleusercontent.com';
  t.after(() => { delete process.env.GOOGLE_CLIENT_ID; });
  t.mock.method(OAuth2Client.prototype, 'verifyIdToken', async () => ({
    getPayload: () => ({ email: 'unproven@example.in', name: 'U', email_verified: false }),
  }));
  const { post, users } = await start(t);
  const credential = 'x'.repeat(40);
  assert.equal((await post('/google', { credential })).status, 403);
  assert.equal((await post('/google/enterprise', { credential, orgName: 'Iron' })).status, 403);
  assert.equal((await users()).length, 0);
});

test('staff-typed addresses must be able to receive mail', async (t) => {
  const { requireDeliverableEmail } = await import('../src/services/signupVerification.js');
  process.env.EMAIL_DOMAIN_CHECK = 'on';
  t.after(() => { delete process.env.EMAIL_DOMAIN_CHECK; });
  let status = null; let passed = false;
  const res = { status(c) { status = c; return this; }, json() {} };
  await requireDeliverableEmail({ body: { email: 'walkin@mailinator.com' } }, res, () => { passed = true; });
  assert.deepEqual([status, passed], [422, false]);
  await requireDeliverableEmail({ body: {} }, res, () => { passed = true; });
  assert.equal(passed, true, 'a request that changes no email goes through');
});

test('resetting a password through the emailed link marks the address verified', async (t) => {
  const { db, post, users } = await start(t);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
    VALUES ('u_old', NULL, 'old@example.in', 'x', 'CLIENT', 'Old', 1, '2026-01-01T00:00:00Z')`);
  assert.equal((await post('/forgot-password', { email: 'old@example.in' })).status, 200);
  const token = decodeURIComponent(_mockOutbox().at(-1).text.match(/token=([^\s]+)/)[1]);
  assert.equal((await post('/reset-password', { token, newPassword: 'brand-new-pw' })).status, 200);
  assert.equal((await users())[0].email_verified, 1);
  assert.equal((await post('/login', { email: 'old@example.in', password: 'brand-new-pw' })).status, 200);
});
