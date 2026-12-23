# Hikvision → Barbell biometric integration

Status: **beta**. Implemented and covered by automated tests that use a mock terminal. **On the physical DS-K1T320EFWX (V3.5.2)** the owner has confirmed the local half: login, live fingerprint events and the Employee No. **No real scan has reached Barbell yet**, so attendance from the physical terminal is unverified. See §14.

---

## 1. Architecture

```
 Gym LAN                                              Internet
┌───────────────────────────┐   outbound HTTPS only   ┌─────────────────────────────────────┐
│ Hikvision DS-K1T320EFWX   │                         │ Barbell Cloud (Express API)         │
│  192.168.x.x :80 ISAPI    │                         │                                     │
│        ▲  HTTP Digest     │                         │ POST /api/access/connector/:id/...  │
│        │  GET only        │                         │   HMAC + timestamp + nonce verify   │
│ ┌──────┴────────────────┐ │  signed JSON batches    │   rate limit, tenant resolution     │
│ │ Barbell Connector     │─┼────────────────────────▶│ services/access/hikvision.js        │
│ │ (Windows service)     │ │                         │   validate → classify → device     │
│ │  ISAPI client         │ │                         │   check → freshness → dedup →       │
│ │  multipart parser     │ │                         │   mapping (org-verified) →          │
│ │  SQLite WAL queue     │ │                         │   eligibility                       │
│ │  delivery + heartbeat │ │                         │         │                           │
│ └───────────────────────┘ │                         │         ▼                           │
└───────────────────────────┘                         │ ingestAccessEvent  (existing)       │
                                                      │   → access_events (dedup index)     │
                                                      │   → presence state machine          │
                                                      │      gym_presence_sessions          │
                                                      │   → membership sync, alerts         │
                                                      └─────────────────────────────────────┘
```

Design decisions:

* **The terminal is never exposed to the internet.** The connector sits on the gym LAN and only makes outbound connections: to the terminal (ISAPI) and to Barbell (HTTPS). No port forwarding is needed.
* **No parallel attendance system.** Every scan goes through the existing single ingestion door, `ingestAccessEvent`, and the existing presence state machine. Member attendance is `gym_presence_sessions`, as it is for every other access provider.
* **The provider plugs into the existing registry** (`providers/builtin.js`, key `hikvision`). It uses the existing tables (`access_providers`, `access_devices`, `access_member_mappings`, `access_events`, `access_provider_secrets`, `access_audit_logs`, `access_alerts`) and adds two: `access_connectors` (connector health) and `access_connector_nonces` (replay protection). Both are under RLS like the rest.
* **Read-only towards the terminal.** The connector issues only `GET` requests: `deviceInfo`, `System/time` and `alertStream`. It never writes configuration, never opens a door remotely, and never downloads or uploads people, faces or fingerprints.

## 2. Event flow

1. The connector calls `GET /ISAPI/System/deviceInfo`. This confirms the credentials and reads the serial number, model and firmware. If `expectedSerial` is set and differs, the connector refuses to continue.
2. `GET /ISAPI/System/time` gives the device clock offset. A drift above 2 min is logged as a warning. The offset is sent with every event so the server can judge freshness on the device's own clock. If the endpoint is unsupported, the offset is null and freshness uses the raw times.
3. The connector calls `GET /ISAPI/Event/notification/alertStream`, a long-lived `multipart/mixed` response. Each part is parsed as a stream. Image and binary parts are skipped **without being buffered**. Oversized or malformed parts are dropped with a log line.
4. Each JSON part with `eventType = AccessControllerEvent` is reduced to a **whitelist** of fields: serial, major and minor event type, serialNo, employeeNo, verify mode, attendance status, door number, time, clock offset. Names, pictures, card numbers and every other field are dropped on the PC.
5. Classification runs on the PC and again on the server, with the same rules:
   * major 5 (event), minor in `pass_minor_codes` (default `1, 38, 75`: card, fingerprint and face passed) plus an employeeNo gives **verified**;
   * minor in `deny_minor_codes` (default `39, 76`: fingerprint and face comparison failed) gives **denied**, recorded but never counted;
   * `currentVerifyMode = invalid`, no employeeNo, a non-access major code or any other minor code gives **ignored**, counted per reason in the heartbeat and never uploaded;
   * events older than 10 min at receipt (the historical replay the terminal sends on connect) are ignored on the PC and rejected on the server.
