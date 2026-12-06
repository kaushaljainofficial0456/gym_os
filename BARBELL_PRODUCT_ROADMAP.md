# BARBELL — prioritised roadmap

Ordered by priority, then by value per unit of risk. Each item: problem · why
it matters · solution · files · risk · dependencies · testing · impact.
"Done" items are on branch `eng/barbell-system-audit`, unmerged.

## P0 / P1 — security, reliability, scale

### SEC-01 Private photo path traversal — **Done** (`735de75`)
- **Problem:** `/uploads/photos/<mine>/../<theirs>/<file>` authorised as *mine*, served *theirs*.
- **Solution:** strict key grammar before authorisation (`backend/src/routes/uploads.js`).
- **Testing:** `routeTable.test.js` (raw HTTP, fails on old code). **Impact:** closes a cross-member, cross-gym photo leak.

### FN-01 Managers/staff can use access control — **Done, approved A-02** (`735de75`)
- **Problem:** route order sent them to the owner console's 403. **Solution:** mount order. **Risk:** low; widens access exactly to the documented matrix.

### PERF-01 Index per-member lookups — **Done; production migration awaiting A-01** (`91e6bfa`)
- **Problem:** seven hot lookups were full scans growing with the whole platform (43 ms at 50k members, measured).
- **Files:** `database/schema.sql`, `database/migrations/2026-12-05_hot_path_indexes.sql`.
- **Risk:** low (`CONCURRENTLY`, `IF NOT EXISTS`, droppable). **Impact:** profile/thread/badge latency flat at any scale.

### SEC-05 Shared rate-limit store — **Visibility done (`03cb791`), hardened (`78cb68e`); connecting Upstash is the owner's step (A-04)**
- **Problem:** limits (incl. login lockout) are per serverless instance (`rateLimit.js:61`).
- **Solution:** connect Upstash in ap-southeast-1 (either `UPSTASH_REDIS_REST_*` or Vercel's `KV_REST_API_*` variables); System Health shows the store, the variables used and a live check (`services/platform/systemHealth.js`).
- **Risk:** low; fail-open on store outage, now counted and shown. **Testing:** `upstashRateLimitStore.test.js`, `rateLimitHealth.test.js`, `rateLimitStoreReadiness.test.js`. **Impact:** lifts the security launch gate's main blocker.

### SEC-02 Revoke sessions on password change/reset — **Done, approved A-05** (`9d9051e`)
- **Problem:** 7-day JWTs survive a password reset on other devices.
- **Solution:** `users.password_changed_at`; `getUserSessionStateCached` (`backend/src/auth.js`) reads it in the same cached query as `active` (fallback when the column is absent so an unmigrated DB keeps working); reject `iat` earlier than it; `change-password` re-issues this device's cookie (web, and the Android app's WebView) and returns the token for any Bearer client.
- **Files:** `auth.js`, `routes/auth.js`, `scripts/init-db.js`, `database/schema.sql`, `database/migrations/2026-12-05_users_password_changed_at.sql` (not applied), `test/sessionRevocation.test.js`. **Risk:** medium (signs users out elsewhere by design; the Android app uses the cookie, so it needs no change). **Dependency:** migration before deploy (`db:check`). **Impact:** a reset actually locks an attacker out (within the 30 s cache TTL).

### OPS-01 Scheduler confirmation — **Blocked A-10**
- **Problem:** no `crons` in `vercel.json`; follow-ups and access sweeps depend on an external caller. **Solution:** Vercel Cron (Pro) or GitHub Actions schedule; alert already exists (`consoleFollowups.js:123`).

### OPS-03 Use Neon's pooled endpoint at 100+ gyms
- **Problem:** 5 connections per warm instance × instances can exhaust Neon's direct limit. **Solution:** `-pooler` host in `DATABASE_URL` (transaction mode works with `db.tx`'s `set_config(..., true)`). **Risk:** low; verify `pg-validate` passes against the pooler first. **Testing:** `npm run pg:validate`, `scripts/loadtest.mjs`.

