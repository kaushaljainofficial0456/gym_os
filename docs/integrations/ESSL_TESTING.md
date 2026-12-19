# eSSL integration — testing, physical checklist, rollout

## Automated results (2026-11-14, branch `feat/essl-biometric-integration`)

All results below are **SIMULATED**: in-memory SQLite built from `database/schema.sql`, the real Express
routes, and a simulated eBioServerNew behind the SOAP transport. No real eSSL software or hardware.

| Suite | Result |
|---|---|
| Backend baseline before any change (`node --test`) | 2,050 tests: 2,045 pass, 0 fail, 5 skipped |
| `test/esslUnits.test.js` (new) | 19 / 19 pass |
| `test/esslIntegration.test.js` (new) | 19 / 19 pass |
| Existing access suites (`accessApi`, `accessOperations`, `accessPresence`, `admsTerminal`, `multiGymAccess`, `prodreadiness`, `production-readiness`, `dbPolicy`, `financialRls`, `sqlPortability`) | 142 pass, 0 fail, 1 skipped (pre-existing) |
| Backend full regression after the change | **2,088 tests: 2,083 pass, 0 fail, 5 skipped** (same 5 skips as baseline) |
| Frontend `vitest run` | 206 / 206 pass |
| Frontend `vite build` | succeeds |
| Browser walkthrough (local preview, seeded demo gym) | connect eBioServerNew → one-time address/key → plaintext delivery refused (400) → encrypted delivery accepted (`Success`) → unregistered terminal listed → Register replays 3 punches → map code 101 → "1 earlier punch now counted"; setup sheet; 375 px width without horizontal scroll |
| Calling-engine contract (scratch script against `feat/ai-communication` `schedule.js`, not committed) | reminder due at end-3 days disappears after an eSSL extension; replay unchanged; door entry ends a missed-visits cycle |

Postgres: these suites run on SQLite locally; the Postgres + RLS suites run in CI. The new SQL uses only
constructs already used elsewhere in the access code.

### What the new tests cover

Unit: date formats (declared, never guessed; impossible dates refused), eSSL result classification,
`GetDeviceLogsByLogId` parsing, SOAP escaping / parsing / faults / redirects, https and private-address
refusal, web hook key padding and AES-CBC zero-IV scheme, lenient JSON, field whitelisting (GPS dropped),
rollout gate, capability declarations, roster parsing, backoff, access-state honesty, ownership defaults.

Integration: one-time secrets never reappear; managers cannot connect; https/public/full-login rules;
rollout gate; encrypted vs plaintext vs wrong key; dedup on resend; attendance bridge (once per day; manual
rows untouched); wrong token / other gym / unknown → identical 404; unregistered terminal kept and replayed;
terminal owned by another connection refused; future punch refused; **tenant isolation (12 cross-gym
attempts all 404, nothing changed)**; cross-gym phone never matched; API member import idempotent, names
only suggest, card numbers dropped; automatic job retry with backoff; bad login reported without leaking the
password; address change deletes the password and sends nothing; eSSL-owned expiry extension applied once,
reduction proposed, owner-only apply, stale proposal refused, no subscription invented, paused not
auto-extended; Barbell-owned drift recorded only; shared phone conflict; block on every terminal reported as
SENT not DENIED, never re-sent; renewal unblocks; transient failure backoff → dead letter → no auto re-issue
→ manual retry; refusal fails at once; access control off / gate off → nothing sent; validity push in the
declared format, once per window; polling cursor, web hook + poll counted once; ADMS settings save (bug
fixed), firmware recorded.

## Physical test checklist (not done — needs a gym's hardware)

Record results in `ESSL_HARDWARE_COMPATIBILITY.md`. Use one authorized test gym (stage 2).

| # | Test | Method | Pass when |
|---|---|---|---|
| 1 | Registration | all | Terminal registered by serial; ADMS handshake fills `firmware` |
| 2 | Connectivity | all | Test connection green; eBioServer `GetDeviceList` answers |
| 3 | Fingerprint / face identification | all | A real punch appears in Events within a minute, right member, right direction |
| 4 | Attendance upload | all | Punch time matches the terminal clock in the gym's timezone; one daily attendance row |
| 5 | Member mapping | all | Unknown PIN appears in eSSL → Member mapping; mapping counts earlier punches |
| 6 | New member import | eBio API / CSV | Codes and names imported; nobody auto-mapped by name |
| 7 | Expiry sync | CSV (eSSL owns) / eBio API (Barbell owns) | Dates land on the right calendar day; **confirm eBioServer's expiry date format with one test member first** |
| 8 | Renewal | both modes | Extension applied once; a pending AI reminder is skipped |
| 9 | Access blocking | eBio API | Lapsed test member refused at the terminal after the command shows Sent |
| 10 | Access restoration | eBio API | Renewed member admitted again |
| 11 | Network disconnection | all | Unplug the gym's internet for 30 minutes; punches buffered on the device / eBioServer |
| 12 | Recovery after reconnection | all | Buffered punches arrive in order, counted once; commands retried |

