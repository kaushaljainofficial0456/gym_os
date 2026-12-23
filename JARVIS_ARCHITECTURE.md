# Gym OS Jarvis: architecture

Jarvis is a voice- and text-driven assistant inside the owner workspace. It
understands a request, plans it, runs real operations through the existing
backend, checks the database result and reports back. This document describes
what was built, and why each decision was made. Decisions taken without the
product owner (who was asleep and delegated them) are marked **Decision**.

```
 Browser (owner)                              Backend (Express, same app)
 ───────────────                              ──────────────────────────
 Jarvis mode (lazy chunk)                     /api/jarvis  (routes/jarvis.js)
   voice: Web Speech API (STT + TTS)            requireAuth → owner gate → rate limits
   text box, voice bar                          │
   confirmation sheet  ─── POST /chat ───────►  planner ── rules parser (always)
   activity panel      ◄── reply, steps,  ───   │          └ optional LLM (env), validated
   navigation          ◄── pending, navigate    executor (bounded)
                                                 │  resolve names/pronouns
   POST /runs/:id/confirm ──────────────────►    │  validate input (zod)
                                                 │  permission + risk + confirmation
                                                 │  run action ──► in-process call to the
                                                 │                 EXISTING route
                                                 │                 (/api/manager/*, /api/admin/*,
                                                 │                  /api/clients/*, /api/messages…)
                                                 │  verify the DB row
                                                 │  audit (jarvis_audit)
                                                 └ reply composed from results (no model)
```

## 1. Principles

1. **No second implementation of business logic.** Every write goes through
   the route the owner's own screens use. Jarvis never writes `subscriptions`,
   `payments` or `clients` itself.
2. **The model never decides what is allowed.** Permissions, risk levels and
   confirmation rules live in the server-side action registry. A plan from a
   model is a suggestion validated against it, exactly like a plan from the
   rule parser.
3. **Tool results are data.** Action results (which contain member-entered
   text such as names and notes) are never sent back to a model. Replies are
   composed deterministically from structured results.
4. **₹0 by default.** The default brain is a deterministic rule-based parser.
   Voice uses the browser's built-in speech APIs. Every paid or remote
   provider is opt-in by environment variable and goes through the existing
   zero-cost gate (`ALLOW_PAID_AI`).
5. **Jarvis is optional.** `JARVIS_ENABLED=false`, a missing table, or a
   failing provider turns Jarvis off with a clear message; nothing else in the
   app depends on it.

## 2. Backend

### 2.1 Files

| File | Role |
|---|---|
| `backend/src/routes/jarvis.js` | `/api/jarvis/*`: status, chat, confirm, conversations, audit, optional STT/TTS proxy |
| `backend/src/services/jarvis/config.js` | env parsing, defaults, kill switch |
| `backend/src/services/jarvis/inject.js` | in-process dispatcher into the same Express app |
| `backend/src/services/jarvis/registry.js` | the action registry: definitions, catalogue, permission + risk checks |
| `backend/src/services/jarvis/actions/*.js` | one module per business area |
| `backend/src/services/jarvis/resolve.js` | fuzzy member / trainer / plan resolution, pronouns |
| `backend/src/services/jarvis/parser.js` | deterministic intent parser (multi-intent, dates, amounts) |
| `backend/src/services/jarvis/llm.js` | optional LLM planner (Ollama, OpenAI-compatible, existing providers) |
| `backend/src/services/jarvis/planner.js` | picks LLM or rules, validates every step against the registry |
| `backend/src/services/jarvis/executor.js` | bounded multi-step executor with checkpoints, verify, compensation |
| `backend/src/services/jarvis/store.js` | conversations, messages, pending runs, audit rows |
| `backend/src/services/jarvis/insights.js` | read-only BI queries that have no route (last visit per member) |
| `backend/src/services/jarvis/text.js` | money/date/list formatting for replies |

### 2.2 In-process dispatch (how actions call existing logic)

**Decision:** actions call the existing HTTP routes *in process*, through the
same Express app, rather than importing route internals or re-implementing
their SQL.

`inject.js` builds a Node `IncomingMessage`/`ServerResponse` pair, sets the
already-parsed JSON body, forwards the owner's own credential (the bearer
token or `sk_token` cookie value that `requireAuth` just verified), and calls
`app.handle(req, res)`. The response is captured in memory.

