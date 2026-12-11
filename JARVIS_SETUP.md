# Jarvis: setup, deployment and free-tier limits

Jarvis is the gym owner's voice and text assistant at **/app/trainer/jarvis**. You can open it from three places:

- "Ask Jarvis" in the owner sidebar
- the sparkle button in the phone top bar
- the Assistant group on More

The ⌘/Ctrl+J shortcut also opens it.

Out of the box it works with **no AI key and no cost**:

- **Planning:** a built-in rule parser turns requests into actions.
- **Listening and speaking:** the browser's own speech recognition and voice.

Everything else is optional.

> **Jarvis 2.0 adds no tables.** If the four tables below already exist on production (they came with Jarvis 1), deploying 2.0 needs no `db:init`. It also adds no services and no new dependencies.

## 1. Deploying (required once)

1. **Run the migration on production before this code goes live.** Jarvis adds four tables:
   - `jarvis_conversations`
   - `jarvis_messages`
   - `jarvis_runs`
   - `jarvis_audit`

   The production Vercel build runs `npm run db:check` and **fails** while they are missing. An operator runs:
   ```
   DATABASE_URL=<production url> npm run db:init
   ```
   Without `DATABASE_URL`, `db:init` migrates the local SQLite file and still prints success. Preview deploys skip the check and would crash at runtime instead.
2. **Microphone.** `vercel.json` now sends `Permissions-Policy: microphone=(self)`; it was `microphone=()`, which blocked voice input on the live site. Nothing else is needed. Browsers still ask the owner for permission on first use.
3. Nothing else to configure. Jarvis is on by default for gym owners only.

## 2. Switches (environment variables on the backend)

| Variable | Default | What it does |
|---|---|---|
| `JARVIS_ENABLED` | `true` | `false` turns Jarvis off. It answers 503 `jarvis_disabled`, the page says so, and the rest of the app is untouched. |
| `JARVIS_LLM_PROVIDER` | `rules` | `rules` uses the built-in parser only. `ollama` uses a local model through the existing AI provider. `openai_compat` uses any OpenAI-compatible server (`JARVIS_LLM_BASE_URL`). Paid providers (`groq`, `gemini`, `openrouter`, `openai`) are refused unless `ALLOW_PAID_AI=true` and their key is set. |
| `JARVIS_LLM_MODE` | `fallback` | `fallback` asks the model only when the rules don't understand a request. `primary` asks the model first, and the rules still catch anything it fails on. |
| `JARVIS_LLM_BASE_URL`, `JARVIS_LLM_MODEL`, `JARVIS_LLM_KEY`, `JARVIS_LLM_TIMEOUT_MS` | — / — / — / 8000 | `JARVIS_LLM_MODEL` names the model for any provider. `JARVIS_LLM_BASE_URL` and `JARVIS_LLM_KEY` are for `openai_compat`; a non-local base URL counts as paid and needs `ALLOW_PAID_AI=true`. |
| `OLLAMA_BASE_URL`, `OLLAMA_MODEL` | `http://localhost:11434` / — | Where Ollama runs. With `JARVIS_LLM_PROVIDER=ollama`, Jarvis calls its `/api/chat` with a JSON schema of the owner's allowed actions. The model is `JARVIS_LLM_MODEL`, else `OLLAMA_MODEL`, else `qwen3:4b`. |
| `JARVIS_DAILY_MESSAGE_CAP` | 300 | Most reminders Jarvis sends for one gym in one gym-day, across all requests (10–5000). |
| `JARVIS_STT_URL`, `JARVIS_STT_KEY`, `JARVIS_STT_MODEL` | off / — / `whisper-1` | Optional server speech-to-text: an OpenAI-compatible `/audio/transcriptions` endpoint, such as whisper.cpp server or Speaches. Off means the browser does it. |
| `JARVIS_TTS_URL`, `JARVIS_TTS_KEY`, `JARVIS_TTS_MODEL`, `JARVIS_TTS_VOICE` | off / — / `kokoro` / `af_heart` | Optional server voice: an OpenAI-compatible `/audio/speech` endpoint, such as Kokoro-FastAPI. Use stock voices only, never cloned ones. |
| `JARVIS_MAX_STEPS` | 6 | Most steps one request may run. |
| `JARVIS_STEP_TIMEOUT_MS`, `JARVIS_TURN_BUDGET_MS` | 15000, 45000 | Time limit for one step, and for one whole request. |
| `JARVIS_CONFIRM_TTL_MIN` | 10 | How long a confirmation card stays valid. |
| `JARVIS_UNDO_WINDOW_MIN` | 15 | How long Undo stays available. |

