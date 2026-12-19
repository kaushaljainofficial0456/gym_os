# Provider migration audit: Exotel + ElevenLabs → Plivo + Sarvam + a configurable LLM

Phase A of the provider migration: audit and plan (written before any code
changed). **Built since:** see
[AI_COMMUNICATION_PLIVO_SARVAM_IMPLEMENTATION.md](AI_COMMUNICATION_PLIVO_SARVAM_IMPLEMENTATION.md). Audited
15 November 2026 on `feat/ai-communication` (2.0 at `c7a3889` plus the
uncommitted renewal workflow described in
[AI_COMMUNICATION_SUBSCRIPTION_CALLING_IMPLEMENTATION.md](AI_COMMUNICATION_SUBSCRIPTION_CALLING_IMPLEMENTATION.md)).
Provider facts below come from the providers' own documentation and price pages,
read on 15 November 2026; each is linked.

## 1. Summary

- **Most of the system is provider-neutral already.** Scheduling, the four
  renewal stages, consent, call-backs, idempotency, settlement, summaries, the
  owner and founder screens and RLS all sit behind five provider interfaces in
  `providers/index.js`. None of that logic changes.
- **Sarvam Bulbul TTS is already integrated** (`providers/sarvam.js`, `bulbul:v3`,
  8 kHz WAV). It is today's "Standard" voice tier.
- **Prerecorded calls (stages 1-2) migrate cleanly** to Plivo: they are request /
  response (an answer URL that returns what to play, a keypad action, a hangup
  callback). That fits the existing serverless backend.
- **The interactive AI call (stages 3-4) is the real change.** Today ElevenLabs
  runs the whole conversation (speech recognition, model, speech) and calls our
  server tools. With Plivo + Sarvam + an LLM, **Barbell must run the
  conversation loop itself**, over Plivo's bidirectional audio stream, which is a
  **WebSocket held open for the whole call**. The backend is one Vercel serverless
  function in Singapore. Where that WebSocket runs is the one decision I need
  from you before building (section 5).
- **The cost case holds on official prices:** an answered AI call drops from
  about ₹22 (ElevenLabs advanced) to about ₹3.50 (section 7).

## 2. Provider dependency map

| Module | Depends on | What changes |
|---|---|---|
| `providers/index.js` (registry) | `telephony()`, `sms()`, `whatsapp()` hard-wired to Exotel; conversation registry {elevenlabs, http, test} | Choose telephony by setting (`exotel` or `plivo`); add a `plivo` conversation runtime. SMS/WhatsApp unchanged |
| `config.js` `setupStatus()` | "live" requires `FOLLOWUP_PROVIDER=exotel` + Exotel keys + a speech key | Generalise: live = chosen telephony configured + speech + public URL; AI calls also need the voice runtime |
| `providers/exotel.js` | Exotel calls into an App Bazaar flow, Gather/Passthru, status, Call Details, SMS, WhatsApp | **Kept** (SMS, WhatsApp, and calls as a fallback). Not deleted |
| `providers/elevenlabs.js` | Premium voices; ElevenLabs Agents over Exotel | **Kept, no longer the default** for AI calls |
| `providers/sarvam.js` | Bulbul TTS (REST) | Reused as is for prerecorded audio; a streaming TTS call and the Saaras STT client are added beside it |
| `providers/http.js` | Self-hosted speech/agent contract | Unchanged |
| `routes/followups.js` | `/hooks/exotel/{gather,keypress,status,sms,whatsapp}`, `/hooks/elevenlabs`, `/hooks/agent/:p`, `/hooks/tools/:tool` | Add `/hooks/plivo/{answer,digits,hangup}` (Plivo XML). Existing hooks untouched |
| `engine.js` `placeJob` | Builds Exotel flow audio; `line.agentPhoneId` for ElevenLabs; Exotel status URL | Calls `telephony.placeMessageCall` with provider-neutral URLs; AI calls go through the conversation interface as now |
| `engine.js` `reconcileCall` | `telephony.fetchCall` | Works unchanged once Plivo implements `fetchCall` (Call Detail API) |
| `numbers.js` | `EXOTEL_CALLER_ID` platform line; `agent_phone_id` (ElevenLabs) | Platform line from the chosen telephony's env; `agent_phone_id` unused by Plivo |
| `followup_numbers.provider` | Default `'exotel'` | New lines recorded as `'plivo'`; no schema change |
| `wallet.js` price book | Telephony ₹1.20/min, pulse 60; voice tiers by speech provider; agent tiers `elevenlabs`/`http` | Add STT per minute, LLM per million tokens, number rental; a `plivo` agent tier; pulse 30 |
| `usageReport.js`, admin `Communication.jsx` | Labels say Exotel/ElevenLabs; webhook URL list | Provider-neutral labels; Plivo URLs in the setup list |
| `admin/CommunicationGym.jsx` | "ElevenLabs phone id" field on numbers | Hidden when the line is a Plivo line |
| `index.js` (Express) | Raw-body routes for ElevenLabs/agent hooks | Plivo posts forms; already parsed for `/hooks` |
| `services/intelligence/aiProvider.js` | Shared LLM adapter (OpenAI, Gemini, Groq, OpenRouter, Ollama); single prompt in, text out; no token usage | Add a multi-turn `chat()` that returns usage, and Sarvam's OpenAI-compatible chat as a provider. Existing callers unchanged |
| Tests | 72 references to Exotel/ElevenLabs shapes in `followupsHardening.test.js` (contracts) | Kept (those adapters stay); Plivo and Sarvam contract tests added |
| `.env.example`, docs | Exotel/ElevenLabs setup | Plivo/Sarvam/LLM sections added |

