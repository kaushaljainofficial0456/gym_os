# Release: Hikvision (#55) and Biometric access (#66)

Status: **not executed.** For the person with the Neon and Vercel accounts.
Never send anyone a connection string, password or secret value.

## What changes in the database

Two new, empty tables: `access_connectors` and `access_connector_nonces`, each with
one index and the usual tenant row-level-security policy. No existing table, column
or row changes. #66 needs nothing more than #55.

Rehearsed on a local PostgreSQL holding `main`'s schema, a seeded gym and an eSSL
connection: every row of every existing table was identical before and after, a
second run changed nothing, and `db:check` passed as the restricted `skos_app` role.
That is not evidence about production; steps 1 to 6 are.

**Database first, then merge.** If the merge comes first, the Vercel build stops at
`db:check` and the site stays on the old version.

Everything below is done in a browser, in this order. No password or connection
string is needed or shared.

## 1. Is it the right database? (Neon, read-only)

Neon console, project **gym_os**, branch **production**, SQL Editor:

```sql
SELECT current_setting('neon.timeline_id', true) AS branch,
       to_regclass('public.access_connectors') AS connectors,
       to_regclass('public.access_connector_nonces') AS nonces,
       (SELECT count(*) FROM attendance)             AS attendance,
       (SELECT count(*) FROM gym_presence_sessions)  AS visits,
       (SELECT count(*) FROM access_events)          AS scans,
       (SELECT count(*) FROM access_member_mappings) AS mappings,
       (SELECT count(*) FROM clients)                AS members;
```

`branch` must start with `acd8571e`. Save a screenshot.

## 2. Backup, and check it

1. Neon, Branches, New branch from `production` at *now*, named `pre-biometric-YYYYMMDD`. Leave auto-delete off.
2. Open the SQL Editor **on that new branch** and run the SQL of step 1 again. The counts must match the screenshot (`branch` will differ). That is the proof the backup can be read.

It is a copy to look things up in. Restoring all of it would lose everything written since.

## 3. Vercel, Production variables

gym-os, Settings, Environment Variables, **Production**. Look at the names only:

| Name | Needed |
| --- | --- |
| `ACCESS_SECRET_KEY` | Yes. If it is **missing**, add 32+ random characters. If it is there, leave it: changing it makes saved door credentials unreadable. |
| `DATABASE_URL` | Yes. Uses the `skos_app` role, not `neondb_owner`. |
| `JWT_SECRET`, `MFA_SECRET_KEY`, `CORS_ORIGINS`, `FRONTEND_URL`, `EMAIL_PROVIDER`, `RESEND_API_KEY`, `EMAIL_FROM` | Already in use by the live site. Do not change them. |

A variable only takes effect with the next deployment, so do this before step 6.

## 4. Add the two tables

Neon, branch **production**, SQL Editor: paste all of
[`database/releases/biometric-connector.sql`](../database/releases/biometric-connector.sql),
type the backup branch's name on the marked line, Run.

It must answer `OK` for both tables. `STOPPED, nothing changed` means exactly that: it
refuses without a backup name and on any branch that is not production.

Then run the SQL of step 1 on production once more: both table names are filled in and no
count is lower.

(`npm run db:init -- --target=production` with the owner role gives the same two tables;
`backend/test/releaseSqlPg.test.js` compares them.)

## 5. Preview and Development

* No production value may be ticked for Preview or Development. Untick them; do not delete them.
* Preview needs its **own, empty** Neon database, not a branch of production: a branch copies members' data. Set it up with `npm run db:init -- --target=preview`.
* Vercel, **Preview** only: `DATABASE_URL` (that database, `skos_app`), `JWT_SECRET` and `ACCESS_SECRET_KEY` (new random values, 32+ characters each).

This does not hold up the release: a preview without a database just does not start.

## 6. Merge, and check

Merge **#66** into `main` with a merge commit. It contains all of #55, so there is one
deployment and one commit to undo. Vercel then runs `db:check` against the production
database as the role the site uses, and deploys only if it passes. Its build log must say
`[db:check] OK — 174 tables, 136 row-level-security tables` and `user=skos_app`.
"SKIPPED" is **not** a pass.

After the deployment:

* `https://app.barbell.co.in/api/ready` answers 200.
* Owner, Front desk, Biometric access: Overview opens and existing eSSL devices and mappings are listed.
* A gym with an eSSL machine: the next scan appears under Attendance.

## 7. First real terminal

`docs/HIKVISION_FIELD_TEST.md`.

## Behaviour to tell gyms about

* eSSL/ZKTeco scans now follow the same rules as Hikvision: a second scan within 2 minutes is a repeat, a later one is an exit, and a counted scan marks the day present.
* Existing managers can now see and map biometric users. Connecting and removing devices stays with the owner until they allow it under Team.

## Rollback

* **Fast:** Vercel, Deployments, the previous Production deployment, Promote (Instant Rollback). Seconds; nothing is rebuilt.
* **Lasting:** revert the merge commit on `main`.

The older version ignores the two new tables, so leave them. No data has to be restored.
