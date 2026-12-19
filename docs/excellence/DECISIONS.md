# BARBELL — Decisions Log

Status: **Open** = waiting for founder · **Decided** = with date and who.

| ID | Decision needed | Options and trade-offs | Recommendation | Status |
|---|---|---|---|---|
| D-01 | Where do owners manage members, plans and payments? | (a) Manager Portal becomes the single back office; owner app keeps coaching/analytics — clean split, more migration work. (b) Fold portal features into the owner app — one login, but the owner app is already crowded. (c) Keep both — no work now, permanent confusion. | (a) | Open |
| D-02 | Branch triage: which stranded branches ship? (`security/rls-tenant-isolation-hardening`, `eng/production-overhaul`, `release/android-play-store` + `feat/play-store-compliance`, `feat/coupon-management` vs `feat/coupon-system-production`, `feat/clean-app-copy`, `feat/ai-communication-complete`, owner-assistant uncommitted work) | Merging all at once is high risk; leaving them costs more every week | Security first, then Android, then the rest one PR at a time; archive the duplicates | Open |
| D-03 | Ship the Manager Portal to production now? Requires running `npm run db:init` (additive) on Neon | Ship now → desk value sooner, adds a second back office until D-01 lands. Hold → simpler, but `main` stays ahead of prod | Ship, after BL-01's smoke test, *if* D-01 = (a) | Open |
| D-04 | Target segment for the next 12 months | Open-floor Indian gyms (current fit) vs studios/boxes (needs class booking) | Open-floor Indian gyms; no class booking yet | Open |
| D-05 | Mobile strategy | Capacitor Android now (exists on branch) vs native rewrite | Capacitor Android + FCM push; iOS later | Open |
| D-06 | Rate-limit store in production | Upstash Redis (paid, simple) vs Postgres-backed store (free, more load on Neon) | Upstash if already provisioned; confirm what prod uses today | Open |
| D-07 | Performance targets (see PERFORMANCE_AUDIT) | — | Adopt proposed targets | Open |
| D-08 | GST invoicing | Build in-house vs integrate an invoicing provider | Needs accountant input on format first | Open |
| D-09 | AI Communication go-live | Provider accounts, consent wording, call costs, DND compliance | Pilot in one gym with tracked renewals before broader launch | Open |
| D-10 | User research budget | 5 owners + 5 desk staff + 10 members task tests (VALIDATION_REPORT) | Do before BL-09 redesign | Open |
| D-11 | Repo hygiene: `.claude/worktrees` contains 17 worktrees inside the repo folder on OneDrive | OneDrive sync of `.git` internals can corrupt or lock files (a `Permission denied` on `.git/worktrees/base` was seen during `git fetch` today) | Move the repo off OneDrive or exclude it from sync | Open |

## Decided
| ID | Decision | Date | By |
|---|---|---|---|
| X-01 | Audit baseline is `origin/main` `fbbe8a7`; audit docs live on branch `docs/excellence-audit` | 2026-12-07 | Claude (process, reversible) |
