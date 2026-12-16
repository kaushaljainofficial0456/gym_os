# GymOS (SK OS): Gym Operations & Access
## Phase 0 audit and Phase 1 plan (Person 3: booking, waivers, QR self-service, multi-location)

Audited codebase: `gym_os-main (4).zip` as uploaded on 2026-12-12. The audit itself modified no file;
baseline tests ran on a scratch copy so the original stayed untouched.

> **Status:** plan **approved** on 2026-12-12 with decisions D1–D10 confirmed (see §11).
> Phase 2 order: (1) Waivers & contracts → (2) Class booking → (3) Multi-location → (4) QR self-service.
> Each feature is completed, tested and approved before the next one starts.
> §13 records what each feature actually shipped (files, migrations, APIs, tests, limitations).

---

## 0. Summary

- **The codebase is mature, heavily commented and consistent.** Express 5 routers sit over a small dual-driver DB adapter (`q/q1/run/tx`, `?` placeholders on both SQLite and Postgres). Services live in `services/<domain>/`, request bodies are validated with zod, and PostgreSQL row-level security (RLS) is a second layer under the app's own `org_id` filters. The new work should copy these patterns, not invent new ones.
- **Nothing exists yet for booking or waivers** (zero hits for booking, waitlist, waiver or appointment anywhere). Both are new.
- **QR and access control are well developed.** There are three QR systems (trainer attendance, enrollment, tournaments) and a complete door-access engine: one ingest path, per-branch presence sessions, event log with DENIED, audit, alerts. Feature 3 should plug into that engine, not build a parallel one.
- **Branches are half built.** There's a `branches` table, three owner endpoints, and `branch_id` on access devices, events and presence. Nothing ties members or plans to a branch: the code itself says *"there is no per-branch membership in this schema"*. Feature 4 fills that gap.
- **Baseline before any change:**
  - Backend: **2,155 pass / 1 fail / 14 skipped** of 2,170. The one failure comes from this environment's Node lacking SQLite `enableDefensive`; it isn't a product bug.
  - Frontend: **293/293 pass**. The production build succeeds and the bundle budgets pass with very little room left (details in §1).
- **Headline risks:**
  - The production host (Vercel serverless) has **no scheduler**.
  - **Vercel's 4.5 MB request-body limit** caps PDF uploads.
  - **Initial CSS has only 0.2 kB of budget left.**
  - **Live crowd for gyms without door hardware reads a table nothing in production writes.**
  - **Two permission systems** coexist.
  - Plans are created in **2 places** and memberships in **4 places**.
- **§11 records the 10 confirmed decisions.** Phase 2 starts with waivers and contracts (§5.3).

---

## 1. How the audit was done

- I read the entry point, DB adapter, auth, both permission modules, schema (164 tables, 3,717 lines), RLS (809 lines), the migration system and every route and service these features touch. That covers access, attendance, enrollment, manager portal, admin, branches, storage, notifications, audit and time utilities.
- On the frontend I read routing, the three role workspaces, navigation registries, the design system, `UI.jsx`, `QrScanner`, the manager CheckIn page and the client Membership page.
- I ran the existing suites on a scratch copy, as a baseline for Phase 4:

| Suite | Command | Result |
|---|---|---|
| Backend unit + integration (SQLite) | `node --test` in `backend/` | **2,170 tests: 2,155 pass, 1 fail, 14 skipped** (99.9 s) |
| Frontend unit | `vitest run` | **29 files, 293 tests, all pass** |
| Production build | `vite build` | **OK** (one pre-existing >500 kB chunk warning) |
| Bundle budgets | `scripts/check-bundle.mjs` | **All met**: initial JS **91.2 / 95.0 kB**, initial CSS **20.8 / 21.0 kB**, largest route chunk 47.9 / 50.0 kB |

**The one failing backend test** is `managerPortal.test.js:96`, "sqlite: a database made before the portal is upgraded to allow MANAGER (defensive mode on)".
- Its final assertion expects `node:sqlite` to support `enableDefensive()`, which this container's Node 22.23.5 lacks (`typeof enableDefensive === 'undefined'`).
- The migration under test still works; the earlier assertions in that test pass.
- It's environment-specific and pre-existing. I won't "fix" it unless you ask.

**Tooling for later phases:** PostgreSQL 16 server binaries and Chrome are installed in this container. So the Postgres/RLS suites and Playwright can run here for real; the Manager Portal report says that wasn't possible when it was built.

---

## 2. Current architecture (as it actually is)

### 2.1 Runtime and deployment
- **Single Express app** exported from `backend/src/index.js`, deployed as **one Vercel serverless function** (`api/index.js`, `vercel.json` rewrites `/api/*`, `/uploads/*`, `/iclock/*`). The frontend is static (`frontend/dist`).
- **No scheduler.** `services/access/tick.js` documents the pattern: housekeeping runs from a `CRON_SECRET`-protected endpoint if someone wires a pinger, or lazily from the owner's dashboard. Everything must work correctly **without** a tick.
- The Vercel build runs `npm run db:check` (`backend/scripts/db-check.js`), which verifies required tables and columns. `index.js` runs the same `buildRequired()` check at boot.
- CSP: `vercel.json` sets `Permissions-Policy: camera=(self)` (QR camera works) and `geolocation=()` (no geofencing possible).

### 2.2 Backend layering and conventions
| Concern | Where | Convention |
|---|---|---|
| Route mounting | `backend/src/index.js` L236–300 | `app.use('/api/x', xRoutes(db))`; each route file exports a factory returning a `Router` |
| Routes | `backend/src/routes/*.js` (39 files) | Router-level gate: `r.use(requireAuth, requireRole(...), orgScope)` |
| Services | `backend/src/services/<domain>/*.js` | Pure rules plus DB functions taking `db` as the first argument |
| DB adapter | `backend/src/db.js` | `q`, `q1`, `run`, `tx(fn, {orgId})`. SQL always uses `?`, translated to `$n` for PG. `tx` sets `app.org_id` for RLS |
| Validation | inline zod per route plus `validate(schema)` in `backend/src/validate.js` | 422 `{ error, issues[] }` |
| IDs / time | `ids.js` (`id('prefix')`, `now()`), `utils/time.js` (`dayKey(d, tz)`, `shiftDayKey`, `getOrgTzCached`) | ISO UTC timestamps; day keys in the **gym's** timezone |
| Rate limits | `rateLimit.js` (memory or Upstash) | Per-route `rateLimit({windowMs, max, keyFn})` |
| Errors | central handler at the end of `index.js` | `{ error, message? }` |

**Large files to avoid growing:**

| File | Lines |
|---|---|
| `routes/me.js` | 2,535 |
| `routes/manager.js` | 1,713 |
| `routes/access.js` | 1,370 |
| `routes/admin.js` | 1,023 |

New features get **their own route and service files**.

### 2.3 Database and migrations
| Mechanism | File | Used for |
|---|---|---|
| Base schema | `database/schema.sql` | All tables, `CREATE TABLE IF NOT EXISTS`, portable SQL (TEXT ids, TEXT ISO timestamps, INTEGER booleans) |
| Column migrations | `backend/scripts/init-db.js` `MIGRATIONS` array | `[table, column, ddl]`: SQLite uses a PRAGMA existence check, PG uses `ADD COLUMN IF NOT EXISTS` |
| Feature schema modules | `backend/scripts/lib/managerPortalSchema.js`, `couponRedemptionsUpgrade.js` | Columns + indexes + special upgrades, imported by `init-db.js` **and by tests** |
| RLS | `database/rls.sql` | PG only; `tenant_isolation` policy per table |
| Verification | `backend/scripts/db-check.js` | Parses `schema.sql` + `MIGRATIONS` to verify a live DB |

- **Partial unique indexes** (`... WHERE status = 'OPEN'`) are already used and work on both engines.
- **Atomic conditional UPDATE** is the established concurrency pattern (`reserveCapacitySlot`, enrollment-token consume).

### 2.4 Authentication and authorization
- **Auth:** an httpOnly `sk_token` cookie (JWT, HS256). `requireAuth` (`backend/src/auth.js`) refuses deactivated users and suspended gyms, enforces demo sessions, and resolves the gym timezone into `req.tz`.
- **Roles:** `users.role` ∈ `SUPER_ADMIN | GYM_OWNER | TRAINER | CLIENT | MANAGER`. Per-gym roles also live in `gym_memberships.role`.
- **Two permission systems coexist:**
  1. `backend/src/permissions.js` is a coarse role matrix (`requirePermission('branches.manage')`, `access.view`, ...). It's used by admin and access routes.
  2. `backend/src/services/manager/permissions.js` is the Manager Portal's per-manager grants (`PERMISSION_CATALOGUE`, `resolvePortalAccess`). Owners get everything; managers get what the owner granted, re-read from the DB on every request.
- **Org scope:** the org always comes from the token (`orgScope` sets `req.orgId = req.user.org`), never from the request.
- **Platform terms** (`users.terms_accepted_at/terms_version`, `/auth/terms/*`) is one global version with no history. **Gym waivers must stay completely separate from this.**

### 2.5 Tenant isolation
- **Primary control:** every query carries `org_id = ?`, and ids are re-read with an org filter (e.g. `access.js` rule 1, `manager.js` `getMember`).
- **RLS is a second layer only inside `db.tx(..., {orgId})`** (`docs/RLS-BOUNDARY.md`). The Manager Portal runs every read and write through `scoped()`/`write()` so RLS applies; the new routers should do the same.

### 2.6 Shared services the new features must reuse
| Need | Existing service | Notes |
|---|---|---|
| Staff audit trail | `services/manager/audit.js` → `gym_audit_logs` | Append-only, written inside the same tx; the owner sees it at `/manager/audit` |
| Access audit | `services/access/audit.js` → `access_audit_logs` | Access-provider operations |
| In-app notifications | `services/enterprise/notifications.js` (`notify`, `notifyOwners`) | Best-effort, never throws |
| Email | `services/notifications/emailProvider.js` | Exists (mock outbox in tests) |
| Analytics | `services/events.js` (`track`, `trackOnce`) | Never throws |
| Membership state | `services/enterprise/membershipLifecycle.js` (`effectiveMembershipStatus`, transition graph) | Derives EXPIRED from dates in the gym's timezone |
| Door eligibility | `services/access/membershipSync.js` (`membershipAllowsAccess`, `BLOCKING_LIFECYCLE`) | Grace days from `gym_settings.access_grace_days` |
| Access event ingest | `services/access/ingest.js` (`ingestAccessEvent`) | *"The one door every access event comes through"*: dedup, presence, audit |
| Presence / occupancy | `services/access/presence.js`, `liveCrowd.js` | Per-branch sessions; one occupancy answer for all surfaces |
| File storage | `backend/src/storage.js` | **Images only** today; private; S3 driver for production; local refuses in production |
| PDF generation | `pdfkit` (already a dependency; `services/manager/receiptPdf.js`) | Receipts, invoices |
| Org type | `services/orgKind.js` (`isIndependentOrg`) | Independent clients have no physical gym, so these features must be hidden |
| Feature flags | `services/platform/featureFlags.js` | Exists, used only by community |

### 2.7 Frontend
- **One React 18 + Vite app with three workspaces:**
  - **Owner and trainer:** `/app/trainer/*` (`pages/trainer/*`, `TrainerLayout.jsx`). Navigation comes from one registry, `components/trainer/workspaceNav.js` (`OWNER_HUBS`: Members, Front desk, Payments, Messages, Coaching, Trainers, Insights, Settings).
  - **Manager Portal:** `/manager/*` (`pages/manager/*`, `ManagerLayout.jsx` nav list, `ManagerRoutes.jsx`, `portal.jsx` with `usePortal().can()`).
  - **Member app:** `/app/client/*` (`pages/client/*`, `ClientLayout.jsx`). Five bottom tabs, plus a profile menu holding Membership, Settings, ...
