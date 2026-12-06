# BARBELL — changelog

Engineering changes made during the system audit. Newest first. Each entry
says what changed, why, how it was verified, and its state.

States: **Implemented + tested** (code and tests on the branch, suite green) ·
**Prepared, not executed** (file ready, nothing applied) · **Awaiting approval**
(see BARBELL_PENDING_APPROVALS.md).

## 2026-12-06 — Trial seats: 10 members during the free trial (same branch, local only)

Asked for: "Yes, 10 trial seats" (gyms in their free trial can add members
by QR code). Nothing pushed, deployed or applied; no migration needed.

### `604b205` feat(billing): 10 member seats during the free trial — Implemented + tested
- `GYM_TRIAL_SEATS = 10` (`services/enterprise/gymAccess.js`, with
  `inTrial()`). `getOrgBillingSnapshot` reports `trial: { endsAt, seats }`
  and 10 seats of capacity while the trial runs; `/enterprise/status`
  returns it. A package's capacity replaces the seats once paid (75, not
  85).
- `reserveCapacitySlot`: a second branch in the same atomic UPDATE for a
  trial gym (unpaid, trial not over, no ACTIVE package, fewer than 10
  members + reservations), so concurrent joins still cannot overshoot.
- `routes/enrollment.js`: client QR codes can be made during the trial;
  preview, client join and trainer join accept a trial gym
  (`gymTakesJoins`). Trainers unlimited, as on every plan. Codes made
  during the trial stop working if it ends unpaid.
- App: Plan & billing shows "Free trial · N days left", the seats used and
  left, Get subscription and Join QR codes; Settings shows the trial.
- Tests: `gymPaywall.test.js` +3 (10th member joins, 11th refused, trainer
  joins, paying gives 75 not 85; trial over → codes refused; the
  reservation's trial branch for running, over, abandoned-checkout,
  expired and pre-paywall gyms), `gymPaywall.test.jsx` +1. Two existing
  tests assumed a just-signed-up gym has no capacity
  (`enterpriseFlow.test.js` "client join rejects a QR for a gym whose
  Barbell package is not yet active", `hardeningPass2.test.js` tenant
  isolation): each now ends the gym's trial first and keeps every original
  assertion; the tenant test also checks Gym A sees only its own 10 trial
  seats. No line removed from either.
- Not changed: a gym unlocked by hand with no package still has 0 member
  seats for QR joins.

Validation: backend 2,356 tests, 2,341 pass, 15 skipped, 0 fail; frontend
308/308, build, bundle budgets met; admin build. Not run: PostgreSQL
suites, `db:check`.

## 2026-12-06 — Gym paywall: 7-day free trial, then "Get subscription" (same branch, local only)

Asked for: lock every feature behind a "Get subscription" button that
unlocks the full product once the gym pays; not for independent clients.
Decisions taken with you: every gym without an active paid plan is locked
on deploy day (pilot and free gyms unlocked by hand in the console); new
gyms get 7 days free with a countdown. Nothing was pushed, merged,
deployed or applied; no environment variable was set.

### `a6b9949` feat(billing): gym paywall — Implemented + tested
- Server: `backend/src/services/enterprise/gymAccess.js` (the rule, a
  short per-instance cache, the paths a locked gym can still reach),
  enforced in `requireAuth` → **402 `gym_plan_required`**. Open while
  locked: `/api/auth/*`, the package purchase and invoices under
  `/api/enterprise`, `/api/me/profile|export|delete-account|announcements`,
  `/api/notifications`. Not applied to independent clients, live demos,
  SUPER_ADMIN, or a gym with no billing row.
- A live package wins over a stale billing row; a package past its end
  date locks even if the row still says ACTIVE; ACTIVE with no package is
  the console's manual unlock.
- New gyms: `trial_ends_at` = sign-up + 7 days (`/setup-org` and Google
  enterprise). `GET /api/auth/gym-access` for the app.
