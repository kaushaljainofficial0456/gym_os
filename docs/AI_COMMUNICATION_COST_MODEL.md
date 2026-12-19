# AI Communication cost model (Plivo + Sarvam + LLM)

What calls cost the platform on the chosen stack, how each call's cost is
measured, and how it compares with what gyms pay. Supersedes the Exotel/ElevenLabs
figures in
[AI_COMMUNICATION_SUBSCRIPTION_CALLING_COST_MODEL.md](AI_COMMUNICATION_SUBSCRIPTION_CALLING_COST_MODEL.md),
which stays as the record of that comparison.

**Kinds of figure, kept apart everywhere:**

| Kind | Meaning | Where |
|---|---|---|
| Official list price | Published by the provider, read 15 November 2026 | the price book defaults |
| Negotiated rate | Your contract | none yet: replace the defaults when you have them |
| Our estimate | Price book × what the call measured | `followup_ledger.cost_estimate` |
| Provider-reported | What Plivo sent with the call (`TotalCost`) | `followup_jobs.provider_cost` |
| Unknown | Not published or not reported | `NULL`, never a guessed 0 |

Nothing estimated is shown as a bill. The founder report puts Plivo's reported
total next to our estimate for the same calls.

## 1. Prices (official, 15 November 2026)

| Item | Price | Source |
|---|---|---|
| Plivo outbound, India | ₹0.38/min, **30-second pulse** | [Plivo India pricing](https://www.plivo.com/voice/pricing/in/) |
| Plivo number | ₹200/month | same |
| Plivo audio streaming, answering-machine detection | included, ₹0 | same |
| Sarvam STT, real time | ₹0.49/min (pay as you go) | [Sarvam pricing](https://www.sarvam.ai/api-pricing) |
| Sarvam TTS Bulbul V3 / V4 Flash | ₹3.00 / ₹2.00 per 1,000 characters | same |
| Sarvam 105B (LLM) | ₹15 input / ₹60 output per million tokens | same |
| Railway (voice service) | $20 per vCPU-month, $10 per GB-month, $0.05/GB egress; Hobby $5/month incl. $5 | [Railway pricing](https://railway.com/pricing) |

Your earlier planning figures (₹0.38, ₹0.49, ₹3 per 1,000) match these list
prices. New since then: the **30-second pulse**, and the number at ₹200.

## 2. How one call is priced (`wallet.jobCost`)

```
billed_secs  = ceil(connected_secs / pulse) × pulse
prerecorded  = (billed_secs/60 × telephony + new_tts_chars/1000 × tts_rate) × (1 + infra%)
AI call      = (billed_secs/60 × telephony + stt_secs/60 × stt_rate
                + tts_chars/1000 × tts_rate
                + input_tokens/1e6 × llm_in + output_tokens/1e6 × llm_out) × (1 + infra%)
```

The AI-call inputs are what the voice service measured on that call: Sarvam's
billed STT seconds, characters actually sent to Bulbul (cached lines count 0),
and the LLM's reported tokens. If a call reports none of them, the estimate falls
back to the tier's per-minute figure (₹1.75/min). Infrastructure share default: 5%.
The gym is charged per started minute from its prepaid pack, unchanged.

## 3. Per call

| Call | Billed | Estimate |
|---|---|---|
| Reminder, 40 s, audio already cached | 60 s | **₹0.40** |
| The gym's first reminder (fixed lines spoken once, about 150 characters) | 60 s | ₹0.87 once |
| Unanswered | 0 | ₹0 |
| Voicemail on an AI call, default (the AI greets it, then ends on silence after about 30 s) | 30 s | about ₹0.84 |
| Voicemail with `PLIVO_MACHINE_DETECTION=hangup` (opt-in) | one 30 s pulse | about ₹0.20 |
| AI call, 95 s: about 600 characters spoken, 6 turns of about 1,200 input and 80 output tokens | 120 s | **₹3.65** (telephony 0.76 + STT 0.78 + TTS 1.80 + LLM 0.14, + 5%) |
| Same, Bulbul V4 Flash voice | 120 s | about ₹3.02 |

TTS is the largest part of an AI call. Short replies (the protocol caps them at two
sentences) and cached fixed lines are the main levers.

## 4. Per 100 memberships ending

Assumptions as in the renewal model: 60% answer, 40 s reminders, 30% renew
between reminders, half still unrenewed the day after, 95 s AI calls, one in five
answered AI calls books a follow-up.

| Stage | Answered | Estimate |
|---|---|---|
| 1 and 2 (prerecorded) | 102 | ₹40.70 |
| 3 and 4 (AI) | 34 | ₹124.10 |
| **Total** | | **about ₹165** (including the 5% share) |

## 5. A 500-member gym per month

| Memberships ending per month | Calls | + own number | Total |
|---|---|---|---|
| 170 (quarterly plans) | ₹280 | ₹200 | **₹480** |
| 272 | ₹450 | ₹200 | **₹650** |
| 500 (monthly plans) | ₹825 | ₹200 | **₹1,025** |

The ₹650 target holds up to about **270 endings a month**. A gym using the
platform's shared line instead of its own number saves the ₹200.

**Voice service hosting** is a platform cost, not per gym: about $0.05 per 1,000
AI call-minutes in practice (egress dominates). 100 gyms making about 15,000 AI
call-minutes a month use about $2 of Railway usage, inside the Hobby plan. Upper
bounds if lines were busy all day: 10 / 50 / 100 concurrent calls ≈ $13 / $61 /
$121 a month (architecture document).

## 6. Against what gyms pay

| Product | Pack price (GST incl.) | Our estimate | |
|---|---|---|---|
| Standard voice calls | ₹1,199 / 300 min = ₹4.00/min | ₹0.40 per minute of a reminder | healthy |
| Standard AI conversations | ₹999 / 100 min = ₹9.99/min | about ₹1.82 per billed minute | healthy |

The console's price book shows each pack's cost, markup and whether it clears the
margin floor, recomputed from the cost fields above.

## 7. What is tracked, per call and per month

| Measure | Column / report |
|---|---|
| Answered, failed, unanswered, duration | `followup_jobs.status`, `duration_secs` |
| Billed seconds at the pulse | `billed_secs` |
| Plivo's own price | `provider_cost` |
| TTS characters actually generated | `tts_chars` |
| STT seconds (Sarvam billed) | `stt_secs` |
| LLM input / output tokens, model | `llm_input_tokens`, `llm_output_tokens`, `llm_tokens`; model and latency in the conversation's `cost_json` |
| Our estimate | ledger `cost_estimate` |
| By renewal stage, by kind of call, by gym | owner: Plans & usage → This month; founder: console → Usage |
| Spending limit | owner's monthly cap; planning stops at it; agreed follow-ups go to staff |

Gyms see their calls, minutes and charges; only the founder console shows
platform costs. A gym never sees another gym's usage (scoped queries and RLS,
tested).
