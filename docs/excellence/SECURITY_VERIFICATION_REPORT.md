# Security Verification Report (Phase 0 final)

**Scope:**
- tenant isolation, at the application level and at the database level (RLS),
- session revocation,
- login rate limiting,
- the `security/rls-tenant-isolation-hardening` branch.

**Real PostgreSQL:** none was available. No local install, no Docker, no WSL, and no authorized test database was configured. Downloading PostgreSQL needs founder permission, so I didn't.

**What was used instead:** PGlite 0.6.2, the real PostgreSQL 19 engine compiled to WebAssembly, so its policy and RLS semantics are PostgreSQL's own. Its limits:
- It serves every connection from **one session**, so concurrency tests are not meaningful on it.
- Its default user is a superuser, so RLS checks were run after `SET LOCAL ROLE skos_app`, with `skos_app` created `NOSUPERUSER NOBYPASSRLS`.

**Nothing below claims complete database-level isolation.**

## 1. Application-level tenant isolation

**Result: PASS (SQLite).**
- **Fuzzer:** `backend/test/crossTenantIsolation.test.js` is part of the normal suite. In the final run it covered 312 id-taking routes with 33,980 requests as gym B's owner, manager, trainer and member, using gym A's identifiers, plus 380 routes with ids in bodies and query strings. Result: **0 reads and 0 writes of gym A's data, and 0 server errors.**
- **Oracle check:** a planted hole produced 47 findings, and the real exercise leak (XT-01) was caught before its fix.
- **Coverage limits:**
  - 7 tables can't be seeded generically: 4 `community_*` tables, `ai_food_feedback`, `coupon_redemptions`, `tournament_entrants`.
  - 4 routes get only generic request bodies.
  - The fuzzer runs on SQLite, so it checks the application's own `WHERE org_id` logic, not the database.

## 2. Database-level isolation (RLS) on `main` + Phase 0, as a non-superuser role

Probe: `scratchpad/scripts/rls-probe.mjs` (not committed). 23 of 24 checks pass.

| Check | Result |
|---|---|
| Runtime role is not superuser and has no BYPASSRLS | Verified on the probe role only. **Production `skos_app`: BLOCKED** (needs the read-only queries in DATABASE_MIGRATION_REVIEW §5). |
| RLS enabled + forced + a policy on every money, member and Manager Portal table (`users`, `clients`, `subscriptions`, `payments`, `payment_adjustments`, `payment_orders`, `refunds`, `invoices`, `workouts`, `workout_templates`, `exercise_library`, `gym_memberships`, `gym_audit_logs`, `account_invites`, `member_notes`, `gym_leads`) | PASS |
| Tables with a `client_id` column but **no RLS** | `ai_food_feedback` and 4 `community_*` tables (cross-gym by design). **Open.** |
| Inside a gym's transaction (`db.tx({orgId})`), the other gym's rows are invisible in all 12 tenant tables probed, plus the private exercise; global exercises stay visible | PASS |
| Inside a gym's transaction, a cross-gym INSERT is refused, and UPDATEs on the other gym's payment or user touch 0 rows | PASS |
| Phase 0's SQL (revenue and online refunds, `FOR UPDATE` lock, exercise visibility, revocation, refund lookup) works correctly **under** RLS | PASS |
| **A plain query with no tenant context** (`db.q`/`db.run`, used by most of the app) | **FAIL:** gym B's rows are visible. The policies on `main` are deliberately *fail-open* when `app.org_id` is unset (`database/rls.sql`). **Do application queries run inside the transactions the policies need? Mostly NO:** only `db.tx({orgId})` call sites (multi-row writes, the Manager Portal) are covered. This is the known, pre-existing SEC-01. Phase 0 doesn't make it worse, and the app-level fuzzer is clean. |

## 3. The `security/rls-tenant-isolation-hardening` branch (`f9eb6a8`)

**What it changes** (33 files, about 4,200 lines):
- **Per-statement context:** every statement, not only `db.tx`, runs in a transaction-local context (`db.js` `scoped()`): `tenant` (`app.org_id`), `platform` (`app.platform='on'`), or `restricted` (no rows).
- **Context assignment:** every request starts as platform. `requireAuth` narrows it to the token's gym. A gym-less user gets restricted. Only a SUPER_ADMIN who is still a super-admin in the database gets platform. Identity routes opt into a narrow `ownIdentity` scope.
- **Fail-closed policies:** `rls.sql` rewritten, plus `migrations/2026-11-16_rls_fail_closed/up.sql` and `down.sql`.
- **Deploy-order guard:** `init-db` won't switch the policies unless `RLS_FAIL_CLOSED=apply`.
- **`rls-verify.js`:** read-only checks of the runtime role (not superuser, no BYPASSRLS, owns no tables, …).
- Adversarial PostgreSQL tests, a CI workflow with a PostgreSQL service, and a runbook.

