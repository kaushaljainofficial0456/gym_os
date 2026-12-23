// ============================================================
// THE RULE-BASED PARSER -- Jarvis's always-available brain. No model, no
// network, no key: plain patterns over what owners actually say, turned
// into a plan of registry actions with their slots.
//
// It extracts; it never decides permission or risk (the registry does) and
// it never invents an id (resolve.js looks names up). Whatever it cannot
// place becomes { unknown: true } and the reply says so honestly.
// ============================================================
import { shiftDayKey } from '../../utils/time.js';
import { monthStart, prevMonthStart, lastDayOfMonth } from './text.js';
import { coloursIn } from './colours.js';
import { parseHours, parseGymField } from './gymWords.js';
import { NAV_PAGES } from './nav.js';
import { confirmReply } from './replies.js';

/* ─────────────── numbers, money, methods ─────────────── */

const NUM_WORDS = {
  a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12,
  thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30,
  forty: 40, fifty: 50, sixty: 60, ninety: 90, couple: 2, few: 3,
};
const NUM = `(\\d+|${Object.keys(NUM_WORDS).join('|')})`;
export const toInt = (s) => (s == null ? null : /^\d+$/.test(s) ? parseInt(s, 10) : NUM_WORDS[String(s).toLowerCase()] ?? null);

const MULT = { k: 1000, thousand: 1000, lakh: 100000, lakhs: 100000, lac: 100000, lacs: 100000 };
const amt = (n, unit) => {
  const v = parseFloat(String(n).replace(/,/g, ''));
  if (!Number.isFinite(v)) return null;
  return Math.round(v * (MULT[String(unit || '').toLowerCase()] || 1) * 100) / 100;
};

/** An amount said with a currency word, or after money verbs. */
export function parseAmount(t, { bare = false } = {}) {
  const u = '(k|thousand|lakhs?|lacs?)?';
  let m = t.match(new RegExp(`(?:₹|\\brs\\.?|\\binr)\\s*([\\d,]+(?:\\.\\d+)?)\\s*${u}`, 'i'));
  if (m) return amt(m[1], m[2]);
  m = t.match(new RegExp(`\\b([\\d,]+(?:\\.\\d+)?)\\s*${u}\\s*(?:rupees|rupee|rs|inr|bucks)\\b`, 'i'));
  if (m) return amt(m[1], m[2]);
  m = t.match(/\b(\d+(?:\.\d+)?)\s*(k|thousand|lakhs?|lacs?)\b/i);
  if (m) return amt(m[1], m[2]);
  if (bare) {
    m = t.match(/\b(?:paid|pay|pays|paying|of|refund|refunded|return|returned|received|got|collected|gave|given|cleared|deposited|sent|transferred|submitted|took|price(?: to)?|cost(?: to)?|to|for|is|at|make it|amount|record|log|add|mark|note|enter)\s+([\d,]{2,9}(?:\.\d+)?)\b(?!\s*(?:days?|weeks?|months?|years?|%|members?))/i);
    if (m) return amt(m[1]);
    // "imran wants 500 back": the sum to give back
    m = t.match(/\b(\d[\d,]{1,8}(?:\.\d+)?)\s+(?:rs\s+|rupees\s+)?back\b/i);
    if (m) return amt(m[1]);
    // "note down 2000 cash", "1500 upi from priya": a sum next to how it was paid
    m = t.match(/\b(\d[\d,]{1,8}(?:\.\d+)?)\s+(?:in\s+|by\s+|via\s+|through\s+|on\s+)?(?:cash|upi|gpay|google pay|card|online|paytm|phonepe|phone pe|bank transfer|cheque)\b/i);
    if (m) return amt(m[1]);
  }
  return null;
}

const METHOD_RULES = [
  [/\b(not paid|unpaid|hasn'?t paid|has not paid|haven'?t paid|not yet|pay later|paying later|will pay later|on credit|due later|no payment)\b/, 'unpaid'],
  [/\b(upi|gpay|google pay|phonepe|phone pe|paytm|bhim|qr|online)\b/, 'upi'],
  [/\b(cash)\b/, 'cash'],
  [/\b(card|debit|credit card|swipe|pos)\b/, 'card'],
  [/\b(bank transfer|bank|neft|imps|rtgs|transfer|net banking)\b/, 'bank_transfer'],
  [/\b(cheque|check payment|other method)\b/, 'other'],
];
export function parseMethod(t) {
  for (const [re, m] of METHOD_RULES) if (re.test(t)) return m;
  return null;
}

/* ─────────────── days and ranges ─────────────── */

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const MON_RE = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
const monIdx = (s) => MONTHS.findIndex((m) => m.startsWith(String(s).toLowerCase().slice(0, 3)));
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const pad = (n) => String(n).padStart(2, '0');
const weekdayOf = (key) => new Date(`${key}T00:00:00Z`).getUTCDay();

function validDay(y, m, d) {
  const key = `${y}-${pad(m + 1)}-${pad(d)}`;
  const dt = new Date(`${key}T00:00:00Z`);
  return dt.getUTCMonth() === m && dt.getUTCDate() === d ? key : null;
}

