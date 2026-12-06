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

**2026-12-06 hardening pass** (target: OWASP ASVS 4.0.3 Level 2; section 5).
Fixed and tested on this branch: the SSRF guard now checks resolved
addresses (SEC-21); stored images are typed by their bytes (SEC-12);
client errors are no longer logged as server errors and staging no longer
shows internal detail (SEC-22); sign-ins, failures, slow-downs and password
changes leave a security trail (SEC-23); owner limits are counted once and
Retry-After is true (SEC-13); change-password is limited (SEC-24); API
answers are `no-store` (SEC-25); react-router and cross-spawn are patched
(SEC-26). Then, approved as A-12: two-step sign-in (TOTP) for owners and
SUPER_ADMIN, built opt-in (SEC-28; needs migration M5 and `MFA_SECRET_KEY`
before it can be used). Open: zod 4 (SEC-27, A-13), photo caching (SEC-29),
event retention and alerting (SEC-30), the access-secret key fallback in
production (SEC-31, found while building A-12), and the standing SEC-09,
SEC-10 and SEC-11.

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
| SEC-12 | P3 | **Upload MIME trusted from the data-URL header**, not the bytes. Served with `nosniff` and API CSP `default-src 'none'`, so not executable. | `backend/src/storage.js` `parseDataUrl` | **Fixed** `c2d3f02` — the bytes decide the type (PNG/JPEG/GIF/WebP signatures) for progress photos, the gym logo and avatars; a non-image is refused, a mislabelled image is stored as what it is |
| SEC-13 | P3 | **Limiter instances duplicated** by mounting `adminRoutes(db)` twice (`/api/business`, `/api/admin`): each owner limit is effectively doubled. `Retry-After` is computed from the first hit, not the window start. | `backend/src/index.js:292-293`; `backend/src/rateLimit.js:102` | **Fixed** `f3e7e10` — one router serves both paths; Retry-After runs to the end of the fixed window |
| SEC-14 | P3 | **`translateSql` rewrites every `?`**, including any inside a string literal or a Postgres JSON operator (`?|`). No current query does this; a future one would silently break. | `backend/src/db.js:84-88` | Open |
| SEC-15 | P3 | Login and sign-up return the JWT in the JSON body as well as the cookie (needed by the Android app); web code must never store it. | `backend/src/routes/auth.js:150-157` | **Verified** 2026-12-06: the web app stores only the user object (`frontend/src/api.js:42`); the token lives only in the httpOnly cookie. The Android app is a WebView on the same cookie |
| SEC-16 | P2 | **Connecting Upstash from Vercel could leave limits per instance.** The store read only `UPSTASH_REDIS_REST_URL/_TOKEN`; Vercel's Upstash integration (formerly Vercel KV) injects `KV_REST_API_URL/_TOKEN`. | `backend/src/upstashRateLimitStore.js` `upstashStoreFromEnv` at `03cb791` | **Fixed** `78cb68e` — both pairs, never the read-only token or a `redis://` URL; ignored configs reported by variable name |
| SEC-17 | P2 | **A broken shared store disabled limits silently.** A failed command inside an HTTP-200 pipeline reply (read-only token: `NOPERM`) was ignored by `get/set/delete`, so the email+IP lockout stored nothing with no log line; every limiter fails open with nothing but a log line. | `upstashRateLimitStore.js` `get/set/delete` at `03cb791` | **Fixed** `78cb68e` — command errors throw into the existing fail-open catches, are counted, and System Health probes the store live |
| SEC-18 | P3 | **Personal data in rate-limit keys.** Keys held raw IP addresses and (`login-attempts:<email>\|<ip>`) the email address — stored at a third party once Upstash is connected. | `backend/src/rateLimit.js:171`, `routes/auth.js` `loginAttemptKey` at `03cb791` | **Fixed** `78cb68e` — keys are SHA-256 hashes |
| SEC-19 | P2 | **Manager Portal (on `main`) invite acceptance** sets a password with only `min(8)` and writes `password_hash` directly: no common-password block (A-07) and no `password_changed_at` stamp (SEC-02). | `origin/main` `routes/manager.js:104`, `services/manager/invites.js:82` | Open — fix when this branch is merged with `main` (BARBELL_DEPLOYMENT_CHECKLIST.md §1) |
| SEC-20 | P2 | **Targeted sign-in slow-down.** Anyone who knows an email can keep that account in A-06's slow-down by claiming each opening first. | `backend/src/loginThrottle.js` | Accepted trade-off of A-06: never a lockout; a password reset clears it at once; Google sign-in unaffected |
| SEC-21 | P2 | **SSRF guard checked hostname text, not addresses.** Owner-supplied access-control URLs passed if the *name* looked public, so a public name resolving to a private address (`127.0.0.1.nip.io`, DNS rebinding), IPv4 written as IPv6 (`[::ffff:127.0.0.1]`) and unlisted ranges (`[::]`, `0.0.0.0/8`, multicast, reserved) got through. | `backend/src/services/access/safeUrl.js` at `ce7428b` | **Fixed** `7543b8c` — `net.BlockList` per family; names resolved first and refused if ANY answer is private; the socket connects to the vetted address (pinned lookup); redirects, timeout, 2 MB cap kept |
| SEC-22 | P3 | **Client errors answered as server errors.** Malformed JSON became `500` plus a `server_error` row, so anyone could flood the error log; a 500's internal message was hidden only when `NODE_ENV=production`, so staging (a public Vercel Preview) showed SQL and paths. | `backend/src/index.js` error handler | **Fixed** `f739f0e` |
| SEC-23 | P2 | **No security event trail** (ASVS V7). Sign-ins, failures, slow-downs and password changes were not recorded anywhere; a takeover or credential-stuffing run left no trace. | `backend/src/routes/auth.js` | **Fixed** `276a46e` — seven `security.*` event types in `events`; network prefix not IP, client kind not user agent, never the email typed; unknown emails recorded the same way so SEC-03 holds; 24-hour summary in System Health |
| SEC-24 | P3 | **`/auth/change-password` had no limit**: a session holder could test guesses at the current password without end. | `backend/src/routes/auth.js` | **Fixed** `f3e7e10` — 10 an hour per account |
| SEC-25 | P3 | **API answers cacheable.** No `/api` response set `Cache-Control`, so tokens, health and payment data could stay in a shared device's browser cache (ASVS 8.2.1). | `backend/src/index.js` | **Fixed** `9533172` — `no-store` by default; cacheable routes set their own |
| SEC-26 | P3 | **Known-vulnerable dependencies**: react-router 7.18.3 (frontend, admin; SSR DoS, turbo-stream prototype pollution, meta-refresh XSS — the first and third need SSR, which the SPA does not do) and cross-spawn 7.0.6 (frontend build tooling; Windows-only injection). | `frontend/`, `admin/` lockfiles | **Fixed** `79c4284` — 7.18.7 and 7.1.2, lockfile-only; `npm audit --omit=dev` clean for both |
| SEC-27 | P3 | **zod 3.25.76** (backend): GHSA-mrhx-c7xc-m3w5, memory use on oversized constrained collections (CWE-770). Fixed only in zod 4. Bounded by the 1 MB body cap (8 MB on photo routes). | `backend/package.json` | Open — zod 4 is a major upgrade across every schema in `validate.js` and the routes: see A-13 |
| SEC-28 | P2 | **No second factor** for any account, including SUPER_ADMIN (whole platform) and gym owners (payouts, member data, refunds). | `backend/src/routes/auth.js` | **Built, opt-in** (A-12, `867ac22` + UI): TOTP (RFC 6238, ±1 step, replay refused) after password and every Google sign-in for owners and SUPER_ADMIN; the session cookie is issued only after the code; secrets AES-256-GCM under `MFA_SECRET_KEY` (no fallback in production/staging); 10 hashed single-use recovery codes; 6 codes per 15 min per account; turning it on signs out other devices; audited console reset; `security.mfa_*` events. Required for nobody until `MFA_REQUIRED_ROLES` is set (your step). Needs M5 + `MFA_SECRET_KEY` |
| SEC-29 | P3 | **Progress photos cacheable in the browser.** `/uploads` is served with Express's default `public, max-age=0`: revalidated each time, but kept in a shared device's disk cache. | `backend/src/routes/uploads.js:86` | Open — `private, no-store` trades a re-download per view for privacy; a product call |
| SEC-31 | P2 | **Access-provider secrets fall back to a `JWT_SECRET`-derived key in production.** `encryptionKey()` guards on `config.isProd`, which `config.js` never defines, so the "refuse without `ACCESS_SECRET_KEY` in production" branch is dead: eSSL/gate credentials are encrypted under `sha256('access-dev:' + JWT_SECRET)`. Anyone with `JWT_SECRET` can decrypt them, and rotating `JWT_SECRET` makes them undecryptable. | `backend/src/services/access/secrets.js:38` | Open — your decision. Fix: guard on `config.nodeEnv` (production/staging). If `ACCESS_SECRET_KEY` is not set when that ships, saving access credentials starts failing; secrets already stored under the fallback must be re-entered (or re-encrypted by a one-off script) once the key is set. Two-step sign-in does not share this bug: `mfa.js` checks `nodeEnv` |
| SEC-30 | P3 | **Security events have no retention or alerting.** They accumulate in `events` with no pruning, and nothing alerts on a spike; System Health shows the last 24 hours when someone looks. | `backend/src/services/securityEvents.js` | Open — prune after 180 days in the scheduled tick; alert on a failure spike (A-10 scheduler first) |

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

