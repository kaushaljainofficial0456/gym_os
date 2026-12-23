# Jarvis 2.0 — test report

Rule for every test here: **a reply that says "done" proves nothing.** Writes are checked in the database (or by reading the record back through the app's own route), refusals are checked by asserting nothing was written, and isolation is checked from the other gym's side.

## Results (2026-12-12, branch `claude/clever-franklin-e0a935`)

### Latest (2026-12-23, evening): hearing, the new look, phones

Branch `feat/jarvis-look`, with `main` merged in. Hearing was measured in the running app with recorded computer
voices and the browsers' real speech services; replies were stubbed.

| Check | Result |
|---|---|
| Hearing, Edge (`scripts/jarvis-hearing/run.mjs a` and `b`, `--channel msedge`) | 8 of 8, answered 1.0 to 1.9 s after the words ended |
| Hearing, Chrome (same, `--channel chrome`) | 8 of 8, 1.3 to 2.1 s |
| Browser tests, Edge, production build | 166 of 166 |
| Unit tests (vitest), 15 new in `jarvisEars.test.jsx` | 376 of 376 |
| Jarvis server tests (6 files) | 202 of 202 |
| Size limits | met: first JS 94.7 of 95.0 kB, first CSS 20.9 of 21.0 kB |
| Phone layouts, 36 owner and manager pages at 360 px, others at 320, 390 and 430 | nothing slides sideways, sticks out or is cut |

One unit test (two-step sign-in) failed once while a build was using the whole computer: its dialog has one second to
appear. It passed in every run since.

**Not covered:** a real phone, a real microphone, the second ear with a real key.

### Earlier the same day: hosted models, kept answers, the redesigned pages

No hosted model was called in any of this: each provider is a stand-in.

| Suite | Result |
|---|---|
| Backend, all of it | 2,620 tests: 2,593 pass, 0 fail, 27 skipped (most need PostgreSQL: next row) |
| On a real PostgreSQL 18, in its own throwaway cluster | community, financial, reminders, sign-up, member link, GROUP BY, db:check: 42 pass; `jarvisAnswers`: 15 of 15 as it was then; `db:init` then `db:check`: OK, 178 tables |
| Jarvis alone, after the last fixes | 220 pass with the sign-in audit |
| Frontend unit tests | 359 pass |
| Desktop end to end (Edge) | 160 pass, 1 skipped, before the kept answers; the Jarvis and sign-in specs again after them |
| Bundle budgets | met (first download 94.6 of 95.0 kB) |
| Benchmark, 7,617 requests, no model | 93.1% right, 3.4% wrong |
| Core eval / all practice sets | 96 of 96 / 282 of 282 |
| Sealed test / external author | 79.1% right, 12.7% wrong / 40.4%, 39.0% (4 wrong changes would run at once, with Undo) |

**New: `jarvisAnswers.test.js` (16).** Two gyms and a stand-in for Claude. The second owner to ask, in
other words, costs no call. What is sent for a question that may be shared holds no note, earlier talk,
gym, owner or date. A question with a member in it, about the asker, or about what was said before is
never kept. A wording the model matched is free from then on. A change is never kept. "That's wrong"
takes an answer out for both gyms. A web answer lasts two hours, a score is never kept. Without the
table, Jarvis just asks the model.

**In the browser**, against a stand-in model on this machine: ten messages, five calls. A question
asked again took about 50 ms instead of 760. Also looked at: AI reminders, Needs attention, the cookie
preferences window.

**Not tested:** any real key; whether a real model matches wordings well; a real microphone.

### Latest (2026-12-15, later): a strict score, and a stranger's words

The local model (qwen3 4B, ₹0) wrote requests for each of the 82 actions in its own words. These
are practice sets, never trained on. Their labels are noisy: the model sometimes wrote a request
for a different action, or garbled Hinglish. So their failures were judged by eye.
- **Stranger set 1** (1,073, "you own a gym in India…"): read to find the fixes, so it overstates.
- **Stranger set 2** (534, "you run the front desk of a busy gym… speaking quickly", 3 English +
  3 Hinglish per action): written after the fixes, scored on the old code and on the new, and
  never read before scoring.

| Measure | Before (e74e438) | After |
|---|---|---|
| Stranger set 1, 1,073 (read to fix) | 40.8% right, 27.0% wrong | 45.8% / 24.9% |
| Stranger set 2, 534 (unseen) | 33.5% right, 30.7% wrong, 39 wrong changes | 34.1% / 30.3%, 38 |
| Stranger set 2, with the local model as fallback (qwen3 4B, Ollama) | -- | **47.8% / 33.7%**, missed 35.6% → 18.5%; 44 wrong changes, each waiting for Confirm |
| Benchmark, 6,963 (single-turn) | 92.3% right, 3.3% wrong | 92.8% / 3.3%; Hinglish 879 → 910; no request newly failing in either half |
| Sealed test split, 1,199 (totals only) | 76.7% / 13.1%, 37 wrong changes | 78.8% / 12.8%, 35 (all wait for Confirm) |
| External set, 913 (totals only) | 39.5% / 39.4%, 164 wrong changes, 5 at once | 40.1% / 39.1%, 164, 5 at once |
| Val split, 1,363 (near-copies of train) | 95.2% / 3.0% | 95.2% / 3.0% |
| SGD replies at a Confirm card | yes 43.2%, no 37.6% | yes 43.2%, no 37.6% |
| Not for Jarvis: CLINC150 + MASSIVE, 5,927 turns | 548 read as a change | every turn read the same as before |
| Practice set 4 | 93.8% | 93.8% |
| Labelled core set | 96/96 | 96/96 |
| The 43 + 45 practice conversations | -- | the same answers (dates move with the calendar) |

**What this says.** The rewrites fix the wordings they were written for (set 1: +5 points), not
new ones: on set 2, never read before scoring, they gave +0.6. Rules can't keep up with how
differently people say things. The lever that carries over is a model: with the local qwen3 4B
as fallback, set 2 goes from 34.1% to 47.8% right. Missed halves, and wrong goes up by 3.4 points
(every change it plans waits for Confirm). In production that needs an always-on machine running
the model (JARVIS_SETUP.md), which is the owner's decision.

**How often the trained tier's guess is right** (stranger set 1, by its confidence). It answered
118 of the 1,073:
- reads below 0.6 confidence were right 56% of the time (40 of 72);
- changes (all on a card) 82% (32 of 39).

Most wrong answers to a stranger's wording come from the rules, not from these guesses. So a "did
you mean" in place of a low guess would not move the score, and it was left as it is.

**Tests on the final code:**
- Jarvis backend tests: 137/137. The new test covers:
  - 15 look-ups said differently;
  - Hinglish member questions;
  - 9 changes said differently: each is the right change for the right person, and each waits
    for Confirm;
  - a new member with the plan and payment;
  - an enquiry that wants a trainer (not "adding staff");
  - the gym's hours, website and activation rule;
  - and what stays as it was: "who hasnt paid remind them", a walk-in with a number, the monthly
    report compared, "remove apple from list", "where is denmark".
- Backend full suite: 2,308 tests, 2,290 pass, 14 skipped, 4 failed: three demo-timer tests (connection resets) and the food benchmark's latency gate, under the suite's own load (nothing else was running). Those two files pass 40/40 run alone; neither touches Jarvis.
- Jarvis e2e: 16/16 (Edge, desktop, on the final code).

**Found while testing:**
- A first version of the Hinglish member-question rule also took "status". That rewrote 8
  sentences of the trained tier's own practice set ("gym ka status" → "what is gym's status").
  The not-for-me set showed it: 60 everyday questions ("where is denmark", "is chocolate
  healthy") became low-confidence member look-ups. "status" is out of the rule. The trained
  tier's practice set is now checked to be unchanged, and the not-for-me set reads every turn as
  before.
- "remove … from the list" deactivated "apple" (a shopping list) on a card. It needs the roster or
  the members list now.
- "add a lead Aman, wants a personal trainer" was refused as adding staff (an old rule). An
  enquiry is never staff now.

### 2026-12-15: following the conversation -- list places, "I meant", a question kept

New this round: 43 practice conversations (25 first, then 8 written after the first fixes,
then 10 in other parts of the app), run against an in-memory test gym. They were read to make fixes, so they are not a score.
- Before the fixes, 10 of the 25 went right in every turn. After, 24 do; the 25th ("the gym
  is too empty these days") gets how full the gym is now, not a trend.
- The 8 written after the fixes all went right. Of the last 10, 8 did; the other two are
  fixed ("undo that" with nothing to undo, and "no money collected last week yet").
- The 45 conversations from the last round were run again: the same answers, apart from
  small talk, which varies on purpose.

| Measure | Before (9072d68) | After |
|---|---|---|
| Benchmark, 6,963 (single-turn) | 92.3% right, 3.3% wrong | 92.3% / 3.3%: no request newly failing, none newly fixed |
| Sealed test split, 1,199 (totals only) | 76.7% / 13.1%, 37 wrong changes | 76.7% / 13.1%, 37 (all wait for Confirm) |
| External set, 913 (totals only) | 39.5% / 39.4%, 164 wrong changes | 39.5% / 39.4%, 164 (5 at once with Undo) |
| SGD replies at a Confirm card | yes 43.2%, no 37.6% | yes 43.2%, no 37.6% |
| Not for Jarvis: CLINC150 + MASSIVE, 5,927 turns | -- | every turn read the same as before |
| Practice set 4 | 93.8% | 93.8% |
| Labelled core set | 96/96 | 96/96 |

**Tests on the final code:**
- Jarvis backend tests: 136/136. The two new ones:
  - a planner test: list places (by id), "remind her" after her dues, "I meant",
    "make it 1500" only after a plan was asked about, an enquiry's trial, and the
    parser cases ("how much do they owe" stays the list);
  - one chat test against the database: three check-ins in one breath; a renewal
    question kept across "what plans do we have?", then "quarterly" and the new price;
    a new change sets it aside and says so; "no, I meant Priya" after checking in Amit
    (a card, nothing checked in before the yes, Amit's check-in named); "is it done?"
    while the card waits and after; "undo that" with nothing done; "freeze Neha from
    Monday" freezes nothing; an enquiry moved to Trial by "he will come for a trial
    tomorrow".
- Backend full suite: 2,307 tests, 2,288 pass, 14 skipped, 5 failed. The 5 are demo-timer
  tests (connection resets) and the food benchmark's latency gate. They ran while the
  benchmarks were running; those two files pass 40/40 run alone.
- Jarvis e2e: 16/16 (Edge, desktop, on the final code).

**Found while testing:**
- "freeze Priya from Monday for two weeks" froze her at once, with no word about Monday.
  Now nothing is frozen, and Jarvis says a freeze starts today.
- "how much does she owe" while a renewal card waited listed every member who owes.

**Not measured:** a real microphone.

### 2026-12-13, evening: conversations -- changing a card, asking while it waits, undo by voice

New this round: 45 practice conversations, several turns each, run against an
in-memory test gym. They were read to make fixes, so they are not a score.
- Before the fixes, 16 of the first 30 went right in every turn. After, all 30 do.
  Two still end in a question, on purpose:
  - "make it 6 months" in a gym with no 6-month plan asks which plan;
  - a reminder to several members needs the Confirm button.
- A second set of 15, written after those fixes, found 5 more slips:
  - Hinglish card changes;
  - "make it …" with nothing waiting;
  - a note with "light" in it;
  - "tell Rahul we have …";
  - "by UPI" to "which plan?".
  
  These are fixed too.

The owner's newest real turns were replayed on a copy of their database (a
throwaway server on port 4321, stopped afterwards). Every one now does what was
asked.

| Measure | Before (1d0b3d8) | After |
|---|---|---|
| Benchmark, 6,963 | 92.3% right, 3.3% wrong | 92.3% / 3.3%: no request newly failing, none newly fixed (single-turn; this round was about conversations) |
| Sealed test split, 1,199 (totals only) | 76.7% / 13.1%, 37 wrong changes | 76.7% / 13.1%, 37 (all wait for Confirm) |
| External set, 913 (totals only) | 39.4% / 39.5% | 39.5% / 39.4%; wrong changes 164 (5 at once with Undo, unchanged) |
| SGD replies at a Confirm card | yes 43.2%, no 37.4% | yes 43.2%, **no 37.6%**. The two other turns newly read as no are both real no's ("No, don't do that…") |
| Not for Jarvis: CLINC150 + MASSIVE | 519 changes planned | 519 |
| Practice set 4 | 93.8% | 93.8% |
| Labelled core set | 96/96 | 96/96 |

**Tests on the final code:**
- Backend full suite: 2,305 tests, 2,291 pass, 0 fail, 14 skipped.
- Jarvis backend tests: 134/134. The four new ones:
  - card changes, about 30 cases, including what is *not* a change;
  - "tell X that …", offers and reasons;
  - stop words at a card;
  - one chat test that changes a renewal card and checks the old card answers 409.
    The same test asks a question while a card waits, then fixes the member on a
    freeze before the yes (nothing frozen until then).
    It also undoes a check-in by voice (checked in the database), and keeps "1 year"
    given to the payment question (the new price, ₹10,000).
    Finally, it checks "yes" is not a reason.
- Jarvis e2e: 16/16 (Edge, desktop).

**Found while testing:** "inform everyone gym will open at 7 tomorrow" planned a change to the gym's hours (now a message; the hours rule ignores "message … saying"). "add a note to Amit: … light weights only" was refused as outside Gym OS (the words of a note no longer count).

**Not measured:** a real microphone. Messaging staff is not an action yet.

### 2026-12-13, later: the owner's own Jarvis session, and practice set 4

The owner used Jarvis mode and pasted the session. Every failing turn was reproduced on a copy of the owner's own database (a throwaway server, never the owner's), fixed, and replayed: each one now does what was asked. Then a fresh practice set of 225 phone-style sentences was scored and fixed (80.9% → 93.8%; read to make fixes, so it is not a score).

| Measure | Before (9ea3911) | After |
|---|---|---|
| Sealed test split, 1,199 | 75.7% right / 14.1% wrong, 37 wrong changes | **76.7% / 13.1%**, 37 wrong changes (all wait for Confirm) |
| External set, 913 (never read for fixes) | 39.2% / 39.8% | 39.4% / 39.5%; 5 wrong changes would run at once with Undo (unchanged) |
| Benchmark, 6,963 | 92.0% right, 3.7% wrong | **92.3% right, 3.3% wrong**; Hinglish 74.9% → 76.8% |
| Not for Jarvis: CLINC150 + MASSIVE, 56,742 | 519 changes planned | 519 (unchanged) |
| SGD replies at a Confirm card | yes 43.2%, no 37.4% | unchanged |

**Tests on the final code:**
- Backend full suite: 2,301 tests, 2,287 pass, 0 fail, 14 skipped.
- Jarvis backend tests: 130/130, four of them new. A new chat test makes a workout template, checks its exercises in the database, and undoes it.
- Jarvis e2e: 16/16 (Edge, desktop). Core eval: 96/96.
- No frontend file changed this round, so vitest and the build were not re-run.

**Found by the new tests:** "text rahul on whatsapp that the gym is closed tomorrow" stopped planning a WhatsApp after the new "message X that …" reading (fixed). "rohit ne join kiya hai kya" was rewritten by a new Hinglish phrase (narrowed). "X has arrived, check him in" checked the member in twice (one check-in now).

**Not measured:** a real microphone. The owner's own API on port 4000 still runs the old code until it is restarted.

### 2026-12-13, final: the "elite assistant" brief, scored on sealed splits

Full results and the fifteen suites: `JARVIS_BENCHMARK_REPORT.md`. In short (rules + trained tier, no model):

| Measure | Before | After |
|---|---|---|
| Sealed test split, 1,199 (same author, patterns kept apart) | 67.4% right / 20.7% wrong, 108 wrong changes | 75.7% / 14.1%, 37 wrong changes (none would run without Confirm) |
| External set, 913 (another author, a model; never read for fixes) | 38.9% / 39.9% | 39.2% / 39.8%, flat; 5 wrong changes would run at once with Undo |
| Benchmark, 6,963 | 91.4% (d747a91) | 92.0% right, 3.7% wrong |
| Not for Jarvis: CLINC150 + MASSIVE en/hi, 56,742 | 1,715 changes planned (before the dataset round) | 519 changes planned; 8 would run without Confirm (5 are notes with nobody named, which ask first) |
| SGD replies at a Confirm card | plain yes 0.5%, plain no 0.1% | 43.2%, 37.4% |

**Found by the new e2e test and fixed:** "show pendng payments" (a heard typo) listed every payment. The rule for "payments" fired before spelling had a turn; now a typo-fixed reading that plans a different read wins, and is said back.

**Found on the public sets and fixed:** "enable shuffle" (reactivate a member called Shuffle) and "mark next monday" / "mark 13 october as my birthday" (a check-in). Both were rule-made changes that run at once with Undo, not through Confirm.

**Tests:**
- Backend full suite on the final code: 2,297 tests, 2,283 pass, 0 fail, 14 skipped.
- Jarvis backend tests: 126/126.
- vitest 313/313; build ok.
- Jarvis e2e 16/16 (Edge, desktop), including the new test: what Jarvis heard is edited and sent again, and ↑ recall.
- Core eval 96/96; wrappers 100%.

**Not measured:** a real voice in a real room; Kannada; real owners' sentences.

### Earlier (2026-12-13): every part of the app, in an owner's words

**Checks written to find classes of failure, not single cases (practice sets: same hand as the fixes):**
- **80 everyday requests across the whole app.** Before: about 30 did the wrong thing and about 25 were "Not understood". Now each does the real thing, gives the guide's answer with a button to the page, or gives an honest "not yet"; only the weather and "who forgot to check out" remain unanswered.
- **18 spoken wrappers around the 235 benchmark requests Jarvis already read right.** Before: 91.9% kept (do one thing 67.4%, "… and tell me when it's done" 81.1%, "no I am saying" 85.8%). Now: 100%.

**Benchmark** (`node scripts/jarvis-bench.js --split all`, rules + trained tier, no model; it grew from 6,197 to 6,963 requests with patterns for the new actions):

| | Last commit | Now |
|---|---|---|
| Right | 89.5% | 91.0% |
| Wrong action | 5.2% | 4.5% |
| Missed | 270 | 252 |
| Hinglish | 72.5% | 74.2% |

Against the last commit, request by request: 25 fixed. One new pattern variant fails: "reset the gyms? colros", a double typo.

**Tests:**
- **Core eval:** 96/96.
- **Full backend suite:** 2,272 pass, 0 fail. **vitest:** 313/313 (the two Jarvis-mode timing tests now wait for the 700 ms pause). **e2e Jarvis:** 15/15. **Build:** ok.
- **Backend Jarvis tests:** 115/115. New in `jarvis2.test.js`:
  - every part of the app;
  - the spoken openers and endings ("right now" is kept in "which trainers are missing right now"; "can you hear me" stays small talk);
  - gym colours, opening hours and the gym phone by chat, each confirmed, stored, read back, and undone. Gym B is untouched, and live crowd never says "undefined".
- **Caught by the new tests and fixed:**
  - Dropping a leading "and" broke "and for 30 days", a follow-up. "And", "also" and "now" are kept again.
  - The new guide fallback had replaced "Did you mean…" for "trainer stuff". It now applies only to parts of the app with no action of their own.
  - The test world lacked the gym profile columns that production has (`scripts/init-db.js`); it now adds the same ones.

### Earlier (2026-12-13, owner's screenshots): the conversation, turn by turn

- **`jarvis2.test.js` — "the owner's Jarvis-mode conversation of 2026-12-13, word for word":** the owner's own turns through the real chat route, as Jarvis mode sends them. It checks:
  - the name taken from "with name Ritika Singh age 16";
  - "I told you" apologised for, never taken as a name;
  - "98375" then "37 472" joined into one number;
  - "lesson completely then answer okay" answered "Go ahead, I'm listening";
  - "leave this work" dropping the task, and the drop plus a new request in one breath;
  - a way out after two wrong answers;
  - overheard "now" let pass, with `quiet` stored so it never shows.

  Nothing is registered.
- **`jarvis2.test.js` — "dropping a task never swallows a request that starts like one":** "cancel Rahul's membership", "stop the morning briefing", "stop sending reminders to Rahul", "cancel this membership", "leave Rahul" and "stop that reminder" are not drops. Six drop forms give the right rest. Phone pieces and non-names are checked too.
- **e2e — "Jarvis mode hears the owner out":** "her number is 98375 37472", said while the add-member request is being answered, shows as "Next: …" and answers the phone question; "leave this work" then drops it.
- **Caught and fixed on the way:** "forget that" with nothing pending is the memory command. The first version of the drop rule answered "Okay." to it; the existing memory test caught that.

### Earlier (2026-12-13, last): Jarvis mode hears every request — measured with Chrome's real speech service

**The hearing check** (`frontend/scripts/jarvis-hearing/`, how to run it in JARVIS_SETUP.md §5a):
- 12 recorded requests (Windows' David and Zira voices) are played into Jarvis mode in Google Chrome as the microphone, three scenes of 140 s each.
- Chrome's own speech service transcribes them.
- Each request is scored by what the server's planner (no model) does with what reached Jarvis.
- One request ("So how was the weekend, all good at home?") must reach nothing.

| Scene | Last commit (b1629fc) | This round |
|---|---|---|
| Clean | 2/12 | 12/12 |
| 20 dB quieter | not run | 12/12 |
| Over gym music (6 dB under the voice) | not run | 11/12 |

- **Speed.** Jarvis acted 1.7–2.5 s after the words ended: Chrome's final result, then the pause that ends a request.
- **The miss.** Over the music, Chrome heard "Jarvis reminders plan express" for "Jarvis, remind Rahul about his plan expiry". The name was lost before Jarvis got it, so Jarvis showed memberships ending soon instead.
- **What the measurements found, and their fixes:**
  - A recogniser session kept open hears only its first request well. Probe on recordings: 2 of 7 in one session, 7 of 7 with a fresh session each. Fix: a fresh session after each thing heard.
  - The browser's noise suppression dropped whole requests. Fix: off; echo cancellation and gain stay on.
  - The spoken "Yes?" after a bare "Jarvis" covered the request. Fix: the chime only.
  - Four of Chrome's mishearings, now read as meant: "chickens", "who was money" / "close money", "plan express", "at a new member name".
- **Not verified:** a real person's voice in a real room. The voices are synthetic and the noise is mixed on the computer.

New backend test, `jarvis2.test.js`: "what Chrome's speech service really heard (the hearing check): read as meant, names keep their capitals". It covers:
- the mishearings above, planned as meant;
- "Priya Sharma" and "Amit" keeping their capitals through the corrected readings;
- the same words meant as said staying as said ("when does his plan expire", "send rahul the money he is owed", "name the new member file").

### Earlier (2026-12-13, later): the morning briefing; Jarvis mode that keeps listening

What changed, and its tests:
- **The morning briefing** (`backend/test/jarvis2.test.js`):
  - "its commands never take a request meant for something else": none of the 5 evaluation sets' sentences is caught by the briefing commands. "subah ki report do", "give me the full daily update please" and "morning briefing" still go where they did. An earlier draft caught two of them; that was fixed.
  - "the card, the setting by voice, and an honest 'not on WhatsApp yet'": the card's rows from the seeded gym; set, change, ask and stop by voice; a 9 pm time is refused ("a morning one"); a trainer gets 403; gym B sees only its own; a bad time gets 422.
  - "on WhatsApp: approved through AI Communication, once a day…": approval asked by voice, and test mode says it was simulated. The scheduler sends nothing at 07:59, one at 08:05, none again at 08:10, and none the next day at 11:30, past the 3-hour window. The job is the owner's (`client_id` NULL) with the filled text. "Send me today's" works 3 times a day, then 409. The read-only caller refuses a POST. A deactivated owner is skipped, and gym B has no briefing jobs.
- **Jarvis mode** (`frontend/e2e/jarvis.spec.js`, headless Chromium with a scripted microphone):
  - "never goes deaf: a refused start, a voice that never ends, a request said mid-answer". The browser refuses to start the recogniser twice: it starts on the third try by itself. The voice never reports its end, yet "Jarvis, show pending payments" still gets through, and Jarvis returns to listening. Talk without "Jarvis" shows as "Heard “…”" and is not sent. "Jarvis, who are my trainers", said while the first answer was held back 2.5 s, shows "Next: …" and is answered after it.
  - "says why when the microphone is blocked, right under its switch".
- **Not tested:** Jarvis mode with a real microphone and Chrome's real speech service. The Claude app's built-in browser, where I test, has no microphone.

Runs on this round's code:

| Suite | Result |
|---|---|
| `node --test test/jarvis.test.js test/jarvis2.test.js` | 109/109 |
| backend `npm test` | 2264 pass, 14 skipped, 2 failed (`demoSystem.test.js`, `fetch failed: ECONNRESET` while the frontend was building alongside); that file alone: 33/33 |
| `node scripts/jarvis-eval.js` (core) | 96/96 |
| e2e `--project=desktop e2e/jarvis.spec.js` | 14/14 (12 before + 2 new) |
| frontend `vitest run` | 313/313 |
| frontend `npm run build` | passes |

The backend suite ran before the last Jarvis-mode changes, which are frontend only.

### Earlier (2026-12-13): WhatsApp to members, situations, "Done, sir"

What changed:
- **WhatsApp to members, in their language** (`messages.whatsapp`, through AI Communication). Tests in `jarvis2.test.js`:
  - "WhatsApp: said in English, Hinglish and Hindi script…": 15 phrasings plan the right WhatsApp step (purpose, member, language, the owner's own words). "remind priya about her pending payment" is Priya, not everyone who owes (an older bug).
  - "WhatsApp: on the gym's line, in the member's language…": the approved Hindi template, filled for Rahul. Nothing is sent before Confirm. After it: one job (`rule_id` NULL), Hindi text, one unit of capacity, one audit row, and the reply says "simulated, not really sent" in test mode.
  - "…opens the owner's WhatsApp; an opted-out member is never messaged": no template and no consent → "Ready. I've written Priya's plan-expiry reminder, in Tamil" with a `wa.me` link and no job; opted out → refused, no link; another gym's member → not found.
  - "the routes are the owner's…": gym B cannot send to gym A's member (not 401); a trainer gets 403.
- **"Call me sir"**: a finished task says "Done, sir."; reads don't; "don't call me sir" stops it; another gym's owner never gets it.
- **Situations and Hindi**: "Member Priya Nair joined today, phone …, paid 3000 cash" (a new member, not a payment), "X is moving to another state", "X cancelled his membership", "new person arrived, name Arjun, 98…", "can we give him 7 days free", "rahul ka membership thaw kar do", "new folks joining this week". Hindi questions with *kitna/kitni*, *ya nahi*, *kya … hai* no longer plan a change outright.
- **Eval relabels (stated, not hidden):** "send a whatsapp to Rahul" (core) and "whatsapp rahul that the gym is closed tomorrow" (unseen) were refusals before; they are now the WhatsApp action. "send an sms to Rahul" took the refusal's place in core.

Scores:
| Measure | Before | After |
|---|---|---|
| Jarvis tests (`jarvis.test.js` + `jarvis2.test.js`) | 100 | **106/106** |
| Jarvis e2e (desktop) | 12/12 | **12/12** |
| Full backend suite | 2,255 pass | **2,261 pass, 14 skipped, 1 fail** (see below) |
| Core eval | 95/95 | **96/96** |
| Practice bench (4,701) | 95.4% | 95.4%, **0 new failures** |
| Sealed set 4, no model | 412 right (44.8%), 272 wrong | **413 right (44.9%), 274 wrong**, 233 missed |
| Sealed set 4, with the model | 516 right (56.1%), 337 wrong | **515 right (56.0%), 328 wrong (35.7%)**, 77 missed (8.4%) |

**How the with-model number was taken.**
- The first after-run gave 502 right, 327 wrong, 91 missed. It ran while the practice-set generation held the same GPU: model calls hit the 8-second timeout and fell back to the rules.
- To find out why, I read the 26 sentences that moved from the model to the rules. Asked again with the GPU free, the model answered them correctly. Two things were fixed from that reading:
  - the model's instructions still said WhatsApp had no action;
  - "quarterly should be 3500, update it" (a sentence from set 4).
- The run in the table is the re-run with the GPU free. Set 4 is therefore no longer sealed.

The one failure in the full run was `foodBenchmarkGate` ("V2 p95 latency > 4x V1"), a timing gate, while the local model was generating on the same laptop. Re-run alone: 7/7 pass. It is not Jarvis code.

The no-model set-4 run came before the last fixes (e4ef290, 149785e). Honest reading: set 4 is chat-style; this round added WhatsApp and situation readings, which it barely tests, so it is flat. Set 4 has now been scored three times and is used.

**Practice sets.** Four model-written sets (`scripts/data/jarvis-practice-*.json`: Hindi, situations, staff, rambling) were read for real misreads, not scored or trained on. About half their labels are noise from the 4B model (Hindi especially), so they were not added to `learned.js`.

Checked in the browser (local try-out): "change ritika's phone number to …" → Confirm → "Done, sir. Ritika Jain's phone number is now …1234." Then "remind ritika about her plan expiry on whatsapp in hindi" → "Ready, sir. I've written Ritika's plan-expiry reminder, in Hindi", the Hindi message in a WhatsApp bubble, and a Send on WhatsApp button (`https://wa.me/91…?text=…`, new tab, noopener). Before the phone was added it said "no mobile number on file" and offered nothing.

### Latest: questions never become changes, Hindi word order, a hint for the model, tested on a fresh phone-style set

What changed:
- **A question is never planned as a change, by the rules either.** Before, the rules planned:
  - "vikram can you tell me how much revenue we got from renewals" as a payment from a member called "renewals";
  - "how do I add a new member like pooja" as adding a member called "like pooja";
  - "what happens when a new member joins" as adding a member called "joins";
  - "did rahul renew" as a renewal with nobody named.
  - **The fix:** when the rules plan nothing but changes for a sentence that asks, they read it again with changes ruled out. "Asks" means it starts like a question, asks inside a request ("tell me how much", "check if", "wants to know if"), or is a Hinglish "…kiya kya". Then the guide, the trained tier and the model get a try, and none of them may answer with a change. If nothing reads it as a question, the change stays but always waits for Confirm.
  - A plan with a look-up in it ("who owes? remind them") keeps its change. A polite request is still a request ("kya aap rahul ko remind kar sakte ho", "do a renewal for Deepika").
  - Questions about one member now open their profile with the answer first: "did rahul renew", "has priya paid", "can you check if rahul paid 1500", "check whether priya has renewed".
- **Hindi word order keeps the member.** "rahul ko remind karo" planned a reminder to nobody, and "priya ko freeze kar do" froze nobody. My practice set checked only the action for these, so it never caught it. Now these are read in English order first: "X ko … remind/renew/freeze/extend/check in karo", "X ko payment reminder bhejo", "X ko payment yaad dilao", "X ko Y ke under assign karo", "sab ko remind karo".
- **A hint for the model.** When the rules and the trained tier can't place a sentence, the model now also gets the trained tier's eight closest actions as a hint. For those sentences the right action is in that list 76% of the time, while the model alone picked right 53% of the time.
  - Measured on the used spoken set (learned sentences off, same code):
    - hint off: 576 right, 261 wrong, 83 missed;
    - hint on: **592 right**, 270 wrong, **58 missed**.
  - Most of the 9 extra wrong answers are fair readings of badly labelled sentences, but 3 were changes. So **every change the model proposes now waits for Confirm**, as the trained tier's do.
  - The model no longer narrows a list when none is on screen. `JARVIS_LLM_SHORTLIST=0` turns the hint off.
- **Rules from reading the used spoken set's failures:**
  - a new member given with phone and email ("add Priya Nair, 9988776655, priya@…, monthly plan, she paid 1500 in UPI") was a new plan or a payment;
  - "add 7 days to rahul's plan" created a plan;
  - "pause the weekly updates", "resume the reminder calls" and "pause the onboarding messages" froze a membership or added a member called "onboarding messages";
  - "are the reminder calls on" sent a reminder;
  - "stop deepak's membership, he's on a business trip" is now a freeze ("for good" stays a cancel);
  - "morning report", "full daily update", "monthly report … compared to last month", "members dropping out", "collection status", "how many joined from enquiries", "check-in time needs fixing" and "how membership gets activated";
  - "got a call from Rohan 98… wants to join" is a new enquiry, not a refused phone call;
  - "remind me to collect fees" is not a message to members;
  - "i want nisha to go with rohan" assigns a trainer;
  - "what is creatine" is talk, not a member called "Creatine";
  - "acha" at the start is a filler.
- **Learned sentences from all three used sets:** 1,484 of 2,760 kept (687 the rules plan otherwise or refuse, 570 dropped by the model's second look).

**A fresh sealed set, phone-style** (`scripts/data/jarvis-heldout-4.json`):
- The local model wrote it as an owner types on a phone in a hurry: short forms, typos, and often the situation rather than the task ("rahul just paid 1500 cash").
- 920 requests, after dropping 3 that were in the earlier sets.
- Scored once on the code before this change and once after. Only the totals were read.

| Fresh phone-style set (920) | Right | Wrong action | Missed |
|---|---|---|---|
| No model, before | 396 (43.0%) | 282 (30.7%) | 242 (26.3%) |
| No model, after | **412 (44.8%)** | **272 (29.6%)** | 236 (25.7%) |
| With the local model, before | 473 (51.4%) | 324 (35.2%) | 123 (13.4%) |
| With the local model, after | **516 (56.1%)** | 337 (36.6%) | 67 (7.3%) |

| Suite | Result |
|---|---|
| Backend, full | 2,255 pass, 0 fail, 14 skipped |
| `jarvis.test.js` + `jarvis2.test.js` | 98/98 (5 new) |
| `frontend/e2e/jarvis.spec.js` | 12/12 (frontend unchanged) |
| Practice half of the benchmark | 95.4% (unchanged; 1 sentence now passes, none newly fails) |
| Planner eval: core / unseen / batch 6 | 95/95 / 185/186 / 41/45 (unchanged) |

What this shows, honestly:
- **No model:** 16 more right and 10 fewer wrong out of 920. This set is the hardest so far, because it often describes a situation instead of naming a task.
- **With the model:** 43 more right and 56 fewer missed, but **13 more wrong**, as the hint experiment predicted. Changes the model proposes now always wait for Confirm. The owner chose to keep the hint on (2026-12-12); `JARVIS_LLM_SHORTLIST=0` undoes it.
- **The same caveat as before:** one local model wrote the training sentences and every test set, in different styles.
- **The Hindi word-order fix isn't measured here.** The model rarely wrote "X ko … karo", but owners say it all the time.
- **All four model-written sets have now been scored.** Set 4's failures have not been read and it is not in the learned sentences, so it can still serve as a before-and-after test, though each use weakens it a little. The honest next step is real owners' sentences.

### Earlier: learning from the used sets, tested on a fresh spoken set

What changed:
- **The used model-written sets became training** (`backend/src/services/jarvis/learned.js`, made by `scripts/jarvis-curate.js`):
  - names become the name marker;
  - a sentence the rules already plan as something else, or refuse, is dropped (459): the trained tier only answers where the rules don't, so such a sentence is mislabelled or would teach it to undo a rule;
  - the local model takes a second look at each remaining sentence at temperature 0 and drops what it doesn't agree with (426).
  - **939 of 1,840 sentences are kept.**
- **How they are used, chosen by cross-validation on the two used sets** (learn from one, test on the other; the fresh set was not used to choose):
  - they count only as nearest examples;
  - their words are known words, so an unknown Hinglish word ("nahi", "kiya") is no longer taken for a member's name, which had pulled sentences toward actions that take a name;
  - they don't move an action's centre or the word weights;
  - a name is still found against the hand-written training alone;
  - a sentence written for a change that asks a question is left out.

| Cross-validation (no model) | Without learned | With learned |
|---|---|---|
| Learn set 1, test set 2 | 43.2% right, 26.8% wrong | **45.5%** right, 26.3% wrong |
| Learn set 2, test set 1 | 45.2% right, 25.9% wrong | **48.0%** right, 25.4% wrong |

Other ways were tried on the same folds (before the rules check):
- **Everywhere** (in the centres and weights too): fewer right answers (44.1%, 46.5%) but far fewer wrong ones (22.7%, 22.3%). It also lost member names ("compensate Vikas with 10 more days" no longer found Vikas) and cost 0.7 points and 6 unseen sentences on my own wording, so it is not used.
- **Nearest-example only, without the shared words:** 45.0% and 47.9% right, with wrong unchanged.

- **A guard:** the trained tier may overrule a rule's single read when it is much surer. It now never turns a *question's* read into a *change*. "Do memberships activate only after full payment?" had become "change the activation setting"; it would have asked for confirmation, but it was the wrong action.
- **Rules from reading the used sets' failures:**
  - a plan's price ("annual plan kitne ka hai") was read as archiving the plan;
  - "how much did we make from the annual plan" created a plan;
  - "which plan is bringing in the most money" looked up a member called "bringing";
  - "is the WhatsApp follow-up running?" was refused as a request to send WhatsApp;
  - "are the follow ups on", "who is the manager", "who is training priya", "did aman come today", "rohit ne join kiya hai kya", "did anyone come today", "did we make money today";
  - monthly revenue over months is now the trend, and money from renewals the renewal revenue;
  - "remove the monthly plan from sale", "take down the quarterly plan";
  - a new plan's price after its length ("3 months 4000") and plans in weeks.

- **Found in live checks after the fresh set's last score**, so measured only on my own sets (not the fresh set):
  - "who hasnt paid" (no apostrophe) planned *sending reminders*, and "show me who hasnt paid this month" listed payments received. A missing apostrophe is now read as one, everywhere ("hasnt", "didnt", "dont", "cant").
  - The trained tier no longer guesses a question into a change. It offers the close look-ups instead, as with the overrule guard above.
  - "rahul hasnt paid yet" planned recording a payment for a member called "rahul hasn't". It is now what Rahul owes.
  - "has anyone paid today" recorded a payment for "has anyone"; "nobody has paid today" one for "nobody". They now list the day's payments.
  - "kisne pay nahi kiya is mahine" is now who hasn't paid.
  - The activation setting reads "as soon as they are created", not "it is".

**A fresh sealed set, spoken** (`scripts/data/jarvis-heldout-3.json`):
- The local model wrote it as a speech recogniser would: lower case, no punctuation, fillers, half sentences and rambling, about a quarter in Hinglish.
- 920 requests, after dropping 3 that were in the earlier sets.
- Scored once on the code before this change and once after. Only the totals were read.

| Fresh spoken set (920) | Right | Wrong action | Missed |
|---|---|---|---|
| No model, before | 459 (49.9%) | 252 (27.4%) | 209 (22.7%) |
| No model, after | **489 (53.2%)** | **244 (26.5%)** | 187 (20.3%) |
| With the local model, before | 536 (58.3%) | 300 (32.6%) | 84 (9.1%) |
| With the local model, after | **551 (59.9%)** | **289 (31.4%)** | 80 (8.7%) |

| Suite | Result |
|---|---|
| Backend, full | 2,250 passed, 0 failed, 14 skipped (2,264) |
| `jarvis.test.js` + `jarvis2.test.js` | 93/93 (3 new) |
| `frontend/e2e/jarvis.spec.js` | 12/12 (2.1 min); frontend unchanged |
| Practice half of the benchmark | 95.3% → **95.4%**; 4 sentences now pass, 1 that passed now fails |
| Planner eval: core / unseen / batch 6 | 95/95 / 185/186 / 41/45 (unchanged) |

What this shows, honestly:
- **A real gain on wording nobody on Jarvis wrote:** 30 more right and 8 fewer wrong out of 920 with no model; 15 more right and 11 fewer wrong with it.
- **A caveat:** the learned sentences and the fresh set were written by the same local model, in different styles (typed, then spoken). Some of the gain may be the model's habits, not owners'. The cross-validation shows the same size of gain between its two typed sets.
- **Still far from my own wording** (95% on the practice half). About a third of the fresh set's sentences are wrong or missed. Some are the generator's own label mistakes; the rest are the work that remains. All three model-written sets are now used.

### Earlier: overlapping actions merged or separated, scored on a fresh sealed set

What changed:
- **Merged:** *Payment collection* was the same list as Pending payments, and *Win-back* the same as Members who stopped coming. Each is now one action, which keeps the extra parts: how old the debts are, and the come-back follow-up. Old ids still resolve (`MERGED` in registry.js). The registry has 75 actions.
- **Separated:** the briefing, attendance check-up and trainer review are now described as the full report, and today's worklist, the one-line summary and the collection rate as what they each are.
- **Rule gaps the merge exposed on the practice half:**
  - "pull up all members that are inactive" was read as a member called "all members";
  - "new sign ups", "what did we collect yesterday", "are any trainers missing today", "evaluate our trainers" and "how many enquiries became members" were not understood;
  - "Did you mean" is now measured from the best reading that can be offered. A change ranked first no longer pushes the look-ups out.

| Suite | Result |
|---|---|
| Backend, full | 2,247 passed, 0 failed, 14 skipped (2,261) |
| `jarvis.test.js` + `jarvis2.test.js` | 90/90 (2 new) |
| Frontend unit / build / bundle | 313/313; built; all budgets met |
| `frontend/e2e/jarvis.spec.js` | 12/12 (1.8 min) |
| Practice half of the benchmark | 94.6% → **95.3%**; wrong 3.1% → 2.5%. 53 sentences now pass, 20 that passed now fail (mostly misspellings at the trained tier's threshold) |
| Planner eval: core / unseen / batch 6 (rules + trained tier) | 95/95 / 185/186 / 41/45 (batch 6 was 40/45) |

**A fresh sealed set** (`scripts/data/jarvis-heldout-2.json`, written by the local model with another seed):
- 902 requests, after dropping 41 sentences that were also in the first set.
- Scored once on the code before this change and once after. Only totals and per-action counts were read.
- The scorer counts a merged action's old id as the action it was merged into, the same way both times. The strict line counts it only as itself.

| Fresh sealed set (902) | Right | Strict | Wrong action | Missed |
|---|---|---|---|---|
| No model, before | 372 (41.2%) | 365 (40.5%) | 254 (28.2%) | 276 (30.6%) |
| No model, after | 374 (41.5%) | 367 (40.7%) | 251 (27.8%) | 277 (30.7%) |
| With the local model, before | 435 (48.2%) | 425 (47.1%) | 311 (34.5%) | 156 (17.3%) |
| With the local model, after | 439 (48.7%) | 428 (47.5%) | 315 (34.9%) | 148 (16.4%) |

What this shows, honestly:
- **The merge didn't move the sealed score in any way that matters:** 2 and 4 more right out of 902, within noise. It is a cleaner design (one name for one answer, nothing for the model to split its choice over), and it lifted the practice half. It is not a measured gain on a stranger's wording.
- **The reports are still the weakest:** the briefing, trainer review, attendance check-up and monthly review score 0 or 1 out of 11–13. Their generated sentences mostly ask one of the questions the report contains ("whose visits are falling?"). Jarvis answers those with the single action, which is a useful answer but a different label. The new descriptions didn't change how the model picks.
- **Two model-written sets now agree:** about 41–43% with no model and 48–50% with it, against 70–80% on my own wording. Real owners' sentences are the test that remains.

### Earlier: straight answers, real numbers in talk, writing, and a model-written sealed set

| Suite | Result |
|---|---|
| Backend, full (`cd backend && npm test`) | 2,245 passed, 0 failed, 14 skipped (2,259) |
| `jarvis.test.js` + `jarvis2.test.js` | 88/88 (8 new tests) |
| Frontend unit (`npx vitest run`) | 313/313 |
| Build + bundle budgets | all met; initial JS 92.7/95 kB, initial CSS 20.8/21 kB, largest route 47.9/50 kB |
| `frontend/e2e/jarvis.spec.js` (desktop, Chrome) | 12/12 (2.3 min) |
| Benchmark dev half (rules + trained tier) | 94.6%, same as before, with 0 new failures against the previous code |
| Planner eval, core (rules + trained tier) | 95/95 |

**A second sealed set, not in my words** (`backend/scripts/jarvis-heldout.js`, data in `scripts/data/jarvis-heldout.json`):
- The local model (qwen3:4b-instruct) wrote 938 requests, about 12 for each of 77 actions. It worked only from each action's title, description and one example, with about a quarter in Hinglish.
- It was scored once on the code before this pass and once after. Only the totals and the per-action counts were read; the failing sentences were never looked at.
- A spot check of 40 random items found about 12 garbled or ambiguous labels, so a perfect reader would score about 70–75%, not 100%.

| Model-written sealed set (938) | Right | Wrong action | Missed |
|---|---|---|---|
| No model, before | 396 (42.2%) | 265 (28.3%) | 277 (29.5%) |
| No model, after | 407 (43.4%) | 259 (27.6%) | 272 (29.0%) |
| With the local model, before | 458 (48.8%) | 328 (35.0%) | 152 (16.2%) |
| With the local model, after | 467 (49.8%) | 315 (33.6%) | 156 (16.6%) |

What this shows, honestly:
- **On wording someone else wrote, Jarvis picks the right action about half the time.** That is much lower than the 70% on my own sealed half. The gap is the honest measure of how far my phrasing is from a stranger's.
- **This pass moved it only about one point.** The work went mostly into what the answers say, which this score doesn't measure: "did Aman pay" counted as right before, when it opened the whole profile, and counts the same now that it answers "Yes. Aman paid ₹1,200 this month, last on 3 Dec by UPI.".
- **The weakest actions are near-duplicates:** the Payment collection workflow against Pending payments, and the Attendance monitoring workflow against Declining attendance. The model's sentences for one read naturally as the other. Separating or merging those actions would do more than more phrasings.
- **The set is now used.** The next honest score needs a fresh set (`gen --out` with another seed), scored before any fix.

**Checked live** (local test gym, typed through `/api/jarvis/chat`):
- "how's the gym doing" → "Looking good. ₹1,37,975 collected this month. 5 active members, 2 ending this week. 87 visits in the last 7 days, up 12%."
- "what should i focus on today" → "One thing today: chase 5 renewals, starting with Ritika (ends 16 Dec) and Kavya (ends 17 Dec)."
- "which trainer has the most clients" → "Arjun Mehta has the most: 9 active clients, 18% of the 50 limit. Next is Kavya Iyer with 8."
- "what do you think about my collections" → "No money collected today yet. This month so far: ₹1,37,975 from 25 payments."
- "message them about the new batch timings" → asks for the words; the reply became the message preview, word for word, and "cancel" sent nothing.
- "write a short pep talk for my staff meeting based on how we are doing this month" → a pep talk using the real figures (12% more visits, 2 memberships ending). "give me an instagram caption for our new zumba batch" → a caption with [time] and [day] placeholders and no figures.
- Earlier drafts went wrong three ways, each fixed and checked again live:
  - the model recited figures into a caption, and copied a member count from the prompt's own example (now: figures one per line, used only when needed, none for a caption);
  - "money in the 12 days before this month: ₹0" became "no money collected" in a pep talk (now: dated, and against the whole of last month; it now says collections are flat against November, which is true of the seed);
  - "what is creatine" was sent the totals it had no use for (now: they are read only for a question about the owner's own gym or business).
- Not heard: the voice (no audio in the pane).

### Earlier: knows the app, learns, an open conversation, and a 6,200-request benchmark

| Suite | Result |
|---|---|
| Backend, full (`cd backend && npm test`) | 2,237 passed, 0 failed, 14 skipped (2,251) |
| `jarvis.test.js` + `jarvis2.test.js` | 80/80 |
| Frontend unit (`npx vitest run`) | 311/313 with the backend suite and the model running on the same machine; the two failures were the Google-button file timing out, which passes 4/4 alone (it has nothing to do with Jarvis) |
| `jarvisMode.test.jsx` + Jarvis unit tests | 20/20 |
| Build + bundle budgets | all met; initial JS 92.7/95 kB, initial CSS 20.8/21 kB, largest route 47.9/50 kB |
| `frontend/e2e/jarvis.spec.js` (desktop, Chrome) | 12/12 (2.0 min) |
| Planner eval, core / batches 1–5 / batch 6 (rules + trained tier) | 95/95 / 185/186 / 40/45 |

**The benchmark** (`backend/scripts/jarvis-bench.js`, patterns in `bench.js`): 261 phrasing patterns, written in their own words with their own names and amounts. They expand into 6,210 requests, with noise: no punctuation, fillers, one typo, a trailing "jarvis". The split is by pattern. The dev half (4,701 requests) is also training data for the trained tier. The test half (1,509) is sealed: it was scored once before any fix and once after, and nothing was tuned on it.

| Sealed test half | Right | Wrong action | Missed | Right action, wrong detail |
|---|---|---|---|---|
| Rules + trained tier, before | 951 (63.0%) | 231 (15.3%) | 264 | 63 |
| Rules + trained tier, after | 1,058 (70.1%) | 195 (12.9%) | 205 | 51 |
| With the local model as fallback (`--hybrid`, qwen3:4b-instruct), after | 1,200 (79.5%) | 203 (13.5%) | 55 | 51 |

What this does and doesn't show:
- **On the dev half Jarvis went from 69.4% to 94.6%.** Most of that is learning those phrasings, so it is not a measure of quality. The sealed half is: about 70% of phrasings it has never seen, with no model, and 79.5% with the local model. A whole unseen phrasing of an intent can still fail every time (several intents score 0% on the sealed half for that reason).
- **Wrong is counted apart from missed.** A miss asks again. A wrong action is a read of the wrong thing, or a change that stops at Confirm. Among the dev half's 4,701 requests, 21 planned a wrong *change* after the fixes, all still stopped at Confirm.
- **Not given to the model as a before/after:** the hybrid run was scored once, after the fixes.
- **One author.** The benchmark, the training text and the fixes were written by the same hand. Real owners' words are the next honest test, and per-owner learning is how Jarvis adapts to them.
- **One regression in the older sets.** In batches 1–5, "kabir is continuing for one more month, took cash" now scores 0.393 against the 0.40 bar and isn't acted on (it was before). It was left alone rather than fixed by tuning on that set.

**Checked live in the browser pane** (local test gym, typed):
- "how do I add a trainer?" → the app guide's answer.
- "when I say collection, I mean pending payments" → Learned. Then "collection" → pending payments.
- "remember that we open at 6 am" → Noted.
- "what have you learned" → 1 phrase and 1 note.
- *What Jarvis has learned* lists both; Forget removed the note (DELETE 200). No console errors.
- Not heard: the voice (no audio in the pane, no ElevenLabs key on the test API).

### Earlier: smarter reading, talk, and a voice that flows

| Suite | Result |
|---|---|
| Backend, full (`cd backend && npm test`) | 2,230 passed, 0 failed, 14 skipped (2,244) |
| `jarvis.test.js` + `jarvis2.test.js` | 73/73 |
| Planner eval, labelled core | rules + trained tier 95/95 |
| Batches 1–5 (all now tuned on, so **not** an honest score) | 186/186 |
| **Batch 6, sealed, scored once as the honest number** | **40/45 (88.9%)**, up from 35/45 before this pass; without near-copies of training text 30/35, up from 27/37 |
| Batch 5, before fixing anything from it | 25/43; after: 43/43 |
| Frontend unit (`npx vitest run`) | 309/309 (two Google-button tests timed out while the backend suite ran on the same machine; that file alone passes 4/4) |
| Build + bundle budgets | all met; initial JS 92.7/95 kB, initial CSS 20.8/21 kB |
| `frontend/e2e/jarvis.spec.js` (desktop, Chrome) | 12/12 (2.5 min) |

What changed in reading:
- **Long requests are read part by part.** A part nobody understood is said back instead of dropped. Example: "show today's revenue and tell me a joke" shows the revenue and says the rest wasn't understood.
- **Typos and mishearings are fixed, and the fix is said back:**
  - "pendng paymnts", "chek in amit" and "frezze neha";
  - "chicken priya" → check in Priya; "spending payments" → pending payments.
  - Names are never "corrected": tested on "rahul sharma", "kamal" and "kabir".
- **Hindi amounts and payment sentences:** "do hazaar", "dedh hazaar", "saadhe teen hazaar"; "rahul ne do hazaar cash diye" records ₹2,000 cash from Rahul.
- **Devanagari**, spelt the way owners type it: "आज कितने लोग आए" → today's attendance.

Talk (tested in `jarvis2.test.js`, and by typing on the local test gym):
- Small talk works, aware of the time and the owner's name.
- Gym advice comes with an offer, and "yes" runs it. Example: "how do I get more members?" → advice, then "yes" → open enquiries.
- General questions go to the local model, labelled as not from the gym's data. The model is sent only the owner's words.

Voice, measured:
- **Streaming premium voice, in the browser pane.** A fake voice service sent a 1.3 MB MP3 in 16 KB pieces, 120 ms apart (about 10 s for the whole file). Playback started **0.27 s** in; before, Jarvis waited for the whole clip. On the server side, a test checks the first piece arrives in under 300 ms while the clip takes over 550 ms.
- **Spoken text.** One utterance per reply where the voice allows it; it was one per sentence before. Recorded in the pane: "who expires this week" → one utterance, "2 memberships end in the next 7 days: Ritika Jain and Kavya Menon."
- **The local model.**
  - Planning: the first call after loading takes 5.4 s, then about 0.7 s, on the RTX 4050. Jarvis now loads it when it opens (`/jarvis/warm` → 202, seen in the pane).
  - Talk: `qwen3:4b` is a reasoning model. Even with thinking off it reasons first, taking 2–25 s per answer, and two of six test questions got no answer within the limit. A non-thinking chat model is the fix (JARVIS_SETUP.md §2b). It was not downloaded without asking.
- **Not verified here:** how it actually sounds.
  - The pane has no speakers I can hear, and only Windows' old voices; the ElevenLabs key isn't set on the test API.
  - The "one moment" cue and the faster turn-taking are covered by unit tests with a fake recogniser and speaker, not by a person talking.

### Earlier: after the trained tier and the hearing work

| Suite | Result |
|---|---|
| Backend, full (`cd backend && node --test`) | 2,222 passed, 0 failed, 14 skipped (2,236) |
| `jarvis.test.js` + `jarvis2.test.js` | 65/65 (33 + 32; 7 new) |
| Planner eval, labelled core | rules 95/95; rules + trained tier 95/95 |
| Frontend unit (`npx vitest run`) | 305/305 (31 files; 2 new) |
| Build + bundle budgets | all met; initial JS 92.7/95 kB, initial CSS 20.8/21 kB (unchanged) |
| `frontend/e2e/jarvis.spec.js` (desktop, Chrome) | 12/12 (57 s). The direct check-in test still runs straight away: the rules plan it, so it is not a guess |
| In the browser (local test gym, typed) | "trainer stuff" → "Did you mean this?"; "tell me about reetika" → Ritika Jain; "iss mahine ki kamai kitni hai" → this month's revenue; "log a visit for gaurav" → waited for Confirm (cancelled, nothing changed) |

Earlier runs (2026-12-11):

| Suite | Result |
|---|---|
| Backend, full (`cd backend && node --test`) | 2,208 passed, 2 failed, 14 skipped (2,224). The two failures were timing checks (`demoSystem` concurrent start, `foodBenchmarkGate` p95) while the model eval ran on the same machine; both files re-run alone: 40/40 |
| `backend/test/jarvis.test.js` (Jarvis 1) | 33/33 |
| `backend/test/jarvis2.test.js` (Jarvis 2.0) | 20/20, then 25/25 with Jarvis mode and the voice (Jarvis 1 + 2 together: 58/58) |
| Planner eval (`npm run eval:jarvis`) | rules 95/95 (100%), p95 3 ms |
| Planner eval with a real local model (Ollama `qwen3:4b`, see below) | rules first, model as fallback: 95/95 labelled, 46/51 unseen |
| Frontend unit (`cd frontend && npx vitest run`) | 293/293, then 303/303 (31 files) with Jarvis mode |
| Build + bundle budgets (`npm run build && npm run check:bundle`) | all met; initial JS 92.7/95 kB, initial CSS 20.8/21 kB, largest route chunk 47.9/50 kB |
| `frontend/e2e/jarvis.spec.js` (desktop, Chrome) | 12/12, before and after Jarvis mode (the conversation-mode test became the Jarvis-mode test) |
| After Jarvis mode: jarvis + a11y (WCAG 2.2 AA, owner and client screens) + layout width + responsive (320–1440 px, tap targets) + dialogs + error states | 115/115 (6.6 min) |
| Full desktop e2e (`npx playwright test --project=desktop`, Chrome, ports 4310/4311) | 143/143 passed (5.6 min), before Jarvis mode; not re-run in full after it (the suites that touch the owner workspace's layout, dialogs and accessibility were, above) |

## The trained tier and better hearing (2026-12-12)

The owner said Jarvis still wasn't good, and asked for better hearing and a smarter Jarvis, trained on whatever data it takes. Production runs on Vercel and can't reach a model on a laptop, and the budget is ₹0. So the new brain is a small intent model trained inside the backend: no service, no key, no download. It sits between the rules and the optional local model:

1. **Rules** (unchanged first pass). A clean plan from the rules still wins, unless the rules planned one look-up and the trained tier is sure of something else by a clear margin (score ≥ 0.6 and 0.15 ahead). A rule's write is never swapped this way.
2. **Second readings through the same rules:** the sentence in plain English (Hinglish and texting shorthand, `hinglish.js`), and the recogniser's other guesses (voice only). A sentence that looks Hinglish is read in English first.
3. **The trained tier** (`intent.js`, data in `training.js`). 493 patterns over 80 labels expand to 9,183 example sentences: every registry action, two common chains (find who owes and remind them; find who is expiring and remind them), and a "not something Jarvis does" class. The patterns include Hinglish, shorthand and spoken phrasing. Features are stemmed words, word pairs and letter triples, so typos still land. It fills names, amounts, methods, days, plans and reasons from the sentence, and a word it doesn't know becomes a name.
4. **The optional local model** (unchanged), then **"did you mean"**: up to three close readings, only look-ups, never one that needs a name the owner didn't say. Otherwise a plain "that's outside what I do".

Any change the trained tier proposes is marked as a guess and always waits for Confirm. That holds even for actions that normally run at once, like a check-in.

### Scores (no model; `npm run eval:jarvis -- --brain rules|trained --set …`)

The honest numbers are the **first runs**, before anything was fixed from them:

| Set | Cases | Rules alone | Rules + trained tier, first run |
|---|---|---|---|
| Batch 3 (written before the training data) | 58 | 25 | 51 (87.9%) |
| Batch 3, cases with no near-copy in the training data | 37 | 16 | 31 |
| **Batch 4 (written after batch 3's scores, never tuned on before this run)** | **34** | **16** | **25 (73.5%)** |
| Batch 4, cases with no near-copy in the training data | 26 | 9 | 16 |

**What to expect on new wording: about 3 in 4 understood, against about 1 in 2 for the rules alone.** Batch 4 is the best guide. The rest get "did you mean" choices or a plain "I can't". The first run's 25 counts two batch-4 labels corrected after scoring, both my labelling mistakes, and the report says which. With the original labels it was 24.

Batch 3 overstates the gain. I wrote the training patterns straight after batch 3, so 21 of its 58 cases have a near-copy in the training data. The eval now flags those itself: the nearest training sentence scores ≥ 0.8 and carries the same label. It reports the score with and without them. Batch 3 also exposed two rule bugs, both fixed:
- "help me …" read as the help request;
- "how much did we spend on electricity" read as revenue.

After fixing every miss in every set (each fix a general rule or pattern, not a copy of the test sentence):

| Set | Cases | Rules alone | Rules + trained tier |
|---|---|---|---|
| Labelled core | 95 | 95 | 95 |
| Batches 1–2 | 51 | 37 | 51 |
| Batch 3 | 58 | 33 | 58 |
| Batch 4 | 34 | 25 | 34 |

These are tuning scores now, not test scores: every set has been used to fix misses. The next honest number needs wording nobody here wrote. Real owners' requests are the best source.

Speed: p50 4–5 ms, p95 8–20 ms per request on the development laptop. The model builds on the first request that needs it: about 0.3 s alone, about 1 s on a busy machine. That is once per server instance.

What the trained tier is not: it is a classifier with a slot filler, not a language model. It can't follow a new multi-step instruction it has no label for. It plans one action, or one of the two chains, and leaves anything longer to the rules or the local model.

### Hearing

- **The recogniser's other guesses.** Jarvis mode and the mic button ask for 4 guesses instead of 1. If the best guess missed "Jarvis" and another caught it, Jarvis wakes. The other guesses go to the server, which uses the first one the rules understand and says "I took that as …". Typed text never uses them.
- **Near misses of "Jarvis"** ("jarvus", "garvis", "jarvees"): one letter off, or two when it starts like "jar", and only at the start of what was said. "service", "travel" and "harvest" don't wake it.
- **Names by sound.** "Raul" finds Rahul, and Preeya, Kabeer, Wikram, Bavna and Sreya work the same way; Asha and Usha stay apart. The server tries this only when the normal search finds nobody. It compares against the gym's own members, read once per request through the same members route. Checked in the browser: "tell me about reetika" opened Ritika Jain.
- **A cleaner microphone where the browser allows it** (Chrome and Edge on a computer): an echo-cancelled, noise-suppressed track for Jarvis mode, so it hears the owner over music and not its own voice. Phones keep the plain microphone. If the browser refuses the track, Jarvis drops it for the session.
- **Hints for the gym's own words** ("renew", "UPI", "PhonePe", "freeze"…) through the browser's contextual biasing, where supported. Only fixed words, never member names. If the browser refuses the hints, Jarvis drops them for the session.

Not tested on a real microphone in this pass: the tests drive a fake recogniser. The cleaner track and the hints depend on the browser version. Both are detected and dropped when absent, so they can't break hearing, but their benefit is unmeasured.

### Tests added

- `backend/test/jarvis2.test.js` (7 new):
  - the training data is deterministic and every label is a real action;
  - the core set stays 95/95 with the trained tier on, with floors for batches 1–4;
  - slots come from the sentence;
  - out-of-scope requests get no plan;
  - the Hinglish readings;
  - sound-alike names, and different names kept apart;
  - through the chat route:
    - a guessed payment and a guessed check-in wait for Confirm, and nothing is written until then (checked in the database);
    - the audit records the trained tier;
    - a misheard name is found by sound;
    - voice alternatives are used, typed ones ignored;
    - "did you mean" offers only look-ups the rules understand;
    - a vague write ("members stuff") is never planned.
- `frontend/test/jarvisMode.test.jsx` (2 new):
  - near misses of the wake word, and words that must not wake it;
  - a second guess that heard "Jarvis" wakes it, and the other guesses reach the server.

## What the master prompt asked to be covered, and where

| Requirement | Test(s) |
|---|---|
| Every action / module / risk level | `registry 2.0: every action is complete…` (fields, risk, L3 confirms, pages exist on both sides); the matrix is generated from the same registry |
| Missing parameters | J1: `renew: missing payment is asked for, the answer continues the request`; J2: an invalid email is asked about instead of saved |
| Invalid names | J1: `cross-gym: names, lists and pronouns never reach another gym` (another gym's member's name is not found); `parser: honest about what it cannot do` |
| Ambiguous and duplicate members | J1: `two members with the same name: Jarvis asks, and the tapped option picks exactly that one`; `duplicate member: an existing email is refused before anything is written` |
| Workflows | renewal desk → keep paid → remind (only the paid member gets a message; gym B untouched); briefing and monthly review are reports that write nothing |
| Context | `follow-up in a real conversation`; planner follow-up units (no follow-up without context; writes never repeated) |
| Confirm / cancel / idempotency | Jarvis 1: confirm once under concurrency, expiry, cancel, other gym; Jarvis 2: plan create needs the tap, nothing before it |
| Failed requests | Jarvis 1: refused overpayment writes no rows; daily cap refuses with a reason |
| Failure mid-plan | J1: `a failed write stops the writes after it`. (The "could not confirm it saved" path for an unverified write has no dedicated test.) |
| Undo | check-in (J1); enquiry stage, plan create (archives), member phone (J2) — each checked in the stored record |
| Isolation | J1: cross-gym runs, undo, trainer roster; J2: stop from gym B → 404, renewal desk ignores gym B, gym B has its own daily cap, trainer_id from gym B → 422 |
| Unauthorised access | J1: non-owners refused (403, never 401); J2: a coach cannot reassign (403), members never reach the route |
| LLM failure | `model: unreachable model falls back to the rules and says so` |
| LLM safety | `model: Ollama gets a JSON schema limited to this person's actions…`: a refund and a fake `sql.run` from the model are dropped |
| Stop | waiting run → cancelled, can't be confirmed after, finished → 409, other gym → 404 |
| Parallel reads | both steps `parallel`, both audited |
| Estimates vs actual | at-risk labelled estimate; collection labelled actual with the real owed amount |
| Route hardening | trainer_id (gym, role, active, owner-only, audit, null), money on the gym's day (01:00 IST counts today) |
| Voice failure | UI: mic-permission, site-policy and no-speech messages (J1 e2e covers the switched-off and text-fallback paths) |
| Voice settings | e2e: the Voice sheet says where audio goes and shows the Jarvis mode switch |
| Spoken answers to questions | J2 `dialogue: the add-member conversation from the owner's screenshots, spoken` replays the owner's real conversation: "His name is." is asked again; spoken digits and email; a 15-digit number queried; "I don't know his email" explained; "Yeah, sure" re-asked with the choices. The preview is checked, and nothing is written before Confirm. `dialogue: "keep it"…`: one answer fills name, phone and email |
| Premium voice | J2 `voice: ElevenLabs…` with a stubbed ElevenLabs: key only in the header and never in `/status`; voice and model as configured; an unknown voice id ignored; 401 → 503 `tts_bad_key`; per-gym daily cap → 429 |
| Jarvis mode | vitest `jarvisMode.test.jsx`, with a fake recogniser: wake word and mishearings; chatter ignored; "Jarvis" alone waits; follow-up answer without the name; its own voice ignored while it talks; "Jarvis, stop"; barge-in with a new request; "go to sleep" sends nothing; a blocked mic turns it off with a fix. e2e: switch on, chatter ignored, an answer in the panel, "open payments" moves to the Manager Portal and keeps listening, the history tags the turns, "go to sleep" turns it off and frees the mic |
| Voice choice | vitest `jarvisSpeech.test.js`: natural voices first, Windows' robotic voices and novelty voices last, non-English dropped; a reply is spoken as its first sentence, then the rest |
| Browser compatibility | e2e on Chrome (and Edge in J1); no sideways scroll 320–1440 px; Firefox has no speech recognition, so the page offers typing (documented) |

## Local model

With the owner's OK, Ollama 0.40 and `qwen3:4b` (2.5 GB, 4-bit) were installed on the development laptop (RTX 4050, 6 GB) and the planner was scored against it. Two sets, both in `backend/src/services/jarvis/evalset.js`:

- **labelled (95)**: the requests the rules were built and tested against. A test keeps the rules at 100% on it.
- **unseen (51)**: phrasings the rules were not written for, including slang, Hinglish, indirect requests, and five things Jarvis cannot do (which must plan nothing). Written in two batches: 29 from the first round, and 22 (batch 2) written before the second round of rule fixes.

| Planner | labelled 95 | unseen 51 | latency (unseen) |
|---|---|---|---|
| rules only (the default) | 95 (100%) | 31 (61%) | p95 3 ms |
| model only (`JARVIS_LLM_MODE=primary`) | 75 (79%) | 43 (84%) | p50 0.9 s, p95 1.7 s |
| **rules, then the model when they don't understand (`fallback`)** | **95 (100%)**, model asked 0 times | **46 (90%)**, model asked 15 times | p50 1 ms, p95 1.5 s, max 1.9 s |

The first call after the model loads takes a few seconds (up to 30 s the very first time after a download); after that it stays loaded for 5 minutes, or as long as `OLLAMA_KEEP_ALIVE` says.

### Round 1: what the first scores changed
- The model's context window is set to 8,192 tokens. Ollama's default of 4,096 would cut the start of the ~4k-token prompt.
- The prompt tells the model to plan nothing rather than substitute an action, and to prefer a workflow for overviews and reviews. Labelled-set accuracy went from 70 to 73 (of 89 at the time).
- The rules now refuse "erase X from the system", "after costs", "margins" and "net income" (they had answered "how much did we make after costs" with plain revenue).
- A reminder with nobody worked out, in a sentence that clearly said who, gets a model try in fallback mode instead of only "who should I remind?".

### Round 2: the five fallback misses
In round 1, fallback mode missed five unseen requests. Fixing the rules against those sentences would have turned the unseen set into a second labelled set, so the order was:

1. **Batch 2 was written first**: 22 new phrasings, mostly different words for the same five requests, plus a few others. It was scored before any fix: rules 7/22, fallback 11/22.
2. **The five sentences (plus "after costs", fixed in round 1) moved to the labelled set**, where a test now holds the rules to them.
3. **The rules were fixed as patterns, not sentences**:
   - "give kabir another 3 months, he paid cash" is a renewal for 3 months paid in cash, not a payment. "N more / another / extra months, quarter or year" after give, add or get is a renewal; free days for a closure stay an extension. ", he paid cash" is no longer split off as a second request.
   - "how did we do last month money wise" / "financially" opens the finance report for that range.
   - Leads that have not been called, contacted or followed up yet are the due list, not every lead (and not the "contacted" stage).
   - Trainers, coaches or staff who didn't turn up, show up or come in is staff attendance, unless the sentence is about their clients.
   - "the guys / folks / clients whose plans end tomorrow" is a group, so a reminder to them finds them first.
4. **Batch 2 was scored again**: rules 13/22, fallback 17/22.

One label changed, and it raised the scores, so it is called out here: "how did we do last month money wise" and the two batch-2 sentences like it were labelled *revenue* when written. They are now labelled *finance report*, because "how did we do" asks how the month went, and the report has the total plus refunds, dues and the split by plan. The model had picked the report every time.

I wrote batch 2 myself, after seeing the five misses. It catches a fix that only matches one sentence, but it is not an independent test. The independent test is real owners' wording.

### What still misses
In fallback mode, 5 of the 51 unseen requests, all from batch 2:
- "sign asha up for another quarter, card payment" lists payments: "payment" wins over the renewal.
- "who should I call back today from the enquiries" is refused as a phone call, so the model is never asked.
- "message everyone whose plan finishes in the next 3 days to renew": "finishes" is not an expiry word to the rules.
- "nudge members expiring tomorrow" shows the list but sends nothing: "nudge" is not a reminder word.
- "what does revenue look like over the last 6 months" gives one total instead of the month-by-month trend.

These are left for the same reason as before: fixing them needs a batch 3 written first.

Alone, the model still answers workflow requests with a single read, and still substitutes for things Jarvis can't do ("what is our profit" → the finance report, "send a whatsapp to Rahul" → an in-app reminder). In fallback mode the rules refuse those before the model is asked, which is why fallback is the only recommended mode.

Run it yourself: `cd backend`, set `JARVIS_LLM_PROVIDER=ollama JARVIS_LLM_MODEL=qwen3:4b JARVIS_LLM_TIMEOUT_MS=30000`, then `node scripts/jarvis-eval.js --brain hybrid --set all` (or `--brain model`, `--brain rules`; `--set core|unseen|all`).

## Not covered by automated tests (and why)

- **A real local model in CI.** CI has no model. The model path is tested with a stubbed Ollama response; the real-model numbers above are from a manual run on the laptop.
- **Real microphone audio.** Headless browsers have no microphone, and the Claude browser pane blocks it. Jarvis mode was driven by a scripted recogniser in vitest, in Playwright and in the dev browser, which exercises everything after speech becomes text. Untested:
  - how well Chrome's or Edge's own recogniser hears "Jarvis" in a noisy gym;
  - the push-to-talk silence detection.

  Both need a person in a real browser.
- **ElevenLabs for real.** No key was available, so the provider was tested against a stubbed API with the documented request shape (`xi-api-key` header, `/v1/text-to-speech/{voice}`, `model_id`, `voice_settings`). The first real call happens when the owner adds a key.
- **Postgres.** The Jarvis tests ran on SQLite. Their database helper supports Postgres through `TEST_DATABASE_URL`, but CI runs only a few named files on Postgres and these were not run on Postgres in this session. Jarvis SQL uses portable statements with explicit `org_id` filters.
- **Visual baselines.** 14 screens were already stale on `main`; not regenerated here (see JARVIS_2_ROADMAP.md).
