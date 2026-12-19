# Subscription calling: implementation

The four-stage renewal workflow, built on the existing AI Communication engine
(`feat/ai-communication`, on top of 2.0 at `c7a3889`). What was found before the
work is in [AI_COMMUNICATION_SUBSCRIPTION_CALLING_AUDIT.md](AI_COMMUNICATION_SUBSCRIPTION_CALLING_AUDIT.md);
the money side is in [AI_COMMUNICATION_SUBSCRIPTION_CALLING_COST_MODEL.md](AI_COMMUNICATION_SUBSCRIPTION_CALLING_COST_MODEL.md).

**Providers changed since this was written:** calls now go through Plivo and AI
calls through the Barbell voice service (Sarvam + a configurable LLM). The
workflow below is unchanged; for providers, setup and costs read
[AI_COMMUNICATION_PLIVO_SARVAM_IMPLEMENTATION.md](AI_COMMUNICATION_PLIVO_SARVAM_IMPLEMENTATION.md),
[AI_COMMUNICATION_PROVIDER_SETUP.md](AI_COMMUNICATION_PROVIDER_SETUP.md) and
[AI_COMMUNICATION_COST_MODEL.md](AI_COMMUNICATION_COST_MODEL.md). Sections 11-13
(Exotel and ElevenLabs) apply only if those providers are selected again.

**Status (15 November 2026):** implemented and tested in test mode on SQLite and
PostgreSQL. **Not** committed, pushed, merged, deployed or migrated. **No live
call was placed**: nothing here proves that Exotel or ElevenLabs accept the new
settings on a real account (see section 12).

## 1. What a member experiences

| Stage | When | How | Content |
|---|---|---|---|
| 1 | Exactly N days before the membership ends (default 7) | Prerecorded call, no AI | The owner's first recording, between the fixed notice and the keypad menu (1 talk to us, 9 stop) |
| 2 | Exactly M days before (default 5), if not renewed | Prerecorded call, no AI | The owner's second recording |
| 3 | Exactly K days after it ended (default 1), if still not renewed | AI conversation | The owner's AI agent; understands ten intents |
| 4 | At the time the member agreed on the stage 3 call | AI call that refers to the earlier call | Only if still not renewed, still allowed, inside calling hours; at most `max_followups` per renewal (default 2) |

A stage fires **only on its own day**. A tick that misses day 7 does not call on
day 6 with a recording that says "seven days left". Every stage is re-checked at
the moment of dialling: renewal, payment, consent, opt-out, calling hours, the
member's own pause and daily limits.

## 2. How it fits the existing system

Nothing new runs beside the engine. The workflow is **one ordinary
`membership_ending` campaign row** whose config says which stage uses which mode
and content:

```json
{
  "workflow": "renewal", "exact_days": true,
  "before": [7, 5], "after_every": 1, "after_max": 1,
  "stages": {
    "b7": { "mode": "call",  "recording_id": "frec_..." },
    "b5": { "mode": "call",  "recording_id": "frec_..." },
    "a1": { "mode": "agent", "agent_id": "fa_..." }
  },
  "followups": true, "max_followups": 2
}
```

- `schedule.dueStep` returns the step only on its exact day when `exact_days` is set (otherwise unchanged).
- `engine.ruleForStep(rule, stepKey)` gives each step its own channel and content. It is used by `decide`, `planOrg` and `placeJob`; a campaign without `stages` is returned unchanged.
- Planning, the queue (`followup_jobs` with its unique `dedupe_key`), `sendGate`, dispatch, providers, webhooks, settlement and the call-back engine are the existing ones.
- Stage 4 is the existing call-back engine (`callbacks.js`), with three new rules: a booking needs the member's yes, a cap per renewal, and the monthly spending limit.

## 3. Stage 3: intents and the reminder offer

The agent reports one intent per conversation (ElevenLabs data collection field
`intent`, or `intent` from a self-hosted agent). Facts recorded by tools during
the call win over the model's label.

