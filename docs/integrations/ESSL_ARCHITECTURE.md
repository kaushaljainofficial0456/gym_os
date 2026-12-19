# eSSL integration — architecture

## Principle: one access platform, eSSL as adapters

Nothing parallel was built. The eSSL integration sits on the access-control platform that already existed:

| Concern | Reused | Added |
|---|---|---|
| A gym's connection | `access_providers` (one row per connection, per gym) | provider keys `essl_ebioserver` (adapter) and `essl_etimetracklite` (recognised, not built) |
| Credentials | `access_provider_secrets` (AES-256-GCM, never returned) | kinds used: `password` (eBioServer login), `bearer` (web hook URL token), `webhook_secret` (32-char web hook key) |
| Terminals | `access_devices` (many per gym, per branch) | `firmware` now filled from the ADMS handshake |
| Identity bridge | `access_member_mappings` | — |
| Punches | `access_events` via **the single ingestion function** `ingestAccessEvent` | `rejectReason`, dedup-safe rejection, replay for late-registered terminals |
| Presence | `gym_presence_sessions` | — |
| Long work | `access_sync_jobs` (`member_sync`, `event_poll`) | cursor polling, roster import, automatic retry with backoff |
| Audit | `access_audit_logs` | new actions (below) |
| — | — | `access_external_members` (eSSL directory) |
| — | — | `access_membership_changes` (expiry changes applied / proposed / recorded) |
| — | — | `access_device_commands` (command queue) |

```
                 ┌───────── gym network ─────────┐
 terminal ──ADMS push (https)────────────────────────────▶ /iclock/*  ─┐
 terminal ─▶ eBioServerNew ──web hook (https, token)─────▶ /api/access/essl/hook/:id/:token ─┤
                         ◀──SOAP (https, if published)── jobs / commands                       │
                 └───────────────────────────────┘                                            ▼
                                                                      ingestAccessEvent (one path)
                                                                     ├─ access_events (dedup)
                                                                     ├─ presence sessions
                                                                     └─ attendance (1/member/day)
 CSV member list ─▶ /providers/:id/import-roster ─▶ member_sync job ─▶ directory ─▶ validity rules ─▶ subscriptions
 membership state ─▶ syncMapping ─▶ command queue ─▶ eBioServer (BLOCK / UNBLOCK / SET_VALIDITY)
```

## Adapter contract

`services/access/providers/index.js` declares every capability; `effectiveCapabilities(adapter, config)` turns
a flag off unless the connection's config supports it. New flags: `supportsValidityRead`,
`supportsValidityWrite`, `supportsCommandAck`. The UI renders controls only from these flags.

`essl_ebioserver` (`services/access/essl/ebioserver.js`):

| Capability | Switched on when |
|---|---|
| `supportsWebhooks` | always |
| `supportsMemberSync`, `supportsHistoricalImport` | `baseUrl` and `username` set |
| `supportsPolling` | API set and `polling = on` |
| `supportsAccessPermissionSync` | API set and `access_control = on` (explicit owner opt-in) |
| `supportsValidityWrite` | API set, `validity_push = on`, `expiry_date_format` chosen, `location_code` set |
| `supportsValidityRead`, `supportsCommandAck` | never (not documented by eSSL) |

## Member matching (`essl/directory.js`)

Order, strongest first; only these produce `MATCHED`:

1. An existing mapping for the code.
2. *(Barbell has no gym member number — the mapping is the verified ID.)*
3. Exact phone, last ten digits, to exactly one active `CLIENT` of the **same gym** who has no other code
   on this connection → mapping created and audited (`access.member.auto_mapped`).
4. An owner's explicit choice (`access.member.mapped`).

A unique exact name is `SUGGESTED`, never mapped. Shared phone → `CONFLICT`. Importing never creates a
Barbell login. Directory rows are unique per `(org, connection, code)`, so re-imports update.

## Field ownership (`essl/validity.js`)

`config.membership_source` per connection:

| Mode | Later end date in eSSL | Earlier end date | No Barbell membership | Paused / suspended |
|---|---|---|---|---|
| `barbell` (default) | recorded as `DRIFT` (INFO), not applied | same | — | — |
| `essl` | **applied** to the latest non-cancelled subscription; expired → active; history row; audit | `PROPOSED` (owner applies/rejects) | `PROPOSED` (`NO_MEMBERSHIP`; never invents a subscription) | `PROPOSED` |
| `off` | ignored | ignored | ignored | ignored |

