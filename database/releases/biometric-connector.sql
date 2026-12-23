-- ============================================================
-- PRODUCTION DATABASE CHANGE for the biometric access release.
--
-- Run by the database owner: Neon console, project gym_os, branch
-- "production", SQL Editor. Paste ALL of it, fill in the backup name on the
-- marked line, Run. Instructions: docs/RELEASE_RUNBOOK_BIOMETRIC.md
--
-- It adds two empty tables and nothing else. It never changes or deletes an
-- existing table, column or row, and it is one statement: either all of it
-- happens or none of it. Running it a second time changes nothing.
--
-- The result is the same as `npm run db:init` gives for these two tables;
-- backend/test/releaseSqlPg.test.js compares them.
-- ============================================================
DO $release$
DECLARE
  -- >>> Type the name of the Neon backup branch you just made, then Run.
  backup_branch text := 'NAME-OF-THE-BACKUP-BRANCH';

  timeline text := COALESCE(current_setting('neon.timeline_id', true), '');
  t text;
BEGIN
  IF backup_branch !~ '^pre-biometric-[0-9]{8}' THEN
    RAISE EXCEPTION 'STOPPED, nothing changed: make the backup branch first and type its name (pre-biometric-YYYYMMDD) on the marked line.';
  END IF;
  IF timeline NOT LIKE 'acd8571e%' THEN
    RAISE EXCEPTION 'STOPPED, nothing changed: this is not the production branch (it is %).', COALESCE(NULLIF(timeline, ''), 'not a Neon database');
  END IF;
  IF to_regclass('access_providers') IS NULL OR to_regclass('organizations') IS NULL THEN
    RAISE EXCEPTION 'STOPPED, nothing changed: the GymOS tables are not in this database. Check the database name.';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'skos_app') THEN
    RAISE EXCEPTION 'STOPPED, nothing changed: the role the website uses (skos_app) does not exist here.';
  END IF;

  -- Give up rather than make the live site wait.
  PERFORM set_config('lock_timeout', '5s', true);

  CREATE TABLE IF NOT EXISTS access_connectors (
    provider_id        TEXT PRIMARY KEY REFERENCES access_providers(id) ON DELETE CASCADE,
    org_id             TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    connector_version  TEXT,
    hostname           TEXT,
    started_at         TEXT,
    last_heartbeat_at  TEXT,
    last_delivery_at   TEXT,
    last_event_at      TEXT,
    queue_pending      INTEGER NOT NULL DEFAULT 0,
    queue_failed       INTEGER NOT NULL DEFAULT 0,
    events_ignored     INTEGER NOT NULL DEFAULT 0,
    reconnect_count    INTEGER NOT NULL DEFAULT 0,
    devices_json       TEXT,
    diagnostics_json   TEXT,
    created_at         TEXT NOT NULL,
    updated_at         TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_access_connectors_org ON access_connectors(org_id);

  CREATE TABLE IF NOT EXISTS access_connector_nonces (
    provider_id  TEXT NOT NULL REFERENCES access_providers(id) ON DELETE CASCADE,
    org_id       TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
    nonce        TEXT NOT NULL,
    created_at   TEXT NOT NULL,
    PRIMARY KEY (provider_id, nonce)
  );
  CREATE INDEX IF NOT EXISTS idx_access_connector_nonces_age ON access_connector_nonces(created_at);

  FOREACH t IN ARRAY ARRAY['access_connectors', 'access_connector_nonces'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (
      NULLIF(current_setting(''app.org_id'', true), '''') IS NULL
      OR org_id = current_setting(''app.org_id'', true)
    ) WITH CHECK (
      NULLIF(current_setting(''app.org_id'', true), '''') IS NULL
      OR org_id = current_setting(''app.org_id'', true)
    )', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO skos_app', t);
  END LOOP;
END
$release$;

-- Must show two rows, both OK.
SELECT x.t AS new_table,
       CASE WHEN to_regclass(x.t) IS NULL THEN 'MISSING'
            WHEN has_table_privilege('skos_app', to_regclass(x.t), 'SELECT')
             AND has_table_privilege('skos_app', to_regclass(x.t), 'INSERT')
             AND has_table_privilege('skos_app', to_regclass(x.t), 'UPDATE')
             AND has_table_privilege('skos_app', to_regclass(x.t), 'DELETE') THEN 'OK'
            ELSE 'NO PERMISSION' END AS result
  FROM (VALUES ('access_connectors'), ('access_connector_nonces')) AS x(t);
