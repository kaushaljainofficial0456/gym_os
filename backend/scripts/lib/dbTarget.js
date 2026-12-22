// ============================================================
// WHICH DATABASE IS THIS? -- migration and deploy target guard.
//
// The failure this prevents: a schema migration, or a preview build, run
// against the production database because one DATABASE_URL looked like
// another. Neon branches share a host pattern, Vercel variables can be
// scoped to several environments at once, and nothing in a connection
// string says "production".
//
// A database is LABELLED once, by a person, with the environment it serves:
//
//   npm run db:init -- --target=production     (or preview, staging, ...)
//
// The label lives in the one-row table deployment_target together with the
// Neon timeline id it was written on. Neon branches copied from production
// copy the table too, so the timeline is what makes a label trustworthy: a
// label whose timeline is not this database's is a COPY and is ignored (and
// overwritten by the next labelled migration on that branch).
//
//   db:init  (scripts/init-db.js), on PostgreSQL:
//     - refused inside Vercel (a build or function): migrations are run by a
//       person, explicitly, never as a side effect of a deploy;
//     - refused with a role that does not own the schema (the restricted
//       runtime role must not run DDL);
//     - against a non-local database, refused without --target, and refused
//       when the database is labelled for a different environment.
//   db:check (the Vercel build step):
//     - a Preview build whose database is labelled production fails, and so
//       does a Production build whose database is labelled anything else.
//
// Local databases (localhost / 127.0.0.1 / ::1: dev and CI) need no label.
// Nothing here prints a connection string, host or password.
// ============================================================

export const LABEL_TABLE = 'deployment_target';
export const TARGET_RE = /^[a-z][a-z0-9-]{1,31}$/;

export const LABEL_DDL = `CREATE TABLE IF NOT EXISTS ${LABEL_TABLE} (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  environment TEXT NOT NULL,
  neon_timeline TEXT,
  labelled_at TEXT NOT NULL,
  labelled_by TEXT
)`;

/** True for a database on this machine (dev, CI service containers). */
export function isLocalDatabase(url) {
  try {
    const host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return host === 'localhost' || host === '127.0.0.1' || host === '::1';
  } catch { return false; }
}

/** --target=<name> on the command line, else DB_TARGET. null if neither. */
export function requestedTarget(argv = process.argv, env = process.env) {
  const arg = argv.find((a) => a.startsWith('--target='));
  const raw = (arg ? arg.slice('--target='.length) : env.DB_TARGET || '').trim().toLowerCase();
  return raw || null;
}

/** Who and where we are connected, from the catalogue. Never credentials. */
export async function readIdentity(query) {
  const id = (await query(
    `SELECT current_user AS "user", current_database() AS db,
            current_setting('neon.timeline_id', true) AS timeline`)).rows[0];
  const own = (await query(
    `SELECT pg_get_userbyid(c.relowner) AS owner, pg_has_role(current_user, c.relowner, 'MEMBER') AS is_owner
       FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public' AND c.relname = 'users'`)).rows[0] || null;
  let label = null;
  try {
    const r = (await query(`SELECT environment, neon_timeline FROM ${LABEL_TABLE} WHERE id = 1`)).rows[0];
    if (r) label = { environment: r.environment, timeline: r.neon_timeline ?? null };
  } catch { /* no label table yet, or not readable by this role: unlabelled */ }
  return {
    user: id.user, db: id.db, timeline: id.timeline || null,
    schemaOwner: own?.owner ?? null, isSchemaOwner: own ? !!own.is_owner : null, label,
  };
}

/** The label, only if it was written on THIS database (not copied with a branch). */
export function ownLabel(identity) {
  const l = identity?.label;
  if (!l) return null;
  return (l.timeline ?? null) === (identity.timeline ?? null) ? l : null;
}

export function describe(identity) {
  const l = ownLabel(identity);
  const copied = identity.label && !l ? ` (a label "${identity.label.environment}" was copied from another branch; ignored)` : '';
  return `user=${identity.user} db=${identity.db} neon.timeline_id=${identity.timeline ?? 'n/a'} `
    + `label=${l ? l.environment : 'none'}${copied}`;
}

/**
 * May db:init run here?  -> { ok: true, writeLabel: string|null } | { ok: false, reason }
 */
export function migrationDecision({ identity, target, local, onVercel }) {
  if (onVercel) {
    return { ok: false, reason: 'db:init does not run inside Vercel. Migrations are run by a person, against a database they have identified, before the deploy.' };
  }
  if (identity.isSchemaOwner === false) {
    return { ok: false, reason: `role "${identity.user}" does not own the schema (owner: ${identity.schemaOwner}). Run migrations with the owner role, never the restricted runtime role.` };
  }
  const label = ownLabel(identity);
  if (target != null && !TARGET_RE.test(target)) {
    return { ok: false, reason: `--target must be a short lowercase name such as production or preview (got "${target}").` };
  }
  if (local && target == null) return { ok: true, writeLabel: null };
  if (target == null) {
    return { ok: false, reason: 'this is not a local database. Say which environment it is: npm run db:init -- --target=production (or preview, staging). The target is checked against the database\'s label.' };
  }
  if (label && label.environment !== target) {
    return { ok: false, reason: `this database is labelled "${label.environment}", not "${target}". Check DATABASE_URL: you are connected to a different database than you meant.` };
  }
  return { ok: true, writeLabel: label ? null : target };
}

/**
 * May a Vercel build deploy against this database?  -> { ok } | { ok: false, reason }
 * Unlabelled databases pass (nothing to compare with); db:check still prints
 * which database it verified.
 */
export function deployDecision({ identity, vercelEnv }) {
  const label = ownLabel(identity);
  const env = (vercelEnv || '').toLowerCase();
  if (!label || !env) return { ok: true };
  if (env === 'preview' && label.environment === 'production') {
    return { ok: false, reason: 'this is a Preview build connected to the PRODUCTION database. Give the Preview environment its own DATABASE_URL (a Neon preview branch) in Vercel.' };
  }
  if (env === 'production' && label.environment !== 'production') {
    return { ok: false, reason: `this is the Production build, but its database is labelled "${label.environment}". Production must use the production database.` };
  }
  return { ok: true };
}

export async function writeLabel(query, { identity, target, by }) {
  await query(LABEL_DDL);
  await query(
    `INSERT INTO ${LABEL_TABLE} (id, environment, neon_timeline, labelled_at, labelled_by) VALUES (1, $1, $2, $3, $4)
     ON CONFLICT (id) DO UPDATE SET environment = EXCLUDED.environment, neon_timeline = EXCLUDED.neon_timeline,
       labelled_at = EXCLUDED.labelled_at, labelled_by = EXCLUDED.labelled_by`,
    [target, identity.timeline, new Date().toISOString(), by || null]);
  // Readable by the runtime role (db:check runs as it in the Vercel build);
  // writable only by the owner, whatever default privileges handed out.
  await query(`DO $$
    DECLARE g record;
    BEGIN
      FOR g IN SELECT DISTINCT grantee FROM information_schema.role_table_grants
                WHERE table_schema = 'public' AND table_name = '${LABEL_TABLE}'
                  AND grantee <> current_user AND grantee <> 'PUBLIC' AND privilege_type <> 'SELECT'
      LOOP
        EXECUTE format('REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON ${LABEL_TABLE} FROM %I', g.grantee);
      END LOOP;
    END $$`);
}
