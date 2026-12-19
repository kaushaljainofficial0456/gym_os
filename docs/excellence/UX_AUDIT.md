# BARBELL — UX Audit

**Method and limit:** this pass is a code-and-route review plus the measured results of the earlier browser audit (`docs/QUALITY_AUDIT_REPORT.md`, 48 axe scans, 18 screens × 8 widths). **No live click-through or user observation was done in this pass.** UX scores in the scorecard are therefore *medium/low confidence* until the task tests in VALIDATION_REPORT are run with real people.

## Per-persona journey review

| Persona | Journey | Steps found in code | Issues |
|---|---|---|---|
| Gym owner | Sign up gym → add plans → add member → take payment → see revenue | `/setup-org` → `/app/trainer/enterprise/onboarding` → plans in **either** Business tab or `/manager/plans` → member in `/app/trainer/clients` **or** `/manager/members/new` | UX-01: two places for the same job; UX-02: revenue may differ between them |
| Front-desk manager | Check in member, renew, collect dues | `/manager/checkin`, `/manager/today`, Ctrl+K search | Good design on paper (keyboard check-in, expired warning); **not live in prod** (F-PRD-01); English only (F-PRD-06) |
| Trainer | See my clients → assign workout → check progress | `/app/trainer/clients` → `/clients/:id` → `/workouts` builder | No messaging push; alerts page exists. Reasonable |
| Member (gym) | Join via QR → log workout → log food → streak/community | `/join` / `/g/:code` → `/app/client/workout`, `/nutrition`, `/community` | UX-03 offline; UX-04 duplicate controls; UX-05 heavy screens |
| Member (independent) | Sign up → free trial → pay ₹59/mo | `/independent` → planGate 402 → `/app/client/plan` | Google sign-in blocked in Android WebView (memory note); email fallback exists |

## Findings

### UX-01 · Owner IA · **High** — duplicated back office
Evidence: `App.jsx:340-424` (two route trees with members, plans, payments, reports, settings). Impact: owners don't know which screen is "the real one"; support burden. Recommendation: D-01. Validation: owner task test "record a renewal and find it in reports" — 100 % success, one path.

### UX-02 · Data trust · **High** — revenue mismatch after refunds
Evidence: `docs/MANAGER_PORTAL.md` §7. Recommendation: one revenue service. Validation: refund scenario shows equal totals.

### UX-03 · Workout logging · **Medium** — no offline resilience
Evidence: no service worker/offline queue (`grep`, see PRODUCT_AUDIT F-PRD-05). Validation: airplane-mode test.

### UX-04 · Consistency · **Low/Medium** — known duplicate/unclear controls still open
Evidence: `QUALITY_AUDIT_REPORT.md` §7: duplicate "Add cardio" / "+ Add Cardio" on Workout; unlabelled "+ Add" on Nutrition; `Community.jsx` challenges and `Workout.jsx` week still show empty on load failure. Not re-verified on `fbbe8a7`.

### UX-05 · Complexity of member screens · **Medium**
Evidence: `FoodLogSheet.jsx` 2,304 lines, `Progress.jsx` 1,752, `Workout.jsx` 1,738; Nutrition chunk 49 kB gzip, Workout 43 kB gzip (build output). Large components usually mean many modes per screen. Recommendation: measure time-to-log-a-set and time-to-log-a-meal (targets: ≤3 taps per set, ≤20 s per common Indian meal) before redesigning anything.

### UX-06 · Reach · **Medium** — no push, English only
See F-PRD-04, F-PRD-06.

### UX-07 · Accessibility · **Medium confidence, positive**
Evidence: 48/48 axe scans clean in both themes, shared `useDialog` focus handling (`QUALITY_AUDIT_REPORT.md` §2-3). Gaps: no screen-reader pass; Manager Portal screens were added after those scans and are not in the a11y suite (`frontend/e2e/a11y.spec.js` predates them — verify).

## Positive patterns worth keeping
Honest empty vs failed states (16 fetches fixed), reduced-motion support in the wizard, bundle budget in CI, Ctrl+K command palette and keyboard check-in in the Manager Portal, provenance badges on AI numbers.
