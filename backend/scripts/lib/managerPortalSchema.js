// ============================================================
// MANAGER PORTAL -- schema changes, in one place.
//
// Imported by scripts/init-db.js (every environment) and by the manager
// portal's own tests, so the columns a test database has are exactly the
// columns a migrated production database has -- not a hand-copied list
// that drifts.
//
// Everything here is ADDITIVE and idempotent:
//   * new columns only (never a rename, a drop or a rewrite of data);
//   * new tables live in database/schema.sql (CREATE TABLE IF NOT EXISTS);
//   * one constraint is WIDENED -- users.role gains 'MANAGER' -- and that
//     is the only change to an existing constraint (see widenUsersRole*).
//
// WHY users.role GAINS 'MANAGER' (rather than living only in
// gym_memberships, which is where MANAGER/STAFF were first introduced):
// a manager the owner provisions has no other identity at the gym. Their
// account needs SOME primary role, and every one of the four that existed
// grants something a manager must not have -- TRAINER passes every
// requireRole('GYM_OWNER','TRAINER') gate in the product, CLIENT puts them
// in the member app, GYM_OWNER is the owner. A role no existing
// requireRole() lists is denied by every existing route by default, which
// is exactly the posture a new staff role should start from. The per-gym
// role and permissions still live in gym_memberships, as designed.
// ============================================================
import { relaxNotNullSqlite, relaxNotNullPg } from './gymOperationsSchema.js';

/** [table, column, ddl] -- same shape as init-db.js's MIGRATIONS list. */
export const MANAGER_PORTAL_COLUMNS = [
  // Per-manager permissions (JSON array of keys, see
  // services/manager/permissions.js). NULL = the default manager set.
  ['gym_memberships', 'permissions_json', `permissions_json TEXT`],
  ['gym_memberships', 'invited_by', `invited_by TEXT`],

  // Ask members for the health declaration and waiver in their own app
  // (services/manager/healthDeclaration.js). Off until the owner turns it
  // on, so no existing member is suddenly shown a new form.
  ['gym_settings', 'health_form_in_app', `health_form_in_app INTEGER NOT NULL DEFAULT 0`],

  // Membership plans: a flexible duration (count + unit) instead of a fixed
  // number of days, so "3 months" ends on the same calendar day three
  // months later rather than after 90 days. period_days stays, filled with
  // the nearest day count, so every existing reader keeps working.
  ['packages', 'status', `status TEXT NOT NULL DEFAULT 'active'`],
  ['packages', 'description', `description TEXT`],
  ['packages', 'duration_count', `duration_count INTEGER`],
  ['packages', 'duration_unit', `duration_unit TEXT`],
  ['packages', 'created_at', `created_at TEXT`],
  ['packages', 'updated_at', `updated_at TEXT`],

  // A membership (subscriptions row) records how its price was arrived at.
  // `amount` stays what it always was to every existing reader -- the
  // amount the member owes for this membership -- and is now the FINAL
  // payable (list_price - discount_amount). What has been paid and what is
  // outstanding are DERIVED from payments and adjustments, never stored,
  // so they cannot drift from the money actually recorded.
  ['subscriptions', 'lifecycle_status', `lifecycle_status TEXT CHECK (lifecycle_status IN ('PENDING_PAYMENT','ACTIVE','PAUSED','SUSPENDED','EXPIRED','CANCELLED','REFUND_PENDING','REFUNDED','TRANSFERRED'))`],
  ['subscriptions', 'list_price', `list_price REAL`],
  ['subscriptions', 'discount_amount', `discount_amount REAL NOT NULL DEFAULT 0`],
  ['subscriptions', 'kind', `kind TEXT`], // NEW | RENEWAL | UPGRADE | DOWNGRADE | CHANGE
  ['subscriptions', 'previous_subscription_id', `previous_subscription_id TEXT`],
  ['subscriptions', 'created_by', `created_by TEXT`],
  ['subscriptions', 'created_at', `created_at TEXT`],
  ['subscriptions', 'notes', `notes TEXT`],
  ['subscriptions', 'paused_at', `paused_at TEXT`],
  ['subscriptions', 'idempotency_key', `idempotency_key TEXT`],

  // Who recorded a desk payment, and what they wrote down. A row with
  // recorded_by set was entered by a person; nothing verified it.
  ['payments', 'recorded_by', `recorded_by TEXT`],
  ['payments', 'reference', `reference TEXT`],
  ['payments', 'notes', `notes TEXT`],
  ['payments', 'created_at', `created_at TEXT`],
  ['payments', 'idempotency_key', `idempotency_key TEXT`],

  // Member details a gym's front desk collects. All optional.
  ['clients', 'date_of_birth', `date_of_birth TEXT`],
  ['clients', 'address', `address TEXT`],
  ['clients', 'emergency_contact_name', `emergency_contact_name TEXT`],
  ['clients', 'emergency_contact_phone', `emergency_contact_phone TEXT`],
  ['clients', 'referral_source', `referral_source TEXT`],
  ['clients', 'registration_notes', `registration_notes TEXT`],
  ['clients', 'registered_by', `registered_by TEXT`],

  // The gym's rule for when an unpaid membership counts as active:
  //   ON_CREATE        active from its start date, dues or not (credit)
  //   ON_ANY_PAYMENT   pending until some money is received
  //   ON_FULL_PAYMENT  pending until it is paid in full
  ['gym_settings', 'membership_activation', `membership_activation TEXT NOT NULL DEFAULT 'ON_CREATE'`],
];

