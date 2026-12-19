# Automated test results — 2026-11-16

Branch `feat/universal-device-integration` on `main` ff8a7c8, uncommitted work. **All results are automated and
simulated. No physical device was involved.**

| Suite | Result |
|---|---|
| Backend full regression (`node --test`, SQLite) | **2,205 tests: 2,192 pass, 0 fail, 13 skipped** (the 13 need Postgres) |
| Postgres-only suites (`communityPg`, `couponsBarbellPlan`, `financialRls`, `followups`, `followupsHardening`, `followupsPg`, `groupByParamsPg`) against local Postgres 17, UTF-8 | **109 / 109 pass** |
| Frontend (`vitest run`) | **286 / 286 pass** (27 files) |
| Frontend production build (`vite build`) | succeeds |
| Migration rehearsal on Postgres (`DATABASE_MIGRATION_PLAN.md`) | all checks pass |
| Postgres smoke of the new SQL through `db.js` | pass (after the 42P18 fix) |

## New suites

| File | Tests | Covers |
|---|---|---|
| `test/deviceConnector.test.js` | 16 | Digest auth (RFC 2617 vector); connector read-only enforcement; single-attempt lockout protection; probe, capabilities, pagination; canonical mapping drops names / cards / pictures; unclassified events never count; confirmed codes → entry / exit / denied / auth method; restart without double-sending; intake signature, stale-timestamp replay, other gym's secret, unknown / non-connector ids; gym from connection not payload; unregistered terminal kept then replayed; device registered to another connection refused; duplicates, delayed, out-of-order, clock drift, oversize, 6-way concurrency; late mapping replays a visit as in + out; rollout gate; tenant isolation; heartbeat + rotation; **contract test over every registered adapter and the compatibility registry** |
| `test/esslAudit.test.js` | 12 | Gates default off when deployed; door-attendance opt-in; credential key guard with legacy decrypt; log redaction; SOAP message scrubbing; owner-only membership writes; fair re-evaluation rotation; commands cancelled on unmapping and at send time; owner-only overrides; cross-gym mapping refused; audit throttling; **no untyped `? IS NULL` SQL** |
| `test/esslIntegration.test.js` | 19 | eSSL eBioServerNew end to end (from the earlier session) |
| `test/esslUnits.test.js` | 19 | eSSL formats, SOAP, web hook crypto, capability flags |

## Bugs the tests and walkthroughs found this session (all fixed)

1. **Pre-existing, production-relevant:** `? IS NULL` with an untyped parameter fails on Postgres (42P18) for
   every access event with an event id. Found by the Postgres smoke run; invisible to SQLite tests.
2. A punch delivered days late left a visit open, so the member's next arrival was read as a departure.
3. Punches stored before a member was mapped replayed as two arrivals instead of an arrival and a departure.
4. Event ids from the connector mangled the time offset.
