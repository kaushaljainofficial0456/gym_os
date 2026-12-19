# Universal device integration — architecture

Branch `feat/universal-device-integration` (based on `main` ff8a7c8, carrying the uncommitted eSSL work).
Written 2026-11-16, before implementation, then updated with what was built.

## 1. What already exists (audit)

Barbell already has a vendor-neutral access platform; the eSSL work sits on it. Inspected files and verdicts:

| Component | File(s) | Vendor-neutral? | Verdict |
|---|---|---|---|
| Provider registry + capability flags | `services/access/providers/index.js` | Yes | **Reuse.** Already per-connection capability gating (`effectiveCapabilities`) |
| Generic adapters (demo, signed webhook, REST poll, CSV) | `providers/builtin.js` | Yes | Reuse |
| Single ingestion path, dedup, unmatched handling, redaction | `services/access/ingest.js` | Yes | **Reuse.** The canonical pipeline |
| Presence state machine | `presence.js` | Yes | Reuse |
| Jobs (cursor, chunked, retry/backoff) | `jobs.js`, `tick.js` | Yes | Reuse |
| Encrypted credentials | `secrets.js` | Yes | Reuse |
| SSRF guard | `safeUrl.js` | Yes | Reuse |
| Member directory + matching | `essl/directory.js` | Yes, despite its folder | Reuse |
| Membership-date ownership | `essl/validity.js` | Yes | Reuse |
| Device command queue | `essl/commands.js` | Yes | Reuse |
| eSSL terminal push (ADMS / iclock) | `adms.js`, `routes/adms.js` | **eSSL/ZKTeco only** | Keep as eSSL adapter; toggle-direction logic extracted for reuse |
| eBioServerNew SOAP + web hook | `essl/ebioserver.js`, `soap.js`, `webhook.js`, `ingestWebhook.js`, `formats.js` | **eSSL only** | Keep as eSSL adapter |
| Tables | `access_providers`, `access_devices`, `access_member_mappings`, `access_events`, `gym_presence_sessions`, `access_sync_jobs`, `access_audit_logs`, `access_alerts`, `access_external_members`, `access_membership_changes`, `access_device_commands` | Yes | Reuse; two nullable columns added (below) |
| Owner UI | `pages/trainer/AccessControl.jsx`, `components/access/*` | Mostly | Extend: manufacturer + model choice, connector setup |

Gaps found:

1. **No manufacturer / model / firmware dimension.** A connection is "a provider key", with no record of which
   models and firmware are actually known to work.
2. **The canonical event lacks two fields** the platform needs to be vendor-neutral: the authentication method
   and the device's own identifier when the device is not (yet) registered.
3. **No way to reach a device that only lives on a private LAN.** Every existing path is either the device
   calling the cloud (ADMS, web hook) or the cloud calling a public URL (REST, SOAP). A school or gym device on
   `192.168.x.x` behind NAT fits neither.
4. Toggle-direction logic (one terminal, punches alternate in/out) is embedded in the ADMS route.

## 2. Target design

```
BARBELL CORE (attendance, presence, memberships, renewals)
        │
UNIVERSAL DEVICE INTEGRATION SERVICE  ── routes/access.js (owner API) + public ingress routes
        │
PROVIDER REGISTRY  ── providers/index.js  (capability flags per adapter, gated per connection)
        │                └─ COMPATIBILITY REGISTRY  ── compatibility.js (manufacturer × model × firmware × method)
        ├── eSSL adapters        essl (ADMS push) · essl_ebioserver (web hook + SOAP) · essl_etimetracklite (not built)
        ├── Hikvision adapter    hikvision_isapi (via LAN connector)
        ├── generic adapters     webhook · REST · CSV · demo
        └── future vendors       one adapter file + registry entries
        │
CANONICAL EVENT  ── canonical.js (validation; never fabricates fields)
        │
COMMON INGESTION PIPELINE  ── ingest.js#ingestAccessEvent (dedup, mapping, presence, attendance)
        │
GYM-SCOPED TABLES (org_id on every row; Postgres RLS)
```

Rule: **no manufacturer protocol code in the core.** ISAPI (Hikvision), SOAP (eBioServer) and ADMS (ZKTeco push)
live in adapters or in the connector; the core sees only canonical events.

### Connection methods

