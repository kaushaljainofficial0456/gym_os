# Jarvis 2.0 — roadmap

What the master prompt asked for, phase by phase, what was built, and what is left. "Built" means it is in the code on this branch and a test checks it against real stored state. A plan or a doc does not count.

| Phase | Status | Where |
|---|---|---|
| 0. Audit the repository | Built | v1 docs re-checked against the code; two route bugs found and fixed (#4, #6 in JARVIS_SECURITY_AUDIT.md) |
| 1. Feature-parity matrix | Built | JARVIS_2_FEATURE_MATRIX.md, generated from the registry with routes read from each action's source |
| 2. Open-source research, second pass | Built | JARVIS_OPEN_SOURCE_RESEARCH.md |
| 3. Universal Action Registry 2.0 | Built | 77 actions, 19 modules, one definition each (JARVIS_2_ARCHITECTURE.md §1) |
| 4. NL engine | Built | rules + follow-ups + optional local model with JSON schema; eval set and script (§2) |
| 5. Voice | Built | conversation mode, VAD, interrupt, voice and speed, transparency (§7) |
| 6. Workflow engine | Built | parallel reads, retries, stop, checkpoints, compensation, verification (§3) |
| 7. Memory | Built | named lists, last intent, expiry, never authorisation (§4) |
| 8. Navigation | Built | 35 pages with their own filters and tabs (§5) |
| 9. Business intelligence | Built | 11 analytics actions from recorded data, estimate vs actual (§6) |
| 10. Security audit | Built | JARVIS_SECURITY_AUDIT.md; fixes for trainer assignment, money day, model plans, the reminder cap |
| 11. Tests | Built | JARVIS_TEST_REPORT.md |
| 12. Performance and deploy | Built | JARVIS_SETUP.md; no new tables, no new services, bundle budgets met |

## Waiting on a decision by the owner

1. **A local model for Jarvis.** The rules already answer every labelled request (89/89). A model would help with phrasings the rules have never seen. It is free, but it needs a download, which this session was not allowed to do on its own (Ollama ~1 GB, plus a model of 2.5–5 GB). Suggested for this machine (RTX 4050 6 GB, 16 GB RAM):
   ```
   winget install Ollama.Ollama
   ollama pull qwen3:4b
   ```
   Then set `JARVIS_LLM_PROVIDER=ollama` and `JARVIS_LLM_MODEL=qwen3:4b`, and score it before turning it on for anyone:
   ```
   cd backend
   npm run eval:jarvis -- --model
   ```
   Keep `JARVIS_LLM_MODE=fallback` unless the model scores at least as well as the rules with p95 under 3 seconds. A hosted Vercel deployment cannot reach a model on a laptop, so for production this means a small always-on box running Ollama, or staying on the rules.
2. **Server speech.** For browsers without speech recognition (Firefox), or to keep audio off Google, Microsoft and Apple: run Speaches (faster-whisper + Kokoro) on the same box and set `JARVIS_STT_URL` / `JARVIS_TTS_URL`.
3. **Expenses.** Profit, margin and cost questions need Gym OS to record expenses first. Jarvis says so instead of guessing.
4. **Visual baselines.** 14 screenshots on `main` were already out of date before this work. They need one deliberate `npm run test:visual -- --update-snapshots` run after review.

## Next, in order of value

1. **Hindi and Hinglish requests.** Phrases like "Rahul ka membership renew karo 3 mahine", in both the rules and the eval set.
2. **Scheduled briefings.** Deliver the morning briefing at the gym's opening time, as an in-app notification. This uses the existing notification route and needs no new channel.
3. **Manager accounts.** Open Jarvis to Manager Portal staff. The registry already checks per-permission, so this is mainly the route gate plus tests per role.
4. **Bulk writes beyond reminders.** For example "extend everyone by 3 days because we were closed". This needs a confirmed L3 batch with per-member results and the same stop control as reminders.
5. **Wake word.** Only as a separate opt-in, processed on the device (for example openWakeWord in WASM). It must never be on by default.
