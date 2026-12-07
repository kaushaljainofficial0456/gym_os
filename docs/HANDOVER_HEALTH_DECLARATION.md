> **"BARBELL HEALTH DECLARATION — PICK UP FROM HERE. Read this handover document before modifying the feature. Continue from the existing implementation; do not rebuild what is already completed."**

# Handover: Member Health Declaration & Waiver

| | |
|---|---|
| Written | 2026-12-07 |
| Branch | `feat/manager-portal` (pushed to `origin`) |
| Feature commit | `5547404` — feat: add member health declaration and waiver system |
| Related commit | `e031e13` — style: improve today page section headings (separate, UI only) |
| `main` | **Does not have this work.** `main` is at `fbbe8a7` (the portal redesign). Merging to `main` deploys to production; see §9. |
| Production DB migration | **NOT executed.** See §9. |
| Production deploy | **NOT done.** |

---

## NEXT DEVELOPER — START HERE

1. **Read this handover document first**, top to bottom. It is short on purpose.
2. **Inspect the current implementation and Git history**: `git log --oneline feat/manager-portal`, then `git show 5547404 --stat`. Every file the feature touches is listed in §2.
3. **Verify the production migration status** before you assume anything (§9). As of this writing it has **not** been run, and production deploys will fail `db:check` until it is.
4. **Review the waiver wording with a qualified lawyer** before any gym relies on it (§8). It is general wording, not legal advice.
5. **Continue from the existing code; do not create a duplicate implementation.** The questions, the waiver text, validation and status rules live in ONE module (`backend/src/services/manager/healthDeclaration.js`) used by both the desk and the member app. The form is ONE component used in both places. Extend these; do not fork them.

---

## 1. Feature overview

Before training, a gym member answers **eight yes/no health questions**, describes any "yes" in their own words, and **signs the gym's liability waiver** by ticking "I agree" and typing their full name.

