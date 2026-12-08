# Payment and Membership: Test Matrix and Decisions Required

**Scope:** every workflow that writes `payments`, `subscriptions`, `payment_adjustments` or `refunds`:
- the Business tab (`/api/admin/subscriptions`, `/api/admin/payments`),
- the Manager Portal (memberships, payments, adjustments),
- online enrolment and renewal (`activateClientMembership`),
- online refunds (`initiateRefund`).

**Tests:** `backend/test/paymentMatrix.test.js` (15 rows; M14 and M15 added on 2026-12-08) and `backend/test/paymentConsistency.test.js` (6). All 21 pass.

**Revenue screens.** Every row also checks that the screens showing "collected this month" moved by exactly the expected amount:
- Home dashboard,
- Business pulse,
- Business pulse trend,
- Business page,
- Business page 6-month trend,
- Business analytics,
- Manager Portal reports.

**Two kinds of result:**
- **INVARIANT:** must always hold.
- **CURRENT:** what the code does today for a rule that hasn't been decided. Those rows don't claim the behaviour is right. They pin it, so a future decision changes it on purpose.

## Matrix

| # | Scenario | Workflow | Result | Status |
|---|---|---|---|---|
| M1 | Full payment | Business "+ New subscription" | Membership paid; all screens +price | PASS |
| M2 | Full payment | Manager Portal new membership, PAID | `paymentState` PAID; all screens +price | PASS |
| M3 | Multiple partial payments | Manager Portal: PARTIAL, then a second payment | PARTIAL → PAID; outstanding 0; Business column agrees | PASS |
| M4 | Multiple partial payments | Business desk payments 300 + 250 + 350 against 900 | Pending until covered, then paid; Manager Portal agrees (was a bug, PAY-02) | PASS |
| M5 | Failed payments | `payments.status='failed'` row; FAILED online order | Never revenue on any screen | PASS |
| M6 | Duplicate requests | Manager Portal membership and payment with the same idempotency key; Business double tap | 200 replayed / 409; money booked once | PASS |
| M6c | **Concurrent** duplicate requests | Two identical requests at the same instant | Protection relies on PostgreSQL: unique idempotency indexes (Manager Portal) and `SELECT … FOR UPDATE` on the member row (Business). Neither can be exercised on SQLite or PGlite (one session). The lock statement was verified to work under RLS. | **NOT VERIFIED** |
| M7 | Partial refund, manual | Manager Portal adjust REFUND 100 | Membership PARTIAL, outstanding 100; all screens −100 | PASS |
| M8 | Full refund, manual | Manager Portal adjust REFUND = price | All screens −price. **CURRENT (D-16):** the membership stays ACTIVE and now shows **the full price as owed** | PASS (pins D-16) |
| M9 | Partial refund, online | Provider refund 200 of 1,200 | All screens −200. **CURRENT (D-13):** the membership still counts as **fully paid** | PASS (pins D-13) |
| M10 | Full refund, online | Provider full refund | Membership REFUNDED; all screens −price | PASS |
| M11 | Refund tied to an older membership | Full refund of an order that paid for an older membership | The older one REFUNDED; the newer one untouched (was a bug, PAY-03) | PASS |
| M12 | Renewal / extension | Online renewal order | **Same** membership row extended; money booked; all screens +price. **CURRENT (D-14):** fully refunding the *renewal* order marks the **whole** membership REFUNDED, including the period paid by the original order | PASS (pins D-14) |
| M13 | Outstanding across screens | Membership part-paid 100 | **CURRENT (D-17):** the Business pulse counts the **full price** as owed; the Manager Portal counts the **balance** | PASS (pins D-17) |
| M14 | Outstanding **on screen** | Manager Portal membership, part-paid 100 | **CURRENT (D-17):** the Business pulse total rises by the **full price**; the Manager Portal "pending dues" total rises by **price − 100** | PASS (pins D-17) |
| M15 | Outstanding after **cancelling** an unpaid balance | Cancel the M14-style membership in the Manager Portal | Manager Portal: the balance leaves "pending dues". **CURRENT (D-17):** `payment_status` stays `pending`, so the Business pulse **keeps the full price as owed, indefinitely** | PASS (pins D-17) |
| — | Revenue across every screen | All of the above | All screens agree after every row. The analytics chart rounds to the rupee. | PASS |

