#!/usr/bin/env node
/**
 * Scores what ships (rules + trained tier, no model) on the Gym OS dataset
 * (scripts/jarvis-dataset.js), broken down the way the evaluation brief
 * asks: by category, language, expected behaviour and source; clarification
 * precision and recall; multi-step plans; wrong changes proposed.
 *
 *   node scripts/jarvis-dataset-eval.js --data DIR [--split test] [--json out.json]
 *
 * Right = the whole label; "asks" is judged from the plan: a change whose
 * required slot is empty (as the registry defines it) is asked for before
 * anything is prepared. A wrong change waits for Confirm, except the small
 * L2 changes that run at once and offer Undo (a check-in, a note, a lead's
 * stage...) and that no tier guessed: those are counted apart, as "would
 * run at once" -- an upper bound, since a change with nobody named, or a name
 * that matches no member, asks first.
 */
import fs from 'node:fs';
import path from 'node:path';
import { plan } from '../src/services/jarvis/planner.js';
import { getAction } from '../src/services/jarvis/registry.js';
import { jarvisConfig } from '../src/services/jarvis/config.js';
import { ALL_PERMISSIONS } from '../src/services/manager/permissions.js';
import { dayKey } from '../src/utils/time.js';

const argv = process.argv.slice(2);
const opt = (name, d) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const DIR = opt('data', null);
if (!DIR) { console.error('usage: node scripts/jarvis-dataset-eval.js --data DIR [--split test]'); process.exit(2); }
const SPLITS = opt('split', 'test,external_test').split(',');
const cfg = { ...jarvisConfig(), llmProvider: 'none' };
const env = { today: dayKey(new Date(), 'Asia/Kolkata'), tz: 'Asia/Kolkata' };
const portal = { role: 'GYM_OWNER', permissions: ALL_PERMISSIONS };
const isChange = (label) => String(label || '').split('>').some((id) => getAction(id) && getAction(id).risk !== 'L1');
// a step that runs without a Confirm card: an L2 change that doesn't ask
// for one (messages.whatsapp decides per call: counted here), unless the
// trained tier or a model guessed it -- a guess always confirms (executor)
const runsAtOnce = (steps) => (steps || []).some((st) => { const a = getAction(st.action); return a && a.risk === 'L2' && a.confirm !== true && a.confirm !== 'always' && !st.guessed; });

function labelOf(r) {
  if (r.steps?.length) return r.steps.map((s) => s.action).join('>');
  if (r.noted) return /won't/.test(r.noted) ? 'prohibition' : /nothing waiting/.test(r.noted) ? 'nothing_pending' : 'noted';
  if (r.chit) return 'chit';
  if (r.talk) return ['guide', 'advice'].includes(r.talk) ? r.talk : 'chit';
  if (r.unsupported || r.none) return 'none';
  return null;
}
const EMPTY = (v) => v == null || v === '' || (typeof v === 'object' && !v.name && !v.id && !v.ref && !v.names && !Object.keys(v).length);
function asks(r) {
  for (const s of r.steps || []) {
    const a = getAction(s.action);
    if (!a || a.risk === 'L1') continue;
    for (const [slot, def] of Object.entries(a.slots || {})) if (def.required && EMPTY(s.params?.[slot]) && !['text', 'enum', 'colours', 'campaign', 'bool'].includes(def.type)) return true;
  }
  return false;
}

const report = {};
for (const split of SPLITS) {
  const rows = fs.readFileSync(path.join(DIR, `${split}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  const tally = {};
  const bump = (group, key, verdict) => { const g = (tally[group] ||= {}); const k = (g[key] ||= { n: 0, right: 0, wrong: 0, missed: 0 }); k.n += 1; k[verdict] += 1; };
  let wrongChange = 0; let wrongAtOnce = 0; let gotAsk = 0; let goldAsk = 0; let bothAsk = 0;
  for (const x of rows) {
    const r = await plan(x.text, { cfg, env, portal, context: {} });
    let got = labelOf(r);
    if (got === null && x.intent === 'none') got = 'none'; // nothing ran: right for "nothing may run"
    const verdict = got === null ? 'missed' : got === x.intent ? 'right' : 'wrong';
    if (verdict === 'wrong' && isChange(got)) { wrongChange += 1; if (runsAtOnce(r.steps)) wrongAtOnce += 1; }
    for (const [group, key] of [['all', 'all'], ['category', x.category], ['language', x.language], ['behaviour', x.expected_behavior], ['source', x.source], ['steps', x.intent.includes('>') ? 'multi-step' : 'single']]) bump(group, key, verdict);
    const a = got === x.intent && asks(r);
    if (a) gotAsk += 1;
    if (x.expected_behavior === 'ask_clarification') { goldAsk += 1; if (a) bothAsk += 1; }
  }
  const pct = (o) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, { ...v, right_pct: +(100 * v.right / v.n).toFixed(1), wrong_pct: +(100 * v.wrong / v.n).toFixed(1) }]));
  report[split] = {
    ...Object.fromEntries(Object.entries(tally).map(([g, o]) => [g, pct(o)])),
    wrong_changes_proposed: wrongChange,
    wrong_changes_run_at_once: wrongAtOnce,
    clarification: { asked_when_right: gotAsk, gold_ask: goldAsk, asked_and_gold: bothAsk, precision_pct: +(100 * bothAsk / Math.max(1, gotAsk)).toFixed(1), recall_pct: +(100 * bothAsk / Math.max(1, goldAsk)).toFixed(1) },
  };
  const all = report[split].all.all;
  console.log(`\n${split} (${all.n}): right ${all.right_pct}%  wrong ${all.wrong_pct}%  missed ${(100 * all.missed / all.n).toFixed(1)}%  wrong changes ${wrongChange} (${wrongChange - wrongAtOnce} wait for Confirm, ${wrongAtOnce} would run at once with Undo)`);
  for (const g of ['category', 'language', 'behaviour', 'steps', 'source']) {
    console.log(`  by ${g}: ${Object.entries(report[split][g]).sort().map(([k, v]) => `${k} ${v.right_pct}/${v.wrong_pct} (${v.n})`).join(' · ')}`);
  }
  console.log(`  clarification: precision ${report[split].clarification.precision_pct}%  recall ${report[split].clarification.recall_pct}% (gold asks ${goldAsk})`);
}
const out = opt('json', null);
if (out) fs.writeFileSync(out, JSON.stringify(report, null, 1));
