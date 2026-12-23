/**
 * A second reading for what a keyboard or a microphone got slightly wrong:
 *  - typos: "pendng paymnts", "shw todays atendance", "frezze", "memebr";
 *  - what speech recognisers commonly hear instead ("chicken priya" for
 *    "check in Priya", "spending payments", "renu", "jim").
 *
 * Only words Jarvis knows are corrected to, and only words that aren't
 * already English are corrected, so a member's name is left alone unless it
 * is one letter from a gym word. The planner uses this reading only when
 * the sentence as said made no sense to the rules, and it says what it
 * took the sentence as.
 */
import { expandTraining, COMMON } from './intent.js';
import { WORDS as HINGLISH } from './hinglish.js';

/* Whole phrases speech recognisers hear in place of gym words. */
const HEARD = [
  // ...but not the food: "calories in this chicken breast", "chicken curry"
  [/(?<!\b(?:the|this|that|my|some|of|for|eat|ate|eating|cook|cooking|grilled|fried|butter|tandoori|raw|in|with|and)\s)\bchicken(?:ed)?\b(?!\s+(?:breast|breasts|curry|soup|noodles?|wings?|tikka|biryani|rice|salad|sandwich|burger|recipe|masala|fry|fried|legs?|thighs?|nuggets?|pizza|roll|was|is|and|or)\b)/g, 'check in'],
  [/\bcheck and\b(?=\s+[a-z])/g, 'check in'],
  [/\bspending\s+(?=(?:payments?|dues|fees|amounts?|money|balances?)\b)/g, 'pending '],
  [/\bbending\s+(?=(?:payments?|dues|fees)\b)/g, 'pending '],
  [/\b(?:renu|renuw|rinew|re new)\b/g, 'renew'],
  [/\bre mind\b/g, 'remind'],
  [/\bjim\b/g, 'gym'],
  [/\battendants\b/g, 'attendance'],
  [/\bmember ship\b/g, 'membership'],
  [/\bpay (?:meant|mint|ment)s?\b/g, 'payment'],
  [/\b(?:you pee eye|u p i)\b/g, 'upi'],
  [/\bg pay\b/g, 'gpay'],
  [/\bphone (?:pay|pe)\b/g, 'phonepe'],
  [/\b(?:dews|do's)\b/g, 'dues'],
  [/\bin (?:quiry|query|quiries)\b/g, 'enquiry'],
  [/\bfrees\b(?=\s+[a-z])/g, 'freeze'],
  [/\bun freeze\b/g, 'unfreeze'],
  [/\brevenues?\b/g, 'revenue'],
  // heard by Chrome's speech service in the hearing check (scripts/jarvis-hearing)
  [/\bchickens\b/g, 'check ins'],
  [/^(?:who (?:was|is)|whose|close|closed) money\b/g, 'who owes money'],
  [/\bplan (?:express|x-ray|xray)\b/g, 'plan expiry'],
  [/^(?:at|and) (?=a new (?:member|client)\b)/g, 'add '],
  [/\bnew member name (?=[a-z])/g, 'new member named '],
  [/\bnew client name (?=[a-z])/g, 'new client named '],
];

/*
 * What a slip is corrected TO: distinctive gym words only. Not every word
 * Jarvis knows: "stuff" is not a slip for "staff", nor "one" for "owe", and
 * a member's name must never be pulled toward an everyday word.
 */
const TARGETS = `weather pending payment payments attendance membership memberships member members renew renewal renewals
freeze frozen unfreeze trainer trainers enquiry enquiries inquiry revenue collection collected refund refunds reminder
reminders remind expiring expired expiry received record today todays yesterday tomorrow quarterly monthly annual
yearly active inactive report reports leads cancel extend deactivate reactivate balance balances outstanding overdue
check show list profile details assign message messages notify invoice receipt receipts plan plans price prices
summary briefing performance compare monthly weekly signups joined joining dashboard settings capabilities
review status financial finance admissions coach coaches warnings alerts turnout roster discontinue absent campaign campaigns
timings timing opening closing capacity rename colours theme branding logo crowd crowded occupancy busy
khulta khulega locker lockers referrals loyalty broadcast announce announcement tournament tournaments
workout workouts nutrition pipeline address instagram website tagline payouts subscription change update restore retire archive
funnel conversion conversions`.split(/\s+/);
let VOCAB = null;
function vocab() {
  if (VOCAB) return VOCAB;
  VOCAB = new Map(TARGETS.map((w) => [w, 1]));
  return VOCAB;
}
// every word Jarvis already knows, so it is never "corrected"
let KNOWN = null;
function known() {
  if (KNOWN) return KNOWN;
  KNOWN = new Set(TARGETS);
  for (const ex of expandTraining()) for (const w of ex.text.toLowerCase().split(/[^a-z']+/)) if (w) KNOWN.add(w);
  return KNOWN;
}

/** Optimal string alignment distance: an edit or a swap of two letters is 1. */
function osa(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j += 1) d[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    let rowMin = Infinity;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      rowMin = Math.min(rowMin, d[i][j]);
    }
    if (rowMin > max) return max + 1;
  }
  return d[a.length][b.length];
}

/** The gym word a misspelt word was meant to be, or null. */
/** Is every word of this a word Jarvis knows ("check", "work"), so it can't be a person's name? */
export function allVocab(name) {
  const ws = String(name || '').toLowerCase().split(/[^a-z]+/).filter(Boolean);
  // the gym words and everyday English only -- not the names in the training text
  return ws.length > 0 && ws.every((w) => vocab().has(w) || COMMON.has(w));
}

export function nearestWord(w) {
  const v = vocab();
  if (w.length < 4 || known().has(w) || COMMON.has(w) || Object.prototype.hasOwnProperty.call(HINGLISH, w) || /\d/.test(w)) return null;
  // "renews", "renewed", "freezing": a known word with an ending, not a slip
  const root = [w.replace(/(?:es|s)$/, ''), w.replace(/(?:ed|d)$/, ''), w.replace(/ing$/, ''), w.replace(/ing$/, 'e'), w.replace(/ies$/, 'y')];
  if (root.some((r) => r !== w && r.length >= 3 && (known().has(r) || COMMON.has(r)))) return null;
  // one slip ("pendng", "memebr", "shw"), two only in a long word
  const max = w.length <= 8 ? 1 : 2;
  let best = null;
  let tie = false;
  for (const [cand] of v) {
    const dist = osa(w, cand, max);
    if (dist > max) continue;
    // a word is more likely the one it starts like
    const score = dist - (cand[0] === w[0] ? 0.5 : 0);
    if (best && score === best.score && cand !== best.word) {
      // "expird": "expire" or "expired" -- one word either way, not a real
      // tie. The form that ends the way the owner's word ends.
      const [a, b] = best.word.length < cand.length ? [best.word, cand] : [cand, best.word];
      if (b.startsWith(a) && /^(?:d|ed|s|es|ing)$/.test(b.slice(a.length))) {
        if (cand.at(-1) === w.at(-1) && best.word.at(-1) !== w.at(-1)) best = { word: cand, score, dist };
        continue;
      }
      tie = true;
    }
    if (!best || score < best.score) { best = { word: cand, score, dist }; tie = false; }
  }
  // "revew" is one slip from "renew" and from "review": no guess -- one of
  // them changes memberships
  return best && !tie ? best.word : null;
}

/**
 * Only the phrases a recogniser mishears ("chicken priya", "spending
 * payments"): never meant as said in a gym, so read before the rules.
 */
export function fixHeard(text) {
  let t = String(text || '').toLowerCase().replace(/[’‘]/g, "'");
  const changes = [];
  for (const [re, to] of HEARD) t = t.replace(re, (m) => { if (m.trim() !== to.trim()) changes.push([m.trim(), to.trim()]); return to; });
  return { text: t.replace(/\s+/g, ' ').trim(), changes };
}

/**
 * "pendng paymnts" -> { text: "pending payments", changes: [["pendng",
 * "pending"], ...] }. Unchanged text (and no changes) when nothing fits.
 */
export function correctTypos(text) {
  let t = String(text || '').toLowerCase().replace(/[’‘]/g, "'");
  const changes = [];
  for (const [re, to] of HEARD) t = t.replace(re, (m) => { if (m.trim() !== to.trim()) changes.push([m.trim(), to.trim()]); return to; });
  t = t.replace(/[a-z][a-z']*/g, (w) => {
    const bare = w.replace(/'s$/, '');
    const fix = nearestWord(bare);
    if (!fix) return w;
    changes.push([bare, fix]);
    return fix + (w.endsWith("'s") ? "'s" : '');
  }).replace(/\s+/g, ' ').trim();
  return { text: t, changes };
}

/**
 * A name in a plan made from the corrected reading keeps the words as
 * said: "chek in amit" is read as "check in admit", and the member is Amit.
 * With the sentence as said, a name keeps its capitals too ("Priya Sharma",
 * not the corrected reading's "priya sharma").
 */
export function keepNames(steps, changes, said = '') {
  if (!changes?.length) return steps;
  const back = new Map(changes.map(([from, to]) => [to, from]));
  const cased = new Map(String(said).split(/[^\p{L}\p{N}'-]+/u).filter((w) => /\p{Lu}/u.test(w)).map((w) => [w.toLowerCase(), w]));
  const one = (w) => { const b = back.get(w.toLowerCase()) || w; return cased.get(b.toLowerCase()) || b; };
  const fix = (name) => (typeof name === 'string' ? name.split(/\s+/).map(one).join(' ') : name);
  for (const st of steps || []) {
    const p = st.params || {};
    if (p.member?.name) p.member = { ...p.member, name: fix(p.member.name) };
    if (p.trainer?.name) p.trainer = { ...p.trainer, name: fix(p.trainer.name) };
    if (Array.isArray(p.members?.names)) p.members = { ...p.members, names: p.members.names.map(fix) };
    if (typeof p.name === 'string') p.name = fix(p.name);
  }
  return steps;
}
