# BARBELL Phase 0: Production Stability and Core Reliability

**Branch:** `eng/phase0-stability`, cut from `origin/main` `fbbe8a7`. Nothing is committed, pushed or merged.

**Production:** no migration run, no data touched, nothing deployed.

**Date:** 2026-12-07

## Verdict

**Phase 0 passes its local validation criteria. It does not yet pass in production.**

- **Locally:** every finding below is fixed and has a regression test that fails on the old code.
- **Production:** it still runs the `f62f973`/`929d32e` era code. Production validation needs four founder approvals, listed under "Decisions requiring founder approval" below:
  - the Neon migration (`npm run db:init`),
  - a grants check,
  - a deploy,
  - a post-deploy smoke test.

**Phase 1 has not started.**

---

## 1. Completed work

### Area 1: Production and `main` synchronisation

**Finding DRIFT-01: production is about 12 commits behind `main`. Every `main` deploy since `ff8a7c8` has failed.**

**Evidence:**
- GitHub commit statuses for the Vercel `gym-os` project:
  - `fbbe8a7` and `6191d2d`: **failure**.
  - `62abf13`: pending.
  - Last success: `929d32e`, `74ea2cd`, `ff8a7c8`.
- On production, `/api/manager/session` answers 404 where other routes answer 401, so the Manager Portal isn't deployed.

**Root cause:**
- The Vercel build runs `npm run db:check && npm run build`.
- `db:check` compares the expected schema with Neon's actual schema and fails the build when tables are missing.
- The Manager Portal added 5 tables (`payment_adjustments`, `gym_audit_logs`, `account_invites`, `member_notes`, `gym_leads`), and nobody ran `db:init` against Neon.
- I reproduced exactly that failure on a production-shaped Postgres. I could not read the Vercel build log itself (no Vercel access).

**Customer and business impact:**
- Nothing merged to `main` since `929d32e` has reached gyms, including the whole Manager Portal and every fix since.
- The team believes features are live when they aren't.
- The `db:check` gate itself worked as designed: it blocked deploying code whose tables don't exist, which would have meant 500s.

**Fix:** a process step, not code. Run the additive migration (Area 2), then redeploy. Founder approval needed: D-03.

### Area 2: Database migration assessment

The migration was rehearsed on PGlite (Postgres 19) carrying the `f62f973` schema plus seeded production-like data: 29 users, 25 subscriptions, 150 payments. `main`'s `init-db` was then run on it.

**What the migration does:**
- **5 new tables.** RLS is enabled and forced on each.
- **30 new columns on existing tables.** This includes Phase 0's `users.sessions_revoked_at`. All are nullable or defaulted; there are no rewrites. *(Corrected from "33" by the final verification, which measured the catalogue directly; see DATABASE_MIGRATION_REVIEW.md.)*
- **6 new indexes,** two of which are partial unique idempotency indexes.
- **The `users_role_check` CHECK is widened to allow `MANAGER`.** This happens inside one atomic `DO` block.

**Results:**
- `db:check` passes afterwards (164 tables).
- A second run changes nothing (idempotent).
- All existing rows are preserved.
- Nothing is dropped and no data is deleted.

**Production-only unknown:** `init-db` issues no GRANTs. Whether the runtime role (`skos_app`) can read and write the 5 new tables depends on Neon's default privileges. If it can't, the Manager Portal returns 500s even after a successful deploy. A check query is in the deployment section.

### Area 3: Multi-tenant security review

**Method:** a systematic fuzzer, `backend/test/crossTenantIsolation.test.js`, which now runs in the normal suite.

- **Enumeration:** it lists every route from the live Express routers: 312 id-taking routes and 380 non-param routes.
- **Seeding:** it seeds two gyms through the real seed scripts, plus a generic filler, so 72 of 79 tables hold a gym-A row.
- **Probing:** it hits every route as gym B's owner, manager, trainer and member, using gym A's identifiers in path params, request bodies and query strings. About 35,500 requests in total.
- **Bodies:** request bodies are generated from each route's own Zod schema, so validators don't reject the probe before the lookup runs.
- **Oracles:**
  - **Read oracle:** any gym-A sentinel id, email or name appearing in a response.
  - **Write oracle:** SQLite triggers record any insert, update or delete touching a gym-A row.
  - **Error check:** any 500 or dropped connection fails the test.
- **Oracle validation:**
  - A deliberately planted hole in `resolveClient` produced 47 findings.
  - The real exercise leak below was caught before its fix and is clean after it.

**Result after fixes: 0 cross-gym reads, 0 cross-gym writes, 0 server errors.**

**Findings fixed:**

