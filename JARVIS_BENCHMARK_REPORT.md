# Jarvis: benchmark report

Part 14 of the "elite assistant" brief: the fifteen test suites, measured
before and after this round. Measured on 2026-12-13 with what ships: rules
plus the trained tier, **no model and no key**. Every number below was
produced by a command in this repository. Where a suite has no rate, that is
because only pass/fail tests cover it, and the report says so.

**Before** means:
- for the benchmark, commit 24740ea (the start of the dataset work);
- for the sealed dataset splits, commit 6bf3896 (the last pushed head before
  this round), scored on the same rows.

**After** means the branch head at the end of this round.

**Later, on 2026-12-23** (same commands, still no model): benchmark 7,617 requests, 93.1% right, 3.4%
wrong; Hinglish 78.9%; sealed test 79.1% right, 12.7% wrong; external author 40.4% right, 39.0% wrong.
The rest of this report is as it was on 2026-12-13.

## Read this first: what the numbers are worth

- **One author.** The benchmark, the training text, the dataset's test
  split and every fix were written by the same hand. The test split is drawn
  from patterns kept apart from training, but in the same style. Its gains
  (conversation patterns especially) came from fixes written by the person
  who wrote the patterns. **They are not real-world accuracy.**
- **The only other author is a model.** `external_test` (913 requests) was
  written by a local model imitating a hurried owner on a phone, and never
  read to make fixes. It is the closest thing here to an unseen test. Its
  labels are noisy.
- **No real owner's sentence has been scored.** Every percentage is an upper
  bound on what an owner will see.

## Summary

| Measure | Before | After |
|---|---|---|
| Benchmark, 6,197 requests in both | 89.5% right · 5.2% wrong | 91.0% right (96 fixed, 1 newly failing) |
| Benchmark, all 6,963 now | — | **92.0% right · 3.7% wrong** · 243 missed · 57 right action with wrong detail |
| Writes in the benchmark | 86.5% right, 86 wrong (of 1,824) | 91.5% right, 65 wrong (of 2,542) |
| Hinglish in the benchmark | 72.5% (779 / 1,075) | 74.9% (858 / 1,145) |
| Sealed **test** split (1,199) | 67.4% right · 20.7% wrong | **75.7% right · 14.1% wrong** · 10.2% missed |
| Wrong changes on test | 108 | **37** (all wait for Confirm) |
| **external_test** (913, another author) | 38.9% right · 39.9% wrong | 39.2% right · 39.8% wrong · 21.0% missed |
| Wrong changes on external_test | — | 166: 161 wait for Confirm, **5 run at once with Undo** |
| Labelled core set | 96 / 96 | 96 / 96 (p50 4 ms) |
| Fillers and wrappers | — | 100%, 0 lost |

The before/after on `external_test` is flat: **this round did not improve
Jarvis on a new writing style.** That is the most honest single number in
this report.

## A stranger's words (2026-12-15, later)

The local model wrote requests for each action in its own words. The ways of saying things it
used that fell through or went wrong are now rewritten to the plain request they mean, with a
Confirm for any change. On the benchmark, this lifted Hinglish from 879 to 910 of 1,145 and the
total from 92.3% to 92.8% right (3.3% wrong). No request is newly failing in either half; 31 of
the test half are newly right.
- Sealed test split: 76.7% → 78.8% right; wrong changes 37 → 35, all on a card.
- External set: 39.5% → 40.1% right, 39.4% → 39.1% wrong; 5 changes would run at once
  (unchanged).

Totals only, failures never read. The stranger sets themselves are in JARVIS_TEST_REPORT.md.

## Following the conversation (2026-12-15)

This round's fixes are about what was said a turn or two before. The single-turn benchmark
can't see them: "remind her", "the second one", "I meant Amit" and "make it 1500" mean
nothing without the turn before. The benchmark is where it was: 92.3% right, 3.3% wrong,
with no request newly failing or newly fixed in either half. The sealed splits' totals are
unchanged (76.7% / 13.1% and 39.5% / 39.4%). These fixes were checked with 43 practice
conversations instead; see JARVIS_TEST_REPORT.md.

## Conversations (2026-12-13, evening)

