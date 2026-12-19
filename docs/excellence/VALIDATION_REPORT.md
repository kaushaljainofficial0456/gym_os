# BARBELL — Validation Report

Only results that were actually executed are marked as run. Everything else is **Pending**.

## Executed (2026-12-07, `origin/main` `fbbe8a7`)

| Type | What | Result |
|---|---|---|
| Unit + integration (backend, SQLite) | `node --test` | 2,167 tests · 2,153 pass · 0 fail · 14 skipped (Postgres-only) |
| Unit + component (frontend) | `vitest run` | 289/289 pass |
| Build | `vite build` | Pass (chunk-size warning for three.js) |
| Live production probe (read-only) | `curl` `www.barbell.co.in` | `/` 200 (0.54 s); `/api/ready` 200 (3.49 s, db=postgres); `/api/manager/session` **404** (not deployed); other sampled APIs 401 |

## Pending — automated
- Playwright e2e, a11y, visual suites on this commit
- Postgres full suite and RLS tests
- Cross-tenant fuzzer (BL-05, not yet written)
- Load test (`backend/scripts/loadtest.mjs`) and 5k-member dashboard benchmark
- Food benchmark gate (`npm run bench:gate`)

## Pending — security
Cross-tenant data isolation across all routes; MANAGER→owner privilege escalation; session replay after password reset; rate-limit behaviour across serverless instances; payment amount tampering on all three membership writers; ADMS spoofed punch.

## Pending — reliability
Network loss mid-workout; duplicate desk payment (double-click covered manually per MANAGER_PORTAL.md); concurrent renewals; Razorpay failure/timeout; expired-membership flows; empty gym; 5k-member gym.

## Pending — real-world validation (none has happened; no feedback is claimed)

| Group | Tasks | Measures |
|---|---|---|
| 5 gym owners | set up gym and plans; register a member with partial payment; find this month's revenue; turn on a follow-up | completion rate, time, errors, "which screen would you use" |
| 5 front-desk staff | check in 10 members incl. one expired; renew one; collect dues | time per check-in, errors, language preference |
| 3 trainers | assign a program; review a client's week; message a client | completion, time |
| 10 members (5 new, 5 regular) | join via QR; log today's workout; log lunch (Indian meal); find streak; renew | time to log a set and a meal, accuracy of logged calories vs weighed meal, 4-week retention |

Product metrics to instrument before a pilot: weekly active members/gym, workouts logged per active member, meals logged, renewal rate, renewals attributed to follow-ups, support requests per gym.
