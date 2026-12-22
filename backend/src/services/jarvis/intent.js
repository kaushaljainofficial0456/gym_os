// ============================================================
// THE TRAINED TIER -- understanding what the rules were not written for.
//
// Built from the phrasings in training.js (several thousand example
// requests, generated from the patterns there) the first time it is
// needed, in-process: no service, no key, no cost, the same in production
// as on a laptop. Two scores per intent, averaged:
//
//   centroid   how close the request is to everything said for an intent
//   neighbour  how close it is to the single nearest example
//
// over TF-IDF features: words (lightly stemmed), word pairs, and letter
// triples (so "pendng paymnts" still lands near "pending payments").
// Words the training never used are taken to be names -- "renew Kabir"
// is learned from "renew Zqname" -- and become the member, trainer or
// lead the action needs.
//
// It never decides permission or risk: what it proposes goes through the
// same registry checks as a rule's plan, and a write it proposes is always
// shown for confirmation first (executor: step.guessed).
// ============================================================
import { TRAINING, TRAINING_LATER, FILLERS } from './training.js';
import { benchTraining } from './bench.js';
import { LEARNED } from './learned.js';
import { normalizeHinglish } from './hinglish.js';
import { getAction } from './registry.js';
import { hasGymWord, everydayWords } from './everyday.js';
import {
  parseAmount, parseMethod, parsePlan, parseDay, parseRange, parseWithin, parsePhone, parseEmail, spokenDigits, spokenEmail,
  statusOf, reasonOf, remindKind, inactiveDays, daysIn, navTarget, planNameOf, refinement, toInt,
} from './parser.js';

const NAME = 'zqname';
const PLACEHOLDERS = new Set([NAME, 'xnum', 'xphone', 'xemail']);
const PER_PATTERN = 48;

/* ── a tiny seeded random, so the model is the same on every machine ── */
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* ── the pattern grammar: (a|b) one of, [x] optional, {slot} a filler ── */
function parsePattern(src) {
  let i = 0;
  function seq(stop) {
    const items = [];
    let lit = '';
    const flush = () => { if (lit) { items.push({ t: 'lit', v: lit }); lit = ''; } };
    while (i < src.length) {
      const c = src[i];
      if (stop.includes(c)) break;
      if (c === '(' || c === '[') {
        flush();
        i += 1;
        const close = c === '(' ? ')' : ']';
        const alts = [seq(['|', close])];
        while (src[i] === '|') { i += 1; alts.push(seq(['|', close])); }
        i += 1; // the closing bracket
        if (c === '[') alts.push([]);
        items.push({ t: 'alt', v: alts });
      } else if (c === '{') {
        flush();
        const end = src.indexOf('}', i);
        items.push({ t: 'slot', v: src.slice(i + 1, end) });
        i = end + 1;
      } else { lit += c; i += 1; }
    }
    flush();
    return items;
  }
  return seq([]);
}

function count(items) {
  let n = 1;
  for (const it of items) if (it.t === 'alt') n *= it.v.reduce((s, a) => s + count(a), 0);
  return Math.min(n, 1e9);
}

function sample(items, rand) {
  let out = '';
  for (const it of items) {
    if (it.t === 'lit') out += it.v;
    else if (it.t === 'slot') { const f = FILLERS[it.v] || [it.v]; out += f[Math.floor(rand() * f.length)]; } else {
      const weights = it.v.map((a) => Math.max(1, Math.log2(1 + count(a))));
      let r = rand() * weights.reduce((s, w) => s + w, 0);
      let k = 0;
      while (k < it.v.length - 1 && r > weights[k]) { r -= weights[k]; k += 1; }
      out += sample(it.v[k], rand);
    }
  }
  return out;
}

// The benchmark's dev patterns teach the shapes training.js lacks; fewer
// examples each, so they add to what training.js teaches and never drown it.
const BENCH_PER = Number(process.env.JARVIS_BENCH_PER || 8);

