# Jarvis 2.0 — roadmap

What the master prompt asked for, phase by phase, what was built, and what is left. "Built" means it is in the code on this branch and a test checks it against real stored state. A plan or a doc does not count.

| Phase | Status | Where |
|---|---|---|
| 0. Audit the repository | Built | v1 docs re-checked against the code; two route bugs found and fixed (#4, #6 in JARVIS_SECURITY_AUDIT.md) |
| 1. Feature-parity matrix | Built | JARVIS_2_FEATURE_MATRIX.md, generated from the registry with routes read from each action's source |
| 2. Open-source research, second pass | Built | JARVIS_OPEN_SOURCE_RESEARCH.md |
| 3. Universal Action Registry 2.0 | Built | 75 actions (two duplicates merged), 19 modules, one definition each (JARVIS_2_ARCHITECTURE.md §1) |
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

1. **Where to run the local model.** With the owner's OK, Ollama and `qwen3:4b` (2.5 GB) were installed on the development laptop and scored (JARVIS_TEST_REPORT.md, "Local model"). The result:
   - **Use `JARVIS_LLM_MODE=fallback`.** Rules first, the model only for what the rules don't understand. That keeps all 95 labelled requests right and gets 46 of 51 requests the rules were not written for (the rules alone get 31), at p95 1.5 s.
   - **Never `primary`.** On its own the model gets 75/95 of the labelled requests. It answers workflow requests with a single read, and it still swaps in a nearby action for things Jarvis can't do (profit, WhatsApp) even when told not to. The rules refuse those before the model is asked.

   The decision left is production. A Vercel deployment cannot reach a model on a laptop, so production stays on the rules unless the gym runs a small always-on box with Ollama (any machine with ~6 GB of free memory) and points `OLLAMA_BASE_URL` at it.
2. **The premium voice.** It is built and off until the owner adds an ElevenLabs key to the backend (JARVIS_SETUP.md §2a). Without it, Jarvis uses the most natural voice the browser has. Edge's "Natural" voices are the best free option.
3. **Server speech.** For browsers without speech recognition (Firefox), or to keep audio off Google, Microsoft and Apple: run Speaches (faster-whisper + Kokoro) on the same box and set `JARVIS_STT_URL` / `JARVIS_TTS_URL`.
4. **Expenses.** Profit, margin and cost questions need Gym OS to record expenses first. Jarvis says so instead of guessing.
5. **Visual baselines.**
   - 14 screenshots on `main` were already out of date before this work.
   - The owner workspace screens also change on purpose: a "Jarvis mode" row now sits under Ask Jarvis, and the phone top bar has a mic button.
   - Both need one deliberate `npm run test:visual -- --update-snapshots` run after review.

## Next, in order of value

1. **Real owners' wording.** Batches 3 and 4, Hinglish and a trained tier are done (JARVIS_TEST_REPORT.md). Every set has now been used for tuning, so the next honest score needs requests nobody here wrote. Two ways to get them:
   - ask a few owners to try Jarvis and note what it missed;
   - with the owner's consent, keep the text of "not understood" and "did you mean" requests. Today the audit keeps only that one happened, not the words.
2. **Hindi in Devanagari.** The Hinglish reader handles Latin letters ("kitne log aaye"). A recogniser set to Hindi writes Devanagari, which nothing reads yet.
3. **Scheduled briefings.** Deliver the morning briefing at the gym's opening time, as an in-app notification. This uses the existing notification route and needs no new channel.
4. **Manager accounts.** Open Jarvis to Manager Portal staff. The registry already checks per-permission, so this is mainly the route gate plus tests per role.
5. **Bulk writes beyond reminders.** For example "extend everyone by 3 days because we were closed". This needs a confirmed L3 batch with per-member results and the same stop control as reminders.
6. **On-device listening for Jarvis mode.** Jarvis mode is built: one switch, wake word, spoken summaries, on every page. The wake word is matched on the device, but Chrome and Edge still stream the room to their speech service while the mode is on.

   Two pieces of work are left:
   - An on-device wake word, such as openWakeWord in WASM (Apache-2.0), so that only what follows "Jarvis" leaves the device.
   - Whisper (whisper.cpp WASM or Speaches) for the request itself.

   The cost is about 10–40 MB of model per device, plus a CSP review for WASM workers.
7. **Kokoro in the browser** (kokoro-js, Apache-2.0). A free, natural voice with no key. It is about 90 MB on first use and needs WebGPU or WASM, so it suits desktops, not phones.
