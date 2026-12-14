/**
 * Changing what is waiting, by voice.
 *
 * A confirmation card is waiting ("Renew Rahul Sharma. Confirm to go ahead.")
 * and the owner says "make it 6 months", "no, not Rahul -- Priya" or "call
 * it Push A instead". Before, that set the card aside and asked again from
 * nothing. Now the words the owner first said are kept with the card, the
 * one thing named is changed, and a fresh card is shown for the new version.
 * Nothing runs from here: the changed request goes through the same checks
 * as any other, and always waits for a yes.
 *
 * The same readers fill a different question's slot: asked "How was it
 * paid?" the owner says "3 months" -- that is the plan, kept, and the
 * question about the payment is asked again.
 *
 * Pure functions: text in, changed params out. No database, no model.
 */
import { getAction } from './registry.js';
import { parsePlan, parseAmount, parseMethod, parseDay, parseEmail, parsePhone, spokenEmail, spokenDigits, remindKind, toInt, parse } from './parser.js';
import { looksHinglish, normalizeHinglish } from './hinglish.js';
import { coloursIn } from './colours.js';

const NUM = '(\\d+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty)';

// "no", "actually", "make it", "change it to", "I meant": the owner is
// correcting, not asking for something new
const LEAD = /^(?:(?:no+|nope|nahi|nahin|na|actually|sorry|wait|arre|oh|um+|uh+|hmm+|okay|ok|jarvis|sir|rather|instead|i mean|i meant|i said|not that|galti se|matlab|(?:yes|yeah|yep|ok|okay|haan|han)\s+(?:but|par|lekin)|but|par|lekin)[,\s.!-]+)*/i;
const CHANGE = /^(?:(?:please\s+)?(?:make|change|switch|set|put|turn)\s+(?:it|that|this|him|her|them|the \w+(?: \w+)?)\s*(?:to|into|as|for|on)?\s+|(?:let'?s|lets)\s+(?:do|make it|go with)\s+|(?:do|go with|use|take)\s+|(?:it'?s|its|it is|it was|that'?s|that was|for)\s+)/i;
const MARKED = /^(?:no+|nope|nahi|nahin|actually|sorry|wait|arre|i mean|i meant|rather|(?:yes|yeah|yep|ok|okay|haan|han)\s+(?:but|par|lekin)|but\b|make (?:it|that)|change (?:it|that|the)|switch|set (?:it|the)|not\b|call it|name it|rename|it'?s|its|it is|it was|let'?s|lets|go with|use)\b|\binstead\b|\brather\b|\bnot\s+[a-z]+\s*[,;]|\bnahi\b/i;
const INSTEAD = /[,\s]+(?:instead|rather|please|pls|then|na|yaar|jarvis|sir)\b[.!?]*$|\s+instead of\s+.+$/i;

const tidy = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const cap = (s) => String(s || '').replace(/(^|\s)([a-z])/g, (_, a, b) => a + b.toUpperCase());
const NAMEISH = /^[A-Za-z][A-Za-z.'-]*(?:\s+[A-Za-z][A-Za-z.'-]*){0,1}$/;
// words that are never a person's name in a correction
const NOT_NAME = /^(?:it|that|this|him|her|them|the|a|an|yes|no|ok|okay|cash|upi|card|gpay|paytm|phonepe|online|bank|transfer|cheque|monthly|quarterly|annual|yearly|weekly|daily|plan|today|tomorrow|yesterday|instead|actually|sorry|wait|please|one|two|three|four|five|six|seven|eight|nine|ten|month|months|year|years|week|weeks|day|days|again|same|later|now|first|last|next|all|everyone|both|none|nothing|something|payment|renewal|reminder|welcome|birthday|message|template|members?|trainers?|thanks|thank|you|problem|never|mind|fine|good|great|cool|right|sure|done|stop|cancel|leave|forget|hold|on|ruko|bas|theek|thik|hai|haan|ji|now|not|wrong|correct|perfect|nice)$/i;

/** "₹1,500", "1500 rupees", "fifteen hundred": an amount, when the action takes one. */
function amountOf(t) {
  const a = parseAmount(t) ?? parseAmount(t, { bare: true });
  if (a != null && a >= 50) return a;
  const m = t.match(/^(?:(?:make|change|set)\s+(?:it|that|the amount)\s+(?:to\s+)?)?(?:rs\.?\s*|₹\s*)?([\d,]{2,7})(?:\s*(?:rs|rupees|rupaye|bucks))?$/);
  if (m) { const n = Number(m[1].replace(/,/g, '')); if (n >= 50 && n <= 1_000_000) return n; }
  return null;
}

/** "cash not UPI", "not UPI, cash": the method that is meant, not the one ruled out. */
function methodOf(t) {
  const kept = t.replace(/\bnot\s+(?:by\s+|in\s+|through\s+)?[a-z]+\b/g, ' ').replace(/\binstead of\s+[a-z]+\b/g, ' ');
  return parseMethod(kept) || null;
}

/** "the gold plan", "6 months", "annual": a plan, when the action takes one. */
function planOf(t, o) {
  const p = parsePlan(t, o);
  if (p && (p.months || p.name)) return p;
  const m = o.match(/\b(?:the\s+)?([A-Za-z][\w+-]*(?:\s+[A-Za-z][\w+-]*)?)\s+(?:plan|package)\b/i);
  if (m && !/^(?:same|current|existing|their|his|her|new|next|that|this|a|the|which|what)$/i.test(m[1])) return { name: tidy(m[1]) };
  return null;
}

/** "15 days", "two weeks": a number of days, when the action takes one. */
function daysOf(t) {
  const m = t.match(new RegExp(`\\b${NUM}\\s+(days?|weeks?)\\b`));
  if (!m) return null;
  const n = toInt(m[1]);
  return n ? n * (m[2].startsWith('week') ? 7 : 1) : null;
}

const capName = (n) => String(n || '').replace(/\b([a-z])/g, (m) => m.toUpperCase());

/** What one changed value is called in the reply. */
function said(slot, v) {
  if (slot === 'plan') return v?.months ? `the plan to ${v.months === 12 ? '1 year' : `${v.months} month${v.months === 1 ? '' : 's'}`}` : `the plan to ${v?.name}`;
  if (slot === 'amount') return `the amount to ₹${Number(v).toLocaleString('en-IN')}`;
  if (slot === 'method') return `the payment to ${{ upi: 'UPI', cash: 'cash', card: 'card', bank: 'bank transfer', bank_transfer: 'bank transfer' }[v] || v}`;
  if (slot === 'member') return `the member to ${capName(v?.name)}`;
  if (slot === 'trainer') return `the trainer to ${capName(v?.name)}`;
  if (slot === 'name') return `the name to ${v}`;
  if (slot === 'days') return `it to ${v} days`;
  if (slot === 'startDate') return `the start date to ${v}`;
  if (slot === 'text') return 'the message';
  if (slot === 'kind') return `it to a ${v} reminder`;
  if (slot === 'reason') return 'the reason';
  if (slot === 'email') return `the email to ${v}`;
  if (slot === 'phone') return `the number to ${v}`;
  if (slot === 'colours') return 'the colours';
  return `the ${slot}`;
}

/**
 * Values in `text` for the empty or named slots of an action: what the
 * words clearly say, nothing guessed. Returns { slot: value }.
 * `only` limits it to the value kinds that can stand alone as an answer.
 */
export function valuesIn(actionId, text, env, { only = null } = {}) {
  const a = getAction(actionId);
  const slots = a?.slots || {};
  const o = tidy(text).replace(/[.!?]+$/, '');
  const t = o.toLowerCase();
  const out = {};
  const has = (k) => slots[k] && (!only || only.includes(k));
  if (has('plan')) { const p = planOf(t, o); if (p) out.plan = p; }
  if (has('days') && !out.plan) { const d = daysOf(t); if (d) out.days = d; }
  if (has('method')) { const m = methodOf(t); if (m) out.method = m; }
  if (has('amount') && !out.plan && !out.days) { const n = amountOf(t); if (n != null) out.amount = n; }
  if (has('startDate') && /\b(?:start|starting|starts|from|begin|beginning)\b/.test(t)) { const d = parseDay(t, env.today, { future: true }); if (d) out.startDate = d; }
  if (has('email')) { const e = parseEmail(spokenEmail(o)); if (e) out.email = e.toLowerCase(); }
  if (has('phone') && !out.amount) { const ph = parsePhone(spokenDigits(o)); if (ph) out.phone = ph; }
  if (has('kind') && /\breminder\b/.test(t)) { const k = remindKind(t); if (k) out.kind = k; }
  // "make it black and gold": the gym's two colours
  if (has('colours')) { const c = coloursIn(o).map((x) => x.hex); if (c.length) out.colours = c; }
  return out;
}

/**
 * The owner's correction to a waiting step. `step` is the step as it was
 * first said ({ action, params }). Returns { params, changed: [phrases] }
 * or null when the words aren't a change to this step.
 */
export function amendStep(text, step, env) {
  const r = amendOnce(text, step, env);
  if (r || !looksHinglish(text)) return r;
  // "nahi, 3 mahine": the same, read in English
  const en = normalizeHinglish(text);
  return en && en !== String(text).toLowerCase() ? amendOnce(en, step, env) : null;
}

function amendOnce(text, step, env) {
  const a = getAction(step?.action);
  if (!a || a.risk === 'L1') return null;
  const slots = a.slots || {};
  const raw = tidy(text);
  if (!raw || raw.length > 160) return null;
  const marked = MARKED.test(raw) || /^[a-z]+\s*,?\s+not\s+[a-z]+$/i.test(raw);
  let o = raw.replace(LEAD, '').replace(INSTEAD, '').replace(/[.!?]+$/, '').trim();
  // "make it …", "change it to …", "it's …": what follows is the new value
  const changeLed = CHANGE.test(o);
  const t0 = o.toLowerCase();
  const params = JSON.parse(JSON.stringify(step.params || {}));
  const changed = [];
  const set = (k, v) => { params[k] = v; changed.push(said(k, v)); };

  // "call it Push A", "name it Leg Day B", "rename it to X"
  if (slots.name && slots.name.type === 'text') {
    const m = o.match(/^(?:(?:call|name|rename)\s+(?:it|that|this|the (?:template|plan|workout))\s+(?:to\s+|as\s+)?|(?:the\s+)?name\s+(?:it\s+)?(?:should be|is|as)\s+|(?:change|make)\s+the name\s+(?:to\s+)?)["“']?(.+?)["”']?$/i);
    if (m && m[1].length <= 60) { set('name', /[A-Z]/.test(m[1]) ? tidy(m[1]) : cap(tidy(m[1]))); return { params, changed }; }
  }
  // "change the message to …", "say … instead", "the message should say …"
  if (slots.text && a.module === 'messages') {
    const m = raw.replace(LEAD, '').match(/^(?:(?:change|make)\s+(?:the\s+)?(?:message|text|words)\s+(?:to\s+)?|(?:the\s+)?(?:message|text)\s+(?:should\s+)?(?:say|read)s?\s+|say\s+)["“']?(.+?)["”']?(?:\s+instead)?[.!]?$/i);
    if (m && m[1].length >= 2) { set('text', m[1].trim()); delete params.kind; delete params.ownWords; delete params.topic; return { params, changed }; }
  }
  // "the reason is …", "because …"
  if (slots.reason) {
    const m = o.match(/^(?:the\s+)?(?:reason(?:\s+is)?|because|since|due to)[:\s]+(.{3,})$/i);
    if (m) { set('reason', m[1].trim().slice(0, 300)); return { params, changed }; }
  }

  // "not Rahul, Priya", "Priya not Rahul": one name for another
  const nameSlots = ['member', 'trainer'].filter((k) => slots[k]);
  const nm = (v) => String(v?.name || '').toLowerCase();
  const swap = (to0, from0) => {
    let from = from0;
    // "priya ko", "neha ji": the name without the Hindi word after it
    const to = String(to0 || '').replace(/\s+(?:ko|ka|ki|ke|ne|se|ji|bhi|ka hai|ko karo)$/i, '');
    if (!to || NOT_NAME.test(to.trim()) || to.trim().split(/\s+/).some((w) => NOT_NAME.test(w))) return null;
    // which one: the slot holding the name ruled out; else the one named
    // last in the request ("assign Rahul to Vikram": the trainer)
    if (from && /^(?:him|her|them|he|she|that|this|that one|this one|that guy|the other one)$/i.test(from.trim())) from = null;
    let slot = from ? nameSlots.find((k) => nm(params[k]).split(/\s+/).some((w) => from.toLowerCase().split(/\s+/).includes(w))) : null;
    if (from && !slot) return null;
    if (!slot) slot = nameSlots.includes('trainer') && a.id.startsWith('trainers.') ? 'trainer' : nameSlots[0];
    set(slot, { name: cap(to.trim()) });
    return { params, changed };
  };
  if (nameSlots.length) {
    const NM = "([a-z][a-z.'-]*(?:\\s+[a-z][a-z.'-]*)?)";
    let m = t0.match(new RegExp(`^not\\s+${NM}\\s*(?:,|;|\\bbut\\b|\\s)\\s*(?:it'?s\\s+|its\\s+|it is\\s+)?${NM}$`, 'i'));
    if (m) return swap(o.slice(o.length - m[2].length), m[1]);
    m = t0.match(new RegExp(`^${NM}\\s*,?\\s+not\\s+${NM}$`, 'i'));
    if (m && !methodOf(t0)) return swap(o.slice(0, m[1].length), m[2]);
  }

  // Only values, nothing else: "6 months", "the quarterly plan", "by card"
  const vals = valuesIn(a.id, o, env);
  const VALUE_WORDS = /\b(?:for|by|in|on|paid|pay|via|through|the|a|an|plan|package|membership|rs|rupees|₹|not|he|she|they|it|was|is|has|have|did|instead|\d[\d,]*|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|months?|years?|weeks?|days?|yearly|monthly|quarterly|annual|half|cash|upi|card|gpay|google pay|paytm|phonepe|bank|transfer|online|cheque|neft|imps)\b/g;
  // ("black and gold" said back to a colours card is only colours)
  const onlyColours = !!vals.colours && Object.keys(vals).length === 1 && t0.split(/\s+/).length <= 6 && !parse(o, env)?.steps?.length;
  const onlyValues = onlyColours || (Object.keys(vals).length && !t0.replace(VALUE_WORDS, ' ').replace(/[,\s]+/g, ''));
  // A whole request for the same thing: "no, renew Priya for 6 months"
  // takes what it says over what the card had.
  const again = marked && !changeLed && !onlyValues ? parse(o, env) : null;
  let one = again?.steps?.length === 1 && !again.unknown ? again.steps[0] : null;
  // "he paid by UPI" while a renewal waits: a value of this card, said as
  // a sentence of its own about the same person
  if (one && one.action !== a.id) {
    const said0 = Object.entries(one.params || {}).filter(([, v]) => v != null && v !== '' && !(v && typeof v === 'object' && (v.ref || !Object.keys(v).length)));
    if (said0.length && said0.every(([k]) => slots[k] && k !== 'member' && k !== 'members')) one = { action: a.id, params: Object.fromEntries(said0) };
  }
  if (one && one.action !== a.id && getAction(one.action)?.risk !== 'L1') return null;
  if (one && one.action === a.id) {
    for (const [k, v] of Object.entries(one.params || {})) {
      if (v == null || v === '' || !slots[k]) continue;
      if (v && typeof v === 'object' && (v.ref || !Object.keys(v).length || v.names?.length === 0)) continue;
      if (JSON.stringify(v) === JSON.stringify(params[k])) continue;
      set(k, v);
    }
    if (one.params?.plan && !one.params?.amount && slots.amount) delete params.amount;
    return changed.length ? { params, changed } : null;
  }
  if (again?.steps?.length && !onlyValues) return null;
  // "no, Priya", "I meant Priya", "make it Priya"
  if (nameSlots.length && (marked || changeLed)) {
    const bare = o.replace(CHANGE, '').trim();
    if (NAMEISH.test(bare) && !Object.keys(valuesIn(a.id, bare, env)).length) return swap(bare, null);
  }

  // The values themselves: "make it 6 months", "1500", "cash not upi"
  if (!Object.keys(vals).length) return null;
  // a bare value ("6 months", "cash") counts only when it is all that was said
  if (!marked && !CHANGE.test(o) && !onlyColours) {
    const rest = t0.replace(/\b(?:for|by|in|on|paid|via|through|the|a|an|plan|membership|rs|rupees|₹|not)\b/g, ' ').replace(/\b(?:\d[\d,]*|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|months?|years?|weeks?|days?|yearly|monthly|quarterly|annual|half|cash|upi|card|gpay|google pay|paytm|phonepe|bank|transfer|online|cheque|neft|imps)\b/g, ' ').trim();
    if (rest) return null;
  }
  for (const [k, v] of Object.entries(vals)) if (JSON.stringify(v) !== JSON.stringify(params[k])) set(k, v);
  // "no, the quarterly plan" when it already is: nothing to change
  if (!changed.length) return { params, changed, same: Object.keys(vals).map((k) => said(k, vals[k]).replace(/^(?:the \w+|it) to /, '')) };
  // a new plan sets its own price, unless the owner said one with it
  if (vals.plan && !vals.amount && slots.amount) delete params.amount;
  return changed.length ? { params, changed } : null;
}
