# Manager Portal — engineering audit (2026-12-17)

Branch `feat/manager-portal` at `1b62e9e`, plus the uncommitted changes listed in §C. Nothing was committed, pushed, merged, deployed or migrated. All testing ran on in-memory SQLite and on a throwaway local SQLite database.

## A. Executive summary

**Quality.** The portal's own API (`/api/manager/*`) is carefully built:
- three gates on every route (session, portal access re-read from the database, per-permission check);
- the gym always comes from the verified token;
- every query filters by `org_id`;
- money is computed on the server in paise;
- invites are hashed, single-use and expire after 7 days.

**Major issues found.** All four are fixed and covered by tests.

1. **High: Managers could read and write members' private coaching messages.** `/api/messages` treats every non-client account as the trainer side. A Manager account with only "View the dashboard" got `200` with full message threads for any member of its gym. This was reproduced against the running API.
2. **Medium: the community API had the same pattern.** A Manager got the trainer/owner read-only view of the community feed, PRs and members.
3. **Medium: Today leaked member details past permissions.** `/api/manager/today` needs only `dashboard.view`, but returned member names, phone numbers, dates of birth and amounts owed, bypassing `members.view` and the money permissions. The dashboard's expiring list also returned amounts owed without a money permission.
4. **Medium: invite links survived deactivation.** A switched-off Manager or member could still claim the account through an unused link, and the owner could send a fresh link to a deactivated person.

**Also fixed.**
- **Super admin redirect.** The new "Manager" sign-in tab would have sent a platform super-admin to a portal that refuses them (`isOwner` includes `SUPER_ADMIN`).
- **Dashboard figure over 100%.** It showed "360% of active members", because check-ins include people whose membership has lapsed.

**Critical risks still open.** These are not code defects; each needs the founder or an environment.
- The PostgreSQL row-level-security tests have never run on this branch: there's no `TEST_DATABASE_URL`, and CI never ran because there's no PR.
- Production `db:init` has not run.
- Invite email delivery needs Resend configured.

## B. Technical audit

### Authentication
- One auth system. `/login` and `/manager/login` both use `POST /api/auth/login`, and the JWT carries the database role.
- `requireAuth` re-checks that the account is active on every request, so deactivation ends open sessions. This is tested.
- Expired or invalid sessions get a `401` from the API, and the portal then shows sign-in.
- **Login tab.** The "Manager" tab is only a navigation preference, kept in `localStorage` (`barbell-last-role`):
  - A **MANAGER** account always opens the portal.
  - A **GYM_OWNER** opens it only with "Manager" picked.
  - **TRAINER, CLIENT and SUPER_ADMIN** are unaffected.
  - The portal asks `GET /api/manager/session` on every load, so changing `localStorage` or typing the URL grants nothing. Verified: a trainer who opens `/manager` gets "No access".
- **Redirect loops.** None found. `/manager` sends someone who hasn't accepted the terms to `/legal`, which then returns to `/manager`. A MANAGER who opens `/app/trainer` or `/app/client` is sent to `/manager`. The refusal page offers sign out and "Go to my app", but doesn't redirect automatically.

### Authorization (server)
- **Inside the portal.** `resolvePortalAccess` grants access when the token says GYM_OWNER and the database confirms an active owner of this gym, or when there is an ACTIVE MANAGER `gym_memberships` row. `staff.manage` can never be granted. Permissions are re-read on every request.
- **Outside the portal.** I probed 30 shared endpoints with a real MANAGER token. After the fixes, a MANAGER can reach only:
  - its own notifications (empty);
  - the gym's attendance policy (mode, grace minutes);
  - tournaments, where it appears as a findable non-staff participant (low risk, noted in §E).

  Everything else returns 403 or 404, including clients, trainer, enterprise, admin, dashboard, reports, insights, alerts, access control, console, messages and community. `access.js` is gated by `requireRole('GYM_OWNER','TRAINER')`, so the per-gym MANAGER grant in the shared permission matrix never applies to MANAGER accounts.
