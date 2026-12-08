# Phase 0: Production Blocker Resolution (2026-12-08)

**Verdict: PARTIALLY VERIFIED – EXTERNAL ACCESS REQUIRED.**
- Every blocker that can be fixed and tested locally is fixed and tested, including on the PostgreSQL engine as a non-superuser role.
- Real Neon/PostgreSQL verification (pooling, concurrency, the production role) and the Vercel/Upstash configuration could not be run: no access.
- **Not "safe for production".**

## Where the work is

**Branch:** `eng/phase0-security-integration`, worktree `.claude/worktrees/phase0-security`.
- Local commits only: not pushed, not merged into `main`, nothing deployed.
- No production migration, data, permission or environment change.
- Built from `main` `fbbe8a7`. The request said "commit ff8a7c8"; that is the security branch's merge base, not the verified commit.

**Commits:**

| Commit | What |
|---|---|
| `47cb6eb` | Phase 0: snapshot of the `eng/phase0-stability` working tree. That worktree itself is untouched and still uncommitted. |
| `dba2614` | Merge of `security/rls-tenant-isolation-hardening` (`f9eb6a8`) with the conflicts resolved. |
| `1512e12` | Fail-closed RLS regression tests (Manager Portal, invites, identity) and the pool-safe email check. |
| `c67694d` | Account-level and IP-level login limits. |
| `ec77529` | Payment matrix M14/M15 (D-17). |
| next | These documents and the evidence files. |

## Results

| Check | Baseline (2026-12-07) | Now |
|---|---|---|
| Backend suite | 2,191 pass / 0 fail / 14 skipped | **2,206 pass / 0 fail / 16 skipped** (PostgreSQL-only) |
| Frontend vitest | 289/289 | **289/289**. Build OK. The frontend is unchanged, so the bundle is identical: 4.21 MB JS; the 734 kB `three.module` warning was already there. |
| Tenant fuzzer | 312 routes, 33,980 requests | **312 routes, 33,980 requests, 0 findings**, plus 380 body/query routes |
| Payment matrix + consistency | 13 + 6 | **15 + 6**, all pass |
| Login and session tests | burst + 16 revocation | + **7 distributed-guessing tests**; 27/27 in the login and Phase 0 files |
| Fail-closed RLS, DB level, restricted role (PostgreSQL engine) | — | **23/23** (`evidence/sec-probe.out.txt`) |
| Fail-closed RLS, real app over HTTP, restricted role | — | **15/15** (`evidence/sec-http-probe.out.txt`) |
| Upgrade from production schema → stage 1 → stage 2 → rollback → re-apply | stage 1 only | **PASS**, idempotent (`evidence/upgrade-rehearsal.out.txt`) |
| Old/new code × old/new policies, restricted role | — | Only "old code + fail-closed" breaks, as designed (`evidence/compat-matrix.out.txt`) |
| Branch PostgreSQL suites on real PostgreSQL | BLOCKED | **BLOCKED**: no Neon branch. PGlite has one session and ignores login roles. |

**Commands:**
- Backend: `cd backend; npm test`
- Frontend: `cd frontend; npx vitest run; npm run build`
- Probes (PGlite): `node docs/excellence/evidence/sec-probe.mjs <backendDir> <port>` and `sec-http-probe.mjs`, against a database initialised by `node backend/scripts/init-db.js`.

## Issues fixed today

1. `rls.sql` conflict: the 5 Manager Portal tables are now fail-closed. `up.sql` is regenerated and its self-check passes on the Phase 0 schema; `down.sql` restores `fbbe8a7`'s policies.
2. `routes/auth.js` conflict: Phase 0 revocation is kept, and `/logout-all` runs under `ownIdentity`. It works for gym-less and switched-gym users and never reports a false success.
3. The invite preview/accept flows run restricted, with two named platform exceptions that need the invite secret.
4. Manager Portal email-uniqueness checks see every gym. They were a 500, or a silently skipped consent rule, under fail-closed RLS. The check no longer waits on a second pooled connection inside a transaction.
5. Login:
   - per-account 15-minute cooldown, never permanent; cleared by a successful sign-in or a password reset;
   - per-IP failure budget;
   - one generic message;
   - no timing difference for unknown emails.
