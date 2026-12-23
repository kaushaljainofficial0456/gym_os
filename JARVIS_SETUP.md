# Jarvis: setup, deployment and free-tier limits

Jarvis is the gym owner's voice and text assistant at **/app/trainer/jarvis**. You can open it from three places:

- "Ask Jarvis" in the owner sidebar
- the barbell button in the phone top bar
- the Assistant group on More

The ⌘/Ctrl+J shortcut also opens it.

**Jarvis mode** is the hands-free way. It has one switch: "Jarvis mode" under Ask Jarvis in the sidebar, or the mic button in the phone top bar. Once on:
- Jarvis greets the owner and listens on every page of the app, including the Manager Portal pages.
- It acts only when the owner says "Jarvis", then the request, and then it speaks a summary of what it did.
- A small panel shows what it heard and its answer.
- Everything said goes into the same conversation history as the Jarvis page.

Out of the box it works with **no AI key and no cost**:

- **Planning:** a built-in rule parser turns requests into actions.
- **Listening and speaking:** the browser's own speech recognition and voice.

Everything else is optional.

> **Jarvis 2.0 adds no tables.** If the four tables below already exist on production (they came with Jarvis 1), deploying 2.0 needs no `db:init`. It also adds no services and no new dependencies.

## 1. Deploying (required once)

1. **Run the migration on production before this code goes live.** Jarvis adds six tables:
   - `jarvis_conversations`
   - `jarvis_messages`
   - `jarvis_runs`
   - `jarvis_audit`
   - `jarvis_memory` (what each owner taught Jarvis; under row security like the others)
   - `jarvis_answers` (answers to general questions, shared by every gym; holds no gym and no user)

   The production Vercel build runs `npm run db:check` and **fails** while they are missing. An operator runs:
   ```
   npm run db:init -- --target=production
   ```
   from a folder that has this code: an older checkout doesn't know these tables and leaves them out without an error. Without `DATABASE_URL`, `db:init` migrates the local SQLite file and still prints success. Preview deploys skip the check and would crash at runtime instead.
