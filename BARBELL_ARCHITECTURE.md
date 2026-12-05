# BARBELL — architecture

What exists today (branch base `f419477`), how a request flows, and where each
concern lives. Deeper documents are linked rather than repeated.

## 1. Components

| Component | Path | Stack | Deployed as |
|---|---|---|---|
| API | `backend/` (~52k lines src, 197 test files) | Node 22, Express 5 (ESM), raw SQL, Zod | One Vercel serverless function (`api/index.js` → `buildApp()`), region `sin1` |
| Member / trainer / owner app | `frontend/` (75 routes) | React 18, Vite, Tailwind, three.js (lazy), recharts (lazy) | Static, same Vercel project as the API (`vercel.json`) |
| Founder console | `admin/` | React, Vite | Its own Vercel project; `/api/*` rewritten to the production API (`admin/vercel.json`) |
| Database | `database/schema.sql` (166 tables), `database/rls.sql` | Postgres (Neon) in staging/prod; SQLite (`node:sqlite`) in dev/tests | Neon; schema applied by `backend/scripts/init-db.js` (run manually) |
| Prepared migrations | `database/migrations/` | Plain SQL | Applied by hand, with approval |
| ML / data | `ml/` | Python + benchmark data for food estimation | Offline only |
| Android | `release/android-play-store`, `feat/android-google-signin` worktrees | Separate branches | Not on this branch |

## 2. Request path

```
Browser / Android ──HTTPS──> Vercel edge ──> api/index.js ──> buildApp() (memoised per warm instance)
   cookie sk_token (httpOnly, SameSite=strict)            │
   or Bearer (Android)                                     ├─ security headers, CORS allow-list, request id + access log
                                                           ├─ body parsers (raw for signed webhooks, 1–9 MB caps per path)
                                                           ├─ planGate (independent clients past trial → 402)
                                                           ├─ routers (/api/*), each: requireAuth → requireRole → orgScope
                                                           │     requireAuth: verify HS256 JWT → org tz (cached)
                                                           │       → demo-session gate → deactivated? → suspended gym?
                                                           │       → AsyncLocalStorage org for db.tx RLS
                                                           └─ error handler (stable codes; 500s logged + stored in events)
```

Mount order matters: `/api/admin/access` must precede `/api/admin` (fixed in
`735de75`); public routers (`/api/share`, `/api/followups/hooks`, `/iclock`,
`/api/tournaments-public`, `/api/community-invite`, `/api/branding`) carry their
own rate limits and signature checks. `backend/test/routeTable.test.js` boots
the real `buildApp({ db })` to keep this honest.

## 3. Data and tenancy

- **Tenant key:** `org_id` on every gym-owned table; users have one primary
  `users.org_id` plus extra gyms in `gym_memberships` (`/auth/switch-gym`).
- **Primary boundary:** application code — `orgScope`, `resolveClient`
  (`backend/src/auth.js`), and each query's own `WHERE org_id = ?`.
- **Secondary:** Postgres RLS, engaged only inside `db.tx()` via
  `set_config('app.org_id', …, true)` (`backend/src/db.js:181-215`). See
  `docs/RLS-BOUNDARY.md` and BARBELL_SECURITY_AUDIT.md §4.
- **Roles:** account roles SUPER_ADMIN / GYM_OWNER / TRAINER / CLIENT in the
  JWT; gym roles MANAGER / STAFF only in `gym_memberships`, read by routes that
  need them (`access.js`). Permission matrix: `backend/src/permissions.js`.
- **Ids / time:** text nanoid keys, ISO-8601 UTC text timestamps, org timezone
  for day keys (`backend/src/utils/time.js`).

## 4. Domains (where to look)

| Domain | Routes | Services | Docs |
|---|---|---|---|
| Members, trainers, gym admin | `clients.js`, `trainer.js`, `admin.js`, `dashboard.js` | `atRisk.js`, `risk/`, `adherence.js` | `docs/api-contract.md` |
| Workouts, exercise library | `workouts.js`, `me.js` | `trainingProgram.js`, `personalRecords.js`, `progressiveOverload.js` | `docs/exercise-library-audit/` |
| Nutrition & food estimation | `nutrition.js`, `me.js`, `intelligence.js` | `food/`, `foodEstimator.js`, `intelligence/foodAI.js` | `docs/FOOD_ESTIMATION_*` |
| Calories / energy | — | `intelligence/calorieModel.js`, `energyBalance.js`, `health/` | `docs/calorie-model-contract.md` |
| Wearables | `health.js` | `health/providers/*` (WHOOP, Oura, Health Connect, Apple, Samsung) | — |
| Access control & crowd | `access.js`, `adms.js` | `access/*` (eSSL/ZKTeco ADMS, signed webhooks) | — |
| Community & tournaments | `community.js`, `communities.js`, `tournaments.js` | `community*.js`, `friendCommunities/`, `tournaments/` | — |
| Billing (gym → member, Barbell → gym) | `enterprise.js`, `enrollment.js`, `plan.js`, `receipts.js` | `payments/*` (Razorpay), `coupons/*`, `plans/barbellPlan.js` | `docs/COUPONS.md` |
| AI Communication | `followups.js`, `consoleFollowups.js` | `followups/*` (Plivo, Sarvam, wallet, ledger, reconcile) | `docs/FOLLOWUPS.md`, `docs/AI_COMMUNICATION_*` |
| Founder console | `console.js`, `consoleCoupons.js` | `platform/*`, `support/` | — |
| Demo | `demo.js` | `demo/*` | — |

## 5. Background work

No in-process schedulers (serverless). External cron, authenticated with
`CRON_SECRET` (`backend/src/services/access/tick.js:151`):
- `GET /api/followups/cron/tick` every 1–2 min — follow-up dispatch,
  reconciliation, call-backs.
- `GET /api/access/cron/tick` — presence sweeps, membership sync, alerts.
Other "jobs" are request-piggybacked sweeps (`maybeTick`), e.g. risk and
membership lifecycle. `vercel.json` defines no crons (A-10).

## 6. External integrations

Razorpay (payments, payouts), Google Identity (sign-in), Resend (email,
opt-in), Plivo (voice + WhatsApp), Sarvam (TTS), optional HTTP speech/agent
servers, Open Food Facts (barcodes), Groq / Gemini / OpenRouter / Ollama (food
AI and coaching, paid providers gated by `ALLOW_PAID_AI`), WHOOP / Oura OAuth,
Upstash (optional rate-limit store), S3-compatible storage (R2). Every one is
optional at boot except the database and `JWT_SECRET`.

## 7. Quality gates

- CI (`.github/workflows/test.yml`): SQLite suite; Postgres + RLS suites in a
  service container; frontend Vitest; production build; bundle budget; admin
  build (added `d612db2`).
- Vercel build: `npm run db:check` refuses to deploy against a database
  missing tables/columns the code needs.
- Not gated: Playwright browser suite (local only), lint (none configured),
  type checking (plain JS).
