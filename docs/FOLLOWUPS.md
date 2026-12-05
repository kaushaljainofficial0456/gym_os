# Follow-ups: automated calls and WhatsApp to members

> **AI Communication 2.0** (November 2026) adds prerecorded calls from the gym's
> own recordings, interactive AI conversations that book call backs at the time
> the member asks for, a conversation history with server-written summaries,
> announcements, and a separate permission for promotional contact. See
> [AI_COMMUNICATION_ARCHITECTURE.md](AI_COMMUNICATION_ARCHITECTURE.md),
> [AI_CALLBACK_ENGINE.md](AI_CALLBACK_ENGINE.md),
> [AI_COMMUNICATION_DEPLOYMENT.md](AI_COMMUNICATION_DEPLOYMENT.md) and
> [AI_COMMUNICATION_TEST_REPORT.md](AI_COMMUNICATION_TEST_REPORT.md). The audit
> it started from is [AI_COMMUNICATION_AUDIT.md](AI_COMMUNICATION_AUDIT.md). This
> page remains the product spec and operator guide.

> **Providers, December 2026: Plivo.** Exotel and ElevenLabs were removed. Plivo now
> places the voice-message calls (with the keypad) and sends WhatsApp. Two things are
> **off for now** and show "coming soon" to owners:
> - **SMS.** Plivo no longer sends domestic India SMS over DLT routes, so there is no SMS
>   provider. SMS packs cannot be bought, campaigns skip SMS steps, and reminders go by
>   WhatsApp and calls.
> - **AI conversations.** Plivo's AI agent has no public API yet. AI-call packs stay
>   "coming soon" until that API exists, or until your own agent server is set up
>   (`FOLLOWUP_AGENT_HTTP_URL`, the Standard tier).
>
> Test mode still simulates every channel, SMS and AI calls included.

Gym owners set up **automations** that follow up with members by **phone call**
(an AI voice reading the owner's message, or a two-way AI conversation) and/or
**WhatsApp**. Each automation is triggered by a condition the owner picks:

| Automation | Fires when | Stops by itself when |
|---|---|---|
| Stops coming (`missed_visits`) | no visit for N days, then every K days, up to M contacts | the member visits again |
| Membership ending (`membership_ending`) | chosen days before the end date (e.g. 4, 2, on the day), then every K days after it, up to M times | the member renews |
| Payment pending (`payment_due`) | a membership is unpaid: every K days, up to M contacts | the payment is recorded |
| New member not in yet (`onboarding`) | N days after joining without a first visit, then every K days, up to M contacts | the member's first visit |

A campaign can run a **sequence** of channels on each contact day (for example
WhatsApp, then a call if there is no reply after 4 hours), stopping at the first
response.

The feature is an **add-on bought separately** from the gym's capacity package,
from the owner's **AI Communication** tab (Plans & usage). Every product has its
own balance; calls come in **quality tiers**, each run by a different provider and
priced from its own real cost:

| Balance | What it buys | Default provider |
|---|---|---|
| `voice:standard` | AI voice calls, natural Indian voices: "great for everyday reminders" | Sarvam speech, Plivo calls |
| `voice:basic` | AI voice calls, low cost: "good for routine, less important calls" | your own model (IndicF5), Plivo calls |
| `agent:advanced` | two-way AI conversations, most human-like | Plivo AI agent: **coming soon** (no public API yet) |
| `agent:standard` | two-way AI conversations, simple check-ins | your own agent server (only when `FOLLOWUP_AGENT_HTTP_URL` is set) |
| `sms` | SMS, by billable segment (GSM-7 160/153, Unicode 70/67) | **coming soon** (no provider) |
| `whatsapp` | approved WhatsApp templates | Plivo |
| caller lines | the gym's own numbers, for N days | Plivo numbers |

Tiers (name, tagline, provider, cost) live in the founder's **versioned price book**,
so they can be added or moved between providers from the admin console. A tier whose
provider is not configured is shown as "coming soon" and cannot be bought.

**Billing rules:**
- A call **holds** capacity when it is placed and **settles** on the provider's result, by connected minute. An unanswered call costs nothing.
- An SMS is charged per actual segment, and a WhatsApp message per message. Either is refunded once if the provider reports a failed delivery.
- Revenue is recognised as usage happens, at the value the gym paid. Unused balance is unearned (deferred) value.
- Every usage and refund row carries the job, the provider reference, the platform's cost estimate and the price-book version.
- **Exactly once.** A job has at most one hold, one release, one usage and one refund row: enforced by a
  unique index (`ux_followup_ledger_job_reason`) under a row lock on the job, so duplicate or concurrent
  provider callbacks can never charge, release or refund twice. Balances cannot go below zero (a CHECK
  under the conditional updates).
- **A verified payment always credits.** An order the owner closed (UPI still finishing) or whose first
  attempt failed is still activated by a verified payment for it, exactly once.
- **An answered call is never billed at zero.** A "completed" callback without a duration keeps its hold;
  the duration is taken from the provider's own record (Plivo's call record, `GET /Call/{call_uuid}/`) by the sweep. If the
  provider never reports one within an hour, the 1-minute minimum pulse is charged, the job says so,
  and a reconciliation item stays open for the rest. An AI call reported completed without a length
  keeps its hold too (its conversation is recorded) until the length is known or Barbell decides.
