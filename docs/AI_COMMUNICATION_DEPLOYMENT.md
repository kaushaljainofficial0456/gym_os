# AI Communication 2.0: deployment and configuration

What has to happen, in order, to run prerecorded calls, interactive AI
conversations and scheduled call backs for real. Nothing on this page has been
done against a live provider account: every live step below is still to be
carried out and verified by someone with the accounts.

Related: [FOLLOWUPS.md](FOLLOWUPS.md) (the operator checklist for providers),
[AI_COMMUNICATION_ARCHITECTURE.md](AI_COMMUNICATION_ARCHITECTURE.md),
[AI_CALLBACK_ENGINE.md](AI_CALLBACK_ENGINE.md),
[AI_COMMUNICATION_TEST_REPORT.md](AI_COMMUNICATION_TEST_REPORT.md).

> **December 2026: providers changed to Plivo.** Exotel and ElevenLabs were removed.
> Plivo places the prerecorded (voice-message) calls and sends WhatsApp. **SMS** and
> **interactive AI conversations** are off for now and show "coming soon": Plivo no
> longer sends domestic India DLT SMS, and Plivo's AI agent has no public API yet.
> AI conversations can still run on your own agent server (section 4).

## 1. How the server decides what it may do

The mode is derived from configuration, never set by hand (`config.setupStatus`):

| Mode | When | Effect |
|---|---|---|
| `off` | Production without providers | Nothing is sent, nothing can be bought. This is the state after merging without provider accounts. |
| `test` | Not production, providers not configured | Calls and messages are simulated (`providers/mock.js`, `simulator.js`); checkout is a test checkout. Nothing reaches a phone. |
| `live` | `FOLLOWUP_PROVIDER=plivo`, Plivo credentials, a speech provider, an https `PUBLIC_BASE_URL` | Real calls and WhatsApp. SMS stays off; AI conversations only with your own agent server. |

Demo mode cannot place a real call: the simulator is only reachable through the
`test` conversation provider, which `providers/index.js` selects only in test
mode. The demo script used to fill the local demo (`scratchpad/demo/run-day.mjs`)
refuses to run unless the mode is `test`.

## 2. Database

Production has no `followup_*` table yet. The whole of AI Communication,
including 2.0, is one additive, idempotent migration, generated from
`database/schema.sql` and `database/rls.sql` of this branch:

- File: `ai-communication-migration.sql` (kept outside the repository, next to
  it, in the `barbell` folder). 24 tables, 28 indexes, row-level security on 22
  tables, grants for the `skos_app` runtime role.
- Rehearsed on 13 November 2026 on PostgreSQL 17: a fresh database built from
  `origin/main`'s schema, the migration run twice. Both runs returned the
  expected verification row.

Steps (database owner role):

1. In Neon, create a **backup branch** of production.
2. Run `ai-communication-migration.sql` in the SQL editor on production.
3. Check the verification row it prints: `tables 24 | rls_forced 22 | policies 22 | ledger_unique 1 | balance_checks 2 | runtime_role_can_use 24`.
4. Only then merge and deploy: the Vercel build runs `npm run db:check`, which
   fails if the schema is not in the database.

An environment that already ran the first version of AI Communication (a
development database, a staging copy) is brought up to 2.0 by `npm run db:init`:
`backend/scripts/lib/followupsUpgrade.js` adds the new columns before
`schema.sql` runs, then widens the two changed CHECK constraints
(`followup_rules.kind`, `followup_callbacks.status`). On SQLite that rebuilds the
two tables, keeping every row. This was run on the local demo database (2
campaigns, 1 call back, 13 calls before; all kept).

Rollback: the migration only adds tables and indexes. To undo it, restore the
Neon backup branch, or drop the `followup_*` tables (no other table references
them).

## 3. Environment variables

The ones AI Communication uses (see `.env.example`). The `EXOTEL_*` and
`ELEVENLABS_*` variables are no longer read and can be removed from Vercel.

| Variable | For |
|---|---|
| `FOLLOWUP_PROVIDER=plivo`, `PLIVO_AUTH_ID`, `PLIVO_AUTH_TOKEN`, `PLIVO_API_BASE`, `PLIVO_CALLER_ID` | Prerecorded calls |
| `PLIVO_WHATSAPP_FROM`, `PLIVO_WABA_ID` | WhatsApp |
| `SARVAM_API_KEY`, `SARVAM_TTS_MODEL` | Indian-language TTS (Standard voice) |
| `FOLLOWUP_AGENT_PROVIDER`, `FOLLOWUP_AGENT_HTTP_URL`, `FOLLOWUP_SPEECH_HTTP_URL`, `FOLLOWUP_HTTP_TOKEN` | Your own agent server (AI conversations) or speech server (Basic voice) |
| `PUBLIC_BASE_URL` | The https base every provider calls back (hooks, audio, agent tools) |
| `CRON_SECRET` | The scheduler tick |
| `FOLLOWUP_TICK_BUDGET_MS`, `FOLLOWUP_TICK_GYM_MS`, `FOLLOWUP_DISPATCH_PER_TICK` | Tick sizing |

