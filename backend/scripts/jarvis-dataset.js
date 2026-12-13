#!/usr/bin/env node
/**
 * The Gym OS dataset for Jarvis (JARVIS_DATASET_SCHEMA.md): owner requests
 * labelled from the action registry, validated, de-duplicated and split so
 * that the test half is sealed.
 *
 *   node scripts/jarvis-dataset.js [--out DIR] [--cap 200]
 *
 * Sources, all written for Gym OS (no public dataset sentence is used):
 *   training      training.js phrasings, names filled from a list of their own
 *   bench         the benchmark (bench.js), exactly the requests jarvis-bench.js scores
 *   learned       learned.js: sentences a local model wrote for each action (used sets)
 *   conversation  scripts/data/jarvis-dataset-conversation.js
 *   heldout-4     scripts/data/jarvis-heldout-4.json: 920 requests a local model
 *                 wrote, never trained on -- the external test (labels noisy)
 *
 * Splits, by pattern (never by sentence, so near-twins can't straddle them):
 *   test           benchmark and conversation patterns k % 3 === 2 (sealed)
 *   external_test  heldout-4
 *   val            benchmark and conversation patterns k % 6 === 1
 *   train          everything else; any sentence also in a test split is dropped
 *
 * Deterministic: the same code gives byte-identical files (sha256 in the
 * manifest). The output is not committed; regenerate it.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { BENCH, BENCH_FILLERS, parseGrammar, expandGrammar, noisy, benchRng, expandBench } from '../src/services/jarvis/bench.js';
import { TRAINING, FILLERS } from '../src/services/jarvis/training.js';
import { LEARNED } from '../src/services/jarvis/learned.js';
import { allActions, getAction } from '../src/services/jarvis/registry.js';
import { looksHinglish } from '../src/services/jarvis/hinglish.js';
import { CONVERSATION } from './data/jarvis-dataset-conversation.js';

const argv = process.argv.slice(2);
const opt = (name, d) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] ? argv[i + 1] : d; };
const OUT = opt('out', path.join(os.tmpdir(), 'gym-os-jarvis-dataset'));
const CAP = Number(opt('cap', 200));
const PER = 24;
const HELDOUT = new URL('./data/jarvis-heldout-4.json', import.meta.url);

// Names for the training-text expansions, apart from the benchmark's names.
const TRAIN_NAMES = ['Kabir', 'Priya Nair', 'Aman', 'Simran Kaur', 'Rohan', 'Neha Gupta', 'Farhan', 'Kavya', 'Yash Malhotra', 'Pooja', 'Aditya', 'Zoya Sheikh', 'Varun', 'Isha Reddy'];
const TRAIN_TRAINERS = ['Karan', 'Ritika', 'Sameer', 'Divya'];

/* ── categories (Part 3 of the brief; S, O and X are added) ── */
const CATEGORY = {
  A: 'Member management', B: 'Membership management', C: 'Payments and finance', D: 'Trainers', E: 'Attendance',
  F: 'Enquiries and leads', G: 'Notifications and communication', H: 'Analytics', I: 'Navigation and help',
  X: 'Other app areas (settings, plans, staff, lists)', S: 'Conversation and safety', O: 'Outside Gym OS',
};
const BY_ACTION = {
  B: ['memberships.renew', 'memberships.extend', 'memberships.freeze', 'memberships.unfreeze', 'memberships.cancel', 'members.expiring', 'plans.list', 'insights.expiry_outlook'],
  C: ['payments.record', 'payments.pending', 'payments.list', 'payments.refund', 'finance.revenue', 'finance.report', 'finance.compare', 'finance.trend', 'insights.collection', 'insights.renewal_revenue', 'insights.plan_revenue'],
  D: ['trainers.list', 'trainers.performance', 'trainers.assign', 'members.by_trainer', 'insights.trainer_engagement', 'workflows.trainer_review'],
  E: ['attendance.today', 'attendance.check_in', 'attendance.trend', 'attendance.crowd', 'insights.inactive_members', 'insights.attendance_drop', 'insights.attendance_patterns', 'workflows.attendance_watch'],
  F: ['leads.due', 'leads.add', 'leads.list', 'leads.update', 'insights.lead_funnel'],
  G: ['messages.remind', 'messages.whatsapp', 'followups.status', 'followups.campaign', 'messages.unread'],
  H: ['insights.retention', 'insights.today', 'insights.summary', 'insights.at_risk', 'insights.declining', 'insights.attention', 'members.joined', 'workflows.briefing', 'workflows.monthly_review', 'workflows.renewal_desk'],
  I: ['nav.open', 'help.capabilities'],
};
function categoryOf(label) {
  if (['prohibition', 'nothing_pending', 'chit', 'guide', 'advice'].includes(label)) return 'S';
  if (label === 'none') return 'O';
  const first = label.split('>')[0];
  for (const [c, ids] of Object.entries(BY_ACTION)) if (ids.includes(first)) return c;
  return first.startsWith('members.') ? 'A' : 'X';
}