| Method | How | Used by |
|---|---|---|
| A. Push to cloud | Device / middleware calls Barbell | eSSL ADMS terminals, eBioServerNew web hook, generic signed webhook |
| B. Cloud polling | Barbell calls a public https endpoint | generic REST, eBioServerNew SOAP |
| C. LAN connector | A small program inside the gym's network reads the device and pushes signed canonical events out over https. No inbound port is opened; device credentials never leave the LAN | Hikvision ISAPI (new) — usable by any future vendor |
| D. Vendor middleware | eBioServerNew; HikCentral Professional OpenAPI (documented publicly, **not built**: no HikCentral available) | eSSL |
| E. Vendor SDK | Hikvision ISUP 5.0 / HCNetSDK | **Not built** — needs Hikvision's SDK and licence |
| F. File | CSV events, CSV member roster | all |

### Canonical event

| Field | Stored in | Notes |
|---|---|---|
| gym_id | `access_events.org_id` | **From the authenticated connection, never from the payload** |
| device_id | `device_id` | Registered device resolved from the provider device id |
| provider | `provider_id` → `access_providers.provider_key` | |
| provider_device_id | `provider_device_id` (new) | Serial as the device reports it, kept even when unregistered |
| provider_event_id | `external_event_id` | Dedup key, unique per gym + connection |
| device_user_id | `external_user_id` | Opaque employee / PIN |
| mapped_member_id | `user_id`, `client_id` | Only through an existing mapping |
| event_timestamp | `occurred_at` (UTC) | Offset honoured; wall time read in the gym's timezone |
| received_timestamp | `received_at` | |
| event_type / direction | `event_type` (ENTRY / EXIT / DENIED / UNKNOWN) | UNKNOWN never moves presence or attendance |
| authentication_method | `auth_method` (new) | Only when the device states it; otherwise null |
| raw_event_reference | `payload_json` | Redacted: no biometric, image or credential fields |
| processing_status | `processing_status` | PROCESSED / UNMATCHED / IGNORED_DUPLICATE / REJECTED / ERROR |

Rules carried over from the eSSL work and applied to every provider: dedup by provider event id; unmatched
users kept, never guessed; punches more than 15 minutes in the future refused (clock drift); out-of-order
exits do not invent visits; daily attendance one row per member per gym day; audit for every human action.

## 3. What was built (2026-11-16)

| Piece | File | Status |
|---|---|---|
| Canonical event validator | `services/access/canonical.js` | IMPLEMENTED, AUTOMATED_TEST_PASSED |
| Shared direction rule (toggle, late punches) | `services/access/direction.js` | IMPLEMENTED, AUTOMATED_TEST_PASSED |
| Signed LAN-connector intake (`POST /api/access/connector/:id/events`) | `services/access/connector.js`, `routes/access.js` | IMPLEMENTED, AUTOMATED_TEST_PASSED |
| Compatibility registry + `GET /api/admin/access/compatibility` | `services/access/compatibility.js` | IMPLEMENTED |
| Generalized rollout gates | `services/access/essl/feature.js` | IMPLEMENTED, AUTOMATED_TEST_PASSED |
| Hikvision adapter | `services/access/hikvision/adapter.js` | IMPLEMENTED, AUTOMATED_TEST_PASSED |
| Hikvision LAN connector (read-only ISAPI) | `tools/device-connector/hikvision-connector.mjs` | IMPLEMENTED, AUTOMATED_TEST_PASSED; **not REAL_HARDWARE_VERIFIED** |
| Canonical columns `provider_device_id`, `auth_method` | schema + migration | IMPLEMENTED, rehearsed on Postgres |
| Owner UI: manufacturer grouping, known models with status, connector setup, "Biometric" tab | `components/access/ConnectorPanel.jsx`, `ConnectionsPanel.jsx`, `EsslPanel.jsx` | IMPLEMENTED, checked in the browser |

Known simplifications: some vendor-neutral modules still live under `essl/` (directory, validity, commands,
feature gates) to avoid churn in working code; the Biometric tab keeps the URL key `?tab=essl`.

Related: `PROVIDER_CAPABILITY_MATRIX.md`, `ESSL_COMPATIBILITY_REPORT.md`, `HIKVISION_DS-K1T320EFWX.md`,
`VENDOR_ONBOARDING_GUIDE.md`, `DATABASE_MIGRATION_PLAN.md`, `SECURITY_TENANT_ISOLATION_REPORT.md`,
`TEST_RESULTS.md`, `VENDOR_DEPENDENCIES.md`.
