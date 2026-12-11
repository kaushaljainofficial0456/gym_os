#!/usr/bin/env node
// Score Jarvis's planner on the labelled sets in src/services/jarvis/evalset.js.
//
//   node scripts/jarvis-eval.js                 the rules on the core set (free, offline)
//   node scripts/jarvis-eval.js --brain model   the configured model alone (JARVIS_LLM_*)
//   node scripts/jarvis-eval.js --brain hybrid  what production does in fallback mode:
//                                               the rules, and the model only when the
//                                               rules cannot place the request
//   --set core | unseen | all    which requests (default core). "unseen" is phrasing the
//                                rules were not written for: it measures what a model adds.
//   --model                      same as --brain model
//   --json                       machine-readable output
//
// A case passes when the planned action ids match the label in order (and
// the labelled params match). Nothing is ever run: only plans are made.
import { EVALSET, EVALSET_UNSEEN } from '../src/services/jarvis/evalset.js';
import { parse } from '../src/services/jarvis/parser.js';
import { plan } from '../src/services/jarvis/planner.js';
import { jarvisConfig } from '../src/services/jarvis/config.js';
import { llmAvailable, llmPlan } from '../src/services/jarvis/llm.js';
import { ALL_PERMISSIONS } from '../src/services/manager/permissions.js';
import { dayKey } from '../src/utils/time.js';

const argv = process.argv.slice(2);
const opt = (name, d) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const brain = argv.includes('--model') ? 'model' : opt('brain', 'rules');
const setName = opt('set', 'core');
const cases = { core: EVALSET, unseen: EVALSET_UNSEEN, all: [...EVALSET, ...EVALSET_UNSEEN] }[setName];
if (!cases || !['rules', 'model', 'hybrid'].includes(brain)) { console.error('usage: --brain rules|model|hybrid --set core|unseen|all'); process.exit(2); }

const env = { today: dayKey(new Date(), 'Asia/Kolkata'), tz: 'Asia/Kolkata' };
const portal = { permissions: ALL_PERMISSIONS };
const cfg = jarvisConfig();
// A list is on screen, as after "who expires this week?", so refinements make sense.
const context = { lastList: { kind: 'members', label: 'members expiring this week', items: [{ id: 'x', name: 'Asha' }], at: Date.now() } };

if (brain !== 'rules' && !llmAvailable(cfg)) {
  console.error('No free model is configured. Set JARVIS_LLM_PROVIDER=ollama (and JARVIS_LLM_MODEL) or openai_compat with a local JARVIS_LLM_BASE_URL.');
  process.exit(2);
}

const sub = (want, got) => Object.entries(want || {}).every(([k, v]) => (v && typeof v === 'object' ? sub(v, got?.[k]) : got?.[k] === v));

const rows = [];
for (const c of cases) {
  const t0 = Date.now();
  let steps = [];
  let error = null;
  let used = brain;
  try {
    if (brain === 'model') steps = await llmPlan(cfg, c.text, { portal, hints: { hasList: true, listLabel: 'members expiring this week', listSize: 6 }, env });
    else if (brain === 'hybrid') {
      const r = await plan(c.text, { cfg: { ...cfg, llmMode: 'fallback' }, env, portal, context });
      steps = r.steps || [];
      used = r.brain;
      if (r.brainNote) error = r.brainNote;
    } else steps = parse(c.text, env).steps || [];
  } catch (e) { error = e.message; }
  const got = steps.map((s) => s.action);
  const pass = JSON.stringify(got) === JSON.stringify(c.plan) && (!c.params || sub(c.params, steps[0]?.params));
  rows.push({ text: c.text, want: c.plan, got, pass, error, used, ms: Date.now() - t0 });
}

const passed = rows.filter((r) => r.pass).length;
const ms = rows.map((r) => r.ms).sort((a, b) => a - b);
const summary = {
  brain: brain === 'rules' ? 'rules' : `${brain} (${cfg.llmProvider}:${cfg.llmModel || process.env.OLLAMA_MODEL || 'default'})`,
  set: setName,
  cases: rows.length,
  passed,
  accuracy: Math.round((passed / rows.length) * 1000) / 10,
  errors: rows.filter((r) => r.error).length,
  modelAsked: brain === 'hybrid' ? rows.filter((r) => String(r.used).startsWith('model')).length : undefined,
  p50ms: ms[Math.floor(ms.length / 2)],
  p95ms: ms[Math.min(ms.length - 1, Math.floor(ms.length * 0.95))],
  maxms: ms.at(-1),
};

if (argv.includes('--json')) {
  console.log(JSON.stringify({ summary, failures: rows.filter((r) => !r.pass) }, null, 2));
} else {
  for (const r of rows.filter((x) => !x.pass)) console.log(`FAIL  ${r.text}\n      want ${r.want.join(' > ') || '(nothing)'}\n      got  ${r.got.join(' > ') || '(nothing)'}${r.error ? `  [${r.error}]` : ''}`);
  console.log(`\n${summary.brain} on ${setName}: ${passed}/${rows.length} (${summary.accuracy}%) · errors ${summary.errors}${summary.modelAsked != null ? ` · model asked ${summary.modelAsked}x` : ''} · p50 ${summary.p50ms} ms · p95 ${summary.p95ms} ms · max ${summary.maxms} ms`);
}
process.exit(brain !== 'rules' || setName !== 'core' || passed === rows.length ? 0 : 1);
