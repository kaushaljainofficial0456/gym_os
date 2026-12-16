// ============================================================
// GYM OPERATIONS -- schema pieces that cannot live in database/schema.sql.
//
// docs/GYM_OPERATIONS.md (Person 3: waivers & contracts, class booking,
// multi-location, QR self-service). New TABLES live in schema.sql (CREATE
// TABLE IF NOT EXISTS, portable SQL); this module holds what is
// driver-specific, and is imported by scripts/init-db.js (every
// environment) and by the features' own tests, so a test database has
// exactly what a migrated production database has.
//
// Everything here is ADDITIVE and idempotent: running it twice is a no-op.
// Nothing here rewrites, backfills or drops existing data.
//
// FEATURE: GYM DOCUMENTS -- two integrity triggers.
//   1. A signature's evidence never changes. The only update a signature row
//      accepts is closing a VALID row: VALID -> SUPERSEDED (the member signed
//      again, or a new version needs re-signing) or VALID -> REVOKED (staff
//      revoked it, with a reason). A closed row accepts no update at all.
//   2. A published version's content never changes. A DRAFT is editable; a
//      PUBLISHED or SUPERSEDED version keeps its text/file/hash forever, and
//      its status can only move DRAFT -> PUBLISHED -> SUPERSEDED.
// The services never attempt these updates; the triggers make sure no other
// code path (a future route, a hand-run SQL fix) can do it silently either.
// Deletes are NOT blocked: rows still go when their member, gym or document
// is deleted (ON DELETE CASCADE), exactly like the rest of the schema.
// ============================================================

/** Tables this module's features own, children first (rollback order). */
export const GYM_DOCUMENT_TABLES = [
  'gym_document_renewals',
  'gym_document_signatures',
  'gym_document_assignments',
  'gym_document_versions',
  'gym_documents',
];

/** Signature columns that are evidence: fixed at signing. */
const SIGNATURE_EVIDENCE = [
  'id', 'org_id', 'document_id', 'version_id', 'version_number', 'client_id', 'user_id',
  'signer_name', 'signer_email', 'consent_text', 'content_sha256', 'signature_image',
  'signed_at', 'ip', 'user_agent', 'expires_at', 'evidence_sha256',
  'source', 'recorded_by',
];

// DESK SIGNING (health + documents integration, docs/GYM_OPERATIONS.md §14).
// A member can sign a gym document in person on the gym's device: the row
// records source = 'DESK' and the staff account that opened the form
// (recorded_by). Every member has an account (clients.user_id), so user_id
// stays required. Both columns are evidence (guarded above).
export const DOCUMENT_DESK_COLUMNS = [
  ['gym_document_signatures', 'source', `source TEXT NOT NULL DEFAULT 'MEMBER' CHECK (source IN ('MEMBER','DESK'))`],
  ['gym_document_signatures', 'recorded_by', 'recorded_by TEXT'],
];

/**
 * SQLite: drop NOT NULL from one column of an existing table, in place.
 * Removing a NOT NULL constraint can never make stored rows invalid, which
 * is why editing the stored CREATE statement is safe here (the same method
 * managerPortalSchema.js#widenUsersRoleSqlite uses, defensive mode lifted
 * for the one edit). Returns true when it changed something; a no-op once
 * applied. Refuses to guess when the column definition is not found.
 */
export function relaxNotNullSqlite(raw, table, column) {
  const cols = raw.prepare(`PRAGMA table_info(${table})`).all();
  const col = cols.find((c) => c.name === column);
  if (!col || !col.notnull) return false;
  const row = raw.prepare(`SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?`).get(table);
  const re = new RegExp(`(\\b${column}\\s+TEXT)\\s+NOT\\s+NULL`, 'i');
  const next = row.sql.replace(re, '$1');
  if (next === row.sql) throw new Error(`${table}.${column}: NOT NULL definition not found -- refusing to guess at the schema`);
  const version = raw.prepare('PRAGMA schema_version').get().schema_version;
  const defensive = typeof raw.enableDefensive === 'function';
  if (defensive) raw.enableDefensive(false);
  raw.exec('PRAGMA writable_schema = ON');
  try {
    raw.prepare(`UPDATE sqlite_schema SET sql = ? WHERE type = 'table' AND name = ?`).run(next, table);
    raw.exec(`PRAGMA schema_version = ${Number(version) + 1}`);
  } finally {
    raw.exec('PRAGMA writable_schema = OFF');
    if (defensive) raw.enableDefensive(true);
  }
  const ok = raw.prepare('PRAGMA integrity_check').get();
  if (Object.values(ok)[0] !== 'ok') throw new Error(`integrity_check failed after relaxing ${table}.${column}`);
  return true;
}