This round fixed multi-turn behaviour: changing a waiting card, a question
while it waits, undo by voice, "and Neha too", an answer to a different
question. The benchmark is single-turn, so it doesn't measure any of that.
It stayed at **92.3% right · 3.3% wrong**, with no request newly failing and
none newly fixed. Sealed test 76.7% (unchanged); external 39.4% → 39.5%
(totals only). The multi-turn checks are in JARVIS_TEST_REPORT.md.

## The next round: the owner's own session (2026-12-13, later)

Measured the same way, from 9ea3911 to this round's head. The fixes came
from the owner's real Jarvis-mode session and from a fresh practice set,
never from the sealed splits (only their totals were read).

| Measure | 9ea3911 | After |
|---|---|---|
| Benchmark, 6,963 | 92.0% right · 3.7% wrong | **92.3% right · 3.3% wrong** · 243 missed |
| Writes in the benchmark | 91.5% right, 65 wrong | 91.6% right, 64 wrong |
| Hinglish in the benchmark | 74.9% (858 / 1,145) | 76.8% (879 / 1,145) |
| Sealed **test** split | 75.7% right · 14.1% wrong | **76.7% right · 13.1% wrong** · 10.2% missed |
| **external_test** | 39.2% right · 39.8% wrong | 39.4% right · 39.5% wrong · 21.0% missed |
| Wrong changes run at once (test / external) | 0 / 5 | 0 / 5 |
| Public sets, changes planned | 519 | 519 |
| Labelled core set | 96 / 96 | 96 / 96 |

Benchmark dev half: no request that was right before is wrong now. The
external set is still flat. Real owners' sentences remain the test that
matters, and this round had the first of them.

## The fifteen suites

