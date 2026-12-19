# Hikvision DS-K1T320EFWX — compatibility report and hardware test

## Status (2026-11-16)

| Item | Status |
|---|---|
| Barbell adapter `hikvision_isapi` + signed connector intake | IMPLEMENTED, AUTOMATED_TEST_PASSED (simulated terminal) |
| LAN connector (`tools/device-connector/`) | IMPLEMENTED, AUTOMATED_TEST_PASSED (simulated terminal); also run once end-to-end against a simulated terminal and a local Barbell |
| Event classification (which codes are a verified punch) | **REQUIRES_VENDOR_DOCUMENTATION** — confirm on the device |
| Member sync, access control, validity dates via ISAPI | **REQUIRES_VENDOR_DOCUMENTATION** — not built |
| ISUP 5.0 | **REQUIRES_CREDENTIALS** — Hikvision ISUP server SDK + licence |
| HikCentral Professional OpenAPI | **REQUIRES_CREDENTIALS** — needs HikCentral; iVMS-4200 is not HikCentral |
| Device HTTP-host push | **REQUIRES_VENDOR_DOCUMENTATION** — payload / HTTPS support unverified for this model |
| **Real hardware** | **NOT VERIFIED** — the test below has not been run |

## What is verified about the model

From Hikvision's own product page (DS-K1T320EFWX / -B, Value Series face terminal): ISAPI and ISUP 5.0
protocols; Ethernet 10/100 and Wi-Fi 2.4 GHz; 500 faces, 1,000 fingerprints, 1,000 EM cards, 100,000 events;
one lock output, exit button, door contact, tamper.

From Hikvision's ISAPI developer wiki (index excerpts; the full schemas need a Hikvision TPP partner login):
`POST /ISAPI/AccessControl/AcsEvent?format=json` takes `AcsEventCond` and returns `AcsEvent` with
`responseStatusStrg` (`OK` / `MORE` / `NO MATCH`), `numOfMatches`, `totalMatches` and `InfoList` items that include
`employeeNoString` and `attendanceStatus`; `searchResultPosition` is the start position for the next page.
Community reports add: some firmware rejects a search without `startTime` / `endTime` (the connector always
sends both), and the page size limit comes from `/ISAPI/AccessControl/AcsEvent/capabilities` (the connector reads
it in `probe`).

**Port 8000** (shown in the school's iVMS-4200) is Hikvision's private SDK port used by iVMS. ISAPI is HTTP 80 /
HTTPS 443. "Offline" in iVMS-4200 means iVMS cannot reach the device on its SDK port — it says nothing about
ISAPI, and it does mean the device is currently unreachable from that iVMS PC.

## Why Barbell cannot reach the school device directly

The device is at `192.168.100.132`, a private address. Barbell's backend runs in the cloud and must not be given a
path into the school's LAN; this development PC is on `10.234.242.x`, a different network, without iVMS-4200.
So the test uses the **LAN connector on a computer at the school**, which only makes outbound https requests to
Barbell. Nothing on the school's network is opened.

## Hardware test runbook (to be run on site, with permission)

**Before starting** — all required:
1. Written permission from the school administrator to read the terminal and register one test user.
2. A school staff member present who manages the terminal.
3. Do **not** reset the device, change its network or ISAPI settings, delete users or clear logs. The connector
   cannot do any of these; nobody should do them by hand for this test.
4. A computer on the school network with Node 18+, a copy of `tools/device-connector/`, and internet access to
   Barbell.
5. A Barbell **test gym** (not a real gym) with `HIKVISION_ISAPI_ENABLED=true` and
   `HIKVISION_PILOT_ORG_IDS=<test gym id>` on the environment used (local or a preview with its own database —
   never production data).
6. One authorized test person on the terminal (their employee number), with consent. No student data.

**Steps** (record every output in the table at the end):

| # | Step | Command / action | Pass when |
|---|---|---|---|
| A | Connectivity, no changes | From the school computer: `ping 192.168.100.132`; open `http://192.168.100.132/` in a browser (login page only — do not log in to change anything) | Device answers on port 80 or 443. If not: stop; ask the school IT person whether ISAPI/HTTP is enabled — do not change it yourself |
| A2 | iVMS check | In iVMS-4200 3.11.1.6, note whether the device turns Online when the PC is on the same network | Recorded (informational) |
| B | Device info | `node hikvision-connector.mjs probe --device http://192.168.100.132 --user <user> --save-capabilities caps.json` (password typed by the administrator) | Model, serial, **firmware** printed; capabilities saved |
| C | Event search | `node hikvision-connector.mjs events --device http://192.168.100.132 --user <user> --since <today 00:00>` | Events listed with time / major / minor / user / attendanceStatus |
| D | Test user | Use the authorized test person only | — |
| E | One test punch | Test person verifies once with face (then, separately, fingerprint and card if wanted) | — |
| F | Read it back | Run `events` again; note the **minor code** each test punch produced and its `attendanceStatus` | The punch appears with the test user's number |
| G | Barbell test gym | Connect "Hikvision terminal (LAN connector)"; copy secret; register the serial from B under Devices; map the test user's number to a test member | Connection shows the device |
| H | Send | `run --once --pass-minors <codes from F> --auth-map <code>:face,... --barbell <test Barbell> --connection <id>` | Barbell Events shows the punch for the test member, in the test gym, with auth method |
| I | Duplicate / replay | Run the same `run --once` again; then delete the state file and run again | Second run sends 0; third run Barbell reports duplicates, still one event |
| J | Logs and timestamps | Compare the event time in Barbell with the terminal's clock and the real time | Within a minute; timezone right; device serial and firmware shown under Test connection |
| K | Document | Fill the table below; add any setting that had to be changed by the school | — |

**Result record**

| Field | Value |
|---|---|
| Date, site, people present, permission reference | |
| Model / serial / firmware (from B) | |
| iVMS-4200 status on site | |
| ISAPI port and protocol that worked | |
| Page size from capabilities | |
| Minor codes: face OK / fingerprint OK / card OK / denied | |
| attendanceStatus values seen | |
| Steps A–J pass / fail with notes | |
| Manual configuration needed (none expected) | |

Only after this record is complete for a firmware version may the compatibility registry
(`backend/src/services/access/compatibility.js`) mark DS-K1T320EFWX + that firmware `REAL_HARDWARE_VERIFIED`, and
the `--pass-minors` codes become the documented defaults for that firmware.
