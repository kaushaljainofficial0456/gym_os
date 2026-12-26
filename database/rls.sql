-- ============================================================
-- SK OS — PostgreSQL ROW LEVEL SECURITY (defense-in-depth)
--
-- Applied ONLY on PostgreSQL (see scripts/init-db.js). Application-level
-- authorization (orgScope/resolveClient/getClient + every route's own
-- WHERE org_id = ? clauses) is the PRIMARY and, for most of the codebase,
-- the ONLY control -- read the scope note below before assuming otherwise.
--
-- SCOPE (read this before relying on RLS for anything): app.org_id is set
-- via SET LOCAL ONLY inside db.tx(..., { orgId }) -- see db.js's client.tx.
-- SET LOCAL requires an explicit transaction on a checked-out connection,
-- which is exactly what db.tx() does and what db.q()/db.q1()/db.run() do
-- NOT do (they call pool.query() directly -- a single pooled round trip,
-- no explicit BEGIN, no connection held long enough to scope a session
-- variable to it). db.q()/db.q1()/db.run() are what the large majority of
-- this codebase's reads and single-row writes use; db.tx() is reserved
-- for genuinely multi-statement atomic writes. So in practice RLS
-- narrows cross-tenant exposure for that multi-row-write minority of
-- call sites, plus PostgreSQL-native protection against a future
-- miswritten query INSIDE one of those transactions -- it does NOT
-- backstop the ordinary db.q()/db.run() path, where app.org_id is never
-- set and the "unset -> all rows visible" branch below always applies.
-- That is intentional, not a bug: community.js, the admin console and
-- reconciliation all depend on cross-org visibility on a shared DB role
-- for exactly this reason, and financialRls.test.js /
-- communityPg.test.js assert it explicitly ("unset app.org_id keeps the
-- application working") so a future policy tightening can't silently
-- break it. A real, safe fix would mean every db.q()/db.q1()/db.run()
-- call checking out its own connection to SET LOCAL app.org_id before
-- each query and resetting it before release (pool.query()'s single
-- round trip can't do this: two separate pool.query() calls are not
-- guaranteed the same underlying connection) -- a change to this
-- adapter's entire connection-handling model, not a local one, and
-- risks a WORSE bug than today's gap (a stale app.org_id leaking onto a
-- later, unrelated tenant's query on a reused pooled connection) if the
-- reset-before-release step is ever missed on an error path. Left
-- alone deliberately rather than attempted speculatively; see
-- docs/RLS-BOUNDARY.md for the concrete remediation plan.
--
-- Design:
--   * The app sets the session variable app.org_id inside transactions
--     (db.tx(..., { orgId })) right after BEGIN via SET LOCAL, so it is
--     automatically reset at COMMIT/ROLLBACK and never leaks across
--     pooled connections.
--   * Policy rule: when app.org_id is NOT set (plain pooled queries), all
--     rows are visible — the app SQL already filters by org_id, and the
--     DB user is shared across tenants. When it IS set (transactional
--     multi-row writes), ONLY that org's rows (plus global library rows
--     where applicable) are visible/insertable.
--   * FORCE ROW LEVEL SECURITY makes the policies apply to the table owner
--     too (Neon app role is typically the owner — without FORCE the owner
--     would bypass RLS entirely).
-- ============================================================

-- Helper: current app org or NULL when unset.
-- (Cannot be a function returning rows in policy, so the pattern is inlined.)

