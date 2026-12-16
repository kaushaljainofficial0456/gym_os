# SK OS — Team Contract

Shared contract for **backend (Kaushal)**, **frontend (Manavi)**, and **ML (Sambhav)**.
This repository is NOT greenfield — preserve working functionality. **Never silently
change a cross-team field, API, or schema.** Before changing anything another team
consumes, document:

```
OLD   — what existed before
NEW   — what replaces it
WHY   — the reason for the change
IMPACT — who/what is affected and what they must do
```

Every change below that touches a contract already carries this block. Add one for
any future change.

---

## 1. Roles & ownership

| Area | Owner |
|---|---|
| Backend API, PostgreSQL, auth, multi-tenancy, security, perf | Kaushal |
| Frontend / UI / UX / animations | Manavi |
| ML / calorie estimation model | Sambhav |

**Rule:** backend is the source of truth for data. The frontend never computes
authoritative business values (duration, calories, macros). The ML model never writes
to PostgreSQL — the backend persists.

## 2. API conventions (frontend ↔ backend)

- Base path `/api`, JSON bodies, Bearer JWT (`Authorization: Bearer <token>`).
- Errors: `{ error: string, issues?: string[] }` with status 400/401/403/404/409/413/422/500.
- 401 → frontend clears session and redirects to `/login`.
- Dates/timestamps are **ISO-8601 UTC strings**; day keys are `YYYY-MM-DD` in the
  **org timezone** (converted server-side via `utils/time.js` — never hardcode in the UI).
- All write endpoints are zod-validated server-side; client-sent totals are ignored
  for nutrition.

### 2.1 Workout session timing — NEW contract

```
OLD — workouts had `completed_at` only. No start time, no actual duration.
      The frontend computed duration locally (client-side only, not persisted).
NEW — workouts now have:
        started_at   TEXT   UTC ISO-8601 — session start (backend source of truth)
        duration_min REAL   backend-computed = completed_at − started_at
      Client flow:
        1. POST /api/workouts/:id/start        → backend records started_at (idempotent)
        2. user logs sets                      → POST /api/workouts/:id/complete
        3. complete persists duration_min + calorie estimate; backend computes it
WHY — reliable actual session duration is required for calorie estimation and
      analytics. client_profiles.workout_duration is a user PREFERENCE, never used.
IMPACT — Manavi: call /workouts/:id/start when the user begins a session. The backend
      is the ONLY source of started_at — a client-supplied started_at is NEVER
      accepted on /complete (it could inflate duration). Missing /start => duration_min
      stays null; an estimated duration is never substituted for a measured session.
      `meta.calorie.source` in /tracking/me/today tells the UI preview vs persisted.
```

### 2.2 Duration provenance — measured vs estimated (NEW)

```
NEW — two duration classes, never conflated:
      measured  = POST /workouts/:id/start → /complete (server computed_at − started_at)
      estimated = baseline provider's estimateDurationMinutes() (from completed sets),
                  used ONLY when no measured duration exists (e.g. NL-logged sessions)
WHY — presenting an estimated duration as measured would poison calorie features and
      analytics. The calorie input's duration_* fields carry MEASURED values only;
      estimation stays internal to the baseline provider and is never persisted as
      measured.
IMPACT — Sambhav: input.session.duration_* is null for sessions without a real timer
      (e.g. /intel/confirm-workout). Treat null as "no measured duration", never 0.
```

## 3. Workout data model (planned vs actual)

Preserved and authoritative:

| Concept | Table | Notes |
|---|---|---|
| Planned | `workout_exercises` | prescribed `sets`, `reps` (TEXT), `weight` (TEXT) |
| Actual | `exercise_set_logs` | per-set `actual_reps`, `actual_weight`, `rir`, `rest_seconds`, `completed` |
| Session summary | `workout_logs` | backward-compatible aggregate (best reps/weight) |

**Calorie estimation MUST use actual completed sets only** — skipped exercises
contribute `0 completed sets / 0 reps / 0 workload`. Planned values are only used for
a clearly-labeled `preview` estimate on the "today" view, which is never persisted.

### 3.1 Legacy synthesized sets — NEW field

