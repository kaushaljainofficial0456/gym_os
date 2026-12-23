# Jarvis — progress

Status: **Jarvis 1 and 2.0 are live (PR #34, merged 2026-12-23; the operator ran `db:init` on production first). The redesign and the hearing fixes below are the next pull request.**

## It didn't hear "Jarvis", the look, and phones (2026-12-23, evening)

The owner: the interface "looks really bad and AI generated"; Jarvis mode hears nothing on the
laptop or the phone, live or local; layouts break on the phone.

**Why it was deaf (measured, not guessed)**
- **Edge, the owner's browser.** Given the microphone track at 48 kHz, Edge's speech service sends back
  results with no words in them, for ever. Jarvis took any result as proof the track worked, so it never
  tried another way. It now gets the sound at 16 kHz, and a result without words proves nothing.
- **Brave** has the recogniser but blocks the service behind it: every session ends at once.
- **The Claude app's preview pane** has no microphone at all.
- **Phones:** sessions that stop without saying so (iPhone), one sentence a session and repeated results
  (Android), Jarvis hearing itself, the first reply blocked, the screen locking.

**Done**
- Hearing rebuilt around what each browser really does: `wake.js`, `useVoice.js`, new `hearing.js` (one
  plain sentence on what to open instead) and `clipEar.js` (the server hears, where `JARVIS_STT_*` is set
  and the browser can't). See JARVIS_ARCHITECTURE.md 3.4.
- The look rebuilt: one column in the app's own colours, and one mark, a barbell that becomes the voice.
  See JARVIS_ARCHITECTURE.md 3.2.
- Phone layouts at 320 to 430 px on 36 owner and manager pages: names cut to "Ama…" on Attendance, the gym's
  name cut in the top bar, money broken in two on the manager's tiles, a button sticking out on Billing,
  tabs cut mid-word (they fade now), the trainers' ring.

**Checked**
- The real app with recorded voices: Edge 8 of 8 requests with Microsoft's service, Chrome 8 of 8 with
  Google's; answered 1.1 to 2.1 s after the words ended; a sentence not for Jarvis was left alone.
- On the final build, with `main` merged in: 166 of 166 browser tests (Edge), 376 of 376 unit tests, 202 of
  202 Jarvis server tests. The accessibility check now covers the Jarvis page; it found two faults there, both
  fixed, and 12 other Jarvis states (answers, a card, every sheet, Jarvis mode) were checked the same way in
  both themes.

**Not done, and why**
- **No real phone and no real microphone.** The phone fixes follow documented behaviour and are tested with
  scripted recognisers. A first try on the owner's own phone is still needed.
- The second ear has been run against a stand-in for Groq, not with a real key.

## Ready to sell: answers anything, learns, knows the new app (2026-12-23)

The owner asked to finish everything: answer anything, by hosted models when Jarvis can't; know
every change in Barbell; faster pages; a list of keys; and, later, to stop paying twice for the
same answer.

**Done**
- **Hosted models behind Jarvis (`brain.js`, `consult.js`, `mask.js`).** Claude, Groq, Gemini, OpenAI,
  OpenRouter, in order, each a spare for the one before. Off until `JARVIS_LLM_PROVIDER=cloud`,
  `ALLOW_PAID_AI=true` and a key are set. Clear requests never leave the server. Names, phones and
  emails are replaced first. A change a model plans always waits for Confirm.
- **Answers are paid for once (`answers.js`, table `jarvis_answers`).** A general answer is kept and
  given to the next owner who asks, in any gym, in the same or other words. See
  JARVIS_ARCHITECTURE.md 2.4a. `node scripts/jarvis-learned.js` shows what is kept and the calls saved.
- **"Tell me about creatine"** is a question when nobody at the gym is called that. It used to answer
  "I couldn't find a member called creatine".
- **The redesigned owner pages by voice:** AI reminders (on, off, which are on, balance, calling hours,
  who can be reached), call-back requests, marking an alert done, the new page names. 93 actions.
- **The morning briefing's sign-in** is its own read-only credential with its own key, never a session.
- **Speed.** First download 95.5 → 94.6 kB. On a mid-range phone on 4G: first visit to the owner's Home
  3.0 → 2.2 s; reopening Members 433 → 130 ms, Payments 310 → 111 ms.
- **`main` merged in**, with the simple owner redesign and the landing page.

**Checked:** see JARVIS_TEST_REPORT.md, "2026-12-23".

**Not done, and why**
- No real key has been used: every provider was a stand-in in tests. After the keys are in Vercel, run
  `node scripts/jarvis-keys-check.js`, which asks each one a question.
- Whether a real model says "SAME" at the right times is therefore untested. A wrong one shows an
  answer to a close but different question; "that's wrong" removes it. `JARVIS_KEEP_ANSWERS=off` stops it all.
- Jarvis mode has not been heard with a real microphone in a real gym.
- The strict score was not measured again. The last one is 62 of 100 (below), without a hosted model.
- The spoken voice is generated again each time, also for a kept answer. Keeping the audio would
  save more than keeping the text; it needs file storage set up first.

## A strict score, and a stranger's words (2026-12-15)

The owner asked for a score "according to strict market standards", then for 90+.

### The strict scorecard

The earlier scores (59 → 66 → 68 → 70) were "my judgement". This one holds each area to what a gym
owner paying for an assistant would expect from the best on the market:
- for understanding and talk, a ChatGPT-class voice assistant;
- for the jobs and for being ready to sell, Mindbody / Zenoti / Glofox-class gym software.

Same six areas and weights as before. Each score is given with its evidence.

| Area | Points | Last (70) | Strict, before this round | Strict, after |
|---|---|---|---|---|
| Does the jobs owners need | 20 | 17 | 16 | 16 |
| Understands what owners say | 25 | 12 | 10 | 10 |
| Cuts manual work | 20 | 16 | 15 | 15 |
| Lowers stress | 15 | 14 | 12 | 12 |
| Feels like talking to a person | 10 | 7 | 6 | 6 |
| Ready to sell | 10 | 4 | 3 | 3 |
| **Total** | 100 | 70 | **62** | **62** (65 with a model in production) |

Why each area is where it is:
- **Jobs (16/20).** 82 actions across members, payments, renewals, reports, enquiries, trainers,
  attendance, WhatsApp, settings and the morning briefing. Missing against gym software:
  - expenses and bookkeeping;
  - messaging staff;
  - a freeze that starts later;
  - sending a receipt;
  - class bookings (Gym OS itself has no expenses or class bookings yet).
- **Understanding (10/25).** The weakest area.
  - Own wording: 92.8% on the benchmark, 95.2% on val.
  - Sealed test: 78.8%.
  - Another author's set (external): 40.1% right, 39.1% wrong. Its labels are noisy, so even
    a perfect reader would be near 70–75%. A ChatGPT-class assistant would be near that ceiling.
  - A stranger's requests, never read before scoring (stranger set 2, below): 34.1% right with
    the rules and trained tier; 47.8% with the local model as fallback.
  - Almost every wrong change there waits for Confirm (159 of 164); 5 would run at once,
    with Undo.
  - A conversation is followed well (24 of 25 practice conversations right in every turn).
- **Manual work (15/20).** Most desk work can be done by voice or typing: check-ins, payments,
  renewals, reminders, the briefing. WhatsApp goes by a one-tap link until AI Communication is
  live, and changes take a tap to Confirm.
- **Stress (12/15).** The morning briefing, alerts, Undo, and it never says "sent" unless it was.
  It acts only when spoken to (no scheduled actions apart from the briefing).
- **Talk (6/10).** Follow-ups work. The voice is the browser's until the owner's ElevenLabs key is
  in, and Jarvis mode has never been tried with a real microphone in a real gym.
- **Ready to sell (3/10).** PR #34 isn't merged, prod `db:init` hasn't run, there is no pilot gym,
  the WhatsApp templates aren't approved, there is no production model, and no real owner's
  sentences have been scored.

**What 90 needs, and why it isn't in code alone.** About 27 points stand between this and 90.
- Understanding (up to +10): only real owners' sentences can train and test it. A model in
  production would add some: the local one took the unseen stranger set from 34.1% to 47.8%
  right (about +3 points here), but it needs an always-on box.
- Ready to sell (+5–6): merge, the operator's prod `db:init`, a pilot gym, approved WhatsApp
  templates.
- Talk (+3): the ElevenLabs key, and a real microphone tried in a gym.
- Jobs and manual work (+4–5): expenses, staff messages, sending receipts, live WhatsApp sending.

The most code alone could honestly reach is about 70–72.

### This round: a stranger's words

The local model (qwen3 4B, ₹0) wrote 10 requests for each of the 82 actions, in its own words:
1,073 sentences, never trained on. The ones that fell through or went to the wrong action were
read, and the ways of saying things behind them are now rewritten to the plain request they mean:
- **Access:** "shut down Kavya's account", "stop Meera from logging in", "remove Sona from the
  roster" deactivate. "bring back Ravi's access", "Ravi ko active karo" reactivate.
- **Memberships:**
  - "revive the frozen plan for Aarav" and "Ravi ka membership freeze hai, use unblock karo"
    unfreeze;
  - "cancel Suman's gym pass, keep the payment log" cancels;
  - "sell Sanya's next one" renews.
- **New members:** "New guy in, name is Kavi, got the monthly package, cash paid" and "Arjun ne
  join kiya, 6-month plan, UPI se paid" add the member with the plan and payment.
- **Enquiries:**
  - "add a lead Aman, wants a personal trainer" was refused as "adding staff"; it's an enquiry
    now;
  - "Pooja ne Delhi se call ki thi … group class mein join karna chahti hai" is an enquiry.
- **Look-ups:**
  - "the number of active users", "fresh faces" (new members), "the chase list" (pending
    payments);
  - "join and leave stats" (retention), "drop-off from lead to member" (lead funnel);
  - "this month vs last month", "what's still hanging" (collections), "everything you can do";
  - a name part in quotes (search).
- **Hinglish member questions:** "Kavya ka email aur phone de do", "Kamal ka emergency contact",
  "Ravi ke dues paid hai ya nahi".
- **The gym's settings:** "open from 6 AM to 11 PM", "5:30 se 10 PM tak open kar do", "Website
  should be …", "Instagram — add @…", "make memberships start after full payment".

**Safety.**
- A change read from such wording always waits for Confirm, even one that would normally run
  at once.
- A polite, question-shaped request ("What about a new enquiry? Pooja called…") stays the request
  it is, on a card.
- "who hasn't paid, remind them" still reminds them.
- "remove apple from list" and "where is denmark" stay outside the gym.

**Found and fixed on the way.** A first version of the Hinglish rule also rewrote 8 sentences of
the trained tier's own practice set ("gym ka status"). That pulled 60 everyday questions ("where
is denmark", "is chocolate healthy") into member look-ups on the public set. The trained tier's
practice set is now checked to be unchanged by the rule, and the public set reads every turn as
before.

Checks:
- stranger set 1 (read to find the fixes, so it overstates): 40.8% → 45.8% right, 27.0% → 24.9% wrong;
- **stranger set 2 (534, unseen: written afterwards in another voice, never read before
  scoring): 33.5% → 34.1% right, 30.7% → 30.3% wrong.** The rewrites fix the wordings they
  were written for, not new ones, so the strict score doesn't move. With the local model as
  fallback, the same set is 47.8% right (missed 35.6% → 18.5%, wrong 30.3% → 33.7%, every
  change on a card): the one lever that carries over;
- benchmark 92.3% → 92.8% (Hinglish 879 → 910); no request newly failing, both halves;
- sealed test 76.7% → 78.8% (wrong changes 37 → 35, all Confirm); external 39.5% → 40.1%,
  5 changes at once (unchanged) — totals only, failures never read;
- the public sets: the not-for-me set reads every turn as before (548 "change"); yes/no unchanged;
- core 96/96; practice set 4 unchanged at 93.8%; the 43 practice conversations as before;
- Jarvis tests 137/137 (1 new); backend full suite: 2,308 tests, 2,290 pass, 14 skipped, 4 fail: three demo-timer tests (connection resets) and the food latency gate, under the suite's own load. Those two files pass 40/40 run alone;
- Jarvis e2e: 16/16 (Edge, desktop, on the final code).

Details: JARVIS_TEST_REPORT.md (Latest).

### Remaining (exact)
- The owner's running Jarvis API (port 4000) must be restarted to pick these up.
- Everything under "What 90 needs" above is outside code: merge, prod `db:init`, a pilot gym and
  its owner's real sentences, approved WhatsApp templates, the ElevenLabs key, a real microphone,
  a production model host.
- Still not actions: expenses, messaging staff, a freeze that starts later, sending a receipt.

## Following the conversation: "the second one", "I meant", a question kept (2026-12-15)

43 new practice conversations against a test gym: 25 first, then 8 written after the first fixes,
then 10 more in other parts of the app.
Before the fixes, 15 of the first 25 went wrong in at least one turn. What Jarvis does now:

- **A place on the list just read out.** "renew the first one", "send a reminder to the
  second one", "pehle wale ko yaad dila do" asked "Which member?". Now the name goes in its
  place, and the member's id from that list is kept, so two people with one name can't be
  mixed up. A reminder off "who owes" is a payment reminder. "the fifth one" on a list of
  two says so, and names both.
- **"remind her" right after "does Sneha owe anything?"** was a blank message. It is a
  payment reminder now. After "when does her plan end?", it is a renewal reminder.
- **"ok record it, cash"** after "how much does Amit owe" was explained instead of done.
  It records what he owes, on a card.
- **"no, I meant Amit"** after "check in Kabir" wasn't understood. Now the last request is
  planned again for the one meant:
  - a change goes on a card, and the card says "The earlier one for Kabir Mehta still
    stands -- say "undo that" if it was wrong" (Jarvis never undoes on its own);
  - a question is just asked again ("how much does Amit owe" → "no, I meant Sneha").
  
  "no, I meant quarterly" is not read as a member called Quarterly.
- **A question kept across a read.** Asked "How did Rahul pay?", the owner asked "what plans
  do we have?". The renewal was dropped, so "quarterly" then meant nothing. Now the plans
  are listed and the renewal question comes back ("Back to renew a membership: …").
  "quarterly" then changes the plan and the price. A new change still sets it aside, and
  says so.
- **"is it done?"** (also "did it go through", "ho gaya?") wasn't understood. It names the
  last change, or says "Not yet" while a card waits.
- **"make it 1500"** after "what's the price of the monthly plan" changes that plan's price,
  on a card. With no plan asked about, it isn't a price.
- **"he'll come for a trial tomorrow"** right after adding Sanjay as an enquiry got a
  description of enquiries. It moves Sanjay to Trial, with the follow-up set for tomorrow.
- **Said plainly:**
  - "check in Amit, Neha and Priya": one check-in each (it checked in Amit only);
  - "how many days are left for Rahul" was "1 inactive member"; it is his end date now;
  - "show me his payments" was the whole gym's payments;
  - "how much does she owe" listed everyone who owes (with a card waiting, too);
  - "usko yaad dila do" wasn't understood.
- **"undo that" with nothing to undo** answered "nothing I learned just now to forget". It
  says there's nothing to undo now. "No money collected last week yet" lost its "yet".
- **Honest about what it can't do:**
  - "freeze Priya from Monday" froze her at once, silently. A freeze can only start
    today, so Jarvis says that and changes nothing. "for two weeks" is on the card: the
    freeze lasts until "unfreeze Priya";
  - "tell the trainers we have a meeting at 5" showed the trainer list. Now it says
    Jarvis messages members, not staff, yet.

Checks:
- Jarvis tests 136/136 (2 new);
- backend full suite: 2,288 pass. 5 timed out under load (demo timers, the food latency
  gate) while the benchmarks ran alongside; those two files pass 40/40 alone;
- benchmark unchanged at 92.3% (no request newly failing or fixed);
- sealed test 76.7% and external 39.5% (both unchanged);
- the public sets read every turn the same as before;
- practice set 4 unchanged at 93.8%; core set 96/96;
- Jarvis e2e: 16/16 (Edge, desktop, on the final code).

Details: JARVIS_TEST_REPORT.md (2026-12-15: following the conversation).

### Remaining (exact)
- The owner's running Jarvis API (port 4000) must be restarted to pick these up.
- Messaging trainers or staff is not an action (Jarvis now says so).
- A freeze can't be set to start later, or to end by itself; the app has no scheduled freeze.
- "send him the receipt" still can't be done: receipts are PDFs on the member's page.
- Not tried with a real microphone in a real browser.

## Talking it through: change a card, ask while it waits, undo by voice (2026-12-13)

The owner's newest turns (11:15–11:17 that day) and 45 fresh practice
conversations, several turns each, against a test gym. What went wrong, and
what Jarvis does now:

- **Calling it off at a card.** "no don't wait" and "I said don't do it" were
  read as neither yes nor no ("do it" sounded like a yes). They cancel now.
  "wait wait" and "no wait" hold the card. "… okay wait wait don't wait" at the end
  of a request drops it.
- **Changing a waiting card.** "actually make it 6 months", "no, not Rahul -- Priya",
  "no, Neha" (the trainer), "call it Push A", "he paid by UPI", "cash not UPI",
  "make it black and gold", "nahi 3 mahine" set the old card aside and started over. Now:
  - only the thing named changes;
  - the old card is cancelled, so its Confirm no longer works;
  - a fresh card shows the new version, and nothing runs without a yes.
  
  The words the owner first said are kept with each card (`said` in the run's plan), so
  a new plan sets its own price. A question, a new request, "okay" or a bare name is
  never read as a change. Code: `amend.js`.
- **A question while a card waits.** It cancelled the card. Now the question is answered
  and the card keeps waiting ("… is still waiting -- say yes or no"). A new change still
  sets the old card aside.
- **"undo that"** said "nothing I learned to forget". Now it undoes the last change made
  in this chat, if that change can be undone (check-in, trainer, template, colours …).
  - A change at L3 risk is asked about first.
  - A change with no undo says how to reverse it ("say "unfreeze Priya"").
  - A sent message is never said to be taken back.
- **"and Neha too", "same for Neha"** repeat the last change for another member, with a
  fresh lookup and every check.
- **"what did you just do"** (and "abhi kya kiya") lists the last changes.
- **"this month?"** after a revenue question asks it again for this month.
- **An answer to a different question.** Asked how it was paid, the owner said
  "3 months": it was asked again. Now the plan is kept and the payment question comes
  back with the right price. "by UPI" to "which plan?" was taken as a plan name; it is
  kept as the payment now.
- **Messages said plainly:**
  - "tell Rahul that …", "let Priya know …", "tell everyone the gym is closed tomorrow"
    and "message him to come at 6" were not understood or lost their words;
  - "inform everyone gym will open at 7" planned a change of gym hours!;
  - "message all of them that we have 10 percent off" was refused as a discount.
  
  All of these are messages now, in the owner's words. "tell Rahul his plan ends Friday"
  is a renewal reminder Jarvis writes with the date.
- **Smaller fixes:**
  - "message Rahul about his membership expiry" is a renewal reminder ("expiry" was missed);
  - "usko / isko … renew kar do" means him;
  - "deactivate Kabir he moved to another city" keeps the reason;
  - "yes" is no longer taken as a reason;
  - "light weights only" in a note isn't "the lights at home".

Checks:
- Jarvis tests 134/134 (4 new);
- backend 2,291 pass, 0 fail;
- benchmark unchanged at 92.3% (0 newly failing);
- sealed test 76.7% (unchanged), external 39.4% → 39.5%;
- SGD "no" at a card 37.4% → 37.6%;
- practice set 4 unchanged at 93.8%.

Details: JARVIS_TEST_REPORT.md (Latest).

### Remaining (exact)
- The owner's running Jarvis API (port 4000) must be restarted to pick these up.
- Messaging trainers or staff ("tell the trainers we have a meeting") isn't an action. It
  still reads as a trainer list.
- Not tried with a real microphone in a real browser.

## The owner's own session, workout templates, practice set 4 (2026-12-13)

The owner used Jarvis mode by voice and pasted the session. These turns went wrong, and each is now fixed:

- The words of a message were dropped:
  - "Rahul ko ek message bhejo ki …" searched for a member called "send ham uski";
  - "send a message to Rahul that …" sent a stock renewal reminder;
  - now the words go as said and are read back before sending.
- A message with no words: "send Rahul message" sent a generic reminder. Now Jarvis asks what it should say.
- "write yourself" became the message. Now Jarvis writes one only on a subject it can write honestly, and the card says so.
- Call-offs were ignored: "… don't don't do it cancel it" and "no no don't don't send". Now nothing changes.
- "do one thing" got "not understood". Now Jarvis says it's listening.
- Workout templates were not understood. There is a new action, `workouts.create_template` (82 actions). It matches spoken exercise lists to the library and never guesses between several.
- "black and yellow in branding in settings" lost yellow.
- The theme turns of 12 Dec came from code older than 12dabba and already work.

How the turns were checked: replayed on a copy of `backend/data/jarvis-try.db`, on a throwaway server (port 4321, stopped afterwards).

**Practice set 4** (225 fresh phone-style sentences, scratchpad only) went from 80.9% to 93.8%. What changed:
- arrivals are check-ins;
- a payment said before the name gets "who paid?";
- leads said as news ("came for a trial", "isn't interested anymore");
- trainers' members;
- two requests in one breath ("… and let him know", "… note that she …");
- Hinglish ("koi message aaya kya" was guessed as a reminder).

Scores and tests: `JARVIS_TEST_REPORT.md` (Latest) and `JARVIS_BENCHMARK_REPORT.md` (The next round):
- sealed test: 75.7% → 76.7% right;
- external set: flat (39.2% → 39.4%);
- benchmark: 92.0% → 92.3%;
- backend: 2,287 pass, 0 fail;
- e2e: 16/16.

### Remaining (exact)
- The owner's running Jarvis API (port 4000) must be restarted to pick up these fixes.
- Not tried with a real microphone in a real browser.
- No new tables this round; the operator's `db:init` for the earlier Jarvis tables is still needed in production.

## The "elite assistant" brief: datasets, a trained model, the sealed tests (2026-12-13)

The owner asked for the whole master prompt (Parts 1–17). What was done:

- **Public datasets, testing only** (owner approved the three downloads): MASSIVE 1.1, CLINC150 and SGD. They are kept outside the repository and never used as training text. They found three classes of failure, now fixed:
  - real yes/no replies at a Confirm card;
  - thanks and goodbye;
  - the owner's own life ("add a note that my day is going well").
- **Conversation, measured and fixed:**
  - "don't renew X" changes nothing;
  - "should I freeze X?" shows X instead of freezing;
  - "yes" with nothing waiting says so;
  - two members with one name are told apart by the phone's last digits, "the second one" or a word;
  - "the trainer with the most room";
  - enquiries said as a situation, a lead going cold or lost, who to call back;
  - typos in the word that picks a list ("show pendng payments");
  - "enable shuffle" and "mark next monday" are no longer a comeback or a visit.
- **The Gym OS dataset** (`scripts/jarvis-dataset.js`):
  - 14,416 examples labelled from the action registry (`JARVIS_DATASET_SCHEMA.md`);
  - split by pattern into train / val / sealed test, plus a sealed external set written by another author (a model);
  - deterministic, with a test that checks it.
- **A trained intent model** (`scripts/jarvis-train-intent.js`): softmax regression, 8.9 s on a laptop CPU, no download. It was compared on the sealed splits and **not shipped**: it is less often wrong alone, but adds nothing inside the planner (`JARVIS_MODEL_EVALUATION.md`). No LoRA or fine-tune was run; the path and what it would download are in `JARVIS_TRAINING_GUIDE.md` §4.
- **The Jarvis page:**
  - **Edit** next to anything Jarvis heard puts the words back in the box to fix;
  - **↑** in an empty box brings back the last request;
  - a line under the box lists the keys.
- **Docs:** `JARVIS_ARCHITECTURE.md` §7 (assessment), `JARVIS_TRAINING_DATASET_RESEARCH.md`, `JARVIS_DATASET_SCHEMA.md`, `JARVIS_TRAINING_GUIDE.md`, `JARVIS_MODEL_EVALUATION.md`, `JARVIS_BENCHMARK_REPORT.md`, `JARVIS_DEPLOYMENT_GUIDE.md`, `JARVIS_OWNER_USER_GUIDE.md`.

**Measured** (`JARVIS_BENCHMARK_REPORT.md`):

| Measure | Before | After |
|---|---|---|
| Sealed test split | 67.4% right / 20.7% wrong | 75.7% right / 14.1% wrong |
| External set, another author | 38.9% right / 39.9% wrong | 39.2% right / 39.8% wrong (flat) |
| Benchmark | 89.5% right | 92.0% right |

**Exact remaining work** (not done; the next pass starts here):
1. **Real owners' sentences.** Collect a week of them (Jarvis already stores what each owner teaches it, per gym) and score them. Every number so far is own-written or model-written.
2. **The new writing style.** External set 39.2% right; leads (F) 40.5% and trainers (D) 54.4% on the sealed test; multi-step requests 37.5%. Fix from val and new practice sets only, **never** from test or external_test failures.
3. **Clarification recall on the external set** is 16.2%: Jarvis seldom asks when a hurried request leaves out the name.
4. **Kannada**: not supported. It needs someone who reads it to write and check sentences.
5. **`messages.whatsapp` has no dataset examples**, and 15 more actions have under 100 (`JARVIS_DATASET_SCHEMA.md`).
6. **Production:** the operator's `db:init`, the owner trying the preview on a phone and a laptop with a real voice, Postgres, ElevenLabs with a real key, WhatsApp live (`JARVIS_DEPLOYMENT_GUIDE.md`).
7. **Optional LoRA** on the local model only after item 1, with the owner's approval of each download.

## Everywhere in the app, in an owner's words (2026-12-13)

The owner, after "I want to change the theme of my gym" got "Not understood" twice: "there might be many problems which I didn't test yet and won't test in future too, so make it perfect". So instead of fixing only what was reported, two checks were written to find whole classes of failure.

**1. Everyday requests from every part of the app (80 of them).** Tournaments, live crowd, QR codes, workouts, diet plans, gym timings, gym name, address and phone, online payments, the Barbell bill, door access, the CRM pipeline, referrals, loyalty points, expenses, salaries, managers, the logo, dark mode, the language, broadcasts, offers, the community, reports, receipts, classes, PT sessions, body measurements, lockers, staff leave, personal reminders and more.
- **Before:** about 30 of the 80 did the wrong thing, and about 25 were "Not understood". The worst:
  - "show my barbell subscription" read as cancelling a member called "Barbell" (it would have waited for Confirm);
  - "give Rahul 100 loyalty points" read as extending Rahul's membership;
  - "approve leave for Sonal" read as approving an attendance correction;
  - "show me the branding" and "show referrals" looked up members called "Branding" and "Referrals".
- **Now:** each one does the real thing, says in a sentence what that part of the app does with a button to open it, or says plainly what Barbell doesn't do yet and what Jarvis can do instead. None is "Not understood" except the weather and "who forgot to check out".

**2. The way owners wrap a request when they speak.** Every benchmark request Jarvis already read right (235) was said again inside the openers and endings from the owner's screenshots, 18 of them:
- openers: "do one thing …", "no I am saying …", "I want you to …", "can you please …", "one more thing …";
- endings: "… okay", "… and tell me when it's done", "… right now".

Before, 8% of them were lost, and "do one thing" lost a third. Now none are lost. "And …", "also …" and "now …" are left as they are, because "and for 30 days" follows up the last question.

**New things Jarvis can do (each through the owner's own routes, confirmed, checked after saving, and undoable):**
- **Gym colours** (`settings.branding`): "change the theme to royal blue and white", "make the app black and yellow", "gym ka theme lal aur kala kar do", "reset the colours". With no colours named, it asks for two. The preview shows now and after.
- **Live crowd** (`attendance.crowd`): "how many people are in the gym right now", "is the gym busy", "abhi gym mein kitne log hain". The same count as the Live crowd page; "closed" outside opening hours.
- **Opening hours**:
  - `gym.hours` reads them: "what are the gym timings", "gym kab khulta hai".
  - `settings.hours` changes them: "6 am to 10 pm", "6 to 10", "subah 6 se raat 10 baje tak", "open at 5:30 and close at 11". A request said in parts is one change.
- **Gym details** (`settings.gym_details`): name, tagline, phone, email, address, city, website, Instagram and capacity.

**Fixed on the way:**
- **"Send a message to everyone that the gym is closed tomorrow" dropped its words.** The message would have gone out without them. What follows "that" is now the message, when it reads as a sentence of its own ("members that owe money" is still who it goes to). "Broadcast" and "announce" work the same way.
- **"Go to settings, in that go to branding and change …":** Jarvis now does the change itself, instead of opening the pages first.
- **"Nikhil just gave 3000 via paytm", "Amit sent 2000 on gpay"** are recorded as payments by the rules, and "Rahul just now paid" names Rahul, not "Rahul just now".
- **A part of the app is never a person's name** in any reading. A trained guess about a sentence containing a feature word that has no action of its own (invoice, pipeline, broadcast, workout, logo…) gives way to the guide or a plain "not yet".
- **The trained tier no longer overrules a rule's read with an action it has never learned.** It had turned "how many people are in the gym" into the member count.
- **The typo corrector** knows the new words (timings, capacity, colours, rename, referrals…) and "change", "update", "retire". A request it fixes beats the guide's general answer ("what are our gym timngs").

**Measured** (JARVIS_TEST_REPORT.md):
- **The benchmark:** 6,197 requests at the last commit, 6,963 now.
  - Right: 89.5% → 91.0%.
  - Wrong action: 5.2% → 4.5%.
  - Missed: 270 → 252.
  - Hinglish: 72.5% → 74.2%.
  - Against the last commit, item by item: 25 requests fixed. One new pattern variant fails: "reset the gyms? colros", a double typo.
- **Core eval:** 96/96. **Full backend:** 2,272 pass, 0 fail. **vitest:** 313/313. **e2e Jarvis:** 15/15. **Build:** ok.
- **Backend Jarvis tests:** 115/115, with three new tests:
  - every part of the app;
  - the openers and endings;
  - colours, hours and the gym phone by chat, each confirmed, stored, checked and undone, with gym B untouched.

**Honest limits:**
- These 80 requests and the 18 wrappers were written by the same hand as the fixes. They are a practice set, not a sealed test.
- The real test is still the owner's own sentences.

## The owner's own conversation, fixed turn by turn (2026-12-13)

The owner tried Jarvis mode in Chrome and sent screenshots: "see how bad its talking it doesnt listens he doesnt do any work". Each turn was replayed against the server and fixed. The conversation is now a test, word for word (`jarvis2.test.js`, "the owner's Jarvis-mode conversation of 2026-12-13").

| The owner said | Jarvis said before | Now |
|---|---|---|
| "add a new member with name Ritika Singh age 16" | "What's the new member's full name?" | "What's Ritika's phone number?" ("with name", "by the name of", "whose name is", "name: …"; "age 16" isn't part of the name) |
| "I told you" | took "I" as the name: "What's I's phone number?" | "Sorry, I missed it. What's Ritika's phone number?" (no name contains "I", "told", "you", "listen", "membership"…) |
| "99" (the start of the number, then a pause) | "I need the number in digits" | "99… and the rest?", and the pieces are joined. Jarvis mode also waits longer after a request that ends in a digit. |
| "lesson (listen) completely then answer okay" | the same retry again | "Sorry. Go ahead, I'm listening." |
| "membership" (twice) | the same retry | the retry, plus "Or say "leave it" to stop." |
| "leave this work" | "That didn't sound like an email address" | "Okay, I've dropped that." (also "forget it", "never mind", "chhodo", "rehne do"; "cancel Rahul's membership" and "stop the morning briefing" are still requests) |
| "I am saying leave this work we are going to do something else send a message to Aman Verma…" | "Which members?" | drops the task, and the new request goes straight to "Send a reminder to Aman Verma. Confirm to go ahead." |
| "now" (overheard) | a "Not understood" card | nothing: talk that wasn't for Jarvis and that it let pass leaves no card, now or after a reload |

**Jarvis mode listens to the end.**
- The pause that ends a request after Chrome's final result is 700 ms, up from 450 ms. It is 1.4 s when the sentence plainly isn't finished, now including a sentence that ends in a number.
- What the owner says in the 4 seconds after a request, while Jarvis works on it ("…her number is 98375 37472"), is kept as the rest of that request. It is sent after the answer: as the answer when Jarvis asked a question, otherwise as "maybe for Jarvis".

**Datasets (asked for: "download datasets to make it better by training him on it").** Nothing downloaded yet: each download waits for the owner's yes. Here's what would help, and how:
- **CLINC150** (`data_full.json`, 2.5 MB, github.com/clinc/oos-eval). 1,200 everyday requests that are not for an assistant's skills, plus 22,500 that are for other skills (weather, travel, banking). It would test that Jarvis does nothing with talk that isn't for the gym, and train the trained tier's "not for me". Licence: CC BY 4.0 per UCI, CC BY 3.0 per Hugging Face; the repo says "Other". To check before shipping anything built from it.
- **MASSIVE 1.1** (`amazon-massive-dataset-1.1.tar.gz`, 40.3 MB, Amazon, CC BY 4.0). One million assistant requests in 52 languages, including Hindi. It would provide ways of saying cancel, yes/no, dates and times, in English and Hindi, as tests for the rules Jarvis has for them.
- **Schema-Guided Dialogue** (github.com/google-research-datasets/dstc8-schema-guided-dialogue, about 51 MB, CC BY-SA 4.0). About 22,800 conversations where a person answers an assistant's questions, changes their mind and gives several details at once: exactly the flow that broke in the screenshots. Anything derived from it carries the share-alike licence.
- **What these can't do:** none of them knows gym actions. The trained tier and the model learn gym tasks only from gym sentences, and the real owner's words remain the best test. Fine-tuning the local model on them is possible on the 6 GB GPU with a small adapter, but only after the above shows where it fails.

## Jarvis mode hears every request, measured with real speech (2026-12-13)

The owner, after the last round: "it listens for jarvis once in 10 times i say then when i say to do some work it goes silent dont listen make it very perfect also its hearing power very sensitive and perfect".

**How it was measured.** There's a new hearing check, `frontend/scripts/jarvis-hearing/` (JARVIS_SETUP.md §5a). Twelve spoken requests are recorded with Windows' voices, eleven for Jarvis and one that isn't. Each is said like an owner would say it: "Jarvis, …", "Hey Jarvis, …", "…, Jarvis", "Jarvis." then a pause then the request, and accented "Jaarvis"/"Jarwis". They're played as three scenes:
- clean;
- 20 dB quieter;
- over gym music.

The real app runs them in Google Chrome, with Chrome's real speech service. The microphone is the recording, never a real one. Each request is scored by what the server's planner does with what reached Jarvis.

**What was wrong, found by measuring:**
1. **One long listening session goes deaf.** Chrome's speech service heard the first request in a session well. After a pause, even 2 seconds, it clipped the start of the next one or lost it entirely: 2 of 7 heard in one session, 7 of 7 with a fresh session each. This was the "listens once in 10 times" and the "goes silent".
2. **The browser's noise filter cut words.** Noise suppression on the microphone dropped whole requests and cut "Jarvis" off the front of others. Echo cancellation and gain did no harm.
3. **A spoken "Yes?" after a bare "Jarvis".** It landed on top of the owner's request (the speech service reports the name a second or two late), and the request was lost.
4. **Words Chrome mishears:** "chickens" for check-ins, "who was money" / "close money" for "who owes money", "plan express" for plan expiry, "at a new member name" for "add a new member named".

**What changed:**
- **A fresh listening session** once the room goes quiet after anything is heard, after each request Jarvis takes, and after Jarvis speaks. A session hearing someone mid-sentence is never cut.
- **The microphone:** echo cancellation and automatic gain, with no noise suppression. Chrome's word hints ("phrases") were removed: its online recogniser refuses them.
- **A bare "Jarvis":** the chime, then a quiet wait of 8 seconds for the request. No spoken "Yes?".
- **The server reads Chrome's mishearings as meant** and says back what it took them as. Names keep their capitals ("Priya Sharma", "Amit"), on this path and the typo path.
- **Considered and dropped: "weak" wake words** like "service …" or "job is …" (what Chrome sometimes writes for "Jarvis"). They would have sent everyday talk to the server. Talk without "Jarvis" still never leaves the browser (security audit §16).

**Result (each request scored by what the server would do):**

| Scene | Before (last commit) | Now |
|---|---|---|
| Clean | 2/12: the first request, then nothing | 12/12 |
| 20 dB quieter | not run | 12/12 |
| Over gym music | not run | 11/12 |

Before, it also gave up the echo-cancelled microphone along the way. The deaf session "heard speech and returned no words", which it took to mean the track was broken. The check refuses that fallback, because it can never use a real microphone.

Jarvis acted on each request 1.7 to 2.5 seconds after the words ended. The one miss: over the music, Chrome heard "Jarvis reminders plan express" for "Jarvis, remind Rahul about his plan expiry". It lost the name before Jarvis got it.

**Not verified: a real person's voice and a real room.** The voices are Windows' synthetic ones, and the room is a mix made on the computer. The owner trying it in Chrome is the real test.

**Score: 68 → 70 of 100** (my judgement, same rubric). +1 "understands what owners say" (Chrome's mishearings are read as meant). +1 "feels like talking to a person" (it hears each request, not just the first one).

### Remaining (exact)
1. **Try Jarvis mode in Chrome or Edge** at http://localhost:5173 (not the Claude app's browser, which has no microphone). Say several requests in a row, with pauses. If one is missed, the line under Jarvis shows what was heard: "Heard “…” — start with “Jarvis”" means the name was misheard. Tell me what it shows.
2. Everything below still stands: the briefing's operator steps, the merge, the operator's prod `db:init`, Meta templates, a production model.

## The morning briefing; Jarvis mode that keeps listening (2026-12-13)

The owner asked for the morning WhatsApp briefing ("Yes, build it"), then, mid-way: "its not listening anytime i sayt jarvis do this do that when i turn jarvis mode on fix that properly".

**The morning briefing (built).** Every morning at the time the owner picks, Jarvis sends what needs them: memberships ending this week, who owes and how much, enquiries to call back, members not seen in a week, yesterday's money and check-ins.
- **Where.** The owner's own WhatsApp, from the gym's line, through AI Communication (a job like any other: charged, refunded on failure, once a day). The same briefing is a card at the top of the Jarvis page, each line opening its list.
- **Setting it.** Said or typed: "send me a morning briefing on WhatsApp at 8", "roz subah 8 baje briefing bhejo", "stop the morning briefing", "send me today's briefing", "ask WhatsApp to approve my briefing", "when do I get my briefing". Or a settings sheet: on/off, time (4 am to 12:30 pm, because the message says "Good morning"), WhatsApp or here, English or Hindi.
- **Honest.** It reads the gym through Jarvis's own registered reads, as the owner, read-only (a 2-minute token kept in memory; any write is refused). It never sends a number it couldn't read. When it can't reach WhatsApp it says exactly why (no mobile number on the profile, the checklist, the message not yet approved by WhatsApp, no sender, the owner's number is the gym's line). Test mode says approval and sending were simulated.
- **Stored** as one of the owner's Jarvis notes (`jarvis_memory`, source `briefing`): no schema change. It shows in "What Jarvis has learned"; forgetting it turns the briefing off.
- **Sent by** the AI Communication cron tick (every 5 minutes), from the chosen time until 3 hours after it, only while Jarvis is on.

**Jarvis mode, listening (fixed where it could be found; not yet tried with a real microphone by me).**
- **The Claude app's built-in browser has no microphone.** Jarvis mode can never hear there. Turning it on there used to announce "online" and then stop with a message only visible at the top of the Jarvis page. Now it says at once, under the switch and on the Jarvis page: "This window can't use the microphone. Open the app in Chrome or Edge to talk to Jarvis." A site with the microphone blocked gets the same, with how to allow it.
- **It never stays on and deaf.** Before, a browser that refused to start the recogniser left Jarvis mode "listening" with nothing listening. Now it retries, without the extras (the cleaner microphone, the word hints). A check every 3 seconds restarts a recogniser that is gone. It drops the cleaner microphone if the browser never starts audio on it, or if twice it heard speech and returned no words.
- **A voice that never ends no longer blocks it.** Chrome's voices sometimes never say they finished, which left Jarvis "speaking" for good. Every wait on Jarvis's voice now has a limit: the browser voice by the text's length, the server voice 12 seconds to start and 90 at most. A "speaking" state with no voice playing returns to listening after 4 seconds.
- **A request said while Jarvis is working is next, not dropped.** Before, "Jarvis, …" said while an answer was on its way was ignored. Now it shows "Next: …", and Jarvis takes it as soon as the answer is in.
- **You can see it hears.** In Jarvis mode, what it hears without "Jarvis" shows for 5 seconds: "Heard “…” — start with “Jarvis”". It is never sent. If the owner sees their words there, the microphone works and the only problem is the name.

**Score: 66 → 68 of 100** (same rubric; my judgement). Cuts manual work 15 → 16 and lowers stress 13 → 14, because the owner is told first each morning. Nothing for Jarvis mode until it is tried with a real microphone.

### Remaining (exact)
1. **Try Jarvis mode in Chrome or Edge, not the Claude app's built-in browser** (it has no microphone). Open http://localhost:5173, allow the microphone, turn on Jarvis mode, and say "Jarvis, show pending payments". Watch the "Heard “…”" line: if it shows your words and not "Jarvis", the name is being misheard; if it shows nothing, the microphone isn't reaching the page.
2. **For the briefing to reach the owner's WhatsApp** (JARVIS_SETUP.md §1.5): the owner's mobile number on their profile; AI Communication live with the gym's sender and the checklist; WhatsApp's approval of the "Owner morning briefing" message; the cron tick every 5 minutes. Until then it is on the Jarvis page.
3. Everything below still stands: merge, the operator's prod `db:init`, Meta templates, a production model.

## WhatsApp to members, situations, "Done, sir" (2026-12-13)

The owner: "integrate whats app automation like say to jarvis and it will text to respective client in its own language like i say remind rahul about their plan expiry on whats app then jarvis will write a message in its language send it to rahul and say done sir".

- **Built:** "remind rahul about his plan expiry on whatsapp" (and Hinglish, and Hindi script).
  - Jarvis writes it in Rahul's language: his own choice, else the language asked for, else the gym's.
  - With AI Communication live and an approved template, it sends from the gym's WhatsApp line through the same engine as campaigns (consent, opt-out, capacity, delivery reports) and says "Done. Sent Rahul a plan-expiry reminder on WhatsApp, in Hindi".
  - Otherwise it says "Ready, I've written it" and shows **Send on WhatsApp**, which opens the owner's own WhatsApp with the words filled in.
  - It never says "sent" for a simulated or only-written message. It never messages an opted-out member.
- **"Call me sir"** (or boss, ma'am, a name): finished tasks then start "Done, sir."
- **More situations understood**: moving away, cancelled, a walk-in with details, "give him 7 days free", "thaw", Hindi questions that must not become changes.

**Score against the market (owner's stress and manual work), same rubric as before: 59 → 66 of 100.**

| Area | Points | Before | After |
|---|---|---|---|
| Does the jobs owners need | 20 | 15 | 17 |
| Understands what owners say | 25 | 11 | 11 (fresh set flat) |
| Cuts manual work | 20 | 12 | 15 |
| Lowers stress | 15 | 12 | 13 |
| Feels like talking to a person | 10 | 5 | 6 |
| Ready to sell | 10 | 4 | 4 |

The 24 points to 90 are not in code alone:
- understanding real owners' sentences (only their words can train and test it);
- going live: merge, the prod `db:init`, Meta-approved WhatsApp templates, a production model;
- telling the owner first (a morning WhatsApp briefing).

### Remaining (exact)
1. **To send from the gym's own WhatsApp line** (operator/owner steps, JARVIS_SETUP.md §1.4):
   - AI Communication live (Exotel);
   - the gym's WhatsApp sender;
   - Meta-approved templates for plan ending / payment due / missed visits / welcome in each language used;
   - the compliance checklist;
   - members' WhatsApp consent;
   - capacity.

   Until then, every WhatsApp goes by the one-tap link.
2. Everything in the sections below still stands: merge, the operator's prod `db:init`, the owner's ElevenLabs key, a production model.
3. Sealed set 4 is used up. It was scored before and after this round, and with the model:
   - before: 56.1% right, 36.6% wrong;
   - after: 56.0% right, 35.7% wrong (a re-run with the GPU free).

   26 of its sentences were read to explain a run spoiled by GPU contention. The next honest measure of understanding is real owners' sentences.

## Questions never become changes, Hindi word order, a hint for the model (2026-12-12)

The owner: "keep going make it even smarter".

- **A question is never planned as a change**, by the rules, the trained tier or the model. A question the rules had planned as a change is read again with changes ruled out. If nothing reads it as a question, the change only waits for Confirm. Questions about one member ("did rahul renew", "can you check if rahul paid") open the profile with the answer first. Polite requests still run.
- **Hindi word order keeps the member:** "rahul ko remind karo", "priya ko freeze kar do", "rahul ko 5 din extend kar do", "rahul ko rohan ke under assign karo".
- **The model gets the trained tier's closest actions as a hint.** Every change it proposes now waits for Confirm, and it never narrows a list that isn't on screen.
- **Rules from the used spoken set:**
  - members added with phone and email;
  - days added to someone's plan;
  - pausing automatic messages;
  - a freeze for a trip;
  - reports said other ways;
  - incoming calls as enquiries;
  - "remind me";
  - "what is creatine".
- **Learned sentences from all three used sets:** 1,484 of 2,760.
- **A fresh phone-style sealed set:**
  - no model: 43.0% → 44.8% right, 282 → 272 wrong;
  - with the model: 51.4% → 56.1% right, 324 → 337 wrong (JARVIS_TEST_REPORT.md).

### Remaining (exact)
1. The first section below still stands (operator `db:init`, the owner's ElevenLabs key, Ollama in production).
2. **Decided by the owner (2026-12-12): the model's hint stays on.** It gives more right answers and far fewer misses for a few more wrong ones, and every change the model proposes waits for Confirm. `JARVIS_LLM_SHORTLIST=0` still turns it off.
3. The reports (briefing, trainer review, attendance check-up, monthly review) still score low on the generated sets, as before: their sentences mostly ask one part of the report.
4. The next honest measure is real owners' sentences. Set 4 can serve as a before-and-after test once more: its failures are unread and it is not in the learned sentences.

## Learning from the used sets (2026-12-12)

- `learned.js`: 939 sentences from the two used model-written sets, kept where the rules don't plan something else and a second look by the local model agrees. They are nearest examples for the trained tier, used the way cross-validation between the two sets chose. `JARVIS_LEARNED=0` leaves them out. Regenerate with `node scripts/jarvis-curate.js --in a.json,b.json` (needs Ollama).
- The trained tier never overrules a question's read with a change.
- Rule gaps found in the used sets are fixed (JARVIS_TEST_REPORT.md lists them).
- A third sealed set, spoken style (`jarvis-heldout-3.json`, 920), was scored once before and once after:
  - no model: 49.9% → 53.2% right, 27.4% → 26.5% wrong;
  - with the model: 58.3% → 59.9% right, 32.6% → 31.4% wrong.

### Remaining (then)
1. The first section below still stands (operator `db:init`, the owner's ElevenLabs key, Ollama in production).
2. All three model-written sets are used. The next honest test is real owners' sentences: corrections recorded by per-owner learning could become a sealed set, with the owner's consent. Or a fourth generated set, with another model if one is downloaded.
3. Adding the third set to `learned.js` would add about 500 more sentences, but only once something else is ready to test on.

## Overlapping actions merged or separated (2026-12-12)

- *Payment collection* is merged into Pending payments, and *Win-back* into Members who stopped coming. They were the same lists. The kept actions show the debts' age and offer the come-back message. Old ids still resolve (`MERGED`, registry.js). 75 actions.
- The full reports (briefing, attendance check-up, trainer review) are described as reports, apart from the single questions they contain.
- Fixed on the way:
  - "pull up all members that are inactive" read as a member called "all members";
  - "new sign ups", "what did we collect yesterday", "are any trainers missing today", "evaluate our trainers" and "how many enquiries became members" were missed;
  - "Did you mean" lost its look-ups when a change ranked first.
- Scores (JARVIS_TEST_REPORT.md):
  - practice half 94.6% → 95.3%;
  - a fresh model-written sealed set 41.2% → 41.5% (no model) and 48.2% → 48.7% (with the model), which is no real change.

### Remaining (then)
1. The first section below still stands (operator `db:init`, the owner's ElevenLabs key, Ollama in production).
2. Both model-written sets are used. The reports (briefing, trainer review, attendance check-up, monthly review) score about 0 on them because their sentences ask one part of the report. Whether a one-part question should get the whole report is a product decision, not a reading fix.
3. The honest next measure is real owners' sentences: per-owner learning records corrections, and those could become a sealed set with the owner's consent.

## Straight answers, real numbers in talk, writing (2026-12-12)

The owner: "keep going make it even smarter".

- **Straight answers about a member.** "What's Rahul's number", "did Aman pay this month", "when does Priya's membership end", "who is Vikram's trainer", "when did Kavya last come", "how often does Isha come", "when did Rohan join", "how old is Meera". Before, these opened the whole profile. Now the answer comes first, in one line, with a next step when there is one ("ended 3 days ago. Want me to renew it?"). Hinglish works too ("rahul ka number kya hai", "aman ne pay kiya kya"). `memberAnswers.js`, the `focus` slot on members.profile.
- **Answers that lead with what matters.**
  - "How's the gym doing" opens with a verdict (Looking good / Slower than usual / Mixed / Steady), from money and visits against the period before.
  - "What should I focus on today" puts collecting money first, says who owes the most, then the renewals ending soonest.
  - "Today's revenue" with nothing in yet adds the month so far.
  - "Which trainer has the most clients" names that trainer and the next one ("kis trainer ke paas sabse zyada clients hai" too).
- **The talk model sees the gym's totals**, only when it runs on the gym's own machine (about ten lines, no names; JARVIS_SECURITY_AUDIT.md §22). "Write a pep talk for my staff meeting based on how we're doing" uses the real month.
- **It writes on request:** captions, announcements, a pep talk, a beginner's diet plan. Unknown details become [brackets]. A message to members is still a request that confirms.
- **"Message them about the new batch timings"** asks for the words and sends exactly those. "Send a message to everyone" lists every active member instead of looking for a member called "everyone".
- **Fixes found by asking my own way:** a question about the activation setting no longer plans a change to it, "overdue follow-ups" are enquiries and not dues, and "how much money is stuck in dues" is no longer read as a member called "stuck".
- **A second sealed set, written by the local model** (`scripts/jarvis-heldout.js`, 938 requests over the 77 actions there were then), so the test isn't my own wording. Scored once before this pass and once after (JARVIS_TEST_REPORT.md).

### Remaining (exact)
Done in the section above: a fresh sealed set, and the near-duplicate actions merged or separated.

## Knows the app, learns from the owner, an open conversation (2026-12-12)

- **App guide (`appGuide.js`):** about 45 answers written from what each page really does ("how do I add a trainer?", "what is the Today page?", "plans kahan hain?"), each with an offer to open the page. The same text grounds the talk model, with a paragraph on the whole app.
- **Learning (`memory.js`, table `jarvis_memory`):** corrections, "did you mean" picks, confirmed rephrasings and taught phrases ("when I say X, I mean Y"), with names and numbers as slots; notes ("remember that…"). Per owner and gym; listed and erasable in *What Jarvis has learned*; changes reached through it always confirm.
- **One fast local model:** `qwen3:4b-instruct-2507-q4_K_M` (downloaded with the owner's yes) both plans and talks: about a second an answer, in the owner's language, never inventing gym facts.
- **Jarvis mode, an open conversation:** after each reply it keeps listening for ~8 s with no "Jarvis" needed (changes then always confirm; misheard chatter gets no reply); the name works at the end; no deaf gap after it speaks; "stop" alone interrupts.
- **ElevenLabs:** Eric by default, eight stock voices, Flash v2.5, and a safe fallback from a newer model.
- **The benchmark (`bench.js`, ~6,200 requests, sealed test half):** see JARVIS_TEST_REPORT.md. Sealed: 63.0% → 70.1% (rules + trained tier, no model).

### Remaining (exact)
1. **Operator:** `DATABASE_URL=<production url> npm run db:init` before deploying (adds `jarvis_memory` with the other Jarvis tables).
2. **Owner:** add the ElevenLabs key on the backend (JARVIS_SETUP.md §2a) to hear Eric; without it the browser's voice is used. Not heard in this pass: the pane has no audio I can hear.
3. **Owner:** for the local model in production, run Ollama on a machine the backend can reach and set `JARVIS_LLM_PROVIDER=ollama`; without it Jarvis runs on rules + trained tier (scores above) and its own talk text.
4. **Next accuracy step:** the sealed half shows what generalises: about 70% of unseen phrasings with no model. Real owners' words (learned per owner), and a fresh sealed set written by someone else, are the honest way up from here; the test half is now used and should not be tuned on.

## Smarter, and hears better (2026-12-12)

The owner: "its not good now also increase its hearing power also make it as smart as you can… train it on any data you want".

Done (scores and how honest they are: JARVIS_TEST_REPORT.md, "The trained tier and better hearing"):
- **A trained intent model inside the backend.** `intent.js` and `training.js`: 493 patterns, 9,183 generated sentences, 80 labels. It costs ₹0, runs on Vercel and needs no download. On wording nobody had tuned on (batch 4), it took Jarvis from 16/34 to 25/34.
- **Hinglish and texting shorthand.** `hinglish.js` turns "iss mahine ki kamai kitni hai" into a request the rules know.
- **Did you mean.** Close but unsure gets up to three look-up choices. Outside Gym OS gets a plain "that's outside what I do".
- **Any change the trained tier guesses waits for Confirm.**
- **Hearing:**
  - the recogniser's other guesses are used, voice only;
  - near misses of "Jarvis" wake it;
  - names are matched by sound;
  - an echo-cancelled microphone on desktop Chrome and Edge;
  - hints for the gym's own words.
- **Rule fixes from the new sets:**
  - "help me …" and expense questions;
  - signups;
  - "who should I call back from the enquiries" (a list, not a phone call);
  - "nudge" and plans that "finish" or "run out";
  - "how many people came today" (visits, not members);
  - trainers who are in or didn't come;
  - "the defaulters list";
  - "take her off hold" (was read as freeze);
  - "keep X going for one more month";
  - "add a week to X's membership";
  - "pull up X's details";
  - "note down 2000 cash from X";
  - "X is back, take her off hold": a name in one clause fills "her" in the next.

Not done:
- Hearing was tested with a fake recogniser only, not a real microphone. The echo-cancelled track and the word hints are browser-dependent, and their benefit is unmeasured.
- The next honest score needs requests written by real owners.

## Jarvis mode and the voice (2026-12-11)

The owner's feedback: it felt like a plain chatbot, the voice was bad, and the screen was weak. Their add-member conversation went wrong:
- "His name is." became a member called "His".
- A 15-digit phone number was accepted.
- "I don't know his email" got "Sorry, I didn't get that".
- "Yeah, sure" to "How did he pay?" got the same.

Built:
- **Jarvis mode.**
  - One switch: in the sidebar, the phone top bar, the Jarvis page and Voice settings.
  - A spoken welcome. It listens on every page, including the Manager Portal, and acts only on "Jarvis …". It speaks a summary of each result.
  - A floating panel: what it heard, the answer, choices as buttons, and the app's confirm sheet.
  - Follow-up answers without the name for 12 s. "Jarvis, stop" interrupts.
  - Commands handled on the device: sleep, repeat, mute and unmute, slower and faster, open the chat.
  - It pauses on a hidden tab and needs one tap after a reload.
  - One shared conversation: everything said lands in the Jarvis page's history, tagged "Jarvis mode".
  - Code: `wake.js`, `JarvisHost.jsx` (mounted once in `App.jsx` for owners, lazy), and `useJarvis.js`, now a shared store.
- **Answers that sound like speech.**
  - A `name` slot type: "his name is kabir singh" → "Kabir Singh"; "His name is." is asked again.
  - Spoken digits ("nine eight… double four") and spoken emails ("kabir at gmail dot com").
  - One answer can fill name, phone and email together.
  - A wrong-length mobile is queried once, and "keep it" keeps it.
  - Helpful re-asks instead of "Sorry, I didn't get that".
  - Plan choices no longer repeat the plan name.
- **The voice.**
  - The ElevenLabs provider: opt-in, server-side key, Daniel or George stock voices, Flash model, a daily cap, browser fallback.
  - One shared speaker (`speech.js`) that starts on the first sentence while the rest is made.
  - Browser voices ranked natural-first; Windows' robotic voices last.
  - Chimes made with WebAudio.
- **The Jarvis page, redesigned.**
  - A reactor orb with a voice-reactive ring. It shrinks to a bar once a conversation starts.
  - Grouped starter commands; each one is tested to plan with the rules alone.
  - The Jarvis-mode switch and a call-to-action.
  - A live Jarvis-mode panel next to Activity, and a conversations rail on wide screens.
  - Composited animations only while active.

Owner action: add an ElevenLabs key to the backend for the premium voice (JARVIS_SETUP.md §2a). Without it, the browser's best voice is used.

## Smarter, talks, and sounds less robotic (2026-12-12)

- **Reading:** part-by-part reading of long requests, typo and mishearing correction, Hindi amounts and payment sentences, and Devanagari. Sealed batch 6: 35/45 → 40/45.
- **Talk (`talk.js`):**
  - built-in small talk;
  - gym-business advice with an offer that "yes" runs;
  - general questions answered by the local model, which gets only the owner's words and whose answers can never run anything.
- **Voice:**
  - the premium voice streams;
  - replies are written for the ear;
  - fewer, longer browser utterances;
  - faster turn-taking in Jarvis mode;
  - "one moment" when slow;
  - the model is warmed when Jarvis opens;
  - a hint when the browser only has robotic voices.

### Remaining (exact)
1. **Owner decision: download a non-thinking chat model** (`qwen3:4b-instruct-2507-q4_K_M`, 2.5 GB) and set `JARVIS_TALK_MODEL` to it. Until then conversation uses `qwen3:4b`, which is slow (2–25 s) and sometimes gives no answer.
2. **Owner: add the ElevenLabs key** (JARVIS_SETUP.md §2a), or use Microsoft Edge, for a natural voice. The desktop app's browser pane only has Windows' robotic voices.
3. Hear it with a person talking: the "one moment" cue, the 0.45 s turn-taking, and the streamed premium voice with a real key.

## Jarvis 2.0 (this pass)

All thirteen phases of the 2.0 brief are built (JARVIS_2_ROADMAP.md has the table, JARVIS_2_ARCHITECTURE.md the design):

- **Registry:** 77 actions in 19 modules, up from 44. New:
  - 11 analytics actions from real data
  - 7 read-only workflows
  - staff corrections and roster
  - enquiries
  - plan create and archive
  - member contact edits and invites
  - unread messages and alerts
  - refining the list on screen
- **Feature matrix:** JARVIS_2_FEATURE_MATRIX.md is generated from the registry, with routes read from each action's source.
- **Planning:**
  - The rules now handle more dates, multi-intent sentences, list refinements and follow-ups ("what about last month?").
  - An optional local model is called with a JSON schema of the owner's allowed actions, and its plan is re-validated, including permissions.
  - `npm run eval:jarvis` scores the rules at 95/95 labelled; with the local model as fallback, 46/51 on unseen phrasings.
- **Engine:**
  - Parallel safe reads, with one retry on a server error; writes never retry.
  - Stop between steps and inside bulk sends.
  - Named lists in memory with a 30-minute expiry; they are never used as authorisation.
- **Voice:**
  - Opt-in conversation mode (no wake word).
  - Interrupt by tapping the orb.
  - Silence detection measured against the room's noise floor.
  - Voice and speed choice.
  - A plain statement of where audio goes.
- **Navigation:** 35 pages, with the filters and tabs each page reads from its address.
- **Security:** JARVIS_SECURITY_AUDIT.md (18 areas). Fixed:
  - `PATCH /clients/:id` `trainer_id`: same gym, active coach, owner-only, audited.
  - Money counted on the gym's day.
  - Model plans filtered by permission.
  - A per-gym daily reminder cap.
  - Visit reads inside row security.
- **Tests:** JARVIS_TEST_REPORT.md. Backend 2,208 passed, 2 timing failures that pass alone (14 skipped); Jarvis 2.0 tests 20/20; rules eval 95/95; frontend unit 293/293; full desktop e2e 143/143; bundle budgets met.

### Remaining work (exact)
1. **Owner decision: a model in production.** Done on the laptop: Ollama + `qwen3:4b` installed and scored (JARVIS_TEST_REPORT.md, "Local model"). Fallback mode keeps 95/95 and gets 46/51 unseen phrasings (rules alone 31); primary mode is worse (75/95) and must not be used. Production needs an always-on box running Ollama; until then it stays on the rules. Five batch-2 misses are listed in the report; fix them only after writing batch 3.
2. **Owner decision: server speech** (Speaches), to support Firefox or keep audio off the browser makers' services.
3. **Product work, not Jarvis:**
   - expenses, before any profit question can be answered;
   - the followups overview route, which writes on read.
4. **After merge:** one deliberate visual-baseline update (14 screens were stale on `main` before this work).
5. **Next features** (JARVIS_2_ROADMAP.md):
   - Hindi and Hinglish
   - scheduled briefings
   - manager accounts
   - bulk extensions
   - an opt-in on-device wake word

## Jarvis 1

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
- Full backend suite after merging main: 2,203 tests, 2,189 passed, 14 skipped, 0 failed.
- Frontend vitest: 293/293 after merging main. `workspaceNav.test.js` now expects Jarvis on More.
- `frontend/e2e/jarvis.spec.js`: 7 tests, all passing:
  - the sidebar opens Jarvis
  - a sourced answer
  - Cancel changes nothing
  - a check-in that is recorded and then undone
  - ⌘/Ctrl+J
  - the switched-off state
  - no sideways scroll from 320 to 1440 px
  - a trainer is refused
- Full desktop e2e: 141/141 passed before and after merging main (Edge, then installed Chrome; ports 4310/4311).
- Visual baselines (`test:visual`, not part of CI): 15 pass and 14 differ. The 9 owner screens now show the "Ask Jarvis" entry. All 14, including 5 client screens this change does not touch, were already out of date on main: they predate gym branding, the floating tab bar and the owner More redesign. They were not regenerated here (see Problems found).
- Bundle (`check:bundle`), after merging main: all budgets met. Initial JS is 92.6/95 kB and the Jarvis chunk is 12.9 kB JS and 4.3 kB CSS gzipped.

## Decisions taken (owner asleep; authorised)
See JARVIS_ARCHITECTURE.md §6. In short:
- **Confirmation:** a spoken "yes" confirms L2 only. Undo lasts 15 minutes. Money is never reversed automatically.
- **Reminders** are in-app messages, up to 50 recipients. Calls, SMS and WhatsApp stay in AI Communication.
- **Layout:** an in-page dark stage with the app's own sheets, not a full-screen layer.

## Problems found (pre-existing)
- **Fixed in 2.0:** Manager Portal reports compared a UTC `paid_at` with gym-day keys, so a payment made between 00:00 and 05:30 IST counted as the previous day. Every range now uses `dayStartUtc` (commit 3d8f28f).
- **Fixed in 2.0:** `PATCH /clients/:id` stored any `trainer_id`, including another gym's user, and a coach could set it. Now the trainer must be an active coach of the same gym, only the owner may change it, and the change is audited (c535ade and the security commit).
- **Open — the followups overview endpoint** has side effects when read. Jarvis uses `/followups/rules`.
- **Visual baselines** in `frontend/e2e/__screenshots__` (last updated 10 Nov) are out of date on main for 14 owner and client screens. They need one deliberate `npm run test:visual -- --update-snapshots` run with installed Chrome after this merges.

## Not in scope
- Jarvis for managers
- a wake word
- Hindi intents