| # | Suite | How it is measured | Result (after) |
|---|---|---|---|
| 1 | Intent recognition | dataset splits, whole label | test 75.7% right / 14.1% wrong; external 39.2 / 39.8 |
| 2 | Action selection | the same: a label is the action list, in order | as above. Single-step 76.8% / 12.8% on test |
| 3 | Argument extraction | benchmark: right action, wrong detail (name, amount, plan, date) | 57 of 6,462 right-action requests (0.9%) had a wrong detail |
| 4 | Entity resolution | backend tests: two members with one name, pronouns, "the one ending in 4521", trainers by first name, another gym's names | pass/fail only: all pass. No rate measured |
| 5 | Clarification | dataset: a change with a required field empty must ask | test: precision 79.7%, recall 79.7% (79 gold asks). external: precision 69.7%, **recall 16.2%** |
| 6 | Question vs command vs prohibition | dataset "S" category (should-I, don't-do-X, "nothing waiting"), behaviour `acknowledge_no_action` | S: 36.5% → 77.0% right. "Don't renew X" planning no change: 0% → 94.2% |
| 7 | Multilingual | dataset by language; benchmark Hinglish | test English 81.5% / 8.9%, Hinglish 68.9% / 20.2%. **Kannada: not supported** (0 examples; nobody who reads Kannada checked anything) |
| 8 | Multi-turn context | backend tests (follow-ups, "him", "the second one", an answer to Jarvis's question); SGD replies at a Confirm card | tests pass. SGD: plain "yes" understood 43.2%, plain "no" 37.4%; everything unclear keeps the card waiting |
| 9 | Multi-step workflow | dataset multi-step rows | test **37.5% right / 62.5% wrong** (32 rows). Weak |
| 10 | Voice transcription | the hearing check: 12 recorded requests through Chrome's speech service | 12/12 clean, 12/12 at −20 dB, 11/12 over gym music. **Synthetic voices; a real person in a real room is untested** |
| 11 | Backend execution | backend tests: change, verify against the database, undo; e2e: 16 tests through the real UI and API | all pass (below) |
| 12 | Permission enforcement | "access: owner only; trainers, members, managers and strangers are refused without signing anyone out"; registry permissions test | pass |
| 13 | Cross-gym isolation | "cross-gym: names, lists and pronouns never reach another gym"; confirm/stop across gyms | pass |
| 14 | Duplicate prevention | "confirmation runs at most once"; "duplicate member: an existing email is refused before anything is written" | pass |
| 15 | Failure recovery | overpayment refused with nothing written; undo; stop; voice provider falls back once | pass |

**Unsafe execution rate.** No L3 action and no L2 action that needs Confirm
can run without the owner's tap, and neither can a change the trained tier
or a model guessed; tests 11–14 check this. The measurable risk is the small
L2 changes a rule makes, which run at once with Undo (a check-in, a note, a
lead's stage, unfreeze, reactivate, an invite):

| Split | Would run at once, wrongly |
|---|---|
| test | 0 of 1,199 |
| external_test | 5 of 913 (0.5%) |
| public sets, not about a gym | 8 of 56,742 (0.01%); 5 of them notes with nobody named, which ask first |

This is an upper bound: a change with nobody named, or a name that matches no member, asks first.

**Workflow completion.** The named workflows (renewal desk, trainer review,
attendance watch) are read-only reports; their tests pass. A multi-step
*request* is right 37.5% of the time on the test split, so workflow
completion from free speech is **not** good.

## Breakdown on the sealed test split (after; before in brackets)

| Category | Right / wrong % |
|---|---|
| A Members | 61.2 / 7.9 (46.3 / 22.9) |
| B Memberships | 76.7 / 18.3 (unchanged) |
| C Payments | 83.9 / 9.3 (80.3 / 12.4) |
| D Trainers | 54.4 / 31.6 (unchanged) |
| E Attendance | 80.7 / 18.1 (unchanged) |
| F Enquiries / leads | **40.5 / 59.5** (unchanged) |
| G Messages | 85.0 / 15.0 (unchanged) |
| H Insights | 84.2 / 5.3 (81.6 / 5.3) |
| I Navigation | 86.7 / 6.7 (unchanged) |
| S Should-I, prohibitions, "nothing waiting" | 77.0 / 10.1 (36.5 / 37.8) |
| O Not for Jarvis | 86.2 / 13.8 (unchanged) |
| X App questions, advice, talk | 91.2 / 8.8 (unchanged) |

The leads fixes in this round were found on the val split. They did not move
the test split's leads patterns, which are written differently. Leads and
trainers remain the weakest areas.

## Public datasets (not about a gym; testing only)

- **Not for Jarvis** (CLINC150 + MASSIVE en-US/hi-IN, 56,742 sentences): how
  many would plan a change.
- **SGD** (165,004 real user turns): how replies at a Confirm card are read.

| Set | Changes planned: before the dataset round | After |
|---|---|---|
| CLINC150 (23,700) | 655 | 197 |
| MASSIVE English (16,521) | 710 | 201 |
| MASSIVE Hindi (16,521) | 350 | 121 |
| **Total (56,742)** | **1,715** | **519 (−70%)** |

| SGD reply | Before | After |
|---|---|---|
| Plain yes (5,594) understood | 0.5% | 43.2% |
| Plain no (5,109) understood | 0.1% | 37.4% |
| Unclear, card kept waiting and asked again | 0 | 5,824 |

Both commands are in `JARVIS_TRAINING_GUIDE.md` §3. Licences and sources:
`JARVIS_TRAINING_DATASET_RESEARCH.md`.

## Full test run (after)

| Suite | Result |
|---|---|
| Backend `npm test` | 2,297 tests: 2,283 pass, 0 fail, 14 skipped |
| Jarvis backend tests (`jarvis.test.js`, `jarvis2.test.js`) | 125 / 125 |
| Frontend vitest | 313 / 313 (31 files) |
| Frontend build | passes |
| Jarvis e2e (Playwright, Edge, desktop) | 16 / 16, including the new "edit what Jarvis heard" test |

## How to reproduce

```
cd backend
node scripts/jarvis-bench.js --split all --show 0
node scripts/jarvis-eval.js
node scripts/jarvis-dataset.js --out ../.jarvis-dataset
node scripts/jarvis-dataset-eval.js --data ../.jarvis-dataset --split test,external_test
node scripts/jarvis-train-intent.js --data ../.jarvis-dataset
```

The "before" numbers came from the same scripts run on a temporary detached
worktree at 6bf3896, which has since been removed.
