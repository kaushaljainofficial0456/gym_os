# Manager Portal — implementation report (2026-12-05)

Branch `feat/manager-portal`. Nothing committed, pushed, deployed or migrated on any shared database.

## 1. What exists now

A front-desk portal at `/manager` for a gym's **owner** and the **managers** the owner adds.

- **Sign-in:** `/manager/login` signs in through the existing `POST /api/auth/login`, so there is no second auth system. It then asks `GET /api/manager/session` whether this account may use the portal.
- **Sidebar sections:**
  - Dashboard
  - Members (directory, registration, profile)
  - Plans
  - Payments
  - Reports
  - Managers (owner only)
  - Settings

## 2. Roles and access

| Role | How it gets in | What it can do |
|---|---|---|
| Super Admin | — | Not given portal access; its existing console is unchanged |
| Gym Owner | Existing account | Every permission; adds managers and sets their permissions |
| Gym Manager | New `users.role = 'MANAGER'` plus a `gym_memberships` MANAGER row, invited by the owner | Only the permissions the owner granted. They are re-read from the database on every request, so revoking one takes effect immediately |
| Gym Member | Existing account | No portal access (refused at sign-in) |

A MANAGER account has no trainer or member app. Every existing `requireRole` check denies it by default; tested: `/api/clients`, `/api/trainer/dashboard` and `/api/enterprise/status` all return 403.

**Tenant isolation:**
- The gym always comes from the signed token, never from the request body.
- Every query filters by `org_id`.
- On PostgreSQL every read and write also runs inside `db.tx` with `app.org_id` set, so row-level security (RLS) backs it up. New tables are added to `database/rls.sql`.

## 3. Features

**Registration**
- A three-step workflow: member details, then plan and payment, then review.
- One transaction creates all of these, or none of them: user, client, membership, payment, receipt and audit rows.
- An idempotency key means a double-click registers once and takes one payment (checked in the browser).
- Duplicate checks:
  - email already a member of this gym (with a link to their profile);
  - email belongs to an existing independent Barbell account (that person must join with the gym code; their data is not attached without their consent);
  - email used anywhere else;
  - shared phone number (allowed after confirmation).

**Plans**
- Duration is a count plus a unit (day, week, month or year); months are calendar months.
- Plans are archived, never deleted.
- A price change applies only to memberships sold afterwards.

**Payments**
- Status: Paid, Partially paid or Unpaid.
- Method: Cash, UPI, Bank transfer, Card or Other.
- Discount, payable and outstanding amounts are computed on the server in paise.
- Overpayment is refused.
- Payment rows are never edited. Refunds and corrections are separate signed adjustments with a reason and the staff member's name.
- A same-amount payment within 30 seconds is refused as a likely duplicate.

**Receipts**
- A printable PDF with a receipt number from the existing invoice machinery.
- Desk payments are stated as "recorded by gym staff, not verified by a payment gateway".

**Membership lifecycle**
- Covers new, renewal, upgrade, downgrade, extend, freeze/unfreeze (frozen days are added back) and cancel.
- Upgrades and downgrades come with a suggested pro-rata credit.
- Every change goes through the existing state machine, with history rows.
- Membership status is kept separate from payment status.
- The owner chooses when a sale becomes active: on creation, on any payment, or on full payment.

**Directory and profile**
- The directory has search, filters (status, payment, plan, registration dates), sorting and server-side paging.
- The profile shows the member's photo (set or removed at the desk; it is stored in the same `users.avatar` column the member's own app uses, so there is one photo), contact details, current membership, payments with receipts and adjustments, membership history, notes, activity counts (training content stays private) and account state.

**Dashboard and reports**
- Every figure comes from live queries.
- Money is shown only to holders of `reports.financial`.
- CSV exports: members, payments and dues, with protection against spreadsheet-formula injection.

**Accounts**
- No temporary passwords. People receive a one-time, 7-day setup link; only its hash is stored.
- A newer link revokes the older one.
- Deactivating someone takes effect on their next request.
- An append-only audit log is written inside the same transaction as the change it records.

## 3a. Front desk (added 2026-12-06)

**Why these features.** Gym software sold in India competes on the same few front-desk tools:
- QR or desk check-in;
- an enquiry (lead) pipeline with follow-up dates;
- WhatsApp renewal and dues reminders;
- birthday wishes;
- one search box across members.