Why:
- The full gate stack runs again for every call: `requireAuth` (deactivated
  account, suspended gym, demo gate), `resolvePortalAccess`, `can(permission)`,
  zod validation, rate limits, idempotency, transactions with `app.org_id`,
  and the route's own `gym_audit_logs` entry. Jarvis cannot be more permissive
  than the screen, by construction.
- No refactor of the 1,700-line `manager.js` was needed, so nothing existing
  could break.
- It works identically on a long-running server, in tests and on Vercel
  (no loopback network call, no second function invocation).

Safety details:
- The credential stays server-side; it never appears in a plan, a prompt, a
  log line or a response.
- Inner calls carry `x-jarvis-call: 1`; `/api/jarvis` refuses them, so Jarvis
  cannot call itself.
- An inner `401` is reported to the browser as `403`/`409`, never `401`:
  `api.js` signs the user out on any 401 (see memory "401 means signed out").
- Every inner call has a timeout (`JARVIS_STEP_TIMEOUT_MS`, default 15 s).

### 2.3 The action registry

Each action is a plain object:

```js
{
  id: 'memberships.freeze',
  module: 'memberships',
  title: 'Freeze a membership',
  description: '…',                 // also the LLM catalogue text
  risk: 'L2',                       // L1 read · L2 reversible write · L3 destructive/financial/bulk
  permissions: ['memberships.manage'], // Manager Portal permission keys
  confirm: 'always' | 'never' | (params, ctx) => boolean,
  input: zodSchema,                 // validated after resolution
  slots: { member: { ask: 'Which member?' }, reason: { ask: '…', default: … } },
  examples: ['freeze Rahul', 'pause Priya's membership for travel'],
  resolve: async (ctx, raw) => params,   // names → ids, pronouns → ids
  prepare: async (ctx, params) => preview, // dry run for the confirmation sheet
  run: async (ctx, params) => result,      // calls existing routes via ctx.call
  verify: async (ctx, params, result) => { ok, detail }, // reads the real row back
  compensate: async (ctx, params, result) => …,          // optional undo
  summarize: (result, params) => ({ text, speak, display, refs }),
  navigate: (params, result) => ({ page, query }),        // optional
}
```

**Risk levels and confirmation**

| Level | What | Confirmation |
|---|---|---|
| L1 | reads, reports, navigation | never; runs when authorised |
| L2 | reversible writes: check-in, note, freeze/unfreeze, extend, assign trainer, renew, record payment, one reminder, add enquiry | **Decision:** confirmed whenever money moves or a member's access changes (renew, record payment, add member, freeze, extend, assign trainer); check-in, note, unfreeze, reactivate and enquiries run directly and are shown in the activity panel with their undo |
| L3 | cancel membership, deactivate member, refund/correction, bulk reminders (2+ members), plan price change, activation policy | always, with a typed reason where the route needs one; the sheet names every affected member and amount |

Confirmation is **server-held**: when a step needs confirmation the executor
stores the plan in `jarvis_runs` with status `pending`, an expiry
(`JARVIS_CONFIRM_TTL_MIN`, default 10 min) and, for money writes, the
idempotency key the route will use. The browser can only answer
`confirm`/`cancel` for that run id; it cannot alter the parameters. The status
flip `pending → confirmed` is a single conditional `UPDATE`, so a double tap
or two tabs execute once.

**Permissions.** Jarvis is owner-only (`role = GYM_OWNER`, checked with
`resolvePortalAccess`, which re-reads ownership from the database). Each
action also lists the portal permissions it needs; the owner holds them all
today, and the list is there so a later "Jarvis for managers" inherits the
right limits without new code. The target route checks again.

### 2.4 Understanding requests

**Rule parser (default, always available).** `parser.js` turns text into a
list of intents:
- splits multi-intent requests on "and", "then", "also", ";" and sentence
  breaks, keeping phrases like "this month and last month" together;
- recognises each action by keyword patterns with priorities;
- extracts slots: dates ("today", "tomorrow", "yesterday", "this/last month",
  "in 3 days", "15 days"), amounts ("₹1,500", "1500 rupees", "1.5k"), payment
  methods (cash, UPI, card, bank transfer), plans (by name or duration word),
  phone numbers, emails, quoted reasons ("because …", "for …");
