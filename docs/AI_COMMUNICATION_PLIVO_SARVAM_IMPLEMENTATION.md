# Plivo + Sarvam + a configurable LLM: implementation

The provider migration described in
[AI_COMMUNICATION_PROVIDER_MIGRATION_AUDIT.md](AI_COMMUNICATION_PROVIDER_MIGRATION_AUDIT.md)
and designed in [AI_COMMUNICATION_ARCHITECTURE.md, "Provider stack 3.0"](AI_COMMUNICATION_ARCHITECTURE.md).
Setup: [AI_COMMUNICATION_PROVIDER_SETUP.md](AI_COMMUNICATION_PROVIDER_SETUP.md).
Money: [AI_COMMUNICATION_COST_MODEL.md](AI_COMMUNICATION_COST_MODEL.md).
Tests: [AI_COMMUNICATION_TESTING_GUIDE.md](AI_COMMUNICATION_TESTING_GUIDE.md).

**Status (15 November 2026):** built and tested with simulated providers on
SQLite and PostgreSQL 17. **Not** committed, pushed, deployed or migrated. **No
real call was placed and no provider was called**: every Plivo, Sarvam and LLM
request in the tests is answered by a stub, and the request Barbell would send is
checked against the providers' documentation.

## 1. Before and after

| | Before | After |
|---|---|---|
| Who places calls | Exotel (an App Bazaar keypad flow) | **Plivo** (`FOLLOWUP_TELEPHONY=plivo`); Exotel still selectable |
| Prerecorded calls (stages 1-2) | Exotel Gather plays our audio | Plivo XML from our answer hook plays the same cached audio; keys through `<GetInput>` |
| AI calls (stages 3-4) | ElevenLabs Agents over Exotel (ElevenLabs ran STT, LLM and TTS) | **The Barbell voice service** on Railway: Plivo audio stream, **Sarvam Saaras** (STT), a **configurable LLM**, **Sarvam Bulbul** (TTS) |
| Who decides who, when, consent, bookings, outcomes, billing | Barbell (Vercel) | Barbell (Vercel), **unchanged** |
| SMS, WhatsApp | Exotel | Exotel (unchanged) |
| Prerecorded voice | Sarvam Bulbul (Standard tier) or ElevenLabs (Premium) | unchanged |

## 2. What was kept, changed, added, deprecated

**Kept unchanged:** the scheduler and tick, planning, the send gate, consent and
opt-outs, calling hours, the four-stage renewal workflow, the call-back engine and
its consent rule, conversations, summaries, intents, the wallet, ledger and
billing, recordings and the audio cache, owner and founder screens, RLS.

**Changed (small, additive):**

| File | Change |
|---|---|
| `services/followups/config.js` | `telephonyId()` (`FOLLOWUP_TELEPHONY`), `voiceEnv()`; "live" works for either carrier; status reports the carrier and the voice service |
| `providers/index.js` | telephony chosen by setting; `voice` conversation runtime registered and preferred on Plivo; capabilities show calls and messaging separately |
| `engine.js` | the AI call passes the caller number, the signed job token and the time limit to the runtime; prerecorded audio is stored **before** dialling (Plivo asks for it on answer); a platform-wide cap on AI calls in progress (`FOLLOWUP_AI_MAX_CONCURRENT`); `voiceSession()` builds a call's prompt for the voice service; `applyAgentHangup()`; measured usage stored and priced |
| `routes/followups.js` | `/hooks/plivo/answer`, `/hooks/plivo/digits`, `/hooks/plivo/hangup` (Plivo V3 signature + our job token); `/hooks/agent/voice/session`; results accepted from `voice`; **fix**: the live tool route now passes the member's `confirmed` (see below); test calls default to a tier this server can run; renewal workflow defaults to the voice tier |
| `wallet.js` | price book defaults moved to the chosen stack's official list prices (Plivo ₹0.38/min, 30 s pulse, ₹200 number; Sarvam ₹0.49/min STT, Bulbul V3 ₹3 per 1,000 characters; Sarvam 105B ₹15/₹60 per million tokens); the Standard AI tier runs on the voice service; `jobCost()` prices a voice-service call from what it measured |
| `numbers.js` | the platform caller line follows the carrier (`PLIVO_CALLER_ID`) |
| `usageReport.js`, admin `Communication.jsx` | STT seconds and input/output tokens; provider-neutral labels; voice-service readiness; new price-book fields; the Barbell URL the voice service needs |
| `services/intelligence/aiProvider.js` | `chatRaw()`: multi-turn chat with reported token usage, same providers and zero-cost gate; Sarvam added as a provider |
| `providers/sarvam.js` | base URL overridable (`SARVAM_API_BASE`); language map exported |
| `database/schema.sql`, `followupsUpgrade.js` | `followup_jobs.stt_secs`, `llm_input_tokens`, `llm_output_tokens` (nullable) |
| `.env.example`, `backend/package.json` | the new settings; `npm run voice`, `npm run voice:bench`; dependency `ws` |