```
OLD — legacy aggregate payloads ({sets_done, reps, weight}) synthesized
      exercise_set_logs rows with no way to tell them apart from real per-set input.
NEW — exercise_set_logs.is_synthesized INTEGER NOT NULL DEFAULT 0
      0 = user-entered per-set data   1 = derived from a legacy aggregate payload
WHY — synthetic rows must never silently become high-quality ML training data.
IMPACT — Sambhav: filter `is_synthesized = 0` when training. Manavi: no change
      (the frontend always sends the per-set shape). Backend backfill in init-db.js
      tags all pre-existing rows as synthesized.
```

## 4. Calorie estimation contract (backend ↔ ML)

The **only** calorie service is `backend/src/services/intelligence/calorieModel.js`.
Providers: `baseline` (default, deterministic MET heuristic — clearly NOT ML),
`mock` (fixed demo values), `ml` (Sambhav's model — falls back to baseline until
implemented). Selected by env `CALORIE_MODEL_PROVIDER`.

- The frontend never learns the provider (`workouts.calorie_provider` is backend-only).
- ML credentials never reach the frontend.
- The ML model never writes to the DB — it returns an estimate; the backend persists.
- Full contract: `docs/calorie-model-contract.md`.

### 4.1 Calorie persistence — NEW fields on `workouts`

```
OLD — no persisted calorie result; today's view used estKcal = totalSets × 6.5 (temporary).
NEW — workouts columns:
        estimated_active_kcal REAL   active kcal (range midpoint)
        lower_kcal            REAL
        upper_kcal            REAL
        model_version         TEXT   e.g. skos-cal-baseline-v1
        schema_version        TEXT   e.g. 0.2 (calorie contract version)
        calorie_provider      TEXT   baseline | mock | ml (never exposed to the UI)
        calorie_estimated_at  TEXT
WHY — the heuristic is replaced by the calorieModel service; results must persist so
      history and analytics show consistent numbers and model changes are traceable.
IMPACT — Manavi: /tracking/me/today `meta.calorie` replaces the old `meta.estKcal`
      (estKcal is kept in sync for compatibility). New fields are additive; no removal.
```

### 4.2 Body weight at workout time — resolved by backend

```
OLD — none (weight not used in any workout flow).
NEW — resolveBodyWeight(db, clientId, workoutDate) in calorieModel.js:
      1. nearest weight_logs row at/before the session day
      2. clients.current_weight
      3. clients.start_weight
      4. clients.target_weight
      → null if none available (estimator falls back to 70 kg, documented)
WHY — workout calorie estimates need body weight; we reuse the existing weight_logs
      system instead of inventing a new one.
IMPACT — Sambhav: the resolved value arrives as input.user.body_weight_kg. Manavi: no
      change (weight entry UI already writes weight_logs).
```

## 5. Tenant isolation (all teams)

- JWT claims carry `org`; `orgScope` derives `req.orgId` from the token.
- Every org/client-sensitive query carries an explicit app-level filter — RLS is a
  **defense-in-depth layer that is only engaged inside `db.tx()`** (via
  `SET LOCAL app.org_id`). Never assume RLS protects non-transactional queries.
- Canonical exercise IDs (`exercise_library.id`) are shared across backend, frontend,
  and ML. Do not create a second exercise database; request metadata changes via the
  OLD/NEW/WHY/IMPACT format instead.

### 5.1 Coupons on gym billing quotes — NEW (additive)

```
OLD — POST /api/enterprise/billing/quote returned { quote, direction }; the
      frontend went straight from quote to /payment/order.
NEW — the body accepts optional couponCodes: string[] (max 3). The response
      adds `pricing` { originalAmount, credit, subtotal, discount, total,
      coupons[], message } and quote rows gain discount_amount/coupons_json.
      A refused coupon returns 422 { error: 'coupon_invalid', reason, code, message }.
      /payment/order can return 409 { error: 'coupon_unavailable', ... } if a
      coupon stopped being valid since the quote was priced.
      GET /enterprise/invoices rows gain original_amount, discount_amount, coupons[].
WHY — founder-issued discounts (docs/COUPONS.md). The discount is priced
      into the SAME locked quote, so the frontend still never computes a price.
IMPACT — Manavi: existing calls are unchanged (all fields are additive and
      optional). The checkout UI lives in components/billing/CouponCheckout.jsx.
```

