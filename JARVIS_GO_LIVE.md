# Going live: the keys and settings to paste in Vercel

Vercel → the project → **Settings → Environment Variables** → environment
**Production** → paste → **Save**. Then **Deployments → ⋯ → Redeploy**: a new
value does nothing until the next deployment.

Never paste a key into a chat, a commit or a message. Prices were read on the
providers' own pages on 2026-12-23; check them before you buy.

## 0. Once, before the first deploy with Jarvis

An operator runs, **from a folder that has this code** (an older checkout does
not know the Jarvis tables, finishes without an error, and leaves them out):

```
npm run db:init -- --target=production
```

It only adds what is missing. Until it has run, the production build stops at
`npm run db:check` and the old version stays live.

## 1. Jarvis answers anything (the AI brain)

Without these Jarvis still does every gym job and talks from its own text. With
them, whatever it can't read or answer itself goes to the first provider that
works, and on to the next if one is down.

| Name | Value |
|---|---|
| `JARVIS_LLM_PROVIDER` | `cloud` |
| `ALLOW_PAID_AI` | `true` (also lets the food estimate use the Groq and Gemini keys below) |

Then one key or more. Two is the sensible number: one to answer, one spare.

| Name | Where to get it | Cost | Notes |
|---|---|---|---|
| `ANTHROPIC_API_KEY` | platform.claude.com → API keys | $0.10 / $0.50 per million tokens (Claude Haiku 5.5); web look-ups $10 per 1,000 | asked first; looks up live facts on the web |
| `GROQ_API_KEY` | console.groq.com → API Keys | $0.33 / $0.71 per million (gpt-oss-120b) | the spare; also food estimates and the mic button. The free plan allows about 100 requests a day: fine to try, not for customers |
| `GEMINI_API_KEY` | aistudio.google.com → Get API key | $0.30 / $2.50 per million | optional. On the free plan Google may use what is sent to improve its products |
| `OPENAI_API_KEY` | platform.openai.com → API keys | $0.10 / $0.50 per million (gpt-6-luna) | optional |
| `OPENROUTER_API_KEY` + `JARVIS_OPENROUTER_MODEL` | openrouter.ai → Keys | the model's own price | optional. Both are needed: its free alias lands on a model that can't chat |

Set a monthly spending limit on each provider's own site.

What limits the bill here: `JARVIS_DAILY_MODEL_CALLS` (300 a gym a day),
`JARVIS_WEB_SEARCH_DAILY` (40 a gym a day). What leaves for the provider: the
sentence as said, with names, phone numbers and emails replaced (a first name
that is also an everyday word, like "Grace", can stay). No records and no
figures from the gym (`JARVIS_CLOUD_DATA=totals` allows a few totals).

**The bill falls with use.** An answer to a general question is kept and given to
the next owner who asks the same, in any gym and in other words too, without
asking the provider. Nothing about a gym or a person is in what is kept. Greetings,
gym jobs and app questions never cost anything. To see what is kept and how many
calls it has saved: `cd backend && node scripts/jarvis-learned.js --top 20`.
`JARVIS_KEEP_ANSWERS=off` stops it.

## 2. The human voice (ElevenLabs)

| Name | Value |
|---|---|
| `JARVIS_TTS_PROVIDER` | `elevenlabs` |
| `ELEVENLABS_API_KEY` | elevenlabs.io → Developers → API Keys → Create key. Allow **Text to Speech** only, and set a credit limit on the key |

Optional: `ELEVENLABS_VOICE_ID` (Eric by default), `JARVIS_TTS_DAILY_CHARS`
(20,000 a gym a day). The free plan has no commercial licence: use Starter
($6 a month) or above for customers. Without a key Jarvis speaks with the
browser's own voice.

**If the same key should also make AI reminder calls,** it needs the Agents
permission too. Safer: leave this key to speaking.

## 3. Hearing in every browser (worth adding)

`JARVIS_STT_PROVIDER` = `groq`: the mic button's speech goes to Groq's Whisper
with the `GROQ_API_KEY` above ($0.04 an hour of speech).

It is also what lets **Jarvis mode** hear where the browser can't turn speech
into words: Brave, Firefox, Chrome on an iPhone, and Barbell opened from an
iPhone's Home Screen. There the phone or laptop waits for a sentence, sends
only that sentence, and stops after 15 minutes without "Jarvis". Without the
key, Jarvis says which browser to open instead.

Edge and Chrome on a computer, Chrome on Android and Safari on an iPhone (with
Dictation on) need nothing: they keep using their own recognition, free.

## 4. The rest of Barbell

Not Jarvis, but the live site needs or uses them. Leave what is already set.

| For | Names | Where |
|---|---|---|
| **Must be set** (the server won't start, or the site can't reach it) | `DATABASE_URL` (the `skos_app` role, never `neondb_owner`), `JWT_SECRET`, `CORS_ORIGINS`, `FRONTEND_URL` | Neon; a long random text of your own; your site's address |
| Taking payments | `PAYMENT_PROVIDER`=`razorpay`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` (all four together: with the first one set and a key missing, the server refuses to start) | Razorpay dashboard → Account & Settings → API Keys, Webhooks |
| Emails (invites, codes, password reset) | `EMAIL_PROVIDER`=`resend`, `RESEND_API_KEY`, `EMAIL_FROM` | resend.com → API Keys; a verified domain |
| Google sign-in | `GOOGLE_CLIENT_ID`, `VITE_GOOGLE_CLIENT_ID` (the same value) | Google Cloud console → Credentials |
| Photos | `STORAGE_DRIVER`=`s3`, `STORAGE_S3_BUCKET`, `STORAGE_S3_REGION`, `STORAGE_S3_ENDPOINT`, `STORAGE_S3_ACCESS_KEY_ID`, `STORAGE_S3_SECRET_ACCESS_KEY` | your storage provider |
| AI reminders really calling and messaging | `FOLLOWUP_PROVIDER`=`exotel`, the `EXOTEL_*` keys, `PUBLIC_BASE_URL`, `CRON_SECRET`, and a voice (`SARVAM_API_KEY` or `ELEVENLABS_API_KEY`) | exotel.com, sarvam.ai; the full list is in `docs/FOLLOWUPS.md` |
| The door | `ACCESS_SECRET_KEY` | a long random text of your own |

## 5. Check

- Jarvis → More → Voice says **Premium** once ElevenLabs is on.
- Ask Jarvis something it can't know by itself: "what is the weather in Delhi".
- To test the keys without the site: put them in `backend/.env` on your own
  computer, then `cd backend && node scripts/jarvis-keys-check.js`. It prints
  OK or what is wrong, and never prints a key.

**Not yet proven with real keys.** The providers and ElevenLabs were tested
against stand-ins that check what is sent. The first real call happens when you
add a key: run the check above before customers use it.
