// ============================================================
// HOT-PATH INDEXES (2026-12 system audit, PERF-01).
//
// Per-member lookups -- a member's memberships, payments and visits, a
// message thread, the unread badge, staff lookups by gym -- were full table
// scans: Postgres does not index a foreign key by itself, and no index led
// with these columns. scripts/index-benchmark.mjs measured the cost growing
// linearly with the number of members on the whole platform (a visit count:
// 1.6 ms at 2,000 members, 43 ms at 50,000).
//
// This pins the fix the way perfRegression.test.js pins N+1 fixes -- by
// shape, not by wall clock: each query the routes run must be planned as an
// index SEARCH, never a SCAN of the table. And the prepared production
// migration must define exactly the indexes schema.sql does, so the two
// cannot drift apart.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..', '..');
const schema = fs.readFileSync(path.join(root, 'database', 'schema.sql'), 'utf8');
const migration = fs.readFileSync(path.join(root, 'database', 'migrations', '2026-12-05_hot_path_indexes.sql'), 'utf8');

// The queries as the routes write them (file:line in the migration header).
const QUERIES = [
  ['subscriptions', 'SELECT id FROM subscriptions WHERE client_id = ? ORDER BY start_date DESC', ['c1']],
  ['subscriptions', 'SELECT * FROM subscriptions WHERE client_id = ? ORDER BY end_date DESC LIMIT 1', ['c1']],
  ['payments', 'SELECT id FROM payments WHERE client_id = ? ORDER BY paid_at DESC LIMIT 24', ['c1']],
  ['attendance', 'SELECT date FROM attendance WHERE client_id = ? AND present = 1 AND date >= ? ORDER BY date DESC', ['c1', '2026-01-01']],
  ['attendance', 'SELECT COUNT(*) AS n FROM attendance WHERE client_id = ? AND present = 1', ['c1']],
  ['messages', 'SELECT m.id FROM messages m WHERE m.client_id = ? ORDER BY m.created_at DESC, m.id DESC LIMIT 200', ['c1']],
  ['messages', 'SELECT client_id, COUNT(*) AS n FROM messages WHERE to_user = ? AND read = 0 GROUP BY client_id', ['u1']],
  ['users', "SELECT id FROM users WHERE org_id = ? AND role = 'GYM_OWNER' LIMIT 1", ['o1']],
  ['trainers', 'SELECT COUNT(*) AS n FROM trainers WHERE org_id = ?', ['o1']],
];

const names = (sql) => [...sql.matchAll(/CREATE INDEX (?:CONCURRENTLY )?IF NOT EXISTS (\w+) ON (\w+)\(([^)]*)\)/gi)]
  .map((m) => `${m[1]} ON ${m[2]}(${m[3].replace(/\s+/g, '')})`);

test('every hot per-member lookup is planned as an index search, not a table scan', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  for (const [table, sql, params] of QUERIES) {
    const plan = db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params).map((r) => r.detail).join(' / ');
    assert.doesNotMatch(plan, new RegExp(`\\bSCAN (${table}|m)\\b(?! USING)`), `${sql}\n  planned as: ${plan}`);
    assert.match(plan, /USING (COVERING )?INDEX/, `${sql}\n  planned as: ${plan}`);
  }
});

test('the prepared migration defines exactly the indexes schema.sql gained', () => {
  const fromMigration = names(migration).sort();
  assert.equal(fromMigration.length, 7);
  const inSchema = new Set(names(schema));
  for (const idx of fromMigration) assert.ok(inSchema.has(idx), `schema.sql is missing ${idx}`);
  // CONCURRENTLY on every statement: a plain CREATE INDEX on a live table
  // blocks its writes for the length of the build.
  const statements = migration.split('\n').filter((l) => /^\s*CREATE INDEX/i.test(l));
  assert.ok(statements.every((l) => /CREATE INDEX CONCURRENTLY IF NOT EXISTS/i.test(l)), 'every statement must be CONCURRENTLY + IF NOT EXISTS');
  assert.doesNotMatch(migration.replace(/--.*$/gm, ''), /\bBEGIN\b|\bCOMMIT\b/i, 'CONCURRENTLY cannot run inside a transaction');
});
