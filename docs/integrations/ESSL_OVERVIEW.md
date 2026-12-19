# eSSL biometric integration — overview

Status as of 2026-11-14. Branch `feat/essl-biometric-integration`. **Nothing in this document has been
tested on physical eSSL hardware or a live eBioServer.** See `ESSL_TESTING.md` for exactly what has and
has not been verified.

## What it does

Barbell connects a gym's existing eSSL fingerprint or face system without replacing it. Fingerprints and
faces never leave eSSL. Barbell receives a member's eSSL code (PIN / EmployeeCode), a direction and a time.

| Need | How Barbell gets it | State |
|---|---|---|
| Attendance from terminals | Terminal pushes punches directly (ADMS "Cloud Server") | Live in production since before this work (beta, not hardware-verified) |
| Attendance via eBioServerNew | eBioServerNew web hook pushes punches; optional API polling by log id | Built, simulated tests only, rollout-gated |
| Who eSSL knows | Member directory filled from eBioServer `GetEmployeeCodes`/`GetEmployeeDetails`, from punches, and from a CSV member list | Built, simulated tests only |
| Matching eSSL people to Barbell members | Existing mapping → exact phone (one member, same gym) → owner confirms. Names only suggest | Built |
| Membership expiry from eSSL (eSSL owns dates) | **CSV member list only** — no eSSL API documents a way to read validity dates | Built |
| Membership expiry to eSSL (Barbell owns dates) | eBioServer `UpdateEmployeewithExpiryDates` | Built, off by default; eSSL does not publish the date format |
| Block lapsed members / restore on renewal | eBioServer `DeviceCommand_BlockUnBlockUser` via a tracked command queue | Built, off by default; eSSL offers no way to confirm the terminal applied it |
| Visits counted in daily attendance | Every processed door ENTRY writes one row per member per gym day to `attendance` | Built (applies to all access providers) |
| AI renewal calls | The calling engine (unmerged branch) reads `subscriptions.end_date` and `attendance`, which this integration updates | Contract verified against its scheduler; not merged |

eSSL **eTimeTrackLite** is recognised but not connectable: its API needs an eSSL-issued key and its
attendance format is not published (`ESSL_API_CAPABILITIES.md`).

## Where it lives

- Owner UI: **Access control** (`/app/trainer/access`) → **Connections** (connect, setup) and the
  **eSSL** tab (overview, member mapping, expiry decisions, device commands).
- Backend: `backend/src/services/access/essl/`, routes in `backend/src/routes/access.js`, terminal push
  in `backend/src/routes/adms.js`.
- Tables: existing `access_*` tables, plus `access_external_members`, `access_membership_changes`,
  `access_device_commands` (`database/schema.sql`).

## Before production

1. `npm run db:init` against production with the owner role (three new tables + RLS) — **needs your
   approval; not done**.
2. Leave `ESSL_EBIOSERVER_ENABLED` unset (off) in production until a pilot gym is chosen; then set it
   with `ESSL_PILOT_ORG_IDS`.
3. Run the physical checklist in `ESSL_TESTING.md` on that gym's actual terminal and eBioServer.

Related documents: `ESSL_ARCHITECTURE.md`, `ESSL_SETUP_GUIDE.md`, `ESSL_API_CAPABILITIES.md`,
`ESSL_SECURITY.md`, `ESSL_TROUBLESHOOTING.md`, `ESSL_HARDWARE_COMPATIBILITY.md`, `ESSL_TESTING.md`.
