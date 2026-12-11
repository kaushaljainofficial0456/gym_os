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
   text box, orb, waveform                      │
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

All carry `org_id` and are read with `org_id = ? AND user_id = ?`.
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

### 3.2 Reconciling the look with the owner design rules

The owner workspace must keep the client app's warm palette with tinted round
line icons; saturated iOS colour tiles were rejected as childish. The owner
asked for a dark graphite/navy Jarvis with an electric-blue accent.

**Decision:** Jarvis is a self-contained immersive *mode*, not a restyle of
the workspace. Inside the `.jv` layer: graphite/navy surfaces, one restrained
electric-blue accent (orb glow, waveform, focus ring, primary button), and
nothing else bright. It reuses the workspace's font (`--font-ui`: SF Pro,
Inter), sentence-case labels, thin line icons in soft round chips, and the
same spring (`wsMotion` SPRING / `--ws-spring`). No gradients outside the orb,
no emoji, no colour tiles. Leaving Jarvis returns to the warm workspace
unchanged.

### 3.3 States

`idle → listening → thinking → executing → done | error`, plus `confirm`
(waiting on the sheet) and `muted`. The orb, the waveform, the status line and
an `aria-live` region all follow the same state. With
`prefers-reduced-motion` the orb does not pulse or scale; state is carried by
text and colour.

### 3.4 Voice

- **Speech to text:** `SpeechRecognition` / `webkitSpeechRecognition`,
  push-to-talk (tap the orb or hold Space), interim results shown live,
  `en-IN` by default. No wake word, no always-on microphone.
- **Mic permission:** feature-detected; `not-allowed` shows how to enable it;
  unsupported browsers get text input with an explanation. Production needs
  `Permissions-Policy: microphone=(self)` (changed in `vercel.json`).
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
| `pages/jarvis/JarvisMode.jsx` | the layer: header, orb, conversation, composer, panels |
| `pages/jarvis/useJarvis.js` | state machine and API calls, conversation persistence |
| `pages/jarvis/useVoice.js` | STT/TTS, mic permission, analyser levels |
| `pages/jarvis/Orb.jsx` | the circular orb + waveform (canvas, draws only while listening/speaking) |
| `pages/jarvis/ConfirmSheet.jsx` | confirmation sheet (portal, `useDialog` focus trap) |
| `pages/jarvis/Activity.jsx` | execution activity panel: steps, status, verification, undo |
| `pages/jarvis/Results.jsx` | structured result cards (numbers, member lists, comparisons) |
| `pages/jarvis/navRegistry.js` | navigation registry |
| `pages/jarvis/jarvis.css` | scoped `.jv` styles |

### 3.7 Accessibility and layout

- Keyboard: every control reachable; Esc closes the sheet, then Jarvis;
  ⌘/Ctrl + J toggles; Enter sends; focus returns to the opener.
- Screen readers: the conversation is a `log` with `aria-live="polite"`;
  the state line is `role="status"`; the orb button has a state-specific
  label.
- 320–1440 px with no horizontal scroll: single column under 900 px, the
  activity panel becomes a section below the conversation; `minmax(0,1fr)`
  grids; text fields at 16 px on touch devices (iOS zoom rule).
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

- **An in-page stage, not a full-viewport layer.** Jarvis renders inside the
  workspace like any page: a dark graphite rounded stage, with the activity
  panel beside it on a computer. The sidebar, phone tab bar and iOS-style
  compact title keep working, so the owner never loses their place. Only the
  sheets (confirmation, history, activity on a phone) are portalled to
  `<body>`, through the app's own `Sheet`.
- **Confirmations use the app's own Sheet, in the app's theme.** A
  confirmation is the app asking, so it looks like every other app dialog
  and not like the assistant.
- **Where the entry points sit.** "Ask Jarvis" is a search-field-like pill
  above the eight owner sections, not a ninth section. On a phone it is a
  sparkle button in the top bar. On More it is first, under "Assistant".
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
  result was read back. Reads are labelled "Actual" or "Estimate" instead.

See JARVIS_SETUP.md for deployment and limits, and JARVIS_PROGRESS.md for
status.
