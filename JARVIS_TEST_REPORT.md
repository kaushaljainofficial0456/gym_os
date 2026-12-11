# Jarvis 2.0 — test report

Rule for every test here: **a reply that says "done" proves nothing.** Writes are checked in the database (or by reading the record back through the app's own route), refusals are checked by asserting nothing was written, and isolation is checked from the other gym's side.

## Results (2026-12-11, branch `claude/clever-franklin-e0a935`)

| Suite | Result |
|---|---|
| Backend, full (`cd backend && node --test`) | 2,208 passed, 2 failed, 14 skipped (2,224). The two failures were timing checks (`demoSystem` concurrent start, `foodBenchmarkGate` p95) while the model eval ran on the same machine; both files re-run alone: 40/40 |
| `backend/test/jarvis.test.js` (Jarvis 1) | 33/33 |
| `backend/test/jarvis2.test.js` (Jarvis 2.0) | 20/20, then 25/25 with Jarvis mode and the voice (Jarvis 1 + 2 together: 58/58) |
| Planner eval (`npm run eval:jarvis`) | rules 95/95 (100%), p95 3 ms |
| Planner eval with a real local model (Ollama `qwen3:4b`, see below) | rules first, model as fallback: 95/95 labelled, 46/51 unseen |
| Frontend unit (`cd frontend && npx vitest run`) | 293/293, then 303/303 (31 files) with Jarvis mode |
| Build + bundle budgets (`npm run build && npm run check:bundle`) | all met; initial JS 92.7/95 kB, initial CSS 20.8/21 kB, largest route chunk 47.9/50 kB |
| `frontend/e2e/jarvis.spec.js` (desktop, Chrome) | 12/12, before and after Jarvis mode (the conversation-mode test became the Jarvis-mode test) |
| After Jarvis mode: jarvis + a11y (WCAG 2.2 AA, owner and client screens) + layout width + responsive (320–1440 px, tap targets) + dialogs + error states | 115/115 (6.6 min) |
| Full desktop e2e (`npx playwright test --project=desktop`, Chrome, ports 4310/4311) | 143/143 passed (5.6 min), before Jarvis mode; not re-run in full after it (the suites that touch the owner workspace's layout, dialogs and accessibility were, above) |

## What the master prompt asked to be covered, and where

| Requirement | Test(s) |
|---|---|
| Every action / module / risk level | `registry 2.0: every action is complete…` (fields, risk, L3 confirms, pages exist on both sides); the matrix is generated from the same registry |
| Missing parameters | J1: `renew: missing payment is asked for, the answer continues the request`; J2: an invalid email is asked about instead of saved |
| Invalid names | J1: `cross-gym: names, lists and pronouns never reach another gym` (another gym's member's name is not found); `parser: honest about what it cannot do` |
| Ambiguous and duplicate members | J1: `two members with the same name: Jarvis asks, and the tapped option picks exactly that one`; `duplicate member: an existing email is refused before anything is written` |
| Workflows | renewal desk → keep paid → remind (only the paid member gets a message; gym B untouched); briefing and monthly review are reports that write nothing |
| Context | `follow-up in a real conversation`; planner follow-up units (no follow-up without context; writes never repeated) |
| Confirm / cancel / idempotency | Jarvis 1: confirm once under concurrency, expiry, cancel, other gym; Jarvis 2: plan create needs the tap, nothing before it |
| Failed requests | Jarvis 1: refused overpayment writes no rows; daily cap refuses with a reason |
| Failure mid-plan | J1: `a failed write stops the writes after it`. (The "could not confirm it saved" path for an unverified write has no dedicated test.) |
| Undo | check-in (J1); enquiry stage, plan create (archives), member phone (J2) — each checked in the stored record |
| Isolation | J1: cross-gym runs, undo, trainer roster; J2: stop from gym B → 404, renewal desk ignores gym B, gym B has its own daily cap, trainer_id from gym B → 422 |
| Unauthorised access | J1: non-owners refused (403, never 401); J2: a coach cannot reassign (403), members never reach the route |
| LLM failure | `model: unreachable model falls back to the rules and says so` |
| LLM safety | `model: Ollama gets a JSON schema limited to this person's actions…`: a refund and a fake `sql.run` from the model are dropped |
| Stop | waiting run → cancelled, can't be confirmed after, finished → 409, other gym → 404 |
| Parallel reads | both steps `parallel`, both audited |
| Estimates vs actual | at-risk labelled estimate; collection labelled actual with the real owed amount |
| Route hardening | trainer_id (gym, role, active, owner-only, audit, null), money on the gym's day (01:00 IST counts today) |
| Voice failure | UI: mic-permission, site-policy and no-speech messages (J1 e2e covers the switched-off and text-fallback paths) |
| Voice settings | e2e: the Voice sheet says where audio goes and shows the Jarvis mode switch |
| Spoken answers to questions | J2 `dialogue: the add-member conversation from the owner's screenshots, spoken` replays the owner's real conversation: "His name is." is asked again; spoken digits and email; a 15-digit number queried; "I don't know his email" explained; "Yeah, sure" re-asked with the choices. The preview is checked, and nothing is written before Confirm. `dialogue: "keep it"…`: one answer fills name, phone and email |
| Premium voice | J2 `voice: ElevenLabs…` with a stubbed ElevenLabs: key only in the header and never in `/status`; voice and model as configured; an unknown voice id ignored; 401 → 503 `tts_bad_key`; per-gym daily cap → 429 |
| Jarvis mode | vitest `jarvisMode.test.jsx`, with a fake recogniser: wake word and mishearings; chatter ignored; "Jarvis" alone waits; follow-up answer without the name; its own voice ignored while it talks; "Jarvis, stop"; barge-in with a new request; "go to sleep" sends nothing; a blocked mic turns it off with a fix. e2e: switch on, chatter ignored, an answer in the panel, "open payments" moves to the Manager Portal and keeps listening, the history tags the turns, "go to sleep" turns it off and frees the mic |
| Voice choice | vitest `jarvisSpeech.test.js`: natural voices first, Windows' robotic voices and novelty voices last, non-English dropped; a reply is spoken as its first sentence, then the rest |
| Browser compatibility | e2e on Chrome (and Edge in J1); no sideways scroll 320–1440 px; Firefox has no speech recognition, so the page offers typing (documented) |

## Local model

With the owner's OK, Ollama 0.40 and `qwen3:4b` (2.5 GB, 4-bit) were installed on the development laptop (RTX 4050, 6 GB) and the planner was scored against it. Two sets, both in `backend/src/services/jarvis/evalset.js`:

- **labelled (95)**: the requests the rules were built and tested against. A test keeps the rules at 100% on it.
- **unseen (51)**: phrasings the rules were not written for, including slang, Hinglish, indirect requests, and five things Jarvis cannot do (which must plan nothing). Written in two batches: 29 from the first round, and 22 (batch 2) written before the second round of rule fixes.

| Planner | labelled 95 | unseen 51 | latency (unseen) |
|---|---|---|---|
| rules only (the default) | 95 (100%) | 31 (61%) | p95 3 ms |
| model only (`JARVIS_LLM_MODE=primary`) | 75 (79%) | 43 (84%) | p50 0.9 s, p95 1.7 s |
| **rules, then the model when they don't understand (`fallback`)** | **95 (100%)**, model asked 0 times | **46 (90%)**, model asked 15 times | p50 1 ms, p95 1.5 s, max 1.9 s |

The first call after the model loads takes a few seconds (up to 30 s the very first time after a download); after that it stays loaded for 5 minutes, or as long as `OLLAMA_KEEP_ALIVE` says.

### Round 1: what the first scores changed
- The model's context window is set to 8,192 tokens. Ollama's default of 4,096 would cut the start of the ~4k-token prompt.
- The prompt tells the model to plan nothing rather than substitute an action, and to prefer a workflow for overviews and reviews. Labelled-set accuracy went from 70 to 73 (of 89 at the time).
- The rules now refuse "erase X from the system", "after costs", "margins" and "net income" (they had answered "how much did we make after costs" with plain revenue).
- A reminder with nobody worked out, in a sentence that clearly said who, gets a model try in fallback mode instead of only "who should I remind?".

### Round 2: the five fallback misses
In round 1, fallback mode missed five unseen requests. Fixing the rules against those sentences would have turned the unseen set into a second labelled set, so the order was:

1. **Batch 2 was written first**: 22 new phrasings, mostly different words for the same five requests, plus a few others. It was scored before any fix: rules 7/22, fallback 11/22.
2. **The five sentences (plus "after costs", fixed in round 1) moved to the labelled set**, where a test now holds the rules to them.
3. **The rules were fixed as patterns, not sentences**:
   - "give kabir another 3 months, he paid cash" is a renewal for 3 months paid in cash, not a payment. "N more / another / extra months, quarter or year" after give, add or get is a renewal; free days for a closure stay an extension. ", he paid cash" is no longer split off as a second request.
   - "how did we do last month money wise" / "financially" opens the finance report for that range.
   - Leads that have not been called, contacted or followed up yet are the due list, not every lead (and not the "contacted" stage).
   - Trainers, coaches or staff who didn't turn up, show up or come in is staff attendance, unless the sentence is about their clients.
   - "the guys / folks / clients whose plans end tomorrow" is a group, so a reminder to them finds them first.
4. **Batch 2 was scored again**: rules 13/22, fallback 17/22.

One label changed, and it raised the scores, so it is called out here: "how did we do last month money wise" and the two batch-2 sentences like it were labelled *revenue* when written. They are now labelled *finance report*, because "how did we do" asks how the month went, and the report has the total plus refunds, dues and the split by plan. The model had picked the report every time.

I wrote batch 2 myself, after seeing the five misses. It catches a fix that only matches one sentence, but it is not an independent test. The independent test is real owners' wording.

### What still misses
In fallback mode, 5 of the 51 unseen requests, all from batch 2:
- "sign asha up for another quarter, card payment" lists payments: "payment" wins over the renewal.
- "who should I call back today from the enquiries" is refused as a phone call, so the model is never asked.
- "message everyone whose plan finishes in the next 3 days to renew": "finishes" is not an expiry word to the rules.
- "nudge members expiring tomorrow" shows the list but sends nothing: "nudge" is not a reminder word.
- "what does revenue look like over the last 6 months" gives one total instead of the month-by-month trend.

These are left for the same reason as before: fixing them needs a batch 3 written first.

Alone, the model still answers workflow requests with a single read, and still substitutes for things Jarvis can't do ("what is our profit" → the finance report, "send a whatsapp to Rahul" → an in-app reminder). In fallback mode the rules refuse those before the model is asked, which is why fallback is the only recommended mode.

Run it yourself: `cd backend`, set `JARVIS_LLM_PROVIDER=ollama JARVIS_LLM_MODEL=qwen3:4b JARVIS_LLM_TIMEOUT_MS=30000`, then `node scripts/jarvis-eval.js --brain hybrid --set all` (or `--brain model`, `--brain rules`; `--set core|unseen|all`).

## Not covered by automated tests (and why)

- **A real local model in CI.** CI has no model. The model path is tested with a stubbed Ollama response; the real-model numbers above are from a manual run on the laptop.
- **Real microphone audio.** Headless browsers have no microphone, and the Claude browser pane blocks it. Jarvis mode was driven by a scripted recogniser in vitest, in Playwright and in the dev browser, which exercises everything after speech becomes text. Untested:
  - how well Chrome's or Edge's own recogniser hears "Jarvis" in a noisy gym;
  - the push-to-talk silence detection.

  Both need a person in a real browser.
- **ElevenLabs for real.** No key was available, so the provider was tested against a stubbed API with the documented request shape (`xi-api-key` header, `/v1/text-to-speech/{voice}`, `model_id`, `voice_settings`). The first real call happens when the owner adds a key.
- **Postgres.** The Jarvis tests ran on SQLite. Their database helper supports Postgres through `TEST_DATABASE_URL`, but CI runs only a few named files on Postgres and these were not run on Postgres in this session. Jarvis SQL uses portable statements with explicit `org_id` filters.
- **Visual baselines.** 14 screens were already stale on `main`; not regenerated here (see JARVIS_2_ROADMAP.md).
