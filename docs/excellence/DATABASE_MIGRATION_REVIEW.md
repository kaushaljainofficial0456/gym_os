# Database Migration Review: production (`f62f973`) → `eng/phase0-stability`

**Method.** The migration was measured, not read off the code:
1. Built production's `f62f973` schema on the PostgreSQL engine (PGlite 0.6.2, Postgres 19 compiled to WebAssembly) and seeded it: 29 users, 25 clients, 25 subscriptions, 150 payments.
2. Snapshotted the catalogue: tables, columns, indexes, constraints, policies, RLS flags.
3. Ran this branch's `init-db` **twice**, snapshotting after each run.
4. Diffed the snapshots.

**Not done:** a rehearsal on a Neon branch. No Neon access was available, so that step is **BLOCKED**. It is step 2 of the production checklist.

**How to run it:** one command, `npm run db:init` (`backend/scripts/init-db.js`). The DDL comes from:
- `database/schema.sql` (`CREATE TABLE IF NOT EXISTS`),
- `backend/scripts/lib/managerPortalSchema.js` (`ADD COLUMN IF NOT EXISTS`, indexes, role CHECK),
- the `MIGRATIONS` list in `init-db.js` (adds `users.sessions_revoked_at`),
- `database/rls.sql` (policies).

## 1. What it adds (measured)

### New tables (5)
`account_invites`, `gym_audit_logs`, `gym_leads`, `member_notes`, `payment_adjustments`. Each gets RLS **enabled and forced** with one `tenant_isolation` policy (5 policies in total).

### New columns on existing tables (30)
All are nullable, except two that have a constant default (a metadata-only change on PostgreSQL 11+, so no table rewrite).

| Table | Columns |
|---|---|
| `clients` (7) | `address`, `date_of_birth`, `emergency_contact_name`, `emergency_contact_phone`, `referral_source`, `registered_by`, `registration_notes` |
| `gym_memberships` (2) | `invited_by`, `permissions_json` |
| `gym_settings` (1) | `membership_activation TEXT NOT NULL DEFAULT 'ON_CREATE'` |
| `packages` (5) | `created_at`, `description`, `duration_count`, `duration_unit`, `updated_at` |
| `payments` (5) | `created_at`, `idempotency_key`, `notes`, `recorded_by`, `reference` |
| `subscriptions` (9) | `created_at`, `created_by`, `discount_amount REAL NOT NULL DEFAULT 0`, `idempotency_key`, `kind`, `list_price`, `notes`, `paused_at`, `previous_subscription_id` |
| `users` (1) | `sessions_revoked_at INTEGER` (Phase 0) |

### New indexes (20)
There are 14 on the new tables and 6 on existing tables:
- `idx_payments_client` on `payments(client_id, paid_at)`
- `idx_payments_sub` on `payments(subscription_id)`
- `idx_subs_client` on `subscriptions(client_id, start_date)`
- `idx_packages_org` on `packages(org_id, status)`
- **Unique, partial:** `idx_payments_idem` on `payments(org_id, idempotency_key) WHERE idempotency_key IS NOT NULL`
- **Unique, partial:** `idx_subs_idem` on `subscriptions(org_id, idempotency_key)`, with the same `WHERE` clause

Both unique indexes cover only rows with a non-null key. Every existing row has `NULL` there, so building them can't fail on existing data.

### Constraint changes on existing tables
- `users_role_check` is **dropped and re-created**, widened from `SUPER_ADMIN, GYM_OWNER, TRAINER, CLIENT` to add `MANAGER`. This happens inside one `DO` block, which is atomic.
- New `NOT NULL` constraints on the two defaulted columns above.

## 2. Destructive or irreversible operations

| Operation | Destructive? | Notes |
|---|---|---|
| `DROP CONSTRAINT users_role_check` and re-`ADD` | Replaces a constraint with a strict superset; **no data change** | The only `DROP` in the migration. Reverting it is possible only while no user has role `MANAGER`. Adding the CHECK takes an `ACCESS EXCLUSIVE` lock on `users` while it validates every row; that is sub-second at today's size. |
| Everything else | No | No table, column, index or data is removed or rewritten. Row counts are identical before and after (checked). |

## 3. Idempotency

**PASS.** The second run changed **0** tables, columns, indexes, constraints, policies and RLS flags. Data counts were unchanged on both runs. After the migration, `db:check` (the Vercel build gate) reports `OK — 164 tables verified`.

## 4. Compatibility with the application running in production today

**PASS.** The `f62f973` code (what production runs) was booted against the **migrated** database. Results:
- Owner, trainer and member logins: 200.
- `/api/auth/me`, Home overview, pulse, Business overview: 200.
- New subscription: 201. Desk payment: 201.
- Trainer clients list and member profile: 200.
- Change password: 200.

Reasons it's compatible:
- New columns are nullable or defaulted.
- The CHECK is a superset of the old one.
- The unique indexes ignore `NULL` keys.
- The new tables are unused by the old code.

**So the migration can run before the deploy, and production stays healthy in between.** The Phase 0 code passes the same smoke test on the migrated database.

## 5. Permissions required for `skos_app` (the runtime role)

`init-db` issues **no GRANTs**. What `skos_app` needs:
- `USAGE` on schema `public`.
- `SELECT, INSERT, UPDATE, DELETE` on the 5 new tables.
- The same rights on the altered tables (these already exist).
- `SELECT, UPDATE` on `users.sessions_revoked_at`. Column-level grants aren't used, so table-level rights cover it.

