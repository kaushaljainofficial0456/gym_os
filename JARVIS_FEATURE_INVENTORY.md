# Gym OS Jarvis: owner feature inventory

Audited 2026-12-11 against `main` at `fbbe8a7`, from the code rather than from
docs. For each owner-facing capability: the backend operation that really
exists, its permission gate, whether it works end to end, and what Jarvis does
with it.

Status key:
- **Works**: route exists, is tenant-scoped, validated and tested.
- **Partial**: works, with a gap noted.
- **Missing**: the app has no such operation. Jarvis says so plainly and
  never fakes it.

Jarvis column: the registry action id (`backend/src/services/jarvis/actions/*`),
or "no" with the reason.

## Where the owner's business logic lives

| Layer | Route file | Gate | Notes |
|---|---|---|---|
| Manager Portal API | `routes/manager.js` (`/api/manager/*`) | `requireAuth` → `resolvePortalAccess` (owner, or an active MANAGER membership re-read per request) → `can(permission)` | The richest, best-tested layer: members, memberships, desk payments, adjustments, reports, check-ins, enquiries, staff, audit (`gym_audit_logs`). Idempotency keys on every money write. Transactions with `app.org_id` (RLS) on Postgres. **Jarvis's backbone.** |
| Owner business API | `routes/admin.js` (`/api/admin/*`, alias `/api/business/*`) | `requireAuth` → `requireRole('GYM_OWNER','SUPER_ADMIN')` → `orgScope` | Older owner screens: overview, attendance marks, analytics (joins/leaves/churn), trainers with load and attendance, settings, branches, online refunds. |
| Clients API | `routes/clients.js` (`/api/clients/*`) | owner / trainer (trainer scoped to own clients) | Trainer assignment is `PATCH /clients/:id { trainer_id }`. |
| Messages | `routes/messages.js` (`/api/messages`) | any signed-in staff, org-checked | Owner → member in-app message, mirrored into the member's notification centre. |
| AI Communication | `routes/followups.js` (`/api/followups/*`) | owner | Campaign-based calls/SMS/WhatsApp with consent, TRAI rules and a wallet. No "send now to these members" endpoint, by design. |
| Owner dashboard | `routes/dashboard.js` (`/api/dashboard/*`) | owner | Pulse, overview, attention list (adherence-based). |

## Members

| Capability | Backend operation | Gate | Status | Jarvis |
|---|---|---|---|---|
| Count members by status (active, expiring, expired, pending payment, frozen, owing) | `GET /manager/members` → `counts` | `members.view` | Works | `members.count` (L1) |
| Search a member by name, phone or email | `GET /manager/search?q=` | `members.view` | Works | `members.find` (L1), also used to resolve fuzzy names for every member action |
| List members with filters | `GET /manager/members?status=&owes=&plan=` | `members.view` | Works | `members.list` (L1) |
| Members whose membership ends on a day / within N days | derived from `GET /manager/members?status=ACTIVE` (`endDate`) | `members.view` | Works | `members.expiring` (L1) |
| Member profile (memberships, payments, notes, visits) | `GET /manager/members/:id` | `members.view` | Works | `members.profile` (L1) |
| Register a member (+ first membership + payment + receipt + invite) | `POST /manager/members` | `members.create` (+ `payments.record` when money is taken) | Works. 409 on an existing email or a duplicate phone (`confirmDuplicatePhone`). | `members.add` (L2, always confirmed: creates an account, may take money, sends an invite email) |
| Edit member details | `PATCH /manager/members/:id` | `members.edit` | Works | no (rare by voice, form-heavy; Jarvis opens the profile) |
| Add a note | `POST /manager/members/:id/notes` | `members.edit` | Works | `members.note` (L2) |
| Deactivate / reactivate | `POST /manager/members/:id/deactivate` / `reactivate` | `members.deactivate` | Works (nothing is deleted) | `members.deactivate` (L3), `members.reactivate` (L2) |
| Delete a member | none | — | **Missing by design** (records are kept; deactivation exists) | no: Jarvis explains and offers deactivation |
| Check a member in | `POST /manager/members/:id/checkin` | `checkin.record` | Works (warns on expired/owing, never blocks) | `attendance.check_in` (L2) |

## Memberships and plans