/** Indexes over the columns above -- created AFTER the columns exist. */
export const MANAGER_PORTAL_INDEXES = [
  // One registration / one payment per idempotency key, per gym: a double
  // submit or a retried request lands on the first row instead of a second.
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_subs_idem ON subscriptions(org_id, idempotency_key) WHERE idempotency_key IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_payments_idem ON payments(org_id, idempotency_key) WHERE idempotency_key IS NOT NULL`,
  `CREATE INDEX IF NOT EXISTS idx_subs_client ON subscriptions(client_id, start_date)`,
  `CREATE INDEX IF NOT EXISTS idx_payments_sub ON payments(subscription_id)`,
  `CREATE INDEX IF NOT EXISTS idx_payments_client ON payments(client_id, paid_at)`,
  `CREATE INDEX IF NOT EXISTS idx_packages_org ON packages(org_id, status)`,
];

const ROLES = `'SUPER_ADMIN','GYM_OWNER','TRAINER','CLIENT','MANAGER'`;

/**
 * SQLite cannot ALTER a CHECK constraint. The documented way to change
 * one without rebuilding the table (sqlite.org/lang_altertable.html, "ALTER
 * TABLE ... making other kinds of table schema changes") is to edit the
 * stored CREATE statement under writable_schema and bump schema_version.
 * Safe here because the change only WIDENS the allowed set -- every row
 * already in the table satisfies the new constraint.
 * Returns true when it changed something.
 */
export function widenUsersRoleSqlite(raw) {
  const row = raw.prepare(`SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'users'`).get();
  if (!row || /'MANAGER'/.test(row.sql)) return false;
  const next = row.sql.replace(
    /role\s+TEXT\s+NOT\s+NULL\s+CHECK\s*\(\s*role\s+IN\s*\(([^)]*)\)\s*\)/i,
    `role          TEXT NOT NULL CHECK (role IN (${ROLES}))`);
  if (next === row.sql) throw new Error('users.role CHECK not found -- refusing to guess at the schema');
  const version = raw.prepare('PRAGMA schema_version').get().schema_version;
  // node:sqlite opens databases in DEFENSIVE mode, which ignores
  // writable_schema: on any database created before the Manager Portal the
  // UPDATE below failed with "table sqlite_master may not be modified" and
  // db:init stopped half-way. Defensive mode is lifted for this one edit only.
  const defensive = typeof raw.enableDefensive === 'function';
  if (defensive) raw.enableDefensive(false);
  raw.exec('PRAGMA writable_schema = ON');
  try {
    raw.prepare(`UPDATE sqlite_schema SET sql = ? WHERE type = 'table' AND name = 'users'`).run(next);
    raw.exec(`PRAGMA schema_version = ${Number(version) + 1}`);
  } finally {
    raw.exec('PRAGMA writable_schema = OFF');
    if (defensive) raw.enableDefensive(true);
  }
  const ok = raw.prepare('PRAGMA integrity_check').get();
  if (Object.values(ok)[0] !== 'ok') throw new Error('integrity_check failed after widening users.role');
  return true;
}

/** PostgreSQL: replace whichever CHECK on users mentions role and lacks
 *  MANAGER. Idempotent; a no-op once applied. */
export const WIDEN_USERS_ROLE_PG = `
DO $$
DECLARE c text;
BEGIN
  SELECT conname INTO c FROM pg_constraint
   WHERE conrelid = 'users'::regclass AND contype = 'c'
     AND pg_get_constraintdef(oid) ILIKE '%role%'
     AND pg_get_constraintdef(oid) NOT ILIKE '%MANAGER%'
   LIMIT 1;
  IF c IS NOT NULL THEN
    EXECUTE format('ALTER TABLE users DROP CONSTRAINT %I', c);
    ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN (${ROLES}));
  END IF;