**Added:**

| File | What |
|---|---|
| `providers/plivo.js` | TELEPHONY adapter: place calls, call details, hang up, status mapping, keypad, XML (`<GetInput>`, `<Stream>`), V3 signatures |
| `providers/voice.js` | CONVERSATION adapter for the voice service: places AI calls via Plivo, verifies the signed result |
| `backend/src/voice/` | the voice service: `config.js`, `mulaw.js` (G.711), `stt.js` (Saaras real time), `tts.js` (Bulbul → μ-law), `llm.js` (turn protocol + post-call analysis), `barbell.js` (signed client), `session.js` (one call), `server.js` (HTTP + WebSocket, health, metrics, draining) |
| `backend/src/voiceServer.js` | the service's entry point (Railway) |
| `backend/scripts/voice-bench.mjs` | latency benchmark (uses credit, places no call, refuses without `--yes`) |
| tests | `followupsPlivo.test.js` (12), `followupsVoice.test.js` (12, including a full chain from dispatch to reports with only the providers mocked) |

**Deprecated, not deleted:** Exotel as the call carrier and ElevenLabs Agents as
the AI runtime. Both still work when selected; they are no longer the default.
**Removed:** nothing.

**A bug found and fixed on the way:** the live tool route
(`/hooks/tools/:tool`) copied only `when_text`, `date`, `time` and `reason` into
the tool's arguments. The member's `confirmed` was dropped, so through any live
agent a follow-up could never be booked even after a clear yes. The unit tests
called the handler directly and did not see it; a route-level test now covers it.

## 3. How an AI call runs

```
dispatch (Vercel)                          Plivo (India)                 voice service (Railway)
placeJob -> voice.startCall -> POST Call/ ->  rings the member
                                           answered -> GET /hooks/plivo/answer?j=<token>&m=agent
                     <Stream bidirectional keepCallAlive mulaw 8k>wss://voice/stream?j=<token></Stream>
                                           opens the WebSocket --------->  verify Plivo V3 signature, seat free
                                                                           POST /hooks/agent/voice/session (signed)
                                                                           <- prompt, greeting, voice, tools, limit
                                           <- playAudio (greeting) ------  Bulbul -> μ-law
member speaks -> media frames ------------------------------------------>  Saaras (VAD) -> transcript
                                                                           LLM turn (JSON) -> tool? -> POST /hooks/tools/...
                                           <- playAudio (reply) ---------  Bulbul -> μ-law
                                           ... goodbye, checkpoint played ->  DELETE Call/{uuid} (hang up)
                                                                           post-call analysis (LLM)
                                                                           POST /hooks/agent/voice (signed result)
hangup -> GET /hooks/plivo/hangup?j=<token>  (billed duration, Plivo's price)
```

The voice service never sees the member's phone number and has no database
access. The prompt, the greeting with the member's first name, the tools and the
analysis fields all come from Barbell for that one call.

**Per turn the LLM answers one small JSON object:** `{"say", "tool", "end",
"intent"}`. A tool is run by Barbell through the existing tool endpoint; its
answer goes back to the model as a `[tool]` message (two tool hops per turn at
most). The backend still decides every booking: `schedule_callback` without the
member's `confirmed` returns an offer, never a booking.

**Safeguards inside a call:**

| Situation | Behaviour |
|---|---|
| Member talks over the AI | `clearAudio` stops the AI's audio (barge-in) |
| Member silent 12 s after the AI finished | "Are you still there?" once, then a goodbye; reported as incomplete, never successful |
| The call nears the agent's limit (1-5 min) | A closing line 12 s before, hard end at the limit |
| LLM fails or times out (4 s) | "Sorry, could you say that again?"; a second failure creates a staff call back and ends politely, promising nothing |
| STT fails | Two reconnects with the last 2 s of audio replayed; then a staff call back is booked **before** the member hears "someone from the gym will call you back" |
| TTS fails | 8 s timeout, one retry per sentence; then a staff call back is booked (unless it was the goodbye) and the stream closes so Plivo's own apology plays |
| "Stop calling me" / wrong number | The tool records it; the call ends after the AI's next line even if the model forgets to |
| The stream dies, or the session is refused | Plivo plays a short apology that promises nothing (its own free TTS) and hangs up; only endings after a goodbye are hung up by the service itself |
| Voicemail | By default the AI greets it and ends on silence (about ₹0.84). `PLIVO_MACHINE_DETECTION=hangup` hangs up on machines instead, but detection can delay the greeting for real people, so it is opt-in |
| Deploy during calls | No new streams; live calls finish; stragglers get a closing line before the platform's deadline |

