// ============================================================
// THE ACCESS UNIQUE-INDEX MIGRATION (scripts/lib/accessIntegritySchema.js)
//
// What must hold, on SQLite and (with TEST_DATABASE_URL) PostgreSQL:
//   - on a clean database the index is created, and a re-run is a no-op;
//   - on a database that already holds rows the index would forbid, it is
//     SKIPPED and reported -- and not one row is changed;
//   - once those rows are resolved, the next run creates it;
//   - db:init itself survives a database with duplicates (exit 0, a
//     warning), on both engines, rather than aborting the schema step,
//     and adds the retry columns to a database from before them, keeping
//     its stored events as they were;
//   - the check script reports what it finds and writes nothing.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { memDb, PG_URL } from './helpers/followupsDb.js';
import {
  ACCESS_INTEGRITY_INDEXES, applyAccessIntegritySqlite, applyAccessIntegrityPg,
} from '../scripts/lib/accessIntegritySchema.js';

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const ts = '2026-01-01T00:00:00Z';
const INDEX = 'idx_presence_one_open_no_branch';

const apply = (db) => (db.driver === 'postgres' ? applyAccessIntegrityPg((s) => db.exec(s)) : applyAccessIntegritySqlite(db.raw));
const indexPresent = async (db) => (db.driver === 'postgres'
  ? (await db.q1(`SELECT to_regclass('${INDEX}') IS NOT NULL AS p`)).p
  : !!(await db.q1("SELECT 1 AS p FROM sqlite_master WHERE type = 'index' AND name = ?", [INDEX])));
const snapshot = (db) => db.q('SELECT id, org_id, branch_id, user_id, status, closure_reason, exited_at, updated_at FROM gym_presence_sessions ORDER BY id');

