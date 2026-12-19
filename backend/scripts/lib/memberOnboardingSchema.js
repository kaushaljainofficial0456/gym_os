// ============================================================
// EXISTING-MEMBER ONBOARDING -- schema changes, in one place.
//
// Imported by scripts/init-db.js (every environment) and by the onboarding
// tests, so a test database has exactly the columns a migrated production
// database has.
//
// ADDITIVE ONLY: new nullable columns on `clients`, new indexes. The new
// tables (member_import_batches, member_import_rows, member_invites,
// gym_setup_progress) live in database/schema.sql as CREATE TABLE IF NOT
// EXISTS, and their row-level-security policies in database/rls.sql.
//
// WHY A MEMBER CAN EXIST WITHOUT A users ROW. clients.user_id has always
// been nullable. A member the gym imports is a real member of the gym --
// memberships, payments, check-ins, dues -- but NOT a login account: nobody
// has proven they own the email or phone the gym typed. Their name, phone
// and email are kept on the clients row (display_name/phone/email) until
// they claim the record through a single-use invite and the emailed
// 6-digit code; only then is a users row created, verified, and linked to
// this same clients row (never a second member).
// ============================================================

export const MEMBER_ONBOARDING_COLUMNS = [
  // Identity the GYM holds for a member who has no Barbell account yet.
  // Once the member claims the record, users.name/email/phone are theirs
  // and these stay as the gym's original copy (never shown over them).
  ['clients', 'display_name', `display_name TEXT`],
  ['clients', 'phone', `phone TEXT`],
  ['clients', 'email', `email TEXT`],
  // Which import row created this member: a retried import finds it here
  // instead of creating the member again (unique index below).
  ['clients', 'import_row_id', `import_row_id TEXT`],
  // The member said "no thanks" to joining Barbell. The gym keeps managing
  // them exactly as before; the desk just stops being nudged to invite.
  ['clients', 'onboarding_declined_at', `onboarding_declined_at TEXT`],
  // Added after member_invites first shipped: a database made by the first
  // version of this feature has the table without it.
  ['member_invites', 'purpose', `purpose TEXT NOT NULL DEFAULT 'claim'`],
];

export const MEMBER_ONBOARDING_INDEXES = [
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_clients_import_row ON clients(import_row_id) WHERE import_row_id IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_clients_org_email ON clients(org_id, email)`,
  `CREATE INDEX IF NOT EXISTS idx_clients_org_phone ON clients(org_id, phone)`,
];

/** Apply to a node:sqlite database (dev DB or a test DB). */
export function applyMemberOnboardingSqlite(raw) {
  const has = (t, c) => raw.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c);
  for (const [t, c, ddl] of MEMBER_ONBOARDING_COLUMNS) if (!has(t, c)) raw.exec(`ALTER TABLE ${t} ADD COLUMN ${ddl}`);
  for (const s of MEMBER_ONBOARDING_INDEXES) raw.exec(s);
}

/** Apply through a pg pool/client (`query(sql)`). */
export async function applyMemberOnboardingPg(query) {
  for (const [t, , ddl] of MEMBER_ONBOARDING_COLUMNS) await query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS ${ddl}`);
  for (const s of MEMBER_ONBOARDING_INDEXES) await query(s);
}