-- ---- tables with a direct org_id column (no global rows) ----
ALTER TABLE users              ENABLE ROW LEVEL SECURITY;
ALTER TABLE users              FORCE ROW LEVEL SECURITY;
ALTER TABLE trainers           ENABLE ROW LEVEL SECURITY;
ALTER TABLE trainers           FORCE ROW LEVEL SECURITY;
ALTER TABLE clients            ENABLE ROW LEVEL SECURITY;
ALTER TABLE clients            FORCE ROW LEVEL SECURITY;
ALTER TABLE workout_templates  ENABLE ROW LEVEL SECURITY;
ALTER TABLE workout_templates  FORCE ROW LEVEL SECURITY;
ALTER TABLE training_programs  ENABLE ROW LEVEL SECURITY;
ALTER TABLE training_programs  FORCE ROW LEVEL SECURITY;
ALTER TABLE workouts           ENABLE ROW LEVEL SECURITY;
ALTER TABLE workouts           FORCE ROW LEVEL SECURITY;
ALTER TABLE nutrition_plans    ENABLE ROW LEVEL SECURITY;
ALTER TABLE nutrition_plans    FORCE ROW LEVEL SECURITY;
ALTER TABLE nutrition_balance_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE nutrition_balance_adjustments FORCE ROW LEVEL SECURITY;
ALTER TABLE nutrition_balance_prompts     ENABLE ROW LEVEL SECURITY;
ALTER TABLE nutrition_balance_prompts     FORCE ROW LEVEL SECURITY;
ALTER TABLE nutrition_balance_adjustment_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE nutrition_balance_adjustment_days FORCE ROW LEVEL SECURITY;
ALTER TABLE intelligence_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE intelligence_events FORCE ROW LEVEL SECURITY;
ALTER TABLE gym_settings       ENABLE ROW LEVEL SECURITY;
ALTER TABLE gym_settings       FORCE ROW LEVEL SECURITY;
ALTER TABLE custom_metrics     ENABLE ROW LEVEL SECURITY;
ALTER TABLE custom_metrics     FORCE ROW LEVEL SECURITY;
ALTER TABLE metric_entries     ENABLE ROW LEVEL SECURITY;
ALTER TABLE metric_entries     FORCE ROW LEVEL SECURITY;
ALTER TABLE client_meal_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_meal_templates FORCE ROW LEVEL SECURITY;
ALTER TABLE client_workouts    ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_workouts    FORCE ROW LEVEL SECURITY;
ALTER TABLE attendance_events  ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_events  FORCE ROW LEVEL SECURITY;
ALTER TABLE alerts             ENABLE ROW LEVEL SECURITY;
ALTER TABLE alerts             FORCE ROW LEVEL SECURITY;
ALTER TABLE coach_insights     ENABLE ROW LEVEL SECURITY;
ALTER TABLE coach_insights     FORCE ROW LEVEL SECURITY;
ALTER TABLE packages           ENABLE ROW LEVEL SECURITY;
ALTER TABLE packages           FORCE ROW LEVEL SECURITY;
ALTER TABLE subscriptions      ENABLE ROW LEVEL SECURITY;
ALTER TABLE subscriptions      FORCE ROW LEVEL SECURITY;
ALTER TABLE payments           ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments           FORCE ROW LEVEL SECURITY;
ALTER TABLE attendance         ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance         FORCE ROW LEVEL SECURITY;
ALTER TABLE messages           ENABLE ROW LEVEL SECURITY;
ALTER TABLE messages           FORCE ROW LEVEL SECURITY;
ALTER TABLE notifications      ENABLE ROW LEVEL SECURITY;
ALTER TABLE notifications      FORCE ROW LEVEL SECURITY;
ALTER TABLE notification_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_preferences FORCE ROW LEVEL SECURITY;
ALTER TABLE health_provider_connections ENABLE ROW LEVEL SECURITY;
ALTER TABLE health_provider_connections FORCE ROW LEVEL SECURITY;
ALTER TABLE health_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE health_records FORCE ROW LEVEL SECURITY;
ALTER TABLE health_canonical_workouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE health_canonical_workouts FORCE ROW LEVEL SECURITY;
ALTER TABLE health_energy_intervals ENABLE ROW LEVEL SECURITY;
ALTER TABLE health_energy_intervals FORCE ROW LEVEL SECURITY;
ALTER TABLE health_daily_summaries ENABLE ROW LEVEL SECURITY;
ALTER TABLE health_daily_summaries FORCE ROW LEVEL SECURITY;
-- health_reconciliation_log intentionally NOT enabled here -- it has no
-- org_id column (pure per-user audit trail, spec §72) and is exempted
-- below the same way payment_events/support_messages etc. are.
ALTER TABLE events             ENABLE ROW LEVEL SECURITY;
ALTER TABLE events             FORCE ROW LEVEL SECURITY;
ALTER TABLE ai_memory          ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_memory          FORCE ROW LEVEL SECURITY;
ALTER TABLE ai_feedback        ENABLE ROW LEVEL SECURITY;
ALTER TABLE ai_feedback        FORCE ROW LEVEL SECURITY;
-- Gym community (added with the community feature; both carry a NOT NULL
-- org_id and are read/written exactly like the org-scoped tables above).
ALTER TABLE community_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_members FORCE ROW LEVEL SECURITY;
ALTER TABLE community_workout_shares ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_workout_shares FORCE ROW LEVEL SECURITY;
-- Community social layer (reactions, comments, challenges). Each carries a
-- NOT NULL org_id written from the acting member's own org, so the plain
-- direct-org_id policy applies with no NULL branch. Without these a
-- reaction or comment row would be readable across tenants by any query
-- that runs inside db.tx() with app.org_id set to a different gym --
-- which is precisely the gap prodreadiness.test.js's schema sweep exists
-- to catch, and it caught these.
ALTER TABLE community_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_reactions FORCE ROW LEVEL SECURITY;
ALTER TABLE community_comments ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_comments FORCE ROW LEVEL SECURITY;
ALTER TABLE community_challenges ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_challenges FORCE ROW LEVEL SECURITY;
-- Follows carry a NOT NULL org_id written from the follower's own org.
-- Without a policy, one gym's follow graph would be readable from another
-- inside any transaction that sets app.org_id -- and a follow graph is a
-- social map of who pays attention to whom.
ALTER TABLE community_follows ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_follows FORCE ROW LEVEL SECURITY;
-- Cheers, planned sessions and duels live in a gym community OR a friend
-- community. A gym's rows carry its org_id and are that gym's alone; a
-- friend group's have none (its members train at different gyms), so they
-- take the policy that lets NULL-org rows through, and access to them is
-- the active-membership check in services/communityTogether.js.
-- community_plan_people has no org_id: it is only read through its plan.
ALTER TABLE community_cheers ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_cheers FORCE ROW LEVEL SECURITY;
ALTER TABLE community_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_plans FORCE ROW LEVEL SECURITY;
ALTER TABLE community_duels ENABLE ROW LEVEL SECURITY;
ALTER TABLE community_duels FORCE ROW LEVEL SECURITY;
-- Trainer attendance is staff data: hours worked, lateness, corrections.
-- It carries a NOT NULL org_id and must never be readable across gyms --
-- a trainer working two gyms has two independent records and neither
-- owner may see the other's.
ALTER TABLE trainer_attendance ENABLE ROW LEVEL SECURITY;
ALTER TABLE trainer_attendance FORCE ROW LEVEL SECURITY;
ALTER TABLE trainer_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE trainer_shifts FORCE ROW LEVEL SECURITY;
ALTER TABLE trainer_attendance_audit ENABLE ROW LEVEL SECURITY;
ALTER TABLE trainer_attendance_audit FORCE ROW LEVEL SECURITY;
-- Share-link snapshots (routes/workoutShare.js, me.js's workout-share
-- endpoints). org_id is always populated from the sharing client's own
-- org at INSERT (me.js passes c.org_id), so the plain direct-org_id
-- policy below applies with no NULL branch needed. Every read path is a
-- primary-key lookup through db.q1(), which never sets app.org_id, so
-- the "unset -> visible" branch keeps public share links working exactly
-- as before -- this closes the tenant gap for any future query that runs
-- inside db.tx() without changing the feature's behaviour.
ALTER TABLE shared_workouts     ENABLE ROW LEVEL SECURITY;
ALTER TABLE shared_workouts     FORCE ROW LEVEL SECURITY;