| Capability | Backend operation | Gate | Status | Jarvis |
|---|---|---|---|---|
| List plans | `GET /manager/plans` | `members.view` | Works | `plans.list` (L1) |
| Create / edit / archive a plan | `POST/PATCH /manager/plans`, `/plans/:id/archive` | `plans.manage` | Works | plan price change only: `plans.set_price` (L3, financial setting) |
| Quote a renewal / new membership | `POST /manager/members/:id/memberships/quote` | `memberships.manage` | Works | used inside `memberships.renew` to show dates and price before confirming |
| Renew / new / upgrade / downgrade | `POST /manager/members/:id/memberships` | `memberships.manage` (+ `payments.record`) | Works, idempotent | `memberships.renew` (L2, confirmed: money) |
| Extend by N days | `POST /manager/memberships/:id/extend` | `memberships.manage` | Works | `memberships.extend` (L2, confirmed) |
| Freeze / unfreeze | `POST /manager/memberships/:id/freeze` / `unfreeze` | `memberships.manage` | Works (unfreeze adds the frozen days back) | `memberships.freeze` (L2, confirmed), `memberships.unfreeze` (L2) |
| Cancel | `POST /manager/memberships/:id/cancel` | `memberships.manage` | Works | `memberships.cancel` (L3) |
| Activation policy (when an unpaid membership activates) | `PUT /manager/settings` | owner only | Works | `settings.activation_policy` (L3, financial setting) |

## Payments and collections

| Capability | Backend operation | Gate | Status | Jarvis |
|---|---|---|---|---|
| Record a desk payment against a membership | `POST /manager/memberships/:id/payments` | `payments.record` | Works: idempotent, no overpaying, 30 s duplicate guard, receipt issued | `payments.record` (L2, confirmed) |
| Refund / correct (ledger adjustment with reason) | `POST /manager/payments/:id/adjust` | `payments.adjust` | Works | `payments.refund` (L3) |
| Online (Razorpay) refund | `POST /admin/members/:clientId/membership/refund` | owner + `billing.refund` | Works, gateway-dependent | no: Jarvis opens Payments; gateway refunds stay a deliberate manual act |
| Pending dues (who owes, how much) | `GET /manager/members?owes=1`, `GET /manager/today` (`dues`) | `payments.record` / `reports.financial` | Works | `payments.pending` (L1) |
| Payment list for a period | `GET /manager/payments?from=&to=` | `payments.record` / `reports.financial` | Works | `payments.list` (L1) |
| Receipt PDF | `GET /manager/payments/:id/receipt` | `receipts.generate` | Works | no (binary file; Jarvis opens Payments) |

## Finance and revenue

| Capability | Backend operation | Gate | Status | Jarvis |
|---|---|---|---|---|
| Money collected in any window (net of refunds; gross; by method; by plan) | `GET /manager/reports?from=&to=` | `reports.financial` | Works | `finance.revenue` (L1) for today / this month / last month / a range |
| Monthly finance report (members + money + renewal rate) | `GET /manager/reports` | `reports.financial` | Works | `finance.report` (L1) |
| 6-month revenue trend | `GET /manager/dashboard` → `finance.trend` | `dashboard.view` + `reports.financial` | Works | `finance.trend` (L1) |
| This month vs last month | two report windows | `reports.financial` | Works (derived) | `finance.compare` (L1, BI: same-days comparison and full month, labelled) |
| CSV exports | `GET /manager/reports/export/:kind.csv` | `reports.financial` | Works | no (file download; Jarvis opens Reports) |
| Expenses, payroll, profit | none | — | **Missing**: the app records income only | no: Jarvis says profit cannot be computed because expenses are not recorded |

## Trainers and assignments

| Capability | Backend operation | Gate | Status | Jarvis |
|---|---|---|---|---|
| Trainer roster with load, at-risk clients, days in last 7 | `GET /admin/trainers` | owner | Works | `trainers.list` (L1), `trainers.performance` (L1, BI) |
| Assign a trainer to a member | `PATCH /clients/:id { trainer_id }` | owner / trainer of that client | **Partial**: the route does not check that `trainer_id` is a trainer of the same gym, and writes no audit row | `trainers.assign` (L2, confirmed). Jarvis only ever passes a trainer id taken from this gym's own roster, verifies the stored row afterwards, and writes its own audit row. Route hardening is listed as a follow-up. |
| Trainer shifts and attendance | `/api/attendance/*` | owner | Works | no (shift editing is form work; Jarvis opens Attendance → Trainers) |

## Attendance

