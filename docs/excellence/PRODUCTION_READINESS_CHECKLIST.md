# Production Readiness Checklist: Phase 0

**Every step that touches Neon, Vercel or GitHub needs explicit founder approval. None of them has been run.**

Steps are in order. **Any "stop if" condition ends the rollout; production stays as it is.**

## A. Before approval (done locally)

- [x] Backend suite green: 2,191 pass, 0 fail, 14 skipped (Postgres-only).
- [x] Frontend `vitest`: 289/289. Production build: OK.
- [x] Tenant-isolation fuzzer clean (312 routes, 33,980 requests).
- [x] Payment matrix (13 rows) and consistency (6) pass.
- [x] Session revocation (16) and the login-burst test pass.
- [x] Migration rehearsed on the PostgreSQL engine: additive, idempotent, compatible with the code production runs today.
- [x] RLS behaviour of the Phase 0 SQL checked as a non-superuser role.
- [ ] **Founder decisions:** D-03 (migrate and deploy), D-06 (rate-limit store), D-15 (release note). D-12, D-13, D-14 and D-16–D-19 do **not** block this deploy.

## B. Pre-production on a Neon **branch** (needs approval)

1. [ ] **Back up.** Create a Neon branch of production. Record its name and time. It is the recovery point.
2. [ ] **Check the role, read-only, on that branch.** Run the queries in DATABASE_MIGRATION_REVIEW §5 as the admin role.
   - **Stop if** `skos_app` is a superuser or has BYPASSRLS, or if `skos_app` owns the tables.
3. [ ] **Rehearse the migration on the branch**, as the admin role (from the repository root):
   ```powershell
   $env:DATABASE_URL = "<neon BRANCH admin url>"; npm run db:init; npm run db:check
   ```
   Run it a second time; it must change nothing.
   - **Stop if** either run errors, or `db:check` is not `OK — 164 tables`.
4. [ ] **Grants.** The role-grants query must show `DELETE,INSERT,SELECT,UPDATE` for `skos_app` on the 5 new tables. If it doesn't, grant them on the branch (as admin) and note it for production.
5. [ ] **Real PostgreSQL tests against the branch, using the runtime role** (from `backend/`):
   ```powershell
   $env:TEST_DATABASE_URL = "<neon BRANCH skos_app url>"; node --test --test-concurrency=1 test/communityPg.test.js test/couponsBarbellPlan.test.js test/financialRls.test.js test/followups.test.js test/followupsHardening.test.js test/followupsPg.test.js test/groupByParamsPg.test.js test/managerPortal.test.js
   ```
   - These include the concurrency and RLS tests PGlite cannot run.
   - **Stop if** any fails. On PGlite, unmodified `main` fails the same 8, for environment reasons; real PostgreSQL must pass them.
   - **Warning:** these tests write rows. **Never point them at production.**
6. [ ] **Optional:** run the branch's `rls-verify.js` against the branch with the runtime role, to record the role's posture.

## C. Production (needs approval, after B passes)

7. [ ] **Migrate production** as the admin role: `npm run db:init`, then `npm run db:check`. Additive; about 1–2 s of DDL, with a brief lock on `users` for the CHECK swap. Run it at a quiet hour.
8. [ ] **Grants** on production, if step 4 needed them.
9. [ ] **Deploy.** Merge `eng/phase0-stability` through a pull request, or deploy the branch. **Vercel only builds commits by the owner account** (see memory: an owner empty commit may be needed).
   - **Stop if** the Vercel build fails.
10. [ ] **Smoke test:**
    - `GET /api/ready` → 200.
    - `GET /api/manager/session` without a cookie → **401** (not 404: the Manager Portal is now live).
    - Owner login works. The Home, Business and Manager Portal "collected this month" figures are **identical**.
    - On a test account: change the password on device A, and device B is signed out.
    - The Vercel function log shows `Rate limiting: using Upstash Redis` **or** the IN-MEMORY warning. Record which, for D-06.
11. [ ] **Release note** to owners (D-15): revenue now excludes refunds and failed payments.

## D. Rollback

| Trigger | Action |
|---|---|
| Smoke test fails after deploy | Redeploy the previous Vercel build. The schema stays: old code is verified compatible with it. |
| Migration errors | Re-run it (idempotent). The old code keeps working on the partial schema. |
| Data corruption (not expected; nothing is rewritten) | Restore from the step 1 Neon branch. All writes after it are lost. |

## E. Explicitly out of scope for this deploy

- **Merging the RLS hardening branch.** It needs regeneration (see SECURITY_VERIFICATION_REPORT §3) and its own rollout.
- **Phase 1.**