- **Design system:** `frontend/DESIGN_SYSTEM.md`, CSS-variable tokens (`theme.css`), and the `components/UI.jsx` primitives (`Card`, `PageHeader`, `Modal`, `Sheet`, `Empty`, `ErrorState`, `Spinner`, `Skeleton`, `Toast`, `Button`, `Seg`, `StatusChip`, `useConfirm`). Data is fetched with `useFetch()` and `api()` from `api.js` (cookie auth).
- **QR building blocks:**
  - `components/QrScanner.jsx`: camera via `BarcodeDetector` plus manual entry, with copy passed as props, so it's reusable.
  - `qrcode.react`: already used in 5 places.
- **Manager check-in today:** `pages/manager/CheckIn.jsx` is name or phone search only. Its nav icon is already `qr`.
- **Pages are lazy-loaded** (`App.jsx`; only Login and SignUp are eager). Bundle budgets are enforced in CI.

### 2.8 Tests and CI (`.github/workflows/test.yml`)
- **unit:** `npm test`. That's `node --test` over 194 test files, on in-memory SQLite.
- **postgres:** a Postgres 16 service runs selected suites with `TEST_DATABASE_URL` (communityPg, financialRls, groupByParamsPg, followups*).
- **build:** frontend vitest, production build, `check:bundle`.
- **Pattern:** `test/helpers/followupsDb.js` provides `memDb()` (SQLite, or a fresh PG schema), `pgPoolDb()` (real pooled PG, for concurrency and RLS) and two-gym fixtures (A/B) for cross-tenant tests. `managerPortal.test.js` is the model to follow.
- **Playwright** (`frontend/e2e`) runs against the production build plus a throwaway SQLite backend.

---

## 3. Feature-by-feature findings

### Feature 1: Appointment and class booking
| | Detail |
|---|---|
| **Exists** | Nothing. Trainers exist (`users` role TRAINER + `trainers` table). Plans mention "group classes" only as marketing text. |
| **Partial** | — |
| **Reusable** | Membership status (`effectiveMembershipStatus`), branches, notifications, audit, atomic-UPDATE concurrency pattern, `utils/time.js` day keys, trainer roster pages, `UI.jsx`. |
| **Missing** | Class types, recurring schedules, sessions, bookings, waitlist, attendance marking, every UI. Also a "local time in timezone X → UTC" helper (only UTC → local exists in `services/access/localTime.js`). |
| **Risks** | No scheduler, so sessions can't be generated by cron and waitlist promotion can't be a background job. Concurrency on PG needs row locking. SQLite dev uses one shared connection (two interleaved `db.tx` calls can collide; this is pre-existing and dev-only). |

### Feature 2: Digital waivers and contracts
| | Detail |
|---|---|
| **Exists** | Platform terms only (`users.terms_*`, `/auth/terms/status|accept`, `pages/LegalConsent.jsx`). |
| **Partial** | — |
| **Reusable** | `storage.js` (private S3 + authenticated proxy), `pdfkit`, `gym_audit_logs`, notifications, manager member detail. |
| **Missing** | Document templates, immutable versions, assignments, signatures/evidence, PDF upload support (storage accepts images only), member signing UI, owner status and downloads. |
| **Risks** | **Vercel's 4.5 MB request limit** means PDF uploads go as base64 JSON, so a ~3 MB file cap. **Production uploads need `STORAGE_DRIVER=s3`** (local storage refuses in production). Signed documents must **not** be reachable via `/uploads`. Today a key starting `documents/` falls through to a client lookup and 404s; we'll make that explicit and test it. Legal claims must stay accurate. |

### Feature 3: QR self-service
| | Detail |
|---|---|
| **Exists** | (a) **Trainer attendance QR**, `routes/attendance.js` L38–110: HMAC-signed `{o,p,e,n}` token, 90 s TTL, signed with `JWT_SECRET` directly. Replay prevented by attendance state. Sign/verify are **local to that route file**. (b) **Enrollment QR**: `enr_<id>.<secret>`, hashed, single-use atomic consume (`services/enterprise/enrollmentToken.js`). (c) Tournament QR. (d) **Door-access engine**: `access_providers/devices/member_mappings/events`, `gym_presence_sessions` (per branch), `access_audit_logs`, `access_alerts`, owner UI at `/app/trainer/access`. (e) Desk check-in `POST /api/manager/members/:id/checkin` writes the daily `attendance` row with warnings. (f) Owner manual marking `POST /api/admin/attendance`. |
| **Partial** | The manager check-in screen has no scanner. `access_devices.device_type` already allows `'qr'`. |
| **Reusable** | `QrScanner.jsx`, `qrcode.react`, `ingestAccessEvent` (dedup, presence, DENIED logging), the provider registry (`services/access/providers/*`), `liveCrowd`, `occupancyByBranch`, desk check-in warnings, the `attendance` table. |
| **Missing** | Member credential token, a shared QR token service with purpose separation and replay ledger, staff verify/admit/deny, member self check-in, member history, owner failed-attempts and QR settings UI. |
| **Risks** | **Finding:** for gyms **without** door hardware, live crowd replays `attendance_events`. **No production code writes that table**; only the demo seeder does. Desk check-ins write `attendance` (a daily flag, no time). Also, **entry-only QR inflates occupancy** unless sessions close; auto-close defaults to 12 h. `access_events.source` is CHECK-limited to `webhook/poll/manual/import/demo`. Must not disturb trainer QR or enrollment QR. |

### Feature 4: Multi-location memberships
| | Detail |
|---|---|
| **Exists** | `branches` table; `GET/POST /api/admin/branches` and `POST /branches/:id/status` (`routes/admin.js` L930–960, owner-only via `branches.manage`). `branch_id` on `access_providers/devices/events`, `gym_presence_sessions`, `occupancy_snapshots`, `access_audit_logs`, `gym_memberships`. `GET /api/me/crowd/branches` (members see all branches). |
| **Partial** | `gym_memberships.branch_id` exists, but **client rows aren't reliably present**: `clients.js` L321 and `auth.js` L232 create clients without calling `syncPrimaryMembership`, and old users were never backfilled. |
| **Reusable** | Branch table and endpoints, presence-by-branch, `membershipLifecycle` (PAUSED/SUSPENDED/CANCELLED/TRANSFERRED already modelled), Manager Portal plans. |
| **Missing** | Member home branch, plan branch-access policy, membership branch snapshot, branch transfers, branch edit endpoint, branch-wise reports, every UI. |
| **Risks** | Plans are created in **2** places (`admin.js` L208, `manager.js` L261) and memberships in **4** (`admin.js` L256, `manager.js` L488 and L869, `enrollment.js` L200). Single-branch gyms have **zero** branch rows (`branch_id NULL` means "the gym"). Turning on branches must never lock existing members out. |

### Cross-cutting finding: open decision (D4)
**PENDING_PAYMENT memberships currently open the door.**
- `membershipAllowsAccess` filters `status IN ('active','overdue')`, and the Manager Portal maps `PENDING_PAYMENT` to coarse `'overdue'`.
- So a membership the gym said is *not active until paid* still passes door sync, while the portal shows it as "Awaiting payment".
- **Confirmed (D4):** class booking and QR check-in **reject** `PENDING_PAYMENT`. Physical door-access behaviour is **not changed**.
- **Known inconsistency, left for a separate decision:** after Features 2–4 ship, a member awaiting payment can still open a hardware door but cannot book a class or check in by QR. Changing door sync is a one-line filter change in `services/access/membershipSync.js` plus its tests, and should be its own reviewed change.

---

## 4. What could break: risk register

