# Remaining vendor and external dependencies

| # | Dependency | Blocks | Who | Status |
|---|---|---|---|---|
| 1 | Permission from the school administrator + an authorized test user | Hikvision hardware test | School / you | Not obtained |
| 2 | A computer on the school network with Node 18+ | Running the LAN connector | School / you | Not arranged (this PC is on a different network) |
| 3 | Terminal ISAPI enabled and reachable on 80/443 (iVMS shows the device Offline today) | Hikvision test step A | School IT | Unknown |
| 4 | Event codes for verified face / fingerprint / card on DS-K1T320EFWX firmware | Counting Hikvision punches as attendance | Confirm on device (or Hikvision SDK docs) | Unknown |
| 5 | Hikvision TPP partner account (ISAPI schemas, UserInfo, HTTP-host push) | Member sync, push mode, validity for Hikvision | You → Hikvision | Not started |
| 6 | Hikvision ISUP 5.0 SDK + licence | ISUP connection | You → Hikvision | Not started |
| 7 | HikCentral Professional (if a site uses it) | HikCentral OpenAPI adapter | Site | Not applicable yet |
| 8 | eSSL: licensing terms for eBioServerNew API use | eBioServer production use | You → eSSL | Not started |
| 9 | eSSL: eBioServerNew expiry date format | Expiry push | eSSL dealer / test | Unknown |
| 10 | eSSL: eTimeTrackLite API key and attendance format | eTimeTrackLite adapter | You → eSSL | Not started |
| 11 | Physical eSSL terminal / eBioServer install for testing | eSSL hardware verification | A pilot gym | Not arranged |
| 12 | "Eskilight": exact brand, model, label photo, documentation | Anything for that vendor | You | Manufacturer not identified |
| 13 | Production `db:init` (additive migration) | Deploying any of this | You (approval) | Not run |
| 14 | `ACCESS_SECRET_KEY` confirmed set in production | Storing any access credential when deployed | You | Unverified |
| 15 | A scheduler calling `/api/access/cron/tick` (`CRON_SECRET`) | Polling, retries and command queue between owner visits | You | Unverified |