**What each call reports:** transcript, the model's reported intent, the post-call
analysis (outcome, reason, renewal interest, open question, objection,
understood), STT seconds (Sarvam's billed `audio_duration_s` when sent),
TTS characters actually sent to Sarvam (cached lines count 0), LLM input and
output tokens, the model id, and response-time percentiles.

## 4. Prerecorded calls on Plivo (stages 1-2)

The engine makes the audio exactly as before (the owner's recording between the
fixed notice and the keypad menu, one file, cached), stores it on the job, then
places the call. On answer, `/hooks/plivo/answer` returns:

```xml
<Response>
  <GetInput action=".../hooks/plivo/digits?j=..." method="GET" inputType="dtmf" numDigits="1"
            digitEndTimeout="5" executionTimeout="<message length + 6 s>" redirect="true">
    <Play>.../api/followups/audio/<main>.wav?t=...</Play>
  </GetInput>
  <GetInput ... executionTimeout="8"><Play>.../<menu>.wav</Play></GetInput>
</Response>
```

A key goes to `/hooks/plivo/digits`, which records it (1 a person, 2 on it, 9
stop) and plays the matching thank-you line. `/hooks/plivo/hangup` settles the
call: status, seconds, the gym's minutes, our pulse-based estimate and Plivo's own
`TotalCost`, once. **No speech-to-text and no LLM are ever involved.** Speech is
generated only the first time a gym's notice and menu are needed; every later call
reuses them (the test checks the second call generates 0 characters).

## 5. Security

| Concern | How |
|---|---|
| Plivo callbacks | GET with our signed job token **and** `X-Plivo-Signature-V3` (HMAC-SHA256 with the auth token over the sorted URL and nonce, as in Plivo's SDK). `PLIVO_SIGNATURE_MODE=log` exists only to diagnose the first test call |
| A callback for another call | Refused unless its `CallUUID`/`RequestUUID` matches the job |
| Voice service ↔ Barbell | Session and result bodies signed with `FOLLOWUP_VOICE_TOKEN`; tools use the existing tool key plus the job token |
| A forged stream URL | The socket opens, but Barbell refuses the session for an unknown, finished or non-AI job; nothing is said |
| Tenant isolation | The job token fixes the gym and member; the voice service holds no gym data between calls; RLS unchanged |
| Secrets | Server-side only; diagnostics are booleans and setting names; metrics need a token and contain no secret |
| Personal data in logs | The voice service logs job ids, timings and reasons, never phone numbers or what was said |
| Load and abuse | Seats per replica (`VOICE_MAX_SESSIONS`), a platform cap on AI calls in progress, message size limits, hook rate limits |
| Paid AI by accident | `chatRaw()` keeps the app's zero-cost gate: a paid LLM needs `ALLOW_PAID_AI=true` |

## 6. Configuration

See [AI_COMMUNICATION_PROVIDER_SETUP.md](AI_COMMUNICATION_PROVIDER_SETUP.md) for
every variable, where it goes (Vercel or Railway) and the order of setup.

## 7. Limitations (honest list)

- **Not tried against live accounts.** Field names and protocols follow Plivo's and
  Sarvam's documentation read on 15 November 2026. The first owner test call is
  where they are proven.
- **Plivo's V3 signature** is implemented from Plivo's own SDK; if the first test
  call is refused with 403, set `PLIVO_SIGNATURE_MODE=log` for that test and report it.
- **India media anchoring for audio streams** is documented by Plivo for SIP, not
  for streams. The first test call checks for hangup code 4590; if Plivo requires an
  India-hosted stream endpoint, the same service moves to a Mumbai host.
- **TTS is Bulbul REST per sentence**, not streaming. Simpler and verified by the
  existing adapter; streaming TTS would shave a few hundred milliseconds and can be
  added inside `tts.js` later.
- **Latency is estimated, not measured** until `npm run voice:bench` runs on
  Railway staging with real keys.
- **Language switching** sets Saaras to `auto` detection and lets the prompt switch;
  the AI's voice language follows the agent's language.
- **DND / NCPR, number series and auto-dialler rules** are not software problems; see
  the setup guide's compliance checklist. Real member calling stays off until they
  are answered.