No other telephony, STT or TTS provider is used anywhere else in the repository.

## 3. The four-stage workflow: verified, and provider-neutral

All of these were re-run this session (2,187 backend tests on SQLite, 143
follow-up tests on PostgreSQL 17; `followupsRenewal.test.js` covers the stages).

| Guarantee | Where it lives | Depends on a provider? |
|---|---|---|
| Stage 1/2 only on day 7/5; stage 3 only on day +1 if unrenewed | `schedule.dueStep` (exact days), `engine.ruleForStep` | No |
| Renewal cancels pending calls of every stage | `engine.sendGate` re-derives the situation at dispatch | No |
| Opt-out stops future calls and cancels follow-ups | `consent.evaluate`, `conversations.runTool('stop_calls')` | No |
| Follow-up only with the member's explicit yes | `runTool('schedule_callback')` requires `confirmed` | No (enforced on the server, whatever the model says) |
| Finite follow-ups | `max_followups` per renewal situation | No |
| No duplicate calls / webhooks | `dedupe_key` unique, ledger unique per job, call-back claims | No |
| Calling hours, retries, spending limit | `inCallingHours`, `per_day`/`gap_hours`, spend checks in planning and call-backs | No |
| History, intents, summaries | `followup_jobs`, `followup_conversations`, `closeConversation` | No |

**One provider-specific detail in stages 1-2:** the fixed opening notice and the
keypad menu around the owner's recording are synthesised **once per gym and
voice** with TTS and cached (`followup_audio`); after that a reminder call uses no
TTS at all. No STT and no LLM are ever involved. This stays as it is.

## 4. What the new providers can do (official documentation)

### Plivo

