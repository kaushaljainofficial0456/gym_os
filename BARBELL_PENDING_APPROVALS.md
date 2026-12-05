# BARBELL — pending approvals

Everything here is **prepared locally and not executed**. Nothing on branch
`eng/barbell-system-audit` has been pushed, merged or deployed, and no
database, environment variable or provider account has been touched. Each item
says exactly what would happen, what it touches, and how to undo it.

Status key: **Prepared** (ready, waiting on you) · **Decision** (needs a product
or budget call before anything is built) · **Blocked** (needs something only
you can provide).

| ID | Item | Kind | Risk | Status |
|---|---|---|---|---|
| A-01 | Apply hot-path index migration to production | Production database | Low | Prepared |
| A-02 | Merge the access-routes mount fix (grants managers/staff the access the matrix gives them) | Authorisation behaviour | Low | Prepared |
| A-03 | Merge the two auth-edge fixes (login timing, switch-gym) | Auth behaviour | Low | Prepared |
| A-04 | Turn on a shared rate-limit store in production (Upstash / Vercel KV) | Infrastructure + cost | Low | Decision |
| A-05 | Revoke other sessions on password change / reset | Auth behaviour + migration | Medium | **Prepared** — code + tests committed; migration not applied |
| A-06 | Per-account login throttle (across IPs) | Auth behaviour | Low | Decision |
| A-07 | Raise the minimum password length | Auth behaviour | Low | Decision |
| A-08 | What a switched-gym MANAGER/STAFF token should carry | Product / auth model | Low | Decision |
| A-09 | Database-level tenant isolation (RLS on every query) | Architecture, separate project | High | Decision (not started, by your instruction) |
| A-10 | Confirm the scheduler (cron) that drives follow-ups and access jobs | Infrastructure | Low | Blocked (needs your Vercel/cron account) |
| A-11 | Push the branch and open a PR | Red: GitHub | — | Waiting for your go-ahead |

---

## A-01 — Apply `database/migrations/2026-12-05_hot_path_indexes.sql` to production

- **What:** seven `CREATE INDEX CONCURRENTLY IF NOT EXISTS` statements on
  `subscriptions`, `payments`, `attendance`, `messages`, `users`, `trainers`.
- **Why:** member profile, message thread and unread-badge lookups are full
  table scans whose cost grows with the whole platform. Measured: a member's
  visit count 43 ms → 5 µs at 50,000 members (BARBELL_PERFORMANCE_AUDIT.md §2).
- **How:** `psql "$PG_ADMIN_URL" -f database/migrations/2026-12-05_hot_path_indexes.sql`
  with autocommit on (no `BEGIN`), as the admin role. `CONCURRENTLY` does not
  block writes. Apply **before** any `init-db` run so `schema.sql`'s plain
  `CREATE INDEX IF NOT EXISTS` is a no-op there.
- **Check afterwards:** `SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;`
  must return nothing.
- **Rollback:** `DROP INDEX CONCURRENTLY IF EXISTS <name>;` per index. Nothing
  references them by name.
- **Cost:** a few MB of storage per 100k rows; one extra index write per insert
  on those tables (none is write-hot per request).

## A-02 — Access routes mounted before the owner console (commit `735de75`)

- **What changes for users:** managers and front-desk staff (account role
  TRAINER with a MANAGER/STAFF row in `gym_memberships`) stop getting 403 on
  `/api/admin/access/*` and get what `permissions.js` already grants them
  (MANAGER: view + manage devices; STAFF: view). Owners, plain trainers and
  members see no change. Every other `/api/admin/*` path is unchanged
  (tested: `routeTable.test.js`).
- **Why it needs your OK:** it widens who can reach an endpoint, even though
  it is the documented intent.
- **Rollback:** revert the commit.

## A-03 — Auth edges (commit `4ff450f`)

1. **Login timing:** an unknown email now spends one bcrypt comparison against
   a dummy hash, so response time no longer reveals registered emails. Every
   login outcome is identical. Cost: ~250 ms of CPU per failed login for an
   unknown email (already paid today for a known one); the per-IP limit
   (30/min) bounds it.
2. **switch-gym:** a `gym_memberships` row with role `SUPER_ADMIN` can no
   longer mint a platform-admin token (403). No code writes such rows today,
   so no current user is affected.
- **Rollback:** revert the commit.

## A-04 — Shared rate-limit store (Decision)

- **Today:** unless `UPSTASH_REDIS_REST_URL` / `_TOKEN` are set, every limit
  (login lockout included) is per serverless instance (`backend/src/rateLimit.js:61`,
  `backend/src/index.js:104`). Under concurrent load the effective ceiling is
  limit × instances. The September quality audit kept the security launch gate
  at NO-GO for this reason (`docs/QUALITY_AUDIT_REPORT.md`, "Security launch gate").
- **Proposal:** connect Vercel KV / Upstash to the project. The code is
  already written and tested (`upstashRateLimitStore.js`,
  `upstashRateLimitStore.test.js`); it is env-var only.
- **Cost:** Upstash free tier covers ~10k commands/day; at 10 gyms that is
  enough; beyond that pay-as-you-go (check current pricing). Each limited
  request costs one Redis round trip (~1–5 ms from `sin1`).