6. The event is written to the local SQLite queue (WAL, `synchronous=FULL`) **before** any upload. The key is `hik:<serial>:<serialNo>:<time>`, which is unique, so a stream reconnect that replays an event cannot queue it twice.
7. The delivery loop posts up to `batchSize` events to `POST /api/access/connector/<connectionId>/events`, signed (§5). Each event gets its own result:
   * `accepted`, `duplicate` or `ignored`: removed from the queue;
   * non-retryable `rejected` (malformed, foreign or stale): moved to *failed* and kept on the PC for inspection;
   * retryable (`device_not_registered`, `server_error`, network or 5xx): retried with jittered exponential backoff. After 7 days the event moves to *failed*.
8. On the server, `processConnectorEvent` validates the event again, checks the device is registered under **this** connection in **this** gym, checks freshness, de-duplicates, and resolves and **verifies** the member mapping (§6). It then checks eligibility and calls `ingestAccessEvent`. Ingest records the event, and the presence state machine opens or closes the session.
9. Every 60 s the connector sends a heartbeat: version, hostname, queue depth, ignored counts by reason, reconnects, and per-device online/stream state. The owner panel, `Test connection` and the alerts all read it.

## 3. Terminal configuration (on the DS-K1T320EFWX)

No change is required beyond what is normally set up:

* Give the terminal a **static IP** (or a DHCP reservation) on the gym LAN.
* Enable ISAPI/HTTP (normally on). Port 80, or 443 with `"https": true` in the connector config.
* Use a **dedicated user** for the connector if your firmware allows it. It only needs to read events and device info. Do not use a shared password.
* Enrol each person on the terminal with an **Employee No.** (the person ID). That number is what links the scan to a Barbell member.
* Keep the terminal clock correct (NTP if available). The connector tolerates drift, but large drift is reported.

The connector never changes any of these settings.

## 4. Connector configuration

`C:\Program Files\BarbellConnector\config.json` (written by `install.ps1`; readable only by SYSTEM and Administrators):

| Key | Meaning |
|---|---|
| `barbell.url` | Your Barbell address, `https://…`. Plain http is refused unless `allowInsecureHttp` (tests only). |
| `barbell.connectionId` | The connection ID shown in Barbell when you connect "Hikvision terminal". |
| `barbell.connectorSecret` | The 64-hex connector secret, shown **once**. Can be left empty and set in the `BARBELL_CONNECTOR_SECRET` environment variable instead. |
| `devices[]` | `name`, `host`, `port` (80), `https` (false), `username`, `password`, `expectedSerial` (optional safety pin). |
| `heartbeatSeconds` | Default 60. |
| `batchSize` | Default 50 (server maximum 200). |
| `stream.idleTimeoutSeconds` | Reconnect if the stream is silent this long (default 120). Whether this firmware sends heartbeats on a quiet stream is not yet confirmed. |
| `stream.maxBackoffSeconds` | Reconnect backoff ceiling (default 300). |
| `stream.stableAfterSeconds` | A stream that stayed up this long before it dropped counts as healthy, so the next reconnect starts again from the shortest delay (default 60). |
| `stream.authFailureBackoffMinutes` | Wait after a wrong password, so the terminal does not lock the account (default 15). |
| `events.historicalWindowMinutes` | Events older than this at receipt are treated as replay (default 10). |
| `events.passMinorCodes`, `events.denyMinorCodes` | Optional overrides of the default minor codes. Keep them identical to the connection's `pass_minor_codes` / `deny_minor_codes`. |
| `dataDir`, `logDir`, `logLevel` | Queue/status files, rotating JSON logs, `info` or `debug`. |

Environment variable overrides: `BARBELL_CONNECTOR_SECRET`, `HIK_DEVICE_PASSWORD` (all devices), `HIK_DEVICE_PASSWORD_<n>` (`devices[n]`, 0-based).