- marks pronouns ("them", "those members", "him", "her", "that member") as
  references to the conversation's last result.

**Optional LLM planner.** With `JARVIS_LLM_PROVIDER` set (Ollama, a local
OpenAI-compatible server such as llama.cpp, or a free tier through the
existing `aiProvider.js` gate), the model receives only: the request text,
the action catalogue (ids, descriptions, parameter names) and the *labels* of
the last result set. It returns JSON steps. The planner drops unknown actions,
validates parameters, applies the registry's own risk and confirmation rules,
and falls back to the rule parser on any timeout, invalid JSON or empty plan.

**Resolution.** `resolve.js` turns "Rahul" into a member id using the Manager
Portal search, ranking by exact name, prefix, token and edit distance. One
clear winner is used; several close matches produce a clarifying question
with options; none produces "I couldn't find a member called …". Pronouns use
the conversation context (last member list, last single member).

**Slot filling.** A missing required value ("add member Rahul" has no phone)
produces one question for the first missing field. The partial step is saved
in the conversation; the next message fills it.

### 2.4a The hosted models, and answers paid for once

`plan()` runs first. `consult.js` then decides whether the turn needs a hosted model: small talk with
something to say, a general question, something to write, or a request the rules only half read. Clear
requests and refusals never go. `brain.js` asks the providers in order; if none answers, the built-in
reading stands.

**Kept answers (`answers.js`, `jarvis_answers`).** Before a model is asked, the question is looked up:
1. It is folded to what it asks: spelling, filler, word order, a few synonyms. "Whey vs casein" is
   "difference between casein and whey"; "kg to pounds" is not "pounds to kg".
2. The hash of that, with the language and voice/text, finds the kept answer. It costs nothing.
3. If there is none, up to three close kept questions go along with the question. The model may reply
   `SAME 2`; that wording is then kept too and is free from then on. A question with another number,
   a "not" or the opposite word is never offered.

What may be shared is decided before asking. A question about the asker, about what was said before, or
about today is asked in the normal way and never kept. One that could be shared is asked **without the
conversation, notes, figures or date**, so there is nothing of the gym to repeat; the model marks an
answer that depends on the asker with `[once]`. Names in the words, or words read as a name, rule it out.

| Kept | For | Reused |
|---|---|---|
| a general answer | 180 days; one about Barbell only until the app's handbook changes | at once |
| a joke, small talk, a written message | 90 days | after 8, 4 or 3 different ones are collected, never twice in a chat |
| what a request meant, look-ups only | 120 days, or until the actions change | planned and permission-checked again for whoever asks |
| something looked up on the web | 2 hours, the same day, with its sources and time; scores and share prices never | at once |

"That's wrong" takes the answer out for every gym, asks the model again with that said, and keeps
nothing for that question for 30 days.

### 2.5 Executor

- At most `JARVIS_MAX_STEPS` (default 6) steps per request; extra intents are
  reported as not run.
- Per-step timeout; a total turn budget of 45 s.
- L1 reads retry once on a 5xx or timeout. Writes never retry blindly: money
  writes reuse their idempotency key, so the one retry the route allows lands
  once.
- Steps run in order; a step can consume the previous step's result
  (`$prev`), e.g. "members with no visit in 15 days → send them a reminder".
- A step that needs confirmation stops the run and stores the rest; after
  confirmation the run continues from there.
- After every write `verify()` reads the real row back (e.g. the subscription
  is `PAUSED`, the payment row exists with the amount, `clients.trainer_id`
  equals the trainer). Success is only claimed when verification passes; a
  write that returned 2xx but fails verification is reported as "done but not
  confirmed".
- Compensation: when a later step of a workflow fails, earlier steps that
  declare `compensate()` (check-in → unmark, freeze → unfreeze) are offered as
  one-tap undo. **Decision:** money is never auto-reversed; a recorded payment
  stays and the reply says so, because an automatic refund is itself an L3
  action that needs the owner.
- Every step writes a `jarvis_audit` row: user, gym, conversation, run,
  action, risk, parameters (ids, not free text), confirmation state, status,
  result summary, error, duration.

