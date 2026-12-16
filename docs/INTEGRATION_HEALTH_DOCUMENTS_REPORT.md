# Health declarations + gym documents: final integration report

_Date: 2026-12-16._

- **Branch:** `integration/health-documents`. The last code commit, `d3f8470`, is the one all the tests below ran on; this report was added after it.
- **Base:** upstream `main` `6bf9984`.
- **Size:** 27 commits, 116 files, +22,082 / −114 lines. This includes all of Person 3's Features 1–4.
- **Not done:** no merge, no deploy, no production data touched.

## 1. Changes

### Person 3 (cherry-picked unchanged, up to `e96cf9c`)
- Documents, classes, branches and QR check-in, as reviewed earlier.

### Health author's work (merge `3aadc30`)
- The 5 commits by kaushaljainofficial0456 are kept byte-identical, with authorship: e031e13, 5547404, 492ad44, b1c555a, 1b62e9e.

### Integration commits

**`672f547` RLS fix 1 (you approved keeping it)**
- `rls.sql` used `DO $ … END $;`, which made every `rls.sql` run fail on PostgreSQL. Fixed to `$$`.

**`cf95ebb` RLS fix 2 (you approved keeping it)**
- The member-self exception on `health_declarations` is now SELECT and DELETE only. Before, a member context could update or move rows.

**`a0dfbf2` Desk signing in Person 3's document system**
- New signature columns `source` (MEMBER/DESK) and `recorded_by`. Both are protected by the evidence guard trigger.
- The hash includes them only for DESK rows, so **existing hashes are unchanged**.
- The member's presence is required (`memberPresent: true`).

**`297180b` Health module (backend)**
- `health.view` and `health.record` permissions. Owners have both; they are off for managers by default. Enforced on the server.
- Three detail levels: status / summary / full.
- Health entries are removed from activity feeds for staff without `health.view`, and no answers appear in the audit or logs.
- The linked waiver is `gym_settings.health_waiver_document_id`. A "standard waiver" can be created through Person 3's documents.
- `GET /me/gym-requirements` drives the single member sheet.
- The account data export now includes document signatures.
- Legacy `v1` rows are kept as-is and still count until they lapse.
- API renames on the unreleased health branch: `waiver` → `healthForm`, `NO_WAIVER` → `HEALTH_FORM_DUE`, `noWaiver` → `healthFormDue`.

**`d3f8470` Frontend**
- **Member:** one "Before you train" sheet: the health form, then the linked waiver signed through Person 3's signing screen. Other documents appear only as a link to Documents. "Later" hides it for the visit.
- **Staff:**
  - Health answers and the flag are visible only with `health.view`. Everyone else sees current / due / none.
  - "Fill in at the desk" needs `health.record`. Staff must confirm the member is present, then hand the device over; nothing is prefilled.
  - "Sign at the desk" needs `members.edit`.
  - Settings: link a waiver or use the standard one.
  - Members filter and dashboard alert are renamed to match.
- **Backend:** a desk route to read PDF documents.
- **Tests:** new unit tests, an e2e spec and a backend test.

**Not affected:**
- No integration commit touches access, biometric, door, trainer QR, enrolment QR, check-in, classes, branches or memberships code.
- The only access-control diff against `main` is Person 3's earlier optional `identity` input in `access/ingest.js`, used by QR check-in only.
- The in-app health request stays off (`health_form_in_app DEFAULT 0`) until an owner turns it on.

## 2. Tests (all run during this session)

| Suite | Result |
|---|---|
| Backend, SQLite (full) | 2302 tests: **2273 pass, 1 fail, 28 skipped** |
| Backend, PostgreSQL 16, fresh DB (full) | 2322 tests: **2318 pass, 3 fail, 1 skipped** |
| └ re-run of `communityPg.test.js` alone, fresh DB | **11/11 pass** |
| **As the restricted role `skos_app`** (NOSUPERUSER, NOBYPASSRLS; checked `false,false`) | |
| healthDocuments | 11 pass, 1 skipped (SQLite-only migration test) |
| managerPortal (RLS + health) | 32 pass, 1 fail (pre-existing SQLite test, below) |
| gymDocuments / classes / branches / checkins | 25 / 30 / 33 / 24 pass, 0 fail |
| accountData / financialRls | 10 / 11 pass, 0 fail |
| Frontend vitest | **396/396** (34 files) |
| Frontend production build | OK |
| Bundle budgets | all met |
| Playwright desktop e2e (real backend) | **140/140** (includes the new health + waiver spec) |

### The failures (none caused by this branch)

1. **`sqlite: a database made before the portal is upgraded to allow MANAGER (defensive mode on)`**
   - This test is already in `main`. It fails because this machine's Node 22.23 has no `enableDefensive`.
   - It is the same single failure on SQLite, PostgreSQL and `skos_app`.
2. **`communityPg` "RLS is enabled AND forced on both community tables"** (2 of PostgreSQL's 3 failures: the subtest and its parent)
   - It found 36 tables where it expected 2, because its catalog query has no schema filter and sees other test files' schemas when they run in parallel.
   - It passes alone (11/11). The test file is unchanged from `main`.

### Migration and data checks (PostgreSQL, all as `skos_app`)

**A. `main` → this branch**
- Seeded `main` DB, then `init-db` twice, then `db-check` OK (180 tables).
- All 164 existing tables kept with identical row counts, compared with `main` run twice. 16 new empty tables.
- 3 health policies in place; RLS enabled and forced.

**B. Health author's branch → this branch**
- A legacy `v1` declaration row stays **byte-identical** (md5 of the whole row).
- It is not converted into a signature (0 signatures).
- As `skos_app`: 0 rows visible with no org context or the wrong org; the row is visible with the right org.

**Existing signatures:**
- MEMBER-row hashes are covered by the backend tests: hash compatibility, integrity checks, and the migration tests on SQLite and PostgreSQL.

## 3. Remaining risks and open items

1. **Production is not inspected.** I have no access. Before deploying, someone needs to:
   - take a backup;
   - check whether `health_declarations` exists and how many rows it has;
   - check its RLS status: `relrowsecurity` and `pg_policy`.
2. **New finding:** the health branch's `rls.sql` aborts on PostgreSQL, so **RLS was never enabled on `health_declarations`** there. If that branch was ever deployed, health data in production may be unprotected today. This branch fixes it.
3. **The health author has not been told yet** (decision 6). A note for them has been drafted, including finding 2.
4. **Waiver retention policy needs legal and privacy approval.** The standard waiver wording is not legal advice.
5. **Rollback:** code rollback is safe, because all schema changes are additive and older code ignores them. Do **not** make `waiver_version` / `waiver_text` NOT NULL again: new rows hold NULL there. The health author's old code would not read new rows correctly.
6. A standard waiver created from Settings sends no member notification. Members see it in the sheet and in Documents. Publishing through Documents still notifies.
7. Smaller items:
   - The SQLite "relax NOT NULL" uses `writable_schema` followed by `integrity_check`. It is for dev/SQLite only.
   - Test runs leave `rls_app_*` roles in a local PostgreSQL.
   - `frontend/dist` holds stale build output.
   - The two pre-existing test issues listed above.

## 4. Verdict

**Ready to push to GitHub?** Yes, as a feature branch for review; approved and pushed as `integration/health-documents`. The health author should still be told.

**Safe to merge into `main`?** Not yet. The code passes everything above, but merging needs:
- (a) the production check and backup from item 1;
- (b) the health author's agreement;
- (c) green CI on GitHub, including the `postgres-app-role` job;
- (d) legal sign-off on retention before the waiver feature is turned on for real gyms.
