# Production Readiness Checklist: Phase 0 + fail-closed RLS

**Branch:** `eng/phase0-security-integration`, local only, not pushed. It is Phase 0 (`eng/phase0-stability`) merged with `security/rls-tenant-isolation-hardening` (`f9eb6a8`), plus the blocker fixes from 2026-12-08.

**Every step that touches Neon, Vercel or GitHub needs explicit founder approval. None of them has been run.** Production is untouched: no deploy, no migration, no permission or environment change.

Steps are in order. **Any "stop if" condition ends the rollout; production stays as it is.**

## A. Done locally (evidence in `docs/excellence/evidence/`)

- [x] Backend suite: **2,206 pass, 0 fail**, 16 skipped (PostgreSQL-only).
- [x] Frontend `vitest`: **289/289**. Production build OK. The frontend is unchanged since `fbbe8a7`.
- [x] Tenant-isolation fuzzer clean: 312 routes, 33,980 requests, plus 380 body/query routes; 0 findings.
- [x] Payment matrix 15 rows (M1–M15) and consistency 6: 21/21 pass.
- [x] Login: per-IP burst, per-account cooldown, per-IP stuffing limit, password-reset recovery (27 tests).
- [x] Fail-closed RLS on the PostgreSQL engine **as a NOSUPERUSER NOBYPASSRLS role**:
  - DB-level probe: 23/23.
  - Real app over HTTP: 15/15.
  - Compatibility matrix: old/new code × old/new policies.
- [x] Upgrade from production's schema (`929d32e`) → `db:init` → `RLS_FAIL_CLOSED=apply` → rollback with `down.sql` → re-apply. Rehearsed; idempotent.
- [ ] **Real PostgreSQL / Neon: BLOCKED.** No Neon branch was provided. Concurrency (M6c), separate-session pooling and real role logins are unverified (section B).
- [ ] **Founder decisions:**
  - Block this rollout: D-02 (adopt fail-closed RLS), D-03 (migrate and deploy), D-06 (Upstash).
  - Do not block it: D-12–D-19 (see PAYMENT_DECISIONS_REQUIRED).

## B. Neon branch rehearsal (needs approval; the founder runs it or provides the URLs)

1. [ ] **Create a branch** of production in the Neon console. Record its name and time; it is the recovery point. **Reset the passwords of the branch's roles**, because a branch copies production's credentials.
2. [ ] **Give the two branch URLs to the engineer**, not in chat. Save them to `C:\Users\kaush\OneDrive\Desktop\barbell\neon-branch.env` as `NEON_BRANCH_ADMIN_URL=` and `NEON_BRANCH_APP_URL=`. They are loaded as environment variables only and never printed.
3. [ ] **Role posture, read-only, as admin:** run the queries in DATABASE_MIGRATION_REVIEW §5 and `node backend/scripts/rls-verify.js`.
   - **Stop if** `skos_app` is a superuser, has BYPASSRLS, or owns any table.
4. [ ] **Migrate the branch, stage 1** (schema only; policies unchanged), as admin, from the repository root:
   ```powershell
   $env:DATABASE_URL = $env:NEON_BRANCH_ADMIN_URL; npm run db:init; npm run db:check
   ```
   - Expect `RLS policies NOT changed: ... fail-open policies` and `OK — 164 tables`.
   - Run it twice; the second run must change nothing.
5. [ ] **Grants:** `skos_app` needs `SELECT, INSERT, UPDATE, DELETE` on the 5 Manager Portal tables (DATABASE_MIGRATION_REVIEW §5).
6. [ ] **Stage 2** (policies), as admin:
   ```powershell
   $env:DATABASE_URL = $env:NEON_BRANCH_ADMIN_URL; $env:RLS_FAIL_CLOSED = "apply"; npm run db:init
   ```
   - The fail-open policy count must be 0.
7. [ ] **PostgreSQL suites on the branch, as the runtime role** (from `backend/`). **They write rows: never point them at production.**
   ```powershell
   $env:TEST_DATABASE_URL = $env:NEON_BRANCH_ADMIN_URL; node --test --test-concurrency=1 test/rlsTenantIsolation.test.js test/crossGymFlowsPg.test.js test/financialRls.test.js test/managerPortal.test.js test/communityPg.test.js test/followupsPg.test.js test/groupByParamsPg.test.js test/couponsBarbellPlan.test.js
   ```
   - These suites create their own NOSUPERUSER NOBYPASSRLS login role, in a throwaway schema they drop afterwards.
   - They cover concurrency, pool reuse and the Manager Portal HTTP flows. PGlite could not run any of these.
   - **Stop if** any fails.
8. [ ] **Rollback rehearsal on the branch:**
   - Run `database/migrations/2026-11-16_rls_fail_closed/down.sql` as admin, then `up.sql`. Both must succeed.
   - Delete the branch when finished.

## C. Production (needs approval, after B passes)

Code must be live **before** the policy swap. The old code on fail-closed policies shows empty pages (compatibility matrix, case A).

9. [ ] **Back up:** create a fresh Neon branch of production immediately before step 10.
10. [ ] **Stage 1 migration** as admin: `npm run db:init`, then `npm run db:check`. Additive.
    - The new Manager Portal tables have **no RLS** until step 13; application `WHERE org_id` checks still apply. Keep this window short.
11. [ ] **Grants** on production, if step 5 needed them.
12. [ ] **Deploy the code.** Merge through a pull request or deploy the branch.
    - Vercel builds only commits by the owner account; an owner empty commit may be needed.
    - **Stop if** the build fails.
    - Smoke test while the policies are still fail-open (case D, verified locally).
13. [ ] **Stage 2:** `RLS_FAIL_CLOSED=apply npm run db:init` as admin. Run it at a quiet hour.
14. [ ] **Smoke test:**
    - `GET /api/ready` → 200.
    - `GET /api/manager/session` without a cookie → 401.
    - Owner login. Home, Business and Manager Portal "collected this month" are identical.
    - A member can see their own data; a gym-less account can open `/auth/me` and sign out everywhere.
    - Change the password on device A and device B is signed out.
    - A Manager Portal invite link opens and can be accepted.
    - The startup log shows `Rate limiting: using Upstash Redis`, or the IN-MEMORY warning (D-06).
15. [ ] **Release note** to owners (D-15).

## D. Rollback

| Trigger | Action |
|---|---|
| Smoke test fails after step 13 | **Policies first:** run `down.sql` as admin (restores the fail-open policies, including the Manager Portal tables). Then redeploy the previous build if needed. Verified locally: the old code works on the rolled-back schema. |
| Smoke test fails after step 12, before step 13 | Redeploy the previous Vercel build. Nothing else to undo. |
| Stage 1 migration errors | Re-run it; it is idempotent. The old code works on a partial schema. |
| Data corruption (not expected; nothing is rewritten) | Restore from the step 9 branch. Later writes are lost. |

## E. Rate limiting in production (D-06)

**Not verified:** no Vercel or Upstash access was available.

**Required:**
- Two **Production** environment variables on the Vercel backend project: `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`.
- An Upstash Redis database, using the REST API. A region near the Vercel functions, e.g. `ap-south-1`, is recommended.

**Without them,** every limit counts per serverless instance, and the account cooldown is weaker by the number of warm instances.

**How to check without revealing secrets:**
- Vercel → Project → Settings → Environment Variables lists the two **names**; or
- after deploy, the function log prints `Rate limiting: using Upstash Redis`.
