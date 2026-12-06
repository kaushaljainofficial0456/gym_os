# BARBELL — pending approvals

Everything here is **prepared locally and not executed**. Nothing on branch
`eng/barbell-system-audit` has been pushed, merged or deployed, and no
database, environment variable or provider account has been touched. Each item
says exactly what would happen, what it touches, and how to undo it.

Status key: **Prepared** (ready, waiting on you) · **Decision** (needs a product
or budget call before anything is built) · **Blocked** (needs something only
you can provide) · **Approved** (you said go; built on this branch, still
local and unmerged).

**2026-12-05 decisions.** Asked about A-01 to A-11, you answered "DO WHAT IS
BEST". The recommended option was applied to each item, inside the same
limits as before: local branch only, no push, no production database, no
provider or Vercel changes. Push/PR (A-11) is a red action and was not
treated as approved by that answer.

| ID | Item | Kind | Risk | Status |
|---|---|---|---|---|
| A-01 | Apply hot-path index migration to production | Production database | Low | Prepared — **your step** (production database) |
| A-02 | Access-routes mount fix (managers/staff get the access the matrix gives them) | Authorisation behaviour | Low | **Approved** — kept as `735de75` |
| A-03 | Auth-edge fixes (login timing, switch-gym) | Auth behaviour | Low | **Approved** — kept as `4ff450f` |
| A-04 | Shared rate-limit store in production (Upstash / Vercel KV) | Infrastructure + cost | Low | Visibility **built** (`03cb791`); connecting Upstash is **your step** |
| A-05 | Revoke other sessions on password change / reset | Auth behaviour + migration | Medium | **Approved** — kept as `9d9051e`; migration is **your step, before deploy** |
| A-06 | Per-account sign-in slow-down (across IPs) | Auth behaviour | Low | **Built** — `566a2ba` |
| A-07 | 8-character minimum + common-password block for new passwords | Auth behaviour | Low | **Built** — `34b61d9` |
| A-08 | What a switched-gym MANAGER/STAFF token should carry | Product / auth model | Low | **Not changed** — investigation did not back option (a); reasons below |
| A-09 | Database-level tenant isolation (RLS on every query) | Architecture, separate project | High | Decision (not started, by your instruction) |
| A-10 | Confirm the scheduler (cron) that drives follow-ups and access jobs | Infrastructure | Low | Blocked (needs your Vercel/cron account) |
| A-11 | Push the branch and open a PR | Red: GitHub | Medium | Waiting for an explicit go-ahead — the branch is 6 commits behind `origin/main` and carries AI Communication 2.0 (see below) |
| A-12 | Two-step sign-in (TOTP) for owners and SUPER_ADMIN | Auth behaviour + migration | Low while opt-in | **Approved, built** — `867ac22`, `3a35387`; migration M5 and `MFA_SECRET_KEY` are **your steps, before deploy** |
| A-13 | zod 4 | Dependency upgrade | Medium | Proposed, not built |
| SEC-31 | Access-provider secret key in production | Live behaviour | Low if ordered | **Decision** — found while building A-12 |

**Your steps, in order, when you want this live** (full checklist with
commands and checks: BARBELL_DEPLOYMENT_CHECKLIST.md, 2026-12-06 production
review): (0) Neon backup branch; (1) A-01's index migration; (2) A-05's column
migration; (3) the AI Communication migration (`../ai-communication-migration.sql`),
because this branch contains AI Communication 2.0; (4) connect Upstash (A-04);
(5) say "push" for A-11; (6) merge `main` into the PR (Manager Portal) and fix
the three points listed in the checklist §1; (7) review and merge; (8) deploy.
`db:check` will refuse the deploy until steps 2 and 3 are done. **A-12 adds:**
apply M5 (`database/migrations/2026-12-06_mfa_totp.sql`) with steps 1–3, and
set `MFA_SECRET_KEY` before step 8; `db:check` also refuses the deploy
without M5.

---

## A-01 — Apply `database/migrations/2026-12-05_hot_path_indexes.sql` to production

- **What:** seven `CREATE INDEX CONCURRENTLY IF NOT EXISTS` statements on
  `subscriptions`, `payments`, `attendance`, `messages`, `users`, `trainers`.
- **Why:** member profile, message thread and unread-badge lookups are full
  table scans whose cost grows with the whole platform. Measured: a member's
  visit count 43 ms → 5 µs at 50,000 members (BARBELL_PERFORMANCE_AUDIT.md §2).
- **How:** `psql "$PG_ADMIN_URL" -f database/migrations/2026-12-05_hot_path_indexes.sql`
  with autocommit on (no `BEGIN`), as the admin role. `CONCURRENTLY` does not
  block writes. A tool that sends the file as one batch (the Neon SQL
  Editor) runs it as one transaction and Postgres refuses; there, run the
  seven statements one at a time. Apply **before** any `init-db` run so `schema.sql`'s plain
  `CREATE INDEX IF NOT EXISTS` is a no-op there.
