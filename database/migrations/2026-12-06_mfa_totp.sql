-- ============================================================
-- A-12: two-step sign-in (TOTP) for SUPER_ADMIN and gym owners
-- Prepared 2026-12-06. NOT APPLIED.
-- ============================================================
--
-- What it does
--   Five nullable columns on users and one new table, mfa_recovery_codes.
--   backend/src/services/mfa/mfa.js and backend/src/routes/mfa.js read and
--   write them.
--
-- Why it is safe
--   * No backfill: every column is NULL, which means "two-step off". Nobody's
--     sign-in changes when this is applied, nor when the code deploys:
--     two-step starts only when an owner turns it on, or when
--     MFA_REQUIRED_ROLES is set (an environment variable, your step).
--   * ADD COLUMN ... NULL with no default is metadata-only in Postgres 11+.
--     CREATE TABLE / CREATE INDEX on a new, empty table lock nothing in use.
--   * database/schema.sql lists all of it, so `npm run db:check` will hold
--     the Vercel deploy of this branch until it exists: apply this first.
--
-- Before people can turn it on in production
--   Set MFA_SECRET_KEY (32+ random characters) for Production in Vercel. It
--   encrypts every authenticator secret. Without it, setting two-step up is
--   refused with "not available on this server yet". Once accounts use it,
--   the key must never be lost or changed: their codes could not be checked,
--   and they could not sign in until an administrator resets two-step for
--   them. Keep a copy in your password manager.
--
-- How to apply (admin role, not the runtime role)
--   psql "$ADMIN_DATABASE_URL" -f database/migrations/2026-12-06_mfa_totp.sql
--   Not `npm run db:init` on production unless you mean to apply everything
--   it applies (BARBELL_DEPLOYMENT_CHECKLIST.md §2).
--
--   The runtime role (skos_app) needs the same rights on the new table as on
--   the other tables. If your grants are not "ON ALL TABLES" defaults, add:
--     GRANT SELECT, INSERT, UPDATE, DELETE ON mfa_recovery_codes TO skos_app;
--
-- Verify
--   SELECT column_name FROM information_schema.columns
--    WHERE table_name = 'users' AND column_name LIKE 'mfa\_%' ORDER BY 1;   -- 5 rows
--   SELECT to_regclass('public.mfa_recovery_codes');                         -- not null
--
-- Roll back (only after reverting the code)
--   DROP TABLE IF EXISTS mfa_recovery_codes;
--   ALTER TABLE users DROP COLUMN IF EXISTS mfa_totp_secret_enc,
--     DROP COLUMN IF EXISTS mfa_enabled_at, DROP COLUMN IF EXISTS mfa_last_step,
--     DROP COLUMN IF EXISTS mfa_pending_secret_enc, DROP COLUMN IF EXISTS mfa_pending_at;

ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_totp_secret_enc TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_enabled_at TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_last_step INTEGER;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_pending_secret_enc TEXT;
ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_pending_at TEXT;

CREATE TABLE IF NOT EXISTS mfa_recovery_codes (
  id         TEXT PRIMARY KEY,
  user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL,
  used_at    TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mfa_recovery_codes_user ON mfa_recovery_codes(user_id, code_hash);
