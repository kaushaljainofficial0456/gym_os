// ============================================================
// WHAT A HOSTED MODEL NEVER SEES -- names, phone numbers and emails.
//
// Before the owner's words go to a model outside this server, every member,
// trainer and staff name of this gym becomes "Member A" / "Trainer A", every
// phone number "PHONE_1" and every email "EMAIL_1". The model's answer (or
// the request it understood) comes back with the same placeholders, and they
// are put back here, on our side. So "ask Rahul Sharma to pay" is understood
// by the model as "ask Member A to pay" and carried out for Rahul Sharma.
//
// Names are matched the way they are said: the full name, or a first or last
// name on its own. A first name that is also an ordinary word ("Grace",
// "Will") is only masked as part of the full name, and "Virat Kohli" is not
// masked because the gym has a member called Virat Sharma.
// ============================================================
import { COMMON } from './intent.js';
import { allVocab } from './spell.js';

const PHONE = /(?:\+?\d[\s().-]?){8,15}\d/g;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const WORD = /[\p{L}\p{M}][\p{L}\p{M}'’-]*/gu;
const letter = (n) => { let s = ''; for (let i = n; i >= 0; i = Math.floor(i / 26) - 1) s = String.fromCharCode(65 + (i % 26)) + s; return s; };
const key = (w) => String(w).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/['’]s$/, '').replace(/[^\p{L}\p{M}]/gu, '');
// a word people use for other things: never a name on its own
const ordinary = (w) => { const k = key(w); return k.length < 3 || COMMON.has(k) || allVocab(k); };

/**
 * people: [{ name, kind }] -- kind 'Member' | 'Trainer' | 'Staff'.
 * -> { hide(text), show(text), showDeep(value), count }
 * One masker per turn: the same person keeps the same placeholder in the
 * history, the question and the answer.
 */
export function masker(people = [], { gym = '', owner = '' } = {}) {
  const byWord = new Map(); // name word -> [{ words, kind }]
  for (const p of people) {
    const parts = String(p.name || '').split(/\s+/).filter(key);
    const words = parts.map(key);
    if (!words.length) continue;
    // as written in the gym's records: "suresh" comes back as "Suresh"
    const entry = { words, kind: p.kind || 'Member', shown: new Map(words.map((w, i) => [w, parts[i]])) };
    for (const w of new Set(words)) { if (!byWord.has(w)) byWord.set(w, []); byWord.get(w).push(entry); }
  }
  const out = new Map(); // placeholder -> what is shown for it
  const seen = new Map(); // `${kind}:${said}` -> placeholder
  const next = { Member: 0, Trainer: 0, Staff: 0, PHONE: 0, EMAIL: 0 };
  const placeholder = (kind, said, shown = said) => {
    const k = `${kind}:${key(said) || said.toLowerCase()}`;
    if (seen.has(k)) return seen.get(k);
    const n = next[kind]; next[kind] += 1;
    const p = kind === 'PHONE' || kind === 'EMAIL' ? `${kind}_${n + 1}` : `${kind} ${letter(n)}`;
    seen.set(k, p); out.set(p, shown);
    return p;
  };
  const names = (text) => {
    const toks = [...text.matchAll(WORD)].map((m) => ({ w: m[0], i: m.index, k: key(m[0]) }));
    let res = '';
    let at = 0;
    for (let i = 0; i < toks.length; i += 1) {
      const t = toks[i];
      const hits = byWord.get(t.k);
      if (!hits) continue;
      // the longest run of this person's name words said together
      const joined = (j) => j < toks.length && /^[\s.]+$/.test(text.slice(toks[j - 1].i + toks[j - 1].w.length, toks[j].i));
      let best = null;
      for (const h of hits) {
        let j = i + 1;
        while (joined(j) && h.words.includes(toks[j].k)) j += 1;
        if (!best || j - i > best.n) best = { n: j - i, h };
      }
      if (best.n === 1) {
        if (ordinary(t.w)) continue;
        // "Virat Kohli": a surname that isn't this member's -- someone else
        const after = toks[i + 1];
        if (joined(i + 1) && best.h.words[0] === t.k && best.h.words.length > 1 && /^\p{Lu}/u.test(after.w) && /^\p{Lu}/u.test(t.w) && !byWord.has(after.k) && !ordinary(after.w)) continue;
      }
      const last = toks[i + best.n - 1];
      const poss = last.w.match(/['’]s$/i)?.[0] || '';
      const end = last.i + last.w.length - poss.length;
      res += text.slice(at, t.i) + placeholder(best.h.kind, text.slice(t.i, end), toks.slice(i, i + best.n).map((x) => best.h.shown.get(x.k) || x.w).join(' '));
      at = end;
      i += best.n - 1;
    }
    return res + text.slice(at);
  };
  const first = String(owner || '').trim().split(/\s+/)[0] || '';
  // the gym's and the owner's own names, as whole words (a gym called just "Fitness" stays a word)
  const own = [[gym, '[gym name]'], [owner, '[owner name]'], [first, '[owner name]']].filter(([v]) => String(v || '').trim().length > 2 && (/\s/.test(String(v).trim()) || !ordinary(v)));
  const hide = (text) => {
    let t = String(text || '')
      .replace(EMAIL, (m) => placeholder('EMAIL', m))
      .replace(PHONE, (m) => (m.replace(/\D/g, '').length >= 9 ? placeholder('PHONE', m) : m));
    for (const [v, p] of own) t = t.replace(new RegExp(`(?<![\\p{L}\\p{M}\\d])${String(v).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+')}(?![\\p{L}\\p{M}\\d])`, 'giu'), p);
    return names(t);
  };
  const show = (text) => {
    let t = String(text ?? '');
    for (const [p, said] of [...out].sort((a, b) => b[0].length - a[0].length)) {
      t = t.replace(new RegExp(`\\b${p.replace(/[ _]/, '[ _]')}\\b`, 'gi'), said);
    }
    return t.replace(/\[\s*(?:the )?gym(?:'s)? name\s*\]/gi, gym || 'our gym').replace(/\[\s*owner(?:'s)? name\s*\]/gi, first || 'me');
  };
  const showDeep = (v) => (typeof v === 'string' ? show(v)
    : Array.isArray(v) ? v.map(showDeep)
      : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, showDeep(x)])) : v);
  return { hide, show, showDeep, get count() { return out.size; } };
}

const MAX_PEOPLE = 5000;
const PEOPLE_TTL_MS = 60_000;
const peopleOf = new Map(); // orgId -> { at, people }: a chat is many turns, the list is the same

/**
 * Everyone whose name this gym's data holds: members (also imported ones
 * with no login yet), trainers, staff and enquiries. Read inside the gym's
 * own scope, so it also works where the database enforces it (rls.sql).
 * Throws when it can't be read: then nothing is sent (see brain.js).
 */
export async function gymPeople(db, orgId) {
  const hit = peopleOf.get(orgId);
  if (hit && Date.now() - hit.at < PEOPLE_TTL_MS) return hit.people;
  const read = async (q) => {
    const members = await q.q('SELECT COALESCE(u.name, c.display_name) AS name FROM clients c LEFT JOIN users u ON u.id = c.user_id WHERE c.org_id = ? LIMIT ?', [orgId, MAX_PEOPLE]);
    const team = await q.q("SELECT name, role FROM users WHERE org_id = ? AND role NOT IN ('CLIENT', 'GYM_OWNER') LIMIT ?", [orgId, MAX_PEOPLE]);
    const leads = await q.q('SELECT name FROM gym_leads WHERE org_id = ? LIMIT ?', [orgId, MAX_PEOPLE]);
    return [
      ...team.map((r) => ({ name: r.name, kind: r.role === 'TRAINER' ? 'Trainer' : 'Staff' })),
      ...members.map((r) => ({ name: r.name, kind: 'Member' })),
      ...leads.map((r) => ({ name: r.name, kind: 'Member' })),
    ].filter((x) => x.name);
  };
  const people = db.driver === 'postgres' ? await db.tx(read, { orgId }) : await read(db);
  if (peopleOf.size > 500) peopleOf.clear();
  peopleOf.set(orgId, { at: Date.now(), people });
  return people;
}
/** Test hook. */
export const forgetPeople = () => peopleOf.clear();