/** PostgreSQL: the same, idempotent (DROP NOT NULL on a nullable column is a no-op). */
export const relaxNotNullPg = (table, column) => `ALTER TABLE ${table} ALTER COLUMN ${column} DROP NOT NULL`;

/** Version columns frozen once a version leaves DRAFT. created_by,
 *  published_by and updated_at are deliberately absent: the first two are
 *  ON DELETE SET NULL (deleting a staff account must keep working). */
const VERSION_CONTENT = [
  'id', 'org_id', 'document_id', 'version_number', 'format', 'body_text', 'file_key',
  'file_name', 'file_size', 'content_sha256', 'requires_resign', 'change_note', 'published_at',
];

const changedSqlite = (cols) => cols.map((c) => `NEW.${c} IS NOT OLD.${c}`).join(' OR ');
const changedPg = (cols) => cols.map((c) => `NEW.${c} IS DISTINCT FROM OLD.${c}`).join(' OR ');

// One guard trigger per table; its statements run in order, so the most
// specific refusal (evidence / content) is the one reported.
export const GYM_DOCUMENTS_TRIGGERS_SQLITE = [
  `DROP TRIGGER IF EXISTS trg_gym_doc_sig_guard`,
  `CREATE TRIGGER trg_gym_doc_sig_guard BEFORE UPDATE ON gym_document_signatures
   FOR EACH ROW BEGIN
     SELECT RAISE(ABORT, 'gym_document_signatures: signed evidence cannot be changed') WHERE ${changedSqlite(SIGNATURE_EVIDENCE)};
     SELECT RAISE(ABORT, 'gym_document_signatures: only a VALID signature can be superseded or revoked')
      WHERE NOT (OLD.status = 'VALID' AND NEW.status IN ('SUPERSEDED','REVOKED'));
   END`,
  `DROP TRIGGER IF EXISTS trg_gym_doc_ver_guard`,
  `CREATE TRIGGER trg_gym_doc_ver_guard BEFORE UPDATE ON gym_document_versions
   FOR EACH ROW BEGIN
     SELECT RAISE(ABORT, 'gym_document_versions: a published version cannot be changed')
      WHERE OLD.status <> 'DRAFT' AND (${changedSqlite(VERSION_CONTENT)});
     SELECT RAISE(ABORT, 'gym_document_versions: invalid status change')
      WHERE NEW.status IS NOT OLD.status
        AND NOT ((OLD.status = 'DRAFT' AND NEW.status = 'PUBLISHED') OR (OLD.status = 'PUBLISHED' AND NEW.status = 'SUPERSEDED'));
   END`,
];

export const GYM_DOCUMENTS_TRIGGERS_PG = [
  `CREATE OR REPLACE FUNCTION gym_doc_signature_guard() RETURNS trigger AS $$
   BEGIN
     IF ${changedPg(SIGNATURE_EVIDENCE)} THEN
       RAISE EXCEPTION 'gym_document_signatures: signed evidence cannot be changed' USING ERRCODE = '23514';
     END IF;
     IF NOT (OLD.status = 'VALID' AND NEW.status IN ('SUPERSEDED','REVOKED')) THEN
       RAISE EXCEPTION 'gym_document_signatures: only a VALID signature can be superseded or revoked' USING ERRCODE = '23514';
     END IF;
     RETURN NEW;
   END $$ LANGUAGE plpgsql`,
  `DROP TRIGGER IF EXISTS trg_gym_doc_sig_guard ON gym_document_signatures`,
  `CREATE TRIGGER trg_gym_doc_sig_guard BEFORE UPDATE ON gym_document_signatures
   FOR EACH ROW EXECUTE FUNCTION gym_doc_signature_guard()`,
  `CREATE OR REPLACE FUNCTION gym_doc_version_guard() RETURNS trigger AS $$
   BEGIN
     IF OLD.status <> 'DRAFT' AND (${changedPg(VERSION_CONTENT)}) THEN
       RAISE EXCEPTION 'gym_document_versions: a published version cannot be changed' USING ERRCODE = '23514';
     END IF;
     IF NEW.status IS DISTINCT FROM OLD.status
        AND NOT ((OLD.status = 'DRAFT' AND NEW.status = 'PUBLISHED') OR (OLD.status = 'PUBLISHED' AND NEW.status = 'SUPERSEDED')) THEN
       RAISE EXCEPTION 'gym_document_versions: invalid status change' USING ERRCODE = '23514';
     END IF;
     RETURN NEW;
   END $$ LANGUAGE plpgsql`,
  `DROP TRIGGER IF EXISTS trg_gym_doc_ver_guard ON gym_document_versions`,
  `CREATE TRIGGER trg_gym_doc_ver_guard BEFORE UPDATE ON gym_document_versions
   FOR EACH ROW EXECUTE FUNCTION gym_doc_version_guard()`,
];