### 5.2 Gym documents: waivers, contracts, policies (NEW, additive)

Design and decisions: `docs/GYM_OPERATIONS.md` (Feature 1).

```
OLD — no documents feature. /uploads/<first segment>/... was served to any
      signed-in member of the org that owned the file.
NEW — API under /api/documents (routes/documents.js):
        member  GET  /mine, /mine/:documentId, /mine/:documentId/file,
                     /mine/signatures/:sid/record.pdf, /mine/signatures/:sid/file
                POST /mine/:documentId/sign
        staff   GET  /, /:id, /:id/members, /clients/:clientId, /versions/:vid(/file),
                     /signatures/:sid, /signatures/:sid/record.pdf
                POST /, /:id/versions, /versions/:vid/publish, /:id/archive,
                     /:id/restore, /:id/assignments, /:id/renewal-requests,
                     /signatures/:sid/revoke
                PATCH /:id, /versions/:vid    DELETE /versions/:vid, /:id/assignments/:clientId
      Errors keep the { error } shape and add a machine `code`
      (e.g. 409 version_changed, 409 draft_exists, 503 storage_unavailable).
      Tables: gym_documents, gym_document_versions, gym_document_assignments,
      gym_document_signatures, gym_document_renewals (database/schema.sql,
      backend/scripts/lib/gymOperationsSchema.js, RLS in database/rls.sql).
      Signed evidence and published versions are protected by triggers: an
      UPDATE that would change them fails on SQLite and PostgreSQL.
      Manager Portal permissions gain documents.view and documents.manage.
      Managers whose permissions were never customised (permissions_json NULL)
      get documents.view by default; stored permission lists are unchanged.
      /uploads/documents/... now always answers 404: documents are only served
      through the permission-checked routes above.
      backend/src/permissions.js gains requirePortalAccess(db) and
      requirePortalPermission(...keys) (same rules and 403 message as
      routes/manager.js, which is unchanged).
      services/enterprise/notifications.js gains notifyMany() (batched insert;
      notify() is unchanged). New notification types: document_signature_needed,
      document_renewal_requested, document_signature_revoked; data.link points
      at /app/client/documents/:id.
      storage.js gains PDF_MAX_BYTES (3 MB), parsePdfDataUrl(), savePdf(),
      readObjectBuffer(). PDFs go to S3 when configured; local disk is refused
      in production.
      The demo reset also deletes the demo tenant's gym_documents rows.
      db-check (the deploy gate) now requires the five new tables.
WHY — Person 3, Feature 1: digital waivers and contracts with a traceable,
      tamper-evident acceptance record per version.
IMPACT — Deploy: run `npm run db:init` against the production database before
      deploying, or db-check blocks the build. Uploading PDF documents needs S3
      in production; text documents and signature records work without it.
      Manavi: new screens under pages/manager/Documents*.jsx,
      pages/client/Documents.jsx, pages/client/DocumentSign.jsx and
      components/documents/*; nav items added to ManagerLayout (Documents) and
      the member profile menu (Documents, gym members only). No existing API
      changed shape.
```

### 5.3 Class booking: group classes and personal training (NEW, additive)

Design and decisions: `docs/GYM_OPERATIONS.md` (§5.4, and Feature 2 in §13).