6. D-17 investigated:
   - the pulse keeps a **cancelled** membership's full price as owed forever;
   - this is pinned by M15, **not changed**.

## Unresolved

- Real PostgreSQL/Neon verification (checklist section B).
- Production `skos_app` posture.
- Upstash in production (D-06).
- M6c: concurrent duplicate payments.
- Residual DoS on one account's sign-in. It is bounded: 15-minute cooldowns, and a password reset always works.
- The stage 1 → stage 2 window, when the 5 new tables have no RLS.

## Founder decisions required

- **D-02:** adopt fail-closed RLS (this branch).
- **D-03:** run the migration and deploy, in the order of PRODUCTION_READINESS_CHECKLIST.
- **D-06:** Upstash.
- **D-12:** whether the login thresholds and residual DoS are acceptable.
- **D-13–D-19:** payments; D-17 is now expanded.

None was decided by the engineer.

---

*The 2026-12-07 verification of the Phase 0 branch follows, unchanged, as history.*

# Phase 0: Final Verification and Production Readiness Gate

**Date:** 2026-12-07

**Branch:** `eng/phase0-stability` (from `main` `fbbe8a7`). Uncommitted. Not pushed, merged or deployed. No production migration run, no production data or secrets touched. The primary checkout and every other branch and worktree are untouched.

**Method.** Every fix was re-reviewed from its **diff**, not from the earlier report, and its regression test re-run.

**Three fixes made during this verification** (all tested):
1. Password change and reset now write the new password **and** the revocation in a single `UPDATE`. Before, two statements could leave the password changed with old sessions still alive.
2. A revocation that updates no row now **throws** instead of answering "signed out". This guards against a silent failure if the RLS hardening branch is merged.
3. The token re-issued after a password change keeps **every** verified claim. Before, it dropped demo-session claims, which would have signed out a demo visitor.

**Also new:** `backend/test/paymentMatrix.test.js` (13 rows), and 3 more revocation tests.

**Related documents:**
- [DATABASE_MIGRATION_REVIEW.md](DATABASE_MIGRATION_REVIEW.md)
- [SECURITY_VERIFICATION_REPORT.md](SECURITY_VERIFICATION_REPORT.md)
- [PAYMENT_DECISIONS_REQUIRED.md](PAYMENT_DECISIONS_REQUIRED.md)
- [PRODUCTION_READINESS_CHECKLIST.md](PRODUCTION_READINESS_CHECKLIST.md)

---

## 1. Fix-by-fix review

### 1.1 Tenant isolation: `backend/src/routes/workouts.js` (XT-01, TX-01)

**Original problem.** The trainer builder accepted any `exercise_id`, including another gym's **private** custom exercise. Its name and instructions then leaked back through `exercises/recent` and the template and workout joins. Separately, template create, workout update (delete then re-insert) and assign were not atomic: a mid-way failure left an orphan template or an **emptied** workout.

**Code change.**
- **New check:** `exercisesVisibleToOrg()` accepts an id only if it is global or belongs to the caller's gym. It covers template create and update, assign, and workout update. The add-exercise lookup now has the same filter.
- **Response:** anything else is a 400 `unknown_exercise`.
- **Transactions:** template create, assign and workout update run in `db.tx`. Assign and update pass `{ orgId: client.org_id }`, so RLS applies on PostgreSQL.
- **Visibility key:** `req.orgId` for templates, `client.org_id` for client workouts, which matches how each row's `org_id` is written.
- **No false rejections:** `workout_exercises.exercise_id` is a foreign key to `exercise_library`, so a valid id can never be rejected; free-text exercises without an id are unaffected.

**Regression tests.**
- `phase0Regressions`: 4 XT-01 tests, covering every write path, the own-gym and global no-false-rejection cases, and atomicity.
- The cross-tenant fuzzer.
- The PostgreSQL-engine probe: the visibility query is correct under RLS.

