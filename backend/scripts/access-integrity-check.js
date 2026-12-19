// ============================================================
// ACCESS-CONTROL INTEGRITY CHECK -- read-only.
//
//   npm run db:access-check     (node backend/scripts/access-integrity-check.js)
//
// Run it against a database BEFORE `npm run db:init` to see whether the
// access unique indexes (scripts/lib/accessIntegritySchema.js) can be
// created there, and afterwards to see that they were. It also counts the
// rows those indexes and the ingest fixes exist to prevent, so an operator
// can see what an existing database already holds -- including events
// stuck ERROR or PENDING, which the retry (services/access/ingest.js)
// picks up once db:init has run.
//
// IT NEVER WRITES. On PostgreSQL every statement runs in a READ ONLY
// transaction (the server refuses any write); on SQLite the file is opened
// read-only. Nothing is fixed, closed or deleted -- it reports.
//
// Uses DATABASE_URL (PostgreSQL) when set, else the SQLite dev database.
// Prints counts and gym (org) ids only: no names, no member details.
//
// EXIT CODES
//   0  every index present, or creatable, and nothing found
//   2  something was found (listed above the exit)
//   1  the check could not run (unreachable database, missing file)
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from '../src/config.js';
import { ACCESS_INTEGRITY_INDEXES } from './lib/accessIntegritySchema.js';
import { readIdentity, describe } from './lib/dbTarget.js';
import { PROCESSING_LEASE_MS } from '../src/services/access/ingest.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/* What is counted, beyond the indexes. Each runs on both engines. */
export const ACCESS_INTEGRITY_FINDINGS = [
  {
    key: 'provider_less_duplicate_events',
    label: 'events with no provider stored more than once under the same event id',
    note: 'stored before provider-less dedup existed; new copies are now refused. Kept as history -- nothing to do',
    sql: `SELECT org_id, COUNT(*) AS n FROM (
            SELECT org_id, external_event_id FROM access_events
             WHERE provider_id IS NULL AND external_event_id IS NOT NULL
             GROUP BY org_id, external_event_id HAVING COUNT(*) > 1) d
           GROUP BY org_id`,
  },
  {
    key: 'stuck_events',
    label: 'events whose processing failed (ERROR) or never finished (PENDING past the lease)',
    note: 'once db:init has added the retry columns, redelivery and the maintenance tick retry those received in the last 24 h; older ones are for review in the access queue',
    // Existing columns only, so this also runs before db:init.
    sql: (now) => `SELECT org_id, COUNT(*) AS n FROM access_events
                    WHERE processing_status = 'ERROR'
                       OR (processing_status = 'PENDING' AND received_at < '${new Date(now.getTime() - PROCESSING_LEASE_MS).toISOString()}')
                    GROUP BY org_id`,
  },
];

/** Run every check through `query(sql) -> rows`. Pure: no output, no writes. */
export async function runAccessIntegrityCheck(query, { indexExists, now = new Date() }) {
  const indexes = [];
  for (const ix of ACCESS_INTEGRITY_INDEXES) {
    const present = await indexExists(ix.name);
    const dups = await query(ix.duplicates);
    const byOrg = {};
    for (const r of dups) byOrg[r.org_id] = (byOrg[r.org_id] || 0) + 1;
    indexes.push({ name: ix.name, present, duplicates: dups.length, byOrg, message: dups.length ? ix.describe(dups.length) : null, remedy: ix.remedy });
  }
  const findings = [];
  for (const f of ACCESS_INTEGRITY_FINDINGS) {
    const rows = await query(typeof f.sql === 'function' ? f.sql(now) : f.sql);
    const byOrg = Object.fromEntries(rows.map((r) => [r.org_id, Number(r.n)]));
    findings.push({ key: f.key, label: f.label, note: f.note, total: Object.values(byOrg).reduce((a, b) => a + b, 0), byOrg });
  }
  const clean = indexes.every((i) => i.duplicates === 0) && findings.every((f) => f.total === 0);
  return { indexes, findings, clean };
}

export function formatReport({ indexes, findings, clean }) {
  const lines = [];
  for (const i of indexes) {
    if (i.duplicates) {
      lines.push(`FOUND  ${i.name}: ${i.present ? 'present, yet ' : 'cannot be created -- '}${i.message}.`);
      for (const [org, n] of Object.entries(i.byOrg)) lines.push(`         gym ${org}: ${n}`);
      lines.push(`         ${i.remedy}.`);
    } else {
      lines.push(`ok     ${i.name}: ${i.present ? 'present' : 'not yet created; db:init can create it (no conflicting rows)'}`);
    }
  }
  for (const f of findings) {
    if (!f.total) { lines.push(`ok     ${f.label}: none`); continue; }
    lines.push(`FOUND  ${f.label}: ${f.total}`);
    for (const [org, n] of Object.entries(f.byOrg)) lines.push(`         gym ${org}: ${n}`);
    lines.push(`         ${f.note}.`);
  }
  lines.push(clean ? 'Result: clean.' : 'Result: findings above. Nothing was changed.');
  return lines;
}

async function main() {
  if (config.databaseUrl) {
    const { default: pg } = await import('pg');
    const client = new pg.Client({ connectionString: config.databaseUrl });
    try { await client.connect(); } catch (e) {
      console.error(`[access-check] could not reach the database (${e.code || e.message}).`);
      return 1;
    }
    try {
      // Every later statement is its own READ ONLY transaction: the server
      // itself refuses a write, whatever this script does.
      await client.query('SET SESSION CHARACTERISTICS AS TRANSACTION READ ONLY');
      const q = async (sql) => (await client.query(sql)).rows;
      console.log(`[access-check] ${describe(await readIdentity((s, v) => client.query(s, v)))} (read-only)`);
      const report = await runAccessIntegrityCheck(q, {
        indexExists: async (name) => (await q(`SELECT to_regclass('${name}') IS NOT NULL AS present`))[0].present,
      });
      for (const line of formatReport(report)) console.log(line);
      return report.clean ? 0 : 2;
    } finally {
      await client.end();
    }
  }
  const dbPath = path.resolve(root, config.sqlitePath);
  if (!fs.existsSync(dbPath)) {
    console.error(`[access-check] no SQLite database at ${dbPath}`);
    return 1;
  }
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(dbPath, { readOnly: true });
  try {
    console.log(`[access-check] SQLite ${dbPath} (read-only)`);
    if (!raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'access_events'").get()) {
      console.error('[access-check] this database has no access tables; run db:init first.');
      return 1;
    }
    const q = async (sql) => raw.prepare(sql).all();
    const report = await runAccessIntegrityCheck(q, {
      indexExists: async (name) => !!raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(name),
    });
    for (const line of formatReport(report)) console.log(line);
    return report.clean ? 0 : 2;
  } finally {
    raw.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code), (e) => { console.error('[access-check] failed:', e?.message || e); process.exit(1); });
}
