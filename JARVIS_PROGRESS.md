# Jarvis — progress

Status: **built and tested. The PR is open for review, not merged.** Before production, an operator must run `npm run db:init` (see JARVIS_SETUP.md §1).

## Done
- **Phase 0 docs:**
  - JARVIS_ARCHITECTURE.md (§6 lists the decisions made while building)
  - JARVIS_IMPLEMENTATION_PLAN.md
  - JARVIS_FEATURE_INVENTORY.md
  - JARVIS_OPEN_SOURCE_RESEARCH.md
- **Setup doc:** JARVIS_SETUP.md covers deployment, environment switches, free-tier limits and running it locally.
- **Storage:** four org-scoped tables with row-level security (`jarvis_conversations`, `jarvis_messages`, `jarvis_runs`, `jarvis_audit`).
- **Registry:** 44 actions across these modules:
  - members, memberships, payments, finance
  - trainers, attendance, reminders, follow-ups
  - insights, plans, settings, staff, leads, navigation

  Each action has permissions, a risk level (L1/L2/L3), a confirmation rule, slots, read-back verification, and an undo where one is safe.
- **Planning:** the deterministic rule parser costs ₹0 and needs no key. An optional model planner is off by default and re-validated, so it can never add ids or skip a confirmation.
- **Executor:** bounded steps, per-step timeouts, confirmation checkpoints, a stop after any failed write, and an audit row for every attempt.
- **API:** `/api/jarvis`.
  - Owner only, with a recursion guard and rate limits.
  - A kill switch returns 503.
  - Endpoints: chat, confirm/cancel, undo, history, audit, and optional server STT/TTS.
  - Refusals are never 401.
- **Owner UI:** `frontend/src/pages/jarvis/`, one lazy chunk of about 13 kB JS and 4 kB CSS gzipped.
  - Orb with listening, thinking, executing, done and error states, plus a waveform.
  - Text input, push-to-talk voice using the browser's speech (or server speech if configured), and muted voice replies remembered on the device.
  - Result cards labelled Actual or Estimate.
  - Confirmation sheet; L3 needs a tap.
  - Undo, an activity panel, persistent history, suggestions and follow-up chips.
  - Mic-permission and site-policy messages.
  - Reduced motion, keyboard use (Esc stops; ⌘/Ctrl+J opens), and screen-reader live announcements.
- **Entry points:**
  - "Ask Jarvis" in the owner sidebar
  - a sparkle button in the phone top bar
  - More → Assistant
  - ⌘/Ctrl+J
- **Microphone:** `vercel.json` now allows the microphone for the site itself (`microphone=(self)`).

## Tests
- `backend/test/jarvis.test.js`: 33 tests, all passing. They cover the 15 required scenarios, access control, cross-gym isolation, validation, confirmation (once only, expiry, cancel, other gym), duplicate members, a refused overpayment with no rows written, an L3 refund that needs the button, multi-step plans across modules, same-name members, undo, audit rows, prompt injection and model-plan re-validation.
- Full backend suite: 2,185 passed, 14 skipped, 0 failed.
- Frontend vitest: 289/289. `workspaceNav.test.js` now expects Jarvis on More.
- `frontend/e2e/jarvis.spec.js`: 7 tests, all passing:
  - the sidebar opens Jarvis
  - a sourced answer
  - Cancel changes nothing
  - a check-in that is recorded and then undone
  - ⌘/Ctrl+J
  - the switched-off state
  - no sideways scroll from 320 to 1440 px
  - a trainer is refused
- Full desktop e2e: 141/141 passed (Chrome channel `msedge`, ports 4310/4311).
- Visual baselines (`test:visual`, not part of CI): 15 pass and 14 differ. The 9 owner screens now show the "Ask Jarvis" entry. All 14, including 5 client screens this change does not touch, were already out of date on main: they predate gym branding, the floating tab bar and the owner More redesign. They were not regenerated here (see Problems found).
- Bundle (`check:bundle`): passes as CI builds it. With the local `frontend/.env`, initial JS is 95.3/95.0 kB, the same with and without this change, so that overage already exists on main.

## Decisions taken (owner asleep; authorised)
See JARVIS_ARCHITECTURE.md §6. In short:
- **Confirmation:** a spoken "yes" confirms L2 only. Undo lasts 15 minutes. Money is never reversed automatically.
- **Reminders** are in-app messages, up to 50 recipients. Calls, SMS and WhatsApp stay in AI Communication.
- **Layout:** an in-page dark stage with the app's own sheets, not a full-screen layer.

## Problems found (pre-existing; listed, not fixed)
- **Manager Portal reports** compare a UTC `paid_at` with gym-day keys (`moneyIn` in routes/manager.js). A payment made between 00:00 and 05:30 IST counts as the previous day, on the Reports page and in Jarvis's "today's revenue".
- **`PATCH /clients/:id`** has no same-gym check and no audit on `trainer_id`, and trainers can set it. Jarvis only passes roster ids.
- **The followups overview endpoint** has side effects when read. Jarvis uses `/followups/rules`.
- **Visual baselines** in `frontend/e2e/__screenshots__` (last updated 10 Nov) are out of date on main for 14 owner and client screens. They need one deliberate `npm run test:visual -- --update-snapshots` run with installed Chrome after this merges.
- **Initial JS** is over budget when built with the local `.env` (95.3/95.0 kB). This was already the case before Jarvis.

## Not in scope
- Jarvis for managers
- a wake word
- Hindi intents
