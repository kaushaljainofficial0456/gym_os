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
];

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

/** Apply everything to a node:sqlite database (dev DB or a test DB). */
export function applyGymOperationsSqlite(raw) {
  for (const s of GYM_DOCUMENTS_TRIGGERS_SQLITE) raw.exec(s);
}

/** Apply everything through a pg pool/client (`query(sql)`). */
export async function applyGymOperationsPg(query) {
  for (const s of GYM_DOCUMENTS_TRIGGERS_PG) await query(s);
}
