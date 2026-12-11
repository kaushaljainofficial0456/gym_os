# Jarvis 2.0 — test report

Rule for every test here: **a reply that says "done" proves nothing.** Writes are checked in the database (or by reading the record back through the app's own route), refusals are checked by asserting nothing was written, and isolation is checked from the other gym's side.

## Results (2026-12-11, branch `claude/clever-franklin-e0a935`)

| Suite | Result |
|---|---|
| Backend, full (`cd backend && node --test`) | 2,209 passed, 0 failed, 14 skipped (2,223) |
| `backend/test/jarvis.test.js` (Jarvis 1) | 33/33 |
| `backend/test/jarvis2.test.js` (Jarvis 2.0) | 19/19 |
| Planner eval (`npm run eval:jarvis`) | rules 89/89 (100%), p95 3 ms |
| Planner eval with a real local model (Ollama `qwen3:4b`, see below) | rules first, model as fallback: 89/89 labelled, 30/35 unseen |
| Frontend unit (`cd frontend && npx vitest run`) | 293/293 |
| Build + bundle budgets (`npm run build && npm run check:bundle`) | all met; initial JS 92.6/95 kB, initial CSS 20.8/21 kB |
| `frontend/e2e/jarvis.spec.js` (desktop, Chrome) | 12/12 |
| Full desktop e2e (`npx playwright test --project=desktop`, Chrome, ports 4310/4311) | 143/143 passed (5.6 min) |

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
| Voice settings | e2e: conversation mode off by default, kept after reload, put back |
| Browser compatibility | e2e on Chrome (and Edge in J1); no sideways scroll 320–1440 px; Firefox has no speech recognition, so the page offers typing (documented) |

## Local model

With the owner's OK, Ollama 0.40 and `qwen3:4b` (2.5 GB, 4-bit) were installed on the development laptop (RTX 4050, 6 GB) and the planner was scored against it. Two sets, both in `backend/src/services/jarvis/evalset.js`:

- **labelled (89)**: the requests the rules were built and tested against;
- **unseen (35)**: phrasings written *after* the rules, which the rules were not tuned to, including slang, Hinglish, indirect requests, and three things Jarvis cannot do (which must plan nothing).

| Planner | labelled 89 | unseen 35 | latency (unseen) |
|---|---|---|---|
| rules only (the default) | 89 (100%) | 19 (54%) | p95 5 ms |
| model only (`JARVIS_LLM_MODE=primary`) | 73 (82%) | 28 (80%) | p50 0.9 s, p95 1.4 s |
| **rules, then the model when they don't understand (`fallback`)** | **89 (100%)**, model asked 0 times | **30 (86%)**, model asked 13 times | p50 1 ms, p95 1.4 s, max 2.4 s |

The first cold call after the model loads takes up to 30 s; after that it stays loaded for 5 minutes.

What the scores changed in the code (all in this branch):
- The model's context window is set to 8,192 tokens. Ollama's default of 4,096 would cut the start of the ~4k-token prompt.
- The prompt tells the model to plan nothing rather than substitute an action, and to prefer a workflow for overviews and reviews. Labelled-set accuracy went from 70 to 73.
- The rules now refuse "erase X from the system", "after costs", "margins" and "net income" (they had answered "how much did we make after costs" with plain revenue).
- A reminder with nobody worked out, in a sentence that clearly said who ("ping the guys whose plans end tomorrow"), now gets a model try in fallback mode instead of only "who should I remind?".

What it still gets wrong, and why fallback is the right mode:
- Alone, the model answers workflow requests ("collection report", "monthly business report") with a single read.
- Alone, it still substitutes: "what is our profit" → the finance report, "send a whatsapp to Rahul" → an in-app reminder. In fallback mode the rules refuse these before the model is asked.
- In fallback mode, 5 unseen requests still miss. Three are the rules being confidently wrong, so the model is never asked: "give kabir another 3 months, he paid cash" records a payment instead of renewing, "leads we haven't called back" lists all leads, "which trainers didn't turn up today" lists trainers. The other two are model answers: "how did we do last month money wise" gets the finance report instead of revenue, and "ping the guys whose plans end tomorrow" gets the expiring list without the reminder. These were left unfixed on purpose: fixing the rules against the unseen set would make it a second labelled set. New unseen cases are needed first.

Run it yourself: `cd backend`, set `JARVIS_LLM_PROVIDER=ollama JARVIS_LLM_MODEL=qwen3:4b JARVIS_LLM_TIMEOUT_MS=30000`, then `node scripts/jarvis-eval.js --brain hybrid --set all` (or `--brain model`, `--brain rules`; `--set core|unseen|all`).

## Not covered by automated tests (and why)

- **A real local model in CI.** CI has no model. The model path is tested with a stubbed Ollama response; the real-model numbers above are from a manual run on the laptop.
- **Real microphone audio.** Headless browsers have no microphone; the voice hook's silence detection and conversation mode were checked by reading and in a desktop browser, not by an automated test.
- **Postgres.** The Jarvis tests ran on SQLite. Their database helper supports Postgres through `TEST_DATABASE_URL`, but CI runs only a few named files on Postgres and these were not run on Postgres in this session. Jarvis SQL uses portable statements with explicit `org_id` filters.
- **Visual baselines.** 14 screens were already stale on `main`; not regenerated here (see JARVIS_2_ROADMAP.md).