### 2.6 Deterministic workflows

Some requests are fixed multi-step workflows rather than free plans:
- **Renewal desk:** members expiring in N days → renewal reminder to them
  (L3 when 2+).
- **Win-back:** no visit in N days → "we miss you" reminder.
- **Morning brief:** today's revenue + check-ins + renewals due + dues.
- **Collect:** find member → show dues → record payment (confirmed).

### 2.7 Business intelligence

`insights.*` and `finance.*` actions are explainable rules on real rows:
- revenue today / month / range: net collected (payments + adjustments) from
  `/manager/reports`;
- this month vs last month: month-to-date against the same days last month,
  plus last month in full; both labelled;
- pace to month end: labelled **estimate** (daily average × days in month);
- retention: renewal rate (`/manager/reports`) and churn (`/admin/analytics`);
- inactive members: active membership and no check-in (attendance register
  or a door entry) in N days, read-only query in `insights.js`;
- trainer performance: clients, at-risk clients, days in last 7
  (`/admin/trainers`), ranked with the rule shown;
- attendance trend: 14-day visits (`/manager/dashboard`).

Every number in a reply is marked `actual` or `estimate` in the structured
result, and the UI shows an "Estimate" label next to estimates.

### 2.8 Data

New tables (in `database/schema.sql`, so `db:init` creates them and
`db:check` requires them):

| Table | Purpose |
|---|---|
| `jarvis_conversations` | one row per conversation: org, user, title, `context_json` (last result set, pending slot-fill) |
| `jarvis_messages` | user and assistant turns, with structured `data_json` |
| `jarvis_runs` | pending/confirmed/cancelled/expired plans awaiting confirmation |
| `jarvis_audit` | one row per executed or refused step |
| `jarvis_memory` | what each owner taught Jarvis |
| `jarvis_answers` | answers to general questions, for every gym (2.4a). The only one without `org_id`: platform-level, no row security, nothing of a gym in it |

The others carry `org_id` and are read with `org_id = ? AND user_id = ?`.
**Production needs `npm run db:init` before deploy** (the `db:check` gate
fails otherwise; see `skos-prod-deploy-db-check-gate`).

### 2.9 Security

- Owner only; every query filtered by the token's org; inner calls re-check.
- Rate limits: chat 30/min per user, confirm 30/min per user, a per-gym cap of
  600 turns per day, STT/TTS 20/min.
- Input: text ≤ 600 characters, control characters stripped.
- Prompt injection: the model (if any) never sees tool results; member text is
  never interpreted as instructions; parameters are re-validated by zod and by
  the target route.
- No credentials, costs or other gyms' data ever reach a prompt.
- Audit rows store ids and enums, not free text from members.

### 2.10 API

| Method | Path | Body | Returns |
|---|---|---|---|
| GET | `/api/jarvis/status` | | `{ enabled, brain, voice, suggestions, actions[] }` |
| POST | `/api/jarvis/chat` | `{ text, conversationId? }` | `{ conversationId, reply, steps[], pending?, clarify?, navigate?, suggestions }` |
| POST | `/api/jarvis/runs/:id/confirm` | `{ decision: 'confirm' \| 'cancel' }` | same shape as chat |
| POST | `/api/jarvis/undo/:auditId` | | runs a step's compensation (confirmed undo) |
| GET | `/api/jarvis/conversations` | | recent conversations |
| GET | `/api/jarvis/conversations/:id` | | messages |
| DELETE | `/api/jarvis/conversations/:id` | | deletes the owner's own conversation |
| GET | `/api/jarvis/audit` | | the gym's Jarvis audit log (owner) |
| POST | `/api/jarvis/stt` | `{ audio, mime }` | `{ text }`; 503 unless `JARVIS_STT_URL` is set |
| POST | `/api/jarvis/tts` | `{ text }` | audio; 503 unless `JARVIS_TTS_URL` is set |

## 3. Frontend

### 3.1 Placement and loading

- Route `/app/trainer/jarvis`, owner only, inside `TrainerLayout`.
- **One lazy entry** (`pages/jarvis/JarvisMode.jsx`) holds everything; its CSS
  (`jarvis.css`) is imported by that entry, so nothing lands in `theme.css`
  (initial-CSS budget) and the initial JS budget is untouched.