- **Owner-only routes are refused for managers:** staff create/edit/deactivate/invite, settings, and the audit log. Tested.

### Multi-tenancy
- No portal route reads a gym id from the URL, query or body. Every member, membership and payment lookup is `id AND org_id`.
- Tested: gym A's manager gets 404 on gym B's ids, and a token re-minted for gym B is refused (no membership there).
- **Row-level security** (see `docs/RLS-BOUNDARY.md`) is defence in depth on the `db.tx()` path only. Portal reads and writes run inside `db.tx(..., { orgId })` on PostgreSQL, but the RLS test for the new tables has **never run against a real PostgreSQL database**.

### Database
- **No schema change in this audit.** The branch's existing migration is additive: new tables, new columns, and the `users.role` CHECK widened to allow MANAGER.
- `init-db.js` ran twice on a fresh SQLite database; both runs succeeded, so it is idempotent.
- `db-check` skips without `DATABASE_URL`.

### API
- Inputs are validated with zod.
- Rate limits cover writes, invites (per IP), receipts and CSV exports.
- Prices come from the plan row, never from the request. Payment rows are immutable, and every write that moves money carries an idempotency key.

### Frontend and UI/UX
- **Pages checked in the browser:** Today, Check-in, Members, Enquiries, Dashboard, Payments, Plans, Reports, Managers and Settings, at a phone-sized width (800 px pane), with live data.
- **Restricted manager:** sees only its permitted screens, and a polite "You don't have access to members" elsewhere.
- **Look:** consistent with the portal's own scoped design (`manager.css`).
- **Console:** no errors on fresh page loads.
- **Owners:** the sidebar has an "Owner workspace" link back to the main app.

### Performance
- Fixed query counts; no N+1 found.
- `loadGym` (used by 8 routes) loads the whole gym's members and memberships per request and pages through them in memory. That's fine for hundreds of members; at several thousand, move filtering and paging into SQL.
- Search is debounced.
- The bundle budgets pass. Initial JS is 93.9 of 95 kB, and initial CSS is 20.8 of 21 kB, so there's little headroom.

## C. Changes made

| File | Problem | Fix | Why |
|---|---|---|---|
| `backend/src/routes/messages.js` | Any non-CLIENT, including MANAGER, was treated as the trainer side | Router gate `requireRole('CLIENT','TRAINER','GYM_OWNER','SUPER_ADMIN')` | Fails closed for MANAGER and any future role; no change for existing roles |
| `backend/src/routes/community.js` | Same pattern ("trainers/owners have read-only access" was coded as "not a client") | Same router gate | Same |
| `backend/src/routes/manager.js` (`/today`) | Member names, phones, birthdays and dues shown with `dashboard.view` only | Renewals and birthdays need `members.view`; dues need `members.view` plus a money permission; `outstanding` is null without a money permission | Each list follows the permission that guards the same data elsewhere |
| `backend/src/routes/manager.js` (`/dashboard`) | Expiring list carried `outstanding` without a money permission | Null unless `reports.financial` or `payments.record` | Same |
| `backend/src/routes/manager.js` (staff/member deactivate, re-invite) | Open set-up links survived deactivation; re-invite allowed while deactivated | Deactivation revokes open links in the same transaction; re-invite returns 409 while deactivated | Revoked people must lose every door |
| `backend/src/services/manager/invites.js` | Link checked the invite, not the account | `previewInvite` refuses an inactive account (`reason: 'inactive'`); new `revokeInvites()` | Covers links issued before this fix and any other route to "inactive" |
| `frontend/src/loginDestination.js` (new) | Landing logic split between Login and App; `isOwner` includes SUPER_ADMIN | One pure module: `opensManagerPortal`, `loginHome` | Login and App can't disagree; unit-testable |
| `frontend/src/App.jsx`, `frontend/src/pages/Login.jsx` | As above, plus the Manager tab from the previous change | Use the module | — |
| `frontend/src/pages/manager/Today.jsx` | Would crash on a list the server now withholds | Hides withheld sections; explains when nothing is visible | — |
| `frontend/src/pages/manager/Dashboard.jsx` | "360% of active members" | Percentage only when ≤100%, otherwise a plain explanation | Not misleading |
| `backend/test/managerPortal.test.js`, `frontend/test/*` | No coverage for the above | 3 new backend tests plus extended assertions, and new frontend unit tests | Regression protection |