| # | Risk | Mitigation in the plan |
|---|---|---|
| R1 | Breaking trainer QR or enrollment QR | New token type has its own prefix (`SKQ1.`), its own derived key and its own endpoints. `attendance.js` and `enrollmentToken.js` stay untouched. `trainerAttendanceQr.test.js` and `enrollmentToken.test.js` must stay green |
| R2 | Changing door semantics | `membershipSync.js` behaviour stays identical. Shared predicates are extracted with identical semantics, guarded by `accessOperations`/`accessApi` tests |
| R3 | Locking members out when a gym adds branches | Every new branch field is NULL by default. NULL policy means all branches, and NULL home branch means not restricted (D5) |
| R4 | Overbooking or double booking under load | Conditional `UPDATE ... WHERE booked_count < capacity` (row lock on PG), a partial unique index per member and session, all in one tx. Concurrency test on real pooled PG |
| R5 | Bundle budget failure (CSS 0.2 kB headroom) | No global CSS additions. All new pages lazy with route-level CSS. `check:bundle` runs every slice |
| R6 | Big files growing further | New routers and services per feature. Existing large files get only call-outs to services (a few lines each) |
| R7 | RLS gaps | New tables added to `rls.sql`. New routers use the Manager Portal's `scoped()`/`write()` pattern so PG RLS applies |
| R8 | Missing columns at deploy (code before migration) | Additive columns via a schema module, read defensively (the codebase's "fail open on a missing column" rule) |
| R9 | Silent cross-team contract changes | Each shared change gets an OLD/NEW/WHY/IMPACT entry in `docs/TEAM-CONTRACT.md` (§12) |
| R10 | Uploads in production | PDFs need S3. Text waivers and signature records **don't need storage at all** (records are rendered from the DB) |
| R11 | Legal over-claiming | UI says "electronic acceptance record". No claim of legal validity. Owner screen recommends jurisdictional review |
| R12 | Timezones | Store UTC `starts_at` plus a local day key. Branch timezone falls back to org timezone. A new tested `zonedTimeToUtc` helper |

---

## 5. Proposed architecture

### 5.1 Module map (adapted to the existing layout, no duplicate folders)

```
backend/src/
  routes/
    classes.js        /api/classes     staff + member endpoints (thin)
    documents.js      /api/documents   staff + member endpoints (thin)
    checkins.js       /api/checkins    QR credential, scan/admit/deny, self check-in, owner views (thin)
    branches.js       /api/branches    branch edit, home branch, transfers, branch overview (thin)
  validation/                          zod schemas, one file per feature (new folder; keeps routes thin)
    classes.js  documents.js  checkins.js  branches.js
  services/
    eligibility/memberEligibility.js   THE single "may this member do X at branch B on day D" rule
    classes/catalog.js                 class types, schedules, session generation (idempotent)
    classes/bookings.js                book, cancel, waitlist promotion, attendance, roster
    documents/documents.js             templates, versions (immutable once published), assignments, gates
    documents/signatures.js            sign, evidence hashing, renewal/expiry, status queries
    documents/evidencePdf.js           pdfkit renderer for the acceptance record (from DB rows)
    branches/branches.js               branch CRUD (admin.js's 3 handlers delegate here)
    branches/branchAccess.js           home branch, plan/membership policy, permitted branches
    branches/transfers.js              transfer request lifecycle
    access/qrTokens.js                 sign/verify purpose-separated QR tokens + replay ledger
    access/providers/builtin.js        (+ a 'qr' adapter registered alongside the existing ones)
    checkins/checkins.js               verify / admit / deny / self check-in → attendance + ingestAccessEvent
backend/scripts/lib/gymOperationsSchema.js   new columns + indexes (SQLite & PG), imported by init-db.js and tests
```

### 5.2 How the four features talk without tangling

```
              routes/classes.js      routes/checkins.js
                     │                      │
                     ▼                      ▼
        classes/bookings.js         checkins/checkins.js ──► access/qrTokens.js
                     │                      │      └──────► access/ingest.js (existing: presence, DENIED log)
                     └───────┬──────────────┘
                             ▼
              eligibility/memberEligibility.js   (read-only composition point)
               │                 │                       │
               ▼                 ▼                       ▼
   membership coverage    branches/branchAccess.js   documents/documents.js#pendingGates
   (subscriptions +       (home branch, policy)      (required-for-booking / -check-in)
    membershipLifecycle)

Shared by all four (existing): manager/audit.js · enterprise/notifications.js · events.track ·
                              manager/permissions.js (staff gate) · utils/time.js · orgKind.js
```

**Rules:**
- Documents and branches **never import** booking or QR. Booking never imports QR.
- Booking and QR call **only** `memberEligibility`, plus shared infrastructure.
- **One optional one-way link** in Phase 3: a QR check-in may call `bookings.markAttendedFromCheckin()` to auto-mark a booked class at that branch. QR depends on booking, never the reverse.
- **No circular imports.** `memberEligibility` depends only on read functions.

**Eligibility contract** (one function, one place):

```js
checkEligibility(db, { orgId, clientId, branchId, day, purpose /* 'BOOKING' | 'CHECKIN' */ })
// → { ok, reasons: [code...], member, membership, branch }
//   codes: USER_INACTIVE, NOT_A_MEMBER, NO_MEMBERSHIP, MEMBERSHIP_NOT_STARTED,
//          MEMBERSHIP_EXPIRED, MEMBERSHIP_PAUSED, MEMBERSHIP_SUSPENDED,
//          MEMBERSHIP_CANCELLED, PAYMENT_PENDING, BRANCH_INACTIVE,
//          BRANCH_NOT_PERMITTED, DOCUMENTS_PENDING
```

- **Membership coverage** is one predicate: the membership started on or before `day`, its `end_date` plus the gym's `access_grace_days` is on or after `day`, and the lifecycle isn't blocking.
- `membershipSync.js` keeps its exact current behaviour.
- **One deliberate difference:** booking and QR also check the start date (a membership starting next week doesn't cover today) and treat `PENDING_PAYMENT` as not eligible, per D4.

### 5.3 Feature 2: Waivers and contracts (first; implemented as Phase 2 step 1)

**Tables (new, in `schema.sql`):**
| Table | Key columns | Integrity |
|---|---|---|
| `gym_documents` | org_id, kind (`WAIVER/CONTRACT/POLICY`), title, description, status (`ACTIVE/ARCHIVED`), requirement (`ALL_MEMBERS/ASSIGNED`), required_for_booking, required_for_checkin, renewal_months, branch_id, current_version_id | org-scoped |
| `gym_document_versions` | document_id, version_number, format (`TEXT/PDF`), body_text, file_key/name/size, content_sha256, status (`DRAFT/PUBLISHED/SUPERSEDED`), requires_resign, change_note, published_at/by | `UNIQUE(document_id, version_number)`; one open draft per document; **published content is immutable (DB trigger)** |
| `gym_document_assignments` | document_id, client_id, status (`ACTIVE/REMOVED`), due_on, assigned_by/at, removed_by/at | partial unique on ACTIVE (document_id, client_id) |
| `gym_document_signatures` | document_id, version_id, version_number, client_id, user_id, signer_name, signer_email, consent_text, content_sha256 (copied at signing), signature_image (optional drawn PNG), signed_at (server UTC), ip, user_agent, expires_at (fixed at signing), status (`VALID/SUPERSEDED/REVOKED`), evidence_sha256 | partial unique: one VALID per (document_id, client_id); **evidence columns immutable (DB trigger)**; only VALID → SUPERSEDED/REVOKED allowed |
| `gym_document_renewals` | document_id, client_id (NULL = everyone), requested_by/at, note | org-scoped, append-only |

**Flows:**
1. The owner creates a text template (draft v1), or uploads a PDF (≤ 3 MB, magic-byte checked, stored under `documents/<orgId>/…`).
2. The owner publishes. The version freezes and its SHA-256 is recorded. A *major* publish (`requires_resign`) supersedes earlier signatures, so everyone re-signs; a *minor* one doesn't.
3. The member sees what's required, reads the full text or PDF, and signs: typed full name, plus an explicit agree checkbox whose exact wording is stored.
4. The server records the evidence (version id + content hash + signer + time + IP + user agent) and computes `evidence_sha256` over the record.
5. Renewal: when `renewal_months` is set, the signature's `expires_at` is fixed at signing. Status is derived at read time by comparing it with now, so the item becomes "expired" with no scheduler. The owner can also send renewal requests (in-app notification); a signature older than the latest request reads as "re-sign requested".
6. **Downloads:** the original version file, and an **"Electronic acceptance record" PDF rendered on demand from DB rows** with pdfkit. That needs no storage and no new dependency (D6).
7. **Gates:** `pendingGates(clientId, purpose)` feeds the eligibility service.

**Security:**
- File downloads go only through the documents router, with org and role checks.
- `/uploads` explicitly refuses the `documents/` prefix (with a test).
- Rendered text is plain text, never HTML. That's the XSS defence.
- The upload body limit is raised **only** on that route.

### 5.4 Feature 1: Class booking (group first, personal training later)

**Tables (new):**
| Table | Key columns | Integrity |
|---|---|---|
| `class_types` | org_id, name, description, category, default_duration_min, default_capacity, color, status | org-scoped |
| `class_schedules` | class_type_id, branch_id, trainer_id, weekday, start_time (HH:MM local), duration_min, capacity, waitlist_capacity, booking_window_days, cancel_cutoff_min, valid_from/until, status | trainer and branch verified to be in-org |
| `class_sessions` | org_id, class_type_id, schedule_id (null = one-off), **kind** (`GROUP`; `PT` later), branch_id, trainer_id, starts_at/ends_at (UTC), local_date, capacity, booked_count, waitlist_capacity, waitlisted_count, status (`SCHEDULED/CANCELLED/COMPLETED`) | `UNIQUE(schedule_id, starts_at)` makes generation idempotent; `CHECK(booked_count <= capacity)` |
| `class_bookings` | session_id, client_id, user_id, status (`BOOKED/WAITLISTED/CANCELLED/LATE_CANCELLED/ATTENDED/NO_SHOW`), booked_at, promoted_at, cancelled_at/by/reason, attended_at, marked_by, source (`MEMBER/STAFF`), idempotency_key | **partial unique (session_id, client_id) WHERE status IN ('BOOKED','WAITLISTED','ATTENDED')** prevents double booking |

**Concurrency (works on both engines):**
1. Inside `db.tx`:
   `UPDATE class_sessions SET booked_count = booked_count + 1 WHERE id = ? AND org_id = ? AND status = 'SCHEDULED' AND booked_count < capacity`.
   On PG this takes a row lock, so concurrent bookers serialize and **cannot overbook**. `changes = 1` means a seat was taken.
2. Otherwise, the same pattern on `waitlisted_count < waitlist_capacity` gives a waitlist place, or a "full" error.
3. Insert the booking. A unique-index violation means the member is already booked: roll back and return **409**. An idempotency key makes a double-tap return the first result.
4. Overlap check: the member's other active bookings overlapping the time window are refused. On PG the client row is locked `FOR UPDATE` first, which serializes one member's parallel requests.
5. **Cancel:** in one tx, mark the booking cancelled, decrement the counter, **promote the earliest waitlisted member** (`ORDER BY booked_at, id`) and notify them. This is event-driven, so no scheduler is needed. After the cancel cutoff the status is `LATE_CANCELLED`, recorded with no penalty logic for now.

**Without a scheduler:** sessions are generated lazily for a rolling 28-day window, whenever a schedule is saved or a list is read (idempotent insert). Editing a schedule changes only future sessions that have no bookings; sessions with bookings stay and are flagged for the owner.

**Eligibility** runs at booking time (purpose BOOKING, day = the session's local date, branch = the session's branch). The member browse view shows ineligible classes with the reason ("Not included in your plan at this branch") rather than hiding them silently. That's configurable.

**Extensibility for personal training:** `class_sessions.kind` plus capacity 1 plus trainer as the resource means 1:1 appointments later reuse the same booking engine, without a parallel system.

### 5.5 Feature 4: Multi-location memberships

> **Numbering.** This plan numbers features in the order of §3. The build order approved later is 1 waivers and contracts, 2 class booking, **3 multi-location memberships**, 4 QR self-service, and the implementation record (§13) uses that order. As built, this section differs in a few places (the snapshot is a database trigger, plan rules have their own endpoint, transfers take effect when approved); see "Feature 3" in §13.

**Schema:**
| Change | Type | Default (keeps today's behaviour) |
|---|---|---|
| `clients.home_branch_id` | new column | NULL = unassigned |
| `packages.branch_access` (`ALL/HOME/SELECTED`) + `package_branches(package_id, branch_id, org_id)` | column + table | NULL = all branches |
| `subscriptions.branch_access` + `subscription_branches` | column + table (a snapshot taken when the membership is sold) | NULL = fall back to the plan, then to all branches |
| `branch_transfer_requests` | table: from/to branch, status `PENDING/APPROVED/REJECTED/CANCELLED`, reason, decided_by/at, effective_date | partial unique: one PENDING per member |

**Why `clients.home_branch_id` and not `gym_memberships.branch_id`:**
- Every member has a `clients` row.
- Not every member has a `gym_memberships` row (§3, F4).
- `gym_memberships` stays the staff and org relationship, which keeps org memberships separate from paid subscriptions, as you asked.

**Resolution (`branchAccess.permittedBranches`):**
1. Take the membership snapshot, falling back to the plan policy, then to ALL.
2. `HOME` means the member's home branch. If no home branch is set, it means all branches (D5), and the owner gets a "members without a home branch" list.
3. Inactive branches are never permitted.
4. Expired, paused or cancelled memberships are already handled by the eligibility membership check.

**Snapshot writing:** one function, `snapshotBranchAccess(tx, subscriptionId)`, is called from the 4 membership-creation sites. A missed site is harmless, because NULL falls back to the plan.

**Transfers:**
- A member requests a transfer, and the owner or manager approves or rejects it.
- Approval updates `home_branch_id`, writes an audit row and notifies the member.
- No new subscription is created. `TRANSFERRED` stays reserved for gym-to-gym exits (`gymExit.js`).

**Branch-wise views:** members by home branch, active memberships, check-ins (`access_events` by branch) and bookings by branch.

### 5.6 Feature 3: QR self-service

> **Numbering.** Built fourth, as "Feature 4" in §13. As built, this section differs in a few places (no `qr` access provider row, no `expected_exit_at`, an entrance code used once per member, a 120 s decision window for staff); see "Feature 4" in §13.

**Token** (`services/access/qrTokens.js`):

```
SKQ1.<base64url(payload)>.<base64url(HMAC-SHA256)>
payload = { p: 'MEMBER_CRED' | 'GYM_CHECKIN', o: orgId, b?: branchId, s?: clientId, j: jti(96-bit), i: iat, e: exp }
key     = HMAC(JWT_SECRET, 'sk-os/qr/v1/' + purpose)   // domain-separated from JWTs and from trainer QR
```

- **Member credential:** 45 s TTL. The member app refreshes it every 30 s, so a screenshot is useless within seconds.
- **Replay:** `qr_token_uses(jti PRIMARY KEY, org_id, purpose, client_id, used_at, expires_at)`. Admit and deny consume the jti, and a second use is refused as `QR_REPLAYED`.
- **Kiosk "gym check-in" code** (for member self check-in): 60 s TTL, per branch, shown on an owner or manager screen. It's reusable within its TTL, but the member is authenticated, and a second check-in while a session is open is a no-op (presence `duplicate_entry`).
- **Clock-skew leeway:** 5 s.
- **Cross-purpose and cross-org checks:** a trainer token, an enrollment payload or a token from another gym is refused with a specific reason.

**Flows:**
| Actor | Flow |
|---|---|
| Member | **Check-in screen:** rotating credential QR, membership validity, home and permitted branches, recent check-ins, a "Scan gym code" button (`QrScanner`) |
| Manager / owner | **CheckIn page → Scan:** `POST /checkins/verify` (read-only) shows the photo, name, membership, branch permission and pending documents. **Admit** (`/checkins/admit`), **Deny** (`/checkins/deny`, with reason), or **Override & admit** (separate permission, reason required, audited) |
| Owner | Daily check-ins, failed attempts, live occupancy per branch, QR settings, kiosk code |

**Recording (reusing access infrastructure, not parallel tables):**
1. The daily `attendance` row is upserted, the same row the desk check-in writes. So the manager's check-in list, reports and follow-ups see QR check-ins too.
2. `ingestAccessEvent(...)` is called with a **built-in `qr` access provider** (registered in the existing provider registry and created when the owner enables QR) plus the pre-resolved member identity and branch. That gives presence sessions per branch, live occupancy, a DENIED event log for failed attempts, and the existing Access Control screens, with no new log tables (D3).
3. **Entry-only accuracy:** QR entries set `expected_exit_at = entered_at + visit length` (a new setting, default 90 min) on the presence session. Occupancy counts only sessions not yet past `expected_exit_at`, and the existing stale-session sweep closes them as `estimated` whenever a tick runs. An optional member "Check out" button records a real exit.

---

## 6. Permission matrix (server-enforced; the UI only hides)

**New Manager Portal permission keys** (added to `PERMISSION_CATALOGUE`, owner-grantable):

| Key | What it grants |
|---|---|
| `classes.manage` | Class types and schedules |
| `bookings.manage` | Rosters, bookings for members, attendance |
| `documents.view` | Document status and downloads |
| `documents.manage` | Creating, publishing and assigning documents |
| `checkin.override` | Admitting an ineligible member |
| `branches.transfers` | Home branch and transfer requests |

Existing `checkin.record` / `attendance.view` / `plans.manage` / `dashboard.view` are reused.

| Action | Owner | Manager | Trainer | Member | Super Admin |
|---|---|---|---|---|---|
| Create/edit class types & schedules, cancel sessions | ✓ | `classes.manage` | — | — | — |
| View roster / mark attendance | ✓ | `bookings.manage` | own sessions only | — | — |
| Book / cancel on a member's behalf | ✓ | `bookings.manage` | — | — | — |
| Browse, book, cancel own, join waitlist, history | — | — | — | ✓ (eligibility enforced) | — |
| Create/upload/publish/assign documents, request renewals | ✓ | `documents.manage` | — | — | — |
| View signed/pending status, download records | ✓ | `documents.view` | — | own only | — |
| Read & sign own required documents | — | — | — | ✓ | — |
| Show QR credential, self check-in, own history | — | — | — | ✓ | — |
| Scan member QR, admit eligible, deny | ✓ | `checkin.record` | — | — | — |
| Admit an ineligible member (override) | ✓ | `checkin.override` | — | — | — |
| Daily check-ins, failed attempts, occupancy | ✓ | `attendance.view` | — | — | — |
| QR settings | ✓ | — | — | — | — |
| Kiosk check-in code | ✓ | `checkin.record` | — | — | — |
| Create/edit/deactivate branches | ✓ | — | — | — | — |
| Plan branch-access policy | ✓ | `plans.manage` | — | — | — |
| Set home branch, approve/reject transfers | ✓ | `branches.transfers` | — | — | — |
| Branch-wise overview | ✓ | `dashboard.view` | — | — | — |
| See home/permitted branches, request transfer | — | — | — | ✓ | — |

- **Super Admin** gets no access through these routes. That matches the Manager Portal; the platform console is unchanged.
- **Independent members** (`orgKind`) are refused with `no_gym`.
- **Implementation:** two reusable middlewares in `backend/src/permissions.js`, built on the existing `resolvePortalAccess`: `requirePortalAccess(db)` (owner or manager of this gym, same 403 as the Manager Portal) and `requirePortalPermission(...keys)` (any one key). Feature 1 uses them; later features reuse them. Trainer access is checked in the service (trainer = session instructor). `manager.js` itself is not refactored.
- **Defaults (D7):** only `documents.view` is added to the default manager set. It reaches managers whose permissions were never customised (stored as NULL). Managers with a stored list keep exactly that list until the owner changes it.

---

## 7. Database and migration plan

1. **New tables** go in `database/schema.sql` (`CREATE TABLE IF NOT EXISTS`, portable types):
   - `gym_documents`, `gym_document_versions`, `gym_document_assignments`, `gym_document_signatures`
   - `class_types`, `class_schedules`, `class_sessions`, `class_bookings`
   - `package_branches`, `subscription_branches`, `branch_transfer_requests`
   - `qr_token_uses`

   Every table has `org_id` with an FK and `ON DELETE CASCADE`, FKs to parents, and indexes on `(org_id, …)` query paths.
2. **New columns** go in `backend/scripts/lib/gymOperationsSchema.js` (same shape as `managerPortalSchema.js`), applied by `init-db.js` on SQLite and PG and imported by tests:
   - `clients.home_branch_id`
   - `packages.branch_access`, `subscriptions.branch_access`
   - `gym_presence_sessions.expected_exit_at`
   - `gym_settings.qr_checkin_enabled`, `qr_self_checkin_enabled`, `qr_visit_minutes`

   All are nullable or defaulted.
3. **RLS:** every new table is added to a `tenant_isolation` block in `database/rls.sql`. A PG test confirms cross-org reads are blocked inside `db.tx({orgId})`.
4. **No backfills, no rewrites, no drops.** NULL means today's behaviour everywhere.
5. **No widening of existing CHECK constraints** (D9), which avoids the fragile SQLite schema-edit path behind the one baseline failure.
6. **Idempotency:** running `init-db` twice is a no-op, verified on SQLite and PG. The upgrade path is tested against a database built from the *current* `schema.sql`.
7. **Production:** no data is touched by hand. Deploy order is migrate (`npm run db:init` with `PG_ADMIN_URL`), then deploy code. The code also tolerates a missing column (fail-open reads), so order mistakes don't take the app down.

---

## 8. Frontend integration plan

| Workspace | Where | What |
|---|---|---|
| Owner (`/app/trainer`) | `workspaceNav.js` → **Front desk** hub | + **Classes** (week schedule, class types, session drawer with roster and attendance), + **QR check-ins** (today, failed attempts, occupancy by branch, kiosk code) |
| | **Members** hub | + **Documents** (templates, versions, publish, assignment, signed/pending table, downloads) |
| | **Settings** hub | + **Branches** (create/edit/deactivate, members without a home branch, transfer requests) |
| Trainer (`/app/trainer`) | trainer tabs | + **My classes** (own sessions, roster, mark attendance) |
| Manager Portal (`/manager`) | `ManagerLayout` nav + `ManagerRoutes` | + **Classes** (today's sessions, book member, roster), + **Documents** (status; manage if permitted). **CheckIn** gets a **Scan QR** button with a result card. **MemberDetail** gets Documents, Home branch and Bookings sections. **Plans** gets a branch-access field |
| Member (`/app/client`) | profile menu + Home cards | + **Classes** (browse with filters for date, time of day, trainer and branch; book, waitlist, cancel; upcoming and past), + **Check-in** (rotating QR, validity, history, scan gym code), + **Documents** (read and sign, signed copies). **Membership** gets home branch, permitted branches and transfer request. **Home** gets "Next class" and "1 document needs your signature" cards |

**Build rules:**
- Shared components go in `components/classes/`, `components/documents/`, `components/checkin/`, `components/branches/`, so owner and manager screens reuse them instead of duplicating pages.
- Use existing `UI.jsx` primitives and tokens only.
- Every screen has loading, error, empty and success states, plus field-level validation messages.
- Layouts are mobile-first, and every action button is wired.
- All routes are **lazy**. CSS lives in route-level files only, because of the bundle budget.
- Screens are hidden for independent members and for staff without the permission.

---

## 9. Testing plan

| Layer | Tests (node:test unless noted) | Engines |
|---|---|---|
| Unit rules | eligibility codes; branch policy resolution; booking window/cutoff; token sign/verify/expiry/purpose/tamper; document hash and versioning rules; `zonedTimeToUtc` (incl. non-IST zones) | — |
| Route integration | every endpoint × role (owner, manager with/without key, trainer, member, other gym's owner); validation 422s; 404 for foreign ids | SQLite + PG |
| Cross-tenant | gym A staff/member cannot read or write gym B classes, documents, signatures, branches, check-ins, tokens | SQLite + PG (+ RLS inside tx) |
| Booking concurrency | 25 parallel bookings on capacity 5 / waitlist 5 → exactly 5 BOOKED + 5 WAITLISTED + 15 FULL; a member's double-tap → one booking; cancel → exactly one promotion | **real pooled PG** (`pgPoolDb`) |
| QR security | replay, expired, tampered, wrong purpose (trainer/enrollment token), wrong org, wrong branch, ineligible, override needs permission + reason; trainer QR and enrollment suites unchanged | SQLite + PG |
| Migrations | fresh init; upgrade from current schema; double-run idempotent; `db-check` recognises new tables | SQLite + PG |
| Regression | full backend `npm test`; PG suites from CI; frontend vitest; `vite build`; `check:bundle` | — |
| E2E (Playwright) | owner creates class, member books, waitlist promotion; owner publishes waiver, member signs, record downloads; member credential renders, manager scan/admit (token injected); branch-restricted plan blocks booking elsewhere | Chrome |

**CI:** the new PG suites are added to `.github/workflows/test.yml` next to the existing ones.

**Reporting rule:** I report actual counts against the baseline in §1, and never claim a pass I didn't see.

---

## 10. Implementation order and slicing (Phase 2)

Each feature lands as **3–4 small commits**:
1. Schema + service + unit tests
2. Routes + permissions + integration tests
3. Staff UI
4. Member UI + e2e

Each feature is tested before the next starts.

| Order | Feature | Depends on |
|---|---|---|
| 1 | Waivers & contracts | storage (PDF), audit, notifications |
| 2 | Class booking | eligibility (membership + documents gate) |
| 3 | Multi-location | adds the branch gate into eligibility; booking picks it up with no booking-code change |
| 4 | QR self-service | eligibility (all gates), access ingest, `qr` provider |
| Phase 3 | Integration | QR → auto-mark booked class; desk check-in shows pending documents; dashboards |

The approved plan goes into `docs/GYM_OPERATIONS.md` in the first commit, so the team has it in the repo.

---

## 11. Confirmed decisions (approved 2026-12-12)

| # | Decision | Confirmed |
|---|---|---|
| D1 | QR flows | **Both.** Staff scan the member's personal QR, and members can scan the gym's rotating QR to self check-in. **The self-service kiosk stays disabled until the owner enables it.** |
| D2 | Staff scan outcome | **Show the validation result; staff must tap Admit.** No auto-admit. Deny and override are explicit. |
| D3 | Where QR check-ins are recorded | **Both** the existing daily `attendance` row and the door-access engine (built-in `qr` provider: presence, occupancy, DENIED log), following the existing data model and **never writing duplicate records**. |
| D4 | Membership rule for booking/QR | Booking and QR check-in **reject `PENDING_PAYMENT`**. **Physical door-access behaviour is unchanged.** The resulting inconsistency is documented in §3 for a separate decision. |
| D5 | Turning on branches for an existing gym | Recommended defaults (plan without a policy = all branches; member without a home branch = unrestricted until assigned), **preserving existing gym behaviour during migration: no member unexpectedly gains or loses branch access.** |
| D6 | Signed document output | **Signature-record PDF generated from stored DB records** with the existing `pdfkit`. No new PDF library unless genuinely required and separately approved. |
| D7 | Default manager permissions | Recommended least-privilege defaults. **On:** `bookings.manage`, `documents.view`. **Off:** `classes.manage`, `documents.manage`, `checkin.override`, `branches.transfers`. |
| D8 | Trainer QR code | **`routes/attendance.js` trainer QR is preserved unchanged.** Not modified or replaced. |
| D9 | `access_events.source` for QR | **Reuse the existing `'manual'` source** with the `qr` provider id. No CHECK-constraint change. |
| D10 | PDF uploads | **3 MB limit enforced. Production PDF storage uses S3** (`STORAGE_DRIVER=s3`). **Text waivers and signature records work without S3.** |

---

## 12. Shared contracts that will change (`docs/TEAM-CONTRACT.md` entries)

Each gets an OLD/NEW/WHY/IMPACT block when implemented. All are **additive**; no existing response field changes meaning.

1. `ingestAccessEvent()` gets an optional pre-resolved identity (`{ userId, clientId }`). The default path is unchanged.
2. Manager `POST/PATCH /api/manager/plans` and admin `POST /api/admin/packages` get optional `branchAccess` / `branchIds`. GET responses gain those fields.
3. `PERMISSION_CATALOGUE` gets 6 new keys (D7 defaults).
4. `gym_presence_sessions.expected_exit_at` changes occupancy counting for entry-only sources. Hardware sessions are unaffected (NULL).
5. A `qr` adapter is added to the access provider registry. It appears in the owner's Access Control provider list once QR is enabled.
6. New route prefixes: `/api/classes`, `/api/documents` (done, Feature 1: TEAM-CONTRACT §5.2), `/api/checkins`, `/api/branches` (`admin.js` branch endpoints stay as they are).

---

---

## 13. Implementation record

Filled in as each feature is completed. Each entry lists files, migrations, APIs and screens, tests and results, and known limitations.

### Feature 1: digital waivers and contracts (completed 2026-12-12)

**Model.** A document (waiver, contract or policy) has numbered versions. A version is a draft until published; once published its content is frozen, and publishing the next one marks it superseded. Members sign the current version. A signature stores the typed name, the exact consent sentence, the SHA-256 of the content, an optional drawn signature (PNG), the time, IP and device, the expiry (fixed at signing from the renewal period), and a SHA-256 over all of that (`evidence_sha256`). Database triggers refuse any change to that evidence and any status move other than VALID → SUPERSEDED/REVOKED. A partial unique index allows one VALID signature per member and document, so concurrent taps record one signature.

**Member status** is computed, never stored: PENDING (never signed), OUTDATED (a version that asks for re-signing was published, or the gym requested renewal), EXPIRED (past `expires_at`), SIGNED. A new version published as a "minor correction" (`requires_resign = false`) keeps existing signatures valid. Who it applies to: every active member, or only assigned members.

**Migrations.** Additive only: five tables (`gym_documents`, `gym_document_versions`, `gym_document_assignments`, `gym_document_signatures`, `gym_document_renewals`), their indexes, two guard triggers per dialect, and RLS `tenant_isolation` policies. Applied by `init-db.js` through `backend/scripts/lib/gymOperationsSchema.js`; idempotent; rollback SQL is exported from the same module and tested. `db-check` requires the new tables.

**APIs.** `/api/documents`; the route list is in `docs/TEAM-CONTRACT.md` §5.2. Staff routes need Manager Portal access plus `documents.view` (read) or `documents.manage` (write). Member routes need a CLIENT account on the gym's member list. Independent members get `{ enabled: false, reason: 'no_gym' }`. PDFs (originals and records) are served with `Cache-Control: no-store`; `/uploads/documents/*` always answers 404.

**Screens.**
- Manager Portal: Documents (list, create with draft or publish), a document's page (members by status with search, assign, remove, ask to sign again; versions with edit, publish with or without re-signing, delete draft; settings, archive, restore), the acceptance record dialog (evidence, integrity check, record PDF, revoke with reason), and a Documents card on each member's page.
- Member app: Documents (to sign, signed, full history with downloadable copies) and Read and sign. Text documents must be scrolled to the end and PDFs downloaded before the form unlocks. The member types their full name, ticks the exact consent sentence, and can optionally draw a signature. If the gym publishes a new version mid-signing, the server refuses with 409 `version_changed` and the new version loads.

**Tests.**
- `backend/test/gymDocuments.test.js` (25 tests: unit, schema and triggers, migration twice, rollback, routes, permissions, tenant isolation, PDFs; plus PostgreSQL concurrency and RLS).
- `frontend/test/gymDocuments.test.jsx` (20).
- `frontend/e2e/documents.spec.js`: the full journey in a real browser, with axe WCAG 2.2 AA scans of four screens.

**Deploy notes.**
- Run `npm run db:init` against the production database before deploying, or `db-check` blocks the build.
- Uploading PDF documents needs S3 (`storage.js`); local disk is refused in production. Text documents and signature records need no storage.

**Known limitations.**
- The record PDF uses pdfkit's built-in fonts (WinAnsi). Characters outside it (for example Devanagari) print as "?" and the PDF says so; the on-screen text and stored record are unaffected.
- **Branch on a document** *(updated after Feature 4)*: who must sign is always gym-wide (set by "Who must sign it"). The branch only narrows the two signing gates: a document tied to a branch and marked "Must be signed before booking a class" or "…before checking in with a QR code" blocks booking or QR check-in **at that branch only**; a whole-gym document blocks them at every branch (`pendingGates`, tested in `gymDocuments.test.js` "gates for booking and check-in…").
- *(Updated after Feature 4.)* `required_for_checkin` is enforced by QR self-service check-in: the setting "Must be signed before checking in with a QR code" makes the shared eligibility service (purpose CHECKIN, via `pendingGates()`) refuse a QR check-in, by member pass at the desk or by the entrance code, until the member has signed the current version; the reason names the document. Staff with `checkin.override` can still admit with a written reason (audited). It does not affect the desk's manual check-in, biometric or door access. `required_for_booking` is used by class booking in the same way (Feature 2 below).
- `expires_at` is fixed at signing. Changing a document's renewal period later does not move existing expiries.
- Deleting a member deletes their signatures with them (`ON DELETE CASCADE`, as for the rest of their data); deactivating keeps everything.
- The integrity check proves the stored record is unchanged since signing. It cannot prove an uploaded PDF in S3 is unchanged without re-reading it; the stored hash is what is compared.
- Assigning members uses the member search, which needs `members.view`.
- PENDING_PAYMENT inconsistency (D4) is documented in §3 and unchanged.

### Feature 2: appointment and class booking (completed 2026-12-13)

**Model.** A *class type* (Spin, Yoga…) has a usual length and number of places. A *timetable entry* (`class_schedules`) repeats it weekly at a local time, with a coach, places, waitlist places, a booking window and a free-cancellation cutoff. *Sessions* (`class_sessions`) are the bookable occurrences: generated from the timetable, or added one-off. A one-off session can be a group class or a **personal training appointment** (`kind = 'PT'`: one place, no waitlist, a coach required, and the coach cannot be double-booked). *Bookings* (`class_bookings`) move BOOKED/WAITLISTED → CANCELLED, LATE_CANCELLED, ATTENDED or NO_SHOW.

**Rules.**
- **Capacity.** Taking a place is one conditional update (`booked_count < capacity`), falling back to the waitlist (`waitlisted_count < waitlist_capacity`), or 409 `full`. CHECK constraints make overbooking impossible even for a bug.
- **One booking per member per class.** A partial unique index covers BOOKED, WAITLISTED, ATTENDED and NO_SHOW. A second tap returns the first booking (200, `alreadyBooked`) instead of an error. A member cannot hold two classes that overlap (409 `overlap`).
- **Concurrency.** On PostgreSQL a booking locks the member row and then the session row, always in that order, so one member's parallel taps and many members' race for the last place both serialise. SQLite has one writer, so each transaction is atomic.
- **Waitlist.** When a place frees up (cancellation, more places), the first in line is booked automatically and told in the app. A waitlisted member who can no longer book (membership ended, overlap) is skipped but keeps their place.
- **Cancellation.** Free until the cutoff, then recorded as LATE_CANCELLED (recorded only, no penalty). Staff can waive "late". Nobody can cancel once the class has started or once attendance is recorded.
- **Booking window.** Members can book from N days before; staff are exempt.
- **Attendance.** The coach (own classes only) or the desk marks Attended from an hour before the class, and No-show once it has started. Undo is allowed.
- **Eligibility** (`services/eligibility/memberEligibility.js`) is evaluated at booking time and for each class the member browses, so a class that cannot be booked shows why. It reuses the door's membership rule: end date plus `access_grace_days`, paused, suspended, cancelled. It also refuses PENDING_PAYMENT (D4), an inactive account and documents marked "Must be signed before booking a class". The door rule itself is unchanged. Feature 4 adds the branch gate here.
- **Timetable edits.** A change that does not move the class (places, coach, rules) applies to future sessions in place; places never drop below those booked, and extra places promote the waitlist. A move (weekday, time, length, branch) deletes the future sessions nobody booked and regenerates them; sessions with bookings keep their time and are listed back to the owner. Ending a timetable entry works the same way.
- **No scheduler.** Sessions are generated on read and when a timetable entry is saved, idempotently (`UNIQUE(schedule_id, local_date)`), up to 90 days ahead. Times are stored in UTC from the gym's (or branch's) local time, and they stay correct across daylight saving.

**Migrations.** Additive only: four tables, their indexes and RLS `tenant_isolation` policies, applied by `init-db.js` through `gymOperationsSchema.js` (`CLASS_BOOKING_TABLES`, `CLASS_BOOKING_ROLLBACK`); idempotent; rollback tested. `db-check` requires the new tables.

**APIs.** `/api/classes`; the route list is in `docs/TEAM-CONTRACT.md` §5.3.
- Members: a CLIENT account on the gym's member list. Independent members get `{ enabled: false, reason: 'no_gym' }`.
- Coaches: TRAINER at a gym, own classes only (another coach's class is 404).
- Staff need Manager Portal access plus `bookings.manage` (book, cancel, attendance; on by default for managers) or `classes.manage` (class types, timetable, sessions; off by default, D7). Either one lets staff see the week.
- Staff bookings, staff cancellations and attendance are audited in `gym_audit_logs`. Notices are sent after commit.
- Rate limits: 30 booking requests and 60 writes per minute.

**Screens.**
- **Manager Portal** (nav: Front desk → Classes):
  - Week: a rolling seven days, coach filter, add a class.
  - Timetable: by weekday; edit, or end with a confirmation that lists the booked sessions it kept.
  - Class types: create, edit, archive, restore.
  - A class's page: details, booked, waitlist with positions, and cancelled. Book a member (the refusal shows the reason), cancel a booking (with waive-late inside the cutoff), mark attendance, edit, and cancel the class with a reason members see.
  - A Classes card on each member's page: upcoming classes, history, and late-cancel and no-show counts.
- **Member app** (profile menu → Classes, gym members only): book a class (14-day strip, class filter, Book / Join waitlist, and the reason a class cannot be booked with a link to fix it: sign the document or see the membership) and My bookings (upcoming with waitlist position, history). Cancelling inside the cutoff warns that it counts as late.
- **Coach workspace** (More → My classes): their classes for 14 days, with the roster and attendance. An owner opening it is sent to the Manager Portal's Classes.
- **Documents:** the settings form gains "Must be signed before booking a class".

**Tests and results** (2026-12-13):
- `backend/test/classes.test.js`: 30 tests (unit, schema constraints, migration and rollback, timetable generation across DST, timetable edits, cutoff, waitlist skip, routes, permission matrix, tenant isolation, eligibility, booking window, PT, coach, independent org, demo reset). PostgreSQL-only: 25 members racing for 5 places + 5 waitlist places, ten simultaneous taps by one member, simultaneous cancels promoting the waitlist, concurrent timetable generation, and RLS under a role without BYPASSRLS. SQLite: 25 pass, 5 skipped (PostgreSQL-only). PostgreSQL 16: 30 pass.
- Mutation check: removing the member row lock makes "ten simultaneous taps" fail, so the test proves the lock.
- `frontend/test/classes.test.jsx`: 18 tests.
- `frontend/e2e/classes.spec.js`: owner adds a class type and a class; the member is refused with the reason; the owner renews through the existing Renew flow; the member books, cancels late and rebooks; the coach marks attendance; the owner sees the roster and history. Seven axe WCAG 2.2 AA scans. A second test checks that a member is kept out of the staff screens and the API.

**Deploy notes.** Run `npm run db:init` against the production database before deploying, or `db-check` blocks the build. No new environment variables, dependencies or scheduler.

**Known limitations.**
- Class attendance is recorded on the booking only, and **staff mark it** (Attended / No-show on the class roster). It does not write the gym `attendance` table or the access engine. *(Updated after Feature 4.)* QR check-in records gym entry (the day's `attendance` row and an access event, D3) but **does not mark a booked class as attended**; the optional link planned in §5.2 and §10 (Phase 3) was not built.
- No penalties for late cancels or no-shows (they are counted and shown to staff); no recurring bookings ("every Tuesday"); no payment per class (booking needs a current membership); no reminders before class (notifications are in-app and event-driven; there is no scheduler).
- The branch on a class is used for its time zone and shown to members; branch-level booking rules arrive with Feature 4.
- A timetable entry's sessions keep their own copy of places and rules once generated; editing a class type's defaults does not change existing timetable entries.
- Owners manage classes in the Manager Portal; the owner workspace hubs are unchanged.
- In the e2e demo data most seeded memberships have already ended (the seed dates them in the past), so the browser test renews the member first. The seed is unchanged.

**Differences from the approved plan (§5.4), and why.**
- Generation idempotency uses `UNIQUE(schedule_id, local_date)`, not `(schedule_id, starts_at)`. A weekly entry has at most one session per date, and this stays unique when the time moves or across DST.
- The one-booking index also covers NO_SHOW, so a no-show cannot rebook the same class.
- A duplicate tap returns the existing booking (200) instead of 409, and needs no idempotency key; the column was not added.
- Sessions are generated up to 90 days ahead on read (the plan said 28), so the booking window can be up to 60 days.
- Personal training appointments (`kind = 'PT'`) are included now in their minimal form (one-off 1:1 sessions), as the plan's extension point described.
- Sessions have no COMPLETED status: past/future is read from the time, so nothing needs to flip it without a scheduler.

### Feature 3: multi-location memberships (completed 2026-12-13)

Planned in §5.5 as "Feature 4"; built third. Decisions approved for this feature on 2026-12-13 (named F3-D1 to F3-D4 here so they are not confused with §11):

| # | Decision |
|---|---|
| F3-D1 | Changing a plan's branch rule applies to **new** memberships. Current memberships change only when the owner chooses "Apply to current members", which shows the number of members affected and is audited. |
| F3-D2 | Managers can be limited to some branches. A limit covers branch-owned work only: branch details, home-branch changes, classes, bookings (and check-ins, Feature 4). Members, memberships, payments, plans and documents stay gym-wide. |
| F3-D3 | Biometric and physical door access, the access-control engine and the trainer QR are unchanged. |
| F3-D4 | A member asks to change home branch; an authorised manager or the owner approves or rejects. A member never changes it directly. |

**Model.**
- **Branches** (existing `branches` table): name, address, phone, time zone, open or closed. Created and edited in the Manager Portal; `admin.js` create and open/close now call the same service.
- **Plan rule** (`packages.branch_access` + `package_branches`): ALL, HOME (the member's home branch) or SELECTED (one or several branches). NULL = never configured = every branch (D5).
- **Membership rule** (`subscriptions.branch_access` + `subscription_branches`): a copy of the plan's rule made when the membership is inserted, by a database trigger (`trg_sub_branch_snapshot`), so every sale path saves it, including ones outside the Manager Portal. A plan with no rule saves ALL explicitly. A second trigger (`trg_sub_branch_guard`) refuses to clear a saved rule back to NULL. Memberships sold before the migration keep NULL = every branch; nothing is backfilled.
- **Home branch** (`clients.home_branch_id`). NULL = none yet.
- **Change requests** (`branch_transfer_requests`): PENDING → APPROVED, REJECTED or CANCELLED (withdrawn). A partial unique index allows one pending request per member. Approval moves the home branch at once; no new membership is created.
- **Manager branch limits** (`manager_branch_scopes`): no rows = every branch, which is every manager before this feature.

**Rules.**
- **Where a member may train** is answered in one place, the Feature 2 eligibility service (`services/eligibility/memberEligibility.js`); `services/branches/branchAccess.js` only interprets rules. A member may use a branch when **at least one membership valid that day** permits it. Expired, paused, cancelled or unpaid memberships add nothing. Closed branches are never permitted.
- **HOME and SELECTED** are enforced the same way: a refusal is `BRANCH_NOT_INCLUDED` and names the branches that are included.
- **No home branch yet on a home-branch plan:** every open branch until one is set (D5). The member's card asks them to choose one, staff see "Every branch until a home branch is set", and the member is listed under Branches → Home branches. The desk cannot sell a home-branch plan without choosing a home branch (422 `home_branch_required`), so this arises from online sales and from "apply to current members".
- **Gyms with no branches** and classes with no branch: no branch check at all, exactly as before.
- **Selling at the desk** saves the plan's current rule. A sale can set a member's **first** home branch; moving an existing one needs `branches.transfers` (403 `home_branch_change_forbidden`), so a sale is not a back door. If the sale is refused, the home-branch change rolls back with it.
- **Renewals:** a desk renewal is a new membership and takes the plan's current rule; an online renewal extends the existing membership and keeps its rule.
- **Home-branch changes by staff** need the manager's limit to cover both the old and the new branch; approving a member's request needs it to cover the requested branch.
- **Class types** and classes with no branch are whole-gym: a branch-limited manager can book members into them but cannot create or change them.
- **Closing a branch** first shows the impact: members with it as home branch, plans that list it, upcoming classes and their bookings, timetable entries, pending change requests, and managers limited to it. Nothing is cancelled; members cannot book there or choose it while it is closed. Reopening restores it.
- **Audit:** branch create/edit/open/close, plan rule changes, apply to current members (with every membership's rule before), manager limits, home-branch changes, and request decisions all write `gym_audit_logs`.
- **Notifications** (in-app): `home_branch_request` to the owner and the managers who can decide it; `home_branch_changed` and `home_branch_request_rejected` to the member. Each carries `data.link` to the screen that handles it.

**Migrations.** Additive only: four tables, three nullable columns, two triggers per dialect, indexes and RLS `tenant_isolation` policies, applied by `init-db.js` through `gymOperationsSchema.js`; idempotent; rollback exported and tested. `db-check` requires the tables and columns. The legacy `users.branch_id` and `gym_memberships.branch_id` columns are not used and are unchanged.

**APIs.** `/api/branches`; the route list and every changed response are in `docs/TEAM-CONTRACT.md` §5.4. Staff routes need Manager Portal access plus `branches.manage` (branch details) or `branches.transfers` (home branches and requests); both are off by default (D7). Plan rules, time zones and manager limits are owner-only. Members need a CLIENT account on the gym's member list; independent members get `{ enabled: false, reason: 'no_gym' }`. Every write is rate-limited and validated with zod; every query is parameterised and filtered by `org_id`, with RLS behind it on PostgreSQL.

**Screens.**
- **Manager Portal → Branches** (Admin section; owner, or a manager with a branch permission). Tabs:
  - **Branches:** list with home members and upcoming classes; add, edit; close with impact; reopen.
  - **Home branches:** members without one, the members whose plan needs one listed first, with bulk assignment.
  - **Change requests:** waiting, approved, rejected; approve or reject with a note to the member.
- **Plans:** a Branches column. The owner sets a plan's rule, then chooses "Apply to N current members" or "Keep current members as they are".
- **Register and Sell:** a "Covers:" line, and a Home branch field. It is required for a home-branch plan, and read-only once the member has one.
- **A member's page:** a Branches card showing the home branch (Change, with permission), where they can train today, each membership's rule, and a pending request with approve and reject.
- **Members:** a Home branch filter, including "No home branch".
- **Staff:** each manager's branches; the owner limits them.
- **Classes:** a branch filter on the week; class forms offer only the manager's branches.
- **Member app → Membership:** a "Where you can train" card showing the home branch and today's branches. It lets the member ask to change, or ask for a first home branch, with a reason, withdraw a request, and see the last decision. **Book a class:** a branch filter, and a refusal for a branch the plan does not include links to that card.
- A gym with no branches sees none of this.

**Tests and results** (2026-12-13):
- `backend/test/branches.test.js`: 33 tests. They cover:
  - pure rules;
  - migration (twice) and rollback;
  - the sale snapshot and its guard;
  - branches, limits and plan rules;
  - F3-D1 apply to current members;
  - eligibility for single-branch and no-branch gyms, HOME versus SELECTED, combining memberships, and booking through Feature 2;
  - home branches, bulk assignment, requests and decisions;
  - identical eligibility for every existing member before the migration, after it, and after branches are configured;
  - routes: the permission matrix, member routes, class limits, desk sales on every sale path, portal fields, `admin.js`, and an unmigrated database.

  The PostgreSQL-only tests cover:
  - ten simultaneous requests leave one pending, and of simultaneous decisions exactly one wins;
  - a sale racing a rule change saves one whole rule;
  - RLS on the four tables under a role without BYPASSRLS.

  Results: SQLite 30 pass, 3 skipped (PostgreSQL-only). PostgreSQL 16: 33 pass.
- `frontend/test/branches.test.jsx`: 26 tests.
- `frontend/e2e/branches.spec.js`: the owner adds two branches and a home-branch plan, registers a member (the home branch is asked for), and sees the member's card. A member asks to move and the owner approves with a note. The member sees the change, and the owner filters members by home branch and closes then reopens a branch after seeing its impact. Nine axe WCAG 2.2 AA scans.

**Deploy notes.**
- Run `npm run db:init` against the production database before deploying, or `db-check` blocks the build.
- No new environment variables, dependencies or scheduler.
- Nothing changes for a gym until it adds branches and sets plan rules.

**Known limitations.**
- **Door hardware is not branch-aware (F3-D3).** A member can still enter any branch's door that the access engine admits. Branch rules apply to class booking, and to QR check-in, which asks the same service (Feature 4).
- **No branch reports yet** (check-ins or revenue by branch); `access_events` are unchanged. Members can be filtered by home branch, and classes by branch.
- **No effective date on a change request:** approval moves the home branch at once.
- **Notifications are in-app only,** as elsewhere.
- **"Apply to current members" applies the whole rule;** it does not pick individual members.
- **A branch's time zone** is used for its classes, as in Feature 2. Changing it does not move classes already generated.

**Differences from the approved plan (§5.5, §12), and why.**
- **Snapshot.** The plan described a function called from the four sale sites, with NULL falling back to the plan. It is a database trigger, so no sale path, current or future, can skip it (approval requirement 5). NULL now means "sold before this feature, every branch" and never falls back to the plan, so a later rule change cannot reach existing members (F3-D1, requirement 2).
- **Plan rules have their own owner-only endpoint** (`PUT /api/branches/plans/:id/access`). `/api/manager/plans` and `/api/admin/packages` do not take `branchAccess`/`branchIds` (§12 item 2). This keeps the plan routes unchanged and puts the D1 preview next to the rule. `GET /api/manager/plans` gains `branchAccess`.
- **`admin.js` branch create and open/close** keep their request and response shapes but now go through the branch service. They can therefore answer 409 `branch_name_taken` and 422 `invalid_timezone` (§12 item 6 said "stay as they are").
- **`effective_date` on change requests** was not added (see limitations).

### Feature 4: QR self-service check-in (completed 2026-12-16)

Planned in §5.6 as "Feature 3"; built fourth. Decisions that apply: D1 (both flows; member self check-in off until the owner turns it on), D2 (staff see the result and tap Admit; nothing is admitted automatically), D3 (one access event plus the day's attendance row, never twice), D4 (unpaid memberships are refused at QR check-in; the door rule is unchanged), D5, D7 (`checkin.override` off by default), D8 (trainer QR unchanged), D9 (`access_events.source = 'manual'`, no CHECK change), §12 item 1 (optional identity on `ingestAccessEvent`).

**Two flows, kept apart.**

| | Method A: staff scan the member | Method B: the member scans the gym |
|---|---|---|
| Code | The member's personal pass, in the app (**Check in** in the member menu). New every 30 s, valid 45 s. | The entrance code, on a staff screen (**Check-in → Scan QR codes → Entrance code**, full-screen button). New every 15 s, valid 45 s, per branch. |
| Who is checked | The member the pass was issued to (verified signature), at the branch the desk chose. | The signed-in member, at the branch in the code. The member never chooses the branch. |
| Decision | `inspect` shows who it is and whether they may come in, and records nothing. Staff tap **Admit**, **Deny**, or (with `checkin.override` and a reason) **Override & admit**. Admit checks everything again in the same transaction. | The server decides: checked in, already in, or refused with the reasons. |
| Off switch | Always available to staff with `checkin.record`. | Off for every gym until the owner turns it on (Settings, or the Entrance code tab). Off = 403 `self_checkin_disabled` for members, 409 for the display code. |

**Codes** (`services/checkins/qrTokens.js`). `SKQ1.<payload>.<HMAC-SHA256>`, key = HMAC(JWT_SECRET, `sk-os/qr/v1/<kind>`), so a member pass, an entrance code, a JWT and a trainer QR cannot stand in for each other. Payload: kind, gym id, a 96-bit random id, issued and expiry times, plus the member's client id (pass) or the branch id (entrance code). It holds no name, phone, email or membership detail. Verification is constant-time; another kind is reported as such only after its own signature checks out. Clock leeway 5 s. A code from another gym is refused (`qr_other_gym`); the gym always comes from the verified session.

**Replay and duplicates.**
- `qr_token_uses` is the ledger: a member pass is used once (`M:<jti>`), an entrance code once per member (`G:<jti>:<clientId>`). Its primary key makes a second use fail even when two arrive together, and a second use is 409 `qr_replayed`. Rows are purged a day after the code expired.
- A second entry within 4 hours of an open visit at that branch is the access engine's `duplicate_entry`: the code is used up, the answer is DUPLICATE, and no second attendance or visit is counted. At a gym with a live door feed (where QR leaves no open session, see §13.9) the same 4-hour rule is applied to the member's last QR arrival at that branch.
- Staff get 120 s after a pass expires to finish deciding on a code they already looked up; a fresh scan of an expired code is refused.

**Eligibility.** One call to the shared service (`checkEligibility`, purpose CHECKIN), the same one class booking and branch access use; nothing is re-implemented. Refused: no membership, expired, paused, awaiting payment, a branch no valid membership covers (F3 rules, including D5), a closed branch, and unsigned documents marked "Must be signed before checking in". Every reason is returned in words.

**Recording** (`services/checkins/checkins.js`, all in one transaction with the member's row locked on PostgreSQL):
- **Admitted:** one `access_events` row through `ingestAccessEvent` (source `manual`, verified, branch, the member already identified, `payload.method` = `qr_staff`, `qr_staff_override` or `qr_self`), which opens the presence session; then the day's `attendance` row (gym time zone), the same row the desk check-in writes, so the desk's "In today" list, reports and follow-ups see QR check-ins. At a gym with a live door feed, the session is closed again at once and the event's occupancy delta set to 0, so the door stays the only source of "who is inside" (§13.9).
- **Refused:** a DENIED access event with the reason codes; never presence or attendance.
- **Audit** (`gym_audit_logs`): `checkin.qr_admitted`, `checkin.qr_override` (with the reason and the failed checks), `checkin.qr_denied`, `checkin.self_enabled`, `checkin.self_disabled`. `ingestAccessEvent` also writes its own `access.event.manual` audit row.

**Screens.**
- **Member app → Check in** (`/app/client/checkin`): the pass (refreshed only while the page is visible), the member's name, where they can check in today, the last 5 QR check-ins, and **Scan the gym's code** when self check-in is on. Success, already-in and refusal (with reasons and links to membership and documents) are each worded plainly.
- **Manager Portal → Check-in → Scan QR codes** (`/manager/checkin/qr`): branch picker (the manager's open branches), **Scan a member** with the result card and Admit / Deny / Override & admit, today's QR check-ins and refusals, and **Entrance code**.
- **Settings** (owner): Member self check-in on/off.
- **Documents:** "Must be signed before checking in with a QR code" in a document's settings (the column existed since Feature 1; it had no control).
- All of it says that a check-in records the visit and does not open a door. The camera uses the existing `QrScanner` (native `BarcodeDetector`) with a typed/pasted fallback.

**Security review.**
- Server-side for everything: signature, expiry, one use, gym, branch, eligibility, permissions, branch scope, the owner-only switch. The screens only show answers.
- Rate limits per user per minute: pass 20, self check-in 10, inspect/admit/deny 60, entrance code 30, settings 20. Bodies are zod-validated (codes at most 600 characters); every query is parameterised and filtered by `org_id`, with RLS on `qr_token_uses` on PostgreSQL. Code responses are `Cache-Control: no-store`.
- The staff screen shows a masked phone (`•••• 3210`), not the full number.
- **Screenshot and remote check-in risk (method B).** A photo of the entrance code, sent to someone outside, works for at most 45 s, once per member, and only for a signed-in member with a valid membership for that branch, and every check-in is recorded and attributable. What remains: a member could check in from outside within those seconds if someone at the entrance sends them the code. The mitigations are the short life, the off-by-default switch, attribution and the audit trail. Location checks (GPS or Wi-Fi) were not added: they are easy to fake in a browser and would need consent and a privacy review. A gym that cares should keep method A, where a person sees who is at the desk.
- **Screenshot risk (method A).** A screenshot of a member's pass is useless after 45 s and after one use, and staff see the member's name at the desk.

**Migrations.** Additive: table `qr_token_uses` (with indexes and an RLS `tenant_isolation` policy) and column `gym_settings.qr_self_checkin_enabled INTEGER NOT NULL DEFAULT 0`, applied by `init-db.js` through `gymOperationsSchema.js`; idempotent; rollback exported and tested. `db-check` requires both.

**APIs.** `/api/checkins`; routes, responses and error codes are in `docs/TEAM-CONTRACT.md` §5.5.

**Tests and results** (2026-12-16):
- `backend/test/checkins.test.js`: 17 tests. They cover:
  - codes: signed, no personal data; tampering, expiry, wrong kind, other formats and other keys refused;
  - migration twice, defaults off, db-check and RLS, rollback and re-apply;
  - method A: inspect records nothing; admit records one access event and one attendance row; replay; duplicate within 4 hours; another branch; expired, tampered, other-gym and wrong-kind codes; the staff decision window;
  - refusals: awaiting payment, expired, a branch not covered, an unsigned required waiver; override needs the permission and a reason; deny is recorded;
  - permissions and branch scope; owner-only switch;
  - method B: off by default; owner switch; display code; check-in; replay; duplicate; refusals (other gym, member pass used as a gym code, disabled, closed branch, not eligible);
  - a gym with no branches; attendance and access events agree;
  - trainer QR and enrollment QR still work and are refused here (and vice versa);
  - rate limits;
  - PostgreSQL only: ten simultaneous Admits of one code admit once, ten simultaneous self check-ins by one member count once; RLS under a role without BYPASSRLS.

  Results: SQLite 15 pass, 2 skipped (PostgreSQL-only). PostgreSQL 16: 17 pass.
- Regression, unchanged suites: `trainerAttendanceQr`, `trainerAttendance`, `enrollmentToken`, `accessPresence`, `accessApi`, `accessOperations`, `multiGymAccess`, `branches`, `classes`, `gymDocuments`: SQLite 205 pass, 10 skipped; PostgreSQL 215 pass.
- `frontend/test/checkins.test.jsx`: 20 tests (both flows, override, replay, expiry, duplicate, branch scope and switching branch, today's list, the switch, the entrance code, member success / duplicate / refusal / error, not a member, the document flag).
- `frontend/e2e/checkins.spec.js`: the member opens their pass; the owner scans it, sees why the member cannot come in, overrides with a reason; the same code is refused as used; a fresh code counts once; the owner turns self check-in on and shows the entrance code; the member scans it and gets the server's answer, and a personal pass used as an entrance code is refused; the owner turns it off; the desk's "In today" list shows the member. Seven axe WCAG 2.2 AA scans.

**Deploy notes.**
- Run `npm run db:init` against the production database before deploying, or `db-check` blocks the build.
- No new environment variables, dependencies or scheduler. Codes are keyed from the existing `JWT_SECRET`: rotating it invalidates codes on screen, which refresh within 30 s.
- Nothing changes for members until a gym uses it: method A needs staff to scan; method B is off until the owner turns it on.

**Known limitations.**
- **No door is opened.** QR records attendance and the visit; it is not connected to door hardware.
- **Entry only.** There is no QR check-out. *(Corrected in §13.9; this line originally said the crowd figure was unaffected, which was wrong for gyms with door hardware.)* At a gym **without** a door feed, a QR visit stays open in presence until the engine's stale-session handling closes it (`access_auto_close_hours`, default 12, when the maintenance tick runs); the member-facing crowd figure there comes from the manual log, not from sessions, but the owner's Access screen "inside now" count includes these open QR visits. At a gym **with** a door feed, QR visits no longer open sessions (§13.9), so the door's live occupancy is unaffected.
- **The entrance screen** now runs without a staff login, through an entrance-screen link (§13.9). Showing the code inside the portal is still possible for a staffed desk.
- **No location check** for method B (see the security review).
- **Owner reports** of QR check-ins by branch are not built; today's list is on the QR check-in screen, refusals and overrides are in the access event log and the audit log.

**Differences from the approved plan (§5.6, §12), and why.**
- **No built-in `qr` access provider row** (§5.6 recording item 2, §12 item 5). `liveCrowd.hasLiveAccessFeed` switches a gym's crowd figure to the access engine as soon as an active (or reporting) provider row exists; creating one for QR would have silently changed every QR gym's crowd number, which the brief said not to change. QR events are `source = 'manual'` with no provider, as D9 allows, and are identified by `payload.method`.
- **No `expected_exit_at`** (§5.6 recording item 3, §12 item 4). It would change occupancy counting in the access engine; without a provider row, QR visits do not feed the crowd figure, so it was not needed. No member check-out button either.
- **Entrance code is used once per member,** not freely within its life (§5.6 said reusable): this closes repeat check-ins from one photo of the code.
- **Inspect is `POST /checkins/inspect`** (the plan said `/verify`), and the staff decision window (120 s) is new: a member's pass can expire while staff read the result.
- **Codes carry `c` (client id) and `b` (branch id)** instead of `s`/`b`, and kinds are `M`/`G` (`MEMBER_PASS`/`GYM_CODE`); the entrance code lives 45 s, not 60 s.
- **The service lives in `services/checkins/`** rather than `services/access/qrTokens.js`, so the access engine's folder is unchanged except the one optional parameter.
- **No automatic class attendance** (§5.2's optional one-way link, §10 Phase 3): a QR check-in records gym entry only and does not mark a booked class attended; staff mark class attendance on the roster.
- **No public demo-booking QR exists** in this codebase (the brief asked to keep it separate). The only public QR is the tournament join code, which is untouched.

### 13.9 Audit fixes (2026-12-16)

The final independent audit of the branch found one high, two medium and five low issues. All eight are fixed, with regression tests for each. Design notes and the contract are in `docs/TEAM-CONTRACT.md` §5.5.1.

**1. Duplicate attendance (high).** Desk check-in by name, QR check-in and the owner's attendance screen each read "is there a row for today?" and then inserted one, without a lock; `attendance` had no unique key. On PostgreSQL a desk click racing a QR scan wrote two rows in 7 of 8 rounds (two desk clicks: 5 of 8, already on the baseline).
- One writer now: `services/attendance/memberAttendance.js#markMemberAttendance`, used by `routes/manager.js` (desk), `services/checkins/checkins.js` (QR) and `routes/admin.js` (owner screen, now in a transaction). It locks the member's `clients` row `FOR UPDATE` (the same lock QR already took), then reads, then inserts `ON CONFLICT DO NOTHING`.
- Database backstop: `UNIQUE INDEX uq_attendance_member_day ON attendance(org_id, client_id, date)`, created by init-db **only if the existing data has no duplicates** (`gymOperationsSchema.js#ensureAttendanceUnique*`). Existing rows are never merged or deleted by a migration. If duplicates exist, init-db prints `attendance: N member-day(s) already have more than one row; the unique index ... was NOT created (no data was changed)` and check-ins stay safe through the lock.
- To find duplicates (read-only), as the database owner:
  `SELECT org_id, client_id, date, COUNT(*) AS n, MAX(present) AS present FROM attendance GROUP BY org_id, client_id, date HAVING COUNT(*) > 1;`
  Clean-up is a business decision: keep one row per member-day (present = 1 if any row was present) after a backup, then run `npm run db:init` again to add the index.
- Note: creating the index takes a brief write lock on `attendance` during deploy (one pass over the table).

**2. Live occupancy at gyms with door hardware (medium).** Each QR admission opened a presence session that only a door exit or the 12-hour auto-close would end, so live occupancy rose by one per QR check-in (measured 1 → 2).
- At a gym where `hasLiveAccessFeed()` is true, `recordEntry` now closes the session its own QR event opened (`closure_reason 'unknown'`, `confidence 'estimated'`, exit time unknown) and sets that event's `affected_occupancy` to 0. Attendance, the access event, the QR history and the audit trail are all kept.
- Every reader of open sessions (live occupancy, branch breakdown, capacity alerts, the Access screen) and of `affected_occupancy` (today's entry tally, hourly charts) is therefore door-only at such gyms, with no change to the access engine.
- Door sessions are never touched: a member the door already counted who also shows a QR code gets DUPLICATE; a QR-admitted member who then badges through the door is counted and let out by the door as usual.
- Gyms without a door feed: unchanged.

**3. Entrance display privacy (medium).** The entrance code was shown by signing a staff member in on the screen at the door (a 7-day session that could open any portal page the account reaches; the scan tab lists member names).
- **Entrance screens:** staff with `checkin.record` (their branches only) set up a screen on the QR check-in → Entrance code tab. The server returns a display key `SKD1.<gym>.<id>.<secret>` once; only a SHA-256 hash of the secret is stored (`checkin_displays`, RLS). The link is `/entrance#key=…`: the key stays in the URL fragment (never sent to the server, never in access logs) and goes only in the `X-Display-Key` header of `GET /api/checkins/display/code`.
- **Enforced on the server:** that route is mounted before the auth gate and is the only one that reads the key; the key is not a JWT, so every other route answers 401 to it. The answer holds the entrance code, its expiry and the gym and branch name: no member names, no lists. Refused once revoked, once self check-in is off, or once the branch closes. Rate-limited per screen and address. Creating and switching off a screen is audited (`checkin.display_created`, `checkin.display_revoked`).
- The `/entrance` page sends no cookies (`credentials: 'omit'`) and has no links. Showing the code inside the portal is still available behind "Show the code on this device", labelled for a staffed desk only.

**4. Status chips clipped** on the staff QR page (desktop page 1320 px wide in a 1280 px window; chips spilling out of the card on phones): the row text now truncates (`min-w-0`) and the chip does not shrink (`shrink-0`).

**5. Activity labels.** All 45 gym-operations audit actions (QR, entrance screens, documents, classes, bookings, branches, home branch, plan branch rules, staff branches) read as words in the activity feeds (`ACTION_LABEL`, `portal.jsx`).

**6. Document branch hint** no longer promises branch rules that are yet to come. *(Correction, handover review.)* The new hint says documents apply across the whole gym. That holds for who must sign, but the "must be signed before booking / QR check-in" gates of a branch-tagged document apply at that branch only (see Feature 1 limitations). The on-screen hint (`DocumentForms.jsx`) now reads: “Who must sign is gym-wide. If you pick a branch, the ‘before booking’ and ‘before QR check-in’ rules apply only at that branch.” (test: `checkins.test.jsx` “document branch hint”).

**7. Phone Branches list:** each number says what it counts ("12 home members", "4 upcoming classes"); the table keeps its headings on a computer.

**8. Member pass after a failed refresh:** the last code is kept only until it expires, then replaced by "Code expired" with Try again; a failed refresh retries after 5 s instead of 30 s.

**9. CI.** New job `postgres-app-role`: the Person 3 PostgreSQL suites run while connected as `skos_app` (NOSUPERUSER, NOBYPASSRLS, owns its database; CREATEROLE only so the RLS tests can create their throwaway role), after a step that fails unless the role really has neither superuser nor BYPASSRLS. The existing jobs are unchanged.

**Remaining limitations.**
- At a door-feed gym, a QR arrival and a later door entry for the same visit are two visits in the presence history (the QR one closed with unknown duration).
- Duplicate attendance rows that already exist in a production database stay until someone cleans them up; until then that database has no unique index (the lock still prevents new duplicates).
- The app-wide cookie banner also appears on a new entrance screen; staff dismiss it once while setting the screen up (the choice is remembered on that device). The shared consent component was not changed.
- Anyone who obtains a screen's link can show that branch's entrance code (which still only lets signed-in, eligible members check in, once each) until staff switch the screen off.

## 14. Health declarations and gym documents (integration, 2026-12-16)

The health-declaration feature (branch `feat/manager-portal`, by kaushaljainofficial0456) and Person 3's Digital Waivers & Contracts were built separately. Both carried a "waiver". This section records how they fit together on `integration/health-documents`. The design was approved on 2026-12-16 (six decisions). Test results, migration checks and open risks are in [INTEGRATION_HEALTH_DOCUMENTS_REPORT.md](INTEGRATION_HEALTH_DOCUMENTS_REPORT.md).

### 14.1 Two modules, one source of truth for documents
- **Health declaration** (`services/manager/healthDeclaration.js`, table `health_declarations`) holds the eight yes/no answers, the details, the health flag and the member's signed **attestation**: that the answers are true and that they will tell staff if their health changes.
  - It stays a separate, restricted module with strict RLS.
  - It never blocks booking, check-in or door access.
- **Gym documents** (`services/documents/*`) hold every versioned document and signature, **including the gym's liability waiver**.
  - The waiver is no longer stored inside the declaration.
  - The owner names it with `gym_settings.health_waiver_document_id`. It must be an active, published WAIVER of the same gym; anything else reads as "none".
- `services/manager/healthRequirements.js` joins the two by **reading** only.
  - `linkedWaiver` and `setLinkedWaiver` handle the link.
  - `memberRequirements` gives the member app one answer about what to ask.
- `services/documents/standardWaiver.js`: "Use the standard waiver" (owner, `POST /api/manager/settings/standard-waiver`) creates Barbell's wording as an ordinary gym document and links it.
  - It is published v1, required of ALL_MEMBERS, renewed every 12 months, with **gates off**.
  - The owner edits, gates or archives it on the Documents screen like any other document.

### 14.2 Permissions (server-enforced)
| Permission | Owner | Manager default | Grants |
|---|---|---|---|
| `health.view` | yes | **no** | Health flag, answers, details, history (`GET /members/:id/health`). The `member.health_declared` entries in activity feeds. |
| `health.record` | yes | **no** | Take the declaration at the desk (`GET /members/:id/health/form`, `POST /members/:id/health`). The response is the status only, unless the user also has `health.view`. |
| `members.view` | yes | yes | The form **status** only: CURRENT, DUE or NONE (member list `healthForm`, filter `healthForm=due`, count `HEALTH_FORM_DUE`, dashboard `healthFormDue`, member page `health: {status}`). |
| `members.edit` | yes | yes | Desk signing of gym documents (`/api/documents/clients/:clientId/:documentId/sign-in-person`). |

### 14.3 Privacy rules
- Answers and the health flag are visible only with `health.view`, and to the member (their own).
- The audit entry `member.health_declared` stores `{source, formVersion}`: never answers, details or the flag.
  - Activity feeds (member page, dashboard) hide it from staff without `health.view`, because the fact of a health form is itself health information.
  - `/audit` is owner-only, as before.
- No notification, email or application-log line carries health content. This is tested by capturing console output during a desk declaration.

### 14.4 Desk signing = the member's own consent
- Staff hand the gym's device to the member. The member reads the document and types **their own name**.
- The request must carry `memberPresent: true`. The consent text adds: "I am signing in person on the gym's device, and I typed my own name."
- The signature is the member's own `user_id`. It is marked `source = 'DESK'`, and `recorded_by` holds the staff account that opened it.
  - `recorded_by` has no foreign key, so removing that account never touches the evidence.
  - Both columns are covered by the evidence guard trigger and, for DESK rows only, by the evidence hash.
- **Existing member signatures hash exactly as before**, so every record made before this change still verifies. This is tested against Person 3's original algorithm.
- The audit actor is the staff member, with `source: 'DESK'`. A deleted account cannot be signed (409).

### 14.5 One "Before you train" sheet
`GET /api/me/gym-requirements` returns `{health:{asked,status}, waiver:{documentId,title,versionId,status}|null, otherDocuments, showSheet}`.
- `showSheet` is true only when the gym asks in the app and either the health form is not CURRENT or the linked waiver is not SIGNED.
- Other unsigned documents are only a **count**. The sheet links to Documents and never opens more pop-ups.
- Independent members always get `showSheet: false`.

### 14.6 Legacy rows
- Declarations written by the old combined form (`waiver_version 'v1'`, `waiver_text`) are **kept as they are**.
  - They are historical records, still counted as a health declaration until 365 days after signing.
  - They are shown with `legacy: true` and the exact old waiver words (`legacyWaiverText`).
- They are **never converted into document signatures**. `waiver_version` and `waiver_text` became nullable; new rows store `attestation_version` (`a1`) and `attestation_text`.

### 14.7 Migration
The migration is additive and idempotent, and runs with `npm run db:init`:
- `gym_document_signatures.source` (NOT NULL DEFAULT 'MEMBER', CHECK) and `.recorded_by`. They are added before the guard trigger is recreated.
- `health_declarations.attestation_version`, `.attestation_text`, plus `gym_settings.health_waiver_document_id`.
- `health_declarations.waiver_version` and `.waiver_text` lose NOT NULL.
  - PostgreSQL: `ALTER COLUMN … DROP NOT NULL`.
  - SQLite: a schema-text edit with `integrity_check`.
- `rls.sql` fixes for the health block:
  - The dollar quoting `$` → `$$` (commit 672f547). Before this fix the file did not parse on PostgreSQL.
  - The member-self exception split into `member_self_read` (SELECT) and `member_self_delete` (DELETE), so nothing is written through it (commit cf95ebb).

**Rollback.**
- The new columns are unused by older code, so the previous release runs against the migrated schema.
- Restoring NOT NULL on `waiver_version`/`waiver_text` is only possible while no new-style rows exist. Do not attempt it after members have completed the new form.
- No data is rewritten by the migration, so there is nothing to restore.

**Before production.**
- Inspect the production database first (decision 4): does `health_declarations` exist, how many rows, which `waiver_version`s?
- Take a backup or Neon branch, run `db:init`, then `db:check`.
- Not yet done: no production access from this work.

### 14.7a Screens
- **Member app: "Before you train"** (`components/HealthDeclarationGate.jsx`). One sheet, driven by `GET /me/gym-requirements`.
  - Step 1 is the health form (`HealthDeclarationForm.jsx`). Step 2 is the linked waiver, signed through Person 3's own read-then-sign flow (`SignFlow`, exported from `pages/client/DocumentSign.jsx`).
  - It ends with a link to Documents when other documents are waiting.
  - When it shows is unchanged: never over onboarding, the tour, a shared item or a workout; "Later" hides it for the visit.
- **Member page (portal).**
  - Everyone with `members.view` sees "Health form: current / due / none".
  - "View answers" needs `health.view`, and the header "Health flag" appears only when the server sent it.
  - "Fill in at the desk" needs `health.record`. Staff confirm the member is here, hand the device over, and the member types their own name, which is never prefilled. If a waiver is linked and unsigned, "Next: sign …" continues to desk signing.
- **Documents card.** "Sign at the desk" (`members.edit`) for any document the member has not signed (`components/documents/DeskSignModal.jsx`).
  - It uses `GET`/`POST /api/documents/clients/:clientId/:documentId/sign-in-person`, plus `…/sign-in-person/file` for PDFs.
- **Settings (owner).** "Ask members in the Barbell app", plus the waiver signed with the health form: one of the gym's published waivers, or "Use Barbell's standard waiver".
- **Members filter** "Health form: Training, form due" (`healthForm=due`). The dashboard alert links to it.

### 14.8 Account deletion and retention (DRAFT: needs legal/privacy approval)
- **Deleted with the account:** health declarations (all or nothing, including those from gyms the member left). This is unchanged.
- **Kept:** signed gym documents (`gym_document_signatures`), because a signed waiver is the gym's evidence.
  - The row is kept unchanged so its evidence hash still verifies: signer name, email, IP, user agent and signature image.
  - The user record is anonymised as before.
- **Proposed policy, not implemented:** keep identifiable signature evidence only for the limitation period that applies to the gym's claims. After that, replace the signer fields with a one-way hash or delete the row, as counsel advises.
  - A document's text and its content hash are not personal data and can stay.
  - This needs approval from the gym's legal/privacy adviser before any automatic job is written.
- The member's export now includes their signed documents: the text they agreed to and the evidence.
