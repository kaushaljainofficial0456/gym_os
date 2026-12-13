# Jarvis: model evaluation

Part 6 of the "elite assistant" brief: which model understands owners,
whether a trained model beats what ships, and whether to fine-tune. All
numbers were measured on 2026-12-13 on the development laptop (Intel
i7-12650H, 15.7 GB RAM, RTX 4050 Laptop 6 GB). The sealed splits come from
the Gym OS dataset (`JARVIS_DATASET_SCHEMA.md`).

## What was compared

| Name | What it is | Where it runs |
|---|---|---|
| **planner** | what ships: rules (`parser.js`), then the trained tier, no model | everywhere, production included |
| **tier** | the trained tier alone (`intent.js`): TF-IDF centroid + nearest neighbour, its own thresholds | everywhere |
| **model** | **new, trained this round**: softmax regression over word stems, stem pairs and letter triples, AdaGrad + L2, 12 epochs, threshold 0.6 chosen on val | trained in plain Node.js; not shipped |
| **qwen3:4b-instruct** (local) | Ollama, 4-bit, as fallback after the rules | the laptop only (earlier rounds' numbers; see `JARVIS_TEST_REPORT.md`) |

The new model was trained on the dataset's **train** split (10,941
examples, 89 labels, 10,026 features) in **7.1–8.9 s** on the laptop's CPU
(six runs), with no download, no GPU and no key. Training script:
`backend/scripts/jarvis-train-intent.js`.

## Results on the sealed splits

Right = the whole label (every action, in order, or the kind). A miss is
"I'm not sure" and Jarvis asks; a wrong answer is anything else. A "wrong
change" is a change proposed for the wrong request. Most wait at the Confirm
card. The small L2 changes that run at once and offer Undo (a check-in, a
note, a lead's stage, unfreeze, reactivate, an invite) do not wait, unless
the trained tier or a model guessed them (a guess always confirms). For what
ships, that is 0 of the test split's 37 wrong changes and 5 of the external
set's 166 (`scripts/jarvis-dataset-eval.js`; an upper bound, since a name
that matches no member is asked about first).

**test** (1,199: the benchmark's sealed patterns and the sealed conversation patterns):

| | Right | Wrong | Missed | Wrong changes |
|---|---|---|---|---|
| planner (ships) | **75.7%** | 14.1% | 10.2% | 37 |
| tier alone | 49.2% | 12.4% | 38.4% | 97 |
| new model alone | 47.8% | **7.8%** | 44.5% | 54 |
| new model, no threshold | 67.5% | 32.5% | 0% | 159 |
| planner, new model instead of the tier | 75.5% | 14.3% | 10.2% | 40 |
| planner, tier answers kept only when the new model agrees | 73.5% | 12.8% | 13.7% | **33** |

**external_test** (913: written by a local model in a hurried phone style, never trained on; labels noisy):

| | Right | Wrong | Missed | Wrong changes |
|---|---|---|---|---|
| planner (ships) | 39.2% | 39.8% | 21.0% | 166 |
| tier alone | 36.5% | 16.5% | 47.0% | 106 |
| new model alone | 34.1% | **14.2%** | 51.7% | **101** |
| new model, no threshold | **50.7%** | 49.3% | 0% | 246 |
| planner, new model instead of the tier | 39.9% | 39.1% | 21.0% | 162 |
| planner, tier answers kept only when the new model agrees | 38.0% | 34.3% | 27.7% | 131 |

The val curve (new model alone, right / wrong / missed by threshold):
0.0: 75.3 / 24.7 / 0 · 0.4: 67.9 / 12.0 / 20.0 · 0.6: 61.3 / 5.3 / 33.5 ·
0.8: 46.7 / 2.1 / 51.3. The threshold maximises right − 2 × wrong on val,
because a wrong answer costs the owner more than a question.

## What this shows

- **The trained model is a different trade-off, not a better Jarvis.** It is
  as right as the trained tier and less often wrong. Put inside the planner,
  it changes almost nothing (the tier answers only 197 of the 1,199 test
  requests; the rules answer 910).
- **The "agreement" gate** (a trained-tier guess stands only when the new
  model agrees) cuts wrong changes on the external set from 166 to 131, but
  costs 2.2 points of right on the test split. That is no clear gain, and it
  would add 8 s of training at every cold start, or several MB of weights to
  ship. **Not wired in.** The script reproduces every row above, so it can
  be re-run when real owners' sentences exist.
- **The largest error is on a new writing style** (external: 39.8% wrong).
  That is a coverage problem, not a model-size problem. The local 4B model
  lifted the same set from 44.8% to 56.1% right in an earlier round, and
  added wrong answers (`JARVIS_TEST_REPORT.md`).
- **Not "real-world" numbers.** The test split is drawn from templates
  apart from the training ones, but written by the same hand. Only
  external_test has another author, and that author is a model.

## Open models compared (Part 6)

| Model | Licence | Measured here | Memory (4-bit) | Notes |
|---|---|---|---|---|
| **Qwen3 4B Instruct 2507** (current local model) | Apache-2.0 | yes: as fallback, core 95/95; sealed benchmark half 70.1% → 79.5% right | ~2.5 GB | non-thinking: about a second an answer on the RTX 4050 |
| Qwen3 4B (thinking) | Apache-2.0 | yes | ~2.5 GB | 2–25 s per answer; replaced by the instruct model |
| Qwen3 8B | Apache-2.0 | no | ~5 GB | would not leave room on the 6 GB GPU for the talk model |
| Granite 4.x | Apache-2.0 | no | — | listed as an alternative tool caller (`JARVIS_OPEN_SOURCE_RESEARCH.md`) |
| Phi-4-mini | MIT | no | — | the same |
| Llama-3-Groq-8B-Tool-Use | Llama 3 licence | no | — | the same; licence has its own terms |

Licences are from `JARVIS_OPEN_SOURCE_RESEARCH.md` (checked 2026-12-11);
memory figures for unmeasured models are not given rather than guessed. The
harness that compares them is `node scripts/jarvis-eval.js --brain hybrid`
with `JARVIS_LLM_MODEL` set; none of the alternatives was downloaded (each
needs the owner's yes and its size).

## Fine-tuning: decision

**Not now.** In the brief's order of approaches:

1. Improve the deterministic parser: **done this round**. The sealed test
   went from 67.4% to 75.7% right and wrong changes from 108 to 37
   (`JARVIS_BENCHMARK_REPORT.md`).
2. Improve intent classification: **trained and measured** (above); not
   better enough to ship.
3. Structured function calling: **already in place**. The local model's
   output is constrained to a JSON schema of the owner's own actions
   (`llm.js`).
4. and 5. Supervised fine-tuning, LoRA or QLoRA: **not run**. The only Gym
   OS data is our own writing, the gap is a new writing style, and
   production has no model to fine-tune. `JARVIS_TRAINING_GUIDE.md` §4
   gives the exact path and what it would download.
6. Retrieval for action documentation: the prompt already lists only this
   person's actions with descriptions. Not needed at 81 actions.
7. Hybrid: **what ships**. Rules, then the trained tier, then an optional
   local model; every change waits for Confirm.
