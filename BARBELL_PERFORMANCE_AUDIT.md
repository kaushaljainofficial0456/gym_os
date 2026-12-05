# BARBELL — performance, scalability and operating cost

Rule for this document: **no scale claim without a measurement.** Every number
below says how it was measured; anything not measured is labelled *estimate*
or *unmeasured*.

## 1. What runs where

- API: one Express app as a single Vercel serverless function in `sin1`
  (`api/index.js`, `vercel.json`). Each warm instance holds its own `pg.Pool`
  (max 5, 8 s connect timeout — `backend/src/db.js:113-118`).
- Database: Neon Postgres via the `skos_app` runtime role.
- Uploads: S3-compatible (R2) streamed through the function (`routes/uploads.js`).
- Follow-up audio: stored in Postgres as base64 (`followup_audio.data_b64`).
- Frontend + admin: static Vite builds on Vercel.
- Background work: external cron hitting `/api/followups/cron/tick` and
  `/api/access/cron/tick` (no `crons` in `vercel.json`).

## 2. Measured: per-member lookups (fixed on this branch)

`node backend/scripts/index-benchmark.mjs <gyms> <members> 60` — throwaway
in-memory SQLite seeded from `schema.sql`, 300 random lookups per query, the
queries copied from the routes. "Before" includes the `idx_notif_user` index
production already has from `init-db.js`.

| Query (route) | 2,000 members, before → after | 50,000 members, before → after |
|---|---|---|
| member visit count (`clients.js:412`) | 1.57 ms → 4 µs | **43.1 ms → 5 µs** |
| member visits, 90 days (`clients.js:410`) | 1.57 ms → 18 µs | 43.1 ms → 20 µs |
| message thread (`messages.js:33`) | 593 µs → 34 µs | 17.3 ms → 39 µs |
| unread badge (`messages.js:100`) | 606 µs → 58 µs | 17.0 ms → 99 µs |
| member payments (`clients.js:408`) | 172 µs → 5 µs | 4.07 ms → 6 µs |
| member subscriptions (`clients.js:405`) | 119 µs → 6 µs | 2.92 ms → 7 µs |
| current membership (`admin.js:720`) | 119 µs → 5 µs | 2.89 ms → 6 µs |
| gym owner lookup (`console.js:169`) | 27 µs → 2 µs | 735 µs → 3 µs |
| trainer count (`console.js:171`) | 3 µs → 2 µs | 32 µs → 2 µs |
| bell list (`notifications.js:130`) | 34 µs → 34 µs | 37 µs → 31 µs (already indexed — index not added) |

What this shows: the "before" cost grows **linearly with members on the whole
platform** (25× more members → ~27× slower), because each was a full scan.
After, cost is flat. Opening one member profile runs four of these queries.

**Projection (estimate, linear extrapolation of the measured slope, SQLite
CPU only — Postgres adds I/O and its own planner):** at 1,000 gyms × 1,000
members (1M members, ~30M attendance rows) the old visit-count scan would be
~0.9 s per call; at 10,000 gyms it is not viable. With the indexes it stays
in microseconds. The Postgres plans are not measured here (no Postgres
available locally); the CI `postgres` job runs schema + RLS but not timings.

Status: indexes in `schema.sql` (tests pin the plans); production migration
prepared, **not applied** (A-01).

## 3. Measured: existing benchmark (unchanged code)

`node backend/scripts/scale-benchmark.js` (10 gyms × 250 clients, SQLite):

| Path | Result |
|---|---|
| Client-list bulk evaluation | 10 queries, 70 ms per gym |
| Same, per-client loop (the old N+1) | 2,500 queries, 292 ms |
| Client list total | ~13 queries for 250 clients |
| AI context build | 14 queries, 3 ms |

## 4. Scale assessment by tier

| Tier | Verdict | Basis |
|---|---|---|
| 10 gyms | Fine today | Measured above; the product's original design target (~2,500 clients) |
| 100 gyms | Fine **with** A-01 indexes and A-04 shared rate limits | Measured lookup growth; rate limits per instance become meaningless with many warm instances |
| 1,000 gyms | Needs: connection pooling via Neon's pooler endpoint, the cron tick fanned out per gym, `GET /alerts` no longer evaluating on read, `events` retention | Unmeasured end-to-end; each item is a known linear cost (below) |
| 10,000 gyms | Needs an architecture step: a queue/worker for follow-ups and access jobs instead of one cron request, partitioning or archiving of `attendance`, `events`, `access_events`, and read replicas for analytics | Unmeasured; Vercel function max duration bounds one tick |

