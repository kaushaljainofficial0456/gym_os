# BARBELL — Architecture Audit

Scope: `origin/main` `fbbe8a7`.

## Actual architecture

```
Browser (React 18 + Vite SPA, Tailwind)        admin/ (separate React app, SUPER_ADMIN console)
        │  httpOnly cookie
        ▼
Vercel: frontend/dist static  +  api/index.js (one serverless function) → buildApp() Express 5
        │                                          ├─ 39 route modules (~19.4k lines)
        │                                          └─ services/* (payments, followups, access, food, health, intelligence…)
        ▼
Neon PostgreSQL (prod)  ·  node:sqlite (local/dev/tests)   — one hand-written adapter (db.js), no ORM
External: Razorpay, Google Identity, WHOOP/Oura OAuth, email (mock default / Resend), voice/WhatsApp providers, optional LLMs
ml/  — offline Python/JS food & calorie models; shipped as JSON artefacts
```

- Schema: `database/schema.sql` (3,717 lines, 167 tables, 200 indexes), applied idempotently by `backend/scripts/init-db.js`; deploy gated by `npm run db:check` (`vercel.json` buildCommand).
- Region: `vercel.json` `regions: ["sin1"]` (Singapore) — sensible for India.

## Findings

### F-ARC-01 · Data layer · **Medium** — dual-database maintenance cost
- **Evidence:** `db.js` implements SQLite and Postgres adapters; tests run on SQLite (`npm test`), Postgres only in a CI job (`.github/workflows` "database integration (PostgreSQL + RLS)"); index.js warns about local schema drift.
- **Impact:** Postgres-only bugs reach prod (memory notes a PG `42P18` dedup bug on the device branch; `routes/dashboard` had a Postgres "pulse" fix branch). Every SQL feature must work in both dialects.
- **Recommendation:** Keep SQLite for unit speed, but make the Postgres job required on PRs and run the full suite there nightly.
- **Complexity:** S · **Validation:** CI shows full-suite Postgres run.

### F-ARC-02 · Business logic duplication · **High** — three writers for memberships and payments
- **Evidence:** `INSERT INTO subscriptions` / `INSERT INTO payments` appear in exactly `routes/admin.js`, `routes/enrollment.js`, `routes/manager.js`. Each carries its own invariants (e.g. admin.js cancels prior active subscription inside a tx; comment at `admin.js:233-255` describes a past bug where `lifecycle_status` was missing in one writer but not another).
- **Impact:** Pricing, proration, lifecycle and receipt rules drift; the comment history shows this has already caused real defects.
- **Recommendation:** One `services/memberships` module (`sellMembership`, `recordPayment`, `refund`) called by all three routes; routes keep only auth + validation.
- **Complexity:** M · **Validation:** a single test matrix exercises all three entry points against the same service.

### F-ARC-03 · Code size · **Medium** — god files
- **Evidence:** `routes/me.js` 2,535 lines; `routes/manager.js` 1,706; `routes/access.js` 1,368; `frontend/src/components/FoodLogSheet.jsx` 2,304; `pages/client/Progress.jsx` 1,752; `pages/client/Workout.jsx` 1,738.
- **Impact:** Slow review, merge conflicts across the many parallel branches (F-PRD-02), hard to test page components (frontend tests cover primitives, not pages — `QUALITY_AUDIT_REPORT.md` §7).
- **Recommendation:** Split only when a backlog task touches the file; do not do a refactor sprint.

### F-ARC-04 · Owner vs trainer surface · **Medium**
- **Evidence:** Owner app lives under `/app/trainer/*` with `isOwner ? A : B` switches (`App.jsx:393-398`) and `OwnerOnly` guards; the Manager Portal is a third layout.
- **Impact:** Three layouts and two navigation models for back-office users. See F-PRD-03.

### F-ARC-05 · Observability · **Medium**
- **Evidence:** Logs via `console.log` access lines; 500s persisted to `events` (`index.js` error handler `track(...)`); `/api/ready` exists. No APM, no alerting, no deployed-SHA endpoint, no uptime monitor in repo.
- **Impact:** Production regressions are found by users (e.g. the public-page redirect bug in `QUALITY_AUDIT_REPORT.md`).
- **Recommendation:** Add SHA + store info to `/api/health`; external uptime check; daily query of `server_error` events.

### F-ARC-06 · Serverless fit · **Low/Medium**
- **Evidence:** `unhandledRejection`/`uncaughtException` → `process.exit(1)` (`index.js`); per-instance caches (`orgBillingCache`, `userActiveCache`, rate-limit store); PG pool `max 5` per instance; `/api/ready` measured 3.49 s on prod (single sample, likely cold start + Neon wake).
- **Impact:** Cold starts on first request of the morning at the front desk; cache staleness bounded by TTLs (30 s–5 min).
- **Recommendation:** Measure p50/p95 before acting (PERFORMANCE_AUDIT). Consider Neon pooled endpoint + keep-warm cron if p95 is bad.

### F-ARC-07 · Documentation drift · **Low**
- **Evidence:** README describes "SK OS"; root docs (`IMPLEMENTATION.md` 74 kB, `PROGRESS.md` about an OAuth incident from 2026-09) are historical logs rather than current docs.
- **Recommendation:** One current `docs/ARCHITECTURE.md`; move history to `docs/history/`.
