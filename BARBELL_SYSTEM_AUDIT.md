# BARBELL — system audit (2026-12-05)

Combined CTO / architecture / security / QA / performance / product review of
the whole repository at `f419477` (`feat/ai-communication-complete`, which
contains all of `main`). Work is on local branch **`eng/barbell-system-audit`**
in worktree `.claude/worktrees/system-audit`. Nothing is pushed, merged,
deployed or applied to any database.

Companion documents: BARBELL_ARCHITECTURE.md · BARBELL_SECURITY_AUDIT.md ·
BARBELL_PERFORMANCE_AUDIT.md · BARBELL_PRODUCT_ROADMAP.md ·
BARBELL_TECHNICAL_DEBT.md · BARBELL_CHANGELOG.md · BARBELL_PENDING_APPROVALS.md ·
BARBELL_DEPLOYMENT_CHECKLIST.md (production readiness review, 2026-12-06).

## 1. Executive summary

BARBELL is far more complete than a typical early SaaS: 166 tables, ~52k lines
of API code with 2,200+ backend tests, a 75-route member/trainer/owner app, a
founder console, real payments, wearables, door hardware, tournaments and an
AI Communication system with a prepaid ledger. Earlier hardening passes are
visible everywhere and most of what a security review normally finds is
already handled.

What this audit found that matters:

1. **Two bugs hidden by how tests are built** — every route test mounts one
   router by hand, so nothing tested the real route table. A private-photo
   path traversal (SEC-01) and managers/staff locked out of access control
   (FN-01) both lived in `index.js`. **Fixed and tested.**
2. **Per-member lookups were full table scans** whose cost grows with every
   gym added (43 ms per call at 50,000 members, measured). **Fixed in schema;
   production migration prepared.**
3. **The security launch gate is still NO-GO** for the same structural
   reasons as September: per-instance rate limits (config only), no session
   revocation, RLS outside transactions. On this branch: session revocation
   on password change/reset, a per-account sign-in slow-down and an
   8-character password rule are built and tested (approved); what remains
   is the owner's — a one-column migration, connecting Upstash — plus RLS
   as its own project.
4. **Compliance:** no DND/NCPR scrub before promotional calling.
5. **Product:** the biggest gaps against Glofox/Mindbody are class booking and
   lead management; against everyone in India, a Hindi/regional UI.

## 2. What exists (verified, not assumed)

| Vision area | State | Evidence |
|---|---|---|
| Gym, member, subscription management | Built | `routes/clients.js`, `admin.js`, `enterprise.js`; `subscriptions`, `payments`, `packages` |
| Payments (member → gym, gym → Barbell), coupons, payouts, refunds | Built (Razorpay; disabled until configured) | `services/payments/*`, `services/coupons/*`, `docs/COUPONS.md` |
| Workouts, programs, exercise database | Built | `exercise_library` + relations/aliases/muscles, `trainingProgram.js` |
| Nutrition and calorie estimation | Built, with Indian-food engine and benchmark gate | `services/food/*`, `docs/FOOD_ESTIMATION_*` |
| AI coaching | Built, deterministic-first, LLM optional and cost-gated | `services/intelligence/*`, `aiProvider.js` zero-cost gate |
| AI communication: voice messages, WhatsApp | Built (Plivo, Sarvam); **SMS and AI calls "coming soon"** | `services/followups/*`, `docs/FOLLOWUPS.md` |
| Community, leaderboards, challenges, friend communities | Built | `community*.js`, `friendCommunities/*` |
| Inter-gym tournaments | Built | `services/tournaments/*` |
| Analytics / dashboards (owner, trainer, member) | Built | `dashboard.js`, `routes/insights.js`, `progress/*` |
| Multi-tenancy | Built (app-level); RLS partial | §4 of the security audit |
| Device integrations | Built: WHOOP, Oura, Health Connect, Apple Health, Samsung Health; eSSL/ZKTeco door terminals | `services/health/providers/*`, `routes/adms.js` |
| Multi-gym identity, branches | Partly: memberships + switch work; MANAGER/STAFF tokens unusable | `gym_memberships`, A-08 |
| Class booking, leads/CRM, referrals, i18n | **Not built** | no tables / 0 i18n files |
| Android | On separate branches (`release/android-play-store`) | worktree list |