- Any "yes" puts a red **Health flag** on the member's profile, so staff know to ask for a doctor's clearance and take care on the floor. It informs staff; it does not diagnose or block anyone.
- It can be filled in **at the front desk** (on the gym's device, by the member, from their profile) or **in the member's own Barbell app** (only if the gym owner turns that on).
- A declaration is **valid for one year**, and only for the current waiver version. After that the member is asked again.
- The manager **dashboard** shows how many members are training without a current form and links to a filtered member list.

Why it exists: registration collected contact and emergency details but nothing about health and no signed waiver. That is legal protection most gym software provides, and it needs no paid third-party service.

## 2. Implementation map

### Backend
| File | What it does |
|---|---|
| `backend/src/services/manager/healthDeclaration.js` | **The single source of truth.** `QUESTIONS` (8, stable ids), `WAIVER_VERSION` (`'v1'`), `VALID_DAYS` (365), `waiverText(gymName)`, `formFor()`, `checkSubmission()` (validation), `recordDeclaration()` (insert), `latestDeclaration()`, `declarationStatus()` (`CURRENT`/`EXPIRED`/`NONE`), `declarationView()` (summary or full). |
| `backend/src/routes/manager.js` | Desk API. `GET /api/manager/members/:id/health` (needs `members.view`) and `POST /api/manager/members/:id/health` (needs `members.edit`; source `DESK`; audited without answers). `GET /members/:id` now returns `health` (summary). `loadGym()` computes each member's `waiver` status; `GET /members` supports `?waiver=missing` and returns `counts.NO_WAIVER`; `GET /dashboard` returns `membership.noWaiver`. `gymSettings()` returns `healthFormInApp`; `PUT /settings` (owner only) accepts `healthFormInApp` and/or `activationPolicy`. Helper `needsWaiver(m)`. |
| `backend/src/routes/me.js` | Member API. `GET /api/me/health-declaration` returns `{ required:false }` for independent members or when the gym has not turned it on, else `{ required:true, gym, form, current }`. `POST /api/me/health-declaration` (source `MEMBER`, rate-limited 10/min). Writes run in `db.tx(..., { orgId })` so RLS applies. Data export and account deletion read and delete `health_declarations` inside the gym's context (`db.tx(..., { orgId })`), because its RLS policy is strict. Deletion removes them **first**, all or nothing; if that or any later personal-data step fails, it returns 500 before the account is closed, and a retry finishes it (audit F1). |
| `backend/scripts/lib/managerPortalSchema.js` | Adds column `gym_settings.health_form_in_app INTEGER NOT NULL DEFAULT 0` (applied by `init-db` and by tests). |
| `backend/test/managerPortal.test.js` | Two new tests (see §7). The test harness now also mounts `/api/me`. |

### Database
| File | What it does |
|---|---|
| `database/schema.sql` | `CREATE TABLE IF NOT EXISTS health_declarations` + index `idx_health_decl_client`. |
| `database/rls.sql` | `ENABLE`/`FORCE ROW LEVEL SECURITY` on `health_declarations`, with its own **strict** `tenant_isolation` policy (`org_id = NULLIF(current_setting('app.org_id', true), '')`): no gym context means no rows, unlike the other portal tables' fail-open policy (audit F2). |

### Frontend
| File | What it does |
|---|---|
| `frontend/src/components/HealthDeclarationForm.jsx` | **The one form**, shared by desk and app. Yes/No per question, details box when any yes, scrollable waiver, agree checkbox, typed name. Client-side checks mirror the server's. All content comes from the server. |
| `frontend/src/components/HealthDeclarationGate.jsx` | Member app: decides *when* to show the form ("Before you train"). Lazy-loads the form only when needed. Never over `/app/client/workout`. "Later" hides it for the session (`sessionStorage['sk-health-later']`). |
| `frontend/src/pages/client/ClientLayout.jsx` | Mounts the gate and coordinates it with onboarding, the tour, the plan lock, the first-visit feature popup and shared-inbox popups so they never stack (`healthShowing` state). |
| `frontend/src/pages/manager/HealthModal.jsx` | Desk modal: "view" (answers, the member's words, the exact waiver signed, history count) and "sign" (the shared form, for the member to fill in on the gym's device). Exports `HealthChips` and `HEALTH_STATUS`. |
| `frontend/src/pages/manager/MemberDetail.jsx` | "Health & waiver" status in the contact card with "View answers" / "Fill in at the desk"; red "Health flag" chip in the header (clickable). |
| `frontend/src/pages/manager/Members.jsx` | Filter "Health & waiver → Training, not signed (N)" (`waiver=missing`). |
| `frontend/src/pages/manager/Dashboard.jsx` | "Needs attention" item "N training without a health form". |
| `frontend/src/pages/manager/Settings.jsx` | Owner-only card with the "Ask members in the Barbell app" toggle. |
| `frontend/src/pages/manager/portal.jsx` | Activity-log wording for `member.health_declared`. |
| `docs/MANAGER_PORTAL.md` | Section 3b summarises the feature for the portal as a whole. |

There are no hooks or services beyond these; the frontend uses the existing `api()` and `useFetch()`.

## 3. Database structure

### `health_declarations` (new, append-only)
| Column | Type | Notes |
|---|---|---|
| `id` | TEXT PK | `hdec_…` |
| `org_id` | TEXT NOT NULL | FK → `organizations(id)` ON DELETE CASCADE. The RLS tenant column. |
| `client_id` | TEXT NOT NULL | FK → `clients(id)` ON DELETE CASCADE |
| `answers_json` | TEXT NOT NULL | `{ "<question id>": true/false, … }` for all 8 ids |
| `details` | TEXT | The member's words about "yes" answers (required by validation when any yes) |
| `flagged` | INTEGER NOT NULL DEFAULT 0 | 1 when any answer is yes |
| `waiver_version` | TEXT NOT NULL | e.g. `v1` |
| `waiver_text` | TEXT NOT NULL | **Exact words shown at signing**, gym name filled in. Never updated. |
| `signed_name` | TEXT NOT NULL | Typed full name |
| `source` | TEXT NOT NULL CHECK IN (`MEMBER`,`DESK`) | Where it was signed |
| `recorded_by` | TEXT | FK → `users(id)` ON DELETE SET NULL. Staff user when `DESK`, else NULL |
| `ip` | TEXT | Request IP at signing |
| `created_at` | TEXT NOT NULL | ISO timestamp; the signing time |

Index: `idx_health_decl_client (org_id, client_id, created_at)`.
No route updates or deletes rows; signing again inserts a new row and the newest one counts. Rows go only when the member deletes their account (explicit `DELETE` in `me.js`) or the client/org row is deleted (cascade).

### `gym_settings.health_form_in_app` (new column)
`INTEGER NOT NULL DEFAULT 0`. 1 = ask members in the app. Owner-controlled.

### Migration status
- Both changes are **additive and idempotent**, applied by `npm run db:init` (no `--force`, nothing dropped).
- Verified locally: a fresh SQLite database built by `init-db` has all 13 columns and the new setting column.
- `npm run db:check` (part of the Vercel build) **will require** `health_declarations`. It does **not** check the new `gym_settings` column, which matches the portal's earlier columns. `db:init` adds both together.
- **Production (Neon): NOT migrated.** See §9.

## 4. User flows

**Desk (manager portal)**
1. Member profile → contact card shows **Health & waiver: Not signed / Signed / Needs renewing**.
2. **Fill in at the desk** (needs `members.edit`, member must be active) opens the form, subtitled "Hand the device to {name} to answer and sign." The member answers, ticks, types their name, and taps **Sign and save**.
3. The profile refreshes; any "yes" shows **Health flag** next to the name. **View answers** / clicking the flag shows the answers, their words, the waiver they signed (collapsible), and "Fill in again at the desk".

**Member app**
1. Owner turns on **Settings → Health declaration and waiver → Ask members in the Barbell app**.
2. Members of that gym whose form is missing or expired see **"Before you train"** (or "Time to update your health form" if expired) when they open the app. It waits until onboarding, the tour and other popups are done, and never appears during a workout.
3. They fill it in and sign, or tap **Later**. Later lasts for the browser session; they are asked again next visit.

**Finding who is missing it**
Dashboard → Needs attention → **"N training without a health form"** → Members list filtered to `?waiver=missing`.

## 5. Business rules

- **Validity:** `CURRENT` only if signed within `VALID_DAYS` (365) **and** `waiver_version === WAIVER_VERSION`. Otherwise `EXPIRED`; no row means `NONE`.
- **Who counts as "missing":** `needsWaiver(m)` is an active account with status `ACTIVE` or `EXPIRING` (currently training) and a status other than `CURRENT`. Expired, frozen, pending-payment and deactivated members are not counted.
- **Validation (server, `checkSubmission`):** all 8 answered with real booleans; any yes needs details of at least 3 characters; `agree === true`; name 2–120 characters; `version` must equal the current version (stops a stale page signing an old waiver).
- **Health flag:** `flagged = any answer is yes`, taken from the **newest** declaration only.
- **Settings toggle:** off by default for every gym, so existing members are not suddenly shown a new form. The desk flow works regardless of the toggle. Independent (no-gym) members are never asked and cannot post.
- **Changing the waiver:** edit `waiverText()` **and** bump `WAIVER_VERSION`. Every member then becomes `EXPIRED` and is asked again; old rows keep the old text.
- **Changing questions:** never renumber or reuse an id; add new ids. Old rows store answers by id.
- **Deletion:** health declarations are deleted with the member's account (`POST /api/me/delete-account`), unlike payments and memberships, which are kept anonymised.

## 6. Security and privacy

- **Authentication:** the desk routes sit behind the portal's `requireAuth` → portal access (owner or active manager at this gym, re-read each request) → `can(permission)`. The member routes use `requireAuth` + `orgScope`, and the client is found by `user_id`.
- **Authorization:** reading answers needs `members.view` (the desk must know who to watch on the floor). Recording at the desk needs `members.edit`. The settings toggle is owner only. Staff cannot sign "as" a member remotely; the desk form is for the member to fill in on the gym's device. This is a process expectation shown in the UI, not something the code can enforce.
- **Tenant isolation:** the gym is always `req.user.org`, never from the URL or body. Every query filters `org_id = ?`. Member lookups go through `getMember(q, orgId, id)`. Tests prove gym B gets 404 for gym A's member (read and write).
- **RLS:** `health_declarations` has `ENABLE` + `FORCE ROW LEVEL SECURITY` and a **strict** policy: a query without the gym's context sees and writes nothing. Desk reads use `scoped()`; writes, member routes, export and deletion use `db.tx(fn, { orgId })`. **Any new code that touches this table must set the org context, or it will silently see zero rows on PostgreSQL.**
- **Sensitive data:** health answers and details are **never** written to `gym_audit_logs`. The audit row stores only `{ source, flagged, waiverVersion }`, and a test asserts this. Answers are not in the member list or dashboard payloads, only in the per-member health endpoint and the member's own endpoint.
- **Export/deletion:** included in the member's data export; deleted on account deletion.
- **Rate limits:** member POST 10/min per user; desk POST uses the portal's `writeLimit` (60/min).

## 7. Testing

Executed on 2026-12-07 on the final code (before commit `5547404`):

| Check | Result |
|---|---|
| Backend `npm test` (whole suite) | **2169 tests: 2155 pass, 0 fail, 14 skipped** |
| Manager portal file alone | 30 pass, 0 fail, 1 skipped (the PostgreSQL RLS test) |
| Frontend `vitest run` | **28 files, 289/289 pass** |
| Production build `vite build` | Succeeds |
| Bundle budgets `check-bundle.mjs` | All met (initial JS 93.7/95 kB, initial CSS 20.8/21 kB) |
| Fresh SQLite from `init-db` | `health_declarations` (13 columns) and `gym_settings.health_form_in_app` created |
| `db:check` schema reader | Requires `health_declarations` (13 columns) |
| Lint / type check | **None configured in this repo**; not run |

New tests in `backend/test/managerPortal.test.js`:
- *health declaration rules*: missing answer, non-boolean, yes without details, no agree, blank name, stale version, and `CURRENT`/`EXPIRED`/`NONE` including expiry after 365 days and an old waiver version.
- *health declaration: taken at the desk, signed in the app, private to the gym*: missing everywhere (detail, list filter, counts, dashboard); bad submissions 400; view-only manager 403 to record and 200 to read; desk signing with a flag; full answers and stored waiver text; count drops; audit row present without answers; gym B 404; app toggle off by default, owner only, activation policy untouched; member GET/POST, newest declaration wins, history kept.

Manually verified in the browser (local throwaway DB, dark mode):
- dashboard item, then the filter (6 → 4 after two signatures);
- desk form with validation;
- Health flag and the answers view;
- Settings toggle saves without touching the activation policy;
- member app shows "Before you train" when on, saves, then the next queued popup appears without stacking;
- "Later" works.

**Gaps:**
- The PostgreSQL RLS test is skipped without `TEST_DATABASE_URL`. It has since been run on PostgreSQL 16 as a restricted (NOBYPASSRLS) role, and CI now runs it: see `docs/AUDIT_HEALTH_DECLARATION_2026-12-07.md` §0.
- There are no frontend unit tests for the new components.
- Light mode and phone width were not re-checked for the new screens specifically; they use existing styles.

## 8. Known limitations

- **Legal review required.** The waiver (`waiverText()`) is general wording with the gym's name inserted. It is not legal advice and has not been reviewed by a lawyer.
- **One waiver for all gyms.** Gyms cannot write their own wording or questions yet.
- **No reminders.** Nobody is messaged about a missing or expiring form; it relies on the app gate and the dashboard.
- **Signature is a typed name plus a checkbox.** There is no drawn signature or OTP. Signing IP and time are stored.
- **No PDF or printable copy** of a signed declaration.
- **"Later" is per browser session**, so a member can keep postponing. The desk sees them as missing.
- **Staff can view answers with `members.view`.** If a gym wants a narrower role, a dedicated permission would be needed.
- **No index-only lookup for "latest per member".** `loadGym` groups by `client_id`, which is fine at current gym sizes.

## 9. Production deployment status

- **Production database migration: NOT executed.** Nobody has run `npm run db:init` against the production Neon database for this feature. Do not assume it has.
- **Production deploy: NOT done.** This work is on `feat/manager-portal` only. `main` is at `fbbe8a7` and does not contain it.
- Separately, the production deploy of the previous portal work (`fbbe8a7` on `main`) was failing at `db:check` (missing tables). That was unresolved when this was written. The same `db:init` run fixes both.
- **Do not** run production migrations, change production environment variables, or deploy without explicit approval from the project owner.

## 10. Exact next steps (in priority order)

1. **Get approval, then migrate production.** With the owner's go-ahead, run `npm run db:check` against Vercel's Production `DATABASE_URL`, then `npm run db:init` (additive, no `--force`), then `npm run db:check` again until it says OK. Do not paste the secret into chat or commit it.
2. **PostgreSQL tests:** done; see the audit doc §0 (RLS test as a restricted role, covers `health_declarations`; CI step added). Re-run with `TEST_DATABASE_URL` after any change to this table or its policy.
3. **Lawyer review of the waiver text.** If it changes, edit `waiverText()` and bump `WAIVER_VERSION`.
4. **Merge `feat/manager-portal` into `main`** only after steps 1–3, and with the owner's approval, because `main` deploys to production. Then redeploy on Vercel and smoke-test: profile → Fill in at the desk; Settings toggle; member app gate.
5. Nice to have, in order: frontend tests for `HealthDeclarationForm`; WhatsApp/email reminder for missing or expiring forms; printable PDF of a signed declaration; per-gym waiver wording (would need a stored, versioned text per gym).

---

> **"BARBELL HEALTH DECLARATION — PICK UP FROM HERE. Read this handover document before modifying the feature. Continue from the existing implementation; do not rebuild what is already completed."**
