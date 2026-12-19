# BARBELL — Performance Audit

**Measured in this audit:** frontend production build sizes (local), and three single-shot production timings. **Not measured:** API p50/p95 under load, DB query plans, real-device web vitals, large-gym datasets. Earlier figures are quoted from `docs/QUALITY_AUDIT_REPORT.md` and marked as such.

## Measurements

| Metric | Value | Source |
|---|---|---|
| `GET https://www.barbell.co.in/` | 200 in 0.54 s | curl, 2026-12-07, one sample from India |
| `GET /api/ready` (DB round-trip) | 200 in **3.49 s** | curl, one sample — likely cold start + Neon wake; not a p95 |
| Largest JS chunks (gzip) | three.js 190 kB, charts (recharts) 107 kB, vendor-react 59 kB, Nutrition 49 kB, Workout 43 kB | `vite build` on `fbbe8a7` |
| First-paint JS | 84.6 kB gzip (claimed) with CI budget | `QUALITY_AUDIT_REPORT.md` §3; budget script `frontend/scripts/check-bundle.mjs` |
| Schema indexes | 200 indexes over 167 tables | `database/schema.sql` |
| DB pool | `max 5` per serverless instance, 8 s connect timeout | `db.js` |

## Findings

### PERF-01 · Cold start / DB wake · **Medium (unconfirmed)**
Evidence: 3.49 s `/api/ready`. Impact: the first check-in of the morning at the front desk may hang several seconds. Action: measure 50 requests across a day (p50/p95, cold vs warm) before changing anything; options are Neon pooled/always-on compute or a keep-warm ping.

### PERF-02 · Dashboard loads whole client table · **Medium**
Evidence: `routes/dashboard.js:36` and `:123` `SELECT * FROM clients WHERE org_id = ?` then bulk evaluation in memory (`evaluateClients`), and a dynamic `IN (…)` list of every client id (`dashboard.js:52-56`). Impact: fine at 300 members; at 3,000+ the IN list and in-memory evaluation grow linearly per dashboard view. Action: benchmark with `backend/scripts/scale-benchmark.js` at 5k members; paginate/aggregate in SQL only if p95 > 1 s.

### PERF-03 · 3D body model weight · **Low**
Evidence: three.js chunk 190 kB gzip (lazy-loaded, not first paint). Impact: slow on low-end Android over 4G when opening the anatomy view. Action: keep lazy; show a 2D fallback on low-memory devices.

### PERF-04 · No real-device metrics · **Medium**
No RUM/web-vitals collection. Action: report LCP/INP from the client to the existing `client-error`-style endpoint, sampled.

## Targets proposed (to be agreed, D-07)
API p95 < 500 ms warm, < 1.5 s cold; owner dashboard p95 < 1 s at 2,000 members; member Home LCP < 2.5 s on a mid-range Android over 4G; set-logging save < 300 ms perceived (optimistic UI).