The server's speech services are called only from the backend, and their keys never reach the browser or the model. A hosted OpenAI speech URL is refused unless `ALLOW_PAID_AI=true`.

## 3. Free-tier limits

**Model:** none needed. With `rules`, Jarvis makes no outside calls, so there is no quota to run out of.

**Browser speech recognition:**
- Chrome and Edge send the audio to the browser maker's speech service. It is free and needs a connection.
- Safari uses on-device recognition where it can.
- Firefox has no recognition, so the page offers typing instead.
- Each tap is one utterance. Nothing listens in the background.

**Browser voice:** built in, free, and works offline. Voices differ by device. The owner can mute replies, and the choice is remembered on that device.

**Jarvis's own rate limits** protect the gym's API from loops:
- chat: 30 requests a minute per owner
- confirm/stop/undo: 30 a minute
- reminders: 50 per request and 300 per gym per day (`JARVIS_DAILY_MESSAGE_CAP`)
- server speech: 20 a minute
- per gym: 600 a day

A refused request is a 429 with a plain message. It never signs the owner out.

**If you add a free hosted model**, its limits apply on top. Groq's free tier is about 30 requests a minute and needs `ALLOW_PAID_AI=true`, because it is an outside service. Jarvis uses the model only for requests the rules don't understand (in `fallback` mode), so normal use stays far below those limits.

## 4. What the owner sees

**Reads** run straight away. Each number is labelled "Actual" (counted from the gym's records) or "Estimate" (a stated rule of thumb; tap the label for the rule).

**Changes** run only after confirmation:
- **L2 (a record change):** confirm with the sheet's button, or by saying "yes".
- **L3 (money back, cancellations, deactivation, prices, financial settings, messages to two or more members):** the button only.

After each change the result is read back from the database and marked "Verified". Check-ins, notes, reactivation, unfreezing and some trainer moves can be undone for 15 minutes. Money is never reversed automatically; a refund is its own confirmed action.

**Activity** lists every attempt from the audit log, including the refused and cancelled ones.

**Stop.** While a confirmed request runs, the orb and Esc stop it after the current step (`POST /api/jarvis/runs/:id/stop`). A bulk send checks every 5 messages. Finished steps stay done and are listed; the rest are marked "stopped".

**Voice settings** (the sliders button) are saved on the device:
- Conversation mode: off by default. When on, Jarvis listens again after answering something you said.
- Spoken replies on or off.
- The voice and its speed.
- A plain statement of where this browser sends audio.

## 4a. Scoring the planner

`cd backend && npm run eval:jarvis` scores the built-in rules on 95 labelled owner requests in `src/services/jarvis/evalset.js` (currently 95/95). Only plans are made; nothing is run. Options:

- `--brain rules|model|hybrid`: the rules alone (default), the model alone, or the rules with the model as fallback (what `JARVIS_LLM_MODE=fallback` does). `--model` is short for `--brain model`.
- `--set core|unseen|all`: the 95 labelled requests (default), 51 unseen phrasings the rules were not tuned to, or both. Before fixing the rules against an unseen case, write a new batch of unseen cases and score it first, then move the fixed case to the labelled set, or the unseen set stops measuring anything.
- `--json` prints every result.

Only the rules on the labelled set fail the command; model runs report.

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
