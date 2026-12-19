# Plivo + Sarvam + the voice service: setup

Everything an operator does to take AI Communication live on the new stack, in
order. What was built is in
[AI_COMMUNICATION_PLIVO_SARVAM_IMPLEMENTATION.md](AI_COMMUNICATION_PLIVO_SARVAM_IMPLEMENTATION.md).

Nothing in this guide is done for you: each account costs money or needs your
company's documents. Never paste a key into chat; put it straight into the
provider's or the host's settings.

## 1. Accounts (prerequisites)

| Account | What to do | Why |
|---|---|---|
| **Plivo** | Sign up choosing the **India data region** (it cannot be changed later), INR billing. Complete KYC as an India-registered business (Certificate of Incorporation or Udyam, plus GST or business PAN, per Plivo's current list). Rent one Indian number and get its **compliance application accepted**. | Plivo calls Indian numbers only from India-region accounts, from a rented number with accepted compliance |
| **Sarvam** | Create an API key (new accounts get ₹100 of credit). | Saaras (STT), Bulbul (TTS), and optionally the LLM |
| **LLM** (if not Sarvam) | A key for Gemini, Groq, OpenAI or OpenRouter. | The AI's turns; configurable |
| **Railway** | A project on the Hobby plan ($5/month incl. $5 usage) to start. | The voice service |

Ask Plivo in writing before the first member call: (1) whether an audio-stream
endpoint outside India (Singapore) is accepted for India-domestic calls (hangup
code 4590); (2) which number series and registration apply to automated service
calls by a gym to members who opted in; (3) concurrent-call limits on a new account.

## 2. The voice service on Railway

1. New service from this repository. **Root directory:** `backend`. **Start
   command:** `node src/voiceServer.js` (not `npm start`: npm swallows the shutdown
   signal). Node 22. Railway's builder installs `backend/package.json`.
2. **Region:** Southeast Asia (Singapore), `asia-southeast1-eqsg3a`.
3. **Replicas:** 1. **Health check path:** `/healthz` (Railway uses it at deploy
   time only).
4. **Draining:** set `RAILWAY_DEPLOYMENT_DRAINING_SECONDS=360` (the default 0 cuts
   live calls on every deploy). Overlap: about 30 s.
5. **Networking:** generate a public domain. Its `wss://` form is the service's
   address, for example `wss://barbell-voice.up.railway.app`.
6. **Variables** (Railway → Variables):

| Variable | Value |
|---|---|
| `BARBELL_API_URL` | the Barbell app origin, e.g. `https://app.example` (shown in the console's Setup tab) |
| `VOICE_PUBLIC_URL` | this service's `wss://` address |
| `FOLLOWUP_VOICE_TOKEN` | a long random secret; the **same** value goes on Vercel |
| `PLIVO_AUTH_ID`, `PLIVO_AUTH_TOKEN` | from Plivo (checks Plivo's signature, hangs up its own call) |
| `SARVAM_API_KEY` | from Sarvam |
| `SARVAM_STT_MODEL` | `saaras:v3-realtime` (default) |
| `FOLLOWUP_LLM_PROVIDER` | `sarvam` (default), or `gemini`, `groq`, `openai`, `openrouter` |
| `FOLLOWUP_LLM_MODEL` | e.g. `sarvam-105b-conversations`; leave empty for the provider's default |
| the LLM provider's key | `SARVAM_API_KEY` (already set), or `GEMINI_API_KEY` / `GROQ_API_KEY` / `OPENAI_API_KEY` / `OPENROUTER_API_KEY` |
| `ALLOW_PAID_AI` | `true` (the app's guard against accidental paid AI) |
| `VOICE_MAX_SESSIONS` | `50` per replica to start |
| `VOICE_METRICS_TOKEN` | optional; defaults to `FOLLOWUP_VOICE_TOKEN` |

Optional tuning: `FOLLOWUP_LLM_MAX_TOKENS` (160), `FOLLOWUP_LLM_TIMEOUT_MS` (4000),
`SARVAM_STT_STREAM_TYPE` (`fast`), `SARVAM_STT_SILENCE_MS` (500),
`VOICE_SILENCE_SECS` (12), `PLIVO_SIGNATURE_MODE` (`enforce`).

On Vercel, `PLIVO_MACHINE_DETECTION=hangup` makes Plivo hang up on answering
machines for AI calls. It is off by default because detection can delay the
greeting for a real person; try it on the owner test calls before enabling.

7. Deploy, then open `https://<service>/readyz`. It shows `ready: true`, or the
   **names** of what is missing.

Railway's config-as-code file is deprecated (legacy until 1 December 2026), so these
settings live in the service's dashboard settings.

## 3. Barbell on Vercel

Add (Project → Settings → Environment Variables), then redeploy:

| Variable | Value |
|---|---|
| `FOLLOWUP_TELEPHONY` | `plivo` |
| `PLIVO_AUTH_ID`, `PLIVO_AUTH_TOKEN` | from Plivo |
| `PLIVO_CALLER_ID` | the rented Indian number in E.164 (`+91...`), for gyms without their own |
| `FOLLOWUP_VOICE_WS_URL` | the voice service's `wss://` address |
| `FOLLOWUP_VOICE_TOKEN` | the same secret as on Railway |
| `FOLLOWUP_AI_MAX_CONCURRENT` | total voice-service seats (replicas × `VOICE_MAX_SESSIONS`), e.g. `50` |
| `SARVAM_API_KEY`, `SARVAM_TTS_MODEL` | already used for prerecorded calls; keep |
| `PUBLIC_BASE_URL` | the app's `https://` origin (Plivo calls back here) |

Plivo needs **no webhook pasted into its console**: Barbell sends the answer and
hangup URLs with every call. Exotel settings stay for SMS and WhatsApp.

Before deploying the code, run the database migration
(`ai-communication-migration.sql`, as the database owner, after a Neon backup
branch); its verification row should read `24 | 22 | 22 | 1 | 2 | 5 | 3 | 1 | 24`.

## 4. Check it

Admin console → AI Communication → **Setup**:

- Mode **Live**; Calls **Plivo**; AI conversations **Barbell voice service (Plivo + Sarvam)**.
- **Voice service: Ready**, with seats shown.
- Platform caller line **Set (PLIVO_CALLER_ID)**.

**Price book** (console → AI Communication → Price book): the defaults are the
official list prices of 15 November 2026. Replace them with your contracted rates
when you have them (telephony per minute, billing pulse, STT per minute, LLM per
million tokens, number per month).

## 5. Measure latency (no phone call, a few rupees of credit)

From the Railway service's shell:

```bash
npm run voice:bench -- --yes --turns 10 --lang en
```

It makes test phrases with Bulbul, streams them to Saaras in real time like a
call, asks the LLM for a turn, and prints p50/p95 per step and the estimated reply
time. Repeat with `--lang hi` for Hindi.

## 6. The first real call: to your own phone

Only after section 4 is green and Plivo has answered the questions in section 1.

1. In Barbell, make sure **your own profile** has your mobile number (test calls
   only ever go to the owner's own phone).
2. AI Communication → **Voices & AI agents** → open the agent → **Test on my phone**.
3. Answer. You should hear the greeting with "Rahul" (the sample member) within
   about two seconds. Say "I'll renew next Wednesday": the AI should offer a
   reminder and, on your yes, say it would call (a test call books nothing).
   Say "stop calling me": it should apologise and end the call.
4. Check afterwards:
   - **Conversations**: the transcript, intent and summary.
   - **Railway logs**: `call_started` and `call_ended` with a reason, no errors.
     If the stream was refused with 403, Plivo's signature did not verify: set
     `PLIVO_SIGNATURE_MODE=log` on both Railway and Vercel, repeat, and report it.
   - **Plivo debug logs**: no hangup code **4590** (India anchoring). If there is
     one, Plivo requires an India-hosted stream endpoint: move the service to a
     Mumbai host with the same settings.
   - **Console usage report**: STT seconds, TTS characters and tokens recorded for
     the call; Plivo's own price once it reports it.
5. Prerecorded test call: there is no button for it yet. Ask me to add one, or call
   `POST /api/followups/test` with `channel: "call"` as the owner.

## 7. Before calling real members

- [ ] Plivo confirmed: stream hosting, number series and registration, limits.
- [ ] Legal review: consent wording, DND/NCPR treatment of service reminders,
      auto-dialler notification rules (TRAI's 2025 amendments).
- [ ] Owner test calls good in English and the gym's other language.
- [ ] Benchmark p95 reply time acceptable (aim: under about 2.5 s).
- [ ] Price book updated to contracted rates.
- [ ] One pilot gym, renewal workflow switched on, watched for a week.

## 8. Rolling back

- **Stop AI calls at once:** console → Platform switch → pause the AI conversation
  channel (or everything).
- **Back to Exotel/ElevenLabs:** set `FOLLOWUP_TELEPHONY=exotel` (with the Exotel
  settings) and `FOLLOWUP_AGENT_PROVIDER=elevenlabs`; redeploy; campaigns that use
  AI calls must then use the Advanced (ElevenLabs) tier. Nothing in the database changes.
- **The voice service misbehaves:** pause the AI conversation channel; lowering
  `FOLLOWUP_AI_MAX_CONCURRENT` only slows new AI calls down.