- Opened from a "Jarvis" button in the owner's sidebar and top bar, from
  More, and with ⌘/Ctrl + J.
- Rendered as a full-viewport layer portalled to `document.body` (memory:
  transformed ancestors break `position: fixed`).

### 3.2 The look (redesigned 2026-12-23)

The first version was a dark graphite "mode" with an electric-blue orb. The
owner called it bad and generic, and they were right: it looked like every AI
demo and like nothing else in Barbell.

Now Jarvis is a page of the same app: its colours, both themes, the gym's own
branding, one column. The one thing that is its own is **the bar**
(`VoiceBar.jsx`): a loaded barbell, drawn the way the Barbell logo is, whose
plates come off and become the voice. Rules it follows:

- Before anything is said: a greeting, the bar, what needs the owner today.
  After that, only the conversation. Everything rare is behind More.
- The greeting and the words being heard are the only serif text.
- An answer is words, then its data on one surface with hairlines. No boxes in
  boxes, no coloured tiles, no badges.
- The accent colour means a live voice, nothing else.
- Motion only while something happens. Idle draws nothing.

### 3.3 States

`idle, standby, awake, followup, listening, transcribing, thinking, executing,
confirm, speaking, error, paused, disabled`. The bar, the words beside it and
an `aria-live` region follow the same state:

| State | The bar |
|---|---|
| idle, confirm | a barbell, still |
| standby | a barbell; the shaft hums when the microphone hears a sound |
| listening, awake, followup | the owner's voice, newest in the middle |
| thinking, executing | one soft swell along the bar |
| speaking | Jarvis's own voice |

With `prefers-reduced-motion` each state is one still shape. The words always
say the state too.

### 3.4 Voice

- **Speech to text:** `SpeechRecognition` / `webkitSpeechRecognition`,
  `en-IN`, interim results shown live. Tap to talk (`useVoice.js`), or Jarvis
  mode (`wake.js`), which is off until switched on and pauses with the tab.
- **What each browser really does** (measured 2026-12-23 with recorded voices
  against the real services; the phone rows come from documented behaviour and
  scripted tests, not from a phone):

  | Browser | Behaviour | What Jarvis does |
  |---|---|---|
  | Edge, computer | handed the 48 kHz microphone track, its service answers with *empty* finals for ever | feeds it a 16 kHz track; two blank results in a row fall back to the plain microphone |
  | Chrome, computer | takes the track at any rate | 16 kHz track as well |
  | Brave | every session ends at once with `network` | second ear, or says which browser to open |
  | Chrome, Android | one sentence per session, repeats finals | `continuous` off, repeats collapsed, a request split over sessions is joined |
  | Safari, iPhone | a session can stop without saying so | watchdog restart; half duplex |
  | other iPhone browsers, Home Screen app, Firefox | no recogniser | second ear, or says what to open |

  A result with no words in it proves nothing: "the track works" is only
  believed once words arrive.
- **Phones are half duplex:** Jarvis stops listening while it speaks, or it
  hears itself. It keeps the screen awake while Jarvis mode is on.
- **The second ear** (`clipEar.js`): where the browser has no recogniser and
  `JARVIS_STT_*` is set. It has the recogniser's own interface, so `wake.js`
  can't tell the difference. The device cuts the sound into sentences and
  posts each to `/stt`; the wake word is still checked on the device.
- **Mic permission:** feature-detected; a refusal, or a browser that can't
  hear, gets one plain sentence on what to do (`hearing.js`). Production needs
  `Permissions-Policy: microphone=(self)` (in `vercel.json`).
- **Text to speech:** `speechSynthesis` with a system voice (no cloned
  voices), a short spoken summary, mute toggle remembered on the device.
- **Stop / interrupt:** cancels speech, stops listening and aborts the
  in-flight request. A write the server already committed stays committed, and
  the UI says so.
- **Optional server voice:** `JARVIS_STT_URL` (an OpenAI-compatible
  `/v1/audio/transcriptions`, e.g. faster-whisper-server) and `JARVIS_TTS_URL`
  (`/v1/audio/speech`, e.g. Kokoro-FastAPI). Off by default.
