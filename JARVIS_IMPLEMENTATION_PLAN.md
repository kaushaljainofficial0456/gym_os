# Gym OS Jarvis: implementation plan

Order of work, what "done" means for each phase, and how each is tested.
Progress against this plan is tracked in `JARVIS_PROGRESS.md`.

The requested phase order was UI → voice → brain → registry → multi-step →
navigation → BI → security/tests → integration. **Decision:** the registry,
dispatcher and data tables are built first, because the UI, voice and brain
all render or call what the registry returns; building the UI first would
mean building it against a fake API, and fakes were ruled out. Each phase is
still tested before the next starts.

## Phase 0: audit and research (done)
- `JARVIS_FEATURE_INVENTORY.md`, `JARVIS_ARCHITECTURE.md`,
  `JARVIS_OPEN_SOURCE_RESEARCH.md`, this file.

## Phase 1: foundation (backend)
- Tables `jarvis_conversations`, `jarvis_messages`, `jarvis_runs`,
  `jarvis_audit` in `database/schema.sql`; RLS entries in `database/rls.sql`.
- `services/jarvis/config.js`, `inject.js` (in-process dispatch), `store.js`.
- Tests: dispatch reaches a real route with the caller's identity; inner 401
  never surfaces; self-calls refused.

## Phase 2: action registry
- `registry.js` + `actions/*` covering members, memberships, plans, payments,
  finance, trainers, attendance, staff, messages/reminders, AI Communication
  status, enquiries, insights, settings, navigation.
- Each action: zod input, permissions, risk, confirmation rule, run, verify,
  summarize.
- Tests: every action has a schema, a risk, permissions and examples; L3 always
  confirms; reads never confirm.

## Phase 3: brain
- `parser.js` (rules), `resolve.js` (fuzzy names, pronouns), `llm.js` +
  `planner.js` (optional model, validated, falls back).
- Tests: the 15 scenarios parse to the expected actions; multi-intent;
  pronouns; fuzzy names; ambiguity → question; missing slot → question;
  injection text in a request does not add actions.

## Phase 4: executor and multi-step
- `executor.js`: bounds, timeouts, retries for reads, confirmation
  checkpoints, verify, compensation, audit.
- `routes/jarvis.js`: status, chat, confirm, undo, conversations, audit,
  optional STT/TTS proxy; rate limits; owner gate.
- Tests (against real routes and an in-memory database): DB rows change only
  after confirmation; cancel leaves rows untouched; double confirm executes
  once; expired or foreign runs refused; cross-gym isolation; validation;
  duplicate member; failed transaction (overpayment) reports failure and
  writes nothing; a 3+-module request.

## Phase 5: navigation and BI
- Navigation registry (frontend) + `nav.open` action.
- Insights: revenue compare, pace estimate, retention, inactive members,
  trainer performance, attendance trend; actual vs estimate labels.
- Tests: numbers match the routes' own figures on seeded data.

## Phase 6: UI and voice
- Lazy `pages/jarvis/*`, route `/app/trainer/jarvis`, entry points in the
  owner sidebar/top bar/More and ⌘/Ctrl + J.
- Orb + waveform, states, composer, history, stop, mute, activity panel,
  confirmation sheet, suggestions, task progress, mic permission handling,
  reduced motion, keyboard and screen reader support, 320–1440 px.
- `vercel.json` `Permissions-Policy: microphone=(self)`.
- Tests: Playwright `e2e/jarvis.spec.js` (open, ask, confirm a write, cancel,
  keyboard, no horizontal scroll at 320/390/1440, mic unavailable fallback).

## Phase 7: integration and regression
- Full backend suite (`npm test` in `backend/`), frontend unit (`vitest`),
  production build + `check:bundle`, full e2e.
- `JARVIS_PROGRESS.md`, setup/deploy notes, PR.

## Out of scope (listed as follow-ups)
- Jarvis for managers (the permission model already supports it).
- Hands-free wake word and full-duplex barge-in (needs an always-on session).
- Hindi and other Indian-language commands (the parser is English-first;
  STT `hi-IN` works but intents are English keywords).
- Hardening `PATCH /clients/:id` trainer assignment for every caller.
