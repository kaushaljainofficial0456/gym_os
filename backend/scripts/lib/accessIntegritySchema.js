// ============================================================
// ACCESS CONTROL -- unique indexes that existing data could refuse.
//
// Imported by scripts/init-db.js (both engines), by the read-only
// scripts/access-integrity-check.js, and by the access tests, so a test
// database carries exactly the indexes a migrated database carries.
//
// WHY THESE ARE NOT IN database/schema.sql
// ----------------------------------------
// init-db.js re-runs the whole of schema.sql against existing databases
// on every run -- on PostgreSQL as ONE query. A CREATE UNIQUE INDEX there
// fails on a database that already holds rows the index forbids, and that
// one failure would abort the entire schema step for every table. So each
// index here is created only after a check that no row would violate it.
//
// WHAT HAPPENS WHEN THE CHECK FINDS DUPLICATES
// --------------------------------------------
// The index is SKIPPED and reported; no row is changed, closed or deleted.
// The code works without the index, exactly as it did before it existed.
// Re-run `npm run db:init` once the duplicates are resolved (for open
// visits, the stale-visit sweep closes them on its own -- see `remedy`).
//
// ROLLBACK: DROP INDEX IF EXISTS <name>; nothing else depends on them.
// ============================================================

export const ACCESS_INTEGRITY_INDEXES = [
  {
    /* ONE OPEN VISIT PER MEMBER AT A GYM WITHOUT BRANCHES.
       idx_presence_one_open is (org_id, branch_id, user_id) WHERE OPEN, and
       NULLs are distinct in a unique index on both SQLite and PostgreSQL --
       so a single-branch gym (branch_id NULL) had no such guarantee, and
       simultaneous entries could open several visits for one member. This
       covers exactly the rows that index cannot. presence.enter() already
       treats a unique violation as "a concurrent entry won the race". */
    name: 'idx_presence_one_open_no_branch',
    table: 'gym_presence_sessions',
    ddl: `CREATE UNIQUE INDEX IF NOT EXISTS idx_presence_one_open_no_branch
            ON gym_presence_sessions(org_id, user_id) WHERE status = 'OPEN' AND branch_id IS NULL`,
    // user_id IS NOT NULL: NULLs never conflict in the index either.
    duplicates: `SELECT org_id, user_id, COUNT(*) AS n FROM gym_presence_sessions
                  WHERE status = 'OPEN' AND branch_id IS NULL AND user_id IS NOT NULL
                  GROUP BY org_id, user_id HAVING COUNT(*) > 1`,
    describe: (n) => `${n} member${n === 1 ? ' has' : 's have'} more than one open visit at a gym without branches`,
    remedy: 'the stale-visit sweep closes visits left open past the gym\'s auto-close hours (default 12); run db:init again after that',
  },
];

const isUniqueViolation = (e) => e?.code === '23505' || /UNIQUE constraint failed|duplicate key|could not create unique index/i.test(String(e?.message || ''));

/**
 * node:sqlite (dev database or a test database).
 * @returns {{ name, status: 'present'|'created'|'skipped', duplicates?: number, message?: string }[]}
 */
export function applyAccessIntegritySqlite(raw) {
  const report = [];
  for (const ix of ACCESS_INTEGRITY_INDEXES) {
    if (raw.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(ix.name)) {
      report.push({ name: ix.name, status: 'present' });
      continue;
    }
    const dups = raw.prepare(ix.duplicates).all();
    if (dups.length) {
      report.push({ name: ix.name, status: 'skipped', duplicates: dups.length, message: `${ix.describe(dups.length)}; ${ix.remedy}` });
      continue;
    }
    try {
      raw.exec(ix.ddl);
      report.push({ name: ix.name, status: 'created' });
    } catch (e) {
      // A duplicate written between the check and the build.
      if (!isUniqueViolation(e)) throw e;
      report.push({ name: ix.name, status: 'skipped', duplicates: null, message: `${ix.describe(1)} (written during the migration); ${ix.remedy}` });
    }
  }
  return report;
}

/**
 * PostgreSQL, through `query(sql)` returning { rows } (a pg Pool or Client).
 * The index is built with a plain CREATE INDEX, not CONCURRENTLY: a failed
 * CONCURRENTLY build leaves an INVALID index behind that IF NOT EXISTS then
 * treats as present. The plain build holds a SHARE lock on the table for
 * its duration (writes wait); this one is partial, over open visits only.
 */
export async function applyAccessIntegrityPg(query) {
  const report = [];
  for (const ix of ACCESS_INTEGRITY_INDEXES) {
    // to_regclass resolves through search_path, as the CREATE does. The
    // name is a constant of this module, never input.
    const found = await query(`SELECT to_regclass('${ix.name}') IS NOT NULL AS present`);
    if (found.rows[0]?.present) {
      report.push({ name: ix.name, status: 'present' });
      continue;
    }
    const dups = (await query(ix.duplicates)).rows;
    if (dups.length) {
      report.push({ name: ix.name, status: 'skipped', duplicates: dups.length, message: `${ix.describe(dups.length)}; ${ix.remedy}` });
      continue;
    }
    try {
      await query(ix.ddl);
      report.push({ name: ix.name, status: 'created' });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      report.push({ name: ix.name, status: 'skipped', duplicates: null, message: `${ix.describe(1)} (written during the migration); ${ix.remedy}` });
    }
  }
  return report;
}

/** One line per index, for init-db's output. */
export function formatAccessIntegrityReport(report) {
  return report.map((r) => (r.status === 'skipped'
    ? `[db:init] WARNING: ${r.name} NOT created -- ${r.message}. No rows were changed. Details: npm run db:access-check`
    : `[db:init] ${r.name}: ${r.status}`));
}