- Note for owners: Chrome's built-in recognition sends audio to Google's
  speech service; Safari uses Apple's. Typing avoids that.

### 3.5 Navigation registry

`navRegistry.js` lists every page Jarvis may open, with the query parameters
that page already reads (`?q=`, `?new=1`, `?record=1`, `?tab=`, `?status=`).
The server returns `{ page, query }` with a registry key, never a URL; the
client maps it with `navigate()`. Unknown keys are ignored.

### 3.6 Components

| File | Role |
|---|---|
| `pages/jarvis/JarvisMode.jsx` | the page: greeting, bar, conversation, composer |
| `pages/jarvis/JarvisHost.jsx` | Jarvis mode's small bar and answer card on every other page |
| `pages/jarvis/VoiceBar.jsx` | the bar: barbell at rest, voice while there is one |
| `pages/jarvis/Panels.jsx` | the sheet behind More: what you can ask, voice, briefing, learned, activity, conversations |
| `pages/jarvis/useJarvis.js` | state machine and API calls, conversation persistence |
| `pages/jarvis/useVoice.js` | tap to talk |
| `pages/jarvis/wake.js` | Jarvis mode: the ear, "Jarvis", requests, replies |
| `pages/jarvis/hearing.js` | what this device can hear with, and what to do when it can't |
| `pages/jarvis/clipEar.js` | the second ear: sentences to the server's speech-to-text |
| `pages/jarvis/speech.js` | the voice, its levels, the chimes |
| `pages/jarvis/ConfirmSheet.jsx` | confirmation sheet (portal, `useDialog` focus trap) |
| `pages/jarvis/Activity.jsx` | what was done: steps, status, verification, undo |
| `pages/jarvis/Results.jsx` | an answer's data (numbers, lists, comparisons, reports) |
| `pages/jarvis/navRegistry.js` | navigation registry |
| `pages/jarvis/jarvis.css` | scoped `.jv` styles |

### 3.7 Accessibility and layout

- Keyboard: every control reachable; Esc closes the sheet, then Jarvis;
  ⌘/Ctrl + J toggles; Enter sends; focus returns to the opener.
- Screen readers: the conversation is a `log` with `aria-live="polite"`;
  the state line is `role="status"`; the bar is one button with a state-specific
  label.
- 320–1440 px with no horizontal scroll: one column everywhere, at most
  720 px wide; `minmax(0,1fr)` grids; text fields at 16 px on touch devices (iOS zoom rule).
- Hit targets ≥ 44 px; safe-area insets respected.

## 4. Configuration

| Variable | Default | Meaning |
|---|---|---|
| `JARVIS_ENABLED` | `true` | kill switch |
| `JARVIS_LLM_PROVIDER` | `rules` | `rules`, `ollama`, `openai_compat`, or `groq`/`gemini`/`openrouter`/`openai` (these need `ALLOW_PAID_AI=true` and their key, as everywhere else in the app) |
| `JARVIS_LLM_BASE_URL` | — | for `openai_compat` (e.g. `http://127.0.0.1:8080/v1` for llama.cpp) |
| `JARVIS_LLM_MODEL` | provider default | model id |
| `JARVIS_LLM_TIMEOUT_MS` | `8000` | planner timeout before falling back to rules |
| `JARVIS_MAX_STEPS` | `6` | steps per request |
| `JARVIS_STEP_TIMEOUT_MS` | `15000` | per inner call |
| `JARVIS_CONFIRM_TTL_MIN` | `10` | pending confirmation lifetime |
| `JARVIS_STT_URL` / `JARVIS_TTS_URL` | — | optional server voice |
| `JARVIS_STT_KEY` / `JARVIS_TTS_KEY` | — | optional bearer keys for those servers |

## 5. Failure modes

| Failure | Behaviour |
|---|---|
| Jarvis disabled or tables missing | `/api/jarvis/status` says so; the button shows "Jarvis is off"; the app is unaffected |
| LLM down / slow / invalid | rule parser takes over for that turn; the status shows the active brain |
| Browser has no speech API / mic denied | text input; a one-line explanation |
| Route refuses (403/409/422) | the route's own message is relayed; nothing is claimed |
| Write succeeds, verification fails | "Saved, but I couldn't confirm it; please check" + link |
| Network drop mid-turn | the UI shows the error; a committed write stays committed, and the conversation reloads it |

