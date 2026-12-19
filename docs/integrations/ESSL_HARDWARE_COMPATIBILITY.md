# eSSL hardware compatibility record

**No model is verified.** As of 2026-11-14 no eSSL terminal, eBioServerNew installation or eTimeTrackLite
installation has been tested with Barbell. A model is listed as supported only after every applicable row
of the physical checklist in `ESSL_TESTING.md` passes on it.

Barbell records each terminal's push-protocol version from its ADMS handshake (`access_devices.firmware`,
e.g. `pushver 2.4.1`), which is the starting point for each row below.

| Model | Firmware / pushver | Software (version) | Method | Date tested | Tester | Registration | Attendance | Mapping | Import | Expiry | Block | Restore | Offline recovery | Result |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| _none yet_ | | | | | | | | | | | | | | |

Method: `ADMS`, `eBioServerNew hook`, `eBioServerNew API`.
Each cell: `pass`, `fail (note)`, `n/a`.

## Known requirements before testing

- ADMS: terminal must offer HTTPS in Cloud Server settings.
- eBioServerNew API: published over https; eBioServer login; know the expiry date format the installation
  expects (unpublished).
- eBioServerNew hook: eBioServerNew build that has *Utilities → Web Hook* (manual v1.2, 25 Mar 2025).

## Known limitations regardless of model

- eBioServer cannot confirm a terminal applied a block.
- No eSSL API exposes membership validity for reading.
- eTimeTrackLite is not connectable (API key and attendance format unpublished).
