#!/usr/bin/env node
/**
 * Trains an intent model on the Gym OS dataset (scripts/jarvis-dataset.js)
 * and compares it with what Jarvis uses today, on splits neither was
 * trained on. Plain JavaScript: no download, no GPU, no key.
 *
 *   node scripts/jarvis-dataset.js --out DIR
 *   node scripts/jarvis-train-intent.js --data DIR [--report out.json]
 *
 * The model: multinomial logistic regression (softmax) over word stems,
 * stem pairs and letter triples, trained with AdaGrad and L2. Words the
 * training never saw are read as a name ("zqname"), as in intent.js. It
 * abstains below a confidence threshold, chosen on the val split only.
 *
 * Compared on test (the benchmark's sealed patterns plus the sealed
 * conversation patterns) and external_test (held-out set 4, written by a
 * local model, never trained on):
 *   planner      what ships: rules, then the trained tier (intent.js)
 *   tier         the trained tier alone (intent.js classify, its own thresholds)
 *   model        the new model alone
 *   planner+model  rules first; the new model instead of the trained tier
 * Right = the whole label (every action in order, or the kind); a miss is an
 * abstention; wrong is anything else. A "wrong change" is a change proposed
 * when the request wasn't for that change: it stops at Confirm, never runs.
 */
import fs from 'node:fs';
import path from 'node:path';
import { plan } from '../src/services/jarvis/planner.js';
import { classify, stem, ACCEPT_READ, ACCEPT_WRITE, MIN_MARGIN } from '../src/services/jarvis/intent.js';
import { normalizeHinglish } from '../src/services/jarvis/hinglish.js';
import { getAction } from '../src/services/jarvis/registry.js';
import { jarvisConfig } from '../src/services/jarvis/config.js';
import { ALL_PERMISSIONS } from '../src/services/manager/permissions.js';
import { dayKey } from '../src/utils/time.js';

