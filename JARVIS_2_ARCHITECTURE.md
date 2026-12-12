# Jarvis 2.0 — architecture

Jarvis 2.0 is an upgrade of the Jarvis in `JARVIS_ARCHITECTURE.md`, not a rebuild. The same four tables, the same in-process dispatch through the app's own routes, the same owner-only API. This file describes what 2.0 adds and where it lives. For the feature-by-feature list see `JARVIS_2_FEATURE_MATRIX.md` (generated from the code).

```
 owner (text or voice)
   │
   ▼
 /api/jarvis/chat ── owner auth, gym from the token, rate limits, kill switch
   │
   ▼
 planner.plan()
   1. rule parser (parser.js)            free, deterministic, always on
   2. follow-up resolver (planner.js)    "what about last month?"
   3. optional local model (llm.js)      Ollama / OpenAI-style, JSON schema,
                                         off by default; re-validated
   │   steps = [{ action, params }]      ids come only from the registry
   ▼
 executor.runSteps()
   • permission check per step (Manager Portal permissions)
   • L1 reads: consecutive ones run in parallel (≤4), one retry on 5xx/timeout
   • L2/L3: prepare → preview → confirmation checkpoint (jarvis_runs)
   • run → verify (read the stored state back) → audit row → summary
   • stop between steps (POST /runs/:id/stop); bulk sends check every 5
   │
   ▼
 the app's own routes, in process, with the owner's token  (inject.js)
   /manager/*  /admin/*  /attendance/*  /messages  /alerts  /dashboard …
```

## 0. WhatsApp to members (added 2026-12-12)

`messages.whatsapp` (in `actions/messages.js`) is one action over AI Communication. It adds no second sender, template store or consent list.
1. **Parse.** `parser.js` `whatsappClause` reads a sentence with "on WhatsApp", "whatsapp X", "X ko whatsapp pe…" as the reminder it would be without the word WhatsApp (who, what about, whose words). It then turns that reminder into a WhatsApp step with a purpose: `membership_ending`, `payment_due`, `missed_visits`, `onboarding`, or the owner's own text. `hinglish.js` turns Hindi forms into that English, including "…ki <own words>", kept in quotes, and Devanagari spellings of WhatsApp. SMS is still refused.
2. **Compose** (`POST /api/followups/whatsapp/compose` → `engine.composeWhatsApp`). For each member it picks the language: the member's own choice, else the language the owner asked for, else the gym's. The words come from the gym's approved template for that purpose and language, else AI Communication's starter message in that language (`languages.js`), else the owner's own words. They are filled with the member's real facts (`loadMembers`: end date, amount due, last visit). It also says how the message can go: `canSend` on the gym's line (template, consent, sender, compliance), or a `wa.me` link, or `blocked` (opted out, no number, nothing true to say).
3. **Send** (`POST /api/followups/whatsapp/send` → `engine.sendWhatsAppNow`). It makes one `followup_jobs` row (`rule_id` NULL, `cycle_key` 'direct') and runs `placeJob` with `ctx.direct`. That path is the campaign path minus the campaign checks: consent re-checked, capacity charged, template sent by the provider, failures refunded.
4. **Reply.** "Done. Sent Rahul a plan-expiry reminder on WhatsApp, in Hindi." only when the job is sent; "simulated" in test mode; otherwise "Ready. I've written… Tap Send on WhatsApp". The card (`display.type = 'whatsapp'`, `Results.jsx`) shows the message, who got it, and a Send button per link.

The owner's form of address ("call me sir", "mujhe boss bolo") is a Jarvis note (`memory.js` `setAddress`/`addressOf`). `routes/jarvis.js` `addressed()` puts it on the first finished task in a reply: "Done, sir."

## 1. Universal Action Registry (`backend/src/services/jarvis/registry.js`)

One definition per action, in `actions/*.js`. The registry is the only list: the planner's catalogue, the model's JSON schema, the parser's targets, the help text, the feature matrix and the tests all read it.

| Field | Meaning |
|---|---|
| `id`, `module`, `title`, `description` | Identity. `module` groups the matrix and the UI icon. |
| `slots` | Input schema: typed (`member`, `members`, `trainer`, `plan`, `amount`, `method`, `enum`, `day`, `range`, `int`, `text`, `phone`, `email`, `page`, `bool`, `campaign`), each with `required` and the question to ask when missing. |
| `output` / `summarize()` | Output: text, speech, a display (`metric`, `metrics`, `members`, `list`, `bars`, `compare`, `done`, `note`, `report`), the members it refers to, a page to open. Every display carries `basis: actual | estimate`. |
| `permissions` | Manager Portal permissions needed (owners hold all). Checked before planning and before each step. |
| `risk`, `riskFor()`, `confirm` | L1 read, L2 reversible change, L3 money/plans/bulk/irreversible. L3 always confirms; `riskFor` raises risk with the request (a reminder to 2+ members is L3). |
| `prepare()` | Resolves names to ids through the app, asks for what is missing, builds the preview (lines, warnings, recipients). Nothing is written. |
| `run()` | Calls the app's route(s). |
| `verify()` | Reads the stored state back; a write that does not read back is reported as unconfirmed. |
| `undo` | Compensation where it is safe: `label`, `keep` (params needed later), `available()`, `run()`. Money is never reversed automatically. |
| `examples`, `nav`, `routes` | Phrases for help and few-shot prompts; the page it belongs to; the routes it calls (listed, or derived from the source for the matrix). |

