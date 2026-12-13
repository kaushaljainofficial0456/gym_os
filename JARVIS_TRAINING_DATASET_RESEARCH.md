# Jarvis: training and test dataset research

Part 2 of the "elite assistant" brief. For each dataset: what it is,
licence (checked on the source, 2026-12-13), whether commercial use is
allowed, size, languages, annotations, and whether and how Gym OS uses it.

**Rules followed:**
- Nothing was downloaded without the owner's yes, naming the file and size.
- Downloaded data lives outside the repository (`D:\jarvis-datasets`),
  each dataset in its own folder. Scripts that read it live in the repo,
  and Python reading it runs with `-I`.
- **No sentence from any dataset is committed.** The repo holds only the
  script that measures Jarvis on them (`backend/scripts/jarvis-public-sets.js`)
  and the counts it printed.
- A dataset is used for **testing and for negative examples only**: none of
  them is about running a gym, so none can teach a Gym OS action.

## Summary

| Dataset | Licence (checked) | Commercial use | Downloaded | Used for |
|---|---|---|---|---|
| MASSIVE 1.1 (Amazon) | CC BY 4.0 (`LICENSE` in the tarball) | yes, with attribution | **yes**, 40.3 MB | "not for Jarvis" test, English and Hindi |
| CLINC150 (oos-eval) | CC BY 3.0 Unported (repo `LICENSE`) | yes, with attribution | **yes**, 2.5 MB | "not for Jarvis" test |
| Schema-Guided Dialogue (SGD, DSTC8) | CC BY-SA 4.0 (`LICENSE.txt`) | yes; share-alike on adapted data | **yes**, 37.0 MB zip | yes/no/thanks/bye replies test |
| xLAM function-calling 60k (Salesforce) | CC BY 4.0 tag, **gated**, card says "research purposes only" | **unclear: no** | no | not used |
| UniToolCall (EIT-NLP) | repo Apache-2.0; **data licence not stated** | unknown | no | not used |
| BANKING77 (PolyAI) | CC BY 4.0 | yes | no | candidate negative set |
| HWU64 (NLU-Evaluation-Data) | CC BY 4.0 | yes | no | candidate negative set |
| MultiWOZ 2.2 | Apache 2.0 (repo and HF loader) | yes | no | not needed (SGD covers replies) |
| Taskmaster 1–3 (Google) | **not found** on the repo page | unknown | no | not used |
| SNIPS | **conflicting** (CC0 on one mirror, "no known licence" in TFDS) | unknown | no | not used |
| ATIS | LDC licence (not free) | no | no | not used |
| PHINC (Hinglish↔English) | CC BY 4.0 (AIKosh listing) | yes | no | possible Hinglish spelling list, not intents |
| COMI-LINGUA (Hinglish) | **conflicting** (CC BY 4.0 on HF, CC BY-SA 4.0 on AIKosh) | unclear | no | not used |
| Aksharantar (AI4Bharat) | CC BY (manual) / CC0 (mined); an older card revision said NC | probably yes; verify | no | possible transliteration list |

## The three downloaded sets

### MASSIVE 1.1

- **File:** `amazon-massive-dataset-1.1.tar.gz`, 40,251,390 bytes, sha256 `4cba5faa…`.
- **What it is:** 1M+ virtual-assistant requests in 51 languages
  ("set an alarm", "what's the weather"), labelled with 60 intents and slots.
- **Extracted:** `en-US.jsonl` and `hi-IN.jsonl` (16,520 lines each).
  `kn-IN` (Kannada) is in the tarball but was not extracted.
- **Use:** none of it is a gym request, so every sentence is a test of
  "does Jarvis leave this alone?".
- **Not used for:** Kannada. Using machine-translated assistant requests
  would be untested and the brief says not to trust machine translation.
  Nobody who reads Kannada has checked anything, so no Kannada support is
  claimed.

### CLINC150

- **File:** `data_full.json`, 2,495,390 bytes, sha256 `36923c37…`.
- **What it is:** 150 intents across banking, travel, cooking, small talk
  and more, 100/20/30 train/val/test each, plus 1,200 out-of-scope
  sentences. English.
- **Licence:** the GitHub `LICENSE` is CC BY 3.0 Unported. Hugging Face also
  says CC BY 3.0; the UCI mirror says CC BY 4.0. The repository's own file
  is taken as authoritative.
- **Use:** the same "not for Jarvis" test (23,700 sentences).

### Schema-Guided Dialogue (SGD)

- **File:** `dstc8-schema-guided-dialogue-master.zip`, 36,962,546 bytes,
  sha256 `43b186e5…`. Only `train/`, `dev/`, `test/`, `LICENSE.txt` and
  `README.md` were extracted. The repo's Python scripts were not run.
- **What it is:** 20k+ task dialogues between a user and an assistant, with
  each user turn labelled by dialogue act (AFFIRM, NEGATE, THANK_YOU,
  GOODBYE, REQUEST_ALTS, ...).