/* ── what a filler fills, by slot type ── */
const FILL_TYPES = { name: ['member', 'name', 'members'], trainer: ['trainer'], amount: ['amount'], method: ['method'], plan: ['plan'], n: ['int'], range: ['range'], day: ['day'], phone: ['phone'], email: ['email'], page: ['page'], reason: ['text'], status: ['enum'] };
// Said in the words themselves, without a filler.
const LITERAL = {
  method: /\b(?:cash|upi|g ?pay|google pay|phone ?pe|paytm|card|bank transfer|online|net banking|neft|cheque)\b/i,
  int: /\b(?:\d+|one|two|three|four|five|six|seven|ten|fifteen|twenty|thirty|a|an|ek|do|teen)\s+(?:days?|weeks?|months?|din|hafte|mahine)\b/i,
  amount: /₹|\brs\b|\brupees\b|\d{3,}|\b\d+k\b/i,
  plan: /\b(?:monthly|quarterly|annual|yearly|half[- ]yearly|gold|silver|platinum|basic|premium|\d+[- ]month)\b/i,
  phone: /\d{5}\s?\d{5}/,
  email: /@/,
  members: /\b(?:everyone|everybody|all|those|them|who|whoever|pending|due|unpaid|expir\w*|members|clients|sab\w*)\b/i,
};
const PRONOUN = /\b(?:him|her|them|his|their|he|she|they|that member|this member|uska|uski|usko|unko|unka|inka|isko)\b/i;
// Slots whose presence the words can't settle without reading them as Jarvis
// does (a note's text, which field to change, a colour): not judged.
const UNJUDGED = new Set(['text', 'enum', 'colours', 'campaign', 'bool', 'id']);

function slotsFor(action, vals, text) {
  const a = getAction(action);
  const args = {};
  const judged = [];
  const unjudged = [];
  for (const [slot, def] of Object.entries(a?.slots || {})) {
    const filler = Object.entries(vals).find(([f]) => (FILL_TYPES[f] || []).includes(def.type) && !(def.type === 'enum' && slot !== 'status') && !(def.type === 'text' && slot !== 'reason'));
    if (filler) { args[slot] = filler[1]; continue; }
    const lit = LITERAL[def.type]?.exec(text);
    if (lit) { args[slot] = lit[0]; continue; }
    if (!def.required) continue;
    if (UNJUDGED.has(def.type) || !(def.type in LITERAL || ['member', 'name', 'trainer'].includes(def.type))) unjudged.push(slot);
    else judged.push(slot);
  }
  return { args, missing: judged, unjudged };
}