-- ---- tables with a direct org_id column that ALSO carry global rows ----
-- (exercise/food libraries: org_id NULL = GLOBAL, visible to everyone)
ALTER TABLE exercise_library   ENABLE ROW LEVEL SECURITY;
ALTER TABLE exercise_library   FORCE ROW LEVEL SECURITY;
ALTER TABLE exercise_aliases   ENABLE ROW LEVEL SECURITY;
ALTER TABLE exercise_aliases   FORCE ROW LEVEL SECURITY;
ALTER TABLE foods              ENABLE ROW LEVEL SECURITY;
ALTER TABLE foods              FORCE ROW LEVEL SECURITY;
ALTER TABLE food_aliases       ENABLE ROW LEVEL SECURITY;
ALTER TABLE food_aliases       FORCE ROW LEVEL SECURITY;

-- ---- client-scoped tables (no org_id column; org derived via clients) ----
ALTER TABLE client_profiles    ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_profiles    FORCE ROW LEVEL SECURITY;
ALTER TABLE goals              ENABLE ROW LEVEL SECURITY;
ALTER TABLE goals              FORCE ROW LEVEL SECURITY;
ALTER TABLE cardio_sessions    ENABLE ROW LEVEL SECURITY;
ALTER TABLE cardio_sessions    FORCE ROW LEVEL SECURITY;
ALTER TABLE client_gym_periods ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_gym_periods FORCE ROW LEVEL SECURITY;
ALTER TABLE weight_logs        ENABLE ROW LEVEL SECURITY;
ALTER TABLE weight_logs        FORCE ROW LEVEL SECURITY;
ALTER TABLE measurements       ENABLE ROW LEVEL SECURITY;
ALTER TABLE measurements       FORCE ROW LEVEL SECURITY;
ALTER TABLE progress_photos    ENABLE ROW LEVEL SECURITY;
ALTER TABLE progress_photos    FORCE ROW LEVEL SECURITY;
ALTER TABLE workout_logs       ENABLE ROW LEVEL SECURITY;
ALTER TABLE workout_logs       FORCE ROW LEVEL SECURITY;
ALTER TABLE exercise_set_logs  ENABLE ROW LEVEL SECURITY;
ALTER TABLE exercise_set_logs  FORCE ROW LEVEL SECURITY;
ALTER TABLE personal_records   ENABLE ROW LEVEL SECURITY;
ALTER TABLE personal_records   FORCE ROW LEVEL SECURITY;
ALTER TABLE meal_logs          ENABLE ROW LEVEL SECURITY;
ALTER TABLE meal_logs          FORCE ROW LEVEL SECURITY;
ALTER TABLE water_logs         ENABLE ROW LEVEL SECURITY;
ALTER TABLE water_logs         FORCE ROW LEVEL SECURITY;
ALTER TABLE sleep_logs         ENABLE ROW LEVEL SECURITY;
ALTER TABLE sleep_logs         FORCE ROW LEVEL SECURITY;
ALTER TABLE supplements        ENABLE ROW LEVEL SECURITY;
ALTER TABLE supplements        FORCE ROW LEVEL SECURITY;
ALTER TABLE adherence_records  ENABLE ROW LEVEL SECURITY;
ALTER TABLE adherence_records  FORCE ROW LEVEL SECURITY;
ALTER TABLE dashboard_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE dashboard_preferences FORCE ROW LEVEL SECURITY;
ALTER TABLE training_days      ENABLE ROW LEVEL SECURITY;
ALTER TABLE training_days      FORCE ROW LEVEL SECURITY;
ALTER TABLE workout_exercises  ENABLE ROW LEVEL SECURITY;
ALTER TABLE workout_exercises  FORCE ROW LEVEL SECURITY;
ALTER TABLE meals              ENABLE ROW LEVEL SECURITY;
ALTER TABLE meals              FORCE ROW LEVEL SECURITY;
ALTER TABLE meal_items         ENABLE ROW LEVEL SECURITY;
ALTER TABLE meal_items         FORCE ROW LEVEL SECURITY;
ALTER TABLE client_workout_exercises ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_workout_exercises FORCE ROW LEVEL SECURITY;
ALTER TABLE client_workout_schedule   ENABLE ROW LEVEL SECURITY;
ALTER TABLE client_workout_schedule   FORCE ROW LEVEL SECURITY;

-- ============================================================
-- POLICIES (dropped first so re-runs are idempotent)
-- ============================================================

-- ---- direct org_id, no global rows ----
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'users','trainers','clients','workout_templates','training_programs','workouts',
    'nutrition_plans','nutrition_balance_adjustments','nutrition_balance_prompts',
    'intelligence_events','gym_settings','custom_metrics','metric_entries',
    'client_meal_templates','client_workouts','attendance_events','alerts','coach_insights',
    'packages','subscriptions','payments','attendance','messages','notifications',
    'notification_preferences','events',
    'ai_memory','ai_feedback',
    'community_members','community_workout_shares','shared_workouts',
    'community_reactions','community_comments','community_challenges','community_follows',
    'trainer_attendance','trainer_shifts','trainer_attendance_audit',
    'health_provider_connections','health_records','health_canonical_workouts',
    'health_energy_intervals','health_daily_summaries',
    -- A gym's own record of who belonged to it and when. Scoped by
    -- org_id like every other gym-owned row: one gym must not be able to
    -- read another's membership history.
    'client_gym_periods',
    'cardio_sessions'
  ] LOOP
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