// Starts like a question ("do memberships…", "kya…"), or ends like a Hinglish
// one ("…hai kya?"). A bare "?" doesn't count: "Kunal asked about joining,
// add it?" is a request. Nor do "can you…", "could you…": polite requests.
// A request put politely as a question is still a request: "kya aap rahul
// ko remind kar sakte ho", "do a renewal for Deepika".
const LEAD = '^(?:(?:ok(?:ay)?|so|hey|umm?|acha|achha|bhai|bhaiya|jarvis)[,\\s]+)*';
const QUESTION = new RegExp(`${LEAD}(?:do|does|did|is|are|was|were|has|have|should|what|which|who|whom|whose|when|where|why|how|kya|kab|kaun|kon|kitne|kitna|kitni|kaise|kahan)\\b|\\b(?:hai|he|h|tha|hain|hua|hui) kya\\s*\\??\\s*$`, 'i');
const POLITE = new RegExp(`\\b(?:kar(?:o|do|dena|doge|dijiye|denge)|kardo|karwa do|kar (?:sakte|sakta|sakti|sakoge|paoge)|bhej(?:o|do|dena)|de do|dedo)\\b|${LEAD}do (?:a|an|it|that|this)\\b`, 'i');
export const asksQuestion = (text) => { const t = String(text).trim(); return QUESTION.test(t) && !POLITE.test(t); };
// ...or asked for an answer inside a request: "can you tell me how much we
// got from renewals", "check if Priya checked in", "Meera wants to know if
// the calls are on". For the rules' plans only (planner.js): there "show me
// who owes and remind them" keeps its reminder, because a plan with a
// look-up in it has its question answered already.
const TELL = /\b(?:tell me|tell us|let me know|lemme know|show me|want to know|wanna know|need to know|wants to know|needs to know|i wonder|any idea|find out|check|see|batao|btao|bataao|bata do|bataiye|pata karo)\s+(?:if|whether|how|what|which|who|whom|whose|when|where|why|kya|kitn[aei]|kaun|kab|agar)\b/i;
// "pooja check in karte the kya last 14 days": a Hinglish yes-no question
const HI_ASKS = /\b(?:hai|tha|thi|the|hain|hua|hui|kiya|kiye|aaya|aayi|aaye|karte|karti|karta|gaya|gayi|diya|diye|di|bhara|bhari|mila|mile|liya|liye|kara|kari) kya\b/i;
// ...and asked further in: "rahul ke saath renewal ke liye kitni paisa aaya
// hai?", "meera ke liye reminder bheje ya nahi", "neha ka membership kya
// paid hai", "kya simran ne koi naya message likha hai" -- unless it is a
// request put politely ("…kar do", "…bhej do")
const HI_ASKS_IN = new RegExp([
  '\\bkitn[aei]\\b',
  '\\b(?:ya|ki) nahi[n]?\\s*\\??\\s*$',
  '\\bkya\\b.*\\b(?:hai|hain|he|h|tha|thi|the|hua|hui|gaya|gayi|gaye|diya|diye|di|kiya|kiye|ki|likha|dekha|bheja|bheje|aaya|aayi|aaye|mila|mili|laga|lagi|paid|chahiye|hoga|hogi)\\s*[?.]*\\s*$',
  '\\b(?:kya|kaun|kab|kitn[aei]|kahan|kaise|kisne|kis)\\b[^?]*\\?\\s*$',
].join('|'), 'i');
const hiAsksIn = (t) => HI_ASKS_IN.test(t) && !POLITE.test(t);
export const asksAbout = (text) => asksQuestion(text) || TELL.test(String(text)) || HI_ASKS.test(String(text)) || hiAsksIn(String(text));

