-- ============================================================
-- MIGRATION 2026-11-16 — eSSL integration + universal device platform.
-- Branch feat/universal-device-integration. docs/integrations/DATABASE_MIGRATION_PLAN.md
--
-- The supported way to apply it is `npm run db:init` with the owner role
-- (PG_ADMIN_URL / neondb_owner): that runs database/schema.sql, the guarded
-- MIGRATIONS list in backend/scripts/init-db.js, and database/rls.sql, and is
-- what this file was rehearsed against. This file is the same change written
-- out for review and for an operator who prefers a SQL editor:
--
--   * ADDITIVE ONLY: three new tables, three nullable columns, indexes, RLS.
--     No existing row or column is rewritten or dropped.
--   * IDEMPOTENT: every statement is IF NOT EXISTS / guarded; running it
--     twice is a no-op. One transaction: all or nothing.
--   * Rehearsed 2026-11-16 on a throwaway Postgres built by main ff8a7c8 +
--     seed data: db:init twice, row counts unchanged, db:check blocks before
--     and passes after, RLS refuses cross-gym reads and writes.
--
-- Rollback (only if nothing has been written to them yet):
--   DROP TABLE access_device_commands, access_membership_changes, access_external_members;
--   ALTER TABLE access_events DROP COLUMN provider_device_id, DROP COLUMN auth_method;
--   ALTER TABLE access_member_mappings DROP COLUMN last_evaluated_at;
-- Leaving them in place is harmless: nothing outside this feature reads them.
-- ============================================================
BEGIN;

-- 1. New columns on existing tables (nullable; no backfill needed).
ALTER TABLE access_events ADD COLUMN IF NOT EXISTS provider_device_id TEXT;
ALTER TABLE access_events ADD COLUMN IF NOT EXISTS auth_method TEXT CHECK (auth_method IS NULL OR auth_method IN ('face','fingerprint','card','pin','password','qr','palm','vein','combined','other'));
ALTER TABLE access_member_mappings ADD COLUMN IF NOT EXISTS last_evaluated_at TEXT;

-- 2. New tables (verbatim from database/schema.sql).
-- eSSL INTEGRATION (docs/integrations/ESSL_ARCHITECTURE.md).
--
-- Built ON the access tables above, not beside them: a connection is an
-- access_providers row, its credentials live in access_provider_secrets,
-- terminals are access_devices, the identity bridge is
-- access_member_mappings, punches are access_events and long work is an
-- access_sync_jobs row. What the integration needed that did not exist
-- is below -- and nothing here can hold a fingerprint, face or card.
-- ============================================================

-- The people the gym's eSSL system knows about, as that system describes
-- them. A STAGING DIRECTORY, deliberately not a members table: importing
-- from eSSL never creates a Barbell login, and never merges two people
-- because their names look alike. A row is MATCHED only by an existing
-- mapping, an exact phone match to exactly one member of the SAME gym, or
-- an owner's explicit choice; anything less is a SUGGESTION an owner
-- confirms.
CREATE TABLE IF NOT EXISTS access_external_members (
  id                TEXT PRIMARY KEY,
  org_id            TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider_id       TEXT NOT NULL REFERENCES access_providers(id) ON DELETE CASCADE,
  external_user_id  TEXT NOT NULL,          -- eSSL EmployeeCode / device PIN
  display_name      TEXT,
  -- Last ten digits only, for matching. Never shown back in full.
  phone_last10      TEXT,
  branch_code       TEXT,                   -- eSSL location code, as given
  -- The validity window the SOURCE system stated, as gym-local calendar
  -- dates (YYYY-MM-DD). Date-only on purpose: an expiry is a day, and
  -- reading it as a UTC instant would end memberships a day early west of
  -- UTC and a day late east of it.
  valid_from        TEXT,
  valid_to          TEXT,
  match_status      TEXT NOT NULL DEFAULT 'UNMATCHED'
                    CHECK (match_status IN ('MATCHED','SUGGESTED','UNMATCHED','CONFLICT','IGNORED')),
  match_method      TEXT CHECK (match_method IN ('existing_mapping','phone','manual') OR match_method IS NULL),
  matched_user_id   TEXT REFERENCES users(id) ON DELETE SET NULL,
  suggested_user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  match_note        TEXT,
  source            TEXT NOT NULL CHECK (source IN ('api','csv','webhook','adms')),
  first_seen_at     TEXT NOT NULL,
  last_seen_at      TEXT NOT NULL,
  created_at        TEXT NOT NULL,
  updated_at        TEXT NOT NULL,
  -- Re-importing the same person is an update, never a second row.
  UNIQUE (org_id, provider_id, external_user_id)
);
CREATE INDEX IF NOT EXISTS idx_access_ext_members_status ON access_external_members(org_id, match_status);

