# eSSL API capabilities — what is documented, what is built, what is unknown

Researched 2026-11-14. Every row says where the fact came from. Labels:

- **DOCUMENTED** — stated in an official eSSL source listed below.
- **BUILT · SIMULATED** — implemented and tested against a simulated server built from the documentation.
  Not run against real eSSL software or hardware.
- **BUILT · NOT HARDWARE-TESTED** — implemented; only unit/integration tests, no device.
- **REQUIRES AUTHORIZATION** — needs credentials, a licence or a key eSSL issues.
- **REQUIRES DOCUMENTATION** — eSSL has not published enough to build it safely.
- **NOT SUPPORTED** — no documented way to do it.

## Sources

| Source | What it is |
|---|---|
| esslsecurity.com/software-integration | Lists two integrations: eBioServerNew and eTimeTrackLite |
| esslsecurity.com/eSSL-eBioserver-New | Product page; links the manuals below |
| eBioServerNew Web API Service Help Manual, v1.3, 27 Mar 2025 (eBioServerNew 2.7), marked confidential by eSSL | SOAP methods, parameters, response shape |
| eBioServerNew Web Hook Help Manual, v1.2, 25 Mar 2025, marked confidential by eSSL | Web hook payload and encryption |
| WSDL published by eSSL's demo eBioServerNew (`ebioservernew.esslsecurity.com:82/webservice.asmx?WSDL`) | Exact operation and parameter names |
| WSDL published by eSSL's demo eTimeTrackLite web API (`etime.esslsecurity.com:81/WebAPIService.asmx?WSDL`) | Exact operation and parameter names |
| esslsecurity.com/etimetracklite-web-integration | Lists eTimeTrackLite API method names |
| ZKTeco Push (ADMS / "iclock") protocol | Used by the pre-existing terminal adapter (`services/access/adms.js`) |

The manuals are not reproduced here; only method names, parameter names and facts are recorded.

## eBioServerNew (SOAP web service)

Facts: ASP.NET `.asmx`, SOAP 1.1, namespace `http://tempuri.org/`, `SOAPAction: "http://tempuri.org/<Method>"`.
Every call carries `UserName` and `Password` (an eBioServer login) in the body — **no API key or token**.
Each method returns one string; lists are records separated by `;` with fields separated by `,`. The manual
describes results only as "error or success". The examples use plain `http`.

| Capability | Method | Label | Notes |
|---|---|---|---|
| Test connection | `GetDeviceList(Location)` | BUILT · SIMULATED | Field order of device records not documented → shown raw to the owner, never parsed |
| Device last contact | `GetDeviceLastPing(DeviceSerialNumber)` | BUILT · SIMULATED | Answer format undocumented → shown raw; Barbell does not derive "online" from it |
| Employee codes | `GetEmployeeCodes(EmployeeLocation)` | BUILT · SIMULATED | Separator undocumented → split on `,` `;` newline |
| Employee details | `GetEmployeeDetails(EmployeeCode)` | BUILT · SIMULATED | Documented contents: code, name, card number, location, role, verification type. Card number dropped. **No validity dates** |
| Read membership validity | — | **NOT SUPPORTED** | No documented method returns validity dates |
| Write validity window | `UpdateEmployeewithExpiryDates(EmployeeCode, EmployeeName, EmployeeLocation, EmployeeRole, EmployeeVerificationType, EmployeeExpiryFrom, EmployeeExpiryTo)` | BUILT · SIMULATED, off by default | **Date format REQUIRES DOCUMENTATION** — owner must declare one; also rewrites name/location/role (Barbell sends role `0` = normal user) |
| Attendance (cursor) | `GetDeviceLogsByLogId(Location, LogId, LogCount)` | BUILT · SIMULATED | Documented field order: log id, date-time, employee code, device name, location, direction. Whether `LogId` is inclusive is not documented — dedup makes it harmless. Date-time format not documented; default `yyyy-MM-dd HH:mm:ss` (as in the web hook sample), configurable |
| Attendance (by day) | `GetDeviceLogs(Location, LogDate)` | Not used | Cursor method is strictly better for incremental sync |
| Block / unblock | `DeviceCommand_BlockUnBlockUser(DeviceSerialNumber, EmployeeCode, BlockUser)` | BUILT · SIMULATED, off by default | In the WSDL and product page; **not in the API manual's table of contents**. No command id is returned |
| Confirm a device applied a command | — | **NOT SUPPORTED** | No documented status method in eBioServerNew → Barbell stops at SENT |
| Enrol fingerprint / face, photos | `DeviceCommand_EnrollFP`, `UpdateEmployeePhoto`, … | Deliberately not used | Biometric / image material |
| Unlock door, reboot, clear logs, change server | `DeviceCommand_*` | Deliberately not used | Out of scope; destructive or physical |
| Rate limits, pagination limits, error codes | — | REQUIRES DOCUMENTATION | Not published |
| Licensing for API use | — | REQUIRES AUTHORIZATION | Not stated publicly; eBioServerNew is a licensed eSSL product. Confirm with eSSL before production |