Who should run `db:init`: the **admin/owner role** (e.g. `neondb_owner`), **not** `skos_app`.
- If `skos_app` creates the new tables, it owns them.
- An owner can `DISABLE ROW LEVEL SECURITY`, so RLS would no longer bind `skos_app` on those tables. The hardening branch's `rls-verify.js` flags this as a failure.

**Read-only checks for the founder.** Run these as admin on the Neon backup branch first. They print no secrets.
```sql
-- runtime role must not bypass RLS
SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'skos_app';
-- who owns the tables (must NOT be skos_app)
SELECT tablename, tableowner FROM pg_tables WHERE schemaname = 'public'
  AND tablename IN ('users','payments','subscriptions','payment_adjustments','gym_audit_logs','account_invites','member_notes','gym_leads');
-- will new tables be usable by skos_app automatically?
SELECT pg_get_userbyid(defaclrole) AS for_role, defaclacl FROM pg_default_acl WHERE defaclobjtype = 'r';
-- after the migration: skos_app's rights on the new tables
SELECT table_name, string_agg(privilege_type, ',' ORDER BY privilege_type) FROM information_schema.role_table_grants
 WHERE grantee = 'skos_app' AND table_name IN ('payment_adjustments','gym_audit_logs','account_invites','member_notes','gym_leads') GROUP BY 1;
```
If the last query returns fewer than 5 rows, or any row lacks `DELETE,INSERT,SELECT,UPDATE`, grant them, as admin, after the founder approves:
```sql
GRANT SELECT, INSERT, UPDATE, DELETE ON payment_adjustments, gym_audit_logs, account_invites, member_notes, gym_leads TO skos_app;
```

## 6. Rollback and recovery

| Situation | Action |
|---|---|
| The migration errors part-way | Re-run it; every statement is `IF NOT EXISTS`. Already-applied pieces are no-ops, and old code keeps working on a partial schema (all additions). |
| The new code misbehaves after deploy | **Roll back the code only:** redeploy the previous Vercel build. The old code runs on the new schema (section 4). No schema rollback is needed. |
| The schema itself must be removed | Not recommended. Dropping the 5 tables deletes any Manager Portal data entered since (notes, leads, refunds, audit log). If ever required: drop the 5 tables, then restore the old `users_role_check`, which works only if there are no `MANAGER` users. The 30 columns can stay; they're harmless. |
| Catastrophic | Restore from the **Neon backup branch** taken just before (checklist step 1). Every production write after the branch point is lost, so this is a last resort. |

## 7. Verdict (stage 1)

The migration is additive, idempotent, compatible with the running code, and rehearsed on the PostgreSQL engine. **It is ready for founder approval to rehearse on a Neon branch, then to run on production.** It has **not** been run on Neon or production.

---

## 8. Update 2026-12-08: the fail-closed RLS migration (`eng/phase0-security-integration`)

The branch now carries **two** database changes, applied in **two stages**.

| Stage | Command (as the admin role) | What it does |
|---|---|---|
| 1 | `npm run db:init` | Everything in sections 1–6 above. **Policies are left unchanged** while any fail-open policy exists: `init-db` prints `RLS policies NOT changed`. |
| 2, after the new code is live | `RLS_FAIL_CLOSED=apply npm run db:init`, or `psql -f database/migrations/2026-11-16_rls_fail_closed/up.sql` | Drops every policy in the schema and writes the fail-closed set. The self-check aborts the whole transaction if any fail-open policy, un-forced table or unprotected tenant table remains. |
| Rollback of stage 2 | `psql -f database/migrations/2026-11-16_rls_fail_closed/down.sql` | Restores exactly `fbbe8a7`'s fail-open policies, including the 5 Manager Portal tables. |

### Measured on the PostgreSQL engine, from production's schema (`evidence/upgrade-rehearsal.out.txt`)

**Starting point:** production's `929d32e` schema, built by that commit's own `init-db` and seeded. It had 159 tables, 123 fail-open policies and no Manager Portal tables.
- The previous rehearsal used `f62f973`. The exact commit production serves should be confirmed in Vercel.

**Results:**

| Step | Result |
|---|---|
| Stage 1 (`db:init`) | Refused the policy swap (123 fail-open). `db:check`: `OK — 164 tables`. The 5 new tables exist **with RLS off** until stage 2. |
| Stage 2, run twice | 0 fail-open, 216 policies. The 5 Manager Portal tables are enabled, forced, 1 policy each. The second run is identical. |
| `down.sql` | 128 policies, all fail-open (the `fbbe8a7` set). Manager Portal tables keep their policies. |
| `up.sql` again | 216, 0 fail-open. |

### Code × policy compatibility, as a NOSUPERUSER NOBYPASSRLS role (`evidence/compat-matrix.out.txt`)

The smoke test covers:
- login (owner, trainer, member),
- `/me`,
- Home, pulse, Business overview,
- new subscription, desk payment,
- trainer clients, member preferences,
- change password.

| | Fail-open policies (production today) | Fail-closed policies |
|---|---|---|
| Old code (`929d32e`) | **Works** (the rollback state) | **Breaks**: sees no rows. This is why code goes first. |
| New code (this branch) | **Works** (the deploy window) | **Works** |

**About the 409 on "desk payment":** it is the duplicate-payment guard. The smoke runs paid the same member the same amount within a minute, back to back.

**Not verified: Neon.** Real sessions and pooling, and the production role's grants and ownership, need the Neon branch (checklist section B).

### Permissions for stage 2

- Run it as the **owner/admin** role.
- `skos_app` needs no new rights beyond section 5.
- `skos_app` must **not** own tables and must **not** have BYPASSRLS. Check with `node backend/scripts/rls-verify.js`.
