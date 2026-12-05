# BARBELL — changelog

Engineering changes made during the system audit. Newest first. Each entry
says what changed, why, how it was verified, and its state.

States: **Implemented + tested** (code and tests on the branch, suite green) ·
**Prepared, not executed** (file ready, nothing applied) · **Awaiting approval**
(see BARBELL_PENDING_APPROVALS.md).

## 2026-12-05 — branch `eng/barbell-system-audit` (from `f419477`, local only)

### `d612db2` ci: build the admin console before merge — Implemented
- `.github/workflows/test.yml`: `npm ci --prefix admin` + `npm run build --prefix admin`
  in the build job. `admin/` was never built in CI.
- Verified locally: `vite build` in `admin/` succeeds. The workflow itself has
  not run (CI triggers on PRs / pushes to main; nothing is pushed).

### `4ff450f` fix(auth): login timing oracle; switch-gym platform role — Implemented + tested, **awaiting approval (A-03)**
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

### `735de75` fix(security): uploads dot-segment bypass; access routes unreachable — Implemented + tested; access part **awaiting approval (A-02)**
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
| Backend `node --test` | 2,238 tests: 2,223 pass, 15 skipped, 0 fail (baseline 2,223 / 2,208 / 15 / 0) |
| Frontend `vitest run` | 291 / 291 pass (unchanged code) |
| Frontend `vite build` + `check:bundle` | builds; all budgets met |
| Admin `vite build` | builds |
| Postgres-only suites (`TEST_DATABASE_URL`) | **not run** — no local Postgres; they run in CI's `postgres` job |
| Lint / type check | none exist in the repo (TD-07) |

See the final section of BARBELL_SYSTEM_AUDIT.md for the latest run.