Seventy-five actions in nineteen modules. New in 2.0: `analytics` (11), `workflows` (5), `staff` (corrections, roster), `leads` (list, stage), `plans` (create, archive), `members` (edit contact, invite, search, by trainer), `notifications` (unread, alerts) and `lists` (refine, show).

**Merged actions (`MERGED` in registry.js).** Two workflows were the same list as a single action under another name: *Payment collection* was Pending payments, and *Win-back* was Members who stopped coming. Each is merged into the action that remains, which took on the extra parts: how old the debts are, and the come-back follow-up. The old id still resolves through `getAction`, so a saved run, an audit row or a model's plan that uses it works. It is no longer listed, so the model and the trained tier never choose between two names for one answer. The other reports (briefing, attendance check-up, trainer review, monthly review, renewal desk) stay separate: each is described as the full report, so it doesn't compete with the single questions it contains.

## 2. Planning (`parser.js`, `planner.js`, `llm.js`)

- **Rules first.** The parser handles multi-intent sentences ("show today's revenue, who expires tomorrow, and send them a reminder"), dates (tomorrow, the 15th, end of month, this quarter, last 3 weeks), amounts, methods, plan durations, and refinements of the list on screen ("only the ones who owe", "exclude those who paid"). Workflow requests become one workflow step plus the refinements and writes that follow.
- **Follow-ups.** When the rules cannot place a sentence and it reads like a follow-up ("what about last month?", "and for 30 days", "same for Asha"), the last *read* is repeated with the one changed slot. Writes are never repeated from a follow-up.
- **Optional local model.** Off by default (`JARVIS_LLM_PROVIDER=rules`).
  - Ollama is called on `/api/chat` with `format` = a JSON schema whose `action` enum is only this person's permitted actions.
  - OpenAI-style local servers get `response_format: json_schema` and fall back to `json_object`.
  - The prompt carries worked examples planned by the rule parser (so they always validate) and the conversation's context (named lists, the last question).
  - Every model plan is re-validated: unknown actions dropped, actions the person may not use dropped, ids never accepted from the model (names only, resolved by the app), slots coerced to their types, step count capped. A model cannot run SQL, call a URL, set a permission or skip a confirmation.
  - If the model is unreachable or slow, the rules answer and the reply says so.
- **Learned sentences (`learned.js`).** Sentences from used held-out sets, written by a local model, kept where the rules don't plan something else (or refuse) and a second look by the model agrees (`scripts/jarvis-curate.js`). The trained tier uses them only as nearest examples. Their words count as known, so an unknown Hinglish word is not taken for a name, but they don't set word weights or move an action's centre, and names are found against the hand-written training alone. A sentence written for a change that asks a question is left out. The trained tier also never overrules a question's read with a change.
- **A question is never planned as a change.** When the rules plan nothing but changes for a sentence that asks ("how much did we get from renewals", "did rahul renew", "can you check if rahul paid", "…hai kya"), the rules are read again with changes ruled out (`parse(…, { skip })`) and the look-up they find is used. Failing that, the app guide, the trained tier and the model get a try, and none may answer with a change. If nothing reads it as a question, the change is kept but marked guessed, so it always waits for Confirm. A plan with a look-up in it ("who owes? remind them") keeps its change. A polite request is still a request ("kya aap rahul ko remind kar sakte ho", "do a renewal for Deepika").
- **Hindi word order.** "rahul ko remind karo", "priya ko 5 din extend kar do", "rahul ko rohan ke under assign karo" are turned round to English order before the rules read them (`hinglish.js`), so the member is kept.
- **Measuring it.** `npm run eval:jarvis` scores the rules on 95 labelled requests (`evalset.js`), and `--set unseen` on 51 phrasings the rules were not written for; `--brain model|hybrid` scores a configured model, with latency. The rules pass 95/95 and a test keeps them there. Scores with a real local model are in JARVIS_TEST_REPORT.md.

## 3. Workflow engine (`executor.js`)

| Need | How |
|---|---|
| Dependencies | Steps run in order; a step that uses the previous result (`{ref:true}`, a named list) waits for it. |
| Parallel safe reads | Consecutive L1 steps that do not depend on earlier results start together (up to 4). Their results are still shown, audited and remembered in order. |
| State and checkpoints | A run that needs confirmation is stored in `jarvis_runs` (`pending → confirmed → done/failed`, or `cancelled/expired`), with the prepared steps. Confirmation expires (10 min). Confirming twice runs once. |
| Progress | The reply lists each step's status; the UI shows a numbered step strip. |
| Cancellation | `POST /api/jarvis/runs/:id/stop`: a waiting run is cancelled; a running one gets a stop flag that is checked before each write and every 5 messages of a bulk send. Finished steps stay done and are reported; the rest are marked `stopped`. |
| Retries | L1 reads retry once on a 5xx or timeout within the turn budget. Writes never retry automatically (no double charges, no double messages). |
| Idempotency | Writes that create things pass an idempotency key to the app; a confirmed run runs once. |
| Compensation | Per-action `undo` within 15 minutes, once, by the same gym. Money is never reversed automatically; a refund is its own confirmed L3 action. |
| Verification | After each write, `verify()` reads the stored state; an unverified write is reported as such, not as done. |
| History | Every attempt is a `jarvis_audit` row (gym, user, action, params summary, confirmation, status, duration, brain). |