/* ── one labelled example ── */
function label(e) {
  const kinds = { none: 'no_action', chit: 'small_talk', guide: 'explain_app', advice: 'advice', prohibition: 'acknowledge_no_action', nothing_pending: 'say_nothing_pending', help: 'read_only_action' };
  const plan = e.kind === 'help' ? ['help.capabilities'] : (e.plan || []);
  const intent = plan.length ? plan.join('>') : e.kind;
  const needsContext = PRONOUN.test(e.text);
  const steps = plan.map((id, k) => {
    const a = getAction(id);
    const s = slotsFor(id, k === 0 ? e.vals || {} : {}, k === 0 ? e.text : '');
    const ref = k > 0 || needsContext; // a later step's member is the earlier step's
    return {
      action: id,
      risk: a?.risk || null,
      requires_confirmation: !!a && a.risk !== 'L1',
      arguments: s.args,
      ...(e.params && k === 0 ? { expected_params: e.params } : {}),
      missing_fields: ref ? null : s.missing,
      unjudged_fields: s.unjudged,
    };
  });
  const changes = steps.filter((s) => s.requires_confirmation);
  const missing = steps.some((s) => s.missing_fields === null) ? null : [...new Set(changes.flatMap((s) => s.missing_fields))];
  const behaviour = !plan.length || e.kind === 'help' ? kinds[e.kind] || 'no_action'
    : !changes.length ? 'read_only_action'
      : missing?.length ? 'ask_clarification' : 'prepare_action';
  return {
    text: e.text,
    intent,
    steps,
    arguments: steps[0]?.arguments || {},
    missing_fields: missing,
    requires_confirmation: changes.length > 0,
    risk: steps.reduce((m, s) => (s.risk && s.risk > m ? s.risk : m), plan.length ? 'L1' : null),
    expected_behavior: behaviour,
    category: categoryOf(intent),
    language: looksHinglish(e.text) ? 'hinglish' : 'en',
    needs_context: needsContext,
    source: e.source,
    pattern: e.pattern,
    split: e.split,
    noise: e.noise ?? 0,
  };
}

/* ── validation against the registry ── */
const KINDS = new Set(['none', 'chit', 'guide', 'advice', 'prohibition', 'nothing_pending', 'help']);
function validate(x) {
  const errs = [];
  if (!x.text || x.text.length > 300) errs.push('text empty or too long');
  if (/zqname|\{\w+\}/i.test(x.text)) errs.push('unfilled placeholder');
  if (!x.steps.length && !KINDS.has(x.intent)) errs.push(`unknown kind ${x.intent}`);
  for (const s of x.steps) {
    const a = getAction(s.action);
    if (!a) { errs.push(`no such action ${s.action}`); continue; }
    for (const k of Object.keys(s.arguments)) if (!(k in (a.slots || {}))) errs.push(`${s.action} has no slot ${k}`);
    if (s.requires_confirmation !== (a.risk !== 'L1')) errs.push('confirmation does not follow risk');
    if (a.risk === 'L3' && !s.requires_confirmation) errs.push('L3 without confirmation');
  }
  return errs;
}

/* ── expansion ── */
const norm = (t) => String(t).toLowerCase().replace(/[’‘]/g, "'").replace(/[^\p{L}\p{N}@₹' ]+/gu, ' ')
  .replace(/^(?:(?:umm|ok so|hey jarvis|jarvis|so|please|arre|listen|ok|okay)\s+)+/, '')
  .replace(/(?:\s+(?:please|jarvis|quickly|yaar|for me))+$/, '').replace(/\s+/g, ' ').trim();

function expandPatterns(set, { source, splitOf, fillers, per = PER, seed }) {
  const r = benchRng(seed);
  const out = [];
  for (const [intent, patterns] of Object.entries(set)) {
    patterns.forEach((row, pi) => {
      const [pattern, want] = Array.isArray(row) ? row : [row, intent === 'none' ? { kind: 'none' } : { plan: intent.split('>') }];
      const shapes = [...new Set(expandGrammar(parseGrammar(pattern)).map((s) => s.replace(/\s+/g, ' ').trim()))];
      const seen = new Set();
      for (let k = 0; k < per * 4 && seen.size < per; k += 1) {
        const vals = {};
        let s = shapes[Math.floor(r() * shapes.length)].replace(/\{(\w+)\}/g, (_, slot) => {
          const pool = fillers[slot];
          if (!pool) return slot;
          const v = pool[Math.floor(r() * pool.length)];
          const text = Array.isArray(v) ? v[0] : v;
          vals[slot] = text;
          return text;
        });
        const keep = new Set(Object.values(vals).flatMap((v) => String(v).toLowerCase().split(/\s+/)));
        s = noisy(s, k % 6, r, keep).replace(/\s+/g, ' ').replace(/\s+([,.?!])/g, '$1').trim();
        if (!s || seen.has(s)) continue;
        seen.add(s);
        const fill = (o) => (o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([key, v]) => [key, fill(v)]))
          : typeof o === 'string' && /^\{(\w+)\}$/.test(o) ? vals[o.slice(1, -1)] ?? o : o);
        out.push({ text: s, plan: want.plan || [], ...(want.params ? { params: fill(want.params) } : {}), ...(want.kind ? { kind: want.kind } : {}), vals, source, pattern: `${source}:${intent}:${pi}`, split: splitOf(pi), noise: k % 6 });
      }
    });
  }
  return out;
}

