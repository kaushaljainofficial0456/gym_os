# BARBELL — Security & Multi-Tenancy Audit

Scope: `origin/main` `fbbe8a7`. Method: source reading (auth, db adapter, RLS, permissions, rate limiting, webhook handlers) and a *sampled* IDOR sweep — every `WHERE id = ?` lookup without `org_id` in `backend/src/routes/*.js` was listed (≈80 hits) and ~15 inspected. **No penetration test, no Postgres-backed run, no dependency CVE scan was performed in this pass.**

## Verdict

**No confirmed critical (P0) vulnerability found in the sampled scope.** Tenant isolation rests on **one layer** (application code); the database layer that should back it up is inert for most queries. That is a structural risk, not a found bug. Prior internal gate (`docs/QUALITY_AUDIT_REPORT.md`): **Security launch gate NO-GO** — still open, because the fixes it waits for are on unmerged branches.

## Strengths verified in code

| Control | Evidence |
|---|---|
| Session token is an httpOnly, `SameSite=strict`, `secure` (prod) cookie; not in localStorage | `auth.js` `authCookieOptions`; `frontend/src/api.js:7` "nor sends an Authorization header anymore" |
| JWT algorithm pinned (HS256), secret required ≥16 chars in prod | `auth.js` `JWT_ALGORITHM`; `config.js:70-73` |
| bcrypt cost 12 with rehash-on-login | `auth.js` `BCRYPT_COST`, `needsRehash` |
| Deactivated users lose access within 30 s | `isUserDeactivatedCached` in `requireAuth` |
| Manager permissions re-read from DB per request | `docs/MANAGER_PORTAL.md` §2; `services/manager/permissions.js` |
| Webhooks verified on raw bytes with HMAC + `timingSafeEqual` | `index.js` raw-body mounts; `paymentProvider.js:422-443` |
| Fetch-then-check `org_id` pattern applied consistently in sampled routes | `alerts.js:52-55`, `clients.js:114-115,152-153`, `admin.js:218-221` (`requireOrgClient`, package `AND org_id = ?`) |
| Mock payment bridge never mounted in production | `index.js` `if (config.nodeEnv !== 'production')` |
| Errors never return stack/SQL in prod | `index.js` final error handler |
| Strict CSP, HSTS, frame-ancestors none on web and API | `vercel.json` headers; `index.js` security-header middleware |
| Prod refuses to boot with the RLS-bypassing DB role | `README.md` "Database Policy"; `config.js` |
| Private uploads re-authorised on every access (no presigned URLs) | `index.js` `/uploads` handler |

## Findings

### SEC-01 · Multi-tenancy · **High (structural)** — RLS does not protect ordinary queries
- **Current:** RLS policies in `database/rls.sql` (129 `ENABLE ROW LEVEL SECURITY` statements, `FORCE` applied) gate on `app.org_id`, which is set **only inside `db.tx()`** (`db.js` `client.tx`: `set_config('app.org_id', …, true)`). `db.q/q1/run` use `pool.query` with no org set; the policy's "unset → all rows visible" branch applies.
- **Evidence:** `database/rls.sql:9-38` header; `docs/RLS-BOUNDARY.md` table; `db.js` `createPg`.
- **Impact:** One forgotten `AND org_id = ?` in any of ~1,000 queries is a cross-gym data leak (member names, phones, payments, health data). Nothing below the app catches it.
- **Recommendation:** Merge/rebase `security/rls-tenant-isolation-hardening` (memory notes: "CONDITIONAL PASS", needs `RLS_FAIL_CLOSED=apply`, never deployed). Target: every request-scoped query runs with `app.org_id` set; cross-org reads (console, reconciliation, community) use an explicit separate role or path.
- **Complexity:** L · **Validation:** Postgres CI job proves a query *without* `org_id` returns zero foreign rows; full suite green on Postgres.

### SEC-02 · Rate limiting · **High** — per-instance limits on serverless
- **Current:** In-memory `MemoryStore` unless `UPSTASH_REDIS_REST_URL/TOKEN` set (`rateLimit.js:47-61`, `index.js` `upstashStoreFromEnv`). Nothing reports which store production uses. Login lockout uses the same store (`auth.js` routes `rateLimited`).
- **Impact:** On Vercel each cold instance has its own counters → brute-force and OTP/reset abuse limits are much weaker than configured.
- **Recommendation:** Confirm Upstash is configured in prod (D-06); expose the active store name on `/api/ready` (non-secret). The Postgres-store work noted in `QUALITY_AUDIT_REPORT.md` was never committed.
- **Complexity:** S (if Upstash) · **Validation:** 31 rapid logins from one IP get 429 across instances.

### SEC-03 · Sessions · **Medium** — no server-side revocation
- **Current:** 7-day JWT (`config.js:215`) carrying `role` and `org`; logout only clears the cookie (`routes/auth.js:883-886`); no token version/session table. Password change/reset does not invalidate other sessions (no `token_version` in schema).
- **Impact:** A stolen cookie or a still-logged-in ex-staff device works up to 7 days after a password reset. Role downgrade (owner → removing a trainer's rights) is only effective if the account is deactivated.
- **Recommendation:** Add `users.token_version`, include it in the JWT, compare in the existing cached user check (already a DB hit every 30 s), bump on password change/reset and "sign out everywhere".
- **Complexity:** S · **Validation:** old cookie returns 401 after password reset.

### SEC-04 · Access control hardware · **Medium** — eSSL/ZKTeco ADMS endpoint trusts device serial
- **Current:** `/iclock/*` is public; a request is attributed to a gym by `?SN=` serial only (`routes/adms.js:19-47`), rate-limited per SN+IP. This is inherent to the ZKTeco ADMS push protocol.
- **Impact:** Anyone who learns a device serial (printed on the device, visible in its menu) can post fake punches → false attendance/visits, which feed follow-ups ("stops coming") and streaks.
- **Recommendation:** Optional per-device IP allow-list or a secret path segment where firmware allows; flag punches from unexpected IPs in the audit log. Document the limitation for owners.
- **Complexity:** S–M · **Validation:** punch from a non-allow-listed IP is rejected and logged.

### SEC-05 · Availability-over-security choices · **Low/Medium** — several gates fail open
- **Evidence:** `auth.js`: billing-suspension lookup failure → allow; deactivation lookup failure → allow; rate-limit store error → allow (comment at `auth.js` rate-limit section).
- **Impact:** During a DB blip a suspended gym or deactivated user gets in. Reasonable trade-off, but undocumented to the owner.
- **Recommendation:** Keep, but count fail-open events in `events` and alert if non-zero.

### SEC-06 · Duplicate route mounts · **Low**
- **Evidence:** `adminRoutes(db)` mounted at both `/api/business` and `/api/admin` (`index.js`), then `accessRoutes` at `/api/admin/access` after `/api/admin`.
- **Impact:** Two URLs for every owner money route doubles the surface to reason about; ordering-dependent routing.
- **Recommendation:** Pick one prefix; keep the alias as a redirect for one release.

### SEC-07 · Unverified · **Unknown**
- Dependency CVEs: last documented scan `docs/DEPENDENCY-AUDIT.md` (2026-09-03); not re-run.
- Postgres RLS tests (14 skipped locally) only run in CI with `TEST_DATABASE_URL`; their latest CI result was not checked.
- Production env (Upstash, email provider, Razorpay live mode) not inspectable from here.

## Security testing still owed (see VALIDATION_REPORT)
Cross-tenant fuzzing of every `:id` route with a second org's ids; privilege escalation MANAGER→owner endpoints; payment amount tampering on all three membership writers; session fixation/replay after reset.
