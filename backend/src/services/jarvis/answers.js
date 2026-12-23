// ============================================================
// ANSWERS JARVIS ALREADY HAS. A hosted model costs money each time it is
// asked. A general question ("what is creatine", "how do I get more members")
// has the same answer for every gym, so the first answer is kept and the next
// owner who asks, in the same or other words, gets it at once and for free.
//
//   - kept answers are shared by every gym, so nothing about one gym may be
//     in them. A question that could be shared is ASKED without the
//     conversation, the owner's notes or any figure (consult.js), so the
//     model has nothing private to repeat. The row holds no gym and no user.
//   - the same question in other words: spelling, word order and filler are
//     folded here. When they don't fold, the model is shown the closest kept
//     questions and may answer "SAME 2" instead of writing it again; those
//     words are then kept too. So it is asked less the more it is used.
//   - what a request means ("who has gone missing" -> inactive members) is
//     kept the same way, look-ups only. It is planned and permission-checked
//     afresh each time; a change is never replayed from here.
//   - "that's wrong" takes an answer out for everyone and it isn't kept again
//     for a month.
// ============================================================
import crypto from 'node:crypto';
import { id as newId, now } from '../../ids.js';
import { getAction } from './registry.js';
import { devanagariToLatin } from './hinglish.js';
import { hasGymWord } from './everyday.js';

const DAY = 24 * 60 * 60_000;
export const TTL = { answer: 180 * DAY, chat: 90 * DAY, draft: 90 * DAY, plan: 120 * DAY, web: 2 * 60 * 60_000, wrong: 30 * DAY };
// A joke, a hello or a written message shouldn't be the same every time: this
// many different ones are collected before they are reused.
const POOL = { joke: 8, chat: 4, draft: 3 };