/**
 * ROLLBACK -- removes everything the documents feature added. DESTRUCTIVE:
 * it drops the tables and every row in them (and does not delete uploaded
 * PDFs from storage). Only for backing out a deploy before any gym has used
 * the feature; never run by init-db. Kept here, next to what it undoes, and
 * exercised by test/gymDocuments.test.js so it is known to work.
 */
export const GYM_DOCUMENTS_ROLLBACK_SQLITE = [
  `DROP TRIGGER IF EXISTS trg_gym_doc_sig_guard`,
  `DROP TRIGGER IF EXISTS trg_gym_doc_ver_guard`,
  ...GYM_DOCUMENT_TABLES.map((t) => `DROP TABLE IF EXISTS ${t}`),
];

export const GYM_DOCUMENTS_ROLLBACK_PG = [
  ...GYM_DOCUMENT_TABLES.map((t) => `DROP TABLE IF EXISTS ${t}`),
  `DROP FUNCTION IF EXISTS gym_doc_signature_guard()`,
  `DROP FUNCTION IF EXISTS gym_doc_version_guard()`,
];

// FEATURE: CLASS BOOKING -- no driver-specific pieces. Its four tables, the
// counters' CHECKs (booked_count <= capacity, waitlisted_count <=
// waitlist_capacity), the one-session-per-schedule-per-day UNIQUE and the
// partial unique index (one active booking per member per session) are all
// portable SQL in database/schema.sql. They ARE the concurrency guarantee:
// services/classes/bookings.js takes a seat with a conditional UPDATE the
// CHECK backs, and a double-tap hits the unique index.

/** Tables the class booking feature owns, children first (rollback order). */
export const CLASS_BOOKING_TABLES = [
  'class_bookings',
  'class_sessions',
  'class_schedules',
  'class_types',
];

/**
 * ROLLBACK for class booking. DESTRUCTIVE (drops every class, session and
 * booking). Same rules as the documents rollback: only to back out a deploy
 * before any gym has used the feature; never run by init-db; exercised by
 * test/classes.test.js. Identical on both drivers.
 */
export const CLASS_BOOKING_ROLLBACK = CLASS_BOOKING_TABLES.map((t) => `DROP TABLE IF EXISTS ${t}`);

// FEATURE: MULTI-LOCATION MEMBERSHIPS (docs/GYM_OPERATIONS.md §5.5). Its
// four tables are portable SQL in database/schema.sql; this module adds the
// three columns (all nullable, so every existing row keeps today's meaning)
// and two triggers on subscriptions.
//
//   clients.home_branch_id      the member's home branch. NULL = none yet.
//   packages.branch_access      the plan's rule: ALL, HOME (the member's home
//                               branch) or SELECTED (package_branches).
//                               NULL = never configured = every branch.
//   subscriptions.branch_access the plan's rule as it was when THIS
//                               membership was sold. NULL only on memberships
//                               that existed before this migration: they keep
//                               every branch (D5), and no backfill touches them.
//
// trg_sub_branch_snapshot copies the plan's rule onto every NEW membership,
// whichever code path inserts it (the Manager Portal's two sale routes, the
// owner workspace, online enrolment, a hand-run INSERT): a new membership can
// never end up with no saved rule and so with every branch by accident. A
// membership on a plan with no rule (or with no plan) gets 'ALL', written
// down. trg_sub_branch_guard refuses to clear a saved rule back to NULL.
//
// Concurrency (PostgreSQL): the snapshot reads the plan row FOR SHARE, and
// services/branches/branchAccess.js changes a plan's rule by updating that
// row FIRST, so a sale either sees the whole old rule or the whole new one,
// never the new rule with the old branch list.