/** Every pattern of every intent, expanded into example requests. */
export function expandTraining({ perPattern = PER_PATTERN, seed = 1234 } = {}) {
  const rand = rng(seed);
  const out = [];
  const bench = Object.entries(benchTraining());
  const benchPer = Math.min(perPattern, BENCH_PER);
  const sets = [
    [Object.entries(TRAINING), perPattern], [bench.filter(([l]) => !TRAINING_LATER[l]), benchPer],
    // drawn last, so the examples above stay the ones the model was tuned on
    [Object.entries(TRAINING_LATER), perPattern, true], [bench.filter(([l]) => TRAINING_LATER[l]), benchPer, true],
  ];
  for (const [set, per, later] of sets) for (const [label, patterns] of set) {
    for (const p of patterns) {
      const items = parsePattern(p);
      const n = Math.min(per, Math.max(4, count(items)));
      const seen = new Set();
      for (let k = 0; k < n * 3 && seen.size < n; k += 1) {
        const s = sample(items, rand).replace(/\s+/g, ' ').replace(/\s+([,.?!])/g, '$1').trim();
        if (s) seen.add(s);
      }
      for (const s of seen) out.push(later ? { text: s, label, later } : { text: s, label });
    }
  }
  // Whole sentences from used held-out sets (learned.js): wording nobody on
  // Jarvis wrote, each once. JARVIS_LEARNED=0 leaves them out, to compare.
  // A question is never a change: a sentence written for a change that asks
  // something ("do memberships activate only after payment?") would teach a
  // write to answer a question, so it is left out.
  if (process.env.JARVIS_LEARNED !== '0') {
    for (const [label, texts] of Object.entries(LEARNED)) {
      const write = label.split('>').some((id) => getAction(id) && getAction(id).risk !== 'L1');
      for (const text of texts) if (!(write && asksQuestion(text))) out.push({ text, label, learned: true });
    }
  }
  return out;
}

/* ── features ── */
const STEM_KEEP = new Set(['this', 'his', 'is', 'was', 'has', 'does', 'yes', 'plus', 'bus', 'status', 'less', 'class', 'pass', 'miss', 'boss', 'address', 'business', 'access', 'news', 'us', 'always', 'perhaps', 'analysis', 'series', 'bonus', 'focus', 'process', 'success', 'progress']);
export function stem(w) {
  if (w.length <= 3 || STEM_KEEP.has(w) || PLACEHOLDERS.has(w)) return w;
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (w.endsWith('ing') && w.length > 5) return w.slice(0, -3);
  if (w.endsWith('ed') && w.length > 4) return w.slice(0, -2);
  if (w.endsWith('es') && /(ss|sh|ch|x)es$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
}

/** Lower-case words with numbers, phones and emails replaced by markers. */
export function words(text) {
  let t = normalizeHinglish(text);
  t = t.replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/g, ' xemail ');
  t = t.replace(/\+?\d[\d\s-]{8,16}\d/g, (m) => (m.replace(/\D/g, '').length >= 10 ? ' xphone ' : m));
  t = t.replace(/₹\s*/g, ' ').replace(/\b\d[\d,]*(?:\.\d+)?\s*(?:k|rs|rupees|inr|bucks)?\b/g, ' xnum ');
  t = t.replace(/'s\b/g, '').replace(/n't\b/g, ' not').replace(/[^a-z0-9\s]/g, ' ');
  return t.split(/\s+/).filter(Boolean);
}

// Everyday English the training may not use. Such a word is not a name
// (only words outside both lists are), and it carries no weight.
export const COMMON = new Set(`about above across act add after again against ago agree ahead all almost alone along already also although always am among amount and
another answer any anyone anything anyway anywhere appear are area around ask asked at away back bad be became because become been before began begin behind being
believe below best better between big bit both bring brought build but buy by call came can cannot care carry case cause certain change check child city clear close
come common complete could country course cut day did different do does doing done door down during each early easy either else end enough even ever every
everything example eye face fact fall family far fast feel feet few find fine first five follow food for form found four free friend from front full game gave
get getting give given go goes going gone good got great group grow had half hand happen happened hard has have having he head hear heard help her here high
him himself his hold home hope hour house how however idea if important in inside instead into is it its itself just keep kept kind knew know known large last
late later learn least leave left less let life light like line little live long look looking lot love low made main make making man many matter may maybe me mean
meet might mind miss moment more morning most mostly move moved much must my myself name near need needed never new next night no nobody none nor not nothing notice
now number of off often oh old on once only open or order other others our out outside over own part past people perhaps person place play point possible pretty
probably problem put quite rather read ready real really reason right room run said same saw say saying school second see seem seen self sense set several shall
she short should show side simple since small so some somebody someone something sometimes soon sorry sort sound speak start state still stop story such sure take
taken talk tell than thank that the their them then there these they thing things think third this those though thought three through till time to together told
too took top toward tried true try turn two under understand until up upon us use used usual very wait walk want wanted was watch way we well went were what
whatever when where whether which while who whole whom whose why will wish with within without wonder word work world would write wrong year yes yet you your
yourself actually basically literally kindly quickly properly exactly overall currently recently lately finally simply directly honestly seriously generally
mostly usually definitely obviously apparently gonna wanna gotta hey hi hello okay ok alright yeah yep nope please thanks thank`.split(/\s+/));