## D. Testing report (actual runs)

| Test | Status | Details |
|---|---|---|
| Client login | Pass (unit tests and code path) | `loginDestination.test.js`: a CLIENT with Manager picked keeps `/app/client` |
| Trainer login | Pass (browser) | Manager tab picked → `/app/trainer`; `/manager` → "No access" (server 403) |
| Manager login | Pass (browser and API) | Terms → `/manager`; only permitted screens; `/app/trainer` → `/manager` |
| Owner login | Pass (browser) | Manager tab → portal; Owner tab → workspace |
| Manager authorization | Pass | Existing portal permission tests, plus the probe of 30 endpoints, plus a new messages/community/Today test |
| Tenant isolation | Pass (SQLite) / **not run (PostgreSQL)** | Cross-gym tests pass; the RLS test needs `TEST_DATABASE_URL` |
| Invitation flow | Pass | Single use, revoked on deactivation, no re-invite while deactivated, a fresh link works after reactivation |
| Backend suite | Pass | 2164 pass, 0 fail, 14 skipped (baseline 2161/0/14; +3 new) |
| Frontend unit tests | Pass | 294 of 294 |
| Production build and bundle budgets | Pass | `vite build` OK; all budgets met |
| Schema init | Pass (SQLite) | `init-db` twice on a fresh database |
| Lint / type check | Not configured | No ESLint config in the repo; no TypeScript |
| Playwright end to end | Not run | Playwright browsers not installed (would need a download) |

## E. Remaining issues

**Critical blockers (before merge or deploy)**
- Run CI or the PostgreSQL suite (`TEST_DATABASE_URL`), including the RLS tests for the portal tables. This needs a PR or a Postgres database.
- Production `npm run db:init` must run before the deploy (the founder's go-ahead; adds tables and widens the `users.role` CHECK).
- Configure `EMAIL_PROVIDER=resend` and `RESEND_API_KEY`, or managers never receive their set-up link.

**High**
- RLS covers only the `db.tx()` path app-wide (`docs/RLS-BOUNDARY.md`). Application-level `org_id` filtering is the real boundary for the rest of the app.
- Other shared routes may branch on "not a client" in ways this probe didn't reach (for example deep sub-routes). A gate by allowed role list on every shared router would close the whole class.

**Medium**
- Tournaments list a MANAGER as a findable participant.
- An owner who last chose "Manager" on a device opens the portal on that device's next sign-in. The tab is visibly selected, and the portal has an "Owner workspace" link.
- The waiver text needs a lawyer's review.
- No lint, type check or Playwright run in this pass.

**Future**
- Push `loadGym` filtering and paging into SQL for large gyms.
- The not-yet-built items in `MANAGER_PORTAL.md` §7.

## F. Production-readiness score (out of 10)

| Area | Score | Why |
|---|---|---|
| Architecture | 8 | Clean layering, one auth system, permission model re-read from the database |
| Authentication | 8 | Server-verified roles, immediate revocation; no MFA |
| Security | 7 | Four real leaks found and fixed today; similar ones may remain in shared routes |
| Tenant isolation | 6 | Strong at app level and tested on SQLite; RLS unproven on PostgreSQL |
| Functionality | 8 | Complete front-desk feature set with live data |
| UI/UX | 8 | Consistent, honest empty and no-access states; phone width works |
| Performance | 7 | Fine at small and medium gym size; whole-gym loads per request |
| Test coverage | 7 | Broad backend tests; no PostgreSQL run, no end-to-end run here |
| Maintainability | 8 | Well commented, small focused changes |
| **Production readiness** | **5** | Not shippable until the three critical blockers are cleared |
