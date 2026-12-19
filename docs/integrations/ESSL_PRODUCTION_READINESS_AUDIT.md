# eSSL integration — production readiness audit

Audit of 2026-11-14 to 2026-11-16. Scope: everything under `services/access/essl/`, the access routes, ingestion,
jobs, command queue, schema / RLS, owner UI, and the interaction with `main` (now including AI Communication).
Branch brought up to `main` ff8a7c8 without conflicts beyond one resolved hunk in `index.js`.

## Findings and fixes

| Sev | Finding | Fix | Test |
|---|---|---|---|
| **Critical** | `config.isProd` does not exist: the eBioServer gate defaulted ON in production and preview, the https-only rule for eBioServer credentials was never enforced | `isDeployed()` from the real tier; preview counts as deployed; gates default off | `esslAudit` C1 |
| **Critical (pre-existing)** | Access-event dedup SQL `? IS NULL` fails on Postgres (42P18) — every punch with an event id, incl. live eSSL terminals | `CAST(? AS TEXT) IS NULL` in 6 places; guard test | `esslAudit`, Postgres smoke |
| High | eBioServer web hook token written to request logs | `redactUrl` masks it; stored error paths redacted | `esslAudit` H1 |
| High | A manager could extend memberships via roster upload or mapping | Owner-only when eSSL owns dates; manager mappings only propose | `esslAudit` H2 |
| High | Access re-evaluation starved members beyond the first 200 | `last_evaluated_at` rotation, failures capped | `esslAudit` H3 |
| High | Queued blocks survived mapping removal (could block the wrong person) | Cancelled on unmapping and at send time | `esslAudit` H4 |
| High (pre-existing) | Credential-key guard in `secrets.js` never fired | Writes refused when deployed without key; legacy reads kept | `esslAudit` H5 |
| Medium | Manager overrides physically blocked at eBioServer doors | Owner-only on blocking connections | `esslAudit` M1 |
| Medium | Old open visits after history imports | Stale sweep after poll chunks; direction rule uses the presence threshold | `deviceConnector` |
| Medium (pre-existing) | Mappings could name another gym's connection | Validated | `esslAudit` M3 |
| Medium | Supersede race could delay an identical command | Supersede only differing commands | code |
| Medium | Door attendance changed live gyms' dashboards on deploy | Opt-in for existing providers | `esslAudit` M5 |
| Medium | Directory row stayed "mapped" after unmapping | Reset + display normalisation | code |
| Medium | Wrong-token requests could flood the audit log | At most one row a minute | `esslAudit` M7 |
| Medium | Late-mapped punches replayed as two arrivals | Canonical events re-decided in time order | `deviceConnector` |
| Low | eBioServer messages could echo the login | Scrubbed | `esslAudit` L1 |
| Low | Double-click on ignore / retry / cancel | Busy states | build |

## Results

Backend 2,205 tests (2,192 pass, 0 fail, 13 skipped — the Postgres-only ones, which pass 109/109 on Postgres);
frontend 286/286; migration rehearsed on Postgres (`DATABASE_MIGRATION_PLAN.md`).

Not done: dedicated load test (concurrency covered functionally: 6 concurrent duplicate batches, 25-way
concurrency in the follow-up suites); physical hardware.

## Status

**A. READY FOR HARDWARE PILOT** — behind its rollout gates, after the production `db:init` and with one authorized
test site. Not ready for general production use: no model is hardware-verified, eSSL licensing terms are
unconfirmed, and the Hikvision event codes must be confirmed on a device.
