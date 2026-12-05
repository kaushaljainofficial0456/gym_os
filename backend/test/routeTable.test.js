// ============================================================
// THE REAL ROUTE TABLE (2026-12 system audit).
//
// Most route tests mount one router on a fresh Express app. That cannot
// see a bug that lives in backend/src/index.js's ORDER of mounts -- and two
// did:
//
//   1. /api/admin/access/* was mounted AFTER /api/admin, whose router
//      gates every request on GYM_OWNER/SUPER_ADMIN. Managers and front-
//      desk staff (account role TRAINER, gym role in gym_memberships) were
//      therefore refused before the access router's own per-gym permission
//      check ever ran, although permissions.js grants them access.view.
//      accessApi.test.js mounts the access router alone, so it passed.
//
//   2. GET /uploads/<key> read the owner from the raw path, then resolved
//      the path. Express does not normalise '..', so
//      photos/<mine>/../<theirs>/<file> was authorised as <mine> and served
//      <theirs>.
//
// These tests boot buildApp() itself -- the production route table -- on an
// in-memory database, so the ordering is what is under test.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import jwt from 'jsonwebtoken';
import { config } from '../src/config.js';
import { buildApp } from '../src/index.js';
import { parseUploadPath, canViewUpload } from '../src/routes/uploads.js';
import { resetRateLimits } from '../src/rateLimit.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');
const ts = '2026-01-01T00:00:00Z';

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

// Two gyms. Gym 1 has an owner, a manager and a front-desk staff member
// (both account role TRAINER, with their gym role in gym_memberships, which
// is how the product stores them), a plain trainer and two members; gym 2
// has an owner and a member.
const PEOPLE = [
  ['own1', 'o1', 'GYM_OWNER', null],
  ['mgr1', 'o1', 'TRAINER', 'MANAGER'],
  ['stf1', 'o1', 'TRAINER', 'STAFF'],
  ['trn1', 'o1', 'TRAINER', null],
  ['cli1', 'o1', 'CLIENT', null],
  ['cli2', 'o1', 'CLIENT', null],
  ['own2', 'o2', 'GYM_OWNER', null],
  ['cli3', 'o2', 'CLIENT', null],
];

let server;
let base;