const W_WORD = 1;
const W_PAIR = 0.9;
const W_CHAR = 0.22;

function rawFeatures(tokens, vocab) {
  const f = new Map();
  const add = (k, w) => f.set(k, (f.get(k) || 0) + w);
  const st = tokens.map((w) => {
    const s = stem(w);
    if (!vocab || vocab.has(s) || PLACEHOLDERS.has(s)) return s;
    return COMMON.has(w) || COMMON.has(s) ? null : NAME;
  }).filter((s) => s !== null);
  st.forEach((s, i) => {
    add(`w:${s}`, W_WORD);
    if (i > 0) add(`b:${st[i - 1]} ${s}`, W_PAIR);
  });
  for (const w of tokens) {
    if (w.length < 4 || PLACEHOLDERS.has(w)) continue;
    const g = `#${w}#`;
    for (let i = 0; i + 3 <= g.length; i += 1) add(`c:${g.slice(i, i + 3)}`, W_CHAR);
  }
  return f;
}

/* ── the model ── */
let MODEL = null;

function build() {
  const t0 = Date.now();
  const examples = expandTraining();
  const docs = examples.map((e) => ({ label: e.label, tokens: words(e.text), learned: !!e.learned, later: !!e.later }));
  // Learned sentences (learned.js) are matched as nearest examples only.
  // Their words are known words, so "nahi" or "kiya" is not taken for a
  // name, but they weigh nothing of their own (idf comes from training.js
  // and the benchmark), they don't move an intent's centre, and a name is
  // still found against the hand-written training alone. Chosen by
  // learning from one used held-out set and testing on the other.
  const vocab = new Set();
  const nameVocab = new Set();
  for (const d of docs) for (const w of d.tokens) { vocab.add(stem(w)); if (!d.learned) nameVocab.add(stem(w)); }
  vocab.delete(NAME);
  nameVocab.delete(NAME);
  const feats = docs.map((d) => rawFeatures(d.tokens, null));
  const df = new Map();
  feats.forEach((f, i) => { if (!docs[i].learned && !docs[i].later) for (const k of f.keys()) df.set(k, (df.get(k) || 0) + 1); });
  const N = docs.filter((d) => !d.learned && !d.later).length;
  // A later intent's words weigh only where the model had none.
  const dfLater = new Map();
  feats.forEach((f, i) => { if (docs[i].later) for (const k of f.keys()) if (!df.has(k)) dfLater.set(k, (dfLater.get(k) || 0) + 1); });
  for (const [k, n] of dfLater) df.set(k, n);
  const idf = new Map();
  for (const [k, n] of df) idf.set(k, Math.log((N + 1) / (n + 1)) + 1);
  const vec = (f) => {
    const v = new Map();
    let norm = 0;
    for (const [k, tf] of f) {
      const w = (1 + Math.log(tf)) * (idf.get(k) || 0);
      if (!w) continue;
      v.set(k, w);
      norm += w * w;
    }
    norm = Math.sqrt(norm) || 1;
    for (const [k, w] of v) v.set(k, w / norm);
    return v;
  };
  const vecs = feats.map(vec);
  // centroids
  const sums = new Map();
  const counts = new Map();
  vecs.forEach((v, i) => {
    if (docs[i].learned) return;
    const l = docs[i].label;
    if (!sums.has(l)) { sums.set(l, new Map()); counts.set(l, 0); }
    const s = sums.get(l);
    for (const [k, w] of v) s.set(k, (s.get(k) || 0) + w);
    counts.set(l, counts.get(l) + 1);
  });
  const centroids = new Map();
  for (const [l, s] of sums) {
    let norm = 0;
    for (const w of s.values()) norm += w * w;
    norm = Math.sqrt(norm) || 1;
    const c = new Map();
    for (const [k, w] of s) c.set(k, w / norm);
    centroids.set(l, c);
  }
  // inverted index for nearest examples
  const index = new Map();
  vecs.forEach((v, i) => { for (const [k, w] of v) { if (!index.has(k)) index.set(k, []); index.get(k).push([i, w]); } });
  MODEL = { vocab, nameVocab, idf, vec, centroids, index, labels: docs.map((d) => d.label), texts: examples.map((e) => e.text), size: N, ms: Date.now() - t0 };
  return MODEL;
}

