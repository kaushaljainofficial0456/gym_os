# BARBELL — Product Audit (Phase 1)

**Audited:** `origin/main` at `fbbe8a7` (2026-12-06, "Manager Portal: declutter pages…"), in worktree branch `docs/excellence-audit`.
**Date:** 2026-12-07. **Auditor:** Claude (AI). **Code changes made:** none (docs only).

## How this audit was done (and its limits)

| Method | What was covered |
|---|---|
| Source reading | `backend/src` (index, auth, db, permissions, rate limit), route files sampled for tenant checks (admin, alerts, clients, adms, dashboard, enterprise, manager), `database/rls.sql`, `frontend/src/App.jsx`, provider/AI services |
| Static measurement | Route/query/org-filter counts per file, file sizes, index counts, feature-keyword probes |
| Executed tests | Backend `node --test` and frontend `vitest` + `vite build` on this commit (see TESTING_AUDIT) |
| Live production probe | Read-only `curl` against `https://www.barbell.co.in` (`/`, `/api/ready`, five unauthenticated API paths) |
| Prior internal audits | `docs/QUALITY_AUDIT_REPORT.md`, `docs/RLS-BOUNDARY.md`, `docs/MANAGER_PORTAL.md`, `docs/AI_COMMUNICATION_PRODUCTION_READINESS.md` (treated as claims, cross-checked where possible) |
| Git state | 20+ local branches, 17 worktrees, divergence from `origin/main` |

**Not done:** a click-through of every screen in a browser, real-device testing, load testing, Postgres-backed test runs (no `TEST_DATABASE_URL` locally), and any user research. ~19,400 lines of route code were **sampled, not line-by-line reviewed.** Findings marked *(sampled)* may have siblings elsewhere.

## Product map — what BARBELL actually is on `main`

| # | Module | Main code | Status on `main` |
|---|---|---|---|
| 1 | Gym admin / owner workspace | `frontend/src/pages/trainer/*` (owner shares the trainer layout), `routes/admin.js` (mounted twice: `/api/business` and `/api/admin`), `routes/dashboard.js` | Working, broad |
| 2 | Manager Portal (front desk) | `frontend/src/pages/manager/*`, `routes/manager.js` (1,706 lines), `services/manager/*` | Merged to `main` 2026-12-06; **not live in production** (F-PRD-01) |
| 3 | Memberships & payments | `routes/admin.js`, `routes/manager.js`, `routes/enrollment.js`, `services/payments/*` (Razorpay, receipts, refunds, reconciliation, payouts) | Working; logic split across 3 writers (F-ARC-02) |
| 4 | Barbell SaaS billing (gym pays Barbell) | `routes/enterprise.js`, `routes/plan.js`, coupons | Working; Razorpay HMAC-verified |
| 5 | Attendance & access control | `routes/attendance.js` (trainer shifts), `routes/access.js`, `routes/adms.js` (eSSL/ZKTeco push), `services/access/*` | Software complete; **no hardware validation** |
| 6 | Workout tracking | `pages/client/Workout.jsx` (1,738 lines), `routes/workouts.js`, PRs, progressive overload, volume | Working; no offline mode |
| 7 | Nutrition | `components/FoodLogSheet.jsx` (2,304 lines), `routes/nutrition.js`, `services/food/*`, `ml/` (21,353-record unified food DB, benchmark gate) | Working; strong India food coverage; no photo meal scan |
| 8 | Wearables | `services/health/providers/*` | WHOOP + Oura real OAuth; Apple Health / Health Connect / Samsung are honest "needs native app" stubs |
| 9 | Community, streaks, leaderboards, tournaments | `routes/community.js`, `communities.js`, `tournaments.js`, `pages/tournaments/*` | Working, unusually deep (gym wars, live scorer, QR enrolment) |
| 10 | Coaching (trainer) | `pages/trainer/WorkoutBuilder.jsx`, `NutritionBuilder.jsx`, `ClientProfile.jsx`, alerts, weekly reports | Working; no in-app habit coaching, no chat push |
| 11 | "AI" | `services/aiCoach.js` (rule-based), `services/intelligence/*` (NL food/workout parse, optional LLM, paid providers off by default) | Mostly deterministic rules; honest provenance labels |
| 12 | AI Communication (voice/WhatsApp follow-ups) | `routes/followups.js`, `services/followups/*` | Code on `main`; live calling not verified (needs provider accounts, see existing readiness doc) |
| 13 | Platform admin console | `admin/` app, `routes/console.js` | Working (SUPER_ADMIN) |
| 14 | Interactive demo | `routes/demo.js`, `services/demo/*` | Working, time-boxed sessions |
| 15 | Mobile app | Capacitor Android on `release/android-play-store` only | **Not on `main`**; no iOS |
| 16 | Multi-tenant isolation | App-level `org_id` checks + partial RLS | See SECURITY_AUDIT |

