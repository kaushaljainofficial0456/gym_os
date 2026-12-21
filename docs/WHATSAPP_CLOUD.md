# WhatsApp from each gym's own number

Fee and renewal reminders go **from the gym's own WhatsApp number**, through
**Meta's WhatsApp Cloud API** (no middleman, no BSP fee), with a **UPI "Pay
now" button**. Each plan includes **200 reminders a month**. Only offers, and
reminders beyond the 200, use a paid WhatsApp messages pack. A **free one-tap
fallback** is always there: the Manager Portal's "Dues to collect" list opens
WhatsApp with the message, and the pay link, already typed.

Calls and SMS are unchanged (Exotel; see [FOLLOWUPS.md](FOLLOWUPS.md)).

## The five pieces

| # | What | Where |
|---|---|---|
| 1 | **Connect WhatsApp** (Meta Embedded Signup): the owner logs in with Facebook, adds the gym's number and types the OTP. | `frontend/src/components/trainer/comms/WhatsAppConnect.jsx` → `POST /api/followups/whatsapp/connect` → `providers/meta.js` `connectGym` |
| 2 | **Send through Meta directly** with the gym's own token and phone number id. | `providers/meta.js` `sendTemplate`, chosen per gym by `providers/index.js` `whatsappFor(settings)` |
| 3 | **UPI link in every fee reminder**: a "Pay now" URL button opening `/pay/<token>`, which shows the live amount and opens the member's UPI app (QR code on a computer). | `services/followups/pay.js`, `frontend/src/pages/public/PayFee.jsx`, `config.js` `payToken`/`payLink` |
| 4 | **200 utility reminders a month included**; marketing, and anything beyond 200, uses the pack. | `wallet.js` `includedWhatsApp`, `chargeMessage({ included })`, price book `included.whatsapp_utility` |
| 5 | **Free fallback**: "Dues to collect" with a pre-filled wa.me button, now carrying the pay link. | `routes/manager.js` (`payLink` on `/today` dues and member detail), `pages/manager/portal.jsx` `messages.dues` |

## One-time setup on Meta (Barbell does this once, not each gym)

1. **Meta Business verification** for Barbell's business portfolio (documents: GST/incorporation).
2. **A Meta app** (type *Business*) with the **WhatsApp** product, then become a
   **Tech Provider** (App Dashboard > WhatsApp > "Become a Tech Provider"). App
   review must grant `whatsapp_business_management` and
   `whatsapp_business_messaging` (Advanced access), and "Facebook Login for Business".
3. **Embedded Signup configuration**: Facebook Login for Business > Configurations >
   create one for "WhatsApp Embedded Signup", with the two permissions above.
   Copy its **Configuration ID** → `META_WA_CONFIG_ID`.
4. **Allowed domains**: Facebook Login for Business > Settings: add
   `https://app.barbell.co.in` (and `https://www.barbell.co.in`) to *Allowed
   domains for the JavaScript SDK* and *Valid OAuth redirect URIs*.
5. **Webhook**: App Dashboard > WhatsApp > Configuration
   - Callback URL: `https://www.barbell.co.in/api/followups/hooks/meta/whatsapp`
     (the admin console's AI Communication setup shows it as `meta_whatsapp`)
   - Verify token: the value of `META_WEBHOOK_VERIFY_TOKEN`
   - Subscribe to **messages** and **message_template_status_update**.
6. **Payment method** on Barbell's WhatsApp account in Business Manager. As
   Tech Provider, Meta bills each gym's account to the card on the gym's own
   portfolio. If Barbell pays instead (Solution Partner line of credit), the
   included allowance is Barbell's cost; check that against the plan price.

## Environment (Vercel, production)

```
META_APP_ID=                 # App Dashboard > App settings > Basic
META_APP_SECRET=             # same page; also verifies webhooks
META_WA_CONFIG_ID=           # step 3
META_WEBHOOK_VERIFY_TOKEN=   # any long random string; paste the same in step 5
META_GRAPH_VERSION=v21.0     # optional
PUBLIC_BASE_URL=https://www.barbell.co.in
ACCESS_SECRET_KEY=           # already required; encrypts each gym's WhatsApp token
CRON_SECRET=                 # >= 16 chars; the scheduler below sends it
```

`META_APP_ID` + `META_APP_SECRET` + an https `PUBLIC_BASE_URL` put the server in
**live** mode for WhatsApp even without any Exotel setup. Calls stay off until
Exotel is configured.

## Before deploying

1. `npm run db:init` against production **before** the deploy. It adds
   `followup_settings.wa_*`, `upi_id`, `upi_name` and
   `followup_templates.pay_button` (additive, `ADD COLUMN IF NOT EXISTS`).
2. Set the env vars above on Vercel.
3. Add the repository secret **CRON_SECRET** (same value) on GitHub. The
   `followups-tick` workflow calls `/api/followups/cron/tick` every 5 minutes.
   Without it, nothing is ever sent automatically.
4. Deploy, then in the admin console check AI Communication > Setup:
   `whatsappCloud: true`, `mode: live`.

## How a gym goes live

1. Owner: Messages > Settings > **Connect WhatsApp** → Meta's pop-up.
2. Owner: same card, **UPI id** (e.g. `ironforge@okhdfcbank`) → Save.
3. Owner: Messages > Messages > WhatsApp templates: write the fee reminder,
   **Send for approval**. A payment-pending template gets the "Pay now" button
   automatically. Approval arrives by webhook, usually within minutes to a day.
4. Owner: Campaigns > "Payment pending" on, with WhatsApp in its steps; member
   WhatsApp consent recorded; AI Communication on.

## Things to know

- **The number.** A number registered on the Cloud API can no longer be used in
  the WhatsApp app on a phone, unless Meta offers *coexistence* (set
  `META_WA_SIGNUP_FEATURE=whatsapp_business_app_onboarding`; the gym keeps the
  WhatsApp Business app and the number is not re-registered).
- **Category.** Fee and renewal reminders must be approved as **UTILITY** to be
  free (included) and cheap (Meta's India utility rate). Meta may re-classify a
  template as MARKETING. It then uses the pack and costs more.
- **Price.** `wallet.js` costs `whatsapp_utility_per_msg: 0.12` (₹). **Check
  Meta's current India rate card** before pricing plans.
- **UPI is not auto-confirmed.** Money goes straight from member to gym. Barbell
  never sees it. "I've paid" on the pay page opens a call back for the desk
  ("Says they paid ₹X by UPI (UPI ref …)"). The desk checks its UPI app and
  records the payment as usual.
- **The pay link** (`/pay/p1.<member>.<signature>`) shows only the gym's name,
  the member's first name and the amount due. It is signed (HMAC), never
  expires, and always shows the *current* balance, so a paid member sees
  "nothing to pay".
- **Disconnecting** clears the stored token and resets the gym's WhatsApp
  templates to draft, because they belonged to that WhatsApp account.
- **Tests:** `backend/test/whatsappCloud.test.js` (adapter, webhook,
  connect, allowance, imported members, pay page). No real Meta account has
  been used yet. The first live connection is the real test.