export const model = () => MODEL || build();

/**
 * Rank the intents for a request.
 * -> { best, score, margin, ranked: [{ label, score, centroid, neighbour, example }] }
 */
export function classify(text) {
  const m = model();
  const tokens = words(text);
  if (!tokens.length) return { best: 'none', score: 0, margin: 0, ranked: [] };
  const q = m.vec(rawFeatures(tokens, m.vocab));
  const cen = [];
  for (const [l, c] of m.centroids) {
    let s = 0;
    for (const [k, w] of q) { const x = c.get(k); if (x) s += w * x; }
    cen.push([l, s]);
  }
  const sims = new Map();
  for (const [k, w] of q) for (const [i, x] of m.index.get(k) || []) sims.set(i, (sims.get(i) || 0) + w * x);
  const near = new Map();
  for (const [i, s] of sims) {
    const l = m.labels[i];
    const cur = near.get(l);
    if (!cur || s > cur.s) near.set(l, { s, i });
  }
  const ranked = cen.map(([label, c]) => {
    const n = near.get(label);
    return { label, centroid: c, neighbour: n?.s || 0, example: n ? m.texts[n.i] : null, score: 0.45 * c + 0.55 * (n?.s || 0) };
  }).sort((a, b) => b.score - a.score);
  const [a, b] = ranked;
  return { best: a.label, score: a.score, margin: a.score - (b?.score || 0), ranked };
}

/* ── slots: what the request says, for the action the model picked ── */
const KNOWN_EXTRA = /^(?:re-up|reup|a|an|the|to|for|of|on|in|at|by|with|from|and|or|but|is|are|was|were|be|been|it|its|this|that|these|those|he|she|they|him|her|them|his|their|i|me|my|we|us|our|you|your|please|pls|now|just|also|then|so|ok|okay|hey|jarvis|can|could|would|will|should|do|does|did|has|have|had|not|no|yes|all|any|some|who|what|which|when|where|why|how|whose|again|today|tomorrow|yesterday|mr|mrs|ms|sir|madam|ji|bhai|ka|ki|ke|ko|ne|se|hai|hain|karo|kar|do|de|dedo|mein|aur|wala|wali|wale|abhi|na|toh|ek|naya|nayi|naye|member|members|client|clients|trainer|coach|lead|enquiry)$/i;
const PRONOUN = /\b(him|her|them|this member|that member|this person|that person|the member|this client|that client)\b/i;
const MANY = /\b(them|those|these|everyone|everybody|all of them|all members|the list|that list)\b/i;

