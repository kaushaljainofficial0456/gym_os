# Subscription calling: audit before implementation

Audited 15 November 2026 on `feat/ai-communication` at `c7a3889` (AI
Communication 2.0, pushed, not merged to `main`, production database not yet
migrated). This audit checks the approved four-stage renewal workflow against
what exists, so that the work extends the existing system instead of adding a
second one. The general audit of AI Communication is
[AI_COMMUNICATION_AUDIT.md](AI_COMMUNICATION_AUDIT.md); the current design is
[AI_COMMUNICATION_ARCHITECTURE.md](AI_COMMUNICATION_ARCHITECTURE.md).

## 1. What already exists (and is reused)

| Concern | Existing implementation | Files |
|---|---|---|
| Subscription facts | `subscriptions` (start/end date, status, payment status), `payments`; read fresh on every tick by `engine.loadMembers` | `engine.js` |
| Expiry trigger | Campaign kind `membership_ending`: steps N days before the end date (`before`), then every K days after it (`after_every`, `after_max`) | `schedule.js` |
| Scheduler and queue | One tick (`tickOrg`: sweep → call backs → plan → dispatch) driven by `/api/followups/cron/tick`; jobs in `followup_jobs` with a UNIQUE `dedupe_key` | `engine.js`, `routes/followups.js` |
| Re-check before calling | `sendGate` reloads the member, the subscription situation and consent at the moment of dispatch | `engine.js` |
| Telephony abstraction | Provider-neutral interfaces (telephony, speech, conversation, SMS, WhatsApp) with Exotel, ElevenLabs, Sarvam, a self-hosted HTTP adapter and test-mode mocks | `providers/*.js` |
| Prerecorded calls | Recording library (`followup_recordings`), notice + recording + keypad menu joined once and cached (`followup_audio`), Exotel Gather flow | `recordings.js`, `wav.js`, `audio.js` |
| AI conversations | ElevenLabs Agents over Exotel; server tools during the call; `followup_conversations` with structured outcome and summary | `conversations.js`, `providers/elevenlabs.js` |
| Follow-up calls | Call-back engine: natural-language times, booking, exactly-once execution, retries, expiry, owner controls | `when.js`, `callbacks.js` |
| Webhooks | Exotel status / keypress / gather (signed job token), ElevenLabs post-call (timestamped HMAC), self-hosted agent (HMAC), agent tools (key + signed token) | `routes/followups.js` |
| Call history | `followup_jobs` (every attempt), `followup_conversations` (AI calls), History tab, member detail | `Activity.jsx`, `People.jsx` |
| Billing | Prepaid units per product and tier; hold → settle → release; unique ledger row per job and reason | `wallet.js` |
| Settings | Calling hours (clamped to 09:00-21:00), days, per-member daily/weekly caps, monthly spending cap, languages, transcripts | `Settings.jsx`, `followup_settings` |
| Tenant isolation | `org_id` on every row, `orgScope` on every owner route, forced RLS on all 22 `followup_*` tables | `rls.sql` |
| Tests | 120 AI Communication tests on SQLite and Postgres (concurrency, RLS), plus the full backend suite | `backend/test/followups*.test.js` |

No second scheduler, queue, telephony client, agent framework or call log is
needed. Everything below is an extension of the rows above.

## 2. Requirements against the existing system

Status key: **IMPLEMENTED**, **PARTIAL**, **MISSING**, **BROKEN**, **PROVIDER** (requires provider confirmation).

### Stage 1 and 2: prerecorded reminders 7 and 5 days before expiry

| Requirement | Status | Finding |
|---|---|---|
| Fires exactly 7 / 5 calendar days before expiry | PARTIAL | `before: [7, 5]` exists, but a missed day is caught up later ("latest step due"). With a fixed recording that would play "expires in seven days" six days before. Needs an exact-day mode. |
| One-way prerecorded call, no AI, no speech recognition, no LLM | IMPLEMENTED | Channel `call` never touches the conversation provider; only key presses are read. |
| No live TTS | PARTIAL | A recording plays with the fixed notice and menu, which are synthesised once per gym and voice, then cached. A *text* voice message with `{name}` is synthesised per member. Actual TTS usage per call is not recorded. |
| Different recording per stage | MISSING | One `recording_id` per campaign. The 7-day and 5-day messages differ. |
| Disconnect after the message | IMPLEMENTED / PROVIDER | The Exotel Gather flow plays the audio and menu, then ends (flow configuration). |
| Call status and duration | IMPLEMENTED | Exotel status hook, sweep and Call Details reconciliation. |
| Retry policy | IMPLEMENTED | `per_day` attempts, `gap_hours` between them. |
| Cancel when renewed | IMPLEMENTED | Planning and dispatch both re-derive the step from the subscription; a renewal ends it. |
| Calling hours, consent, opt-out | IMPLEMENTED | `consent.evaluate` at planning and dispatch. |

