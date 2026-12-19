# Security and tenant-isolation report — universal device platform

| Requirement | How it is met | Evidence |
|---|---|---|
| Every device belongs to exactly one gym | `access_devices` is per gym (`UNIQUE(org_id, device_identifier)`); a serial registered at two gyms is refused on ADMS; a batch whose serial belongs to another connection is refused | `deviceConnector`, `admsTerminal` tests |
| A device cannot submit events for another gym | The gym is taken from the authenticated connection; `org_id` / `gym_id` in a payload is ignored | test "the gym comes from the connection, never the payload" |
| Authenticate incoming traffic | Connector: HMAC-SHA256 over timestamp + exact bytes, constant-time compare. eBioServer: 256-bit URL token + optional encryption. Generic webhook: HMAC. ADMS: registered serial + optional IP pin (protocol has no signature; stored `unverified`) | intake tests |
| Validate device serials | Must be registered to that connection; unknown → kept as refused and replayable | tests |
| Replay and duplicates | 5-minute timestamp window; dedup unique index per gym + connection + event id; concurrent copies collapse | stale-timestamp, duplicate, 6-way concurrency tests |
| Encrypt stored credentials | AES-256-GCM; writes refused when deployed without `ACCESS_SECRET_KEY` (the old guard never fired); legacy secrets still decrypt; no endpoint returns a secret; secrets shown once at creation / rotation | `esslAudit` H5; "secret never repeated" tests |
| Device passwords never in Barbell | The Hikvision password is typed into the connector at the site and never sent to Barbell or written to disk | connector design + README |
| Network restrictions | No inbound port for private devices (connector is outbound-only); optional public-IP pin per connection; SSRF guard and https-only for owner-supplied URLs | `safeUrl`, intake tests |
| No secrets in logs | Request log and stored error records mask the eBioServer token path; eBioServer messages scrubbed of the login; connector prints no password or secret | `esslAudit` H1, L1 |
| Tenant isolation in every query | Every owner route filters by the signed-in gym; another gym's id is a 404; Postgres RLS `tenant_isolation` forced on all access tables incl. the three new ones; verified under a non-bypass role | tenant tests; Postgres RLS rehearsal |
| Secure jobs and polling | Claims with conditional updates (no double processing); bounded chunks; per-gym steps isolated; rollout gate checked at run time | existing + new job tests |
| Validate device configuration | Strict schemas per provider; unknown keys refused | config validation tests |
| Prevent unauthorised remote commands | Only eBioServer carries commands, and only with the owner's opt-in; overrides on such connections are owner-only; commands never go out for a removed mapping; the Hikvision connector is read-only towards the device | `esslAudit` H4, M1; connector read-only test |
| Device safety | Connector refuses any request other than device info, capabilities and event search; stops at the first auth failure | connector tests |

## Interaction with RLS

The new tables follow the existing `tenant_isolation` policy (`org_id = app.org_id`, fail-open only when no gym
context is set, as for every other access table). The separate `security/rls-tenant-isolation-hardening` branch
(fail-closed RLS, per-statement tenant context) is not merged here; when it lands, these three tables should be
added to whatever list it uses.

## Open items

- ADMS terminals cannot be cryptographically authenticated (protocol limitation); IP pinning is recommended.
- eBioServer web hook encryption is AES-CBC with a zero IV and no MAC (vendor scheme) — treated as obfuscation;
  the URL token is the authenticator, and it appears in hosting-platform access logs (only our own logs are masked).
- DNS rebinding is not blocked by the SSRF guard (pre-existing, documented).