Sources: [MyGymDesk on G2](https://www.g2.com/sellers/mygymdesk), [Okfit](https://okfit.in/gym-management-software), [Goclixy on renewals and check-in](https://saas.goclixy.com/blog/gym-membership-renewals-checkin-tracking-india), [Glofox vs PushPress](https://www.glofox.com/blog/glofox-vs-pushpress/), [Startuptalky's list of gym software](https://startuptalky.com/best-gym-management-software-platforms-list).

We built the subset that needs no paid integration and nothing faked. GST invoicing, UPI AutoPay, automatic WhatsApp sending and biometric or QR door hardware are not built (see §7).

| Screen | What it does | Backend |
|---|---|---|
| **Today** (`/manager/today`) | The desk's worklist. Shows renewals (ending within 7 days, or ended in the last 30 and not renewed), dues to collect, enquiries due today or overdue, and birthdays this week. Each row has Call and WhatsApp. | `GET /api/manager/today` |
| **Check-in** (`/manager/checkin`) | Type a name or phone digits, then press Enter. A green card means all clear. An amber card names the problem (expired, frozen, awaiting payment, starts later, owes money); the desk decides, the screen doesn't block. Today's list is alongside. A second check-in the same day is not double-counted. Deactivated members are refused. | `POST /api/manager/members/:id/checkin`, `GET /api/manager/checkins` |
| **Enquiries** (`/manager/leads`) | Pipeline New → Contacted → Trial → Joined, or Lost (needs a reason). Each enquiry has a source, an interest, a next follow-up date with quick picks, and notes. Shows counts per stage and the join rate. A phone number that already belongs to a member is flagged. **Register** opens member registration prefilled; the registration closes the enquiry as joined in the same transaction. | `GET/POST /api/manager/leads`, `PATCH /api/manager/leads/:id`; `leadId` on `POST /members` |
| **Search** (Ctrl/Cmd+K or `/`, from any screen) | Finds members (by name, email or phone digits) and enquiries; check a member in straight from the result; jump to any screen or action. | `GET /api/manager/search` |
| **Dashboard** | New summary header, icon stat cards, check-ins today, and a six-month money-in chart drawn from recorded payments net of refunds. | `finance.trend` on `GET /api/manager/dashboard` |
| **Member profile** | Check in, Call and WhatsApp in the header. The WhatsApp text matches the member: dues first, then renewal, otherwise a welcome. | — |

**WhatsApp and calls.** These are plain `tel:` and `wa.me` links with the message already typed. Nothing is sent until a person presses send in WhatsApp. A member with no phone number gets no buttons.

**Data.**
- New table `gym_leads`, created by `schema.sql` (`CREATE TABLE IF NOT EXISTS`), with RLS enabled and forced in `rls.sql`.
- Check-ins write to the existing `attendance` table: one row per member per day.
- Everything is audited: `member.checked_in`, `lead.created`, `lead.<stage>`, `lead.updated`.

**New permissions.**
- `checkin.record`: check members in at the desk.
- `leads.manage`: enquiries and follow-ups.

Both are in the default set for **new** managers. Managers created before this change don't have them until the owner ticks them under Managers. The screens show "no access" rather than failing.

**Fixed along the way:**
- "By payment method" listed UPI twice, because older rows store `UPI` and the desk stores `upi`. Methods are now grouped case-insensitively; stored data is untouched.
- Timestamps were shown on their UTC day, so a registration at 00:40 IST read as the previous day. They now show the local day.
- On a phone, a wide payments table widened the whole member page. It now scrolls inside its own box.
- Check-in warnings show dates as "9 Nov 2026", not "2026-11-09".

**Decluttered (2026-12-06, second pass).**
- **Dashboard.** 13 stat cards and 8 panels became:
  - 4 headline numbers, each compared with the same-length period before: active members, money in, new members, checked in today;
  - a "Needs attention" list that shows only real problems, or "All clear";
  - the money-in chart and a new 14-day visits chart;
  - three short lists.
  Removed as duplicate or noise: "Inactive" (it repeated Expired), the all-time total, zero-value cards, and the breakdowns by method and plan (still in Reports). The two date boxes became period buttons (this month, last month, 30 days, this year, custom).
- **Members.** Status tabs with gym-wide counts, including a new "Owe money" tab (`owes=1`), replace the seven-control filter bar. Plan, payment, other statuses and join dates sit behind "Filters". Sorting is one menu with each sort's natural direction. The Payment and Owes columns became one Balance column, and the phone number shows under the name.
- **Member profile.** Deactivate and Reactivate moved into a "⋯" menu, away from the everyday buttons.
- **API.** All additions, nothing renamed or removed:
  - the dashboard gains `previous`, `visits` and `membership.owing`;
  - the member list gains `counts` and the `owes=1` filter.

**Third pass (2026-12-06).**
- **Payments.** The "Recorded by" column is gone; the receipt cell says who recorded a payment, or "Paid online · verified". Filters have labels.
- **Plans.** The Benefits column shows only when some plan has benefits.
- **Reports.** Five plain numbers: new registrations, renewals (with the renewal rate), active members, money collected (gross and refunds shown only when there were refunds), and dues only when someone owes money.
- **Managers.** Each manager shows "N of M permissions" instead of the full list. The audit trail is now "Activity log" and names who was affected (`/audit` gains `subject`). It shows 15 entries, with "Show all" for the rest.
- **Today.** The extra Search button is gone; Ctrl+K and the sidebar already do it.

**Visual identity (2026-12-06).** The portal had the stock look: one rounded sans font, gradient buttons, pill badges. It now has its own look, scoped to the portal: the `mp-portal` class goes on `<html>` while the portal is open, so the rest of Barbell is unchanged.
- **Type.** Archivo, a variable font with a width axis, is self-hosted in `public/fonts` because the CSP allows only same-origin fonts. It is under the SIL Open Font License (`archivo-OFL.txt`).
  - Titles and big numbers are condensed and heavy, with tabular figures.
  - Labels and table headers are wide, small capitals.
- **Colour.** One signal orange (#FF7A3D dark, #C4470F light) marks the primary action and the active item. There are no gradients. Secondary buttons are neutral.
- **Shapes.**
  - The sidebar sits flush against the content, and the active item has a bar.
  - Headline numbers sit in a ruled scoreboard.
  - Tabs are underlined, and tables are ledgers with a hover marker.
  - Status badges are square chips with a dot.
  - Corners are tighter throughout.
- **Weight.** The styles live in the portal's own lazy-loaded `manager.css`, so the initial CSS bundle stays inside its budget.
- **Checked.** In the browser, in dark and light mode, at desktop and phone width (no horizontal overflow).

## 3b. Health declaration (added 2026-12-06; integrated with gym documents 2026-12-16)

Before this, registration took contact details and an emergency contact, but nothing about the member's health. How this fits with the gym's documents (waivers, contracts) is in `docs/GYM_OPERATIONS.md` §14.

**What the member fills in.**
- Eight yes/no questions: heart, chest pain, dizziness, other long-term conditions, medication, joints, pregnancy, and recent surgery.
  - The wording is Barbell's own, covering the topics standard pre-exercise screening covers.
  - Every question needs an explicit answer; a blank is not a "no".
- A short description whenever they answer "yes".
- A confirmation that the answers are true and that they will tell staff if their health changes. They tick it and type their full name.
- **The liability waiver is a gym document.** The owner links one in Settings (or starts from Barbell's standard wording). The member signs it in the same "Before you train" step, and it is versioned and evidence-hashed like every other gym document.

**Where it is filled in.**
- **At the desk.** Staff hand the gym's device to the member, who answers and signs themselves. This needs `health.record`, which is off for managers until the owner grants it.
- **In the member's app.** Only when the owner turns on "Ask members in the Barbell app" in Settings. It is off by default.
  - One "Before you train" sheet covers the health form and the linked waiver.
  - Other documents to sign appear as a link to Documents, not as more pop-ups.

**What staff see.**
- With `members.view` only: whether the form is current, due or not submitted. No flag and no answers.
- With `health.view` (off for managers by default): the red "Health flag", the answers, the member's own words, the confirmation they signed, and the history.
- The dashboard counts members "training without a current health form" (`healthFormDue`). The Members filter is `healthForm=due`.

**Rules.**
- A declaration is current for 365 days, and only for the current form version (`a1`). Declarations from the old combined form (`v1`) still count until they lapse and are kept as they were.
- Signing again adds a row; the newest row counts. The stored words never change after signing.
- Health answers and the flag never go into the audit log, notifications, emails or application logs. The log records only that a declaration was taken at the desk, and by whom.
- Declarations are included in the member's data export and deleted with their account.
- Independent (no-gym) members are never asked.

**Code.**
- Rules and questions: `backend/src/services/manager/healthDeclaration.js`.
- Linking to gym documents: `backend/src/services/manager/healthRequirements.js`.
- Standard waiver: `backend/src/services/documents/standardWaiver.js`.
- Table: `health_declarations`, with strict row-level security: no gym context means no rows, plus the member's own rows for reading and deleting.
- Settings: `gym_settings.health_form_in_app` and `gym_settings.health_waiver_document_id`.
- API:
  - `GET /api/manager/members/:id/health` (`health.view`).
  - `GET /api/manager/members/:id/health/form` and `POST /api/manager/members/:id/health` (`health.record`).
  - `GET`/`POST /api/me/health-declaration` and `GET /api/me/gym-requirements`.

- Screens: `components/HealthDeclarationForm.jsx` (shared), `HealthDeclarationGate.jsx` (the member's "Before you train" sheet), `pages/manager/HealthModal.jsx` and `components/documents/DeskSignModal.jsx`.

**Before relying on it.** The standard waiver is general wording, not legal advice. Have a lawyer check it suits the gym. To change it, publish a new version on the Documents screen.

## 4. Tests

- **Manager portal backend tests** (`backend/test/managerPortal.test.js`): 28 pass, including enquiries, check-in, Today, search, and each new route refusing another gym's ids. The Postgres RLS test is skipped without `TEST_DATABASE_URL`.
- **Full backend suite:** 2153 pass, 0 fail, 14 skipped.
- **Frontend:** `vitest` 289 of 289 pass; the production build succeeds; all bundle budgets are met.
- **End to end in a browser, on a throwaway SQLite database:**
  - owner sign-in;
  - dashboard;
  - registration with a partial payment and a double-click;
  - recording the balance;
  - overpayment refused;
  - receipt PDF;
  - CSV export;
  - adding a manager, using the invite link once (reuse refused) and manager sign-in;
  - permission-limited navigation and 403s;
  - a member refused at the portal and still able to use the member app;
  - (2026-12-06) adding an enquiry, registering it as a member (prefilled, enquiry closed as joined), checking in by keyboard, the amber warning for an expired member, a repeat check-in not double-counted, Ctrl+K search, and the dashboard chart.

## 5. Needs configuration

- **Email:** with the default mock provider, invites are not delivered, and the UI says so. Set `EMAIL_PROVIDER=resend` and `RESEND_API_KEY`.
- **Database migration:** run `npm run db:init` on each database. Since 2026-12-06 this also adds the `health_declarations` table and `gym_settings.health_form_in_app` (and, since 2026-12-16, the columns in `docs/GYM_OPERATIONS.md` §14.7); `db:check` fails the deploy until it has run. It is additive: new tables, new columns, and widening the `users.role` CHECK to allow MANAGER. On Neon this needs your go-ahead; it has not been run there.

## 6. Blocked or unverified

- PostgreSQL RLS for the new tables has not been run against a real Postgres database. No local Postgres or Docker was available; the test exists and runs with `TEST_DATABASE_URL`.

## 7. Not implemented

- Super Admin screens to create managers.
- A portal-specific reminder sender. Expiry and dues reminders come from the existing follow-ups engine, which reads the same `subscriptions` rows the portal writes, once the owner turns follow-ups on. Not checked: whether that engine skips a membership frozen in the portal (stored as coarse status `active`).
- Refunds live in their own table, so the owner's existing Business tab still shows gross figures.
- GST tax invoices, UPI AutoPay or other recurring billing, automatic (unattended) WhatsApp or SMS sending, and QR, biometric or turnstile check-in hardware. Each needs a paid provider or hardware and an account decision first.
- A new manager also goes through the existing terms screen on first sign-in (unchanged rule).

## 8. Try it locally

```
npm run db:init
npm run dev
```

1. Sign in at `/manager/login` as the seeded owner (`owner@ironforge.in`).
2. Use Managers → "Add manager".
3. With the mock email provider, read the setup link from the mock outbox (`backend/scripts/dev-throwaway-db.mjs` serves it on port+1), or configure Resend.
