# Adding a new manufacturer

The rule that keeps this scalable: **the core never learns a vendor protocol.** A vendor is an adapter (and, for
LAN-only devices, a connector) that produces canonical events (`backend/src/services/access/canonical.js`). The
ingestion pipeline, presence, attendance, mapping, memberships and the owner UI do not change.

## Steps

1. **Identify the device.** Manufacturer, exact model (from the label), firmware (from the device), the
   management software in use (e.g. iVMS-4200, eTimeTrackLite). Photograph the label. Never assume a "family"
   behaves alike.
2. **Get the official documentation.** Vendor API / SDK / protocol guide for that model and firmware. Record the
   source and version. If it is behind a partner portal or NDA, say so and stop at what is public.
3. **Choose the connection method** from what the device actually supports:
   push to cloud (device or middleware calls Barbell) · cloud polling (public https endpoint) ·
   **LAN connector** (device only on a private network) · vendor middleware · vendor SDK · file export.
   Never open a device port to the internet.
4. **Verify authentication** (digest, token, signature, key) and how it fails (lockouts!). Prefer the vendor's
   strongest mechanism; never disable TLS verification.
5. **Map events to the canonical event.** Event id (stable, for dedup), device id, device user id, time with
   offset, kind (granted / denied / unknown), direction only if the device states it, auth method only if the
   device states it. Do not invent fields: anything not stated is null / `unknown`.
6. **Implement the adapter** in `backend/src/services/access/<vendor>/adapter.js`:
   `registerProvider({ key, name, manufacturer, connectionMethod, capabilities, requiredFields, ... })`. Turn on
   only capabilities with a working method; use `requiresConfig` for ones that depend on settings. Add it to the
   rollout gate (`GATED_PROVIDERS` in `essl/feature.js`) — default off when deployed.
   For a LAN-only device, write a connector under `tools/device-connector/` that is read-only towards the device,
   stops on the first auth failure, and posts signed batches to `/api/access/connector/:id/events`.
7. **Register the model** in `compatibility.js` with every method's honest status.
8. **Provider tests:** protocol parsing against documented shapes; authentication failure; safety (read-only,
   no lockout); canonical mapping (no personal / biometric fields leave).
9. **Pipeline tests** (shared, `test/deviceConnector.test.js` contract test runs every adapter): declared
   capabilities are implemented; unknown device; other gym's device; duplicate; replay; delayed; out-of-order;
   clock drift; tenant isolation; rollout gate.
10. **Validate on real hardware** with the runbook pattern in `HIKVISION_DS-K1T320EFWX.md`, with the site's
    permission, a test gym and a test user. Only then mark that model + firmware `REAL_HARDWARE_VERIFIED`.

## Definition of done for a vendor

- [ ] Documentation source recorded; gaps listed in `VENDOR_DEPENDENCIES.md`
- [ ] Adapter + (if needed) connector, gated, default off
- [ ] Compatibility registry rows with honest statuses
- [ ] Provider tests + shared contract test pass; full regression passes
- [ ] Hardware runbook completed for at least one model + firmware
- [ ] Owner UI shows only what that connection can do