```
OLD — no classes. Trainer "schedule" (client_schedule) is a per-client
      workout plan by weekday, not a bookable time slot; it is unchanged.
NEW — API under /api/classes (routes/classes.js):
        member  GET  /mine/sessions, /mine/bookings
                POST /mine/sessions/:id/book, /mine/bookings/:id/cancel
        coach   GET  /trainer/sessions, /trainer/sessions/:id
                POST /trainer/bookings/:id/attendance       (own classes only)
        staff   GET  /overview, /types, /schedules, /sessions, /sessions/:id,
                     /clients/:clientId/bookings
                POST /types, /types/:id/status, /schedules, /schedules/:id/end,
                     /sessions, /sessions/:id/cancel, /sessions/:id/bookings,
                     /bookings/:id/cancel, /bookings/:id/attendance
                PATCH /types/:id, /schedules/:id, /sessions/:id
      Errors keep the { error } shape and add a machine `code` (e.g. 409 full,
      409 overlap, 403 not_eligible with `reasons: [{ code, message }]`,
      409 capacity_below_booked, 409 not_cancellable, 409 trainer_busy).
      A second booking tap returns the existing booking (200, alreadyBooked).
      Tables: class_types, class_schedules, class_sessions, class_bookings
      (database/schema.sql, backend/scripts/lib/gymOperationsSchema.js,
      RLS in database/rls.sql). CHECK constraints stop the seat and waitlist
      counters going over capacity; a partial unique index allows one active
      booking per member per class.
      Manager Portal permissions gain bookings.manage (book/cancel members,
      mark attendance) and classes.manage (class types, timetable, sessions).
      Managers whose permissions were never customised (permissions_json NULL)
      get bookings.manage by default; stored permission lists are unchanged.
      Members' booking eligibility (services/eligibility/memberEligibility.js)
      reuses the door's membership rule (end date + access_grace_days, paused,
      suspended, cancelled), refuses PENDING_PAYMENT (D4) and documents marked
      required_for_booking. The door rule itself is unchanged.
      utils/time.js gains zonedTimeToUtc(day, 'HH:MM', tz).
      New notification types (in-app): class_booked, class_waitlisted,
      class_waitlist_promoted, class_booking_cancelled, class_session_cancelled;
      data.link points at /app/client/classes.
      Staff bookings, staff cancellations and attendance write gym_audit_logs.
      The demo reset also deletes the demo tenant's class_types (cascades).
      db-check (the deploy gate) now requires the four new tables.
WHY — Person 3, Feature 2 (build order): appointment and class booking with
      capacity, waitlists and concurrency-safe duplicate prevention.
IMPACT — Deploy: run `npm run db:init` against the production database before
      deploying, or db-check blocks the build. No scheduler is needed: a
      timetable's sessions are generated on read (up to 90 days ahead).
      Manavi: new screens pages/manager/Classes.jsx, ClassSession.jsx,
      ClassForms.jsx, pages/client/Classes.jsx, pages/trainer/Classes.jsx and
      components/classes/*; nav items in ManagerLayout (Classes), the member
      profile menu (Classes, gym members only) and the trainer "More" group
      (My classes). The document settings form gains "Must be signed before
      booking a class". No existing API changed shape.
```

### 5.4 Multi-location memberships: branches, plan branch rules, home branches (NEW, additive)

Design and decisions: `docs/GYM_OPERATIONS.md` (§5.5, §11 D1–D4 for this
feature, and Feature 3 in §13). In the build order this is Feature 3; the
Phase 1 plan in that doc calls it "Feature 4".

