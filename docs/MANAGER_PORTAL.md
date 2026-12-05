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

## 4. Tests

- **Manager portal backend tests** (`backend/test/managerPortal.test.js`): 24 pass. The Postgres RLS test is skipped without `TEST_DATABASE_URL`.
- **Full backend suite:** 2149 pass, 0 fail, 14 skipped.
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
  - a member refused at the portal and still able to use the member app.

## 5. Needs configuration

- **Email:** with the default mock provider, invites are not delivered, and the UI says so. Set `EMAIL_PROVIDER=resend` and `RESEND_API_KEY`.
- **Database migration:** run `npm run db:init` on each database. It is additive: new tables, new columns, and widening the `users.role` CHECK to allow MANAGER. On Neon this needs your go-ahead; it has not been run there.

## 6. Blocked or unverified

- PostgreSQL RLS for the new tables has not been run against a real Postgres database. No local Postgres or Docker was available; the test exists and runs with `TEST_DATABASE_URL`.

## 7. Not implemented

- Super Admin screens to create managers.
- A portal-specific reminder sender. Expiry and dues reminders come from the existing follow-ups engine, which reads the same `subscriptions` rows the portal writes, once the owner turns follow-ups on. Not checked: whether that engine skips a membership frozen in the portal (stored as coarse status `active`).
- Refunds live in their own table, so the owner's existing Business tab still shows gross figures.
- A new manager also goes through the existing terms screen on first sign-in (unchanged rule).

## 8. Try it locally

```
npm run db:init
npm run dev
```

1. Sign in at `/manager/login` as the seeded owner (`owner@ironforge.in`).
2. Use Managers → "Add manager".
3. With the mock email provider, read the setup link from the mock outbox (`backend/scripts/dev-throwaway-db.mjs` serves it on port+1), or configure Resend.
