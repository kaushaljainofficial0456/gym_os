# Subscription calling: cost model

How the renewal workflow's calls are priced to the gym, what they cost the
platform, how both are measured per call, and how Exotel compares with Plivo.
Companion to [the implementation](AI_COMMUNICATION_SUBSCRIPTION_CALLING_IMPLEMENTATION.md).

**Read this first.** Every provider price below is either the editable estimate
in the price book or a public marketing figure. None is a contracted rate, and
nothing here is an invoice. Replace the price book's figures with the rates in
your Exotel and ElevenLabs contracts before selling.

## 1. Three different numbers

| Number | What it is | Where it lives |
|---|---|---|
| **Charged to the gym** | Prepaid minutes: every started minute of a connected call, at the pack price | `followup_ledger.charge_inr` (usage rows, one per call) |
| **Our estimate** | What the call should have cost the platform, from what it actually used | `followup_ledger.cost_estimate`, from `wallet.jobCost` |
| **Provider-reported** | What Exotel or ElevenLabs said the call cost, when they send it | `followup_jobs.provider_cost` (INR), `provider_credits`, `llm_tokens` |

The console report shows the provider-reported total next to our estimate for
**the same calls**, with how many calls carried a provider figure, so the price
book can be corrected from real bills.

## 2. The per-call estimate

```
billed_secs = ceil(connected_secs / pulse) x pulse          (0 when not connected)
prerecorded = (billed_secs/60 x telephony_per_min + tts_chars/1000 x tts_per_1k_chars) x (1 + infra_pct/100)
AI call     =  billed_secs/60 x (agent_per_min + telephony_per_min)                   x (1 + infra_pct/100)
```