**Workflows** (`actions/workflows.js`) are read-only actions that run several registry actions in parallel, each permission-checked, and return one `report` display with a section per part. A part that is not permitted or fails is listed as left out, never invented. Writes that follow a workflow ("…and send reminders to those who paid") are separate, confirmed steps.

| Workflow | Parts |
|---|---|
| Morning briefing | revenue today, check-ins, memberships ending this week, dues, enquiries to follow up, staff attendance, alerts |
| Renewal desk | memberships ending in the window, split into cleared and owing (named lists `renewal_ready`, `renewal_owing`) |
| Win-back | running members not seen in N days (default 15), longest away first (named list `win_back`); optional come-back message (confirmed) |
| Payment collection | everyone who owes, largest first, the total, and how many balances sit on memberships over a month old (named list `owing`) |
| Trainer performance | clients per trainer, and per trainer: falling or idle clients and visits per client per week |
| Monthly business review | revenue vs last month, revenue by plan, renewals revenue, collection, retention, the attendance change, the enquiry funnel, trainers; says profit needs expenses recorded |
| Member onboarding | add member → assign trainer → welcome message: three confirmed steps planned from one sentence |
| Attendance monitoring | members whose visits are falling, members not seen in 14 days, weekday and hour pattern |

## 4. Memory (conversation context, `jarvis_conversations.context_json`)

Per gym and per owner (the row is keyed by both). It holds references, never permissions:

- `lastList` and up to 6 **named lists** (`renewal_ready`, `renewal_owing`, `owing`, `win_back`, …) as `{id, name}` pairs with a timestamp;
- `lastMember`, `lastTrainer`, `recent` (last 5 actions), `lastAction`;
- `lastIntent` — the last read and its slots, for follow-ups;
- voice preferences live on the device (localStorage), not on the server.

Lists and intents **expire after 30 minutes** (`pruneContext`). Memory is never proof of anything: every step re-resolves ids through the app with the owner's own token, so a remembered id from another gym is a 404, a member deactivated since is reported as gone, and a refinement re-reads each member's current state. Pending workflows live in `jarvis_runs`, which expire on their own.

## 5. Navigation (`nav.js` ↔ `frontend/src/pages/jarvis/navRegistry.js`)

Pages are named by id (35 of them) and mapped to routes in the browser; a test keeps both lists identical. Parameters are only those the page itself reads from its address (`/manager/members?status=&owes=&plan=&payment=&sort=&from=&to=`, `/manager/leads?open=`, attendance `?tab=trainers`, AI Communication `?tab=`, Business `?record=1`, QR `?for=trainer`). Jarvis never clicks at screen positions; it shows data inline and offers "Open" for the full page.

## 6. Business intelligence (`actions/analytics.js`, `actions/insights.js`)

From recorded data only: payments (by gym day), subscriptions (kind NEW/RENEWAL/…), attendance and door entries, leads, trainer assignments, staff attendance. Rule-based scores (at-risk) are labelled **Estimate** with their rule stated; sums and counts are **Actual**. "Why" answers compare periods (this month vs the same days last month) and name the members behind the change (stopped regulars, frozen, membership ended, new faces). No profit, margin or expense figure is produced because Gym OS does not record expenses.

## 7. Voice (`frontend/src/pages/jarvis/useVoice.js`)

| Feature | How |
|---|---|
| Push-to-talk | Tap the orb; one utterance. Nothing is heard before the tap. |
| Conversation mode | Opt-in (Voice settings). After answering something *spoken*, Jarvis listens once more. Stops on tap, Esc, a hidden tab, navigation, or two quiet turns. No wake word, no background listening. |
| Live transcription | Interim text from the browser recogniser. |
| VAD | Server-STT recordings end after 1.4 s of silence, measured against the room's own noise floor (first 300 ms); no speech for 7 s ends the turn. |
| Spoken replies, interrupt | Browser voice (or `JARVIS_TTS_URL`). Tapping the orb while Jarvis speaks cuts it off and listens. |
| Stop / mute | Esc or the stop button; mute is remembered on the device. |
| Voice selection | Any English voice the browser offers, and speed 0.7–1.4×; saved on the device. |
| Provider abstraction | Browser speech by default; `JARVIS_STT_URL` / `JARVIS_TTS_URL` switch to a self-hosted OpenAI-compatible server (e.g. Speaches with faster-whisper and Kokoro). |
| Transparency | The Voice sheet says where audio goes for the current browser (Chrome → Google, Edge → Microsoft, Safari → Apple, or the gym's own server). |
| Fallback | Text input always works; every voice error says what to do. |