/** [table, column, ddl], applied with ADD COLUMN when missing. */
export const MULTI_LOCATION_COLUMNS = [
  ['clients', 'home_branch_id', 'home_branch_id TEXT REFERENCES branches(id) ON DELETE SET NULL'],
  ['packages', 'branch_access', "branch_access TEXT CHECK (branch_access IN ('ALL','HOME','SELECTED'))"],
  ['subscriptions', 'branch_access', "branch_access TEXT CHECK (branch_access IN ('ALL','HOME','SELECTED'))"],
];

export const MULTI_LOCATION_INDEXES = [
  'CREATE INDEX IF NOT EXISTS idx_clients_home_branch ON clients(org_id, home_branch_id)',
];

/** Tables the multi-location feature owns, children first (rollback order). */
export const MULTI_LOCATION_TABLES = [
  'branch_transfer_requests',
  'manager_branch_scopes',
  'subscription_branches',
  'package_branches',
];

export const MULTI_LOCATION_TRIGGERS_SQLITE = [
  `DROP TRIGGER IF EXISTS trg_sub_branch_snapshot`,
  `CREATE TRIGGER trg_sub_branch_snapshot AFTER INSERT ON subscriptions
   FOR EACH ROW WHEN NEW.branch_access IS NULL BEGIN
     UPDATE subscriptions
        SET branch_access = COALESCE((SELECT p.branch_access FROM packages p WHERE p.id = NEW.package_id AND p.org_id = NEW.org_id), 'ALL')
      WHERE id = NEW.id;
     INSERT OR IGNORE INTO subscription_branches (org_id, subscription_id, branch_id)
       SELECT NEW.org_id, NEW.id, pb.branch_id
         FROM package_branches pb JOIN packages p ON p.id = pb.package_id
        WHERE pb.package_id = NEW.package_id AND p.org_id = NEW.org_id AND pb.org_id = NEW.org_id
          AND p.branch_access = 'SELECTED';
   END`,
  `DROP TRIGGER IF EXISTS trg_sub_branch_guard`,
  `CREATE TRIGGER trg_sub_branch_guard BEFORE UPDATE OF branch_access ON subscriptions
   FOR EACH ROW WHEN OLD.branch_access IS NOT NULL AND NEW.branch_access IS NULL BEGIN
     SELECT RAISE(ABORT, 'subscriptions: a saved branch rule cannot be cleared');
   END`,
];

export const MULTI_LOCATION_TRIGGERS_PG = [
  `CREATE OR REPLACE FUNCTION sub_branch_snapshot() RETURNS trigger AS $$
   DECLARE v_rule TEXT;
   BEGIN
     SELECT p.branch_access INTO v_rule FROM packages p
      WHERE p.id = NEW.package_id AND p.org_id = NEW.org_id FOR SHARE;
     v_rule := COALESCE(v_rule, 'ALL');
     UPDATE subscriptions SET branch_access = v_rule WHERE id = NEW.id;
     IF v_rule = 'SELECTED' THEN
       INSERT INTO subscription_branches (org_id, subscription_id, branch_id)
         SELECT NEW.org_id, NEW.id, pb.branch_id FROM package_branches pb
          WHERE pb.package_id = NEW.package_id AND pb.org_id = NEW.org_id
         ON CONFLICT DO NOTHING;
     END IF;
     RETURN NULL;
   END $$ LANGUAGE plpgsql`,
  `DROP TRIGGER IF EXISTS trg_sub_branch_snapshot ON subscriptions`,
  `CREATE TRIGGER trg_sub_branch_snapshot AFTER INSERT ON subscriptions
   FOR EACH ROW WHEN (NEW.branch_access IS NULL) EXECUTE FUNCTION sub_branch_snapshot()`,
  `CREATE OR REPLACE FUNCTION sub_branch_guard() RETURNS trigger AS $$
   BEGIN
     RAISE EXCEPTION 'subscriptions: a saved branch rule cannot be cleared' USING ERRCODE = '23514';
   END $$ LANGUAGE plpgsql`,
  `DROP TRIGGER IF EXISTS trg_sub_branch_guard ON subscriptions`,
  `CREATE TRIGGER trg_sub_branch_guard BEFORE UPDATE OF branch_access ON subscriptions
   FOR EACH ROW WHEN (OLD.branch_access IS NOT NULL AND NEW.branch_access IS NULL) EXECUTE FUNCTION sub_branch_guard()`,
];