- Paying unlocks on the next request (verify route and the activation
  handler clear the cache; the webhook path too).
- Console: Reactivate doubles as **Unlock gym** (locked gyms, gyms with no
  billing row; audited; a lapsed package is expired first so it cannot
  undo the unlock); "Barbell access" column and card.
- `GYM_PAYWALL=off` opens every gym without touching data.
- App: `frontend/src/components/GymAccess.jsx` — owner lock screen with
  "Get subscription" (the existing package checkout), "ask your gym
  owner" for trainers and members (members keep account settings), trial
  countdown for the owner, lock lifted on payment without a reload.
- Schema: `org_billing_state.trial_ends_at` in `schema.sql` and
  `init-db.js`. **M6** `database/migrations/2026-12-06_gym_paywall.sql`
  (Prepared, not executed): the column, plus a SETUP row with no trial for
  every gym that has none (the step that locks gyms from before the
  paywall). Idempotent.
- Tests: `backend/test/gymPaywall.test.js` (12: the rule, open paths,
  every role locked, data rights open, expired package, paid/trial/manual
  open, no-row gyms, M6's own INSERT run twice, independent client + live
  demo + SUPER_ADMIN untouched, the off switch, sign-up → day 8 locked →
  pay → unlocked, console unlock incl. lapsed package and no-row gym, and
  suspension still 403); `frontend/test/gymPaywall.test.jsx` (6).
- Found while testing: the first version logged a warning when the check
  could not read its database; four calorie tests that mount routes
  without the app's database counted it. It now fails open silently,
  like the timezone, suspension and demo checks beside it.

Validation: backend 2,353 tests, 2,338 pass, 15 skipped, 0 fail; frontend
307/307, build, bundle budgets met; admin build. Not run: PostgreSQL
suites, `db:check`, the app in a browser (the preview runner here starts a
different checkout).

### Docs
BARBELL_PENDING_APPROVALS.md (A-14), BARBELL_DEPLOYMENT_CHECKLIST.md (M6,
D3c, F13, rollback, §4c), BARBELL_PRODUCT_ROADMAP.md (BILL-01 to BILL-03).

## 2026-12-06 — Independent audit of A-12 and SEC-31 (same branch, local only)

Asked for: a detailed independent audit of A-12 and SEC-31, the safest
SEC-31 fix after documenting its impact, tests that try to bypass the
second factor, and a complete deployment checklist. Nothing was pushed,
merged, deployed or applied; no secret or environment variable was set or
changed; no stored credential was touched. Findings and evidence:
BARBELL_SECURITY_AUDIT.md §6.

### `763966a` fix(security): close two-step sign-in bypasses — Implemented + tested
- Ten findings (MFA-01 to MFA-10; three P1), each fixed with a negative
  test: required roles fail closed without `MFA_SECRET_KEY`;
  `MFA_REQUIRED_ROLES` enforced by `requireAuth` on every request and by
  `/switch-gym`; new owners (`/setup-org`, Google) go through
  `finishSignIn`; `auth_time` claim (freshness no longer renewed by
  re-signs); `iat_ms` claim (revocation to the millisecond); set-up
  challenges die with a password reset; database lockout (10 wrong codes,
  15 min doubling to 24 h, cleared by a password reset); recovery codes
  salted and keyed (`r2:`), old hashes still read; console reset needs the
  acting admin's own code and refuses SUPER_ADMIN targets; email notices
  for every change (`services/mfa/notify.js`).
- New: `services/mfa/policy.js`, `services/mfa/notify.js`; events
  `security.mfa_locked`, `security.mfa_reset_refused`.
- Schema: `users.mfa_failed_attempts`, `users.mfa_locked_until` in
  `schema.sql` and `init-db.js`; **M5 revised** to 7 columns, still
  idempotent, still not applied.
- App: `setupOrg` uses the second-step path. Console: the reset dialog asks
  for the administrator's own code.
