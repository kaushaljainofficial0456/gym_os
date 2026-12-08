# Security Verification Report: Phase 0 + fail-closed RLS (2026-12-08)

**Branch:** `eng/phase0-security-integration` (local, unpushed).
- Base: `fbbe8a7`. The request named `ff8a7c8`, but that is the security branch's merge base, not the verified commit.
- Commits:
  - `47cb6eb`: Phase 0 snapshot.
  - `dba2614`: merge of `security/rls-tenant-isolation-hardening`.
  - `1512e12`: RLS regression tests.
  - `c67694d`: login limits.
  - `ec77529`: payment matrix.
  - a docs commit.

**Scope:**
- tenant isolation in the application and in the database,
- identity-only operations,
- session revocation,
- login rate limiting.

**Real PostgreSQL: BLOCKED.** No Neon branch was provided, and this machine has no PostgreSQL, Docker or WSL.

**What was used instead:** PGlite 0.6.2, the real PostgreSQL engine compiled to WebAssembly, so policy semantics are PostgreSQL's own. Every RLS check ran with the **whole session switched to a `NOSUPERUSER NOBYPASSRLS` role** (`SET ROLE`). Superuser results were not used as RLS evidence.

**PGlite limits:**
- One shared session, so connection pooling and concurrency are **not** verified.
- It ignores login roles, so the branch's own PostgreSQL suites cannot run on it. They hang or log in as superuser.

## 1. What changed and why

| # | Change | Why |
|---|---|---|
| 1 | Merged the security branch: every statement runs in a transaction-local context (`tenant` / `platform` / `restricted`), and `rls.sql` is fail-closed. | On `main`, a query with no `app.org_id` sees **every gym's rows** (SEC-01). |
| 2 | `rls.sql`: the 5 Manager Portal tables (`payment_adjustments`, `gym_audit_logs`, `account_invites`, `member_notes`, `gym_leads`) moved into the fail-closed `org` category. `main`'s fail-open blocks were removed. `demo_sessions`/`demo_events` were already fail-closed on the branch. | They were added to `main` after the branch point, with fail-open policies. That made the branch's `up.sql` refuse to run. |
| 3 | `up.sql`/`down.sql` regenerated. `down.sql` now restores `fbbe8a7`'s policies, including the Manager Portal tables. | The drift test requires `up.sql` to embed `rls.sql` exactly. The old `down.sql` would have left the 5 tables without policies. |
| 4 | `routes/auth.js` conflict resolved: Phase 0 revocation is kept, and `/logout-all` runs under `ownIdentity`. | Under fail-closed RLS, a gym-less or switched-gym user's `UPDATE users` matched 0 rows. |
| 5 | Invite preview/accept run **restricted**. Only the secret-verified lookup (`invite-token-lookup`) and the claim (`invite-claim`) run as platform. The claim throws if the user row is not updated. | Previously they relied on the app-wide pre-auth platform scope. Now the exception is narrow and explicit. |
| 6 | Manager Portal email-uniqueness checks (new member, edit member, new staff) go through one named platform helper, `email-uniqueness`, which returns only id/org/role. On edit, the check moved **before** the transaction. | Under tenant RLS these checks could not see other gyms or gym-less accounts: a duplicate became a 500, and the "existing account" consent rule was skipped. Inside the transaction, it would have waited for a second pooled connection while holding one. |
| 7 | Login: a per-account 15-minute cooldown (all IPs), a per-IP failure budget, one generic message, and a dummy bcrypt for unknown emails. | Distributed guessing (D-12) and account enumeration by timing. |

## 2. Database-level isolation (fail-closed), as a restricted role

**DB-level probe** (`evidence/sec-probe.mjs` → `sec-probe.out.txt`): **23/23 PASS.** Results by requirement:

| Requirement | Result |
|---|---|
| No fail-open policy remains; every table with `org_id`/`client_id` is RLS-enabled, forced and has a policy, except the reviewed exemption `ai_food_feedback` | PASS. 144 RLS tables. |
| **Missing** context (no context at all): every one of the 144 tables returns 0 tenant rows; an INSERT is rejected | PASS |
| **Empty** context (`app.org_id = ''`): 0 rows | PASS |
| **Invalid** context (unknown org id): 0 rows. Malformed org id (`x' OR 1=1 --`): refused before SQL | PASS |
| `app.platform` must be exactly `on` (`'true'` sees nothing) | PASS |
| **Restricted** (signed in, no gym): 0 rows on money, users, clients and all Manager Portal tables; cannot promote anyone | PASS |
| **Cross-gym read**: gym A sees only A on core and Manager Portal tables | PASS |
| **Cross-gym update/delete**: 0 rows changed on every gym B row; B's data intact | PASS |
| **Cross-gym insert**: rejected when stamped with B, **and** when A's own org references B's member | PASS |
| A `tx({orgId: B})` from a gym A request is refused (`tenant_context_mismatch`) | PASS |
| **Invites**: issued as B; invisible to A, and A cannot revoke it. With no session: preview works only with the secret; a wrong secret or a guessed id gets nothing; accept is single-use and sets the right user's password | PASS |
| **Identity-only**: revocation under a restricted or switched-gym context **throws** (never a silent success); under `ownIdentity` it revokes gym-less and switched-gym users; password + revocation is one UPDATE | PASS |
| Phase 0's `FOR UPDATE` member lock works under tenant RLS | PASS |

