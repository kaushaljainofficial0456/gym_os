# eSSL integration — security and privacy

## Inbound authentication

| Channel | What authenticates it | Stored as |
|---|---|---|
| Terminal push (ADMS) | Serial registered to an eSSL connection of exactly one gym; optional public-IP pin; IP read from the rightmost `X-Forwarded-For` hop | `verification_status = 'unverified'` |
| eBioServerNew web hook | 256-bit random token in the URL path (stored encrypted, constant-time compare); optional public-IP pin; encryption required by default; each punch's `SerialNumber` must be a terminal registered to **this** connection | `unverified` |

eSSL's web hook has **no signature**. Its AES-256-CBC uses a fixed zero IV and no MAC, so it gives
confidentiality against casual observers, not authenticity; it is treated as defence in depth, not as
authentication. Unknown connection, wrong token, other gym's connection and a gated-off gym all return the
same `404 Unknown endpoint`, so the endpoint cannot enumerate connections. Wrong tokens are audited.

Replay: every punch's id is derived from code + device time (shared by web hook and polling), so a replayed
delivery is acknowledged and changes nothing. Punches more than 15 minutes in the future are refused.

## Outbound calls (eBioServer SOAP)

- The address is checked at save **and** before every call: private, loopback, link-local, CGNAT and
  `.local/.internal` hosts refused; redirects refused; 2 MB / timeout bounded.
- In production the address must be `https` — eBioServer's login travels in every request body.
- Changing the address deletes the saved password.
- Known limit (pre-existing, documented in `safeUrl.js`): hostname checks do not stop DNS rebinding.

## Credentials

AES-256-GCM via `ACCESS_SECRET_KEY` (refuses to store anything in production without it). Kept in
`access_provider_secrets`, which nothing selects into a response. The token and key are shown once at
creation/rotation; afterwards only the last four characters. Errors carry method names and HTTP status,
never the request. Rotation: **New address** / **New key** / password re-entry.

## Tenant isolation

Every route filters by the signed-in gym (`req.orgId`); an id from another gym is a 404. Matching by phone
only ever looks inside the same gym. Postgres RLS (`database/rls.sql`) covers the three new tables like the
rest of the access tables. Automated checks: `test/esslIntegration.test.js` "tenant isolation" (directory,
changes, commands, overview, web hook info, map, ignore, decide, retry, member import, roster import,
secret rotation — all 404 for gym two) and cross-gym phone matching.

## Permissions

| Action | Permission |
|---|---|
| View status, directory, changes, commands | `access.view` (owner, manager, staff) |
| Map members, import, retry/cancel commands | `access.manage` (owner, manager) |
| Connect, change settings, rotate secrets, apply/reject membership changes, turn on blocking | `access.connect` (owner only) |

## Privacy

- No fingerprint, face, palm or vein template, photo, or card number is requested or stored. eSSL methods
  that move biometric material are never called. Card numbers returned by `GetEmployeeDetails` are dropped.
  GPS from the web hook is dropped. Payloads pass through `redactPayload`.
- Phone numbers from eSSL are stored as the last ten digits, used only for matching, never returned.
- Importing never creates a Barbell account; members join Barbell through its own enrollment and consent.
- Deployment note for the gym: biometric enrolment remains the gym's responsibility under its own consent
  process; Barbell processes attendance and identifiers only. Take legal advice before production use
  (India: DPDP Act 2023 obligations for personal data; biometric data stays with the gym's eSSL system).

## Retention

Unchanged from the access platform: events and audit rows are kept as the attendance record. Roster rows are
dropped from the job cursor once processed. Command and change rows are kept as the audit trail.