- Tests: `backend/test/mfaAudit.test.js` (17, new, including a static list
  of every session-issuing call site); `mfa.test.js` reset test made
  stricter (no assertion removed); `frontend/test/twoStepSignIn.test.jsx`
  +2 (new owner who must enrol; new owner without the requirement).

### `6843fba` fix(security): door-access credentials under `ACCESS_SECRET_KEY` (SEC-31) — Implemented + tested
- Reads: `ACCESS_SECRET_KEY`, then `ACCESS_SECRET_KEY_PREVIOUS`, then the
  legacy `JWT_SECRET`-derived key; every stored credential keeps working.
- Writes in production/staging need `ACCESS_SECRET_KEY`; refused with 503
  before anything is written (create and rotate-secret).
- `backend/scripts/access-secrets.js` (`npm run access:secrets`): report,
  dry run, `--apply`, `--to-legacy`; System Health counts credentials per
  key; boot warning.
- Tests: `backend/test/accessSecretsKey.test.js` (8): legacy rows readable
  with the key set; new rows readable by the pre-fix code; production
  refuses before writing and the door keeps opening; dry run, apply,
  idempotence, reversal, compare-and-swap against a concurrent rotation,
  unreadable rows untouched, previous key, tampering, System Health.

### Verification (2026-12-06, this branch, local)
- Backend `npm test`: 2,341 tests, 2,326 pass, 0 fail, 15 skipped (PostgreSQL
  tests; no `TEST_DATABASE_URL` here, see BARBELL_DEPLOYMENT_CHECKLIST.md §6).
- Frontend vitest: 301 pass (31 files); one unrelated test failed once while
  the backend suite was loading the machine and passed on the re-run.
- Frontend production build and bundle budget: pass. Admin build: pass (the
  admin app has no test suite).
- Not run: `db:check` (needs a database URL), the re-encryption script
  against any real database, PostgreSQL integration tests.

### Docs
- BARBELL_SECURITY_AUDIT.md §6 (new), SEC-28/31 rows, SEC-32/33 (new), ASVS
  V2/V3/V6; BARBELL_PENDING_APPROVALS.md (A-12, SEC-31, SEC-32, SEC-33);
  BARBELL_DEPLOYMENT_CHECKLIST.md §4b (variables, order, rollback matrix,
  re-encryption, credential re-entry, break-glass), C5–C7, D3b, F9–F12;
  BARBELL_PRODUCT_ROADMAP.md.

## 2026-12-06 — A-12 two-step sign-in (same branch, local only)

Approved by you ("Yes, build A-12"). Built **opt-in**: nobody's sign-in
changes until they turn it on, or until you set `MFA_REQUIRED_ROLES`.
Nothing was pushed, merged, deployed or applied; no environment variable was
changed; no provider is involved (TOTP needs none).

### `867ac22` feat(security): TOTP second factor, backend — Implemented + tested
- `backend/src/services/mfa/totp.js`: RFC 6238 (HMAC-SHA1, 30 s, 6 digits),
  ±1 step, constant-time compare; RFC 4226/6238 test vectors pass.
- `backend/src/services/mfa/mfa.js`: secrets AES-256-GCM under
  `MFA_SECRET_KEY` (32+ chars; no fallback in production/staging, a
  `JWT_SECRET`-derived key only in development/test); 15-minute pending
  set-up; 10 single-use recovery codes, SHA-256 hashed; a used step is
  refused (conditional UPDATE on `mfa_last_step`); turning it on signs out
  other devices (`password_changed_at` stamp).
- `backend/src/routes/mfa.js` under `/api/auth/mfa`: `verify`, status,
  `setup`, `enable`, `disable`, `recovery-codes`. Password and all Google
  sign-ins for owners/SUPER_ADMIN end in `finishSignIn()`: a 5-minute
  challenge (signed with a key `requireAuth` does not accept) instead of a
  session. Wrong code 422, expired 410, never 401. 6 codes per 15 min per
  account, 30/min per IP. Set-up from a session needs the password or a
  sign-in in the last 15 minutes.
