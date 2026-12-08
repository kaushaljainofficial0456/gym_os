# BARBELL — Product Scorecard

Scores are out of 10 against the best relevant competitor, **not** against "does the screen exist". Confidence: **H** = verified by executed tests or live probe · **M** = code reading · **L** = inference without user or device evidence.
No module scores above 7: none has passed Gate 4 (real users) or Gate 8 (production readiness incl. monitoring/rollback).

| Module | Score | Confidence | Evidence | Target | Remaining weaknesses | Open issues | Last validated | Status |
|---|---:|:-:|---|---:|---|---|---|---|
| Security & tenant isolation | 5 | M | Strong app-level controls; RLS inert for plain queries; rate limits per-instance; no revocation | 9 | SEC-01..04 | BL-03..06 | 2026-12-07 (code) | Gate 3 **fail** |
| Release & operations | 3 | H | `main` ≠ prod (404 probe); 20+ stranded branches; no monitoring | 8 | F-PRD-01/02, F-ARC-05 | BL-01, 02, 11 | 2026-12-07 (live probe) | Gate 8 **fail** |
| Gym management (owner/desk) | 6 | M | Broad features; Manager Portal well-built but not live; duplicate surfaces | 9 | UX-01, F-ARC-02, no GST | BL-07..09, 15 | 2026-12-07 | Gate 4 untested |
| Payments & billing | 7 | M/H | HMAC/idempotency/receipts/refunds, tests pass; three writers | 9 | F-ARC-02, F-PRD-08, no recurring | BL-07, 08 | 2026-12-07 | Gate 1 pass (tests) |
| Attendance & access | 5 | L | Software complete; zero hardware validation; serial-only trust | 8 | SEC-04 | BL-16 | never on hardware | Gate 2 unknown |
| Member engagement & retention | 5 | L | Rules + follow-ups exist; follow-ups not live; no push | 9 | No push, no measured churn impact | BL-12, 19, 21 | — | Gate 1 partial |
| Workout tracking | 6 | M | PRs, overload, volume, builders; no offline | 8 | F-PRD-05; speed unmeasured | BL-13 | 2026-12-07 | Gate 2 fail (offline) |
| Nutrition | 6 | M | Curated Indian DB, NL parse, barcode, label scan, benchmark gate | 8 | No photo scan; accuracy unpublished | BL-18 | 2026-12-07 | Gate 5 unknown |
| Coaching (trainer) | 5 | M | Builders, alerts, reports; no habit check-ins/push | 8 | Messaging without push | BL-12 | — | Gate 4 untested |
| Community / streaks / tournaments | 7 | M | Deep, unusual feature set | 8 | Moderation unverified | — | — | Polish only |
| Analytics / BI | 5 | M | Dashboards exist; revenue inconsistency; no cohort/LTV | 8 | F-PRD-08, PERF-02 | BL-08, 17 | — | Gate 1 partial |
| AI & automation | 4 | M | Honest rule engine; LLM optional; no measured outcome | 8 | BL-19, BL-21 | — | — | No value proven yet |
| Mobile experience | 3 | H | Responsive web passes width/a11y checks; no native on `main`, no push, no offline | 8 | F-PRD-04 | BL-12 | — | Gate 8 fail |
| Accessibility | 7 | M | 48/48 axe scans (earlier audit) | 8 | No screen-reader pass; new portal not scanned | BL-10 | 2026-09 (earlier audit) | — |
| Testing infrastructure | 6 | H | 2,153 + 289 passing; browser suite not in CI; no cross-tenant fuzzer | 9 | TST-01..04 | BL-05, 10 | 2026-12-07 | Gate 6 partial |
| Performance | 6 | L | Bundle budget; one 3.5 s cold DB sample; no load data | 8 | PERF-01..04 | BL-17 | 2026-12-07 (single sample) | Gate 5 unknown |
| Documentation | 6 | M | Many detailed docs and comments; historical drift | 8 | F-ARC-07 | BL-24 | — | — |

**Overall:** a feature-rich, carefully coded product held back by release discipline, a single layer of tenant isolation, missing mobile reach, and zero real-user validation. Not industry-leading today; not close to it until Gates 3, 4 and 8 pass and real gyms show retention/renewal gains.