## Top product-level findings

Format: ID · module · severity · evidence → impact → recommendation · complexity · validation.

### F-PRD-01 · Release process · **P0/High**
- **Current:** `main` HEAD contains the Manager Portal (3 commits, 2026-12-06). Production does not.
- **Evidence:** `GET https://www.barbell.co.in/api/manager/session` → **404**, while `/api/plan/status`, `/api/tournaments`, `/api/followups/settings`, `/api/health/providers` → **401** (route exists, auth required). `docs/MANAGER_PORTAL.md` §5: "`npm run db:init` … has not been run [on Neon]". `vercel.json` build runs `npm run db:check` first, which fails when schema is behind.
- **Impact:** `main` is not a truthful picture of production; any fix merged now ships on top of an undeployed feature and an un-run migration.
- **Recommendation:** Decide (founder) whether the Manager Portal ships; if yes, run the additive migration on Neon, then deploy. Add a deployed-commit endpoint (`/api/health` returning git SHA) so drift is visible.
- **Complexity:** S (process) · **Validation:** `/api/manager/session` returns 401 on prod; `/api/health` SHA equals `origin/main`.
- *Cause of the failed/blocked deploy is inferred, not confirmed — Vercel dashboard was not accessible from this session.*

### F-PRD-02 · Engineering process · **P1/High** — branch sprawl
- **Evidence:** `git branch` shows 20+ local feature branches and 17 worktrees. Examples vs `origin/main`: `security/rls-tenant-isolation-hardening` ahead 6 / behind 11; `eng/production-overhaul` ahead 8 / behind 40; `release/android-play-store` ahead 12 / behind 73; `feat/coupon-management` ahead 8 / behind 73 plus uncommitted owner-assistant work.
- **Impact:** Security hardening, the Android app and production fixes exist but are not in the product. Every week they drift further, merge risk rises, and work is duplicated (two coupon branches).
- **Recommendation:** Freeze new features; triage each branch to merge / rebase / archive (see DECISIONS D-02).
- **Complexity:** M · **Validation:** ≤5 open feature branches; each remaining one has a PR.

### F-PRD-03 · Owner experience · **P1/High** — two overlapping owner back-offices
- **Evidence:** Owner routes under `/app/trainer/*` include `business`, `analytics`, `attendance`, `settings`, `enterprise/*` (`App.jsx:365–424`); the new `/manager/*` portal has `members`, `plans`, `payments`, `reports`, `staff`, `settings` (`App.jsx:340–358`). Both write memberships/payments (`routes/admin.js` and `routes/manager.js`). `docs/MANAGER_PORTAL.md` §7: "the owner's existing Business tab still shows gross figures" (refunds not reflected).
- **Impact:** Owners can see two different revenue numbers and two member lists; staff training doubles; bugs get fixed in one place only.
- **Recommendation:** Choose one home for members/plans/payments (founder decision D-01) and make the other link into it.
- **Complexity:** M–L · **Validation:** one revenue figure in both places for a test gym with a refund.