### Stage 3: interactive AI call one day after expiry

| Requirement | Status | Finding |
|---|---|---|
| Fires exactly 1 day after expiry if still unpaid/inactive | PARTIAL | `after_every: 1, after_max: 1` expresses it, but only in a separate campaign: one campaign has one calling mode for all its steps. Needs per-stage modes in one workflow. |
| Interactive AI through the existing architecture | IMPLEMENTED | ElevenLabs Agents + server tools. |
| The ten intents | PARTIAL | Outcomes cover renew now, call back, owner call back, not interested, do not call, unclear, open question. Missing: WILL_RENEW_LATER, ALREADY_RENEWED, and pricing vs membership questions as separate intents. Intent is not stored as these codes. |
| Gym's language | IMPLEMENTED | Agent language; members' own language preference. |
| Language switching | MISSING / PROVIDER | The agent speaks one language. ElevenLabs offers language detection; not configured. |
| Concise, no invented prices or policies, no payment claims | IMPLEMENTED | Fixed prompt rules; prices only from `packages`. |
| "I'll renew next Wednesday" → offer a reminder → book only after a yes | PARTIAL | The booking tool exists, but nothing on the server requires the member's yes; the prompt books whenever a member asks to be called later. |

### Stage 4: the agreed follow-up call

| Requirement | Status | Finding |
|---|---|---|
| At the agreed time, in the same mode, referring to the earlier call | IMPLEMENTED | Call-back engine; `callback_context`. |
| Only if not renewed, opted in, valid time, gym settings allow | IMPLEMENTED | Situation re-check at dispatch, consent, calling hours. |
| Only with the member's agreement | PARTIAL | See stage 3. |
| DND / NCPR | MISSING / PROVIDER | Not checked. Service reminders to members who agreed are generally outside promotional DND rules, but this needs legal and provider confirmation. |
| No infinite loops | PARTIAL | Each new booking replaces the previous one; there is no cap on bookings per renewal. |
| Respects the monthly spending cap | BROKEN | Campaign planning stops at the cap; queued call backs do not check it. |

### Architecture, cost, dashboard

| Requirement | Status | Finding |
|---|---|---|
| Subscription DB authoritative, re-check before dialling | IMPLEMENTED | `sendGate`. |
| Idempotency (reminders, webhooks, call backs, worker retries, restarts) | IMPLEMENTED | `dedupe_key`, ledger unique index, call-back claims; tested on Postgres. |
| Renewal cancels pending calls of every stage | IMPLEMENTED | Campaign steps and call backs both re-check the situation at dispatch. |
| Renewal racing the dial | IMPLEMENTED (bounded) | The check runs immediately before the provider is called; a renewal recorded in the same second cannot stop a call already handed to the provider. |
| Tenant isolation | IMPLEMENTED | Application scoping + RLS. |
| Billing pulse | MISSING | Gym minutes round up per minute; the provider's pulse (30 or 60 s) is not modelled in the cost estimate. |
| Provider-reported charges | MISSING | Exotel's `Price` and ElevenLabs' credits/LLM usage are not captured. Estimates are the only cost figure. |
| Actual TTS characters, LLM tokens | MISSING | Not recorded per call. The estimate assumes TTS on every voice minute, which overstates prerecorded calls. |
| AI efficiency (max duration, silence timeout, short prompt, model choice) | PARTIAL | Max duration per agent exists; no silence/turn timeout or model choice configured. |
| Workflow settings (enable, per-stage toggles, follow-up rules) | MISSING | Only the generic campaign editor. |
| Owner monthly usage (calls by mode, success/failure, AI minutes, spend, cap, balance) | PARTIAL | Spread over Overview and Plans; not by mode. |
| Member call history (stage, summary, intent, agreed follow-up, next action) | PARTIAL | History lists jobs; no stage, summary or follow-up in the member view. |

### Telephony provider

