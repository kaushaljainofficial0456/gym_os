-- ============================================================
-- Gym paywall: 7-day free trial, then "Get subscription"
-- Prepared 2026-12-06. NOT APPLIED.
-- ============================================================
--
-- What it does
--   1. One nullable column, org_billing_state.trial_ends_at. New gyms get
--      sign-up time + 7 days there; NULL means no trial.
--   2. A billing row (status SETUP, no trial) for every gym that has none:
--      the gyms made before Enterprise onboarding. Without a row the new
--      code treats a gym as outside the billing system and leaves it open;
--      with one it is locked until it pays or you unlock it.
--   Nothing else is changed: no row is updated or deleted.
--
-- What happens when the code deploys (backend/src/services/enterprise/gymAccess.js)
--   * A gym with a paid package that has not run out: unchanged.
--   * A gym you set ACTIVE in the admin console with no package (pilot and
--     free gyms): unchanged.
--   * Every other gym is LOCKED: its owner sees "Get subscription", its
--     trainers and members see "ask your gym owner". This includes gyms
--     still in SETUP or PAYMENT_PENDING (no trial: the trial is only for
--     gyms that sign up after the deploy), gyms whose package expired, and
--     the gyms step 2 gives a row to. This is the decision you made: lock
--     every unpaid gym, unlock pilot gyms by hand.
--   * Unlock a gym by hand: admin console -> Gyms -> the gym -> "Unlock
--     gym" (the Reactivate action; audited).
--   * Independent clients: not affected (they have their own plan).
--   * The live demo: not affected.
--
-- Before you apply it: see who will be locked, and unlock pilot gyms first
-- if you do not want them to see the lock screen for even a minute.
--   SELECT o.id, o.name, o.created_at, COALESCE(b.status, '(no row)') AS billing_status
--     FROM organizations o
--     LEFT JOIN org_billing_state b ON b.org_id = o.id
--    WHERE o.type = 'gym'
--      AND COALESCE(b.status, 'SETUP') <> 'SUSPENDED'
--      AND NOT EXISTS (SELECT 1 FROM org_subscriptions s
--                       WHERE s.org_id = o.id AND s.status = 'ACTIVE'
--                         AND (s.end_date IS NULL OR s.end_date::timestamptz > now()))
--      AND NOT (COALESCE(b.status, 'SETUP') = 'ACTIVE'
--               AND NOT EXISTS (SELECT 1 FROM org_subscriptions s
--                                WHERE s.org_id = o.id AND s.status = 'ACTIVE'))
--    ORDER BY o.created_at;
--   (The demo gym may appear if its package lapsed; demo sessions are never
--   locked, so ignore it.)
--
-- Why it is safe
--   * ADD COLUMN ... NULL with no default is metadata-only in Postgres 11+.
--   * The INSERT adds rows only where none exist (NOT EXISTS + ON CONFLICT
--     DO NOTHING); running the file twice changes nothing the second time.
--   * The code deployed today reads a SETUP row exactly as it reads a
--     missing one (the Enterprise screen already treats "no row" as SETUP),
--     so applying this before the deploy changes nothing anyone sees.
--   * database/schema.sql lists the column, so `npm run db:check` holds
--     the Vercel deploy of this branch until it exists: apply this first.
--
-- How to apply (admin role, not the runtime role)
--   psql "$ADMIN_DATABASE_URL" -f database/migrations/2026-12-06_gym_paywall.sql
--   Not `npm run db:init` on production: that adds only the column, not
--   step 2, and every old gym would stay open.
--
-- Verify
--   SELECT column_name FROM information_schema.columns
--    WHERE table_name = 'org_billing_state' AND column_name = 'trial_ends_at';   -- 1 row
--   SELECT COUNT(*) FROM organizations o
--    WHERE o.type = 'gym'
--      AND NOT EXISTS (SELECT 1 FROM org_billing_state b WHERE b.org_id = o.id);  -- 0
--
-- If the lock has to come off for everyone, quickly
--   Set GYM_PAYWALL=off for Production in Vercel and redeploy (env changes
--   apply only to new deployments). Nothing in the database needs to
--   change; remove the variable to turn the paywall back on.
--
-- Roll back (only after reverting the code)
--   Leave the rows: the code before this reads them exactly like no row.
--   The column can stay too; to remove it:
--   ALTER TABLE org_billing_state DROP COLUMN IF EXISTS trial_ends_at;

BEGIN;

ALTER TABLE org_billing_state ADD COLUMN IF NOT EXISTS trial_ends_at TEXT;

INSERT INTO org_billing_state (org_id, status, reserved_slots, updated_at)
SELECT o.id, 'SETUP', 0, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
  FROM organizations o
 WHERE o.type = 'gym'
   AND NOT EXISTS (SELECT 1 FROM org_billing_state b WHERE b.org_id = o.id)
ON CONFLICT (org_id) DO NOTHING;

COMMIT;
