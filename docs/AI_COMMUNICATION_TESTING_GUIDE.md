# AI Communication testing guide

How the calling system is tested, what each suite proves, what it cannot prove,
and how to go from simulated tests to a first real call. **No automated test
places a phone call or calls a provider**: Plivo, Sarvam and the LLM are answered
by stubs or local fakes.

## 1. Running the tests

```bash
cd backend && npm test
```

Runs every backend test on SQLite (in memory). Postgres-only suites are skipped
without a database.

```bash
cd backend && TEST_DATABASE_URL=postgres://user:pass@localhost:5432/db node --test --test-concurrency=1 test/followups*.test.js
```

Runs the AI Communication suites on a real PostgreSQL (one schema per test,
dropped afterwards), including row-level security and concurrency. The database
must be UTF-8.

Frontend: `cd frontend && npx vitest run && npx vite build && npm run check:bundle`.
Admin: `cd admin && npx vite build`.

## 2. What each suite covers

| Suite | Tests | Proves |
|---|---|---|
| `followups.test.js` | core engine | schedules, consent, caps, billing holds, settlement, test mode |
| `followupsAiCalls.test.js` | 28 | AI conversations end to end in test mode, call-backs, tool contract, isolation |
| `followupsHardening.test.js` | provider contracts, security | Exotel/ElevenLabs payloads, signatures, tenant isolation, money reconciliation |
| `followupsPg.test.js` | PostgreSQL only | RLS on every follow-up table, concurrent ticks, races |
| `followupsRecordings.test.js` | recordings | WAV handling, joined call audio, prerecorded calls |
| `followupsRenewal.test.js` | 23 | the four-stage workflow: exact days, cancellation on renewal, the ten intents, the reminder consent gate, follow-up caps and spending limit, cost per call, owner API, 600 members |
| `followupsPlivo.test.js` | 12 | Plivo requests and errors, status mapping, XML, V3 signatures, the three hooks via the API, the AI-call hangup, **the tool route's `confirmed` fix**, voice session and result endpoints, live selection, stages 1-2 never using STT or an LLM, the AI-call cap, `chatRaw()`, owner test calls |
| `followupsVoice.test.js` | 12 | μ-law, TTS, the Sarvam STT client against a local socket, and **whole calls**: a test plays Plivo against the voice service and the real backend (offer then booking, opt-out, LLM failure hand-over, barge-in, silence, STT and TTS failure with a real staff call back, forged and finished calls, Plivo's handshake signature, capacity, draining, health, metrics, 20 calls at once isolated, two gyms at once through the real backend). **Full chain:** the scheduler places a stage-3 call through Plivo (mocked), Plivo's signed answer hook returns the stream XML, a signed WebSocket opens to the voice service, the conversation books a follow-up only after the yes, the signed result and the signed hangup land, and both usage reports show Plivo's price next to our estimate |

## 3. What is simulated, and what that cannot prove

| Real in the tests | Simulated |
|---|---|
| Barbell's backend, database, consent, bookings, opt-outs, billing, RLS (on Postgres) | Plivo's network (requests are checked against its documented shape) |
| The voice service's code: sessions, turn logic, protocol, μ-law, tools, results | Sarvam's servers (a local WebSocket plays Saaras; TTS returns test audio) |
| WebSocket handling, signatures, limits, draining | The LLM (a scripted function returns its JSON) |

The tests prove the plumbing and the rules. They cannot prove that a live Plivo
or Sarvam account accepts these exact requests, how well Saaras hears a real
member, or what a real model says. Those are covered by the benchmark and the
first owner test call below.

## 4. Latency benchmark (credit, no call)

On the voice service's host (Railway staging), with the Sarvam and LLM keys set:

```bash
npm run voice:bench -- --yes --turns 10 --lang en
```

It refuses to run without `--yes`. About 10 turns use roughly a minute of STT,
1,500 TTS characters and 10 LLM calls (a few rupees of Sarvam's free credit). It
prints p50/p95 for text-to-speech, end of speech to the final transcript, and the
LLM turn, plus the estimated reply time. Run it again with `--lang hi`.

## 5. The first real call

Follow [AI_COMMUNICATION_PROVIDER_SETUP.md, section 6](AI_COMMUNICATION_PROVIDER_SETUP.md):
a test call to the owner's own phone from Voices & AI agents → the agent → **Test
on my phone**. What to verify:

| Check | Where | Pass |
|---|---|---|
| The call rings and the greeting plays within about 2 s | your phone | yes |
| Plivo accepted our callbacks | Railway and Vercel logs | no 403; else retry with `PLIVO_SIGNATURE_MODE=log` and report |
| India anchoring | Plivo debug log | no hangup code 4590 |
| "I'll renew next Wednesday" → a reminder offer; yes → "I'll call you…" | your phone | it asks before booking |
| "Stop calling me" | your phone | apology, call ends |
| The record | Conversations; console usage | transcript, intent, summary; STT seconds, TTS characters, tokens; Plivo's price |
| Latency feels natural | your phone; `/metrics` `response_ms` p50/p95 | under about 2.5 s at p95 |

## 6. Acceptance checklist for the migration

- [x] Plivo through the existing telephony interface (`providers/plivo.js`)
- [x] Sarvam Saaras for STT, Bulbul for TTS (voice service)
- [x] LLM configurable (provider, model, token cap, timeout)
- [x] Four-stage workflow works with the new providers in simulated tests
- [x] Prerecorded stages use no STT, TTS-per-call or LLM
- [x] Call-back consent and opt-out intact (and the live route bug fixed)
- [x] Tenant isolation and webhook security tested
- [x] Estimates kept apart from provider-reported charges
- [x] Existing AI Communication features still pass their tests
- [x] Documentation
- [x] No real call placed; no deployment; no production migration
- [ ] Live verification: benchmark and owner test call (needs your accounts)