| Capability | Exotel (integrated) | Plivo (evaluated) |
|---|---|---|
| Prerecorded outbound | Yes, in use (Gather flow) | Yes (`<Play>` XML) |
| Bidirectional real-time audio | Yes, Voicebot applet over WebSocket ([Exotel docs](https://docs.exotel.com/exotel-agentstream/voicebot-applet)) | Yes, Audio Streaming ([Plivo docs](https://plivo.com/docs/voice-agents/audio-streaming/concepts/audio-streaming-guide)) |
| ElevenLabs Agents | First-party integration, in use ([ElevenLabs](https://elevenlabs.io/agents/integrations/exotel)) | First-party via SIP trunk; for calls in India the ElevenLabs deployment must be in India, arranged with ElevenLabs sales ([Plivo guide](https://plivo.com/docs/voice-agents/sip-trunking/integration-guides/elevenlabs)) |
| Indian domestic calling, caller IDs | Yes (KYC, numbers in use) | Only for businesses registered in India, with KYC; media must stay in India ([Plivo India FAQ](https://docs.plivo.com/docs/faq/voice-api-and-SIP-trunking/india-calling)) |
| Published price | No official public rate card; third-party figures only | ₹0.38/min India, streaming included, on a marketing page ([Plivo](https://www.plivo.com/pipecat/)) |

**Decision: keep Exotel** as the integrated provider. Plivo is cheaper on paper
but needs Indian-entity KYC, an India-located ElevenLabs deployment for AI calls,
and a contracted rate. Replacing a working integration on a marketing price
would break the rule against replacing working components. The comparison and
the questions to put to both providers are in the cost model. Adding Plivo later
is one new telephony adapter behind the existing interface.

### Security

| Item | Status |
|---|---|
| Server-side validation, gym authorisation, rate limits | IMPLEMENTED |
| Webhook authentication | IMPLEMENTED (signatures, signed tokens, tool key) |
| Webhook replay | IMPLEMENTED for ElevenLabs (30-minute window); Exotel hooks are idempotent on replay (state can only move forward, charges once) |
| Recording and transcript access | IMPLEMENTED (owner-only; signed URLs for the provider; transcript retention) |
| Phone numbers | IMPLEMENTED (not shown for automated call backs; redacted from logs) |
| Consent, opt-out, calling hours, audit | IMPLEMENTED |
| DND / NCPR | MISSING / PROVIDER |

## 3. Plan (minimal change)

1. **One workflow, existing engine.** Extend `membership_ending` with an
   exact-day mode and per-stage settings: each stage (`b7`, `b5`, `a1`) names
   its calling mode and its recording or agent. One campaign row is the whole
   renewal workflow. No new table, scheduler or job type.
2. **Follow-up consent and limits.** `schedule_callback` books only with the
   member's explicit yes (`confirmed`); the server returns the confirmation
   question otherwise. A cap on bookings per renewal (default 2) ends loops. The
   workflow can switch follow-ups off.
3. **Intents.** The ten intents as structured data, stored on the conversation;
   `will_renew_later` and `already_renewed` outcomes with owner actions.
4. **Cost.** Provider pulse in the price book; actual TTS characters, billed
   seconds, provider-reported charges and AI usage per call; spending cap
   respected by call backs.
5. **AI efficiency.** Silence and turn timeouts, optional model choice and
   language switching passed to the provider (marked as needing confirmation).
6. **Screens.** A "Renewal calls" settings card, an owner monthly usage summary
   by mode, member call history with stage, summary, intent and next action.
7. **Tests and docs.**

## 4. Files that change

`backend/src/services/followups/`: `schedule.js`, `engine.js`, `conversations.js`,
`studio.js`, `callbacks.js`, `wallet.js`, `providers/elevenlabs.js`,
`providers/exotel.js`, `simulator.js`, `usageReport.js`;
`backend/src/routes/followups.js`; `database/schema.sql`;
`backend/scripts/lib/followupsUpgrade.js`;
`frontend/src/components/trainer/comms/`: `Campaigns.jsx` (+ a renewal settings
component), `People.jsx`, `Overview.jsx` or `Billing.jsx`, `shared.jsx`;
`admin/src/pages/Communication.jsx`; tests; docs.

## 5. After implementation (15 November 2026)

Every MISSING, PARTIAL and BROKEN row above is addressed in
[AI_COMMUNICATION_SUBSCRIPTION_CALLING_IMPLEMENTATION.md](AI_COMMUNICATION_SUBSCRIPTION_CALLING_IMPLEMENTATION.md),
except two that stay with the providers: **DND / NCPR** (not checked by the
software; questions in the cost model) and **live behaviour** of the new
ElevenLabs settings and Exotel's `Price` (implemented to the providers'
documentation, not yet tried on a real account). One finding came out of the
work: the earlier production SQL file would have failed on `main`, which already
has the 1.0 tables; it was regenerated and rehearsed against all three starting
points.