- `pulse` is `pulse_secs` in the price book (default 60; set it to your contract's).
- `tts_chars` is the speech **generated for that call**. A recording plays with a
  notice and menu that are synthesised once per gym and voice and then cached,
  so a renewal reminder normally generates **0** characters. A text message read
  out with the member's name generates its characters every time.
- The gym is charged per started minute regardless of the pulse.

Before this change the estimate assumed speech generation on every minute of a
voice call. For a cached recording that **doubled** the estimate
(₹2.52 instead of ₹1.26 per standard minute).

### Default price book (estimates)

| Item | Value |
|---|---|
| Telephony (Exotel, per connected minute) | ₹1.20 |
| Billing pulse | 60 s |
| Speech, standard voice (Sarvam) | ₹2.00 per 1,000 characters |
| Speech, premium voice (ElevenLabs) | ₹8.50 per 1,000 characters |
| AI minute, standard (self-hosted agent) | ₹5.00 |
| AI minute, advanced (ElevenLabs Agents) | ₹9.50 |
| Infrastructure share | 5% |

Per-call estimates with these figures (from `wallet.jobCost`):

| Call | Billed | Estimate |
|---|---|---|
| Prerecorded, 40 s, cached recording | 60 s | ₹1.26 |
| Prerecorded, 40 s, 120 characters generated | 60 s | ₹1.51 |
| Prerecorded, 75 s, cached | 120 s | ₹2.52 |
| AI call, standard, 95 s | 120 s | ₹13.02 |
| AI call, standard, 170 s | 180 s | ₹19.53 |
| AI call, advanced, 95 s | 120 s | ₹22.47 |

## 3. A worked example: 100 memberships reaching their end date

**Assumptions, for illustration only:** 60% of calls are answered; a
prerecorded call lasts 40 s; 30% renew between stage 1 and 2; half are still not
renewed on the day after; an AI conversation lasts 95 s; one in five answered
AI calls books a follow-up, which is answered 60% of the time. Unanswered calls
cost nothing and are charged nothing.

| Stage | Calls | Answered | Minutes charged to the gym | Our estimate |
|---|---|---|---|---|
| 1 · prerecorded | 100 | 60 | 60 voice | ₹75.60 |
| 2 · prerecorded | 70 | 42 | 42 voice | ₹52.92 |
| 3 · AI | 50 | 30 | 60 AI | ₹390.60 standard / ₹674.10 advanced |
| 4 · agreed follow-up | 6 | 4 | 8 AI | ₹52.08 standard / ₹89.88 advanced |
| **Total** | 226 | 136 | **102 voice + 68 AI** | **₹571 standard / ₹893 advanced** |

What the gym pays for that at today's pack prices (GST included):

| Pack | Price per minute | 100 endings |
|---|---|---|
| Standard voice, 300 min for ₹1,199 | ₹4.00 | 102 min = ₹408 |
| Standard AI, 100 min for ₹999 | ₹9.99 | 68 min = ₹679 |
| Advanced AI, 100 min for ₹1,699 | ₹16.99 | 68 min = ₹1,155 |

A gym of 500 members on monthly plans has up to about 500 endings a month; on
quarterly plans about 170. Stages 1 and 2 are cheap; the AI call is where the
money goes, which is why it runs only once, a day after the end date, and only
for members who still have not renewed.

### What keeps the AI minute short

- One AI call per renewal, plus only the follow-ups the member agrees to (capped, default 2).
- Longest call per agent (1-5 minutes, default 3); minutes are held at the start and only the minutes talked are charged.
- Silence ends the call after 20 s (`silence_end_call_timeout`), instead of running to the limit.
- A short, fixed prompt; prices only from the gym's own plans.
- Optional cheaper model via `FOLLOWUP_AGENT_LLM` (check the id with ElevenLabs first).
- Spending limit per month: planning stops at it, and agreed follow-ups go to the staff list instead of being dialled.

## 4. Exotel or Plivo

| | Exotel (integrated today) | Plivo (evaluated) |
|---|---|---|
| Prerecorded outbound | Yes, in use (Gather flow) | Yes (`<Play>`) |
| Real-time audio for AI | Voicebot applet over WebSocket ([docs](https://docs.exotel.com/exotel-agentstream/voicebot-applet)) | Audio Streaming ([docs](https://plivo.com/docs/voice-agents/audio-streaming/concepts/audio-streaming-guide)) |
| ElevenLabs Agents | First-party integration, in use ([ElevenLabs](https://elevenlabs.io/agents/integrations/exotel)) | Via SIP trunk; for calls in India the ElevenLabs deployment must be in India, arranged with ElevenLabs sales ([Plivo guide](https://plivo.com/docs/voice-agents/sip-trunking/integration-guides/elevenlabs)) |
| Indian calling | KYC done, numbers in use | Only for businesses registered in India, with KYC; media must stay in India ([Plivo India FAQ](https://docs.plivo.com/docs/faq/voice-api-and-SIP-trunking/india-calling)) |
| Price | No public rate card; ₹1.20/min is our estimate | ₹0.38/min India with streaming, on a marketing page ([Plivo](https://www.plivo.com/pipecat/)) |

**What switching would save, if Plivo's marketing price held:** on the example
above, telephony is almost all of stages 1 and 2 (about ₹128 → ₹41 for 102
minutes) and a small part of the AI minute (about ₹0.86 of each). Roughly
**₹150 per 100 endings**: real, but smaller than the AI minute itself.

**Recommendation: keep Exotel.** It works today, ElevenLabs integrates with it
directly, and the saving depends on a non-contracted price plus Indian-entity
KYC and an India-located ElevenLabs deployment for AI calls. If Plivo confirms a
contracted rate and those two conditions in writing, it can be added later as
one more telephony adapter behind the existing interface, for prerecorded
stages first. Nothing was replaced.

## 5. Questions to put to the providers before going live

**Exotel**
1. Our contracted per-minute rate for outbound calls to Indian mobiles, and the billing pulse (60 s, 30 s or 15 s).
2. Whether status callbacks include `Price` for flow calls, or only Call Details.
3. Charges for the flow/Gather applet, number rental and any per-call platform fee.
4. DND / NCPR: whether service reminders to members who gave permission must be scrubbed, and whether Exotel scrubs them.
5. Which number series and registration (DLT / telemarketer) apply to automated service calls from a gym.
6. Concurrency limits per account, and the Voicebot applet's pricing if AI audio is ever moved off ElevenLabs' integration.

**ElevenLabs**
1. The per-minute price of Agents on our plan, and how LLM usage is billed on top (pass-through or included).
2. Whether the post-call webhook carries `metadata.charging.llm_usage` and `metadata.cost` on our plan.
3. That `turn.silence_end_call_timeout`, `prompt.llm` and `built_in_tools.language_detection` work with the Exotel integration.
4. Which `llm` ids are available to us, and their per-minute effect.
5. Data residency for Indian callers.

**Plivo** (only if pursuing a switch)
1. A contracted India rate and pulse, in writing.
2. KYC for our Indian entity; media anchoring in India.
3. An India-located ElevenLabs deployment for SIP calls (with ElevenLabs).
4. Caller ID and number rules for automated service calls in India.