### COMP-01 DND/NCPR scrub before promotional calling
- **Problem:** no registry scrub (BARBELL_SECURITY_AUDIT.md §3). **Solution:** keep the promotional switch off; integrate a scrub provider or restrict to transactional/service messages to own members. **Risk:** regulatory. **Dependency:** legal advice.

### SEC-21…26 Security hardening pass — **Done** (`7543b8c` … `79c4284`)
- **Problem:** SSRF by resolved address, upload types trusted from labels, no security event trail, doubled owner limits, unlimited change-password, cacheable API answers, two vulnerable front-end packages.
- **Solution / testing / files:** BARBELL_CHANGELOG.md (2026-12-06 hardening pass). **Risk:** low; no migration. **Impact:** ASVS L2 chapters V5, V7, V8, V10, V12, V13 now met (BARBELL_SECURITY_AUDIT.md §5).

### SEC-28 Second factor for SUPER_ADMIN and owners — **Built, opt-in, audited (A-12: `867ac22`, `3a35387`, hardened `763966a`)**
- **Problem:** a password alone protects the whole platform and every gym's money. **Solution:** TOTP with recovery codes after password and Google sign-in; owners turn it on in Settings; an audited console reset for a lost phone. The 2026-12-06 independent audit closed ten bypasses (BARBELL_SECURITY_AUDIT.md §6), with 17 negative tests. **Left (yours):** apply M5 (7 columns), set `MFA_SECRET_KEY`, deploy, enrol, then `MFA_REQUIRED_ROLES=SUPER_ADMIN` (BARBELL_DEPLOYMENT_CHECKLIST.md §4b). **Risk:** low while opt-in. **Impact:** closes the largest remaining ASVS V2 gap once enforced.
- **Next:** "replace my authenticator" for required accounts; eligibility from gym roles before the Manager Portal merge; passkeys for SUPER_ADMIN.

### SEC-31 Access-provider secret key in production — **Built (`6843fba`); your steps left**
- **Problem:** a dead production guard (`config.isProd`) let eSSL/gate credentials be encrypted under a `JWT_SECRET`-derived key. **Solution:** reads try the new key, a previous key and the old key, so nothing stored stops working; production writes need `ACCESS_SECRET_KEY`; `npm run access:secrets` re-encrypts safely. Nobody re-enters anything. **Left (yours):** set `ACCESS_SECRET_KEY` with the deploy, then re-encrypt (checklist §4b). **Risk:** low in that order.

### SEC-32 Encrypt health-provider OAuth tokens — **Proposed**
- **Problem:** WHOOP/Oura tokens stored in plaintext. **Solution:** the SEC-31 pattern under its own key. **Risk:** low if ordered.

### SEC-33 Admin console session out of `localStorage` — **Proposed**
- **Problem:** a SUPER_ADMIN token readable by script in the console's origin. **Solution:** httpOnly cookie or a 12-hour admin token. **Risk:** low.

### SEC-11 Separate signing secrets — **Proposed**
- **Problem:** `JWT_SECRET` also keys QR, invite and follow-up URL HMACs. **Solution:** per-purpose secrets with a `JWT_SECRET` fallback, so adding them breaks nothing. **Risk:** low.

### SEC-27 zod 4 — **Proposed (A-13)**
- **Problem:** memory advisory fixed only in zod 4. **Solution:** a dedicated upgrade pass. **Risk:** medium (validation error shapes).

### SEC-09 Database-level tenant isolation — separate project (A-09)
Plan in BARBELL_SECURITY_AUDIT.md §4. Not started, by instruction.