- Console: `POST /api/console/users/:id/mfa/reset` (reason, audited,
  signs the owner out, not on your own account). System Health `mfa`.
  `security.mfa_*` events. Boot warning when the key is missing.
- Schema: 5 `users` columns + `mfa_recovery_codes` in `schema.sql` and
  `init-db.js`; production migration **M5** prepared, not applied.
- `backend/test/mfa.test.js` (14).

### `3a35387` feat(security): two-step screens, app and admin console — Implemented + tested
- App: one `completeSignIn()` for every sign-in; a lazy-loaded dialog for
  the code, a recovery code, or required set-up (QR, key, recovery codes);
  Settings → Two-step sign-in for owners; hub row with On/Off.
- Admin console: code step and required set-up at sign-in; owner reset on
  gym detail; System Health card.
- `frontend/test/twoStepSignIn.test.jsx` (6; five fail on the old code).

### Verification
- Backend full suite: 2,316 tests, 2,301 pass, 0 fail, 15 skipped (the
  PostgreSQL-only ones). `mfa.test.js` 14/14. The TD-18 latency test, which
  can flake under parallel load, passed this run.
- Frontend vitest 299/299; build; bundle budgets met (initial JS 93.3 of
  95 kB). Admin build passes.

### Found, not changed
- **SEC-31:** `services/access/secrets.js` guards on `config.isProd`, which
  does not exist, so production access-provider secrets are encrypted under
  a `JWT_SECRET`-derived key. Live-behaviour fix, so it waits for you
  (BARBELL_PENDING_APPROVALS.md).

## 2026-12-06 — security hardening pass (same branch, local only)

Target: OWASP ASVS 4.0.3 Level 2 (position and roadmap in
BARBELL_SECURITY_AUDIT.md §5). Nothing was pushed, merged, deployed or
applied; no environment variable was changed; no migration is needed; no
provider was called (tests use a fake DNS resolver, a local server and the
mock email provider).

### `7543b8c` fix(security): SSRF guard checks the resolved address — Implemented + tested
- `backend/src/services/access/safeUrl.js`: `net.BlockList` per address
  family over every non-public range; names resolved first and refused if any
  answer is private; the request connects to the vetted address through a
  pinned `lookup`; redirects, timeout and 2 MB cap kept; same return shape.
- `backend/test/ssrfGuard.test.js` (7): rebinding, mapped IPv6, decimal and
  hex IPv4, single-label names, pinning, redirects, size, timeout (SEC-21).

### `c2d3f02` fix(security): stored images typed by their bytes — Implemented + tested
- `backend/src/imageSniff.js` (new); used by `storage.js` (progress photos),
  `services/branding.js` + `routes/branding.js` (logo; stored and served under
  its real type, a stored non-image is not served) and `routes/me.js`
  (avatar). Size checks still run first (SEC-12).
- Tests: `imageSniff.test.js` (3) plus route tests in `branding.test.js` and
  `api-contract-fixes.test.js`; the route tests fail on the old code.

### `f739f0e` fix(security): error handler — Implemented + tested
- Body-parser 4xx answered with its status and a fixed sentence, not logged
  as `server_error`; our own 4xx errors keep their message; internal 500
  detail only in development and test (SEC-22). `errorHandler.test.js`.

### `276a46e` feat(security): security event trail — Implemented + tested
- `backend/src/services/securityEvents.js` (new): seven `security.*` types,
  network prefix, client kind, `securitySummary()`.
- `backend/src/routes/auth.js`: password and Google sign-in, failures
  (unknown emails too, not awaited, so SEC-03 holds), slow-down start,
  password change/refusal, reset request/completion.
- System Health `security` block and an admin card (SEC-23).
  `securityEvents.test.js` (7) on the production route table.

