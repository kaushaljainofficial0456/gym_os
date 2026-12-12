#!/usr/bin/env node
/**
 * A held-out test set for Jarvis that nobody who works on Jarvis wrote.
 *
 * The benchmark in bench.js was written by the same hand that wrote the
 * rules, and its sealed half has been scored, so it no longer tells the
 * truth about new wording. This writes a fresh set with a local model,
 * from nothing but each action's title, description and one example, and
 * scores Jarvis on it.
 *
 *   node scripts/jarvis-heldout.js gen [--per 12] [--seed 4242] [--style typed|spoken|chat|hindi|situation|staff|ramble] [--out file]   # needs Ollama
 *   node scripts/jarvis-heldout.js score [--in file] [--hybrid] [--show 0]
 *
 * Rules for an honest number: generate, score once, and do not read the
 * failures before the work they are meant to measure is done. Once read,
 * a set is a practice set; write a new one.
 *
 * Scoring: right when the planned steps include the action the request
 * was written for (or the action it was merged into -- see MERGED; a strict
 * line ignores that); wrong when something else was planned; missed when
 * nothing was. The set is written by a small model, so some labels are
 * off -- the same for every run, so a before/after difference is real.
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { allActions } from '../src/services/jarvis/registry.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const mode = argv[0];
const opt = (name, d) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const file = opt(mode === 'gen' ? 'out' : 'in', path.join(here, 'data', 'jarvis-heldout.json'));

const NAMES = ['Rahul', 'Priya Nair', 'Aman', 'Sneha', 'Imran Khan', 'Pooja', 'Vikas Yadav', 'Anjali', 'Rohit', 'Meera', 'Farhan', 'Kiran Rao', 'Deepak', 'Nisha Gupta', 'Arjun', 'Simran'];
const TRAINERS = ['Rohan', 'Neha', 'Vikram', 'Sameer'];
// typed (default), spoken (what a speech recogniser writes down) or chat
// (thumbed out on a phone, and often saying the situation, not the task)
const STYLE = opt('style', 'typed');
const STYLES = {
  typed: 'The gym owner speaks to it in everyday words, the way people really talk: short or long, casual, sometimes with a typo, sometimes in Hinglish (Hindi written in English letters, mixed with English).',
  spoken: 'The gym owner talks to it out loud, busy at the front desk, and a speech recogniser writes down what was said: all lowercase, no punctuation, sometimes starting with a filler ("okay", "so", "hey", "umm", "acha"), sometimes a half sentence, sometimes rambling with extra words, sometimes in Hinglish (Hindi written in English letters, mixed with English).',
  chat: 'The gym owner types to it on a phone in a hurry, the way people text: lowercase, short forms (pls, plz, u, r, mem, amt, rs, w/o, thx), missing words, typos, sometimes in Hinglish (Hindi written in English letters, mixed with English). Often the owner does not name the task at all but says the situation that calls for it (for example "rahul just paid 1500 cash" rather than "record a payment").',
  // Practice styles: written to read the failures of and learn from, not to
  // score. No example sentences here: a small model copies them into every task.
  hindi: 'The gym owner speaks mostly Hindi, written in English letters, keeping only the gym words in English (payment, renewal, plan, trainer, member, reminder, attendance). Hindi word order: the person first, the verb last. Every request is about the task below and says it in its own words.',
  situation: 'The gym owner never names the task. They only say what happened, what they noticed or what is worrying them, and expect the assistant to work out what to do. Everyday English, sometimes Hinglish. Every request is about the task below and says it in its own words.',
  staff: 'The front desk manager speaks to it on the owner\'s behalf, busy, passing on what the owner or a member said or asked. Everyday English, sometimes Hinglish, sometimes long. Every request is about the task below and says it in its own words.',
  ramble: 'The gym owner is tired and stressed and talks a lot: a long sentence with background, a complaint or a worry, and the one request buried in the middle or at the end. Everyday English, sometimes Hinglish. Every request is about the task below and says it in its own words.',
};

async function generate() {
  const base = process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434';
  const model = process.env.JARVIS_LLM_MODEL || 'qwen3:4b-instruct-2507-q4_K_M';
  const per = Number(opt('per', 12));
  const actions = allActions().filter((a) => !a.hidden);
  const cases = [];
  let k = 0;
  for (const a of actions) {
    k += 1;
    const names = [0, 1, 2, 3].map((i) => NAMES[(k * 5 + i * 3) % NAMES.length]);
    const prompt = [
      'You are writing test data for a voice assistant built into gym management software in India.',
      STYLES[STYLE] || STYLES.typed,
      '',
      `Task the owner wants done: ${a.title}.`,
      `What it does: ${a.description}`,
      a.examples?.[0] ? `One example: "${a.examples[0]}"` : '',
      '',
      `Write ${per} different things the owner might say to get exactly this done. Make each one sound like a different person.`,
      `- About ${Math.round(per / 4)} of them in Hinglish.`,
      `- Where a member is needed, use these names: ${names.join(', ')}. Where a trainer is needed: ${TRAINERS.join(', ')}.`,
      '- Where money is needed, use amounts like 1500, 2,000 or 800.',
      '- Do not copy the example.',
      'Output only the requests, one per line. No numbering, no quotes, no explanations.',
    ].filter((x) => x !== '').join('\n');
    const t0 = Date.now();
    const res = await fetch(`${base}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model, stream: false, messages: [{ role: 'user', content: prompt }], options: { temperature: 0.9, seed: Number(opt('seed', 4242)) + k, num_predict: 900 } }),
    });
    const body = await res.json();
    const lines = String(body.message?.content || '').split(/\r?\n/)
      .map((l) => l.replace(/^\s*(?:\d+[.)]|[-*•])\s*/, '').replace(/^["“']|["”']$/g, '').trim())
      .filter((l) => l.length >= 4 && l.length <= 240 && !/^(?:here are|sure|note:)/i.test(l));
    const seen = new Set();
    for (const text of lines) {
      const key = text.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      cases.push({ action: a.id, text });
    }
    console.log(`${String(k).padStart(2)}/${actions.length} ${a.id}: ${lines.length} (${Date.now() - t0} ms)`);
  }
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ written: new Date().toISOString(), model, per, style: STYLE, note: 'Written by a local model from each action\'s title, description and one example. Labels are the action it was asked to write for.', cases }, null, 1));
  console.log(`wrote ${cases.length} requests to ${file}`);
}

