// The Resend path of sign-up codes, with api.resend.com stubbed: what is
// sent, and that a refused send creates nothing. It does NOT prove real
// delivery -- only a live key and inbox can.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

process.env.EMAIL_PROVIDER = 'resend';
process.env.RESEND_API_KEY = 'test-key-not-real';
process.env.EMAIL_FROM = 'Barbell <no-reply@example.in>';
process.env.RESEND_TIMEOUT_MS = '200';

const here = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(here, '..', '..', 'database', 'schema.sql'), 'utf8');

test('the code goes out through Resend; a refused send is a 503 and can be retried at once', async (t) => {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec(schema);
  const db = {
    async q(sql, p = []) { return raw.prepare(sql).all(...p); },
    async q1(sql, p = []) { return (await this.q(sql, p))[0] || null; },
    async run(sql, p = []) { return { changes: Number(raw.prepare(sql).run(...p).changes) }; },
  };

  const realFetch = globalThis.fetch;
  const sent = [];
  let refuse = true;
  globalThis.fetch = async (url, opts) => {
    if (!String(url).startsWith('https://api.resend.com/')) return realFetch(url, opts);
    sent.push({ auth: opts.headers.Authorization, body: JSON.parse(opts.body) });
    return refuse ? new Response('domain not verified', { status: 403 }) : Response.json({ id: 'msg_1' });
  };
  t.after(() => { globalThis.fetch = realFetch; });

  const authRoutes = (await import('../src/routes/auth.js')).default;
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRoutes(db));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  const register = () => realFetch(`http://127.0.0.1:${server.address().port}/api/auth/register-trainer`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Coach', email: 'coach@example.in', password: 'secret12' }),
  });

  const errors = t.mock.method(console, 'error', () => {});
  const failed = await register();
  assert.equal(failed.status, 503);
  assert.equal((await failed.json()).code, 'EMAIL_SEND_FAILED');
  assert.equal((await db.q('SELECT id FROM users')).length, 0);
  const code = sent[0].body.text.match(/\b\d{6}\b/)[0];
  assert.ok(!errors.mock.calls.some((c) => c.arguments.join(' ').includes(code)), 'the code is never logged');

  refuse = false;
  assert.equal((await register()).status, 428);
  assert.equal(sent[1].auth, 'Bearer test-key-not-real');
  assert.equal(sent[1].body.from, 'Barbell <no-reply@example.in>');
  assert.deepEqual(sent[1].body.to, ['coach@example.in']);
});

test('a provider that never answers times out; failed sends still count toward the hourly cap', async (t) => {
  const { _resetMockEmailStateForTests } = await import('../src/services/notifications/emailProvider.js');
  _resetMockEmailStateForTests();
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec(schema);
  const db = {
    async q1(sql, p = []) { return raw.prepare(sql).all(...p)[0] || null; },
    async run(sql, p = []) { return { changes: Number(raw.prepare(sql).run(...p).changes) }; },
  };
  const realFetch = globalThis.fetch;
  // Like a real fetch: rejects only when the request's own signal aborts.
  globalThis.fetch = (url, opts) => new Promise((resolve, reject) => {
    const hold = setTimeout(resolve, 60_000);
    opts.signal?.addEventListener('abort', () => { clearTimeout(hold); reject(opts.signal.reason); });
  });
  t.after(() => { globalThis.fetch = realFetch; });
  t.mock.method(console, 'error', () => {});
  const { proveEmail } = await import('../src/services/signupVerification.js');
  const attempt = () => new Promise((resolve) => {
    const res = { status(c) { this.code = c; return this; }, json(body) { resolve({ status: this.code, body }); } };
    proveEmail(db)({ body: { email: 'slow@example.in' } }, res, () => resolve({ status: 'passed' }));
  });
  for (let i = 0; i < 5; i += 1) assert.equal((await attempt()).status, 503);
  const capped = await attempt();
  assert.equal(capped.status, 429);
  assert.equal(capped.body.code, 'EMAIL_CODE_LIMIT');
});
