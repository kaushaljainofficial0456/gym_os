#!/usr/bin/env node
/**
 * The Jarvis benchmark (src/services/jarvis/bench.js): thousands of
 * requests, scored on the free path (rules + trained tier, no model).
 *
 *   node scripts/jarvis-bench.js                 # dev half
 *   node scripts/jarvis-bench.js --split test    # the sealed half
 *   node scripts/jarvis-bench.js --split all --json out.json
 *   node scripts/jarvis-bench.js --show 40       # print 40 failures
 *
 * What counts as right:
 *   a plan    -- exactly those actions in that order, and the listed
 *                params (names compared without case);
 *   guide / advice -- answered from the app guide / the advice notes;
 *   chit      -- answered as small talk;
 *   help      -- the capabilities list;
 *   none      -- nothing runs (no step at all).
 * A wrong action is "wrong"; nothing understood is "missed". For a
 * product, wrong is worse than missed: missed asks again, wrong acts.
 */
import { writeFileSync } from 'node:fs';
import { expandBench } from '../src/services/jarvis/bench.js';
import { plan } from '../src/services/jarvis/planner.js';
import { jarvisConfig } from '../src/services/jarvis/config.js';
import { ALL_PERMISSIONS } from '../src/services/manager/permissions.js';
import { dayKey } from '../src/utils/time.js';

const argv = process.argv.slice(2);
const opt = (name, d) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const split = opt('split', 'dev');
const show = Number(opt('show', 25));
const per = Number(opt('per', 24));
const cases = expandBench({ perPattern: per, split: split === 'all' ? undefined : split });
const env = { today: dayKey(new Date(), 'Asia/Kolkata'), tz: 'Asia/Kolkata' };
// --hybrid: the local model reads what the rules and the trained tier could not (JARVIS_LLM_PROVIDER=ollama)
const hybrid = argv.includes('--hybrid');
const cfg = hybrid ? { ...jarvisConfig(), llmMode: 'fallback' } : { ...jarvisConfig(), llmProvider: 'none' };
const portal = { permissions: ALL_PERMISSIONS };

const low = (v) => (typeof v === 'string' ? v.toLowerCase().trim() : v);
// A name said as "Manojs membership" reaches the resolver as "Manojs"; it
// looks for "Manojs" and, finding nobody, "Manoj" (resolve.js). So that is
// counted right -- and nothing looser.
const same = (got, want) => low(got) === low(want) || (typeof want === 'string' && low(got) === `${low(want)}s`);
const sub = (want, got) => Object.entries(want || {}).every(([k, v]) => (v && typeof v === 'object' ? sub(v, got?.[k]) : same(got?.[k], v)));

const rows = [];
const t0 = Date.now();
for (const c of cases) {
  let r;
  try { r = await plan(c.text, { cfg, env, portal, context: null }); } catch (e) { r = { error: e.message }; }
  const steps = r.steps || [];
  const got = steps.map((s) => s.action);
  let ok;
  let verdict;
  if (c.kind === 'guide') ok = r.talk === 'guide';
  else if (c.kind === 'advice') ok = r.talk === 'advice';
  else if (c.kind === 'chit') ok = Boolean(r.chit);
  else if (c.kind === 'help') ok = got.length === 1 && got[0] === 'help.capabilities';
  else if (c.kind === 'none') ok = got.length === 0;
  else ok = JSON.stringify(got) === JSON.stringify(c.plan) && (!c.params || sub(c.params, steps[0]?.params));
  if (ok) verdict = 'right';
  else if (c.kind === 'none') verdict = 'wrong';
  else if (!got.length) verdict = 'missed';
  else if (c.plan.length && JSON.stringify(got) === JSON.stringify(c.plan)) verdict = 'params';
  else verdict = 'wrong';
  rows.push({ ...c, got, gotParams: steps[0]?.params, talk: r.talk || (r.chit ? 'chit' : undefined), brain: r.brain, verdict, error: r.error });
}
const ms = Date.now() - t0;

