# Pre-production audit: Health Declaration & Waiver (2026-12-07)

**Verdict after fixes: SAFE FOR PRODUCTION**, on the code in the fix commit that follows `492ad44` on `feat/manager-portal`.

- **F1 (High, privacy):** fixed and proven. No high-priority privacy issue remains.
- **F2 and F4 (Medium):** fixed and proven.
- **F5 (Low):** fixed and proven.

Three conditions apply before production. None of them is a code defect:

1. **Follow the migration order in §5.** Run `db:init` first, then deploy.
2. **Check the production runtime database role (F3).** This still needs production access, which was out of scope.
3. **Get the waiver text reviewed by a lawyer.** This is a product item from the handover, not an audit finding.

Not done, as instructed: no merge into `main`, no deploy, no production database access, no force-push.

## 0. Re-audit after fixes (2026-12-07)

| | |
|---|---|
| Code re-audited | `feat/manager-portal` = `492ad44` + the fix commit (`git log -1 -- docs/AUDIT_HEALTH_DECLARATION_2026-12-07.md`) |
| Database | A fresh disposable **PostgreSQL 16.16** on `127.0.0.1:56543` (embedded-postgres, downloaded again with approval, deleted afterwards). Databases `barbell_test` (test suites) and `barbell_audit` (attack harness). Never production. |
| Roles | Server user `audit_admin` is a superuser, like CI's `skos_test`. The attack harness connects as `audit_app` (`NOSUPERUSER NOBYPASSRLS`). The portal RLS test switches to its own `rls_app_<pid>` role (`NOSUPERUSER NOBYPASSRLS`) and asserts it. |

### 0.1 What changed

| Finding | Change |
|---|---|
| **F1** | `backend/src/routes/me.js` `POST /delete-account`:<br>(a) Health declarations are deleted **first**, in one transaction **inside the gym's context** (`db.tx(…, { orgId: client.org_id })`). The rows are counted again before commit. Any error, or any row left behind, returns **500 "Your account could not be deleted. Nothing was closed…"** with nothing else touched.<br>(b) `wipe()` now tolerates only "table/column does not exist" (PostgreSQL `42P01`/`42703`, SQLite "no such table/column") and rethrows everything else.<br>(c) Every personal-data step, now including the tournament anonymisation, runs **before** the account is anonymised and closed. A failure returns 500 with the account still able to sign in, and a retry finishes the job: every step is safe to repeat.<br>(d) The two `users` updates after closing (`google_id`, `username`) report an honest 500 ("closed, but one last step failed") instead of `ok`.<br>(e) `health_declarations` moved out of `CLIENT_DATA_TABLES`. The export reads it inside the gym's context. |
| **F2** | `database/rls.sql`: `health_declarations` is out of the shared fail-open loop. It has its own **strict** policy, swapped in one `DO` block: `USING / WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), ''))`. No context, an empty context or an unknown gym sees and writes nothing. Every reader was checked to set the context: the portal through `scoped()`/`write()` (all `loadGym`/`buildReport` callers), and the member app, export and deletion through `db.tx(…, { orgId })`. The other portal tables are unchanged, so the invite flow still works. |
| **F4** | `backend/test/helpers/followupsDb.js` has a new `restrictedPgDb()`. **Every** statement (inside `tx` or not) runs as a `NOSUPERUSER NOBYPASSRLS` role, and `whoami()` lets the test assert it. The portal RLS test uses it, and it fails if the role is a superuser or bypasses RLS. It now covers `health_declarations`: missing, empty, unknown and cross-gym context; deletion failure and success through the routes; the cascade. `.github/workflows/test.yml` gains the step **"Manager Portal on PostgreSQL (suite + RLS as a restricted role)"**. |
| **F5** | `backend/src/routes/manager.js` desk `POST /members/:id/health` reads the recorder's name in the same transaction, so the response carries `recordedBy`. |

New regression tests:
- `backend/test/accountData.test.js`, SQLite. The test db now uses real `BEGIN/COMMIT/ROLLBACK`. Three new tests:
  - the health delete fails, via a trigger with `RAISE(ABORT)`;
  - the health delete "succeeds" but removes nothing, via a trigger with `RAISE(IGNORE)`: the same shape as an RLS policy without context;
  - a later table fails.