## 3. Findings index

Full detail, evidence and status in the linked documents.

| ID | Sev | Area | Finding | Status |
|---|---|---|---|---|
| SEC-01 | P1 | Security | Private photo path traversal via `..` | **Fixed** `735de75` |
| FN-01 | P1 | Authorisation | Managers/staff 403 on access control (mount order) | **Fixed** `735de75`, approval A-02 |
| PERF-01 | P1 | Database | 7 per-member lookups were full scans | **Fixed in schema** `91e6bfa`; prod migration A-01 |
| SEC-05 | P1 | Security | Rate limits per instance (no shared store configured) | Visibility built `03cb791`, hardened `78cb68e`; connect Upstash — owner (A-04) |
| SEC-16/17 | P2 | Security | Upstash from Vercel's dashboard not read; broken store disabled limits silently | **Fixed** `78cb68e` |
| SEC-18 | P3 | Privacy | IPs and emails in rate-limit keys (third-party store) | **Fixed** `78cb68e` |
| SEC-19 | P2 | Security | Manager Portal (on `main`) invite bypasses password rule and revocation stamp | Open — fix at merge |
| SEC-02 | P1 | Security | No session revocation on password change/reset | **Fixed** `9d9051e` (approved A-05); migration before deploy — owner |
| SEC-09 | P1 | Tenancy | RLS only inside `db.tx()` | Open — separate project A-09 |
| OPS-01 | P1 | Reliability | Scheduled jobs depend on an unconfirmed external cron | Blocked — A-10 |
| COMP-01 | P1 | Compliance | No DND/NCPR scrub for promotional calls | Open |
| OPS-03 | P1 (at 100+ gyms) | Scale | Direct Neon endpoint, 5 conns per warm instance | Open — config |
| TD-02 | P1 | Testing | Route tests never boot the real app | Started (`buildApp({ db })`) |
| SEC-03 | P2 | Security | Login timing reveals registered emails | **Fixed** `4ff450f` (approved A-03) |
| SEC-04 | P2 | Security | switch-gym could mint SUPER_ADMIN from a membership row | **Fixed** `4ff450f` (approved A-03) |
| SEC-06 | P2 | Security | No per-account throttle across IPs | **Fixed** `566a2ba` (A-06) |
| SEC-07 | P2 | Security | 6-character passwords, no common-password check | **Fixed** `34b61d9` (A-07) |
| SEC-08 | P2 | Product/auth | Switched MANAGER/STAFF tokens unusable | Kept failing closed; mapping to TRAINER would over-grant (A-08) |
| SEC-10 | P2 | Security | eSSL ADMS authenticated by serial only | Open |
| PERF-02 | P2 | Performance | `GET /alerts` recomputes on every read | Open |
| PERF-03 | P2 | Cost | `events` unbounded | Open |
| COST-01/02 | P2 | Cost | TTS per call; audio blobs in Postgres | Open |
| OPS-02 | P2 | CI | Admin console never built in CI | **Fixed** `d612db2` |
| OBS-01 | P2 | Observability | No error tracking or alerting | Open |
| TD-03 | P2 | Reliability | `process.exit` on unhandled rejection in serverless | Open |
| TD-04..09 | P2 | Maintainability | God components, two theming systems, no admin tests, no lint, e2e not in CI, schema in three places | Open |
| SEC-11..15, TD-10..15 | P3 | Various | See security audit / debt register | Open |

## 4. Frontend audit (summary)