function near1(a, b) {
  if (Math.abs(a.length - b.length) > 1) return false;
  // two letters swapped ("compnesate", "recieved") is one slip too
  if (a.length === b.length && a !== b) {
    let k = 0;
    while (a[k] === b[k]) k += 1;
    if (a[k] === b[k + 1] && a[k + 1] === b[k] && a.slice(k + 2) === b.slice(k + 2)) return true;
  }
  let i = 0; let j = 0; let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i += 1; j += 1; continue; }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) i += 1; else if (b.length > a.length) j += 1; else { i += 1; j += 1; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/** Runs of words the training never used: the names in a request. */
export function nameRuns(original) {
  const m = model();
  const raw = String(original || '').replace(/[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/gi, ' , ').replace(/[₹\d][\d,.]*/g, ' , ');
  const toks = raw.split(/(\s+|[,.;:!?()"“”]+)/).filter((x) => x && x.trim());
  const runs = [];
  let cur = [];
  const end = () => { if (cur.length) runs.push(cur.slice(0, 3)); cur = []; };
  for (const tok of toks) {
    if (/^[,.;:!?()"“”]+$/.test(tok)) { end(); continue; }
    const w = tok.toLowerCase().replace(/['’]s$/, '').replace(/[^a-z'-]/g, '');
    if (!w) { end(); continue; }
    const s = stem(w);
    const norm = normalizeHinglish(w);
    const known = KNOWN_EXTRA.test(w) || COMMON.has(w) || COMMON.has(s) || m.nameVocab.has(s) || (norm !== w && norm.split(' ').every((x) => !x || m.nameVocab.has(stem(x))))
      // a slip of a known word is not a name -- of a word of five letters or more ("Khans" is not a slip of "than")
      || (w.length >= 5 && [...m.nameVocab].some((v) => v.length >= 5 && near1(s, v)));
    if (known) { end(); continue; }
    cur.push(tok.replace(/['’]s$/, '').replace(/[^A-Za-z'-]/g, ''));
  }
  end();
  return runs.map((r) => r.map((w) => w[0].toUpperCase() + w.slice(1)).join(' ')).filter((n) => n.length >= 2);
}

const TRAINER_CUE = /\b(?:to|with|under|trainer|coach|by)\s+$/i;

function memberAndTrainer(original, runs) {
  if (runs.length < 2) return { member: runs[0] };
  const low = original.toLowerCase();
  // "let Vikram train Arjun" / "Vikram will coach Arjun": the trainer first
  const first = low.indexOf(runs[0].toLowerCase());
  const after = first >= 0 ? low.slice(first + runs[0].length, first + runs[0].length + 40) : '';
  if (/^['’]?s?\s+(?:will|should|can|to|is going to)?\s*(?:train|trains|coach|coaches|handle|handles|take|takes)\b/.test(after)) return { trainer: runs[0], member: runs[1] };
  return { member: runs[0], trainer: runs[1] };
}

/** "for one more month", "another quarter", "a year": a plan length. */
function monthsSaid(t) {
  const m = t.match(/\b(\d+|one|two|three|four|six|nine|twelve|a|an|another|1 more|one more)\s+(?:more\s+|extra\s+|further\s+)?(months?|years?|quarters?)\b/);
  if (!m) return undefined;
  const n = /^(a|an|another|one more|1 more)$/.test(m[1]) ? 1 : (toInt(m[1]) || 1);
  return n * (m[2].startsWith('year') ? 12 : m[2].startsWith('quarter') ? 3 : 1);
}

/** The params for one action, from what was said. Missing ones are asked for by the action itself. */
export function fillSlots(actionId, original, env) {
  const a = getAction(actionId);
  if (!a) return null;
  const o = String(original || '');
  const plain = normalizeHinglish(o);
  const t = `${o.toLowerCase()} ${plain}`;
  const runs = nameRuns(o);
  const mt = memberAndTrainer(o, runs);
  const p = {};
  const slots = a.slots || {};
  for (const [k, s] of Object.entries(slots)) {
    let v;
    switch (s.type) {
      case 'member':
        v = mt.member ? { name: mt.member } : PRONOUN.test(o) ? { ref: true } : undefined;
        break;
      case 'members':
        if (runs.length) v = { names: runs.slice(0, 10) };
        else if (MANY.test(o) || PRONOUN.test(o)) v = { ref: true };
        break;
      case 'trainer':
        v = slots.member ? (mt.trainer ? { name: mt.trainer } : undefined) : (runs[0] ? { name: runs[0] } : undefined);
        break;
      case 'name':
        v = k === 'name' && actionId === 'plans.create' ? planNameOf(o) || undefined : runs[0];
        break;
      case 'amount':
        v = parseAmount(t, { bare: true }) ?? (() => { const n = o.match(/(?<![\d,])(\d{1,3}(?:,\d{2,3})+|\d{3,6})(?![\d,])(?!\s*(?:days?|weeks?|months?|years?))/); return n && !parsePhone(o) ? Number(n[1].replace(/,/g, '')) : undefined; })();
        break;
      case 'method': v = parseMethod(t) || undefined; break;
      case 'plan':
        v = parsePlan(t, o) || (() => { const mo = monthsSaid(t); if (mo) return { months: mo }; const n = planNameOf(o); return n ? { name: n } : undefined; })();
        break;
      case 'phone': v = parsePhone(spokenDigits(o)) || undefined; break;
      case 'email': { const e = parseEmail(spokenEmail(o)); v = e ? e.toLowerCase() : undefined; break; }
      case 'day': v = parseDay(t, env.today, { future: actionId !== 'attendance.today' && actionId !== 'staff.attendance_today' }) || undefined; break;
      case 'range': v = parseRange(t, env.today) || undefined; break;
      case 'page': v = navTarget(plain) || navTarget(t) || undefined; break;
      case 'bool': v = k === 'owes' && /\b(owe|owes|dues|pending)\b/.test(t) ? true : undefined; break;
      case 'int':
        if (k === 'within') v = parseWithin(t, env.today) ?? (/\bcouple of days\b/.test(t) ? 2 : /\bfew days\b/.test(t) ? 3 : daysIn(t, undefined));
        else if (k === 'days' && actionId === 'insights.inactive_members') v = inactiveDays(t);
        else if (k === 'days') v = daysIn(t, undefined);
        else if (k === 'months') v = parsePlan(t, o)?.months;
        break;
      case 'enum':
        if (k === 'status') v = statusOf(t, undefined);
        else if (k === 'kind') v = remindKind(t) || undefined;
        else if (k === 'decision') v = /\b(reject|decline|deny|refuse)\b/.test(t) ? 'reject' : /\b(approve|accept|allow|ok|okay)\b/.test(t) ? 'approve' : undefined;
        else if (k === 'stage') v = /\blost\b/.test(t) ? 'LOST' : /\btrial\b/.test(t) ? 'TRIAL' : /\b(contacted|called|spoke|reached)\b/.test(t) ? 'CONTACTED' : undefined;
        else if (k === 'field') v = parseEmail(spokenEmail(o)) || /\bemail\b/.test(t) ? 'email' : parsePhone(spokenDigits(o)) || /\b(phone|number|mobile)\b/.test(t) ? 'phone' : undefined;
        else if (k === 'rank') v = /\b(least|fewest|lowest|min(?:imum)?|smallest|free(?:st)?|kam)\b/.test(t) ? 'least' : /\b(most|busiest|highest|max(?:imum)?|biggest|zyada|jyada)\b/.test(t) ? 'most' : undefined;
        else if (k === 'policy') v = /\b(partial|part)\b/.test(t) ? 'partial' : /\b(full|fully|in full)\b/.test(t) ? 'full' : undefined;
        else if (k === 'criterion' || k === 'mode') { const f = refinement(t, o, env.today); if (f) Object.assign(p, f); }
        if (s.values && v !== undefined && !s.values.includes(v)) v = undefined;
        break;
      case 'text':
        if (k === 'reason') v = reasonOf(o) || undefined;
        else if (k === 'value') v = parseEmail(spokenEmail(o))?.toLowerCase() || parsePhone(spokenDigits(o)) || undefined;
        else if (k === 'query') v = (o.match(/\d{3,}/) || [])[0] || runs[0];
        else if (k === 'lead') v = runs[0];
        else if (k === 'interest') { const x = o.match(/\b(?:interested in|wants|wanting|for|about)\s+([a-z][a-z ]{2,40})$/i); v = x ? x[1].trim() : undefined; } else if (k === 'text' && actionId === 'members.note') { const x = o.match(/(?::|\bthat\b|\bsaying\b)\s*(.+)$/i); v = x ? x[1].trim() : undefined; }
        break;
      default: break;
    }
    if (v !== undefined && v !== null && v !== '' && p[k] === undefined) p[k] = v;
  }
  return { action: actionId, params: p };
}

function stepsFor(label, original, env) {
  if (label === 'payments.pending>messages.remind') return [{ action: 'payments.pending', params: {} }, { action: 'messages.remind', params: { members: { ref: true }, kind: 'payment' } }];
  if (label === 'members.expiring>messages.remind') {
    const t = `${original.toLowerCase()} ${normalizeHinglish(original)}`;
    const day = /\b(tomorrow|today|day after tomorrow)\b/.test(t) ? parseDay(t, env.today) : null;
    return [{ action: 'members.expiring', params: day ? { day } : { within: parseWithin(t, env.today) ?? 7 } }, { action: 'messages.remind', params: { members: { ref: true }, kind: 'renewal' } }];
  }
  const s = fillSlots(label, original, env);
  return s ? [s] : [];
}

// Swept on the core set and batches 1-2 (scripts/jarvis-eval.js): the
// fewest wrong plans for the most right ones. Batch 3 was not used to pick
// them.
export const ACCEPT_READ = 0.4;
export const ACCEPT_WRITE = 0.4; // a write is always confirmed on screen first
export const MIN_MARGIN = 0.03;
export const SUGGEST = 0.3;
// When the trained tier may overrule a rule's single read (planner.js).
export const ARBITRATE = 0.6;
// A write that took nothing from the sentence needs this much more.
export const WRITE_BARE = 0.6;
export const ARBITRATE_GAP = 0.15;

/** Can this reading be offered as a "did you mean"? A two-step label has
 *  fixed wording of its own; otherwise only a read that needs no name. */
function offerable(label) {
  if (label.includes('>')) return true;
  const a = getAction(label);
  return !!a && a.risk === 'L1' && !Object.values(a.slots || {}).some((s) => s.required && ['member', 'members', 'trainer'].includes(s.type));
}

/**
 * Plan with the trained tier.
 * -> { steps, label, score } when confident, or { suggest: [labels] } when
 *    close, or null. Writes are marked `guessed`, so they always confirm.
 */
export function trainedPlan(text, env, { read = ACCEPT_READ, write = ACCEPT_WRITE, margin = MIN_MARGIN } = {}) {
  const c = classify(text);
  if (!c.ranked.length) return null;
  const top = c.ranked[0];
  if (top.label !== 'none') {
    const isWrite = top.label.split('>').some((id) => getAction(id) && getAction(id).risk !== 'L1');
    // A question is never guessed into a change ("who hasn't paid?" is not
    // "remind them"); it can still be offered as a "did you mean".
    if (isWrite && asksQuestion(text)) {
      const pool = c.ranked.filter((r) => r.label !== 'none' && r.score >= SUGGEST && offerable(r.label) && !r.label.split('>').some((id) => getAction(id)?.risk !== 'L1'));
      return pool.length ? { suggest: pool.slice(0, 3).map((r) => r.label), score: top.score } : null;
    }
    const need = isWrite ? write : read;
    if (top.score >= need && c.margin >= margin) {
      const steps = stepsFor(top.label, text, env).map((s) => (getAction(s.action)?.risk === 'L1' ? s : { ...s, guessed: true }));
      // A change needs something to go on: a weak match that took nothing
      // from the sentence (no name, amount, date) is offered, not planned.
      // ("him", "her" count: the owner meant someone)
      const said = steps.some((s) => Object.values(s.params || {}).some((v) => v != null));
      const thin = isWrite && !top.label.includes('>') && top.score < WRITE_BARE && !said;
      // ...and something about the gym: a gym word, or a name that isn't
      // everyday words. "switch to whisper mode" is not assigning a trainer
      // to a member called "whisper mode" (measured on CLINC150/MASSIVE).
      const offTopic = isWrite && !hasGymWord(text) && steps.every((s) => {
        const names = namesOf(s);
        const other = Object.entries(s.params || {}).some(([k, v]) => v != null && !['member', 'members', 'trainer', 'name', 'lead'].includes(k));
        return !other && names.length && names.every((n) => everydayWords(n));
      });
      if (steps.length && !thin && !offTopic) return { steps, label: top.label, score: top.score };
    }
  }
  // "Did you mean" offers only look-ups that need no name, so the readings
  // are compared among those: a change ranked first ("assign a trainer"),
  // never offered anyway, mustn't push the close look-ups out of reach.
  const pool = c.ranked.filter((r) => r.label !== 'none' && r.score >= SUGGEST);
  const lead = pool.find((r) => offerable(r.label));
  const close = lead && lead.score >= top.score - 0.15 ? pool.filter((r) => offerable(r.label) && r.score >= lead.score - 0.12).slice(0, 3) : [];
  if (top.label === 'none' && top.score >= read) return { none: true, score: top.score };
  return close.length ? { suggest: close.map((r) => r.label), score: top.score } : null;
}

export { toInt };

// the people a step names: member, members, trainer, lead
function namesOf(step) {
  const p = step.params || {};
  return [p.member?.name, ...(p.members?.names || []), p.trainer?.name, p.name, p.lead?.name].filter((n) => typeof n === 'string' && n.trim());
}
