# BARBELL — security audit

Scope: `backend/` (Express 5, 52k lines of source), `database/schema.sql` +
`rls.sql`, deploy config (`vercel.json`, `admin/vercel.json`), frontend sinks.
Branch base `f419477`. Builds on, and does not repeat, earlier work:
`docs/RLS-BOUNDARY.md`, `docs/DEPENDENCY-AUDIT.md`, `docs/QUALITY_AUDIT_REPORT.md`
(security launch gate), `docs/AI_COMMUNICATION_PRODUCTION_READINESS.md`.

Severity: **P0** security / data loss / production reliability · **P1** high
impact · **P2** moderate · **P3** low. Status: **Fixed** (on this branch, tested)
· **Prepared** · **Open**.

## 1. Summary

The codebase has been hardened in several earlier passes and it shows: HS256
pinned, httpOnly + SameSite=strict cookies, bcrypt cost 12 with rehash-on-login,
constant-time comparisons everywhere a secret is checked, fail-closed payment
verification, strict API CSP, every dynamic SQL fragment whitelisted. No SQL
injection or XSS sink was found.

This audit found **two real authorisation bugs that tests could not see**
because they live in the route table's *order* (SEC-01, FN-01), one timing
oracle (SEC-03), one latent privilege-minting path (SEC-04), and confirmed the
three structural gaps that keep the launch gate at NO-GO: per-instance rate
limits (SEC-05), no session revocation (SEC-02), RLS only inside transactions
(SEC-09). On this branch SEC-02 is fixed (approved; a one-column migration
goes first), SEC-05 is configuration only (the store code is ready, and System
Health checks it live), and SEC-09 stays a separate project. The 2026-12-06
production review (BARBELL_DEPLOYMENT_CHECKLIST.md) added SEC-16 to SEC-20.

## 2. Findings