-- Every membership date the integration changed, proposed, or refused to
-- change. Field ownership lives on the connection (config
-- membership_source): when eSSL owns expiry an extension is applied and
-- recorded here; a SHORTENED membership, or a member with no Barbell
-- membership to update, waits here for the owner -- an import never cuts
-- a paid membership short on its own. When Barbell owns expiry, a
-- disagreement is recorded as DRIFT and nothing is written.
CREATE TABLE IF NOT EXISTS access_membership_changes (
  id                 TEXT PRIMARY KEY,
  org_id             TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider_id        TEXT REFERENCES access_providers(id) ON DELETE CASCADE,
  external_member_id TEXT REFERENCES access_external_members(id) ON DELETE CASCADE,
  client_id          TEXT REFERENCES clients(id) ON DELETE CASCADE,
  subscription_id    TEXT REFERENCES subscriptions(id) ON DELETE SET NULL,
  kind               TEXT NOT NULL CHECK (kind IN ('EXTENSION','REDUCTION','NO_MEMBERSHIP','DRIFT')),
  status             TEXT NOT NULL CHECK (status IN ('PROPOSED','APPLIED','REJECTED','SUPERSEDED','INFO')),
  before_start       TEXT,
  before_end         TEXT,
  after_start        TEXT,
  after_end          TEXT,
  -- One observation of one window is one row, however often it is seen.
  idempotency_key    TEXT NOT NULL,
  reason             TEXT,
  decided_by         TEXT REFERENCES users(id) ON DELETE SET NULL,
  decided_at         TEXT,
  created_at         TEXT NOT NULL,
  updated_at         TEXT NOT NULL,
  UNIQUE (org_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_access_mchanges_status ON access_membership_changes(org_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_access_mchanges_client ON access_membership_changes(org_id, client_id);

-- What Barbell asked an access system to do to one person, and how far it
-- got. REQUESTED -> SENT (the provider accepted it) -> ACKNOWLEDGED (the
-- provider confirmed the DEVICE applied it). SENT is not ACKNOWLEDGED:
-- the owner UI never shows a door as locked on the strength of SENT.
-- FAILED is the dead-letter state after the retry budget; EXPIRED is a
-- command too old to still be worth sending; SUPERSEDED is one a newer
-- decision replaced before it went out.
CREATE TABLE IF NOT EXISTS access_device_commands (
  id               TEXT PRIMARY KEY,
  org_id           TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  provider_id      TEXT NOT NULL REFERENCES access_providers(id) ON DELETE CASCADE,
  device_id        TEXT REFERENCES access_devices(id) ON DELETE SET NULL,
  mapping_id       TEXT REFERENCES access_member_mappings(id) ON DELETE SET NULL,
  external_user_id TEXT NOT NULL,
  operation        TEXT NOT NULL CHECK (operation IN ('BLOCK','UNBLOCK','SET_VALIDITY')),
  payload_json     TEXT,                    -- non-secret parameters only
  idempotency_key  TEXT NOT NULL,
  status           TEXT NOT NULL DEFAULT 'REQUESTED'
                   CHECK (status IN ('REQUESTED','SENT','ACKNOWLEDGED','FAILED','EXPIRED','SUPERSEDED','CANCELLED')),
  attempts         INTEGER NOT NULL DEFAULT 0,
  max_attempts     INTEGER NOT NULL DEFAULT 5,
  next_attempt_at  TEXT,
  expires_at       TEXT NOT NULL,
  provider_ref     TEXT,
  last_response    TEXT,
  last_error       TEXT,
  sent_at          TEXT,
  acknowledged_at  TEXT,
  requested_by     TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at       TEXT NOT NULL,
  updated_at       TEXT NOT NULL,
  -- Two evaluations racing to issue the same command collide here.
  UNIQUE (org_id, idempotency_key)
);
CREATE INDEX IF NOT EXISTS idx_access_cmd_due ON access_device_commands(org_id, status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_access_cmd_mapping ON access_device_commands(mapping_id, created_at);

-- 3. Row-level security, as database/rls.sql applies it.
ALTER TABLE access_external_members   ENABLE ROW LEVEL SECURITY;
ALTER TABLE access_external_members   FORCE ROW LEVEL SECURITY;
ALTER TABLE access_membership_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE access_membership_changes FORCE ROW LEVEL SECURITY;
ALTER TABLE access_device_commands    ENABLE ROW LEVEL SECURITY;
ALTER TABLE access_device_commands    FORCE ROW LEVEL SECURITY;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['access_external_members','access_membership_changes','access_device_commands'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (
      NULLIF(current_setting(''app.org_id'', true), '''') IS NULL
      OR org_id = current_setting(''app.org_id'', true)
    ) WITH CHECK (
      NULLIF(current_setting(''app.org_id'', true), '''') IS NULL
      OR org_id = current_setting(''app.org_id'', true)
    )', t);
  END LOOP;
END $$;

-- 4. The runtime role, where it exists (db:check runs as it).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'skos_app') THEN
    GRANT SELECT, INSERT, UPDATE, DELETE ON access_external_members, access_membership_changes, access_device_commands TO skos_app;
  END IF;
END $$;

COMMIT;

-- Verification: expect 3 | 3 | 3 | 3
SELECT
  (SELECT COUNT(*) FROM information_schema.tables WHERE table_name IN ('access_external_members','access_membership_changes','access_device_commands')) AS new_tables,
  (SELECT COUNT(*) FROM information_schema.columns WHERE (table_name, column_name) IN (('access_events','provider_device_id'),('access_events','auth_method'),('access_member_mappings','last_evaluated_at'))) AS new_columns,
  (SELECT COUNT(*) FROM pg_class WHERE relname IN ('access_external_members','access_membership_changes','access_device_commands') AND relrowsecurity AND relforcerowsecurity) AS rls_forced,
  (SELECT COUNT(*) FROM pg_policies WHERE policyname = 'tenant_isolation' AND tablename IN ('access_external_members','access_membership_changes','access_device_commands')) AS policies;
