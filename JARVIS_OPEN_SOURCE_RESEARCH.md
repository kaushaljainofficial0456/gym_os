# Gym OS Jarvis: open-source research

Researched 2026-12-11. Licences were checked against the projects' own
repositories where noted; free-tier figures were checked with web searches
on that date (sources at the end). Nothing was downloaded or run: no
untrusted repository scripts were executed for this evaluation.

Constraints that decide fit:
- **₹0 API budget**, so it must work with no paid key.
- Runs inside an existing **Node/Express + React/Vite** app deployed on
  **Vercel serverless** (no GPU, no long-lived processes, ~10–60 s function
  limits) with Neon Postgres.
- Multi-tenant SaaS: a tool must never act outside the owner's gym.
- Licence preference: MIT / Apache-2.0 / BSD. Avoid AGPL/GPL for anything
  linked into or shipped with the app.

## Summary decision

| Need | Chosen | Why |
|---|---|---|
| Brain (default) | **Own deterministic rule parser** (in repo) | Free, instant, offline, testable, cannot hallucinate an action |
| Brain (optional) | **Ollama** or any **OpenAI-compatible** server (llama.cpp, LM Studio, vLLM); free tiers via the app's existing `aiProvider.js` | Env-switchable, validated by the registry, falls back to rules |
| Speech to text | **Browser Web Speech API** | Free, zero install, works on Chrome/Edge/Safari |
| Text to speech | **Browser `speechSynthesis`** | Free, system voices, no cloning |
| Optional server STT | **faster-whisper** behind an OpenAI-compatible server | MIT, CPU-capable, self-hosted |
| Optional server TTS | **Kokoro** (Kokoro-FastAPI) | Apache-2.0 weights and server, OpenAI-compatible |
| Agent framework | **None**: a small executor in repo | Our registry, risk levels and confirmations are the hard part; frameworks add a Python service or a heavy JS dependency without solving them |

## Projects evaluated

| Project | Licence | Activity (Dec 2026) | Hardware | Cost | Fit for Gym OS |
|---|---|---|---|---|---|
| **Open Interpreter** | AGPL-3.0 (repo + listings) | maintained | local machine | free + model cost | **Reject.** Lets a model run arbitrary code on a machine: the opposite of a permissioned registry in a multi-tenant SaaS. AGPL. |
| **Leon** | MIT | slow, periodic releases | Node + Python, local | free | **Reject.** A personal desktop assistant with its own skill runtime; no tenancy, would duplicate our backend. Useful only as inspiration for skill structure. |
| **OpenVoiceOS (OVOS)** | Apache-2.0 | active | Raspberry Pi class device, Python services | free | **Reject for now.** A voice OS for devices; heavy, Python, message-bus architecture. Could front a future "reception kiosk" device. |
| **Rhasspy / Wyoming** | MIT (Rhasspy); Wyoming protocol now under the Open Home Foundation | Rhasspy 3 superseded by Wyoming + Home Assistant Assist | local server | free | **Reject.** Home-automation voice satellites; not a browser SaaS. |
| **Pipecat** | BSD-2-Clause | very active (Daily) | Python service, WebRTC transport | free + provider costs | **Not now.** Excellent real-time voice pipelines, but needs a long-running Python service and always-on sessions; violates "no expensive always-on sessions" and Vercel fit. Revisit for phone-call agents. |
| **LiveKit Agents** | Apache-2.0 (server also Apache-2.0) | very active | LiveKit server + agent workers | free self-hosted; cloud is paid | **Not now.** Same reasoning as Pipecat; strong candidate if Jarvis ever needs full-duplex barge-in voice. |
| **Whisper** (OpenAI) | MIT (code and weights) | stable | GPU for real-time; CPU slow | free self-hosted | **Optional** server STT engine. |
| **faster-whisper** | MIT | active | CPU int8 workable; GPU better | free self-hosted | **Chosen** for optional server STT (via an OpenAI-compatible wrapper). |
| **whisper.cpp** | MIT | active | CPU, Apple Silicon, small devices | free | Alternative server STT; also runs in WASM. |
| **Vosk** | Apache-2.0 | maintained | CPU, small models (50 MB) | free | Good offline fallback; lower accuracy on Indian English than Whisper. Not needed while the browser API is available. |
| **Piper** | original `rhasspy/piper`: MIT, archived 2025-10-06; successor `OHF-Voice/piper1-gpl`: **GPL-3.0** (embeds GPL espeak-ng) | active (GPL fork) | CPU, very fast | free | **Avoid linking.** Fine as a separate self-hosted server process, but the GPL successor rules it out of anything we ship; voice licences vary per voice. |
| **Kokoro (82M)** | Apache-2.0 weights and library; Kokoro-FastAPI Apache-2.0 | active | CPU workable, GPU fast | free self-hosted | **Chosen** for optional server TTS. |
| **llama.cpp** | MIT | very active | CPU/GPU, quantised GGUF | free | **Supported** via `JARVIS_LLM_PROVIDER=openai_compat` (its server speaks the OpenAI API). |
| **Ollama** | MIT | very active | CPU/GPU, 4–8 GB RAM for 3–8B models | free | **Supported** (`JARVIS_LLM_PROVIDER=ollama`); already the app's default AI provider for development. Not available on Vercel itself; point `OLLAMA_BASE_URL` at a box you run. |
| **LangGraph** (Py/JS) | MIT | very active | n/a | free | **Not adopted.** Graph orchestration is useful for long agent loops; ours is short and bounded, and the safety logic (registry, confirmation, verify) would still be ours. Adds a large JS dependency to a budgeted backend. |
| **Pydantic AI** | MIT | very active | Python | free | **Not adopted.** Python; our backend is Node. Its "validated tool calls" idea is mirrored with zod. |
| **Open WebUI** | BSD-3 up to v0.6.5; from v0.6.6 (Apr 2025) the "Open WebUI License" adds a branding clause (not OSI) | very active | server | free | **Reject.** A full chat app; we need an assistant inside ours. Licence adds branding obligations. |
| **Vercel AI SDK** | Apache-2.0 | very active | n/a | free | Considered for streaming; not needed for short JSON plans. |
| **Transformers.js** | Apache-2.0 | active | browser WebGPU/WASM | free | Future option: Whisper-tiny in the browser for private STT; large download (tens of MB) breaks the lazy-chunk budget unless fetched on demand. |
| **Silero VAD** | MIT | active | tiny | free | Future option for hands-free end-of-speech detection. |
| **Coqui TTS / XTTS** | MPL-2.0 code; XTTS weights under a non-commercial licence; company closed | community forks | GPU | free | **Reject.** Licence on weights; cloning focus conflicts with "no cloned voices". |