### `f3e7e10` fix(security): limits — Implemented + tested
- One owner router for `/api/business` and `/api/admin` (SEC-13, TD-12);
  Retry-After to the end of the fixed window; change-password 10 an hour per
  account (SEC-24). `rateLimitFixes.test.js` (3, all fail on the old code).

### `9533172` fix(security): API `no-store` — Implemented + tested
- `Cache-Control: no-store` on `/api/*` unless a route sets its own (SEC-25).

### `79c4284` fix(deps): react-router 7.18.7, cross-spawn 7.1.2 — Implemented
- Lockfile-only (no `node_modules` touched); frontend and admin
  `npm audit --omit=dev` at 0 (SEC-26). Backend zod 3 advisory left for A-13.
- Secret scan of tracked files and history: no committed keys or env files
  (two pattern hits, both false positives: a fake key in a redaction test and
  minified decoder data).

### Validation (2026-12-06)
- Backend full suite: 2,302 tests, 2,286 pass, 15 skipped, 1 fail. The failure
  is `foodBenchmarkGate.test.js` "V2 p95 latency > 4x V1", a wall-clock
  comparison under parallel load; it passes alone (7/7) and no food code
  changed (TD-18).
- Frontend: vitest 293/293; build; bundle budgets met. Admin: build.
- Not run: PostgreSQL suites (no local Postgres).

## 2026-12-06 — production readiness review (same branch, local only)

Review of every outstanding item before go-live; full report and deployment
checklist in BARBELL_DEPLOYMENT_CHECKLIST.md. Nothing was pushed, merged,
deployed or applied; no environment variable was changed.

### `78cb68e` fix(rate-limits): production readiness of the shared store — Implemented + tested
- `backend/src/upstashRateLimitStore.js`: `upstashEnvConfig()` reads
  `UPSTASH_REDIS_REST_URL/_TOKEN` or `KV_REST_API_URL/_TOKEN` (what Vercel's
  Upstash integration injects); never the read-only token, a `redis://` URL
  or a mixed pair. `get/set/delete/increment` throw on a failed command inside
  an HTTP-200 pipeline reply (read-only token: `NOPERM`), which used to be
  ignored (SEC-16, SEC-17).
- `backend/src/rateLimit.js`: store errors counted (`noteRateLimitStoreError`,
  short class only); limiter keys hashed (SEC-18).
- `backend/src/routes/auth.js`, `loginThrottle.js`: fail-open paths counted;
  email+IP lockout key hashed.
- `backend/src/services/platform/systemHealth.js`, `admin/src/pages/SystemHealth.jsx`:
  variables in use, live write probe with latency, store errors, one warning
  for the worst problem.
- `backend/src/index.js`: boot log names the variables, or warns in production.
- Tests: `backend/test/rateLimitStoreReadiness.test.js` (9). The privacy test
  fails on the previous keys and passes now (verified).
  `rateLimitHealth.test.js` checks the same fields on the extended result.

### Docs and migration headers (this commit)
- `BARBELL_DEPLOYMENT_CHECKLIST.md` (new): migration order, behaviour when
  applied independently, Upstash, checklist, A-11, PostgreSQL tests, readiness
  report.
- Migration headers: A-01 must run one statement at a time (not as one batch)
  and before any `db:init`; A-05 should be applied with `psql -f`, not
  `db:init`. Statuses corrected across the documents (approved items no longer
  shown as awaiting approval; Android uses the cookie, not a Bearer token).

### test(ai-communication): Sunday-only failures — Implemented + tested (TD-16)
- `backend/test/followupsAiCalls.test.js`: AI 3+5 and "call back: due"
  expected the word "Monday" for "next Monday", which is "tomorrow (Monday …)"
  on Sundays. They now take the expected words from `dayLabel()` (exact match,
  stricter than before), and a new test pins both wordings on fixed dates. No
  product code changed. Verified by running the file with the clock shifted
  to each weekday: old 2 failures on Sunday only; new 29/29 every day.

