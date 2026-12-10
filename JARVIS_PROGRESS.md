# Jarvis — progress

Status: **backend done and tested; owner UI partly written and not wired in; no PR yet.**

## Done
- **Phase 0 docs** (commit 337e08f):
  - JARVIS_ARCHITECTURE.md
  - JARVIS_IMPLEMENTATION_PLAN.md
  - JARVIS_FEATURE_INVENTORY.md
  - JARVIS_OPEN_SOURCE_RESEARCH.md
- **Storage:** tables `jarvis_conversations`, `jarvis_messages`, `jarvis_runs` and `jarvis_audit`, with row-level security (database/schema.sql and rls.sql). **Production needs an operator `npm run db:init` before deploy**, or the `db:check` gate fails the build.
- **Registry:** 44 actions in `backend/src/services/jarvis/actions/`. Each has permissions, a risk level (L1/L2/L3), a confirmation rule, slots, read-back verification, and an undo where an undo is safe.
- **Rule parser:** works with no AI key, at ₹0.
- **Optional model planner:** off by default. Only a local model is free; paid models need `ALLOW_PAID_AI=true`. The model's output is re-validated, and ids it invents are dropped.
- **Executor:** bounded steps, timeouts, confirmation checkpoints, verification against the database, a stop after any failed write, and an audit row for every attempt.
- **API:** `/api/jarvis` (backend/src/routes/jarvis.js).
  - Owner only, with a recursion guard and rate limits.
  - `JARVIS_ENABLED=false` turns Jarvis off with a 503.
  - Endpoints: chat, confirm/cancel, undo, history, audit, and optional server STT/TTS.
  - Refusals are 403/404/409/422, never 401.
- **Tests:** `backend/test/jarvis.test.js`, 32 tests, all passing. They cover the 15 required scenarios, access control, cross-gym isolation, confirmation (once only, expiry, cancel), duplicate members, a refused overpayment, an L3 refund that needs the button, multi-step plans, undo, audit and prompt injection.
- **Full backend suite:** 2,185 passed, 14 skipped, 0 failed (with Jarvis mounted).

## Written but not yet wired in or tested (`frontend/src/pages/jarvis/`)
- navRegistry.js: in sync with the server, and a test checks this.
- icons.jsx
- useVoice.js: push to talk; uses the browser's speech by default, or the server's if one is configured.
- useJarvis.js
- Orb.jsx
- Results.jsx

## Not done yet
- ConfirmSheet.jsx (reuse `Sheet` from components/UI.jsx), Activity.jsx, JarvisMode.jsx and jarvis.css.
  - Planned look: a dark graphite stage, sticky composer above `--tabbar-space`, and no horizontal scroll from 320 to 1440 px.
- Lazy route `/app/trainer/jarvis` (OwnerOnly) in App.jsx.
- Entry points:
  - an "Ask Jarvis" button in the owner sidebar
  - a top-bar button on phones
  - an Assistant group on More
  - ⌘/Ctrl+J
  - the More tab lit while Jarvis is open
- `vercel.json`: `Permissions-Policy microphone=()` must become `microphone=(self)`, or voice is blocked in production.
- A Playwright spec, `frontend/e2e/jarvis.spec.js` (ports 4310/4311, msedge).
- Regression runs still to do: frontend vitest, build + `check:bundle`, and the full e2e suite.
- Setup, deploy and free-tier docs, and the PR.

## Decisions taken (owner asleep; authorised)
- **Confirmations:**
  - A spoken "yes" confirms only L2 actions.
  - L3 actions (money back, cancellations, deactivation, prices, financial settings, reminders to 2 or more members) need the Confirm button.
  - Undo is available for 15 minutes. Money is never reversed automatically.
- **Reminders** go out as in-app messages, up to 50 recipients. Calls, SMS and WhatsApp stay in AI Communication.
- **Trainer names:** a spoken word that matches nothing in a trainer's name rules that name out. "Vikram B" no longer matches "Vikram A".
- **Duplicate check before adding a member:** it reads the same rows POST /manager/members checks and gives the same answers. It never says which gym holds an account.
- **Confirm, Cancel and Undo taps** are stored as user messages, so history reads the same after a reload.

## Problems found (pre-existing; listed, not fixed)
- **Manager Portal reports** compare a UTC `paid_at` with gym-day keys (`moneyIn` in routes/manager.js). A payment made between 00:00 and 05:30 IST counts as the previous day, on the Reports page and in Jarvis's "today's revenue". The test pins payment times to work around it.
- **`PATCH /clients/:id`** has no same-gym check and no audit on `trainer_id`, and trainers can set it. Jarvis only passes ids from the gym's own roster.
- **The followups overview endpoint** has side effects when read. Jarvis uses `/followups/rules` instead.
- **Microphone:** blocked by `Permissions-Policy` in vercel.json (see above).
