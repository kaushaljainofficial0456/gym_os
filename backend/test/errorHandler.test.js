// ============================================================
// The global error handler, on the production route table (2026-12
// security hardening).
//
// A request whose body cannot be parsed is the caller's mistake. It used to
// be answered "500 Internal server error" and written to the events table
// as a server_error -- so broken JSON from anyone filled the error log and
// buried real faults. It is now a 400 with a fixed sentence (the parser's
// own message quotes the body back) and nothing is recorded.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from '../src/index.js';
import { resetRateLimits } from '../src/rateLimit.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');

async function memDb() {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec(schema);
  const mk = () => ({
    driver: 'sqlite',
    async q(sql, p = []) { const st = raw.prepare(sql); return p.length ? st.all(...p) : st.all(); },
    async q1(sql, p = []) { const rows = await mk().q(sql, p); return rows[0] || null; },
    async run(sql, p = []) { const st = raw.prepare(sql); const r = p.length ? st.run(...p) : st.run(); return { changes: Number(r.changes) }; },
    exec(sql) { raw.exec(sql); },
    async tx(fn) { return fn(mk()); },
    poolStats() { return { total: 1, idle: 1, waiting: 0 }; },
    raw,
  });
  return mk();
}

async function boot(t) {
  resetRateLimits();
  const db = await memDb();
  const app = await buildApp({ db });
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const base = `http://127.0.0.1:${server.address().port}`;
  return { db, base };
}

test('a malformed JSON body is a 400 that echoes nothing back, and is not logged as a server error', async (t) => {
  const { db, base } = await boot(t);
  const body = '{"email": "a@b.c", "password": <script>alert(1)</script>';
  const r = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
  assert.equal(r.status, 400);
  const json = await r.json();
  assert.deepEqual(json, { error: 'The request could not be read' });
  await new Promise((res) => setTimeout(res, 50));   // the event write is fire-and-forget
  const logged = await db.q1("SELECT COUNT(*) AS n FROM events WHERE type = 'server_error'");
  assert.equal(Number(logged.n), 0);
});

test('no internal message leaves a 500 outside development and test', () => {
  // Staging is a Vercel Preview: public URL, so it must not show SQL or paths.
  const src = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'index.js'), 'utf8');
  assert.match(src, /const showDetail = config\.nodeEnv === 'development' \|\| config\.nodeEnv === 'test';/);
  assert.match(src, /message: showDetail \? err\.message : undefined/);
});

test('API answers are not stored by browsers or proxies; a route that may be cached says so itself', async (t) => {
  const { db, base } = await boot(t);
  const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"email":"a@b.in","password":"nope-nope"}' });
  assert.equal(login.headers.get('cache-control'), 'no-store');
  assert.equal((await fetch(`${base}/api/no-such-route`)).headers.get('cache-control'), 'no-store');
  await db.run(`INSERT INTO organizations (id, name, slug, type, created_at) VALUES ('o1', 'Iron Forge', 'ironforge', 'gym', '2026-01-01T00:00:00Z')`);
  const brand = await fetch(`${base}/api/branding/gym/ironforge`);
  assert.equal(brand.status, 200);
  assert.match(brand.headers.get('cache-control'), /^public, max-age=/, 'the public brand keeps its own caching');
});

test('an unsupported body charset is a 415, not a 500', async (t) => {
  const { base } = await boot(t);
  const r = await fetch(`${base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json; charset=x-unknown' }, body: '{}',
  });
  assert.equal(r.status, 415);
});