## Free hosted tiers (checked 2026-12-11)

All of these need a key and send owner requests to a third party. In this app
they stay behind the existing zero-cost gate: `AI_PROVIDER`-style providers
other than Ollama need `ALLOW_PAID_AI=true` *and* a key, so a misconfigured
env var can never start billing. Jarvis does not need any of them.

| Provider | Free tier (as found) | Caveats |
|---|---|---|
| Groq | no card needed; limits per model and per organisation; ~30 requests/min is the consistent figure, daily caps vary by model (third-party sources disagree; the console Limits page is authoritative) | 429 on overrun, no charge; check the console for current daily caps |
| Google Gemini API | free tier on Flash-family models with lower rate limits; limits per model and project are shown in AI Studio, not printed in docs | free-tier content may be used to improve Google's products; restrictions in EEA/UK/CH; paid prices rising on 2027-01-01 for some models |
| OpenRouter `:free` models | 20 requests/min; 50 requests/day under ~$10 of lifetime credit purchases, 1,000/day above | failed attempts reportedly count toward the daily cap |

**Decision:** the default brain is the rule parser, so these limits never
affect a normal day. If an owner enables a free tier, Jarvis still works when
it is exhausted: the planner falls back to rules on any error.

## Browser speech APIs

| API | Support | Privacy |
|---|---|---|
| `SpeechRecognition` / `webkitSpeechRecognition` | Chrome, Edge, Safari (macOS/iOS), Samsung Internet; **not Firefox** | Chrome sends audio to Google's servers; Safari to Apple's (on-device for some languages). Disclosed in the UI. |
| `speechSynthesis` | all modern browsers | local system voices |

Requires a secure context and, in production, `Permissions-Policy:
microphone=(self)`.

## Sources

- Groq: [rate limits docs](https://console.groq.com/docs/rate-limits), [Groq community: free tier limits](https://community.groq.com/t/is-there-a-free-tier-and-what-are-its-limits/790), [OpenRouter: free LLM APIs compared (2026)](https://openrouter.ai/blog/tutorials/free-llm-apis-compared/)
- Gemini: [Gemini API pricing](https://ai.google.dev/gemini-api/docs/pricing), [Gemini API rate limits](https://ai.google.dev/gemini-api/docs/rate-limits.md.txt)
- OpenRouter: [limits](https://openrouter.ai/docs/api/reference/limits.md), [free models collection](https://openrouter.ai/collections/free-models)
- Piper: [OHF-Voice/piper1-gpl releases](https://github.com/OHF-Voice/piper1-gpl/releases), [rhasspy/piper-voices](https://huggingface.co/rhasspy/piper-voices/blob/main/README.md?code=true)
- Open WebUI: [licence](https://docs.openwebui.com/license/)
- Open Interpreter: [ecosyste.ms listing](https://awesome.ecosyste.ms/projects/github.com%2Fopeninterpreter%2Fopeninterpreter)
- Other licences (Leon, OVOS, Rhasspy, Pipecat, LiveKit, Whisper, faster-whisper, Vosk, Kokoro, llama.cpp, Ollama, LangGraph, Pydantic AI) are from the projects' repositories as known on 2026-12-11 and were not re-fetched individually; re-check before adopting any of them.