async function seed(db) {
  await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?,?,?,?)', ['o1', 'Gym', 'gym', ts]);
  for (const u of ['u1', 'u2']) {
    await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
                  VALUES (?,?,?,?,?,?,1,?)`, [u, 'o1', `${u}@x.in`, 'x', 'CLIENT', u, ts]);
  }
  await db.run("INSERT INTO branches (id, org_id, name, created_at, updated_at) VALUES ('b1','o1','North',?,?)", [ts, ts]);
}
const storedEvent = (db) => db.run(
  `INSERT INTO access_events (id, org_id, event_type, occurred_at, received_at, verification_status, source, processing_status, created_at)
   VALUES ('e-old','o1','ENTRY',?,?,'unverified','webhook','PROCESSED',?)`, [ts, ts, ts]);
const visit = (db, id, { user = 'u1', branch = null, status = 'OPEN' } = {}) => db.run(
  `INSERT INTO gym_presence_sessions (id, org_id, branch_id, user_id, entered_at, status, confidence, created_at, updated_at)
   VALUES (?,?,?,?,?,?,'exact',?,?)`, [id, 'o1', branch, user, ts, status, ts, ts]);

test('the module declares only indexes with a duplicate check', () => {
  for (const ix of ACCESS_INTEGRITY_INDEXES) {
    assert.match(ix.ddl, /^CREATE UNIQUE INDEX IF NOT EXISTS /);
    assert.ok(ix.ddl.includes(ix.name));
    assert.match(ix.duplicates, /HAVING COUNT\(\*\) > 1/);
  }
});

test('on a clean database the index is created, and a second run changes nothing', async () => {
  const db = await memDb();
  await seed(db);
  assert.deepEqual((await apply(db)).map((r) => r.status), ['created']);
  assert.equal(await indexPresent(db), true);
  assert.deepEqual((await apply(db)).map((r) => r.status), ['present']);
});

test('the index allows exactly what the code expects, and refuses a second open visit with no branch', async () => {
  const db = await memDb();
  await seed(db);
  await apply(db);
  await visit(db, 's1');
  await visit(db, 's2', { user: 'u2' }); // another member
  await visit(db, 's3', { status: 'CLOSED' }); // closed visits are history
  await visit(db, 's4', { status: 'CLOSED' });
  await visit(db, 's5', { branch: 'b1' }); // a branch visit is another scope
  await assert.rejects(visit(db, 's6'), /UNIQUE|duplicate key/i);
  // Once the open visit closes, a new one can open.
  await db.run("UPDATE gym_presence_sessions SET status = 'CLOSED' WHERE id = 's1'");
  await visit(db, 's7');
});

test('with duplicate open visits the index is skipped, reported, and no row is changed', async () => {
  const db = await memDb();
  await seed(db);
  await visit(db, 's1');
  await visit(db, 's2'); // u1 open twice, no branch: what the old code could leave behind
  await visit(db, 's3', { user: 'u2' });
  const before = await snapshot(db);

  const report = await apply(db);
  assert.equal(report[0].status, 'skipped');
  assert.equal(report[0].duplicates, 1);
  assert.match(report[0].message, /1 member has more than one open visit/);
  assert.equal(await indexPresent(db), false);
  assert.deepEqual(await snapshot(db), before, 'not one row changed');

  // The stale-visit sweep (or an owner) closes one; the next run creates it.
  await db.run("UPDATE gym_presence_sessions SET status = 'CLOSED' WHERE id = 's2'");
  assert.deepEqual((await apply(db)).map((r) => r.status), ['created']);
  assert.equal(await indexPresent(db), true);
});

/* ── db:init end to end ─────────────────────────────────────────────── */

const runScript = (script, env) => execFileAsync(process.execPath, [path.join(root, 'backend', 'scripts', script)], {
  cwd: root,
  env: { ...process.env, VERCEL: '', VERCEL_ENV: '', DB_TARGET: '', NODE_ENV: 'development', ...env },
}).then((r) => ({ code: 0, ...r }), (e) => ({ code: e.code, stdout: e.stdout || '', stderr: e.stderr || '' }));

test('db:init on SQLite survives duplicate open visits, warns, and changes no row', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'access-init-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const env = { DATABASE_URL: '', SQLITE_PATH: path.join(dir, 'dev.db') };

  const first = await runScript('init-db.js', env);
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stdout, new RegExp(`${INDEX}: created`));

  // Simulate a database from before the index: drop it, then write the
  // duplicates the old code could produce.
  const { DatabaseSync } = await import('node:sqlite');
  // Simulate a database from before this change: no index, no retry
  // columns, and an access event already stored.
  let raw = new DatabaseSync(env.SQLITE_PATH);
  raw.exec(`DROP INDEX ${INDEX}`);
  raw.exec('ALTER TABLE access_events DROP COLUMN processing_started_at');
  raw.exec('ALTER TABLE access_events DROP COLUMN retry_count');
  const db = { driver: 'sqlite', run: async (s, p = []) => raw.prepare(s).run(...p), q: async (s, p = []) => raw.prepare(s).all(...p) };
  await seed(db);
  await visit(db, 's1');
  await visit(db, 's2');
  await storedEvent(db);
  const before = await snapshot(db);
  const eventBefore = await db.q('SELECT id, processing_status, received_at FROM access_events');
  raw.close();

  const check = await runScript('access-integrity-check.js', env);
  assert.equal(check.code, 2, check.stderr);
  assert.match(check.stdout, /FOUND {2}idx_presence_one_open_no_branch: cannot be created -- 1 member has more than one open visit/);
  assert.match(check.stdout, /gym o1: 1/);

  const second = await runScript('init-db.js', env);
  assert.equal(second.code, 0, `db:init must not abort: ${second.stderr}`);
  assert.match(second.stdout, /WARNING: idx_presence_one_open_no_branch NOT created -- 1 member has more than one open visit/);
  assert.match(second.stdout, /No rows were changed/);

  raw = new DatabaseSync(env.SQLITE_PATH);
  const after = await snapshot({ q: async (s) => raw.prepare(s).all() });
  assert.deepEqual(after, before, 'db:init changed no row');
  // The retry columns were added, and the stored event kept as it was.
  assert.deepEqual(raw.prepare('SELECT id, processing_status, received_at FROM access_events').all().map((r) => ({ ...r })), eventBefore.map((r) => ({ ...r })));
  assert.deepEqual({ ...raw.prepare('SELECT retry_count, processing_started_at FROM access_events').get() }, { retry_count: 0, processing_started_at: null });
  raw.prepare("UPDATE gym_presence_sessions SET status = 'CLOSED' WHERE id = 's2'").run();
  raw.close();

  const third = await runScript('init-db.js', env);
  assert.equal(third.code, 0, third.stderr);
  assert.match(third.stdout, new RegExp(`${INDEX}: created`));
  const clean = await runScript('access-integrity-check.js', env);
  assert.equal(clean.code, 0, clean.stdout + clean.stderr);
  assert.match(clean.stdout, /ok {5}idx_presence_one_open_no_branch: present/);
  assert.match(clean.stdout, /Result: clean/);
});

test('db:init on PostgreSQL survives duplicate open visits, warns, and changes no row', {
  skip: !PG_URL && 'set TEST_DATABASE_URL to run against PostgreSQL',
}, async (t) => {
  // A database of its own: db:init works on the public schema, and other
  // test files (dbCheckPg) use TEST_DATABASE_URL's.
  const { default: pg } = await import('pg');
  const name = `access_init_${process.pid}`;
  const admin = new pg.Client({ connectionString: PG_URL });
  await admin.connect();
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${name}`);
    await admin.query(`CREATE DATABASE ${name}`);
  } catch (e) {
    await admin.end();
    if (e.code === '42501') { t.skip('the TEST_DATABASE_URL role may not CREATE DATABASE'); return; }
    throw e;
  }
  const u = new URL(PG_URL);
  u.pathname = `/${name}`;
  const url = u.toString();
  const client = new pg.Client({ connectionString: url });
  t.after(async () => {
    await client.end().catch(() => {});
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => {});
    await admin.end();
  });

  const first = await runScript('init-db.js', { DATABASE_URL: url });
  assert.equal(first.code, 0, first.stderr);
  assert.match(first.stdout, new RegExp(`${INDEX}: created`));

  await client.connect();
  const { translateSql } = await import('../src/db.js');
  const db = {
    driver: 'postgres',
    run: (s, p = []) => client.query(translateSql(s), p),
    q: async (s, p = []) => (await client.query(translateSql(s), p)).rows,
  };
  await client.query(`DROP INDEX ${INDEX}`);
  await client.query('ALTER TABLE access_events DROP COLUMN processing_started_at, DROP COLUMN retry_count');
  await seed(db);
  await visit(db, 's1');
  await visit(db, 's2');
  await storedEvent(db);
  const before = await snapshot(db);
  const eventBefore = await db.q('SELECT id, processing_status, received_at FROM access_events');

  const check = await runScript('access-integrity-check.js', { DATABASE_URL: url });
  assert.equal(check.code, 2, check.stderr);
  assert.match(check.stdout, /\(read-only\)/);
  assert.match(check.stdout, /FOUND {2}idx_presence_one_open_no_branch: cannot be created/);

  const second = await runScript('init-db.js', { DATABASE_URL: url });
  assert.equal(second.code, 0, `db:init must not abort: ${second.stderr}`);
  assert.match(second.stdout, /WARNING: idx_presence_one_open_no_branch NOT created/);
  assert.match(second.stdout, /Schema applied to PostgreSQL/, 'the rest of db:init still ran');
  assert.deepEqual(await snapshot(db), before, 'db:init changed no row');
  assert.deepEqual(await db.q('SELECT id, processing_status, received_at FROM access_events'), eventBefore);
  assert.deepEqual(await db.q('SELECT retry_count, processing_started_at FROM access_events'), [{ retry_count: 0, processing_started_at: null }]);

  await db.run("UPDATE gym_presence_sessions SET status = 'CLOSED' WHERE id = 's2'");
  const third = await runScript('init-db.js', { DATABASE_URL: url });
  assert.equal(third.code, 0, third.stderr);
  assert.match(third.stdout, new RegExp(`${INDEX}: created`));
  assert.equal((await db.q(`SELECT to_regclass('${INDEX}') IS NOT NULL AS p`))[0].p, true);
});