test.before(async () => {
  resetRateLimits();
  const db = await memDb();
  for (const [org, slug] of [['o1', 'gym-one'], ['o2', 'gym-two']]) {
    await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?,?,?,?)', [org, org, slug, ts]);
    await db.run('INSERT INTO gym_settings (org_id, crowd_capacity) VALUES (?,?)', [org, 100]);
  }
  for (const [id, org, role, gymRole] of PEOPLE) {
    await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
                  VALUES (?,?,?,'x',?,?,1,?)`, [id, org, `${id}@x.in`, role, id, ts]);
    if (gymRole) {
      await db.run(`INSERT INTO gym_memberships (id, user_id, org_id, role, status, joined_at, created_at, updated_at)
                    VALUES (?,?,?,?,'ACTIVE',?,?,?)`, [`gm-${id}`, id, org, gymRole, ts, ts, ts]);
    }
  }
  await db.run('INSERT INTO trainers (user_id, org_id) VALUES (?,?)', ['trn1', 'o1']);
  await db.run('INSERT INTO clients (id, user_id, org_id, trainer_id, created_at) VALUES (?,?,?,?,?)', ['c1', 'cli1', 'o1', 'trn1', ts]);
  await db.run('INSERT INTO clients (id, user_id, org_id, trainer_id, created_at) VALUES (?,?,?,?,?)', ['c2', 'cli2', 'o1', null, ts]);
  await db.run('INSERT INTO clients (id, user_id, org_id, trainer_id, created_at) VALUES (?,?,?,?,?)', ['c3', 'cli3', 'o2', null, ts]);

  const app = await buildApp({ db });
  server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});

test.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));

const tokenFor = (id) => {
  const p = PEOPLE.find((x) => x[0] === id);
  return jwt.sign({ sub: id, role: p[2], org: p[1], name: id, email: `${id}@x.in` }, config.jwtSecret, { algorithm: 'HS256' });
};

// fetch() normalises '..' in a URL before sending it, which is exactly what
// an attacker's raw client does not do -- so these requests go out through
// node:http with the path written byte for byte.
async function rawGet(who, rawPath) {
  const http = await import('node:http');
  const { port } = new URL(base);
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: rawPath, method: 'GET',
      headers: who ? { Authorization: `Bearer ${tokenFor(who)}` } : {} }, (res) => {
      let body = '';
      res.on('data', (d) => { body += d; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

/* ---------------- uploads: path parsing ---------------- */

test('parseUploadPath accepts the key shapes the app writes', () => {
  assert.deepEqual(parseUploadPath('/photos/c1/pho_abc.jpg'), { rel: 'photos/c1/pho_abc.jpg', owner: 'c1' });
  assert.deepEqual(parseUploadPath('/tmp/c1/1717000000000.png'), { rel: 'tmp/c1/1717000000000.png', owner: 'c1' });
  assert.deepEqual(parseUploadPath('/c1/legacy.webp'), { rel: 'c1/legacy.webp', owner: 'c1' });
});

test('parseUploadPath refuses dot segments, escapes and malformed keys', () => {
  for (const p of [
    '/photos/c1/../c2/x.jpg',
    '/photos/c1/./x.jpg',
    '/photos/../photos/c2/x.jpg',
    '/photos/c1/%2e%2e/c2/x.jpg',
    '/photos/c1/..%2Fc2/x.jpg',
    '/photos/c1\\..\\c2/x.jpg',
    '/photos//c2/x.jpg',
    '/photos/c1/x.jpg/',
    '/photos/c1',
    '/photos/c1/a/b.jpg',
    '/c1',
    '/',
    '',
    '/.hidden/x.jpg',
    `/photos/c1/${'a'.repeat(200)}.jpg`,
  ]) {
    assert.equal(parseUploadPath(p), null, `should refuse ${JSON.stringify(p)}`);
  }
  assert.equal(parseUploadPath(undefined), null);
});

test('canViewUpload: the member, their gym owner, their own trainer and the platform admin only', () => {
  const client = { id: 'c1', org_id: 'o1', user_id: 'cli1', trainer_id: 'trn1' };
  assert.equal(canViewUpload({ sub: 'cli1', role: 'CLIENT', org: 'o1' }, client), true);
  assert.equal(canViewUpload({ sub: 'own1', role: 'GYM_OWNER', org: 'o1' }, client), true);
  assert.equal(canViewUpload({ sub: 'trn1', role: 'TRAINER', org: 'o1' }, client), true);
  assert.equal(canViewUpload({ sub: 'sa', role: 'SUPER_ADMIN', org: null }, client), true);
  assert.equal(canViewUpload({ sub: 'cli2', role: 'CLIENT', org: 'o1' }, client), false);
  assert.equal(canViewUpload({ sub: 'mgr1', role: 'TRAINER', org: 'o1' }, client), false);
  assert.equal(canViewUpload({ sub: 'own2', role: 'GYM_OWNER', org: 'o2' }, client), false);
});

/* ---------------- uploads: through the real app ---------------- */

test('a member cannot read another member\'s photo through a dot-segment path', async () => {
  // Before the fix this was authorised as c2 (cli2's own client) and the
  // local driver then resolved it to photos/c1/x.jpg.
  const r = await rawGet('cli2', '/uploads/photos/c2/../c1/x.jpg');
  assert.equal(r.status, 400, r.body);
  const encoded = await rawGet('cli2', '/uploads/photos/c2/%2e%2e/c1/x.jpg');
  assert.equal(encoded.status, 400, encoded.body);
  // Across gyms too.
  const cross = await rawGet('cli3', '/uploads/photos/c3/../c1/x.jpg');
  assert.equal(cross.status, 400, cross.body);
});

test('ordinary upload paths keep their authorisation unchanged', async () => {
  // Authorised but absent: 404 (the file does not exist in this test).
  assert.equal((await rawGet('cli1', '/uploads/photos/c1/missing.jpg')).status, 404);
  assert.equal((await rawGet('own1', '/uploads/photos/c1/missing.jpg')).status, 404);
  assert.equal((await rawGet('trn1', '/uploads/photos/c1/missing.jpg')).status, 404);
  // Not theirs: 403.
  assert.equal((await rawGet('cli2', '/uploads/photos/c1/missing.jpg')).status, 403);
  assert.equal((await rawGet('own2', '/uploads/photos/c1/missing.jpg')).status, 403);
  assert.equal((await rawGet('trn1', '/uploads/photos/c2/missing.jpg')).status, 403);
  // Unknown owner: 404. Signed out: 401.
  assert.equal((await rawGet('cli1', '/uploads/photos/nobody/x.jpg')).status, 404);
  assert.equal((await rawGet(null, '/uploads/photos/c1/missing.jpg')).status, 401);
});

/* ---------------- access control behind the owner console ---------------- */

const get = (who, url) => fetch(`${base}${url}`, { headers: { Authorization: `Bearer ${tokenFor(who)}` } });

test('managers and front-desk staff reach the access routes the matrix grants them', async () => {
  for (const prefix of ['/api/admin/access', '/api/business/access']) {
    assert.equal((await get('own1', `${prefix}/providers`)).status, 200, `owner ${prefix}`);
    assert.equal((await get('mgr1', `${prefix}/providers`)).status, 200, `manager ${prefix}`);
    assert.equal((await get('stf1', `${prefix}/providers`)).status, 200, `staff ${prefix}`);
    assert.equal((await get('mgr1', `${prefix}/devices`)).status, 200, `manager devices ${prefix}`);
  }
});

test('the access routes still refuse who the matrix refuses', async () => {
  // A plain trainer holds only access.crowd.view; a member holds nothing.
  assert.equal((await get('trn1', '/api/admin/access/providers')).status, 403);
  assert.equal((await get('cli1', '/api/admin/access/providers')).status, 403);
  // Staff can look but not change devices (access.manage is the manager's).
  const add = await fetch(`${base}/api/admin/access/devices`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${tokenFor('stf1')}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Door', device_identifier: 'SN1' }),
  });
  assert.equal(add.status, 403);
});

test('the owner console itself is still owner-only for managers and staff', async () => {
  // Moving the access mount must not open anything else under /api/admin.
  for (const who of ['mgr1', 'stf1', 'trn1', 'cli1']) {
    assert.equal((await get(who, '/api/admin/overview')).status, 403, who);
    assert.equal((await get(who, '/api/business/overview')).status, 403, who);
  }
  assert.equal((await get('own1', '/api/admin/overview')).status, 200);
});