- `backend/test/managerPortal.test.js`, PostgreSQL: the rewritten RLS test (above), plus a `recordedBy` assertion in the desk test.

### 0.2 Results (actual)

| # | Command | Result | PASS/FAIL |
|---|---|---|---|
| T1 | `npm test` (backend, SQLite) | 2172 tests: **2158 pass, 0 fail**, 14 skipped | PASS |
| T2 | `npm test --prefix frontend` | 28 files, **289/289** | PASS |
| T3 | `npm run db:check`, `npm run build`, `npm run check:bundle --prefix frontend` | OK; built; **all bundle budgets met** | PASS |
| T4 | `node --test backend/test/accountData.test.js` | **7/7**, including the 3 new deletion-failure tests | PASS |
| P1 | `TEST_DATABASE_URL=…/barbell_test node --test --test-concurrency=1 backend/test/managerPortal.test.js` | **31/31, 0 skipped**; the RLS test ran as the restricted role (asserted) | PASS |
| P2 | Same, plus `financialRls`, `communityPg`, after the final `rls.sql` | **53/53** | PASS |
| P3 | CI's other PostgreSQL steps: `groupByParamsPg`; `followups`, `followupsHardening`, `followupsPg` | 4/0, 58/0 pass/fail | PASS |
| C1 | **Negative control:** P1's RLS test with the **old** `rls.sql` (`git show HEAD:database/rls.sql`) | **fails** at *"no context at all: nothing"*. The test catches the fail-open policy. | PASS |
| C2 | **Negative control:** the new tests with the **old** `me.js` | SQLite: the 3 new deletion tests **fail**. PostgreSQL: the RLS test **fails**. The tests catch F1. | PASS |
| M5 | **Upgrade path**, as production will see it: `init-db.js` on an empty `barbell_audit` with the **old** `rls.sql`, then with the new one, then again | All exit 0. The policy went from `(NULLIF(…) IS NULL) OR (org_id = …)` to `org_id = NULLIF(current_setting('app.org_id', true), '')` for USING **and** WITH CHECK. 1 policy on the table after the re-run. `payment_adjustments` is still on the shared policy (unchanged). | PASS |
| A1 | `node audit.mjs <backend> postgres://audit_app@…/barbell_audit postgres://audit_admin@…/barbell_audit` (log `run4.log`) | **36 checks: 36 PASS, 0 FAIL**. All 34 original checks were re-run, and R8 is now a hard check. Two checks are new: R9 and D5. | PASS |

Key evidence from `run4.log`:

| ID | Evidence | Result |
|---|---|---|
| P0 | `current_user=audit_app rolsuper=false rolbypassrls=false` | PASS |
| X1–X3, R1–R7 | cross-gym API and database attacks: same results as the original audit | PASS |
| **R8** (F2) | 4 rows in the table. No context sees **0**, `''` sees **0**, an unknown gym sees **0**; gym A sees only its own org. No-context INSERT: `new row violates row-level security policy for table "health_declarations"`. No-context DELETE: `changes=0`, 4 rows after. | **PASS** (was INFO) |
| **R9** (F5) | desk `POST` → 201 `recordedBy="Owner A"`; `GET` `recordedBy="Owner A"` | **PASS** |
| D1 | `delete-account` → 200. The member's declarations went 2→0; other members' stayed 3→3; subscriptions kept. This ran as the NOBYPASSRLS role under the strict policy. | PASS |
| D2 | export 200, `health_declarations` rows=1, all the member's own | PASS |
| D3 | client row deleted → declarations cascade 2→0. The cascade runs beneath RLS. | PASS |
| **D4** (F1) | `REVOKE DELETE` → `delete-account` → **500** `{"error":"Your account could not be deleted. Nothing was closed: you can still sign in. Please try again, or contact support."}`. 1 health row left, and the user row is **unchanged** (`name:"Vani B2"`, real email). | **PASS** (was FAIL) |
| **D5** (F1) | Same member, `GRANT` restored. `GET /me/health-declaration` → 200 (still signed in). Retry → 200. 0 health rows left, 0 rows with the signed name anywhere, user `{"name":"Deleted member","active":0}`. | **PASS** |
| K1–K5 | no health content in the audit log, staff endpoints, other columns, error bodies or server output | PASS |