/** A single day. `future` picks the next weekday/date rather than the last. */
export function parseDay(t, today, { future = true } = {}) {
  const nextMonth = shiftDayKey(lastDayOfMonth(today), 1);
  if (/\bend of next month\b/.test(t)) return lastDayOfMonth(nextMonth);
  if (/\b(?:end of (?:the |this )?month|month[- ]end)\b/.test(t)) return lastDayOfMonth(today);
  if (/\b(?:start|beginning) of next month\b|\b1st of next month\b/.test(t)) return nextMonth;
  if (/\bday after tomorrow\b/.test(t)) return shiftDayKey(today, 2);
  if (/\bday before yesterday\b/.test(t)) return shiftDayKey(today, -2);
  if (/\btomorrow\b/.test(t)) return shiftDayKey(today, 1);
  if (/\byesterday\b/.test(t)) return shiftDayKey(today, -1);
  if (/\b(today|tonight|this morning|this evening)\b/.test(t)) return today;
  let m = t.match(/\b(\d{4})-(\d{2})-(\d{2})\b/);
  if (m) return validDay(+m[1], +m[2] - 1, +m[3]);
  const y = +today.slice(0, 4);
  m = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MON_RE}\\b`)) || null;
  let d; let mo;
  if (m) { d = +m[1]; mo = monIdx(m[2]); } else {
    m = t.match(new RegExp(`\\b${MON_RE}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`));
    if (m) { d = +m[2]; mo = monIdx(m[1]); } else {
      m = t.match(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/);
      if (m) { d = +m[1]; mo = +m[2] - 1; if (m[3]) { const yy = +m[3] < 100 ? 2000 + +m[3] : +m[3]; return validDay(yy, mo, d); } }
    }
  }
  if (d == null) {
    // "on the 15th", "by 3rd": a day of this month (or the next/last one).
    m = t.match(/\b(?:on |by |till |until |from )?the (\d{1,2})(?:st|nd|rd|th)\b|\b(?:on|by|till|until) (\d{1,2})(?:st|nd|rd|th)\b/);
    if (m) {
      const dd = +(m[1] || m[2]);
      let key = validDay(y, +today.slice(5, 7) - 1, dd);
      if (key && future && key < today) key = validDay(+nextMonth.slice(0, 4), +nextMonth.slice(5, 7) - 1, dd);
      if (key && !future && key > today) { const pm = prevMonthStart(today); key = validDay(+pm.slice(0, 4), +pm.slice(5, 7) - 1, dd); }
      if (key) return key;
    }
  }
  if (d != null && mo >= 0) {
    let key = validDay(y, mo, d);
    if (key && future && key < shiftDayKey(today, -31)) key = validDay(y + 1, mo, d);
    if (key && !future && key > today) key = validDay(y - 1, mo, d);
    return key;
  }
  m = t.match(/\b(?:(next|this|last|coming)\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/);
  if (m) {
    const want = WEEKDAYS.indexOf(m[2]);
    const cur = weekdayOf(today);
    if (m[1] === 'last' || (!future && m[1] !== 'next')) {
      let back = (cur - want + 7) % 7; if (back === 0 && m[1] === 'last') back = 7;
      return shiftDayKey(today, -back);
    }
    let ahead = (want - cur + 7) % 7; if (m[1] === 'next' && ahead === 0) ahead = 7;
    return shiftDayKey(today, ahead);
  }
  return null;
}

/** A reporting range: today, this week/month/year, last month, last N days, a named month. */
export function parseRange(t, today) {
  const mk = (from, to, label) => ({ from, to: to > today ? today : to, label });
  if (/\b(this|current) month\b|\bmonth to date\b|\bso far this month\b|\bthis month'?s\b/.test(t)) return mk(monthStart(today), today, 'this month');
  if (/\b(last|previous|past) month\b/.test(t)) { const s = prevMonthStart(today); return mk(s, lastDayOfMonth(s), 'last month'); }
  const mondayOf = (key) => shiftDayKey(key, -((weekdayOf(key) + 6) % 7));
  if (/\bthis week\b|\bweek so far\b/.test(t)) return mk(mondayOf(today), today, 'this week');
  if (/\b(last|previous|past) week\b/.test(t)) { const mon = shiftDayKey(mondayOf(today), -7); return mk(mon, shiftDayKey(mon, 6), 'last week'); }
  if (/\b(this|current) year\b|\byear to date\b|\bytd\b/.test(t)) return mk(`${today.slice(0, 4)}-01-01`, today, 'this year');
  let m = t.match(new RegExp(`\\b(?:last|past|previous)\\s+${NUM}\\s+days?\\b`));
  if (m) { const n = Math.max(1, Math.min(366, toInt(m[1]) || 1)); return mk(shiftDayKey(today, -(n - 1)), today, `in the last ${n} days`); }
  m = t.match(new RegExp(`\\b(?:last|past|previous)\\s+${NUM}\\s+(weeks?|months?)\\b`));
  if (m) {
    const n = Math.max(1, Math.min(24, toInt(m[1]) || 1));
    const days = m[2].startsWith('week') ? n * 7 : null;
    if (days) return mk(shiftDayKey(today, -(days - 1)), today, `in the last ${n} weeks`);
    let s = monthStart(today); for (let k = 1; k < n; k += 1) s = prevMonthStart(s);
    return mk(s, today, `in the last ${n} months`);
  }
  if (/\b(this|current) quarter\b/.test(t)) { const q = Math.floor((+today.slice(5, 7) - 1) / 3) * 3 + 1; return mk(`${today.slice(0, 4)}-${pad(q)}-01`, today, 'this quarter'); }
  if (/\b(last|previous) quarter\b/.test(t)) {
    let y = +today.slice(0, 4); let q = Math.floor((+today.slice(5, 7) - 1) / 3) * 3 + 1 - 3; if (q < 1) { q += 12; y -= 1; }
    const s = `${y}-${pad(q)}-01`; let e = s; for (let k = 0; k < 2; k += 1) e = shiftDayKey(lastDayOfMonth(e), 1);
    return mk(s, lastDayOfMonth(e), 'last quarter');
  }
  if (/\b(last|previous) year\b/.test(t)) { const y = +today.slice(0, 4) - 1; return mk(`${y}-01-01`, `${y}-12-31`, 'last year'); }
  m = t.match(new RegExp(`\\b(?:in|for|during|of)\\s+${MON_RE}\\b(?:\\s+(\\d{4}))?`));
  if (m) {
    const mo = monIdx(m[1]);
    let y = m[2] ? +m[2] : +today.slice(0, 4);
    if (!m[2] && mo > +today.slice(5, 7) - 1) y -= 1;
    const s = `${y}-${pad(mo + 1)}-01`;
    return mk(s, lastDayOfMonth(s), `in ${MONTHS[mo][0].toUpperCase()}${MONTHS[mo].slice(1)}${m[2] ? ` ${y}` : ''}`);
  }
  const day = parseDay(t, today, { future: false });
  if (day && day <= today) return mk(day, day, day === today ? 'today' : day === shiftDayKey(today, -1) ? 'yesterday' : null);
  return null;
}

/** "within N days" for things ending in the future. */
export function parseWithin(t, today) {
  const toMonthEnd = () => Math.max(1, Math.round((Date.parse(`${lastDayOfMonth(today)}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000));
  if (/\b(?:by|before|until|till) (?:the )?end of (?:the |this )?month\b|\bby month[- ]end\b/.test(t)) return toMonthEnd();
  let m = t.match(new RegExp(`\\b(?:next|within|in|coming)\\s+(?:the\\s+next\\s+)?${NUM}\\s+(days?|weeks?|months?)\\b`));
  if (m) {
    const n = toInt(m[1]) || 1;
    return Math.min(90, n * (m[2].startsWith('week') ? 7 : m[2].startsWith('month') ? 30 : 1));
  }
  if (/\b(this|coming) week\b|\bwithin a week\b|\bnext 7 days\b|\bsoon\b/.test(t)) return 7;
  if (/\bnext week\b|\bfortnight\b|\btwo weeks\b/.test(t)) return 14;
  if (/\b(this|current) month\b/.test(t)) return Math.max(1, Math.round((Date.parse(`${lastDayOfMonth(today)}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000));
  if (/\bnext month\b|\bmonth\b/.test(t)) return 30;
  return null;
}

/* ─────────────── people, plans, contact details ─────────────── */

const PRONOUN_ONE = /^(him|her|he|she|this member|that member|this person|that person|the member|this client|that client|them|they|it)$/i;
const PRONOUN_MANY = /\b(them|they|those|these|all of them|everyone on (?:the|that) list|those members|these members|the list|that list|each of them|all those)\b/i;
const NAME_STOP = /\s*(?:\b(?:for|on|with|by|to|into|paid|pays|pay|plan|plans|membership|memberships|account|about|via|using|from|and|or|in|at|because|as|since|reason|who|today|tomorrow|yesterday|cash|upi|card|please|now|a|an|the|reminder|reminders|days?|weeks?|months?|years?|trainer|coach|is|has|have|was|were|will|should|present|profile|status|details|info|due|owes|owe|expire|expires|expiring|renew|renewal|onto|under|back|again|immediately|starting|start|amount|rupees|rs|inr|quarterly|monthly|annual|yearly|half|gold|silver|platinum|basic|premium|this|that|her|his|their|him|them|it|he|she|they|we|me|my|our|how|what|where|why|when|kaise|kaisa|kahan|kaha|kya|kyun|kyu|karte|karna|karo|hota|hote|hai|hain|age|aged)\b|[,.;:!?(₹@"]|\d|['’]s\b)/i;
const TITLE = /^(?:(?:mr|mrs|ms|miss|dr|sir|madam|member|client|customer|the member|our member)\.?\s+)+/i;

/* "with name Ritika", "by the name of Ritika", "whose name is Ritika", "name: Ritika" */
export const NAME_IS = /^(?:(?:with|by|of)\s+(?:the\s+)?name\s+(?:of\s+|as\s+|is\s+)?|whose\s+name\s+is\s+|(?:his|her|their)\s+name\s+is\s+|named\s+|called\s+|name\s*(?:is\s+|as\s+|[:-]\s*)?)/i;

/** The name that starts at the beginning of `s`, cut at the first stop word. */
export function cutName(s) {
  let x = String(s || '').replace(/^\s+/, '').replace(TITLE, '');
  const m = x.match(NAME_STOP);
  if (m) x = x.slice(0, m.index);
  const ws = x.trim().split(/\s+/).slice(0, 4);
  // "mark Ritu Sharma presnt": a slip of a word that ends a name ends it too
  const slip = ws.findIndex((w, k) => k > 0 && SLIP_STOP.some((v) => oneSlip(w.toLowerCase(), v)));
  x = (slip > 0 ? ws.slice(0, slip) : ws).join(' ');
  return x.length >= 2 ? x : null;
}
const SLIP_STOP = ['present', 'profile', 'membership', 'account', 'details', 'status', 'renewal', 'reminder', 'payment', 'attendance', 'today', 'tomorrow', 'yesterday', 'quarterly', 'monthly', 'annual', 'yearly', 'because', 'reason', 'trainer', 'premium', 'platinum', 'immediately', 'starting', 'amount', 'rupees', 'expiring'];
/** One letter added, dropped, changed or two swapped -- in a word of five letters or more. */
function oneSlip(a, b) {
  if (a === b || a.length < 5 || Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i += 1;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1) || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}

/** A member reference from the words after a verb: a name or a pronoun. */
function memberAfter(o, idx) {
  const rest = o.slice(idx).replace(/^\s+/, '');
  const head = rest.toLowerCase().match(/^(him|her|them|this member|that member|this person|that person|the member|this client|that client)\b/);
  if (head) return { ref: true };
  const name = cutName(rest);
  if (!name) return null;
  if (PRONOUN_ONE.test(name)) return { ref: true };
  return { name };
}

/* ─────────────── a question about one member ───────────────
   "what's Rahul's number", "did Aman pay this month", "who is Vikram's
   trainer", "when does Priya's membership end": members.profile, with the
   one thing asked about (`focus`) answered first. Only questions: "change
   Rahul's number", "renew Priya's membership" are the writes they say. */
export function memberFocus(t) {
  const x = String(t || '').toLowerCase().replace(/[’‘]/g, "'");
  if (/\bemergency\b/.test(x)) return 'emergency';
  if (/\b(e-?mail|mail id|gmail)\b/.test(x)) return 'email';
  if (/\b(phone|mobile|number|contact|cell|whatsapp)\b/.test(x)) return 'phone';
  if (/\b(address|where does .+ live|where .+ lives?)\b/.test(x)) return 'address';
  if (/\b(birthday|b'?day|date of birth|dob|born|how old|age)\b/.test(x)) return 'birthday';
  if (/\b(trainer|coach|trains|coaches|training (?:with|under)|pt)\b|\bwho(?:'s| is) (?:training|coaching)\b/.test(x)) return 'trainer';
  if (/\b(join|joined|joining|member since|since when|registered|signed up)\b/.test(x)) return 'joined';
  if (/\blast\b.*\b(visit\w*|came|come|seen|here|in|check(?:ed)?[ -]?in)\b|\b(?:did|has|have)\b.*\b(?:come|came|visit\w*|check(?:ed)?[ -]?in|been in|turn(?:ed)? up|show(?:ed)? up)\b.*\b(?:today|yesterday|this morning|this week)\b|\bwhen (?:did|was) .+ (?:last )?(?:come|came|visit\w*|here|in|seen|check)/.test(x)) return 'last_visit';
  if (/\b(how often|how many times|how regular|regular|regularly|visits|attendance|coming|turning up)\b/.test(x)) return 'visits';
  if (/\b(owe|owes|owing|dues?|balance|outstanding|pending|baaki|baki|left to pay)\b/.test(x)) return 'dues';
  if (/\b(paid|pay|payment|payments|fees?)\b/.test(x)) return 'paid';
  if (/\b(expire|expires|expired|expiry|expiring|end|ends|ending|ended|renew|renewed|renewal|valid|validity|lapse|run out|runs out|finish|finishes|over)\b/.test(x)) return 'end';
  if (/\b(plan|package|membership|subscription)\b/.test(x)) return 'plan';
  if (/\bnotes?\b/.test(x)) return 'notes';
  return null;
}

const FIELD_W = "(?:current |latest |last |registered |contact |mobile |phone )?(?:phone|mobile|number|contact|whatsapp|e-?mail|mail id|address|birthday|b'?day|dob|date of birth|age|plan|package|membership|subscription|trainer|coach|pt|dues?|balance|outstanding|pending amount|last visit|visits|attendance|joining date|join date|start date|expiry|end date|renewal date|due date|validity|payments?|payment history|fees?|notes?|emergency contact)\\b";
const ASKS_ABOUT = /^(?:(?:and|so|ok|okay|hey|hi|also|now)\s+)?(?:what(?:'s| is| was| are)?|whats|wats|wat|when(?:'s)?|who(?:'s)?|whose|which|how|did|does|do|has|have|is|was|will|can you tell|could you tell|tell me|give me|send me|get me|share|show me|check|do you know|i need|i want|need|any idea|kya|kab|kaun|kon)\b/;
// A sentence that asks for a change is the change, not a question about it.
const WRITE_VERB = /\b(approve|accept|reject|decline|deny|refuse|archive|retire|unlist|invite|book|schedule|enable|disable|turn (?:on|off)|stop|halt|block|unblock|renew|extend|freeze|pause|unfreeze|unpause|resume|cancel|change|update|edit|correct|fix|record|add|register|enrol|enroll|remind|message|notify|mark|assign|reassign|refund|deactivate|reactivate|delete|remove|note down|write|text|call|ping|nudge|set|make|put|move|transfer|give (?:him|her|them)|send (?!me\b)|received|receive|collected|collect|deposited|took|got)\b/;
const NOT_A_MEMBER = /^(?:i|we|you|me|us|my|our|your|the|a|an|this|that|these|those|it|he|she|they|everyone|everybody|anyone|anybody|someone|somebody|nobody|all|any|each|every|members?|clients?|people|trainers?|staff|gym|today|tomorrow|yesterday|monthly|quarterly|annual|yearly|new|total|average|next|last|this month|the gym|whose|who|what|which|how|when|is|was|does|did|has|have|kya|kaun|days?|weeks?|months?|years?|weekend|morning|evening|night|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?|jan\w*|feb\w*|mar(?:ch)?|apr\w*|may|june?|july?|aug\w*|sep\w*|oct\w*|nov\w*|dec\w*|business|revenue|collection|collections|money|cash|fees?|dues?|payments?|amount|balance|stuck|pending|owed|outstanding|remaining|unpaid|overdue|left|there|going|happening|enquir\w*|leads?|plans?|batch(?:es)?|class(?:es)?|attendance|visits?)$/i;
const LEAD_WORDS = new Set(['and', 'so', 'ok', 'okay', 'hey', 'hi', 'also', 'now', "what's", 'whats', 'wats', 'what', 'is', 'was', 'are', 'who', "who's", 'whose', 'when', "when's", 'me', 'tell', 'give', 'send', 'get', 'show', 'share', 'check', 'the', 'about', 'of', 'for', 'does', 'did', 'do', 'need', 'i', 'know', 'you', 'can', 'could']);

const GROUP_WORDS = ['anyone', 'anybody', 'everyone', 'everybody', 'someone', 'somebody', 'nobody', 'members', 'clients', 'people'];
function namedOk(name) {
  const n = String(name || '').trim();
  if (n.length < 2 || NOT_A_MEMBER.test(n)) return false;
  // "anyone up", "anoyne new": any word that is not a name rules it out;
  // so does a verb ("which plan is bringing in the most money")
  return !n.split(/\s+/).some((w) => NOT_A_MEMBER.test(w) || LEAD_WORDS.has(w.toLowerCase()) || GROUP_WORDS.some((g) => oneSlip(w.toLowerCase(), g)) || /^[a-z]{3,}ing$/i.test(w));
}

export function memberQuestion(t, o, env) {
  // "did rahul renew", "has priya paid": asked about, not asked for
  const past = /^(?:(?:and|so|ok|okay|also)\s+)?(?:did|has|have)\s+[a-z][a-z'-]*(?:\s+[a-z][a-z'-]*)?\s+(?:renew|renewed|pay|paid|freeze|frozen|cancel|cancelled|canceled)\b/.test(t)
    || /^(?:(?:and|so|ok|okay|also|can you|could you|please|pls)\s+)*(?:check|see|find out|confirm|tell me)\s+(?:if|whether)\s+[a-z][a-z'-]*(?:\s+[a-z][a-z'-]*)?\s+(?:has\s+)?(?:renewed|paid|cleared)\b/.test(t);
  if (WRITE_VERB.test(t) && !past) return null;
  const short = t.split(/\s+/).length <= 6;
  const asks = past || ASKS_ABOUT.test(t) || /\?\s*$/.test(t);
  if (!asks && !short) return null;
  // "rahul's 2000 payment" is money coming in, not a question
  if (!asks && /\d{3,}/.test(t)) return null;
  let member = null;
  // "what's his number", "and her trainer?": the member being talked about
  if (new RegExp(`^(?:(?:and|so|ok|okay|also)\\s+)?(?:(?:what(?:'s| is| about)?|whats|tell me|give me|send me|who(?:'s| is)?|when(?:'s| is| does| did)?)\\s+)?(?:his|her|their)\\s+${FIELD_W}`).test(t)) member = { ref: true };
  // "rahul sharma's number", "who is vikram's trainer"
  if (!member) {
    const m = t.match(new RegExp(`([a-z][a-z'-]*(?:\\s+[a-z][a-z'-]*)?)['’]s\\s+${FIELD_W}`));
    if (m) {
      const words = m[1].split(/\s+/);
      while (words.length && LEAD_WORDS.has(words[0])) words.shift();
      const at = o.toLowerCase().indexOf(words.join(' '));
      const name = words.length ? (at >= 0 ? o.slice(at, at + words.join(' ').length) : words.join(' ')) : '';
      if (namedOk(name)) member = { name };
    }
  }
  // "the phone number of rahul", "plan for priya nair"
  if (!member) {
    const m = o.match(new RegExp(`\\b${FIELD_W}(?:\\s+number)?\\s+(?:of|for)\\s+`, 'i'));
    if (m) { const x = memberAfter(o, m.index + m[0].length); if (x && (x.ref || namedOk(x.name))) member = x; }
  }
  // "how much does rahul owe", "did aman pay", "when does priya expire",
  // "what plan is neha on", "who trains kabir", "how often does isha come"
  if (!member) {
    const m = o.match(/^(?:(?:and|so|ok|okay|also)\s+)?(?:(?:how much(?: money)?|how often|how many times|how regularly|how old|when|where|what plan|which plan|what package|which package|what membership|which membership|kab)\s+)?(?:does|do|did|is|was|has|have|will)\s+/i)
      || o.match(/^(?:(?:and|so|ok|okay|also|can you|could you|please|pls)\s+)*(?:check|see|find out|confirm|tell me)\s+(?:if|whether)\s+/i)
      || o.match(/^(?:(?:and|so|ok|okay|also)\s+)?who(?:'s|\s+is)?\s+(?:trains|coaches|training|coaching|the trainer (?:of|for))\s+/i);
    if (m) {
      const x = memberAfter(o, m.index + m[0].length);
      // "when did kabir last come", "where does rahul live": the name ends at the verb
      if (x?.name) x.name = x.name.replace(/\s+(?:last|come|came|coming|comes|join|joined|joins|live|lives|living|start|started|visit|visited|visits|here|been|regularly|regular|turn|turning|old|still|ever|actually|really|has|have|had|renew|renewed|renewing|paid|pay|cleared|frozen|cancelled|canceled)\b.*$/i, '').trim();
      // something about the member must be asked: "did aman pay", not "did we make money"
      if (x?.name && namedOk(x.name) && memberFocus(t.replace(x.name.toLowerCase(), ' '))) member = x;
    }
  }
  if (!member) return null;
  const focus = memberFocus(member.name ? t.replace(member.name.toLowerCase(), ' ') : t);
  if (!focus) return null;
  const params = { member, focus };
  if (focus === 'paid') { const r = parseRange(t, env.today); if (r) params.range = r; }
  return { action: 'members.profile', params };
}

const PLAN_MONTHS = [
  [/\b(monthly|one[- ]month|1[- ]month|a month)\b/, 1],
  [/\b(quarterly|quarter|three[- ]months?|3[- ]months?)\b/, 3],
  [/\b(half[- ]?yearly|half year|six[- ]months?|6[- ]months?|semi[- ]?annual)\b/, 6],
  [/\b(annual|annually|yearly|one[- ]year|1[- ]year|a year|12[- ]months?|twelve[- ]months?)\b/, 12],
];
export function parsePlan(t, o) {
  const out = {};
  let m = t.match(/\b(?:on|to|for|with|into|onto)\s+(?:the\s+|a\s+|an\s+)?([a-z][a-z0-9 +-]{1,30}?)\s+(?:plan|package|membership)\b/);
  if (m && !/^(same|current|existing|their|his|her|new|next)$/.test(m[1].trim())) {
    // "wants to renew for the 3 month plan": the plan is what follows the last "for"
    out.name = o.slice(m.index, m.index + m[0].length).replace(/^\s*\S+\s+(?:the\s+|a\s+|an\s+)?/i, '').replace(/\s+(plan|package|membership)$/i, '').trim()
      .split(/\b(?:for|on|to|with|into|onto)\s+(?:the\s+|a\s+|an\s+)?/i).pop().trim();
    if (!out.name || /^(same|current|existing|their|his|her|new|next)$/i.test(out.name)) delete out.name;
  }
  for (const [re, months] of PLAN_MONTHS) if (re.test(t)) { out.months = months; break; }
  m = t.match(new RegExp(`\\bfor\\s+${NUM}[\\s-]+(months?|years?)\\b`));
  if (m) out.months = (toInt(m[1]) || 1) * (m[2].startsWith('year') ? 12 : 1);
  // "a six-month plan": the length is the plan, not its name.
  if (out.name && out.months && new RegExp(`^(?:a\\s+)?${NUM}[\\s-]+(?:months?|years?)$`).test(out.name.toLowerCase())) delete out.name;
  return out.name || out.months ? out : null;
}

export const parsePhone = (o) => {
  const m = String(o).match(/(?:\+?\d[\d\s-]{8,16}\d)/);
  if (!m) return null;
  const digits = m[0].replace(/[^\d+]/g, '');
  return digits.replace(/\D/g, '').length >= 10 ? m[0].replace(/\s+/g, ' ').trim() : null;
};
export const parseEmail = (o) => (String(o).match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/) || [null])[0];

export function reasonOf(o) {
  const m = o.match(/(?:\bbecause\b|\breason(?:\s+is)?[:\s]|\bsince\b|\bdue to\b|\bas (?:he|she|they)\b|\s(?=(?:he|she|they)\s+(?:has\s+|have\s+|is\s+|are\s+|was\s+|had\s+)?(?:moved|moving|shifted|shifting|left|leaving|relocat\w*|quit|stopped|joined another|went|gone|travel\w*|injured|got|isn'?t|is not|won'?t|doesn'?t|does not|can'?t|cannot|passed away|no longer)\b)|[,–—-]\s+(?=(?:he|she|they|moving|moved|travel|injur|medical|sick|ill|exam|double|duplicate|charged|overcharged|wrong|mistake|left|relocat|personal|wedding|surgery|unhappy|not happy|gym (?:was )?closed)))\s*(.+)$/i);
  if (!m) return null;
  return m[1].replace(/^(?:is|that)\s+/i, '').trim().slice(0, 300) || null;
}

/*
 * Situations: the owner says what happened ("priya is off to goa for three
 * weeks", "imran wants 500 back") and leaves the task to Jarvis. The member
 * is the name the sentence starts with.
 */
const SIT_LEAD = /^\s*(?:(?:so|ok(?:ay)?|hey|acha|achha|accha|listen|umm?|btw|fyi|jarvis|bhai|arre|also|and|oh)[,\s]+)*/i;
const SIT_NOT = /^(?:the|a|an|my|our|this|that|these|those|he|she|they|we|i|it|you|someone|somebody|one|new|nobody|everyone|everybody|people|members?|clients?|all|some|many|most|half|no|there|what|who|which|how|why|when|where|is|are|do|does|did|can|could|please|pls|plz|let|lets|let's|guy|girl|lady|man|boy|trainer|coach|staff|manager|sir|madam|gym|batch|kya|koi|sab)$/i;
const SIT_AUX = /\s+(?:is|was|has|had|have|will|be|been|got|gets|just|already|also|now|finally|actually|really)$/i;
/** The one- or two-word name before the first match of `re` (null when what comes before isn't a name). */
function nameBefore(o, re) {
  const x = String(o || '').replace(/[’‘]/g, "'");
  const m = x.match(re);
  if (!m) return null;
  let head = x.slice(0, m.index).replace(SIT_LEAD, '').trim().replace(/'s$/i, '');
  for (let k = 0; k < 4 && SIT_AUX.test(` ${head}`); k += 1) head = ` ${head}`.replace(SIT_AUX, '').trim();
  if (!/^[A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?$/.test(head) || head.split(/\s+/).some((w) => SIT_NOT.test(w))) return null;
  return head;
}
const AWAY_WHY = /\b(?:going to be (?:away|out|gone|travel\w*|on)|going (?:to (?!(?:pay|come|renew|join|bring|give|send|start|be|do|get|clear|train|call|check|ask|try|continue|stop|take|make|need|have|want|buy|switch|change|upgrade|leave|quit|cancel|pause|freeze)\b)|on |out of |home\b|abroad\b|back home\b|away\b)|off to\b|travel\w*|away\b|out of (?:town|station|the city|city|the country|country|india)|on (?:a |an )?(?:trip|vacation|holiday|leave|tour|break)\b|hurt\b|injured\b|broke\b|sprained\b|fractured\b|tore\b|sick\b|ill\b|unwell\b|down with\b|admitted\b|in (?:the )?hospital\b|having (?:a |an )?(?:surgery|operation)\b|had (?:a |an )?(?:surgery|operation|accident)\b|pregnant\b|getting married\b|has (?:her |his )?(?:exams|boards)\b|busy with (?:exams|work|a project)\b|visiting\b)/i;
const AWAY_FOR = /\b(?:for (?:\d+|a|an|one|two|three|four|five|six|few|a few|couple(?: of)?|the next|next|some|a couple of)\s?(?:\w+\s)?(?:days?|weeks?|months?|time|while)|till|until|untill|(?:can'?t|cannot|won'?t|wont|will not|not able to|unable to|not going to be able to) (?:come|make it|train|attend|workout|work out|use)|next (?:week|month|\d+ (?:days|weeks))|this (?:whole )?month|rest of the month)\b/;
// "amit is here", "rahul has arrived", "neha just walked in" (and, said on,
// "check him in" / "mark her attendance"): a present-tense arrival, nothing else
const ARRIVED_VERB = /\s(?:is here|is at the gym|has come(?: in)?|has arrived|has just arrived|just arrived|just came(?: in)?|just walked in|has walked in|walked in just now|came in just now|is here now)\b/i;
const ARRIVED = /(?:(?:so|ok(?:ay)?|hey|jarvis|acha|achha|arre|listen|sir)[,\s]+)*[a-z][\w'-]*(?:\s+[a-z][\w'-]*)?\s+(?:is here|is at the gym|has come(?: in)?|has arrived|has just arrived|just arrived|just came(?: in)?|just walked in|has walked in|walked in just now|came in just now|is here now)(?:\s+now)?\s*(?:(?:[,.]|\band\b|\bso\b)\s*)*(?:(?:please\s+)?(?:mark (?:his|her|their|the) attendance|put (?:his|her|their) attendance|check (?:him|her|them) in|mark (?:him|her|them) (?:as )?present|sign (?:him|her|them) in)(?:\s+please)?)?\s*[.!]*$/;
const CHECKIN_SAID = /\s(?:came|come|comes|was here|was in|is here|is in|has come|came in|walked in|arrived|aaya|aayi|aya|ayi|showed up|turned up|is at the gym|was at the gym)\b/i;
// "…, name sunil", "her name is Kavya"
const LEAD_NAMED = /\b(?:(?:his|her|their)\s+)?(?:name(?:'s| is|:)?|named|called)\s+([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)/i;
// Steps read from a situation alone. When another part of the sentence acts
// on that member ("priya is off to goa, extend her by 3 weeks"), the
// situation was background, as an unread clause would have been.
const SITUATION = new WeakSet();
const situ = (step) => { SITUATION.add(step); return step; };
const ASKS_FOR = /\s(?:wants?|is asking|asking|asked|asks|needs?|is demanding|demanding|demands|would like)\b/i;

/* ─────────────── intents ─────────────── */

const MEMBER_STATUS = [
  [/\b(expired|lapsed)\b/, 'EXPIRED'],
  [/\b(frozen|paused|on hold|freezed)\b/, 'PAUSED'],
  [/\b(inactive|deactivated|left)\b/, 'INACTIVE'],
  [/\b(pending payment|waiting for payment|awaiting payment|unpaid membership)\b/, 'PENDING_PAYMENT'],
  [/\b(expiring|expire soon|ending soon|about to expire)\b/, 'EXPIRING'],
  [/\b(total|all|everyone|overall|on the books|registered)\b/, 'ALL'],
  [/\b(active|current|paying|live)\b/, 'ACTIVE'],
];
export const statusOf = (t, dflt) => { for (const [re, s] of MEMBER_STATUS) if (re.test(t)) return s; return dflt; };

export function remindKind(t) {
  if (/\brenewal reminders?\b/.test(t)) return 'renewal';
  if (/\bpayment reminders?\b/.test(t)) return 'payment';
  if (/\b(pay|payment|payments|due|dues|owe|owes|owing|outstanding|balance|fee|fees|pending)\b/.test(t)) return 'payment';
  // ("about his membership expiry": the owner's session, 2026-12-13, read as no kind at all)
  if (/\b(renew|renewal|renewals|expir\w*|ending|ends|end date|validity|khatam)\b/.test(t)) return 'renewal';
  return null;
}

/** "send renewal reminders to everyone expiring this week" -> a read, then the reminder. */
function recipientSteps(t, o, today) {
  const kind = remindKind(t);
  if (/\b(who|that|which)\s+(owe|owes|have dues|has dues|are due|haven'?t paid|hasn'?t paid|have not paid|has not paid|didn'?t pay|did not pay)\b|\b(?:all|everyone|everybody) (?:(?:the|with) )?(?:pending |outstanding |unpaid )?dues\b|\bwith (?:(?:pending|outstanding|unpaid|overdue) )?(dues|payments?|balances?|money due|fees)\b|\bwith outstanding\b|\bdefaulters\b|\bpending payments?\b|\beveryone who owes\b/.test(t)) {
    return [{ action: 'payments.pending', params: {} }, { action: 'messages.remind', params: { members: { ref: true }, kind: kind || 'payment' } }];
  }
  if (/\b(expir|expiring|ending|end|finish|run out|runs out|running out|lapse|lapsing|renewals? due|due for renewal|up for renewal|need to renew)\w*\b/.test(t) && /\b(everyone|everybody|all|members|clients|people|guys|folks|those|whoever|anyone|who|whose)\b/.test(t)) {
    const day = /\b(tomorrow|today|day after tomorrow|on \w+)\b/.test(t) ? parseDay(t, today) : null;
    const within = day ? null : parseWithin(t, today) ?? 7;
    return [{ action: 'members.expiring', params: day ? { day } : { within } }, { action: 'messages.remind', params: { members: { ref: true }, kind: kind || 'renewal' } }];
  }
  if (/\b(not (?:visited|come|came|been)|haven'?t (?:visited|come|been)|hasn'?t (?:visited|come|been)|inactive|stopped coming|absent)\b/.test(t)) {
    const days = inactiveDays(t);
    return [{ action: 'insights.inactive_members', params: { days } }, { action: 'messages.remind', params: { members: { ref: true }, kind: kind || 'general' } }];
  }
  return null;
}

export function inactiveDays(t) {
  const m = t.match(new RegExp(`\\b${NUM}\\s+(days?|weeks?|months?)\\b`));
  if (m) return Math.min(365, (toInt(m[1]) || 1) * (m[2].startsWith('week') ? 7 : m[2].startsWith('month') ? 30 : 1));
  if (/\bfortnight\b/.test(t)) return 14;
  if (/\ba month\b/.test(t)) return 30;
  if (/\ba week\b/.test(t)) return 7;
  return 15;
}

export function customText(o, { named = true } = {}) {
  const m = o.match(/\b(?:saying|that says|which says|with the message|message:|text:|telling (?:them|him|her))\s*[:"“']?\s*(.+?)["”']?\s*$/i);
  if (m) return { text: m[1].trim().slice(0, 1500), at: m.index };
  // "message everyone that the gym is closed tomorrow": what follows "that"
  // is the message -- when it reads as a sentence of its own, not "members
  // that owe money" (who it goes to)
  const t = o.match(/\b(?:everyone|everybody|all(?: (?:the|our|my))?(?: active)? (?:members|clients)|them|him|her|the gym)\s+(that|ki)\s+((?:the|we|we'?re|we'?ll|our|gym|tomorrow|today|from|there|it|it'?s|its|this|on|a|an|new|i|you|your|class|classes|timings?|diwali|holi|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b.{2,})$/i);
  if (t) return { text: t[2].trim().replace(/[.!]+$/, '').replace(/^./, (x) => x.toUpperCase()).slice(0, 1500), at: t.index + t[0].length - t[2].length - t[1].length - 1 };
  if (!named) return null;
  // "send a message to Rahul that we are blocking his membership", "message
  // priya ki kal gym band hai": one member named, then what to tell them --
  // when it reads as a sentence of its own, not "Rahul's" ("message Rahul ki
  // membership..." is his membership) or a who-clause. Found 2026-12-13 in
  // the owner's own session: the words were dropped and a stock renewal
  // reminder was prepared instead.
  const n = o.match(new RegExp(`^(.*?\\b(?:message|msg|text|notify|ping|to)\\s+(?!(?:them|him|her|everyone|everybody|all|members?|people|those|these|us|me)\\b)[A-Za-z][\\w'-]*(?:\\s+(?!that\\b|ki\\b)[A-Za-z][\\w'-]*)?)\\s+(?:that|ki)\\s+(${SAID_START}\\b.{2,})$`, 'i'));
  return n ? { text: n[2].trim().replace(/[.!]+$/, '').replace(/^./, (x) => x.toUpperCase()).slice(0, 1500), at: n[1].length } : null;
}
// how the words of a message start, after "that" / "ki": a sentence of its own
const SAID_START = "(?:the|we|we'?re|we'?ll|we'?ve|our|ours|gym|tomorrow|today|tonight|from|there|it|it'?s|its|this|on|i|i'?m|i'?ll|you|you'?re|your|his|her|he|she|he'?s|she'?s|they|their|please|class|classes|timings?|diwali|holi|monday|tuesday|wednesday|thursday|friday|saturday|sunday|ham|hum|hamari|hamara|humne|hamne|aap|aapka|aapki|aapke|apka|apki|apke|tum|tumhara|tumhari|uska|uski|uske|unka|unki|unke|wo|woh|kal|aaj|abhi|parso|gym)";

export function navTarget(t) {
  let best = null;
  for (const p of NAV_PAGES) {
    for (const w of [p.label.toLowerCase(), ...p.words]) {
      const re = new RegExp(`\\b${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`);
      if (re.test(t) && (!best || w.length > best.len)) best = { id: p.id, len: w.length };
    }
  }
  return best?.id || null;
}


/* ─────────────── refinements of the last list ─────────────── */

// "the ones who owe", "those", "of them": a reference to the list on screen.
const LIST_REF = /\b(the ones?|ones|those|these|them|of them|among them|the rest|people who|members who|from (?:that|the|this) list)\b/;
const EXCLUDE_WORDS = /\b(exclude|excluding|except|remove|drop|leave out|without|skip|take out|minus|but not|not including)\b/;
export const WELCOME_TEXT = "Welcome to the gym! We're glad you joined -- message us here any time you need help.";
export const COMEBACK_TEXT = "We've missed you at the gym! Your next session is waiting -- reply here if you'd like help getting back into a routine.";

export function daysIn(t, dflt) {
  const m = t.match(new RegExp(`\\b${NUM}\\s+(days?|weeks?|months?)\\b`));
  if (m) return Math.min(365, (toInt(m[1]) || 1) * (m[2].startsWith('week') ? 7 : m[2].startsWith('month') ? 30 : 1));
  if (/\bthis week\b|\ba week\b/.test(t)) return 7;
  if (/\bfortnight\b|\btwo weeks\b/.test(t)) return 14;
  if (/\bthis month\b|\ba month\b/.test(t)) return 30;
  return dflt;
}

/** "who owe money", "already paid", "frozen", "on the annual plan" -> a list filter. */
export function refinement(t, o, today) {
  const base = { mode: EXCLUDE_WORDS.test(t) ? 'exclude' : 'keep' };
  const tr = o.match(/\b(?:trainer|coach|trained by|training with)\s+([A-Z][\w'-]*(?:\s+[A-Z][\w'-]*)?)/);
  if (tr) return { ...base, criterion: 'trainer', trainer: { name: tr[1] } };
  if (/\bplan\b/.test(t)) { const plan = parsePlan(t, o); if (plan) return { ...base, criterion: 'plan', plan }; }
  if (/\b(haven'?t paid|have not paid|has not paid|not paid|unpaid|owe|owes|owing|outstanding|with dues|dues pending|pending dues|pending payments?|balance due|still owe)\b/.test(t)) return { ...base, criterion: 'owes' };
  if (/\b(already paid|have paid|has paid|paid up|fully paid|paid in full|cleared (?:their |the |all )?dues|cleared|no dues|nothing (?:to pay|due)|ready)\b/.test(t)) return { ...base, criterion: 'paid' };
  if (/\b(frozen|paused|on hold|on a freeze)\b/.test(t)) return { ...base, criterion: 'frozen' };
  if (/\b(expired|lapsed)\b/.test(t)) return { ...base, criterion: 'expired' };
  if (/\b(not (?:visited|come|coming|been)|haven'?t (?:visited|come|been)|hasn'?t (?:visited|come)|inactive|stopped coming|not active|not seen)\b/.test(t)) return { ...base, criterion: 'inactive', days: daysIn(t, 14) };
  if (/\b(expir\w*|ending soon|end soon|ending)\b/.test(t)) return { ...base, criterion: 'expiring', days: parseWithin(t, today) ?? 7 };
  if (/\b(newly joined|joined recently|recently joined|new joiners?|joined in|new ones|the new)\b/.test(t)) return { ...base, criterion: 'new', days: daysIn(t, 30) };
  if (/\b(visited|came in|been coming|regulars?|attending|showing up)\b/.test(t)) return { ...base, criterion: 'visited', days: daysIn(t, 14) };
  if (/\b(active|running|current)\b/.test(t)) return { ...base, criterion: 'active' };
  return null;
}

/** A plan name said around "plan": "called Half Year", "a Gold plan", "15 day trial plan". */
export function planNameOf(o) {
  const called = o.match(/\b(?:called|named|name it|titled)\s+["“']?([A-Za-z0-9][\w +'-]{0,40}?)["”']?(?=\s+(?:for|at|with|priced|costing|of|plan|rs|₹|\d)|[,.]|$)/i);
  if (called) return called[1].trim();
  const m = o.match(/\b([A-Za-z][\w+'-]*(?:\s+[A-Za-z][\w+'-]*)?)\s+(?:plan|package)\b/i);
  if (!m) return null;
  const words = m[1].split(/\s+/).filter((w) => !/^(a|an|the|new|day|days|week|weeks|month|months|year|years|monthly|quarterly|annual|yearly|\d+|one|two|three|six|twelve|create|add|make|launch|introduce|start|set|up)$/i.test(w));
  return words.length ? words.map((w) => w[0].toUpperCase() + w.slice(1)).join(' ') : null;
}

const UNSUPPORTED = [
  // the owner's own reminders first: "remind me to call Rahul" is not a call to place
  [/\b(?:remind me to|set (?:an? )?(?:alarm|timer|reminder for me)|add (?:a |it to my )?(?:task|to-?do))\b/, "I can't keep personal reminders or a to-do list yet. I can add a note to a member's profile, and the morning briefing tells you who needs attention each day."],
  [/\b(delete|erase|wipe)\b.*\b(member|client|payment|receipt|plan|account|data)s?\b|\b(delete|erase|wipe|remove)\b.*\bfrom (?:the )?(?:system|records?|app|database|books)\b|\bremove\b.*\b(member|client|payment|receipt|account|data)s?\b(?!.*\b(list|ones|those)\b)/, 'Deleting members, payments or plans is not something I do -- records are kept for the books. I can deactivate a member, cancel a membership, record a refund or archive a plan instead.'],
  [/\b(salary|salaries|payroll|wages)\b/, 'Payroll is not part of Gym OS yet, so I cannot pay or calculate salaries.'],
  [/\b(expense|expenses|rent|electricity(?: bill)?|(?:spend|spent|spending) (?:on|for)|how much (?:did|do|have) (?:we|i) (?:spend|spent)|profit and loss|p ?& ?l|profits?|margins?|net (?:income|earnings|revenue)|after (?:costs?|expenses|salaries)|costs? of running)\b/, 'Gym OS records money coming in, not expenses, so I cannot work out profit. I can show revenue, refunds and dues.'],
  [/\b(gst|tax return|file tax|itr)\b/, 'Tax filing is outside Gym OS. Your reports and receipts can be exported from Reports for your accountant.'],
  [/\b(password|reset login|change my (?:email|login))\b/, "I don't change passwords or sign-in details. You change your own on the sign-in page, with \"Forgot password\", and members do it in their own app."],
  [/^(?!.*(?:\bcall ?backs?\b.*\b(?:done|over|completed|finished|waiting|pending|list|ho gaya)\b|\b(?:who|anyone|any ?body|koi|kisne|any|how many|which (?:members?|people|clients?)|pending|show|list)\b.*\bcall ?backs?\b|\bcall (?:minutes?|mins?|balance|credits?|hours|timings?)\b))(?!.*\b(?:who|which|what) (?:leads?|enquir\w*|prospects?)\b)(?!.*\b(?:got a call|had a call|received a call|call from|phone call|missed call|called (?:in|us|me|today|yesterday))\b)(?!.*\b(?:who|which (?:people|members?))\b[^.?]*\b(?:(?:should|sould|shud|shld|do|shall|must) (?:i|we)|need(?:s)?(?: a)?|to)\b)(?:.*?)\b(call|ring|dial)\s+(?!campaigns?\b)(them|him|her|everyone|all|members?|\w+)\b(?!.*\bcampaign)|\bphone\s+(them|him|her|everyone|all|members)\b/, "I don't place calls myself. Automatic calls run through AI reminders, with members' consent and calling hours. Say \"open AI reminders\" to set one up, or I can send an in-app reminder instead."],
  [/^(?!.*\b(?:follow[- ]?ups?|campaigns?)\b.*\b(?:running|on|active|paused|status|working|chal\w*|band)\b)(?!.*\b(?:top ?-?up|recharge|refill|balance|credits?|left|remaining)\b)(?!.*\b(?:running|active|paused|status|working)\b.*\b(?:follow[- ]?ups?|campaigns?)\b).*\b(sms|text message)\b/, 'I send reminders in the app or on WhatsApp. SMS goes out through AI reminders, which handles DLT templates and TRAI rules. Say "open AI reminders" to manage them.'],
  // what Barbell doesn't have (2026-12-13): said plainly, with what Jarvis can do instead
  [/\b(?:loyalty|reward)\s+points?\b|\bpoints?\s+(?:to|for)\s+\w+\s+for\s+(?:coming|attendance|referring)\b/, "Barbell doesn't have loyalty points yet. To reward a member, I can add free days to their membership -- say \"give Rahul 7 free days\"."],
  [/\b(?:who|how many (?:people|members)?)\s+(?:has |have )?referred\b|\breferral(?:s| list| program(?:me)?| bonus| reward)\b|\brefer(?:\s+a)?\s+friend\b/, "Barbell doesn't track referrals yet. Each member's profile keeps how they heard about the gym, and I can show how enquiries are converting."],
  [/\b(?:book|schedule|create|add|cancel)\s+(?:a\s+|an\s+|the\s+)?(?:pt|personal training|yoga|zumba|crossfit|hiit|spin|dance|group|batch)?\s*(?:session|class|classes|slot)\b|\b(?:today'?s|tomorrow'?s|show|list)\s+(?:the\s+)?(?:classes|class schedule|sessions|timetable)\b/, "Classes and session booking aren't in Barbell yet. I can check members in, or add a note to a member's profile."],
  [/^(?!.*\b(?:complaints?|concerns?|complain\w*)\b).*\blockers?\b/, "Lockers aren't tracked in Barbell yet. I can add a note to the member's profile instead, like \"note on Rahul: locker 12\"."],
  [/\b(?:approve|grant|apply|reject|mark)\s+(?:a\s+|the\s+)?leave\b|\bleave (?:for|of|request)\b|\bon leave (?:today|tomorrow)\b.*\b(?:mark|put)\b|\bmark\s+\w+(?:\s+\w+)?\s+(?:absent|on leave)\b/, "Staff leave isn't tracked in Barbell yet. Staff attendance comes from their check-ins, and you can approve their attendance corrections -- say \"show staff corrections\"."],
  [/\b(?:lock|unlock|open|close|shut)\s+(?:the\s+)?(?:main\s+|front\s+|gym\s+)?(?:door|gate|turnstile|shutter)\b(?!\s+(?:access|logs?|events?|devices?|settings|page|entr\w*))/, "I can't open or lock doors. Door access shows who came in through the door and which devices are connected -- say \"open door access\"."],
  [/\b(?:change|switch|set)\s+(?:the\s+)?(?:app(?:'s)?\s+)?language\b|\blanguage\s+to\s+(?:hindi|english|marathi|gujarati|tamil|telugu|bengali|punjabi)\b/, "The app is in English for now. You can talk to me in Hindi or Hinglish, and I'll understand."],
  [/\b(?:post|share|write)\s+(?:an?\s+|the\s+)?(?:announcement|post|update)\s+(?:in|on|to)\s+(?:the\s+)?(?:community|feed)\b/, "I can't post in the community yet. I can message all your members instead -- say \"message everyone that the gym is closed tomorrow\"."],
  [/\b(?:send|share|email|whatsapp|print|download|give)\b.*\b(?:receipts?|invoices?)\b|\b(?:receipts?|invoices?)\b.*\b(?:send|share|print|download)\b/, "I can't send receipts myself yet. Every payment has its own PDF receipt on the member's page, under Payments -- say \"show Rahul's payments\" and open it from there."],
  [/\b(?:dark|light|night) (?:mode|theme)\b|\bmake (?:the |my )?app (?:dark|light)\b(?!\s+and\b)/, "There's no dark mode switch. The app's look follows your gym's two colours -- say \"change the theme to black and gold\"."],
  [/\bmark (?:everyone|everybody|all(?: members)?)\s+(?:present|checked in|as present)\b|\bcheck (?:everyone|everybody|all members) in\b/, "I check members in one at a time -- say \"check in Rahul\". For many at once, the Check-in desk is quicker."],
  [/^(?:please\s+)?(?:tell|message|msg|inform|notify|remind|text|whatsapp|let)\s+(?:all\s+)?(?:the\s+|my\s+|our\s+)?(?:trainers?|staff|coaches|employees|team|front desk|receptionists?|managers?)\b(?!\s*(?:'s|’s)\s)/, "I can message members, not staff, yet. Tell your trainers directly -- I can show who's on shift today if that helps."],
  // ("message everyone that we have 10 percent off" is a message, not a discount)
  [/^(?!.*\b(?:message|msg|text|tell|inform|announce|whatsapp|let (?:\w+ )?know|broadcast)\b).*(?:\b(discount|coupon|offer code)\b|\b\d+\s*(?:%|percent|per cent)\s*off\b|\b(?:create|make|run|start|launch)\s+(?:an?\s+)?(?:\w+\s+)?offer\b)/, 'I cannot apply discounts yet. Sell a discounted membership from the member\'s page in the Manager Portal.'],
  [/^(?!.*\b(member|client|customer|assign|note|lead|enquiry|inquiry|prospect|walk-?in)\b).*\b(add|create|invite|hire)\b.*\b(trainer|manager|staff)\b/,'Adding staff needs their consent through an invite. Open Manager Portal → Staff or Front desk → Join codes for that.'],
];
/** What Barbell can't do yet, each said plainly with what to do instead: also given to the cloud brain, so it never promises one. */
export const CANT_DO = [...new Set(UNSUPPORTED.map(([, message]) => message))];

/**
 * Each rule: a test and a builder returning { action, params } or an array
 * of steps, or null to let later rules try. Order matters: writes and
 * specific phrasings come before general reads.
 */
function memberAddParams(name, t, o, env) {
  const paid = Number((t.match(/\bpaid\s+(?:rs\.?\s*|₹\s*|inr\s*)?(\d[\d,]{1,7})\b/) || [])[1]?.replace(/,/g, '')) || null;
  return { name, phone: parsePhone(o), email: parseEmail(o), plan: parsePlan(t, o), method: parseMethod(t), amount: parseAmount(t) ?? paid, startDate: /\bstart(?:ing|s)?\b/.test(t) ? parseDay(t.slice(t.search(/\bstart/)), env.today) : null };
}

/* "change the theme of the gym to royal and white", "go to branding in
   settings and change the colour of the app to black and yellow", "make my
   gym red and black", "reset the colours": the gym's brand colours. */
const THEME_WORD = /\b(?:theme|colou?r(?:s| scheme)?|branding|brand|look|rang)\b/;
const THEME_VERB = /\b(?:change|set|make|update|switch|use|want|need|turn|paint|put|reset|restore|go back|badlo|badal\w*|kar\s*do|karo|bana\w*|chahiye)\b/;
function themeRequest(t, o) {
  if (/^(?:what|which|how|where|why|is|are|does|do|can)\b/.test(t) && !/\b(?:change|set|make|reset)\b.*\bto\b/.test(t)) return null;
  if (/\b(?:plan|package|membership|member|t-?shirt|uniform|dumbbell|kit)\b/.test(t) && !/\b(?:theme|app|gym'?s?\s+(?:colou?rs?|look|theme)|branding)\b/.test(t)) return null;
  // "brand new", "the lights' colour", "my hair colour": not the gym's colours
  if (/\bbrand new\b/.test(t) && !/\b(?:theme|colou?rs?|branding)\b/.test(t)) return null;
  if (/\b(?:lights?|lamps?|bulbs?|led|house|room|kitchen|hair|car|bike|phone case|wall|walls|paint job|dress|shirt|shoes|batti|bati)\b/.test(t) && !/\b(?:gym|app|theme|branding|brand)\b/.test(t)) return null;
  const colours = coloursIn(o).map((x) => x.hex);
  const reset = /\b(?:reset|restore|default|original|go back to|back to (?:the )?(?:barbell|default|normal|old)|remove (?:the |my )?(?:colou?rs?|theme))\b/.test(t) && (THEME_WORD.test(t) || /\bbarbell\b/.test(t));
  const about = THEME_WORD.test(t) || /\b(?:make|paint|turn)\s+(?:my |our |the )?(?:gym|app)\b/.test(t);
  if (!about || (!THEME_VERB.test(t) && !colours.length)) return null;
  if (!reset && !colours.length && !/\b(?:theme|colou?rs?|rang|branding)\b|\b(?:gym|app|gyms|gym's|app's|my|our)\??\s+look\b|\blook of (?:the |my |our )?(?:gym|app)\b/.test(t)) return null;
  return { action: 'settings.branding', params: { colours: colours.length ? colours : null, ...(reset && !colours.length ? { reset: true } : {}) } };
}

/* "how many people are in the gym right now", "is the gym busy", "abhi gym
   mein kitne log hain": the live crowd -- not the member count. */
const CROWD = /\b(?:how (?:busy|crowded|full|packed|empty)|is (?:the gym|it|gym) (?:busy|crowded|full|packed|empty|quiet)|crowd(?:ed)?|occupancy|bheed|live count)\b|\b(?:how many|kitne|kitna)\s+(?:people|members|clients|log|bande|crowd)\s+(?:are |is |hai |hain |there )?(?:(?:in|inside|at)\s+(?:the\s+)?gym|inside|here|in here|abhi|right now|currently|at the moment|gym (?:me|mein|main))\b|\babhi\b.*\bgym (?:me|mein|main)\b.*\bkitne\b|\bgym (?:me|mein|main)\b.*\babhi\b.*\bkitne\b|\b(?:now|right now|currently)\b.*\bgym\b.*\bhow many (?:people|log|members|crowd)\b|\bgym in how many (?:people|log|members|crowd)\b/;
function crowdRequest(t) {
  if (/\b(?:peak|busiest|rush hour|which (?:time|hour|day)|what time|when is)\b/.test(t)) return null;
  if (/\b(?:turn|switch) (?:on|off)\b|\b(?:enable|disable|hide|settings?|capacity (?:to|is))\b/.test(t)) return null;
  if (/\b(?:came|come|visited|checked in|check-?ins?|aaye|aaya)\b/.test(t) && !/\b(?:right now|abhi|inside|currently)\b/.test(t)) return null;
  return { action: 'attendance.crowd', params: {} };
}

/* Opening hours: "change the gym timings to 6 am to 10 pm", "we close at
   11 now", "gym kab khulta hai". A question reads them, never changes. */
const HOURS_WORD = /\b(?:timings?|opening hours|gym hours|working hours|business hours|hours of (?:the gym|operation)|open(?:ing)? time|closing time|opens? at|closes? at|khul\w*|band ho\w*)\b|\bwhen (?:do|does|will) (?:we|the gym|gym|it) (?:open|close)\b|\bkab (?:khul|band)\w*/;
function hoursRequest(t, o) {
  if (/\b(?:plan|membership|member|trainer|staff|shift|class|batch)\b/.test(t)) return null;
  // "message everyone saying we open at 7 tomorrow" tells them; it changes nothing
  if (/^\s*(?:please\s+)?(?:message|remind|text|msg)\b.*\bsaying\b/.test(t)) return null;
  const h = parseHours(t);
  const asks = (/^(?:what|when|which|is|are|does|do|tell me|kab|kya)\b|\?\s*$|\b(?:kab|kitne baje|what time|when)\b/.test(t) && !h.open && !h.close)
    && !/\b(?:change|set|update|make|move|shift|badal\w*|kar\s*do|karo)\b/.test(t);
  if (asks) return { action: 'gym.hours', params: {} };
  if (!h.open && !h.close && !/\b(?:change|set|update|make|move|shift|badal\w*|new)\b/.test(t)) return null;
  return { action: 'settings.hours', params: { open: h.open, close: h.close } };
}

/* The gym's own details: "change the gym phone number to 98…", "rename my
   gym to Iron Temple", "update our address". A question opens the page. */
function gymDetailsRequest(t, o) {
  const g = parseGymField(t, o);
  if (!g) return null;
  if (/\b(?:member|client|lead|enquiry|trainer|staff|manager)(?:'s|s)?\b/.test(t) && !/\bgym(?:'s)?\b/.test(t)) return null;
  const asks = /^(?:what|which|where|is|are|does|do|tell me|show|kya)\b|\?\s*$/.test(t) && !/\b(?:change|set|update|make|rename)\b/.test(t);
  if (asks) return { action: 'nav.open', params: { page: 'gym_settings', params: {} } };
  if (!g.value && !/\b(?:change|set|update|edit|rename|make|new|correct|fix|badal\w*)\b/.test(t)) return null;
  return { action: 'settings.gym_details', params: { field: g.field, value: g.value } };
}

/* Adding a member, said short: "add one more person", "add 10 new members"
   (one at a time: the name is asked), "enrol Rahul in the monthly plan",
   "Rahul ko add kar do" (read as "rahul to add"). */
const ADD_SHORT = /^(?:(?:please|pls|can you|could you|let'?s|lets)\s+)*(?:add|register|enrol|enroll|onboard|admit|sign up)\s+(?:(?:one|1|\d+)\s+(?:more\s+)?|a\s+new\s+|new\s+|another\s+|more\s+)?(?:new\s+)?(?:person|people|members?|clients?|customers?|guy|girl|joinees?|admissions?|walk-?ins?)\s*[.!]?$|\bnaye? (?:member|client|bande?|logon?|log) (?:ko )?(?:add|register|join)\b|^(?:add|register|enrol|enroll)\s+[a-z][\w'-]*(?:\s+[a-z][\w'-]*)?\s+(?:in|on|to|into|for)\s+(?:the\s+|a\s+)?(?:\w+[- ])?(?:month(?:ly)?|quarterly|half[- ]yearly|yearly|annual|\w+)\s+(?:plan|package)\b|^[a-z][\w'-]*(?:\s+[a-z][\w'-]*)? to (?:add|register|enrol)\s*$/;
function addShort(t, o, env) {
  const named = o.match(/^(?:(?:please|pls|can you|could you|let'?s|lets)\s+)*(?:add|register|enrol|enroll)\s+([A-Za-z][\w'-]*(?:\s+(?!(?:in|on|to|into|for)\b)[A-Za-z][\w'-]*)?)\s+(?:in|on|to|into|for)\s/i)
    || o.match(/^([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?) to (?:add|register|enrol)\s*$/i);
  let name = named && !/^(?:one|more|new|a|the|another|person|people|member|members|client|clients|\d+)$/i.test(named[1].split(/\s+/)[0]) ? named[1] : null;
  // read from Hinglish, the words come back lower case: a name has capitals
  if (name && name === name.toLowerCase()) name = name.replace(/\b[a-z]/g, (ch) => ch.toUpperCase());
  return { action: 'members.add', params: memberAddParams(name, t, o, env) };
}

const NOT_A_NEW_NAME = /^(?:a|an|the|new|member|members|client|clients|plan|plans|package|payment|payments|note|notes|lead|leads|enquiry|inquiry|trainer|trainers|staff|manager|reminder|reminders|expense|expenses|discount|offer|it|this|that|him|her|them|me|money|amount|cash|days?|more|another|one|person|people|some|all|everyone|to|in|on|photo|photos|logo|task|tasks|item|items|entry|entries|attendance|check|checkin|batch|class|session|karo|kar|kardo|karna|kare|karein|kijiye|do|dena|de|please|pls|now|abhi|jaldi|again|too|also|bhi|yaar|na|my|your|our|his|their|email|emails|phone|number|opinion|birthday|comment|comments|feedback|review|song|songs|music|event|events|reminder|alarm|contact|contacts|milk|eggs|bread|water|dishes|groceries|list|stuff|things?)$/i;
/* "make a template of a workout, name the template as Legs C and add front
   Scott, hip abduction, leg press and leg extension in it" (the owner's own
   session, 2026-12-13, by voice): a workout template. Message templates and
   questions about templates ("how do I make a template") are not this. */
const TEMPLATE_NAME = /\b(?:name(?:d)?|call(?:ed)?|title(?:d)?)\s+(?:(?:the|this|my)\s+)?(?:(?:workout\s+)?template\s+|it\s+|that\s+)?(?:as\s+)?["“]?([A-Za-z0-9][\w'-]*(?:\s+(?!(?:and|with|having|containing|add|adding|include|including|put|which|that|then|so)\b)[A-Za-z0-9][\w'-]*){0,3})["”]?(?=\s+(?:and|with|having|containing|add|adding|include|including|put|which|that|then|so)\b|\s*[,.:;]|\s*$)/i;
const TEMPLATE_NAME_BEFORE = /\b(?:a|an|the|new|my)\s+(?!(?:new|workout|exercise|gym|training|template)\b)([A-Za-z0-9][\w'-]*(?:\s+(?!(?:workout|training|template)\b)[A-Za-z0-9][\w'-]*){0,2}?)\s+(?:workout\s+|training\s+)?template\b/i;
function templateRequest(t, o) {
  if (/\b(?:message|messages|whats ?app|sms|e-?mail|reminder|briefing|receipt|invoice|notification|diet|meal|nutrition|plan template)\b/.test(t)) return null;
  if (/^(?:what|which|how|where|why|when|is|are|does|do|did|show|open|list|see|view|delete|remove|edit|change|rename)\b/.test(t)) return null;
  if (!/\b(?:make|create|build|add|set up|setup|design|prepare|banao|bana do|bana de|bana)\b/.test(t)) return null;
  const s = o.replace(/\bwork\s+out\b/gi, 'workout');
  const n = s.match(TEMPLATE_NAME) || s.match(TEMPLATE_NAME_BEFORE);
  const name = n && !/^(?:it|this|that|one|a|the|template|workout)$/i.test(n[1].trim()) ? n[1].trim() : undefined;
  const after = n ? s.slice(n.index + n[0].length) : s;
  const sr = after.match(/\b(\d{1,2})\s*sets?\s*(?:of|x|×)\s*(\d{1,2}(?:\s*-\s*\d{1,2})?)(?:\s*reps?)?\b/i) || after.match(/\b(\d{1,2})\s*[x×]\s*(\d{1,2})\b/i);
  const rest = sr ? after.replace(sr[0], ' ') : after;
  const e = rest.match(/\b(?:add|adding|with|having|containing|include|including|put|exercises?(?:\s+(?:are|like|as))?)\s+(?!(?:the\s+)?name\b)(.+?)(?:\s+(?:in|into|to|inside|on)\s+(?:it|this|that|the template|the workout|them))?\s*[.!?]*$/i);
  const exercises = e ? e[1].replace(/^(?:these|the following|exercises?)\s+(?:exercises?\s+)?/i, '').replace(/^[:\s]+/, '').trim() : undefined;
  return { action: 'workouts.create_template', params: { name, exercises: exercises || undefined, ...(sr ? { sets: Number(sr[1]), reps: sr[2].replace(/\s+/g, '') } : {}) } };
}

/* AI reminders, the page (2026-12-23): one switch for all of them, one
   reminder at a time by what it is about, who asked to talk to a person,
   what is left to call and message with. "Turn off the fee reminder" used
   to be read as "send a fee reminder". */
const REMINDER_KINDS = [
  [/\b(?:renewals?|expir\w*|(?:membership|plan) ending|ending)\b/, 'membership_ending'],
  [/\b(?:fees?|payments?|dues?|pending)\b/, 'payment_due'],
  [/\b(?:stopped coming|not coming|missed visits?|absen\w*|inactive|win ?-?back|come ?-?back)\b/, 'missed_visits'],
  [/\b(?:new members?|welcome|onboarding)\b/, 'onboarding'],
];
const COMMS = (tab) => ({ action: 'nav.open', params: { page: 'communication', params: { tab } } });
const reminderKind = (t) => (REMINDER_KINDS.find(([re]) => re.test(t)) || [])[1];
const TURN = /\b(?:turn|switch)(?:ed)?\b.*\b(on|off)\b|\b(start|enable|resume|restart|activate|chalu|on kar\w*|on (?:do|karo))\b|\b(stop|pause|disable|halt|band|deactivate)\b/;
function remindersSwitch(t) {
  if (/^(?:who|what|which|when|why|how|is|are|did|does|do|has|have|show|list)\b/.test(t) || /\b(?:send\w*|remind me|set (?:a|an)|message|to do)\b/.test(t)) return null;
  const m = t.match(TURN);
  if (!m) return null;
  const on = m[1] ? m[1] === 'on' : !!m[2];
  // for one person ("stop the reminders for Rahul"): who may be contacted, never everybody's reminders
  if (/\b(?:to|for)\s+(?!(?:all|any\w*|every\w*|members?|people|those|them|new|now|today|fees?|dues?|payments?|renewals?|the|my|our|a|while|some)\b)[a-z]/.test(t)) return on ? null : COMMS('members');
  const kind = reminderKind(t);
  if (kind) return { action: 'followups.campaign', params: { status: on ? 'active' : 'paused', kind, campaign: {} } };
  return /\b(?:ai|automatic|automated|auto|all)\b/.test(t) ? { action: 'followups.power', params: { on } } : null;
}
const ASKS_LIST = /^(?:who|which|what|whose|any|anyone|any ?body|is|are|does|do|did|show|list|tell|give|how|koi|kis\w*|kaun)\b|\b(?:pending|waiting|list)\b|\?\s*$/;
function callBacks(t, o) {
  if (/\b(?:leads?|enquir\w*|inquir\w*|prospects?)\b/.test(t) || /^(?:please\s+)?call ?back\b/.test(t)) return null;
  const back = o.match(/\b(?:i|we)(?:'ve|\s+have)?\s+(?:already\s+|just\s+)?(?:called|rang|rung|phoned)\s+(?!back\b)([A-Za-z][\w'-]*(?:\s+(?!back\b)[A-Za-z][\w'-]*)?)\s+back\b/i)
    || o.match(/\b(?:i|we)(?:'ve|\s+have)?\s+(?:already\s+|just\s+)?(?:called|rang|rung|phoned)\s+back\s+([A-Za-z][\w'-]*(?:\s+(?!(?:today|now|already|yesterday)\b)[A-Za-z][\w'-]*)?)/i);
  if (back) return { action: 'followups.callback_done', params: { member: { name: back[1] } } };
  if (!/\bcall ?backs?\b/.test(t)) return { action: 'followups.callbacks', params: {} };
  if (/\b(?:done|over|completed?|finished|ho gaya)\b/.test(t) && !/^(?:who|which|is|are|any)\b/.test(t)) {
    const name = o.replace(/\b(?:please|mark|set|as|is|are|was|the|call ?backs?|done|over|completed?|finished|ho gaya|for|from|of|with|to|a)\b/gi, ' ').replace(/['’]s\b/g, ' ').replace(/[^\p{L}\s'-]/gu, ' ').replace(/\s+/g, ' ').trim();
    return { action: 'followups.callback_done', params: { member: name ? { name } : undefined } };
  }
  return ASKS_LIST.test(t) ? { action: 'followups.callbacks', params: {} } : null;
}
/* "mark Rahul as done in needs attention", "Priya's alert is not a problem" */
function alertDone(t, o) {
  if (/^(?:who|what|which|any|show|list|how|why|is|are|do|does|open)\b/.test(t) || /\ball\b/.test(t)) return null;
  const name = o.replace(/\b(?:i have|i've|we have|we've|please|mark|set|dismiss|clear|close|remove|take|ignore|dealt with|handled|as|is|are|it'?s|it|done|sorted|resolved|off|from|in|on|the|needs? attention|attention|list|alerts?|warnings?|not (?:a|an) (?:problem|issue)|no (?:problem|issue)|of|for|to|with|a|an|page)\b/gi, ' ')
    .replace(/['’]s?(?=\s|$)/g, ' ').replace(/[^\p{L}\s'-]/gu, ' ').replace(/\s+/g, ' ').trim();
  const member = !name ? undefined : PRONOUN_ONE.test(name) || /^(?:he|she|they)$/i.test(name) ? { ref: true } : { name };
  return { action: 'alerts.done', params: { member, outcome: /\bnot (?:a|an) (?:problem|issue)\b|\bno (?:problem|issue)\b|\bdismiss\b|\bignore\b/.test(t) ? 'not_a_problem' : 'done' } };
}

const RULES = [
  { test: /\btemplates?\b/, build: (t, o) => templateRequest(t, o) },
  // ── AI reminders and Needs attention, as their pages have them ──
  { test: /\b(?:top ?-?up|recharge|buy|refill)\b.*\b(?:call(?:ing)? (?:minutes?|mins?|balance|credits?)|(?:ai )?reminders?|sms|whatsapp)\b/, build: () => COMMS('plans') },
  { test: /\b(?:change|set|update|move|edit)\b.*\bcalling (?:hours|times?|timings?)\b/, build: () => COMMS('settings') },
  { test: /\b(?:reminders?|auto(?:matic|mated)? (?:calls?|messages?|follow ?-?ups?)|ai (?:calls?|communication))\b/, build: (t) => remindersSwitch(t) },
  { test: /\bcall ?backs?\b|\b(?:called|rang|rung|phoned)\s+(?:back\s+[a-z]|[a-z].*\bback\b)|\b(?:who|anyone|any ?body|any members?|how many|which members?|koi)\b.*\bwants? (?:to (?:talk|speak)|a word)\b(?!.*\btrainers?\b)/, build: (t, o) => callBacks(t, o) },
  { test: /^(?:which|what)\b.*\breminders?\b.*\b(?:are|is)\s+(?:on|off|running|active|paused|stopped)\b/, build: () => ({ action: 'followups.status', params: {} }) },
  { test: /\bcall(?:ing)? (?:minutes?|mins?|balance|credits?)\b|\b(?:ai reminders?|reminders?|whatsapp|sms)\s+(?:balance|credits?)\b|\b(?:balance|credits?)\b.*\bai reminders?\b|\bhow many\s+(?:sms|whatsapps?(?: messages?)?)\b.*\b(?:left|remaining|bach\w*)\b/, build: () => ({ action: 'followups.overview', params: { about: 'balance' } }) },
  { test: /\bcalling (?:hours|timings?)\b|\b(?:when|what time|kab)\b.*\b(?:ai|automatic|reminder) (?:calls?|messages?|reminders?)\b.*\b(?:go|goes|made|sent|out|jaat\w*)\b/, build: () => ({ action: 'followups.overview', params: { about: 'hours' } }) },
  { test: /\b(?:who|how many|which)\b.*\b(?:can be (?:contacted|called|messaged)|(?:agreed|consented) to (?:be )?(?:contact\w*|call\w*|messag\w*|reminders?)|(?:gave|given|have) consent|opted (?:in|out))\b/, build: () => ({ action: 'followups.overview', params: { about: 'reach' } }) },
  { test: /\b(?:did|have|has|were|any|how many)\b.*\b(?:ai|automatic|reminder) (?:calls?|messages?|reminders?)\b.*\b(?:go out|gone out|went out|made|sent|today)\b/, build: () => ({ action: 'followups.overview', params: { about: 'today' } }) },
  { test: /^(?:are|is)\s+(?:my |the |our )?ai reminders?\b.*\b(?:on|off|running|working|active)\b/, build: () => ({ action: 'followups.overview', params: {} }) },
  { test: /\b(?:alerts?|warnings?|needs? attention|attention list)\b/, build: (t, o) => (/\b(?:dismiss|clear|close|remove|mark|done|handled|dealt with|sorted|resolved|not (?:a|an) (?:problem|issue)|no (?:problem|issue)|ignore|take)\b/.test(t) ? alertDone(t, o) : null) },
  { test: ADD_SHORT, build: (t, o, env) => addShort(t, o, env) },
  // "add Rahul", "register Priya Sharma": a new member with only a name (the rest is asked)
  { test: /^(?:(?:please|pls)\s+)?(?:add|register|enrol|enroll|onboard)\s+[a-z][\w'-]*(?:\s+[a-z][\w'-]*)?\s*[.!]?$/,
    build: (t, o, env) => {
      const m = o.match(/^(?:(?:please|pls)\s+)?(?:add|register|enrol|enroll|onboard)\s+([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)\s*[.!]?$/i);
      // a name, not a thing: "add opinion", "add email", "add my birthday", "add cleaning"
      if (!m || m[1].split(/\s+/).some((w) => NOT_A_NEW_NAME.test(w) || /(?:ing|tion|sion|ment|ness|ity)$/i.test(w))) return null;
      const name = m[1] === m[1].toLowerCase() ? m[1].replace(/\b[a-z]/g, (ch) => ch.toUpperCase()) : m[1];
      return { action: 'members.add', params: memberAddParams(name, t, o, env) };
    } },
  { test: CROWD, build: (t) => crowdRequest(t) },
  { test: HOURS_WORD, build: (t, o) => hoursRequest(t, o) },
  { test: /\b(?:gym|tag ?line|slogan|motto|web ?site|instagram|insta|capacity|address|location|city)\b/, build: (t, o) => gymDetailsRequest(t, o) },
  { test: /\b(?:theme|colou?r(?:s| scheme)?|branding|brand|look|rang)\b|\b(?:make|paint|turn)\s+(?:my |our |the )?(?:gym|app)\b/, build: (t, o) => themeRequest(t, o) },
  // ── help / navigation ──
  { test: /\b(what (?:all |else )?can you do|what do you do|^help me[.!?]*$|^help[.!?]*$|how do i use you|what can i ask|capabilities|commands)\b|^help me\b(?=.*\b(?:with jarvis|use (?:you|jarvis)|what to (?:ask|say))\b)/, build: () => ({ action: 'help.capabilities', params: {} }) },
  {
    test: /^(?:please\s+)?(?:open|go to|goto|take me to|navigate to|switch to|bring up|jump to|show me the|show the)\s+/,
    build: (t) => {
      if (/^(?:please\s+)?(?:show me the|show the)\s+/.test(t) && !/\b(page|screen|tab|section)\b/.test(t)) return null;
      const page = navTarget(t.replace(/^(?:please\s+)?(?:open|go to|goto|take me to|navigate to|switch to|bring up|jump to|show me the|show the)\s+/, ''));
      if (!page) return null;
      // "open up ritika jain's profile" is about her, not the page
      if (page === 'member' && t.replace(/^(?:please\s+)?(?:open|go to|goto|take me to|navigate to|switch to|bring up|jump to)\s+/, '').replace(/\b(?:up|the|my|our|a|this|that|member|client|trainer|profile|page|screen|tab|please)\b|[^a-z]/g, '')) return null;
      const params = {};
      const st = statusOf(t, null);
      if (page === 'members' && st && st !== 'ALL') params.status = st;
      if (page === 'members' && /\b(owe|owes|dues|due)\b/.test(t)) params.owes = '1';
      return { action: 'nav.open', params: { page, params } };
    },
  },

  // "add Priya Nair, 9988776655, priya@x.com, monthly plan, paid 1500 UPI":
  // a name straight after "add" and a phone number or an email is a new
  // member, whatever follows (not a new plan, not a payment)
  {
    test: /^(?:(?:please|pls|let'?s|lets|can you|could you|i want to|i need to)\s+)*(?:add|register|enrol|enroll|onboard|admit)\s+(?:a\s+)?(?:new\s+)?(?:member\s+|client\s+)?(?:named\s+|called\s+)?[a-z]/,
    build: (t, o, env) => {
      const phone = parsePhone(o);
      const email = parseEmail(o);
      if (!phone && !email) return null;
      const m = o.match(/^(?:(?:please|pls|let'?s|lets|can you|could you|i want to|i need to)\s+)*(?:add|register|enrol|enroll|onboard|admit)\s+(?:a\s+)?(?:new\s+)?(?:member\s+|client\s+)?(?:named\s+|called\s+)?([A-Za-z][\w'-]*(?:\s+(?!(?:number|phone|mobile|email|with|on|for|and|no)\b)[A-Za-z][\w'-]*)?)\s*(?:,|\(|-|:|\bnumber\b|\bphone\b|\bmobile\b|\bno\b|\bemail\b|\bwith\b|\bon\b|\+?\d)/i);
      if (!m || /^(?:a|the|new|member|client|plan|package|payment|note|lead|enquiry|inquiry|trainer|staff|manager|coach|him|her|them|days?|\d.*)$/i.test(m[1].split(/\s+/)[0])) return null;
      return { action: 'members.add', params: memberAddParams(m[1].trim(), t, o, env) };
    },
  },
  // "pause the weekly updates", "resume the reminder calls to neha", "stop
  // the onboarding messages": automatic follow-ups, not a membership
  {
    test: /\b(pause|stop|halt|resume|restart|turn off|turn on|switch off|switch on|start again|band karo|band kar do)\b.*\b(?:updates|messages|msgs|calls|reminders|whatsapps?|sms|texts|notifications|follow-?ups)\b/,
    build: (t, o) => {
      if (/\b(membership|subscription|plan|package)\b/.test(t) || /^(?:please\s+)?(?:stop|halt)\s+(?:sending|reminding|messaging)\b.*\b(?:to|for)\s+[a-z]/.test(t)) return null;
      const status = /\b(pause|stop|halt|turn off|switch off|band)\b/.test(t) && !/\b(resume|restart|start again|turn on|switch on)\b/.test(t) ? 'paused' : 'active';
      return { action: 'followups.campaign', params: { status, campaign: {}, ...(reminderKind(t) ? { kind: reminderKind(t) } : {}) } };
    },
  },

  // ── situations: the owner says what happened, Jarvis knows the task ──
  // "priya is off to goa for three weeks", "rohit hurt his knee, can't come
  // for a month": away for a while is a freeze (until unfrozen)
  {
    test: AWAY_WHY,
    build: (t, o) => {
      if (/^(?:who|which|how|what|is|are|does|did|has|have|can|could|should|will|when|why)\b/.test(t) || !AWAY_FOR.test(t)) return null;
      if (/\b(?:for good|permanently|forever|moving|moved|relocat\w*|shifting|shifted|leaving|left|quit\w*|not coming back|never coming)\b/.test(t)) return null;
      // the owner named another task ("…, extend her by 3 weeks"): that rule decides
      if (/\b(?:extend|renew|cancel|refund|remind|message|send|record|add|delete|remove|deactivate|show|list|tell|note|check)\b/.test(t)) return null;
      const name = nameBefore(o, AWAY_WHY);
      if (!name) return null;
      const why = String(o).replace(/[’‘]/g, "'").slice(String(o).replace(/[’‘]/g, "'").search(AWAY_WHY)).trim().replace(/[.!?,;:]+$/, '');
      return situ({ action: 'memberships.freeze', params: { member: { name }, reason: reasonOf(o) || why.slice(0, 120) || undefined } });
    },
  },
  // "kabir is continuing for one more month, took cash", "he wants another
  // month": another paid period, a renewal
  {
    test: new RegExp(`\\b(?:continu\\w*|stay\\w*|carry(?:ing)? on|wants?|would like|needs?|taking|take|took)\\s+(?:on\\s+)?(?:for\\s+|with us\\s+for\\s+)?(?:another|one more|${NUM} more|a|an|${NUM})\\s+(?:more\\s+)?(?:months?|quarters?|years?)\\b`),
    build: (t, o) => {
      if (/^(?:who|which|how|what|does|do|is|are|did|will|can)\b/.test(t) || /\b(?:free|extend|extension|compensat\w*|freeze|pause|break|off|leave|away)\b/.test(t)) return null;
      // NUM captures: [1] "3 more", [2] a bare "3", [3] the unit
      const n = t.match(new RegExp(`\\b(?:${NUM}\\s+more|another|one more|a|an|${NUM})\\s+(?:more\\s+)?(months?|quarters?|years?)\\b`));
      const count = n ? (toInt(n[1] || n[2]) || 1) : 1;
      const unit = n ? n[3] : 'month';
      const lead = nameBefore(o, /\s(?:is|will|wants?|would|needs?|has|continu\w*|stay\w*|carry|taking|took|take)\b/i);
      const member = lead ? { name: lead } : (/^\s*(?:(?:and|so|but|also)\s+)?(?:he|she|they)\b/i.test(o) ? { ref: true } : null);
      if (!member) return null;
      return situ({ action: 'memberships.renew', params: { member, plan: { ...(parsePlan(t, o) || {}), months: count * (unit.startsWith('quarter') ? 3 : unit.startsWith('year') ? 12 : 1) }, method: parseMethod(t), amount: parseAmount(t, { bare: true }) } });
    },
  },
  // "sneha is back after her trip": the freeze is over
  {
    test: /\b(?:is|has come|came|got|just got)\s+back\s+(?:from|after)\s+(?:(?:her|his|their|the|a)\s+)?(?:trip|vacation|holiday|break|leave|travel\w*|village|hometown|home|native|injury|surgery|exams?|wedding|tour)\b/,
    build: (t, o) => {
      if (/^(?:who|which|how|what|is|are|did|has)\b/.test(t)) return null;
      const name = nameBefore(o, /\s(?:is|has come|came|got|just got)\s+back\b/i);
      return name ? situ({ action: 'memberships.unfreeze', params: { member: { name } } }) : null;
    },
  },
  // "rohit joined today, 98765 43210, monthly, paid 1200 cash": a new member with details
  {
    test: /\b(?:joined|signed up|took (?:an )?admission|registered|enrolled|has joined|just joined)\b/,
    build: (t, o, env) => {
      if (/^(?:who|which|how|what|when|did|has|have|is|are|show|list)\b/.test(t) || (!parsePhone(o) && !parseEmail(o))) return null;
      const name = nameBefore(o.replace(/^\s*(?:(?:a\s+)?new\s+)?(?:member|client|customer)\s+(?=[A-Za-z])/i, ''), /\s(?:joined|signed up|took (?:an )?admission|registered|enrolled|has joined|just joined)\b/i);
      return name ? { action: 'members.add', params: memberAddParams(name, t, o, env) } : null;
    },
  },
  // "new person arrived, name Arjun, 98765 43216, wants monthly": a walk-in
  // with details is a new member (the add always waits for Confirm)
  {
    test: /\b(?:new|a)\s+(?:person|guy|girl|lady|boy|man|woman|member|client|customer|joinee|walk-?in)\s+(?:arrived|came|walked in|came in|is here|joined|wants to join|showed up|dropped in)\b/,
    build: (t, o, env) => {
      if (/^(?:who|which|how|what|when|did|has|have|is|are|show|list)\b/.test(t) || (!parsePhone(o) && !parseEmail(o))) return null;
      const n = o.match(LEAD_NAMED);
      const name = n ? n[1].replace(/\s+(?:number|phone|mobile|email|mail|wants|plan|and)\b.*$/i, '').trim() : null;
      return name ? { action: 'members.add', params: memberAddParams(name, t, o, env) } : null;
    },
  },
  // "arjun is moving to another state, no more gym visits", "sameer is
  // joining a new gym in delhi, won't be coming back": leaving for good
  {
    test: /\b(?:moving|moved|shifting|shifted|relocat\w*)\s+(?:to\s+)?(?:another|a different|other|new)\s+(?:state|city|country|town)\b|\b(?:moving|shifting|relocating)\s+(?:out|abroad)\b|\b(?:joining|joined)\s+(?:a\s+|another\s+)?(?:new|another|different|other)\s+gym\b|\b(?:won'?t|will not|isn'?t|is not|not)\s+(?:be\s+)?coming back\b|\bleaving (?:the gym )?for good\b|\bquit (?:the gym|for good)\b/,
    build: (t, o) => {
      if (/^(?:who|which|how|what|when|did|has|have|is|are|show|list|should|can|will)\b/.test(t) || /\b(?:freeze|pause|extend|renew|refund|remind|message|whatsapp)\b/.test(t)) return null;
      const name = nameBefore(o, /\s(?:just texted|texted|called|said|says|told|messaged|is|'s|has|will|won'?t|cancelled|canceled)\b/i);
      return name ? situ({ action: 'members.deactivate', params: { member: { name } } }) : null;
    },
  },
  // "deepak cancelled his membership, says he's going to nepal"
  {
    test: /^[a-z][a-z'-]*(?:\s+[a-z][a-z'-]*)?\s+(?:has\s+|just\s+)?(?:cancelled|canceled)\s+(?:his|her|their)\s+(?:membership|plan|subscription)\b/,
    build: (t, o) => {
      const name = nameBefore(o, /\s(?:has\s+|just\s+)?(?:cancelled|canceled)\b/i);
      return name ? { action: 'memberships.cancel', params: { member: { name }, reason: reasonOf(o) } } : null;
    },
  },
  // "farhan can't come next week, can we give him 7 days free?"
  {
    test: /\b(?:give|add)\s+(?:him|her|them)\s+(?:\d+|a|an|one|two|three|seven|ten|fifteen)\s+(?:extra\s+|more\s+|free\s+|bonus\s+)?(?:days?|weeks?)\b/,
    build: (t, o) => {
      const g = t.slice(t.search(/\b(?:give|add)\s+(?:him|her|them)\b/));
      const d = g.match(new RegExp(`\\b${NUM}\\s+(?:extra\\s+|more\\s+|free\\s+|bonus\\s+)?(days?|weeks?)\\b`)) || g.match(/\b(a|an|one)\s+(?:extra\s+|more\s+|free\s+)?(days?|weeks?)\b/);
      const days = d ? (toInt(d[1]) || 1) * (d[2].startsWith('week') ? 7 : 1) : null;
      const name = nameBefore(o, /\s(?:said|says|didn'?t|did not|can'?t|cannot|won'?t|is|was|has|had|asked|wants)\b/i);
      return { action: 'memberships.extend', params: { member: name ? { name } : { ref: true }, days, reason: reasonOf(o) } };
    },
  },
  // "aman's plan ended", "priya's membership is over": background for "he wants another month"
  {
    test: /^[a-z][a-z'-]*(?:\s+[a-z][a-z'-]*)?'s\s+(?:plan|membership|package|subscription)\s+(?:has\s+|just\s+)?(?:ended|is over|got over|expired|finished|ran out|is finished|has expired|ends today|is ending)\b/,
    build: (t, o) => {
      const m = o.replace(/[’‘]/g, "'").match(/^\s*([A-Za-z][\w-]*(?:\s+[A-Za-z][\w-]*)?)'s\s/);
      if (!m || m[1].split(/\s+/).some((w) => SIT_NOT.test(w))) return null;
      return situ({ action: 'members.profile', params: { member: { name: m[1] }, focus: 'end' } });
    },
  },
  // "anjali came today but forgot to scan", "rahul is here, the scanner isn't working"
  {
    test: /\b(?:forgot|didn'?t|did not|couldn'?t|could not|without|unable to|not able to)\s+(?:to\s+)?(?:scan\w*|check(?:ing)?[ -]?in|sign(?:ing)?[ -]?in|punch\w*|mark\w*|swip\w*)|\b(?:scanner|qr|machine|biometric|kiosk|tablet)\b.*\b(?:not working|isn'?t working|is down|broken|stopped working|kharab|band)\b/,
    build: (t, o) => {
      if (/\b(?:yesterday|last|kal|days? ago)\b/.test(t) || /^(?:who|which|how|what|is|are|did|does|has|have|can|should)\b/.test(t)) return null;
      const name = nameBefore(o, CHECKIN_SAID);
      return name ? situ({ action: 'attendance.check_in', params: { member: { name } } }) : null;
    },
  },
  // "kiran says she already paid": check before anything is recorded
  {
    test: /\b(?:says|said|claims|claimed|is saying|told me|is telling me)\b.*\b(?:paid|cleared|gave|given|transferred|sent|done)\b/,
    build: (t, o) => {
      if (/^(?:who|which|how|what)\b/.test(t) || /\b(?:record|add|log|enter|mark)\b/.test(t)) return null;
      const name = nameBefore(o, /\s(?:says|said|claims|claimed|is saying|told me|is telling me)\b/i);
      return name ? situ({ action: 'members.profile', params: { member: { name }, focus: 'paid' } }) : null;
    },
  },
  // "deepak wants to switch to the quarterly plan": the new plan from now
  {
    test: /\b(?:wants?|would like|asked|is asking|has asked|needs?)\s+to\s+(?:switch|change|move|upgrade|downgrade|shift|go)\s+(?:over\s+)?(?:to|on to|onto)\s+/,
    build: (t, o) => {
      if (/^(?:who|which|how|what|does|do|can|is|are)\b/.test(t) || /\b(?:batch|slot|timing|trainer|coach|branch)\b/.test(t)) return null;
      const plan = parsePlan(t, o);
      const name = nameBefore(o, /\s(?:wants?|would like|asked|is asking|has asked|needs?)\s+to\b/i);
      if (!plan || !name) return null;
      return situ({ action: 'memberships.renew', params: { member: { name }, plan, method: parseMethod(t), amount: parseAmount(t) } });
    },
  },

  // ── list refinements: "only the ones who owe", "exclude those who paid" ──
  {
    test: /^(?:(?:now|and|ok|okay|then|so|but)\s+)?(?:only|just|exclude|excluding|except|remove|drop|leave out|filter|keep|without|skip|take out|narrow (?:it|that|them|the list)(?: down)?(?: to)?)\b|\b(?:of|among|from) (?:them|those|these|that list|the list|this list)\b/,
    build: (t, o, env) => {
      if (!LIST_REF.test(t)) return null;
      const f = refinement(t, o, env.today);
      return f ? { action: 'lists.filter', params: f } : null;
    },
  },
  {
    test: /\b(show|see|give|read)\b.*\b(that|the|this|my) list\b.*\bagain\b|\b(show|see)\b.*\b(them|that|those|the list) again\b|\bshow (?:me )?the [\w-]+(?: [\w-]+)? list\b/,
    build: (t) => {
      const m = t.match(/\bthe ([\w-]+(?: [\w-]+)?) list\b/);
      if (m && /\b(defaulters?|dues|pending|unpaid|owing|expir\w*|inactive|trainers?|staff|leads?|enquir\w*|plans?|price)\b/.test(m[1])) return null;
      const hint = m && !/^(that|this|same|whole|full|last|members?)$/.test(m[1]) ? m[1].replace(/-/g, ' ') : undefined;
      return { action: 'lists.show', params: { list: hint } };
    },
  },

  // ── a question about one member: "what's Rahul's number", "did Aman pay" ──
  { test: /\b(?:phone|mobile|number|contact|whatsapp|e-?mail|mail id|address|birthday|b'?day|dob|born|age|old|plan|package|membership|subscription|trainer|coach|trains|coaches|training|coaching|pt|dues?|balance|outstanding|pending|owe|owes|owing|paid|pay|payments?|fees?|visit\w*|attendance|came|come|coming|regular\w*|join\w*|registered|expir\w*|end|ends|ending|ended|renewal|renew|renewed|validity|valid|lapse|notes?|emergency|live|lives|here|seen|last)\b/, build: (t, o, env) => memberQuestion(t, o, env) },

  // ── writes ──
  {
    test: /\b(approve|accept|reject|decline|deny|refuse)\b.*\bcorrections?\b/,
    build: (t, o) => {
      const decision = /\b(reject|decline|deny|refuse)\b/.test(t) ? 'reject' : 'approve';
      const m = o.match(/\b([A-Z][\w-]*(?:\s+[A-Z][\w-]*)?)['’]s\s+(?:attendance\s+)?correction/) || o.match(/\bcorrections?\s+(?:request\s+)?(?:from|for|of|by)\s+([A-Za-z][\w-]*(?:\s+[A-Z][\w-]*)?)/i);
      return { action: 'staff.correction_decide', params: { decision, trainer: m ? { name: m[1] } : undefined } };
    },
  },
  {
    test: /\b(mark|set|move|update|put)\b.*\b(enquiry|inquiry|lead)\b|\b(enquiry|inquiry|lead)\b.*\b(as |to )?(contacted|lost|on (?:a )?trial)\b|\bfollow[- ]?up with\b/,
    build: (t, o, env) => {
      if (/\b(which|show|list|how many|who|convert\w*|funnel)\b/.test(t)) return null;
      const stage = /\blost\b/.test(t) ? 'LOST' : /\btrial\b/.test(t) ? 'TRIAL' : /\b(contacted|called|spoke|reached)\b/.test(t) ? 'CONTACTED' : /\b(as|to|back to) new\b/.test(t) ? 'NEW' : undefined;
      const at = t.search(/\bfollow[- ]?up\b/);
      const followUp = at >= 0 ? parseDay(t.slice(at), env.today) : null;
      let name = (o.match(/\b([A-Z][\w-]*(?:\s+[A-Z][\w-]*)?)['’]s\s+(?:enquiry|inquiry|lead)\b/) || [])[1] || null;
      if (!name) {
        const m = o.match(/\b(?:enquiry|inquiry|lead)\s+(?:from|of|for|by)\s+/i) || o.match(/\bfollow[- ]?up with\s+/i) || o.match(/\b(?:mark|set|move|update|put)\s+(?:the\s+)?(?:enquiry\s+|inquiry\s+|lead\s+)?/i);
        if (m) name = cutName(o.slice(m.index + m[0].length));
      }
      if (name && /^(enquiry|inquiry|lead|the|as)$/i.test(name)) name = null;
      const reason = stage === 'LOST' ? reasonOf(o) || (o.match(/\blost\b[,:\s-]+(.{3,})$/i) || [])[1] || null : null;
      return { action: 'leads.update', params: { lead: name || undefined, stage, followUp: followUp || undefined, reason: reason || undefined } };
    },
  },
  {
    // "how much did we make from the annual plan" is money in, not a new plan
    test: /^(?!.*\b(?:how much|kitna|kitne)\b.*\b(?:make|made|earn\w*)\b)(?!.*\b(?:did|have|do) (?:we|i) make\b).*\b(create|add|make|introduce|launch|set up|start)\b.*\b(plan|package)\b/,
    build: (t, o) => {
      if (/\b(member|client|customer|joinee|renew|enquiry|lead|price of|change|meal|diet|workout|training plan|nutrition)\b/.test(t)) return null;
      // a phone number or an email: a new member; "add 7 days to rahul's
      // plan": more days on a membership
      if (parsePhone(o) || parseEmail(o) || new RegExp(`\\badd\\s+(?:${NUM}|a|an|one)\\s+(?:extra\\s+|more\\s+|free\\s+)?(?:days?|weeks?)\\s+(?:to|on|in)\\b`).test(t) || /\b[a-z]+'s (?:plan|package)\b/.test(t)) return null;
      const weeks = (t.match(new RegExp(`\\b${NUM}[\\s-]+weeks?\\b`)) || [])[1];
      const days = (t.match(new RegExp(`\\b${NUM}[\\s-]+days?\\b`)) || [])[1] ?? (weeks ? String(toInt(weeks) * 7) : undefined);
      const plan = parsePlan(t, o) || {};
      // "make the quarterly plan 3200": a plan that exists, a new price
      if (/^(?:please\s+)?(?:make|set)\s+the\b/.test(t) && !/\b(new|called|named|another)\b/.test(t) && plan.months) {
        const amount = parseAmount(t, { bare: true }) ?? (Number((t.match(/\b(\d{3,6})\b/) || [])[1]) || null);
        if (amount) return { action: 'plans.set_price', params: { plan, amount } };
      }
      // "summer 3 months 4000": a sum right after the length is the price
      const after = Number((t.match(/\b(?:months?|weeks?|days?|years?)\s+(?:plan\s+|package\s+)?(?:for\s+)?(\d{3,6})\b/) || [])[1]) || undefined;
      return { action: 'plans.create', params: { name: planNameOf(o) || undefined, amount: parseAmount(t, { bare: true }) ?? after, months: days ? undefined : plan.months, days: days ? toInt(days) : undefined } };
    },
  },
  {
    test: /\b(archive|retire|discontinue|stop selling|stop offering|unlist|take down)\b.*\b(plan|package)\b|\b(?:remove|take)\b.*\b(?:plan|package)\b.*\b(?:from sale|off sale|off the (?:list|menu|app|website))\b/,
    build: (t, o) => {
      const plan = parsePlan(t, o) || {};
      const m = o.match(/\b(?:archive|retire|discontinue|stop selling|stop offering|unlist|take down|remove|take)\s+(?:the\s+|our\s+)?([A-Za-z][\w +-]{0,30}?)\s+(?:plan|package)\b/i);
      if (m && !plan.name) plan.name = m[1].trim();
      return { action: 'plans.archive', params: { plan: plan.name || plan.months ? plan : undefined } };
    },
  },
  {
    test: /\b(change|update|set|correct|fix|edit)\b.*\b(phone|mobile|number|contact|email|e-mail|mail id|name)\b/,
    build: (t, o) => {
      if (/\b(my|our|gym|plan|price|campaign|trainer)\b/.test(t) && !/['’]s\s+(?:phone|mobile|number|contact|email|e-mail|name)\b/i.test(o)) return null;
      const field = /\b(email|e-mail|mail id)\b/.test(t) ? 'email' : /\b(phone|mobile|number|contact)\b/.test(t) ? 'phone' : 'name';
      let member = null;
      let m = o.match(/\b([A-Z][\w-]*(?:\s+[A-Z][\w-]*)?)['’]s\s+(?:phone|mobile|number|contact|email|e-mail|mail id|name)/)
        // typed in lower case: "change ritika's phone number to …", "update rahul number to …"
        || o.match(/\b(?:change|update|set|correct|fix|edit)\s+(?:the\s+)?(?!(?:the|my|our|his|her|their|a|an|member|client|phone|mobile|number|email|name)\b)([A-Za-z][\w-]*(?:\s+(?!(?:phone|mobile|number|contact|email|e-mail|mail|name)\b)[A-Za-z][\w-]*)?)(?:['’]s)?\s+(?:phone|mobile|number|contact|email|e-mail|mail id|name)\b/i);
      if (m) member = PRONOUN_ONE.test(m[1]) ? { ref: true } : { name: m[1] };
      if (!member) { m = o.match(/\b(?:phone|mobile|number|contact|email|e-mail|mail id|name)(?:\s+number)?\s+(?:of|for)\s+/i); if (m) member = memberAfter(o, m.index + m[0].length); }
      if (!member && /\b(his|her|their)\s+(?:phone|mobile|number|email|name)\b/.test(t)) member = { ref: true };
      const to = o.match(/\b(?:to|as|is now|should be)\s+(.+)$/i);
      const raw = to ? to[1].trim() : null;
      const value = field === 'email' ? parseEmail(o) : field === 'phone' ? parsePhone(raw || o) : raw ? raw.replace(/[.!]+$/, '').slice(0, 80) : null;
      return { action: 'members.update', params: { member: member || undefined, field, value: value || undefined } };
    },
  },
  // "is Rahul on the app", "did Priya accept her invite", "has Aman signed the waiver"
  {
    test: /^(?:is|has|did|does|was)\s+(?!(?:every|any|some|no)(?:one|body)\b|(?:my|our|the|all|it|there|this|that|members?|people|clients?|trainers?|staff)\b)[a-z][a-z'-]*(?:\s+[a-z][a-z'-]+)?\s+(?:(?:yet |already |still )?(?:on|using|use|have|has|got|joined?|installed?|downloaded?|registered on)\s+(?:the |our |her |his |their )?(?:member |gym |barbell )?(?:app|barbell)|accept(?:ed)?\s+(?:the |our |her |his |their |my )?(?:app )?(?:invite|invitation)|sign(?:ed)?\s+(?:the |our |her |his |their |a )?(?:waiver|health (?:form|declaration)|disclaimer|form))\b[\w\s]*\??$/,
    build: (t, o) => {
      const name = o.replace(/^\s*(?:is|has|did|does|was)\s+/i, '').replace(/\s+(?:yet |already |still )?(?:on|using|use|have|has|got|join(?:ed)?|install(?:ed)?|download(?:ed)?|registered|accept(?:ed)?|sign(?:ed)?)\b.*$/i, '').trim();
      const member = PRONOUN_ONE.test(name) || /^(?:he|she|they)$/i.test(name) ? { ref: true } : { name };
      return { action: /\bsign(?:ed)?\b/.test(t) ? 'members.no_waiver' : 'members.app_status', params: { member } };
    },
  },
  // "open up ritika jain's profile": her page, not the Members page
  {
    test: /^(?:please\s+)?(?:open|pull|bring|show)(?:\s+(?:up|me))?\s+(?!(?:the|my|our|a|an|gym|member|client|trainer|this|that|his|her|their|owner)s?\b)[a-z][a-z'’-]+(?:\s+[a-z][a-z'’-]+)?\s+(?:member\s+)?profile\s*\??$/,
    build: (t, o) => {
      const name = o.replace(/^\s*(?:please\s+)?(?:open|pull|bring|show)(?:\s+(?:up|me))?\s+/i, '').replace(/\s+(?:member\s+)?profile\s*\??$/i, '').replace(/['’]?s$/i, (m, at, all) => (/['’]/.test(m) || all.trim().split(/\s+/).length > 1 ? '' : m)).trim();
      return name ? { action: 'members.profile', params: { member: { name } } } : null;
    },
  },
  // "upload my member list", "import members": the import page, not the list
  {
    test: /^(?:(?:please|can you|could you|i (?:want|need|would like) to|i'?d like to|let'?s|help me)\s+)*(?:import|upload|migrate|bring in)\s+(?:all |my |our |the |some |old |existing |a )*(?:members?|clients?|customers?|data|excel|csv|spreadsheet|sheet|list)\b(?!.*\b(?:plans?|payments?|photo|logo|receipts?|trainers?)\b)/,
    build: () => ({ action: 'nav.open', params: { page: 'import_members', params: {} } }),
  },
  // "tell everyone to download the app", "send everyone the app link": the invite does that
  {
    test: /\b(?:tell|ask|get|remind|message|send|give|help)\b.*\b(?:every ?one|every ?body|all|them|members|people|clients|the rest)\b.*\b(?:(?:to )?(?:download|install|join|get|start using|sign up (?:on|for|to)) (?:the |our )?(?:member |gym |barbell )?(?:app|barbell)\b|(?:the |our |an? )?(?:app|barbell) (?:link|invite|invitation)s?\b)/,
    build: (t) => ({ action: 'members.invite_many', params: { members: /\b(?:them|those|these)\b/.test(t) ? { ref: true } : undefined } }),
  },
  // "invite everyone who isn't on the app": many at once, by email or WhatsApp
  {
    test: /\binvite\b.*\b(?:every ?one|every ?body|all|them|those|these|the rest|members|people|clients)\b.*\b(?:app|barbell)\b|\b(?:send|resend|email|bhej\w*)\b.*\b(?:invites?|invitations?|app links?)\b.*\b(?:every ?one|every ?body|all|them|those|these|the rest|members (?:who|that|not)|people (?:who|that|not)|sab(?:ko|hi)?)\b|\bsab(?:ko|hi)?\b.*\b(?:app|barbell)\b.*\binvite\b/,
    build: (t) => ({ action: 'members.invite_many', params: { members: /\b(?:them|those|these)\b/.test(t.replace(/\b(?:them|those|these) (?:who|that)\b/g, '')) ? { ref: true } : undefined } }),
  },
  // "mark the treadmill complaint as resolved"
  {
    test: /\b(?:mark|set|move|close|resolve|change|update)\b.*\b(?:concerns?|complaints?)\b|\b(?:concerns?|complaints?)\b.*\b(?:is|are|has been|have been|as|to)\s+(?:now\s+)?(?:resolved|fixed|sorted|closed|done|in progress|being)\b/,
    build: (t, o) => {
      const status = /\b(?:in progress|working on|being (?:looked|fixed|sorted|handled))\b/.test(t) ? 'in_progress' : /\b(?:re-?open|open again)\b/.test(t) ? 'open' : /\b(?:resolv\w*|fixed|sorted|clos\w*|done)\b/.test(t) ? 'resolved' : null;
      const about = o.replace(/^.*?\b(?:mark|set|move|close|resolve|change|update)\b\s*/i, '').replace(/\b(?:as|is|are|to|has been|have been)\s+(?:now\s+)?(?:resolved|fixed|sorted|closed|done|in progress|being .*|open)\b.*$/i, '').replace(/\b(?:the|a|an|that|this|about|from|private|open|concerns?|complaints?|issue)\b/gi, ' ').replace(/[^\p{L}\d\s'-]/gu, ' ').replace(/\s+/g, ' ').trim();
      return { action: 'concerns.update', params: { status: status || undefined, about: about || undefined } };
    },
  },
  {
    test: /\b(resend|send|share|email)\b.*\b(invite|invitation|app link|app invite|login link|set-?up link|app access)\b|\binvite\b.*\b(to the app|to set up)\b/,
    build: (t, o) => {
      const m = o.match(/\b(?:resend|send|share|email|invite)\s+(?:the\s+)?(?:app\s+)?(?:invite\s+|invitation\s+|link\s+)?(?:to\s+)?/i);
      let member = m ? memberAfter(o, m.index + m[0].length) : null;
      if (member?.name && /^(app|invite|invitation|link|the|login)$/i.test(member.name)) member = null;
      if (!member) { const n = o.match(/\b(?:to|for)\s+(?=[A-Z])/); if (n) member = memberAfter(o, n.index + n[0].length); }
      return { action: 'members.invite', params: { member: member || undefined } };
    },
  },
  {
    test: /\b(add|register|enrol|enroll|sign up|signup|create|onboard|admit)\b.*\b(new\s+)?(member|client|customer|joinee)\b|\b(add|register|enrol|enroll|onboard|admit)\b\s+(?:a\s+)?new\s+(?:person|guy|girl|lady|man|woman|student)\b|\bnew (member|joinee|admission)\b(?!s)/,
    build: (t, o, env) => {
      if (/\b(how many|count|number of|list|show|who)\b/.test(t)) return null;
      const m = o.match(/\b(?:member|client|customer|joinee|admission|named|called|name is)\b[:\s]+/i);
      let name = m ? cutName(o.slice(m.index + m[0].length).replace(NAME_IS, '')) : null;
      if (name && /^(named|called)$/i.test(name)) name = null;
      return { action: 'members.add', params: memberAddParams(name, t, o, env) };
    },
  },
  {
    test: /\b(enquiry|inquiry|lead|walk-?in|prospect)\b|\b(?:got a call|phone call|called|came in|walked in|visited)\b.*\b(?:interested in|wants? to (?:join|try)|asking about)\b/,
    build: (t, o) => {
      // "got a call from Rohan 98765... wants to join group classes": a new enquiry
      if (!/\b(enquiry|inquiry|lead|walk-?in|prospect)\b/.test(t)) {
        const phone = parsePhone(o);
        if (!phone || /\b(member|which|show|list|how many)\b/.test(t)) return null;
        const who = o.match(/\b(?:call from|called|from)\s+([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)\s*,?\s*\+?\d/i) || o.match(/\b([A-Za-z][\w'-]*)\s*,?\s*\+?\d[\d\s-]{8,}/);
        const interest = (t.match(/\b(?:interested in|wants? to (?:join|try))\s+([a-z ]{2,40}?)(?:[,.]|$)/) || [])[1] || null;
        const named = o.match(LEAD_NAMED);
        const name = (named && cutName(named[1])) || (who && !/^(?:call|phone|from|rs|number|no)$/i.test(who[1]) ? cutName(who[1]) : null);
        return { action: 'leads.add', params: { name, phone, interest } };
      }
      // "lead nikhil 98765…", "one enquiry came, name is Suresh, number 99880…": a number makes it a new lead
      const said = /\b(add|new|save|log|record|create|got a|had a)\b/.test(t) || (parsePhone(o) && !/^(?:who|which|what|how|show|list|did|does|do|is|are|has|have|was|were|find|search)\b/.test(t));
      if (!said || /\b(which|show|list|due|follow|how many)\b/.test(t)) return null;
      const m = o.match(/\b(?:enquiry|inquiry|lead|walk-?in|prospect)\b(?:\s+(?:from|for|named|called|by))?[:\s]+/i);
      const interest = (t.match(/\binterested in\s+([a-z ]{2,40}?)(?:[,.]|$)/) || [])[1] || null;
      const named = o.match(LEAD_NAMED);
      // "lead nikhil 9765432109 weight loss": what they want comes after the number
      const after = interest || (o.match(/\+?\d[\d\s-]{8,}\d\s*,?\s*(?:for\s+|wants?\s+|interested in\s+)?([A-Za-z][A-Za-z ]{2,30}?)\s*[.!]*$/) || [])[1] || null;
      return { action: 'leads.add', params: { name: (named && cutName(named[1])) || (m ? cutName(o.slice(m.index + m[0].length)) : null), phone: parsePhone(o), interest: after && !/^(?:number|no|phone|mobile|please|thanks?)$/i.test(after) ? after.toLowerCase() : interest } };
    },
  },
  {
    // "imran wants 500 back", "give rahul 300 back", "she wants her money back"
    test: /\brefund\b|\b(?:wants?|asking for|asked for|asks for|needs?|demanding|demands)\s+(?:(?:his|her|their|the|rs\.?|₹|inr)\s*)?\d[\d,]*\s*(?:rs|rupees|inr)?\s+back\b|\b(?:wants?|asking for|asked for|asks for|needs?|demanding|demands)\s+(?:his|her|their|the)\s+(?:money|fees?|payment|amount)\s+back\b|\b(?:give|return|pay)\s+(?:back\s+)?(?:rs\.?\s*|₹\s*)?\d[\d,]*\s+(?:back\s+)?to\b|\bgive\s+[a-z]+(?:\s+[a-z]+)?\s+(?:(?:his|her|their)\s+)?(?:rs\.?\s*|₹\s*)?\d[\d,]*\s+back\b/,
    build: (t, o) => {
      const m = o.match(/\b(?:to|for|from)\s+/i);
      let member = m ? memberAfter(o, m.index + m[0].length) : null;
      if (!/\brefund\b/.test(t) && (!member || member.ref)) {
        const g = o.match(/\bgive\s+(?!back\b)([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)\s+(?:(?:his|her|their)\s+)?(?:rs\.?\s*|₹\s*)?\d/i);
        const lead = g ? cutName(g[1]) : nameBefore(o, ASKS_FOR);
        if (lead) member = { name: lead };
        else if (!member && /^\s*(?:he|she|they)\b/i.test(o)) member = { ref: true };
      }
      // "kabir got charged twice so return 500 to him": him is kabir
      if (member?.ref) { const lead = nameBefore(o, /\s(?:got|was|has|had|is|paid|says|said|wants|asked|needs|was charged|overpaid)\b/i); if (lead) member = { name: lead }; }
      return { action: 'payments.refund', params: { member: member || undefined, amount: parseAmount(t, { bare: true }), reason: reasonOf(o), method: parseMethod(t) } };
    },
  },
  {
    test: /\b(renewal reminders?|remind|reminder|broadcast|announce\w*|send (?:a |an )?(?:message|note|notification)|send\b.{1,80}\b(?:a|an)\s+(?:quick\s+)?(?:message|note|notification)\b|message (?:to )?|notify|ping|nudge|(?:come-?back|win-?back|welcome|re-?engagement) (?:message|note))\b|\bsend\s+[a-z][\w'-]*(?:\s+[a-z][\w'-]*)?\s+(?:message|msg)\s*[.!?]*$/,
    build(t0, o0, env) {
      const custom = customText(o0);
      const text = custom?.text || null;
      // "message them about the new batch timings": what it is about, not
      // what it says -- Jarvis asks for the words rather than send a
      // made-up or generic message. (About a renewal or dues is a kind.)
      const about = custom ? null : o0.match(/\s+(?:about|regarding)\s+(?!(?:their|there|his|her|the|your|a|an)?\s*(?:renew\w*|payments?|dues|fees?|membership|plans?|balance|pending|money|expir\w*|coming back|come back)\b)(.{3,100}?)[.?!]*$/i);
      const topic = about ? about[1].trim() : null;
      const cut = custom ? custom.at : about ? about.index : -1;
      // Everything after "saying ..." is the message: not names, not kinds.
      const o = cut >= 0 ? o0.slice(0, cut) : o0;
      const t = cut >= 0 ? t0.slice(0, cut) : t0;
      const out = this.steps(t, o, env, text);
      if (topic && out) for (const st of Array.isArray(out) ? out : [out]) if (st.action === 'messages.remind' && !st.params.text) st.params.topic = topic;
      // "send Rahul a message", "message priya": a message, not a reminder,
      // and nothing says what it is -- Jarvis asks for the words instead of
      // sending its stock "we'd love to see you" (the owner's session,
      // 2026-12-13: "send Rahul message" became a generic reminder)
      if (out && !text && !topic && /\b(?:message|msg|text|note)\b/.test(t) && !/\b(?:remind\w*|nudge|ping|notify|notification|welcome|come-?back|win-?back|re-?engag\w*|miss(?:ed)? (?:you|them))\b/.test(t) && !remindKind(t)) {
        // "send a message to Kiran about their membership": the owner said
        // what it's about, so Jarvis asks for the words about that
        const said = o0.match(/\s+(?:about|regarding)\s+((?:their|there|his|her|the|your)\s+)?(membership|plan|package|subscription)\b\s*[.?!]*$/i);
        for (const st of Array.isArray(out) ? out : [out]) {
          if (st.action !== 'messages.remind' || st.params.text || st.params.kind) continue;
          if (said) st.params.topic = `${(said[1] || '').replace(/^there\s+$/i, 'their ')}${said[2]}`.toLowerCase(); else st.params.ownWords = true;
        }
      }
      return out;
    },
    steps(t, o, env, text) {
      if (/\b(campaign|calls?|phone|ring|dial|whatsapp|sms)\b/.test(t)) return null;
      // "remind me to collect fees": a note to the owner, not a message to members
      if (/\bremind me\b|\bset (?:a |an )?reminder (?:for me|to)\b/.test(t)) return null;
      const welcome = /\bwelcome\b/.test(t);
      const comeback = /\b(come-?back|win-?back|re-?engag\w*|miss(?:ed)? (?:you|them))\b/.test(t);
      const preset = text || (welcome ? WELCOME_TEXT : comeback ? COMEBACK_TEXT : null);
      const kind = welcome || comeback ? 'general' : remindKind(t);
      // "send the ones who owe a payment reminder", "remind those who have
      // cleared their dues": narrow the list on screen, then remind.
      if ((PRONOUN_MANY.test(t) || /\bones\b/.test(t)) && !/\b(everyone|all members|anyone)\b/.test(t)) {
        const f = refinement(t.replace(/\b(renewal|payment)\s+reminders?\b/g, ' '), o, env.today);
        if (f && f.criterion !== 'expiring') return [{ action: 'lists.filter', params: f }, { action: 'messages.remind', params: { members: { ref: true }, kind: kind || (f.criterion === 'owes' ? 'payment' : null), text: preset } }];
      }
      // "remind priya about her pending payment": priya, named first -- not
      // everyone who owes, and not whoever "her" was
      const named = o.match(/\b(?:remind|message|notify|ping|nudge)\s+(?!(?:them|him|her|everyone|everybody|all|those|these|the|members?|people|anyone|anybody|who|whose|ones|clients?|us|me|a|an|every|each|our|my|inactive|active|expiring|pending|defaulters?|to|about)\b)(?=[A-Za-z])/i);
      // ...but not "remind eevryone who hasnt paid": a typo with a who-clause
      if (named && !/^[\w'-]+\s+(?:who|whose|which|that|with|having|whom)\b/i.test(o.slice(named.index + named[0].length))) {
        const names = o.slice(named.index + named[0].length).split(/\s*(?:,|\band\b|&)\s*/).map(cutName).filter((n) => n && !PRONOUN_ONE.test(n)).slice(0, 10);
        if (names.length) return { action: 'messages.remind', params: { members: { names }, kind, text: preset } };
      }
      // "remind pending members", "nudge the defaulters": everyone who owes
      if (/\b(?:pending|unpaid|overdue)\s+(?:members?|clients?|people|ones)\b|\bdefaulters?\b/.test(t)) return [{ action: 'payments.pending', params: {} }, { action: 'messages.remind', params: { members: { ref: true }, kind: kind || 'payment', text: preset } }];
      const steps = recipientSteps(t, o, env.today);
      if (steps) { if (preset) steps[1].params.text = preset; return steps; }
      if (PRONOUN_MANY.test(t) || /\b(him|her)\b/.test(t)) return { action: 'messages.remind', params: { members: { ref: true }, kind, text: preset } };
      // "message everyone", "send all members a note": every active member,
      // listed first so the owner sees who; the send cap and Confirm apply
      // ("send a message to everyone", "draft a reminder for all members")
      const EVERYONE = /^(?:everyone|everybody|all(?: (?:the|our|my))?(?: active)? (?:members|clients)|all of them|the whole gym)\b/i;
      const lead = o.match(/^(?:please\s+)?(?:send|draft|write|message|notify|remind|ping|text|tell)\s+(?:(?:a|an|the|one)\s+)?(?:(?:quick|short|general|common|group|broadcast|bulk)\s+)?(?:(?:message|reminder|note|notification|text|msg|announcement|broadcast)s?\s+)?(?:(?:to|for)\s+)?/i)
        || o.match(/^(?:please\s+)?(?:broadcast|announce)\s+(?:(?:a|an|the)\s+)?(?:(?:message|note)\s+)?(?:(?:to|for)\s+)?/i);
      if (lead && EVERYONE.test(o.slice(lead[0].length))) {
        return [{ action: 'members.list', params: { status: 'ACTIVE' } }, { action: 'messages.remind', params: { members: { ref: true }, kind, text: preset } }];
      }
      const m = o.match(/\b(?:remind|message|notify|ping|nudge|to)\s+(?!them\b|him\b|her\b)/i);
      if (m) {
        // "send a welcome message to priya": the name is after the "to"
        const after = o.slice(m.index + m[0].length).replace(/^(?:a |an )?(?:renewal |payment )?(?:reminder|message)s?\s+(?:to\s+)?/i, '').replace(/^to\s+/i, '');
        const names = after.split(/\s*(?:,|\band\b|&)\s*/).map(cutName).filter((n) => n && !PRONOUN_ONE.test(n)).slice(0, 10);
        if (names.length) return { action: 'messages.remind', params: { members: { names }, kind, text: preset } };
      }
      // "send Asha Verma a renewal reminder", "message Rahul and Ravi a reminder"
      const indirect = o.match(/\b(?:send|give|drop)\s+(?!them\b|him\b|her\b|a\b|an\b|the\b)(.+?)\s+(?:a|an)\s+(?:quick\s+)?(?:(?:renewal|payment|welcome|come-?back)\s+)?(?:reminder|message|note)\b/i)
        || o.match(/\bsend\s+(?!(?:them|him|her|a|an|the|this|that|my|our|your|his|their|payment|renewal|welcome|quick|whatsapp|bulk|group|broadcast|text|sms|reminder|everyone|everybody|all|new|one|some|another)\b)([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)\s+(?:message|msg)\s*[.!?]*$/i);
      if (indirect) {
        const names = indirect[1].split(/\s*(?:,|\band\b|&)\s*/).map(cutName).filter((n) => n && !PRONOUN_ONE.test(n)).slice(0, 10);
        if (names.length) return { action: 'messages.remind', params: { members: { names }, kind, text: preset } };
      }
      return { action: 'messages.remind', params: { members: {}, kind, text: preset } };
    },
  },
  {
    test: /\b(pause|stop|halt|resume|restart|start|turn off|turn on|switch off|switch on)\b.*\bcampaign\b|\bcampaign\b.*\b(pause|stop|halt|resume|restart|start|band)\b/,
    build: (t, o) => {
      const status = /\b(pause|stop|turn off|switch off)\b/.test(t) ? 'paused' : 'active';
      const m = o.match(/\b(?:pause|stop|resume|restart|start|turn off|turn on|switch off|switch on)\s+(?:the\s+)?(.+?)\s+campaign\b/i) || o.match(/\bcampaign\s+(?:called\s+|named\s+)?["“]?([^"”,.]+)/i);
      return { action: 'followups.campaign', params: { status, campaign: m ? { name: m[1].trim() } : {}, ...(reminderKind(t) ? { kind: reminderKind(t) } : {}) } };
    },
  },
  {
    test: /\b(unfreeze|un-freeze|unpause|un-pause|resume|reactivate|restart|thaw)\b.*\b(membership|plan|subscription)\b|\b(membership|plan|subscription)\b.*\bthaw\b|\bunfreeze\b|\bunpause\b|\bis back\b.*\b(resume|unfreeze)\b|\b(?:off|from) (?:the )?hold\b|\bremove (?:the )?hold\b|\bunhold\b/,
    build: (t, o) => {
      const m = o.match(/\b(?:unfreeze|un-freeze|unpause|un-pause|resume|reactivate|restart|take|unhold|thaw)\s+/i);
      let member = m ? memberAfter(o, m.index + m[0].length) : null;
      if (member?.name && /^(?:kar|karo|kardo|do|karna|kijiye)\b/i.test(member.name)) member = null;
      // "rahul ka membership thaw kar do"
      const ka = !member && (o.match(/^\s*([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)\s+(?:ka|ki|ke|'s)\s+(?:membership|plan|subscription)\b/i)
        || o.match(/^\s*([A-Za-z][\w'-]*)\s+(?:membership|plan|subscription)\s+thaw\b/i));
      if (ka && !PRONOUN_ONE.test(ka[1])) member = { name: ka[1] };
      if (member?.name && /^(off|the|hold)\b/i.test(member.name)) member = null;
      // "Ritika is back, take her off hold": the name is the one who is back
      const back = o.match(/^\s*([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)\s+is back\b/i);
      if ((!member || member.ref) && back && !PRONOUN_ONE.test(back[1])) member = { name: back[1] };
      return { action: 'memberships.unfreeze', params: { member: member || undefined } };
    },
  },
  {
    test: /\b(freeze|pause|put .* on hold|hold|suspend)\b|^(?!.*\b(?:for good|permanently|forever|moving|moved|relocat\w*|shifting|leaving|quit\w*)\b).*\bstop\b.*\b(?:membership|plan)\b.*\b(?:trip|travel\w*|vacation|holiday|out of (?:town|station|city)|injur\w*|surgery|sick|ill|exams?|wedding|going home|few weeks|for (?:\d+|a|two|three) (?:weeks?|months?))\b/,
    build: (t, o) => {
      // a campaign is paused, not a member -- "campign", "win back" too
      if (/\bcamp\w*\b|\bwin[- ]?back\b|\bfollow[- ]?ups?\b/.test(t) || /\b(how many|who|list|show|which)\b.*\b(frozen|paused)\b/.test(t)) return null;
      const m = o.match(/\b(?:freeze|pause|put|hold|suspend|stop)\s+/i);
      const member = m ? memberAfter(o, m.index + m[0].length) : null;
      // "from Monday", "for two weeks": a freeze starts now and lasts until
      // the unfreeze -- the card says so rather than quietly ignoring it
      const later = /\b(?:from|starting(?: from)?|beginning|after|on)\s+(?:tomorrow|kal|(?:next\s+|this\s+|coming\s+)?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)|next (?:week|month)|the \d{1,2}(?:st|nd|rd|th)?|\d{1,2}(?:st|nd|rd|th)?\b)/.test(t);
      const span = (t.match(/\bfor\s+(?:the\s+next\s+)?((?:\d+|a|an|one|two|three|four|five|six|ten|fifteen|twenty)\s+(?:days?|weeks?|months?))\b/) || [])[1];
      return { action: 'memberships.freeze', params: { member: member || undefined, reason: reasonOf(o), later: later || undefined, span: span || undefined } };
    },
  },
  {
    test: /\bextend\b|\b(give|add)\b.*\b(extra|more|free|bonus)\s+days?\b|\badd\s+\d+\s+days?\b|\badd (?:a|one|an extra|\d+|two|three) (?:days?|weeks?) (?:to|for|on)\b/,
    build: (t, o) => {
      const m = o.match(/\b(?:extend|give|add)\s+/i);
      let member = m ? memberAfter(o, m.index + m[0].length) : null;
      if (member?.name && /^(?:\d|a\b|an\b|one\b|two\b|three\b)/i.test(member.name)) member = null;
      if (!member) { const n = o.match(/\b(?:to|for)\s+(?=[A-Z])/) || o.match(/\b(?:days?|weeks?)\s+(?:to|for|on)\s+/i); if (n) member = memberAfter(o, n.index + n[0].length); }
      if (member?.name) member.name = member.name.replace(/['’]s\b.*$/i, '').trim() || member.name;
      const d = t.match(new RegExp(`\\b${NUM}\\s+(?:extra\\s+|more\\s+|free\\s+|bonus\\s+)?(days?|weeks?|months?)\\b`)) || t.match(/\b(a|an|one)\s+(?:extra\s+|more\s+|free\s+)?(days?|weeks?|months?)\b/);
      const days = d ? (toInt(d[1]) || 1) * (d[2].startsWith('week') ? 7 : d[2].startsWith('month') ? 30 : 1) : null;
      return { action: 'memberships.extend', params: { member: member || undefined, days, reason: reasonOf(o) } };
    },
  },
  {
    test: /\bcancel\b.*\b(membership|plan|subscription)\b/,
    build: (t, o) => {
      const m = o.match(/\bcancel\s+(?:the\s+)?(?:membership\s+(?:of|for)\s+)?/i);
      const member = m ? memberAfter(o, m.index + m[0].length) : null;
      return { action: 'memberships.cancel', params: { member: member || undefined, reason: reasonOf(o) } };
    },
  },
  {
    test: /\b(reactivate|re-activate|enable)\b|\b(?:bring|take)\s+back\s+(?!them\b|members\b|people\b|everyone\b|inactive\b|lost\b|old\b)[a-z]+(?:\s+[a-z]+)?\s+as\s+(?:a\s+)?(?:member|client)\b|\b(?:wants? to |is going to )?re-?join(?:ed|ing|s)?\b/,
    build: (t, o) => {
      if (/\brejoin/.test(t) && !/\b(?:wants? to|is going to|will|has|has just)\s+re-?join/.test(t) && !/^re-?join\b/.test(t)) return null;
      let m = o.match(/\b(?:reactivate|re-activate|enable|bring back|take back)\s+/i);
      // "enable shuffle", "enable subtitles": "enable" is a member only
      // when an account, a membership or a member is named with it
      if (m && /^enable/i.test(m[0]) && !/^(?:[A-Za-z][\w-]*(?:\s+[A-Za-z][\w-]*)?['’]s\s+(?:account|membership|profile|access|login)|(?:the\s+|their\s+|his\s+|her\s+)?(?:account|membership|member|client|login|access)\b)/i.test(o.slice(m.index + m[0].length))) return null;
      if (!m) { const who = o.match(/^\s*([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)\s+(?:wants? to |is going to |will |has )?re-?join/i); if (who) return { action: 'members.reactivate', params: { member: { name: who[1] } } }; }
      return { action: 'members.reactivate', params: { member: (m && memberAfter(o, m.index + m[0].length)) || undefined } };
    },
  },
  {
    test: /\b(deactivate|de-activate|disable|block)\b|\bclose\s+(?:(?:the\s+)?account\s+(?:of|for)\s+[a-z]|[a-z][a-z'-]*(?:\s+[a-z][a-z'-]*)?'s\s+(?:account|profile))/,
    build: (t, o) => {
      // "close rahul's account": the member is the one whose account it is
      const close = o.match(/\bclose\s+([A-Za-z][\w-]*(?:\s+[A-Za-z][\w-]*)?)['’]s\s+(?:account|profile)\b/i);
      if (close) return { action: 'members.deactivate', params: { member: { name: close[1] }, reason: reasonOf(o) } };
      const m = o.match(/\b(?:deactivate|de-activate|disable|block|close\s+(?:the\s+)?account\s+(?:of|for))\s+/i);
      return { action: 'members.deactivate', params: { member: (m && memberAfter(o, m.index + m[0].length)) || undefined, reason: reasonOf(o) } };
    },
  },
  {
    test: /\brenew(?!al rate|als? (?:this|last|in))\b|\brenewal (?:for|of)\b/,
    build: (t, o) => {
      if (/\b(who|which|how many|list|show)\b.*\b(renew|renewal)/.test(t)) return null;
      const m = o.match(/\brenew(?:al)?\s+(?:for\s+|of\s+)?/i);
      const member = m ? memberAfter(o, m.index + m[0].length) : null;
      return { action: 'memberships.renew', params: { member: member || undefined, plan: parsePlan(t, o), method: parseMethod(t), amount: parseAmount(t) } };
    },
  },
  {
    // "give kabir another 3 months, he paid cash", "add 2 more months for
    // asha": another paid period, so a renewal (an extension is free days,
    // and says "extend"). Before payments, which would take "paid cash".
    // "sign asha up for another quarter" too.
    test: new RegExp(`\\b(?:give|add|get|sign|keep)\\b.*\\b(?:another|more|(?:an )?extra)\\s+(?:${NUM}\\s+)?(?:months?|quarters?|years?)\\b`),
    build: (t, o) => {
      if (/^(who|which|how|what|show|list)\b/.test(t) || /\b(extend|free|compensat\w*|closed|shut)\b/.test(t)) return null;
      let member = null;
      let m = o.match(/\b(?:give|get|keep|sign(?:\s+up)?)\s+/i);
      if (m) member = memberAfter(o, m.index + m[0].length);
      if (member?.name) member.name = member.name.replace(new RegExp(`\\s+(?:up|going|on|for|another|more|an?|extra|${NUM})\\b.*$`, 'i'), '').trim();
      if (!member || member.name === '' || /^(another|more|an|extra|\d)/i.test(member.name || '')) {
        m = o.match(/\b(?:months?|quarters?|years?)\s+(?:for|to)\s+/i);
        member = m ? memberAfter(o, m.index + m[0].length) : null;
      }
      // "2 more months", "another 3 months", "another quarter"
      const n = t.match(new RegExp(`\\b${NUM}\\s+(?:more|extra)\\s+(months?|quarters?|years?)\\b`)) || t.match(new RegExp(`\\b(?:another|more|extra)\\s+(?:${NUM}\\s+)?(months?|quarters?|years?)\\b`));
      let plan = parsePlan(t, o);
      if (n) {
        const count = toInt(n[1]) || 1;
        const unit = n[2];
        plan = { ...(plan || {}), months: count * (unit.startsWith('quarter') ? 3 : unit.startsWith('year') ? 12 : 1) };
      }
      return { action: 'memberships.renew', params: { member: member || undefined, plan: plan || undefined, method: parseMethod(t), amount: parseAmount(t) } };
    },
  },
  {
    test: /\b(assign|allot|allocate)\b|\b(put|move|shift)\b.*\b(with|under|to)\b.*\b(trainer|coach)\b|\btrainer for\b|^[a-z][a-z'-]*(?:\s+[a-z][a-z'-]*)?\s+(?:wants|would like|wishes|has asked|asked|is asking|needs)\s+(?:to\s+)?(?:train|work out|be trained|start training)\s+(?:with|under|by)\s+(?!(?:the|a|an|this|that|my|our|his|her|weights|machines|cardio|friends?|me|us|someone|somebody)\b)[a-z]|\bwants\s+[a-z]+\s+as\s+(?:his|her|their|a)\s+(?:trainer|coach|pt)\b|^[a-z][a-z'-]*(?:\s+[a-z][a-z'-]*)?\s+(?:will|is going to|is gonna|shall|should|can)\s+(?:now\s+)?(?:train|work out|be trained|go)\s+(?:with|under|by)\s+(?!(?:the|a|an|this|that|my|our|his|her|weights|machines|cardio|friends?|me|us|someone|somebody)\b)[a-z]|^(?:i want|i'd like|let)\s+(?!(?:to|me|us|him|her|them|it|everyone|all)\b)[a-z][a-z'-]*(?:\s+[a-z][a-z'-]*)?\s+(?:to )?(?:go|be|train|work out)\s+(?:with|under)\s+(?!(?:the|a|an|this|that|my|our)\b)[a-z]/,
    build: (t, o) => {
      // "assign a diet plan to Priya" is Coaching, not a trainer
      if (/\b(?:diet|meal|nutrition|workout|exercise|training|food)\s+(?:plan|chart|program(?:me)?|routine)s?\b/.test(t) && !/\b(?:trainer|coach)\b/.test(t)) return null;
      let member = null; let trainer = null;
      let m = o.match(/\b(?:assign|allot|allocate|put|move|shift)\s+/i) || o.match(/^(?:i want|i'd like|let)\s+/i);
      if (m) member = memberAfter(o, m.index + m[0].length);
      m = o.match(/\b(?:to|with|under)\s+(?:trainer\s+|coach\s+)?(?=\S)/gi);
      const last = m ? o.toLowerCase().lastIndexOf(m[m.length - 1].toLowerCase()) : -1;
      if (last >= 0) { const tn = cutName(o.slice(last + m[m.length - 1].length)); if (tn) trainer = { name: tn }; }
      const n = o.match(/\b(?:trainer|coach)\s+(?!for\b)([A-Z][\w'-]*(?:\s+[A-Z][\w'-]*)?)/);
      if (!trainer && n) trainer = { name: n[1] };
      const f = o.match(/\btrainer for\s+/i);
      if (f) member = memberAfter(o, f.index + f[0].length);
      // "simran wants to train with vikram", "aman wants neha as his trainer"
      const as = o.match(/\bwants\s+([A-Za-z][\w'-]*)\s+as\s+(?:his|her|their|a)\s+(?:trainer|coach|pt)\b/i);
      if (as) trainer = { name: as[1] };
      if (!member) { const lead = nameBefore(o, /\s(?:wants|would like|wishes|has asked|asked|is asking|needs|will|is going to|is gonna|shall|should|can)\s+(?:now\s+)?(?:to\s+)?(?:train|work out|be trained|go|start training|have)\b/i); if (lead) member = { name: lead }; }
      if (member?.name && trainer?.name && member.name.toLowerCase() === trainer.name.toLowerCase()) member = null;
      // "the available trainer", "whoever has room", "the least busy coach":
      // picked from the roster's real load when the step is prepared
      if (/\b(?:the |an |any )?(?:available|free|least (?:busy|loaded)|emptiest|lightest)\s+(?:trainer|coach)\b|\b(?:trainer|coach) (?:who|that|with) (?:has )?(?:the most |some )?(?:room|space|capacity|time)\b|\bwhoever (?:has|is) (?:free|room|space|available)\b|\b(?:jo|jis) (?:trainer|coach) (?:free|khali)\b/.test(t)) trainer = { pick: 'least' };
      return { action: 'trainers.assign', params: { member: member || undefined, trainer: trainer || undefined } };
    },
  },
  {
    test: /\b(add|write|put|leave|make)\s+(?:a\s+)?note\b|\bnote (?:to|on|for)\b|^(?:(?:and|also|then|plus|please)\s+)*note(?:\s+down)?\s+(?:that\s+|:\s*)(?:he|she|they|his|her|their|[a-z][a-z'-]+(?:\s+[a-z][a-z'-]+)?\s+(?:has|have|had|is|was|will|can(?:'?t|not)?|complained|said|says|wants?|asked|prefers?|likes?|needs?|hurt|injured|told|trains?|comes?|came))\b/,
    build: (t, o) => {
      // "note that priya complained about the shower": on her profile, in these words
      const named = /^\s*(?:(?:and|also|then|plus|please)\s+)*note(?:\s+down)?\s+(?:that\s+|:\s*)(?!(?:he|she|they|his|her|their|the|we|i|it|there|all|every\w*|some\w*|any\w*|this|that|my|our|a|an)\b)([a-z][a-z'-]+(?:\s+(?!(?:has|have|had|is|was|will|can|said|says|told|came|hurt)\b)[a-z][a-z'-]+)??)\s+((?:has|have|had|is|was|will|can(?:'?t|not)?|complained|said|says|wants?|asked|prefers?|likes?|needs?|hurt|injured|told|trains?|comes?|came)\b.*)$/i.exec(o);
      if (named) return { action: 'members.note', params: { member: { name: named[1] }, text: named[2].replace(/[.!]+$/, '') } };
      // "check in Neha and note that she hurt her back": a note on the member just named
      if (/^(?:(?:and|also|then|plus)\s+)*note(?:\s+down)?\s+(?:that\s+|:\s*)(?:he|she|they|his|her|their)\b/.test(t)) {
        return { action: 'members.note', params: { member: { ref: true }, text: o.replace(/^(?:(?:and|also|then|plus)\s+)*note(?:\s+down)?\s+(?:that\s+|:\s*)/i, '').replace(/[.!]+$/, '') } };
      }
      const m = o.match(/\b(?:to|on|for)\s+/i);
      const member = m ? memberAfter(o, m.index + m[0].length) : null;
      const text = (o.match(/(?:[:\-–—]|\bsaying\b|\bthat\b)\s*(.+)$/i) || [])[1] || null;
      return { action: 'members.note', params: { member: member || undefined, text } };
    },
  },
  {
    test: /^(?:is|has|did)\s+[a-z][a-z'-]+(?:\s+[a-z][a-z'-]+)?\s+(?:paid|pay)(?:\s+(?:up|yet|fully|in full|already))?\s*\??$/,
    build: (t, o) => {
      const name = o.replace(/^\s*(?:is|has|did)\s+/i, '').replace(/\s+(?:paid|pay)\b.*$/i, '').trim();
      if (/^(?:everyone|everybody|all|anyone|anybody|they|we|he|she|it)$/i.test(name)) return { action: 'payments.pending', params: {} };
      return { action: 'members.profile', params: { member: PRONOUN_ONE.test(name) ? { ref: true } : { name } } };
    },
  },
  // "… and let him know": a message to the member just named, in the owner's
  // words (Jarvis asks for them); "send him a thank you": those words
  {
    test: /^(?:(?:and|also|then|please|pls)\s+)*(?:let|tell)\s+(?:him|her|them)\s+know\s*[.!]*$|^(?:(?:and|also|then|please|pls)\s+)*(?:send|give)\s+(?:him|her|them)\s+(?:a\s+|my\s+|our\s+)?(?:big\s+|quick\s+|small\s+)?(?:thank you|thanks|thank-you)(?:\s+(?:note|message|msg))?\s*[.!]*$/,
    build: (t) => (/\bthank/.test(t)
      ? { action: 'messages.remind', params: { members: { ref: true }, text: 'Thank you!' } }
      : { action: 'messages.remind', params: { members: { ref: true }, ownWords: true } }),
  },
  // "amit is here", "rahul has arrived, mark his attendance", "put attendance
  // of Anjali", "mark Anjali's attendance": the owner at the desk, checking
  // someone in. A question ("is rahul here", "who is here") asks instead.
  {
    test: new RegExp(`^${ARRIVED.source}|\\b(?:put|mark|add|take|enter|record)\\s+(?:the\\s+)?attendance\\s+(?:of|for)\\s+[a-z]|\\b(?:put|mark|add|take|enter|record)\\s+[a-z][\\w'-]*(?:\\s+[a-z][\\w'-]*)?'s\\s+attendance\\b`),
    build: (t, o) => {
      if (/^(?:who|which|how|what|is|are|was|were|did|does|has|have|can|could)\b/.test(t) || /\b(?:yesterday|last|ago|tomorrow)\b/.test(t)) return null;
      let name = new RegExp(`^${ARRIVED.source}`).test(t) ? nameBefore(o, ARRIVED_VERB) : null;
      if (!name) { const m = o.match(/\battendance\s+(?:of|for)\s+/i); if (m) name = cutName(o.slice(m.index + m[0].length)); }
      if (!name) { const m = o.replace(/[’‘]/g, "'").match(/\b(?:put|mark|add|take|enter|record)\s+([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)'s\s+attendance\b/i); if (m) name = m[1]; }
      if (!name || !namedOk(name)) return null;
      return { action: 'attendance.check_in', params: { member: { name } } };
    },
  },
  {
    test: /^(?:please\s+)?(?:check(?:ed)?[ -]?in|mark)\s+(?!.*\b(today|yesterday|attendance|how many|who)\b)|\bsign\s+(?:him|her|[a-z]+(?:\s+[a-z]+)?)\s+in\s*$|\bmark\s+.+\s+(?:as\s+)?present\b|\bcheck\s+\w+(?:\s+\w+)?\s+in\b/,
    build: (t, o) => {
      let m = o.match(/^(?:please\s+)?(?:check(?:ed)?[ -]?in|mark)\s+/i);
      // "mark next monday", "mark 13 october as my birthday": a date to
      // note, not a visit. "mark Rahul as present" is still a check-in.
      if (/^(?:please\s+)?mark\b/i.test(o) && (/\bas\s+(?!present\b|here\b|in\b|attended\b|checked\b)\w/i.test(t) || /^(?:please\s+)?mark\s+(?:the\s+)?(?:next|this|last|coming|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december|tomorrow|\d|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|twenty|thirty)\b/i.test(t))) return null;
      if (!m) m = o.match(/\b(?:mark|check|sign)\s+/i);
      const member = m ? memberAfter(o, m.index + m[0].length) : null;
      if (!member) return null;
      return { action: 'attendance.check_in', params: { member } };
    },
  },
  // "has anyone paid today?": the payments that came in
  { test: /^(?:has|have|did)\s+(?:anyone|anybody|any ?one|someone|people|members?|clients?)\s+(?:paid|pay)\b/, build: (t, o, env) => ({ action: 'payments.list', params: { range: parseRange(t, env.today) || undefined } }) },
  {
    test: /\b(paid|has paid|payment from|payment of|received|collected|got)\b.*\b(from|by|via|in)\b|^[a-z][\w'-]*(?:\s+[a-z][\w'-]*)?\s+(?:(?:has|have|had|just|now|already|also|today)\s+)*(?:gave|given|deposited|cleared|transferred|submitted|handed over|sent)\s+(?:me\s+|us\s+)?(?:rs\.?\s*|₹\s*|inr\s*)?\d|\b(?:note(?: down)?|write down|log|put down|enter|take|took)\b\s+(?:₹|rs\.?\s*)?\d[\d,.]*k?\b.*\bfrom\b|\brecord (?:a |an )?(?:\w+ )?payment\b|\b\w+ paid\b|\b(?:record|log|note(?: down)?|write down|put down|enter|add|mark)\s+(?:a |an )?(?:payment of )?(?:₹|rs\.?\s*)?\d[\d,.]*k?\b(?:\s*(?:rs|rupees|inr))?\s*(?:(?:in|by|via|through)\s+)?(?:(?:cash|upi|gpay|card|online|paytm|phonepe|cheque|bank transfer)\s+)?(?:payment\s+)?(?:for|from|of|by)\s+[a-z]/,
    build: (t, o) => {
      if (/^(who|which|how much|how many|what|show|list)\b/.test(t) || /\b(today|this month|this week|yesterday)'?s?\b.*\b(collected|received)\b/.test(t)) return null;
      // "the amount we got from renewals": money in, not a payment by "renewals"
      if (/\bfrom (?:the |our )?renewals?\b/.test(t)) return null;
      // "member priya joined today, 99988…, quarterly, paid 3000": a new
      // member with their first payment, not a payment from someone on file
      if ((parsePhone(o) || parseEmail(o)) && /\b(?:joined|joining|wants to join|signed up|new member|registered|enrolled|took (?:an )?admission)\b/.test(t)) return null;
      // "has anyone paid today?" asks; a payment to record says how much
      if (/^(?:has|have|did|does|do|is|are|was|were)\b/.test(t) && !parseAmount(t, { bare: true })) return null;
      // "rahul hasn't paid yet": what rahul owes, not a payment to record
      const unpaid = o.match(/^(?:(?:so|ok(?:ay)?|and|but|hey)\s+)?([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)\s+(?:has\s?n[o']t|hasnt|did\s?n[o']t|didnt|has still not|still has\s?n[o']t|still hasnt)\s+(?:paid|pay)\b(?:\s+(?:yet|still|anything|at all|this month|for (?:this|the) month))*[?.!]*$/i);
      if (unpaid && !parseAmount(t, { bare: true }) && namedOk(unpaid[1])) return { action: 'members.profile', params: { member: { name: unpaid[1] }, focus: 'dues' } };
      let member = null;
      let m = o.match(/\b(?:payment|paid|received|collected|got|note|down|log|enter|take|took|record|add|mark)\b(?:[^.]|\.(?=\d))*?\b(?:from|for)\s+/i); // a decimal point (₹1.5k) is not a sentence end
      // "mark 1200 paid by sneha" -- but "paid 1800 by phonepe" says how
      if (!m) m = o.match(/\b(?:paid|payment|made)\s+by\s+(?!(?:cash|upi|gpay|google pay|phonepe|phone pe|paytm|card|online|cheque|bank|bhim|net ?banking|debit|credit|qr|neft|imps)\b)/i);
      if (m) member = memberAfter(o, m.index + m[0].length);
      if (!member) {
        m = o.match(/^(?:please\s+)?(?:record\s+(?:that\s+)?)?([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*){0,2}?)\s+(?:(?:has|have|had|just|now|already|also|today)\s+)*(?:paid|gave|given|deposited|cleared|transferred|submitted|handed over|sent)\b/i);
        // "everyone who hasnt paid" asks who owes: no payment from "everyone who hasnt"
        if (m && !/^(i|we|they|he|she|someone|everyone|everybody|anyone|anybody|nobody|none|who|member|client)$/i.test(m[1]) && !/\b(?:who|which|that|hasnt|havent|didnt|not|never|nobody|no|yet|everyone|everybody|all)\b/i.test(m[1])) member = PRONOUN_ONE.test(m[1]) ? { ref: true } : { name: m[1] };
      }
      if (!member && /\b(he|she|they)\s+(?:has\s+)?paid\b/.test(t)) member = { ref: true };
      // "record a payment", "someone paid 1000 cash": a payment to record --
      // Jarvis asks who paid (never a list of payments)
      if (!member && (/^(?:(?:please|pls|jarvis|ok|okay|so)\s+)*(?:record|add|log|enter|note(?: down)?|take|make an? entry (?:of|for))\s+(?:a\s+|an\s+|new\s+|one\s+)*(?:(?:cash|upi|card|online|fee|fees)\s+)?payment\b/.test(t) || /^(?:(?:so|ok(?:ay)?)\s+)?(?:someone|somebody|a member|one member|a client|one client|a guy|a lady)\s+(?:just\s+)?(?:paid|gave|deposited)\b/.test(t))) {
        return { action: 'payments.record', params: { amount: parseAmount(t, { bare: true }) || undefined, method: parseMethod(t) === 'unpaid' ? undefined : parseMethod(t) || undefined } };
      }
      if (!member) return null;
      const method = parseMethod(t);
      return { action: 'payments.record', params: { member, amount: parseAmount(t, { bare: true }), method: method === 'unpaid' ? null : method } };
    },
  },
  {
    // ("the quarterly should be 3500, update it")
    test: /\b(?:monthly|quarterly|half[- ]yearly|annual|yearly|\d+[- ]months?)(?: plan| package)?\s+should (?:be|cost)\s+(?:₹|rs\.?\s*)?\d[\d,]*\b(?!.*\?\s*$)|\b(change|set|update|make|raise|increase|lower|reduce|drop)\b.*\b(price|cost|fee|fees|rate)\b|\bprice of\b.*\bto\b|\b(?:change|set|update)\s+(?:the\s+)?.{1,30}?\bplan\s+(?:to|at)\s+(?:₹|rs\.?\s*)?\d/,
    build: (t, o) => {
      const plan = parsePlan(t, o) || {};
      const m = o.match(/\b(?:price|cost|fee|fees|rate)\s+(?:of\s+)?(?:the\s+)?([A-Za-z][\w +-]{1,30}?)\s+(?:plan\s+)?(?:to|at)\b/i) || o.match(/\b(?:make|set|change|update)\s+(?:the\s+)?([A-Za-z][\w +-]{1,30}?)\s+(?:plan\s+)?(?:price|cost|fee)/i);
      if (m && !plan.name) plan.name = m[1].replace(/\s+plan$/i, '').trim();
      const should = t.match(/\bshould (?:be|cost)\s+(?:₹|rs\.?\s*)?(\d[\d,]*)\b/);
      return { action: 'plans.set_price', params: { plan: plan.name || plan.months ? plan : undefined, amount: parseAmount(t, { bare: true }) ?? (should ? Number(should[1].replace(/,/g, '')) : undefined) } };
    },
  },
  {
    test: /\b(activat\w*|go(?:es)? live|becomes? active|active)\b.*\b(fully paid|full payment|paid in full|any payment|first payment|part(?:ial)? payment|pays? half|half (?:the )?payment|on creation|immediately|when created|right away|partial)\b|\b(full payment|first payment|part(?:ial)? payment|pays? half|paid in full)\b.*\b(activat\w*|go(?:es)? live|becomes? active|active)\b/,
    build: (t, o) => {
      // "do memberships activate only after full payment?" asks what the
      // setting is; it doesn't change it
      const asks = /^(?:so |and |but |ok |okay |jarvis )?(?:do|does|did|is|are|will|would|can|when|what|how|which|whats)\b/.test(t) || /\?\s*$/.test(o);
      if (asks && !/\b(set|change|make|switch|update|turn)\b/.test(t)) return { action: 'settings.read', params: {} };
      if (!/\b(activate|activation)\b/.test(t)) return null;
      return {
        action: 'settings.activation_policy',
        params: { policy: /\b(fully paid|full payment)\b/.test(t) ? 'ON_FULL_PAYMENT' : /\b(any payment|first payment|partial)\b/.test(t) ? 'ON_ANY_PAYMENT' : 'ON_CREATE' },
      };
    },
  },

  // ── reads ──
  // Workflows: one request, several reads, one report.
  { test: /\b(expir\w*|ending|renewals?)\b.*\b(separate|split|divide|group|segregate)\b|\b(separate|split|segregate)\b.*\b(expir\w*|renewals?|ending)\b|\brenewal desk\b|\b(?:go|walk|run)\s+(?:me\s+)?through\s+(?:the\s+|today'?s\s+|this week'?s\s+|all\s+(?:the\s+)?)?(?:renewals|expiring (?:members|memberships|ones)|memberships ending)\b/, build: (t, o, env) => ({ action: 'workflows.renewal_desk', params: { within: parseWithin(t, env.today) ?? 7 } }) },
  {
    test: /\b(win[- ]?back|re-?engag\w*|bring (?:them |members |people )?back|come-?back (?:campaign|drive))\b/,
    build: (t) => {
      const steps = [{ action: 'insights.inactive_members', params: { days: inactiveDays(t) } }];
      // "...and prepare a re-engagement campaign": the message goes to the
      // confirmation sheet with every recipient listed; nothing is sent yet.
      if (/\b(prepare|draft|send|message|campaign)\b/.test(t)) steps.push({ action: 'messages.remind', params: { members: { ref: true }, kind: 'general', text: COMEBACK_TEXT } });
      return steps;
    },
  },
  { test: /\b(collections? (?:report|drive|run|list|workflow|desk)|(?:dues )?recovery (?:drive|desk|workflow)|(?:chase|go after|going after|run after) (?:the )?(?:pending )?(?:dues|payments)|chase (?:the )?(?:dues|payments)|payment collection|collect (?:the |all )?dues|recover(?:y of)? (?:dues|payments))\b|\b(pending payments?|dues|owe)\b.*\boutstanding balances?\b/, build: () => ({ action: 'payments.pending', params: {} }) },
  { test: /\btrainer (?:review|performance review|report)\b|\b(?:evaluate|assess|appraise|review)\s+(?:all\s+)?(?:of\s+)?(?:my |our |the )?(?:trainers|coaches|trianers)\b|\btrainers?\b.*\bworkloads?\b|\bworkloads?\b.*\btrainers?\b/, build: () => ({ action: 'workflows.trainer_review', params: {} }) },
  { test: /\b(business (?:report|review|summary|update)|monthly (?:business )?(?:review|report|summary|update)|complete monthly report|month in review|how did (?:this|the|last) month go|monthly performance)\b|\b(?:report|summary|review)\b.*\bthis month\b.*\b(?:vs\.?|versus|compared (?:to|with)|against|and)\b.*\blast month\b/, build: () => ({ action: 'workflows.monthly_review', params: {} }) },
  { test: /\battendance (?:monitoring|watch|review|check-?up|health|report)\b|\bmonitor(?:ing)? attendance\b|\breport on (?:members(?:'|'s)? )?(?:attendance|visits)\b/, build: () => ({ action: 'workflows.attendance_watch', params: {} }) },
  { test: /\b(?:morning|daily) brief\w*\b|\bbriefing\b|\bbrief me\b|\b(?:morning|daily|today'?s) (?:report|update|status|round-?up|rundown)\b|\b(?:full|complete|whole) (?:daily |day'?s )?(?:update|status|report)\b(?!.*\b(?:of|for|on|about) [a-z])|\b(?:complete|full|whole|entire) (?:overview|picture|summary|rundown)\b|\bhow (?:is|does) today look\w*\b|\bstart (?:my|the) day\b/, build: () => ({ action: 'workflows.briefing', params: {} }) },

  // Business intelligence: "why" and "which" from the gym's own records.
  { test: /\b(at risk|(?:signs|sign|warning signs) of (?:leaving|quitting|dropping out)|showing (?:warning )?signs|risk of (?:leaving|churn\w*|quitting|dropping)|likely to (?:leave|quit|churn|drop|cancel)|might (?:leave|quit|churn|cancel)|about to (?:leave|quit)|churn risk|could (?:leave|quit)|going to (?:leave|quit))\b/, build: () => ({ action: 'insights.at_risk', params: {} }) },
  { test: /\btrainers?'?s?\b.*\b(declin\w*|falling|dropping|slipping|engagement|stopped coming|keep(?:ing)? (?:clients|members) coming|inactive clients|(?:clients|members)(?: are| still)* (?:showing up|turning up|coming in|attending))\b|\b(declin\w*|engagement)\b.*\btrainers?\b|\btrainer[- ]?wise\b.*\battend\w*|\battendance (?:by|per) trainer\b/, build: () => ({ action: 'insights.trainer_engagement', params: {} }) },
  {
    test: /\b(declin\w*|falling|dropping|dropped|reduc\w*|decreasing) (?:attendance|visits)\b|\b(attendance|visits) (?:is |are |has |have )?(?:been )?(?:declin\w*|falling|dropping|going down|decreasing|reducing|reduced)\b|\bcoming less\b|\bvisiting less\b|\bless regular\b|\b(?:dropping|falling) (?:off|out)\b|\bnot coming (?:much|as much|as often|regularly)\b|\b(?:visits?|attendance) (?:is |are )?(?:half|halved)\b/,
    build: (t) => (/\b(who|whose|which|members?|clients?|list|identify|find)\b/.test(t) ? { action: 'insights.declining', params: {} } : { action: 'insights.attendance_drop', params: {} }),
  },
  { test: /\bwhy\b.*\b(attendance|footfall|visits?|fewer|less people|people coming|crowd)\b|\b(?:drop|dip|fall|decline) in (?:the )?(?:attendance|visits|footfall)\b|\b(attendance|footfall|visits)\b.*\b(fallen|fell|drop(?:ped)?|down|decreas\w*|low(?:er)?|worse)\b|\bfewer (?:people|members)\b/, build: () => ({ action: 'insights.attendance_drop', params: {} }) },
  { test: /\bplans?\b.*\b(most|best|top|highest|least)\b.*\b(revenue|money|income|earn\w*|sell\w*|popular|generat\w*)\b|\b(?:how much|kitna|kitne)\b.*\b(?:make|made|earn\w*|collect\w*|revenue)\b.*\b(?:from|on|through|by) (?:the |our |each |every )?(?:\w+[- ])?(?:plan|plans|package|packages)\b|\b(revenue|income|sales|money) (?:by|per) plan\b|\bplan[- ]wise\b|\bbest[- ]selling plans?\b|\bwhich plan\b.*\b(revenue|money|income|generat\w*|sell\w*|popular)\b/, build: (t, o, env) => ({ action: 'insights.plan_revenue', params: { range: parseRange(t, env.today) || undefined } }) },
  { test: /\b(revenue|money|income|collect\w*|earn\w*|amount|got)\b.*\bfrom renewals?\b|\b(?:revenue|money|income|paise|paisa|collect\w*|earn\w*)\b.*\b(?:from |by )?(?:members )?renewing\b|\brenewals?\b.*\b(?:bring|brought|earn\w*|make|made|revenue|money|paise|paisa)\b|\brenewals? (?:revenue|income|money|collections?|earnings)\b|\brenewals? (?:vs\.?|versus) new\b|\bnew (?:vs\.?|versus) renewals?\b/, build: (t, o, env) => ({ action: 'insights.renewal_revenue', params: { range: parseRange(t, env.today) || undefined } }) },
  { test: /\b(?:collection|recovery) (?:efficiency|rate|performance|health|percentage|percent|status)\b|\bdues collection\b|\bhow(?:'s| is) (?:the )?(?:dues |money |payment )?collection\b|\bcollection (?:of (?:the )?dues )?(?:is )?going\b|\bhow (?:good|well)\b.*\b(?:collecting|recovering)\b|\bhow (?:is|are) (?:the )?(?:collections?|dues|recovery) (?:going|doing|looking)\b|\bmoney (?:is )?stuck\b|\bstuck in dues\b|\bdues? age?ing\b|\bhow old (?:are|is) (?:the |our |my )?(?:dues|money owed|pending (?:money|payments|amount))\b|\b(?:share|percent(?:age)?|proportion|how many) of (?:the |our |my )?(?:members|memberships|clients)\b.*\bpaid (?:in )?full\b|\b(?:are|is) (?:people|members|clients|everyone) paying on time\b|\bpaying (?:on time|late)\b.*\?|\bhow much of the (?:money|dues|amount) (?:owed|pending|due)\b/, build: () => ({ action: 'insights.collection', params: {} }) },
  { test: /\b(?:ending|end|expir\w*|renew\w*)\b.*\b(?:(?:next|coming|upcoming) (?:four|4|few|couple of) weeks|over the (?:coming|next) (?:few )?weeks|week by week|each week|per week|weekly)\b|\bexpiry (?:trend|outlook|forecast|pipeline)\b|\b(?:expiries|expirations|renewals) (?:coming up|ahead|forecast|outlook|pipeline)\b|\bhow many renewals (?:are )?(?:coming|due)\b|\bupcoming (?:renewals|expiries)\b/, build: () => ({ action: 'insights.expiry_outlook', params: {} }) },
  { test: /\b(enquir\w*|inquir\w*|leads?)\b.*\b(convert\w*|conversion|funnel|performance|turning into|turned into|became|become|becoming)\b|\bconversion rate\b|\blead funnel\b|\bhow many (?:of (?:the |our |my )?)?(?:enquir\w*|inquir\w*|leads?|walk-?ins?)\b.*\b(?:joined|signed up|sign up|converted|became members?)\b|\b(?:joined|signed up) from (?:the )?(?:enquir\w*|inquir\w*|leads?)\b/, build: () => ({ action: 'insights.lead_funnel', params: {} }) },
  { test: /\b(?:attendance|footfall|visits?)\s+(?:trend|pattern|graph|chart|history)s?\b.*\b(?:last|past)\b|\b(?:daily|weekly) (?:attendance|footfall|visits)\b/, build: () => ({ action: 'attendance.trend', params: {} }) },
  { test: /\b(busiest|quietest|peak|rush|slowest) (?:days?|hours?|times?|time of day)\b|\bwhich (?:days?|hours?|times?)\b.*\b(?:most|least|fewest|maximum|minimum)\b.*\b(?:entries|visits|check-?ins|people|footfall|members|crowd)\b|\bwhen (?:is|are) (?:the gym|we) (?:busiest|quiet\w*|crowded|busy|empty)\b|\battendance patterns?\b|\bbusiest\b|\b(?:highest|lowest|most|least|best|worst|maximum|minimum|max|min|peak)\s+(?:attendance|footfall|check-?ins|visits)\b.*\b(?:days?|hours?|times?|weekdays?)\b|\b(?:days?|hours?|times?|weekdays?)\b.*\b(?:highest|lowest|most|least|best|worst|maximum|minimum|max|min|peak)\s+(?:attendance|footfall|check-?ins|visits)\b|\bpeak hours?\b|\b(?:when|what time) do (?:most )?(?:people|members) (?:come|visit|train|work out)\b|\b(?:morning|evening|afternoon|night|early morning|late)\s+(?:batch|batches|crowd|slots?|sessions?|hours?|shift)\b.*\b(?:empty|dead|quiet|thin|low|less|few|nobody|no one|down|dropp\w*|fall\w*|declin\w*|lighter|busy|packed|crowded|full)\b|\b(?:nobody|no one|hardly anyone|very few people|few people)\s+(?:comes?|coming|shows? up|turns? up)\s+(?:in )?(?:the )?(?:mornings?|evenings?|afternoons?|nights?|weekends?)\b/, build: () => ({ action: 'insights.attendance_patterns', params: {} }) },
  { test: /\b(clients?|members?|people) (?:who |that )?(?:need|needs|needing) (?:my |some |your )?attention\b|\bslipping\b|\boff track\b|\bnot following (?:their|the) plan\b|\b(?:skipping|skipped|stopped doing|not doing|not following|missing|missed) (?:their|his|her|the) (?:training plans?|workout plans?|coaching(?: sessions)?|plans?|workouts|sessions?)\b/, build: () => ({ action: 'insights.attention', params: {} }) },

  // Staff, enquiries, messages, alerts, lookups.
  { test: /\bcorrections?\b|\bcorrection requests?\b|\b(?:check[- ]?in|check[- ]?out)s? (?:time|timestamp|entry|entries)s?\b.*\b(?:wrong|mistake|incorrect|fix|fixing|needs? (?:fixing|changing)|changes?)\b|\b(?:wrong|mistake|incorrect)\b.*\b(?:check[- ]?in|check[- ]?out)s? (?:time|timestamp|entry)\b|\b(?:approval|approve)\b.*\battendance (?:changes?|edits?|fix\w*)\b/, build: () => ({ action: 'staff.corrections', params: {} }) },
  {
    test: /\b(staff|employees?|trainers?|coach(?:es)?|team)\b.*\b(attendance|late|absent|check(?:ed)?[- ]?ins?|present|on leave|missing checkout|missing (?:today|this morning|right now)|punch\w*|shifts?|turn(?:ed)? up|show(?:ed|n)? up|come in|came in|come to work|came|come|(?:are|is|were) (?:in|here)(?: today)?)\b|\b(attendance|late|absent|on leave)\b.*\b(staff|employees?|trainers?|coaches)\b|\bwho (?:is|was|came) late\b/,
    // "which trainer's clients haven't come in" is about members, not staff.
    build: (t, o, env) => (/\b(clients?|members?|trainees?)\b/.test(t.replace(/\b(?:staff|team) members?\b/g, 'staff')) ? null : { action: 'staff.attendance_today', params: { day: parseDay(t, env.today, { future: false }) || undefined } }),
  },
  // private concerns: what members and trainers raised with the owner
  {
    test: /\b(?:members?|people|clients?|they|anyone|any ?body|trainers?)\b.*\b(?:unhappy|upset|annoyed|angry|frustrated|dissatisfied)\b|\b(?:issues?|problems?)\b.*\b(?:raised|reported)\b|\bfeedback\b.*\b(?:about|on|for|regarding) (?:my |the |our |any )?(?:trainers?|coach\w*|staff|gym|equipment)\b/,
    build: (t) => (/\b(?:member's|his|her|payments?|bugs?)\b/.test(t) ? null : { action: 'concerns.list', params: { category: /\bfeedback\b/.test(t) && /\b(?:trainers?|coach\w*)\b/.test(t) ? 'trainer_feedback' : /\bequipment\b/.test(t) ? 'equipment_issue' : undefined } }),
  },
  {
    test: /^(?!.*\b(?:note|message|tell|remind|whatsapp|write|reply|handle|deal with)\b).*(?:\b(?:complaints?|complain(?:ed|ing|s)?|shikayat\w*)\b|\b(?:private|open|new|any|pending|unresolved|resolved|members?'?|show|list|all)\b.*\bconcerns?\b|\bconcerns?\s+(?:raised|from|about|by|inbox)\b)/,
    build: (t) => ({ action: 'concerns.list', params: {
      status: /\b(?:unresolved|not resolved)\b/.test(t) ? undefined : /\bresolved\b/.test(t) ? 'resolved' : /\bin progress\b/.test(t) ? 'in_progress' : undefined,
      category: /\b(?:equipment|machines?|treadmills?|broken)\b/.test(t) ? 'equipment_issue' : /\b(?:hygiene|clean\w*|dirty|washrooms?|toilets?|smell\w*)\b/.test(t) ? 'hygiene' : /\b(?:trainers?|coach\w*)\b/.test(t) && !/\b(?:from|by) (?:my |the |our )?trainers?\b/.test(t) ? 'trainer_feedback' : undefined,
    } }),
  },
  // the health form
  { test: /\bhow many\b.*\bsigned\b.*\b(?:waivers?|health (?:forms?|declarations?)|disclaimers?)\b|\b(?:waivers?|health (?:forms?|declarations?)|medical forms?|disclaimers?)\b.*\b(?:pending|missing|left|remaining|unsigned|not signed|baaki|baki)\b|\b(?:who|which|how many|list|show|members?|kis\w*|kaun)\b.*\b(?:no|not|without|missing|pending|unsigned|hasn'?t|haven'?t|have not|has not|didn'?t|yet to|nahi)\b.*\b(?:waivers?|health (?:forms?|declarations?)|medical forms?|disclaimers?)\b|\b(?:pending|missing|unsigned) (?:waivers?|health (?:forms?|declarations?))\b|\b(?:waivers?|health (?:forms?|declarations?))\b.*\bnahi\b/, build: () => ({ action: 'members.no_waiver', params: {} }) },
  // the set-up checklist
  { test: /\b(?:set ?-?up|onboarding) (?:checklist|progress|status|steps?)\b|\b(?:left|remaining|pending|baaki|baki|still)\b.*\b(?:to|in|for|of) (?:the |my |our )?(?:gym )?set ?-?up\b|\bset ?-?up\b.*\b(?:left|remaining|pending|complete|done|finished|baaki|baki)\b|\bis (?:my|the|our) gym (?:fully |completely |all )?(?:set ?-?up|ready to launch)\b|\bcan (?:i|we) launch\b/, build: () => ({ action: 'gym.setup', params: {} }) },
  // who has the app
  {
    test: /^(?!.*\b(?:how (?:do|can|to)|open|install (?:the )?app on)\b).*(?:\b(?:who|whose|which|how many|list|show|members?|people|every ?one|every ?body|any ?one|any ?body|kitne|kaun|kis\w*)\b.*\b(?:on|using|uses?|joined|installed|downloaded|have|has|got|registered on|signed up (?:on|for|to)|pe|par)\s+(?:the |our |their )?(?:member |gym |barbell )?(?:app|barbell)\b|\b(?:app|barbell)\b.*\b(?:pe|par) (?:nahi|kitne|kaun)\b|\b(?:who|whose|which|how many|show|list|pending|expired|unaccepted)\b.*\b(?:app )?(?:invites?|invitations?)\b)/,
    build: (t) => {
      if (/\b(?:trainers?|managers?|staff|leads?|enquir\w*)\b/.test(t)) return null;
      const inv = /\binvit\w+\b/.test(t);
      const no = /\b(?:not|isn'?t|aren'?t|hasn'?t|haven'?t|don'?t|doesn'?t|didn'?t|never|without|yet to|nahi|no)\b/.test(t);
      const status = inv && /\b(?:expired?|ran out|lapsed)\b/.test(t) ? 'INVITATION_EXPIRED' : /\b(?:declin\w*|said no|refus\w*|reject\w*)\b/.test(t) ? 'DECLINED'
        : inv && /\b(?:pending|waiting|accept\w*|opened)\b/.test(t) ? 'PENDING' : inv && no ? 'IMPORTED' : no ? 'NOT_ON_BARBELL' : /\bhow many\b|\bkitne\b|\bevery ?(?:one|body)\b/.test(t) ? null : inv ? 'PENDING' : 'ACTIVE';
      return { action: 'members.app_status', params: { status: status || undefined } };
    },
  },
  // "show the leads we haven't called back yet": the follow-ups that are
  // due, not every enquiry (and not the "contacted" stage).
  // "who should I call back today": the enquiries due a call
  { test: /^(?:(?:listen|so|ok|okay|umm|hey|jarvis|arre|acha)[,\s]+)*(?:who|whom|which (?:leads?|enquir\w*|people))\s+(?:should|do|shall|must|sould|shud|shld)\s+(?:i|we)\s+(?:call|ring|phone|follow up with)(?:\s+back)?(?:\s+(?:today|now|first|tomorrow))?\s*\??$/, build: () => ({ action: 'leads.due', params: {} }) },
  { test: /\b(enquir\w*|inquir\w*|leads?|prospects?|walk-?ins?)\b.*\b(haven'?t|have not|hasn'?t|has not|not yet|never|nobody|no one|yet to)\b.*\b(call\w*|contact\w*|follow\w*|reach\w*|got back|get back|spoken|spoke|talked)\b/, build: () => ({ action: 'leads.due', params: {} }) },
  {
    test: /^(?:who|which people|which (?:leads?|enquir\w*) have)\s+(?:all\s+)?(?:has\s+|have\s+)?(?:enquired|inquired|came to enquire|came for (?:an )?enquiry)\b|\bwhich\s+(?:leads?|enquir\w*|inquir\w*)\s+(?:did|have|had)\s+we\s+(?:lose|lost)\b|\b(open|lost|trial|contacted|converted|all)\s+(?:enquir\w*|inquir\w*|leads?)\b|\b(enquir\w*|inquir\w*|leads?)\b.*\b(on (?:a )?trial|lost|contacted|converted)\b|\b(list|show)\b.*\b(enquir\w*|inquir\w*|leads?|prospects?)\b(?!.*\b(due|follow))|\b(?:crm|sales pipeline|lead pipeline|enquiry pipeline|pipeline)\b/,
    build: (t) => ({ action: 'leads.list', params: { stage: /\blos[te]\b/.test(t) ? 'LOST' : /\btrial\b/.test(t) ? 'TRIAL' : /\bcontacted\b/.test(t) ? 'CONTACTED' : /\b(converted|joined)\b/.test(t) ? 'CONVERTED' : /\bnew\b/.test(t) ? 'NEW' : /\ball\b/.test(t) ? 'ALL' : 'OPEN' } }),
  },
  { test: /\bunread\b|\b(?:any|new) (?:messages|chats?)\b|\bwho (?:has )?messaged\b|\bmessages? (?:from members|waiting)\b|\binbox\b/, build: () => ({ action: 'messages.unread', params: {} }) },
  { test: /\balerts?\b|\bred flags?\b/, build: () => ({ action: 'alerts.list', params: {} }) },
  // "search members for sai": every member whose name, phone or email has it
  {
    test: /^(?:search|find|look up)\s+(?:all\s+)?(?:the\s+)?members\s+(?:for|named|called|matching|with)\s+/,
    build: (t, o) => {
      const q = o.replace(/^(?:search|find|look up)\s+(?:all\s+)?(?:the\s+)?members\s+(?:for|named|called|matching|with)\s+(?:the\s+)?(?:name\s+)?/i, '').replace(/['"‘’“”]/g, '').replace(/[?.!]+$/, '').trim();
      return q && q.length <= 30 && !/\b(?:dues|plan|trainer|expir\w*|unpaid|pending)\b/i.test(q) ? { action: 'members.search', params: { query: q } } : null;
    },
  },
  {
    test: /\b(?:who has|whose|member with|client with|find|search(?: for)?|look up)\b.*(?:\b\d{4,}\b|@)/,
    build: (t, o) => {
      const q = parseEmail(o) || (o.match(/[\w.+-]*@[\w.-]*/) || [])[0] || (o.match(/\+?\d[\d\s-]{2,}\d/) || [])[0];
      return q ? { action: 'members.search', params: { query: q.replace(/[\s-]/g, '') } } : null;
    },
  },
  {
    test: /\b(?:clients|members|trainees|people) (?:of|under|assigned to|trained by|with (?:trainer|coach)) [a-z]|\bwho does \w+ (?:train|coach|handle|look after)\b|['’]s (?:clients|trainees)\b|\bwho (?:is|are|all) (?:training|trained|being trained|working out) (?:under|with|by) [a-z]|\bhow many (?:people|members|clients|trainees) (?:does|is) \w+ (?:handle|handling|train|training|coach|coaching|have|has|look after)\b/,
    build: (t, o) => {
      const m = o.match(/\b(?:clients|members|trainees|people) (?:of|under|assigned to|trained by|with (?:trainer|coach)) (?:trainer |coach )?([A-Za-z][\w-]*(?:\s+[A-Z][\w-]*)?)/i) || o.match(/\bwho does ([A-Za-z][\w-]*) (?:train|coach|handle|look after)\b/i) || o.match(/\b([A-Z][\w-]*(?:\s+[A-Z][\w-]*)?)['’]s (?:clients|trainees)\b/)
        || o.match(/\bwho (?:is|are|all) (?:training|trained|being trained|working out) (?:under|with|by) (?:trainer |coach )?([A-Za-z][\w-]*(?:\s+[A-Z][\w-]*)?)/i) || o.match(/\bhow many (?:people|members|clients|trainees) (?:does|is) ([A-Za-z][\w-]*) (?:handle|handling|train|training|coach|coaching|have|has|look after)\b/i);
      const name = m ? cutName(m[1]) || m[1] : null;
      if (!name || /^(the|a|an|my|our|no|any|trainer|trainers|this|that)$/i.test(name)) return null;
      return { action: 'members.by_trainer', params: { trainer: { name } } };
    },
  },

  { test: /\b(compare|comparison|vs\.?|versus|against|compared)\b.*\b(last|previous) month\b|\bthis month\b.*\b(vs\.?|versus|compared|against)\b|\bmonth on month\b|\bmom\b/, build: () => ({ action: 'finance.compare', params: {} }) },
  { test: /\b(revenue|income|collections?|sales|earnings)\s+(trend|history|graph|chart|over time|by month|month by month)\b|\b(last|past)\s+(6|six)\s+months\b.*\b(revenue|collect|income)\b|\b(?:monthly|month[- ]wise|month by month|each month|every month|per month|har mahine)\b.*\b(?:revenue|income|collect\w*|earn\w*|made|sales|paisa)\b|\b(?:revenue|income|collect\w*|earn\w*|made|sales)\b.*\b(?:monthly|month[- ]wise|month by month|each month|every month|per month)\b/, build: () => ({ action: 'finance.trend', params: {} }) },
  {
    // "how did we do last month money wise" asks how the month went, which
    // is the report (collected, refunds, dues, by plan), not one total.
    test: /\b(finance|financial|monthly|accounts?|revenue|business|month'?s|money)\s+report\b|\breport\b.*\b(finance|money|month)\b|\bhow (?:did|do|are|were|was|is|have)\b.*\b(?:money[- ]?wise|financially|finance[- ]?wise|for money|on money)\b/,
    build: (t, o, env) => ({ action: 'finance.report', params: { range: parseRange(t, env.today) || undefined } }),
  },
  { test: /\b(churn|retention|renewal rate|attrition|drop[- ]?off|are we losing|do we lose|we(?:'re| are) losing)\b|\bleave us\b/, build: () => ({ action: 'insights.retention', params: {} }) },
  {
    test: /\b(not (?:visited|come|been|came|attended|shown up)|haven'?t (?:visited|come|been|shown)|hasn'?t (?:visited|come|been)|stopped coming|no visits?|not visiting|absent|missing in action|ghost(?:ed|ing)?)\b|\binactive members\b(?!.*\bhow many\b)|\bnot (?:been )?coming (?:in |for )?(?:the )?(?:past|last|since)\b/,
    build: (t) => ({ action: 'insights.inactive_members', params: { days: inactiveDays(t) } }),
  },
  // "how many follow-ups are overdue": enquiries to call back, not dues
  { test: /\bfollow[- ]?ups?\b.*\b(overdue|pending|due|missed|late|left)\b|\b(overdue|pending|missed)\s+follow[- ]?ups?\b/, build: (t) => (/\b(campaigns?|ai communication|auto(?:mated)? calls?)\b/.test(t) ? null : { action: 'leads.due', params: {} }) },
  {
    test: /\b(pending|outstanding|unpaid|overdue|dues|owe|owes|owing|defaulters|balance due|money due|due payments?|didn'?t pa(?:y|id)|not (?:yet )?paid)\b|^(?:(?:show|list|tell me|give me)\s+(?:me\s+)?)?(?:everyone|everybody|all|members|people|those|the ones|anyone|who)\s+(?:who\s+|that\s+)?(?:has\s?n[o']?t|hasnt|have\s?n[o']?t|havent|did\s?n[o']?t|didnt|has not|have not|did not)\s+(?:yet\s+)?(?:paid|pay)\b|\b(?:nobody|no one|people|members|half (?:the )?(?:members|people|gym)|many|most|everyone)\b.*\b(?:paying|paid|pays?)\b.*\b(?:on time|late|yet)\b|\bpayments? (?:are|is) (?:late|delayed|stuck|overdue|pending)\b|\b(?:too many|lots of|so many) (?:people|members) (?:owe|haven'?t paid|have not paid)\b/,
    build: (t) => {
      if (/\b(how many)\b/.test(t) && /\bmembers?\b/.test(t)) return { action: 'members.count', params: { status: 'OWES' } };
      return { action: 'payments.pending', params: {} };
    },
  },
  {
    test: /\b(revenue|income|collection|collections|collected|earned|earnings|made|sales|takings|turnover|money (?:came|come|did we)|how much (?:money|did we))\b|\b(?:did|have) we (?:make|earn|collect)\b(?!.*\b(?:plans?|packages?|campaigns?|lists?|notes?|changes?|members?)\b)|\b(?:what|how much)(?: money)? (?:have|did|do|has) we collect\b/,
    build: (t, o, env) => ({ action: 'finance.revenue', params: { range: parseRange(t, env.today) || undefined } }),
  },
  {
    test: /\bpayments?\b|\breceipts?\b|\btransactions?\b|^(?:who|which members?) (?:all )?(?:has |have )?paid\b/,
    // "show me his payments": that member's, not the whole gym's
    build: (t, o, env) => (/\b(?:his|her|their|this member's|that member's)\s+(?:payments?|payment history|receipts?|transactions?|past payments)\b/.test(t) && !/\b(?:all|everyone|everybody|members')\b/.test(t)
      ? { action: 'members.profile', params: { member: { ref: true }, focus: 'paid' } }
      : { action: 'payments.list', params: { range: parseRange(t, env.today) || undefined } }),
  },
  {
    test: /\b(expir\w*|ending|ends|end|lapse|lapsing|due for renewal|due to renew|need(?:s)? to renew|up for renewal|renewals? (?:due|coming|this|next|today|tomorrow))\b/,
    build: (t, o, env) => {
      if (/\bhow many\b/.test(t) && !/\b(tomorrow|today|on \w+|next|within|in \d)\b/.test(t)) return { action: 'members.count', params: { status: /\bexpired\b/.test(t) ? 'EXPIRED' : 'EXPIRING' } };
      if (/\bexpired\b/.test(t) && !/\b(will|tomorrow|next|soon)\b/.test(t)) return { action: 'members.list', params: { status: 'EXPIRED' } };
      const day = /\b(today|tomorrow|day after tomorrow|on (?:the )?(?:\d|mon|tue|wed|thu|fri|sat|sun|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec))/.test(t) && !/\b(by|before|until|till)\b/.test(t) ? parseDay(t, env.today) : null;
      return { action: 'members.expiring', params: day ? { day } : { within: parseWithin(t, env.today) ?? 7 } };
    },
  },
  { test: /\battendance\s+(trend|history|over|graph|chart)\b|\bhow busy\b|\bfootfall trend\b/, build: () => ({ action: 'attendance.trend', params: {} }) },
  {
    test: /\b(attendance|check-?ins?|checked in|came in|come in|footfall|visits? today|who (?:is|was) (?:here|in))\b|\bcheck[- ]in (?:list|register|log|sheet)\b|\b(?:did|has|have) (?:anyone|anybody|any ?one|someone|people|members?) (?:come|came|check(?:ed)? in|visit\w*|turn(?:ed)? up|show(?:ed)? up)\b/,
    build: (t, o, env) => ({ action: 'attendance.today', params: { day: parseDay(t, env.today, { future: false }) || undefined } }),
  },
  {
    // "which trainer has the most clients", "who's the least busy coach"
    test: /\b(trainers?|coach(?:es)?)\b.*\b(most|least|fewest|more|less|highest|lowest|max(?:imum)?|min(?:imum)?|biggest|smallest|busiest|least busy|overloaded|free(?:st)?)\b|\b(most|least|fewest|busiest|least busy|free(?:st)?)\b.*\b(trainers?|coach(?:es)?)\b/,
    build: (t) => {
      if (!/\b(clients?|members?|people|students|load|busy|busiest|overloaded|free(?:st)?|capacity|room|space)\b/.test(t) || /\b(revenue|money|perform\w*|score|best|top|rating|declin\w*|engagement|in\w*ive|not coming|absent|drop\w*|lazy|lazi\w*|slack\w*|falling|missing)\b/.test(t)) return null;
      return { action: 'trainers.list', params: { rank: /\b(least|fewest|less|lowest|min(?:imum)?|smallest|free(?:st)?|room|space)\b/.test(t) ? 'least' : 'most' } };
    },
  },
  { test: /\btrainers?\b.*\b(perform\w*|doing|ranking|rank|best|top|scores?|score|compare)\b|\b(best|top) trainers?\b/, build: () => ({ action: 'trainers.performance', params: {} }) },
  { test: /\b(my |list |show |all |our )?(trainers|coaches)\b|\bspare capacity\b|\btrainer list\b/, build: () => ({ action: 'trainers.list', params: {} }) },
  { test: /\b(campaigns?|ai communication|follow-?ups?|follow ups|auto(?:mated)? calls?)\b|\b(?:reminder|renewal|payment|training|auto(?:mated|matic)?|welcome|onboarding|birthday)\s+(?:calls|messages|reminders|whatsapps?|texts)\b.*\b(?:on|running|active|working|going (?:out|on)|being sent|paused|off|stopped|happening)\b/, build: (t) => ({ action: /\b(enquir\w*|inquir\w*|leads?|prospects?|walk-?ins?)\b/.test(t) ? 'leads.due' : 'followups.status', params: {} }) },
  { test: /\b(enquir\w*|inquir\w*|leads?|prospects?|walk-?ins?)\b/, build: () => ({ action: 'leads.due', params: {} }) },
  { test: /\b(staff|managers|front desk team|receptionists?)\b|\b(?:who(?:'s| is)(?: the| our)?|koi|any|kaun|kon)\s+(?:\w+\s+)?manager\b|\bmanager (?:kaun|kon|who)\b/, build: () => ({ action: 'staff.list', params: {} }) },
  { test: /\b(activation (?:policy|settings?|rules?|delay)|membership settings|when (?:do|does) (?:a )?(?:new )?memberships? (?:activate|start|become active))\b|\bhow (?:does |do |will )?(?:a |the |new )*(?:memberships?|members?) (?:get |gets |become |becomes )?(?:activated|active)\b|\bwhen (?:does|do|will) (?:it|a membership|the membership|memberships|new memberships?) (?:get |become )?(?:activat\w*|active)\b|\bwhat happens when (?:a |the )?(?:new )?(?:member|someone|somebody|client|person) (?:joins|pays|signs up|is added)\b|\bdelay in activation\b/, build: () => ({ action: 'settings.read', params: {} }) },
  { test: /^(?!.*\b(?:revenue|earn\w*|made|make|collect\w*|income|kamai|kamaya|sold)\b)(?!.*\b(?:will|should|sould|shall|now cost\w*|change|chnge|set|update|increase|raise|reduce|lower|hike|cut|karo|kar do)\b)(?!.*\b(?:to|at)\s+(?:₹|rs\.?\s*)?\d)(?:.*\b(?:how much|kitne|kitna|kitni|price|cost|rate)\b.*\b(?:monthly|quarterly|half[- ]?yearly|annual|yearly|\d+[- ]months?|pt|personal training)\s+(?:plan|package|membership)\b|.*\b(?:monthly|quarterly|half[- ]?yearly|annual|yearly|\d+[- ]months?)\s+(?:plan|package|membership)\b.*\b(?:kitne|kitna|kitni|price|cost|rate|how much)\b)/, build: () => ({ action: 'plans.list', params: {} }) },
  { test: /\b(plans|prices|pricing|packages|price list|rate card)\b|\b(?:what(?:'s| is| are)|how much(?: is| does)?|tell me)\b.*\b(?:price|cost|fee)\b/, build: () => ({ action: 'plans.list', params: {} }) },
  {
    test: /\b(what(?:'s| is)? (?:on )?(?:for )?today|today'?s (?:tasks|list|worklist|plan|agenda|work)|to ?do (?:list )?today|what should i (?:do|focus on)|what needs (?:my )?attention|anything (?:urgent|i should know))\b/,
    build: () => ({ action: 'insights.today', params: {} }),
  },
  {
    test: /\bhow (?:my|our|the) (?:gym|business) is (?:doing|going|performing)\b|\b(how(?:'s| is| are) (?:the gym|business|things|it going|everything|we doing)|summary|overview|status update|quick update|at a glance|snapshot|dashboard numbers|what do you (?:make|think) of (?:my|our|the) (?:numbers|figures|business|gym|stats|month|performance))\b/,
    build: () => ({ action: 'insights.summary', params: {} }),
  },
  {
    test: /\b(?:new|fresh) (?:members|joinees|joiners|admissions|registrations|sign[- ]?ups)\b|\b(?:new )?(?:folks|people|faces|members|guys|ones) (?:joining|who joined|that joined|signing up|signed up)\b|\bhow many (?:new )?(?:sign-?ups|joinees|joiners|joinings|admissions|registrations|enrolments|enrollments)\b|\b(?:joined|signed up|registered|enrolled)\b.*\b(?:today|yesterday|this|last|past|since|in (?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*)\b|\bwho (?:joined|signed up)\b/,
    build: (t, o, env) => {
      if (/\b(add|register|enrol|enroll|create)\s+(?:a\s+)?new\b/.test(t)) return null;
      // "priya joined today, 99988…, quarterly": a new member to add, not a list
      if ((parsePhone(o) || parseEmail(o)) && !/^(?:who|which|how|what|show|list)\b/.test(t)) return null;
      return { action: 'members.joined', params: { range: parseRange(t, env.today) || undefined } };
    },
  },
  {
    test: /\bhow many\b.*\b(members?|clients?|customers?|people|guys|folks|students)\b|\b(member|members) count\b|\bnumber of (?:members|clients)\b|\bcount (?:of )?(?:the )?members\b|\btotal members\b/,
    build: (t, o, env) => (/\b(came|come in|showed up|show up|turned up|visited|checked in|were (?:here|in))\b/.test(t)
      // "how many people came today" counts visits, not memberships
      ? { action: 'attendance.today', params: { day: parseDay(t, env.today, { future: false }) || undefined } }
      // a count by plan is the plan's member list, which says how many
      : /\b(?:on|in) (?:the |a )?[\w-]+(?: [\w-]+)? (?:plan|package)\b/.test(t) && parsePlan(t, o)
        ? { action: 'members.list', params: { plan: parsePlan(t, o) } }
        : { action: 'members.count', params: { status: statusOf(t, 'ACTIVE') } }),
  },
  {
    test: /\b(list|show|who are|which|give me)\b.*\b(members|clients)\b|^who (?:all )?(?:has|have|is on|are on|took|bought) (?:the |a |an |our )?[\w-]+(?: [\w-]+)? (?:plan|package|membership)s?\??$/,
    build: (t, o, env) => {
      const st = statusOf(t, null);
      const has = /^(who (?:all )?)(?:has|have|took|bought)\b/i;
      const plan = parsePlan(t.replace(has, '$1on'), o.replace(has, '$1on'));
      if (!st && !plan) return null;
      return { action: 'members.list', params: { status: st && st !== 'ALL' && st !== 'EXPIRING' ? st : undefined, plan: plan || undefined } };
    },
  },
  {
    test: /\b(tell me about|look up|lookup|find|search for|search|details (?:of|for|on)|info (?:on|about)|profile of|status of|how is|when does|when is|does|pull up|bring up|what do you know about|what(?:'s| is) (?:going on|up) with)\b|['’]s (status|profile|details|membership|plan|dues|due|balance)\b|\b\w+s (?:details|profile)\b/,
    build: (t, o) => {
      let m = o.match(/\b(?:tell me about|look up|lookup|find|search for|search|details (?:of|for|on)|info (?:on|about)|profile of|status of|how is|when does|when is|does|pull up|bring up|what do you know about|what(?:'s| is) (?:going on|up) with)\s+/i);
      let member = m ? memberAfter(o, m.index + m[0].length) : null;
      // "rahul sharmas details": a spoken possessive has no apostrophe
      if (member?.name) member.name = member.name.replace(/(?:['’]?s)?\s+(?:details|profile|record|info|membership|plan|account)\b.*$/i, '').replace(/['’]s$/i, '').trim() || member.name;
      if (!member) {
        m = o.match(/(?:^|\b(?:is|what(?:'s| is)|show(?: me)?|check)\s+)([A-Z][\w-]*(?:\s+[A-Z][\w-]*)?)['’]s\s+(?:status|profile|details|membership|plan|dues|due|balance)/);
        if (m) member = { name: m[1] };
      }
      if (!member) return null;
      // "pull up all members that are inactive" is a list, not a member called "all members"
      if (member.name && /^(?:all|every|everyone|everybody|any|anyone|members?|clients?|people|those|these|them)\b/i.test(member.name.trim())) return null;
      return { action: 'members.profile', params: { member } };
    },
  },
];

/* ─────────────── splitting and planning ─────────────── */

const VERB = '(?:send|remind|message|notify|ping|nudge|renew|show|list|give|tell|assign|add|register|record|log|note|collect|enter|check|freeze|pause|unfreeze|resume|extend|cancel|refund|return|open|go|take|compare|what|whats|what\'s|how|who|whos|which|mark|put|deactivate|reactivate|find|look|get|pull|bring|change|update|edit|set|make|create|invite|enrol|enroll|sign|move|switch|approve|reject|also)';
const CLAUSE_SPLIT = /\s*(?:;|\n|\.\s+(?=[A-Za-z])|\band then\b|\bthen\b|\band also\b|\balso\b|,\s*and\b)\s*/i;

export function splitClauses(o) {
  const out = [];
  for (const piece of String(o).split(CLAUSE_SPLIT)) {
    if (!piece || !piece.trim()) continue;
    // "… and let him know on whatsapp"; "Karan paid 2000 by upi send him a
    // thank you" (said without a pause: a payment, then a message to him)
    const parts = piece.split(/\s*(?:\band\b|,|&)\s+(?=(?:let|tell)\s+(?:him|her|them)\s+know\b)|(?<=\b(?:cash|upi|card|online|gpay|paytm|phonepe|cheque|\d+))\s+(?=(?:and\s+)?(?:send|message|whatsapp|text)\s+(?:him|her|them)\b)/i);
    for (const p2 of parts.flatMap((x) => x.split(new RegExp(`\\s*(?:\\band\\b|,|&)\\s+(?=${VERB}\\b)`, 'i')))) {
      if (p2 && p2.trim()) out.push(p2.trim());
    }
  }
  return out;
}

function parseClause(o, env, opts) {
  const t = o.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, ' ').trim();
  if (!opts?.noWa && WA_SAID.test(t)) { const wa = whatsappClause(o, t, env, opts); if (wa) return wa; }
  for (const [re, message] of UNSUPPORTED) {
    // a reminder to members is a reminder ("remind those who owe, don't call"); "remind me to…" is the owner's own
    if (re.test(t) && !/\b(?:remind(?!\s+me\b)|reminder(?!s? for me\b)|in-app|message them)\b/.test(t)) return { unsupported: message };
  }
  for (const r of RULES) {
    if (!r.test.test(t)) continue;
    const out = r.build(t, o, env);
    if (!out) continue;
    const steps = Array.isArray(out) ? out : [out];
    // a reading the caller has ruled out (planner.js: no change for a
    // question): the next rule that fits gets its turn
    if (opts?.skip?.(steps)) continue;
    return { steps };
  }
  return null;
}

/*
 * WhatsApp: "remind rahul about his plan expiry on whatsapp", "whatsapp
 * priya about her payment", "rahul ko whatsapp pe remind karo". Read as the
 * reminder it would be without the word WhatsApp -- who, what about, in
 * whose words -- and sent as a WhatsApp in the member's language.
 */
const WA_SAID = /\bwhats ?app\b|\bwhatsap\b|\bwatsapp\b|\bwatsap\b/;
const WA_LANG = { english: 'en', hindi: 'hi', kannada: 'kn', tamil: 'ta', telugu: 'te', marathi: 'mr', bengali: 'bn', bangla: 'bn', gujarati: 'gu', malayalam: 'ml', punjabi: 'pa' };
function whatsappClause(o, t, env, opts) {
  // about WhatsApp, not a message: campaigns, setup, consent, who is on it
  if (/\b(follow[- ]?ups?|campaigns?|automation|automated|templates?|consent|opt(?:ed)?[- ]?outs?|business account|set ?up|connect\w*|number for)\b/.test(t)) return null;
  if (/^(?:who|which|how many|how much|what|does|do|is|are|did|has|have)\b/.test(t)) return null;
  let language;
  const lm = t.match(new RegExp(`\\b(?:in|into|mein|me|main)\\s+(${Object.keys(WA_LANG).join('|')})\\b|\\b(${Object.keys(WA_LANG).join('|')})\\s+(?:mein|me|main|language)\\b`));
  if (lm) language = WA_LANG[lm[1] || lm[2]];
  let x = String(o).replace(/[’‘]/g, "'");
  if (lm) x = x.replace(new RegExp(`\\s*\\b(?:in|into|mein|me|main)\\s+(?:${Object.keys(WA_LANG).join('|')})\\b|\\s*\\b(?:${Object.keys(WA_LANG).join('|')})\\s+(?:mein|me|main|language)\\b`, 'i'), '');
  const W = '(?:whats ?app|whatsap|watsapp|watsap)';
  x = x
    .replace(new RegExp(`\\s*\\b(?:on|via|through|by|over|in|using)\\s+(?:the\\s+|his\\s+|her\\s+|their\\s+)?${W}\\b`, 'gi'), '')
    .replace(new RegExp(`\\b${W}\\s+(?:pe|par|pr|se|me|mein)\\b\\s*`, 'gi'), '')
    .replace(new RegExp(`\\b${W}\\s+(?:message|msg|reminder|text)\\b`, 'gi'), 'reminder')
    .replace(new RegExp(`^(\\s*(?:please|pls|plz|jarvis|can you|could you)?\\s*)${W}\\b`, 'i'), '$1remind')
    .replace(new RegExp(`\\b${W}\\b`, 'gi'), 'reminder')
    .replace(/\s+/g, ' ').trim();
  // "text rahul on whatsapp that the gym is closed tomorrow", "whatsapp
  // priya that her plan ends friday", "message rahul to come at 6"
  // ("to" only before what they should do: "send a reminder to all members…" is who)
  const told = !customText(x, { named: false }) && x.match(/^(\s*(?:please\s+|pls\s+)?)(?:text|tell|inform|message|msg|send|remind|ping)\s+(?!(?:a|an|the)\s+(?:quick\s+)?(?:reminder|message|msg|text|note)\s+to\b)(.+?)\s+(?:that|to say|to(?=\s+(?:come|pay|renew|bring|call|visit|check|meet|attend|be|clear|join|start|stop|update|reply|confirm|collect|book|contact|get|share|submit|complete|finish|wear|carry|arrive|report|drop|pick|keep|try|not)\b))\s+(.{3,})$/i);
  if (told) {
    const who = told[2].replace(/\s+(?:a|an|the)\s+(?:quick\s+)?(?:reminder|message|msg|text|note)$/i, '');
    const words = told[3].replace(/[.!]+$/, '');
    x = /\b(?:expir\w*|(?:plan|membership|package)\s+(?:ends|is ending|ended|is over|runs out)|renew\w*)\b/i.test(words) ? `${told[1]}remind ${who} about plan expiry`
      : /\b(?:pay|paid|dues?|fees?|balance|owes?|pending amount)\b/i.test(words) ? `${told[1]}remind ${who} about payment`
        : `${told[1]}remind ${who} saying ${words}`;
  }
  const r = parseClause(x, env, { ...opts, noWa: true });
  if (!r?.steps?.some((st) => st.action === 'messages.remind')) return null;
  const KIND = { renewal: 'membership_ending', payment: 'payment_due' };
  const about = (st) => {
    if (KIND[st.params?.kind]) return KIND[st.params.kind];
    if (st.params?.text) return undefined;
    if (/\b(expir\w*|ending|ends?|ended|renew\w*|validity|khatam)\b/.test(t)) return 'membership_ending';
    if (/\b(pay\w*|dues?|fees?|owes?|pending|baaki|baki)\b/.test(t)) return 'payment_due';
    if (/\b(miss\w*|not coming|absent|haven'?t (?:come|been)|nahi aa\w*)\b/.test(t)) return 'missed_visits';
    if (/\b(welcome|swagat)\b/.test(t)) return 'onboarding';
    return undefined;
  };
  return {
    steps: r.steps.map((st) => (st.action !== 'messages.remind' ? st : {
      action: 'messages.whatsapp',
      params: { members: st.params.members, kind: about(st), text: st.params.text || undefined, topic: st.params.topic || undefined, language },
    })),
  };
}

/** Noun lists like "revenue, attendance and pending payments" become one read each. */
function splitTopics(o, env, opts) {
  const parts = o.split(/\s*(?:,|\band\b|&)\s*/i).filter((x) => x && x.trim());
  if (parts.length < 2) return null;
  const all = [];
  const range = parseRange(o.toLowerCase(), env.today);
  for (const p of parts) {
    const r = parseClause(p, env, opts);
    if (!r?.steps) return null;
    for (const s of r.steps) {
      if (range && s.params && 'range' in s.params && !s.params.range) s.params.range = range;
      all.push(s);
    }
  }
  return all;
}

const YES = /^(yes|yeah|yep|yup|ya|sure|ok|okay|confirm|confirmed|do it|go ahead|go on|proceed|please do|correct|right|haan|han|ha|theek hai|send it|send them|done)\b[.! ]*$/i;
const NO = /^(no|nope|nah|cancel|stop|don'?t|do not|never ?mind|abort|forget it|nahi|leave it)\b[.! ]*$/i;
// the bare words, and the way people really say them ("yes please, go
// ahead", "no thanks, not now"): replies.js
export const isYes = (s) => YES.test(String(s || '').trim()) || confirmReply(s) === 'yes';
export const isNo = (s) => NO.test(String(s || '').trim()) || confirmReply(s) === 'no';
export const isWait = (s) => confirmReply(s) === 'wait';

const LEAD_SIT_NOT = /^(?:i|he|she|they|we|you|it|someone|somebody|everyone|nobody|the|a|an|this|that|who|which|what|member|members|client|clients|trainer|he's|she's)(?:\s|$)/i;
const GREET = /^(hi|hello|hey|hii+|good (?:morning|afternoon|evening)|namaste|yo|jarvis|hey jarvis|ok jarvis)[!. ]*$/i;
const THANKS = /^(thanks|thank you|thx|great|perfect|awesome|nice|cool|good job|well done)[!. ]*$/i;

/**
 * Text -> { steps } | { chit } | { unknown } | { unsupported }.
 * env: { today, tz }
 */
const TOLD_WHO = "(everyone|everybody|all(?:\\s+(?:the\\s+|my\\s+|our\\s+)?(?:members|clients))?|the members|them|him|her|(?!me\\b|us\\b|you\\b)[A-Za-z][\\w'-]*(?:\\s+(?!that\\b|to\\b|know\\b)[A-Za-z][\\w'-]*)?)";
const TOLD_TO = '(?:come|pay|renew|bring|call|visit|check|meet|attend|be|clear|join|start|stop|update|reply|confirm|collect|book|contact|get|share|submit|complete|finish|wear|carry|arrive|report|drop|pick|keep|try|not|send|reach|wait|see|talk|speak|follow)';
const TOLD_THAT = new RegExp(`^(\\s*(?:please\\s+|pls\\s+)?)(tell|inform|notify|let|text|message|msg|ping)\\s+${TOLD_WHO}\\s+(know\\s+(?:that\\s+)?|that\\s+|to say\\s+|to(?=\\s+${TOLD_TO}\\b)\\s+)(.{3,})$`, 'i');
// "tell everyone the gym is closed tomorrow": to a whole group, the rest is the message
const TOLD_ALL = /^(\s*(?:please\s+|pls\s+)?)(?:tell|inform|notify)\s+(everyone|everybody|all(?:\s+(?:the\s+|my\s+|our\s+)?(?:members|clients))|all|the members|(?!me\b|us\b|you\b|the\b|my\b|our\b)[A-Za-z][\w'-]*(?:\s+(?!we\b|our\b|the\b|gym\b|there|your\b|you\b|tomorrow\b|today\b)[A-Za-z][\w'-]*)?)\s+(?!(?:who|whose|that|about|to)\b)((?:the gym|gym|we|we're|we are|we've|our|tomorrow|today|there's|there is|there will|classes|from|starting|this|next|happy|your|you have|you can|you've)\b.{3,})$/i;

/** opts.skip(steps): a reading to pass over for the next rule that fits. */
/* A stranger's words for what the rules already do (2026-12-15). The
   local model wrote ten requests for every action, in its own words; these
   are the ways of saying things that fell through or went to the wrong
   action. Each is rewritten to the plain request it means, so every check
   after it is the same. A name is never one of the everyday words. */
const SNM = "([A-Za-z][\\w'-]*(?:\\s+[A-Z][\\w'-]*)?)";
const SNM_NOT = /^(?:i|he|she|they|we|you|it|me|us|him|her|them|someone|somebody|everyone|everybody|nobody|the|a|an|this|that|who|which|what|member|members|client|clients|user|users|trainer|staff|all|any|koi|sab|sabhi|naya|nayi|new|my|our|his|their|your)$/i;
const sok = (w) => w && !SNM_NOT.test(String(w).trim()) && !SNM_NOT.test(String(w).trim().split(/\s+/)[0]);
// a second word that is a joining word is not part of the name ("Aman ne")
const NAME_JOIN = /^(?:ne|ko|ka|ke|ki|se|pe|par|mein|me|liye|aur|ji|bhai|called|phoned|rang|wants|said|is|has|had|was|came|just|from|please|and|the|on|in|with|to|for|who|naam|account|access|login)$/i;
const W = (who) => { const p = String(who).trim().split(/\s+/); return p.length > 1 && NAME_JOIN.test(p[1]) ? p[0] : p.join(' '); };
const NO_REFUND = /\s*(?:[,;—–-]\s*|\band\b\s*|\bbut\b\s*)?(?:(?:but\s+|and\s+)?(?:no|without(?: a| any)?|don'?t (?:give|issue|do)(?: a| any)?)\s+refunds?(?:\s+(?:yet|for now|needed|now))?|refund\s+(?:nahi|mat)(?:\s+(?:dena|karna|do))?|(?:na|koi)\s+(?:koi\s+)?paisa(?:\s+(?:wapas|nahi))?(?:\s+(?:nahi|dena))?)\b/i;
const KEEP_LOG = /\s*(?:[,;—–-]\s*)?(?:(?:but\s+|and\s+|just\s+)?(?:keep|save|retain)\s+(?:the\s+)?(?:payment\s+|payments\s+)?(?:log|record|records|history|data|details)|payment record rakho|data (?:save|rakho)(?:\s+karo)?|(?:don'?t|do not) delete anything|koi data nahi delete karo)\b[.!]*/ig;
const STRANGER = [
  // "what's the number of active users in the gym", "active member total"
  [/^(?:(?:what'?s|what is|tell me|give me|show me|get me|batao)\s+)?(?:the\s+)?(?:total\s+)?(?:number|count|total|headcount)\s+of\s+(?:(active|inactive|frozen|paused|expired|new|current|paying)\s+)?(?:members|users|clients|customers|people|subscribers|athletes|gym members)\b(?:\s+(?:in|at|of)\s+(?:the|my|our)\s+gym)?\s*[?.!]*$/i, (m, st) => `how many ${st && st.toLowerCase() !== 'current' ? `${st.toLowerCase()} ` : ''}members`],
  [/^(?:(?:give me|tell me|show me|what'?s)\s+)?(?:the\s+)?(active|inactive|frozen|total)\s+(?:member|members|user|users|client|clients)\s+(?:total|count|number)\s*(?:,?\s*please)?[?.!]*$/i, (m, st) => `how many ${/total/i.test(st) ? '' : `${st.toLowerCase()} `}members`],
  // "fresh faces", "new kids", "newbies": new members
  [/\b(?:fresh faces|new faces|new kids(?: in the house)?|newbies|new joinees|new joiners|new joinings|new admissions|new sign-?ups|newcomers)\b/ig, 'new members'],
  // "the chase list", "defaulters", "who's behind on fees": what's owed
  [/\b(?:the\s+)?(?:chase list|defaulters?(?: list)?|late payers?(?: list)?|behind on (?:their |the )?(?:payments?|fees|dues))\b/ig, 'pending payments'],
  [/^(?:(?:give|show|get|send)\s+me\s+|(?:let me see|i want)\s+)?(?:the\s+)?pending payments\b(?!.*\b(?:remind|message|msg|send|whatsapp|text|ping|call|tell|notify|sms|bhej|yaad)\w*\b)(?:\s*[,;—–-]+\s*.*)?$/i, 'show pending payments'],
  [/^(?:who(?:'s| is| are)\s+(?:not paying|still not paying|yet to pay)|who hasn'?t paid(?: yet)?)\b(?!.*\b(?:remind|message|msg|send|whatsapp|text|ping|call|tell|notify|sms|bhej|yaad)\w*\b).*$/i, 'who has pending payments'],
  [/^(?:(?:batao|dekho|bolo)[,\s]+)?(?:kis(?:i)?|kaun|kin|jin)\s*(?:ne|logon ne|members ne)?\s+(?:bhi\s+)?(?:abhi tak\s+)?(?:payment|paise|paisa|fees|fee)\s+(?:nahi|nahin|nhi)\s+(?:kiya|ki|diya|di|diye|bhara|bhari|bhare)(?:\s+(?:hai|hain|he))?\b(?!.*\b(?:remind|message|msg|send|whatsapp|text|ping|call|tell|notify|sms|bhej|yaad)\w*\b).*$/i, 'who has pending payments'],
  [/^(?:mere\s+gym\s+mein\s+)?(?:kya\s+)?(?:koi\s+bhi\s+|kisi\s+)?(?:member\s+)?(?:ka\s+)?(?:payment|fees)\s+(?:delay|late|pending|baaki|baki)\s+(?:hai|chal raha hai|ho raha hai)\b(?!.*\b(?:remind|message|msg|send|whatsapp|text|ping|call|tell|notify|sms|bhej|yaad)\w*\b).*$/i, 'who has pending payments'],
  // "shut down Kavya's account", "stop Meera from logging in", "take off Priya's access": no more sign-in
  [new RegExp(`^(?:(?:hey|ok|okay|please|so|sahi hai|bol diya)[,\\s]+)*(?:can you\\s+|could you\\s+|please\\s+)?(?:shut down|switch off|turn off|disable|block|lock|take off|revoke|pause|kill|cut off|close)\\s+${SNM}['’]s?\\s+(?:account|access|login|log-?in|app access|sign-?in|app)\\b(.*)$`, 'i'), (m, who, rest) => (sok(who) ? `deactivate ${W(who)}${rest.replace(KEEP_LOG, '').replace(/^[\s,.;—–-]+|[?.!]+$/g, '') ? `, ${rest.replace(KEEP_LOG, '').replace(/^[\s,.;—–-]+|[?.!]+$/g, '')}` : ''}` : m)],
  [new RegExp(`^(?:(?:hey|ok|okay|please)[,\\s]+)*(?:can you\\s+)?(?:stop|block)\\s+${SNM}\\s+from\\s+(?:logging in|signing in|log(?:ging)? ?in|using the app|coming in|entering)\\b(.*)$`, 'i'), (m, who, rest) => (sok(who) ? `deactivate ${W(who)}` : m)],
  [new RegExp(`^(?:(?:hey|ok|okay|please)[,\\s]+)*(?:can you\\s+)?(?:remove|take)\\s+${SNM}\\s+(?:off|out of|from)\\s+(?:the\\s+)?(?:gym'?s\\s+)?(?:roster|active list|active members|members list|member list|members)\\b(.*)$`, 'i'), (m, who) => (sok(who) ? `deactivate ${W(who)}` : m)],
  [new RegExp(`^(?:(?:sahi hai|bol diya|acha|ok)[,\\s]+)*${SNM}\\s+(?:ka|ke|ki)\\s+(?:account|login|log-?in|access|sign-?in|app)(?:\\s+ko)?\\s+(?:off|band|bandh|block|disable|cancel)\\s+(?:karo|kar do|kardo|kar dijiye)\\b.*$`, 'i'), (m, who) => (sok(who) ? `deactivate ${W(who)}` : m)],
  // "unlock Ravi's account", "bring back Ravi's access", "make Ravi active", "Ravi ko active karo"
  [new RegExp(`^(?:(?:hey|ok|okay|please)[,\\s]+)*(?:can you\\s+|could you\\s+|please\\s+)?(?:bring back|restore|unlock|unblock|re-?enable|enable|turn on|switch on|open up|give back)\\s+${SNM}['’]s?\\s+(?:account|access|login|log-?in|sign-?in|app access)\\b.*$`, 'i'), (m, who) => (sok(who) ? `reactivate ${W(who)}` : m)],
  [new RegExp(`^(?:(?:hey|ok|okay|please)[,\\s]+)*(?:can you\\s+)?make\\s+${SNM}\\s+active(?:\\s+again)?\\b.*$`, 'i'), (m, who) => (sok(who) ? `reactivate ${W(who)}` : m)],
  [new RegExp(`^(?:aaj\\s+)?${SNM}\\s+(?:ko|ka|ke)\\s+(?:phir se\\s+|wapas\\s+|dobara\\s+)?(?:account\\s+|login\\s+|access\\s+)?(?:active|open|chalu|unblock|unlock)\\s+(?:karo|kar do|kardo|kar dijiye)\\b.*$`, 'i'), (m, who) => (sok(who) ? `reactivate ${W(who)}` : m)],
  // "revive the frozen plan for Aarav", "Ravi ka membership freeze hai, use unblock karo"
  [new RegExp(`^(?:(?:hey|ok|okay|please|help me)[,\\s]+)*(?:can you\\s+|help me\\s+)?(?:revive|resume|restart|unblock|unpause|un-?pause|bring back)\\s+(?:the\\s+)?(?:frozen\\s+|paused\\s+)?(?:membership|plan|subscription)\\s+(?:of|for)\\s+${SNM}\\b.*$`, 'i'), (m, who) => (sok(who) ? `unfreeze ${W(who)}` : m)],
  [new RegExp(`^(?:(?:hey|ok|okay|please)[,\\s]+)*(?:can you\\s+)?(?:revive|resume|restart|unblock|unpause|un-?pause)\\s+${SNM}['’]s?\\s+(?:frozen\\s+|paused\\s+)?(?:membership|plan|subscription)\\b.*$`, 'i'), (m, who) => (sok(who) ? `unfreeze ${W(who)}` : m)],
  [new RegExp(`^(?:kya\\s+hum(?:e)?\\s+)?${SNM}\\s+(?:ka|ke|ki)\\s+(?:membership|plan)\\s+(?:freeze|frozen|paused|ruka(?: hua)?)\\s+hai[,\\s]+(?:use|usko|ise|isko|unko)\\s+(?:unblock|unfreeze|chalu|resume|start|wapas chalu)\\s+(?:karo|kar do|kardo)\\b.*$`, 'i'), (m, who) => (sok(who) ? `unfreeze ${W(who)}` : m)],
  [new RegExp(`^(?:kya\\s+hum(?:e)?\\s+)?${SNM}\\s+(?:ka|ke|ki)\\s+(?:membership|plan)(?:\\s+ko)?\\s+(?:unblock|unfreeze|chalu|resume|wapas chalu)\\s+(?:karo|kar do|kardo|kar sakte hain)\\b.*$`, 'i'), (m, who) => (sok(who) ? `unfreeze ${W(who)}` : m)],
  // "can we pause the membership for Sunita?": asked politely, it is the request
  [new RegExp(`^(?:can|could)\\s+(?:we|you)\\s+(?:please\\s+)?(pause|freeze|hold)\\s+(?:the\\s+)?membership\\s+(?:for|of)\\s+${SNM}\\s*[?.!]*$`, 'i'), (m, v, who) => (sok(who) ? `freeze ${W(who)}` : m)],
  // "cancel Suman's gym pass -- keep the payment log", "drop Ravi's membership, no refund"
  [new RegExp(`^(?:(?:hey|ok|okay|please)[,\\s]+)*(?:can you\\s+|could you\\s+)?(?:cancel|drop|end|terminate|scrap|wipe out|wipe|delete|close)\\s+${SNM}['’]s?\\s+(?:membership|plan|subscription|gym pass|pass|package)\\b(.*)$`, 'i'), (m, who, rest) => { if (!sok(who)) return m; const r = rest.replace(NO_REFUND, '').replace(KEEP_LOG, '').replace(/^[\s,.;—–-]+|[?.!]+$/g, '').trim(); return /refund/i.test(r) ? m : `cancel ${W(who)}'s membership${r ? `, ${r}` : ''}`; }],
  [new RegExp(`^${SNM}['’]s\\s+membership\\s*[,;—–-]\\s*(?:just\\s+)?(?:wipe it out|cancel it|end it|drop it|scrap it)\\b(.*)$`, 'i'), (m, who, rest) => { if (!sok(who)) return m; const r = rest.replace(NO_REFUND, '').replace(KEEP_LOG, '').replace(/^[\s,.;—–-]+|[?.!]+$/g, '').trim(); return /refund/i.test(r) ? m : `cancel ${W(who)}'s membership`; }],
  [new RegExp(`^${SNM}\\s+(?:ka|ke|ki)\\s+(?:membership|plan|gym pass|subscription)(?:\\s+ko)?\\s+(?:cancel|delete|khatam|band|bandh)\\s+(?:karo|kar do|kardo|kar dijiye)\\b(.*)$`, 'i'), (m, who, rest) => { if (!sok(who)) return m; const r = rest.replace(NO_REFUND, '').replace(KEEP_LOG, '').replace(/^[\s,.;—–-]+|[?.!]+$/g, '').trim(); return /refund|paisa|payment/i.test(r) ? `cancel ${W(who)}'s membership` : `cancel ${W(who)}'s membership`; }],
  // "sell Sanya's next one", "set up a new membership for Meera, starts right after her old one"
  [new RegExp(`^(?:(?:i need to|let'?s(?: go ahead and)?|please|can you)\\s+)?(?:sell|book|set up|create|start|add)\\s+(?:${SNM}['’]s\\s+next\\s+(?:one|membership|plan|term)|(?:the\\s+)?next\\s+(?:one|membership|plan|term)\\s+(?:for|to)\\s+${SNM}|a\\s+new\\s+membership\\s+for\\s+${SNM}\\s*,?\\s*(?:that\\s+)?(?:starts?|starting)\\s+(?:right\\s+)?after\\b)(.*)$`, 'i'), (m, a, b, c, rest) => { const who = a || b || c; return sok(who) ? `renew ${W(who)}${/\bno payment|not paid|without payment|payment nahi\b/i.test(rest) ? ', not paid yet' : ''}` : m; }],
  [new RegExp(`^${SNM}\\s+(?:ka|ke|ki)(?:\\s+liye)?\\s+next\\s+(?:membership|plan)(?:\\s+ko)?\\s*(?:sell karo|sell kar do|bana do|banao|shuru karo|start karo|karo)?\\b(.*)$`, 'i'), (m, who, rest) => (sok(who) ? `renew ${W(who)}${/payment nahi|no payment/i.test(rest) ? ', not paid yet' : ''}` : m)],
  // "record Raj's ₹4,500 paid", "log a payment for Ravi's dues, show him the receipt"
  [new RegExp(`^(?:quick,?\\s+|ok,?\\s+)?(?:record|log|enter|add|note)\\s+${SNM}['’]s\\s+(₹\\s*[\\d,]+(?:k)?|rs\\.?\\s*[\\d,]+|[\\d,]{3,}(?:k)?)\\s*(?:rupees\\s+)?(?:paid|payment|received)\\b.*$`, 'i'), (m, who, amt) => (sok(who) ? `${W(who)} paid ${amt}` : m)],
  [new RegExp(`^(?:please\\s+)?(?:log|record|enter|add)\\s+(?:a\\s+)?payment\\s+(?:for|from|of)\\s+${SNM}['’]s\\s+(?:dues|balance|fees|bill|gym bill)\\b.*$`, 'i'), (m, who) => (sok(who) ? `record a payment from ${W(who)}` : m)],
  // "New guy in, name is Kavi, got the monthly package, cash paid", "make a
  // member for Arjun -- 6-month membership, paid via UPI", "Raj ne join kiya,
  // 4-month plan, paid": a new member, said with what they took
  [new RegExp(`^(?:(?:hey|ok|okay|please)[,\\s]+)*(?:can you\\s+)?(?:add|register|enrol|enroll|make|create|set up)\\s+${SNM}\\s+as\\s+(?:a\\s+)?new\\s+(?:member|client|customer)\\b(.*)$`, 'i'), (m, who, rest) => (sok(who) ? `new member ${W(who)}${joinRest(rest)}` : m)],
  [new RegExp(`^(?:(?:hey|ok|okay|please)[,\\s]+)*(?:can you\\s+)?(?:make|create|add|set up|open)\\s+(?:a\\s+|an\\s+)?(?:new\\s+)?(?:member|account|entry|profile|admission)\\s+for\\s+${SNM}\\b(.*)$`, 'i'), (m, who, rest) => (sok(who) ? `new member ${W(who)}${joinRest(rest)}` : m)],
  [new RegExp(`^(?:a\\s+)?new\\s+(?:guy|girl|person|lady|man|member|client|joinee|joiner)(?:\\s+(?:in|here|today|just joined|joined))?\\s*[,.;—–-]?\\s*(?:his\\s+|her\\s+|their\\s+)?name(?:'s|\\s+is)\\s+${SNM}\\b(.*)$`, 'i'), (m, who, rest) => (sok(who) ? `new member ${W(who)}${joinRest(rest)}` : m)],
  [new RegExp(`^${SNM}\\s*,?\\s+(?:just\\s+|has\\s+)?joined\\b\\s*[,.;—–-]\\s*(.*\\b(?:plan|package|paid|month|months|upi|cash|card)\\b.*)$`, 'i'), (m, who, rest) => (sok(who) ? `new member ${W(who)}${joinRest(`, ${rest}`)}` : m)],
  [new RegExp(`^${SNM}\\s+ne\\s+(?:join kiya|join kar liya|join kiya hai|gym join kiya)\\b(.*\\b(?:plan|package|paid|mahine|month|upi|cash|card)\\b.*)$`, 'i'), (m, who, rest) => (sok(who) ? `new member ${W(who)}${joinRest(rest)}` : m)],
  [new RegExp(`^${SNM}\\s+(?:ke\\s+liye|ka|ki)\\s+(?:naya|nayi|naye|new)\\s+(?:member|account|entry|profile)\\s+(?:banao|bana do|kholo|khol do|add karo|add kar do|create karo)\\b(.*)$`, 'i'), (m, who, rest) => (sok(who) ? `new member ${W(who)}${joinRest(rest)}` : m)],
  [new RegExp(`^${SNM}\\s+ko\\s+entry\\s+(?:dalo|daalo|daal do|karo|kar do)\\b(.*\\b(?:plan|package|paid|payment|mahine|month)\\b.*)$`, 'i'), (m, who, rest) => (sok(who) ? `new member ${W(who)}${joinRest(rest)}` : m)],
  // "how many members left in the last 6 months", "join and leave stats",
  // "6 mahine mein kitne members ne chhod diya": who stayed and who went
  [/^(?:(?:show|give|get|tell)\s+me\s+)?(?:the\s+)?(?:join(?:ed)?|joins?|joining)\s+(?:and|vs|&)\s+(?:leave|leaves|left|quit|exit|exits|leaving)\s*(?:stats|data|numbers|figures)?\b.*$/i, 'member retention'],
  [/^(?:(?:tell me|batao|show me|give me)[,\s]+)?how many\s+(?:members|people|clients)\s+(?:have\s+)?(?:left|quit|dropped out|dropped off|stopped coming|stopped|cancelled|canceled)(?:\s+the gym)?\s+(?:in|over|during|within)\s+(?:the\s+)?(?:last|past)\s+(?:\d+|one|two|three|six|twelve)\s+(?:months?|weeks?|days?)\b.*$/i, 'member retention'],
  [/^(?:show me|tell me|give me|list)\s+(?:the\s+)?(?:members\s+|people\s+)?who\s+(?:left|quit|dropped out)\s+(?:after|soon after)\s+joining\b.*$/i, 'member retention'],
  [/^(?:give me\s+)?(?:a\s+)?(?:quick\s+)?(?:update|data|numbers|stats)\s+on\s+(?:the\s+)?(?:members|people)\s+who\s+(?:quit|left)\s+(?:or|and)\s+stayed\b.*$/i, 'member retention'],
  [/^(?:get me\s+)?(?:the\s+)?data on how many (?:people|members) stayed (?:or|and) (?:quit|left)\b.*$/i, 'member retention'],
  [/^(?:batao,?\s+|kya\s+)?(?:koi\s+)?(?:\d+|chhe|teen)\s+(?:mahine|months?)\s+(?:mein|me|ke andar)\s+(?:kitne|kitni)\s+(?:members|log|logon)\s+(?:ne\s+)?(?:chhod|chod|chhute|chute|nikal|nikle|leave|quit|gym se nikal)\w*(?:\s+\w+){0,3}\s*[?.!]*$/i, 'member retention'],
  // "conversion stats for enquiries", "drop-off rate from lead to member",
  // "the full pipeline report", "kitne logon ne enquiry mein se membership le li"
  [/^(?:(?:show|give|get|tell)\s+me\s+)?(?:the\s+)?(?:conversion|drop-?off)\s+(?:stats|rate|numbers|data)?\s*(?:for|of|on|from)\s+(?:the\s+)?(?:enquiries|inquiries|leads|enquiry|lead)\b.*$/i, 'lead funnel'],
  [/^(?:(?:show|give|get|tell)\s+me\s+)?(?:what'?s\s+|what is\s+)?(?:the\s+)?(?:drop-?off|conversion)\s+(?:rate\s+)?from\s+(?:a\s+)?(?:lead|enquiry|inquiry)\s+to\s+(?:a\s+)?(?:member|membership|joining)\b.*$/i, 'lead funnel'],
  [/^(?:(?:show|give|get)\s+me\s+)?(?:the\s+)?(?:full\s+|whole\s+)?(?:sales\s+|lead\s+|enquiry\s+)?pipeline\s+(?:report|stats|numbers|summary)\b.*$/i, 'lead funnel'],
  [/^(?:kya\s+)?(?:enquiry|enquiries|inquiry|leads?)\s+(?:ka|ki|ke)\s+conversion\b.*$/i, 'lead funnel'],
  [/^(?:kitne|kitni)\s+(?:aadmi|log|logon|leads?|enquiries)\s+(?:ne\s+)?(?:enquiry|enquiries|leads?)\s+(?:me|mein)\s+se\s+(?:membership|join)\b.*$/i, 'lead funnel'],
  [/^how many (?:of the )?(?:new )?(?:leads|enquiries|inquiries) (?:actually )?(?:joined|converted|signed up|became members)\b.*$/i, 'lead funnel'],
  // "make it so memberships start after full payment", "don't let a membership
  // go live until all dues are cleared", "set the activation rule to after payment"
  [/^(?:(?:can you|please|let'?s)\s+)?(?:make it so|set it (?:up )?so|change it so|update the rule so|set the (?:activation )?rule (?:for new memberships )?(?:to|so)|change the (?:activation )?rule (?:to|so))\s*(?:that\s+)?["“]?(.*)$/i, (m, rest) => {
    const r = rest.toLowerCase();
    if (!/\b(?:membership|memberships|it)\b/.test(r) && !/^after\b/.test(r)) return m;
    if (/\b(?:full(?:y)?(?: amount)?(?: is)? paid|full payment|all (?:the )?dues (?:are )?(?:cleared|paid)|paid in full|fully paid)\b/.test(r)) return 'activate memberships only after full payment';
    if (/\b(?:first payment|first installment|any payment|after payment|after (?:a )?payment|when (?:they|someone) pays?)\b/.test(r)) return 'activate memberships after the first payment';
    if (/\b(?:on creation|when (?:it'?s |it is )?created|right away|immediately|the moment)\b/.test(r)) return 'activate memberships when created';
    return m;
  }],
  [/^(?:what if|can we|could we)\s+(?:a\s+new\s+)?(?:membership|memberships)\s+(?:only\s+)?(?:starts?|activates?|kicks? in|goes? live)\s+(?:only\s+)?after\s+(?:the\s+)?(full|first)\s+payment\b.*$/i, (m, k) => (/full/i.test(k) ? 'activate memberships only after full payment' : 'activate memberships after the first payment')],
  [/^(?:kya\s+hum\s+)?membership\s+ko\s+(?:creation\s+pe\s+nahi,?\s+)?(?:bas\s+|sirf\s+)?(full\s+)?payment\s+ke\s+baad\s+(?:hi\s+)?(?:activate|active|chalu|start)\b.*$/i, (m, f) => (f ? 'activate memberships only after full payment' : 'activate memberships after the first payment')],
  // "this month vs last month", "last month ke comparison mein": side by side
  [/^(?!.*\b(?:monthly report|monthly review|month(?:'s)? report|report for this month|review)\b).*\b(?:this month\s+(?:vs\.?|versus|against|compared (?:to|with))\s+last month|last month\s+(?:vs\.?|versus)\s+this month|(?:compare|comparison|compared)\s+(?:it\s+)?(?:to|with)\s+last month|last month\s+ke\s+(?:saath\s+)?(?:compare|comparison|muqable|mukable)\b(?:\s+(?:me|mein|karo|kar do))?|last month\s+ke\s+(?:double|2x)|last month ke same din)\b.*$/i, 'compare this month with last month'],
  // "how much of the fees are actually paid in full", "cash we've got vs what's still hanging"
  [/^(?:check\s+|tell me\s+)?how much (?:of the )?(?:membership )?(?:fees|money|dues) (?:is|are|has been|have been) (?:actually )?(?:paid|collected)(?: in full)?\b.*$/i, 'collection status'],
  [/^(?:check\s+)?how much (?:cash|money) we'?(?:ve| have)? (?:actually )?(?:got|collected|received)\s+(?:vs\.?|versus|and|against|compared to)\s+what'?s?\s+(?:is\s+)?(?:still\s+)?(?:hanging|pending|due|left|outstanding)\b.*$/i, 'collection status'],
  [/^(?:kitni|kitne)\s+(?:membership|memberships|members)\s+(?:full|fully paid|poori paid)\s+(?:hai|hain)?,?\s+(?:aur\s+)?(?:kitni|kitne)\s+(?:hai\s+)?pending\b.*$/i, 'collection status'],
  // "tell me all the things I can ask you for", "list every single thing you can handle"
  [/^(?:can you\s+)?(?:tell me|show me|list|give me)\s+(?:all|every(?: single)?|everything|each)\s*(?:the\s+)?(?:things?|stuff|tasks?|jobs?|that)?\s*(?:i can ask you(?: for| to do)?|you can (?:do|handle|help with)|you know)\b.*$/i, 'what can you do'],
  // "find me a member with phone 9876543210", "the person with name part 'sai'",
  // "koi member jiska naam mein 'shyam' hai": a search
  [/^(?:who'?s|who is|whose|which member|find|search|look up|get me|show me|give me|batao|kya koi|koi)\b(?!.*\b(?:add|new|register|join\w*|arrived|enquir\w*|lead)\b).*?\b(?:member|person|anyone|someone|client|in the gym)\b.*?\b(?:phone|number|mobile|no\.?)\s*(?:number\s+)?(?:is\s+|of\s+|par\s+|:)?\s*(\+?\d[\d\s-]{8,}\d)\s*[?.!]*$/i, (m, ph) => `find member with phone ${ph.replace(/[\s-]/g, '')}`],
  [/^(?:batao\s+)?(?:koi|kaun)\s+member\s+(?:jo|jiska number)\s+(\+?\d[\d\s-]{8,}\d)\b.*$/i, (m, ph) => `find member with phone ${ph.replace(/[\s-]/g, '')}`],
  [/^(?:give me|find|search|show me|get me|look up|is there|kya koi|kya|koi|dekho|batao|any)\b(?!.*\b(?:add|new|note|message|remind|send)\b).*?\b(?:member|person|anyone|someone|client)\b.*?\b(?:name|naam|email)\b[^'"‘’“”]*['"‘’“”]([A-Za-z][\w .@-]{1,30}?)['"‘’“”]\s*(?:hai|ho)?\s*[?.!]*$/i, (m, q) => `search members for ${q.trim()}`],
  [/^.*\b(?:jiska|jinka|jiske)\s+naam\s+(?:mein|me)\s+['"‘’“”]?([A-Za-z][\w-]{1,30})['"‘’“”]?\s+(?:hai|ho|aata hai)\b.*$/i, (m, q) => `search members for ${q}`],
  // "make it open from 6 AM to 11 PM", "5:30 se 10 PM tak open kar do", "open till 11 PM"
  [/^(?:(?:please|can we|let'?s|change it|change karo|set karo)[,\s]+)*(?:make it|keep it|keep the gym|change the hours so it'?s|set the hours so it'?s|we'?(?:re|ll be)|the gym (?:is|will be)|gym (?:is|will be)|set)?\s*open(?:ed)?\s+(?:from\s+)?(\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?)\s+(?:to|till|until|-|–)\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm|a\.m\.|p\.m\.)?)\b.*$/i, (m, a, b) => `set gym hours ${a} to ${b}`],
  [/^(?:(?:please|can we|let'?s)[,\s]+)*(?:change the hours so (?:it'?s|we'?re)|make it|keep it|keep the gym)\s+open\s+(?:till|until|up to)\s+(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\b.*$/i, (m, b) => `gym closes at ${/\b(?:am|pm)\b/i.test(b) ? b : `${b} pm`}`],
  [/^(?:(?:change karo|set karo|kya hum)[,\s]+)*(\d{1,2}(?::\d{2})?)\s*(?:baje|am|pm|AM|PM)?\s+se\s+(\d{1,2}(?::\d{2})?)\s*(?:baje|am|pm|AM|PM)?\s+tak\s+(?:open|khula|gym open)\b.*$/i, (m, a, b) => `set gym hours ${a} to ${b}`],
  [/^gym\s+(?:ko\s+)?(\d{1,2}(?::\d{2})?\s*(?:am|pm|baje)?)\s+(?:tak|baje tak)\s+(?:close|band)\s+(?:kar do|karo|hoga)\b.*$/i, (m, b) => `gym closes at ${b.replace(/\s*baje/i, '')}${/\b(?:am|pm)\b/i.test(b) ? '' : ' pm'}`],
  // the gym's own website, Instagram, capacity: only the gym has these
  [/^(?:the\s+|our\s+)?website\s*(?:should be|is now|is|to|:|—|–|-)\s*((?:https?:\/\/)?(?:www\.)?[\w-]+\.[\w.\/-]+)\s*[.!]*$/i, (m, v) => `set the gym website to ${v}`],
  [/^(?:the\s+|our\s+)?instagram\s*(?:link|handle|id|page)?\s*(?:should be|is now|is|to|:|—|–|-)?\s*(?:add\s+|set\s+)?(@[\w.]+|(?:https?:\/\/)?(?:www\.)?instagram\.com\/[\w.]+)\s*(?:daal do|daalo|add karo|kar do)?\s*[.!]*$/i, (m, v) => `set gym instagram to ${v}`],
  [/^(?:what'?s the\s+)?(?:max(?:imum)?\s+)?capacity\??\s*(?:,|—|–|-)?\s*(?:set (?:it )?to|make it|change (?:it )?to|to|should be)?\s*(\d{2,4})\s*(?:members|people|log)?\s*(?:karna|karo|kar do)?\b.*$/i, (m, n) => `set gym capacity to ${n}`],
  // "add a lead Aman, wants a personal trainer", "Pooja called from Delhi, said
  // she wants to join group fitness", "a guy from Bhopal came in, wants to lose weight -- log it"
  [new RegExp(`^(?:(?:add|log|save|record)\\s+(?:a\\s+)?(?:new\\s+)?(?:lead|enquiry|inquiry)|(?:a\\s+)?new\\s+(?:lead|enquiry|inquiry))\\s*(?:for|from|named)?\\s+${SNM}\\s*,?\\s+(?:who\\s+)?(?:wants|needs|is looking for|looking for|asked about|asking about)\\s+(.+?)\\s*[.!]*$`, 'i'), (m, who, w) => (sok(who) ? `new enquiry from ${W(who)}, interested in ${leadWant(w)}` : m)],
  [new RegExp(`^(?:(?:what about|bhai|ok|so)[,\\s]+)?(?:a\\s+new\\s+enquiry[?,]\\s+)?(?:a\\s+(?:girl|guy|lady|man|boy)\\s+(?:named|called)\\s+)?${SNM}\\s+(?:called|phoned|rang|came in|walked in|dropped by|visited|messaged)(?:\\s+(?:me|us|today|yesterday))?(?:\\s+from\\s+[A-Z][\\w]+)?\\s*[,.;—–-]?\\s*(?:and\\s+)?(?:said\\s+)?(?:she|he|they)?\\s*(?:'s|is|are)?\\s*(?:wants?|needs?|looking for|interested in)\\s+(?:to\\s+)?(.+?)(?:\\s*[,.;—–-]\\s*(?:log it|save it|add it|record it|note it)(?:\\s+please)?)?\\s*[.!]*$`, 'i'), (m, who, w) => (sok(who) && !/^(?:i|he|she|they|someone|somebody|a|the)$/i.test(who) ? `new enquiry from ${W(who)}, interested in ${leadWant(w)}` : m)],
  [/^(?:can you\s+)?(?:log|save|record|add|note)\s+(?:that|this|it)(?:\s+one)?\s*[?!.,]*\s*(?:please\s*[,.—–-]*\s*)?(?:a|one)\s+(guy|girl|lady|man|boy|person|someone)\s+from\s+([A-Z][\w]+)\s+(?:came in|called|walked in|visited)(?:\s+today)?\s*,?\s*(?:and\s+)?(?:said\s+)?(?:he|she|they)?\s*(?:wants?|needs?|is looking for|interested in)\s+(?:to\s+)?(.+?)\s*[.!]*$/i, (m, g, from, w) => `new enquiry, interested in ${leadWant(w)}`],
  [new RegExp(`^${SNM}\\s+(?:ne\\s+)?(?:[A-Z]\\w+\\s+se\\s+)?(?:call\\s+(?:ki|kiya)(?:\\s+thi|\\s+tha)?|phone\\s+(?:kiya|ki)(?:\\s+tha|\\s+thi)?|ka phone call(?:\\s+record karo)?)(?:\\s+(?:delhi|mumbai|bhopal|[A-Z]\\w+)\\s+se)?\\s*,?\\s*(?:usne\\s+)?(?:kaha|bola|keh liya|kehna tha)?\\s*(?:hai\\s+|ki\\s+)?(.+?)\\s+(?:chahiye|chahta hai|chahti hai|chahte hain|join karna (?:chahta|chahti) (?:hai|hain))\\b.*$`, 'i'), (m, who, w) => (sok(who) ? `new enquiry from ${W(who)}, interested in ${leadWant(w)}` : m)],
  // "who's got the most clients", "koi trainer khali hai": trainers by load
  [/^(?:show me\s+|tell me\s+)?who'?s?\s+(?:has\s+|got\s+)?(?:got\s+)?the\s+(most|least|fewest)\s+clients\b.*$/i, (m, r) => `which trainer has the ${/most/i.test(r) ? 'most' : 'fewest'} clients`],
  [/^(?:batao,?\s+)?(?:koi|kaun sa|kaunsa)\s+trainer\s+(?:khali|free|available)\s+(?:hai|he)\b.*$/i, 'which trainer is free'],
  // "aaj ka attendance kya hai", "who logged in today", "did Aman check in today"
  [/^(?:aaj|today)(?:\s+ka|'s)?\s+attendance\s*(?:kya hai|batao|dikhao|kitna hai|kya he)?\s*[?.!]*$/i, "show today's attendance"],
  [/^who\s+(?:logged in|signed in|checked in|showed up|came in|came)\s+today\s*[?.!]*$/i, "show today's attendance"],
  [new RegExp(`^(?:batao\\s+)?(?:kya\\s+)?(?:did|has)\\s+${SNM}\\s+(?:check(?:ed)?[- ]in|come in|shown up|showed up)(?:\\s+today)?\\s*[?.!]*$`, 'i'), (m, who) => (sok(who) ? `did ${W(who)} come today` : m)],
  [new RegExp(`^(?:batao\\s+)?(?:kya\\s+)?${SNM}\\s+ne\\s+(?:aaj\\s+)?(?:gym\\s+(?:mein|me)\\s+)?(?:check[- ]?in\\s+(?:kiya|kar liya|kar diya)|check\\s+kar\\s+(?:liya|diya)|aa\\s+(?:li|liya|gaya|gayi))\\s*(?:hai|kya)?[?.!]*$`, 'i'), (m, who) => (sok(who) ? `did ${W(who)} come today` : m)],
  // "staff note" on a member is a note; "Sunita ke liye ek note bana do -- '...'"
  [/\bstaff\s+note\b/ig, 'note'],
  [new RegExp(`^(?:batao,?\\s+)?${SNM}\\s+(?:ke|ki|ka)\\s+(?:liye|baare mein|profile (?:mein|par|pe)|profile)\\s+(?:koi\\s+|ek\\s+)?note\\s+(?:daalo|daal do|dalo|bana do|banao|add karo|add kar do|likho|likh do)\\b[\\s?,:—–-]*["“']?(.*?)["”']?\\s*[.!?]*$`, 'i'), (m, who, words) => (sok(who) ? (words ? `add a note to ${W(who)}: ${words}` : `add a note to ${W(who)}`) : m)],
];
/* What comes after "new member Kavi": the plan and payment, said plainly;
   "send the invite" is dropped (adding a member sends it). */
function joinRest(rest) {
  const r = String(rest || '')
    .replace(/\s*(?:[,;—–-]\s*)?(?:and\s+|then\s+|also\s+|just\s+)?(?:send|mail|fire off|trigger|shoot)\s+(?:him|her|them)?\s*(?:the\s+|that\s+|a\s+)?(?:sign-?in\s+|login\s+)?(?:invite|invitation|link|sign-?in link)\b/ig, '')
    .replace(/\s*(?:[,;—–-]\s*)?(?:invite|sign-?in link|link)\s+(?:bhejo|bhej do|bhejao|bhej|send karo)\b/ig, '')
    .replace(/\b(?:got|took|chose|on|with)\s+(?:the\s+|a\s+)?([\w-]+)\s+(?:package|pack)\b/ig, '$1 plan')
    .replace(/\bplan is\s+(\d+)[- ]?months?\b/ig, '$1 month plan')
    .replace(/\b(\d+)-month\b/ig, '$1 month')
    .replace(/\b(\d+)\s+mahine\s+ka\s+plan\b/ig, '$1 month plan')
    .replace(/\b(cash|upi|card)\s+se\s+paid\b/ig, 'paid $1')
    .replace(/\b(?:already paid|full payment(?: done)?|balance zero|paid in full)\b/ig, 'paid')
    .replace(/\b(?:go ahead and\s+)?(?:and\s+)?(?:go ahead)\b/ig, '')
    .replace(/\s+(?:,\s*)+/g, ', ')
    .replace(/^[\s,.;—–-]+|[\s,.;—–-]+$/g, '');
  return r ? `, ${r}` : '';
}

/* What a new enquiry wants, short: "a personal trainer", "to lose weight". */
function leadWant(w) {
  return String(w || '').replace(/\s+(?:mein|me|ke liye|ka|ki)$/i, '').replace(/^(?:to\s+|a\s+|an\s+|the\s+)/i, '').replace(/^join\s+(?:the\s+)?/i, '').replace(/^lose weight$/i, 'weight loss').replace(/\s+(?:session|sessions|class|classes)$/i, (x) => x).replace(/[.!?]+$/, '').trim().slice(0, 40) || 'joining';
}

export function plainSay(text) {
  let s = String(text || '');
  for (const [re, to] of STRANGER) s = s.replace(re, to);
  return s;
}

export function parse(text, env, opts) {
  const o = plainSay(String(text || '').replace(/\s+/g, ' ').trim().replace(/^(?:hey |ok |okay )?jarvis[,:]?\s+/i, ''))
    // "Ayesha walked in to enquire, add it": a new enquiry from Ayesha
    .replace(/^([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)\s+(?:came|walked|dropped)\s+in\s+(?:to\s+(?:enquire|inquire|ask)|asking\s+about\s+(?:the\s+)?(?:membership|joining|plans?|fees|the gym)|for\s+an?\s+(?:enquiry|inquiry))\s*[,.]?\s*(?:please\s+)?(?:add|save|log|note|record)\s+(?:it|that|the\s+(?:lead|enquiry|inquiry)|him|her|them)\b.*$/i, 'add a lead for $1')
    // "Imran's lead went cold, update it": lost or dead is LOST; cold names no stage, so Jarvis asks
    .replace(/^([A-Za-z][\w-]*(?:\s+[A-Za-z][\w-]*)?)(?:['’]s|s)\s+(?:lead|enquiry|inquiry)\s+(?:is|went|has gone|got)\s+(cold|lost|dead)\s*[,.]?\s*(?:please\s+)?(?:upd\w*|mark|change)\s+(?:it|that)\b.*$/i, (m, who, how) => (/cold/i.test(how) ? `update ${who}'s lead` : `mark ${who}'s lead as lost`))
    // "rahul has arrived, mark his attendance": one check-in, not a check-in and a register
    .replace(/^(.+?\s(?:is here|is at the gym|has come(?: in)?|has arrived|has just arrived|just arrived|just came(?: in)?|just walked in|has walked in)(?:\s+now)?)\s*(?:[,.]|\band\b|\bso\b)+\s*(?:please\s+)?(?:can you\s+|could you\s+)?(?:(?:mark|put|add|enter)\s+(?:his|her|their|the)\s+attendance|(?:check|sign)\s+(?:him|her|them)\s+in|mark\s+(?:him|her|them)\s+(?:as\s+)?(?:present|in))(?:\s+for me)?(?:\s+please)?\s*[.!?]*$/i, '$1')
    // "tell Rahul that the gym is closed tomorrow", "let everyone know we
    // open at 7", "message him to come at 6": the words after are the message
    .replace(TOLD_THAT, (m, lead, verb, who, how, words) => {
      if (LEAD_SIT_NOT.test(who.trim()) && !/^(?:everyone|everybody|all|them|him|her)$/i.test(who.trim())) return m;
      // "message rahul that …" already reads as a message, word for word
      if (/^(?:message|msg|text|ping)$/i.test(verb) && !/^to\b/i.test(how)) return m;
      const w = words.replace(/[.!]+$/, '');
      // "tell Rahul his plan ends Friday": a renewal reminder Jarvis writes, with the date
      const own = /\b(?:offer|off|discount|free|%|percent|per cent|new|batch|class|closed|open)\b/i.test(w);
      if (/^(?:tell|inform|notify|let)$/i.test(verb) && !own && /\b(?:his|her|their|your)\s+(?:plan|membership|package|subscription)\b.*\b(?:ends?|ending|ended|expir\w*|is over|runs out)\b|\b(?:needs? to|should|has to|must|to)\s+renew\b|^renew\b/i.test(w)) return `${lead}remind ${who} about plan expiry`;
      if (/^(?:tell|inform|notify|let)$/i.test(verb) && !own && /\b(?:pay|paid|dues?|fees?|balance|owes?|pending amount)\b/i.test(w)) return `${lead}remind ${who} about payment`;
      return `${lead}message ${who} saying ${w}`;
    })
    .replace(TOLD_ALL, (m, lead, who, words) => `${lead}message ${who} saying ${words.replace(/[.!]+$/, '')}`)
    // "what is the expiry date of Rohit", "when is the renewal date for priya": one member's end date
    .replace(/^(?:what(?:'s| is)|when(?:'s| is)|tell me)\s+(?:the\s+)?(?:expiry|end|ending|renewal|due)\s+date\s+(?:of|for)\s+([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)\s*\??$/i, (m, who) => (LEAD_SIT_NOT.test(who) || /^(?:the|my|our|all|everyone|members?|plans?|this|next)\b/i.test(who) ? m : `when does ${who}'s membership expire`))
    // "karan last came when", "rahul aakhri baar kab aaya" (read in English as said)
    .replace(/^([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)\s+(?:last\s+came|came\s+last|last\s+visited|last\s+checked\s+in)\s+(?:when|on which day|which day)\s*\??$/i, (m, who) => (LEAD_SIT_NOT.test(who) ? m : `when did ${who} last come`))
    // "spelling of Karan's name is wrong, it should be Karan Malhotra"
    .replace(/^(?:the\s+)?(?:spelling of\s+([A-Za-z][\w-]*(?:\s+[A-Za-z][\w-]*)?)['’]s\s+name|([A-Za-z][\w-]*(?:\s+[A-Za-z][\w-]*)?)['’]s\s+name(?:\s+spelling)?)\s+(?:is\s+(?:wrong|incorrect|misspelt|misspelled|spelt wrong|spelled wrong)|is\s+not\s+(?:right|correct))\s*[,.]?\s*(?:(?:it\s+)?should\s+be|(?:please\s+)?(?:change|correct|fix|make)\s+it\s+(?:to|as)|correct\s+one\s+is|it'?s)\s+([A-Za-z][\w-]*(?:\s+[A-Za-z][\w-]*){0,2})\s*[.!]*$/i, (m, a, b, to) => `change ${a || b}'s name to ${to}`)
    // "Tanya came for a trial today", "I spoke to Shreya, she'll come for a
    // trial on friday", "Kavya isn't interested anymore, mark her lost": an
    // enquiry moving on (Jarvis finds the enquiry by name, or says there's none)
    .replace(/^(?:(?:so|ok(?:ay)?|acha|listen)[,\s]+)?([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)\s+(?:came|has come|come|is coming|will come|is going to come|wants to come|is here)\s+for\s+(?:a\s+|her\s+|his\s+|the\s+)?(?:free\s+)?trial(?:\s+(?:class|session|workout))?\s*(.*?)\s*[.!]*$/i,
      // "Sanjay will come for a trial tomorrow": a trial, followed up that day
      (m, who, when) => (LEAD_SIT_NOT.test(who) ? m : `mark ${who}'s lead as trial${when && !/^(?:today|now|just now|this morning|this evening)$/i.test(when) && /\b(?:tomorrow|today|monday|tuesday|wednesday|thursday|friday|saturday|sunday|next|on|at|in|this|day after)\b/i.test(when) ? ` follow up ${when}` : ''}`))
    // "how many days are left for Rahul", "how many days does Rahul have left"
    .replace(/^(?:and\s+)?how many days (?:are\s+)?(?:left|remaining|remain)\s+(?:for|in|on)\s+([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)(?:['’]s)?(?:\s+(?:membership|plan|package))?\s*\??$|^(?:and\s+)?how many days (?:does|has)\s+([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)\s+(?:have|got)\s+(?:left|remaining)\s*\??$/i, (m, a, b) => (LEAD_SIT_NOT.test(a || b) ? m : `when does ${a || b}'s membership end`))
    .replace(/^(?:i\s+)?(?:spoke|talked|have spoken|just spoke|called)\s+(?:to\s+|with\s+)?([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)\s*[,.]?\s+(?:and\s+)?(?:she|he|they)(?:'ll|’ll|\s+will|\s+is going to|\s+is gonna|\s+wants to)\s+come\s+for\s+(?:a\s+)?(?:free\s+)?trial(?:\s+(?:class|session))?\s*(.*?)\s*[.!]*$/i, (m, who, when) => (LEAD_SIT_NOT.test(who) ? m : `mark ${who}'s lead as trial${when ? ` follow up ${when}` : ''}`))
    .replace(/^(?:(?:so|ok(?:ay)?|acha|listen)[,\s]+)?([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)\s+(?:is\s*n[o']t|isnt|is no longer|is not|was\s*n[o']t|doesn'?t seem)\s+interested(?:\s+(?:any ?more|now|at all))?(?:\s*(?:[,.]|\band\b|\bso\b)?\s*(?:please\s+)?(?:mark|put|move|set)\s+(?:her|him|them|it|the lead|the enquiry)\s+(?:as\s+|to\s+)?lost)?\s*[.!]*$/i, (m, who) => (LEAD_SIT_NOT.test(who) ? m : `mark ${who}'s lead as lost - not interested`))
    // "add Rahul, put him on the three-month plan, ...": the plan is part of adding him
    .replace(/^((?:please\s+)?(?:add|register|enrol|enroll|onboard)\s+[A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)\s*(?:,|\band\b)\s*(?:then\s+)?(?:put|enrol|enroll|sign|start)\s+(?:him|her|them)\s+(?:up\s+)?(?:on|in|into|for|with)\s+((?:the\s+|a\s+)?[\w-]+(?:\s+[\w-]+)?\s+(?:plan|package))/i, '$1 on $2');
  if (!o) return { unknown: true };
  if (GREET.test(o)) return { chit: 'greeting' };
  if (THANKS.test(o)) return { chit: 'thanks' };
  // a workout template is one request, however many "and"s its exercise list has
  if (/\btemplates?\b/i.test(o)) {
    const tpl = templateRequest(o.toLowerCase().replace(/[’‘]/g, "'"), o);
    if (tpl?.params?.exercises) return { steps: [tpl], unsupported: undefined, partial: false, vague: undefined };
  }
  // "how much does she owe?": the member just talked about, not the whole gym
  if (/^(?:(?:and|so|ok(?:ay)?)[,\s]+)?(?:how much (?:does|did) (?:he|she)|what (?:does|did) (?:he|she)|(?:does|did) (?:he|she))\s+(?:still\s+)?owe\b|^(?:(?:and|so)\s+)?is (?:he|she) (?:still\s+)?(?:owing|due)\b|^(?:(?:and|so)\s+)?(?:how much is|what'?s|what is) (?:his|her) (?:dues?|balance|pending amount|outstanding)\b/i.test(o)) {
    return { steps: [{ action: 'members.profile', params: { member: { ref: true }, focus: 'dues' } }], unsupported: undefined, partial: false, vague: undefined };
  }
  // "check in Amit, Neha and Priya": one check-in each
  const many = o.match(/^(?:please\s+)?(?:check[- ]?in|sign[- ]?in|mark (?:the )?attendance (?:of|for)|mark present|put attendance (?:of|for))\s+(.+?)(?:\s+please)?[.!]*$/i);
  if (many) {
    const names = many[1].split(/\s*,\s*(?:and\s+)?|\s+and\s+|\s*&\s*/).map((x) => x.trim()).filter(Boolean);
    if (names.length >= 2 && names.length <= 10 && names.every((n) => /^[A-Za-z][\w'.-]*(?:\s+[A-Za-z][\w'.-]*)?$/.test(n) && !NOT_A_NEW_NAME.test(n) && !n.split(/\s+/).some((w) => NOT_A_NEW_NAME.test(w)))) {
      return { steps: names.map((name) => ({ action: 'attendance.check_in', params: { member: { name } } })), unsupported: undefined, partial: false, vague: undefined };
    }
  }
  // "ok, record it, cash" right after "how much does Amit owe": what they owe, paid
  const recordIt = o.match(/^(?:(?:ok(?:ay)?|yes|so|then|alright|haan|acha)[,\s]+)*(?:please\s+)?(?:record|log|enter|take|collect|mark|receive)\s+(?:it|that|this|the payment|the dues|the balance|his payment|her payment|their payment|his dues|her dues)(?:\s+(?:as\s+)?(?:paid|received|done))?(?:[,\s]+(?:by|in|via|through|as|paid by|paid in))?[,\s]*([a-z ]+?)?(?:\s+please)?[.!]*$/i);
  if (recordIt) {
    const method = recordIt[1] ? parseMethod(recordIt[1].toLowerCase()) : null;
    if (!recordIt[1] || method) return { steps: [{ action: 'payments.record', params: { member: { ref: true }, amount: null, method: method || null } }], unsupported: undefined, partial: false, vague: undefined };
  }
  const steps = [];
  const unsupported = [];
  let unknown = 0;
  let said = null; // "Ritika is back, take her off hold": who "her" is
  const clauses = []; // what each part became, for the planner to fill gaps
  const parts = splitClauses(o);
  const situations = []; // [where, step]: kept only if nothing else acts on that member
  for (const clause of parts) {
    let r = parseClause(clause, env, opts);
    if (parts.length > 1 && r?.steps?.length === 1 && SITUATION.has(r.steps[0])) {
      situations.push([steps.length, r.steps[0]]);
      said = r.steps[0].params.member?.name || said;
      clauses.push({ text: clause, context: true });
      continue;
    }
    if (r?.steps && r.steps.length === 1 && /\band\b|,/.test(clause) && !/^(members\.add|memberships\.|workflows\.|insights\.|lists\.|messages\.|settings\.branding)/.test(r.steps[0].action)) {
      const topics = splitTopics(clause, env, opts);
      if (topics && topics.length > 1) r = { steps: topics };
    }
    if (r?.steps) {
      if (said) for (const st of r.steps) if (st.params?.member?.ref) st.params = { ...st.params, member: { name: said } };
      steps.push(...r.steps);
      clauses.push({ text: clause, steps: r.steps });
    } else if (r?.unsupported) { unsupported.push(r.unsupported); clauses.push({ text: clause, unsupported: true }); } else {
      const who = clause.match(/^\s*([A-Za-z][\w'-]*(?:\s+[A-Za-z][\w'-]*)?)\s+(?:is|has|had|got|was|wants|wanted|left|says|said|called|came|just|will|needs|can't|cannot|won't)\b/i);
      const notName = /^(?:it|this|that|there|everyone|everybody|someone|somebody|nobody|no one|the\b.*|a\b.*|an\b.*|my\b.*|our\b.*|gym|today|he|she|they|we|i|you)$/i;
      const notNameStart = /^(?:which|what|who|whose|how|when|where|why|any|all|every|each|some|no|none|these|those|this|that|members?|clients?|people|guys|trainers?|coach(?:es)?|staff|plans?|payments?|revenue|attendance|leads?|enquir\w*)\b/i;
      if (who && !PRONOUN_ONE.test(who[1]) && !notName.test(who[1].trim()) && !notNameStart.test(who[1].trim())) {
        said = who[1].trim();
        // "Kabir got charged twice": background. "...so return 500 to him":
        // background and a request, which the trained tier may read.
        const asks = new RegExp(`\\b(?:so|please|pls|just|now)?\\s*${VERB}\\b`, 'i').test(clause.slice(who[0].length));
        if (!asks) { clauses.push({ text: clause, context: true }); continue; }
      }
      unknown += 1;
      clauses.push({ text: clause, unknown: true, said });
    }
  }
  for (const [where, st] of situations.reverse()) {
    const who = String(st.params.member?.name || '').toLowerCase();
    // "sneha is back from leave, resume his plan": the same task asked for
    // again -- the request says it, the situation says who
    const same = steps.find((x) => x.action === st.action && !x.params?.member);
    if (same) { same.params = { ...same.params, member: st.params.member }; continue; }
    if (!steps.some((x) => x.params?.member?.ref || String(x.params?.member?.name || '').toLowerCase() === who)) steps.splice(where, 0, st);
  }
  if (!steps.length && unsupported.length) return { unsupported: unsupported[0] };
  if (!steps.length) return { unknown: true };
  // "find everyone with pending payments and show their balances" reads
  // the same thing twice: once is enough.
  let uniq = steps.filter((s, i) => i === 0 || JSON.stringify(s) !== JSON.stringify(steps[i - 1]));
  // "change the timings, open at 6 and close at 10": one setting said in
  // parts is one change with all its parts
  for (const id of ['settings.hours', 'settings.branding']) {
    const all = uniq.filter((s) => s.action === id);
    if (all.length < 2) continue;
    const params = {};
    for (const st of all) for (const [k, v] of Object.entries(st.params || {})) if (v !== null && v !== undefined && params[k] == null) params[k] = v;
    const at = uniq.indexOf(all[0]);
    uniq = uniq.filter((s) => s.action !== id);
    uniq.splice(at, 0, { action: id, params });
  }
  // "ping the guys whose plans end tomorrow about renewing": a reminder
  // with nobody worked out, in a sentence that said who. A model, if one is
  // on, gets a try; without one, Jarvis just asks who.
  const vague = uniq.some((s) => s.action === 'messages.remind' && !Object.keys(s.params?.members || {}).length) && o.trim().split(/\s+/).length > 5;
  const out = { steps: uniq, unsupported: unsupported.length ? unsupported : undefined, partial: unknown > 0, vague: vague || undefined };
  // The parts the rules couldn't read, in order, for the trained tier
  // (not enumerable: callers comparing plans never see it).
  if (unknown > 0) Object.defineProperty(out, 'clauses', { value: clauses, enumerable: false });
  return out;
}

/* ─────────────── slot answers ─────────────── */

/**
 * The owner's answer to "Which plan?", "How did they pay?" etc. Returns the
 * value for that slot, or undefined when the answer doesn't fit.
 */
/* ─────────────── spoken answers ───────────────
   What a microphone gives for "what's their name / number / email?" is
   not what a form gets: "his name is Rahul", "nine eight seven six…",
   "rahul at gmail dot com", or a sentence cut off after "his name is". */

const NAME_LEADIN = /^(?:(?:ok(?:ay)?|so|um+|uh+|er+|well|yeah|yes|right|sure)[,\s]+)*(?:(?:his|her|their|the(?:\s+new)?(?:\s+member'?s)?|member'?s|my)\s+(?:full\s+)?name\s+(?:is|was|will be)\b|(?:full\s+)?name\s+(?:is|was)\b|(?:he|she|they)\s+(?:is|are|'s|'re)\s+(?:called\s+)?|(?:he'?s|she'?s|they'?re|it'?s|its|that'?s|this is|i mean|call (?:him|her|them)|called|it is)\b)\s*/i;
const NOT_A_NAME = /^(?:his|her|their|he|she|they|him|them|it|the|a|an|name|is|um+|uh+|er+|hmm+|wait|hold on|one sec(?:ond)?|i don'?t know|dunno|no idea|not sure|yes|yeah|yep|no|nope|ok(?:ay)?|sure|right|fine|cancel|stop|skip)$/i;
/* Words no name has: "I told you", "listen first", "what did you say" are about the conversation. */
const NEVER_IN_NAME = /\b(?:i|i'm|i've|me|my|mine|you|your|you're|we|us|our|it|its|it's|this|that|these|those|told|tell|telling|said|say|saying|already|listen|listening|hear|heard|answer|repeat|again|completely|then|what|why|how|which|did|didn'?t|do|don'?t|does|was|were|is|are|am|not|please|okay|ok|work|leave|wait|stop|cancel|member|membership|phone|number|email|plan)\b/i;

/** "his name is rahul sharma." -> "Rahul Sharma"; "His name is." -> undefined. */
export function parseSpokenName(text) {
  let n = String(text || '').replace(/[.!?]+\s*$/, '').trim();
  for (let i = 0; i < 3; i += 1) { const next = n.replace(NAME_LEADIN, '').trim(); if (next === n) break; n = next; }
  n = n.split(/\s*[,;]\s*|\s+(?=\+?\d)/)[0];
  n = n.replace(/\s+(?:and|he|she|they|who|from|phone|number|email|mobile)\b.*$/i, '');
  n = n.replace(/[^\p{L}\p{M}\s.'-]/gu, ' ').replace(/\s+/g, ' ').trim();
  n = n.replace(/\s+(?:age|aged)\b.*$/i, '').trim();
  if (n.length < 2 || NOT_A_NAME.test(n) || NEVER_IN_NAME.test(n) || n.split(' ').length > 5) return undefined;
  if (n.split(' ').every((w) => NOT_A_NAME.test(w))) return undefined;
  // Speech gives "rahul sharma": names are written with capitals.
  return n.split(' ').map((w) => (w === w.toLowerCase() ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(' ');
}

const DIGIT_WORD = { zero: '0', oh: '0', o: '0', one: '1', two: '2', three: '3', four: '4', five: '5', six: '6', seven: '7', eight: '8', nine: '9' };
/** "nine eight seven double six…" -> "98766…"; text without spoken digits is returned as it was. */
export function spokenDigits(text) {
  const words = String(text || '').toLowerCase().replace(/[,.-]/g, ' ').split(/\s+/).filter(Boolean);
  let out = '';
  let n = 0;
  for (let i = 0; i < words.length; i += 1) {
    const w = words[i];
    const rep = w === 'double' ? 2 : w === 'triple' ? 3 : 0;
    if (rep && DIGIT_WORD[words[i + 1]] !== undefined) { out += DIGIT_WORD[words[i + 1]].repeat(rep); i += 1; n += 1; continue; }
    if (DIGIT_WORD[w] !== undefined) { out += DIGIT_WORD[w]; n += 1; continue; }
    if (/^\+?\d+$/.test(w)) { out += w; continue; }
  }
  return n >= 3 && out.replace(/\D/g, '').length >= 7 ? out : String(text || '');
}

/** "rahul at gmail dot com" -> "rahul@gmail.com". */
export function spokenEmail(text) {
  const o = String(text || '').trim();
  if (o.includes('@')) return o.replace(/\s*@\s*/g, '@');
  if (!/\b(?:at|at the rate(?: of)?)\b/i.test(o) || !/\bdot\b|\.\w{2,}\b/i.test(o)) return o;
  return o.replace(/\s+at(?: the rate(?: of)?)?\s+/i, '@').replace(/\s+dot\s+/gi, '.').replace(/\s+/g, '');
}

/**
 * A phone number said in pieces ("98375", pause, "37 472"): the digits so
 * far and this answer's together. { phone } when they make a number,
 * { partial } while short of ten digits, null when this answer has none.
 * An answer that is a whole number by itself is taken by itself.
 */
export function phoneInPieces(sofar, text) {
  const words = String(text || '').trim();
  // digits as said: "98375", "nine eight three", "double seven"
  let d = '';
  const ws = words.toLowerCase().replace(/[,.-]/g, ' ').split(/\s+/).filter(Boolean);
  for (let i = 0; i < ws.length; i += 1) {
    const rep = ws[i] === 'double' ? 2 : ws[i] === 'triple' ? 3 : 0;
    if (rep && DIGIT_WORD[ws[i + 1]] !== undefined) { d += DIGIT_WORD[ws[i + 1]].repeat(rep); i += 1; } else if (DIGIT_WORD[ws[i]] !== undefined) d += DIGIT_WORD[ws[i]]; else d += ws[i].replace(/\D/g, '');
  }
  // only an answer that is (nearly) all digits: "99", "nine eight", "98375 37"
  if (!d || words.replace(/\b(?:zero|oh|o|one|two|three|four|five|six|seven|eight|nine|double|triple|and|then)\b/gi, '').replace(/[\d\s+().,-]/g, '').length > 3) return null;
  const all = `${sofar || ''}${d}`;
  if (indianMobileDigits(all)) return { phone: all };
  if (all.replace(/^(?:91|0)/, '').length < 10) return { partial: all };
  return null;
}

/** Ten digits for an Indian mobile, after +91 / 0. null when it isn't that. */
export function indianMobileDigits(phone) {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
  if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
  return d.length === 10 ? d : null;
}

/* "I told you", "I already said": the owner thinks they answered. */
const ALREADY_SAID = /\b(?:i (?:already |just )?(?:told|said|gave|mentioned)(?: (?:you|it|that))?|already (?:told|said|gave)|i said it)\b/i;
/* "listen completely then answer", "wait, let me finish": the owner wasn't done. */
export const LET_ME_FINISH = /^(?:(?:no|arre|please|jarvis|okay|ok)[,\s]+)*(?:(?:first\s+)?(?:listen|lesson|hear me)(?:\s+(?:to me|me|first|completely|fully|properly|out))*(?:\s+(?:and|then)\s+(?:answer|reply|speak|talk))?|let me (?:finish|speak|complete|talk|say it)|don'?t interrupt(?: me)?|wait|hold on|one (?:sec|second|minute|min|moment)|ruko|suno|ek (?:second|minute|min))\b(?:[\s,.!]+(?:okay|ok|please|first|then|and|answer|reply|jarvis|na|yaar|wait|ruko|hold on))*[\s.!?]*$/i;
/*
 * "leave this work", "forget it", "chhodo", "I am saying leave this work,
 * we are going to do something else, send a message to Aman": the owner
 * drops what Jarvis was asking about -- and maybe asks something new.
 * Only the verb alone or with "this/that/it (work/task)": "cancel Rahul's
 * membership" and "stop the morning briefing" are requests, not this.
 */
const DROP_LEAD = String.raw`^(?:(?:no|nahi|arre|listen|look|jarvis|okay|ok|so|please|i am saying|i'm saying|i said|i say)[,\s]+)*`;
// "leave this work", "forget it", "chhodo": complete in themselves -- a new request may follow straight on
const DROP_FULL = new RegExp(`${DROP_LEAD}(?:(?:leave|drop|forget|cancel|stop|scrap|abort|quit)\\s+(?:this|that|it|about it|about that)(?:\\s+(?:work|task|one|thing|request|registration|form|question))?(?:\\s+(?:for now|now))?|chh?o(?:d|r)(?:o|do|\\s+do)|rehne do|rahne do|jaane do|jane do)\\b`, 'i');
// a bare "stop", "cancel", "never mind": alone, or before a new clause ("…, we are going to…")
const DROP_BARE = new RegExp(`${DROP_LEAD}(?:leave|drop|forget|cancel|stop|scrap|abort|quit|never ?mind|not now)(?=\\s*$|\\s*[,.;!]|\\s+(?:and|we|let'?s|lets|i|now|then|so|instead|something|kuch)\\b)`, 'i');
const SOMETHING_ELSE = /^(?:[\s,.!;]*(?:and|so|now|then|instead)?\s*(?:(?:we are|we're|we will|let'?s|lets|i want to|i wanna|i'll|i will)\s+(?:going to\s+|gonna\s+)?)?(?:do\s+)?(?:something|kuch)\s+(?:else|aur(?:\s+karte\s+hain)?)\b)?[\s,.!;]*/i;
/** { rest } when the owner drops the current task; rest is any new request after it. */
export function dropTask(text) {
  const t = String(text || '').trim();
  const m = t.match(DROP_FULL) || t.match(DROP_BARE);
  if (!m) return null;
  let rest = t.slice(m[0].length);
  // "cancel this membership", "stop that reminder": a request about a thing, not a drop
  if (/^\s+(?:membership|memberships|plan|payment|subscription|package|reminder|reminders|message|messages|booking|class|session|freeze|renewal|invoice|campaign|briefing|follow-?ups?)\b/i.test(rest)) return null;
  rest = rest.replace(SOMETHING_ELSE, '').trim();
  return { rest };
}

const DONT_KNOW = /\b(?:don'?t|do not|didn'?t|did not|doesn'?t|does not|can'?t|cannot)\s+(?:know|have|remember|recall|got)\b|\bno idea\b|\bnot sure\b|\bdunno\b|\bskip\b|\bno (?:email|e-mail|phone|number|mobile)\b|\bnone\b|\bnot available\b|\bnot given\b/i;
const FILLER = /^(?:yes|yeah|yep|yup|sure|ok|okay|fine|right|alright|hmm+|um+|uh+|er+|go ahead|carry on|continue|haan|ha)(?:[,\s]+(?:yes|yeah|sure|ok|okay|please|go ahead))*[.!?\s]*$/i;
/** "keep it", "that's right": the value Jarvis read back is correct. */
export const KEEP = /^(?:keep(?: it| that| the same| this)?|use (?:it|that|this)(?: anyway)?|(?:that'?s|it'?s|thats|its) (?:right|correct|fine)|correct|same|leave it|as it is)\b/i;

/**
 * When an answer doesn't fit the question: say why and ask again in a way
 * that helps, instead of "Sorry, I didn't get that".
 */
export function retryQuestion(type, answer, question, { options = [], who = 'them' } = {}) {
  const t = String(answer || '').trim();
  const list = options.map((o) => String(o.label || '')).filter(Boolean).map((l, i) => (i && l !== l.toUpperCase() ? l.toLowerCase() : l));
  const choices = list.length > 1 ? `${list.slice(0, -1).join(', ')} or ${list[list.length - 1]}` : '';
  if (ALREADY_SAID.test(t)) return `Sorry, I missed it. ${question}`;
  switch (type) {
    case 'name':
      return /\bname\s+(?:is|was)\s*[.!?]*$/i.test(t) ? `I missed the name itself. ${question}` : `I didn't catch a name there. ${question}`;
    case 'email':
      if (DONT_KNOW.test(t)) return "I need an email: it's how the member signs in to the app, so I can't register them without one. Tell me the email, or say cancel and add them from the front desk later.";
      return `That didn't sound like an email address. Say it like "rahul at gmail dot com". ${question}`;
    case 'phone':
      if (DONT_KNOW.test(t)) return 'A phone number is required for every member. Tell me the number, or say cancel.';
      return `I need the number in digits, like 98765 43210. ${question}`;
    case 'method':
      return FILLER.test(t) ? `Sure, but how was it paid? ${choices || 'Cash, UPI, card, bank transfer, or not paid yet'}?` : `How was it paid? ${choices || 'Cash, UPI, card, bank transfer, or not paid yet'}?`;
    case 'plan': case 'member': case 'trainer':
      return choices ? `I didn't catch which one. ${choices}?` : `I didn't catch which one. ${question}`;
    case 'amount':
      return `I need an amount in rupees, like 1,500. ${question}`;
    case 'day': case 'range':
      return `I didn't catch the date. Try "today", "tomorrow" or "15 March". ${question}`;
    default:
      return FILLER.test(t) ? question : `I didn't catch that. ${question}`;
  }
}

/* Which of the offered choices the owner means, when not by its exact
   label: "the one ending in 4521", "4521 wala", "the second one", "pehla",
   "the monthly one", "Sharma". Only one option may fit; otherwise nothing,
   and the question is asked again. */
const ORDINALS = [/\b(?:first|1st|pehla|pehli|pehle)\b/, /\b(?:second|2nd|dusra|doosra|dusri|two)\b/, /\b(?:third|3rd|teesra|tisra|teesri|three)\b/, /\b(?:fourth|4th|chautha|four)\b/];
export function pickOption(options, text) {
  if (!options?.length) return null;
  const t = String(text || '').toLowerCase().replace(/[’‘]/g, "'");
  const digits = (spokenDigits(t) || t).replace(/\D/g, '');
  if (digits.length >= 3) {
    const hit = options.filter((x) => String(x.hint || x.label || '').replace(/\D/g, '').endsWith(digits.slice(-4)) || String(x.label || '').replace(/\D/g, '').endsWith(digits.slice(-4)));
    if (hit.length === 1) return hit[0];
  }
  const nth = t.match(/\b(?:number|option|no\.?)\s*(\d)\b/);
  if (nth && Number(nth[1]) >= 1 && Number(nth[1]) <= options.length) return options[Number(nth[1]) - 1];
  if (/\b(?:one|wala|wali|option|number|no\.?)\b|^(?:the\s+)?(?:first|second|third|fourth|last|1st|2nd|3rd|4th|pehla|dusra|teesra)\b/.test(t)) {
    if (/\blast\b|\baakhri\b/.test(t)) return options[options.length - 1];
    const k = ORDINALS.findIndex((re) => re.test(t.replace(/\bthe one\b/, '')));
    if (k >= 0 && k < options.length && !/\d/.test(t)) return options[k];
  }
  const words = t.replace(/\b(?:the|one|wala|wali|who|is|on|with|in|plan|member|i mean|that)\b/g, ' ').split(/\s+/).filter((w) => w.length >= 3);
  if (words.length) {
    const hit = options.filter((x) => words.every((w) => String(x.label || '').toLowerCase().includes(w)));
    if (hit.length === 1) return hit[0];
  }
  return null;
}

export function parseSlotValue(type, text, env, { options = [], values = [] } = {}) {
  const o = String(text || '').trim();
  const t = o.toLowerCase();
  const opt = options.find((x) => String(x.value).toLowerCase() === t || String(x.label).toLowerCase() === t) || (['member', 'trainer', 'plan'].includes(type) ? pickOption(options, o) : null);
  switch (type) {
    case 'member': {
      if (PRONOUN_ONE.test(t)) return { ref: true };
      // "cash" or "3 months" said back to "which member?" is another answer, not a name
      if (/^(?:by\s+|in\s+|paid\s+(?:by\s+|in\s+)?)?(?:cash|upi|card|gpay|google pay|paytm|phonepe|bank transfer|online|cheque|neft|imps|yes|no|okay|ok|haan|nahi)$|^(?:for\s+)?(?:\d+|one|two|three|six|twelve)\s+(?:months?|years?|weeks?|days?)$|^\d[\d,]*$/.test(t) && !opt) return undefined;
      if (opt?.id) return { id: String(opt.id), name: String(opt.value) };
      return o.length >= 2 ? { name: opt ? String(opt.value) : o.replace(/^(?:it'?s|its|that'?s|i mean|the one called)\s+/i, '') } : undefined;
    }
    case 'members': {
      if (PRONOUN_MANY.test(t) || PRONOUN_ONE.test(t)) return { ref: true };
      const names = o.split(/\s*(?:,|\band\b|&)\s*/i).map((x) => x.trim()).filter((x) => x.length >= 2);
      return names.length ? { names } : undefined;
    }
    case 'name': return opt ? String(opt.value) : parseSpokenName(o);
    case 'trainer': case 'campaign': return o.length >= 2 ? { name: opt ? String(opt.value) : o } : undefined;
    case 'plan': {
      if (opt) return { name: String(opt.value) };
      // "by UPI" said back to "which plan?" answers a different question
      if (/^(?:by\s+|in\s+|via\s+|paid\s+(?:by\s+|in\s+)?)?(?:cash|upi|card|gpay|google pay|paytm|phonepe|bank transfer|online|cheque|neft|imps)$/.test(t)) return undefined;
      const p = parsePlan(t, o);
      return p || (o.length >= 2 ? { name: o.replace(/\s+plan$/i, '') } : undefined);
    }
    case 'text': return o.length ? o.slice(0, 1500) : undefined;
    case 'int': { const m = t.match(new RegExp(`\\b${NUM}\\b`)); if (!m) return undefined; const n = toInt(m[1]); return /\bweeks?\b/.test(t) ? n * 7 : /\bmonths?\b/.test(t) ? n * 30 : n; }
    case 'amount': return parseAmount(t, { bare: true }) ?? (/^[\d,]+(?:\.\d+)?$/.test(t) ? amt(t) : undefined);
    case 'method': return opt ? String(opt.value) : parseMethod(t) || undefined;
    case 'enum': {
      if (opt) return String(opt.value);
      const hit = values.find((v) => t === String(v).toLowerCase() || t.replace(/\s+/g, '_') === String(v).toLowerCase());
      if (hit) return hit;
      if (values.includes('paused') && /\b(pause|stop|off)\b/.test(t)) return 'paused';
      if (values.includes('active') && /\b(resume|start|on|restart)\b/.test(t)) return 'active';
      if (values.includes('ON_FULL_PAYMENT') && /\bfull/.test(t)) return 'ON_FULL_PAYMENT';
      if (values.includes('ON_ANY_PAYMENT') && /\bany|first|partial/.test(t)) return 'ON_ANY_PAYMENT';
      if (values.includes('ON_CREATE') && /\bcreat|immediate|right away|straight/.test(t)) return 'ON_CREATE';
      return undefined;
    }
    case 'day': return parseDay(t, env.today) || undefined;
    case 'range': return parseRange(t, env.today) || undefined;
    case 'phone': return parsePhone(spokenDigits(o)) || undefined;
    case 'email': { const e = parseEmail(spokenEmail(o)); return e ? e.toLowerCase() : undefined; }
    case 'page': return navTarget(t) || undefined;
    case 'colours': { const c = coloursIn(o).map((x) => x.hex); return c.length ? c : undefined; }
    case 'bool': return /^(yes|yeah|true|y|on)\b/.test(t) ? true : /^(no|false|n|off)\b/.test(t) ? false : undefined;
    default: return undefined;
  }
}

/** Does this answer look like a fresh command rather than a slot value? */
export function looksLikeCommand(text, env) {
  const t = String(text || '').toLowerCase().trim();
  if (t.split(/\s+/).length < 3) return false;
  const r = parse(text, env);
  return !!(r.steps && r.steps.length) || !!r.unsupported;
}