-- ---- GYM ACCESS CONTROL ----
-- Every one of these is org-keyed and none of them is ever read across
-- tenants: unlike the community tables, there is no feature here that
-- legitimately needs to see another gym's rows. So they take the plain
-- tenant_isolation policy with no exception.
--
-- access_provider_secrets is on this list for the same reason as the
-- rest, but it matters more: it holds the encrypted credentials for a
-- gym's physical doors. Application code already never selects it outside
-- services/access/secrets.js -- this is the layer that makes a future
-- miswritten query inside a transaction fail closed instead of returning
-- another gym's key.
ALTER TABLE access_providers         ENABLE ROW LEVEL SECURITY;
ALTER TABLE access_providers         FORCE ROW LEVEL SECURITY;
ALTER TABLE access_provider_secrets  ENABLE ROW LEVEL SECURITY;
ALTER TABLE access_provider_secrets  FORCE ROW LEVEL SECURITY;
ALTER TABLE access_devices           ENABLE ROW LEVEL SECURITY;
ALTER TABLE access_devices           FORCE ROW LEVEL SECURITY;
ALTER TABLE access_member_mappings   ENABLE ROW LEVEL SECURITY;
ALTER TABLE access_member_mappings   FORCE ROW LEVEL SECURITY;
ALTER TABLE access_events            ENABLE ROW LEVEL SECURITY;
ALTER TABLE access_events            FORCE ROW LEVEL SECURITY;
ALTER TABLE gym_presence_sessions    ENABLE ROW LEVEL SECURITY;
ALTER TABLE gym_presence_sessions    FORCE ROW LEVEL SECURITY;
ALTER TABLE occupancy_snapshots      ENABLE ROW LEVEL SECURITY;
ALTER TABLE occupancy_snapshots      FORCE ROW LEVEL SECURITY;
ALTER TABLE access_sync_jobs         ENABLE ROW LEVEL SECURITY;
ALTER TABLE access_sync_jobs         FORCE ROW LEVEL SECURITY;
ALTER TABLE access_audit_logs        ENABLE ROW LEVEL SECURITY;
ALTER TABLE access_audit_logs        FORCE ROW LEVEL SECURITY;
ALTER TABLE access_alerts            ENABLE ROW LEVEL SECURITY;
ALTER TABLE access_alerts            FORCE ROW LEVEL SECURITY;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'access_providers',
    'access_provider_secrets',
    'access_devices',
    'access_member_mappings',
    'access_events',
    'gym_presence_sessions',
    'occupancy_snapshots',
    'access_sync_jobs',
    'access_audit_logs',
    'access_alerts'
  ] LOOP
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

