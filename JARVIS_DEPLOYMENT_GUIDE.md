# Jarvis: deployment guide

**The keys and settings to paste in Vercel, step by step: `JARVIS_GO_LIVE.md`.**

Part 15 of the "elite assistant" brief: what runs where, at what cost, and
what happens when a piece is missing. The full list of settings and the
one-time production steps are in `JARVIS_SETUP.md`. This guide decides
between the options.

## What ships, and where it runs

| Piece | Where | Cost | Needs |
|---|---|---|---|
| Rules (`parser.js`) and the trained tier (`intent.js`) | inside the backend, on Vercel | ₹0 | nothing: built at start-up from the repository's own text, no download |
| Actions, permissions, Confirm, Undo, audit | the backend's existing services and database | ₹0 | the six `jarvis_*` tables (one `db:init` by an operator; `JARVIS_SETUP.md` §1) |
| Listening (tap to talk, Jarvis mode) | the owner's browser | ₹0 | Chrome, Edge or Safari with a microphone |
| Speaking | the owner's browser | ₹0 | nothing |
| A generative model (talk, writing, fallback planning) | **optional**: a server the backend can reach | ₹0 on own hardware | see below |
| Premium voice (ElevenLabs) | optional, opt-in | paid after its free allowance | `JARVIS_TTS_PROVIDER=elevenlabs` and a key |

**With no key and no model, production Jarvis is fully usable**: the
measured numbers in `JARVIS_BENCHMARK_REPORT.md` are for this setup.

**This round adds no tables, no services and no dependencies.** The
dataset, training and evaluation scripts run on a developer's machine and
are not part of the deployed app.

## The model: options

A model on the developer's laptop **cannot serve the live site**. Vercel's
functions cannot reach `localhost:11434` on someone's laptop. The choices:

| Option | Works with Vercel | Cost | Privacy | Notes |
|---|---|---|---|---|
| **No model** (default) | yes | ₹0 | nothing leaves the backend | small talk, app questions and advice come from Jarvis's own text |
| Ollama on a machine the gym owns, behind HTTPS (`openai_compat` or `ollama` with a public base URL) | yes, if reachable over the internet | the machine's power | stays on the gym's machine | the backend treats a non-local URL as paid unless the operator sets `ALLOW_PAID_AI=true` on purpose; a tunnel or reverse proxy with its own auth is the operator's job |
| A rented GPU server running Ollama or another OpenAI-compatible server | yes | paid hosting | the gym's own server | the same settings |
| A free hosted tier (Groq, Gemini, OpenRouter `:free`) | yes | ₹0 within limits | **sentences leave for a third party** | refused unless `ALLOW_PAID_AI=true`; a hosted model never gets the gym's totals |
| The backend not on Vercel (a VPS running Node + Ollama together) | n/a | the VPS | stays on it | needs the database and the cron tick moved too; not tested |

Since 2026-12-23 the recommended set-up for customers is
`JARVIS_LLM_PROVIDER=cloud` with two keys (Claude first, Groq as the spare):
hosted models answer only what Jarvis can't read or answer itself, with names,
phone numbers and emails replaced first. With no key it works as before.

## Graceful fallback

Each piece fails to something that still works:

| Missing or failing | What happens |
|---|---|
| The model is down, slow (over `JARVIS_LLM_TIMEOUT_MS`, 8 s) or not set | `fallback` mode: the rules already answered what they understood; the rest gets "I'm not sure" with suggestions. The owner is never shown a model error. |
| The model returns an action that is not allowed, or bad JSON | refused by the schema and the registry; the rules' reading stands |
| Server speech-to-text (`JARVIS_STT_URL`) down | the browser's recogniser |
| ElevenLabs refused, over its daily cap, or the key is wrong | the server voice if set, else the browser's voice |
| A newer ElevenLabs model refused for streaming | Flash v2.5, once, for the server's life |
| WhatsApp sending not live | a "Send on WhatsApp" link that opens the owner's own WhatsApp; never reported as sent |
| `JARVIS_ENABLED=false` | 503 `jarvis_disabled`; the page says so and the rest of the app carries on |
| The `jarvis_*` tables missing on production | the production build fails at `db:check` (by design); previews would crash at runtime |

## Before calling it production-ready

Done in this session (see `JARVIS_BENCHMARK_REPORT.md`): backend tests,
frontend unit tests, the build and the Jarvis end-to-end tests, on local
SQLite with the seeded e2e database.

**Not done, so production readiness is not claimed:**

1. `db:init` on the production database (an operator; the tables came with
   Jarvis 1 and may already exist).
2. The PR's Vercel preview tried by the owner on a phone and a laptop:
   Chrome, Edge and Safari; tap to talk and Jarvis mode; a real voice in the
   gym.
3. The Jarvis tests on Postgres (they ran on SQLite; the SQL is portable
   and filtered by `org_id`).
4. ElevenLabs with a real key (tested only against a stub of its API).
5. WhatsApp sending live (needs AI Communication live and approved
   templates: `JARVIS_SETUP.md` §1 step 4).
6. A week of real owners' sentences scored (Jarvis stores what each owner
   taught it per gym; nothing was ever scored from real use).