```
OLD — branches existed (admin.js create/list/open-close) but nothing used
      them: every membership covered the whole gym, members had no home
      branch, and every manager saw every branch.
NEW — API under /api/branches (routes/branches.js):
        member  GET  /mine                       home branch, branches usable
                                                 today, own requests
                POST /mine/transfer-requests     ask to change home branch
                POST /mine/transfer-requests/:id/cancel
        staff   GET  /, /:id/impact, /members/unassigned, /members/:clientId,
                     /transfers?status=, /plans/:id/access (owner)
                POST /, /:id/status, /members/home (bulk first home branch),
                     /transfers/:id/approve, /transfers/:id/reject,
                     /plans/:id/access/apply (owner; "apply to current members")
                PATCH /:id
                PUT  /members/:clientId/home, /plans/:id/access (owner),
                     /staff/:id/scope (owner)
      Errors keep the { error } shape and add a machine `code`, e.g.
      409 branch_name_taken, 422 invalid_timezone, 409 transfer_pending,
      409 transfer_decided, 422 already_home, 422 home_branch_required,
      403 home_branch_change_forbidden, 403 branch_out_of_scope,
      409 preview_changed (the "apply to current members" count moved).
      Plan branch rule: packages.branch_access ALL / HOME / SELECTED
      (+ package_branches); NULL = never configured = every branch.
      Every NEW membership copies its plan's rule when it is inserted
      (subscriptions.branch_access + subscription_branches, by a database
      trigger, so no sale path can skip it); a saved rule can never be
      cleared back to NULL. Memberships sold before this feature keep NULL =
      every branch. Changing a plan's rule changes only future sales unless
      the owner applies it to current members (preview count, audited).
      Home branch: clients.home_branch_id. A member asks; staff with
      branches.transfers approve or reject (D4). The desk can set a member's
      FIRST home branch as part of a sale; moving it needs branches.transfers.
      Eligibility (services/eligibility/memberEligibility.js, the Feature 2
      service) gains the branch gate: a member may use a branch when at least
      one valid membership permits it. A home-branch membership whose member
      has no home branch yet covers every open branch until one is set (D5).
      New reason code BRANCH_NOT_INCLUDED (with permittedBranches); a closed
      branch is BRANCH_INACTIVE as before. Asked without a branch, or for a gym
      with no branches, it answers exactly as before.
      Changed responses (fields ADDED, nothing removed or renamed):
        GET /api/manager/session        + branches [{id,name,status}],
                                          branchScope (null = every branch)
        GET /api/manager/plans          + plans[].branchAccess
                                          {access, configured, branchIds}
        GET /api/manager/members        + members[].homeBranchId; new optional
                                          query ?branch=<id>|none
        GET /api/manager/members/:id    + homeBranchId
        GET /api/manager/staff          + staff[].branchIds (null = every branch)
        every staff read under /api/classes (overview, types, schedules,
          sessions/:id, clients/:clientId/bookings)
                                        + branchScope (next to canManage…)
        POST /api/manager/members/:id/memberships and POST /api/manager/members
                                        + optional body homeBranchId; refusals
                                          may now carry `code`
        POST /api/admin/branches, POST /api/admin/branches/:id/status
                                        same shapes; new refusals 409
                                          branch_name_taken, 422 invalid_timezone
                                          (both go through the branch service)
      Manager Portal permissions gain branches.manage (branch details) and
      branches.transfers (home branches and change requests); both OFF by
      default (D7). The owner can limit a manager to some branches
      (manager_branch_scopes; no rows = every branch). A scope limits only
      branch-owned work: branch details, home-branch changes, classes and
      bookings at those branches (D2). Members, memberships, payments, plans
      and documents stay gym-wide. Class types and classes with no branch are
      whole-gym, so a branch-limited manager cannot change them.
      New notification types (in-app): home_branch_request (to the owner and
      managers who can decide it; data.link /manager/branches?tab=requests),
      home_branch_changed and home_branch_request_rejected (to the member;
      data.link /app/client/membership).
      Every branch, rule, scope, home-branch and request change writes
      gym_audit_logs.
      Tables: package_branches, subscription_branches, manager_branch_scopes,
      branch_transfer_requests (database/schema.sql,
      backend/scripts/lib/gymOperationsSchema.js, RLS in database/rls.sql);
      columns clients.home_branch_id, packages.branch_access,
      subscriptions.branch_access; triggers trg_sub_branch_snapshot and
      trg_sub_branch_guard. db-check requires the new tables.
      Unchanged on purpose (D3): the door's access engine, biometric and
      physical door access, and the trainer QR. They do not read branch rules.
WHY — Person 3, Feature 3 (build order): memberships that cover one branch,
      several, or all, with home branches and branch-limited managers.
IMPACT — Deploy: run `npm run db:init` against the production database before
      deploying, or db-check blocks the build. No backfill: existing members
      keep every branch, and nothing changes for a gym until it configures a
      plan's rule. Manavi: new screens pages/manager/Branches.jsx and
      branchBits.jsx, components/branches/*, and branch fields on Plans,
      register/sell, member page, Members filter, Staff and Classes; the
      member Membership page gains "Where you can train", and member Classes a
      branch filter. The nav gains Branches (Admin). The legacy
      users.branch_id and gym_memberships.branch_id columns are unused and
      unchanged.
```

### 5.5 QR self-service check-in: member pass, staff scan, entrance code (NEW, additive)

Design and decisions: `docs/GYM_OPERATIONS.md` (§5.6, §11 D1–D4, D7–D9,
and Feature 4 in §13). In the build order this is Feature 4; the Phase 1
plan in that doc calls it "Feature 3".