| ID | Finding | Impact | Fix |
|---|---|---|---|
| XT-01 | A trainer could put **another gym's private custom exercise** into a template or workout by id. It then showed in `GET /api/workouts/exercises/recent` and in template and workout views. | Cross-gym data disclosure: another gym's exercise names, cues and instructions. | `exercisesVisibleToOrg()` checks every `exercise_id` (global, or this gym's own) on template create and update, assign, workout update and add-exercise. Anything else is a 400 `unknown_exercise`. |
| TX-01 | Template create, workout update and assign were not atomic. A failure mid-way left an orphan template, or a **workout with its exercises deleted**. | A trainer's programme silently emptied; 500s. | Wrapped in `db.tx`. |
| ERR-01 | The central error handler turned **every thrown 4xx into a 500**. Examples: "Order not found", "could not be verified", malformed JSON, inline Zod `.parse` failures, access-provider 400/404 errors. | Users saw "something went wrong" instead of the real reason. 500s polluted monitoring and hid real incidents. | The handler keeps 4xx statuses, returns 400 with field details for `ZodError`, and never echoes request bodies. |

**Reviewed and harmless:** some foreign-id requests return 2xx with self-scoped or empty results, for example `notifications/:id/read` and `attendance/records/:id/audit`. Each was checked by hand.

### Area 4: Authentication and session revocation

**Finding SEC-03: a JWT stayed valid for its full 7 days whatever happened.** Changing your password, resetting it, or suspecting a stolen phone did not sign anyone out.

**Impact:** an attacker holding a stolen token or a borrowed phone kept full access after the owner changed the password, the standard response to a compromise. This applies to gym owners too, whose accounts hold member and payment data.

**Fix:**
- **New column:** `users.sessions_revoked_at`. `requireAuth` rejects any token issued before it with 401 `session_revoked` and clears the cookie.
- **Change password:** signs out every other device and re-issues this device's token, keeping its gym context.
- **Reset password:** signs out every device.
- **New `POST /api/auth/logout-all`:** sign out everywhere. API only; no UI was added.
- **Missing column:** if the column doesn't exist yet, the code falls back to the old behaviour, so a deploy before the migration doesn't break login.

**Regression tests:** `test/phase0Regressions.test.js`, 13 tests.

### Area 5: Production rate limiting

| ID | Finding | Impact | Fix |
|---|---|---|---|
| RL-01 | The failed-login lock (5 per email+IP per minute) **was bypassable with parallel requests**. It read the count, ran bcrypt (slow), then recorded the failure, so a burst all read "under the limit". Measured: **20 of 20** parallel guesses reached the password check; the lock should allow 5. | Password guessing ran at the per-IP ceiling (30/min) instead of 5/min. Same with the Upstash store, because it used get-then-set. | Each attempt is now **reserved atomically before the password check**: Redis `INCR` on Upstash, a synchronous increment in memory. A successful login still clears the count. Measured after: at most 5 checks, 15 or more answered 429. |
| RL-02 | Without `UPSTASH_REDIS_REST_*`, production silently uses per-instance memory counters. Every limit multiplies by the number of warm serverless instances. | Limits are weaker than documented, and nobody can tell from outside. | A loud `WARNING: rate limiting is IN-MEMORY` line at startup on Vercel or in production. The founder can check Vercel function logs: D-06. |

**Checked and fine:** `trust proxy` is on for Vercel. Vercel overwrites `X-Forwarded-For` at its edge (per Vercel's request-headers docs), so clients can't spoof `req.ip`.

**Not done on purpose:** no live burst test against production. It would write rate-limit state to production and could lock real accounts.

### Area 6: Payment and membership consistency

I traced every writer of `payments`, `subscriptions`, `payment_adjustments` and `refunds`:
- Business-tab subscription and payment routes.
- Manager Portal memberships, payments and adjustments.
- Razorpay enrolment and renewal.
- Online refunds.
- The lifecycle service.
- Gym exit.

I compared those writers against every screen that reports money.

| ID | Finding | Impact | Fix |
|---|---|---|---|
| PAY-01 | **Six screens computed "collected this month" five different ways.** The Manager Portal netted out manual refunds. The Business pulse counted gross. The Business page overview, its 6-month trend and analytics, and the Home dashboard summed **every payment row, failed ones included**. The Home dashboard also used the UTC month. **None of them subtracted an online (Razorpay) refund**, because a provider refund only writes the `refunds` table. | One gym saw different revenue on different screens. Refunds and failed payments inflated revenue. It is the number owners plan around. | One definition, in `services/payments/revenue.js`: paid rows by `paid_at`, plus signed adjustments by `created_at`, minus successful online refunds of member payments by `updated_at`. The gym's own Barbell-plan refunds are excluded. All six screens now use it. |
| PAY-02 | Recording a desk payment marked the membership paid only when **one payment alone** covered the price. ₹400 + ₹600 against ₹1,000 stayed "pending" forever. The double-tap guard, insert and status update were also not atomic. | Members chased for money they had paid. Outstanding totals overstated. A concurrent double tap could book money twice. | Paid is now compared against the **sum** of payments plus adjustments, the Manager Portal's rule. The check, insert and update run in one transaction, with the member row locked (`FOR UPDATE`) on Postgres. |
| PAY-03 | A full online refund cancelled the member's **newest** membership, not the one the order paid for. | After a later purchase, refunding an old order ended the wrong (current) membership. | Uses the membership linked through the order's payment row; the old lookup is kept only as a fallback. |

**Regression tests:** `test/paymentConsistency.test.js`, 6 tests.
- One month of money flows through every writer: two partial desk payments, a manual refund, an online payment with a partial provider refund, a failed payment row, and a refund of the gym's own Barbell plan.
- It then asserts that **all six screens** report the same net change (₹950).
- PAY-03 drives a real (mock-provider) full refund.

---

## 2. Files modified

| File | Change |
|---|---|
| `backend/src/index.js` | 4xx and Zod preserved in the error handler (ERR-01). In-memory rate-limit warning (RL-02). |
| `backend/src/validate.js` | Exposes `mw.schema`; used only by the fuzzer. |
| `backend/src/auth.js` | `getUserAuthStateCached`, `revokeUserSessions`, the revocation check in `requireAuth` (SEC-03). |
| `backend/src/routes/auth.js` | Revocation on change and reset password, `POST /logout-all`, atomic login lock (RL-01). |
| `backend/src/rateLimit.js` | `MemoryStore.increment` (atomic). |
| `backend/src/routes/workouts.js` | `exercisesVisibleToOrg` (XT-01). Transactions (TX-01). |
| `backend/src/routes/admin.js` | Atomic, sum-based desk payment (PAY-02). Overview, trend and analytics on the shared revenue (PAY-01). |
| `backend/src/routes/dashboard.js` | Home dashboard revenue: gym month, net (PAY-01). |
| `backend/src/routes/manager.js` | Reports include online refunds (PAY-01). |
| `backend/src/services/gymPulse.js` | Pulse revenue and series net. New `grossThisMonth` and `refundedThisMonth` fields (PAY-01). |
| `backend/src/services/payments/refunds.js` | Refunds the right membership (PAY-03). |
| `backend/src/services/payments/revenue.js` | **New.** The single revenue definition. |
| `backend/scripts/init-db.js`, `database/schema.sql` | `users.sessions_revoked_at INTEGER` (nullable). |
| `backend/test/crossTenantIsolation.test.js` | **New.** Cross-tenant fuzzer. |
| `backend/test/phase0Regressions.test.js` | **New.** SEC-03, ERR-01, XT-01, TX-01. |
| `backend/test/paymentConsistency.test.js` | **New.** PAY-01/02/03. |
| `backend/test/loginAttemptStore.test.js` | RL-01 parallel-burst test added. |
| `backend/test/trainer-apis.test.js`, `backend/test/workoutAssignSchema.test.js` | Their fake databases gained `tx()`, matching the real adapter. |
| `docs/excellence/*` | This report, plus the logs updated. |

## 3. Tests executed and results

| Suite | Result |
|---|---|
| Backend `node --test` (SQLite) | **2,175 pass, 0 fail**, 14 skipped (Postgres-only tests), 2,189 total. |
| Frontend `vitest run` | **289 / 289 pass** (28 files). |
| Frontend `vite build` | **OK.** |
| Postgres-gated tests on PGlite (8 files, 138 tests) | 130 pass, 8 fail. **Unmodified `main` fails exactly the same 8 tests.** They are PGlite limits, not regressions: 3 concurrency tests, because PGlite serves every connection from one session; 1 RLS test, because the connection is a superuser and bypasses RLS; 4 Manager Portal tests that follow from those. |
| Revenue SQL on Postgres (migrated production-shaped DB) | Runs inside and outside an RLS transaction. |
| Migration rehearsal (PGlite, production-shaped) | Clean: gate passes, idempotent, data preserved. |
| **Mutation checks:** each fix reverted, then its tests re-run | Session, error and exercise fixes: 8 of 13 tests fail. Login burst: 20 of 20 guesses got through (test fails). Payment fixes: 4 of 6 tests fail. Every fix is guarded by at least one test that fails without it. |

## 4. Security findings

| ID | Severity | Status |
|---|---|---|
| XT-01 cross-gym custom exercise via trainer builder | Medium (disclosure across tenants) | **Fixed**, tested, fuzzer-guarded |
| SEC-03 no session revocation (7-day tokens survive password change/reset) | High | **Fixed**, tested |
| RL-01 login lock bypass with parallel requests | Medium | **Fixed**, tested |
| RL-02 per-instance limits in prod (if Upstash unset) | Medium | **Made visible**; founder to confirm (D-06) |
| ERR-01 4xx → 500 | Low (reliability/observability) | **Fixed**, tested |
| SEC-01 RLS inert for non-transaction queries (`db.q`) | High (defence-in-depth only — app-level checks hold, fuzzer clean) | **Open** — fix exists on unmerged `security/rls-tenant-isolation-hardening` (D-02) |
| Distributed password guessing across many IPs (lock is per email+IP) | Medium | **Open** — D-12 |

## 5. Outstanding risks

1. **Verified on SQLite only.**
   - The fuzzer and most suites run on SQLite.
   - The Postgres concurrency, RLS and Manager Portal tests can't run meaningfully on PGlite.
   - **Before go-live, run the Postgres suites against a real Neon branch:** `TEST_DATABASE_URL=<neon branch url> node --test test/*Pg*.test.js test/managerPortal.test.js test/financialRls.test.js test/followups*.test.js`.
2. **PAY-02's concurrent double tap is proven only by design.**
   - The fix relies on the Postgres row lock (`FOR UPDATE`), which SQLite and PGlite can't exercise.
   - SQLite's own `db.tx` has no lock, a known dev-only limitation.
3. **Fuzzer gaps:**
   - 7 tables can't be seeded generically: `community_*`, `ai_food_feedback`, `coupon_redemptions`, `tournament_entrants`.
   - 4 routes get only generic request bodies.
   - 11 inline `.parse` handlers are covered only by the generic body.
4. **Revocation timing:**
   - A token issued in the same second as a revocation survives.
   - Another serverless instance may accept a revoked token for up to 30 seconds (user-state cache).
5. **Revenue numbers will visibly change after deploy (they go down).** They will now be net of refunds and exclude failed rows. The Home dashboard also moves from UTC to the gym's month. This is correct, but tell owners first (D-15).
6. **Online partial refunds don't reduce a membership's "paid" amount; manual refunds do.** This is a product rule, not a bug (D-13).
7. **Fully refunding a renewal order refunds the whole membership.** Renewal extends the same subscription row (D-14).
8. **eSSL device-serial trust** (Phase 1 audit) is untouched.

## 6. Production deployment requirements (in order, each needs approval)

1. **Back up:** take a Neon branch or snapshot of production.
2. **Rehearse:** run the migration on that **branch** first, `DATABASE_URL=<branch> npm run db:init`, then `npm run db:check`.
3. **Check grants** for the runtime role on the new tables:
   ```sql
   SELECT table_name, privilege_type FROM information_schema.role_table_grants
    WHERE grantee = 'skos_app' AND table_name IN ('payment_adjustments','gym_audit_logs','account_invites','member_notes','gym_leads');
   ```
   If `SELECT`, `INSERT`, `UPDATE` and `DELETE` are missing, grant them. Also check `users.sessions_revoked_at` is readable.
4. **Migrate production:** with approval (D-03), run `npm run db:init` against production Neon. The change is additive, about 1–2 seconds of DDL, with a short lock on `users` for the CHECK swap.
5. **Deploy:** merge `eng/phase0-stability` to `main` through a PR, or deploy the branch. **Vercel only builds commits authored by the owner account**, so an owner empty commit may be needed.
6. **Smoke test production:**
   - `/api/ready` returns 200.
   - `/api/manager/session` returns 401, not 404.
   - Log in, change password: other devices are signed out.
   - Business, Home and Manager Portal show the same "collected this month".
   - The Vercel logs show which rate-limit store is active.
7. **Roll back** if needed: redeploy the previous build in Vercel. The migration is additive, so old code runs fine on the new schema.

## 7. Decisions requiring founder approval

| ID | Decision | Recommendation |
|---|---|---|
| D-03 | Run the additive migration on production Neon (step 4) and deploy | **Approve**, after steps 1–3 |
| D-06 | Rate-limit store: is Upstash configured in Vercel? | Check the logs after deploy; if in-memory, add Vercel KV / Upstash |
| D-12 | Add a per-account limit across IPs (e.g. 20 failures per 15 minutes per email)? | Yes. Trade-off: an attacker can lock a known account out for 15 minutes |
| D-13 | Should an online partial refund count against what a member has paid, like a manual refund does? | Yes, for one rule everywhere; but it creates an "outstanding" balance after goodwill refunds, so confirm the policy |
| D-14 | A full refund of a renewal: end the whole membership, or roll back only the renewed period? | Roll back only the renewed period (Phase 1 change) |
| D-15 | Tell owners that revenue figures now exclude refunds and failed payments | Yes: a one-line release note |
| D-02 | Merge the RLS hardening branch (closes SEC-01) | Next, before Phase 1 features |