async function score() {
  const { plan } = await import('../src/services/jarvis/planner.js');
  const { jarvisConfig } = await import('../src/services/jarvis/config.js');
  const { ALL_PERMISSIONS } = await import('../src/services/manager/permissions.js');
  const { dayKey } = await import('../src/utils/time.js');
  const set = JSON.parse(readFileSync(file, 'utf8'));
  const hybrid = argv.includes('--hybrid');
  const cfg = hybrid ? { ...jarvisConfig(), llmMode: 'fallback' } : { ...jarvisConfig(), llmProvider: 'none' };
  const env = { today: dayKey(new Date(), 'Asia/Kolkata'), tz: 'Asia/Kolkata' };
  const portal = { permissions: ALL_PERMISSIONS };
  const rows = [];
  const t0 = Date.now();
  for (const c of set.cases) {
    let r;
    try { r = await plan(c.text, { cfg, env, portal, context: null }); } catch (e) { r = { error: e.message }; }
    const got = (r.steps || []).map((s) => s.action);
    const strict = got.includes(c.action) ? 'right' : got.length ? 'wrong' : 'missed';
    const verdict = got.some((g) => same(g, c.action)) ? 'right' : strict;
    rows.push({ ...c, got, talk: r.talk || (r.chit ? 'chit' : undefined), brain: r.brain, verdict, strict });
  }
  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
  const n = rows.length;
  const right = rows.filter((r) => r.verdict === 'right').length;
  const wrong = rows.filter((r) => r.verdict === 'wrong').length;
  const missed = n - right - wrong;
  const sRight = rows.filter((r) => r.strict === 'right').length;
  const sWrong = rows.filter((r) => r.strict === 'wrong').length;
  console.log(`\nJarvis held-out set (${set.model}, ${set.written.slice(0, 10)}) · ${n} requests · ${hybrid ? `with the local model (${cfg.llmModel})` : 'no model'}`);
  console.log(`  right ${right} (${pct(right, n)}%) · wrong action ${wrong} (${pct(wrong, n)}%) · missed ${missed} (${pct(missed, n)}%) · ${Math.round((Date.now() - t0) / Math.max(1, n))} ms a request`);
  console.log(`  strict (a merged action's old id counts only as itself): right ${sRight} (${pct(sRight, n)}%) · wrong action ${sWrong} (${pct(sWrong, n)}%)`);
  const by = {};
  for (const r of rows) (by[r.action] ||= []).push(r);
  const weakest = Object.entries(by).map(([a, xs]) => ({ a, n: xs.length, right: xs.filter((x) => x.verdict === 'right').length })).sort((x, y) => x.right / x.n - y.right / y.n);
  console.log('  by action, weakest 10 (counts only):', weakest.slice(0, 10).map((w) => `${w.a} ${w.right}/${w.n}`).join(' · '));
  if (opt('json')) writeFileSync(opt('json'), JSON.stringify({ right, wrong, missed, n, rows }, null, 1));
  const show = Number(opt('show', 0));
  for (const r of rows.filter((x) => x.verdict !== 'right').slice(0, show)) console.log(`  [${r.verdict}] ${r.text}\n      want ${r.action}  got ${r.got.join(' > ') || r.talk || '(nothing)'}`);
}

/* Actions merged into one (2026-12-12): the old id and the one that does
   the job now are the same answer. Used the same way before and after the
   merge, so the comparison is fair; the strict line ignores it. */
const MERGED = [['workflows.collections', 'payments.pending'], ['workflows.win_back', 'insights.inactive_members']];
function same(a, b) { return a === b || MERGED.some((g) => g.includes(a) && g.includes(b)); }

if (mode === 'gen') await generate();
else if (mode === 'score') await score();
else console.log('usage: jarvis-heldout.js gen|score [--per 12] [--in file] [--out file] [--hybrid] [--show N] [--json file]');
