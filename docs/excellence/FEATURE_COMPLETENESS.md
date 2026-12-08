# BARBELL — Feature Completeness

Legend: **Done** = on `main`, tested, believed live · **Done (not live)** = on `main`, not in production · **Partial** = works with notable gaps · **Branch only** = exists on an unmerged branch · **Stub** = honest placeholder · **Missing**.
"Live" was checked only for API route existence on `www.barbell.co.in` (2026-12-07).

| Capability | Status | Evidence | Gap vs. a real customer's expectation |
|---|---|---|---|
| Gym sign-up & onboarding | Done | `/setup-org`, `routes/enterprise.js` | — |
| Membership plans, sale, renewal | Done, duplicated | `admin.js`, `manager.js`, `enrollment.js` | Three writers (F-ARC-02) |
| Desk payments, receipts (PDF), refunds | Done; Manager Portal part **not live** | `services/payments/*`, `/api/receipts` | No GST tax invoice (`MANAGER_PORTAL.md` §7) |
| Online member payments (Razorpay) | Done | `enrollment.js`, `paymentActivation.js` | No UPI AutoPay/recurring |
| Gym pays Barbell (SaaS billing, coupons) | Done | `enterprise.js`, `plan.js`, coupons | Coupon *management* UI work also on `feat/coupon-management` (unmerged) |
| Member directory, search, check-in | Done (not live) | `/manager/*` | — |
| Leads / enquiries | Done (not live) | `/manager/leads` | No lead-source tracking/ads integration |
| Staff & permissions | Done (not live) | `/manager/staff`, `permissions.js` | No payroll/commissions |
| Trainer attendance (shifts) | Done | `routes/attendance.js` | — |
| Member attendance via devices (eSSL/ZKTeco, built-in, Hikvision) | Partial | `adms.js`, `services/access/*` | **No real hardware tested**; serial-only trust (SEC-04) |
| Crowd / occupancy | Done | `GymCrowd.jsx`, `occupancy.js` | Accuracy depends on hardware |
| Owner analytics & reports | Partial | `Analytics.jsx`, `Reports.jsx`, `/manager/reports` | Revenue net of refunds missing in Business tab |
| Churn / at-risk detection | Partial | `services/atRisk.js`, alerts | Rule-based; no measured precision/recall |
| AI follow-ups (voice/WhatsApp) | Partial | `routes/followups.js` | Not verified live; provider accounts and consent flow need sign-off |
| Workout logging, PRs, overload suggestions | Done | `Workout.jsx`, `personalRecords.js`, `progressiveOverload.js` | **No offline**; no plate calculator |
| Trainer workout & nutrition builders, assignment | Done | `WorkoutBuilder.jsx`, `NutritionBuilder.jsx` | No program marketplace/templates library for sale |
| Nutrition logging (search, NL parse, barcode, label scan) | Done | `FoodLogSheet.jsx`, `services/food/*`, `barcodeLookup.js` | **No photo meal recognition**; accuracy benchmark exists but no published error figure |
| Water, sleep, measurements, progress photos | Done | `routes/tracking.js`, `clients.js` | — |
| Wearables | Partial / Stub | WHOOP, Oura real; Apple Health, Health Connect, Samsung = native-only stubs | Most Indian members use Android/Health Connect → effectively unavailable |
| Gym community feed, leaderboards, streaks | Done | `community.js`, `CommunityHub.jsx` | — |
| Friend communities (cross-gym) | Done | `communities.js` | Moderation tooling minimal (not verified) |
| Tournaments / gym wars | Done | `tournaments.js`, `pages/tournaments/*` | — |
| In-app messaging trainer↔member | Partial | `routes/messages.js` | **No push notification** |
| Notifications | Partial | `routes/notifications.js` (in-app) | No push, email mock by default |
| Platform admin console | Done | `admin/`, `console.js` | — |
| Interactive sales demo | Done | `demo.js` | — |
| Android app | Branch only | `release/android-play-store` | Not on `main`, not in Play Store |
| iOS app | Missing | — | — |
| Class / slot booking | Missing | — | Out of scope until segment decided (D-04) |
| Multi-branch | Partial | `branch_id` columns, `branches.*` permissions | Not validated end-to-end |
| Localisation (Hindi etc.) | Missing (apps) | — | Voice agent is multilingual, apps are not |
| Session revocation | Missing | SEC-03 | — |
| RLS fail-closed | Branch only | `security/rls-tenant-isolation-hardening` | SEC-01 |
| Owner AI assistant | Uncommitted | primary checkout on `feat/coupon-management` | Not reviewed in this audit |