```
OLD — members checked in only at the desk (POST /api/manager/members/:id/
      checkin, by name) or through door hardware (the access engine). QR
      codes existed for trainer attendance and for joining a gym.
NEW — API under /api/checkins (routes/checkins.js), two separate flows:
        member  GET  /mine/pass       a fresh personal code (every 30 s while
                                      on screen), branches usable today,
                                      whether self check-in is on, the last 5
                                      QR check-ins. Cache-Control: no-store.
                POST /mine/self       { code } -- scan the gym's entrance code.
                                      201 CHECKED_IN, 200 DUPLICATE,
                                      403 { code:'not_eligible', result:
                                      'REFUSED', reasons } (recorded)
        staff   GET  /                branches, self check-in on/off, today's
                                      QR check-ins (own branches), canOverride
                POST /inspect         { token, branchId } -- read-only: who,
                                      eligible, reasons, membership, already
                                      inside. Records nothing.
                POST /admit           { token, branchId, override?: { reason } }
                                      201 ADMITTED | OVERRIDDEN, 200 DUPLICATE;
                                      403 not_eligible (nothing recorded)
                POST /deny            { token, branchId, reason? } -- recorded
                GET  /display-code?branchId=   the entrance code (every 15 s)
                GET/PUT /settings     { selfCheckinEnabled } -- owner only
      Codes: SKQ1.<base64url payload>.<base64url HMAC-SHA256>, keyed by
      HMAC(JWT_SECRET, 'sk-os/qr/v1/' + kind), so they are separate from JWTs,
      trainer QR and each other. Payload: kind, gym, a random id, issued and
      expiry times, plus the client id (member pass) or branch id (entrance
      code). No name, phone, email or membership detail. Member pass 45 s,
      entrance code 45 s, 5 s clock leeway; staff have 120 s after expiry to
      finish deciding on a code they already looked up.
      Each code counts once: a member pass once in all, an entrance code once
      per member (ledger qr_token_uses). A second use is 409 qr_replayed.
      Other refusals: 410 qr_expired, 422 qr_invalid / qr_unrecognised /
      qr_wrong_kind, 403 qr_other_gym, 409|403 self_checkin_disabled,
      422 branch_required, 404 branch_not_found, 409 branch_inactive,
      403 branch_out_of_scope, 403 owner_only. Errors keep the { error } shape.
      Eligibility is the Feature 2/3 service with purpose CHECKIN: unpaid
      (PENDING_PAYMENT), expired, paused or no membership, a branch no valid
      membership covers, and unsigned documents marked "required for
      check-in" are refused, with the reasons.
      Recording: an admission writes one access event (ingestAccessEvent,
      source 'manual', payload.method qr_staff | qr_staff_override | qr_self)
      and upserts the day's attendance row -- the same row the desk check-in
      writes. A second entry within 4 hours is the engine's duplicate_entry:
      no new attendance and no second visit. Refusals write a DENIED access
      event with the reason codes. Admit, override, deny and the self
      check-in switch write gym_audit_logs (checkin.qr_*, checkin.self_*).
      ingestAccessEvent gains an optional `identity: { userId, clientId }`
      for a member already identified; omitted, its path is unchanged.
      Permissions: checkin.record (existing) to scan, admit, deny and show
      the entrance code; NEW checkin.override (OFF by default, D7) to admit a
      member whose check fails, with a reason. A branch-limited manager works
      only at their branches.
      Member self check-in is OFF for every gym until the owner turns it on
      (gym_settings.qr_self_checkin_enabled, default 0).
      Changed: gym documents' existing requiredForCheckin flag now has a
      control in the document form and is enforced by QR check-in.
      Unchanged on purpose: trainer attendance QR, enrollment QR, the desk
      check-in by name, door hardware and biometric integrations, and the
      live crowd source (no access provider row is created for QR).
WHY — Person 3, Feature 4 (build order): members check in with a phone,
      without biometric hardware, at the desk or by themselves.
IMPACT — Deploy: run `npm run db:init` against the production database before
      deploying, or db-check blocks the build (one table, one column). No
      backfill, no new env var or dependency. Rate limits per user per minute:
      pass 20, self 10, inspect/admit/deny 60, display-code 30, settings 20.
      Manavi: new screens pages/manager/QrCheckIn.jsx (/manager/checkin/qr,
      linked from Check-in), SelfCheckinSetting.jsx (also in Settings for the
      owner), pages/client/CheckIn.jsx (/app/client/checkin, "Check in" in
      the member menu); a checkbox in components/documents/DocumentForms.jsx.
      None of it opens a door: the screens say so.
```