To fill in the `barbell` section by hand, copy the **For config.json** block Barbell shows once after connecting (or after rotating the secret) and replace the whole section with it. `devices` is not affected.

Server-side connection settings, in Barbell → Biometric access → Devices → Advanced → **Gym PC status**:

| Setting | Values |
|---|---|
| `direction_mode` | `toggle` (default): one terminal, scans alternate in and out, and a repeat scan within 2 min is ignored. `attendance_status`: use the terminal's Check-in / Check-out status. Entry-only and exit-only terminals are set per device (device direction) and always win. |
| `ineligible_policy` | `record` (default, existing Barbell rule): a lapsed or blocked member's entry is counted and raises the `lapsed_member_entered` alert. `deny`: the event is stored as DENIED and not counted. |
| `pass_minor_codes`, `deny_minor_codes` | Optional overrides of the default minor codes (API/config only). |

Settings are validated when the connection is made and when they are saved. An unknown key is refused with `400 invalid_config`, so a terminal password can never end up in the connection's (unencrypted) settings.

### Disconnecting and reconnecting

* **Disconnect** deletes the secret and refuses the connector at once (`404`). It is final: testing, rotating or editing that connection answers `409 connection_disconnected`. Event history is kept.
* To reconnect, connect Hikvision again. You get a **new** connection ID and secret for `config.json`. The old name can be reused.
* Add the terminal under **Devices** again with the same serial. Its existing record moves to the new connection, history included. A terminal that belongs to another **live** connection is not taken over: remove it there first.
* Map members again. Mappings belong to a connection, so members mapped only on the disconnected one are listed as not mapped.

## 5. Cloud authentication

* **One secret per connection**, generated by the server (32 random bytes), stored AES-256-GCM encrypted (`access_provider_secrets`, kind `hmac_secret`), shown once, and rotatable from the panel. An owner cannot supply their own value.
* Every request carries:
  * `x-skos-timestamp` (unix seconds);
  * `x-skos-nonce` (16–64 chars of `[A-Za-z0-9_-]`);
  * `x-skos-signature = hex(HMAC-SHA256(secret, "v1\n<ts>\n<nonce>\n<METHOD>\n<path>\n<sha256(body)>"))`.
* The server rejects:
  * a timestamp more than 300 s from server time;
  * a bad signature (constant-time compare);
  * a **re-used nonce** (unique `(provider_id, nonce)` row written after the signature passes).
* Unknown, disabled and non-Hikvision connection IDs all get the same `404`, so IDs cannot be probed. Auth failures return `401` and are audited (`access.webhook.rejected`, reason `connector: …`). Rate limit: 240 requests/min per connection. Body limit: 1 MB, 200 events.
* **The tenant comes from the connection row, never from the payload.** The event body carries no org, branch or member IDs. The device serial must match a device registered under that connection, and the branch must belong to the same gym.
* The connector refuses redirects, requires https, and never logs the secret or passwords (the logger redacts them).

## 6. Member mapping and enrolment

`verifyNo` is **not** a member ID and is not used. The person reference is the terminal's **Employee No.**

Workflow:

1. Enrol the person on the terminal (face and/or fingerprint) with an Employee No., e.g. `1001`. Biometric data stays on the terminal.
2. In Barbell → Biometric access → **Member mapping**, map Employee No. `1001` to the member (or staff user) for the Hikvision connection. This uses the existing `access_member_mappings`.
3. Until a mapping exists, scans by that Employee No. are stored as **UNMATCHED** and appear in the review queue. They are never counted and never guessed. After you create the mapping, **Match earlier scans again** (Member mapping → More tools) attaches them, in time order, under the same rules as a live scan (`reconcileHikEvent`):
   * a toggle-mode direction is worked out at that point, so an unmatched in + out becomes one visit rather than two arrivals;
   * the same mapping-belongs-to-this-gym check runs as for a live scan;
   * the same eligibility check and `ineligible_policy` apply, judged at the time of the scan;
   * if the person already has **later** activity (they were mapped and scanned live before anyone reconciled), the old scan is attributed to them but not applied (`REJECTED`, reason `superseded_by_later_activity`). Replaying it would open a visit in the past that reads as "inside now".