2. **Microphone.** `vercel.json` now sends `Permissions-Policy: microphone=(self)`; it was `microphone=()`, which blocked voice input on the live site. Nothing else is needed. Browsers still ask the owner for permission on first use.
3. Nothing else to configure. Jarvis is on by default for gym owners only.
4. **WhatsApp from Jarvis (optional; works without it).** "remind rahul about his plan expiry on whatsapp" works with no setup: Jarvis writes the message in the member's language and the owner taps **Send on WhatsApp**, which opens their own WhatsApp with it ready. For Jarvis to send it **from the gym's WhatsApp Business line** and simply say "Done", all of these are operator or owner steps, none done by this branch:
   - AI Communication live: `FOLLOWUP_PROVIDER=exotel`, the Exotel keys, a speech provider and an https `PUBLIC_BASE_URL` (see AI Communication's own setup). Without these, production is `off` and Jarvis offers the link.
   - The gym's WhatsApp sender (`whatsapp_from` in AI Communication settings, or `EXOTEL_WHATSAPP_FROM`).
   - **An approved WhatsApp template per purpose and language** (plan ending, payment due, missed visits, welcome), with its provider template name, in AI Communication → Templates. Meta approves templates; this cannot be skipped.
   - The gym confirms AI Communication's compliance checklist, and each member's WhatsApp consent is recorded (members can stop it any time).
   - WhatsApp capacity in the gym's wallet.
5. **The morning briefing on WhatsApp (optional; it is on the Jarvis page without it).** The owner turns it on by voice ("send me a morning briefing on WhatsApp at 8") or from the Jarvis page. To reach their WhatsApp:
   - **The cron tick.** An external scheduler calls `POST /api/followups/cron/tick` every 5 minutes with `Authorization: Bearer $CRON_SECRET` (the same tick as AI Communication's campaigns). Each tick sends the briefings that are due first (up to 10 seconds), then runs the campaigns. A briefing goes from its time until 3 hours after it, once a day.
   - **The owner's mobile number** on their own profile. It must not be the gym's WhatsApp line.
   - **AI Communication live** with the gym's sender and the compliance checklist accepted (as in step 4).
   - **WhatsApp's approval of the "Owner morning briefing" message** (purpose `owner_briefing`, category Utility, English and Hindi). The owner says "ask WhatsApp to approve my briefing", or taps the button in the briefing settings. Meta's review takes from minutes to a day.
   - WhatsApp capacity: one unit a day per owner.

   Until all of these hold, Jarvis says which one is missing, and the briefing stays on the Jarvis page. For tests only: `FOLLOWUP_TEST_WA_FAIL_RATE` (0–1, default 0.05) sets how often test mode's simulated WhatsApp fails.
6. **Jarvis mode needs Chrome, Edge or Safari with a microphone**, or `JARVIS_STT_*` for the other browsers (§3). An app's built-in browser (for example the Claude app's browser pane) has none: Jarvis mode says so and stops.

## 2. Switches (environment variables on the backend)

**The keys for production, where to get each and what it costs: JARVIS_GO_LIVE.md.**

| Variable | Default | What it does |
|---|---|---|
| `JARVIS_ENABLED` | `true` | `false` turns Jarvis off. It answers 503 `jarvis_disabled`, the page says so, and the rest of the app is untouched. |
| `JARVIS_LLM_PROVIDER` | `rules` | `rules` uses the built-in parser only. `ollama` uses a local model through the existing AI provider. `openai_compat` uses any OpenAI-compatible server (`JARVIS_LLM_BASE_URL`). Paid providers (`groq`, `gemini`, `openrouter`, `openai`) are refused unless `ALLOW_PAID_AI=true` and their key is set. |
| `JARVIS_LLM_MODE` | `fallback` | `fallback` asks the model only when the rules don't understand a request. `primary` asks the model first, and the rules still catch anything it fails on. |
| `JARVIS_LLM_BASE_URL`, `JARVIS_LLM_MODEL`, `JARVIS_LLM_KEY`, `JARVIS_LLM_TIMEOUT_MS` | — / — / — / 8000 | `JARVIS_LLM_MODEL` names the model for any provider. `JARVIS_LLM_BASE_URL` and `JARVIS_LLM_KEY` are for `openai_compat`; a non-local base URL counts as paid and needs `ALLOW_PAID_AI=true`. |
| `OLLAMA_BASE_URL`, `OLLAMA_MODEL` | `http://localhost:11434` / — | Where Ollama runs. With `JARVIS_LLM_PROVIDER=ollama`, Jarvis calls its `/api/chat` with a JSON schema of the owner's allowed actions. The model is `JARVIS_LLM_MODEL`, else `OLLAMA_MODEL`, else `qwen3:4b`. |
| `JARVIS_TALK_MODEL` | `qwen3:4b-instruct-2507-q4_K_M` | The model Jarvis talks with ("what is creatine", "why do members quit"). The default is a non-thinking chat model (2.5 GB in Ollama): about a second an answer on a laptop GPU. It also plans as well as `qwen3:4b` did (core 95/95 as fallback), so one model does both jobs and nothing swaps on a 6 GB GPU. A reasoning model such as `qwen3:4b` reasons before every answer (5–25 s). It is told the gym's name, a summary of the app and the owner's own notes, to answer in the owner's language, and never to invent facts about the gym. A model on this machine or network (Ollama, or a local OpenAI-compatible server) also gets about ten lines of the gym's totals from the dashboard, with no names, so "write a pep talk based on how we're doing" uses real numbers. A hosted model never gets them. It also writes on request: captions, announcements, a pep talk, a beginner's diet plan, with [brackets] where a detail it doesn't know goes. With no model at all, Jarvis still does small talk, app questions and gym-business advice from its own text. |
| `JARVIS_DAILY_MESSAGE_CAP` | 300 | Most reminders Jarvis sends for one gym in one gym-day, across all requests (10–5000). |
| `JARVIS_STT_URL`, `JARVIS_STT_KEY`, `JARVIS_STT_MODEL` | off / — / `whisper-1` | Optional server speech-to-text: an OpenAI-compatible `/audio/transcriptions` endpoint, such as whisper.cpp server or Speaches. Off means the browser does it. |
| `JARVIS_TTS_URL`, `JARVIS_TTS_KEY`, `JARVIS_TTS_MODEL`, `JARVIS_TTS_VOICE` | off / — / `kokoro` / `af_heart` | Optional server voice: an OpenAI-compatible `/audio/speech` endpoint, such as Kokoro-FastAPI. Use stock voices only, never cloned ones. |
| `JARVIS_TTS_PROVIDER`, `ELEVENLABS_API_KEY` | off / — | The premium voice (§2a). Both are needed: `JARVIS_TTS_PROVIDER=elevenlabs` is the explicit opt-in, and the key alone does nothing. When set, this takes priority over `JARVIS_TTS_URL`. |
| `ELEVENLABS_VOICE_ID`, `ELEVENLABS_MODEL` | Eric (`cjVigY5qzO86Huf0OWal`) / `eleven_flash_v2_5` | The default stock voice and the model. Eric is the voice ElevenLabs describes as made for agents; Flash v2.5 is its real-time model (about 0.1 s, speaks Hindi). Setting `ELEVENLABS_MODEL=eleven_v4_turbo` (the most expressive real-time model) is safe: if ElevenLabs refuses it for streaming (400/404/422), Jarvis drops it for the server's life and uses Flash, so no reply is lost. The owner picks from eight stock voices in Voice settings. |
| `JARVIS_TTS_DAILY_CHARS` | 20000 | Most characters one gym may have spoken by the premium voice in a day (500–2,000,000). Past the cap, the browser's voice takes over until tomorrow. |
| `JARVIS_MAX_STEPS` | 6 | Most steps one request may run. |
| `JARVIS_STEP_TIMEOUT_MS`, `JARVIS_TURN_BUDGET_MS` | 15000, 45000 | Time limit for one step, and for one whole request. |
| `JARVIS_CONFIRM_TTL_MIN` | 10 | How long a confirmation card stays valid. |
| `JARVIS_UNDO_WINDOW_MIN` | 15 | How long Undo stays available. |

The server's speech services are called only from the backend, and their keys never reach the browser or the model. A hosted OpenAI speech URL is refused unless `ALLOW_PAID_AI=true`.

## 2b. Making Jarvis sound and talk like a person

What decides how natural Jarvis sounds, from most to least important:

1. **The voice.**
   - The browser's built-in voices vary a lot:
     - **Microsoft Edge** has Microsoft's "Natural" neural voices, free and close to human.
     - **Chrome** has Google's voices, which are decent.
     - The desktop app's browser pane, and Chrome on some PCs, have only Windows' old voices (David, Zira, Ravi, Heera), and those are robotic.
   - Jarvis picks the best voice the browser has. When all it has are robotic ones, Voice settings says so.
   - For the most lifelike voice, add the premium voice (§2a), or a local Kokoro server through `JARVIS_TTS_URL`.
2. **Waiting.** Five things cut it:
   - The premium voice now streams, so playback starts on the first chunk, about 0.3 s in, instead of after the whole clip.
   - In Jarvis mode, a finished-sounding sentence is acted on 0.45 s after the owner stops. One that is plainly unfinished ("renew Rahul for…") gets more time.
   - The local model is loaded when Jarvis opens.
   - A slow answer gets a short "One moment." instead of silence.
   - For conversation, use a non-thinking model (`JARVIS_TALK_MODEL` above).
3. **What it says.** Spoken replies are written for the ear, separately from the screen:
   - dates as "December 14th";
   - no brackets or symbols;
   - phone numbers digit by digit;
   - long answers cut to a few sentences, ending "The rest is on your screen".

   The browser voice says each reply in as few pieces as it allows, because every break is an audible pause.

## 2a. The premium voice (ElevenLabs)

The browser's own voice is free. Its quality depends on the device:
- Microsoft Edge's "Natural" voices are close to human.
- Chrome's Google voices are good.
- Windows' older built-in voices (Microsoft David, Zira, Ravi…) sound robotic.

Jarvis now picks the most natural voice it can find, and marks natural voices with ★ in Voice settings. For one consistent, human-sounding voice on every device, turn on ElevenLabs.

To turn it on:
1. Get an API key from elevenlabs.io (Profile → API keys). Give it the **Text to Speech** permission; nothing else is needed.
2. On the **backend** deployment (Vercel → Project → Settings → Environment Variables), add:
   - `JARVIS_TTS_PROVIDER` = `elevenlabs`
   - `ELEVENLABS_API_KEY` = the key
3. Redeploy. Jarvis → More → Voice then says "Premium".

How it behaves:
- **Key.** The key stays on the server. The browser asks `/api/jarvis/tts`, which calls ElevenLabs and returns only the audio. No CSP change is needed, because the browser never contacts ElevenLabs.
- **Voices.** Stock ("premade") voices only. ElevenLabs lists these for conversation: Eric (the default), Chris, Jessica, Will, Roger and River; George and Daniel (British) are kept from before. Nothing is cloned, and no real person's or character's voice is imitated.
- **Sound.** Stability 0.45 and no style boost: a little less even than narration, which reads as speech, and no added delay.
- **Speed.** Replies are spoken in two parts: the first sentence on its own, then the rest. Jarvis starts talking while the rest is still being made.
- **Failures.** If ElevenLabs fails (bad key, credits used up, timeout), the server answers 503 and the browser's voice says the reply. The server is left alone for 3 minutes before it is tried again.
- **Cost.** It uses ElevenLabs credits, which are characters of speech; see your plan for the allowance. A reply is at most 900 characters. `JARVIS_TTS_DAILY_CHARS` caps each gym per day.
- **Privacy.** ElevenLabs receives the text of Jarvis's replies, which can include member names and amounts. It never receives microphone audio. Voice settings says this to the owner.

## 3. Free-tier limits

**Model:** none needed. With `rules`, Jarvis makes no outside calls, so there is no quota to run out of.

**Browser speech recognition:**
- Chrome and Edge send the audio to the browser maker's speech service. It is free and needs a connection.
- Safari uses on-device recognition where it can.
- Firefox has no recognition. Brave has it but blocks the service behind it. On an iPhone only Safari has it, with Dictation on. There the page says which browser to open, or offers typing.
- **With `JARVIS_STT_*` set, those browsers can hear too** (`frontend/src/pages/jarvis/clipEar.js`): the page listens for a sentence on the device and sends only that clip to `/api/jarvis/stt`. Every sentence said near the device is sent while it is on, not only the ones for Jarvis, and Voice settings says so. At most 15 a minute; it stops after 15 minutes without "Jarvis".
- **Tap to talk** captures one utterance per tap. Nothing listens in the background.
- **Jarvis mode** listens continuously while it's on, and only while it's on:
  - Chrome and Edge stream the microphone to their speech service for that whole time.
  - The wake word is checked on the device. Text without "Jarvis" is dropped and never reaches the server.
  - It pauses when the tab is hidden.
  - After a reload, it waits for one tap ("Resume") before listening again.
  - The switch and Voice settings say all of this.

**Browser voice:** built in, free, and works offline. Voices differ by device. The owner can mute replies, and the choice is remembered on that device.

**Jarvis's own rate limits** protect the gym's API from loops:
- chat: 30 requests a minute per owner
- confirm/stop/undo: 30 a minute
- reminders: 50 per request and 300 per gym per day (`JARVIS_DAILY_MESSAGE_CAP`)
- server speech: 20 a minute to listen (`/stt`), 90 a minute to speak (`/tts`, a reply is up to two requests)
- per gym: 600 a day

A refused request is a 429 with a plain message. It never signs the owner out.

**If you add a free hosted model**, its limits apply on top. Groq's free tier is about 30 requests a minute and needs `ALLOW_PAID_AI=true`, because it is an outside service. Jarvis uses the model only for requests the rules don't understand (in `fallback` mode), so normal use stays far below those limits.

## 4. What the owner sees

**Reads** run straight away. Each answer is labelled "From your records" or "Estimate" (a stated rule of thumb); tapping the label shows how it was worked out.

**Changes** run only after confirmation:
- **L2 (a record change):** confirm with the sheet's button, or by saying "yes".
- **L3 (money back, cancellations, deactivation, prices, financial settings, messages to two or more members):** the button only.

After each change the result is read back from the database and marked "Verified". Check-ins, notes, reactivation, unfreezing and some trainer moves can be undone for 15 minutes. Money is never reversed automatically; a refund is its own confirmed action.

**Activity** lists every attempt from the audit log, including the refused and cancelled ones.

**Questions about the app** ("how do I add a trainer?", "what is the Today page?", "can members pay online?", "plans kahan hain?") are answered from what each page really does, with an offer to open it. They need no model.

**Learning.** Jarvis learns each owner's own words, for that owner and gym only:
- a correction: "no, I meant pending payments";
- a pick from "did you mean…";
- a rephrase it then understood ("should I remember that 'collection' means this?");
- or teaching: "when I say collection, I mean pending payments", "jab main X bolun to Y".
Names and numbers are slots, so "rahul ka 2000 aa gaya" taught once also reads "amit ka 1500 aa gaya". Notes too: "remember that we open at 6" (given to the talk model). A learned phrase only changes how the words are read: any change it leads to waits for Confirm, and permissions are checked as always. **What Jarvis has learned** (Voice settings) lists it all, with Forget and Forget everything; "forget that" and "what have you learned" work by voice.

**Stop.** While a confirmed request runs, the orb and Esc stop it after the current step (`POST /api/jarvis/runs/:id/stop`). A bulk send checks every 5 messages. Finished steps stay done and are listed; the rest are marked "stopped".

**Voice settings** (the sliders button) are saved on the device:
- Jarvis mode on or off.
- Spoken replies on or off.
- The voice and its speed: the premium voice when the gym set one up, and a backup browser voice (★ = natural).
- A plain statement of where this browser sends audio, and what ElevenLabs receives.

**Jarvis mode, in use:**
- **"Jarvis, who owes money?"** The request is caught as it's said; about 0.75 s of quiet ends it. The panel shows what was heard, then the answer, and Jarvis speaks a summary.
- **Just "Jarvis".** Jarvis says "Yes?" and waits a few seconds for the request.
- **An open conversation.** After every reply Jarvis keeps listening for about 8 s (12 s after a question), so the owner just carries on: "who owes money?" … "remind them". No "Jarvis" needed. What is said in that window is sent as *not addressed*: anything that would change something waits for Confirm, and a sentence Jarvis doesn't understand gets no spoken reply (it was probably not meant for it). Switch: **Keep listening after I answer** in Voice settings. The name also works at the end ("show pending payments, Jarvis") and after hello/oye/arre.
- **Questions and confirmations.** After Jarvis asks something ("How did Kabir pay?") or asks to confirm, it listens for the answer without needing its name. "Yes" or "no" works for L2 changes; L3 still needs the Confirm button.
- **While Jarvis talks:**
  - "Jarvis, stop" (or cancel / quiet / wait) cuts it off.
  - A new "Jarvis, …" request cuts in and runs, unless what was heard matches what Jarvis is saying. That means its own voice coming back through the speakers can't trigger anything.
- **While a request runs,** only "Jarvis, stop" counts.
- **Voice commands handled on the device:**
  - "Jarvis, go to sleep" (or turn off / stop listening / goodbye)
  - "repeat that"
  - "mute" / "unmute"
  - "slower" / "faster"
  - "open the chat"
- **Navigation.** "Jarvis, open payments" goes there, and Jarvis keeps listening on the new page.
- **Leaving.** Signing out, or leaving the owner's workspace, turns the mode off.
- **Browsers.** Chrome, Edge and Safari. Firefox has no speech recognition, so the switch is disabled there and says why. On Android, Chrome may play its own short tone each time listening restarts, which happens every minute or so; that tone is the phone's, not Jarvis's. Headphones work best: no echo at all.

## 4a. Scoring the planner

`cd backend && npm run eval:jarvis` scores the built-in rules on 95 labelled owner requests in `src/services/jarvis/evalset.js` (currently 95/95). Only plans are made; nothing is run. Options:

- `--brain rules|trained|model|hybrid`:
  - `rules`: the rules alone (default);
  - `trained`: the rules plus the trained tier, with no model (what production does with no model configured);
  - `model`: the model alone;
  - `hybrid`: the rules with the model as fallback (what `JARVIS_LLM_MODE=fallback` does).
  - `--model` is short for `--brain model`.
- `--set core|unseen|batch3|batch4|all`:
  - `core`: the 95 labelled requests (default);
  - `unseen`: batches 1–4 together;
  - `batch3`, `batch4`: one batch each;
  - `all`: everything.
- Every set has now been used to fix misses. Before fixing anything against a new set, score it first and record that score: it is the only honest one.
- The eval also reports each score without the cases that have a near-copy in the trained tier's data, so a set written by the same hand as the training data can't flatter it.
- `--json` prints every result.

Only the rules on the labelled set fail the command; model runs report.

**The benchmark** (`node scripts/jarvis-bench.js --split dev|test|all [--hybrid] [--json out.json]`): about 6,200 requests from 261 phrasing patterns in `bench.js`, with their own names and amounts and with noise (no punctuation, fillers, a typo, a trailing "jarvis"). It is split by pattern: the dev half is also training data for the trained tier; the **test half is sealed** and was scored once before the fixes and once after. A wrong action is counted apart from a miss: a miss asks again, a wrong action has to be caught at Confirm. A name typed as "Manojs membership" counts as right only because the resolver tries "Manoj" when nobody is called "Manojs".

### A local model on Windows without admin rights

The steps used on the development laptop, which had little room on C: (scores in JARVIS_TEST_REPORT.md):

1. Download `ollama-windows-amd64.zip` from the Ollama GitHub releases, check its SHA-256 against the release page, and extract it to `D:\ollama`.
2. Start it, keeping models on D: as well:
   ```powershell
   $env:OLLAMA_MODELS = 'D:\ollama\models'; & 'D:\ollama\ollama.exe' serve
   ```
3. In a second terminal: `$env:OLLAMA_MODELS = 'D:\ollama\models'; & 'D:\ollama\ollama.exe' pull qwen3:4b`.
4. In `backend/.env`: `JARVIS_LLM_PROVIDER=ollama`, `JARVIS_LLM_MODEL=qwen3:4b`, `JARVIS_LLM_MODE=fallback`.

Nothing is added to PATH, the registry or startup; stop it with Ctrl-C and delete the folder to remove it. Jarvis asks Ollama for an 8,192-token window, because the action catalogue is about 4k tokens and Ollama's default (4,096) would cut it. `qwen3:4b` needs about 4 GB of GPU or system memory at that size.

`node scripts/jarvis-matrix.js` regenerates JARVIS_2_FEATURE_MATRIX.md from the registry.

## 5. Running it locally

Run the backend and frontend as usual, sign in as a gym owner and open /app/trainer/jarvis. For a throwaway database:
```
SQLITE_PATH=backend/data/jarvis-preview.db node backend/scripts/init-db.js --force
SQLITE_PATH=backend/data/jarvis-preview.db node backend/scripts/seed.js
SQLITE_PATH=backend/data/jarvis-preview.db node backend/src/index.js
```
Then sign in as `owner@ironforge.in` (the seed's demo password).

**Tests:**
- Backend: `cd backend && node --test test/jarvis.test.js test/jarvis2.test.js`
- UI: `cd frontend && E2E_CHANNEL=msedge npx playwright test --project=desktop e2e/jarvis.spec.js` (ports 4310/4311 must be free)

## 5a. The hearing check (Jarvis mode with real speech recognition)

The e2e tests script the recogniser. This check uses the real one: recorded requests played into Jarvis mode in Google Chrome, transcribed by Chrome's own speech service. Run it after any change to `frontend/src/pages/jarvis/wake.js`, or to how the microphone is opened.

It needs: Windows (for its voices), Python with numpy, Google Chrome installed, and the app running locally with the seeded owner (§5, frontend on http://localhost:5173).
```
cd frontend
powershell -File scripts/jarvis-hearing/make-voices.ps1
python scripts/jarvis-hearing/make-scenes.py
node scripts/jarvis-hearing/run.mjs              # all three scenes, ~8 minutes
node scripts/jarvis-hearing/run.mjs clean --log  # one scene, with every recogniser event
```
- **The requests** (`requests.json`): twelve, said the ways owners say them ("Jarvis, …", "Hey Jarvis, …", "…, Jarvis", "Jarvis." then a pause, accented "Jaarvis"/"Jarwis"). One is not for Jarvis and must not be acted on.
- **The scenes:** clean, 20 dB quieter, and over gym music (6 dB under the voice). The audio goes to `%TEMP%\jarvis-hearing`, never into the repo.
- **The score:** each request passes when what reached Jarvis is planned by the server's own planner (no model) to the expected action. The line under each miss shows what Chrome heard.
- **Only the recording is heard:** the page's microphone is the scene file. A recogniser started without the recording is refused, so the check never listens to the room. Jarvis's replies are stubbed ("Okay."), so only hearing is measured.
- **Don't edit frontend files while it runs.** The dev server reloads the page under test, and the rest of that scene hears nothing.
