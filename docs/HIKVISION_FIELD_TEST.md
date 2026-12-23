# First real terminal: Hikvision to the live dashboard

About 20 minutes. One person whose fingerprint is **already** on the terminal, and who agrees.
Nothing is changed on the terminal: no reset, no new users, no settings. Its own attendance carries on.

## Before you go (at home)

1. The release is live: `docs/RELEASE_RUNBOOK_BIOMETRIC.md`, steps 1 to 6.
2. Sign in as owner at **https://app.barbell.co.in** (not www: the connector needs the address that does not redirect). Use a **separate gym made for this test**, so no real member or attendance is touched. Sign-in screen: **Enterprise, Set up a new gym**, e.g. "Biometric Test", with an email address that has no Barbell account yet (a code is sent to it).
3. Members, **Import a list, Type them in**: one row. Name `Fingerprint Test`, any phone number that is yours, and the person's **Employee No.** from the terminal. Next: check them, Check the list, Import. Nobody is sent a message.
4. Unzip `BarbellConnector-1.1.0-win-x64.zip` on the laptop (Windows 10/11, 64-bit).

Have ready: the terminal's IP address, its admin password, the person's Employee No.

## At the school

1. Put the laptop on the terminal's network. It also needs internet. Open `http://<terminal IP>` in the browser: the terminal's sign-in page must appear.
2. Barbell: Front desk, **Biometric access**, Add a device, Hikvision, the model, name it, Create the connection. Leave that page open: the connector code is shown once.
3. Double-click **RUN-CONNECTOR.cmd**. (Windows may warn about an unknown program: More info, Run anyway.) Answer:

   | Question | Answer |
   | --- | --- |
   | Barbell address | Enter, to accept `https://app.barbell.co.in` |
   | Connection ID, Connector code | Copy from the page; right-click pastes |
   | Terminal IP address, username, password | The terminal's own. Type the password carefully: several wrong tries lock the account |
   | Send only these Employee Nos. | **The test person's number.** Nobody else's scans leave the laptop |

   It must say `OK` twice.
4. Barbell: **Done, test it**, then **Use this machine**. The window says `READY` within half a minute.
5. Next, Next (press **Map them now** if it is offered), **Next: try a scan**.

## The scans

| Do | Window says | Dashboard |
| --- | --- | --- |
| Scan once | `ENTRY recorded` | Came in, Counted. Present today 1, inside 1 |
| Scan again within 1 minute | `Repeat scan. Already inside` | Repeat scan. Nothing else changes |
| Wait 3 minutes, scan | `EXIT recorded` | Went out, Counted. Inside 0, Present today still 1 |
| Scan again within 1 minute | `Repeat scan. Already left` | Repeat scan |
| Someone else uses the terminal | nothing | nothing |

Then look at Front desk, **Attendance**: `Fingerprint Test` is Present, once. Take a photo of the window and a screenshot of that page: that is the evidence.

## If something is not OK

| Window says | Do |
| --- | --- |
| did not accept the connector code | Copy it again. Lost it: Add a device, Continue setup, I need a new connector code |
| does not know this Connection ID | Wrong ID, or the release is not live |
| clock is wrong | Windows, Date & time, Set time automatically |
| opens and re-signs secure traffic | The school network inspects traffic. Use a phone hotspot for internet and a cable to the terminal |
| No terminal answered | Same network? Right IP address? |
| not a Hikvision terminal with ISAPI turned on | Ask the school's administrator before changing anything on the terminal |
| refused the username or password | Stop after two tries |
| ENTRY recorded never comes, scan accepted on the terminal | The Employee No. differs from the one typed. Close, NEW-SETTINGS.cmd |

## Afterwards

Ctrl+C in the window. Barbell: Devices, remove the test device: that disconnects it and its code stops working. Delete the connector folder from the laptop: it holds the terminal password. The test gym and its one member stay separate from every real gym.