- **Never more than was authorised.** Every call carries its maximum (`max_secs`: 120 s for a voice
  message, sent to Plivo as `time_limit`; the agent's minute limit for an AI call). A reported length up
  to the maximum plus `FOLLOWUP_DURATION_GRACE_SECS` is billed, capped at the maximum; anything longer is
  impossible and is not charged automatically (`duration_rejected`). The raw and billable lengths are
  kept separately (`duration_secs`, `billable_secs`).
- **A result is checked against its call.** The signed job token, when the provider echoes it, or else
  the provider reference recorded at placement must match; a result for another call is never billed
  (`mismatch`).
- **Released is not settled.** When a result cannot be confirmed within the reconciliation window the
  hold goes back to the gym as a `release`, with no usage row, and the contact's reconciliation item
  stays open; a late result is still charged, once (`settleLate`; on top of a minimum already charged,
  one `adjustment` row for the difference). See "Reconciliation and provider health".
- The admin console's Operations tab reconciles every balance against the sum of its ledger rows and
  raises a critical alert on any difference.

## How a member is protected

These are enforced by the engine. No owner setting can turn them off.

- **Permission first.** A member is contacted only after they agreed: they turn on
  "Calls & WhatsApp from my gym" in the app, or the owner records that the member
  agreed (e.g. on the membership form), with an attestation. Required for robocalls
  under TRAI's TCCCPR and for WhatsApp business messages under Meta's policy.
- **Always a way out.** Every call says it is automated and from which gym, and
  offers "press 9 to stop these calls". WhatsApp templates carry a "Stop messages"
  button and STOP replies are honoured. A stopped member is never contacted again
  until they turn it back on themselves.
- **One recognisable number.** Each gym calls from one registered business line
  (its own Plivo number, or the platform's). The engine never switches numbers to get
  past a member who blocked or ignored the gym. Under TRAI's 2024-25 directions,
  10-digit numbers are banned for business robocalls, and using them gets every
  number disconnected and the business blacklisted across all operators.
- **Hours and caps.** Calls only inside the gym's calling hours, which are limited
  to 09:00-21:00 in the gym's timezone and to the days the owner allows. The owner
  chooses 1-3 automated calls per member per day; a member can be capped lower or
  paused individually. At most one WhatsApp message per member per day.
- **Smart stops.** A visit, renewal or payment ends that automation for the member
  immediately. "I'm on it" (keypad 2 / quick reply) snoozes that automation for a
  few days. "Call me" (keypad 1) puts the member in the owner's *Needs your
  attention* list, so a person calls back.

## Providers are interchangeable

The engine talks to five provider-neutral interfaces
(`backend/src/services/followups/providers/index.js`):

- **speech**: text to phone audio, and voices
- **telephony**: voice-message calls into the keypad flow
- **conversation**: two-way AI agents
- **SMS**
- **WhatsApp**

Swapping a vendor (Sarvam → IndicF5 → your own model, or Plivo → another carrier)
means adding an adapter and changing an environment setting. The engine does not
change. That is how Exotel and ElevenLabs were replaced by Plivo in December 2026.

Voice ids are provider-qualified (`sarvam:priya`, `http:…`), so several speech
engines run at once and each voice reaches its own engine. A voice saved from a
provider this server no longer has (older `elevenlabs:…` or unprefixed ids) is kept
but never used: a call needs a voice of its tier's own speech engine, so until the owner
picks one, those calls fail with "Pick a … voice" and their money is given back. Test mode
is a set of mock adapters that return their outcome at once (`simulated`), applied
exactly like a webhook.

**Your own models** plug in over plain HTTP (`providers/http.js` documents the
contract):
- Set `FOLLOWUP_SPEECH_HTTP_URL` for a speech server: `GET /voices`, and `POST /synthesize` returning WAV.
- Set `FOLLOWUP_AGENT_HTTP_URL` for an agent server: `PUT /agents`, `POST /calls`, and results posted to `/api/followups/hooks/agent/http`, signed with `FOLLOWUP_HTTP_TOKEN`.

Other switches:
- `SARVAM_API_KEY` enables Sarvam speech (Bulbul; `SARVAM_TTS_MODEL`, default `bulbul:v3`).
- `FOLLOWUP_AGENT_PROVIDER` chooses who runs new agents (only `http`, your own server, for now).

## Moving parts

```
cron (every 5 min) / owner opens AI Communication (test mode)
        │
        ▼
  engine.tick ──► plan: who is due today?  (schedule.js, pure)
        │            gates: permission, phone, hours, caps, snoozes, balance
        ▼
     followup_jobs (queued) ──► dispatch: hold or charge a unit, render the message,
                                          make the audio (the tier's speech engine),
                                          place the call (Plivo) or send the
                                          WhatsApp (Plivo); SMS is off for now
        ▲
        └── webhooks: Plivo answer + keypress + hangup, WhatsApp status + replies,
                      your agent server's results (AI conversations)
```

- `backend/src/services/followups/`:
  - `schedule.js` decides which step of an automation is due for one member (pure, unit-tested).
  - `engine.js` plans, gates, dispatches and applies outcomes.
  - `wallet.js` holds balances, the ledger and the price book.
  - `orders.js` handles pack purchases (Razorpay, own order table).
  - `consent.js` decides whether a member may be contacted on a channel right now, and keeps the consent log.
  - `numbers.js` pins each member to one of the gym's caller lines.
  - `studio.js`, `languages.js` and `render.js` hold scripts, agents, the 10 languages and message rendering.
  - `providers/` contains `plivo.js` (calls and WhatsApp), `sarvam.js`, `http.js` (your own models) and `mock.js` (test mode).
- `backend/src/routes/followups.js`:
  - the owner API
  - the public webhooks, audio and cron endpoints
  - the member's own permission switch, and trainers' call backs
- `backend/src/routes/consoleFollowups.js`: the founder's API, mounted at `/api/console/communication`
  behind the console's SUPER_ADMIN gate (price book, per-gym usage and margin, numbers, adjustments,
  platform pause). Every change is audited.
- `frontend/src/pages/trainer/Communication.jsx`: the owner's AI Communication tab. Each section is a
  file under `frontend/src/components/trainer/comms/` (Overview, Campaigns, Messages, Voices & AI agents,
  Members, Call backs, History, Plans & usage, Settings).
- `frontend/src/components/client/GymContactPrefs.jsx`: the member's own switches.
- `admin/src/pages/Communication.jsx` and `CommunicationGym.jsx`: the founder's AI Communication screens
  in the admin console (Gyms, Price book, Setup; and one gym's numbers, sender, adjustments and ledger).

### Modes

| Mode | When | What happens |
|---|---|---|
| `live` | `FOLLOWUP_PROVIDER=plivo`, the Plivo account, a speech provider (Sarvam or your own) and an https public URL are configured | real calls and WhatsApp (SMS and AI calls stay off; see the top of this page) |
| `test` | keys missing, outside production | calls and messages are simulated with realistic outcomes, so the whole flow can be tried |
| `off` | keys missing in production | owners can set things up; nothing is sent |

Voice previews ("Hear it") work whenever a speech provider (`SARVAM_API_KEY` or
`FOLLOWUP_SPEECH_HTTP_URL`) is set, in any mode.

## Going live (operator checklist)

1. **Plivo**
   - Complete the business KYC Plivo asks for (India).
   - Buy the caller number(s). Use a registered business series, as TRAI requires for
     automated calls; never a 10-digit mobile number.
   - Enable WhatsApp: connect the WhatsApp Business account (WABA) in the Plivo console,
     register the sender number, and note the WABA id.
   - In the WhatsApp settings, set the incoming-message webhook to the **signed** URL shown
     in the admin console (AI Communication, Setup). Replies such as STOP arrive there.
   - Calls need no app or flow in the console: every call carries its own answer, keypress
     and hangup URLs, each signed with that contact's job token.
2. **Speech**: create a Sarvam API key (Standard voice), or point `FOLLOWUP_SPEECH_HTTP_URL`
   at your own speech server (Basic voice).
3. **AI conversations** (optional; off until set): run your own agent server
   (`providers/http.js` documents the contract) and set `FOLLOWUP_AGENT_HTTP_URL` and
   `FOLLOWUP_HTTP_TOKEN`. Without it, AI-call packs show "coming soon".
4. **Vercel environment** (Production):

   | Variable | Value |
   |---|---|
   | `FOLLOWUP_PROVIDER` | `plivo` |
   | `PLIVO_AUTH_ID`, `PLIVO_AUTH_TOKEN` | your Plivo credentials |
   | `PLIVO_API_BASE` | `https://api.plivo.com` (the default) |
   | `PLIVO_CALLER_ID` | the platform's default caller number |
   | `PLIVO_WHATSAPP_FROM` | the default WhatsApp sender |
   | `PLIVO_WABA_ID` | your WABA id (needed to submit templates) |
   | `SARVAM_API_KEY` | your Sarvam key (Standard voice) |
   | `FOLLOWUP_SPEECH_HTTP_URL` | your own speech server (Basic voice), optional |
   | `FOLLOWUP_AGENT_HTTP_URL`, `FOLLOWUP_HTTP_TOKEN` | your own agent server, optional |
   | `PUBLIC_BASE_URL` | `https://<host>` |
   | `CRON_SECRET` | already used by the access tick |

5. **Admin console** (AI Communication, Setup tab): check the mode is `live`, and copy the
   webhook URLs from there (the WhatsApp one is signed). Then, on the Gyms tab, open each gym
   that rented a line and assign its Plivo number under *Caller numbers*, and its WhatsApp sender.
6. **Scheduler**: call `GET https://<host>/api/followups/cron/tick` with header
   `Authorization: Bearer <CRON_SECRET>` every 5 minutes (cron-job.org, or Vercel
   Cron on a plan that allows it).
7. **Price book**: in the admin console (AI Communication, Price book tab), enter the real
   per-unit costs from your Plivo, Sarvam and Meta invoices. Every pack shows its
   cost, pre-tax price and markup as you type, and one below cost plus margin is flagged.
   Saving creates a new version; orders keep the version they were sold at. The defaults are
   estimates from public price lists (2026) and must be checked.
8. **Production database**: `npm run db:init` with the production `DATABASE_URL`
   (new tables). The deploy's `db:check` refuses to go live until this is done.

### Things to verify on the live account

The Plivo adapter (`providers/plivo.js`) follows Plivo's public docs (December 2026). It
has not been run against a live account. These details could not be confirmed from the
docs and are read defensively until checked:

- **Callback fields.** Plivo posts the answer, keypress and hangup callbacks form-encoded.
  We read `CallUUID`, `RequestUUID`, `CallStatus`, `BillDuration` (else `Duration`) and
  `Digits`. Check one real hangup callback carries `BillDuration`.
- **The call id swap.** Placing a call returns a `request_uuid`; Plivo's call records are read
  by `CallUUID` only. The first callback carrying both swaps the contact's reference to the
  `CallUUID` (`engine.adoptCallRef`). Check the answer callback carries both.
- **`time_limit`.** Check it counts from the answer (not from dialling), so a 120-second
  message is never cut short and never runs longer.
- **`GetDigits` retries.** `retries="1"` should replay the message once when no key is pressed.
  Check the member hears the message and then the menu, and no more.
- **Searching for a lost placement** (`findCall`): `GET /Call/` with `to_number` and an
  `end_time` window. Check the `to_number` format (digits, no `+`) and the time zone of record
  times (we read a zone-less time both as UTC and as India time). Until checked, an unknown
  outcome that cannot be matched waits for its own callback or for Barbell.
- **Call records** (`GET /Call/{call_uuid}/`): we treat an answer time or a positive
  `bill_duration` as answered, and read `hangup_cause_code` (3010/3100 busy, 3000/6010 no
  answer) otherwise.
- **WhatsApp.** The `src` format (digits without `+`), the template language codes, the
  template list response shape (we read `objects`, `templates` or `data`), and which field
  carries a quick-reply button's text in the incoming webhook (we try `Text`, `Body`,
  `ButtonText`, `ButtonPayload`).
- **Refused keys.** That Plivo answers a wrong or revoked key with 401/403 (that pauses Plivo
  for every gym until Barbell resumes it or the key changes); anything else is an outage.
- **Callback signatures.** Plivo also signs callbacks (`X-Plivo-Signature-V3`). We rely on our
  own signed job token in every callback URL instead; checking Plivo's signature as well is
  a follow-up.
- **Commercials.** The number rental price, per-minute and per-message prices, and India KYC
  for numbers. The price book defaults are estimates and must be checked.

## Queue operation

Every 5 minutes the scheduler calls `runAll`: gyms that are switched on are visited
**longest-waiting first** (`last_tick_at`), each within its share of the tick
(`FOLLOWUP_TICK_GYM_MS`, default 15 s) and the whole tick within `FOLLOWUP_TICK_BUDGET_MS`
(default 50 s -- keep it below the hosting function's time limit). For one gym, `tickOrg`:

1. **sweep** -- calls silent for 30 minutes and answered calls still waiting for a duration are
   reconciled from the provider's record (oldest 100 per tick) on each item's backoff; contacts
   whose hold already went back are looked up again for a late result; anything queued for over
   6 hours is skipped (never sent late) and any money it held is given back;
2. **plan** -- who is due today, through every consent and cap gate -> `followup_jobs` rows
   (`dedupe_key` is unique, so overlapping ticks cannot double-queue);
3. **dispatch** -- up to `FOLLOWUP_DISPATCH_PER_TICK` (default 25) queued jobs are **claimed**
   (`UPDATE ... WHERE status = 'queued'`, so each job is placed by exactly one worker) and placed.

Immediately before a job is placed it is revalidated: platform and channel switches, the gym's
switch and calling hours (09:00-21:00 at most, its days), the job's day, the member's consent,
stop, human-only, pause, own window and pending call-back, **and that the step is still due** --
a visit, renewal or payment since planning skips it. Capacity is then held or charged atomically.

Crash recovery: a job claimed but never placed (process died, or the request timed out) has an
**unknown outcome**: it is searched for at the provider and only queued again -- with its hold --
on evidence it was never placed (see below). Queued jobs are simply placed by the next tick on
the same day. Retries are the campaign's own attempts per day, spaced by its gap; there is no
blind retry loop, and no retry at all while an earlier attempt's outcome is unknown.

Lost AI-call results: when an AI call's result webhook has not arrived 30 minutes after
dialing, the sweep reads the result back from the provider (`fetchResult` on the
conversation adapter: `GET {url}/calls/{id}` on your own agent server) and applies it exactly as the webhook would: minutes billed,
transcript and summary kept. While the provider says the call is still running, cannot be
reached, or does not show it yet, it is asked again on the item's backoff. After the
reconciliation window the hold is released (not settled), the conversation is closed as
"the provider never reported", and a late result reopens that same record and is charged once.

Provider failures (engine `classifyFailure`), by what they say about the contact and its money:

| Failure | Meaning | The contact | Provider health |
|---|---|---|---|
| 401 / 403 | our credentials were refused | back in the queue, hold kept | every service of that provider paused for every gym |
| 429, connection refused / DNS, or any failure while preparing | the provider is down; nothing was sent | back in the queue, hold kept | that service paused for every gym, with a cooldown |
| timeout, network error mid-request, 5xx, 2xx without a call id | it may have been placed | **unknown outcome**: kept dialing, hold kept, never retried blindly | a timeout, network error or 5xx also pauses the service |
| other 4xx, our own validation | this contact only (a bad number, a rejected template) | failed, money given back | unaffected |

## Reconciliation and provider health

`followup_reconciliations` has one row per contact whose charge is not certain
(`backend/src/services/followups/reconcile.js`): `unknown_outcome`, `result_missing`, `lookup_failed`,
`duration_missing`, `duration_rejected`, `mismatch`. Each records its provider reference, the look-ups
so far, what it may owe (its authorised maximum at the value it was held at) and the provider cost,
and an event trail.

- **Look-ups** run on a bounded backoff (5, 10, 20, 40, 80, then every 120 minutes). A failed look-up
  is never treated as "did not happen".
- **"Not found" is not proof.** A placement with no reference is searched for (`findCall`): one match is
  adopted and reconciled; several are left to a person; nothing found counts only after
  `FOLLOWUP_LOOKUP_CONSISTENCY_MIN`, from a complete search, twice in a row -- and only then is the
  contact queued again, with its hold. A call that has a reference is never called "never happened".
- **The hold is kept** for `FOLLOWUP_RECON_WINDOW_HOURS`, then released (not settled); the item stays open
  and look-ups continue until `FOLLOWUP_RECON_MAX_HOURS`, after which it waits for Barbell.
- **A call back** whose call has an open unknown-outcome item is handed to the gym's staff when the job
  closes, never placed again automatically.
- **The founder** sees every open item in AI Communication > Reconciliation (and one item already raises
  the `reconciliation_open` alert). Charge: the total the contact used, capped at its authorised maximum,
  with what was already charged counted; Write off: nothing more is charged. Both are audited in
  `admin_audit_logs`, and the sweep never reopens a decided item.

`followup_provider_health` is platform-level (no gym owns it; no RLS policy): one row per provider service
(`plivo:call`, `plivo:whatsapp`, `sarvam:speech`, `http:agent`, `http:speech`). An outage opens the service for 1, 2, 4 ... up to 30 minutes, then exactly one
contact, from whichever gym gets there first, is the trial request: success reopens it for everyone. Refused
credentials open every service of the provider until the founder resumes it (Reconciliation, "Resume") or
the configured key changes (only a short hash of it is stored). Nothing a gym sets overrides it.

| Setting | Default | Meaning |
|---|---|---|
| `FOLLOWUP_RECON_WINDOW_HOURS` | 6 | hold kept while a result is unknown (1-72) |
| `FOLLOWUP_RECON_MAX_HOURS` | 72 | automatic look-ups stop; the item waits for Barbell (6-720) |
| `FOLLOWUP_LOOKUP_CONSISTENCY_MIN` | 30 | "not found" means nothing before this (5-720) |
| `FOLLOWUP_DURATION_GRACE_SECS` | 30 | a reported length may exceed the authorised maximum by this much (0-600) |

Measured on PostgreSQL 17 (docs/AI_COMMUNICATION_PRODUCTION_READINESS.md): planning a gym of
8,000 members across 3 campaigns takes ~1.5-1.8 s, a dispatch pass ~0.15 s with a simulated
provider. At 25 per tick a gym places up to ~300 contacts an hour.

## Provider callback contracts

| Callback | Authenticated by | Fields read | Duplicates / order |
|---|---|---|---|
| Plivo answer URL | signed job token in the URL (`?j=`) | `CallUUID`, `RequestUUID`; marks the call answered and replies with Plivo XML: the signed audio inside `GetDigits`, then hang up | a forged or mismatched request hears nothing and is hung up |
| Plivo keypress (`GetDigits` action) | signed job token | `Digits` (first digit pressed) | first key wins |
| Plivo hangup URL | signed job token | `CallUUID`/`RequestUUID`, `CallStatus` (`completed`, `busy`, `no-answer`, `timeout`, `failed`, `cancel`), `BillDuration` / `Duration` | a settled job ignores later statuses; "completed" without a duration waits for the call record |
| Plivo call record (fallback, we call it) | Basic auth | `bill_duration`, `answer_time`, `hangup_cause_code`; live calls via `?status=live` | -- |
| Plivo WhatsApp delivery report | signed job token | `MessageUUID`, `Status` (failures checked before "delivered": `undelivered` is a failure) | refunded once |
| Plivo WhatsApp incoming | signed key `?k=` (copy from the admin console) | `From`, `To`, `Text` / button text; statuses by `MessageUUID` | STOP is idempotent; replies scoped to the business number when `To` is present |
| Your own agent server | `X-Followup-Signature`: hex HMAC-SHA256 of the raw body with `FOLLOWUP_HTTP_TOKEN` | `followup_job`, `call_id`, `status`, `duration_secs`, `outcome`, `summary` | unknown statuses are recorded as failed |

Webhooks are rate-limited per sender IP. Signed tokens in callback URLs are masked in the access
log (`backend/src/utils/redactUrl.js`).

## Security model

- Owner routes require `GYM_OWNER` (or `SUPER_ADMIN`), scope every query by the session's gym, and
  check every id taken from the URL or body belongs to that gym; members and trainers have their
  own narrow routes. The admin console API sits behind the console's SUPER_ADMIN gate and rate limit.
- Every follow-up table with `org_id` has a forced row-level-security policy (`database/rls.sql`);
  transactions run with `app.org_id` set. Platform-level tables (price book, platform switch, provider
  health) have none.
- Secrets live only in the environment. The browser gets booleans about what is configured, never keys.
- Owner changes (settings, compliance checklist, campaigns, number labels) are audited in
  `followup_audit`; founder changes in `admin_audit_logs`; consent in `followup_consent_log`.

## Testing

```bash
npm test --prefix backend                                         # everything, SQLite
TEST_DATABASE_URL=postgres://... node --test --test-concurrency=1 \
  backend/test/followups.test.js backend/test/followupsHardening.test.js \
  backend/test/followupsReconciliation.test.js backend/test/followupsPg.test.js
```

With `TEST_DATABASE_URL` the follow-up suites run unchanged on PostgreSQL, each test in its own
schema, plus concurrency (warm pool) and RLS tests that only a real server can run. Use a throwaway
UTF-8 database. CI runs this against its postgres:16 service. Provider tests use documented payload
shapes and stubbed HTTP: they prove the adapters, not a live account.

### Platform switch

The founder can pause all automated contact, or one channel, from the admin console
(AI Communication, Setup). While it is on nothing is placed, and every owner's Overview says
that Barbell has paused sending. Balances, campaigns and settings are untouched. A paused
channel drops what is queued on it; under a full pause queued contacts wait, and any not
placed within the gym's calling hours on the day they were due are dropped, never sent late.
