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

`branch` must start with `acd8571e`. **Save a screenshot**: step 5 compares with it.

## 2. Backup

Neon, Branches, New branch from `production` at *now*, named `pre-biometric-YYYYMMDD`.
It is a copy to look things up in. Restoring it would lose everything written since.

## 3. Vercel (Production)

gym-os, Settings, Environment Variables:

* `ACCESS_SECRET_KEY`: if it is **not** set, add 32+ random characters. If it is set, leave it: changing it makes saved door credentials unreadable.
* `DATABASE_URL` must use the `skos_app` role, not `neondb_owner`.

## 4. Update the database

On a computer with Node 22, on the branch being released:

```powershell
npm ci --prefix backend
```
```powershell
$env:DATABASE_URL = Read-Host "Paste the OWNER connection string"
```
```powershell
npm run db:init -- --target=production
```

It must end with `Schema applied to PostgreSQL`. `REFUSED` means nothing was changed: stop and ask.

## 5. Verify

As the role the app uses, not the owner:

```powershell
$env:DATABASE_URL = Read-Host "Paste the skos_app connection string"
```
```powershell
npm run db:check
```
```powershell
Remove-Item Env:DATABASE_URL
```

* Must print `[db:check] OK — 174 tables, 136 row-level-security tables`. "SKIPPED" is **not** a pass. (The numbers grow if another release merged first.)
* Run the SQL of step 1 again: both table names are filled in, and no count is lower than in the screenshot.
* Can the app use the new tables? Both must be `t`:

```sql
SELECT t, has_table_privilege('skos_app', t, 'SELECT')
      AND has_table_privilege('skos_app', t, 'INSERT')
      AND has_table_privilege('skos_app', t, 'UPDATE')
      AND has_table_privilege('skos_app', t, 'DELETE') AS ok
  FROM (VALUES ('access_connectors'), ('access_connector_nonces')) AS x(t);
```

Only if one is `f`:

```sql
GRANT SELECT, INSERT, UPDATE, DELETE ON access_connectors, access_connector_nonces TO skos_app;
```

## 6. Preview and Development

* Preview needs its **own, empty** Neon database, not a branch of production: a branch copies members' data. Set it up with step 4 but `--target=preview`.
* Vercel, **Preview** only: `DATABASE_URL` (that database, `skos_app`), `JWT_SECRET` and `ACCESS_SECRET_KEY` (new random values, 32+ characters each).
* No production value may be ticked for Preview or Development.

## 7. Merge and check

Merge #55, then #66 (GitHub moves its base to `main`). After each deployment:

* `https://www.barbell.co.in/api/ready` answers 200.
* Owner, Front desk, Biometric access: Overview opens and existing eSSL devices and mappings are listed.
* A gym with an eSSL machine: the next scan appears under Attendance.

## Behaviour to tell gyms about

* eSSL/ZKTeco scans now follow the same rules as Hikvision: a second scan within 2 minutes is a repeat, a later one is an exit, and a counted scan marks the day present.
* Existing managers can now see and map biometric users. Connecting and removing devices stays with the owner until they allow it under Team.

## Rollback

Revert the merge commit on `main`. The older version ignores the two new tables, so leave them.