## eBioServerNew (web hook)

| Fact | Label |
|---|---|
| POST `application/json` to a URL set in eBioServerNew *Utilities*; the URL should answer `Success` | DOCUMENTED |
| Punch fields: `EmployeeCode, DownloadDate, LogDate, DeviceName, SerialNumber, Direction, DeviceDirection, WorkCode, VerificationType, GPS` | DOCUMENTED |
| Optional encryption: body `{ "data": "<base64>" }`, AES-256-CBC, key = 32-character password (shorter is right-padded with `1`) | DOCUMENTED |
| IV | **Not documented.** Verified 2026-11-14 by decrypting the manual's own sample with the documented key: succeeds with an all-zero IV and PKCS#7 padding; key-derived and prefixed IVs do not produce the sample. Implemented that way; unit tests pin the scheme |
| Signature / authentication | **NOT SUPPORTED** — none. Barbell uses an unguessable URL token instead (`ESSL_SECURITY.md`) |
| Batch format when "logs per push" > 1 | Not documented. Barbell accepts one object, an array, or `{data:[…]}` |
| Retry behaviour on non-`Success` | Not documented |
| Implementation | BUILT · SIMULATED (`services/access/essl/webhook.js`, `ingestWebhook.js`) |

## eTimeTrackLite web API (`WebAPIService.asmx`)

From the WSDL: `AddEmployee`, `AddEmployeeByCompanyShortName`, `AddMultipleEmployees`, `AddMultipleEmployeesToDB`,
`AddMultipleLeaveEntries`, `AddOrDeleteMultipleHolidays`, `BlockUnblockUser(APIKey, EmployeeCode, EmployeeName,
SerialNumber, IsBlock, UserName, UserPassword, CommandId)`, `DeleteMultipleEmployees`, `DeleteUser`,
`EnrollUserFP`, `EnrollUserFace`, `EnrollUserFaceEx`, `GetCommandStatus(CommandId, UserName, UserPassword)`,
`GetTransactionsLog(FromDateTime, ToDateTime, SerialNumber, UserName, UserPassword, strDataList)`.

| Capability | Label |
|---|---|
| `GetEmployee` / `UpdateEmployee` | **NOT SUPPORTED** — not in the WSDL |
| Validity / expiry dates | **NOT SUPPORTED** — no parameter carries them |
| Attendance (`GetTransactionsLog`) | **REQUIRES DOCUMENTATION** — date format and `strDataList` shape unpublished |
| Block / unblock with acknowledgement (`BlockUnblockUser` + `GetCommandStatus`) | **REQUIRES AUTHORIZATION** (`APIKey` source unknown) and **REQUIRES DOCUMENTATION** (status strings) |
| Implementation | Not built; listed as "recognised, not connectable" |

## ADMS (terminal push, pre-existing)

| Capability | Label |
|---|---|
| Handshake, ATTLOG upload, command poll answered `OK` | BUILT · NOT HARDWARE-TESTED (pre-existing) |
| Push-protocol version recorded from handshake (`pushver`) | BUILT · NOT HARDWARE-TESTED (new) |
| Device commands (block, user upload) | **REQUIRES DOCUMENTATION** — not built; Barbell sends no commands to terminals directly |
| User list / validity from the terminal | **REQUIRES DOCUMENTATION** — not requested; OPERLOG/USER tables are discarded |
| HTTPS | Required in practice: production serves only https (plain http is redirected; firmware does not follow redirects) |

## Comparison

| Capability | eBioServerNew | eTimeTrackLite | ADMS (terminal) |
|---|---|---|---|
| Member retrieval | Codes + name + location | No | No (not requested) |
| Attendance | Web hook push; cursor poll | Undocumented format | Push (live) |
| Expiry dates — read | No | No | No |
| Expiry dates — write | Yes (format undocumented) | No | No |
| Member updates | Yes | Add / delete only | No |
| Access control | Block/unblock, no confirmation | Block/unblock + status (needs API key) | No |
| Web hooks | Yes (no signature) | No | n/a (device pushes) |
| Cloud support | Hook: yes. API: only if the gym publishes eBioServer over https | Same constraint | Yes, if the terminal does https |

**Recommendation.** Use **ADMS terminal push** for attendance wherever the terminal supports HTTPS — it is
simplest and already live. Use **eBioServerNew** where the gym runs it: its web hook for attendance (works
behind NAT), its API for member import and — after hardware confirmation — blocking. Bring expiry dates in
from the gym's software with the **CSV member list**, because no eSSL API exposes them for reading.