| ID | Sev | Finding | Evidence | Status |
|---|---|---|---|---|
| SEC-01 | P1 | **Private photo path traversal.** `/uploads` read the owner from the raw path then resolved it; `photos/<mine>/../<theirs>/<file>` was authorised as *mine* and served *theirs*. Express does not normalise `..` (verified with a raw HTTP request). Exploit needs the target's photo file id (random), which lowers likelihood, not impact. | `backend/src/index.js:334-366` at `f419477` | **Fixed** `735de75` — `routes/uploads.js` parses keys strictly before authorising; `routeTable.test.js` |
| FN-01 | P1 | **Managers/staff locked out of access control.** `/api/admin/access` mounted after `/api/admin`, whose router admits only GYM_OWNER/SUPER_ADMIN; the per-gym permission check never ran. Authorisation-correctness bug (fails closed). | `backend/src/index.js:279-289` at `f419477`; `permissions.js:46-58` | **Fixed** `735de75` (approved A-02) |
| SEC-02 | P1 | **No session revocation.** 7-day stateless JWTs; password change/reset does not end other sessions; logout only clears this browser's cookie. A stolen token stays valid up to 7 days after the victim resets. | `backend/src/config.js:215`; `backend/src/routes/auth.js:985-996` at `f419477` | **Fixed** `9d9051e` (approved A-05): password change/reset revoke older tokens via `users.password_changed_at`; migration not applied (owner's step, before deploy). Logout of a single stolen token is still not revocable |
| SEC-03 | P2 | **Login timing oracle.** Unknown email skipped bcrypt (~1 ms vs ~250 ms), revealing registered emails. | `backend/src/routes/auth.js:131-132` at `f419477` | **Fixed** `4ff450f` (approved A-03) |
| SEC-04 | P2 | **switch-gym could mint SUPER_ADMIN.** It copied `gym_memberships.role` (CHECK allows `SUPER_ADMIN`) into the token. No writer creates such rows today. | `backend/src/routes/auth.js:819-828` at `f419477`; `database/schema.sql` gym_memberships | **Fixed** `4ff450f` (approved A-03) |
| SEC-05 | P1 | **Rate limits are per serverless instance** unless Upstash is configured, including the login lockout. Nothing reports which store is live. | `backend/src/rateLimit.js:61`; `backend/src/index.js:104` | Visibility **built** `03cb791`; hardened `78cb68e` (reads Vercel's `KV_REST_API_*` names, live probe, store errors counted, hashed keys — SEC-16..18). Connecting Upstash is the owner's step (A-04) |
| SEC-06 | P2 | **No per-account brute-force limit.** Lockout key is email+IP; IP rotation gets 5 tries/IP/min against one account. | `backend/src/routes/auth.js:36` at `f419477` | **Fixed** `566a2ba` — per-account slow-down across IPs (`loginThrottle.js`), no hard lockout (A-06) |
| SEC-07 | P2 | **Weak password minimum** (6 to set, 4 to log in). | `backend/src/routes/auth.js:193,269,468,698,788,971` at `f419477` | **Fixed** `34b61d9` — 8+ characters and a common-password block for new passwords; sign-in unchanged (A-07) |
| SEC-08 | P2 | **Switched MANAGER/STAFF tokens unusable** — no route accepts those roles. Fails closed; a product gap rather than a hole. | `backend/src/routes/auth.js` switch-gym; `multiGymAccess.test.js:166-181` | Kept failing closed — mapping to TRAINER would over-grant (A-08); per-route gym roles recommended |
| SEC-09 | P1 | **RLS covers only `db.tx()`**; ordinary `db.q/q1/run` run with `app.org_id` unset, where policies pass all rows. App-level `WHERE org_id` is the real boundary. | `backend/src/db.js:159-197`; `docs/RLS-BOUNDARY.md` | Open — separate project (A-09) |
| SEC-10 | P2 | **eSSL/ZKTeco ADMS has no signature** (protocol limit): a registered serial is the credential; IP pinning is optional. Punches are stored `unverified`. | `backend/src/routes/adms.js:9-20,50-80` | Open — recommend making `allowed_ips` required for eSSL connections |
| SEC-11 | P3 | **One secret, many purposes.** `JWT_SECRET` also keys attendance-QR HMACs, community-invite HMACs and follow-up URL signing; rotating it breaks in-flight links and calls. Domain-separated by prefixes, so not a forgery risk. | `routes/attendance.js:64`; `services/friendCommunities/invites.js:69`; `services/followups/config.js:75` | Open |
| SEC-12 | P3 | **Upload MIME trusted from the data-URL header**, not the bytes. Served with `nosniff` and API CSP `default-src 'none'`, so not executable. | `backend/src/storage.js` `parseDataUrl` | Open — add magic-byte check |
| SEC-13 | P3 | **Limiter instances duplicated** by mounting `adminRoutes(db)` twice (`/api/business`, `/api/admin`): each owner limit is effectively doubled. `Retry-After` is computed from the first hit, not the window start. | `backend/src/index.js:292-293`; `backend/src/rateLimit.js:102` | Open |
| SEC-14 | P3 | **`translateSql` rewrites every `?`**, including any inside a string literal or a Postgres JSON operator (`?|`). No current query does this; a future one would silently break. | `backend/src/db.js:84-88` | Open |
| SEC-15 | P3 | Login and sign-up return the JWT in the JSON body as well as the cookie (needed by the Android app); web code must never store it. | `backend/src/routes/auth.js:150-157` | **Verified** 2026-12-06: the web app stores only the user object (`frontend/src/api.js:42`); the token lives only in the httpOnly cookie. The Android app is a WebView on the same cookie |
| SEC-16 | P2 | **Connecting Upstash from Vercel could leave limits per instance.** The store read only `UPSTASH_REDIS_REST_URL/_TOKEN`; Vercel's Upstash integration (formerly Vercel KV) injects `KV_REST_API_URL/_TOKEN`. | `backend/src/upstashRateLimitStore.js` `upstashStoreFromEnv` at `03cb791` | **Fixed** `78cb68e` — both pairs, never the read-only token or a `redis://` URL; ignored configs reported by variable name |
| SEC-17 | P2 | **A broken shared store disabled limits silently.** A failed command inside an HTTP-200 pipeline reply (read-only token: `NOPERM`) was ignored by `get/set/delete`, so the email+IP lockout stored nothing with no log line; every limiter fails open with nothing but a log line. | `upstashRateLimitStore.js` `get/set/delete` at `03cb791` | **Fixed** `78cb68e` — command errors throw into the existing fail-open catches, are counted, and System Health probes the store live |
| SEC-18 | P3 | **Personal data in rate-limit keys.** Keys held raw IP addresses and (`login-attempts:<email>\|<ip>`) the email address — stored at a third party once Upstash is connected. | `backend/src/rateLimit.js:171`, `routes/auth.js` `loginAttemptKey` at `03cb791` | **Fixed** `78cb68e` — keys are SHA-256 hashes |
| SEC-19 | P2 | **Manager Portal (on `main`) invite acceptance** sets a password with only `min(8)` and writes `password_hash` directly: no common-password block (A-07) and no `password_changed_at` stamp (SEC-02). | `origin/main` `routes/manager.js:104`, `services/manager/invites.js:82` | Open — fix when this branch is merged with `main` (BARBELL_DEPLOYMENT_CHECKLIST.md §1) |
| SEC-20 | P2 | **Targeted sign-in slow-down.** Anyone who knows an email can keep that account in A-06's slow-down by claiming each opening first. | `backend/src/loginThrottle.js` | Accepted trade-off of A-06: never a lockout; a password reset clears it at once; Google sign-in unaffected |

### Checked and fine (evidence)
- **Injection:** the three dynamic `ORDER BY` / column lists are whitelists
  (`routes/followups.js:879-893`, `services/coupons/couponAdmin.js:349-356`,
  `services/friendCommunities/analytics.js:226`); no `req.*` interpolated into SQL.
- **XSS:** one `dangerouslySetInnerHTML`, on fixed SVG templates
  (`frontend/src/components/exerciseSVG.jsx:233`). Email HTML escapes names
  (`routes/auth.js` `escapeHtml`).
- **CSRF:** cookie is `SameSite=strict` + JSON bodies; public form endpoints are
  provider webhooks authenticated by signed tokens, not cookies.
- **Webhooks:** Razorpay (checkout + webhook), WHOOP, access hook, agent hook,
  cron secret — all HMAC/timing-safe and fail closed when unconfigured
  (`services/payments/paymentProvider.js:417-450`, `services/access/tick.js:151-158`,
  `services/followups/providers/http.js:118`).
- **Secrets at boot:** production refuses a weak `JWT_SECRET`, a half-configured
  Razorpay, a missing `DATABASE_URL`, and the BYPASSRLS `neondb_owner` role
  (`backend/src/config.js:69-199`).
- **Headers:** API sends `default-src 'none'`, `frame-ancestors 'none'`, HSTS in
  prod; frontend and admin set their own CSP in `vercel.json`.
- **Tenant isolation (app level):** spot-checked every `UPDATE/DELETE ... WHERE id = ?`
  in routes — each is preceded by a scoped fetch of the row (e.g.
  `routes/clients.js:150-155`, `routes/alerts.js:52-60`, `routes/insights.js:35-40`).
  Existing suites `admin-tenant-isolation`, `clientDataAccess`, `hardening*`
  cover cross-org denial.
- **RLS coverage:** every tenant table with an `org_id` has RLS enabled and
  forced; the four without (`app_shares`, `tournaments`, `feature_flags`,
  `followup_provider_health`) are cross-gym or platform tables by design.

## 3. Indian compliance notes (AI Communication)
- **Consent:** per-member consent log and opt-out exist
  (`services/followups/consent.js`, `followup_consent_log`); promotional contact
  has a platform switch (`c52bbb7`).
- **DLT / TRAI:** SMS is "coming soon" because Plivo has no India DLT route;
  before any SMS provider is added, templates must be DLT-registered and
  headers whitelisted. Calls are held to a per-gym calling window
  (`services/followups/when.js:46,249`); confirm its default sits inside
  TRAI's 09:00–21:00 for promotional traffic. **Gap (P1 before promotional
  calling at scale):** there is no scrub against the DND/NCPR registry — no
  code references it. Service/transactional reminders to a gym's own members
  are treated differently from promotional calls under TCCCPR 2018; keep the
  platform's promotional switch off until a scrub exists or legal advice
  confirms the category.
- **DPDP Act 2023:** members can export and delete their data
  (`routes/me.js:118,176`). Call recordings and transcripts are personal data:
  document retention (currently pruned by job) in the privacy policy.

## 4. Database-level tenant isolation — recommendation (not implemented)
Today the app's own `WHERE org_id = ?` is the boundary; RLS backs it only
inside `db.tx()`. Recommended path, as its own project (A-09):
1. Behind a flag, run each `db.q/q1/run` inside `BEGIN; set_config('app.org_id', $org, true); …; COMMIT`
   on one checked-out connection when a request org is known
   (`currentOrg()` is already populated by `requireAuth`).
2. Load-test the extra round trips (`scripts/loadtest.mjs`) — expect +1–2 ms
   per query on Neon from `sin1`; batch where it matters.
3. Give cross-org callers (console, reconciliation, community) an explicit
   `app.role = 'platform'` instead of relying on "unset means all rows".
4. Only then change policies so unset `app.org_id` returns **no** rows.
5. Extend `financialRls.test.js` / `communityPg.test.js` to assert a released
   connection carries no `app.org_id`.