### Findings recorded, not changed here
- `origin/main` is 6 commits ahead (Manager Portal); trial merge: one conflict.
- Manager Portal invite acceptance bypasses A-07 and the SEC-02 stamp (SEC-19).
- The coupons PostgreSQL test runs in no CI job (TD-17).

## 2026-12-05 — branch `eng/barbell-system-audit` (from `f419477`, local only)

### Approval round (A-01 … A-11)
Asked about every approval item, the owner answered "DO WHAT IS BEST"; the
recommended option was applied to each, within the same limits (local only,
no push, no production database, no provider or Vercel changes). A-02, A-03
and A-05 approved as committed. A-01, A-09, A-10, A-11 unchanged (production
database, separate project, scheduler account, red-zone push).

### A-08 investigation — no code change
Option (a) (switched MANAGER/STAFF → TRAINER token) was approved only if
login already does it and a TRAINER token grants nothing beyond the
membership. Neither holds (login signs `users.role` and never reads
`gym_memberships`; a TRAINER token reaches member-account creation and
workout/nutrition templates). Code and `multiGymAccess.test.js` unchanged;
reasons in BARBELL_PENDING_APPROVALS.md A-08.

### A-05 Android check — no code change
The Android app is a Capacitor WebView on the live site using the same
httpOnly cookie, so change-password's re-issued cookie keeps it signed in.
No Bearer token is stored anywhere (checked on the Android branches with
`git show`, not checked out).

### `03cb791` feat(console): rate-limit store in system health — Implemented + tested (A-04, visibility only)
- `backend/src/services/platform/systemHealth.js`: `rateLimits` (`rateLimitStore`,
  `shared`, `warning` while production uses memory); `rateLimitHealth()`.
- `admin/src/pages/SystemHealth.jsx`: "Rate limits" card + warning banner.
- Tests: `backend/test/rateLimitHealth.test.js` (3). Nothing connected.

### `566a2ba` feat(auth): per-account sign-in slow-down — Implemented + tested (A-06)
- `backend/src/loginThrottle.js` (new): per-account failure count across
  IPs; after ~20 in 15 min, growing gaps (1 s doubling, 5 min cap), one
  attempt per gap, 429 `ACCOUNT_SLOWDOWN`; cleared by success or reset.
- `backend/src/rateLimit.js`: `MemoryStore.increment()`; cleanup honours an
  entry's own expiry; `rateLimitStoreKind()`.
- `backend/src/routes/auth.js`: gate in `/login`; reset-password clears it.
- Tests: `backend/test/accountLoginThrottle.test.js` (10) — memory store and
  Upstash adapter (fake REST API), bursts, cap, fail-open, HTTP from 20 IPs.

### `34b61d9` feat(auth): new-password rule — Implemented + tested (A-07)
- `backend/src/passwordPolicy.js` (new) applied to register, register-trainer,
  register-independent, setup-org, `schemas.clientCreate`, change-password,
  reset-password. Login validation unchanged.
- `frontend/src/passwordPolicy.js` (new); copy and `minLength` in SignUp,
  TrainerSignUp, IndependentLogin, SetupOrg, ResetPassword, Settings,
  trainer Clients (add member).
- Tests: `backend/test/passwordPolicy.test.js` (8), `frontend/test/passwordPolicy.test.js` (2);
  fixtures in `accountRecovery.test.js` and `bodyWeight.test.js` updated to
  passwords that meet the rule (assertions unchanged).

### `9d9051e` fix(auth): revoke other sessions on password change/reset — Implemented + tested, **approved (A-05)**; migration **prepared, not executed**
- `database/schema.sql`, `backend/scripts/init-db.js`: `users.password_changed_at`
  (nullable, no backfill).
- `backend/src/auth.js`: `getUserSessionStateCached` reads `active` and the
  stamp in one cached query (fallback to `active` alone when the column is
  missing); `requireAuth` answers 401 `session_revoked` for tokens issued
  before the stamp; `reissueToken`, `tokenPredatesPasswordChange`,
  `isMissingColumnError`.