| Capability | Backend operation | Gate | Status | Jarvis |
|---|---|---|---|---|
| Today's check-ins (count + names) | `GET /manager/checkins?date=` | `checkin.record` / `attendance.view` | Works | `attendance.today` (L1) |
| Check a member in | `POST /manager/members/:id/checkin` | `checkin.record` | Works | `attendance.check_in` (L2) |
| Undo a mark | `POST /admin/attendance { present:false }` | owner | Works | compensation for `attendance.check_in` |
| 14-day visit trend | `GET /manager/dashboard` → `visits` | `dashboard.view` | Works | `attendance.trend` (L1) |
| Last visit per member (inactive members) | none as a route | — | **Missing as an endpoint**; the data exists (`attendance`, `access_events`) | `insights.inactive_members` (L1): a read-only, org-filtered query in `services/jarvis/insights.js`, labelled as "check-ins recorded in Barbell" |

## Staff

| Capability | Backend operation | Gate | Status | Jarvis |
|---|---|---|---|---|
| List managers | `GET /manager/staff` | owner | Works | `staff.list` (L1, with trainers) |
| Invite / deactivate managers, permissions | `POST/PATCH /manager/staff…` | owner | Works | no: access changes stay a manual owner act (Jarvis opens Staff) |

## Notifications, reminders, AI Communication

| Capability | Backend operation | Gate | Status | Jarvis |
|---|---|---|---|---|
| In-app message to a member (+ notification centre) | `POST /messages` | org staff | Works | `messages.remind` (L2 for one member, **L3 for several**): renewal / payment / we-miss-you reminders, written from a fixed template |
| Automated calls / SMS / WhatsApp | AI Communication campaigns (`/followups/rules`) | owner | Works in "off/test" mode; live sending blocked on provider verification (see `docs/AI_COMMUNICATION_PRODUCTION_READINESS.md`) | `followups.status` (L1), `followups.campaign_status` (L2: pause/resume a campaign). **No one-off calls or SMS**: consent and TRAI rules live in the campaign engine, and Jarvis does not route around them. |
| Number rotation to reach members who ignore the gym | — | — | **Refused by policy** (TRAI; see AI Communication decisions) | no |

## Enquiries (leads)

| Capability | Backend operation | Gate | Status | Jarvis |
|---|---|---|---|---|
| Enquiries due a follow-up | `GET /manager/leads?status=DUE` | `leads.manage` | Works | `leads.due` (L1) |
| Add an enquiry | `POST /manager/leads` | `leads.manage` | Works | `leads.add` (L2) |

## Analytics and insights

| Capability | Backend operation | Status | Jarvis |
|---|---|---|---|
| Joins / leaves / churn by month | `GET /admin/analytics?months=` | Works (churn defined in the route, null on an empty gym) | `insights.retention` (L1) |
| Renewal rate in a window | `GET /manager/reports` → `members.renewalRate` | Works | `insights.retention` |
| Renewals due, dues, birthdays, enquiries today | `GET /manager/today` | Works | `insights.today` (L1: "what needs me today") |
| Members slipping on training adherence | `GET /dashboard/attention` | Works | `insights.attention` (L1) |
| Forecasts, LTV | none | **Missing by design** (admin.js refuses to invent them) | no; Jarvis labels any projection it makes (pace to month end) as an estimate |

## Settings

| Capability | Backend operation | Status | Jarvis |
|---|---|---|---|
| Activation policy | `GET/PUT /manager/settings` | Works | `settings.read` (L1), `settings.activation_policy` (L3) |
| Gym profile, branding, payouts, Barbell billing | various | Works | no: Jarvis opens the right Settings page |

## Navigation targets (navigation registry)

Every owner page in `components/trainer/workspaceNav.js` plus the Manager
Portal's front-desk pages, with the filters each page actually reads from its
URL: Members (`?q=`, `?new=1`), Payments (`?record=1`), Attendance
(`?tab=trainers`), Insights, Messages, AI Communication, Trainers, Settings and
its sub-pages, and the Manager Portal's Today, Check-in, Members
(`?status=`), Payments, Reports and Leads. See `frontend/src/pages/jarvis/navRegistry.js`.

## Pre-existing gaps found during the audit (not fixed here, listed as follow-ups)

1. `PATCH /clients/:id { trainer_id }` accepts any user id: no same-gym,
   role=TRAINER check, and no audit row. Jarvis guards its own calls.
2. `vercel.json` sends `Permissions-Policy: microphone=()`, which blocks every
   browser speech feature in production (AskSK voice, voice food logging).
   Changed to `microphone=(self)` here because Jarvis voice needs it.
3. There is no endpoint for "last visit per member"; Jarvis adds a read-only
   query in its own insights service rather than a new public route.
