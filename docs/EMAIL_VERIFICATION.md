# Email verification at sign-up

Member, trainer, independent and gym-owner sign-up create an account only after
a 6-digit code emailed to the address is entered. Server: 
`backend/src/services/signupVerification.js`. Screen: `frontend/src/components/auth/EmailCode.jsx`.

## Rules

| Rule | Value |
|---|---|
| Code | 6 digits, `crypto.randomInt`, stored only as an HMAC in `email_otps` |
| Expiry | 10 minutes |
| Resend | 60 s cooldown, 5 codes per address per hour; a new code cancels the old one |
| Wrong guesses | 5 per code |
| Reuse | A code works once |
| Domain | Must have MX records and not be a known disposable inbox |
| Already registered | Same response as a new address; the email says to sign in |

Production **and Vercel Preview** always require the code. Without a working
Resend setup, email sign-up answers 503 and creates nothing.

Accounts created by staff (owner adds a client, manager adds a member or
manager) get no code. Their address must be able to receive mail, and it is
marked verified when the person uses their invite or password-reset link.
Google sign-up is accepted only when Google reports the address as verified.

## Deploy, in this order

**Do not deploy before steps 1-3: email sign-up would be closed.**

Turning on `EMAIL_PROVIDER=resend` also starts real delivery of everything that
until now went to the mock outbox: password resets, member and manager invites,
and invoice emails. Check `FRONTEND_URL` before that: links are built from it.

Preview deployments need their own settings and a **non-production**
`DATABASE_URL`.

### 1. Resend: verify your domain
1. Create an account at <https://resend.com>.
2. **Domains → Add domain.** A subdomain such as `mail.yourdomain.com` keeps it
   separate from your normal mail.
3. Resend shows the DNS records for your domain: an MX and a TXT (SPF) record on
   the `send` subdomain and a TXT (DKIM) record at `resend._domainkey`. Copy the
   exact names and values from that screen into your DNS provider.
4. Recommended: add a TXT record `_dmarc` with `v=DMARC1; p=none;`.
5. Press **Verify** and wait until the domain shows *Verified*.
6. **API Keys → Create**, permission *Sending access*. Copy it once. Never commit
   it or paste it into chat.

Without a verified domain, `onboarding@resend.dev` delivers only to your own
Resend account address.

### 2. Vercel environment variables (Production, and Preview if you use it)

| Name | Value |
|---|---|
| `EMAIL_PROVIDER` | `resend` |
| `RESEND_API_KEY` | the key (mark Sensitive) |
| `EMAIL_FROM` | `Barbell <no-reply@mail.yourdomain.com>` (the verified domain) |
| `FRONTEND_URL` | your live site address (used in reset and invite links) |

`JWT_SECRET` must already be set; it also keys the code hashes.

### 3. Database migration (adds the `email_otps` table)

Back up first (in Neon, create a branch). Then, with the production
`DATABASE_URL` set in your shell:

```powershell
npm run db:init
```

```powershell
npm run db:check
```

It only adds things; no user is changed or removed. The Vercel build also runs
`db:check` and fails if the table is missing.

**If the app connects as a different database role than the one running
`db:init`** (for example `skos_app`), the new table needs a grant, or every email
sign-up fails with a 500. As the owner role, in the Neon SQL editor:

```sql
SELECT has_table_privilege('skos_app', 'public.email_otps', 'SELECT,INSERT,UPDATE,DELETE');
-- if false:
GRANT SELECT, INSERT, UPDATE, DELETE ON public.email_otps TO skos_app;
```

Then run `db:check` once more with the **app's** connection string.

### 4. Deploy
Merge to `main`. After changing environment variables, redeploy so they apply.

### 5. Verify on the live site
- [ ] Each of the four sign-up screens emails a code to a real inbox (check spam).
- [ ] No account can sign in before the code is entered.
- [ ] A wrong code is refused; the right one creates the account.
- [ ] "Resend code" sends a new one after 60 s and the old one stops working.
- [ ] A made-up domain and `x@mailinator.com` are refused.
- [ ] An existing account can still log in.
- [ ] Forgot password still arrives.
- [ ] Resend → Emails shows the messages as *Delivered*.

## Rollback

1. **Vercel → project → Deployments → the last good deployment → Instant
   Rollback.** It runs the old build with the old settings.
2. Vercel then stops auto-assigning new deployments to the domain; promote a
   deployment by hand when you are ready to go forward again.
3. Leave `email_otps` in the database. Old code never reads it, and accounts
   created meanwhile are ordinary accounts.
4. To undo it in git as well, revert the merge commit on `main`.

Do not try to switch the code off with variables: in production, removing
`EMAIL_PROVIDER` or the key closes email sign-up (503) rather than skipping the
check. Restore the database backup only if the migration itself damaged data.

Tabs opened before a deploy (or a rollback) run the old screen until reloaded.

## Real delivery test (needs your key; not done yet)

On a Preview deployment or your own machine, with the three variables set:

1. Sign up on each of the four screens with an inbox you can open. Confirm the
   message arrives, note how long it took and whether it landed in spam.
2. Enter the code; confirm you reach the app and can sign out and in again.
3. In Resend → Emails each message reads *Delivered*.
4. Temporarily set a wrong `RESEND_API_KEY`, redeploy, try again: you should see
   "We could not send the email" and no account. Restore the key.
5. Check the Vercel function logs for that window: no 6-digit code appears.

## PostgreSQL tests

```powershell
$env:TEST_DATABASE_URL = "postgres://user:password@localhost:5432/throwaway"; node --test backend/test/signupVerificationPg.test.js
```

CI runs this on every pull request. Never use the production database.

Checked locally on PostgreSQL 16.16 (2026-12-17): upgrading a database built
from `main` leaves existing users unchanged, the concurrency tests pass, and the
four sign-ups work with a `NOSUPERUSER NOBYPASSRLS` app role once it has the
grant above. Without the grant `db:check` fails, so the build stops. Not checked
on Neon itself.

## Existing accounts

Nothing is deleted, disabled or locked out. To list accounts never verified,
with `DATABASE_URL` set:

```powershell
node backend/scripts/audit-emails.js > unverified-accounts.csv
```

The file holds personal data: do not commit or share it. To re-verify someone,
ask them to use **Forgot password**; completing it marks the address verified.
Review `SUSPICIOUS` rows by hand.

## Local testing

`REQUIRE_EMAIL_CODE=true` turns the step on with the mock provider (mail stays in
memory and is not delivered). `EMAIL_DOMAIN_CHECK=on` turns on the MX check.

## Known limits
- The MX check cannot tell whether a mailbox exists; only the code does.
- The disposable-inbox list is not exhaustive.
- A code is consumed before the account row is written, so a server error at
  that moment means requesting a new code.
- "Forgot password" answers identically for all addresses, but replies slightly
  slower for a registered one.