## Decisions that require founder approval

I have **not** decided any of these. Each "current behaviour" is what the code does today.

| ID | Question | Current behaviour | Options | Notes |
|---|---|---|---|---|
| **D-13** | Should an **online partial refund** reduce what the member has paid, like a manual refund does? | No. The membership stays fully paid (M9). Revenue does go down. | (a) Yes, one rule everywhere: the member then shows a balance owed. (b) No, a partial online refund is goodwill and owes nothing; manual refunds should then change to match. | Today manual and online refunds disagree. |
| **D-14** | Fully refunding a **renewal** order: what ends? | The whole membership becomes REFUNDED, including the originally paid period (M12). | (a) Roll back only the renewed period (end date moves back). (b) Keep as is. | (a) needs code. A renewal extends the same row, so there is no separate period to cancel. |
| **D-15** | Tell owners that revenue figures change after deploy | — | Release note vs. silent | Numbers fall where refunds or failed rows existed. The Home dashboard also moves from the UTC month to the gym's month. |
| **D-16** | A **manual full refund**: what happens to the membership? | It stays ACTIVE and shows the **full price as owed** (M8). | (a) Mark it REFUNDED/CANCELLED automatically. (b) Ask the desk user which one. (c) Keep as is. | Today a refunded member looks like a debtor and can still check in. |
| **D-17** | What does "outstanding" mean on the Business tab? | Pulse: **full price** of any membership not fully paid. Manager Portal: **price minus paid** (M13). | Adopt the Manager Portal rule everywhere (recommended), or label them differently. | This is not a revenue number, so it was outside PAY-01; it is still the same kind of inconsistency. |
| **D-18** | When does a refund count against revenue? | In the month the refund is **made**: adjustments by `created_at`, online refunds when the provider confirms (`updated_at`). | (a) Month refunded (cash basis; current). (b) Month of the original payment. | Phase 0 applied the rule the Manager Portal already used. It needs your (or your accountant's) confirmation. |
| **D-19** | Are failed payment rows ever revenue? | No, excluded everywhere (M5). Before Phase 0, the Business page and Home dashboard counted them. | Confirm | Listed because it changes visible numbers. |

## Triage (2026-12-08)

**Nothing below changed a revenue, refund, renewal or outstanding calculation.** Every row is either already fixed by Phase 0 with a matrix test, or waits for a decision.

### Existing implementation bugs: fixed in Phase 0 (tested)

| ID | Bug | Test |
|---|---|---|
| PAY-01 | Six screens computed "collected" six ways (refunds and failed rows counted differently) | every matrix row's all-screens check |
| PAY-02 | Business desk payments flipped a membership to "paid" on any payment | M4 |
| PAY-03 | An online refund marked the member's **newest** membership refunded, not the one it paid for | M11 |

### Existing behaviour that looks like a bug but is a definition: founder decision, NOT changed

| ID | Finding | Evidence |
|---|---|---|
| **D-17 (expanded)** | The Business pulse "outstanding" is `SUM(subscriptions.amount)` where `payment_status` is pending/overdue/failed (`gymPulse.js`). It has **three** differences from the Manager Portal (`membershipView`: price − payments − adjustments, excluding CANCELLED/REFUNDED): (1) it counts the full price, not the balance; (2) it ignores the membership status, so **a cancelled membership stays owed forever** (M15); (3) it counts `failed`. | M13, M14, M15 |
| D-13, D-14, D-16, D-18, D-19 | Unchanged from the table above | M8, M9, M12, M5 |

**Recommendation for D-17**, not applied, awaiting approval: adopt the Manager Portal definition on the Business pulse.

**Impact if approved:**
- The Business "outstanding" figure falls for every gym with part-paid or cancelled-unpaid memberships.
- No revenue figure changes.
- M13–M15 would change from CURRENT to the new rule.
- It needs a release note, together with D-15.

### Technical improvements (not decisions, not done)

- **M6c**: verify the concurrent duplicate-payment protection on real PostgreSQL (the Neon branch, checklist step 7). It is still **NOT VERIFIED**.
- Cancelling a membership in the Manager Portal could also set `payment_status` to a non-owing value. That is the D-17 fix itself, so it waits for D-17.
