# Barbell LAN connector — Hikvision (ISAPI)

Runs on a computer **inside** the gym's (or test site's) network, next to the terminal. It reads punches from
the terminal over ISAPI and sends them to Barbell over https, signed. Nothing is opened to the internet and the
terminal password never leaves this computer.

Status: **built and tested in simulation only. Not yet run against a real terminal.**

## Safety

- **Read-only towards the terminal.** It can only make three requests:
  `GET /ISAPI/System/deviceInfo`, `GET /ISAPI/AccessControl/AcsEvent/capabilities?format=json`, and
  `POST /ISAPI/AccessControl/AcsEvent?format=json` (an event *search*). Anything else is refused in code before
  it is sent. It cannot reconfigure, reboot, add or delete users, or clear logs.
- **Stops at the first wrong password**, so it cannot lock the terminal's account.
- **No guessing.** Which ISAPI event codes mean "face / fingerprint / card verified" is not public. Until you pass
  the codes your own test punch produced (`--pass-minors`), events are sent as `unknown`, which Barbell stores but
  never counts as attendance.
- Sends no names, card numbers or pictures. The terminal's MAC address is not read.
- The password is read from `HIK_DEVICE_PASSWORD` or typed at a hidden prompt; it is never written to disk or
  printed.

## Requirements

- Node.js 18 or newer on a computer that can reach the terminal (same LAN / VLAN).
- The terminal's ISAPI address. ISAPI is HTTP (port 80) or HTTPS (443). **Port 8000 is the iVMS / SDK port, not
  ISAPI.** For HTTPS with the terminal's own certificate, pass `--device-ca <cert.pem>` — verification is never
  switched off.
- A terminal user allowed to read events (an admin account works; ideally a dedicated read-only one if the
  firmware offers it).

## Commands

```
node hikvision-connector.mjs probe  --device http://<terminal-ip> --user <user> [--save-capabilities caps.json]
node hikvision-connector.mjs events --device http://<terminal-ip> --user <user> [--since <ISO>] [--until <ISO>]
node hikvision-connector.mjs run    --device http://<terminal-ip> --user <user> \
     --barbell https://<barbell-host> --connection <connection-id> \
     [--pass-minors 75,38] [--deny-minors 76] [--auth-map 75:face,38:fingerprint] \
     [--interval 30] [--state ./hikvision-connector-state.json] [--once]
```

Common options: `--tz-offset +05:30` (default: this computer's), `--max-results N` (page size; `probe` shows the
terminal's limit), `--major` / `--minor` (event filters; default 0 = all).

`run` needs the connection's secret in `BARBELL_CONNECTOR_SECRET` (or `--secret-file`). It is shown once when the
owner connects "Hikvision terminal (LAN connector)" in Barbell, and can be reissued there.

## How it behaves

- Each cycle: read device info, search events since the last one sent (5-minute overlap), send new ones in
  batches of 200 with an HMAC-SHA256 signature over `<timestamp>.<body>`, then save the position. A batch that
  Barbell did not accept is retried next cycle with backoff (up to 15 minutes); Barbell drops repeats by event
  id, so nothing is counted twice and nothing is lost if the computer restarts.
- An empty batch is a heartbeat: Barbell's Test connection shows the terminal's model and firmware.
- A wrong terminal password or a refused Barbell signature stops the program (exit code 2) instead of retrying.