| Intent | Typical words | Outcome stored | Owner action |
|---|---|---|---|
| `will_renew_now` | "Yes, I'll renew this week" | `renewing` | Collect the payment or confirm the renewal |
| `will_renew_later` | "I'll renew next Wednesday" | `renewing_later`, or `callback_scheduled` when they accepted a reminder | none |
| `request_callback` | "Call me tomorrow evening" | `callback_scheduled` | none (the AI calls back) |
| `ask_about_pricing` | "What are the plans?" (not answered from your plans) | `question_open` | Answer their question |
| `ask_about_membership` | "Does it include PT?" | `question_open` | Answer their question |
| `request_owner_callback` | "I want to talk to the owner" | `person_requested` | Call the member back (staff call back created) |
| `not_interested` | "I've moved away" | `declined` | none |
| `already_renewed` | "I renewed yesterday at the desk" | `already_renewed` | Check the renewal and record it in Barbell |
| `do_not_call` | "Stop calling me" | `opted_out` | none; calls stopped, booked follow-ups cancelled |
| `unclear_response` | unintelligible, cut off, or hit the time limit | `not_understood` / `incomplete` / `time_limit` | Call the member yourself (when not understood) |

**The reminder offer** (the brief's "I will renew next Wednesday" case) is
enforced on the server, not only in the prompt. The `schedule_callback` tool now
requires `confirmed`:

1. Member: "I'll renew next Wednesday." The agent calls the tool with
   `when_text: "next Wednesday"` and `confirmed: false`.
2. The server books nothing and returns `status: "offer"` with
   *"Would you like me to call you on Wednesday 18 November as a reminder? If so,
   what time suits you? We call between 9 AM and 9 PM."*
3. Only after the member says yes (and a time) does the agent call again with
   `confirmed: true`; the server returns `scheduled` and the exact time.

When the member **asks** to be called ("call me Monday at 6"), that is their
agreement and the agent passes `confirmed: true` directly; a date with no time
still returns "What time on Monday?". With `followups: false` the tool returns
`not_offered`; at the cap it returns `limit`; an opted-out member gets
`not_allowed`. Every tool call and its result is kept on the conversation
(`tools_json`) and shown in Conversations.

**Prompt changes** (`studio.agentPrompt`): rule 5 offers a reminder and explains
`confirmed`; new rule 6 handles "already renewed" (thank, the gym will check, end
the call, never argue). Optional language switching (agent setting, off by
default) adds "Start in X. If the member speaks Y, switch to it".

## 4. Stage 4 safeguards

| Risk | Safeguard | Where |
|---|---|---|
| Booking without the member's agreement | `confirmed` required; otherwise `offer` | `conversations.runTool` |
| Endless "call me later" loop | At most `max_followups` automated bookings per renewal situation (same `cycle_key`); replaced bookings do not count | `conversations.followupsBooked` |
| Calling after a renewal | Situation re-check at dispatch (existing) | `engine.sendGate` |
| Calling after "stop" | Opt-out cancels booked follow-ups (existing) and blocks new ones | `conversations.runTool`, `callbacks` |
| Overspending | Past the owner's monthly limit, a due follow-up is handed to the staff list (a person calls) instead of being dialled | `callbacks.queueDueCallbacks` |
| Two renewal campaigns calling the same member | The workflow cannot be switched on while another renewal campaign is active, and vice versa (only when a workflow is involved) | `PUT /renewal-workflow`, `POST /rules/:id/status` |

## 5. What each call used

New columns on `followup_jobs` (all nullable; `NULL` means "not reported",
never a guessed zero):

| Column | Meaning | Source |
|---|---|---|
| `billed_secs` | Connected seconds rounded up to the provider's billing pulse (`pulse_secs` in the price book, default 60) | `wallet.jobCost` on settlement |
| `tts_chars` | Characters of speech **generated for this call**; cached audio counts 0 | `ensureAudio` / `callAudio` during placement |
| `provider_cost` | The price Exotel itself reported (INR), when it sends one; a late price is stored without re-billing | Exotel status callback and Call Details `Price` |
| `provider_credits` | ElevenLabs credits reported for the conversation | post-call webhook `metadata.cost` |
| `llm_tokens` | LLM tokens of the billed generation, when reported | post-call webhook `metadata.charging.llm_usage` (read defensively) |

The ledger's `cost_estimate` for each call is now `wallet.jobCost`: billed pulses
× telephony, plus generated TTS characters (voice) or the agent minute rate
(AI), plus the infrastructure share. The gym is still charged per started
minute, exactly as before. Estimates and provider figures are shown side by side
and labelled; neither is presented as an invoice.

## 6. API

All owner routes are `GYM_OWNER`/`SUPER_ADMIN` only, gym-scoped, validated with zod.

| Route | Change |
|---|---|
| `GET /api/followups/renewal-workflow` | New. The workflow as a form (`first`, `second`, `after`, `followups`, `max_followups`, tiers, status, schedule text), defaults, and other renewal campaigns |
| `PUT /api/followups/renewal-workflow` | New. Creates or updates the single workflow campaign; validates day order, that recordings and the agent are active and belong to the gym, the compliance checklist and the renewal clash before switching on; audited (`renewal_workflow_created/updated`); saved paused unless `active: true` |
| `POST /api/followups/rules`, `PUT /rules/:id` | Also validate per-stage content (`checkStages`) |
| `POST /api/followups/rules/:id/status` | Refuses to run a workflow and another renewal campaign at once (`409 renewal_clash`) |
| `GET /api/followups/usage/summary?month=YYYY-MM` | New. This month's calls by kind (prerecorded, AI, agreed follow-ups): calls, answered, unanswered, failed, seconds, minutes and amount charged; stage results; intents; follow-ups by status; spending limit |
| `GET /api/followups/members/:id/history` | Each contact now has `stage`, `intent`, `followup_status`, `followup_at`, `next_action`, `ended_at`, `error`; filtered by gym as well as by member |
| `POST /api/followups/agents`, `PUT /agents/:id` | Accept `switch_language` |
| `POST /hooks/exotel/status` | Passes Exotel's `Price` through |
| Console usage report | `modes.*.measured` (talk/billed seconds, TTS characters, provider-reported price with call count and our estimate for the same calls, credits, tokens) |

## 7. Screens

- **Campaigns → Renewal calls** (`RenewalCalls.jsx`): one card with the schedule
  in words, an on/off switch and an editor: the two recordings with their days,
  the AI agent and its day, follow-ups on/off and the cap, call and conversation
  quality. It warns when another renewal campaign is on. The workflow is left out
  of the generic campaign list so it cannot be edited into an inconsistent shape.
- **Plans & usage → Usage → This month**: calls by kind with answered/unanswered,
  minutes talked and charged, amount charged against the spending limit, renewal
  stage results and what members said (intents).
- **Members → a member → Contact history**: stage ("7 days before it ends",
  "Agreed follow-up call"), duration, outcome, intent, summary, the booked
  follow-up and any open to-do.
- **Voices & AI agents → agent**: "Switch language if the member does" (off by default).
- **Conversations**: labels for the new outcomes, intents and tool results (`offer`, `limit`).
- **Console → Communication → Usage**: "What the calls used" table.

## 8. Data model and migration

| Change | Type |
|---|---|
| `followup_jobs`: `billed_secs`, `tts_chars`, `provider_cost`, `provider_credits`, `llm_tokens` | new nullable columns |
| `followup_agents.switch_language INTEGER NOT NULL DEFAULT 0` | new column |
| Workflow settings | inside the existing `followup_rules.config_json` |

No table is added; no column is dropped or retyped; RLS is unchanged (forced
`tenant_isolation` on all 22 tenant tables). `db:init` adds the columns through
`backend/scripts/lib/followupsUpgrade.js` (SQLite and Postgres). The
standalone production file, `ai-communication-migration.sql` (outside the
repository, next to `gym_os`), was regenerated and now also upgrades a database
that already has the follow-up tables. Rehearsed on a local PostgreSQL 17, twice
each, with an existing row checked afterwards:

| Starting point | Result |
|---|---|
| No follow-up tables (schema before AI Communication 1.0) | 24 tables, 22 forced RLS, 22 policies, ledger unique index, 5 cost columns, `switch_language`, runtime role grants |
| `main` today (AI Communication 1.0 tables) | same |
| The 2.0 state (`c7a3889`) | same; the existing campaign row unchanged |

The previous version of the file would have **failed** on `main`'s 1.0 tables
(it created indexes on columns those tables do not have). Use only the
regenerated file.

## 9. Security and compliance

- Tenant isolation: every new query is scoped by `org_id` (member history now
  also filters jobs by gym); RLS unchanged; tests check that gym B cannot read
  gym A's workflow, usage or members, and that a trainer gets 403.
- Validation: zod on every new body; recording and agent ownership and status
  checked server-side; stage keys and ids sanitised (`cleanStages`).
- No secrets or phone numbers added to logs or responses. The optional model is
  an environment variable (`FOLLOWUP_AGENT_LLM`), not stored per gym.
- Consent and opt-out are unchanged and re-checked at dispatch; a follow-up
  needs the member's yes; "stop" cancels booked follow-ups.
- Audit: workflow create/update is written to `followup_audit` with before/after.
- DND / NCPR is **not** checked by the software (see the cost model's
  confirmation list). These are service reminders to members who gave permission;
  promotional use still needs the separate promotion consent that already exists.

## 10. Tests

New file `backend/test/followupsRenewal.test.js` (23 tests): exact days and
no catch-up; config round-trip and sanitising; one tick placing each stage with
the right recording or agent and nobody else; stage 2 cancelled after a renewal;
calling hours and pause; all ten intents; the reminder offer (nothing booked
without a yes, the exact question); "no reminder"; already renewed, interrupted
and time-limit calls; "stop" cancelling a follow-up; the follow-up placed at its
time with the earlier call's context; follow-up never placed after renewal or
when switched off; the loop cap; the spending limit hand-over; pulse rounding,
TTS and agent pricing; Exotel price kept without re-billing; ElevenLabs credits
and tokens; cached audio counting zero; the ElevenLabs agent payload; the owner
API (validation, compliance, clash in both directions, audit, isolation, roles);
the usage summary and member history; the founder report; 600 members planned in
one tick.

Changed existing tests, each because the behaviour changed on purpose:
`AI 1` (intent code `will_renew_now`), `AI 6+7` (bookings pass `confirmed`;
an unconfirmed booking returns `offer`), two Exotel contract tests (parsed
results now include `price`). Two assertions in `AI 3+5` and the call-back test
failed every Sunday (they assumed "next Monday" is never tomorrow); they now
accept both forms.

Results on 15 November 2026: see the final report for the run that closes this
work (full backend suite on SQLite; all follow-up suites on PostgreSQL 17; the
frontend unit tests, build and bundle budgets; the admin build).

## 11. Provider configuration

| Setting | Where | Notes |
|---|---|---|
| Exotel account, flow app, caller lines | existing env (`EXOTEL_*`), Numbers tab | unchanged |
| Exotel `Price` | nothing to set | read when Exotel sends it (callback or Call Details) |
| Billing pulse | Console → Price book → "Telephony billing pulse" | set it to the pulse in your Exotel contract (60 or 15/30 s) |
| ElevenLabs agent turn settings | sent automatically | `turn_timeout: 7`, `silence_end_call_timeout: 20`: a silent call ends after 20 s instead of running to the limit |
| Cheaper LLM for the agent | `FOLLOWUP_AGENT_LLM` (optional) | must be one of ElevenLabs' model ids (for example `gemini-2.0-flash`); an unknown id makes ElevenLabs refuse the agent. Changing it re-sends every agent on its next call |
| Language switching | agent setting, off by default | sends the documented `language_detection` built-in tool; the gym's AI-call languages come from Settings → Languages |
| Data collection `intent` | sent automatically | added to the agent's analysis fields |

## 12. Not verified (needs a real account and a test call)

- That ElevenLabs accepts `turn`, `prompt.llm` and `prompt.built_in_tools.language_detection`
  on your account and plan (field names from ElevenLabs' API reference, November 2026).
- That ElevenLabs' post-call webhook carries `metadata.charging.llm_usage` with
  token counts on your plan (read defensively; `NULL` when absent).
- That Exotel includes `Price` in your status callbacks (it is in Call Details).
- What the stage 3 model actually says. The simulator exercises the server tools,
  not the model.
- Placing real calls. Test with the owner's own phone first (Settings → test call).

## 13. Deployment checklist

1. Merge `origin/main` into `feat/ai-communication` (the branch is 9 commits behind) and rerun the tests.
2. Review and merge the pull request.
3. Create a Neon backup branch.
4. Run `ai-communication-migration.sql` as the database owner (not the runtime
   role); check the verification row: `24 | 22 | 22 | 1 | 2 | 5 | 1 | 24`.
5. Deploy.
6. In the console, set the telephony billing pulse to your contract's.
7. Optional: set `FOLLOWUP_AGENT_LLM` only after checking the id against ElevenLabs.
8. In a pilot gym: upload two recordings, create or pick the AI agent, set up
   Renewal calls, pause any other renewal campaign, place a test call to the
   owner's phone, then switch the workflow on.
9. Watch the first days in Plans & usage → This month and the console report;
   compare provider-reported prices with the estimates.

## 14. Rollback

- **Stop calling, keep everything:** switch Renewal calls off (queued calls are
  skipped at once), or pause AI Communication for the gym or platform.
- **Code:** redeploy the previous build. The new columns are nullable or
  defaulted and are ignored by older code; the workflow row is an ordinary
  `membership_ending` campaign. Older code would treat its stages as one call
  campaign on days 7 and 5 (and after), so **pause the workflow before rolling
  back the code**.
- **Database:** nothing needs to be undone. If the columns must go, restore the
  Neon backup branch; do not drop columns by hand on the live database.
