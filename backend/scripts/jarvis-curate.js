#!/usr/bin/env node
/**
 * Turn used held-out sets into training for the trained tier.
 *
 * A held-out set, once its failures have been read, no longer measures
 * anything, but its sentences are still wording nobody on Jarvis wrote.
 * This keeps the ones a second look agrees with and writes them to
 * src/services/jarvis/learned.js, which the trained tier reads alongside
 * training.js. A fresh set, never trained on, stays the test.
 *
 *   node scripts/jarvis-curate.js --in a.json,b.json [--out file] [--no-check]   # the check needs Ollama
 *
 * What is kept:
 *  - names the generator was told to use, and other capitalised words the
 *    training doesn't know, become the name marker, so a name is never
 *    learned as a word;
 *  - a merged action's old label becomes the action it was merged into;
 *  - a sentence the rules already plan as something else, or refuse, is
 *    dropped: the trained tier only answers where the rules don't, so such
 *    a sentence is either labelled wrong or would teach it to undo a rule
 *    (or a refusal);
 *  - with the check (the default), the local model is asked once per
 *    sentence, at temperature 0, whether the sentence asks for that action;
 *    a "no" is dropped. The generator wrote some sentences that ask for
 *    something else, and those would teach the wrong thing.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAction, canonicalId } from '../src/services/jarvis/registry.js';
import { expandTraining, words, stem, COMMON } from '../src/services/jarvis/intent.js';
import { parse } from '../src/services/jarvis/parser.js';
import { normalizeHinglish } from '../src/services/jarvis/hinglish.js';
import { dayKey } from '../src/utils/time.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const opt = (name, d) => { const i = argv.indexOf(`--${name}`); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : d; };
const inputs = String(opt('in', '')).split(',').filter(Boolean);
const out = opt('out', path.join(here, '..', 'src', 'services', 'jarvis', 'learned.js'));
const check = !argv.includes('--no-check');
if (!inputs.length) { console.error('usage: --in a.json,b.json [--out file] [--no-check]'); process.exit(2); }

// The names jarvis-heldout.js gives the generator (keep in step).
const GIVEN = ['Priya Nair', 'Imran Khan', 'Vikas Yadav', 'Kiran Rao', 'Nisha Gupta', 'Rahul', 'Aman', 'Sneha', 'Pooja', 'Anjali', 'Rohit', 'Meera', 'Farhan', 'Deepak', 'Arjun', 'Simran', 'Rohan', 'Neha', 'Vikram', 'Sameer', 'Priya', 'Imran', 'Vikas', 'Kiran', 'Nisha'];
const KNOWN = new Set(['whatsapp', 'sms', 'upi', 'gst', 'pdf', 'csv', 'jarvis', 'gym', 'pt', 'ok', 'id', 'qr', 'ai', 'i']);

const vocab = new Set();
for (const e of expandTraining()) if (!e.learned) for (const w of words(e.text)) vocab.add(stem(w));
const env = { today: dayKey(new Date(), 'Asia/Kolkata'), tz: 'Asia/Kolkata' };

/** Do the rules plan this as something else, or refuse it? */
function rulesDisagree(text, id) {
  for (const t of new Set([text, normalizeHinglish(text)])) {
    const r = parse(t, env);
    if (r.unsupported && !r.steps?.length) return true;
    if (r.steps?.length && !r.steps.some((st) => canonicalId(st.action) === id)) return true;
  }
  return false;
}

function anonymise(text) {
  let t = text;
  for (const n of GIVEN) t = t.replace(new RegExp(`\\b${n.replace(/ /g, '\\s+')}\\b`, 'gi'), 'Zqname');
  // other capitalised words the training doesn't know, past the first word
  t = t.replace(/(\S)(\s+)([A-Z][a-z]{2,})\b/g, (m, before, sp, w) => {
    const lw = w.toLowerCase();
    return vocab.has(stem(lw)) || COMMON.has(lw) || KNOWN.has(lw) ? m : `${before}${sp}Zqname`;
  });
  return t.replace(/Zqname(?:\s+Zqname)+/g, 'Zqname');
}

async function agrees(text, action) {
  const base = process.env.OLLAMA_BASE_URL || 'http://127.0.0.1:11434';
  const model = process.env.JARVIS_LLM_MODEL || 'qwen3:4b-instruct-2507-q4_K_M';
  const prompt = [
    'A gym owner said this to the assistant in their gym software:',
    `"${text}"`,
    '',
    `Is the owner asking for this, and not for something else? ${action.title}: ${action.description}`,
    'Answer with one word: yes or no.',
  ].join('\n');
  const res = await fetch(`${base}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model, stream: false, messages: [{ role: 'user', content: prompt }], options: { temperature: 0, num_predict: 4 } }),
  });
  const body = await res.json();
  return /^\s*yes\b/i.test(String(body.message?.content || ''));
}

const cases = [];
for (const f of inputs) for (const c of JSON.parse(readFileSync(f, 'utf8')).cases) cases.push(c);
const kept = [];
const seen = new Set();
let dropped = 0;
let ruled = 0;
let i = 0;
for (const c of cases) {
  i += 1;
  const id = canonicalId(c.action);
  const action = getAction(id);
  if (!action) continue;
  const text = anonymise(c.text).replace(/\s+/g, ' ').trim();
  const key = `${id}|${text.toLowerCase()}`;
  if (seen.has(key)) continue;
  seen.add(key);
  if (rulesDisagree(c.text, id)) { ruled += 1; continue; }
  if (check && !(await agrees(c.text, action))) { dropped += 1; continue; }
  kept.push({ label: id, text });
  if (i % 100 === 0) console.log(`${i}/${cases.length} kept ${kept.length}, dropped ${dropped}`);
}
kept.sort((a, b) => a.label.localeCompare(b.label) || a.text.localeCompare(b.text));
const by = {};
for (const k of kept) (by[k.label] ||= []).push(k.text);
const src = `// Generated by scripts/jarvis-curate.js from used held-out sets
// (${inputs.map((f) => path.basename(f)).join(', ')}): sentences a local model wrote
// for each action, kept where the rules don't plan something else${check ? ' and a second look at temperature 0 agreed' : ''}.
// Names are replaced by the name marker. Do not edit by hand; regenerate.
// A set listed here is never a test set again.
export const LEARNED_FROM = ${JSON.stringify(inputs.map((f) => path.basename(f)))};
export const LEARNED = ${JSON.stringify(by, null, 1)};
`;
writeFileSync(out, src);
console.log(`kept ${kept.length} of ${cases.length} (${ruled} the rules plan otherwise or refuse, ${dropped} dropped by the check) -> ${out}`);
