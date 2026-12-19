# eSSL compatibility report

Preserved and extended; the eSSL data model was not changed beyond the additive columns and tables in
`DATABASE_MIGRATION_PLAN.md`.

| eSSL path | State | Verified how |
|---|---|---|
| Terminal push (ADMS / iclock) — live in production | Unchanged behaviour, plus: firmware (`pushver`) recorded; event dedup now works on Postgres (pre-existing 42P18 bug fixed); daily attendance from punches is **opt-in** (`ACCESS_DOOR_ATTENDANCE_ENABLED`) so live gyms see no change on deploy; owner can now save the terminal's IP pin and punch mode (was silently dropped) | `admsTerminal`, `esslAudit`, full regression |
| eBioServerNew web hook | Token + optional AES key; plaintext refused by default; dedup shared with polling | `esslIntegration` |
| eBioServerNew SOAP (member import, polling by log id, block/unblock, expiry push) | Built; https only when deployed; password dropped if the address changes; messages scrubbed | `esslIntegration`, `esslAudit` |
| Member directory, matching, roster CSV, expiry ownership | Built; owner-only when it writes membership dates | `esslIntegration`, `esslAudit` |
| Device command queue | Built; never reports SENT as applied; cancelled when a mapping is removed | `esslIntegration`, `esslAudit` |
| eTimeTrackLite | Not connectable (API key / format) | — |
| Rollout gate | `ESSL_EBIOSERVER_ENABLED` / `ESSL_PILOT_ORG_IDS`, off when deployed | `esslAudit` C1 |
| Real hardware | **None tested** | — |

Detailed eSSL documents: `ESSL_OVERVIEW.md`, `ESSL_ARCHITECTURE.md`, `ESSL_API_CAPABILITIES.md`, `ESSL_SECURITY.md`,
`ESSL_SETUP_GUIDE.md`, `ESSL_TROUBLESHOOTING.md`, `ESSL_HARDWARE_COMPATIBILITY.md`, `ESSL_TESTING.md`,
`ESSL_PRODUCTION_READINESS_AUDIT.md`.
