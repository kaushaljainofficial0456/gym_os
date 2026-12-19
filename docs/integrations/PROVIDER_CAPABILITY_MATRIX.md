# Provider capability matrix

Source of truth in code: `backend/src/services/access/compatibility.js` (served at `GET /api/admin/access/compatibility`)
and each adapter's capability flags (`providers/index.js`). Status words, and only these:

- **IMPLEMENTED** · **AUTOMATED_TEST_PASSED** · **REAL_HARDWARE_VERIFIED** · **REQUIRES_VENDOR_DOCUMENTATION** ·
  **REQUIRES_CREDENTIALS** · **UNSUPPORTED**

No row below is REAL_HARDWARE_VERIFIED. "AUTOMATED_TEST_PASSED" means simulated servers or devices only.

## By manufacturer, model and method

| Manufacturer | Model | Method | Barbell provider | Status | Rollout gate |
|---|---|---|---|---|---|
| eSSL | Terminals with Cloud Server (ADMS) | Device push (https) | `essl` | AUTOMATED_TEST_PASSED (live in production, no named model confirmed) | none |
| eSSL | eBioServerNew 2.7 | Middleware web hook | `essl_ebioserver` | AUTOMATED_TEST_PASSED | `ESSL_EBIOSERVER_ENABLED` |
| eSSL | eBioServerNew 2.7 | Middleware SOAP API (published over https) | `essl_ebioserver` | AUTOMATED_TEST_PASSED | same |
| eSSL | eTimeTrackLite | Vendor API | `essl_etimetracklite` (not connectable) | REQUIRES_CREDENTIALS | — |
| Hikvision | DS-K1T320EFWX | Barbell LAN connector (ISAPI) | `hikvision_isapi` | AUTOMATED_TEST_PASSED | `HIKVISION_ISAPI_ENABLED` |
| Hikvision | DS-K1T320EFWX | Device HTTP-host push | — | REQUIRES_VENDOR_DOCUMENTATION | — |
| Hikvision | DS-K1T320EFWX | ISUP 5.0 | — | REQUIRES_CREDENTIALS (ISUP SDK + licence) | — |
| Hikvision | DS-K1T320EFWX | HikCentral Professional OpenAPI | — | REQUIRES_CREDENTIALS (needs HikCentral) | — |
| Eskilight | — | — | — | Manufacturer not identified | — |
| Any | any | Signed webhook / REST poll / CSV | `generic_webhook`, `generic_rest`, `csv_import` | AUTOMATED_TEST_PASSED (pre-existing) | none |

## By capability

| Capability | eSSL ADMS | eBioServerNew | eTimeTrackLite | Hikvision DS-K1T320EFWX |
|---|---|---|---|---|
| Attendance events | AUTOMATED_TEST_PASSED | AUTOMATED_TEST_PASSED | REQUIRES_VENDOR_DOCUMENTATION | AUTOMATED_TEST_PASSED |
| Event classification (verified / denied) | device status codes | Direction field | — | **REQUIRES_VENDOR_DOCUMENTATION** (codes confirmed per device) |
| Authentication method | UNSUPPORTED (codes unverified) | UNSUPPORTED (configured mode only) | — | per confirmed code map |
| Device health / heartbeat | AUTOMATED_TEST_PASSED | AUTOMATED_TEST_PASSED | — | AUTOMATED_TEST_PASSED (connector heartbeat, firmware) |
| Member import | UNSUPPORTED | AUTOMATED_TEST_PASSED (code + name) | UNSUPPORTED | REQUIRES_VENDOR_DOCUMENTATION |
| Member roster via CSV | AUTOMATED_TEST_PASSED | AUTOMATED_TEST_PASSED | — | AUTOMATED_TEST_PASSED (directory is provider-neutral) |
| Expiry read | UNSUPPORTED | UNSUPPORTED | UNSUPPORTED | REQUIRES_VENDOR_DOCUMENTATION |
| Expiry write | UNSUPPORTED | REQUIRES_VENDOR_DOCUMENTATION (date format) | UNSUPPORTED | REQUIRES_VENDOR_DOCUMENTATION |
| Block / unblock | REQUIRES_VENDOR_DOCUMENTATION | AUTOMATED_TEST_PASSED (no confirmation) | REQUIRES_CREDENTIALS | UNSUPPORTED (connector is read-only by design) |
| Command confirmation | — | UNSUPPORTED | REQUIRES_CREDENTIALS | — |
| Replay / dedup | AUTOMATED_TEST_PASSED | AUTOMATED_TEST_PASSED | — | AUTOMATED_TEST_PASSED |
| Private-LAN devices | needs device https to cloud | hook works behind NAT | — | **yes, via connector** |