-- ---- direct org_id WITH global (NULL org) rows ----
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['exercise_library','exercise_aliases','foods','food_aliases',
    'community_cheers','community_plans','community_duels'] LOOP
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (
      NULLIF(current_setting(''app.org_id'', true), '''') IS NULL
      OR org_id IS NULL
      OR org_id = current_setting(''app.org_id'', true)
    ) WITH CHECK (
      NULLIF(current_setting(''app.org_id'', true), '''') IS NULL
      OR org_id IS NULL
      OR org_id = current_setting(''app.org_id'', true)
    )', t);
  END LOOP;
END $$;

-- ---- client-scoped tables (client must belong to the app org) ----
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'client_profiles','goals','weight_logs','measurements','progress_photos','workout_logs',
    'exercise_set_logs','personal_records','meal_logs','water_logs','sleep_logs','supplements',
    'adherence_records','dashboard_preferences','client_workout_schedule'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I', t);
    EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (
      NULLIF(current_setting(''app.org_id'', true), '''') IS NULL
      OR client_id IN (SELECT id FROM clients WHERE org_id = current_setting(''app.org_id'', true))
    ) WITH CHECK (
      NULLIF(current_setting(''app.org_id'', true), '''') IS NULL
      OR client_id IN (SELECT id FROM clients WHERE org_id = current_setting(''app.org_id'', true))
    )', t);
  END LOOP;
END $$;

-- ---- parent-scoped tables (org derived via their parent row) ----
DO $$
BEGIN
  DROP POLICY IF EXISTS tenant_isolation ON training_days;
  CREATE POLICY tenant_isolation ON training_days USING (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR program_id IN (SELECT id FROM training_programs WHERE org_id = current_setting('app.org_id', true))
  ) WITH CHECK (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR program_id IN (SELECT id FROM training_programs WHERE org_id = current_setting('app.org_id', true))
  );

  DROP POLICY IF EXISTS tenant_isolation ON workout_exercises;
  CREATE POLICY tenant_isolation ON workout_exercises USING (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR workout_id IN (SELECT id FROM workouts WHERE org_id = current_setting('app.org_id', true))
    OR template_id IN (SELECT id FROM workout_templates WHERE org_id = current_setting('app.org_id', true))
  ) WITH CHECK (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR workout_id IN (SELECT id FROM workouts WHERE org_id = current_setting('app.org_id', true))
    OR template_id IN (SELECT id FROM workout_templates WHERE org_id = current_setting('app.org_id', true))
  );

  DROP POLICY IF EXISTS tenant_isolation ON meals;
  CREATE POLICY tenant_isolation ON meals USING (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR plan_id IN (SELECT id FROM nutrition_plans WHERE org_id = current_setting('app.org_id', true))
  ) WITH CHECK (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR plan_id IN (SELECT id FROM nutrition_plans WHERE org_id = current_setting('app.org_id', true))
  );

  DROP POLICY IF EXISTS tenant_isolation ON meal_items;
  CREATE POLICY tenant_isolation ON meal_items USING (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR meal_template_id IN (SELECT id FROM client_meal_templates WHERE org_id = current_setting('app.org_id', true))
  ) WITH CHECK (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR meal_template_id IN (SELECT id FROM client_meal_templates WHERE org_id = current_setting('app.org_id', true))
  );

  -- nutrition_balance_adjustment_days has no org_id column -- derived via
  -- its parent row: adjustment_id -> nutrition_balance_adjustments.org_id.
  DROP POLICY IF EXISTS tenant_isolation ON nutrition_balance_adjustment_days;
  CREATE POLICY tenant_isolation ON nutrition_balance_adjustment_days USING (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR adjustment_id IN (SELECT id FROM nutrition_balance_adjustments WHERE org_id = current_setting('app.org_id', true))
  ) WITH CHECK (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR adjustment_id IN (SELECT id FROM nutrition_balance_adjustments WHERE org_id = current_setting('app.org_id', true))
  );

  -- client_workout_exercises has NO client_id column — its client/org is
  -- derived via the parent row: workout_id -> client_workouts.org_id.
  DROP POLICY IF EXISTS tenant_isolation ON client_workout_exercises;
  CREATE POLICY tenant_isolation ON client_workout_exercises USING (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR workout_id IN (SELECT id FROM client_workouts WHERE org_id = current_setting('app.org_id', true))
  ) WITH CHECK (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR workout_id IN (SELECT id FROM client_workouts WHERE org_id = current_setting('app.org_id', true))
  );
END $$;

-- ============================================================
-- PRODUCTION-READINESS PASS -- 20 org/client-scoped tables that were
-- added across several later features (enterprise billing, refunds/
-- reconciliation, support tickets, multi-gym membership) without ever
-- being added here. Every one of them already has correct app-level
-- org scoping (req.orgId, derived from the JWT via orgScope -- see
-- auth.js -- never client-controlled), so none of this is closing a
-- live IDOR; it's the SAME defense-in-depth this file exists for
-- everywhere else, extended to cover financial/billing/membership data
-- that had been missed.
--
-- Verified safe against every CURRENT write path before writing these
-- policies (not just asserted): every write into these tables is
-- either (a) a plain db.run()/db.q() call outside any db.tx() --
-- app.org_id is never set for these, so RLS stays fully dormant for
-- them exactly like it already does for most of the tables above -- or
-- (b) inside a db.tx() where the org_id being written always equals
-- the transaction's own app.org_id (traced through paymentActivation.js
-- and its registered per-subject-type activation handlers, and
-- support/tickets.js). The one path that looked risky at first --
-- CLIENT_MEMBERSHIP's fresh-join activation, which sets a NEW org_id on
-- an existing user inside a transaction -- is provably safe because
-- enrollment.js's own /client/join guard (`if (req.user.org) return
-- 409 'already_in_a_gym'`) means a user can only be mid-join while
-- their token's org claim is NULL, so app.org_id is unset (RLS
-- dormant) for that entire transaction, the same way it already is for
-- the pre-existing `users`/`clients`/`subscriptions`/`payments` writes
-- that same handler makes today.
-- ============================================================

-- ---- direct org_id, NOT NULL, no global rows ----
ALTER TABLE billing_quotes          ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_quotes          FORCE ROW LEVEL SECURITY;
-- coupon_redemptions: one gym's use of a coupon. The coupons table
-- itself is platform-level (no org_id, no policy -- like sk_packages),
-- which is deliberate: its counters are the cross-gym usage-limit guard
-- and must stay visible inside an org-scoped payment transaction.
ALTER TABLE coupon_redemptions      ENABLE ROW LEVEL SECURITY;
ALTER TABLE coupon_redemptions      FORCE ROW LEVEL SECURITY;
ALTER TABLE branches                ENABLE ROW LEVEL SECURITY;
ALTER TABLE branches                FORCE ROW LEVEL SECURITY;
ALTER TABLE enrollment_tokens       ENABLE ROW LEVEL SECURITY;
ALTER TABLE enrollment_tokens       FORCE ROW LEVEL SECURITY;
ALTER TABLE gym_memberships         ENABLE ROW LEVEL SECURITY;
ALTER TABLE gym_memberships         FORCE ROW LEVEL SECURITY;
ALTER TABLE gym_onboarding          ENABLE ROW LEVEL SECURITY;
ALTER TABLE gym_onboarding          FORCE ROW LEVEL SECURITY;
ALTER TABLE invoices                ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices                FORCE ROW LEVEL SECURITY;
ALTER TABLE membership_status_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE membership_status_history FORCE ROW LEVEL SECURITY;
ALTER TABLE org_billing_state       ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_billing_state       FORCE ROW LEVEL SECURITY;
ALTER TABLE org_capacity_purchases  ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_capacity_purchases  FORCE ROW LEVEL SECURITY;
ALTER TABLE org_subscriptions       ENABLE ROW LEVEL SECURITY;
ALTER TABLE org_subscriptions       FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_accounts        ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_accounts        FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_orders          ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_orders          FORCE ROW LEVEL SECURITY;
ALTER TABLE reconciliation_issues   ENABLE ROW LEVEL SECURITY;
ALTER TABLE reconciliation_issues   FORCE ROW LEVEL SECURITY;
ALTER TABLE refunds                 ENABLE ROW LEVEL SECURITY;
ALTER TABLE refunds                 FORCE ROW LEVEL SECURITY;
-- risk_events.org_id is nullable (an entity_type='user' event may have
-- none) -- treated the same as this bucket rather than the "global
-- rows" bucket below: a null-org_id row is platform-level, not
-- everyone's-tenant-data, so it should stay invisible (not universally
-- visible) under an org-scoped transaction. It's only ever read via
-- SUPER_ADMIN admin-console routes, which run with no org context
-- (app.org_id unset), where it stays visible exactly as it is today.
ALTER TABLE risk_events             ENABLE ROW LEVEL SECURITY;
ALTER TABLE risk_events             FORCE ROW LEVEL SECURITY;
ALTER TABLE support_tickets         ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_tickets         FORCE ROW LEVEL SECURITY;
-- AI Communication / follow-ups (docs/FOLLOWUPS.md): every table with org_id.
-- followup_price_versions and followup_platform are platform-level (the
-- founder's price book and switches), like coupons: no policy.
ALTER TABLE followup_settings         ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_settings         FORCE ROW LEVEL SECURITY;
ALTER TABLE followup_numbers          ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_numbers          FORCE ROW LEVEL SECURITY;
ALTER TABLE followup_line_terms       ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_line_terms       FORCE ROW LEVEL SECURITY;
ALTER TABLE followup_scripts          ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_scripts          FORCE ROW LEVEL SECURITY;
ALTER TABLE followup_script_versions  ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_script_versions  FORCE ROW LEVEL SECURITY;
ALTER TABLE followup_templates        ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_templates        FORCE ROW LEVEL SECURITY;
ALTER TABLE followup_sms_templates    ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_sms_templates    FORCE ROW LEVEL SECURITY;
ALTER TABLE followup_agents           ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_agents           FORCE ROW LEVEL SECURITY;
ALTER TABLE followup_agent_versions   ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_agent_versions   FORCE ROW LEVEL SECURITY;
ALTER TABLE followup_voices           ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_voices           FORCE ROW LEVEL SECURITY;
ALTER TABLE followup_rules            ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_rules            FORCE ROW LEVEL SECURITY;
ALTER TABLE followup_member_prefs     ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_member_prefs     FORCE ROW LEVEL SECURITY;
ALTER TABLE followup_consent_log      ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_consent_log      FORCE ROW LEVEL SECURITY;
ALTER TABLE followup_jobs             ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_jobs             FORCE ROW LEVEL SECURITY;
ALTER TABLE followup_callbacks        ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_callbacks        FORCE ROW LEVEL SECURITY;
ALTER TABLE followup_audio            ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_audio            FORCE ROW LEVEL SECURITY;
ALTER TABLE followup_balances         ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_balances         FORCE ROW LEVEL SECURITY;
ALTER TABLE followup_ledger           ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_ledger           FORCE ROW LEVEL SECURITY;
ALTER TABLE followup_orders           ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_orders           FORCE ROW LEVEL SECURITY;
ALTER TABLE followup_audit            ENABLE ROW LEVEL SECURITY;
ALTER TABLE followup_audit            FORCE ROW LEVEL SECURITY;


DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'billing_quotes','coupon_redemptions','branches','enrollment_tokens','gym_memberships','gym_onboarding',
    'invoices','membership_status_history','org_billing_state','org_capacity_purchases',
    'org_subscriptions','payment_accounts','payment_orders','reconciliation_issues',
    'refunds','risk_events','support_tickets',
    'followup_settings','followup_numbers','followup_line_terms','followup_scripts','followup_script_versions','followup_templates','followup_sms_templates','followup_agents','followup_agent_versions','followup_voices','followup_rules','followup_member_prefs','followup_consent_log','followup_jobs','followup_callbacks','followup_audio','followup_balances','followup_ledger','followup_orders','followup_audit'
  ] LOOP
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

-- ---- direct org_id, NULLABLE, genuinely global-when-null ----
-- shared_meals.org_id/client_id are both nullable (ON DELETE SET NULL /
-- kept nullable so a deleted sender never breaks an outstanding link --
-- see its own schema comment). The public preview route (share.js)
-- reads with no auth and no transaction at all, so it's unaffected by
-- this either way; this only matters for any future org-scoped
-- transactional read, where a null-org_id row (a share whose org was
-- since deleted) should stay visible rather than vanish.
ALTER TABLE shared_meals ENABLE ROW LEVEL SECURITY;
ALTER TABLE shared_meals FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  DROP POLICY IF EXISTS tenant_isolation ON shared_meals;
  CREATE POLICY tenant_isolation ON shared_meals USING (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR org_id IS NULL
    OR org_id = current_setting('app.org_id', true)
  ) WITH CHECK (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR org_id IS NULL
    OR org_id = current_setting('app.org_id', true)
  );
END $$;

-- shared_workouts is the exact same shape as shared_meals directly above
-- (nullable org_id/client_id, a sender-owned immutable snapshot, a public
-- unauthenticated preview route in workoutShare.js unaffected by RLS
-- either way) -- same policy, same reasoning, added when the workout-
-- sharing feature was merged so it never becomes a repeat of the
-- community_members/community_workout_shares production incident this
-- guard exists to prevent (see prodreadiness.test.js's own comment).
ALTER TABLE shared_workouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE shared_workouts FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  DROP POLICY IF EXISTS tenant_isolation ON shared_workouts;
  CREATE POLICY tenant_isolation ON shared_workouts USING (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR org_id IS NULL
    OR org_id = current_setting('app.org_id', true)
  ) WITH CHECK (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR org_id IS NULL
    OR org_id = current_setting('app.org_id', true)
  );
END $$;

-- ---- parent-scoped (org derived via a parent row) ----
ALTER TABLE payment_transactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_transactions FORCE ROW LEVEL SECURITY;
ALTER TABLE payment_events       ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_events       FORCE ROW LEVEL SECURITY;
ALTER TABLE support_messages     ENABLE ROW LEVEL SECURITY;
ALTER TABLE support_messages     FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  DROP POLICY IF EXISTS tenant_isolation ON payment_transactions;
  CREATE POLICY tenant_isolation ON payment_transactions USING (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR order_id IN (SELECT id FROM payment_orders WHERE org_id = current_setting('app.org_id', true))
  ) WITH CHECK (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR order_id IN (SELECT id FROM payment_orders WHERE org_id = current_setting('app.org_id', true))
  );

  -- payment_events.order_id is nullable (a webhook that never resolved
  -- to a known order) -- such a row stays invisible under an org-scoped
  -- transaction, same reasoning as risk_events above; reconciliation/
  -- admin reads run with no org context and are unaffected.
  DROP POLICY IF EXISTS tenant_isolation ON payment_events;
  CREATE POLICY tenant_isolation ON payment_events USING (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR order_id IN (SELECT id FROM payment_orders WHERE org_id = current_setting('app.org_id', true))
  ) WITH CHECK (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR order_id IN (SELECT id FROM payment_orders WHERE org_id = current_setting('app.org_id', true))
  );

  DROP POLICY IF EXISTS tenant_isolation ON support_messages;
  CREATE POLICY tenant_isolation ON support_messages USING (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR ticket_id IN (SELECT id FROM support_tickets WHERE org_id = current_setting('app.org_id', true))
  ) WITH CHECK (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR ticket_id IN (SELECT id FROM support_tickets WHERE org_id = current_setting('app.org_id', true))
  );
END $$;

-- ============================================================
-- INTENTIONALLY NOT RLS'd -- reviewed and excluded, not overlooked:
--
--   organizations, users*                    -- *users already has RLS above;
--                                                organizations is the tenant
--                                                root itself, resolved by id/
--                                                slug pre-auth (setup, login,
--                                                enrollment-token preview) with
--                                                no org context to scope by,
--                                                and carries no field more
--                                                sensitive than name/slug/
--                                                currency/timezone.
--   admin_audit_logs                         -- platform-admin action log,
--                                                not tenant data; every read
--                                                path is SUPER_ADMIN-only.
--   feature_flags                            -- platform config, admin-managed.
--   sk_packages, sk_pricing_rules,
--   sk_capacity_addons                       -- SK's own SaaS catalog/pricing,
--                                                identical for every org by
--                                                design (no org_id column at
--                                                all).
--   muscles, exercise_muscles                -- global exercise-library
--                                                reference/join data, no
--                                                tenant column.
--   ai_provider_cost_state                   -- singleton per provider
--                                                (PRIMARY KEY = provider),
--                                                platform-wide cost-safety
--                                                state, no tenant column.
--   ai_food_estimates, ai_food_feedback      -- food-estimation domain,
--                                                out of scope for this pass
--                                                (see phase1-foundational-
--                                                architecture's own audit).
--   communities, community_memberships,
--   community_invites, community_events,
--   community_event_reactions,
--   community_event_comments,
--   community_group_challenges               -- FRIEND COMMUNITIES. Cross-
--                                                tenant BY DESIGN: one
--                                                community's members belong
--                                                to different gyms (or none),
--                                                so there is no org_id to key
--                                                a tenant_isolation policy on,
--                                                and an org-keyed policy would
--                                                hide exactly the rows the
--                                                feature exists to show.
--                                                Access is an ACTIVE
--                                                membership row, enforced in
--                                                services/friendCommunities/
--                                                on every read and write.
--                                                NOTE for anyone touching those
--                                                services: aggregates there
--                                                read workouts/personal_records
--                                                of members in OTHER orgs, so
--                                                they must run as plain db.q()
--                                                reads, never inside db.tx() --
--                                                db.tx() engages app.org_id and
--                                                the client-scoped policies
--                                                above would silently drop
--                                                every other gym's rows.
--
--   demo_requests                            -- A PROSPECT'S request form,
--                                                submitted before any tenant
--                                                relationship exists -- there
--                                                is no org to key a policy on
--                                                (the gym_name they typed is a
--                                                string, not a tenant). Every
--                                                read/write path is either the
--                                                unauthenticated POST that
--                                                creates one, or a SUPER_ADMIN
--                                                console route, exactly like
--                                                admin_audit_logs above.
-- ============================================================

-- ============================================================
-- DEMO SYSTEM -- demo_sessions is the one demo table that names a tenant
-- (demo_org_id: the demo gym a session may see). Deliberately NOT called
-- org_id: a demo session is not a row BELONGING to that org, it is a
-- grant of access TO it, and the distinction matters when reading the
-- org-scoped policies above.
--
-- The policy is defense-in-depth only, exactly like every other policy
-- here: the real control is that requireAuth re-reads the session row and
-- its expiry on EVERY request (see auth.js's requireDemoSessionValid),
-- and that a demo JWT's org claim is minted server-side from demo_org_id
-- and never read from the client. A demo request runs with app.org_id set
-- to its own demo org, so the org-scoped branch below resolves to exactly
-- its own row -- one demo can never read another demo's session record,
-- its expiry, or its event trail.
-- ============================================================
ALTER TABLE demo_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE demo_sessions FORCE ROW LEVEL SECURITY;
ALTER TABLE demo_events   ENABLE ROW LEVEL SECURITY;
ALTER TABLE demo_events   FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  DROP POLICY IF EXISTS tenant_isolation ON demo_sessions;
  CREATE POLICY tenant_isolation ON demo_sessions USING (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR demo_org_id = current_setting('app.org_id', true)
  ) WITH CHECK (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR demo_org_id = current_setting('app.org_id', true)
  );

  DROP POLICY IF EXISTS tenant_isolation ON demo_events;
  CREATE POLICY tenant_isolation ON demo_events USING (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR session_id IN (SELECT id FROM demo_sessions WHERE demo_org_id = current_setting('app.org_id', true))
  ) WITH CHECK (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR session_id IN (SELECT id FROM demo_sessions WHERE demo_org_id = current_setting('app.org_id', true))
  );
END $$;


-- ============================================================
-- MANAGER PORTAL (backend/src/routes/manager.js). On PostgreSQL every
-- manager-portal query runs inside db.tx() with the caller's org (see
-- routes/manager.js's scoped()), so for these routes RLS is a real second
-- line under the WHERE org_id = ? every query also carries -- not only for
-- multi-row writes. account_invites is read with no org context when a
-- person accepts an invite (they are not signed in yet), where the policy
-- leaves it visible exactly like every other table here.
-- ============================================================
ALTER TABLE payment_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_adjustments FORCE ROW LEVEL SECURITY;
ALTER TABLE gym_audit_logs      ENABLE ROW LEVEL SECURITY;
ALTER TABLE gym_audit_logs      FORCE ROW LEVEL SECURITY;
ALTER TABLE account_invites     ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_invites     FORCE ROW LEVEL SECURITY;
ALTER TABLE member_notes        ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_notes        FORCE ROW LEVEL SECURITY;
ALTER TABLE gym_leads           ENABLE ROW LEVEL SECURITY;
ALTER TABLE gym_leads           FORCE ROW LEVEL SECURITY;
ALTER TABLE health_declarations ENABLE ROW LEVEL SECURITY;
ALTER TABLE health_declarations FORCE ROW LEVEL SECURITY;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['payment_adjustments','gym_audit_logs','account_invites','member_notes','gym_leads'] LOOP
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

-- ---- Gym OS Jarvis (owner assistant): conversations, pending runs, audit ----
-- jarvis_answers is platform-level (no org_id, no policy -- like sk_packages):
-- answers to general questions, shared by every gym, with nothing of a gym in them.
ALTER TABLE jarvis_conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE jarvis_conversations FORCE ROW LEVEL SECURITY;
ALTER TABLE jarvis_messages      ENABLE ROW LEVEL SECURITY;
ALTER TABLE jarvis_messages      FORCE ROW LEVEL SECURITY;
ALTER TABLE jarvis_runs          ENABLE ROW LEVEL SECURITY;
ALTER TABLE jarvis_runs          FORCE ROW LEVEL SECURITY;
ALTER TABLE jarvis_audit         ENABLE ROW LEVEL SECURITY;
ALTER TABLE jarvis_audit         FORCE ROW LEVEL SECURITY;
ALTER TABLE jarvis_memory        ENABLE ROW LEVEL SECURITY;
ALTER TABLE jarvis_memory        FORCE ROW LEVEL SECURITY;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['jarvis_conversations','jarvis_messages','jarvis_runs','jarvis_audit','jarvis_memory'] LOOP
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

-- ============================================================
-- EXISTING-MEMBER ONBOARDING (backend/src/routes/memberOnboarding.js).
-- Staff routes run inside db.tx() with the caller's org, so these policies
-- are a real second line under every query's own org_id filter. A member
-- opening an invite is not signed in yet: that lookup runs without an org
-- context, where the policy leaves rows visible exactly like the tables
-- above -- and the route finds the row only by its unguessable token.
-- ============================================================
ALTER TABLE member_import_batches ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_import_batches FORCE ROW LEVEL SECURITY;
ALTER TABLE member_import_rows    ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_import_rows    FORCE ROW LEVEL SECURITY;
ALTER TABLE member_invites        ENABLE ROW LEVEL SECURITY;
ALTER TABLE member_invites        FORCE ROW LEVEL SECURITY;
ALTER TABLE gym_setup_progress    ENABLE ROW LEVEL SECURITY;
ALTER TABLE gym_setup_progress    FORCE ROW LEVEL SECURITY;
DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['member_import_batches','member_import_rows','member_invites','gym_setup_progress'] LOOP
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

-- Health declarations hold medical answers, so their policy is STRICT:
-- with no gym context (unset, empty or another gym) a query sees and
-- writes nothing -- unlike the tables above, a missing context is never
-- "everything". Every reader sets it: the portal through scoped()/write(),
-- the member app, export and account deletion through db.tx(fn, { orgId }).
-- Deleting a gym or a member still removes them (ON DELETE CASCADE runs
-- beneath row-level security).
--
-- One narrow exception, for READING and DELETING only: the member's own
-- rows, when the server sets app.self_client_id to the signed-in member's
-- own clients.id (routes/me.js does, for export and account deletion). A
-- declaration keeps the gym it was signed at, and a member can move gyms
-- (gymExit.js, enrollment.js) -- without this, their own declarations from
-- a gym they left would be invisible to their export and survive their
-- account deletion. Nothing is ever written through the exception.
--
-- So the exception is its own SELECT and DELETE policies, never part of
-- the FOR ALL policy: a FOR ALL policy's USING also picks the rows an
-- UPDATE may touch, and with the exception there, a member with a gym
-- context set could have UPDATEd a declaration from a gym they left
-- (visible through self) to org_id = their new gym (passing WITH CHECK)
-- -- moving medical answers into another gym's view. Permissive policies
-- are OR-ed per command, so:
--   SELECT, DELETE  this gym's rows, or the member's own
--   INSERT, UPDATE  this gym's rows only (USING and WITH CHECK)
-- One DO block, one statement: there is no moment without a policy.
DO $$
BEGIN
  DROP POLICY IF EXISTS tenant_isolation ON health_declarations;
  DROP POLICY IF EXISTS member_self_read ON health_declarations;
  DROP POLICY IF EXISTS member_self_delete ON health_declarations;
  CREATE POLICY tenant_isolation ON health_declarations
    USING (org_id = NULLIF(current_setting('app.org_id', true), ''))
    WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), ''));
  CREATE POLICY member_self_read ON health_declarations FOR SELECT
    USING (client_id = NULLIF(current_setting('app.self_client_id', true), ''));
  CREATE POLICY member_self_delete ON health_declarations FOR DELETE
    USING (client_id = NULLIF(current_setting('app.self_client_id', true), ''));
END $$;

-- ---- private concerns (routes/concerns.js) ----
-- Standard tenant policy: when app.org_id is set (inside db.tx with an
-- org), only that gym's concerns are visible or writable. The concerns
-- routes read with plain db.q() and filter by org_id/author/category in
-- every query through services/concerns/access.js -- that is the primary
-- control; this is the same defense-in-depth layer every org table gets.
ALTER TABLE private_concerns ENABLE ROW LEVEL SECURITY;
ALTER TABLE private_concerns FORCE ROW LEVEL SECURITY;
DO $$
BEGIN
  DROP POLICY IF EXISTS tenant_isolation ON private_concerns;
  CREATE POLICY tenant_isolation ON private_concerns USING (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR org_id = current_setting('app.org_id', true)
  ) WITH CHECK (
    NULLIF(current_setting('app.org_id', true), '') IS NULL
    OR org_id = current_setting('app.org_id', true)
  );
END $$;