- **Use:** the acts give real labelled replies to test Jarvis's yes, no,
  wait and goodbye handling (165,004 unique user turns).
- **Share-alike:** CC BY-SA applies to adapted data. Nothing from SGD is
  shipped or committed: only counts are reported, so share-alike is not
  triggered.

## What the sets measured

Measured with `backend/scripts/jarvis-public-sets.js` (rules + trained tier,
no model). "Change planned" means Jarvis would have prepared a change that
waits for Confirm; even before the fixes, none of these ran by itself.

**Not for Jarvis** (sentences about alarms, weather, banking, travel):

| Set | Changes planned, before | After the dataset round (6ab9ab2) | Branch head (2026-12-13) |
|---|---|---|---|
| CLINC150 (23,700) | 655 | 198 | 197 |
| MASSIVE English (16,521) | 710 | 203 | 201 |
| MASSIVE Hindi (16,521) | 350 | 121 | 121 |
| **Total (56,742)** | **1,715** | **522 (−70%)** | **519** |

**Replies** (SGD user turns):

| Turn type | Understood, before | After |
|---|---|---|
| Plain yes (AFFIRM alone), 5,594 | 27 (0.5%) | 2,417 (43.2%) |
| Plain no (NEGATE alone), 5,109 | 7 (0.1%) | 1,912 (37.4%) |
| Unclear, kept waiting and asked again | 0 | 5,337 |
| Thanks/bye with nothing pending, 5,015: answered as talk | 157 | 3,723 |

The fixes were written as general rules in our own words (`replies.js`,
`everyday.js`), not by copying dataset sentences. The datasets measure them;
they are not training data.

The results on the latest commit are recorded in `JARVIS_BENCHMARK_REPORT.md`.

## Why not xLAM-60k and UniToolCall

The brief named both. Neither was downloaded:

- **xLAM function-calling 60k.** The Hugging Face card is tagged
  CC BY 4.0, but access is gated behind accepting conditions, and the card's
  Ethical Considerations section says the release is for research purposes
  only, in support of an academic paper. The data was generated by
  DeepSeek-V2-Chat and Mixtral-8x22B. It covers 3,673 public web APIs
  (weather, finance, sports), none about a gym. Its value to Gym OS would be
  teaching a generative model the JSON tool-call format. Jarvis already
  enforces that format with a schema and validation (`llm.js`), so the
  benefit is small and the licence is unclear for a product. **Not used.**
- **UniToolCall.** The repository is Apache-2.0, but the dataset card on
  Hugging Face states no licence. The README says the data was converted
  from 10 public datasets and 7 benchmarks, each with its own licence, which
  are not listed. The dataset viewer fails on it. **Not used** until each
  source's licence is known.

Accepting xLAM's gate means agreeing to terms on the owner's behalf, which
needs the owner, not Claude.

## Where Gym OS data has to come from

No public dataset contains a gym owner asking to renew a membership,
record a cash payment or remind members whose fees are due. Those come from:

1. **The Gym OS dataset** (`JARVIS_DATASET_SCHEMA.md`), generated from the
   action registry and the benchmark patterns, validated against the
   registry, and split so the test half is sealed.
2. **Real owners**, through the per-gym "teach me" memory: when an owner
   rephrases after "I didn't understand", Jarvis offers to remember it, for
   that gym only.

## Sources

- [MASSIVE](https://github.com/alexa/massive) (licence read from the tarball's `LICENSE`)
- [CLINC150 / oos-eval](https://github.com/clinc/oos-eval), [its LICENSE](https://raw.githubusercontent.com/clinc/oos-eval/master/LICENSE), [UCI mirror](https://archive.ics.uci.edu/dataset/570)
- [Schema-Guided Dialogue](https://github.com/google-research-datasets/dstc8-schema-guided-dialogue) (licence read from `LICENSE.txt`)
- [xLAM function-calling 60k](https://huggingface.co/datasets/Salesforce/xlam-function-calling-60k)
- [UniToolCall on GitHub](https://github.com/EIT-NLP/UniToolCall), [on Hugging Face](https://huggingface.co/datasets/EIT-NLP/UniToolCall)
- [BANKING77](https://huggingface.co/datasets/PolyAI/banking77)
- [HWU64 / NLU-Evaluation-Data](https://github.com/xliuhw/NLU-Evaluation-Data)
- [MultiWOZ 2.2 loader](https://huggingface.co/datasets/multi_woz_v22/blob/main/multi_woz_v22.py)
- [Taskmaster](https://github.com/google-research-datasets/Taskmaster)
- [SNIPS built-in intents](https://huggingface.co/datasets/snips_built_in_intents)
- [PHINC on AIKosh](https://aikosh.indiaai.gov.in/home/datasets/details/phinc_parallel_hinglish_social_media_code_mixed_corpus.html)
- [COMI-LINGUA](https://huggingface.co/datasets/LingoIITGN/COMI-LINGUA/raw/main/README.md)
- [Aksharantar](https://huggingface.co/datasets/ai4bharat/Aksharantar/raw/main/README.md)