- **Also needed:** a way to *see* which store is live — today only a boot log
  line says so. Proposed: include `rateLimitStore: 'memory' | 'upstash'` in
  the founder console's system health.

## A-05 — Revoke other sessions on password change/reset (Prepared, needs your OK)

- **Before:** JWTs live 7 days (`backend/src/config.js:215`) and are stateless.
  Changing or resetting a password did not end sessions on other devices, so
  a reset could not lock out whoever had the old password.
- **Built (separate commit on this branch, see BARBELL_CHANGELOG.md):**
  - `users.password_changed_at` (nullable, no backfill) in `database/schema.sql`
    and `backend/scripts/init-db.js` MIGRATIONS.
  - `requireAuth` reads it in the query it already made for deactivation
    (`getUserSessionStateCached`, `backend/src/auth.js`) — no extra query,
    same 30 s cache — and answers **401 `session_revoked`** (cookie cleared)
    for a token issued before it.
  - `/auth/change-password` and `/auth/reset-password` stamp it
    (`storeNewPassword`, `backend/src/routes/auth.js`). The login-time bcrypt
    rehash does not. Change-password re-issues this device's token (same gym
    and role), as the cookie and as `token` in the body. Demo sessions are
    never re-issued.
  - On a database without the column the read falls back to `active` alone:
    passwords still change, deactivation still works, nothing is revoked.
  - Tests: `backend/test/sessionRevocation.test.js` (6). The two revocation
    tests fail on the previous code and pass now (verified).
- **Prepared, not applied:** `database/migrations/2026-12-05_users_password_changed_at.sql`
  (`ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at TEXT;`,
  metadata-only in Postgres 11+), or `npm run db:init`.
- **What changes for people:** after a password change or reset, every other
  device is signed out within 30 s (the cache TTL per warm instance). Nobody
  is signed out by the migration itself (NULL = never changed).
- **Order matters:** `schema.sql` now lists the column, so `npm run db:check`
  will hold the Vercel deploy of this branch until the column exists. Apply
  the migration first, then deploy.
- **Android:** the app must take `token` from the change-password response;
  until it does, changing a password on Android signs that device out too
  (a clean 401, same as an expired session). Please confirm that is
  acceptable or hold this until the Android app reads the field.
- **To approve:** (1) OK the behaviour, (2) apply the migration to production
  (yellow action), (3) merge.

## A-06 — Per-account login throttle (Decision)

- **Today:** failures are counted per *email + IP* (`backend/src/routes/auth.js:36`);
  an attacker rotating IPs gets 5 tries per IP per minute against one account.
- **Proposal:** a second counter per email only, with a higher threshold (e.g.
  20 failures / 15 min → slow down that account for 15 min), and an owner-
  visible event. Trade-off: an attacker can deliberately lock a victim out
  for 15 minutes — hence a decision, not a default.

## A-07 — Minimum password length (Decision)

- **Today:** 6 characters at sign-up, change and reset
  (`backend/src/routes/auth.js:193, 269, 468, 698, 788, 971`); 4 at login.
- **Proposal:** 8 minimum for *new* passwords (NIST 800-63B) plus a check
  against a short common-password list; existing passwords keep working.
  Changes sign-up UX copy in the frontend.

## A-08 — What a switched MANAGER/STAFF token should carry (Decision)

- `POST /auth/switch-gym` puts the membership role in the token. No route or
  screen accepts `MANAGER` or `STAFF` as a token role (searched backend and
  frontend), so a switched manager can do almost nothing; `multiGymAccess.test.js`
  pins the current behaviour as intended for a future invite flow.
- **Options:** (a) map MANAGER/STAFF → TRAINER in the token, as login does for
  their home gym, and let routes read the gym role from `gym_memberships`
  (what `access.js` already does); (b) teach `requireRole` about gym roles.
  (a) is small; (b) is the right long-term model. I changed nothing here.

## A-09 — Database-level tenant isolation (Decision, separate project)

Per your instruction this was **audited, not implemented**. Summary and plan
are in BARBELL_SECURITY_AUDIT.md §4 and `docs/RLS-BOUNDARY.md`. The
`rls-hardening` worktree (`security/rls-tenant-isolation-hardening`) holds
earlier work; this branch does not touch it.

## A-10 — Confirm the scheduler (Blocked)

`vercel.json` defines no crons. Follow-ups (`/api/followups/cron/tick`) and
access jobs (`/api/access/cron/tick`) run only if an external scheduler calls
them with `CRON_SECRET` every 1–5 minutes (`docs/AI_COMMUNICATION_DEPLOYMENT.md` §6).
The founder console raises `scheduler_stopped` when ticks stop
(`backend/src/routes/consoleFollowups.js:123`). I cannot see your scheduler
account; please confirm one exists before switching AI Communication on.

## A-11 — Push and PR

The branch is local only. On your go-ahead: push `eng/barbell-system-audit`
and open a PR into `main`. Note it sits on top of `feat/ai-communication-complete`
(`f419477`), which is itself unpushed and unmerged — so the PR would carry
that work too unless it is merged first.