- **Check afterwards:** `SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;`
  must return nothing.
- **Rollback:** `DROP INDEX CONCURRENTLY IF EXISTS <name>;` per index. Nothing
  references them by name.
- **Cost:** a few MB of storage per 100k rows; one extra index write per insert
  on those tables (none is write-hot per request).

## A-02 — Access routes mounted before the owner console (commit `735de75`) — Approved

- **What changes for users:** managers and front-desk staff (account role
  TRAINER with a MANAGER/STAFF row in `gym_memberships`) stop getting 403 on
  `/api/admin/access/*` and get what `permissions.js` already grants them
  (MANAGER: view + manage devices; STAFF: view). Owners, plain trainers and
  members see no change. Every other `/api/admin/*` path is unchanged
  (tested: `routeTable.test.js`).
- **Why it needs your OK:** it widens who can reach an endpoint, even though
  it is the documented intent.
- **Rollback:** revert the commit.

## A-03 — Auth edges (commit `4ff450f`) — Approved

1. **Login timing:** an unknown email now spends one bcrypt comparison against
   a dummy hash, so response time no longer reveals registered emails. Every
   login outcome is identical. Cost: ~250 ms of CPU per failed login for an
   unknown email (already paid today for a known one); the per-IP limit
   (30/min) bounds it.
2. **switch-gym:** a `gym_memberships` row with role `SUPER_ADMIN` can no
   longer mint a platform-admin token (403). No code writes such rows today,
   so no current user is affected.
- **Rollback:** revert the commit.

## A-04 — Shared rate-limit store (visibility built; connecting it is your step)

- **Built (`03cb791`):** the founder console's System Health now has a
  "Rate limits" card: `rateLimits.rateLimitStore` (`'memory' | 'upstash'`),
  whether limits are shared across instances, and a warning banner while
  production counts them per instance in memory
  (`backend/src/services/platform/systemHealth.js` `rateLimitHealth`,
  `admin/src/pages/SystemHealth.jsx`). Test: `backend/test/rateLimitHealth.test.js`.
- **Hardened in the production review (`78cb68e`):** either variable pair
  works — `UPSTASH_REDIS_REST_URL/_TOKEN`, or `KV_REST_API_URL/_TOKEN`, which
  is what Vercel's Upstash integration injects (before, only the first pair
  was read, so connecting from the Vercel dashboard could have changed
  nothing). System Health now shows the variables in use, a live check with
  latency, store errors, and the reason a configuration was ignored. Keys
  are hashed, so no email address or IP is stored at Upstash.
- **Still your step:** connect an Upstash Redis database in **ap-southeast-1**
  to the API project, for Production (not Preview, or a separate database
  for Preview), and redeploy. Nothing was connected. The new per-account slow-down (A-06)
  uses the same store, so it becomes shared across instances at the same time.
- **Before:** unless one of those pairs is set, every limit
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
## A-05 — Revoke other sessions on password change/reset — Approved (`9d9051e`); migration is your step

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
  metadata-only in Postgres 11+). Use `psql -f`: `npm run db:init` also
  applies everything else pending, including A-01's indexes the blocking
  way if A-01 has not been applied (BARBELL_DEPLOYMENT_CHECKLIST.md §2).
- **What changes for people:** after a password change or reset, every other
  device is signed out within 30 s (the cache TTL per warm instance). Nobody
  is signed out by the migration itself (NULL = never changed).
- **Order matters:** `schema.sql` now lists the column, so `npm run db:check`
  will hold the Vercel deploy of this branch until the column exists. Apply
  the migration first, then deploy.
- **Android — no gap, no change needed.** Investigated on the Android branches
  (`release/android-play-store`, `feat/android-google-signin`,
  `feat/barbell-android`, read with `git show`, not checked out): the app is
  a Capacitor shell whose WebView loads the live website (`server.url` in
  `mobile/capacitor.config.js`) and signs in with the same httpOnly
  `sk_token` cookie. Nothing stores or sends a Bearer token
  (`frontend/src/api.js:1-12`; no `Authorization` header in `mobile/`). So
  change-password's re-issued cookie keeps the phone signed in exactly as in
  a browser. The `token` in the response body is only for a future
  Bearer-token client.
- **Still your step:** apply the migration to production **before** deploying
  this branch (`db:check` enforces it), then merge.

## A-06 — Per-account sign-in slow-down (Built, `566a2ba`)

- **Before:** failures were counted only per *email + IP*; an attacker
  rotating IPs got 5 tries per IP per minute against one account.