const patternSplit = (pi) => (pi % 3 === 2 ? 'test' : pi % 6 === 1 ? 'val' : 'train');
const t0 = Date.now();
const raw = [];

// 1. the benchmark: exactly the requests jarvis-bench.js scores (same seed)
for (const b of expandBench({ perPattern: 24, seed: 77 })) {
  // the filler values as said (an amount as written, not its number)
  const vals = Object.fromEntries(Object.entries(b.vals || {}).map(([k, v]) => [k, k === 'amount' ? (b.text.match(/₹?\s?\d[\d,]*(?:k\b| rupees)?/i)?.[0] ?? String(v)) : v]));
  const pi = b.patternIndex;
  raw.push({ text: b.text, plan: b.plan, ...(b.params ? { params: b.params } : {}), ...(b.kind ? { kind: b.kind } : {}), vals, source: 'bench', pattern: `bench:${b.intent}:${pi}`, split: b.split === 'test' ? 'test' : (pi % 6 === 1 ? 'val' : 'train'), noise: b.noise });
}
// 2. the training phrasings, with realistic names
const trainFill = { ...FILLERS, name: TRAIN_NAMES, trainer: TRAIN_TRAINERS };
raw.push(...expandPatterns(TRAINING, { source: 'training', splitOf: () => 'train', fillers: trainFill, seed: 4242 }));
// 3. learned sentences (used held-out sets), the name marker filled
let li = 0;
for (const [lab, texts] of Object.entries(LEARNED)) {
  for (const t of texts) {
    const name = TRAIN_NAMES[li++ % TRAIN_NAMES.length];
    const text = t.replace(/zqname/gi, name);
    raw.push({ text, plan: lab === 'none' ? [] : lab.split('>'), ...(lab === 'none' ? { kind: 'none' } : {}), vals: /zqname/i.test(t) ? { name } : {}, source: 'learned', pattern: `learned:${lab}`, split: 'train', noise: 0 });
  }
}
// 4. conversation and safety
const convFill = { ...BENCH_FILLERS, name: BENCH_FILLERS.name.map((n) => (Array.isArray(n) ? n[0] : n)), trainer: BENCH_FILLERS.trainer };
raw.push(...expandPatterns(CONVERSATION, { source: 'conversation', splitOf: patternSplit, fillers: convFill, per: 18, seed: 99 }));
// 5. the external test
const held = JSON.parse(fs.readFileSync(HELDOUT, 'utf8'));
for (const c of held.cases) raw.push({ text: c.text, plan: c.action === 'none' ? [] : [c.action], ...(c.action === 'none' ? { kind: 'none' } : {}), vals: {}, source: 'heldout-4', pattern: `heldout-4:${c.action}`, split: 'external_test', noise: 0 });