/**
 * ROLLBACK for multi-location memberships. DESTRUCTIVE: drops the four
 * tables (plan branch lists, membership snapshots, manager scopes, transfer
 * requests) and the three columns (home branches, plan and membership
 * rules). Same rules as the other rollbacks: only to back out a deploy
 * before any gym has used the feature; never run by init-db; exercised by
 * test/branches.test.js. Triggers and indexes go first: SQLite refuses to
 * drop a column a trigger or an index names.
 */
export const MULTI_LOCATION_ROLLBACK_SQLITE = [
  `DROP TRIGGER IF EXISTS trg_sub_branch_snapshot`,
  `DROP TRIGGER IF EXISTS trg_sub_branch_guard`,
  `DROP INDEX IF EXISTS idx_clients_home_branch`,
  ...MULTI_LOCATION_TABLES.map((t) => `DROP TABLE IF EXISTS ${t}`),
  ...MULTI_LOCATION_COLUMNS.map(([t, c]) => `ALTER TABLE ${t} DROP COLUMN ${c}`),
];

export const MULTI_LOCATION_ROLLBACK_PG = [
  `DROP TRIGGER IF EXISTS trg_sub_branch_snapshot ON subscriptions`,
  `DROP TRIGGER IF EXISTS trg_sub_branch_guard ON subscriptions`,
  `DROP FUNCTION IF EXISTS sub_branch_snapshot()`,
  `DROP FUNCTION IF EXISTS sub_branch_guard()`,
  `DROP INDEX IF EXISTS idx_clients_home_branch`,
  ...MULTI_LOCATION_TABLES.map((t) => `DROP TABLE IF EXISTS ${t}`),
  ...MULTI_LOCATION_COLUMNS.map(([t, c]) => `ALTER TABLE ${t} DROP COLUMN IF EXISTS ${c}`),
];

// FEATURE: QR SELF-SERVICE CHECK-IN (docs/GYM_OPERATIONS.md §5.6). Its
// replay ledger (qr_token_uses) is portable SQL in database/schema.sql; this
// adds the owner's switch for member self check-in, OFF by default (D1: the
// self-service code stays disabled until the owner turns it on).
export const QR_CHECKIN_COLUMNS = [
  ['gym_settings', 'qr_self_checkin_enabled', 'qr_self_checkin_enabled INTEGER NOT NULL DEFAULT 0'],
];
export const QR_CHECKIN_TABLES = ['checkin_displays', 'qr_token_uses'];

/**
 * ROLLBACK for QR check-in. Drops the replay ledger (history of code uses
 * only; check-ins themselves live in attendance and access_events and are
 * untouched) and the switch. Never run by init-db; tested in
 * test/checkins.test.js.
 */
export const QR_CHECKIN_ROLLBACK_SQLITE = [
  ...QR_CHECKIN_TABLES.map((t) => `DROP TABLE IF EXISTS ${t}`),
  ...QR_CHECKIN_COLUMNS.map(([t, c]) => `ALTER TABLE ${t} DROP COLUMN ${c}`),
];
export const QR_CHECKIN_ROLLBACK_PG = [
  ...QR_CHECKIN_TABLES.map((t) => `DROP TABLE IF EXISTS ${t}`),
  ...QR_CHECKIN_COLUMNS.map(([t, c]) => `ALTER TABLE ${t} DROP COLUMN IF EXISTS ${c}`),
];

// ATTENDANCE: ONE ROW PER MEMBER PER DAY (audit fix). The attendance table
// never had a unique key, so two check-ins racing could write two rows for
// the same member and day. services/attendance/memberAttendance.js now locks
// the member and inserts ON CONFLICT DO NOTHING; this index is the database
// backstop. It is created ONLY when the existing data has no duplicates:
// existing rows are never merged or deleted by a migration. If a gym's data
// already holds duplicates, init-db prints how many and skips the index
// (check-ins stay safe through the lock); docs/GYM_OPERATIONS.md §13.9 has
// the read-only query to find them and how to clean them up by hand before
// re-running init-db.
export const ATTENDANCE_UNIQUE_INDEX = 'CREATE UNIQUE INDEX IF NOT EXISTS uq_attendance_member_day ON attendance(org_id, client_id, date)';
export const ATTENDANCE_DUPLICATES_SQL =
  'SELECT COUNT(*) AS n FROM (SELECT org_id, client_id, date FROM attendance GROUP BY org_id, client_id, date HAVING COUNT(*) > 1) d';