The agent tools' key is derived from `JWT_SECRET`; it is never stored or printed.
Rotating `JWT_SECRET` changes it, and every agent is re-sent to the provider with
the new key on its next call (the key's fingerprint is part of the agent hash).

## 4. Interactive AI conversations (Mode B): off for now

ElevenLabs was removed and Plivo's AI agent has no public API yet, so AI-call
packs show "coming soon" in live mode and campaigns skip AI-call steps. Two ways
to turn them on later:

- **Your own agent server** (works today): run a server that follows the
  contract in `backend/src/services/followups/providers/http.js`, then set
  `FOLLOWUP_AGENT_HTTP_URL` and `FOLLOWUP_HTTP_TOKEN`. The Standard AI tier then
  goes on sale. The server posts results to
  `https://<PUBLIC_BASE_URL>/api/followups/hooks/agent/http`, signed with
  `X-Followup-Signature` (hex HMAC-SHA256 of the raw body). On a gym's first AI
  call our server sends the agent its prompt, its four tools
  (`https://<PUBLIC_BASE_URL>/api/followups/hooks/tools/<tool>`, header
  `X-Barbell-Tool-Key`, `followup_job` filled from the call's variables) and the
  after-call data fields, and updates it whenever any of that changes.
- **Plivo's AI agent**, once Plivo publishes an API for it: a conversation
  adapter has to be written for it first. The Advanced tier is already in the
  price book with provider `plivo` and stays "coming soon" until then.

Before switching a gym on, place AI test calls to the owner's own phone ("Test
on my phone" on the agent).

## 5. Prerecorded calls (Mode A) on Plivo

There is nothing to set up in the Plivo console for calls. Each call is placed
with three URLs of its own, each signed with the contact's job token:

- **answer** (`/hooks/plivo/answer`): Plivo asks what to do when the member
  picks up; we reply with Plivo XML that plays the message inside `GetDigits`,
  then the keypad menu once more, then hangs up;
- **keypress** (`/hooks/plivo/keypress`): the key the member pressed; we reply
  with the matching short message, then hang up;
- **hangup** (`/hooks/plivo/status`): how the call ended and how long it was
  connected (`BillDuration`), which bills the minutes.

A recording is joined with the spoken notice and menu into one 8 kHz, 16-bit
mono WAV. Voice of the notice and menu: the campaign's voice, else the gym's
default voice for the tier and language, so one must be picked.

To verify on the live account: a recording plays fully and clearly over a real
line, the key press after it still registers, the hangup callback carries
`BillDuration`, and `time_limit` counts from the answer. The full list is in
FOLLOWUPS.md, "Things to verify on the live account".

Voicemail is not detected. A call answered by voicemail is recorded as connected
and billed like any connected call; the call status shows no key press.
Documented as a limitation.

## 6. The scheduler

Call the tick every **1 to 2 minutes** from an external scheduler (cron-job.org,
GitHub Actions, Vercel Cron on a paid plan):

```
GET https://<host>/api/followups/cron/tick
Authorization: Bearer <CRON_SECRET>
```

A call back is placed on the first tick after its time. With a 5-minute tick it
can be up to 5 minutes late; it expires if it cannot be placed within 2 hours.
The tick's budget must stay under the hosting function's time limit
(`FOLLOWUP_TICK_BUDGET_MS`, default 50 seconds).

## 7. Compliance before production calls

- The owner confirms the compliance checklist in Settings (already required
  before any campaign starts).
- Members' permission is recorded per channel with evidence; offers and events
  need the separate permission. Do not import permission you cannot prove.
- Every call says it is automated (prerecorded) or that it is an AI (interactive);
  every prerecorded call offers 9 to stop; the AI stops at once when asked.
- Calling hours are clamped to 09:00-21:00 whatever a gym sets.
- Transcripts: kept 90 days by default, readable only by the gym's owners,
  deleted at the end of the period or at once when the gym switches them off.
- A legal review of the consent wording and of the promotional rules (DND/NCPR
  scrubbing for promotional calls is not built in; see the test report) is still
  needed before promotional announcements are used on real members.
- **Promotional contact is off for every gym until the founder switches it on**
  (admin console, AI Communication → Setup → "Allow promotional contact", with a
  confirmation; audited). While it is off, promotional announcements are planned
  for nobody, any already queued are dropped before dispatch, and owners see the
  campaign as "Promotional · on hold". Service reminders and service
  announcements are not affected. Switch it on only after the legal review.

## 8. Go-live order

1. Database migration (section 2), then merge and deploy. The feature stays `off`.
2. Plivo account, KYC, caller numbers, WhatsApp (FOLLOWUPS.md "Going live").
3. Speech provider and voices; your own agent server if AI conversations are wanted (section 4).
4. Scheduler (section 6).
5. Real provider costs in the founder price book.
6. Test calls to the owner's own phone; check the items under
   "verify on the live account".
7. One gym, a small campaign, watch the founder console's Operations and Usage
   tabs for a day, then widen.