**Remaining limitations.** A template or workout saved *before* the fix that already references a foreign exercise will now refuse to be re-saved (400) until that exercise is removed. That is intended, but a trainer would see the error.

**Safe to deploy: Yes.**

### 1.2 Session revocation: `auth.js`, `routes/auth.js`, `users.sessions_revoked_at` (SEC-03)

**Original problem.** A 7-day JWT survived a password change or reset. There was no way to sign out other devices.

**Code change.**
- **Rejection rule:** `requireAuth` rejects tokens whose `iat` is earlier than `sessions_revoked_at`: 401 `session_revoked`, and the cookie is cleared.
- **State lookup:** the user state comes from the existing 30-second cache. If the column is missing, it falls back to the old behaviour.
- **Change password:** one `UPDATE` sets the new hash and the revocation. Then `reissueToken(req.user)` gives this device a fresh token with every claim kept.
- **Reset password:** one `UPDATE` sets hash and revocation, then the cookie is cleared.
- **New `POST /api/auth/logout-all`.**
- **No silent success:** `revokeUserSessions` throws if no row was updated.

**Regression tests.** `phase0Regressions`, 11 SEC-03 tests. Under a mutation check, removing the revocation check fails 3 of them.

**Remaining limitations.**
- Up to **30 seconds** on another serverless instance (per-instance cache).
- A token issued in the **same second** as the revocation survives.
- Demo-session tokens are exempt by design.
- `/logout-all` has no UI; that's intentional, since Phase 0 adds no features.
- If the RLS hardening branch is merged, `/logout-all` needs `ownIdentity`. The throw above makes forgetting this visible instead of silent.

**Safe to deploy: Yes, after the migration** (it needs the column).

### 1.3 Login rate-limit atomicity: `routes/auth.js`, `rateLimit.js` (RL-01, RL-02)

**Original problem.** The lock read the failure count, ran bcrypt, then recorded the failure. A parallel burst therefore all read "under the limit": 20 of 20 guesses reached the password check.

**Code change.**
- **Reservation:** each attempt is reserved with an atomic `increment`, using a window-keyed key, **before** the password check. Over 5 → 429. Success clears it.
- **Memory store:** `MemoryStore.increment` is synchronous.
- **Upstash:** uses Redis `INCR`.
- **Outages:** still fail open on a store outage (unchanged posture).
- **Visibility:** a startup warning when production runs without a shared store.

**Regression tests.** `loginAttemptStore`: the burst test plus the 3 existing ones. Under a mutation check, the old code fails the burst test with 20 of 20.

**Remaining limitations.**
- A fixed window: up to about 2×5 attempts across a window boundary.
- Distributed guessing across many IPs is **not** addressed (D-12).
- The Upstash path is verified by code review only.
- Whether production has Upstash at all is unknown (D-06).

**Safe to deploy: Yes.**

### 1.4 Shared revenue calculation: `services/payments/revenue.js` (PAY-01)

**Original problem.** Six screens reported "collected this month" five different ways. Failed payment rows were counted on two of them. Online refunds were subtracted nowhere.