### BILL-01 Gym paywall: 7-day trial, then "Get subscription" — **Built at the owner's request (A-14), not deployed**
- **Problem:** Barbell is sold to gyms, but an unpaid gym could use everything.
- **Solution:** `backend/src/services/enterprise/gymAccess.js` (rule, cache, open paths), enforced in `requireAuth` (402 `gym_plan_required`); `trial_ends_at` at sign-up; console Unlock gym; `frontend/src/components/GymAccess.jsx` (lock screen, trial banner); `GYM_PAYWALL=off` switch.
- **Files:** also `routes/auth.js` (`/auth/gym-access`), `routes/console.js`, `routes/enterprise.js`, `subscriptionLifecycle.js`, both layouts, admin Gyms/GymDetail, `database/migrations/2026-12-06_gym_paywall.sql` (M6).
- **Risk:** high on deploy day by design (unpaid gyms are locked). **Dependency:** M6 before deploy (`db:check`). **Testing:** `backend/test/gymPaywall.test.js` (12), `frontend/test/gymPaywall.test.jsx` (6). **Impact:** revenue: the product is no longer free to gyms that have not paid.

### BILL-02 Let a gym in its free trial bring members in — **Built (owner chose 10 trial seats), not deployed**
- **Problem:** joining by QR needed an ACTIVE billing state and package capacity, so a trial gym could explore but not onboard members until it paid.
- **Solution:** `GYM_TRIAL_SEATS = 10` (`services/enterprise/gymAccess.js`). During the trial: client QR codes can be made, members join while fewer than 10 are in (the same atomic `reserveCapacitySlot` UPDATE, with a trial branch), trainers join without limit as on every plan. Paying replaces the 10 seats with the package's capacity (not added to it). When the trial ends unpaid, codes made during it stop working.
- **Files:** `subscriptionLifecycle.js` (snapshot `trial`, `reserveCapacitySlot`), `routes/enrollment.js` (`gymTakesJoins`), `routes/enterprise.js` (`/status` `trial`), `EnterpriseDashboard.jsx`, `SettingsHub.jsx`. **Testing:** `gymPaywall.test.js` (+3), `gymPaywall.test.jsx` (+1). **Risk:** low; no migration.
- **Not changed:** a gym unlocked by hand with no package still has 0 member seats for QR joins (as before the paywall); give such a gym a package (or ask for a pilot-seat rule) if it should enrol members by QR.

### BILL-03 Trial reminders — **Proposed**
- Email the owner 2 days and 1 day before the trial ends, and on the day it locks (the notifications service already sends owner emails). **Impact:** fewer gyms that lapse by surprise.

## P2 — performance, maintainability, UX

| ID | Problem → solution | Files | Risk | Impact |
|---|---|---|---|---|
| PERF-02 | `GET /alerts` re-evaluates the gym on every read → run in cron tick or cache 5 min per org | `routes/alerts.js:13`, `services/atRisk.js` | Low | Owner dashboard latency |
| PERF-03 | `events` unbounded → 180-day retention job, archive to R2 | `services/events.js`, cron | Low | DB storage cost |
| COST-01 | Voice TTS per call → cached static segments + per-member name segment | `services/followups/audio.js`, `render.js` | Medium (audio quality) | ~80% TTS saving (estimate) |
| COST-02 | `followup_audio` base64 in Postgres → R2 | `services/followups/audio.js`, `storage.js` | Low | DB storage |
| SEC-06/07 | **Done** — per-account slow-down `566a2ba`; 8-char minimum + common-password block `34b61d9` | `loginThrottle.js`, `passwordPolicy.js` | Low | Credential stuffing resistance |
| SEC-08 | Gym roles per route for an eventual manager/staff invite flow (A-08 option (b)) | `auth.js`, route role lists, `access.js` pattern | Medium | Managers/staff usable at a second gym without over-granting |
| SEC-10 | Require `allowed_ips` for eSSL ADMS connections | `routes/access.js`, `routes/adms.js` | Low (owner setup step) | Stops serial-guessing punches |
| OBS-01 | No error tracking/alerting beyond `events.server_error` → error tracker + uptime on `/api/ready` + alert on 5xx rate | `index.js` error handler | Low | Mean time to detect |
| TEST-01 | Playwright suite not in CI; Linux baselines missing | `.github/workflows/test.yml`, `frontend/e2e` | Low | Browser regressions caught pre-merge |
| TEST-02 | Admin console has zero tests | `admin/` | Low | Founder tools safety (coupons, refunds, AI comms) |
| DX-01 | No lint anywhere → ESLint (flat config) with `no-unused-vars`, `no-floating-promises`-style rules via `eslint-plugin-promise` | all workspaces | Low | Catches the fire-and-forget class of bugs that `process.exit` on unhandled rejection turns into outages |
| FE-01 | God components (`FoodLogSheet.jsx` 2,304 lines, `Progress.jsx` 1,752, `Workout.jsx` 1,738) → split data hooks from views | `frontend/src/...` | Medium | Change safety |
| FE-02 | 25 responsive grids with no base column template | `frontend/src` (grep `md:grid-cols` without `grid-cols-`) | Low | Overflow at 320 px |