#### 5.5.1 Audit fixes to QR check-in and attendance (2026-12-16, additive)

```
OLD — (1) desk, QR and the owner's attendance screen each did "read today's
      row, insert if missing" with no lock, and attendance had no unique key:
      a desk click racing a QR scan could write two rows for one member-day.
      (2) at a gym with a live door feed, every QR admission left an open
      presence session the door never closed, so live occupancy went up by
      one per QR check-in for up to access_auto_close_hours.
      (3) the entrance code could only be shown by signing a staff member in
      on the screen at the door.
NEW — (1) services/attendance/memberAttendance.js#markMemberAttendance: one
      writer for all three paths; locks the member's clients row FOR UPDATE
      (PostgreSQL) and inserts ON CONFLICT DO NOTHING. init-db adds UNIQUE
      INDEX uq_attendance_member_day ON attendance(org_id, client_id, date)
      ONLY when existing data has no duplicates; otherwise it prints a
      warning, skips the index and changes no data. Responses unchanged
      (POST /api/admin/attendance still 201 { ok: true }).
      (2) at a gym where hasLiveAccessFeed() is true, a QR admission still
      writes its access event (affected_occupancy 0) and attendance, and the
      presence session it opened is closed at once (closure_reason
      'unknown', confidence 'estimated', exited_at NULL). Door sessions are
      never touched. A second QR scan within 4 hours at that branch is
      DUPLICATE (from the QR event, as there is no open session). Gyms
      without a door feed: unchanged.
      (3) entrance screens, staff with checkin.record (own branches only):
        GET    /api/checkins/displays       { displays: [{ id, label,
                                            branch, createdAt, lastSeenAt }] }
        POST   /api/checkins/displays       { branchId?, label? } -> 201
                                            { display, key } -- the key is
                                            returned ONCE (Cache-Control:
                                            no-store); only a hash is kept
        DELETE /api/checkins/displays/:id   { revoked: true }
      and the screen itself, NO login:
        GET    /api/checkins/display/code   header X-Display-Key: SKD1.<org>.
                                            <id>.<secret> -> { token,
                                            expiresAt, refreshInSec,
                                            gym: { name }, branch: { name } |
                                            null }. 401 display_invalid |
                                            display_revoked, 409
                                            self_checkin_disabled |
                                            branch_inactive, 429.
      The key is not a session: requireAuth refuses it and no other route
      reads it. New table checkin_displays (RLS tenant_isolation). Audit:
      checkin.display_created, checkin.display_revoked. Frontend: /entrance
      (public page; key in the URL #fragment, sent only in the header,
      credentials omitted). GET /display-code (staff session) is kept.
WHY — Final Person 3 audit: issues 1-3 (duplicate attendance, live-occupancy
      over-count at door gyms, staff session on a public screen).
IMPACT — Deploy: `npm run db:init` (one table; the attendance index when the
      data allows -- see docs/GYM_OPERATIONS.md §13.9 for the duplicate
      check). No new env var or dependency. Rate limits: display/code 30 per
      screen per address per minute (20 per address for malformed keys),
      create 10, delete 20 per user per minute.
```

## 6. Change log

