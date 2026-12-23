// ============================================================
// database/releases/biometric-connector.sql is what a person pastes into the
// production SQL editor. This proves, on real PostgreSQL, that it
//   * refuses without a backup name, on any other database branch, and in a
//     database that is not GymOS -- and changes nothing when it refuses;
//   * ends with exactly the tables schema.sql + rls.sql define;
//   * leaves every other table alone, and can be run twice.
//
//   TEST_DATABASE_URL=postgres://... node --test test/releaseSqlPg.test.js
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PG_URL, schemaSql, rlsSql } from './helpers/followupsDb.js';

const skip = PG_URL ? false : 'set TEST_DATABASE_URL to run the release SQL test';
const sql = fs.readFileSync(new URL('../../database/releases/biometric-connector.sql', import.meta.url), 'utf8');
const PLACEHOLDER = 'NAME-OF-THE-BACKUP-BRANCH';
const ready = sql.replace(PLACEHOLDER, 'pre-biometric-20261223');
const NEW = ['access_connectors', 'access_connector_nonces'];

test('the production SQL: refuses when unsure, matches the schema, touches nothing else', { skip }, async (t) => {
  const { default: pg } = await import('pg');
  const c = new pg.Client({ connectionString: PG_URL });
  await c.connect();
  const s = `rel_t${process.pid}`;
  t.after(async () => { await c.query(`DROP SCHEMA IF EXISTS ${s} CASCADE; DROP SCHEMA IF EXISTS ${s}_empty CASCADE`); await c.end(); });
  await c.query("DO $$ BEGIN CREATE ROLE skos_app NOLOGIN; EXCEPTION WHEN duplicate_object OR unique_violation THEN NULL; END $$");
  await c.query(`CREATE SCHEMA ${s}; CREATE SCHEMA ${s}_empty; SET search_path TO ${s}`);
  await c.query(schemaSql);
  await c.query(rlsSql);

  /** Columns, constraints, indexes, policies and RLS flags of some tables. */
  const shape = async (where) => ({
    columns: (await c.query(`SELECT table_name, ordinal_position, column_name, data_type, is_nullable, column_default FROM information_schema.columns
                              WHERE table_schema = '${s}' AND ${where('table_name')} ORDER BY 1, 2`)).rows,
    constraints: (await c.query(`SELECT r.relname, pg_get_constraintdef(k.oid) AS def FROM pg_constraint k JOIN pg_class r ON r.oid = k.conrelid
                                  WHERE r.relnamespace = '${s}'::regnamespace AND ${where('r.relname')} ORDER BY 1, 2`)).rows,
    indexes: (await c.query(`SELECT tablename, indexdef FROM pg_indexes WHERE schemaname = '${s}' AND ${where('tablename')} ORDER BY 1, 2`)).rows,
    policies: (await c.query(`SELECT tablename, policyname, cmd, qual, with_check FROM pg_policies WHERE schemaname = '${s}' AND ${where('tablename')} ORDER BY 1, 2`)).rows,
    rls: (await c.query(`SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relnamespace = '${s}'::regnamespace AND relkind = 'r' AND ${where('relname')} ORDER BY 1`)).rows,
  });
  const list = NEW.map((x) => `'${x}'`).join(',');
  const added = (col) => `${col} IN (${list})`;
  const others = (col) => `${col} NOT IN (${list})`;

  const wanted = await shape(added);
  assert.equal(wanted.rls.length, 2);
  await c.query(`DROP TABLE ${NEW.join(', ')}`);
  const before = await shape(others);
  const refuses = async (text, why) => {
    await assert.rejects(c.query(text), why);
    assert.equal((await shape(added)).columns.length, 0, 'nothing was created');
  };

  await refuses(sql, /make the backup branch first/);
  await refuses(ready, /not the production branch/);                       // no Neon branch at all
  await c.query("SET neon.timeline_id = '0123456789abcdef'");
  await refuses(ready, /not the production branch/);                       // some other branch
  await c.query("SET neon.timeline_id = 'acd8571e00000000'");
  await c.query(`SET search_path TO ${s}_empty`);
  await assert.rejects(c.query(ready), /GymOS tables are not in this database/);
  await c.query(`SET search_path TO ${s}`);

  const result = (await c.query(ready)).at(-1).rows;
  assert.deepEqual(result, NEW.map((x) => ({ new_table: x, result: 'OK' })));
  assert.deepEqual(await shape(added), wanted, 'identical to schema.sql + rls.sql');
  assert.deepEqual(await shape(others), before, 'no other table changed');

  await c.query("INSERT INTO organizations (id, name, slug, created_at) VALUES ('o1','G','g','x')");
  await c.query("INSERT INTO access_providers (id, org_id, provider_key, display_name, status, auth_type, created_at, updated_at) VALUES ('p1','o1','hikvision','H','ACTIVE','hmac','x','x')");
  await c.query("INSERT INTO access_connectors (provider_id, org_id, created_at, updated_at) VALUES ('p1','o1','x','x')");
  await c.query(ready);                                                    // a second run keeps what is there
  assert.equal((await c.query('SELECT count(*)::int AS n FROM access_connectors')).rows[0].n, 1);
  assert.deepEqual(await shape(added), wanted);
});