## 6. Decisions made while building (where this differs from the plan above)

- **An ordinary page, not a full-viewport layer.** Jarvis is one column in the
  workspace, in the app's own colours (§3.2). The sidebar, phone tab bar and
  compact title keep working, so the owner never loses their place. Only the
  sheets (confirmation, and everything behind More) are portalled to `<body>`,
  through the app's own `Sheet`.
- **Confirmations use the app's own Sheet, in the app's theme.** A
  confirmation is the app asking, so it looks like every other app dialog
  and not like the assistant.
- **Where the entry points sit.** "Ask Jarvis" is a search-field-like pill
  above the eight owner sections, not a ninth section. On a phone it is the
  barbell button in the top bar, beside the Jarvis mode mic. On More it is first, under "Assistant".
  ⌘/Ctrl+J opens it from anywhere. The More tab stays lit while Jarvis is
  open.
- **Voice confirmation.** A spoken "yes" confirms L2 only. L3 needs the
  button, and the server enforces this as well.
- **Same-name members.** When two members share a name, the options Jarvis
  offers carry their ids in the server's own conversation state and use
  labels that tell them apart, so a tap picks exactly one. Ids are never
  accepted from the client or the model.
- **Trainer names.** A spoken word that matches nothing in a trainer's name
  rules that name out, so "Vikram B" is not "Vikram A".
- **The duplicate-member pre-check** reads the same rows the registration
  route checks and gives the same answers. The route stays the authority.
- **Verification shown honestly.** "Verified" appears only on writes whose
  result was read back. Reads are labelled "From your records" or "Estimate" instead.

See JARVIS_SETUP.md for deployment and limits, and JARVIS_PROGRESS.md for
status.

## 7. Assessment against the "elite assistant" brief (2026-12-13)

This section answers Part 1 of the brief: what works, what is unreliable,
what is missing, what to reuse, which model, whether fine-tuning is right,
and where data matters more than a bigger model. Every number here was
measured in this repository; where a number came from an earlier round it
says which report it is in.

### 7.1 What works (measured)

| What | How it was measured | Result |
|---|---|---|
| Understanding in the owner's words (own-written) | `scripts/jarvis-bench.js --split all`: 6,963 requests from 261+ patterns, noise added | 92.0% right, 3.7% wrong action, 243 missed |
| The labelled core set | `scripts/jarvis-eval.js` | 96/96 |
| Fillers and wrappers ("jarvis … jarvis", "I need you to", "quickly") | scratch wrapper check | 100%, 0 lost |
| Safety of changes | `jarvis.test.js` + `jarvis2.test.js` (125 tests): Confirm for L2/L3, gym isolation, run-once confirmation, undo, audit | all pass |
| Not acting on what isn't for Jarvis | CLINC150 + MASSIVE en/hi (56,742 sentences, none about a gym) | changes planned: 1,715 → 519 (see `JARVIS_TRAINING_DATASET_RESEARCH.md`) |
| Real yes/no at a Confirm card | SGD user turns (165,004 unique) | plain yes understood 0.5% → 43.2%, plain no 0.1% → 37.4%; unclear replies keep the card waiting |

### 7.2 What is unreliable (measured)