| Need | Finding |
|---|---|
| Outbound call | `POST /v1/Account/{auth_id}/Call/` with `from`, `to`, `answer_url`; optional `hangup_url`, `ring_url`, `fallback_url`, `time_limit`, `ring_timeout`, `machine_detection` (`true`/`hangup`). The response has `request_uuid`; the `CallUUID` arrives in callbacks ([Make a call](https://www.plivo.com/docs/voice/api/call/make-a-call)) |
| Prerecorded + keypad | Plivo XML returned by our `answer_url`: play the cached audio and collect one key, then play the thank-you line (replaces the Exotel Gather flow) |
| Duration and cost | Read from the Call Detail record (`call_duration`, `bill_duration`, `total_amount`); the make-a-call page does not promise them in the hangup callback, so `fetchCall` reconciles exactly as it does for Exotel today |
| Callback security | `X-Plivo-Signature-V3` (+ nonce): HMAC-SHA256 with the auth token over URL, POST params and nonce ([signature validation](https://www.plivo.com/docs/voice/concepts/signature-validation)). Our own signed job token in each URL stays as a second check |
| Duplicates | Plivo may send the same callback more than once; use `CallUUID` as the idempotency key ([callbacks](https://www.plivo.com/docs/voice/concepts/callbacks)). The engine is already idempotent per job |
| Real-time audio for AI | `<Stream bidirectional="true">`: a WebSocket that receives 20 ms frames (`media`, base64) and accepts `playAudio`, `checkpoint`, `clearAudio` (barge-in). Formats: `audio/x-mulaw;rate=8000` (recommended), `audio/x-l16;rate=8000/16000/24000`. 64 KB per message, about 60 s of queued audio, one stream per call. The WebSocket handshake is signed with V3 headers ([Stream XML](https://www.plivo.com/docs/voice/xml/audio-streaming), [protocol](https://docs.plivo.com/docs/voice-agents/audio-streaming/concepts/audio-streaming-reference), [guide](https://www.plivo.com/docs/voice-agents/audio-streaming/concepts/audio-streaming-guide)) |
| India | India-registered business, INR account, KYC (COI/Udyam/GST); India numbers only in an **India data-region** organisation (cannot be changed later); `from` must be a rented number whose compliance application is **accepted**; UCC complaints suspend it. For SIP, "TRAI regulations require voice traffic for India calls to be anchored on servers located in India" (hangup 4590). **Not stated for Audio Streaming**: whether our WebSocket server must also be in India ([calling in India](https://www.plivo.com/docs/voice-agents/sip-trunking/deploy/calling-in-india), [India regulations](https://support.plivo.com/hc/en-us/articles/45875255505305-Requirements-for-Sending-SMS-and-Calls-to-India)) |
| Price (official, India) | ₹0.38/min outbound, **30-second pulse**, number ₹200/month, audio streaming included, machine detection ₹0; Plivo's own speech recognition ₹1.70 per 15 s (not used) ([pricing](https://www.plivo.com/voice/pricing/in/)) |

### Sarvam

| Need | Finding |
|---|---|
| STT, real time | `wss://api.sarvam.ai/speech-to-text-realtime/ws`, header `api-subscription-key`; models `saaras:v3-realtime` (default) or `saaras:v4`; **`encoding=mulaw`, `sample_rate=8000` accepted**, so Plivo's audio goes in unconverted; voice-activity endpointing (`vad.speech_end`, `silence_duration_ms` default 500) then `transcript.final`; `session.end` reports billed `audio_duration_s`; 22 Indian languages plus English and `auto` ([realtime STT](https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/realtime-streaming)) |
| TTS | Bulbul REST already in use; WebSocket and HTTP streaming exist at 8000 Hz. The docs **disagree** on whether streaming can emit μ-law directly, so the plan requests 8 kHz PCM and converts to μ-law in our code (G.711, a few lines, no dependency) ([streaming TTS](https://docs.sarvam.ai/api-reference-docs/api-guides-tutorials/text-to-speech/streaming-api/web-socket), [Bulbul](https://docs.sarvam.ai/api/getting-started/models/bulbul)) |
| LLM (option) | Chat Completions, OpenAI-compatible at `/v2/chat/completions`, usage returned; `sarvam-105b` and `sarvam-105b-conversations` (tuned for voice agents). The changelog and model pages list different models: check `GET /v2/models` with the key ([chat](https://docs.sarvam.ai/api/api-guides-tutorials/chat-completion/overview)) |
| Price (official) | STT real time ₹0.49/min; TTS Bulbul V3 ₹3.00 and Bulbul V4 Flash ₹2.00 per 1,000 characters; Sarvam 105B ₹15 input / ₹60 output per million tokens; ₹100 free credits on a new account ([pricing](https://www.sarvam.ai/api-pricing)) |

Name note: the brief says "Saaras for STT". In Sarvam's current API, `saaras:v3-realtime`
and `saaras:v4` are the real-time transcription models (`mode=transcribe`); the
older `saarika` name is legacy.

## 5. The conflict: where the AI call's audio loop runs

Plivo streams the call's audio over one WebSocket for the **whole call** (up to
the agent's limit, 1-5 minutes). The current backend is a single Vercel
serverless function (`api/index.js`, region `sin1` Singapore).

| Option | How | For | Against |
|---|---|---|---|
| **A. Vercel WebSocket (beta)** | A second function in the same project (`api/voice.js`) | No new hosting; same code, secrets and database | Public **beta** since June 2026; each connection closes at the function's max duration (Hobby 300 s, Pro up to 800 s); region is Singapore unless changed; unknown whether Plivo accepts a non-India stream endpoint for India calls |
| **B. A small always-on Node process in Mumbai** | The same module started as `node backend/src/voiceServer.js` on a VM/container in India | Stable, no duration cap, lowest latency, satisfies India anchoring if Plivo requires it | A new host to pay for and run (likely ₹500-1,500/month) |
| **C. No streaming (turn-based)** | Plivo records each reply (`<Record>`), we transcribe the file with Sarvam batch STT, run the LLM, reply with `<Play>` of Bulbul audio, all over ordinary HTTP on today's Vercel | Works on today's deployment; no WebSocket | 3-5 s of silence per turn and no interruption; recordings of member speech held at Plivo until deleted |

**Recommendation: build the loop once, as a module that both A and B can host,
and start the pilot on B in Mumbai** (or on A if Plivo confirms India-hosted
endpoints are not required and the Vercel plan is Pro). C is a fallback only:
the pauses would make a renewal call feel broken. B needs a paid host, so I will
not create one: you choose and set it up.

Either way it is **one** conversation runtime that plugs into the existing
CONVERSATION interface, not a second engine: planning, consent, tools, outcomes,
summaries and billing stay in the backend and are called in-process.

**Decision (15 November 2026): option B on Railway.** Railway has no India
region, so the service runs in Singapore, next to Vercel `sin1`, about 63 ms from
Sarvam and Plivo in Mumbai. The service has no database access and reaches the
backend only through signed endpoints (a per-call session fetch, the existing
tool hooks and the existing result hook). Design, deployment plan, latency
budget and hosting cost:
[AI_COMMUNICATION_ARCHITECTURE.md, "Provider stack 3.0"](AI_COMMUNICATION_ARCHITECTURE.md).

## 6. Proposed design (smallest reliable change)

```
tick → planOrg → dispatchOrg → placeJob ─┬─ stage 1/2: telephony.placeMessageCall (Plivo)
                                         │     answer_url → XML: play cached audio + collect a key
                                         │     hangup_url / Call Detail → applyCallStatus (as today)
                                         └─ stage 3/4: conversation('plivo').startCall
                                               Plivo call → answer_url → <Stream bidirectional>
                                               voice runtime (WebSocket):
                                                 μ-law in → Sarvam Saaras (VAD) → transcript
                                                 → LLM turn (JSON: reply, intent, action)
                                                 → action validated by conversations.runTool (consent gate)
                                                 → Bulbul (8 kHz PCM → μ-law) → playAudio (clearAudio on barge-in)
                                               end → applyAgentResult (outcome, summary, transcript, usage)
```

| Piece | Change | Files |
|---|---|---|
| Telephony | New Plivo adapter implementing the existing TELEPHONY interface (`placeMessageCall`, `parseCallStatus`, `fetchCall`, `parseDigits`) plus V3 signature check; `telephony()` picks `FOLLOWUP_TELEPHONY` | `providers/plivo.js` (new), `providers/index.js`, `routes/followups.js` (3 hooks), `config.js` |
| Voice runtime | Session state machine, Sarvam STT client, streaming Bulbul, G.711 μ-law, LLM turn, in-process tools; implements CONVERSATION (`upsertAgent` keeps the prompt locally, `startCall` places the Plivo call) | `services/followups/voice/*.js` (new), `providers/index.js` |
| WebSocket entry | Thin: verifies Plivo's signature and our signed job token, hands the socket to the session | `api/voice.js` (option A) and/or `backend/src/voiceServer.js` (option B) |
| LLM | `chat(messages, { json, maxTokens, timeoutMs }) → { text, usage }` on the existing adapter; Sarvam as a provider; model and limits from env | `services/intelligence/aiProvider.js` |
| Prompt | Reuse `studio.agentPrompt` and the tool rules; ask for a small JSON per turn (`say`, `intent`, `action`, `when_text`, `confirmed`) | `studio.js` (one function added) |
| Cost | Price book: `stt_per_min`, `llm_in_per_1m`, `llm_out_per_1m`, `number_per_month`, pulse 30; jobs: `stt_secs`, `llm_input_tokens`, `llm_output_tokens` (nullable); `jobCost` per stage and provider | `wallet.js`, `schema.sql`, `followupsUpgrade.js`, `usageReport.js`, `routes/followups.js` (usage summary) |
| Screens | Provider-neutral labels, Plivo webhook URLs and diagnostics (present/absent, never values); no new owner screens | admin `Communication.jsx`, `CommunicationGym.jsx`; owner screens unchanged |
| Tests | Plivo contract and signature; XML; voice session with fake Plivo, Sarvam and LLM sockets (no network); μ-law round trip; LLM JSON, timeout, token cap; consent and DO_NOT_CALL through the voice path; cost maths; 600 members and multi-gym isolation (existing) | `backend/test/followupsPlivo*.test.js` (new) |

**Retained:** every engine, schedule, consent, call-back, conversation, wallet and
screen module; the Exotel and ElevenLabs adapters (fallback; ElevenLabs premium
voices). **Deprecated, not deleted:** Exotel as the call provider, ElevenLabs
Agents as the default AI runtime. **Removed:** nothing.

**Database:** additive, nullable columns only; no RLS change. The production
SQL file is regenerated by the same generator.

### Configuration (proposed names, following the repo's conventions)

| Variable | Purpose |
|---|---|
| `FOLLOWUP_TELEPHONY` | `plivo` or `exotel` (replaces the role `FOLLOWUP_PROVIDER` plays for calls; that variable keeps working for SMS/WhatsApp) |
| `PLIVO_AUTH_ID`, `PLIVO_AUTH_TOKEN` | Plivo's own names for the credentials (server-side only) |
| `PLIVO_CALLER_ID` | The platform's rented Indian number, for gyms without their own |
| `FOLLOWUP_VOICE_WS_URL` | `wss://` address of the voice runtime that Plivo streams to |
| `SARVAM_API_KEY`, `SARVAM_TTS_MODEL` | Existing |
| `SARVAM_STT_MODEL` | `saaras:v3-realtime` by default |
| `FOLLOWUP_LLM_PROVIDER`, `FOLLOWUP_LLM_MODEL` | For the voice agent only, so food AI and the coach keep their own settings |
| `FOLLOWUP_LLM_MAX_TOKENS`, `FOLLOWUP_LLM_TIMEOUT_MS` | Per-turn caps (defaults 150 and 4,000) |

Diagnostics show each as "set / not set" only. Startup does not fail when they
are missing: AI Communication stays in test mode (development) or off
(production), as today.

## 7. Cost (official list prices, 15 November 2026)

| Item | Official price | Status |
|---|---|---|
| Plivo outbound, India | ₹0.38/min, 30 s pulse | official list price |
| Plivo number | ₹200/month | official list price |
| Sarvam STT (real time) | ₹0.49/min | official, pay-as-you-go |
| Sarvam TTS Bulbul V3 / V4 Flash | ₹3.00 / ₹2.00 per 1,000 chars | official, pay-as-you-go |
| LLM, Sarvam 105B | ₹15 in / ₹60 out per 1M tokens | official; other providers configurable |
| Negotiated rates | none known | ask both providers |

Your planning figures (₹0.38, ₹0.49, ₹3 per 1,000) **match** today's official
list prices; the 30-second pulse is new information.

**One answered AI call** (95 s, about 600 characters spoken by the AI, 6 turns of
about 1,200 input and 80 output tokens): telephony 4 pulses ₹0.76 + STT about
1.6 min ₹0.78 + TTS ₹1.80 (V3) or ₹1.20 (V4 Flash) + LLM ₹0.14 = **about ₹3.50**
(₹2.90 with V4 Flash), against ₹22.47 on the ElevenLabs advanced tier.

**Per 100 memberships ending** (same assumptions as the renewal cost model: 60%
answer, 40 s reminders, 30% renew between reminders, half still unrenewed after,
1 in 5 answered AI calls books a follow-up): reminders 102 min × ₹0.38 = ₹38.8;
34 answered AI calls × ₹3.48 = ₹118.3; **about ₹157**, plus a 5% infrastructure
share.

**500-member gym:** the count that matters is memberships ending per month.

| Endings per month | Calls cost | + own number | Total |
|---|---|---|---|
| 170 (quarterly plans) | ₹267 | ₹200 | **₹467** |
| 280 | ₹440 | ₹200 | **₹640** |
| 500 (monthly plans) | ₹785 | ₹200 | **₹985** |

So the ₹650 target holds up to about 280 endings a month on these assumptions
(a gym without its own number uses the platform line and saves the ₹200). The
voice-runtime host (option B) is a platform cost shared by all gyms, not per gym.

## 8. India compliance (not resolved by software)

| Requirement | Status | Who resolves it |
|---|---|---|
| Plivo India KYC, INR account, India data region, accepted number compliance | Needed before any call | You, with Plivo |
| Media anchored in India (confirmed for SIP; unconfirmed for Audio Streaming) | Open question | Plivo (decides option A vs B) |
| Number series: TRAI's July 2026 release mandates 140-series for **promotional** calls; 1600-series is limited to BFSI and government. Which series and registration a gym's **service** reminders to its own consenting members need is not clear from TRAI's material | Open question | Plivo + legal review |
| Explicit consent; no cold calls; DND/NCPR | The app records consent per member and channel and never calls without it; DND is **not** checked | Legal review; Plivo on scrubbing |
| Auto-dialer / robocall notification to the access provider | Reported by secondary sources only; not verified against the regulation text | Legal review |
| AI disclosure, opt-out | Built in ("this is an automated call", press 9 / "stop calling me") | Done |

Real member calling stays off until these are answered. Test calls go only to
the owner's own phone.

## 9. Questions to put to the providers

**Plivo:** (1) Must the Audio Streaming WebSocket endpoint be hosted in India for
India-domestic calls (hangup 4590)? (2) Which number series and registration for
automated **service** calls by a gym to members who opted in? (3) Is the 30 s
pulse with no minimum, and is answering-machine detection free on India routes?
(4) Concurrent-call and streaming limits on a new India account. (5) Do hangup
callbacks carry `BillDuration`/`TotalCost` on India accounts?

**Sarvam:** (1) Can Bulbul streaming return 8 kHz μ-law directly? (2) Which chat
models are enabled for us (`sarvam-105b-conversations`?) and their latency. (3)
Rate limits and concurrent WebSocket sessions for STT and TTS on pay-as-you-go.
(4) Data retention for audio and text sent to the APIs.

## 10. Build phases after your go-ahead

| Phase | Work | Proof |
|---|---|---|
| B | Plivo telephony adapter, XML hooks, signatures, `fetchCall`; stages 1-2 on Plivo in test mode | contract tests with stubbed `fetch`; renewal tests unchanged |
| C | Sarvam STT client, streaming TTS, μ-law | fake-socket tests; audio round trip |
| D | LLM `chat()` with usage; Sarvam provider; turn JSON | stubbed provider tests: intents, timeout, token cap |
| E | Voice runtime wired to CONVERSATION; stages 3-4 on it | simulated end-to-end call with fake Plivo/Sarvam/LLM; consent and DO_NOT_CALL through the voice path |
| F | Cost fields, price book, usage by stage and provider; security review | cost and isolation tests |
| G | Full regression, the remaining four docs, setup and first-call guide | test report |

No real calls, no purchases, no deployment, no production migration at any phase.