Strong base from the September quality pass (`docs/QUALITY_AUDIT_REPORT.md`,
74/100): shared dialog/confirm primitives, WCAG 2.2 AA scans of 24 screens,
error states instead of false empty states, bundle budgets in CI. Measured
today: 291/291 Vitest tests pass; first-paint JS 92.9 kB of a 95 kB budget
(headroom is thin). Remaining: four 1,400–2,300-line components, 25 grids
without a base column template, no i18n, Playwright not in CI, AskSK dead
code. Mobile: tap targets and 320–1440 px overflow were tested in September.

## 5. Backend reliability (summary)

Good: idempotent payment activation and webhook replay, append-only ledger
with reconciliation for AI Communication, fail-open caches for non-security
lookups and fail-closed for security ones, bounded pool timeouts, schema gate
on deploy. Gaps: `process.exit` on unhandled rejection (TD-03), no external
error tracking (OBS-01), cron-driven work with no fan-out (PERF/OPS), logs are
`console.log` lines with a request id but no structured fields.

## 6. AI and integrations (summary)

Paid LLM use requires `ALLOW_PAID_AI=true` plus a key; food AI has daily caps
per provider. AI Communication meters per unit through a ledger with holds,
releases, late settlement and reconciliation (covered by the previous
session's suites). Unit economics and savings are in
BARBELL_PERFORMANCE_AUDIT.md §5. Consent/opt-out exist; DND scrub does not.

## 7. Testing architecture

- Backend: `node:test`, in-memory SQLite from the real schema; Postgres + RLS
  suites in CI. Strong on services and tenant denial; weak on the real route
  table (TD-02) — now started.
- Frontend: Vitest + jsdom for primitives; Playwright locally (not CI).
- Admin: none (TD-06).
- Not available here: Postgres-only suites (`TEST_DATABASE_URL`) — no local
  Postgres. They run in CI's `postgres` job, which has not run for this branch.

## 8. Status of this work

| State | Items |
|---|---|
| **Implemented + tested** | SEC-01, FN-01, PERF-01 (schema), SEC-02, SEC-03, SEC-04, SEC-06, SEC-07, SEC-05 visibility, SEC-16, SEC-17, SEC-18, OPS-02 |
| **Verified** (failing test before, passing after) | SEC-01, FN-01 (`routeTable.test.js` run against the old `index.js`); SEC-02 (`sessionRevocation.test.js` run against the old auth code); PERF-01 (plans + benchmark) |
| **Approved** (2026-12-05, "DO WHAT IS BEST") | A-02, A-03, A-05 kept; A-04 (visibility), A-06, A-07 built; A-08 investigated, not changed |
| **Prepared, not executed — owner's step** | `database/migrations/2026-12-05_hot_path_indexes.sql` (A-01); `database/migrations/2026-12-05_users_password_changed_at.sql` (A-05, before deploy); connecting Upstash (A-04) |
| **Decision needed** | A-09 (separate project) |
| **Blocked** | A-10 (cron account), A-11 (push/PR is a red action; needs an explicit go-ahead; branch is 6 commits behind `origin/main`) |

## 9. Validation (latest run, on `eng/barbell-system-audit`)

| Check | Command | Result |
|---|---|---|
| Backend tests | `cd backend && node --test` | 2,274 tests · 2,257 pass · 15 skipped · 2 fail (53 s), after `78cb68e`. The 2 are date-dependent AI Communication tests that fail on Sundays (TD-16; code unchanged since `f419477`). Previous run, 2026-12-05: 2,265 · 2,250 · 15 · 0 |
| Frontend tests | `cd frontend && npx vitest run` | 30 files · 293 / 293 pass |
| Frontend build | `cd frontend && npx vite build` | success (three.js chunk > 500 kB warning, pre-existing, lazy) |
| Bundle budget | `node frontend/scripts/check-bundle.mjs` | all budgets met (initial JS 93.0 / 95 kB; CSS 20.7 / 21 kB) |
| Admin build | `cd admin && npx vite build` | success |
| Lint / types | — | none configured (TD-07) |
| Postgres suites | — | not run (no local Postgres) |
| Baseline before any change | same commands at `f419477` | backend 2,223 · 2,208 pass · 15 skipped · 0 fail; frontend 291/291; both builds pass |