## 5. OWASP ASVS 4.0.3 Level 2 — where Barbell stands (2026-12-06)

ASVS Level 2 is the usual bar for an application holding personal data and
taking payments. "Meets" means the chapter's L2 requirements that apply here
are met, with evidence in this file; "Partial" names what is missing.

| Chapter | Position | Evidence / gap |
|---|---|---|
| V1 Architecture | Partial | Threat boundaries documented (`docs/RLS-BOUNDARY.md`, this file). Gap: database tenant isolation outside `db.tx()` (SEC-09, A-09). |
| V2 Authentication | Meets once deployed and enforced | bcrypt 12 + rehash, 10-character rule with a common-password list (A-07), per-account slow-down (A-06), timing-equal unknown emails (SEC-03), limited reset and change-password (SEC-24), TOTP second factor with recovery codes for owners and SUPER_ADMIN (SEC-28, A-12; V2.7/V2.8). Gaps: the second factor is optional until `MFA_REQUIRED_ROLES` is set (L2 expects it for privileged accounts: set `SUPER_ADMIN` at least); Manager Portal invites bypass the rule until merged with the fix (SEC-19). |
| V3 Session management | Meets | httpOnly, `Secure` in prod/staging, `SameSite=strict` cookie; HS256 pinned; other sessions revoked on password change or reset (SEC-02, after migration A-05); 7-day lifetime. Nice-to-have: a "sign out everywhere" button and a list of active devices. |
| V4 Access control | Partial | Role and org checks on every route, `orgScope`, permission table for gym roles, route-table tests (SEC-01, FN-01). Gap: same as V1 (SEC-09). |
| V5 Validation, sanitisation, encoding | Meets | zod on request bodies, whitelisted dynamic SQL, no XSS sinks, images typed by bytes (SEC-12), SSRF guard on resolved addresses (SEC-21). zod 3 advisory open (SEC-27). |
| V6 Stored cryptography | Partial | AES-GCM for access-provider secrets, HMACs timing-safe. Gap: one `JWT_SECRET` keys several unrelated HMACs (SEC-11). |
| V7 Errors and logging | Meets (new) | No internal detail to clients outside dev/test (SEC-22); `server_error` and `security.*` events (SEC-23); URLs redacted in logs. Gap: retention and alerting (SEC-30). |
| V8 Data protection | Meets | API `no-store` (SEC-25); minimal data in events and rate-limit keys (SEC-18). Open: photo caching (SEC-29). |
| V9 Communications | Meets | HTTPS only on Vercel, HSTS; outbound calls over TLS with the name checked. |
| V10 Malicious code | Meets | Lockfiles committed; `npm audit --omit=dev`: frontend and admin 0, backend 1 (SEC-27). Recommendation: run that audit in CI. |
| V11 Business logic | Meets | Payments fail closed, idempotent webhooks, reconciliation, demo tenants blocked from the gateway. |
| V12 Files and resources | Meets | Uploads: size cap, byte-checked type, traversal-safe paths (SEC-01), served `nosniff` with API CSP; SSRF guarded (SEC-21). |
| V13 API and web services | Meets | JSON only, CORS allow-list with credentials, rate limits on every public endpoint (shared store once A-04 is connected), signed webhooks. |
| V14 Configuration | Partial | Boot refuses weak secrets, mock payments, a missing database and the BYPASSRLS role; strict CSP and headers. Gap: SEC-11; rate limits per instance until Upstash is connected (SEC-05). |