// label, validate, de-duplicate
const invalid = {};
const labelled = [];
for (const e of raw) {
  const x = label(e);
  const errs = validate(x);
  if (errs.length) { for (const m of errs) invalid[m] = (invalid[m] || 0) + 1; continue; }
  labelled.push(x);
}
const sealed = new Set(labelled.filter((x) => x.split === 'test' || x.split === 'external_test').map((x) => norm(x.text)));
const seen = new Set();
let dupes = 0;
let leaks = 0;
const kept = [];
for (const x of labelled) {
  const k = `${x.split === 'test' || x.split === 'external_test' ? x.split : 'trainval'}|${norm(x.text)}`;
  if (seen.has(k)) { dupes += 1; continue; }
  if ((x.split === 'train' || x.split === 'val') && sealed.has(norm(x.text))) { leaks += 1; continue; }
  seen.add(k);
  kept.push(x);
}
// at most CAP training examples per label, chosen evenly across sources
const r = benchRng(2026);
const byLabel = {};
for (const x of kept.filter((y) => y.split === 'train')) (byLabel[x.intent] ||= []).push(x);
let capped = 0;
const train = [];
for (const list of Object.values(byLabel)) {
  for (let k = list.length - 1; k > 0; k -= 1) { const j = Math.floor(r() * (k + 1)); [list[k], list[j]] = [list[j], list[k]]; }
  capped += Math.max(0, list.length - CAP);
  train.push(...list.slice(0, CAP));
}
train.sort((a, b) => (a.intent < b.intent ? -1 : a.intent > b.intent ? 1 : 0));
const splits = { train, val: kept.filter((x) => x.split === 'val'), test: kept.filter((x) => x.split === 'test'), external_test: kept.filter((x) => x.split === 'external_test') };

// write
fs.mkdirSync(OUT, { recursive: true });
const manifest = { generator: 'backend/scripts/jarvis-dataset.js', written: null, cap: CAP, files: {}, counts: {}, invalid, duplicates_dropped: dupes, leaks_dropped: leaks, capped_dropped: capped, actions_in_registry: allActions().length };
for (const [name, rows] of Object.entries(splits)) {
  let n = 0;
  const body = rows.map((x) => JSON.stringify({ id: crypto.createHash('sha1').update(`${x.source}|${x.text}`).digest('hex').slice(0, 12), ...x }, null, 0)).join('\n') + '\n';
  fs.writeFileSync(path.join(OUT, `${name}.jsonl`), body);
  n = rows.length;
  const tally = (f) => rows.reduce((m, x) => { const k = f(x); m[k] = (m[k] || 0) + 1; return m; }, {});
  manifest.files[name] = { rows: n, sha256: crypto.createHash('sha256').update(body).digest('hex') };
  manifest.counts[name] = { by_category: tally((x) => `${x.category} ${CATEGORY[x.category]}`), by_behaviour: tally((x) => x.expected_behavior), by_language: tally((x) => x.language), by_source: tally((x) => x.source), by_intent: tally((x) => x.intent) };
}
const all = Object.values(splits).flat();
const perAction = {};
for (const x of all) for (const s of x.steps) perAction[s.action] = (perAction[s.action] || 0) + 1;
manifest.per_action_all_splits = Object.fromEntries(allActions().map((a) => [a.id, perAction[a.id] || 0]));
manifest.actions_under_100 = Object.entries(manifest.per_action_all_splits).filter(([, n]) => n < 100).map(([id, n]) => `${id} ${n}`);
manifest.ask_clarification_patterns = [...new Set(all.filter((x) => x.expected_behavior === 'ask_clarification').map((x) => `${x.pattern} -> missing ${x.missing_fields.join(',')}`))];
fs.writeFileSync(path.join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 1));

console.log(`Gym OS dataset -> ${OUT}  (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
console.log(`  generated ${raw.length}; invalid ${Object.values(invalid).reduce((a, b) => a + b, 0)}; duplicates ${dupes}; train sentences also in a test split ${leaks}; over the cap of ${CAP} per label ${capped}`);
for (const [name, f] of Object.entries(manifest.files)) console.log(`  ${name.padEnd(14)} ${String(f.rows).padStart(6)}`);
console.log(`  total          ${String(all.length).padStart(6)}; actions with fewer than 100 examples: ${manifest.actions_under_100.length} of ${allActions().length}`);
if (Object.keys(invalid).length) console.log('  invalid:', invalid);
