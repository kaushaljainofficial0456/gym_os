# Release 2026-12-19: payments, member import, security

One release, one database update, one deploy. It contains:

| PR | What | Schema change |
|---|---|---|
| #46 | Razorpay fixes: invoices, dashboard refunds, duplicate history, pending refunds | `invoices.provider_payment_id`, `refunds.provider_status`, 3 unique indexes |
| #47 | Existing-member import, invite, claim, link an existing account | `clients` identity columns, `member_import_batches`, `member_import_rows`, `member_invites`, `gym_setup_progress` + RLS |
| #49 | Security hardening | `users.password_changed_at` |

**Optional add-ons**, opened against this release branch. Merge any you want
into `release/2026-12-19` *before* step 4, so they share the same database
update and deploy:

| PR | What | Schema change | Needs |
|---|---|---|---|
| #51 | Ask Barbell, the owner's assistant | none | nothing |
| #52 | Two-step sign-in for owners and admins (optional per owner) | `users.mfa_*`, `mfa_recovery_codes` | `MFA_SECRET_KEY` (step 0) |
| #53 | AI calls: recorded-voice prompts play | none | one test call after deploy |

After merging any of them, run `git pull` in this checkout before step 2.

Every change is additive: `db:init` never drops, truncates or rewrites data. The
unique indexes are skipped with a warning (nothing deleted) if old duplicate
rows exist. The site running today keeps working on the migrated database, so
**the database goes first, then the merge.** Merging first only makes the Vercel
build fail at `db:check` (production stays on the old version).

Run every command from this release branch's checkout
(`gym_os/.claude/worktrees/release`), **not** the main `gym_os` folder (that one
is on an old branch whose `schema.sql` lacks these tables).

## 0. Vercel environment (before the merge)
In Vercel → gym-os → Settings → Environment Variables, **Production**:
- `ACCESS_SECRET_KEY`: 32+ random characters (for example a password manager's
  generated password). Without it, saving NEW door-access credentials returns
  503; existing ones keep working.
- Remove `ALLOW_MOCK_PAYMENTS_IN_PRODUCTION` (no longer needed).
- Only if #52 is merged in: `MFA_SECRET_KEY`, 32+ random characters, a
  different value from `ACCESS_SECRET_KEY`. **Never change it once set**:
  owners who turned two-step on would be locked out. Without it, two-step
  sign-in shows as unavailable and sign-in works as today.

In the Razorpay dashboard → Webhooks: subscribe the existing webhook to
`refund.created`, `refund.processed` and `refund.failed` too.

## 1. Backup (Neon)
Neon console → project gym_os → Branches → New branch from `production`, named
`pre-release-20261219`. This is a copy to restore from, not a rollback button.

## 2. Install dependencies
```powershell
npm ci --prefix backend
```

## 3. Point at production with the OWNER role
Copy the `neondb_owner` connection string from Neon (Connect → role
neondb_owner). Paste it only into the terminal, never into a chat.
```powershell
$env:DATABASE_URL = '<owner connection string>'
```
If your Wi-Fi refuses `*.neon.tech` (ENOTFOUND), switch to a phone hotspot or
set the PC's DNS to 1.1.1.1 for the duration.

## 4. Check you are on the right database
```powershell
npm run db:check
```
It prints `target: user=… db=… neon.timeline_id=… tables=…` and FAILS
(missing columns) because the release is not applied yet. That is expected.
Confirm the timeline id is production's (starts `acd8571e`).

## 5. Migrate
```powershell
npm run db:init -- --target=production
```
Watch for `[payment-integrity] WARNING: … not created` lines: they mean old
duplicates exist; the app is still correct, the index is just not enforced yet.
Tell Claude if you see one.

**Preview caveat:** if production was never labelled, this run labels it. A
Vercel Preview build whose `DATABASE_URL` is the production database will then
fail `db:check` (by design). Production builds are unaffected.

## 6. Verify
```powershell
npm run db:check
```
Must print `[db:check] OK — N tables, …`.

## 7. Clean up the terminal
```powershell
Remove-Item Env:DATABASE_URL
```

## 8. Merge
Merge the release PR **with a merge commit** (not squash), as the owner account,
so Vercel deploys it and PRs #46, #47 and #49 close as merged.

## 9. After deploy
- `https://www.barbell.co.in/api/ready` returns 200.
- One real ₹10 payment and one refund; the invoice appears; the refund shows
  Processing, then Successful.
- Owner → Members → Import: upload a 3-row test sheet, then delete the rows.
- Optional: re-encrypt existing door credentials under the new key:
  `npm run access:secrets --prefix backend` (with the owner `DATABASE_URL` and
  `ACCESS_SECRET_KEY` set in the terminal).
- Users who change or reset their password are now signed out on other devices,
  and new passwords need 8+ characters.

## Rollback
Code: revert the merge commit on main (Vercel redeploys the previous version;
the added columns and tables are ignored by it). Data: restore from
`pre-release-20261219` only if data itself is damaged.