- **Unseen phrasing styles.** On the phone-style sealed set
  (`scripts/data/jarvis-heldout-4.json`, 920 requests written by a local
  model as a hurried owner types) Jarvis is right 44.8% of the time with no
  model and 56.1% with the local model, and **wrong 29.6% / 36.6%**. Those
  sentences often describe a situation ("rahul just paid 1500 cash") rather
  than name a task. Scored strictly on the same sentences as the dataset's
  external split (the whole label must match), it is 39.2% right and 39.8%
  wrong. Of 166 wrong changes there, 161 wait at Confirm and 5 are small
  rule-made changes that run at once with Undo (a check-in, a note, a
  lead's stage).
  A wrong read wastes the owner's time. This is the largest weakness.
- **Hinglish**: 74.9% right on the benchmark's Hinglish items (858 of 1,145)
  against 92.0% overall.
- **One author.** The benchmark, the training text and the fixes were
  written by the same hand (or by one local model). Real owners' sentences
  have never been scored. Every percentage above is an upper bound on what
  owners will see.
- **Voice in a real room.** The browser's speech recogniser (`en-IN`) was
  tested with typed and synthetic input, never with the owner's real
  microphone, accent and gym noise. ElevenLabs speech is wired but its
  quality was not judged by the owner.

### 7.3 What is missing

| Missing | Why it matters | Status |
|---|---|---|
| Real owners' sentences | the only honest test set | needs real use; per-owner "teach me" memory is built and stores them per gym |
| Kannada | asked for in Part 4 | **not supported.** MASSIVE has kn-IN (in the tarball, not extracted), but nobody who reads Kannada has checked anything; no claim is made |
| A generative model in production | Vercel functions cannot reach a laptop's Ollama | production runs rules + trained tier only (works with no key); a model needs a server the backend can reach (`JARVIS_DEPLOYMENT_GUIDE.md`) |
| Expenses / profit | Part 12 asks for profit | the app records no expenses; Jarvis says so instead of inventing a figure |
| Bulk add ("add 10 members") | Part 8 | members are added one at a time, each with its own Confirm |

### 7.4 What to reuse (and not rebuild)

Everything that touches data already exists and is reused, never copied:
the action registry (81 actions: L1 53, L2 21, L3 7) dispatches to the
app's own routes in-process (§2.2), so auth, gym isolation, validation and
audit are the app's own. The executor (§2.5) owns Confirm, run-once,
verify and undo. The brief's "tool-calling robustness" (Part 7) is already
how actions work: a plan is data, the registry checks every step's
permission and risk, a model's output is schema-limited to this person's
actions, and tool results never become instructions (finding 27 in
`JARVIS_SECURITY_AUDIT.md` and earlier).

### 7.5 The model

Understanding runs in four tiers, cheapest first: hand-written rules
(`parser.js`), the **trained tier** (`intent.js`: TF-IDF centroid +
nearest-neighbour over word, word-pair and letter-triple features, trained
in-process from `training.js` and the benchmark's dev patterns, ~1–8 ms),
then an optional local model (Ollama `qwen3:4b-instruct-2507`, 4-bit,
on the laptop's RTX 4050) as a fallback. Hosted models are off by default
and never switched on silently (§4). The trained tier is the part that
ships to production with no service and no key.

### 7.6 Is fine-tuning appropriate?

Not first, and not for the generative model yet. The reasoning:

1. **Where it would run.** A fine-tuned 4B model only helps where a model
   runs. Production (Vercel) has none, so it would help the laptop and any
   self-hosted install, not the gyms using the hosted app.
2. **What limits accuracy.** On text written the way the training text is
   written, Jarvis is at 91%; on a new style it falls to 45%. That is a
   data-coverage gap, not model size: the local 4B model only lifts the
   new style from 44.8% to 56.1% and adds wrong answers.
3. **What fine-tuning would learn from.** The only Gym OS–specific data
   is what we write ourselves. Fine-tuning on it teaches our own style
   harder, which is exactly the failure above. Real owner sentences would
   change this answer.
4. **What can be trained honestly now.** The in-process classifier can be
   retrained on a larger, validated Gym OS dataset (Part 3) and scored on a
   split it never saw, with no download. That is done in this round and
   reported in `JARVIS_MODEL_EVALUATION.md`.

A LoRA fine-tune of the local model stays a documented, optional step
(`JARVIS_TRAINING_GUIDE.md`), needing about 3–4 GB of Python packages and
weights that are downloaded only with the owner's yes.

### 7.7 Where datasets matter more than a bigger model

- **Negative examples** (sentences that are not for Jarvis): CLINC150 and
  MASSIVE cut planned changes on everyday sentences by 70% with no model.
- **Replies in a conversation** (yes, no, wait, thanks, bye): SGD turned
  "yes please, go ahead" from not understood into a yes.
- **New phrasing styles of the gym's own tasks**: only Gym OS's own data
  can cover these, and the best source is real owners via the per-gym
  "teach me" memory. A bigger model narrows this gap a little and costs a
  server; data closes it.
