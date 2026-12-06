# BARBELL — technical debt register

Debt that slows change or hides bugs. Severity as elsewhere (P0–P3). "Cost of
carrying" is what it does to the team today; "paydown" is the smallest useful
step. Items fixed on this branch are kept at the bottom for the record.

| ID | Sev | Debt | Evidence | Cost of carrying | Paydown |
|---|---|---|---|---|---|
| TD-01 | P1 | **RLS only inside `db.tx()`**; the "unset means all rows" policy branch is load-bearing for console/community/reconciliation | `backend/src/db.js:159-215`, `database/rls.sql:1-52`, `docs/RLS-BOUNDARY.md` | Every new route must remember its own `WHERE org_id`; one miss is a cross-tenant leak with no database backstop | Separate project (A-09) |
| TD-02 | P1 | **Route tests rebuild routers by hand** instead of booting the app; mount-order bugs were invisible | 197 test files; only `routeTable.test.js` (new) uses `buildApp({ db })` | Two real bugs shipped (SEC-01, FN-01) | Use `buildApp({ db })` in new route tests; migrate the tenant-isolation suites first |
| TD-03 | P2 | **`process.exit(1)` on any unhandled rejection** inside a serverless function | `backend/src/index.js:459-467` | One forgotten `.catch()` on a fire-and-forget promise kills a warm instance and every request in flight on it | Log + count instead of exit on Vercel (`process.env.VERCEL`), keep exit for long-running hosts; add lint (TD-07) |
| TD-04 | P2 | **God components**: `FoodLogSheet.jsx` 2,304 lines, `Progress.jsx` 1,752, `Workout.jsx` 1,738, `Profile.jsx` 1,439; routes `me.js` 2,535, `access.js` 1,368, `followups.js` 1,131; `followups/engine.js` 1,680 | `wc -l` | Merge conflicts, slow review, untestable pieces | Extract data hooks / sub-routers when next touched |
| TD-05 | P2 | **Two theming systems** (CSS tokens and inline `t.*` objects) | `docs/QUALITY_AUDIT_REPORT.md` §2 | Light/dark drift | Migrate Nutrition/onboarding to tokens |
| TD-06 | P2 | **Admin console has no tests and no lint**; it moves money (refunds, coupons) and runs AI Communication | `admin/package.json` (no `test` script) | Founder-tool regressions reach production unseen | Vitest + Testing Library for the coupon and refund forms first |
| TD-07 | P2 | **No linter or type checker in any workspace** | no ESLint/Prettier/TS config in repo | Unused imports, floating promises, shadowing go unnoticed (two unused imports removed from `index.js` in `735de75`) | ESLint flat config, warn-only first, then CI-gated |
| TD-08 | P2 | **Playwright suite and visual baselines not in CI**; baselines are Windows-only and month-sensitive | `docs/QUALITY_AUDIT_REPORT.md` §7 | Browser regressions merge green | Linux baselines; nightly job |
| TD-09 | P2 | **Schema changes live in three places**: `schema.sql`, guarded migrations in `init-db.js` (e.g. `idx_notif_user` at `:806/895`), and hand-run files (`../ai-communication-migration.sql`, `database/migrations/`) | `backend/scripts/init-db.js`, `database/` | "Is this index in production?" has no single answer (the benchmark had to special-case one) | Adopt numbered migrations with a `schema_migrations` table; `db:check` reads it |
| TD-10 | P3 | **`JWT_SECRET` reused** as HMAC key for QR codes, invites and follow-up URLs | BARBELL_SECURITY_AUDIT.md SEC-11 | Rotation breaks unrelated features | Derive per-purpose keys from a separate `SIGNING_SECRET` |
| TD-11 | P3 | **`translateSql` naive `?` replacement** | `backend/src/db.js:84-88` | Latent break on JSON operators/literals | Skip `?` inside quotes; test |
| TD-13 | P3 | **Legacy cookie clearing** for `path=/api` (pre-2026-09-11 cookies, 7-day life) | `backend/src/auth.js` `LEGACY_COOKIE_PATH` | One extra header per logout | Remove (all such cookies expired by 2026-09-18) |
| TD-14 | P3 | **Dev SQLite `tx()` shares one handle**, so concurrent dev requests can join another's transaction | `backend/src/db.js:50-76` | Confusing local-only bugs | Serialise transactions with a mutex in the SQLite adapter |
| TD-15 | P3 | **Deprecated dev advisories accepted** (vite dev server, autocannon/uuid) | `docs/DEPENDENCY-AUDIT.md` | None in production | Vite upgrade in a dedicated pass |
| TD-18 | P3 | **A wall-clock latency assertion in a unit test**: `foodBenchmarkGate.test.js` fails "V2 p95 latency > 4x V1" when the whole suite runs in parallel on a busy machine, and passes alone (7/7, 2026-12-06) | `backend/test/foodBenchmarkGate.test.js:86` | A red run that is not a regression teaches people to ignore red runs | Compare latency only when `BENCH=1`, or measure V1 and V2 interleaved in the same loop |
| TD-19 | P3 | **`cross-env` is a production dependency** of the frontend (it only runs npm scripts), which brought cross-spawn's advisories into the production audit | `frontend/package.json` | Noise in `npm audit --omit=dev` | Move to devDependencies once the Vercel install is confirmed to include dev packages |
| TD-17 | P2 | **A PostgreSQL test that runs nowhere**: the coupons `db:init` upgrade test is not in CI's `postgres` job | `backend/test/couponsBarbellPlan.test.js:892`, `.github/workflows/test.yml` | A Postgres-only regression in coupon upgrades merges green | Add a sequential step for it |

## Paid down on this branch
| ID | What | Commit |
|---|---|---|
| — | Upload serving extracted from `index.js` into a testable router | `735de75` |
| — | `buildApp({ db })` so tests can boot the real route table (start of TD-02) | `735de75` |
| — | Unused `requireAuth` import and `__dirname` removed from `index.js` | `735de75` |
| — | Admin console built in CI (part of TD-06) | `d612db2` |
| — | Index benchmark script, reproducible (`backend/scripts/index-benchmark.mjs`) | `91e6bfa` |
| — | Rate-limit store: both Vercel/Upstash variable pairs, command errors surfaced, live probe, hashed keys | `78cb68e` |
| TD-12 | `adminRoutes(db)` built once and mounted at both paths (SEC-13) | `f3e7e10` |
| TD-16 | Two AI Communication tests failed every Sunday ("next Monday" is then "tomorrow"); they now expect what the date-label rule says, and both wordings are pinned on fixed dates | this commit |