**Real app over HTTP** (`evidence/sec-http-probe.mjs` → `.out.txt`): **15/15 PASS.** The real app ran as the restricted role, pool size 1. Results by requirement:

| Requirement | Result |
|---|---|
| Owner A's Manager Portal member list shows only gym A | PASS |
| New staff with another gym's email → 409 | PASS (was a 500 before fix 6) |
| New staff with a gym-less person's email → 409 | PASS |
| Gym-less sign-up, `/auth/me` | PASS |
| `/auth/logout-all` for a gym-less user → 200, and the old token → 401 | PASS |
| Invite email → preview with no session (right gym) → wrong secret 422 → accept → reuse 422 → the manager signs in; the claim is audited in gym A only | PASS |
| Owner A opening gym B's member → 404 | PASS |
| `change-password` (ownIdentity) → 200 | PASS |

**Committed regression tests:** these suites need real PostgreSQL. CI or the Neon branch runs them; they were **not** run here.
- `rlsTenantIsolation.test.js` tests 16–18 cover the same scenarios against the real adapter.
- `crossGymFlowsPg.test.js` test 10 covers the Manager Portal HTTP flows.

## 3. Route context audit

| Area | Context | Status |
|---|---|---|
| Every request | Starts as platform (`index.js platformScope('http-request')`). `requireAuth` narrows it to tenant, restricted, or (for a database-verified SUPER_ADMIN) platform. | From the branch; unchanged. Unauthenticated routes (login, register, reset, webhooks) therefore run as platform. That is application-authorised by design. |
| Identity routes (`/me`, `/change-password`, `/logout-all`, `/switch-gym`, `/my-gyms`, `/independent`, terms, resend-verification) | `ownIdentity`; every statement is keyed by `req.user.sub` | PASS (probe) |
| Manager Portal (new on `main` since the branch) | Tenant via `requireAuth`; writes in `db.tx({orgId})` | Audited. Fixed the 3 email checks (fix 6) and the invite routes (fix 5). |
| Staff invitations: issue, resend, revoke on email change | Tenant | Only the issuing gym can see or revoke its invites. **Behaviour change:** `issueInvite` revoking older AVAILABLE invites for the same user now reaches only the same gym's invites. |
| Phase 0 code (revenue, `FOR UPDATE`, refunds, exercises) | Tenant / webhook platform | PASS (probe + suite) |

## 4. Authentication: session revocation

Unchanged from Phase 0, and now verified under fail-closed RLS (sections 2 and 3):
- A password change or reset signs out other devices, in one UPDATE.
- `/logout-all` works for gym-less and switched-gym users.
- A revocation matching no row is a 500, never a false success.

**Limitations (unchanged):**
- The user-state cache is per instance, 30 s.
- `iat` is in seconds, so a token issued in the same second as a revocation survives it.
- Demo tokens are exempt.

## 5. Login rate limiting

| Check | Result |
|---|---|
| Per email+IP: 5/min, reserved atomically (parallel burst ≤ 5 password checks) | PASS (existing) |
| **Per account, every IP:** more than 10 attempts in a fixed 15-minute window → cooldown until the window ends | PASS: 12 IPs, 1 guess each; the 11th is refused, and so is the right password from a new IP |
| **No permanent lockout:** the cooldown ends with its window; a successful sign-in clears it; **a password reset lifts it at once** | PASS |
| **Per IP across accounts** (credential stuffing): 50 failures / 15 min | PASS: the 51st is refused; another IP is unaffected |
| Gym shared Wi-Fi: 60 successful sign-ins from one IP are never blocked | PASS |
| Same status and message for existing and non-existing accounts; unknown emails cost one bcrypt comparison | PASS (status/message test); timing by code review |
| Shared store across instances | The same store as every limiter: Upstash when `UPSTASH_REDIS_REST_URL`/`_TOKEN` are set (atomic `INCR` + `PEXPIRE NX`). **Production configuration NOT VERIFIED** (no Vercel or Upstash access); see the checklist, section E. |
| Store outage | Fails **open**, like every limiter; logged. Trade-off: availability over a narrow brute-force window. |

**Residual risk:** an attacker can keep one account in cooldown by spending 11 attempts every 15 minutes. The owner's way back in is a password reset, which is never rate-limited by this cooldown. Raising the threshold or adding CAPTCHA is a product decision (D-12).

## 6. Unresolved

- **Real PostgreSQL/Neon: BLOCKED.** Connection pooling across real sessions, concurrent duplicate payments (M6c) and real role logins are unverified.
- **Production `skos_app` posture: BLOCKED.** Needs the read-only queries in DATABASE_MIGRATION_REVIEW §5.
- `ai_food_feedback` has a `client_id` but no RLS, by design: it is the shared food-estimation cache. The reviewed exemption list is in `rls.sql`.
- During the deploy window (stage 1 → stage 2), the 5 new Manager Portal tables have no RLS. Application filters still apply.