const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
const tally = (xs) => ({ n: xs.length, right: xs.filter((x) => x.verdict === 'right').length, wrong: xs.filter((x) => x.verdict === 'wrong').length, missed: xs.filter((x) => x.verdict === 'missed').length, params: xs.filter((x) => x.verdict === 'params').length });
const all = tally(rows);
const byIntent = {};
for (const r of rows) (byIntent[r.intent] ||= []).push(r);
const intents = Object.entries(byIntent).map(([k, xs]) => ({ intent: k, ...tally(xs) })).sort((a, b) => a.right / a.n - b.right / b.n);
const NOISE = ['clean', 'lower, no punctuation', 'filler before', 'one typo', 'filler after', 'capital + ?'];
const byNoise = NOISE.map((label, k) => ({ label, ...tally(rows.filter((r) => r.noise === k)) }));
const hinglish = tally(rows.filter((r) => /\b(?:karo|kar do|hai|hain|kitne|kaun|dikhao|batao|ka|ki|ke|ko|se|ne|mila|aaya|diye|kya|kyun|nahi|aaj|pichle|jinka|unko|kholo|band)\b/.test(r.text)));
const writes = tally(rows.filter((r) => r.plan.length && !/^(members\.(count|list|joined|expiring|profile|by_trainer)|payments\.(pending|list)|finance\.|trainers\.(list|performance)|attendance\.(today|trend)|insights\.|plans\.list|settings\.read|staff\.(list|attendance_today|corrections)|leads\.(due|list)|messages\.unread|alerts\.list|workflows\.|nav\.open|followups\.status)/.test(r.plan[0])));

const summary = {
  split, cases: all.n, accuracy: pct(all.right, all.n), right: all.right, wrong: all.wrong, missed: all.missed, wrongParams: all.params,
  wrongRate: pct(all.wrong, all.n), hinglish: `${hinglish.right}/${hinglish.n} (${pct(hinglish.right, hinglish.n)}%)`, writes: `${writes.right}/${writes.n} (${pct(writes.right, writes.n)}%), wrong ${writes.wrong}`,
  msPerRequest: Math.round((ms / Math.max(1, all.n)) * 10) / 10,
};

if (opt('json')) writeFileSync(opt('json'), JSON.stringify({ summary, intents, byNoise, failures: rows.filter((r) => r.verdict !== 'right') }, null, 1));
console.log(`\nJarvis benchmark · ${split} · ${all.n} requests · ${hybrid ? `rules + trained tier + local model (${cfg.llmModel})` : 'rules + trained tier, no model'}`);
console.log(`  right ${all.right} (${summary.accuracy}%) · wrong action ${all.wrong} (${summary.wrongRate}%) · missed ${all.missed} · right action, wrong detail ${all.params}`);
console.log(`  Hinglish ${summary.hinglish} · changes ${summary.writes} · ${summary.msPerRequest} ms a request`);
console.log('  by noise:', byNoise.map((b) => `${b.label} ${pct(b.right, b.n)}%`).join(' · '));
console.log('\n  weakest intents:');
for (const i of intents.slice(0, 15)) console.log(`    ${String(pct(i.right, i.n)).padStart(5)}%  ${i.intent}  (${i.right}/${i.n}, wrong ${i.wrong}, missed ${i.missed}, detail ${i.params})`);
if (show) {
  console.log(`\n  failures (first ${show}):`);
  const seenPattern = new Set();
  let shown = 0;
  for (const r of rows.filter((x) => x.verdict !== 'right')) {
    if (shown >= show) break;
    if (seenPattern.has(r.pattern) && !argv.includes('--all-failures')) continue;
    seenPattern.add(r.pattern);
    shown += 1;
    console.log(`    [${r.verdict}] ${r.text}\n        want ${r.kind || r.plan.join(' > ')}${r.params ? ` ${JSON.stringify(r.params)}` : ''}  got ${r.got.join(' > ') || r.talk || '(nothing)'}${r.verdict === 'params' ? ` ${JSON.stringify(r.gotParams)}` : ''}`);
  }
}