Dates are gym-local `YYYY-MM-DD` strings throughout; nothing passes through a UTC instant. Each observation
has an idempotency key, so a replayed import is a no-op. Applying a proposal re-checks the membership; if it
changed since, the proposal is superseded, not applied. Applying is `access.connect` (owner only).

## Command queue (`essl/commands.js`)

`REQUESTED → SENT → ACKNOWLEDGED`, or `FAILED` / `EXPIRED` / `SUPERSEDED` / `CANCELLED`.

- One command per person × terminal × kind; a new one only when the latest says something different. The
  idempotency key embeds the previous command's id, so racing evaluations collide on a unique index.
- UNBLOCK is only ever sent to undo a block Barbell sent.
- Transient failures retry at 1, 2, 4, 8 minutes; after 5 attempts → `FAILED` (dead letter). A refusal fails
  at once. Failed commands are not re-issued automatically; an owner retries.
- 24-hour expiry for commands that could not be sent.
- eBioServer stops at `SENT`. The mapping shows `PENDING_SYNC` ("sent, not confirmed"), never `DENIED`.
- A failed sync never revokes access: revoking *is* the command.

## Jobs and recovery (`jobs.js`, `tick.js`)

Serverless-safe chunks with a database cursor, continued by the cron tick, the owner's screen, or the
dashboard's lazy tick. eBioServer polling keeps paging by log id until caught up, so the first poll is the
initial historical import. Transient failures (network, timeout, 5xx) put the job back to `PENDING` with
`retryAt` at 2, 4, 8 minutes before declaring `FAILED`. One poll in flight per connection; member import
refuses to start twice. Each tick step is isolated: one gym's unreachable server cannot stop another step
or another gym.

## Attendance bridge (`ingest.js#markDailyAttendance`)

A processed door `ENTRY` (any provider, never demo) writes one `attendance` row per member per gym-local
day, with a deterministic id; an existing row — including one staff marked by hand — is never changed.
This is what makes biometric visits count on the owner dashboard, gym pulse, member history, and the
follow-up engine's missed-visit rule.

## AI renewal calling

The calling engine (`feat/ai-communication`, not merged) plans from `subscriptions` (latest `end_date`) and
from `attendance` / `attendance_events`, and re-checks "still due?" before every send. This integration
writes exactly those inputs, so no second scheduler exists. Verified 2026-11-14 against that branch's pure
scheduler: a membership ending in 3 days is due a reminder; after an eSSL extension it is not; replaying
the extension changes nothing; a door entry ends a missed-visits cycle. Consent, opt-out and retry stay the
engine's own. A failed eSSL sync writes nothing, so it cannot cause an expiry call.

## Rollout gate (`essl/feature.js`)

`ESSL_EBIOSERVER_ENABLED` (off by default in production) and `ESSL_PILOT_ORG_IDS`. Checked at connect,
web hook, polling, member import, roster import and command send. The pre-existing terminal (ADMS) path is
not gated.

## API (owner, `/api/admin/access`, scoped to the signed-in gym)

| Route | Permission |
|---|---|
| `GET /essl/overview` | access.view |
| `GET /essl/providers/:id/webhook` | access.view |
| `GET /essl/directory`, `POST /essl/directory/:id/map`, `POST /essl/directory/:id/ignore` | view / manage |
| `POST /providers/:id/member-sync`, `POST /providers/:id/import-roster` | access.manage |
| `GET /essl/membership-changes`, `POST /essl/membership-changes/:id/decide` | view / **connect** |
| `GET /essl/commands`, `POST /essl/commands/:id/retry`, `POST /essl/commands/:id/cancel` | view / manage |
| Public: `POST /api/access/essl/hook/:providerId/:token` | URL token |

New audit actions: `access.member.auto_mapped`, `access.directory.ignored`, `access.members.import_started`,
`access.members.roster_imported`, `membership.extended_from_essl`, `membership.essl_change_applied`,
`membership.essl_change_rejected`, `access.command.failed|retried|cancelled`, `access.essl.webhook_rejected`,
`access.essl.webhook_unreadable`, `access.essl.unknown_terminal`.
