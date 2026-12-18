# Manager Portal (PR #36) — production release runbook

Status: **not executed.** Everything below is for the person releasing, in order.
Nothing here has been run against production.

## What this release changes in the database

Compared with `main` (whose Manager Portal schema production already has, per
`6bf9984 chore: redeploy after prod db:init`), PR #36 adds only:

| Object | Kind | Effect on the code running in production today |
|---|---|---|
| `health_declarations` | new table + index | none — today's code never reads it |
| RLS on `health_declarations` (`tenant_isolation`, `member_self_read`, `member_self_delete`) | new policies, new table only | none |
| `gym_settings.health_form_in_app` | new column, `INTEGER NOT NULL DEFAULT 0` | none — existing INSERTs get the default |

Every change is additive and backward-compatible. **So `db:init` runs BEFORE the
merge**, while production still runs the current code, and the merge then
deploys code whose schema is already there.

`db:init` on PostgreSQL never drops, truncates or rewrites data. It uses
`CREATE ... IF NOT EXISTS` / `ADD COLUMN IF NOT EXISTS`, backfills only `NULL`
values, inserts seed rows only when absent, and swaps two CHECK constraints for
wider ones (each in a single atomic statement). `--force` is refused on
PostgreSQL. CI proves it is rerunnable and keeps rows (`dbCheckPg.test.js`).
Brief lock: replacing the `users.role` CHECK takes a short exclusive lock on
`users` while it validates existing rows — a no-op if already applied.

## 1. Backup (Neon)

In the Neon console, on the production project: **Branches → Create branch**
from the production branch at *now*. Name it `pre-manager-portal-YYYYMMDD`.
This is an instant copy-on-write snapshot. Note the time.

Also note the project's point-in-time-restore window (plan-dependent).

> **Backup is not rollback.** Restoring that branch replaces the database with
> its state at snapshot time: every member, payment, check-in written after it
> is **lost**. Because this migration is additive, the normal recovery is to fix
> forward or roll back *code* (step 8) — restore only if data itself is damaged.

## 2. Use the owner role

`db:init` runs DDL (`CREATE TABLE`, `CREATE POLICY`, `ALTER TABLE`), so it needs
the role that **owns** the tables (on Neon usually `neondb_owner`), not a
restricted app role. Check the owner in the Neon SQL editor:

```sql
SELECT tableowner FROM pg_tables WHERE schemaname = 'public' AND tablename = 'users';
```

Copy that role's connection string from the Neon console (**Connect**). Never
paste it into chat, a commit, or a ticket.

## 3. Confirm WHICH database (before anything writes)

From the repo root, on the commit being released (`feat/manager-portal` head):

```powershell
$env:DATABASE_URL = '<owner connection string from Neon>'
```

```powershell
npm run db:check
```

It prints a line like `target: user=… db=… neon.timeline_id=… tables=…`. Check
the `neon.timeline_id` matches the **production** branch in the Neon console.
Before migration it is expected to FAIL, listing `health_declarations` (and its
policies) and `gym_settings.health_form_in_app` as missing — confirming both
that you are on the right database and what will be added. Any *other* missing
item is unexpected: stop and investigate.

## 4. Record row counts (data-preservation baseline)

```sql
SELECT 'users' t, count(*) FROM users UNION ALL
SELECT 'clients', count(*) FROM clients UNION ALL
SELECT 'subscriptions', count(*) FROM subscriptions UNION ALL
SELECT 'payments', count(*) FROM payments UNION ALL
SELECT 'gym_memberships', count(*) FROM gym_memberships UNION ALL
SELECT 'attendance', count(*) FROM attendance;
```

## 5. Migrate

```powershell
npm run db:init -- --target=production
```

Since the hardening release, `db:init` on any non-local database **refuses to run
without `--target`**, and checks it against the label stored in the database
(`deployment_target`, written on the first labelled run together with the Neon
timeline id). It also refuses inside Vercel and with a role that does not own the
schema. The first labelled run on production prints `this database is now labelled
"production"`.

Expected output, ending with:

```
RLS policies applied to PostgreSQL
Schema applied to PostgreSQL
```

If it errors part-way: nothing has been dropped, everything already applied is
kept. Read the error, fix the cause, rerun the same command (it is idempotent).

## 6. Verify schema AND row-level security

```powershell
npm run db:check
```

Must print `[db:check] OK — N tables, 129 row-level-security tables and their
policies verified`. This now checks tables, columns (portal columns included),
RLS enabled + forced on all 129 tables, every policy with its command and roles,
no extra permissive policies, the portal indexes, and `users.role` allowing
`MANAGER`. Vercel runs this same check before every build.

## 7. Verify data is intact

Rerun the query from step 4: every count must be **≥** the baseline (live
traffic may add rows; nothing may disappear). Then clear the secret:

