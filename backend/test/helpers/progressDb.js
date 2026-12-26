// ============================================================
// A FRESH DATABASE FOR THE PROGRESS SUITES
//
// In-memory SQLite, or -- with TEST_DATABASE_URL -- a new schema on a real
// PostgreSQL server, dropped when the file is done. Production is
// PostgreSQL, where SUM() and COUNT() come back as text and some SQL that
// SQLite accepts is refused, so CI runs these suites both ways.
// ============================================================
import { after } from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { translateSql } from '../../src/db.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(here, '..', '..', '..', 'database', 'schema.sql'), 'utf8');
const PG_URL = process.env.TEST_DATABASE_URL || '';

async function sqlite() {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec(schema);
  const db = {
    driver: 'sqlite',
    async q(sql, p = []) { return raw.prepare(sql).all(...p); },
    async q1(sql, p = []) { return raw.prepare(sql).all(...p)[0] || null; },
    async run(sql, p = []) { return { changes: Number(raw.prepare(sql).run(...p).changes) }; },
    // Not a real transaction: these suites test figures, not rollbacks.
    async tx(fn) { return fn(db); },
  };
  return db;
}

const open = [];
async function postgres() {
  const { default: pg } = await import('pg');
  const name = `prog_t${process.pid}_${open.length + 1}`;
  // Every test in a file opens its own pool, so an idle connection is given
  // back at once. Kept for pg's default 10 seconds, a fast run piled them up
  // past the server's limit ("too many clients already").
  const pool = new pg.Pool({ connectionString: PG_URL, max: 4, idleTimeoutMillis: 100, options: `-c search_path=${name}` });
  open.push({ pool, name });
  await pool.query(`DROP SCHEMA IF EXISTS ${name} CASCADE; CREATE SCHEMA ${name}`);
  await pool.query(schema);
  const db = {
    driver: 'postgres',
    async tx(fn) { return fn(db); },
    async q(sql, p = []) { return (await pool.query(translateSql(sql), p)).rows; },
    async q1(sql, p = []) { return (await pool.query(translateSql(sql), p)).rows[0] || null; },
    async run(sql, p = []) { return { changes: (await pool.query(translateSql(sql), p)).rowCount ?? 0 }; },
  };
  return db;
}
after(async () => {
  for (const { pool, name } of open) { await pool.query(`DROP SCHEMA IF EXISTS ${name} CASCADE`).catch(() => {}); await pool.end(); }
});

export const memDb = () => (PG_URL ? postgres() : sqlite());