END $$;`;

// HEALTH DECLARATION + GYM DOCUMENTS (docs/GYM_OPERATIONS.md §14). The
// liability waiver moved out of the declaration into Person 3's document
// system: a declaration now stores what the member attested to, and the
// gym's waiver is a gym document named by health_waiver_document_id.
// Rows written before this (waiver_version / waiver_text set) are KEPT AS
// THEY ARE, so those two columns become optional rather than being dropped.
export const HEALTH_CONSENT_COLUMNS = [
  ['health_declarations', 'attestation_version', 'attestation_version TEXT'],
  ['health_declarations', 'attestation_text', 'attestation_text TEXT'],
  ['gym_settings', 'health_waiver_document_id', 'health_waiver_document_id TEXT'],
];
export const HEALTH_LEGACY_NULLABLE = [['health_declarations', 'waiver_version'], ['health_declarations', 'waiver_text']];

/** Apply everything to a node:sqlite database (dev DB or a test DB). */
export function applyManagerPortalSqlite(raw) {
  const has = (t, c) => raw.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c);
  for (const [t, c, ddl] of MANAGER_PORTAL_COLUMNS) if (!has(t, c)) raw.exec(`ALTER TABLE ${t} ADD COLUMN ${ddl}`);
  for (const s of MANAGER_PORTAL_INDEXES) raw.exec(s);
  widenUsersRoleSqlite(raw);
  for (const [t, c, ddl] of HEALTH_CONSENT_COLUMNS) if (!has(t, c)) raw.exec(`ALTER TABLE ${t} ADD COLUMN ${ddl}`);
  for (const [t, c] of HEALTH_LEGACY_NULLABLE) relaxNotNullSqlite(raw, t, c);
}

/** Apply everything through a pg pool/client (`query(sql)`). */
export async function applyManagerPortalPg(query) {
  for (const [t, , ddl] of MANAGER_PORTAL_COLUMNS) await query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS ${ddl}`);
  for (const s of MANAGER_PORTAL_INDEXES) await query(s);
  await query(WIDEN_USERS_ROLE_PG);
  for (const [t, , ddl] of HEALTH_CONSENT_COLUMNS) await query(`ALTER TABLE ${t} ADD COLUMN IF NOT EXISTS ${ddl}`);
  for (const [t, c] of HEALTH_LEGACY_NULLABLE) await query(relaxNotNullPg(t, c));
}
