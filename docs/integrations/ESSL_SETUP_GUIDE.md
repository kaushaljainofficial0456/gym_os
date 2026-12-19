# eSSL setup guide (for the gym owner and the person helping them)

Pick the method the gym actually has. Both can run at once for different terminals, never for the same one
(Barbell refuses a terminal registered to two connections).

## A. Terminal pushes directly (ADMS / "Cloud Server") — live today

Needs: a terminal whose **Comm → Cloud Server Setting** (some models: **ADMS**) has an **HTTPS** option.
Barbell production serves only https; HTTP-only firmware cannot connect (ask the eSSL dealer for firmware).

1. Barbell → **Access control** (`/app/trainer/access`) → **Connections → Connect an access system →
   eSSL / ZKTeco terminal**. Choose how members punch (one terminal in-and-out, or In/Out keys). Optional:
   the gym's public IP.
2. On the terminal: **Menu → System Info → Device Info** → note the serial number.
3. Barbell → **Devices → Add**: Device ID = the serial exactly; choose this connection, the branch and the
   direction.
4. On the terminal: Cloud Server → server address = the host shown on the setup screen, port **443**,
   **HTTPS on**, domain-name mode on if offered, enable.
5. Barbell → **Members** (or **eSSL → Member mapping**): map each member to their terminal PIN.
   Optional: **Upload member list** to bring names, phones and expiry dates in (section C).
6. **Test connection** turns green once the terminal has called in. Punch once and check **Events**.

## B. Through eSSL eBioServerNew — pilot

Only for gyms inside the rollout (`ESSL_EBIOSERVER_ENABLED`, `ESSL_PILOT_ORG_IDS`).

### B1. Web hook (attendance) — works with eBioServer on the gym's LAN

1. Barbell → Connections → Connect → **eSSL eBioServerNew (pilot)**. Leave the web service fields blank.
   Choose who owns expiry dates (default Barbell).
2. Copy the **web hook address** and **32-character key** — shown once.
3. eBioServerNew → **Utilities → Web Hook**: paste the address, set the password to the key, enable
   encryption, choose how many logs per push, save.
4. Register every terminal serial under **Devices** against this connection. Punches from unregistered
   serials are kept as refused and replayed the moment you register them (**eSSL → Overview → Register**).
5. **eSSL → Member mapping**: map codes that did not match automatically.

### B2. Web service (member import, polling, blocking) — only if published over https

eBioServer must be reachable from the internet over **https** (for example IIS with a certificate; eSSL's
Web Hosting manual covers hosting). Barbell refuses private addresses and plain http in production, and
does not follow redirects.

1. **eBioServer setup**: web service address (`https://…/webservice.asmx`), user name, password,
   optional location code. **Test connection** lists the device records eBioServer reports.
2. **Import members** reads every employee code and name. Review **eSSL → Member mapping**.
3. Optional **Also poll eBioServer for punches** catches anything the web hook missed (no double counting).
4. Optional **Block lapsed members at the terminals** — sends block after the grace days in Settings,
   unblock on renewal. eSSL cannot confirm the terminal applied it: commands show **Sent — not confirmed**.
   Check at the device during the first week.
5. Optional **Send Barbell expiry dates to eBioServer** — needs a location code and the expiry date format.
   eSSL does not publish the format: confirm it with the dealer, then test with one member.

Changing the web service address deletes the saved password; enter it again.

## C. Member list (CSV) — the way expiry dates come in from eSSL software

Export members from the gym's software. Columns are recognised by common names:

| Field | Accepted headers (any case) |
|---|---|
| Employee code (required) | Employee Code, Code, PIN, User ID, Emp Code, Member Code, Enroll No |
| Name | Name, Employee Name, Member Name, Full Name |
| Phone | Mobile, Phone, Mobile No, Contact |
| Start | Start Date, Valid From, From Date, Membership Start |
| Expiry | Expiry Date, Expiry, End Date, Valid To, Valid Till, Membership End |

Choose the date format the file uses. A row whose date does not fit is refused with its line number.
Results: who matched (by phone, within this gym only), which expiry dates were applied, proposed or merely
recorded — see **eSSL → Expiry dates**.

## Environment (operators)

| Variable | Purpose |
|---|---|
| `ACCESS_SECRET_KEY` (≥32 chars) | Required in production to store any access credential |
| `ESSL_EBIOSERVER_ENABLED` | `true` to allow eBioServerNew connections. Unset = off in production |
| `ESSL_PILOT_ORG_IDS` | Optional comma-separated gym ids allowed while piloting |
| `CRON_SECRET` | Lets a scheduler call `/api/access/cron/tick` (polling, retries, command queue) |