export const ATTENDANCE_UNIQUE_ROLLBACK = 'DROP INDEX IF EXISTS uq_attendance_member_day';
const dupWarning = (n) => `[init-db] attendance: ${n} member-day(s) already have more than one row; ` +
  'the unique index uq_attendance_member_day was NOT created (no data was changed). ' +
  'Check-ins are still protected by row locking. See docs/GYM_OPERATIONS.md §13.9.';
const isUniqueViolation = (e) => e?.code === '23505' || /UNIQUE constraint failed|could not create unique index/i.test(String(e?.message || ''));

/** SQLite: returns { created, duplicates }. */
export function ensureAttendanceUniqueSqlite(raw, log = console.warn) {
  const n = Number(raw.prepare(ATTENDANCE_DUPLICATES_SQL).get()?.n || 0);
  if (n > 0) { log(dupWarning(n)); return { created: false, duplicates: n }; }
  try { raw.exec(ATTENDANCE_UNIQUE_INDEX); } catch (e) { if (!isUniqueViolation(e)) throw e; log(dupWarning('some')); return { created: false, duplicates: null }; }
  return { created: true, duplicates: 0 };
}

/**
 * PostgreSQL: returns { created, duplicates }. The count may read 0 for a
 * role that RLS limits; the CREATE then still refuses duplicates (index
 * builds see every row), which is caught and reported the same way.
 */
export async function ensureAttendanceUniquePg(query, log = console.warn) {
  const r = await query(ATTENDANCE_DUPLICATES_SQL);
  const n = Number((r?.rows ? r.rows[0] : Array.isArray(r) ? r[0] : null)?.n || 0);
  if (n > 0) { log(dupWarning(n)); return { created: false, duplicates: n }; }
  try { await query(ATTENDANCE_UNIQUE_INDEX); } catch (e) { if (!isUniqueViolation(e)) throw e; log(dupWarning('some')); return { created: false, duplicates: null }; }
  return { created: true, duplicates: 0 };
}

/** Apply everything to a node:sqlite database (dev DB or a test DB). */
export function applyGymOperationsSqlite(raw) {
  const has = (t, c) => raw.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c);
  // Desk signing columns first: the guard trigger below names them.
  for (const [t, c, ddl] of DOCUMENT_DESK_COLUMNS) if (!has(t, c)) raw.exec(`ALTER TABLE ${t} ADD COLUMN ${ddl}`);
  for (const s of GYM_DOCUMENTS_TRIGGERS_SQLITE) raw.exec(s);
  for (const [t, c, ddl] of MULTI_LOCATION_COLUMNS) if (!has(t, c)) raw.exec(`ALTER TABLE ${t} ADD COLUMN ${ddl}`);
  for (const s of MULTI_LOCATION_INDEXES) raw.exec(s);
  for (const s of MULTI_LOCATION_TRIGGERS_SQLITE) raw.exec(s);
  for (const [t, c, ddl] of QR_CHECKIN_COLUMNS) if (!has(t, c)) raw.exec(`ALTER TABLE ${t} ADD COLUMN ${ddl}`);
  ensureAttendanceUniqueSqlite(raw);
}

/** Apply everything through a pg pool/client (`query(sql)`). */
export async function applyGymOperationsPg(query) {
  for (const [t, , ddl] of DOCUMENT_DESK_COLUMNS) await query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS ${ddl}`);
  for (const s of GYM_DOCUMENTS_TRIGGERS_PG) await query(s);
  for (const [t, , ddl] of MULTI_LOCATION_COLUMNS) await query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS ${ddl}`);
  for (const s of MULTI_LOCATION_INDEXES) await query(s);
  for (const s of MULTI_LOCATION_TRIGGERS_PG) await query(s);
  for (const [t, , ddl] of QR_CHECKIN_COLUMNS) await query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS ${ddl}`);
  await ensureAttendanceUniquePg(query);
}
