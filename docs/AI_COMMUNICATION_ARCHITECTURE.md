# AI Communication 2.0: architecture

How a gym's calls to its members work after the 2.0 work: two calling modes,
scheduled call backs, conversation records and summaries. The product spec and
operator checklist stay in [FOLLOWUPS.md](FOLLOWUPS.md). The state of the system
before this work is in [AI_COMMUNICATION_AUDIT.md](AI_COMMUNICATION_AUDIT.md).
The call-back engine has its own page, [AI_CALLBACK_ENGINE.md](AI_CALLBACK_ENGINE.md).

## The two calling modes

| | Mode A: prerecorded voice call | Mode B: interactive AI conversation |
|---|---|---|
| Channel in the engine | `call` | `agent` |
| What the member hears | Fixed notice, then the owner's recording (or text read by a TTS voice), then the keypad menu | A real-time AI agent that listens, answers and acts |
| What the member can do | Press 1 (a person), 2 (on it / coming back), 9 (stop) | Talk: ask questions, book a call back, ask for a person, say stop or wrong number |
| Understands speech | No. Keypad only, so nothing a member says is taken as an answer | Yes (provider's speech recognition and language model) |
| Who runs it live | Exotel (Programmable Gather flow) + a speech engine for the notice and menu | ElevenLabs Agents through its Exotel integration, or your own agent server (`providers/http.js`) |
| Test mode | `providers/mock.js` simulates call status and key presses | `simulator.js` plays a member against the real server tools |
| Billed from | `voice:<tier>` minutes | `agent:<tier>` minutes |
| Record kept | `followup_jobs` row | `followup_jobs` row + `followup_conversations` row |

The owner picks the mode on the campaign (three cards: prerecorded, interactive,
messages only), and again for each call back (the AI, a recording, or a person).

### Mode A pipeline

```mermaid
flowchart LR
  C[Campaign / call back] --> Q[followup_jobs: queued]
  Q --> D[dispatchOrg: claim, re-check consent and hours, hold 1 minute]
  D --> A[Audio: notice + recording + menu joined into one WAV<br/>recordings.callAudio, cached in followup_audio]
  A --> X[Exotel call into the Gather flow]
  X --> G[/hooks/exotel/gather plays the signed audio URL/]
  X --> K[/hooks/exotel/keypress: 1, 2 or 9/]
  X --> S[/hooks/exotel/status: duration/]
  S --> L[settleJob: charge connected minutes once, release the rest]
```

Recordings are uploaded in the browser (`Recordings.jsx`): any format the
browser can decode is converted to 8 kHz mono 16-bit WAV there, previewed, and
uploaded raw. The server (`wav.js`) parses it again, refuses anything it cannot
play (compressed WAV, silence, under 1 second, over 2 minutes) and stores
phone-ready audio in `followup_recordings`. Exotel's Gather step plays one URL,
so the fixed notice and the keypad menu (spoken by the gym's TTS voice) are
joined around the recording into a single cached file.

### Mode B pipeline

```mermaid
sequenceDiagram
  participant E as Engine (dispatch)
  participant P as ElevenLabs Agents / own server
  participant M as Member
  participant T as /hooks/tools/:tool
  participant W as /hooks/elevenlabs (post-call)
  E->>P: upsertAgent (prompt, tools, data collection) if changed
  E->>P: startCall (dynamic variables incl. signed followup_job, today, time_now)
  E->>E: followup_conversations row: in_progress
  P->>M: "Hi Rahul, I'm an AI assistant calling from IRONFORGE FITNESS..."
  M->>P: "Call me next Monday at 6"
  P->>T: schedule_callback {followup_job, when_text, date?, time?}
  T->>T: when.js resolves; callbacks.scheduleCallback books it
  T-->>P: {status: scheduled, when: "Monday 16 November at 6 PM"}
  P->>M: "I'll call you Monday 16 November at 6 PM."
  P->>W: post_call_transcription (transcript, data collection)
  W->>E: applyAgentResult: settle minutes, closeConversation
  E->>E: outcome from tool facts first, summary written by the server
```

The provider's agent does the real-time work: speech recognition, the language
model, turn-taking, interruptions and speech. The server decides everything
that changes state:

| Tool | Does | Answers the agent |
|---|---|---|
| `schedule_callback` | Resolves the member's words with `when.js` (gym timezone, calling hours, open days); books a call back in the same mode | `scheduled` + the exact time to say, or `need_more` + the question to ask |
| `request_person` | Opens a staff call back (high priority, assigned to the member's trainer) and flags an owner action | `recorded` |
| `stop_calls` | Records the opt-out at once (`followup_consent_log`, source `agent`), cancels booked call backs and queued calls | `done` |
| `wrong_number` | Marks the number so it is never called again; cancels booked call backs | `done` |

Every tool request carries two locks: the `X-Barbell-Tool-Key` header (derived
from the server secret, set in the agent's tool definition) and the call's
signed job token in `followup_job`, which the provider fills from a dynamic
variable rather than the model. A tool can therefore only act on that call's gym
and member. Each tool is idempotent: a retried request moves the same booking
or records the same opt-out.

The agent prompt (`studio.agentPrompt`) is fixed in its structure and rules;
the owner supplies the goal, tone, facts, approved answers and switches:

1. The first sentence says it is an AI assistant calling from the gym. A custom
   opening line without "AI" is refused when the agent is saved.
2. Check it is the member before mentioning their membership; otherwise `wrong_number`.
3. Say why it is calling, then listen.
4. Answer only from the owner's facts, the approved answers and, when allowed,
   the gym's own plans (`packages`). Otherwise offer a person.
5. Book call backs only through `schedule_callback`; confirm only after "scheduled".
6. End when the purpose is settled. Never claim a payment, never invent a
   discount, stop at once when asked, finish within the agent's length limit.

Owner switches per agent: tone, longest call (1 to 5 minutes, also the minute
hold), book call backs, hand over to the team, quote plans.

## Conversation records and summaries

`conversations.closeConversation` runs once per AI call (idempotent per job) and
writes:

- **status**: `completed`, `incomplete` (connected but ended before an answer,
  or the AI could not understand), `no_answer`, `busy`, `failed`;
- **outcome** and **intent**: what the tools recorded during the call wins
  (a booked call back, a stop, a wrong number, a request for a person); the
  provider's after-call analysis fills the rest (`renewing`, `will_pay`,
  `coming_back`, `declined`, `question_open`, `not_understood`, `other`);
- renewal interest, questions, objections, call back, escalation, owner action;
- **summary**: one or two sentences generated by `summarize()` from those facts,
  for example "Interested in renewing but could not talk then. Call back booked
  for Monday 16 November at 6 PM." It never says "call completed", names the
  booked date absolutely (a stored "tomorrow" would be wrong a day later), and
  says plainly when nothing was agreed;
- **transcript** (when the gym keeps transcripts), deleted after the gym's
  retention period (30 to 365 days, default 90) by `pruneTranscripts` on every
  tick; switching transcripts off deletes the kept ones at once;
- the tools the agent called and what they answered (`tools_json`), and the
  provider's cost breakdown when it sends one (`cost_json`).

The job keeps a short outcome for campaign planning: a declined member is not
contacted again for that membership; a booked call back pauses campaigns for
that member until it is done.

## Data model (new and changed)

| Table | Change |
|---|---|
| `followup_recordings` | New. The audio library: phone-ready WAV, duration, hash (one row per distinct audio per gym), active or archived. |
| `followup_conversations` | New. One row per AI call, as above. |
| `followup_callbacks` | Extended: `mode` (human/agent/call), `scheduled_for` (UTC), `scheduled_local`, `timezone`, `conversation_id`, `context`, `agent_id`, `recording_id`, `script_group_id`, `language`, `source`, `attempts`, `max_attempts`, `last_job_id`, `last_error`, `events_json`, `completed_at`; statuses `scheduled`, `processing`, `failed`, `expired` added. |
| `followup_jobs` | `callback_id` (the job carries out a call back). |
| `followup_rules` | `recording_id`; `purpose` (service/promotional); kind `announcement`. |
| `followup_agents` | `tone`, `max_minutes`, `allow_callbacks`, `allow_handover`, `answer_plans`. |
| `followup_member_prefs` | `promo_consent`, `promo_opted_out_at`: the separate permission for offers. |
| `followup_settings` | `keep_transcripts`, `transcript_days`. |

All new tables have `org_id`, forced row-level security and the
`tenant_isolation` policy (22 tables in all). Existing databases are upgraded by
`backend/scripts/lib/followupsUpgrade.js` (columns before `schema.sql`, the two
widened CHECK constraints after it). Production has no `followup_*` table yet and
gets everything from the single migration file (see
[AI_COMMUNICATION_DEPLOYMENT.md](AI_COMMUNICATION_DEPLOYMENT.md)).

## Announcements, service and promotional calls

A campaign of kind `announcement` reaches a chosen audience (every member,
active members, memberships ending within N days, recently ended) once, on one
day, never late. It is either **service** (holiday closures, timing changes) or
**promotional** (offers, events). Promotional contact needs the member's own,
separate "Offers and events" permission (`promo_consent`), which only the member
(app switch) or the owner (with evidence) records. A call back the member asked
for never grants it. Turning offers off cancels queued promotional contact at
once. Reminders about a member's own membership are always service calls.

## Isolation and authorisation

- Owner endpoints are behind `requireAuth`, `orgScope` and `requireRole('GYM_OWNER',
  'SUPER_ADMIN')`; every query is scoped by `org_id`; a row from another gym
  returns 404, not 403.
- Members reach only `/api/followups/me`; trainers only call backs assigned to them.
- Postgres row-level security backs every `followup_*` table, including the new ones.
- Provider hooks are authenticated by signatures (ElevenLabs HMAC, your server's
  HMAC), signed job tokens (Exotel), the tool key plus job token (agent tools),
  and `CRON_SECRET` (scheduler).
- Phone numbers are not sent to the owner's screen for automated call backs
  (staff call backs keep them, because a person dials).

## Usage and billing

Unchanged commercial model: prepaid packs per product and tier, a hold when a
call starts, settlement to the connected minutes, a unique ledger row per job
and reason. Call-back attempts are ordinary jobs and are billed the same way.
The founder console's Usage tab (`usageReport.js`, `GET
/api/console/communication/usage`) splits a billing month by calling mode,
campaign and gym, counts call backs (booked, done, failed, missed, cancelled,
for a person) and shows a six-month trend. Money comes only from ledger usage
rows, so a provider retrying a webhook is never counted twice.

## Provider stack 3.0: Plivo + Sarvam + a real-time voice service (proposed)

**Status: built and tested with simulated providers (15 November 2026); not
deployed, no real call placed.** What was built, file by file:
[AI_COMMUNICATION_PLIVO_SARVAM_IMPLEMENTATION.md](AI_COMMUNICATION_PLIVO_SARVAM_IMPLEMENTATION.md);
setup: [AI_COMMUNICATION_PROVIDER_SETUP.md](AI_COMMUNICATION_PROVIDER_SETUP.md). Decided on
15 November 2026: calls move from Exotel to Plivo; the AI call's speech runs on
Sarvam (Saaras speech-to-text, Bulbul text-to-speech) with a configurable LLM;
the real-time audio loop runs as a separate long-running Node service on
Railway; the Barbell application, database, scheduler and business logic stay
on Vercel unchanged. The audit behind this is
[AI_COMMUNICATION_PROVIDER_MIGRATION_AUDIT.md](AI_COMMUNICATION_PROVIDER_MIGRATION_AUDIT.md).

### What runs where

```mermaid
flowchart LR
  subgraph Vercel["Vercel (sin1): Barbell app, roles unchanged"]
    T[tick: plan + dispatch] --> P[Plivo telephony adapter]
    H1["/hooks/plivo/answer"]
    H2["/hooks/plivo/hangup"]
    S["/hooks/voice/session"]
    TL["/hooks/tools/:tool (consent gate)"]
    R["/hooks/agent/voice (result)"]
  end
  subgraph Railway["Railway (Singapore): voice service"]
    W["WebSocket /stream: one session per call"]
  end
  P -- place call --> PL[("Plivo, India region, Mumbai media")]
  PL -- answer --> H1
  H1 -- "XML: Stream to wss" --> PL
  PL <-- "μ-law 8 kHz, 20 ms frames" --> W
  W -- "call config, once" --> S
  W <-- "μ-law, VAD, transcripts" --> STT[("Sarvam Saaras, Mumbai")]
  W <-- "turn JSON" --> LLM[("LLM, configurable")]
  W <-- "8 kHz PCM, made μ-law locally" --> TTS[("Sarvam Bulbul, Mumbai")]
  W -- "book / hand over / stop" --> TL
  W -- "transcript, intent, usage" --> R
  PL -- "hangup, billed duration" --> H2
```

| Stage | Who places the call | Who talks | Uses STT / LLM / TTS |
|---|---|---|---|
| 1, 2 (prerecorded) | Barbell on Vercel, Plivo adapter | Plivo plays cached audio served by Barbell; keypad through Plivo XML | No (the fixed notice and menu are TTS made once per gym and cached) |
| 3, 4 (AI) | Barbell on Vercel, the same adapter | The Railway voice service over Plivo's audio stream | Yes |

### Division of responsibility (no duplicated logic)

| Concern | Barbell (Vercel) | Voice service (Railway) |
|---|---|---|
| Who to call, when, consent, hours, limits, retries, spending | yes (unchanged engine) | no |
| Placing calls, Plivo REST, prerecorded XML | yes | no (it only hangs up its own call after the goodbye) |
| Agent prompt, first message, tools, intents list | yes: built per call by `studio.agentPrompt`, served once per call by `POST /hooks/voice/session` | uses what it receives |
| Booking a follow-up, hand-over, stop, wrong number | yes: the existing `/hooks/tools/:tool` (tool key + signed job token, `confirmed` required) | calls them; never books on its own |
| Outcome, summary, owner action, billing | yes: the existing `applyAgentResult` / `closeConversation` through the signed result hook | sends the transcript, reported intent and usage |
| Audio: μ-law in and out, voice activity, barge-in | no | yes |
| Speech-to-text, LLM turns, text-to-speech | no | yes |
| Database access | yes | **none** |

The service keeps nothing between calls: everything a call needs is fetched
when its stream opens, so any replica can take any call.

### Contracts with the backend

| Call | Authentication | Change |
|---|---|---|
| Plivo → `/api/followups/hooks/plivo/answer?j=<job token>` | Plivo `X-Plivo-Signature-V3` and the signed job token | New. Returns the prerecorded XML (stages 1-2), or `<Stream bidirectional="true" keepCallAlive="true" contentType="audio/x-mulaw;rate=8000" streamTimeout="limit+10">wss://…/stream?j=…</Stream>` followed by a short apology `<Speak>` (Plivo's own TTS, free on India routes) and `<Hangup/>`, reached only if the stream dies |
| Plivo → `/hooks/plivo/digits`, `/hooks/plivo/hangup` | same | New. Key presses; billed duration and cost (`applyCallStatus`, reconciled by `fetchCall`) |
| Voice → `POST /api/followups/hooks/voice/session` `{ followup_job }` | HMAC-SHA256 of the body with `FOLLOWUP_VOICE_TOKEN` | New. Returns `{ prompt, first_message, language, voice, max_seconds, tools, variables }`; refuses unknown, finished or foreign jobs |
| Voice → `POST /api/followups/hooks/tools/:tool` | tool key + job token | Existing, unchanged |
| Voice → `POST /api/followups/hooks/agent/voice` | HMAC as above | The existing result hook with a new provider id; adds `intent`, `stt_secs`, `tts_chars`, `llm_input_tokens`, `llm_output_tokens` and a per-turn latency summary |

### Inside the voice service

- **Entry:** `backend/src/voiceServer.js` (HTTP and WebSocket on `$PORT`), modules
  in `backend/src/voice/`. It imports the existing pure modules it needs (the LLM
  adapter `services/intelligence/aiProvider.js` and the audio helpers in
  `services/followups/wav.js` have no imports of their own) and nothing that
  touches the database. One new dependency: `ws` (the WebSocket server; Node 22
  ships only a client).
- **One session per call:** its own Plivo socket, Sarvam STT socket, TTS stream,
  timers and abort controllers; no shared mutable state between calls; an error
  in one session is caught and ends only that call.
- **Turn loop:** Plivo `media` payloads (base64 μ-law) go to Sarvam unchanged (no
  decoding); `vad.speech_end` → `transcript.final` → one LLM call returning a
  small JSON (`say`, `intent`, `action`, `when_text`, `confirmed`) under a token
  cap → any action goes through the backend tool → `say` is spoken sentence by
  sentence through Bulbul (REST, 8 kHz WAV, converted to μ-law locally; the first
  sentence plays while the next is made) → `playAudio` in chunks of at most 16 KB
  with a `checkpoint`. If the member speaks while the AI is talking,
  `clearAudio` (barge-in).
- **Cost controls:** reply length capped in tokens and characters; the greeting
  and fixed fallback lines synthesised once per language and voice and kept in
  memory; the call ends at the agent's limit (1-5 minutes) and after 20 s of silence.

### Deployment plan (Railway)

| Item | Setting |
|---|---|
| Plan | Hobby ($5/month, includes $5 of usage) for the pilot; Pro ($20/month, includes $20) once gyms depend on it |
| Region | **Singapore** (`asia-southeast1-eqsg3a`). Railway has no India region. Sarvam's API is in AWS Mumbai (`api.sarvam.ai` resolves into AWS `ap-south-1`), Plivo's India media is in Mumbai, published Singapore-Mumbai latency is about 63 ms, and Vercel `sin1` is in the same city |
| Source | This repository; service root `backend`; start command `node src/voiceServer.js` (not `npm start`, which swallows SIGTERM); Node 22 |
| Replicas | 1 to start; more only after measuring (sessions keep no state, so replicas can be added without code changes) |
| Health checks | `/healthz` (process alive), used by Railway **at deploy time only**. `/readyz` (not draining, a free seat, configuration present; it returns counts and the names of missing settings, never values): the admin console's Setup tab asks it server-side. Railway does not monitor continuously, so add an external uptime check on `/readyz` |
| Draining | `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=360` (the default 0 would cut live calls on every deploy); overlap about 30 s. On SIGTERM the service stops taking new streams and lets calls finish; at 340 s it ends any remaining call politely and reports it |
| Limits | `VOICE_MAX_SESSIONS` per replica (start at 50). The backend also caps AI calls in progress across all gyms (`FOLLOWUP_AI_MAX_CONCURRENT`), so a call is never answered by a service with no room |
| Keepalive | On the Plivo-facing socket, any frame Plivo sends (audio arrives every 20 ms) proves it alive; a ping goes out every 20 s and the call is ended only if nothing at all arrived in between. The Sarvam socket carries audio continuously. Railway exempts WebSockets from its 15-minute and idle limits but guarantees no duration |
| Logs and metrics | JSON lines with job id and timings, never phone numbers or transcripts; `/metrics` (token-protected): active sessions, turns, p50/p95 latency per step, errors per provider |
| Environments | Railway `staging` (benchmarks and owner test calls) and `production` |

**Variables on Railway:** `SARVAM_API_KEY`, `SARVAM_STT_MODEL`,
`SARVAM_TTS_MODEL`, the LLM provider, model and key (`FOLLOWUP_LLM_PROVIDER`,
`FOLLOWUP_LLM_MODEL`, and that provider's key), `PLIVO_AUTH_ID` and
`PLIVO_AUTH_TOKEN` (to check Plivo's handshake signature and hang up its own
call), `BARBELL_API_URL`, `FOLLOWUP_VOICE_TOKEN`, `VOICE_MAX_SESSIONS`.
**Added on Vercel:** `FOLLOWUP_TELEPHONY=plivo`, `PLIVO_AUTH_ID`,
`PLIVO_AUTH_TOKEN`, `PLIVO_CALLER_ID`, `FOLLOWUP_VOICE_WS_URL`,
`FOLLOWUP_VOICE_TOKEN`, `FOLLOWUP_AI_MAX_CONCURRENT`. None reach a browser; the
console shows only "set / not set".

### Failure handling

| Failure | Behaviour |
|---|---|
| Voice service down or full | The backend stops placing AI calls at its cap. If a stream cannot open, Plivo plays the apology and hangs up; the job is reported failed (or closed by the existing sweep) and retried by the normal rules |
| Plivo stream drops mid-call | The call cannot be re-attached: apology, hang-up, result reported as incomplete |
| Sarvam STT socket drops | Reconnect up to twice with backoff, replaying the last 2 s of audio; if it stays down, a staff call back is booked first, then the member hears the hand-over line |
| LLM timeout (4 s) or invalid JSON | The member is asked to say it again; a second failure in a row books a staff call back (`request_person`) and ends politely, promising nothing else |
| TTS failure | 8 s timeout and one retry per sentence; then a staff call back is booked (unless it was the goodbye) and the stream is closed so Plivo's own apology plays and ends the call |
| Backend tool unreachable | Two retries; the member is never told something was booked unless the tool said `scheduled` |
| Deploy during calls | Draining, above |

### Latency (estimated; to be measured)

From the member finishing a sentence to hearing the reply:

| Step | Estimate | Singapore penalty vs Mumbai |
|---|---|---|
| Sarvam end-of-speech detection (`silence_duration_ms`) | 300-500 ms (tunable) | none |
| Audio and transcript between Plivo, the service and Sarvam | 3 one-way legs | about +95 ms |
| Final transcript after end of speech | 100-300 ms (not published) | none |
| LLM to the first sentence | 300-800 ms (depends on the model) | about +60 ms if the LLM is in Mumbai |
| Bulbul to the first audio | 150-400 ms (not published) | about +60 ms |
| Service → Plivo → phone | about 100 ms | about +30 ms |
| **Total** | **about 1.0-2.2 s** | **about +0.25 s** |

Measured from this development machine (a home connection, so only indicative):
a warm TLS connection to `api.sarvam.ai` and `api.plivo.com` takes about
170-220 ms. **The real benchmark has to run from Railway Singapore with the
Sarvam and LLM keys**; it is the first step after approval.

### Hosting cost (Railway list prices, 15 November 2026)

Railway bills used resources per second: $20 per vCPU-month, $10 per GB-month of
memory, $0.05 per GB of egress. Assumptions, to be replaced by the benchmark:
about 0.01 vCPU and 3 MB per active call; about 100 MB for the idle process;
about 1 MB of egress per call-minute (audio to Sarvam STT, and to Plivo while the
AI speaks).

| Concurrent calls | Replicas (50 sessions each) | Upper bound: that many calls all day (12 h × 30 days) | Of which egress |
|---|---|---|---|
| 10 | 1 | about $13/month | $10.80 |
| 50 | 1 | about $61/month | $54 |
| 100 | 2 | about $121/month | $108 |

The upper bound assumes the lines are never idle. A real month is set by
call-minutes, not peak concurrency: 100 gyms with about 280 renewals each make
about 15,000 AI call-minutes, about $2 of usage, inside the Hobby plan's
included $5. Hosting comes to about $0.05 per 1,000 AI call-minutes, small next
to Sarvam and Plivo (about ₹3.50 per answered AI call).

### Before implementation (needs you)

1. Approve this plan.
2. Create the Railway project (Hobby to start) and the Plivo India account (India
   data region, KYC, one rented number). Both cost money, so I will not create them.
3. Put the Sarvam and LLM keys into Railway's staging variables (never into chat).
4. The first build step is then the latency benchmark on Railway staging: about
   20 recorded test phrases through Sarvam STT, the LLM and Bulbul. It uses a few
   rupees of Sarvam's free credits and **places no phone call**.
5. Ask Plivo in writing whether an Audio Streaming endpoint outside India
   (Singapore) is accepted for India-domestic calls. Plivo documents the in-India
   anchoring rule for SIP trunking (hangup code 4590), not for streams. The first
   test call to the owner's phone also checks for 4590. If Plivo requires India,
   the same service moves to a Mumbai host with no code change.
