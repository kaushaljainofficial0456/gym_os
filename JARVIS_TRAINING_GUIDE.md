# Jarvis: training guide

How to rebuild the dataset, train and score the intent model, re-measure on
public datasets, and (optionally, not done) fine-tune the local model. All
commands run from `backend/`. Nothing here needs a key or a paid service.

## The pipeline

| Step (brief, Part 6) | How it's done here |
|---|---|
| Raw datasets | Gym OS's own patterns: `training.js`, `bench.js`, `learned.js`, `scripts/data/jarvis-dataset-conversation.js`, `scripts/data/jarvis-heldout-4.json` |
| Cleaning, normalisation | the grammar is expanded with fillers and noise (no punctuation, fillers, one typo); text is normalised only for de-duplication |
| Licence validation | all sources are written for Gym OS; public datasets are used only to test, never as training text (`JARVIS_TRAINING_DATASET_RESEARCH.md`) |
| Deduplication | on lowercased text without punctuation and noise fillers (5,828 dropped) |
| Annotation | from the action registry: actions, risk, confirmation, slots, required fields |
| Validation | every row against the registry; invalid rows dropped and counted (0) |
| Train / val / sealed test | by pattern, never by sentence; sealed sentences removed from train (79) |
| Training | `scripts/jarvis-train-intent.js` |
| Evaluation | `scripts/jarvis-train-intent.js`, `scripts/jarvis-dataset-eval.js`, `scripts/jarvis-bench.js` |
| Deployment | not done for the trained model (`JARVIS_MODEL_EVALUATION.md` says why) |

## 1. Build the dataset

```
node scripts/jarvis-dataset.js --out ../.jarvis-dataset
```

About a second. It writes `train.jsonl`, `val.jsonl`, `test.jsonl`,
`external_test.jsonl` and `manifest.json` (counts, sha256 of each file,
patterns that ask for a missing field, actions under 100 examples).
**Do not commit the output.** Two runs give identical files; the test
`the Gym OS dataset: every label is a real action…` in
`test/jarvis2.test.js` checks this on every run.

**Never train on `test` or `external_test`.** Never fix Jarvis by reading
their failures: a sentence read to fix it is no longer a test. Use `val`
(and the benchmark's dev half) to find what to fix.

## 2. Train and compare

```
node scripts/jarvis-train-intent.js --data ../.jarvis-dataset --report report.json
```

Trains the softmax model on `train` (about 8 s on a laptop CPU), chooses
its threshold on `val`, then scores it, the trained tier and the planner
on `val`, `test` and `external_test`. The model is not saved; it is
retrained each run in a fixed order, so the numbers repeat.

```
node scripts/jarvis-dataset-eval.js --data ../.jarvis-dataset --split test,external_test
```

What ships (the planner), broken down by category, language, expected
behaviour, single vs multi-step, plus clarification precision and recall.

```
node scripts/jarvis-bench.js --split all --json bench.json
node scripts/jarvis-eval.js
```

The benchmark (6,963 requests) and the labelled core set (96).

## 3. Public datasets (testing only)

Downloaded only with the owner's yes, outside the repository, one folder
each (see the research doc for files, sizes, sha256 and licences):

```
D:\jarvis-datasets\clinc150\data_full.json
D:\jarvis-datasets\massive\1.1\data\en-US.jsonl, hi-IN.jsonl
D:\jarvis-datasets\sgd\dstc8-schema-guided-dialogue-master\{train,dev,test}\
```

```
JARVIS_DATASETS=D:/jarvis-datasets node scripts/jarvis-public-sets.js notforme
JARVIS_DATASETS=D:/jarvis-datasets node scripts/jarvis-public-sets.js yesno
```

`notforme` counts what Jarvis would do with 56,742 sentences that are not
about a gym; `yesno` how it reads 165,004 real dialogue replies. They read
the files as data; no dataset sentence is ever written into the repository.

## 4. Fine-tuning the local model (optional; not done)

Only worth doing once real owners' sentences exist. Today the only Gym OS
text is our own (`JARVIS_MODEL_EVALUATION.md`). The path, for when it is:

1. **Data.** Export `train.jsonl` to chat format: the system prompt from
   `llm.js` (the owner's allowed actions), the owner's sentence as the user
   turn, and the plan JSON as the answer. Keep `test` and `external_test`
   out.
2. **Downloads, each needing the owner's yes with its size:**
   - Python packages `torch` (CUDA build, about 2.5 GB), `transformers`,
     `peft`, `trl`, `bitsandbytes`;
   - the base model in Hugging Face format (Qwen3-4B-Instruct-2507, about
     8 GB at 16-bit);
   - llama.cpp's converter, to turn the result back into GGUF for Ollama.
3. **Method.** QLoRA (4-bit base, LoRA rank 16 on the attention and MLP
   projections), sequence length 256, batch 1–4 with gradient
   accumulation, gradient checkpointing. A 4B model in 4-bit is about at the
   limit of the RTX 4050's 6 GB. If it doesn't fit, use a free notebook GPU
   (check its current terms first), not a paid service.
4. **Evaluate** with `scripts/jarvis-eval.js --brain hybrid` and
   `scripts/jarvis-bench.js --hybrid`, pointing `JARVIS_LLM_MODEL` at the
   fine-tuned model. Ship it only if it beats the current model on the
   sealed splits **without more wrong answers**.

None of step 4 has been run. No fine-tuned model exists.