Notes on this run:
- Before the recorded run, one stray invocation of the harness connected as the superuser. Its output was discarded. It only seeded separate gyms under another run id and is not part of the evidence above.
- The disposable server was stopped, and its binaries and data deleted, afterwards. Port 55432 (another program's server) was not touched.

### 0.3 Finding status

| ID | Severity | Status |
|---|---|---|
| F1 | High (privacy) | **Fixed.** D4 and D5 pass; SQLite and PostgreSQL regression tests; negative control C2 |
| F2 | Medium | **Fixed** for `health_declarations` (R8, P1, C1). The other portal tables keep the shared fail-open policy on purpose (invite acceptance), unchanged. |
| F3 | Unverified | **Open: needs production access.** Check the runtime role before the deploy (§5 step 5). |
| F4 | Medium | **Fixed.** The restricted role is asserted in the test, and the CI step was added. CI itself hasn't run yet: it runs on the next push. |
| F5 | Low | **Fixed** (R9). |
| F6 | Info | By design, unchanged. |

---

# Original audit (on `492ad44`, before fixes)

**Original verdict: SAFE FOR PRODUCTION** (conditional: see F1, now fixed in §0). Every critical check passed when run: tenant isolation (API and database RLS), authorization, health-data leakage, the clean migration, and the regression suites. Three things come before production:

1. **Fix F1 (High) before merging.** Account deletion can report success while health data survives. It only happens if that database delete fails, but it is a privacy defect.
2. **Follow the migration order in §5.** Migrate first, then deploy.
3. **Verify the production runtime database role (F3).** It could not be checked without production access, which was out of scope.

| | |
|---|---|
| Code audited | `feat/manager-portal` at `492ad44` (= `origin/feat/manager-portal`), clean working tree |
| Database | Disposable **PostgreSQL 16.16** (embedded-postgres binaries), `127.0.0.1:56543`, databases `barbell_audit` and `barbell_ci`. Never production. |
| App role for attacks | `audit_app`: `NOSUPERUSER NOBYPASSRLS`, plain table grants. Precondition P0 proved it cannot bypass RLS. |
| Harness | `audit.mjs` (scratchpad, outside the repo). It runs the **real** `auth.js`, `manager.js` and `me.js` routes over HTTP, on the **real** PostgreSQL driver (`src/db.js` `getDb()`). Final run log: `run3.log`. |
| Code changes during the audit | **None.** Proposed fixes are below and not applied. |

Not done, as instructed: no production access, no merge, no deploy, no push.

---

## 1. Branch and migrations

| # | Command | Actual result | PASS/FAIL |
|---|---|---|---|
| B1 | `git rev-parse HEAD` / `git rev-parse origin/feat/manager-portal` / `git status --short` | Both `492ad4416e5b…`; tree clean | PASS |
| M1 | `DATABASE_URL=postgres://audit_admin@127.0.0.1:56543/barbell_audit node backend/scripts/init-db.js` on an **empty** database | exit 0: "Schema applied to PostgreSQL", "RLS policies applied to PostgreSQL" | PASS |
| M2 | Same command a second time (idempotency) | exit 0, no errors | PASS |
| M3 | `node backend/scripts/db-check.js` against it | `[db:check] OK — 165 tables verified`, exit 0 | PASS |
| M4 | Catalog inspection (`information_schema`, `pg_class`, `pg_policies`, `pg_constraint`) | `health_declarations`: 13 columns, `NOT NULL` as designed; FKs `org_id`→organizations CASCADE, `client_id`→clients CASCADE, `recorded_by`→users SET NULL; `CHECK source IN ('MEMBER','DESK')`; index `(org_id, client_id, created_at)`; `relrowsecurity = relforcerowsecurity = true`; policy `tenant_isolation` FOR ALL with USING and WITH CHECK on `app.org_id`. `gym_settings.health_form_in_app` is `NOT NULL DEFAULT 0`. | PASS |

## 2. Attack and lifecycle checks (real HTTP, real PostgreSQL driver, `NOBYPASSRLS` role)

Command: `node audit.mjs <backend> postgres://audit_app@127.0.0.1:56543/barbell_audit postgres://audit_admin@127.0.0.1:56543/barbell_audit`

Two tenants: `Audit Gym A` and `Audit Gym B`, plus an independent org. Members were registered through `POST /api/manager/members`. Managers went through the real invite → accept → `/auth/login` flow.

| ID | Check | Actual result (evidence from `run3.log`) | Result |
|---|---|---|---|
| P0 | App role can't bypass RLS | `current_user=audit_app rolsuper=false rolbypassrls=false` | PASS |
| L1 | Before signing: NONE everywhere | detail `{"status":"NONE"}`, `NO_WAIVER=2`, `dashboard.noWaiver=2` | PASS |
| L2 | Desk signing (members.edit) | 201; row `org=A source=DESK flagged=1 recorded_by set waiver_version=v1`, waiver text names "Audit Gym A" | PASS |
| L3 | Expiry boundary | backdated 366 days → `EXPIRED` and back in the missing list; 364 days → `CURRENT` | PASS |
| L4 | Old waiver version | `waiver_version=v0` → `EXPIRED` | PASS |
| L5 | In-app toggle | off by default (`required:false`); manager `PUT /settings` 403; owner on; gym A `true`, gym B `false`; gym B member not asked | PASS |
| L6 | Renewal in app | member `GET` required + EXPIRED → `POST` 201 → detail `CURRENT, flagged=false, source=MEMBER`, 2 rows kept | PASS |
| L7 | Independent member | `GET` `{"required":false}`, `POST` 400, no row | PASS |
| Z1 | Unauthenticated | all four endpoints 401 | PASS |
| Z2 | Token signed with the wrong key | 401 | PASS |
| Z3 | Permission matrix | view-only `GET` 200, view-only `POST` 403 (no row), no-`members.view` `GET` 403, profile 403 | PASS |
| Z4 | Revoked manager, same token | before 200 → deactivate 200 → after 401 | PASS |
| Z5 | Member or trainer on manager endpoints | 403, 403, 403 | PASS |
| Z6 | Body tampering on member `POST` (`clientId`, `org_id=B`, `source=DESK`, `recordedBy`, `flagged`, extra answer key) | 201; stored `org=A source=MEMBER recorded_by=null flagged=0`, only the 8 known answer keys; the other member's rows untouched | PASS |
| X1 | Gym B owner and manager read/write gym A by id | 404 ×5, `{"error":"Member not found"}`, no row written, no data in body | PASS |
| X2 | Gym B list, counts, dashboard | total 1 (own member), `NO_WAIVER=1`, `noWaiver=1`, no gym A ids | PASS |
| X3 | Member token with another gym's `org` claim | answered from the member's real gym (A); no gym B data | PASS |
| R1 | Unfiltered `SELECT` in gym A tx | 3 rows visible, all gym A; table holds 4 | PASS |
| R2 | Gym B row by id from gym A tx | `null` | PASS |
| R3 | `INSERT` for gym B from gym A tx | `new row violates row-level security policy for table "health_declarations"` | PASS |
| R4 | `UPDATE`/`DELETE` gym B rows from gym A tx | `changes=0` both; row unchanged | PASS |
| R5 | Move a gym A row to gym B (`UPDATE org_id`) | rejected by RLS `WITH CHECK` | PASS |
| R6 | Symmetry (gym B tx) | sees only gym B | PASS |
| R7 | Cross-gym `UPDATE` of the in-app toggle (gym B row exists) | `gym_settings` RLS enabled+forced; `changes=0`; gym B still `0` | PASS |
| R8 | *INFO, not pass/fail:* no gym context | a plain query sees **every gym's** health rows (fail-open policy, see F2) | INFO |
| K1 | Activity log | 21 audit rows; `member.health_declared` `after_json={"source":"DESK","flagged":true,"waiverVersion":"v1"}`; 0 rows with health content; `/manager/audit` has no marker | PASS |
| K2 | 8 staff endpoints (`members`, `waiver=missing`, `dashboard`, `today`, `search`, `payments`, profile, `reports`) | none contain answers or details; profile summary keys `status, flagged, signedAt, signedName, source, recordedBy, expiresAt` | PASS |
| K3 | Whole-database scan for the marker text (1,620 text columns) | found only in `health_declarations.details` | PASS |
| K4 | Error responses | 400 `{"error":"Tick the box to agree to the waiver."}`, no echo | PASS |
| K5 | Everything the Node server printed | 1 line, 0 with health text | PASS |
| K6 | PostgreSQL server log (411 lines) | 0 matches; failed statements logged with `$n` placeholders only | PASS |
| D1 | Account deletion (normal) | 200; member's declarations 2→0; others 2→2; subscriptions kept (anonymised books) | PASS |
| D2 | Data export | 200; only the member's own declaration | PASS |
| D3 | Client row deleted | declarations cascade 1→0 | PASS |
| **D4** | **Account deletion when the health delete fails** (`REVOKE DELETE` for the test) | **200 `{"ok":true}`; user anonymised to "Deleted member"; 1 health row left, with real `signed_name` and details** | **FAIL → F1** |

Totals: **34 checks**, of which 32 are critical or security checks that passed. D4 failed (F1). R8 is informational (F2).

## 3. Regression suites

| Command | Result |
|---|---|
| `npm test` in `backend/` (SQLite; `TEST_DATABASE_URL` and `DATABASE_URL` unset) | 2169 tests: **2155 pass, 0 fail**, 14 skipped |
| `npx vitest run` in `frontend/` | **28 files, 289/289 pass** |
| `npm run build` + `node scripts/check-bundle.mjs` in `frontend/` | built; **all bundle budgets met** |
| CI's PostgreSQL steps, `TEST_DATABASE_URL=…/barbell_ci`: `communityPg`, `financialRls`, `groupByParamsPg`, followups ×3 (`--test-concurrency=1`) | 11/0, 11/0, 4/0, 58/0 pass/fail: **all pass** |
| `node --test backend/test/managerPortal.test.js` on PostgreSQL as **superuser** (not in CI) | 31: **30 pass, 1 FAIL**: *"RLS: inside a gym-scoped transaction…"*, `gym_audit_logs: gym B's rows are invisible` → F4 (test setup) |
| Same RLS test as non-superuser `audit_app` | **PASS** (the policies work; the test's role setup is the defect) |

## 4. Findings and proposed fixes (as found; all applied except F3, see §0)

**F1. High (privacy), fix before merge. Account deletion can silently keep health data.**
`backend/src/routes/me.js`, `POST /delete-account`. `wipe()` catches **every** error (`catch { /* table absent */ }`), not only a missing table. If `DELETE FROM health_declarations` fails for any reason (privileges, lock timeout, dropped connection), the route still anonymises the user and returns `{ ok: true }`. Proven by D4. The surviving row holds the member's typed real name and health details. The pattern predates this feature and applies to every table in the list, but it now covers health data.
*Proposed fix:* delete health declarations with an error-propagating statement **before** anonymising, so a failure returns 500 and leaves the account intact for a retry:
```js
// in delete-account, before the wipe() loop / users UPDATE
if (client) await db.run('DELETE FROM health_declarations WHERE client_id = ?', [client.id]); // throws -> 500, nothing anonymised
```
Also remove `'health_declarations'` from `CLIENT_DATA_TABLES` so it isn't run twice. Better still, longer term: limit `wipe()` to "relation does not exist" (`42P01` / SQLite "no such table") and rethrow everything else. Add D4 as a regression test.

**F2. Medium (pre-existing design). The RLS policy is fail-open with no gym context.**
The `tenant_isolation` policy allows every row when `app.org_id` is unset (R8). It is the shared policy for all portal tables, kept on purpose for invite acceptance. Protection then rests on each query's own `org_id = ?` filter. Every health query checked has that filter, and member routes use `db.tx(…, { orgId })`. Recommendation: a separate change to make health_declarations fail-closed (`USING (org_id = current_setting('app.org_id', true))`). That works because every route that touches the table already sets the gym, though account deletion would then need a gym-scoped transaction. Not a blocker.

**F3. Unverified (needs production access). Production runtime role and RLS.**
RLS only protects anything if the role in Vercel's `DATABASE_URL` is not a superuser and lacks `BYPASSRLS`. `backend/scripts/pg-validate.js` notes Neon's default `neondb_owner` has `BYPASSRLS`. If production connects as that role, RLS is inert; the app-level filters (proven in X1–X3) are then the only isolation. Check with approval: `SELECT current_user, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user;` or `npm --prefix backend run pg:validate` against production. This affects every RLS table, not just this one.

**F4. Medium (test and CI). The portal's RLS test is ineffective, and CI doesn't run it.**
`backend/test/managerPortal.test.js` "RLS: inside a gym-scoped transaction…" connects as whatever `TEST_DATABASE_URL` is, a superuser in CI, so it fails there. CI's `postgres` job (`.github/workflows/test.yml`) never runs this file, so nobody noticed. It also doesn't cover `health_declarations`.
*Proposed fix:* create a `NOBYPASSRLS` role and `SET ROLE` as `financialRls.test.js` does; add `health_declarations` to the table loop; add a CI step `node --test --test-concurrency=1 backend/test/managerPortal.test.js` with `TEST_DATABASE_URL`.

**F5. Low (cosmetic).** The desk `POST /members/:id/health` response has `recordedBy: null`, because the inserted row isn't joined to the user's name. The profile reloads and shows the right name, so it isn't user-visible. Fix: return `declarationView({ ...row, recorded_by_name: <staff name> })`.

**F6. Info.** Managers with `members.view` can read health answers. This is by design (desk safety) and documented. A dedicated permission would be needed if a gym wants it narrower.

## 5. Production migration sequence and rollback

**Compatibility, checked against the code:**
- **Migrated database + old code (`fbbe8a7`): safe.** The old code never references the new table or column. The new column has a default, so old `INSERT`s into `gym_settings` still work.
- **New code + unmigrated database: unsafe.** `loadGym()` queries `health_declarations`, so the member list, dashboard and reports would return 500. The Vercel build's `db:check` blocks this, because it requires `health_declarations` (verified, M3).

**Order:**
1. Owner approval. Take a Neon restore point or branch first.
2. `npm run db:check` with Production `DATABASE_URL`. Expect it to list missing objects; read only.
3. `npm run db:init` (no `--force`). Every statement is additive: `CREATE TABLE IF NOT EXISTS`, `ADD COLUMN IF NOT EXISTS … DEFAULT 0` (a metadata-only change on PostgreSQL 11+, no table rewrite), and `rls.sql`, which drops and recreates each `tenant_isolation` policy. Each table's policy swap runs inside one `DO` block, which runs as a single statement, so no moment exists without a policy.
4. `npm run db:check` again until it says OK.
5. Verify the runtime role (F3).
6. Only then merge to `main` and let Vercel deploy. Smoke-test: profile → Fill in at the desk; Settings toggle; member app.

**Rollback:**
- **Code:** promote the previous Vercel deployment. That's safe because a migrated database is compatible with the old code.
- **Schema:** no rollback needed; the new objects are inert for old code. Dropping them (`DROP TABLE health_declarations; ALTER TABLE gym_settings DROP COLUMN health_form_in_app;`) is **destructive**: it erases every signed declaration. It needs explicit approval and should be avoided; prefer a fix-forward.
- **Data:** declarations are append-only, so there are no in-place updates to undo.
- **Restore point:** a Neon point-in-time restore is the last resort and would also undo any other writes made since.

## 6. Environment cleanup (original audit)

After the audit, the disposable PostgreSQL server was stopped. Its data folder and the downloaded binaries (scratchpad `pgdl/`, `pgdata/`) were deleted.

Unrelated: a different local server (PGlite 0.6.2, process 10456, likely another session) was already on port 55432. I briefly created an empty `barbell_audit` database on it by mistake, then dropped it. That server was left as it was found.
