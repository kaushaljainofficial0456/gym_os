// ============================================================
// WHAT JARVIS LEARNS FROM THE OWNER -- per owner, per gym.
//
// Two kinds of memory, both the owner's own words:
//
//  - phrases: "when I say X, I mean Y". Learned when the owner
//      * teaches it ("when I say collection, I mean pending payments",
//        "jab main hisaab bolun to this month's revenue"),
//      * corrects Jarvis ("no, I meant pending payments"),
//      * picks the right one from "did you mean…?",
//      * or says yes to "should I remember that?" after rephrasing.
//    A phrase can carry names and numbers: after "rahul ka 2000 aa gaya"
//    was taken as "record payment of 2000 from rahul", "amit ka 1500 aa
//    gaya" is read as "record payment of 1500 from amit".
//
//  - notes: "remember that the gym opens at 6", "yaad rakhna Sunday off".
//    Given to the local model as background when the owner chats, and
//    read back on request. Never used to decide anything.
//    One note is special: how the owner likes to be addressed ("call me
//    sir", "mujhe boss bolo"). It is stored as the note "Call me sir"
//    (source 'address') and only changes how Jarvis words a finished task:
//    "Done, sir."
//
// What memory can and cannot do:
//  - A learned phrase only rewrites the owner's words into a request. That
//    request is planned and permission-checked like anything typed, and a
//    change it leads to always waits for Confirm, even one that would
//    normally run straight away. Memory is never proof of authorisation.
//  - It is the owner's alone: every read is filtered by gym AND user, and
//    the table sits under the same row security as Jarvis's other tables.
//  - It is bounded (MAX_PHRASES, MAX_NOTES, lengths) and the owner can see
//    and erase all of it ("what have you learned", "forget that",
//    "forget everything").
// ============================================================
import { id, now } from '../../ids.js';

export const MAX_PHRASES = 300;
export const MAX_NOTES = 60;
const MAX_LEN = 200;

const STOP = new Set(('a an the and or of to in on at for with by from is are was be it this that these those my our your i we you me us '
  + 'do does did how what where which who whom can could should would will shall please pls plz show tell give get list find see check '
  + 'ka ki ke ko se ne hai hain tha the kya kitna kitne kitni aaj kal abhi bhi aur ya to toh').split(' '));

