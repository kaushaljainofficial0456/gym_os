# BARBELL — Testing Audit

## Executed in this audit (2026-12-07, `origin/main` `fbbe8a7`, Windows, Node ≥22, SQLite)

| Suite | Command | Result | Type |
|---|---|---|---|
| Backend | `cd backend && node --test` | **2,167 tests: 2,153 pass, 0 fail, 14 skipped**, 74.7 s | Unit + integration (in-process HTTP against SQLite) |
| Frontend | `cd frontend && npx vitest run` | **28 files, 289/289 pass**, 13 s | Unit + component (jsdom) |
| Build | `cd frontend && npx vite build` | **Success**, 12.6 s; warning: `three.module` chunk 734 kB (190 kB gzip) | Build |

The 14 skips are Postgres-only tests that self-skip without `TEST_DATABASE_URL` (RLS, community, financial, manager RLS). **They were not run here.**

**Not executed in this audit:** Playwright e2e/a11y/visual (`frontend/e2e/*`, needs a seeded backend + browsers), Postgres CI job, load tests (`backend/scripts/loadtest.mjs`), food benchmark gate (`npm run bench:gate`).

## Coverage map

| Area | Automated evidence | Gap |
|---|---|---|
| Auth, sessions, roles | many backend tests incl. security files (`QUALITY_AUDIT_REPORT.md`: 16 security test files) | No test for session revocation (feature doesn't exist, SEC-03) |
| Tenant isolation | Per-route "refuses another gym's id" tests (e.g. `managerPortal.test.js`, 28 tests) | Isolation is tested route-by-route; **no generic cross-tenant fuzzer** over all `:id` routes |
| RLS | `financialRls.test.js`, `communityPg.test.js` | Postgres only; they *pin* the permissive behaviour (SEC-01) |
| Payments | Razorpay signature, idempotency, coupons, payment smoke scripts | No contract test against Razorpay sandbox in CI |
| Member journeys (browser) | e2e: auth, onboarding, dialogs, error states, progress, workoutBuilder, responsive, a11y, perf, visual | No e2e for food search+log, live workout logging, membership purchase, Manager Portal check-in (manual browser run only per `MANAGER_PORTAL.md` §4) |
| Frontend pages | Primitives and some flows | Page components largely untested in jsdom (`QUALITY_AUDIT_REPORT.md` §7) |
| CI | `.github/workflows`: unit (SQLite), Postgres+RLS subset, frontend tests + build + bundle budget | Triggers on `main` and PRs only; **browser suite is not in CI**; visual baselines are Windows-only |
| Hardware (eSSL/Hikvision) | Parser unit tests | **No real device tested** (memory/branch notes) |
| AI Communication | Suite + Postgres concurrency in CI | No live call verified (`AI_COMMUNICATION_PRODUCTION_READINESS.md`) |
| Real users | none | All usability validation pending |

## Findings

- **TST-01 · High** — Browser journeys not in CI. Add the existing Playwright `desktop` project to CI against a seeded SQLite backend; Linux baselines for visual.
- **TST-02 · High** — No generic cross-tenant test. Build a table-driven test that creates two orgs and calls every authenticated `:id` route as org B with org A's ids, expecting 403/404.
- **TST-03 · Medium** — Postgres suite partial. Run the whole backend suite on Postgres nightly.
- **TST-04 · Medium** — Missing journeys: food log, live workout, membership purchase, Manager Portal check-in/renewal.
- **TST-05 · Low** — Test count is high but measures volume, not risk coverage; no coverage report exists. Add `c8` coverage once, to find untested route files, not as a gate.