const argv = process.argv.slice(2);
const opt = (name, d) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const DIR = opt('data', null);
if (!DIR) { console.error('usage: node scripts/jarvis-train-intent.js --data DIR (from scripts/jarvis-dataset.js)'); process.exit(2); }
const read = (name) => fs.readFileSync(path.join(DIR, `${name}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
const data = { train: read('train'), val: read('val'), test: read('test'), external_test: read('external_test') };

/* ── features ── */
const NAME_SLOTS = new Set(['member', 'name', 'trainer', 'members', 'lead']);
function tokens(text) {
  return normalizeHinglish(String(text)).toLowerCase().replace(/[’‘]/g, "'").replace(/'s\b/g, '').split(/[^\p{L}\p{N}₹@]+/u).filter(Boolean);
}
let VOCAB = null; // stems seen in training (after names are masked)
function features(text, nameWords) {
  const ws = tokens(text).map((w) => (nameWords?.has(w) ? 'zqname' : w));
  const st = ws.map((w) => (w === 'zqname' ? w : /^\d+$/.test(w) ? (w.length >= 6 ? 'xphone' : 'xnum') : stem(w)))
    .map((w) => (VOCAB && !VOCAB.has(w) && !['xnum', 'xphone'].includes(w) ? 'zqname' : w));
  const f = new Map();
  const add = (k, v = 1) => f.set(k, (f.get(k) || 0) + v);
  st.forEach((w, i) => { add(`u:${w}`); if (i) add(`b:${st[i - 1]}_${w}`); });
  for (const w of ws) if (w !== 'zqname' && (!VOCAB || VOCAB.has(stem(w)))) { const p = `#${w}#`; for (let i = 0; i + 3 <= p.length; i += 1) add(`c:${p.slice(i, i + 3)}`, 0.3); }
  add('bias');
  const norm = Math.sqrt([...f.values()].reduce((a, v) => a + v * v, 0)) || 1;
  return [...f].map(([k, v]) => [k, v / norm]);
}
function nameWordsOf(x) {
  const out = new Set();
  for (const s of x.steps || []) for (const [slot, v] of Object.entries(s.arguments || {})) if (NAME_SLOTS.has(slot)) for (const w of tokens(v)) out.add(w);
  return out;
}

/* ── training ── */
const t0 = Date.now();
VOCAB = null;
const trainFeats = data.train.map((x) => ({ f: features(x.text, nameWordsOf(x)), y: x.intent }));
VOCAB = new Set(trainFeats.flatMap(({ f }) => f.filter(([k]) => k.startsWith('u:')).map(([k]) => k.slice(2))));
// recompute with the vocabulary fixed, as at prediction time
for (let i = 0; i < trainFeats.length; i += 1) trainFeats[i].f = features(data.train[i].text, nameWordsOf(data.train[i]));
const counts = new Map();
for (const { f } of trainFeats) for (const [k] of f) counts.set(k, (counts.get(k) || 0) + 1);
const FEAT = new Map([...counts].filter(([, n]) => n >= 2).map(([k], i) => [k, i]));
const LABELS = [...new Set(trainFeats.map((x) => x.y))].sort();
const L = LABELS.length;
const D = FEAT.size;
const W = new Float32Array(D * L);
const G = new Float32Array(D * L).fill(1e-8);
const rows = trainFeats.map(({ f, y }) => ({ f: f.filter(([k]) => FEAT.has(k)).map(([k, v]) => [FEAT.get(k), v]), y: LABELS.indexOf(y) }));
function scores(f) {
  const z = new Float64Array(L);
  for (const [j, v] of f) { const o = j * L; for (let c = 0; c < L; c += 1) z[c] += W[o + c] * v; }
  let m = -Infinity; for (const v of z) m = Math.max(m, v);
  let s = 0; for (let c = 0; c < L; c += 1) { z[c] = Math.exp(z[c] - m); s += z[c]; }
  for (let c = 0; c < L; c += 1) z[c] /= s;
  return z;
}
let seed = 7;
const rand = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32; };
const EPOCHS = Number(opt('epochs', 12));
const LR = 0.4;
const L2 = 1e-5;
for (let ep = 0; ep < EPOCHS; ep += 1) {
  for (let k = rows.length - 1; k > 0; k -= 1) { const j = Math.floor(rand() * (k + 1)); [rows[k], rows[j]] = [rows[j], rows[k]]; }
  for (const { f, y } of rows) {
    const p = scores(f);
    for (const [j, v] of f) {
      const o = j * L;
      for (let c = 0; c < L; c += 1) {
        const g = (p[c] - (c === y ? 1 : 0)) * v + L2 * W[o + c];
        G[o + c] += g * g;
        W[o + c] -= (LR / Math.sqrt(G[o + c])) * g;
      }
    }
  }
}
const trainMs = Date.now() - t0;
function predict(text) {
  const f = features(text).filter(([k]) => FEAT.has(k)).map(([k, v]) => [FEAT.get(k), v]);
  const p = scores(f);
  let a = 0; let b = -1;
  for (let c = 1; c < L; c += 1) if (p[c] > p[a]) { b = a; a = c; } else if (b < 0 || p[c] > p[b]) b = c;
  return { label: LABELS[a], p: p[a], margin: p[a] - (b >= 0 ? p[b] : 0) };
}