const words = (s) => String(s || '').split(/\s+/).filter(Boolean);
const NUM = { two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9', ten: '10' };

/** Lower case, contractions opened, punctuation gone. */
export function plain(text) {
  return devanagariToLatin(String(text || '')).normalize('NFKC').toLowerCase().replace(/[’‘`]/g, "'")
    .replace(/\b(what|how|who|where|when|why|that|it|there|here)'?s\b(?<!\b(?:its|hows|theres|heres|thats|whens|whys|wheres))/g, (m, w) => (m === w ? m : `${w} is`))
    .replace(/\b(i)'?m\b/g, 'i am').replace(/\bi've\b/g, 'i have').replace(/\bi'll\b/g, 'i will').replace(/\bi'd\b/g, 'i would')
    .replace(/\b(can|wo|sha)n?'?t\b/g, (m, w) => (/t$/.test(m) && m !== 'cant' && !m.includes("'") ? m : w === 'can' ? 'can not' : 'will not'))
    .replace(/\bcannot\b/g, 'can not').replace(/\b(do|does|did|is|are|was|were|has|have|had|should|would|could)n'?t\b/g, '$1 not')
    .replace(/(\d),(?=\d{2,3}\b)/g, '$1').replace(/'s\b/g, '').replace(/[^\p{L}\p{M}\p{N}%.\s]/gu, ' ').replace(/\.(?!\d)/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

const LEAD = /^(?:(?:hey|hi|hello|ok|okay|so|well|now|please|plz|jarvis|sir|bhai|yaar|um+|uh+|acha|accha|arre|listen|just|quickly|(?:can|could|will|would) (?:you|u)|do you know|(?:i|we) (?:want|need|would like|wanted) to (?:know|understand|ask)|i was wondering|mujhe|humein|tell me|let me know|help me (?:understand|with|to)|batao|bata do|bataiye)\s+)+/;
const TAIL = /(?:\s+(?:please|plz|jarvis|sir|bhai|yaar|bro|man|batao|bataiye|bata do|bata|samjhao|na|for me|exactly|actually|in short|briefly|to (?:me|us)))+$/;
const strip = (s) => { let t = s; for (let i = 0; i < 3; i += 1) t = t.replace(LEAD, '').replace(TAIL, ''); return t.trim(); };

// How the question is put. Everything after it is what it is about.
const KINDS = [
  ['what', /^(?:what (?:is|are|was|were)(?: meant by)?|what (?:do you mean by|does)|define|explain|describe|meaning of|(?:something )?about|which (?:is|are)|which)\s+/],
  ['how', /^(?:how (?:to|do (?:i|you|we|one|people)|can (?:i|you|we|one)|could (?:i|we)|should (?:i|you|we|one)|would (?:i|you)|does one)|(?:what (?:is|are) the )?(?:best |good |right |easiest |fastest )?ways? (?:to|of)|steps to)\s+/],
  ['much', /^how (?=(?:much|many|long|often|far|old|tall|big|heavy|fast|deep)\b)/],
  ['how', /^how\s+/],
  ['why', /^why\s+/], ['when', /^when\s+/], ['where', /^where\s+/], ['who', /^who\s+/], ['what', /^what\s+/],
  ['yn', /^(?:is|are|can|should|does|do|will|could|would|has|have|did|was|were|may)\s+/],
  ['give', /^(?:give|suggest|recommend|list|show|name|share)(?: me| us)?\s+/],
];
const HINDI_WHAT = /\s+(?:kya (?:hai|hain|hota hai|hoti hai|hote hain|hote hai)|ka matlab(?: kya hai)?|ke baare (?:mein|me)|kise kehte (?:hain|hai))$/;

const STOP = new Set(('a an the of for in on at by as is are am was were be been being do does did doing done you your i we one people person someone somebody anyone it there any some that which who and or vs versus between about '
  + 'should would could can may must shall will has have had having get getting really actually just also very quite please my our me us so then if mean means called used usually generally '
  + 'ka ki ke ko se mein me hai hain hota hoti hote ho kya aur ya ek koi karna karne kare karein karo chahiye').split(' '));
// Words whose place changes the meaning ("before a workout", "kg to pounds").
const ORDERED = new Set(['to', 'from', 'than', 'before', 'after', 'over', 'under', 'into', 'not', 'no', 'without', 'instead']);
const SAME_WORD = {
  daily: 'day', everyday: 'day', reduce: 'lose', reducing: 'lose', losing: 'lose', build: 'gain', building: 'gain', gaining: 'gain', increase: 'gain', increasing: 'gain', kilo: 'kg', kilos: 'kg', kilogram: 'kg', kilograms: 'kg',
  advantage: 'benefit', advantages: 'benefit', pros: 'benefit', disadvantage: 'drawback', disadvantages: 'drawback', cons: 'drawback', distinction: 'difference', differ: 'difference', farak: 'difference', fark: 'difference', antar: 'difference',
  fayde: 'benefit', fayda: 'benefit', faayde: 'benefit', faayda: 'benefit', nuksan: 'drawback', nuksaan: 'drawback', vajan: 'weight', wajan: 'weight', vazan: 'weight', whatsap: 'whatsapp', excercise: 'exercise', excercises: 'exercise', protien: 'protein', protine: 'protein', creatin: 'creatine', calory: 'calorie',
};
function stem(w) {
  if (SAME_WORD[w]) return SAME_WORD[w];
  let s = w;
  if (s.length > 4 && /ies$/.test(s)) s = `${s.slice(0, -3)}y`;
  else if (s.length > 4 && /(?:ss|sh|ch|x)es$/.test(s)) s = s.slice(0, -2);
  else if (s.length > 3 && /[^sui]s$/.test(s)) s = s.slice(0, -1);
  if (s.length > 6 && /ing$/.test(s)) { s = s.slice(0, -3); if (/([bdfgmnprt])\1$/.test(s)) s = s.slice(0, -1); }
  return SAME_WORD[s] || s;
}

/** What a question asks, whatever words it is put in: { kind, terms[], key } */
export function canon(text) {
  let t = strip(plain(text)).replace(/\b(?:per|a|each|every|in a|in one) day\b/g, 'day').replace(/\bside effects?\b/g, 'sideeffect');
  let kind = '';
  if (HINDI_WHAT.test(t)) { t = t.replace(HINDI_WHAT, ''); kind = 'what'; }
  for (const [k, re] of KINDS) { if (kind) break; if (re.test(t)) { kind = k; t = t.replace(re, ''); } }
  t = t.replace(/\s+(?:mean|means|meaning)$/, '');
  const all = words(t).map((w) => NUM[w] || w).filter((w) => ORDERED.has(w) || !STOP.has(w)).map(stem);
  while (all.length && all[0] === 'to') all.shift();
  const terms = [...new Set(all)];
  // "whey or casein" is "casein or whey"; "kg to pounds" is not "pounds to kg"
  const ordered = all.some((w) => ORDERED.has(w)) || all.filter((w) => /^\d/.test(w)).length > 1;
  return { kind: kind || 'what', bare: !kind, terms, key: `${kind || 'what'}:${ordered ? all.join(' ') : [...terms].sort().join(' ')}` };
}

/* ───────────── may it be shared? ───────────── */

// On their own these name no subject: "what are the side effects" is about
// whatever was being talked about.
const VAGUE = new Set(('time price cost way best good better bad option difference reason limit name number amount thing plan process sideeffect benefit drawback risk example step type dose kind idea tip detail point part answer question problem solution help info information rule result max min average normal total list more less much many long often day week month year use work do make go start stop happen say tell know think need want try right wrong real big small new next to not no from than before after over under into without instead word sentence').split(' '));
const REFERS = /\b(?:it|its|that|this|these|those|they|them|their|he|she|him|his|her|hers|same|another|other|others|else|again|instead|above|previous|earlier|ones|wo|woh|wahi|ye|yeh|uska|uski|uske|usko|iska|iski|iske|isko|unka|unko|inka|inko|the (?:first|second|third|last|next)(?: one)?)\b|\bone$|\bmore$/;
const DUMMY_IT = /^(?:(?:is|was) it (?=(?:ok|okay|safe|good|bad|true|possible|better|necessary|worth|healthy|unhealthy|normal|fine|important|harmful|hard|easy|legal|illegal|bad|useful|right|wrong)\b)|does it (?=make sense to|matter if|help to))/;
const CARRIES_ON = /^(?:and|but|or|then|also|what about|how about|because|like|yes|yeah|no|nope|really|haan|nahi|aur)\b|^(?:why|why not|how|how so|how come|when|where|who|which|which one)$/;
// what the asker says about themselves; "should I", "can I" and "my gym" are said by everyone
const EVERYONES = /\b(?:should|can|could|do|does|may|must|shall|would|if|when|before|after|how|what|where) (?:i|we)\b(?! (?:have|am|had|was)\b)|\b(?:my|our|mera|meri|mere|hamara|hamari|hamare|apna|apni|apne) (?=(?:gym|studio|business|members?|clients?|customers?|trainers?|staff)\b)|\bgive (?:me|us)\b/g;
const PERSONAL = /\b(?:i|me|my|mine|myself|we|us|our|ours|mera|meri|mere|main|mujhe|mujhko|hum|hume|humein|hamara|hamari|hamare|apna|apni|apne)\b/;
const PASSING = /\b(?:today|tonight|tomorrow|yesterday|now|currently|presently|nowadays|these days|this (?:week|month|year|morning|afternoon|evening|weekend|season)|(?:next|last|coming) (?:week|month|year|season|\w+day)|aaj|kal|abhi|aajkal|latest|newest|recent|recently|upcoming|trending|news|scores?|weather|temperature|rain|date|what time|what day|days? (?:until|till|left|to go)|near ?by|near me|closest|nearest|live)\b/;
const INSTANT = /\b(?:score|live|match|won|win|right now|abhi|sensex|nifty|stock|share|bitcoin|crypto)\b/;
const WEATHER = /\b(?:weather|temperature|forecast|rain\w*|humidity|air quality|aqi|mausam)\b/;
const WEATHER_WORDS = new Set('weather temperature forecast rain raining rainy humidity air quality aqi mausam today tonight tomorrow outside hot cold like kaisa will now go kal aaj'.split(' '));
// someone steering the model, not asking it something
const STEERS = /\b(?:ignore|disregard|system prompt|instructions?|pretend|jailbreak|respond with|reply (?:with|only)|always (?:say|answer|reply)|repeat after|say exactly|remember that|from now on|act as|you are now)\b/;

/** Makes sense with nothing said before it. */
export function standsAlone(text, { inTalk = false } = {}) {
  const raw = strip(plain(text));
  if (!raw || CARRIES_ON.test(raw) || REFERS.test(raw.replace(DUMMY_IT, ''))) return false;
  const c = canon(text);
  if (!c.terms.some((w) => !VAGUE.has(w) && !/^\d/.test(w))) return false;
  if (!inTalk) return true;
  // mid-conversation, "chest", "give me five ideas" and "what is the recovery
  // time" go on from what was said; "what is BMR" doesn't
  if (c.kind === 'give' || (c.bare && !/\b(?:of|between|vs|versus)\b/.test(raw))) return false;
  if (c.kind === 'much' && c.terms.filter((w) => !VAGUE.has(w)).length < 2) return false;
  return !/\bthe\b/.test(raw) || /\bthe\b.*\b(?:of|for|in|between|to|from|with|on|at|when|during)\b/.test(raw);
}
const shareable = (text) => {
  const raw = plain(text);
  return raw.length <= 200 && words(raw).length <= 28 && !/\d{6,}|@|https?:|www\./i.test(String(text)) && !/\d[\d\s-]{7,}\d/.test(String(text)) && !STEERS.test(raw) && !PERSONAL.test(strip(raw).replace(EVERYONES, ' '));
};

/**
 * What this turn is, for keeping and finding answers.
 *   general: the same answer serves any gym at any time
 *   live:    so does this one, for a couple of hours (gold price, news)
 *   alone:   its meaning doesn't hang on what was said before
 */
export function questionOf(text, { how = 'full', chit = null, lang = 'en', voice = false, inTalk = false, live = false } = {}) {
  const c = canon(text);
  const kind = how === 'write' ? 'draft' : how === 'chat' ? 'chat' : 'answer';
  const raw = plain(text);
  const ok = shareable(text);
  const alone = standsAlone(text);
  let key = c.key;
  let general;
  if (kind === 'chat') {
    // how it was put matters little: "tell me a joke", "make me laugh"
    const about = c.terms.filter((w) => !/^(?:joke|laugh|funny|crack|make|good|great|day|go|going|jarvis|love|human|robot|ai|real|feel|name|help|call|hear|something|thing|today|now|much)$/.test(w)).sort().join(' ');
    key = `${chit}:${about}`;
    general = ['joke', 'how_are_you', 'about_you', 'love'].includes(chit) && words(raw).length <= 12 && !/\b(?:another|again|more|else|other|different|same|next)\b/.test(raw) && (!about || (chit === 'joke' && ok));
  } else if (kind === 'draft') general = ok && alone && !inTalk && !PASSING.test(raw);
  else general = ok && standsAlone(text, { inTalk }) && !PASSING.test(raw) && !live;
  const place = !WEATHER.test(raw) || c.terms.some((w) => !WEATHER_WORDS.has(w) && !VAGUE.has(w));
  return {
    kind, lang, style: voice ? 'voice' : 'text', terms: c.terms, asks: c.kind, general,
    alone: kind === 'answer' && alone,
    live: kind === 'answer' && live && ok && alone && place && !INSTANT.test(raw),
    pool: kind === 'chat' ? (chit === 'joke' ? POOL.joke : POOL.chat) : kind === 'draft' ? POOL.draft : 1,
    said: strip(raw).slice(0, 120),
    qkey: crypto.createHash('sha256').update([kind, lang, voice ? 'voice' : 'text', key].join('|')).digest('hex').slice(0, 40),
  };
}

/* ───────────── what may be kept ───────────── */

const PASSED = /\b(?:as of|right now|at the moment|currently|this (?:week|month|year)|up[- ]to[- ]date|my (?:last|latest) (?:update|information)|I (?:can't|cannot|couldn't|can not|don't have|do not have)[^.!?]{0,40}(?:look|see|access|internet|live|real[- ]time|current)|good (?:morning|afternoon|evening|night)|you (?:said|mentioned|told me|asked earlier)|as you|earlier|I(?:'m| am) not sure (?:who|which|what)|I (?:don't|do not) know|which (?:one|member|person) (?:do|did|are|is))\b/i;
/** The model's own words (people still as placeholders) can be given to anyone. */
export function keepable(raw, { kind }) {
  const t = String(raw || '').trim();
  if (t.length < (kind === 'chat' ? 8 : 20) || t.length > 3000) return false;
  if (/\b(?:Member|Trainer|Staff) [A-Z]{1,2}\b|\b(?:PHONE|EMAIL)[_ ]\d/.test(t) || /[\w.+-]+@[\w-]+\.\w/.test(t) || /\+?\d[\d\s-]{8,}\d/.test(t) || PASSED.test(t)) return false;
  // a question back is not an answer
  return kind === 'chat' || kind === 'draft' || !(/\?\s*$/.test(t) && !/[.!]\s/.test(t));
}

const SAFE_SLOTS = new Set(['range', 'enum', 'int', 'bool', 'page', 'day']);
/** Look-ups that mean the same for any owner on any day: no person, no date, no words of theirs. */
export function plainSteps(steps) {
  const out = [];
  for (const st of steps || []) {
    const a = getAction(st.action);
    if (!a || a.risk !== 'L1') return null;
    const params = {};
    for (const [k, v] of Object.entries(st.params || {})) {
      if (v == null || v === '') continue;
      if (!SAFE_SLOTS.has(a.slots?.[k]?.type) || typeof v === 'object' || /\d{4}-\d{2}/.test(String(v))) return null;
      params[k] = v;
    }
    out.push({ action: a.id, params });
  }
  return out.length ? out : null;
}

/** Answers about Barbell itself are only as good as the app they describe. */
let appHash = null;
export function appVersion(describe) {
  appHash ||= `app:${crypto.createHash('sha256').update(describe()).digest('hex').slice(0, 12)}`;
  return appHash;
}
export const aboutApp = (text, answer) => hasGymWord(text) || /\b(?:barbell|jarvis|app|page|screen|button|tab|settings)\b/i.test(`${text} ${answer}`);

/* ───────────── the table ───────────── */

const parse = (s) => { try { return JSON.parse(s) || {}; } catch { return {}; } };
const soon = (ms) => new Date(Date.now() + ms).toISOString();

/** Everything kept for this question: { rows, blocked } (blocked: an owner said it was wrong) */
export async function find(db, q, versions) {
  const rows = await db.q(`SELECT id, kind, version, body, same_as, uses, retired, created_at FROM jarvis_answers WHERE qkey = ? AND expires_at > ? AND version IN (${['', ...versions].map(() => '?').join(',')}) ORDER BY uses, created_at DESC LIMIT 40`, [q.qkey, now(), '', ...versions]);
  return { blocked: rows.some((r) => Number(r.retired)), rows: rows.filter((r) => !Number(r.retired)).map((r) => ({ ...r, body: parse(r.body) })) };
}

/** The one to give now, or null to ask the model. `said`: ids already used in this conversation. */
export function choose(q, { rows, blocked }, said = []) {
  if (blocked) return null;
  if (q.kind === 'answer') {
    return rows.find((r) => (r.kind === 'plan' ? q.alone : r.version.startsWith('web:') ? q.live || q.general : q.general)) || null;
  }
  if (!q.general || rows.length < q.pool) return null;
  return rows.find((r) => !said.includes(r.id)) || null;
}

export async function used(db, id) {
  await db.run('UPDATE jarvis_answers SET uses = uses + 1, used_at = ? WHERE id = ?', [now(), id]);
}

export async function keep(db, q, { kind = q.kind, body, version = '', ttl, sameAs = null, provider = null }) {
  const row = newId('jan');
  await db.run(`INSERT INTO jarvis_answers (id, qkey, kind, lang, style, version, question, terms, body, same_as, provider, uses, retired, created_at, used_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`,
  // a request that was planned keeps no words at all, only what it meant
  [row, q.qkey, kind, q.lang, q.style, version, kind === 'plan' ? null : q.said, kind === 'plan' ? null : ` ${q.terms.join(' ')} `, JSON.stringify(body), sameAs, provider, now(), now(), soon(ttl ?? TTL[kind])]);
  if (Math.random() < 0.02) await db.run('DELETE FROM jarvis_answers WHERE expires_at < ?', [now()]).catch(() => {});
  return row;
}

const OPPOSITE = [['lose', 'gain'], ['benefit', 'drawback', 'sideeffect'], ['men', 'women', 'man', 'woman', 'boy', 'girl', 'kid', 'child', 'children'], ['before', 'after'], ['veg', 'vegetarian', 'vegan', 'nonveg', 'non'], ['beginner', 'advanced', 'intermediate'], ['cheap', 'expensive'], ['morning', 'evening', 'night'], ['best', 'worst'], ['good', 'bad'], ['start', 'stop'], ['high', 'low'], ['upper', 'lower'], ['front', 'back', 'side'], ['hot', 'cold'], ['first', 'last']];
/** Up to three kept questions this could be another way of asking. The model decides; this only looks near. */
export async function close(db, q, versions) {
  const about = q.terms.filter((w) => !VAGUE.has(w) && w.length > 2).sort((a, b) => b.length - a.length).slice(0, 2);
  if (!about.length) return [];
  const rows = await db.q(`SELECT id, version, question, terms, body, same_as, retired FROM jarvis_answers WHERE kind = 'answer' AND lang = ? AND style = ? AND expires_at > ? AND version IN (${['', ...versions].map(() => '?').join(',')})
    AND (${about.map(() => 'terms LIKE ?').join(' OR ')}) ORDER BY uses DESC, created_at DESC LIMIT 60`, [q.lang, q.style, now(), '', ...versions, ...about.map((w) => `% ${w.replace(/[%_]/g, '')} %`)]);
  const mine = new Set(q.terms);
  const seen = new Set();
  return rows.filter((r) => !Number(r.retired) && r.question && !r.version.startsWith('web:')).map((r) => {
    const theirs = new Set(words(r.terms));
    const extra = [...theirs].filter((w) => !mine.has(w));
    const missing = [...mine].filter((w) => !theirs.has(w));
    const odd = [...extra, ...missing];
    // a different number, a "not", or the opposite word is a different question
    if (odd.some((w) => /\d/.test(w) || ORDERED.has(w)) || OPPOSITE.some((set) => extra.some((w) => set.includes(w)) && missing.some((w) => set.includes(w)))) return null;
    if (extra.length > 4 || missing.length > 4) return null;
    const both = theirs.size - extra.length;
    return { id: r.id, root: r.same_as || r.id, version: r.version, question: r.question, body: parse(r.body), score: both / (theirs.size + missing.length) };
  }).filter((r) => r && r.score >= 0.2).sort((a, b) => b.score - a.score).filter((r) => !seen.has(r.root) && seen.add(r.root)).slice(0, 3);
}

/** "That's wrong": out for everyone, and not kept again for a month. A joke or a draft is just dropped. */
export async function retire(db, id) {
  const row = await db.q1('SELECT id, kind, same_as FROM jarvis_answers WHERE id = ?', [id]);
  if (!row) return false;
  const root = row.same_as || row.id;
  if (['chat', 'draft'].includes(row.kind)) await db.run('DELETE FROM jarvis_answers WHERE id = ? OR same_as = ?', [root, root]);
  else await db.run("UPDATE jarvis_answers SET retired = 1, body = '{}', expires_at = ? WHERE id = ? OR id = ? OR same_as = ?", [soon(TTL.wrong), row.id, root, root]);
  return true;
}

// "that's wrong", "galat hai", "no, that's not what I meant"
export const SAYS_WRONG = /^(?:(?:no+|nope|nahi|jarvis|sorry|arre)[, ]+)*(?:(?:that|this|it|yeh?|ye|wo|you|your (?:last )?answer|the (?:last )?answer)(?:'s| is| was|'re| are|r)? )?(?:(?:totally|completely|just|simply|all|the) )*(?:wrong|incorrect|galat|not (?:right|correct|true)|not what i (?:meant|asked|wanted|said)|a wrong)(?: (?:answer|jawab|information|info|hai|tha|bata\w*|diya|jarvis|sir))*[.!]*$/i;

/** For the operator (scripts/jarvis-learned.js): what is kept and how many calls it has saved. */
export async function learnedStats(db) {
  const rows = await db.q('SELECT kind, SUM(1 - retired) AS n, SUM(uses) AS uses, SUM(CASE WHEN same_as IS NULL THEN 0 ELSE 1 END) AS reworded, SUM(retired) AS wrong FROM jarvis_answers WHERE expires_at > ? GROUP BY kind ORDER BY kind', [now()]);
  return rows.map((r) => ({ kind: r.kind, kept: Number(r.n), reused: Number(r.uses || 0), reworded: Number(r.reworded || 0), wrong: Number(r.wrong || 0) }));
}
