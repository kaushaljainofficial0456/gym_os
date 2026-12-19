# BARBELL — Priority Backlog

Ordered by priority, then by dependency. Effort: S ≤ 2 days · M ≤ 1 week · L > 1 week (one engineer).
**Nothing here is approved for implementation yet.** See DECISIONS.md.

## P0 — Critical

| ID | Description | Modules | Why this priority | Depends on | Acceptance criteria | Effort | Tests |
|---|---|---|---|---|---|---|---|
| BL-01 | Reconcile `main` with production: decide on Manager Portal, run its additive migration on Neon (with approval), deploy, add deployed git SHA to `/api/health` | Release | `main` ≠ prod (F-PRD-01); every later fix depends on a truthful baseline | D-03 | Prod `/api/manager/session` → 401; `/api/health.sha` == `origin/main` | S | Smoke script hits 10 key routes after deploy |
| BL-02 | Branch triage: merge, rebase or archive each of the 20+ branches; record outcome | All | Security and mobile work stranded (F-PRD-02) | D-02 | ≤5 open branches, each with a PR | M | Full suite on each rebased branch |
| BL-03 | Land tenant-isolation hardening so RLS applies to request-scoped queries (rebase `security/rls-tenant-isolation-hardening`) | DB, all routes | Single-layer tenant isolation (SEC-01); data leak = business-ending | BL-02 | Query without `org_id` under request context returns 0 foreign rows on Postgres; full suite green on Postgres | L | Postgres CI full run; cross-tenant fuzzer (BL-05) |
| BL-04 | Shared rate-limit store verified in production; store name on `/api/ready` | Auth | Brute-force protection per instance only (SEC-02) | D-06 | Burst test returns 429 across instances | S | Integration test with store stub; manual prod check |

## P1 — High

| ID | Description | Modules | Why | Depends on | Acceptance criteria | Effort | Tests |
|---|---|---|---|---|---|---|---|
| BL-05 | Generic cross-tenant test over every authenticated `:id` route | Security, tests | Catches the bug class SEC-01 leaves open | — | Test enumerates routes; org B gets 403/404 for org A ids | M | It *is* the test |
| BL-06 | Session revocation: `users.token_version`, bump on password change/reset and "sign out everywhere" | Auth | SEC-03 | — | Old cookie → 401 after reset | S | Unit + integration |
| BL-07 | One membership/payment service used by Business tab, Manager Portal and enrollment | Payments | F-ARC-02, past defects | BL-01, D-01 | All three routes call one service; same results for same inputs | M | Shared test matrix; refund/proration cases |
| BL-08 | One revenue figure net of refunds everywhere | Reports | F-PRD-08 / UX-02 | BL-07 | Refund scenario gives equal totals on both surfaces | S | Integration test |
| BL-09 | Single owner back office (per D-01); other surface links into it | Owner UX | UX-01 | D-01, BL-07 | Owner task test: one path, ≥90 % success | M–L | e2e owner journey |
| BL-10 | Playwright desktop suite in CI + Linux baselines; add Manager Portal, food-log, live-workout, purchase journeys | Tests | TST-01, TST-04 | — | CI job runs on PRs and blocks on failure | M | — |
| BL-11 | Production observability: uptime check, daily `server_error` digest, deployed SHA | Ops | F-ARC-05 | BL-01 | Alert fires on a forced 500 in staging | S | Manual drill |
| BL-12 | Android app on `main` + push notifications for 3 events (expiry, streak at risk, trainer message) | Mobile | F-PRD-04 | BL-02, D-05 | Push received on a real device; opt-out honoured | M–L | Device test checklist |

## P2 — Medium

| ID | Description | Why | Effort |
|---|---|---|---|
| BL-13 | Offline queue for the active workout session | F-PRD-05 / UX-03 | M |
| BL-14 | Hindi for Manager Portal and member Home | F-PRD-06 | M |
| BL-15 | GST-compliant tax invoice for member payments | Indian competitors advertise it; owners need it for accounts | M (needs D-08) |
| BL-16 | eSSL/ADMS: device IP allow-list + anomaly logging; real-device validation with one gym | SEC-04, hardware untested | S + field day |
| BL-17 | Measure API p50/p95 (cold/warm) and dashboard at 5k members; act only if over target | PERF-01/02 | S |
| BL-18 | Publish nutrition accuracy (MAE vs benchmark) in-app and in sales material | Differentiation claim must be provable | S |
| BL-19 | Churn model evaluation: back-test at-risk rules against actual non-renewals | AI must show measurable value | M |
| BL-20 | Close remaining known UX defects (duplicate Add Cardio, unlabelled +Add, two failure-as-empty states) | UX-04 | S |
| BL-21 | AI follow-ups: verify one live call + WhatsApp end-to-end in test mode with consent; measure renewals recovered | Differentiator not yet proven | M (needs D-09) |

## P3 — Low
BL-22 rename SK OS → BARBELL in docs/logs · BL-23 one `/api` prefix for owner routes (SEC-06) · BL-24 current ARCHITECTURE.md, move history docs · BL-25 2D fallback for 3D body model on low-end devices.

## Explicitly NOT to develop yet
- **Class/slot booking, marketplace/discovery** — different segment; decide D-04 first.
- **iOS app** — after Android is live and push is proven.
- **Apple Watch / Wear OS apps, plate calculator, more wearables** — low impact for the target user.
- **New AI chat assistants (incl. the uncommitted owner assistant) beyond review** — no measurable outcome defined yet; finish BL-19/BL-21 first.
- **More community/tournament features** — already ahead of the field; polish only.
- **Large refactors of god files** for their own sake — split only when a backlog item touches them.