### Roadmap to a clean Level 2

In order of risk reduced per unit of effort. None of these is done here:
each changes live behaviour or needs your decision (BARBELL_PENDING_APPROVALS.md).

1. **Connect Upstash** (A-04): configuration only; makes every limit, the
   sign-in slow-down included, hold across instances.
2. **TOTP second factor for SUPER_ADMIN and gym owners** (A-12, SEC-28):
   built. Left: apply M5, set `MFA_SECRET_KEY`, deploy, enrol, then set
   `MFA_REQUIRED_ROLES=SUPER_ADMIN` (and `GYM_OWNER` when owners are ready).
   Also decide SEC-31 (access-secret key in production).
3. **Database tenant isolation** (A-09, SEC-09): its own project.
4. **Separate secrets per purpose** (SEC-11): `QR_SECRET`, `INVITE_SECRET`,
   `FOLLOWUP_SIGNING_SECRET`, falling back to `JWT_SECRET` so nothing breaks
   on the day they are added.
5. **eSSL connections require IP pinning** (SEC-10).
6. **zod 4** (A-13, SEC-27).
7. **Security event retention and alerting** (SEC-30), once the scheduler is
   confirmed (A-10).
8. **"Sign out everywhere" and active devices** for members and owners.
9. **CI gates**: `npm audit --omit=dev --audit-level=high` and a secret
   scanner (gitleaks) on every pull request. The audit gate would fail today
   on SEC-27, so it lands with or after A-13.
10. **An external penetration test** before scaling paid gyms: an outside
    view of what this review cannot give itself.