**Members without a Barbell login.** A member the gym imported has a member record and no account. They are listed under "Not yet mapped" once a Hikvision connection exists, marked *no login yet*, and can be mapped on a Hikvision connection only (other connections, including eSSL, still need an account). When the member later claims their record or links an account, their mapping, scans and visits move to that account (`identity.js` `attachAccount`).

**Employee No. in the member import.** The import has an "Employee No." column (older templates say "Hikvision Employee No."; both are read) (template, file upload and typed-in rows). Each new member is created and mapped in one transaction, on the gym's device connection (with several, the importer chooses which). A malformed number, one repeated in the file, or one already taken on that connection is shown as a row to fix. If no terminal is connected yet the numbers are kept, and Member mapping offers **Map them on …** afterwards. Members who already exist are left unchanged by an import: map them under Member mapping.

**The same number on two systems.** Each terminal numbers its own people, so `1001` on Hikvision and `1001` on another connection may be two different members. It is still refused when both are on the same connection, when either mapping is for "Any connection", or when no Hikvision connection is involved (two eSSL connections behave as before).

The server checks a mapping before it is used: the mapped client must belong to this gym (and match its user), or the mapped staff user must belong to the gym. A mapping that fails the check is treated as unmatched and audited (`access.hikvision.mapping_rejected`). No mapping is ever created automatically from a device event.

## 7. Attendance processing

