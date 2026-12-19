# eSSL troubleshooting

| Symptom | Where it shows | Likely cause | Fix |
|---|---|---|---|
| Terminal never connects | Test connection: "No terminal has connected yet" | HTTPS off, port not 443, terminal has no internet/DNS, serial not registered exactly | Fix the Cloud Server settings; register the serial exactly as printed |
| Terminal has no HTTPS option | — | HTTP-only firmware; production redirects http → https and firmware does not follow | Firmware update from the eSSL dealer, or use eBioServerNew's web hook |
| "Unknown device" in the terminal's log | — | Serial not registered, or registered at two gyms | Register it once, at the right gym |
| Punches show as unrecognised PINs | eSSL → Overview | Code not mapped | eSSL → Member mapping; earlier punches are counted once mapped |
| "Terminals sending punches that are not registered" | eSSL → Overview | eBioServer sends a serial not under Devices | **Register** — the kept punches replay |
| "registered to a different connection" | Events (refused) | Same terminal connected twice (ADMS and eBioServer) | Keep it on one connection |
| Web hook answers `Error` | eBioServer setup → recent problems | Plaintext while encryption is required; key mismatch; body not JSON | Re-enter the key in eBioServer; or set Encryption to Optional |
| Web hook answers 404 | — | Wrong address/token, connection disconnected, or gym outside the pilot | Copy a new address (**New address**); check rollout env vars |
| "ahead of the server clock" | Audit / Events | Terminal date/time wrong | Set the terminal clock |
| Test connection: "Invalid User Name or Password" | Connections | eBioServer login changed | eBioServer setup → enter the password again |
| "must use https" / "private or internal network" | Saving setup | eBioServer not published publicly over https | Publish it over https, or use the web hook only |
| "No eBioServer password is saved" | Test / import | Address changed (password deliberately deleted) | Enter the password again |
| Member import stays "Queued", message "Will retry at …" | Sync | eBioServer unreachable / 5xx | Automatic retries at 2, 4, 8 min; then **Retry** in Sync |
| Commands stay "Sent — not confirmed" | eSSL → Device commands | Expected: eBioServer has no confirmation API | Check at the terminal; this never turns green on its own |
| Command "Failed" | eSSL → Device commands | eBioServer refused (unknown employee on that terminal) or 5 failed attempts | Fix at eBioServer, then **Retry** |
| Expiry decision waiting | eSSL → Expiry dates | eSSL shows an earlier date, a paused membership, or no Barbell membership | Apply or keep Barbell's date (owner) |
| Roster rows refused | Upload result | Date not in the chosen format, missing/duplicate code | Fix the rows or choose the right format |
| Phone match "Conflict" | Member mapping | Two members share the number | Map by hand |
| Polled punches not attributed to a terminal | Events | eBioServer logs name the device, not its serial; name differs from Barbell's | Name the Barbell device exactly as in eBioServer |
