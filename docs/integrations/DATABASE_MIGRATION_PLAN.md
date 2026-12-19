# Database migration plan

## The change (additive only)

| Object | Change |
|---|---|
| `access_external_members` | new table (device directory), RLS forced |
| `access_membership_changes` | new table (expiry changes applied / proposed / recorded), RLS forced |
| `access_device_commands` | new table (command queue), RLS forced |
| `access_events.provider_device_id` | new nullable TEXT |
| `access_events.auth_method` | new nullable TEXT with CHECK on known values |
| `access_member_mappings.last_evaluated_at` | new nullable TEXT |

No existing column or row is modified. Versioned SQL: `database/migrations/2026-11-16_universal_device_integration.sql`.
Operator path (preferred): `npm run db:init` with the owner role, which applies `schema.sql`, the guarded
`MIGRATIONS` list in `backend/scripts/init-db.js`, and `rls.sql`.

## Rehearsal (2026-11-16, throwaway local Postgres 17 — never production)

| Check | Result |
|---|---|
| Fresh database, `db:init` twice | exit 0 both times |
| Database built by current `main` (ff8a7c8) + full seed data, then branch `db:init` twice | exit 0 both times |
| Row counts of 12 existing tables before vs after | identical (no data changed) |
| `db:check` (deploy gate) against the un-migrated database | **fails** (blocks the deploy, as intended) |
| `db:check` after the migration | passes |
| New tables: RLS enabled + forced + `tenant_isolation` policy | 3 / 3 |
| Runtime role without BYPASSRLS, gym B context | sees 0 of gym A's rows; inserting a gym A row refused |
| SQL file applied twice to a fresh `main` database | verification `3 \| 3 \| 3 \| 3` both times |
| SQL file result vs `db:init` result | identical columns (62) and indexes |
| New code paths on real Postgres (connector batch, dedup, mapping, replay, validity, evaluation, commands, overview) | pass, after fixing the bug below |

**Bug found by the rehearsal (pre-existing on `main` since 9fbbc12):** the access-event dedup query compared an
untyped parameter to NULL (`? IS NULL`), which Postgres rejects with error 42P18. On production Postgres this
would fail every access event that carries an event id — eSSL terminal punches, signed webhooks, REST polls, CSV
imports — while every SQLite test passed. Fixed (six places) with `CAST(? AS TEXT) IS NULL`; a test now fails the
build if the pattern reappears. Worth checking production logs for 42P18 from access ingestion.

## Production sequence (each step needs your approval)

1. Neon: create a backup branch of production.
2. Run `npm run db:init` with the owner role (`PG_ADMIN_URL`) — or paste the SQL file into the Neon SQL editor —
   **before** merging to `main` (the `db:check` build gate requires it).
3. Run the verification query at the end of the SQL file: expect `3 | 3 | 3 | 3`.
4. Confirm the runtime role sees the tables: `db:check` with the runtime `DATABASE_URL` passes.
5. Merge; Vercel deploys. All new providers stay off (no `*_ENABLED` set).

## Rollback

Code: revert the merge. Data: the new tables and columns can stay (nothing else reads them). To remove them, only
if nothing was written, see the commented rollback block at the top of the SQL file.
