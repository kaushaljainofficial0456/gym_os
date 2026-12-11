#!/usr/bin/env node
// Score Jarvis's planner on the labelled set in src/services/jarvis/evalset.js.
//
//   node scripts/jarvis-eval.js            the built-in rules (free, offline)
//   node scripts/jarvis-eval.js --model    the model configured by JARVIS_LLM_*
//                                          (e.g. JARVIS_LLM_PROVIDER=ollama
//                                           JARVIS_LLM_MODEL=qwen3:4b)
//   add --json for machine-readable output
//
// A case passes when the planned action ids match the label in order (and
// the labelled params match). "Valid" counts plans that survive validation.
// Model mode never runs an action: it only plans. It reports latency too,
// because a slow local model is a worse experience than the rules.
import { EVALSET } from '../src/services/jarvis/evalset.js';
import { parse } from '../src/services/jarvis/parser.js';
import { jarvisConfig } from '../src/services/jarvis/config.js';
import { llmAvailable, llmPlan } from '../src/services/jarvis/llm.js';
import { ALL_PERMISSIONS } from '../src/services/manager/permissions.js';
import { dayKey } from '../src/utils/time.js';

const args = new Set(process.argv.slice(2));
const useModel = args.has('--model');
const env = { today: dayKey(new Date(), 'Asia/Kolkata'), tz: 'Asia/Kolkata' };
const portal = { permissions: ALL_PERMISSIONS };
const cfg = jarvisConfig();

if (useModel && !llmAvailable(cfg)) {
  console.error('No free model is configured. Set JARVIS_LLM_PROVIDER=ollama (and JARVIS_LLM_MODEL) or openai_compat with a local JARVIS_LLM_BASE_URL.');
  process.exit(2);
}

const sub = (want, got) => Object.entries(want || {}).every(([k, v]) => (v && typeof v === 'object' ? sub(v, got?.[k]) : got?.[k] === v));

const rows = [];
for (const c of EVALSET) {
  const t0 = Date.now();
  let steps = [];
  let error = null;
  try {
    if (useModel) steps = await llmPlan(cfg, c.text, { portal, hints: { hasList: true, listLabel: 'members expiring this week', listSize: 6 }, env });
    else steps = parse(c.text, env).steps || [];
  } catch (e) { error = e.message; }
  const got = steps.map((s) => s.action);
  const pass = !error && JSON.stringify(got) === JSON.stringify(c.plan) && (!c.params || sub(c.params, steps[0]?.params));
  rows.push({ text: c.text, want: c.plan, got, pass, error, ms: Date.now() - t0 });
}

const passed = rows.filter((r) => r.pass).length;
const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
const summary = {
  brain: useModel ? `${cfg.llmProvider}:${cfg.llmModel || 'default'}` : 'rules',
  cases: rows.length,
  passed,
  accuracy: Math.round((passed / rows.length) * 1000) / 10,
  errors: rows.filter((r) => r.error).length,
  p50ms: ms[Math.floor(ms.length / 2)],
  p95ms: ms[Math.floor(ms.length * 0.95)],
};

if (args.has('--json')) {
  console.log(JSON.stringify({ summary, failures: rows.filter((r) => !r.pass) }, null, 2));
} else {
  for (const r of rows.filter((x) => !x.pass)) console.log(`FAIL  ${r.text}\n      want ${r.want.join(' > ') || '(nothing)'}\n      got  ${r.got.join(' > ') || '(nothing)'}${r.error ? `  [${r.error}]` : ''}`);
  console.log(`\n${summary.brain}: ${passed}/${rows.length} (${summary.accuracy}%) · errors ${summary.errors} · p50 ${summary.p50ms} ms · p95 ${summary.p95ms} ms`);
}
process.exit(passed === rows.length || useModel ? 0 : 1);