```powershell
Remove-Item Env:DATABASE_URL
```

## 8. Merge and watch the deploy

Only now merge PR #36. Vercel's production build runs `db:check && build`;
watch it pass. Smoke test: owner signs in → Manager tab → portal loads; open a
member → Health shows; invite a test manager to an address you control.

Code rollback (no data loss): Vercel → Deployments → previous production
deployment → **Instant Rollback**. The old code runs fine on the new schema.

---

# Email checklist (manager and member set-up links)

Set in Vercel → Settings → Environment Variables, **Production** scope:

| Variable | Value | What happens if wrong |
|---|---|---|
| `EMAIL_PROVIDER` | `resend` | Anything else → mock provider: nothing is sent. The portal tells the owner "Email is not configured on this server, so the account setup link was NOT sent." |
| `RESEND_API_KEY` | from Resend → API Keys (sending access) | Missing → mock provider, same message as above. |
| `EMAIL_FROM` | e.g. `Barbell <no-reply@barbell.co.in>` | Unset, or on `resend.dev` → production **refuses to send** set-up links and logs `[invites] setup link not sent: EMAIL_FROM …` (Resend's test domain only delivers to the Resend account's own address). The domain must be **verified in Resend** (Domains → add `barbell.co.in` → add the SPF/DKIM DNS records it shows → Verify). |
| `FRONTEND_URL` | `https://www.barbell.co.in` (no trailing slash) | Unset → links would point to `http://localhost:5173`. Since `c35b34d`, production **refuses to send** such a link (or any `http://` link) and the owner sees "The server is not configured to send setup links"; the server logs `[invites] setup link not sent: …` (no secret). |

Properties verified in code and tests:

- The raw set-up token exists only in the emailed link. The API returns only
  `{ delivered, provider, error }` to the owner; only `sha256(secret)` is stored.
- Links are single-use (atomic `UPDATE … WHERE status = 'AVAILABLE'`), expire
  after 7 days, are revoked when a newer one is issued or the account is
  switched off, and are refused for switched-off accounts.
- The mock provider writes nothing to logs.
- Not covered by the guard: password-reset and email-verification links also
  use `FRONTEND_URL`; they rely on it being set correctly.

Verification after configuring (no real member needed): invite a manager using an
address you control; confirm the portal says "Account setup link emailed", the
email arrives from your domain, the link starts with `https://www.barbell.co.in`,
works once, and a second click is refused.

---

# Medical answers: `health.view` / `health.record` (implemented)

`members.view` no longer opens medical answers. Two new owner-granted
permissions, neither a default:

- **`health.view`**: `GET /api/manager/members/:id/health` with the full answers, the
  member's own words, the health flag and the signing history. Each opening is
  audit-logged as `member.health_viewed` (who and when, never the content).
- **`health.record`**: take a declaration at the desk. This was `members.edit`.

Without `health.view`, the member profile shows only the waiver status, who signed and
when. It no longer shows the yes/no flag. Lists and search never carried the answers.

**On release, existing managers lose access to the answers** (and to the desk form, if
they had `members.edit`) until the owner ticks the permission in **Managers →
Permissions**. This is deliberate least privilege; tell the owners.

Tests: `managerPortal.test.js`, "health.view is separate from members.view", and
`e2e/managerPortal.spec.js`.

# Other decisions

**Deactivated accounts.** Switching a manager off suspends the membership and
the account. Portal routes re-read the membership on every request (uncached), so
they refuse at once on every server instance — tested with a stale cache
(`managerPortal.test.js`, "revocation is immediate"). The 30-second per-instance
account cache only delays the 401 on non-portal routes a manager can reach: their
own notifications and profile, tournaments, attendance policy. No member data,
writes or money. No change recommended.

**Preview deployments and the production database.** The Neon project has only
`production` and backup branches, so Preview almost certainly uses the production
database. The code now guards against this, but the fix is in Vercel and Neon:

1. In Neon, create the branch **`preview`** from `production` (Branches → New branch).
   It is a copy-on-write copy; production is not changed.
2. Get its connection string with the **runtime** role (`skos_app`, not the owner).
3. In Vercel → gym-os → Settings → Environment Variables → `DATABASE_URL`: make the
   existing value **Production only**, and add a second `DATABASE_URL` for **Preview**
   with the preview branch's string. Do the same for any other database variable.
4. Migrate and label the preview branch, with its owner role:
   `npm run db:init -- --target=preview`.
5. Label production at its next migration (`npm run db:init -- --target=production`).
   From then on, a **Preview build connected to the production database fails at
   `db:check`**, and so does a Production build pointed at a database labelled anything
   else. Do steps 1–4 first, or previews will stop building.

A label copied into a branch from production carries production's timeline id, so it is
ignored on the branch and replaced when that branch is labelled.