/* ── scoring ── */
const isChange = (label) => String(label).split('>').some((id) => getAction(id) && getAction(id).risk !== 'L1');
function score(rowsIn, guess) {
  const r = { n: rowsIn.length, right: 0, wrong: 0, missed: 0, wrong_change: 0 };
  for (const x of rowsIn) {
    const g = guess(x);
    if (g == null) r.missed += 1;
    else if (g === x.intent) r.right += 1;
    else { r.wrong += 1; if (isChange(g)) r.wrong_change += 1; }
  }
  for (const k of ['right', 'wrong', 'missed']) r[`${k}_pct`] = +(100 * r[k] / Math.max(1, r.n)).toFixed(1);
  return r;
}
// The threshold is chosen on val, for the model alone: the most (right - 2 x
// wrong), since a wrong answer costs the owner more than being asked again.
// (val is not fair to the planner or the trained tier: both were tuned on the
// benchmark's dev patterns, which val is drawn from. It is fair to the model.)
const cfg = { ...jarvisConfig(), llmProvider: 'none' };
const env = { today: dayKey(new Date(), 'Asia/Kolkata'), tz: 'Asia/Kolkata' };
const portal = { role: 'GYM_OWNER', permissions: ALL_PERMISSIONS };
function labelOfPlan(r) {
  if (r.steps?.length) return r.steps.map((s) => s.action).join('>');
  if (r.noted) return /won't/.test(r.noted) ? 'prohibition' : /nothing waiting/.test(r.noted) ? 'nothing_pending' : null;
  if (r.chit) return 'chit';
  if (r.talk) return r.talk === 'guide' ? 'guide' : r.talk === 'advice' ? 'advice' : 'chit';
  if (r.unsupported || r.none) return 'none';
  return null; // not understood: asks again
}
const plans = new Map();
async function planned(x) {
  if (!plans.has(x.text)) plans.set(x.text, await plan(x.text, { cfg, env, portal, context: {} }));
  return plans.get(x.text);
}
for (const split of ['val', 'test', 'external_test']) for (const x of data[split]) await planned(x);
const plannerGuess = (x) => { const g = labelOfPlan(plans.get(x.text)); return g ?? (x.intent === 'none' && !plans.get(x.text).steps?.length ? 'none' : null); };
const tierGuess = (x) => {
  const c = classify(x.text);
  const top = c.ranked?.[0];
  if (!top) return null;
  const need = isChange(top.label) ? ACCEPT_WRITE : ACCEPT_READ;
  return top.score >= need && (top.score - (c.ranked[1]?.score || 0)) >= MIN_MARGIN ? top.label : null;
};
const modelGuess = (tau) => (x) => { const p = predict(x.text); return p.p >= tau ? p.label : null; };
const hybridGuess = (tau) => (x) => {
  const r = plans.get(x.text);
  if (r.brain === 'rules' || r.brain === 'talk' || r.noted || r.chit) return plannerGuess(x);
  return modelGuess(tau)(x) ?? plannerGuess(x);
};
let best = { tau: 0.5, u: -Infinity };
const curve = [];
for (const tau of [0, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9]) {
  const sc = score(data.val, modelGuess(tau));
  curve.push({ tau, right_pct: sc.right_pct, wrong_pct: sc.wrong_pct, missed_pct: sc.missed_pct });
  const u = sc.right - 2 * sc.wrong;
  if (u > best.u) best = { tau, u };
}
const TAU = best.tau;
const brains = {};
for (const x of data.test) { const b = plans.get(x.text).brain || 'none'; brains[b] = (brains[b] || 0) + 1; }

const report = {
  trained_on: { rows: data.train.length, labels: L, features: D, epochs: EPOCHS, ms: trainMs },
  threshold_from_val: TAU,
  val_curve: curve,
  planner_brain_on_test: brains,
  results: {},
};
for (const split of ['val', 'test', 'external_test']) {
  report.results[split] = {
    planner: score(data[split], plannerGuess),
    tier: score(data[split], tierGuess),
    model: score(data[split], modelGuess(TAU)),
    model_no_threshold: score(data[split], modelGuess(0)),
    planner_plus_model: score(data[split], hybridGuess(TAU)),
    // the tier acts only when the model's top answer agrees
    tier_if_model_agrees: score(data[split], (x) => { const g = tierGuess(x); return g && predict(x.text).label === g ? g : null; }),
    // the tier, and the model where the tier abstains
    tier_then_model: score(data[split], (x) => tierGuess(x) ?? modelGuess(TAU)(x)),
    // the planner, but a trained-tier answer stands only when the model agrees
    planner_with_agreement: score(data[split], (x) => {
      const r = plans.get(x.text);
      if (r.brain !== 'trained') return plannerGuess(x);
      const g = plannerGuess(x);
      return g && predict(x.text).label === g ? g : null;
    }),
  };
}
const out = opt('report', null);
if (out) fs.writeFileSync(out, JSON.stringify(report, null, 1));
console.log('val curve (model alone):', curve.map((c) => `${c.tau}: ${c.right_pct}/${c.wrong_pct}/${c.missed_pct}`).join('  '));
console.log('which tier answered the test split in the planner:', JSON.stringify(brains));
console.log(`trained on ${data.train.length} examples, ${L} labels, ${D} features, ${EPOCHS} epochs in ${(trainMs / 1000).toFixed(1)} s; threshold ${TAU} (chosen on val)`);
for (const [split, res] of Object.entries(report.results)) {
  console.log(`\n${split} (${data[split].length})`);
  for (const [who, s] of Object.entries(res)) console.log(`  ${who.padEnd(20)} right ${String(s.right_pct).padStart(5)}%  wrong ${String(s.wrong_pct).padStart(5)}%  missed ${String(s.missed_pct).padStart(5)}%  wrong change ${s.wrong_change}`);
}