- `backend/src/routes/auth.js`: `storeNewPassword` used by change-password
  and reset-password; change-password returns a replacement token (cookie +
  body).
- `database/migrations/2026-12-05_users_password_changed_at.sql`: not applied.
- Tests: `backend/test/sessionRevocation.test.js` (6). The change and reset
  revocation tests fail on the previous code and pass now (verified).
- Deploy order: `db:check` requires the column once this merges, so the
  migration goes first.

### `d612db2` ci: build the admin console before merge — Implemented
- `.github/workflows/test.yml`: `npm ci --prefix admin` + `npm run build --prefix admin`
  in the build job. `admin/` was never built in CI.
- Verified locally: `vite build` in `admin/` succeeds. The workflow itself has
  not run (CI triggers on PRs / pushes to main; nothing is pushed).

### `4ff450f` fix(auth): login timing oracle; switch-gym platform role — Implemented + tested, **approved (A-03)**
- `backend/src/auth.js`: `verifyLoginPassword()` and `TIMING_DUMMY_HASH` — an
  unknown email spends one bcrypt comparison, like a wrong password.
- `backend/src/routes/auth.js`: `/login` uses it; `/switch-gym` refuses a
  `SUPER_ADMIN` membership row (`TOKEN_ROLES_FROM_MEMBERSHIP`).
- Tests: `backend/test/authEdges.test.js` (5). Existing `multiGymAccess`,
  `loginAttemptStore`, `bcryptCostUpgrade` suites unchanged and passing.

### `91e6bfa` perf(db): index the per-member lookups — Implemented + tested; production migration **prepared, not executed (A-01)**
- `database/schema.sql`: 7 indexes (`idx_subscriptions_client`, `idx_payments_client`,
  `idx_attendance_client`, `idx_messages_client_created`, `idx_messages_to_unread`,
  `idx_users_org_role`, `idx_trainers_org`).
- `database/migrations/2026-12-05_hot_path_indexes.sql`: the same, `CONCURRENTLY`.
- `backend/scripts/index-benchmark.mjs`: reproducible before/after measurement.
- Tests: `backend/test/hotPathIndexes.test.js` (2) — query plans use the
  indexes; migration and schema stay in sync.

### `735de75` fix(security): uploads dot-segment bypass; access routes unreachable — Implemented + tested; access part **approved (A-02)**
- `backend/src/routes/uploads.js` (new): strict key parsing before the
  ownership check; the handler moved out of `index.js` unchanged otherwise.
- `backend/src/index.js`: access routes mounted before `/api/admin`;
  `buildApp({ db })` accepts an injected database for tests.
- Tests: `backend/test/routeTable.test.js` (8) boots the real `buildApp()`.
  Two of them fail on the previous `index.js` and pass now (verified by
  running them against the old file).

### Validation after all commits
| Check | Result |
|---|---|
| Backend `node --test` | 2,275 tests: 2,260 pass, 15 skipped, 0 fail after the TD-16 test fix (run on 2026-12-06, a Sunday). 2,274 / 2,257 / 15 / 2 after `78cb68e` (the two Sunday-only failures). 2,265 / 2,250 / 15 / 0 after `03cb791` (2,244 / 2,229 after `9d9051e`; baseline 2,223 / 2,208 / 15 / 0) |
| Frontend `vitest run` | 293 / 293 pass after `34b61d9` (291 before) |
| Frontend `vite build` + `check:bundle` | builds; all budgets met (initial JS 93.0 / 95 kB) |
| Admin `vite build` | builds |
| Postgres-only suites (`TEST_DATABASE_URL`) | **not run** — no local Postgres; they run in CI's `postgres` job |
| Lint / type check | none exist in the repo (TD-07) |

See the final section of BARBELL_SYSTEM_AUDIT.md for the latest run.