| Date | Change | Owner |
|---|---|---|
| 2026-08-15 | Workout session timing: `started_at`, `duration_min` on workouts (§2.1) | Kaushal |
| 2026-08-15 | Calorie persistence fields on workouts (§4.1) | Kaushal |
| 2026-08-15 | `exercise_set_logs.is_synthesized` (§3.1) | Kaushal |
| 2026-08-15 | `calorieModel` service + provider architecture (§4) | Kaushal |
| 2026-08-15 | Workout completion made transactional; `POST /api/workouts/:id/start` added | Kaushal |
| 2026-08-15 | Calorie contract bumped to schema 0.2 (session/exercise/derived aggregates in `buildWorkoutCalorieInput`) | Kaushal |
| 2026-08-15 | Timing hardened: client-supplied `started_at` rejected; `duration_min` measured-only | Kaushal |
| 2026-08-15 | `/complete` returns 422 for `exercise_id` not belonging to the workout (no silent ignore) | Kaushal |
| 2026-08-15 | Training-data export layer: `services/intelligence/trainingData.js` + `scripts/export-training-data.js` — contract-0.2 features from actual completed sets, `is_synthesized` excluded, reserved label slot (no ground truth yet). Contract: `docs/training-data-contract.md` | Kaushal |
| 2026-08-16 | Phase 3B Step 1: `estimateWorkoutCalories()` made async; `ml` provider calls bounded by a hard timeout (`ML_TIMEOUT_MS`, `AbortController`/`Promise.race`) — a slow/hanging provider can never stall workout completion, falls back to `baseline` (new `ml_timeout` observability category). No change to validation, persisted contract, or API shape | Kaushal |
| 2026-08-16 | Phase 3B Step 2: training-data export gained an optional `--org <org_id>` scope (parameterized filter, unknown-org fails fast, bare `--org` fails fast); default cross-org behavior unchanged. Contract: `docs/training-data-contract.md` §1.2 | Kaushal |
| 2026-08-16 | Phase 3B Step 3: `ml` provider implemented — Sambhav's `skos-cal-v1` artifact ported (ESM, `mlModels/skosCalV1.js` + `skosCalV1.model.json`, coefficients unchanged) and wired via `calorieModel.js`; exercise-ID canonicalization (6 confirmed global `animation_key` mappings only, custom exercises never trusted) and gross→net-of-resting conversion added at the integration boundary. `ml` remains opt-in and dev/staging-only; `baseline` stays the production default. Contract: `docs/calorie-model-contract.md` §7/§8 | Kaushal |
| 2026-11-05 | Coupons: optional `couponCodes` on `/enterprise/billing/quote`, `pricing` in its response, `billing_quotes.discount_amount`/`coupons_json`, new `coupons`/`coupon_redemptions` tables, `/api/console/coupons/*` (SUPER_ADMIN) (§5.1, docs/COUPONS.md) | Kaushal |
| 2026-12-12 | Gym documents (waivers, contracts, policies): `/api/documents`, five `gym_document_*` tables, `documents.view`/`documents.manage` permissions, `/uploads/documents` closed, `notifyMany`, PDF storage helpers (§5.2, docs/GYM_OPERATIONS.md) | Person 3 |
| 2026-12-13 | Class booking: `/api/classes`, four `class_*` tables, `bookings.manage`/`classes.manage` permissions, member booking eligibility service, `zonedTimeToUtc`, five `class_*` notification types (§5.3, docs/GYM_OPERATIONS.md) | Person 3 |
| 2026-12-13 | Multi-location memberships: `/api/branches`, four branch tables and three columns, plan branch rules copied onto each new membership, home branches with change requests, `branches.manage`/`branches.transfers` permissions and manager branch scopes, the branch gate in member eligibility, added fields on `/api/manager` session/plans/members/staff and staff `/api/classes` reads, new error codes on `/api/admin/branches` (§5.4, docs/GYM_OPERATIONS.md) | Person 3 |
| 2026-12-16 | QR self-service check-in: `/api/checkins` (member pass, staff inspect/admit/deny, entrance code, owner switch), signed short-lived codes, `qr_token_uses` table, `gym_settings.qr_self_checkin_enabled`, `checkin.override` permission, optional `identity` on `ingestAccessEvent`, `requiredForCheckin` enforced (§5.5, docs/GYM_OPERATIONS.md) | Person 3 |
| 2026-12-16 | Audit fixes: one locked attendance writer + guarded unique index, QR admissions do not add to door-feed occupancy, entrance screens with a display-only key (`/api/checkins/displays`, `/api/checkins/display/code`, `checkin_displays`) (§5.5.1) | Person 3 |