**Code change.** One definition, used by the Home dashboard, the Business pulse and its trend, the Business page overview, its trend and analytics, and the Manager Portal reports:
- paid rows, by `paid_at`,
- plus signed adjustments, by `created_at`,
- minus successful online refunds of member payments, by `updated_at` (the gym's own Barbell-plan refunds are excluded).

The Home dashboard now uses the **gym's** month.

**Regression tests.** `paymentConsistency` (6), plus every row of `paymentMatrix`, which checks that all screens move by the same amount. The SQL was checked on the PostgreSQL engine, inside and outside RLS.

**Remaining limitations.**
- Refunds count in the month they are made (D-18, needs confirmation).
- Figures visibly change after deploy (D-15).
- "Outstanding" is still inconsistent between screens (D-17; not a revenue number).

**Safe to deploy: Yes**, with the D-15 release note.

### 1.5 Partial payment handling: `routes/admin.js` `/payments` (PAY-02)

**Original problem.** A due membership was marked paid only if **one** payment covered the whole price, so ₹400 + ₹600 against ₹1,000 stayed "pending" forever. Also, the double-tap check, the insert and the update were separate statements.

**Code change.**
- **Paid rule:** paid when the sum of payments plus adjustments covers the price. This is the Manager Portal's rule.
- **Atomicity:** the check, insert and update run in one transaction, with `SELECT … FOR UPDATE` on the member row on PostgreSQL. The response codes are unchanged (201 / 409 / 422).

**Regression tests.** `paymentConsistency` PAY-02 (2), and matrix rows M4 and M6.

**Remaining limitations.**
- **Concurrent** protection is not verified: it needs real PostgreSQL. The lock statement itself works under RLS.
- SQLite's `db.tx` has no lock; this affects dev only.

**Safe to deploy: Yes.**

### 1.6 Online refund handling: `services/payments/refunds.js` (PAY-03)

**Original problem.** A full online refund ended the member's **newest** membership, not the one the order paid for.

**Code change.** Looks up the membership through the order's payment row (`payments.external_ref = order.id`). The old lookup is kept only as a fallback.

**Regression tests.** `paymentConsistency` PAY-03, and matrix rows M10, M11 and M12. They use a real mock-provider refund through `initiateRefund`.

**Remaining limitations.** Rules still pending:
- partial online refunds don't reduce "paid" (D-13),
- refunding a renewal order ends the whole membership (D-14),
- a manual full refund leaves the membership active and owing (D-16).

**Safe to deploy: Yes.**

### 1.7 Error handler: `backend/src/index.js` (ERR-01)

**Original problem.** Every thrown 4xx became a 500 "Internal server error", and was logged as a server fault.

**Code change.**
- **Status kept:** 4xx statuses are preserved, with the thrown sentence as `message`.
- **`ZodError`:** 400 with field paths.
- **Body-parser errors:** a generic sentence; the request body is never echoed.
- **5xx:** unchanged.
- **Review:** I checked all 8 places that throw a 4xx; each message is user-facing, with no SQL or secrets.

**Regression tests.** `phase0Regressions`, 3 ERR-01 tests.

**Remaining limitations.** A third-party error that happens to carry a 4xx `status` would now show its own message. None was found in the current code paths.

**Safe to deploy: Yes.**

### 1.8 Database migration changes (`init-db.js`, `schema.sql`, Manager Portal schema)

See [DATABASE_MIGRATION_REVIEW.md](DATABASE_MIGRATION_REVIEW.md).

**What it adds** (measured): 5 tables, 30 columns, 20 indexes, a widened role CHECK, and 5 RLS policies. Nothing is destructive, and a second run changes nothing. The code production runs today works on the migrated schema.

**Remaining limitations.** Not rehearsed on Neon. `skos_app`'s grants and table ownership are unknown.

**Safe to deploy: Yes, after the Neon-branch rehearsal and grants check** (checklist B).

---

## 2. Test results (final run)

| Suite | Result | Skipped or failed: why |
|---|---|---|
| Backend `node --test` (SQLite) | **2,191 pass, 0 fail**, 14 skipped | All 14 skips are PostgreSQL-only tests gated on `TEST_DATABASE_URL`; run separately below |
| Tenant-isolation fuzzer (in the suite) | PASS: 312 routes, 33,980 requests, 0 leaks | — |
| Payment matrix (13) + consistency (6) | PASS | Concurrent rows not executable (need real PostgreSQL) |
| Session revocation (16) + login burst (4) | PASS | — |
| Frontend `vitest` | **289 / 289** | — |
| Production build (`vite build`) | OK | — |
| PostgreSQL-gated suites on PGlite (138) | 130 pass, **8 fail** | **Unmodified `main` fails the same 8.** 3 concurrency tests (PGlite has one session); test 113 and 115–118 lose the connection to PGlite (`ECONNRESET`). An environment limit, not a regression; must pass on real PostgreSQL (checklist B5). |
| Real PostgreSQL | **Not run** | No real PostgreSQL or authorized test database was available. |
| RLS probe, non-superuser role, PostgreSQL engine | 23/24 | The 1 failure is the known fail-open SEC-01 |
| Migration rehearsal plus old-code compatibility | PASS | Neon not available |

---

## 3. Summary

| Area | Status | Evidence | Remaining risk |
|---|---|---|---|
| Tenant-isolation fixes (`workouts.js`) | PASS | 4 XT tests; fuzzer 0 leaks; query correct under RLS | Old workouts that reference a foreign exercise can't be re-saved |
| Application-level tenant isolation (all id routes) | PASS | Fuzzer: 312 routes × 4 roles, 33,980 requests | SQLite only; 7 tables unseeded |
| Database-level isolation for plain queries (`db.q`) | FAIL | RLS probe: an unscoped statement sees the other gym (SEC-01, pre-existing) | Relies on application checks alone; fix is the hardening branch |
| RLS inside tenant transactions | PASS | 15 probes as a non-superuser role on the PostgreSQL engine | Not on real PostgreSQL; 5 `community_*`/`ai_food_feedback` tables without RLS |
| RLS hardening branch, mergeable with Phase 0 and `main` | FAIL | `rls.sql` and `auth.js` conflicts; `up.sql` refuses the current schema | Needs regeneration, `ownIdentity` on `/logout-all`, a real PostgreSQL run |
| Session revocation (change, reset, logout-all) | PASS | 11 SEC-03 tests; atomic update; no silent zero-row | 30 s window on other instances; same-second tokens |
| Login-limit atomicity | PASS | Burst test: 20/20 before → ≤5 after | Upstash path by review only |
| Distributed guessing across IPs | FAIL | Lock is per email+IP by design | Open, D-12 |
| Shared rate-limit store in production | BLOCKED | No Vercel access | Limits may be per instance (D-06) |
| Shared revenue calculation | PASS | 6 consistency + 13 matrix rows, all screens agree; SQL checked under RLS | D-15, D-18 |
| Partial payment handling | PASS | PAY-02, M3, M4 | — |
| Duplicate payment requests | PASS | M6 (idempotency replay, 409) | — |
| Concurrent payment requests | NOT VERIFIED | Needs real PostgreSQL locks and unique indexes | Double booking under a true race |
| Online refund handling | PASS | PAY-03, M9–M12 (real mock-provider refunds) | Rules D-13, D-14, D-16 undecided |
| Outstanding amount across screens | FAIL | M13: pulse = full price, Manager Portal = balance | Pre-existing; D-17 |
| Error handler | PASS | 3 ERR-01 tests; 8 throw sites reviewed | — |
| Migration: content, idempotency, compatibility | PASS | Catalogue diff of 3 snapshots; old app smoke-tested on new schema | — |
| Migration on Neon branch | BLOCKED | No Neon access | Checklist B3 |
| `skos_app` grants and ownership | BLOCKED | No production catalogue access | Checklist B2 and B4 |
| Real PostgreSQL test suites | BLOCKED | No real PostgreSQL available | Checklist B5 |
| Backend / frontend suites, build | PASS | 2,191/0; 289/289; build OK | — |

**Statuses outside Phase 0's own changes.** None of the FAIL rows is a regression introduced by Phase 0:
- SEC-01, distributed guessing and the outstanding mismatch are **pre-existing**.
- The hardening branch is a separate piece of work.
- Phase 0's own changes are all **PASS**, apart from the concurrent-payment row, which can only be proven on real PostgreSQL.

---

## 4. Final decision

# READY FOR FOUNDER APPROVAL

**What this means:**
- Phase 0's code changes are verified and safe to deploy.
- The migration is additive, idempotent and compatible with the code production runs today.
- Every open item is either a founder decision, or a check that needs access I don't have and that the approval-gated checklist runs **on a Neon branch before production**: B2–B5 cover real PostgreSQL, grants and concurrency.

**Approval does not mean "deploy now".** It means approving the checklist in order. Any "stop if" condition ends the rollout.

**Still not done, and waiting for explicit approval:** no commit, push, merge, deploy or production migration. Phase 1 has not started.
