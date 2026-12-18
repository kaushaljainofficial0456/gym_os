// ============================================================
// db:init + db:check against real PostgreSQL (CI's throwaway database).
//
//   * db:init runs twice: the second run must succeed and keep every row.
//   * db:check passes afterwards, run as a NOSUPERUSER, NOBYPASSRLS role
//     with only SELECT -- the deploy check needs no special privileges.
//   * Dropping a security-critical policy makes db:check FAIL (exit 1) and
//     name it; re-applying rls.sql restores it.
//
//   TEST_DATABASE_URL='postgres://...' node --test backend/test/dbCheckPg.test.js
// Without TEST_DATABASE_URL every test here SKIPS.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const PG_URL = process.env.TEST_DATABASE_URL || '';
const skip = !PG_URL && 'set TEST_DATABASE_URL to run against PostgreSQL';

const run = (script, url, { args = [], env = {} } = {}) => execFileAsync(process.execPath, [path.join(root, 'backend', 'scripts', script), ...args],
  { env: { ...process.env, VERCEL: '', VERCEL_ENV: '', DB_TARGET: '', DATABASE_URL: url, NODE_ENV: 'development', ...env }, cwd: root })
  .then((r) => ({ code: 0, ...r }), (e) => ({ code: e.code, stdout: e.stdout, stderr: e.stderr }));

test('db:init is rerunnable and db:check verifies schema and row-level security', { skip, concurrency: false }, async (t) => {
  const { default: pg } = await import('pg');
  const admin = new pg.Pool({ connectionString: PG_URL, max: 2 });
  t.after(() => admin.end());

  const first = await run('init-db.js', PG_URL);
  assert.equal(first.code, 0, first.stderr);

  // A record that must survive a second migration run untouched.
  const id = `dbcheck_org_${process.pid}`;
  await admin.query(`INSERT INTO organizations (id, name, slug, created_at) VALUES ($1, 'Keep me', $1, now()::text) ON CONFLICT (id) DO NOTHING`, [id]);
  const before = await admin.query('SELECT count(*)::int AS n FROM organizations');
  const second = await run('init-db.js', PG_URL);
  assert.equal(second.code, 0, `second db:init run: ${second.stderr}`);
  const after = await admin.query('SELECT count(*)::int AS n FROM organizations');
  assert.equal(after.rows[0].n, before.rows[0].n, 'rerunning db:init keeps every row');
  assert.equal((await admin.query('SELECT name FROM organizations WHERE id = $1', [id])).rows[0].name, 'Keep me');
  await admin.query('DELETE FROM organizations WHERE id = $1', [id]);

  // An ordinary, read-only role -- what a deploy check should need, at most.
  const role = `dbcheck_ro_${process.pid}`;
  const pw = `t_${process.pid}_ro`; // throwaway CI database only
  await admin.query(`DROP ROLE IF EXISTS ${role}`).catch(() => {});
  await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${pw}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
  await admin.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
  await admin.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${role}`);
  t.after(async () => {
    await admin.query(`REVOKE ALL ON ALL TABLES IN SCHEMA public FROM ${role}`).catch(() => {});
    await admin.query(`REVOKE USAGE ON SCHEMA public FROM ${role}`).catch(() => {});
    await admin.query(`DROP ROLE IF EXISTS ${role}`).catch(() => {});
  });
  const u = new URL(PG_URL);
  u.username = role; u.password = pw;
  const roUrl = u.toString();

  const ok = await run('db-check.js', roUrl);
  assert.equal(ok.code, 0, `db:check on a fresh database: ${ok.stderr}`);
  assert.match(ok.stdout, /row-level-security tables and their policies verified/);
  assert.match(ok.stdout, new RegExp(`user=${role}`), 'it ran as the restricted role');

  // Remove one security-critical policy: the deploy check must refuse.
  await admin.query('DROP POLICY member_self_delete ON health_declarations');
  await admin.query('ALTER TABLE gym_leads NO FORCE ROW LEVEL SECURITY');
  try {
    const bad = await run('db-check.js', roUrl);
    assert.equal(bad.code, 1, 'db:check fails closed');
    assert.match(bad.stderr, /policy member_self_delete is missing on health_declarations/);
    assert.match(bad.stderr, /row-level security is not FORCED on gym_leads/);
  } finally {
    // Put it back exactly as db:init would.
    await admin.query(fs.readFileSync(path.join(root, 'database', 'rls.sql'), 'utf8'));
  }
  const restored = await run('db-check.js', roUrl);
  assert.equal(restored.code, 0, `restored: ${restored.stderr}`);
});

test('migration target guard: labelled databases refuse the wrong migration and the wrong deployment', { skip, concurrency: false }, async (t) => {
  const { default: pg } = await import('pg');
  const admin = new pg.Pool({ connectionString: PG_URL, max: 2 });
  t.after(async () => { await admin.query('DROP TABLE IF EXISTS deployment_target').catch(() => {}); await admin.end(); });
  await admin.query('DROP TABLE IF EXISTS deployment_target');

  const labelled = await run('init-db.js', PG_URL, { args: ['--target=production'] });
  assert.equal(labelled.code, 0, labelled.stderr);
  assert.match(labelled.stdout, /labelled "production"/);
  const row = (await admin.query('SELECT environment, neon_timeline FROM deployment_target')).rows;
  assert.deepEqual(row.map((r) => r.environment), ['production']);

  const wrong = await run('init-db.js', PG_URL, { args: ['--target=preview'] });
  assert.equal(wrong.code, 1, 'a migration aimed at preview refuses the production database');
  assert.match(wrong.stderr, /labelled "production", not "preview"/);
  assert.match(wrong.stderr, /Nothing was changed/);

  const again = await run('init-db.js', PG_URL, { args: ['--target=production'] });
  assert.equal(again.code, 0, 'the right target reruns');

  const inVercel = await run('init-db.js', PG_URL, { args: ['--target=production'], env: { VERCEL: '1' } });
  assert.equal(inVercel.code, 1, 'never from a deployment');
  assert.match(inVercel.stderr, /does not run inside Vercel/);

  const preview = await run('db-check.js', PG_URL, { env: { VERCEL_ENV: 'preview' } });
  assert.equal(preview.code, 1, 'a Preview build on the production database fails');
  assert.match(preview.stderr, /Preview build connected to the PRODUCTION database/);
  const prod = await run('db-check.js', PG_URL, { env: { VERCEL_ENV: 'production' } });
  assert.equal(prod.code, 0, prod.stderr);

  // A copy of the label from another branch (different timeline) is ignored.
  await admin.query(`UPDATE deployment_target SET neon_timeline = 'some-other-branch'`);
  assert.equal((await run('db-check.js', PG_URL, { env: { VERCEL_ENV: 'preview' } })).code, 0, 'a copied label does not count');

  // The restricted runtime role cannot migrate at all.
  const role = 'skos_target_guard_ro';
  const pw = 'guard_' + Math.random().toString(36).slice(2);
  await admin.query(`DROP ROLE IF EXISTS ${role}`).catch(() => {});
  await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${pw}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
  t.after(async () => {
    await admin.query(`REVOKE USAGE ON SCHEMA public FROM ${role}`).catch(() => {});
    await admin.query(`DROP ROLE IF EXISTS ${role}`).catch(() => {});
  });
  await admin.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
  const u = new URL(PG_URL); u.username = role; u.password = pw;
  const ro = await run('init-db.js', u.toString());
  assert.equal(ro.code, 1, 'the restricted role is refused');
  assert.match(ro.stderr, /does not own the schema/);
});