**Status: well designed, but NOT mergeable or applicable as-is:**

| Finding | Evidence |
|---|---|
| `database/rls.sql` conflicts with **`main`** (even without Phase 0): `main` added the Manager Portal policies after the branch point. | `git merge-tree` |
| `backend/src/routes/auth.js` conflicts with **Phase 0**. | `git merge-tree` against a `git stash create` probe of the working tree (no stash entry, working tree untouched) |
| **`up.sql` refuses to apply** to the current schema: "fail-open policy still present: account_invites, payment_adjustments, gym_audit_logs, member_notes, gym_leads". It rolled back atomically (still 128 policies). The safety check works as designed. | Run against the Phase 0 schema on the PostgreSQL engine |
| **Silent-failure risk when merged:** under fail-closed RLS, Phase 0's `POST /api/auth/logout-all` runs in the token's gym context. For a gym-less user, or after `/switch-gym`, the `UPDATE users` matches 0 rows. | Code review of the branch's `db.js` and `auth.js` |

**Required when merging (none done yet; needs your D-02 decision):**
1. Resolve `rls.sql`: add the 5 Manager Portal tables in fail-closed form, then regenerate `up.sql` and `down.sql`.
2. Resolve `routes/auth.js` and add `ownIdentity` to `/logout-all`.
3. Re-run the branch's PostgreSQL suites on **real** PostgreSQL. Its CI workflow does this on a pull request, which needs your approval to push.

Phase 0 has already removed the silent-failure part: `revokeUserSessions` now **throws** when it updates no row, so the worst case is a visible error, never a false "signed out".

## 4. Authentication: session revocation

| Check | Result | Evidence |
|---|---|---|
| Password change signs out every other device; this device is re-issued a token | PASS | `phase0Regressions` SEC-03 tests |
| The new password and the revocation are **one** UPDATE (no state where the password changed but sessions survive) | PASS (fixed during verification) | "writes the new password and the revocation together" |
| Password reset signs out every device | PASS | SEC-03 reset test |
| Sign out everywhere (`POST /api/auth/logout-all`): this and every other session; needs a session | PASS | SEC-03 logout-all test |
| A revocation that updates no row is an error | PASS (added during verification) | "a revocation that matches no user row is an error" |
| The re-issued token keeps the session's claims (switched gym, demo session) | PASS (fixed during verification; it used to drop demo claims) | "keeps every claim" |
| Tokens issued before the migration keep working (`sessions_revoked_at` NULL) | PASS | SEC-03 first test |
| **Multi-instance:** the user-state cache is per instance, 30 s | **Limitation:** another serverless instance may accept a revoked token for up to 30 s. A token issued in the same second as the revocation survives (`iat` is in seconds). | `auth.js` `USER_ACTIVE_TTL_MS = 30_000` |
| Demo-session tokens are exempt from the user-state check | By design (pre-existing); revocation doesn't apply to them. | `auth.js` |

## 5. Rate limiting

| Check | Result |
|---|---|
| Failed-login lock is atomic under a parallel burst (memory store) | PASS: 20 parallel guesses → at most 5 password checks. Without the fix, 20 of 20. |
| Atomic path with Upstash | Code review: Redis `INCR` and `PEXPIRE NX` in one pipeline. **Live Upstash: NOT VERIFIED** (no account access). |
| **Distributed guessing across IPs** | **FAIL (open, D-12):** the lock is per email+IP, plus 30/min per IP. An attacker with many IPs gets 5 guesses/min/IP against one account. |
| Does Vercel use a shared store? | **BLOCKED.** Unknown without Vercel access. |
| Can production config be verified without exposing secrets? | **Yes:** after deploy the startup log prints either `Rate limiting: using Upstash Redis` or `WARNING: rate limiting is IN-MEMORY`, neither containing secrets. Alternatively, Vercel → Settings → Environment Variables shows whether the **names** `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` exist; no need to reveal values. |
| Client IP spoofing via `X-Forwarded-For` | PASS (by platform): Vercel overwrites the header at its edge (Vercel request-headers documentation). |
| A live burst test against production | Not done on purpose: it writes production state and could lock real accounts. |

## 6. Error handling (ERR-01)

**PASS.** Thrown 4xx statuses are kept. Every thrown 4xx in the code carries a user-facing sentence; I reviewed all 8 throw sites. Zod errors return 400 with field paths. Body-parser errors return a generic sentence that never echoes the body. 5xx responses are unchanged: logged server-side, generic to the client.
