# Biometric access

Fingerprint, face and card machines, for the owner (`/app/trainer/access`) and the
Manager Portal (`/manager/biometric`). Both render `components/access/BiometricAccess.jsx`.

## One pipeline for every brand

    machine → brand adapter → normalised event → member identification
            → duplicate check → entry/exit → attendance → live crowd → screens

* Adapters: `services/access/hikvision.js` (gym-PC connector, signed) and
  `routes/adms.js` (eSSL/ZKTeco "ADMS" push, not signed).
* Shared rules: `services/access/scan.js` and `services/access/ingest.js`. A new brand supplies an
  adapter only; it must not write attendance itself.
* Brands and models offered: `services/access/providers/models.js`. A brand without
  a working adapter is listed as "Not supported yet" and cannot be chosen. A model
  says how sure we are; none is marked confirmed until a real gym has used it.

## Who may do what

| Permission | Allows | Managers by default |
| --- | --- | --- |
| `access.view` | devices, mappings, scans, problems | yes |
| `access.manage` | map and unmap, edit device details, test a device | yes |
| `access.connect` | connect, pause, remove, change settings, new connector codes | **no** |

The owner always has all three, and is the only one who can change them (Team & permissions).
`routes/access.js` checks every request; hiding buttons is a courtesy, not the control.

## Privacy

No fingerprint, face or photo is received or stored. Barbell keeps the Employee No.,
the time and the kind of scan.

## Database

This feature adds no table or column beyond the Hikvision migration
(see HIKVISION_INTEGRATION.md). Manager permissions use the existing
`gym_memberships.permissions_json`.

## Tests

* `backend/test/accessBrandParity.test.js`: the same behaviour for every brand, and permissions (SQLite and PostgreSQL).
* `frontend/test/biometricAccess.test.jsx`: the screens.
* `frontend/e2e/biometric.spec.js`: set-up to counted scan, in a browser, with a simulated eSSL machine.
* `frontend/e2e/managerPortal.spec.js`: what a manager is refused.
