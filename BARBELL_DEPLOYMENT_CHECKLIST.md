# BARBELL — production readiness review and deployment checklist (2026-12-06)

Review of everything outstanding on branch `eng/barbell-system-audit` before
it can go live. Nothing here was executed against production: no push, merge,
deploy, migration or environment change. Every production step below is
yours. Commands are written to be run by you, as the database owner where
noted.

## 1. What a deploy of this branch actually contains

| Layer | Commits | On `origin/main`? |
|---|---|---|
| AI Communication 2.0 (`feat/ai-communication-complete`, `f419477`) | 6 (`c7a3889` … `f419477`) | **No** |
| System audit + approval round | 11 (`735de75` … `d9ca732`) | No |
| This review | see BARBELL_CHANGELOG.md | No |
| Security hardening pass (2026-12-06) | 8 (`7543b8c` … `79c4284`, plus docs) | No |

`origin/main` (`6191d2d`, 2026-12-06) has **6 commits this branch does not**:
onboarding and owner-dashboard clean-ups (PRs #31, #32) and the **Manager
Portal** (`62abf13`, `6191d2d`). So:

- **Deploying this branch directly would remove the Manager Portal and the
  clean-ups from production.** The only safe route is a PR into `main`.
- A trial merge (`git merge-tree`, which writes no branch and touches no
  working tree) shows **one conflict**: the import lines at the top of
  `backend/scripts/init-db.js` (each side adds one import; keep both). The
  audit fixes survive the merge: the uploads route, the access-route mount
  order (FN-01), `users.password_changed_at` and the seven indexes.
- Three Manager Portal points need attention **at merge time** (they do not
  exist on this branch, so they could not be fixed here):
  1. `POST /api/manager/invite/accept` (`routes/manager.js:104`) checks only
     `min(8)`: it should use `newPasswordSchema()` (A-07 common-password block).
  2. `acceptInvite` (`services/manager/invites.js:82`) writes `password_hash`
     directly: it should go through `storeNewPassword` so the stamp is set (SEC-02).
  3. `users.role` now includes `MANAGER`, so A-08's premise ("MANAGER/STAFF
     exist only in gym_memberships") changes; re-read A-08 against the portal's
     own permission model (`services/manager/permissions.js`) after merging.

## 2. Migrations

### 2.1 What each one is (verified against the files)

| # | File | Exact SQL | Locks | Required by `db:check`? |
|---|---|---|---|---|
| M1 | `../ai-communication-migration.sql` (outside the repo, 750 lines) | `BEGIN; …26 tables, 30 indexes, RLS on 23 tables, 40 upgrade columns…; GRANT … TO skos_app; COMMIT;` | Normal DDL locks on new tables; two widened CHECKs on existing `followup_*` tables (none exist in production per its header) | **Yes** — `followup_*` tables are in `schema.sql` |
| M2 | `database/migrations/2026-12-05_hot_path_indexes.sql` (A-01) | 7 × `CREATE INDEX CONCURRENTLY IF NOT EXISTS` on `subscriptions(client_id, end_date)`, `payments(client_id, paid_at)`, `attendance(client_id, date)`, `messages(client_id, created_at)`, `messages(to_user, read)`, `users(org_id, role)`, `trainers(org_id)` | None that block writes (`CONCURRENTLY`); cannot run in a transaction | No — `db:check` checks tables and columns, not indexes |
| M3 | `database/migrations/2026-12-05_users_password_changed_at.sql` (A-05) | `ALTER TABLE users ADD COLUMN IF NOT EXISTS password_changed_at TEXT;` | Brief `ACCESS EXCLUSIVE` on `users`; metadata-only (nullable, no default — no rewrite) | **Yes** — the column is in `schema.sql` and `init-db.js` MIGRATIONS |
| M5 | `database/migrations/2026-12-06_mfa_totp.sql` (A-12, revised by the 2026-12-06 audit) | 7 × `ALTER TABLE users ADD COLUMN IF NOT EXISTS mfa_…` (nullable, no default; `mfa_failed_attempts` and `mfa_locked_until` are new) + `CREATE TABLE IF NOT EXISTS mfa_recovery_codes` + 1 index. Idempotent: re-running it after an earlier version adds only what is missing | Brief `ACCESS EXCLUSIVE` on `users` per column, metadata-only; the new table is empty | **Yes** — columns and table are in `schema.sql` and `init-db.js` |
| M6 | `database/migrations/2026-12-06_gym_paywall.sql` (A-14, gym paywall) | `BEGIN;` `ALTER TABLE org_billing_state ADD COLUMN IF NOT EXISTS trial_ends_at TEXT;` and one `INSERT … SELECT … ON CONFLICT DO NOTHING` giving every `type='gym'` org with no billing row a `SETUP` row with no trial; `COMMIT;`. Idempotent | Brief `ACCESS EXCLUSIVE` on `org_billing_state`, metadata-only; the insert touches only new rows | **Yes** — the column is in `schema.sql` and `init-db.js` |
| M4 | Manager Portal schema — only after merging `main` (`backend/scripts/lib/managerPortalSchema.js`, applied by `npm run db:init`) | New tables/columns, `users` role CHECK re-created wider, 4 indexes incl. `idx_payments_client` (same name and definition as M2's) | `ADD CONSTRAINT CHECK` scans `users` under `ACCESS EXCLUSIVE`; its indexes build without `CONCURRENTLY` | **Yes**, for its tables/columns |

Schema compatibility: all five are additive. None drops or rewrites data. M2
and M3 are idempotent (`IF NOT EXISTS`). M3 needs no new grant: table-level
privileges on `users` already cover a new column. M1 grants its own tables to
`skos_app`. M4's new tables need the same check (§4, step D6).

### 2.2 Safest order

0. **Neon backup branch** of production (restore point). Nothing below
   deletes data, but this makes every step reversible in one click.
1. **M2 (A-01 indexes)** — any time, independent of any deploy. First, so that
   any later `npm run db:init` finds them and does not build them with plain
   `CREATE INDEX` (which blocks writes on those six tables while building).
   Run with `psql -f` (one statement at a time). The Neon SQL Editor or any
   tool that sends the file as one batch fails with "cannot run inside a
   transaction block"; there, run the seven lines one by one.
2. **M3 (A-05 column)** — any time; harmless to the running code.
2b. **M5 (A-12 two-step columns and table)** — any time; harmless to the
   running code (old code never reads them; all NULL means "two-step off").
   Required before the deploy: `db:check` holds it until all seven columns
   exist (the audit added two; if the first version was applied anywhere,
   run the file again).
2c. **M6 (A-14 gym paywall)** — any time before the deploy; harmless to the
   running code (it already reads a SETUP row exactly as no row). Run its
   "who will be locked" query first (§4c). `npm run db:init` adds only the
   column, not the rows that lock old gyms: use `psql -f`.
3. **M1 (AI Communication)** — before the first deploy that contains `f419477`.
4. **M4 (Manager Portal)** — only if production does not already have it
   (the `db:check` output of the last `main` deploy, or query D5 below, says).
   Applied by `npm run db:init` against production, which re-runs everything
   above as no-ops (because 1–3 are done) and then the portal's DDL.
5. **Deploy** — the Vercel build's `db:check` then confirms the schema.

M2 and M3 have no dependency on each other or on the code; the order only
matters because `db:init` (step 4) would otherwise do M2's work the
blocking way.

### 2.3 What happens when they are applied independently

| State | Result | Evidence |
|---|---|---|
| **Old code** (production today) + M2 | Same behaviour; per-member lookups use the indexes | Index-only change |
| Old code + M3 | Column unused; nobody signed out | Old code never reads it |
| Old code + M1 | `followup_*` tables unused | Old code has no follow-up routes |
| **New code**, M3 missing, DB reachable at build | **Vercel build fails at `db:check`** (`missing columns: users.password_changed_at`). Production keeps the previous deploy | `backend/scripts/db-check.js` |
| New code, M3 missing, DB unreachable at build | `db:check` skips (by design). Code runs: passwords change, deactivation works, **no session revocation**. Once the column appears, each warm instance retries within 5 min and revocation starts | `getUserSessionStateCached` fallback (`backend/src/auth.js`); `sessionRevocation.test.js` "legacy schema" test (SQLite) |
| New code, M2 missing | Correct, slower (full scans as today) | `db:check` ignores indexes |
| M2 interrupted | An `INVALID` index: ignored by queries, still updated on writes. Find with `SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;`, `DROP INDEX CONCURRENTLY` it, re-run | Postgres semantics |
| Code reverted, M3 kept | Old code ignores the column. Tokens revoked by a password change become valid again until their 7-day expiry | — |
| M3 dropped under new code | Falls back as above; revocation off | `isMissingColumnError` (42703) |
| M2 dropped | Old query plans | — |

Not verified on Postgres here (no local Postgres): the `42703` fallback path,
and applying M2/M3 twice. See §6.

## 3. Upstash (shared rate-limit store)

**Environment variables** (API project only; the admin console is a separate
Vercel project and does not need them):

| Variables | Used? |
|---|---|
| `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` | Yes (first choice) |
| `KV_REST_API_URL` + `KV_REST_API_TOKEN` (what Vercel's Upstash integration, formerly Vercel KV, injects) | **Yes — added in this review.** Before, only the first pair was read, so connecting Upstash through the Vercel dashboard could leave production on memory without notice |
| `KV_REST_API_READ_ONLY_TOKEN` | Never — every limiter writes. If it is the only token, System Health says so |
| `KV_URL`, `REDIS_URL` (`redis://`/`rediss://`) | Never — the adapter speaks the REST API. A `redis://` value in the URL variable is rejected and reported |

**Production configuration (your step):**
- Database region **ap-southeast-1 (Singapore)**, next to the API (`sin1`).
  Every limited request waits for one round trip; another region adds
  ~100–250 ms to each.
- Set the variables for **Production**. For **Preview**, use a separate
  database or none: a shared one makes preview traffic count against
  production users' limits.
- Redeploy (env vars are read at boot).

**After connecting, check** the founder console → System Health → "Rate
limits": *Shared (Upstash)*, "Configured by …", "Live check: answered in N ms"
(under 100), no warning banner. The function log shows
`Rate limiting: using Upstash Redis … configured by <names>`.

**Failure handling (verified in code and tests):**
- Every limiter and both sign-in guards **fail open** on a store error (a
  Redis outage must not stop sign-in). Each call has a 2 s timeout.
- New in this review: a failed command inside an HTTP-200 pipeline reply
  (a read-only token's `NOPERM`) is now an error instead of a silent no-op
  (the email+IP lockout's `set` used to store nothing without a log line).
  Every fail-open path is counted, and System Health runs a live write probe,
  so "limits are failing open" is visible instead of silent.

**Atomicity:**
- Generic limiters and the per-account count: `INCR` + `PEXPIRE NX` in one
  pipeline — atomic per key.
- Per-account slow-down: one attempt per opening via an atomic `INCR` on a
  slot key (tested: 60 parallel attempts, exactly 20 reach the password check,
  on the memory store and on the real adapter against a fake REST API).
  The marker itself is `SET` (last writer wins): two failures landing together
  can raise the level by one instead of two. Bounded and harmless.
- The older **email+IP lockout** is get-then-set: concurrent failures can
  undercount. Pre-existing; the per-account gate now bounds bursts anyway.

**Across instances:** with memory, every limit is per instance (effective
limit × instances). With Upstash, counts are shared. Limiter namespaces come
from creation order, which is identical in every instance of one deployment;
during a rollout two deployments can disagree for at most one 60 s window.
Session revocation and deactivation use a separate 30 s per-instance cache,
not Upstash.

**Privacy (fixed in this review):** keys used to contain raw IP addresses and
the email address (`login-attempts:<email>|<ip>`). With Upstash connected
those would be stored at a third party. All keys are now hashed; tested by
recording every key and value written during sign-ins.

**Cost:** about 1–4 Redis commands per limited request (sign-in: about 6).
Upstash's free tier is ~10k commands/day; check current pricing for your
traffic.

## 4. Deployment checklist

**A. Before anything (local, done)**
- [x] Backend suite, frontend tests, both builds, bundle budget — results in BARBELL_SYSTEM_AUDIT.md §9
- [x] Trial merge with `origin/main` — one conflict, listed above
- [ ] CI's PostgreSQL job green on the PR (runs only after A-11)

**B. Code route (your approval)**
- [ ] B1. Decide how AI Communication lands: merge `feat/ai-communication-complete` first, or let this PR carry it (A-11)
- [ ] B2. Say "push" — push `eng/barbell-system-audit`, open a PR into `main`
- [ ] B3. Merge `main` into the PR branch, keep both imports in `init-db.js`, apply the three Manager Portal fixes in §1
- [ ] B4. CI green: unit, PostgreSQL, build (add the coupons PostgreSQL test, §6)

**C. Configuration (your step, any time before or after B)**
- [ ] C1. Upstash database in ap-southeast-1, connected to the API project for Production
- [ ] C2. Confirm the scheduler that calls `/api/followups/cron/tick` and `/api/access/cron/tick` with `CRON_SECRET` (A-10) before switching AI Communication on
- [ ] C3. AI Communication provider variables as in `docs/AI_COMMUNICATION_DEPLOYMENT.md` (leave unset to keep it off)
- [ ] C5. `MFA_SECRET_KEY` (32+ random characters) for Production, saved in your password manager. Without it two-step sign-in cannot be set up, and an account that has it on cannot sign in (fail closed; System Health says so); never change or lose it once anyone has enrolled (§4b)
- [ ] C6. Leave `MFA_REQUIRED_ROLES` unset for the first deploy. After enrolling your own account: `SUPER_ADMIN`, later `SUPER_ADMIN,GYM_OWNER`. Setting it signs out, within 30 s, every session of that role without two-step (§4b step 7)
- [ ] C7. `ACCESS_SECRET_KEY` (32+ random characters) for Production (and Preview if it has door connections), saved in your password manager, **added just before the deploy of this branch and never while the old code is the one being deployed** (§4b). Without it, owners cannot add or rotate door connections (existing doors keep working)
- [ ] C4. Unchanged boot requirements still hold: `JWT_SECRET` ≥ 16 chars, `DATABASE_URL` not the `neondb_owner` role, Razorpay all-or-nothing (`backend/src/config.js`)

**D. Database (your step, in order, owner role)**
- [ ] D0. Neon backup branch of production
- [ ] D1. M2 — `psql "$ADMIN_DATABASE_URL" -f database/migrations/2026-12-05_hot_path_indexes.sql`
- [ ] D2. Check: `SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid;` → no rows; `SELECT indexname FROM pg_indexes WHERE indexname IN ('idx_subscriptions_client','idx_payments_client','idx_attendance_client','idx_messages_client_created','idx_messages_to_unread','idx_users_org_role','idx_trainers_org');` → 7 rows
- [ ] D3. M3 — `psql "$ADMIN_DATABASE_URL" -f database/migrations/2026-12-05_users_password_changed_at.sql`; check `SELECT column_name FROM information_schema.columns WHERE table_name='users' AND column_name='password_changed_at';` → 1 row
- [ ] D3b. M5 — `psql "$ADMIN_DATABASE_URL" -f database/migrations/2026-12-06_mfa_totp.sql`; check `SELECT column_name FROM information_schema.columns WHERE table_name='users' AND column_name LIKE 'mfa\_%';` → 7 rows and `SELECT has_table_privilege('skos_app','mfa_recovery_codes','INSERT');` → true (else the GRANT in the file's header)
- [ ] D3c. M6 — run the "who will be locked" query in the file's header and keep the list; then `psql "$ADMIN_DATABASE_URL" -f database/migrations/2026-12-06_gym_paywall.sql`; check the two queries under "Verify" in its header (1 row; 0)
- [ ] D4. M1 — `psql "$ADMIN_DATABASE_URL" -f ../ai-communication-migration.sql` (wrapped in its own `BEGIN/COMMIT`)
- [ ] D5. Manager Portal present? `SELECT to_regclass('public.account_invites'), to_regclass('public.gym_audit_logs'), to_regclass('public.gym_leads');` and compare with `managerPortalSchema.js`; if missing, `npm run db:init` with `DATABASE_URL` set to the owner URL (after D1, so no blocking index builds)
- [ ] D6. Runtime role can use new tables: `SELECT has_table_privilege('skos_app', 'followup_settings', 'SELECT');` → true (repeat for `account_invites`, `gym_leads`)

**E. Deploy (your step)**
- [ ] E1. Merge the PR; the Vercel build runs `db:check` — must print `OK — N tables verified` and the expected `neon.timeline_id`
- [ ] E2. Confirm production, not a preview, was checked (the timeline id)

**F. After deploy (5 minutes)**
- [ ] F1. `GET /api/ready` → 200
- [ ] F2. Sign in on web and on the Android app
- [ ] F3. Change a test account's password on one device; another signed-in device is signed out within ~30 s
- [ ] F4. System Health → Rate limits: shared, live check fine, no warning
- [ ] F5. A new password of 7 characters, or `password123`, is refused with the new message; an old 6-character password still signs in
- [ ] F6. Error Center: no new `server_error` spike
- [ ] F7. System Health → Two-step sign-in: "Available". Turn it on for your SUPER_ADMIN account in the app (Settings → Two-step sign-in), sign out, sign in to the app and to the admin console with a code; a used code is refused the second time
- [ ] F8. An owner without two-step on still signs in with the password alone
- [ ] F9. `npm run access:secrets` (§4b) → every stored door credential under `ACCESS_SECRET_KEY` or `legacy`, `unreadable: 0`; then `--reencrypt`, `--reencrypt --apply`; System Health shows no door-access warning; a door that uses a webhook still opens (one real punch)
- [ ] F10. In the console, resetting an owner's two-step asks for your own current code; a wrong one is refused (and counts toward your own lockout)
- [ ] F11. Your mailbox: the "two-step sign-in was turned on" email arrived after F7, with no code or link in it
- [ ] F12. Only after F7 and F10: set `MFA_REQUIRED_ROLES=SUPER_ADMIN`, redeploy, confirm you can still sign in to the console with a code
- [ ] F13. Gym paywall (§4c): console → Gyms → "Barbell access" column matches the D3c list; unlock each pilot/free gym (Unlock gym); a paid gym's owner and a member sign in normally; a locked gym's owner sees "Get subscription" and the button opens the package checkout; a member of a locked gym sees "ask your gym owner"; an independent client is unaffected

**Rollback**
- Code: promote the previous Vercel deployment (instant). Every migration
  above is safe under the old code, so none needs undoing.
- M2: `DROP INDEX CONCURRENTLY IF EXISTS <name>;` per index (only if wanted).
- M3: `ALTER TABLE users DROP COLUMN IF EXISTS password_changed_at;` — only
  after the code is reverted (`db:check` would block the new code without it).
- M1: see its own header; restoring the Neon backup branch is the clean undo.
- M5: see its header (`DROP TABLE mfa_recovery_codes; ALTER TABLE users DROP COLUMN …`, 7 columns) — only after the code is reverted, and it erases everyone's two-step set-up. Reverting the code alone is enough to stop asking for codes.
- `ACCESS_SECRET_KEY` and door credentials: a code rollback is NOT always safe for them — follow the matrix in §4b before promoting an older deployment.
- `MFA_REQUIRED_ROLES`: remove the variable and redeploy; nobody is asked to set two-step up any more (accounts that have it keep it).
- Gym paywall (A-14): `GYM_PAYWALL=off` and redeploy opens every gym with no data change; or promote the previous deployment (it reads M6's rows exactly as no row). M6 never needs undoing.

## 4b. Secrets, order and rollback for two-step sign-in (A-12) and door credentials (SEC-31)

Added by the 2026-12-06 independent audit (BARBELL_SECURITY_AUDIT.md §6).
Everything here is your step; nothing was set, applied or run against
production. Vercel applies a variable change only to deployments made after
it, and promoting an older deployment brings back the variables it was
built with: both facts matter below.

### The variables

| Variable | What it does | Set when | Never |
|---|---|---|---|
| `MFA_SECRET_KEY` (32+) | Encrypts authenticator secrets; keys the recovery-code HMAC | Before the deploy of this branch (C5) | Lose or change it once anyone has enrolled: every enrolled account, recovery codes included, is locked out (break-glass below) |
| `ACCESS_SECRET_KEY` (32+) | Encrypts door-access credentials (SEC-31) | Just before the deploy of this branch (C7) | Set it while the OLD code is the one deploying (old code + key = every door credential stored today unreadable); lose or change it after re-encryption |
| `ACCESS_SECRET_KEY_PREVIOUS` | Read-only fallback for a future key rotation | Only while rotating (below) | Leave it set after re-encryption shows 0 rows under it |
| `MFA_REQUIRED_ROLES` | `SUPER_ADMIN` and/or `GYM_OWNER` must use two-step | Last: after the key is set, the code is deployed and your own account is enrolled | Set it without `MFA_SECRET_KEY` (required accounts could not sign in at all) |
| `JWT_SECRET` | Sessions; also the old door-credential key | — | Rotate it before `npm run access:secrets` shows `legacy: 0` |

### The order

1. D-steps first (backup branch, M2, M3, **M5 with 7 columns**, M1).
2. Generate both keys (`openssl rand -base64 48`, twice: different values),
   store them in your password manager.
3. Add `MFA_SECRET_KEY` and `ACCESS_SECRET_KEY` to Vercel Production. The
   running (old) deployment is unaffected.
4. Deploy this branch (E-steps). From here new door credentials are written
   under `ACCESS_SECRET_KEY`; the old ones keep opening doors.
5. Re-encrypt the door credentials (next heading). Afterwards System Health
   shows no door-access warning.
6. Enrol your own SUPER_ADMIN account (F7), check the console reset (F10).
7. Set `MFA_REQUIRED_ROLES=SUPER_ADMIN` and redeploy (F12). Later, after
   telling owners, `SUPER_ADMIN,GYM_OWNER`: every owner without two-step is
   signed out within 30 s and asked to set it up at the next sign-in.

### Re-encrypting door credentials (`npm run access:secrets`)

Run from `backend/` in a shell holding the production values of
`DATABASE_URL` (the runtime `skos_app` URL: the code refuses `neondb_owner`
in production), `JWT_SECRET` and `ACCESS_SECRET_KEY`, with
`VERCEL_ENV=production`. Values already in the shell win over any local
`.env`. If you pull them into a file, keep it outside the repository and
delete it afterwards. The script prints counts and variable names, never a
value.

```
npm run access:secrets                          # report: rows per key, unreadable rows
npm run access:secrets -- --reencrypt           # dry run: what would change
npm run access:secrets -- --reencrypt --apply   # write; prints the counts after
```

Each row is rewritten only after its new ciphertext was decrypted back to
the same value, and only if nobody changed it meanwhile; unreadable rows are
left alone. Running it twice changes nothing. If the report already shows
every row under `ACCESS_SECRET_KEY`, production had the key set before (the
old code used it when present): nothing to do.

### What works in each state (rows = where the stored credentials are)

| State | Rows | Key in that deployment | New code | Old code (production today) |
|---|---|---|---|---|
| A | legacy | not set | Doors work; adding/rotating a connection refused (503) | Works |
| B | legacy (+ any written since the deploy under the key) | set | Works | **Broken**: legacy rows unreadable |
| C | all under the key (after `--apply`) | set | Works | Works |
| D | all under the key | not set | **Broken** | **Broken** |

Rollback of the code:
- **After step 5 (state C):** redeploy the previous commit as a NEW deployment
  (it picks up `ACCESS_SECRET_KEY`). Do not promote an older deployment
  built before the key existed: it runs without the key (state D).
- **Between steps 4 and 5:** first `npm run access:secrets -- --to-legacy --apply`
  (moves every row back to the `JWT_SECRET`-derived key), then promote the
  previous deployment (built without the key, state A). Nobody should add or
  rotate a door connection in between: the new code would write it under
  the key.
- Never remove `ACCESS_SECRET_KEY` from Vercel after step 5.

### Credential re-entry (only for rows the report calls unreadable)

An unreadable row is a credential no configured key opens (for example
written under a key that was later lost). It cannot be recovered; the gym
sets a new one: owner app → Access → the connection → Rotate secret. For a
webhook connection that generates a new signing secret, shown once, which
the gym enters in its gate controller; for a REST provider the owner pastes
the vendor's key. eSSL/ZKTeco ADMS connections store no secret (serial
only) and are never affected.

### Rotating `ACCESS_SECRET_KEY` later

Set `ACCESS_SECRET_KEY_PREVIOUS` = current key and `ACCESS_SECRET_KEY` = new
key, deploy, `--reencrypt --apply`, check the report shows 0 under
`ACCESS_SECRET_KEY_PREVIOUS`, then remove it and redeploy.

### Break-glass: a SUPER_ADMIN who cannot complete two-step sign-in

The console refuses to reset another administrator (MFA-09), on purpose.
- **Locked after ten wrong codes:** Forgot password on the sign-in screen;
  the reset ends the lock at once. Or wait (15 minutes, doubling).
- **Lost phone, recovery codes at hand:** sign in with a recovery code. If
  `SUPER_ADMIN` is not in `MFA_REQUIRED_ROLES`, turn two-step off in Settings
  (another recovery code) and on again with the new phone. If it is
  required, turning it off is refused (by design) and there is no
  "replace my authenticator" flow yet (BARBELL_SECURITY_AUDIT.md §6.5): use
  the SQL below.
- **Lost phone and codes:** after checking identity out of band, with the
  owner role, after a Neon backup branch:

```sql
BEGIN;
UPDATE users
   SET mfa_totp_secret_enc = NULL, mfa_enabled_at = NULL, mfa_last_step = NULL,
       mfa_pending_secret_enc = NULL, mfa_pending_at = NULL,
       mfa_failed_attempts = 0, mfa_locked_until = NULL,
       password_changed_at = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')
 WHERE id = '<the administrator''s user id>' AND role = 'SUPER_ADMIN';   -- expect UPDATE 1
DELETE FROM mfa_recovery_codes WHERE user_id = '<the administrator''s user id>';
COMMIT;
```

  This signs that account out everywhere; with `SUPER_ADMIN` required it is
  asked to set two-step up again at the next sign-in. Write down who did it
  and why: a direct SQL change leaves no `admin_audit_logs` row.
- **`MFA_SECRET_KEY` lost or changed:** every enrolled account is locked out,
  recovery codes included (they are keyed from it). Restore the old value if
  at all possible. Otherwise: the SQL above for your own administrator
  account, then console resets for each enrolled owner.

## 4c. The gym paywall (A-14): order, unlocking by hand, switching it off

What deploy day does: every gym that has no paid, unexpired package and
that you have not unlocked by hand is **locked** the moment the new code is
live. Its owner sees "Get subscription" (the existing package checkout);
its trainers and members see "ask your gym owner"; sign-in, buying a
package, invoices, data export and account deletion stay open. Gyms that
sign up after the deploy get 7 days free first. Independent clients, the
live demo and the console are not affected.

**Order**
1. Before choosing the date: run the "who will be locked" query in M6's
   header (read-only). Every gym on that list will see the lock screen.
2. Apply M6 with the other migrations (§2.2, step 2c). Nothing changes yet.
3. Deploy (§4 E).
4. Straight after: console → Gyms. The "Barbell access" column says Paid,
   Unlocked by hand, Free trial or Locked (and why). For each pilot or
   free gym: open it → **Unlock gym** (audited). Unlocked gyms stay
   unlocked until you suspend them.
   To spare pilot gyms even a few minutes of the lock screen, set them
   ACTIVE before the deploy instead (a production data change, your call):
   `UPDATE org_billing_state SET status = 'ACTIVE', updated_at = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') WHERE org_id IN ('…');`
5. F13 in §4 F.

**If it has to come off quickly:** `GYM_PAYWALL=off` for Production in
Vercel and redeploy (variables apply only to new deployments). Every gym is
open; no data changes; remove the variable and redeploy to turn it back on.

**How a gym unlocks itself:** paying for a package in the app. The lock
lifts on the next request after the payment is verified (or after the
Razorpay webhook confirms it if the browser closed); other server
instances may take up to 10 seconds.

**Trial seats (ROADMAP BILL-02):** a gym in its free trial can bring in up
to 10 members by QR code (trainers unlimited); paying replaces those seats
with the package's capacity. A gym unlocked by hand with no package has no
member seats for QR joins, as before: give it a package if it needs them.
Check after deploy: a new test gym can make a client QR code during its
trial, and `/enterprise/status` shows `trial.seats: 10`.

## 5. A-11 — push and pull request

**What it would do:** `git push origin eng/barbell-system-audit` and open a PR
into `main`. That PR's diff against `main` is about 104 files /
+12,400 / −1,360 lines, because it carries **all of AI Communication 2.0**
(6 commits, never pushed or reviewed) as well as the audit work.

**Security implications:**
- Pushing publishes the code to GitHub (private repo assumed). No secrets are
  in the branch (`.env` files are not tracked; tests use fakes).
- Opening the PR runs CI with a throwaway Postgres service. It does **not**
  deploy production, but Vercel normally builds a **Preview** for every
  pushed branch. Per `db-check.js`'s own history, `DATABASE_URL` has been
  scoped to Preview as well as Production. A preview of this branch would
  then run **new code against the production database**: `db:check` blocks it
  until M1/M3 exist (good), but once they do, a preview could run AI
  Communication code paths against production data. Check that Preview uses
  its own database (or none) before pushing.
- Merging (later, separate approval) deploys production.

**Why explicit approval is required:** it is the first step that leaves this
machine (red action: "push to GitHub"), it publishes unreviewed AI
Communication work along with the audit, and it can trigger a Preview build
against production data. "DO WHAT IS BEST" was not taken as that approval.

## 6. Skipped tests and PostgreSQL

The backend suite skips **15 tests**, all for lack of `TEST_DATABASE_URL`:

| Test file | Skipped | Runs in CI's `postgres` job? |
|---|---|---|
| `communityPg.test.js` | 1 | Yes |
| `financialRls.test.js` | 1 | Yes |
| `groupByParamsPg.test.js` | 2 | Yes |
| `followupsPg.test.js` | 10 (concurrency, RLS) | Yes |
| `couponsBarbellPlan.test.js` — "db:init upgrades an existing coupon_redemptions in place" | 1 | **No — runs nowhere.** It runs `init-db.js` against the shared database, so it needs its own sequential step in `.github/workflows/test.yml` |

Should also run on PostgreSQL (not written as Postgres tests here, because
they could not be run locally and an unrun test would first fail in CI):
- Session revocation's missing-column fallback (`42703`) on a real server.
- M2 applied statement-by-statement twice; every index `indisvalid`.
- M3 applied twice; `db:check` passes afterwards.

**Date-dependent failures — fixed (TD-16).** Two tests in
`followupsAiCalls.test.js` (AI 3+5, "call back: due") failed every **Sunday**:
"next Monday" is then tomorrow, and the product correctly says "tomorrow
(Monday …)" while the tests expected "Monday …". The booking itself was
always right. The tests now expect what `dayLabel()` says for that day, and a
new test pins both wordings on fixed dates. Run with the clock shifted to each
weekday: the old file failed 2 tests on Sunday only; the new one passes 29/29
on all seven days.

## 7. Production prerequisites — what was and was not verified

Verified from the repository (read-only):
- Deploy gate: `vercel.json` `buildCommand` runs `npm run db:check` before
  the build; `db:check` fails only when it reaches a database that lacks a
  required table or column.
- Boot refusals in production (`backend/src/config.js`): weak `JWT_SECRET`,
  missing `DATABASE_URL`, `neondb_owner` as runtime role, half-configured
  Razorpay.
- Runtime role `skos_app` is granted M1's tables by M1 itself.
- Vercel region `sin1`; no `crons` in `vercel.json` (A-10).
- The branch's base and its distance from `origin/main` (§1).

Not verifiable from here (needs your accounts; nothing was attempted):
production schema state (whether M1/M4 exist), Vercel environment variables
and their environment scopes, whether `main` auto-deploys, the scheduler, and
Upstash. Queries D2–D6 above answer the database questions read-only.

## 8. Readiness report

### A. Safe to deploy (once the database steps are done)
- SEC-01 uploads traversal fix; FN-01 access-route order (A-02).
- SEC-03 login timing; SEC-04 switch-gym platform role (A-03).
- SEC-02 session revocation (A-05) — after M3.
- SEC-06 per-account slow-down (A-06); SEC-07 password rule (A-07).
- SEC-05 visibility (A-04), now with live probe, KV variable names, store-error
  counts and hashed keys (this review).
- PERF-01 indexes in `schema.sql` (production gets them through M2).
- OPS-02 admin build in CI.
- Security hardening pass, no migration needed: SSRF guard on resolved
  addresses (SEC-21), byte-checked images (SEC-12), error handling (SEC-22),
  security event trail in the existing `events` table (SEC-23), owner limits
  counted once and true Retry-After (SEC-13), change-password limit (SEC-24),
  API `no-store` (SEC-25), patched react-router and cross-spawn (SEC-26).
  What users can notice: an upload that is not really a PNG/JPEG/WebP/GIF is
  refused; an eleventh password-change attempt in an hour waits; a Preview
  deployment no longer shows internal error text.

### B. Requires production configuration
- M2, M3, M5, M1 (and M4 after the merge) on the production database, in §2.2 order.
- `MFA_SECRET_KEY` for two-step sign-in (A-12) and `ACCESS_SECRET_KEY` for door credentials (SEC-31), both before the deploy; `MFA_REQUIRED_ROLES` last, when you choose to enforce it (§4b).
- After the deploy: re-encrypt door credentials (`npm run access:secrets`, §4b).
- Upstash in ap-southeast-1, connected for Production (§3).
- Preview environment must not point at the production database (§5).
- Scheduler for AI Communication (A-10).

### C. Requires explicit approval
- A-11 push and PR (red).
- Merging the PR into `main`, and the deploy that follows (red).
- Applying any migration to production (yellow; yours to run).
- A-09 database-level tenant isolation (separate project).

### D. Outstanding security risks
| Risk | Severity | Notes |
|---|---|---|
| Rate limits per instance until Upstash is connected (SEC-05) | P1 | Configuration only |
| RLS only inside `db.tx()` (SEC-09) | P1 | A-09, separate project |
| No DND/NCPR scrub before promotional calls (COMP-01) | P1 (before promotional calling) | Keep the promotional switch off |
| Manager Portal invite acceptance bypasses the A-07 password rule and the SEC-02 stamp | P2 | Exists on `main` only; fix at merge (§1) |
| Targeted sign-in slow-down: someone who knows an email can keep that account in slow-down by claiming each opening | P2 (accepted trade-off of A-06) | The owner gets in by resetting the password (clears it at once); there is never a lockout |
| A single stolen token cannot be revoked by logout (only by a password change) | P2 | No server-side session list |
| Revocation and deactivation fail open if the user lookup itself errors; up to 30 s per warm instance before they apply | P3 | By design, same as the other auth gates |
| eSSL ADMS authenticated by serial only (SEC-10) | P2 | Make `allowed_ips` required |
| Email+IP lockout is get-then-set (undercounts under concurrency) | P3 | Bounded by A-06 |
| `JWT_SECRET` reused for QR/invite/URL signing (SEC-11) | P3 | Rotation breaks in-flight links |
| Second factor is optional until `MFA_REQUIRED_ROLES` is set (SEC-28) | P2 → P3 once SUPER_ADMIN is required | A-12 built; enforcement is an environment variable |
| Access-provider secrets keyed from `JWT_SECRET` in production (SEC-31) | P2 → closed after §4b step 5 | Fixed `6843fba`; until the re-encryption runs, stored credentials still depend on `JWT_SECRET` (do not rotate it) |
| Health-provider OAuth tokens stored in plaintext (SEC-32) | P2 | Proposed; same pattern as SEC-31 |
| Admin console token in `localStorage` (SEC-33) | P3 | Proposed; console CSP is `script-src 'self'` |
| zod 3 memory advisory (SEC-27) | P3 | Bounded by body caps; A-13 |
| Progress photos cacheable in the browser (SEC-29) | P3 | Product call: privacy vs re-download |
| Security events: no retention, no alerting (SEC-30) | P3 | After A-10 |
