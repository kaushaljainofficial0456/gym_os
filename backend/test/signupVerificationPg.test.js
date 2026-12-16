// Sign-up codes on a real PostgreSQL server, where requests really do run in
// parallel (SQLite serialises them). Self-skips without TEST_DATABASE_URL.
// Works inside its own schema and drops it afterwards. NEVER point it at
// production.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { translateSql } from '../src/db.js';
import { issueCode, checkCode } from '../src/services/signupVerification.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(here, '..', '..', 'database', 'schema.sql'), 'utf8');
const PG_URL = process.env.TEST_DATABASE_URL || '';

test('postgres: sign-up codes', { skip: PG_URL ? false : 'set TEST_DATABASE_URL to run against PostgreSQL' }, async (t) => {
  const { default: pg } = await import('pg');
  const name = `otp_t${process.pid}`;
  const admin = new pg.Client({ connectionString: PG_URL });
  await admin.connect();
  await admin.query(`DROP SCHEMA IF EXISTS ${name} CASCADE; CREATE SCHEMA ${name}`);
  const pool = new pg.Pool({ connectionString: PG_URL, max: 10, options: `-c search_path=${name}` });
  t.after(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS ${name} CASCADE`);
    await admin.end();
  });
  const db = {
    async q1(sql, p = []) { return (await pool.query(translateSql(sql), p)).rows[0] || null; },
    async run(sql, p = []) { return { changes: (await pool.query(translateSql(sql), p)).rowCount ?? 0 }; },
  };

  await t.test('applying the schema again adds the table and leaves existing users alone', async () => {
    await pool.query(schema);
    await pool.query('DROP TABLE email_otps'); // a database from before this feature
    await pool.query(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
      VALUES ('u1', NULL, 'old@example.in', 'hash', 'CLIENT', 'Old', 1, '2026-01-01T00:00:00Z')`);
    const before = (await pool.query('SELECT * FROM users')).rows;
    await pool.query(schema);
    await pool.query(schema); // idempotent
    assert.deepEqual((await pool.query('SELECT * FROM users')).rows, before);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM email_otps')).rows[0].n, 0);
  });

  await t.test('parallel requests for a code send only one', async () => {
    const codes = await Promise.all(Array.from({ length: 10 }, () => issueCode(db, 'a@example.in')));
    assert.equal(codes.filter(Boolean).length, 1);
  });

  await t.test('parallel submissions of the right code succeed once', async () => {
    const code = await issueCode(db, 'b@example.in');
    const results = await Promise.all(Array.from({ length: 5 }, () => checkCode(db, 'b@example.in', code)));
    assert.equal(results.filter((r) => r === 'ok').length, 1);
  });

  await t.test('parallel wrong guesses get no more than five tries', async () => {
    const code = await issueCode(db, 'c@example.in');
    const wrong = code === '000000' ? '111111' : '000000';
    const results = await Promise.all(Array.from({ length: 30 }, () => checkCode(db, 'c@example.in', wrong)));
    assert.equal(results.filter((r) => r === 'wrong').length, 5);
    assert.equal(await checkCode(db, 'c@example.in', code), 'locked');
  });
});