- **Now** (`backend/src/loginThrottle.js`, wired into `POST /auth/login`):
  failures are also counted per account across every IP. After about 20 in
  15 minutes the next attempt waits 1 s, then 2 s, 4 s … doubling per failure,
  capped at 5 minutes between attempts. One attempt per gap reaches the
  password check (an atomic claim in the store); the rest get
  **429 `ACCOUNT_SLOWDOWN`** with `Retry-After` and "Try again in N seconds,
  or reset your password." **Not a lockout:** the owner waits at most one gap,
  and a successful sign-in or a password reset ends the slow-down at once;
  otherwise it ends 15 minutes after the last failure.
- **Privacy / enumeration:** emails with no account are counted the same and
  the gate runs before the lookup; store keys hold a SHA-256 of the email.
- **Stores:** the in-memory store and Upstash (atomic `INCR`); fails open on a
  store outage like every limiter here. On the memory store it is per
  instance until A-04 is connected.
- **Residual:** an attacker who pauses 15 minutes between rounds gets ~20
  fast guesses per round (~1,700/day per account at most) versus ~288/day
  while they keep going; with A-07's rule that is far below what an
  8-character, non-common password needs. Not done: an owner-visible event
  for slowed accounts (would need a new event type in the console).
- **Tests:** `backend/test/accountLoginThrottle.test.js` (10).

## A-07 — Password rule for new passwords (Built, `34b61d9`)

- **Now:** every place a person chooses a password (register, trainer and
  independent sign-up, gym setup, member accounts created by a trainer or
  owner, change-password, reset-password) needs **8–200 characters** and
  refuses a short common-password list (case-insensitive) and single
  repeated characters (`backend/src/passwordPolicy.js`). Readable reasons
  come back in the 422 `issues`.
- **Unchanged:** sign-in validation (min 4) — existing 6- and 7-character or
  common passwords keep working until changed (tested).
- **Frontend:** sign-up, gym setup, independent sign-up, trainer sign-up,
  reset, Settings and the add-member form now say and check 8
  (`frontend/src/passwordPolicy.js`). The admin console sets no passwords
  (sign-in only), so it has no copy to change.
- **Tests:** `backend/test/passwordPolicy.test.js` (8), `frontend/test/passwordPolicy.test.js` (2).
  Two existing fixtures were updated, not weakened: `accountRecovery.test.js`
  used `password123` (now on the list), `bodyWeight.test.js` used `secret1`
  (7 characters).

## A-08 — Switched MANAGER/STAFF token (Not changed — option (a) not backed)

You approved option (a) *only if* the investigation backed it. It did not, on
both conditions, so the code and `multiGymAccess.test.js` are unchanged:

1. **Login does not map MANAGER/STAFF to TRAINER.** `/auth/login` signs
   `users.role` (`signToken`, `backend/src/auth.js:250`), whose CHECK allows
   only SUPER_ADMIN/GYM_OWNER/TRAINER/CLIENT, and never reads
   `gym_memberships`. A manager's home-gym token carries whatever account
   role they were created with; there is no MANAGER→TRAINER rule to copy.
   Nothing in this repo even creates MANAGER/STAFF memberships today
   (`addMembership` has no callers; `syncPrimaryMembership` is only called
   with CLIENT, GYM_OWNER, TRAINER).
2. **A TRAINER token grants more than those memberships allow.** It passes
   `requireRole('GYM_OWNER','TRAINER','SUPER_ADMIN')` on the whole clients
   router, so a STAFF member could create member accounts at that gym
   (`backend/src/routes/clients.js:173`, `:300`), which STAFF's matrix
   (`members.view`, `attendance.manage`, `access.view`) does not include; and
   it opens workout and nutrition templates (`routes/workouts.js:88-140`,
   `routes/nutrition.js:36`), which neither MANAGER nor STAFF has.
- **Recommendation:** when a manager/staff invite flow is built, keep the
  account role in the token and resolve the gym role per route from
  `gym_memberships`, as `routes/access.js` already does (option (b)), with
  each route's role list changed deliberately. Until then, switched
  MANAGER/STAFF tokens keep failing closed.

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
and open a PR into `main`. What that involves (production review, 2026-12-06;
detail in BARBELL_DEPLOYMENT_CHECKLIST.md §5):

- **It carries AI Communication 2.0.** The branch sits on
  `feat/ai-communication-complete` (`f419477`, 6 commits, unpushed and
  unreviewed), so the PR is ~104 files / +12,400 lines, not just the audit.
- **`main` has moved.** `origin/main` has 6 commits this branch lacks
  (onboarding/dashboard clean-ups, the Manager Portal). Deploying this branch
  directly would remove them; it must go through a PR. A trial merge shows
  one conflict (imports in `backend/scripts/init-db.js`) and three Manager
  Portal points to fix at merge time.