## P3 — enhancements and product

### Where BARBELL already differs
AI food estimation tuned for Indian food (`services/food/staples.js`,
`docs/FOOD_ESTIMATION_*`), voice follow-ups in Indian languages
(`services/followups/languages.js`), hardware access control with live crowd,
inter-gym tournaments, wearable reconciliation across five providers, and gym
+ member in one product. Glofox/Mindbody are gym-ops tools with thin member
apps; Hevy/Strong are member-only loggers; MyFitnessPal is weak on Indian food;
WHOOP/Garmin own the device but not the gym relationship.

### Gaps worth building (not copying)

| Gap | Leaders | BARBELL's angle | Size |
|---|---|---|---|
| **Class & slot booking with waitlists** — no booking/schedule tables exist | Glofox, Mindbody | Tie booking to live crowd: suggest quieter slots, auto-release no-shows using access-control check-ins | L |
| **Leads & trial conversion (CRM)** — no lead tables | Glofox, Mindbody | Walk-in → trial → member pipeline, with AI follow-up calls already built | M |
| **Hindi + regional UI** — no i18n in the frontend (0 files) | — (none serve India well) | Voice already speaks Indian languages; the app should too | M |
| **Offline-first workout logging** | Strong, Hevy | Gyms have poor signal; queue set logs in IndexedDB and sync (a service worker already exists: `frontend/public/sw.js`) | M |
| **Coach-client async check-ins with media** | Trainerize, TrueCoach | Form-check video against the exercise library's muscle model | M |
| **Referrals & family plans** | Mindbody | Coupons engine exists (`services/coupons/`); add referral codes on top | S |
| **Recovery-aware programming** | WHOOP | Reconciled wearable data already exists (`services/health/`): adjust today's prescribed volume from recovery | M |
| **Owner benchmarks** | — | Anonymised cross-gym retention benchmarks ("your 90-day retention vs similar gyms") — only possible because BARBELL is multi-tenant | M |

## Sequencing

1. Follow BARBELL_DEPLOYMENT_CHECKLIST.md: migrations (A-01, A-05, AI
   Communication), Upstash (A-04), then push, merge with `main` (Manager
   Portal), review and merge (A-02, A-03, A-05, A-06, A-07 approved) (week 1).
2. Confirm OPS-01 (week 1–2).
3. OBS-01, TEST-01, DX-01 (week 2–3) — they make everything after safer.
4. PERF-02/03, COST-01/02 before scaling AI Communication past pilot gyms.
5. Product: booking + leads first (revenue for gyms), then i18n, then offline.
6. SEC-09 as its own project when you choose to start it.
7. Security, with and after the deploy: `ACCESS_SECRET_KEY` and the
   re-encryption (SEC-31, built), enrol and enforce A-12 (TOTP, built and
   audited), then SEC-32 health tokens, SEC-33, SEC-11 secrets,
   SEC-10 eSSL IP pinning, A-13 (zod 4), event retention and alerting
   (SEC-30, after OPS-01), CI audit and secret-scan gates, then an external
   penetration test before scaling paid gyms.