test('the check counts stuck events, using only columns that predate db:init', async () => {
  const { runAccessIntegrityCheck } = await import('../scripts/access-integrity-check.js');
  const db = await memDb();
  await seed(db);
  const ev = (id, status, receivedAt) => db.run(
    `INSERT INTO access_events (id, org_id, event_type, occurred_at, received_at, verification_status, source, processing_status, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`, [id, 'o1', 'ENTRY', ts, receivedAt, 'unverified', 'webhook', status, ts]);
  const now = new Date();
  await ev('e1', 'ERROR', now.toISOString());
  await ev('e2', 'PENDING', new Date(now.getTime() - 10 * 60 * 1000).toISOString()); // abandoned
  await ev('e3', 'PENDING', now.toISOString()); // in flight: not counted
  await ev('e4', 'PROCESSED', ts);
  const report = await runAccessIntegrityCheck((sql) => db.q(sql), { indexExists: () => indexPresent(db), now });
  const stuck = report.findings.find((f) => f.key === 'stuck_events');
  assert.equal(stuck.total, 2);
  assert.deepEqual(stuck.byOrg, { o1: 2 });
  assert.equal(report.clean, false);
  assert.doesNotMatch(JSON.stringify(stuck.byOrg), /e1|e2/, 'counts per gym, not event rows');
});

test('the check script cannot write, even if asked to', async (t) => {
  // The guard is the database's, not the script's good behaviour: on
  // SQLite the file is opened read-only.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'access-ro-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'dev.db');
  const { DatabaseSync } = await import('node:sqlite');
  new DatabaseSync(file).close();
  const ro = new DatabaseSync(file, { readOnly: true });
  assert.throws(() => ro.exec('CREATE TABLE x (a INTEGER)'), /readonly|read-only/i);
  ro.close();
  const src = fs.readFileSync(path.join(root, 'backend', 'scripts', 'access-integrity-check.js'), 'utf8');
  assert.match(src, /readOnly: true/);
  assert.match(src, /SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY/);
  if (!PG_URL) return;
  // On PostgreSQL, the session setting the script uses makes the server
  // refuse writes (SQLSTATE 25006), whatever SQL is sent afterwards.
  const { default: pg } = await import('pg');
  const c = new pg.Client({ connectionString: PG_URL });
  await c.connect();
  t.after(() => c.end());
  await c.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY');
  await assert.rejects(c.query('CREATE TEMP TABLE access_ro_probe (a int)'), (e) => e.code === '25006');
});