### F-PRD-04 · Mobile · **P1/High** — no shipped native app on `main`
- **Evidence:** No `mobile/` directory on `main`; 76 `mobile/` files on `release/android-play-store` only. No push notifications anywhere (`grep` for push/FCM/webpush: 0 frontend hits). No iOS project.
- **Impact:** Members of competing gyms get a branded app with push reminders (Glofox, GymMaster, FitnessForce all advertise one). BARBELL's retention loops (streaks, follow-ups) can't reach a member who doesn't open the web app.
- **Recommendation:** Land the Android branch, add push (FCM) for 3 high-value events only (membership expiring, streak at risk, trainer message).
- **Complexity:** M · **Validation:** push received on a real device; opt-out works.

### F-PRD-05 · Workout tracking · **P2/Medium** — no offline logging
- **Evidence:** No service worker registration or offline queue in `frontend/src` (`grep serviceWorker.register`: 0). `api.js:65` only tolerates slow networks.
- **Impact:** Indian gyms are often basements with poor signal; Hevy/Strong log offline. A set that fails to save mid-workout is the fastest way to lose a member's trust.
- **Recommendation:** Local-first queue for the active session only (not the whole app).
- **Complexity:** M · **Validation:** airplane-mode workout completes and syncs.

### F-PRD-06 · Localisation · **P2/Medium** — English only
- **Evidence:** No i18n library (`useTranslation`/`i18next`: 0 hits). AI Communication supports multiple languages (`services/followups/languages.js`) but the apps do not.
- **Impact:** Front-desk staff and many members in tier-2/3 cities prefer Hindi/regional languages.
- **Recommendation:** Hindi for the Manager Portal and member Home first.
- **Complexity:** M · **Validation:** task test with a Hindi-preferring desk staffer.

### F-PRD-07 · Gym operations · **P2/Medium** — no class/slot booking
- **Evidence:** No class/booking/schedule tables or screens (`grep class_bookings|bookClass|schedule_slots`: 0).
- **Impact:** Excludes studios, CrossFit boxes and PT-slot gyms — the core of Mindbody/Glofox. Fine for open-floor Indian gyms (BARBELL's apparent target).
- **Recommendation:** **Do not build yet** (see backlog "not now"); confirm target segment first (D-04).

### F-PRD-08 · Data integrity · **P2/Medium** — refunds invisible to the Business tab
- **Evidence:** `docs/MANAGER_PORTAL.md` §7.
- **Impact:** Owner revenue overstated after any refund.
- **Recommendation:** Single revenue query used by both surfaces, net of refunds.
- **Complexity:** S · **Validation:** test with a refund.

### F-PRD-09 · Naming · **P3/Low**
- **Evidence:** Root `package.json` name `sk-os`; README title "SK OS"; logs `[sk-os]`; product is BARBELL.
- **Impact:** Confusing for new engineers and in support logs; not customer-facing.
- **Recommendation:** Rename in docs when convenient; not urgent.

## What BARBELL does genuinely well (evidence-based)

1. **Engineering discipline in the code itself.** Express 5 with central error handling that never leaks SQL/stack (`index.js` error handler); request ids; raw-body HMAC verification for Razorpay, WHOOP and access webhooks; `timingSafeEqual` (`paymentProvider.js:424`); parameterised SQL everywhere sampled.
2. **Honesty in the product.** Apple Health refuses to fake a connection (`appleHealthProvider.js` header); AI coach tags every number as measured/calculated/estimate (`aiCoach.js`); paid LLMs off unless `ALLOW_PAID_AI=true`.
3. **Test volume.** 2,167 backend tests and 289 frontend tests, all passing on this commit; Playwright e2e/a11y/visual suites exist.
4. **Indian-market fit in places competitors are weak:** INR/Razorpay, eSSL/ZKTeco ADMS push, multilingual voice follow-ups, Indian food benchmark (`ml/data/benchmark`).
5. **Community depth:** gym-vs-gym tournaments with live scoring and public QR pages go beyond what gym-management suites offer.