Also record: exact model, firmware, eBioServer version, network setup, and every operation that did not
behave as documented.

## Rollout

| Stage | What | Gate |
|---|---|---|
| 1 | Internal development, simulated tests | done (this branch) |
| 2 | One authorized test gym | `ESSL_EBIOSERVER_ENABLED=true`, `ESSL_PILOT_ORG_IDS=<that gym>`; physical checklist |
| 3 | Limited pilot | add pilot gym ids; watch eSSL → Overview, failed commands, refused punches |
| 4 | Multiple gyms | widen the list |
| 5 | General availability | remove `ESSL_PILOT_ORG_IDS`; drop "(pilot)" from the adapter name |

Blocking and expiry push stay per-connection opt-ins at every stage.

### Deploying

1. **Migration** (needs explicit approval; not done): `npm run db:init` with the production owner role
   **before** pushing to `main` — the `db:check` build gate otherwise fails. Additive only: three new tables,
   indexes and RLS policies. No existing column or row changes.
2. Environment: `ACCESS_SECRET_KEY` (already required), `ESSL_EBIOSERVER_ENABLED` (leave unset at first),
   `ESSL_PILOT_ORG_IDS`, `CRON_SECRET` + a scheduler calling `/api/access/cron/tick` every few minutes
   (polling, job retries and the command queue depend on it; without it they advance only while an owner
   has the screens open).
3. Monitoring: eSSL → Overview per gym; audit actions `access.command.failed`, `access.essl.webhook_*`,
   `access.job.*.failed`.

### Rollback

- Fast: unset `ESSL_EBIOSERVER_ENABLED` — eBioServer traffic stops (web hook 404s, no polling, no commands);
  data stays. The terminal (ADMS) path is unaffected.
- Per gym: Disconnect the connection (credentials deleted, history kept).
- Code: revert the merge; the three tables can stay (nothing else reads them).
- Data written to memberships is audited (`membership.extended_from_essl`, `membership.essl_change_applied`)
  with before/after dates, so a wrong extension can be reversed by hand.

### Incident: a gym's members are being refused at the door

1. eBioServer setup → Block lapsed members **Off** (stops new block commands immediately).
2. eSSL → Device commands → find recent BLOCKs; unblock at the terminal or eBioServer directly.
3. Check Settings → grace days and the members' subscription dates.

## Definition of done — status

| Item | Status |
|---|---|
| Existing ESSL functionality audited | Done |
| Existing attendance functionality preserved | Done (all existing tests pass; ADMS unchanged except firmware capture and a settings-save fix) |
| Official API capabilities documented | Done (`ESSL_API_CAPABILITIES.md`) |
| Unsupported capabilities identified | Done |
| Reusable provider architecture | Done (existing adapter registry extended) |
| Gym-level configuration | Done |
| Multiple devices per gym | Done (existing; commands per terminal) |
| Automatic member sync where supported | Done (eBioServer API; CSV) — simulated only |
| Membership expiry sync where supported | Done (CSV in; eBioServer out) — simulated only |
| Renewal sync | Done — simulated only |
| Attendance sync verified | Simulated only; **not hardware-verified** |
| Member mapping and duplicate prevention | Done |
| Access control only where supported | Done (eBioServer, opt-in, no confirmation available) |
| Secure credential handling | Done |
| Tenant isolation verified | Done (automated, SQLite; Postgres RLS in CI) |
| Retry and recovery | Done |
| Sync logs | Done (jobs, commands, changes, audit) |
| Frontend management | Done |
| AI calling connected safely | Inputs aligned and contract-checked; **engine not merged** (`feat/ai-communication`) |
| Unit / integration / security / regression tests pass | Done (simulated) |
| Documentation | Done |
| **Physical hardware testing for every claimed model** | **Blocked: no hardware.** No model is claimed |
| **Production authorization and licensing** | **Blocked:** eSSL licensing for eBioServerNew API use and an eTimeTrackLite API key must come from eSSL |
| Production migration | **Waiting for approval** |