* A verified scan goes to `ingestAccessEvent`, then to the presence state machine (at most one OPEN session per person per branch). In `toggle` mode the direction depends on the member's state at the moment of the scan (`hikDirection`):

  | Member's state | Scan is |
  |---|---|
  | Inside, arrived under 2 min ago | ENTRY, a repeat of the arrival; ignored as a duplicate |
  | Inside, visit stale (see below) | ENTRY: the old visit is closed as `next_entry_reconciliation` with its exit time left unknown, and a new visit opens |
  | Inside | EXIT |
  | Outside, scanned out (`normal_exit`) under 2 min ago | EXIT, a repeat of the exit; ignored as a duplicate |
  | Outside | ENTRY |

  An open visit is **stale** when it is at least 4 h old (presence's own missed-exit threshold, so the two always agree) and either older than the gym's `access_auto_close_hours` (default 12) or begun on an earlier local day. A 23:30 → 00:30 visit at a 24-hour gym is still a normal exit. Auto-closed visits have no exit time and do not count as a scan-out.
* Eligibility is checked with the existing `desiredAccessFor`, which covers overrides, staff and lapsed memberships. The result follows `ineligible_policy`. Barbell does **not** open or lock the door: the terminal makes the door decision on its own, and Barbell records it.
* **Daily attendance.** An arrival also marks the member present for that day in the `attendance` table (`dailyAttendance.js`), the register behind the Attendance page, front-desk check-ins, dashboards, member history and follow-ups. One row per member per day, for the gym's local day of the scan, shared with desk check-ins. Exits, denied and unmapped scans and staff write nothing. If staff marked the member absent, a new arrival corrects it; a repeated or reprocessed scan does not. Reprocessed scans count for the day they happened, including ones too old to replay as a visit. Only the Hikvision path writes this; eSSL is unchanged.
* Denied scans (face or fingerprint mismatch) are stored for the audit trail but never open a session.
* Duplicates are absorbed at three levels: the queue key on the PC, an early server lookup, and the unique `(org, provider, external_event_id)` index in `access_events`.

## 8. Security model

| Concern | Handling |
|---|---|
| Biometric data | Never read, stored or sent. Image parts in the stream are discarded unbuffered. Only the whitelisted fields leave the PC. |
| Names / PII | The terminal's `name` field is dropped on the PC. Barbell already holds the member's profile. |
| Location coordinates | Not collected. |
| Tenant isolation | Tenant from the authenticated connection; device registered under it; branch-org check; mapping-org check; RLS on the new tables. |
| Replay | Timestamp window, nonce table, freshness rules (historical replay, clock-ahead, held offline more than 7 days), dedup keys. |
| Secrets | Encrypted at rest on the server. config.json is ACL-locked to SYSTEM/Administrators. Environment-variable alternative. Masked in all output. |
| Terminal safety | GET only; a single digest retry per request; long backoff after an authentication failure, to avoid account lockout. |
| Supply chain | Zero npm dependencies. The bundled Node.js zip is checked against the nodejs.org SHASUMS256. The WinSW binary is checked against a pinned SHA-256 (see §14). |

## 9. Offline handling

* **Cloud unreachable:** events stay in the SQLite queue (they survive reboots and power loss, thanks to WAL and `synchronous=FULL`). Delivery is retried with a growing wait (at most 5 min), which ends at the first good heartbeat. The backlog is delivered in the order the scans happened, because in/out is worked out from that order; a single scan Barbell fails to process is retried on its own and holds back only the same person's later scans, for at most 8 tries (roughly 10-20 minutes). The server accepts events held for up to 7 days, then rejects them as `held_offline_too_long`.
* **Terminal unreachable / stream drop:** the connector reconnects with jittered backoff, capped at 5 min. The backoff grows only while the terminal keeps failing: after a stream that stayed up for `stableAfterSeconds`, the next reconnect is 1–2 s, however many times that has happened. If the stream is silent for longer than the idle timeout, it reconnects. Events the terminal replays on reconnect are de-duplicated. Scans made while the stream is down are not fetched from the terminal's log afterwards; whether the terminal resends them is not yet confirmed.
* **PC restart:** the service starts automatically (delayed start) and continues from the queue.

## 10. Monitoring

* Barbell → Biometric access → Devices → Advanced → **Gym PC status** shows:
  * online/offline, last report, last delivery, last scan;
  * queue depth and failed count, reconnects;
  * terminals (streaming / reachable / unreachable, last error);
  * 24 h counts, recent refused signatures.
* **Test connection** reports the connector heartbeat state.
* Alerts (existing alert system):
  * `connector_offline`, after 5 min without a heartbeat; critical after 60 min;
  * `device_offline` (`connector_device_unreachable:*`), when the terminal is unreachable from the PC;
  * `connector_backlog`, when 500 or more events are queued;
  * `lapsed_member_entered` (existing).
* On the PC:
  * `logs\connector.log`: JSON lines, rotated by size, secrets redacted;
  * `logs\BarbellConnector.*.log`: the service wrapper's log;
  * `data\status.json`;
  * the `status` command.

## 11. Installation (Windows)

**First test, nothing installed:** unzip the package and double-click `RUN-CONNECTOR.cmd`. It asks its questions, checks Barbell and the terminal, runs in a window and says what happened to each scan. Given Employee Nos. when it asks, it sends those people's scans only (`events.onlyEmployeeNos` in `config.json`); all others are dropped on the PC. Step by step: `docs/HIKVISION_FIELD_TEST.md`. For daily use, install the service as below.

Build the package (developer machine, once per release):

```bash
cd connector
npm test
node scripts/build-windows.mjs
```

Output: `connector/dist/BarbellConnector-1.1.0-win-x64.zip` plus a `.sha256` file. The zip is self-contained (portable Node.js 22, the WinSW service wrapper and the connector). Nothing needs to be installed on the gym PC first.

At the gym:

1. Barbell → Biometric access → Devices → **Add a device** → *Hikvision*, pick the model and name it. Copy the **Barbell address, Connection ID and connector secret** (shown once).
2. Copy the zip to a Windows 10/11 or Server 2016+ 64-bit PC **on the same network as the terminal**, and unzip it.
3. Open PowerShell as administrator in the unzipped folder:

   ```powershell
   powershell -ExecutionPolicy Bypass -File .\install.ps1
   ```

   Answer the prompts: Barbell address, Connection ID, secret, terminal IP, port, username and password. Secrets are entered hidden. The script then:
   1. copies the files to `C:\Program Files\BarbellConnector`;
   2. writes and ACL-locks `config.json`;
   3. runs `check-config`, `test-device` and `test-cloud`;
   4. installs and starts the `BarbellConnector` service.

   To correct an answer later, run it again with `-Reconfigure`. Queued scans are kept.
4. Note the **serial number** that `test-device` prints. Back in the setup steps, step 4 (Test) lists the terminal the gym PC found: check the serial matches and press **Use this machine**. (Branch and direction: Devices → Edit.)
5. Map members (§6). Do a test scan and check that it appears in step 7 of the setup, and under **Attendance**, as Counted.

## 12. Commands

Run in PowerShell as administrator, in `C:\Program Files\BarbellConnector`:

```powershell
.\node\node.exe app\src\cli.js status      --config config.json
.\node\node.exe app\src\cli.js check-config --config config.json
.\node\node.exe app\src\cli.js test-device --config config.json --seconds 30
.\node\node.exe app\src\cli.js test-cloud  --config config.json
.\node\node.exe app\src\cli.js version
Start-Service BarbellConnector
Stop-Service BarbellConnector
Get-Service BarbellConnector
```

`test-device` connects to the terminal, prints the model, serial and firmware, then listens for the given number of seconds. It shows how each event would be classified: verified, denied, or ignored with the reason. Scan a face or finger while it runs. It does not upload anything.

Running in the foreground (debugging, or Linux/macOS dev):

```bash
cd connector
node src/cli.js run --config ./config.json
```

## 13. Troubleshooting

| Symptom | Check |
|---|---|
| `test-device`: authentication failed | Username and password. After a failure the service waits `authFailureBackoffMinutes` before retrying, so the terminal does not lock the account. |
| `test-device`: timeout / unreachable | IP, port, same subnet/VLAN, Windows firewall outbound rules, `"https"` setting. |
| `test-cloud`: 401 | Wrong or rotated secret, or the PC clock is more than 5 min off (enable Windows time sync). |
| `test-cloud`: 404 | Wrong Connection ID, or the connection was disconnected. |
| Panel: events stuck, `device_not_registered` | Add the terminal under Biometric access → Devices → **Continue setup** with **exactly** the serial from `test-device`. Events are retried every minute, not lost. |
| Scans appear as Unmatched | Map the Employee No. under Biometric access → Member mapping. |
| No scans arrive, connector online | Check the `test-device` output. If events show `ignored: unsupported_event`, your firmware uses different minor codes. Set `pass_minor_codes` / `deny_minor_codes` on the connection **and** `events.passMinorCodes` / `events.denyMinorCodes` in the connector's config.json, then restart the service. |
| Every scan rejected `historical_replay` | The terminal clock is far behind. Set the time/NTP on the terminal. |
| `connector_backlog` alert | Barbell unreachable from the PC (proxy/firewall), or events are being retried. See `status` and `logs\connector.log`. |

## 14. Known limitations and items to confirm on the physical terminal

Verified with automated tests only (mock terminal + real connector + real backend routes, on SQLite, plus the endpoint on PostgreSQL 16 under RLS):

* The digest authentication and the multipart parsing match the documented ISAPI behaviour and RFC 2617 test vectors.
* The event shape matches the field list observed on the DS-K1T320EFWX (V3.5.2).

**Not yet verified on the physical DS-K1T320EFWX:**

1. **A real scan arriving in Barbell and becoming attendance.** The owner confirmed on site that a live fingerprint event carries the Employee No. and is classified as verified, but the connector was not yet pointed at a Barbell server.
2. The **minor codes** this firmware uses for a successful **face or card** scan, and for a failure (a fingerprint pass is confirmed). Defaults: `1, 38, 75` and `39, 76`. Both are configurable.
3. Whether `GET /ISAPI/System/time` is supported. If not, the clock offset is null and freshness uses raw times, which still works with a correct clock.
4. Whether the stream on this firmware emits heartbeat parts within `idleTimeoutSeconds`. If it doesn't, raise the timeout to avoid needless reconnects.
5. HTTP Digest algorithm (MD5 vs SHA-256), which is negotiated automatically.

Other limitations:

* The Windows package was built and checked on Linux (PE binaries, zip contents, SHA-256s). `install.ps1`, the WinSW service and the Windows ACLs have **not been executed on Windows** yet.
* The WinSW v2.12.0 SHA-256 in `connector/scripts/winsw.sha256` was recorded on first download (trust on first use). Cross-check it against the GitHub release page before distributing.
* In Postgres production, the app role must have DML grants on `access_connectors` and `access_connector_nonces`. The repo does not manage per-table grants, so confirm this in Neon after `init-db` creates the tables.
* Barbell does not remotely open doors or push people to the terminal (no compatible workflow exists, and it was not requested). Enrolment stays on the terminal.
* One connector per connection. Several terminals can be listed in one connector's `devices[]`.

## 14a. Trying it without a terminal

Local SQLite database only; the script refuses PostgreSQL and production.

```bash
cd backend && npm run init
```

```bash
npm run seed:hikvision
```

This builds "Hikvision Demo Gym" (sign in as `owner@hikvision-demo.test` / `demo1234`): a connected terminal, 15 members (12 imported, without logins), a trainer, a week of scans and a few people inside now. Every scan goes through the real processing code. To practise:

* **Onboarding:** import `docs/samples/hikvision-member-import.csv`. Five rows are ready; three have a problem to fix (repeated, malformed and taken Employee No.).
* **Mapping:** map Employee No. `1021` to Sana Shaikh and `1022` to Farhan Ali, then press *Reprocess unmatched scans*.
* **Attendance:** `npm run seed:hikvision -- --scan 2001` is one fingerprint scan right now. Again after two minutes is the exit.

Running the seed again rebuilds that gym only.

## 15. Uninstall

```powershell
cd "C:\Program Files\BarbellConnector"
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1            # removes the service, keeps queue/logs
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1 -RemoveFiles
```

Then in Barbell, **Disconnect** the connection. This deletes the stored secret; the event history is kept.

## 16. Files

`connector/src/start.js` is the guided start; `database/releases/biometric-connector.sql` the production database change.

Backend:
* `database/schema.sql`: `access_connectors`, `access_connector_nonces`;
* `database/rls.sql`: RLS on both;
* `backend/src/services/access/hikvision.js`;
* `backend/src/routes/accessConnector.js`;
* `backend/src/index.js` (raw body + mount);
* `backend/src/services/access/ingest.js` (optional pre-verified `resolvedMember`; Postgres fix: the idempotency read's bare `? IS NULL` parameter is now `CAST(? AS TEXT) IS NULL`. Without it, every access event with an external id failed on Postgres with "could not determine data type of parameter $4", for every provider, not only Hikvision);
* `backend/src/services/access/dailyAttendance.js` (daily register), `identity.js` (mapping rules, imported numbers, account linking);
* `backend/src/services/onboarding/` (`normalize.js`, `importEngine.js`, `memberInvites.js`, `linkAccount.js`) and `routes/memberOnboarding.js`: the Employee No. column;
* `backend/scripts/seed-hikvision-demo.js`, `scripts/lib/hikvisionDemo.js`, `docs/samples/hikvision-member-import.csv`: demo data;
* `providers/builtin.js`, `providers/index.js`, `routes/access.js` (secret issue/rotate, connector status endpoint, health), `alerts.js`.

Tests:
* `backend/test/hikvisionConnector.test.js`;
* `backend/test/hikvisionSetup.test.js`: the owner API, the endpoint and the connector's own config loader and client together, from connecting to attendance. Also runs on Postgres with `TEST_DATABASE_URL`;
* `backend/test/accessApi.test.js` (appended test);
* `backend/test/hikvisionConnectorPg.test.js`: real Postgres, as a NOSUPERUSER/NOBYPASSRLS role. Covers signature auth, nonce replay, ingest, concurrent redelivery, the heartbeat upsert and RLS on the connector tables. Needs `TEST_DATABASE_URL`;
* `backend/test/hikvisionAttendance.test.js`: daily attendance, members without a login, number conflicts, import, demo gym, and that eSSL is unchanged. SQLite, and Postgres under RLS with `TEST_DATABASE_URL`;
* `frontend/test/hikvisionMembers.test.jsx`: mapping and import screens;
* `frontend/test/hikvisionConnections.test.jsx`: the connect, status, settings and rotate flows in the real Connections panel.

Frontend:
* `frontend/src/components/access/HikvisionSetup.jsx`;
* `ConnectionsPanel.jsx`, `MembersPanel.jsx`;
* `frontend/src/pages/manager/ImportMembers.jsx`.

Connector:
* `connector/` (src, tests, `windows/`, `scripts/build-windows.mjs`).