### Linear costs found (unmeasured, by code reading)
- **`GET /api/alerts` re-evaluates the whole gym on every list**
  (`backend/src/routes/alerts.js:13`) — a write-heavy pass on a read. Move to
  the cron tick or cache per org for a few minutes. P2.
- **Connections:** 5 per warm instance (`db.js:115`). At ~50 concurrent warm
  instances that is 250 connections; Neon's direct endpoint limit is lower
  than its pooler's. Use the `-pooler` host in `DATABASE_URL` (PgBouncer,
  transaction mode — compatible with `SET LOCAL`/`set_config(..., true)` used by
  `db.tx`). Config only; verify before switching. P1 at 100+ gyms.
- **Follow-up tick:** one HTTP request processes all gyms within
  `FOLLOWUP_TICK_BUDGET_MS`; at 1,000+ gyms one tick cannot cover them. The
  engine already has per-gym budgets (`FOLLOWUP_TICK_GYM_MS`) — fan out by
  calling the tick per shard. P2 now, P1 at 1,000 gyms.
- **`events` grows without bound** (every `track()`), with an index on
  `(type, created_at)` only. Add retention (e.g. 180 days, archived to R2). P2.
- **`followup_audio` in Postgres as base64** (~33% larger than the WAV, and
  every playback is a DB read through the function). Move to R2. P2 (cost).
- **Bundle:** first-paint JS 92.9 kB gzip of a 95 kB budget; three.js chunk
  185.6 kB (lazy). Measured by `frontend/scripts/check-bundle.mjs`.

## 5. Operating cost

Current invoices are **not in the repository**, so "current cost" below is
stated as per-unit math from the code's own price book
(`backend/src/services/followups/wallet.js:45-95`, labelled there as estimates
from 2026 public price lists) or as "unknown — read from invoice".

| Area | Current | Proposal | Saving | Trade-off | Complexity |
|---|---|---|---|---|---|
| **Voice messages (TTS)** | Audio cached per exact text (`followups/audio.js:4`), but messages name the member, so almost every call synthesises fresh: a 30-s message is ~300 chars × ₹2/1k = **₹0.60/call** in TTS vs ₹0.19 telephony (30-s pulse at ₹0.38/min) | Split a script into cached static segments + a short per-member name segment; play in sequence | TTS per call → ~₹0.05–0.10 (static parts hit cache); **~80% of TTS** | Joins between segments can sound less natural; needs listening tests | Medium |
| **Follow-up audio storage** | base64 in Neon (unknown $; DB storage costs several × object storage) | Store in R2 (already used for photos), serve via the existing signed URL | Most of that table's DB storage | One more object store path to test | Low–medium |
| **AI calls (agent)** | ₹3–5/min + telephony (price book) | Default campaigns to prerecorded/voice messages; reserve AI calls for replies that need them (already the product's default) | — | — | — |
| **WhatsApp** | ₹0.87 Meta + ₹0.25 platform per marketing message | Use utility templates where content qualifies (cheaper Meta category); batch reminders into one message per member per day | Up to ~50% on qualifying messages (Meta utility vs marketing rates — confirm current card) | Template re-approval | Low |
| **Database** | Unknown (Neon plan) | Indexes (A-01) cut CPU per request; `events` retention; pooler endpoint | Compute-hours on a usage plan; storage | None material | Low |
| **Rate-limit store** | $0 (in-memory, but ineffective) | Upstash/Vercel KV | Cost increase, small (free tier at current scale) | One network hop | Config |
| **Monitoring** | $0 (console logs + `events.server_error`) | Add an error tracker free tier (e.g. Sentry) + uptime check on `/api/ready` | Cost increase, ~$0 at free tier | Third-party data processor — scrub PII | Low |
| **Food AI** | Free tiers (Groq/Gemini/OpenRouter) gated by `ALLOW_PAID_AI` and daily limits (`.env.example:117-143`) | Keep; the deterministic engine handles most foods first | — | Free-tier limits throttle at scale | — |

Cost per conversation, from the price book (estimates): a 1-minute synthesised
voice reminder ≈ ₹0.38 telephony + ₹1.20 TTS (600 chars at ₹2/1k, uncached)
+ 5% infra ≈ **₹1.66**, sold at ₹4.00/min in the 300-minute pack (₹1,199) —
TTS is ~75% of the cost, which is why segment caching is the biggest lever. A 3-minute AI conversation
≈ 3 × (₹0.38 + ₹3.00) ≈ **₹10.14** + infra, sold at ₹16.99/min in the 100-min
pack. Metering is per-unit with an append-only ledger and reconciliation
(`followups/wallet.js`, `followups/reconcile.js`) — accuracy was the previous
session's focus and is covered by `followupsReconciliation.test.js`.
