# BARBELL — Competitive Benchmark

Researched 2026-12-07 via web search. **Most competitor information comes from vendor marketing or review aggregators (Capterra, G2, SourceForge), not hands-on use.** Tags: **[V]** verified on the vendor's own page or app-store listing · **[A]** aggregator/third-party claim · **[?]** unknown / sources conflict. No competitor product was used hands-on.

## Module-by-module

| BARBELL module | Strongest relevant benchmark | What they have | BARBELL today | Gap / opportunity |
|---|---|---|---|---|
| Gym management (desk, memberships, POS) | Mindbody, GymMaster; in India FitnessForce, GymForce | Mindbody: scheduling, class mgmt, POS, memberships, automated reminders, reporting [A]; pricing from ~$79/mo or "on request" [?]. GymMaster: booking, POS, staff & member apps, retention tools, own door hardware [A]. FitnessForce: member & staff apps, lead tracking, online payments, 50+ reports, open API [A]. GymForce/Easy Gym: biometric, QR/RFID entry, WhatsApp reminders, **GST billing**, from ₹799 [A] | Desk portal (not live), receipts, refunds, leads, staff permissions, eSSL push | **Behind on GST invoices, recurring/UPI AutoPay, branded member app, class booking.** Ahead on code quality and audit trail. |
| Member engagement / retention | Glofox (ABC) | Branded app, automated reminders, at-risk member alerts in staff app [V-vendor blog]; claims 2–4 % retention lift from app engagement [V-vendor, unverified figure] | At-risk rules, alerts, AI voice/WhatsApp follow-ups (not live), streaks, community, tournaments | **Opportunity:** multilingual AI voice follow-ups are rarer than email/SMS automation in the sources found. **Gap:** no push and no native app to deliver it. |
| Workout tracking | Hevy, Strong | Hevy: social feed, followers, leaderboards, iOS/Android/Watch/Wear OS, CSV export [A]; Strong: minimal fast logger, mature Apple Watch app [A]. Neither generates programs [A] | Logger, PRs, progressive-overload suggestions, volume analysis, trainer-assigned plans, gym leaderboards | **Gap:** offline, watch apps, speed of set logging (unmeasured). **Advantage:** trainer + gym context Hevy/Strong lack. |
| Nutrition | MyFitnessPal | Claims 14M+ foods (many user-submitted) [V-app store]; Premium: Meal Scan (photo), Barcode, Voice Log [V-press release, 2026-02]; AI Coach for Premium in US/UK/CA/AU/NZ [A, 2026-06]; price ~$79.99–99.99/yr [?] | 21k-record curated DB with Indian dishes, NL parsing, barcode, label scan, benchmark gate | **Gap:** no photo scan, smaller DB. **Advantage:** curated Indian dish accuracy (if proven — publish the benchmark error). |
| Coaching | ABC Trainerize | Workout programs, habit coaching with automated check-ins, streaks, badges [V-vendor blog]; Pro from ~$22/mo, add-ons for meal plans and branded app [A] | Builders, assignment, alerts, weekly reports, messaging | **Gap:** habit coaching, scheduled check-ins, push. |
| Analytics / BI | Mindbody Accelerate tier | Retention, growth, revenue, payroll, lead-conversion dashboards [A] | Owner Home, Analytics, Reports, Manager reports | **Gap:** cohort retention, LTV, lead conversion funnel; revenue consistency issue (F-PRD-08). |
| Community | Hevy (social), Strava-style products | Follow graph, feed, leaderboards [A] | Gym feed, friend communities, gym-vs-gym tournaments with live scorer | **Advantage:** gym-vs-gym tournaments — not seen in the gym-software sources found. |
| AI | MyFitnessPal AI Coach; Mindbody AI assistant [? unconfirmed] | Conversational coaching/booking assistants | Rule-based coach with provenance labels; optional LLM; owner assistant (uncommitted) | Don't chase chatbots; measurable AI = churn prediction + recovery calls with tracked renewals. |

## Where BARBELL can credibly differentiate (India, open-floor gyms)

1. **Integrated loop:** desk sale → device attendance → absence detected → multilingual voice/WhatsApp follow-up → renewal recorded — one system. Competitors found sell pieces (desk software + separate member app + separate WhatsApp tool). *Only valuable once each link is live and measured.*
2. **Gym-vs-gym tournaments and community** as a retention tool owners can run themselves.
3. **Indian-food-accurate nutrition** inside the gym's own app, tied to the trainer.

## Where BARBELL should not compete yet
Class booking (Mindbody/Glofox core), marketplace/discovery (ClassPass-style), food database breadth vs MyFitnessPal, watch apps.

## Sources
- Mindbody: https://www.capterra.com/p/40229/Mindbody/ · https://www.mindbodyonline.com/ · https://www.softwareadvice.com/club-management/mindbody-profile/ · https://g2.com/products/mindbody/reviews?page=10
- Glofox: https://www.glofox.com/products/member-app/ · https://www.glofox.com/blog/customer-retention-software/ · https://www.glofox.com/blog/gym-management
- Hevy/Strong: https://www.hevyapp.com/?p=17803 · https://setgraph.app/articles/hevy-vs-strong-app-comparison-2026 · https://www.jefit.com/blog/fitbod-vs-strong-vs-jefit-vs-hevy · https://repreturn.com/strong-app-vs-hevy/
- Trainerize: https://www.capterra.com/p/140262/Trainerize/pricing/ · https://www.g2.com/products/abc-trainerize/pricing · https://www.ptpioneer.com/personal-training/tools/trainerize-review/
- MyFitnessPal: https://apps.apple.com/us/app/myfitnesspal-calorie-counter/id341232718 · https://www.myfitnesspal.com/premium-plus · https://9to5mac.com/2026/06/16/myfitnesspal-adds-ai-powered-coach-for-personalized-nutrition-guidance/ · https://calorie-trackers.com/reviews/myfitnesspal/
- India: https://www.sourceforge.net/software/product/FitnessForce · https://slashdot.org/software/p/FitnessForce/ · https://www.capterra.in/software/1104436/Gymforce · https://easygymsoftware.com/gym-management-software · https://www.capterra.in/software/1044684/fitgymsoftware
- Not researched (time-boxed): Virtuagym, ABC Fitness core products, Wellyx, PushPress, Exercise.com. Add in the next benchmark pass.