- **Security:** pushing publishes the code to GitHub and normally triggers a
  Vercel **Preview** build. If `DATABASE_URL` is also scoped to Preview, that
  preview runs new code against the production database (`db:check` blocks
  it until the migrations exist; after that it would not). Check the Preview
  scope first.
- **Why approval:** it is the first step that leaves this machine and is a
  red action by your rules.

## A-12 — Second factor (TOTP) for SUPER_ADMIN and gym owners (Approved 2026-12-06 — built, opt-in; production steps are yours)

**Status:** built on this branch (backend `867ac22`; app, admin console and
docs in the commits after it). Decision taken: **opt-in for everyone**;
`MFA_REQUIRED_ROLES` is empty by default, so nobody's sign-in changes until
you set it.

**What exists now**
- Sign-in: password (or any Google sign-in) → for an account with two-step
  on, a 5-minute challenge instead of a session → 6-digit code or a recovery
  code → session. The app shows this as a dialog; the admin console as a
  second screen. Accounts without two-step sign in exactly as before.
- Owners: Settings → Two-step sign-in (turn on with a QR code, new recovery
  codes, turn off with a code). SUPER_ADMIN: the same page in the app's
  workspace, or set-up at console sign-in once `SUPER_ADMIN` is required.
- Admin console: gym → Actions → "Reset owner's two-step sign-in" (reason
  required, typed confirmation, audited, signs the owner out everywhere);
  System Health → Two-step sign-in card (configured or not, adoption).
- Tests: `backend/test/mfa.test.js` (14), `frontend/test/twoStepSignIn.test.jsx` (6).

**Your steps, in order**
1. Apply **M5** `database/migrations/2026-12-06_mfa_totp.sql` (owner role,
   `psql -f`). Required before this branch deploys: `db:check` holds the
   deploy until the columns and table exist.
2. Set **`MFA_SECRET_KEY`** (32+ random characters, e.g.
   `openssl rand -base64 48`) for Production (and Preview/staging if they
   should offer it). Keep a copy in your password manager: losing or changing
   it after people enrol locks them out until a console reset.
3. Deploy, then turn it on for your own SUPER_ADMIN account and test sign-in.
4. Optional, when ready: `MFA_REQUIRED_ROLES=SUPER_ADMIN` (then
   `SUPER_ADMIN,GYM_OWNER`). A required account that has not enrolled is
   walked through set-up at its next sign-in.

**Original proposal (kept for the record)**

**Why:** SEC-28. A SUPER_ADMIN password opens every gym; an owner password
opens payouts, refunds and every member's data. A password alone, however
strong, falls to phishing and reuse. A second factor is the single largest
step left towards ASVS Level 2 (V2).

**Proposal:** TOTP (any authenticator app; no SMS cost, no provider):
1. Opt-in first for owners, required for SUPER_ADMIN from a date you choose.
2. Enrolment: secret shown once as a QR code, confirmed with one code; ten
   single-use recovery codes, stored hashed.
3. Sign-in: password, then a short-lived "second step" token; the session
   cookie is issued only after the code. Google sign-in for owners also asks.
4. Secrets encrypted at rest like the access-provider secrets; codes checked
   timing-safe with ±1 step; replay of the same step refused; attempts limited.
5. Security events for enrolment, removal, failures (SEC-23 trail).
6. A migration adds `users.totp_secret_enc`, `totp_enabled_at` and a
   recovery-code table.

**Why approval:** it changes live sign-in for owners and the platform (yellow:
live auth behaviour), needs a migration, and the "required from" date is a
business decision. Answered 2026-12-06: build it (opt-in; enforcement stays
an environment variable you set).

## SEC-31 — Access-provider secret key in production (Decision needed)

**Found while building A-12.** `services/access/secrets.js` means to refuse
storing eSSL/gate credentials in production without `ACCESS_SECRET_KEY`, but
checks `config.isProd`, which does not exist. In production those secrets are
therefore encrypted under a key derived from `JWT_SECRET`.

**Fix (prepared in words, not applied):** check `config.nodeEnv` for
production and staging, as two-step sign-in does. **Why approval:** it changes
live behaviour: without `ACCESS_SECRET_KEY` set, saving access credentials
would start failing, and credentials already saved would need re-entering
once the key is set. Suggested order: set `ACCESS_SECRET_KEY`, ship the fix,
re-enter the eSSL/gate credentials of gyms that use them.

## A-13 — zod 4 (Proposed, not built)

**Why:** SEC-27 (GHSA-mrhx-c7xc-m3w5) is fixed only in zod 4. Exposure today
is bounded by the request-body caps.

**What it involves:** zod 4 changes error shapes and some APIs
(`.email()`, error maps, `z.record`), so every schema in `validate.js` and the
routes is re-checked, and tests that read validation messages are updated.
A dedicated pass of its own, with the full suite as the gate.

**Why approval:** a major dependency upgrade that can change API error
responses the apps read (yellow: breaking API change).