/** The owner's words as tokens: lower-case, no wake word, no punctuation. */
export function tokens(text) {
  return String(text || '').toLowerCase().replace(/[’‘]/g, "'")
    .replace(/^\s*(?:hey |ok |okay |hi )?jarvis\b[,!.:]*/i, '')
    .replace(/[,!.:]*\s*jarvis\s*$/i, '')
    .replace(/₹\s*/g, '')
    .replace(/(\d),(\d)/g, '$1$2')
    .replace(/[^a-z0-9ऀ-ॿ' ]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean);
}
const isNum = (w) => /^\d+(?:\.\d+)?k?$/.test(w);
const SLOT = /^\{(\d+)\}$/;

/**
 * "rahul ka 2000 aa gaya" taken as "record payment of 2000 from rahul" ->
 * { phrase: '{1} ka {2} aa gaya', meaning: 'record payment of {2} from {1}' }.
 * A word becomes a slot only when it is carried over into the meaning and
 * isn't an everyday word -- a name or a number -- so "collection" stays
 * "collection".
 */
export function template(heard, meaning) {
  const h = tokens(heard);
  const m = tokens(meaning);
  const inMeaning = new Set(m);
  const slots = new Map();
  const ph = h.map((w) => {
    if (!inMeaning.has(w) || STOP.has(w) || w.length < 2) return w;
    if (!isNum(w) && !/^[a-zऀ-ॿ]+$/.test(w)) return w;
    if (!slots.has(w)) slots.set(w, `{${slots.size + 1}}`);
    return slots.get(w);
  });
  // A phrase that is all slots ("rahul") would match any single word: keep it literal.
  if (ph.every((w) => SLOT.test(w))) return { phrase: h.join(' '), meaning: m.join(' '), slots: 0 };
  const mm = m.map((w) => slots.get(w) || w);
  return { phrase: ph.join(' '), meaning: mm.join(' '), slots: slots.size, kinds: [...slots.keys()].map((w) => (isNum(w) ? 'num' : 'word')) };
}

function near(a, b) {
  if (a === b) return true;
  if (a.length < 5 || b.length < 5 || Math.abs(a.length - b.length) > 1) return false;
  // one edit apart ("collecton" for "collection")
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i += 1; j += 1; continue; }
    edits += 1;
    if (edits > 1) return false;
    if (a.length > b.length) i += 1; else if (b.length > a.length) j += 1; else { i += 1; j += 1; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/**
 * Does the owner's sentence fit a learned phrase? -> the meaning with the
 * slots filled in, else null. A word slot takes one to three words (a
 * full name), a number slot one number; every other word must match,
 * allowing one typo in a longer word.
 */
export function fit(entry, text) {
  const p = String(entry.phrase).split(' ');
  const t = tokens(text);
  const kinds = entry.kinds || [];
  const got = {};
  const go = (pi, ti) => {
    if (pi === p.length) return ti === t.length;
    const slot = p[pi].match(SLOT);
    if (!slot) return ti < t.length && near(p[pi], t[ti]) && go(pi + 1, ti + 1);
    const n = Number(slot[1]);
    const num = kinds[n - 1] === 'num';
    for (let len = 1; len <= (num ? 1 : 3) && ti + len <= t.length; len += 1) {
      const span = t.slice(ti, ti + len);
      if (num ? !isNum(span[0]) : span.some((w) => isNum(w) || STOP.has(w))) break;
      if (got[n] && got[n] !== span.join(' ')) continue;
      const before = got[n];
      got[n] = span.join(' ');
      if (go(pi + 1, ti + len)) return true;
      got[n] = before;
    }
    return false;
  };
  if (!go(0, 0)) return null;
  return String(entry.meaning).replace(/\{(\d+)\}/g, (_, k) => got[k] || '');
}

/* ─────────────── storage ─────────────── */

const scope = (orgId, userId) => [orgId, userId];

export async function listMemory(db, { orgId, userId }) {
  const rows = await db.q(
    'SELECT id, kind, phrase, meaning, source, uses, created_at, updated_at FROM jarvis_memory WHERE org_id = ? AND user_id = ? ORDER BY updated_at DESC LIMIT 500',
    scope(orgId, userId));
  return rows.map((r) => {
    let kinds = [];
    let meaning = r.meaning;
    if (r.kind === 'phrase' && meaning && meaning.startsWith('{"')) {
      try { const j = JSON.parse(meaning); meaning = j.m; kinds = j.k || []; } catch { /* */ }
    }
    return { id: r.id, kind: r.kind, phrase: r.phrase, meaning, kinds, source: r.source, uses: Number(r.uses) || 0, createdAt: r.created_at, updatedAt: r.updated_at };
  });
}

/** Learn "phrase means meaning" -> the saved entry. Upserts on the same phrase. */
export async function learnPhrase(db, { orgId, userId, heard, meaning, source }) {
  const t = template(String(heard).slice(0, MAX_LEN), String(meaning).slice(0, MAX_LEN));
  if (!t.phrase || !t.meaning || t.phrase === t.meaning) return null;
  const stored = JSON.stringify({ m: t.meaning, k: t.kinds || [] });
  const ts = now();
  const have = await db.q1('SELECT id FROM jarvis_memory WHERE org_id = ? AND user_id = ? AND kind = ? AND phrase = ?', [orgId, userId, 'phrase', t.phrase]);
  if (have) {
    await db.run('UPDATE jarvis_memory SET meaning = ?, source = ?, updated_at = ? WHERE id = ? AND org_id = ? AND user_id = ?', [stored, source, ts, have.id, orgId, userId]);
    return { id: have.id, phrase: t.phrase, meaning: t.meaning };
  }
  const count = await db.q1('SELECT COUNT(*) AS n FROM jarvis_memory WHERE org_id = ? AND user_id = ? AND kind = ?', [orgId, userId, 'phrase']);
  if (Number(count?.n) >= MAX_PHRASES) {
    // full: the least used, oldest phrase makes room
    const old = await db.q1('SELECT id FROM jarvis_memory WHERE org_id = ? AND user_id = ? AND kind = ? ORDER BY uses ASC, updated_at ASC LIMIT 1', [orgId, userId, 'phrase']);
    if (old) await db.run('DELETE FROM jarvis_memory WHERE id = ? AND org_id = ? AND user_id = ?', [old.id, orgId, userId]);
  }
  const mid = id('jvl');
  await db.run('INSERT INTO jarvis_memory (id, org_id, user_id, kind, phrase, meaning, source, uses, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)',
    [mid, orgId, userId, 'phrase', t.phrase, stored, source, ts, ts]);
  return { id: mid, phrase: t.phrase, meaning: t.meaning };
}

export async function addNote(db, { orgId, userId, text }) {
  const note = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_LEN);
  if (!note) return null;
  const ts = now();
  const have = await db.q1('SELECT id FROM jarvis_memory WHERE org_id = ? AND user_id = ? AND kind = ? AND phrase = ?', [orgId, userId, 'note', note]);
  if (have) return { id: have.id, note };
  const count = await db.q1('SELECT COUNT(*) AS n FROM jarvis_memory WHERE org_id = ? AND user_id = ? AND kind = ?', [orgId, userId, 'note']);
  if (Number(count?.n) >= MAX_NOTES) return { full: true };
  const mid = id('jvl');
  await db.run('INSERT INTO jarvis_memory (id, org_id, user_id, kind, phrase, meaning, source, uses, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, ?, 0, ?, ?)',
    [mid, orgId, userId, 'note', note, 'taught', ts, ts]);
  return { id: mid, note };
}

/* how the owner likes to be addressed */
const PLAIN_ADDRESS = new Set(['sir', "ma'am", 'madam', 'boss', 'bhai', 'ji', 'sir ji', 'sirji', 'chief', 'captain', 'bro', 'didi', 'bhaiya', 'saab', 'sahab']);
export function addressWord(raw) {
  const w = String(raw || '').toLowerCase().replace(/[^a-z' ]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 30);
  if (!w || w.split(' ').length > 3) return null;
  if (w === 'maam' || w === 'mam') return "ma'am";
  return PLAIN_ADDRESS.has(w) ? w : w.replace(/\b[a-z]/g, (c) => c.toUpperCase());
}
/** "Call me sir": replaces the one before; null clears it. */
export async function setAddress(db, { orgId, userId, word }) {
  await db.run("DELETE FROM jarvis_memory WHERE org_id = ? AND user_id = ? AND kind = 'note' AND source = 'address'", [orgId, userId]);
  const w = addressWord(word);
  if (!w) return null;
  const ts = now();
  const mid = id('jvl');
  await db.run("INSERT INTO jarvis_memory (id, org_id, user_id, kind, phrase, meaning, source, uses, created_at, updated_at) VALUES (?, ?, ?, 'note', ?, NULL, 'address', 0, ?, ?)",
    [mid, orgId, userId, `Call me ${w}`, ts, ts]);
  return { id: mid, word: w };
}
export async function addressOf(db, { orgId, userId }) {
  const row = await db.q1("SELECT phrase FROM jarvis_memory WHERE org_id = ? AND user_id = ? AND kind = 'note' AND source = 'address' ORDER BY updated_at DESC LIMIT 1", [orgId, userId]);
  return row ? addressWord(String(row.phrase).replace(/^Call me /, '')) : null;
}

export async function forget(db, { orgId, userId, memoryId }) {
  const res = await db.run('DELETE FROM jarvis_memory WHERE id = ? AND org_id = ? AND user_id = ?', [memoryId, orgId, userId]);
  return res.changes > 0;
}

export async function forgetAll(db, { orgId, userId }) {
  const res = await db.run('DELETE FROM jarvis_memory WHERE org_id = ? AND user_id = ?', [orgId, userId]);
  return res.changes || 0;
}

/** The learned meaning of the owner's words, if a phrase fits -> { meaning, entry } | null. */
export async function recall(db, { orgId, userId }, text, mem) {
  const all = mem || await listMemory(db, { orgId, userId });
  const phrases = all.filter((m) => m.kind === 'phrase');
  // exact phrases before ones with slots, then the most used
  phrases.sort((a, b) => (a.phrase.includes('{') - b.phrase.includes('{')) || (b.uses - a.uses));
  for (const e of phrases) {
    const meaning = fit(e, text);
    if (meaning) {
      await db.run('UPDATE jarvis_memory SET uses = uses + 1 WHERE id = ? AND org_id = ? AND user_id = ?', [e.id, orgId, userId]).catch(() => {});
      return { meaning, entry: e };
    }
  }
  return null;
}

/* ─────────────── what the owner says about memory ─────────────── */

const Q = `["“”'‘’]?`;
/**
 * -> { kind: 'teach', phrase, meaning } | { kind: 'note', text } | { kind: 'list' }
 *  | { kind: 'address', word } (null: stop)
 *  | { kind: 'forget_last' } | { kind: 'forget_all' } | { kind: 'forget', what }
 *  | { kind: 'correct', meaning } | null
 */
export function memoryCommand(text) {
  const t = String(text || '').replace(/^\s*(?:hey |ok |okay |hi )?jarvis\b[,!.:]*\s*/i, '').replace(/\s+/g, ' ').trim();
  const l = t.toLowerCase();
  let m;
  // teach
  if ((m = t.match(new RegExp(`^(?:from now on,? |remember,? |note that |learn that |please )?(?:when(?:ever)? i say|if i say|when i ask (?:for)?)\\s+${Q}(.+?)${Q},?\\s+(?:i (?:mean|want)|it means|that means|you should (?:do|show)|show me|do|means?)\\s+${Q}(.+?)${Q}[.!]?$`, 'i')))
    || (m = t.match(new RegExp(`^${Q}([^"“”]{2,60}?)${Q}\\s+(?:means|matlab)\\s+${Q}(.+?)${Q}[.!]?$`, 'i')))
    || (m = t.match(new RegExp(`^jab (?:main|mai|me|mein|bhi main|bhi) ${Q}(.+?)${Q} (?:bolu|bolun|bolunga|bolungi|kahu|kahun|bolta hu|bolta hoon|bolti hu)\\s*,?\\s*(?:to|toh|tab)?\\s+${Q}(.+?)${Q}(?: (?:karna|dikhana|samajhna|matlab))?[.!]?$`, 'i')))) {
    const phrase = m[1].trim();
    const meaning = m[2].trim();
    if (phrase && meaning && phrase.length <= MAX_LEN && meaning.length <= MAX_LEN) return { kind: 'teach', phrase, meaning };
  }
  // how to address the owner: "call me sir", "mujhe boss bolo"
  if ((m = t.match(new RegExp(`^(?:please |you can |you may |from now on,? |just |always )*(?:call|address) me(?: as)? ${Q}([A-Za-z][A-Za-z.' ]{0,28}?)${Q}(?: (?:from now on|always|please))?[.!]?$`, 'i')))
    && !/^(?:back|later|now|when|if|tomorrow|at|on|in|after|before|tonight|today|with|about|once|again|up|a|an|the|once)\b/i.test(m[1])) {
    const w = addressWord(m[1]);
    if (w) return { kind: 'address', word: w };
  }
  if ((m = l.match(/^(?:mujhe|muje|mereko|mujko) ([a-z']+(?: [a-z']+)?) (?:bolo|bola karo|bulao|bulaya karo|bulana|bolna|kaho|kaha karo|kehna|keh ke bulao)[.!]?$/))) {
    const w = addressWord(m[1]);
    if (w) return { kind: 'address', word: w };
  }
  if (/^(?:don'?t|do not|stop|no need to) (?:call(?:ing)?|address(?:ing)?) me [a-z' ]{2,20}[.!]?$|^(?:just )?call me by my name[.!]?$/i.test(l)) return { kind: 'address', word: null };
  // list
  if (/^(?:what (?:have|did) you (?:learn(?:ed|t)?|remember(?:ed)?)|what do you (?:remember|know about me)|what'?s in your memory|show (?:me )?(?:your |what you'?ve )?(?:memory|learned|learnt|notes)|list (?:your )?(?:memory|notes)|tumne kya (?:seekha|yaad rakha)|kya yaad hai)\??$/i.test(l)) return { kind: 'list' };
  // forget
  if (/^(?:forget (?:everything|all of it|all that|it all|all you(?:'ve)? learn(?:ed|t))|erase (?:your )?memory|clear (?:your )?memory|sab bhool jao|sab kuch bhool jao)[.!]?$/i.test(l)) return { kind: 'forget_all' };
  if (/^(?:forget (?:that|it|this|the last one)|don'?t remember that|undo that|ye bhool jao|bhool jao)[.!]?$/i.test(l)) return { kind: 'forget_last' };
  if ((m = t.match(new RegExp(`^forget (?:about |that )?${Q}(.{2,80}?)${Q}[.!]?$`, 'i')))) return { kind: 'forget', what: m[1].trim() };
  // correct
  if ((m = t.match(/^(?:no|nope|nahi|nahin|not that|wrong)[,.!]?\s+(?:i meant|i mean|mera matlab|matlab|i said|i wanted)\s+(.{2,200})$/i))
    || (m = t.match(/^(?:i meant|i mean|mera matlab(?: tha| hai)?)\s+(.{2,200})$/i))) return { kind: 'correct', meaning: m[1].replace(/[.!]+$/, '').trim() };
  // note
  // "remember to renew rahul" is a request, not a note: it is planned like any other
  if ((m = t.match(/^(?:please )?(?:remember|note|keep in mind|yaad rakhna|yaad rakho|note kar lo)(?: that|:|,)?\s+(?!to\s)(.{3,200})$/i)) && !/^(?:me|this|that|it|down\b.*)$/i.test(m[1])) return { kind: 'note', text: m[1].replace(/[.!]+$/, '').trim() };
  return null;
}
