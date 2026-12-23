// Planning, cheapest and surest first:
//   1. the rules (instant, deterministic), on what was said;
//   2. the rules again on a second reading -- Hinglish and texting
//      shorthand in plain English, or what else the speech recogniser
//      thought it heard (its alternatives);
//   3. the trained tier (intent.js): free, in-process, for wording the
//      rules were not written for -- used only when it is confident, and
//      a write it proposes is always confirmed first;
//   4. a configured model, if any (or always, with JARVIS_LLM_MODE=primary),
//      whose plan is used only if it validates;
//   5. otherwise "did you mean …?" with the closest things Jarvis can do.
// Any model failure falls back to what the rules and the trained tier had.
import { parse, parseRange, parseDay, parseWithin, cutName, toInt, memberFocus, customText, plainSay } from './parser.js';
import { llmAvailable, llmPlan } from './llm.js';
import { getAction } from './registry.js';
import { asksForPage } from './nav.js';
import { normalizeHinglish, looksHinglish } from './hinglish.js';
import { correctTypos, keepNames, fixHeard, allVocab } from './spell.js';
import { smallTalkKind, adviceFor, looksConversational, isCompose } from './talk.js';
import { closingKind } from './replies.js';
import { aboutEverydayLife } from './everyday.js';
import { confirmReply } from './replies.js';
import { guideFor, guideTopic, SPECIFIC } from './appGuide.js';
import { trainedPlan, classify, asksQuestion, asksAbout, ARBITRATE, ARBITRATE_GAP, COMMON } from './intent.js';

// "what about last month?", "and Asha?", "same for Neha", "now for 30 days"
const FOLLOW = /^(?:(?:and|ok|okay|so|now|then|no|sorry|nahi)[,\s]+)?(?:what about|how about|and for|same for|same thing for|do the same for|same but for|now for|and|i meant|i mean)\s+(.+?)[?.!]*$/i;

const BARE_TIME = /^(?:(?:and|ok|okay|so|now|then|what|how)\s+)?((?:for\s+|in\s+|during\s+)?(?:(?:this|last|previous|past|next)\s+(?:week|month|year|\d+\s+days)|today|yesterday|tomorrow|this morning|so far this (?:week|month|year)))[?.!]*$/i;
// "and Neha too", "same for Priya", "Neha bhi": the last change again, for someone else
const TOO = /^(?:(?:and|also|ok|okay|now|then|please)\s+)*(?:(?:do\s+)?(?:the\s+)?same\s+(?:thing\s+)?(?:for|with)\s+([a-z][\w'-]*(?:\s+[a-z][\w'-]*)?)|([a-z][\w'-]*(?:\s+[a-z][\w'-]*)?)\s+(?:too|also|as well|bhi|bhee)|also\s+([a-z][\w'-]*(?:\s+[a-z][\w'-]*)?))(?:\s+please)?[?.!]*$/i;
const MEANT = /^(?:(?:no|nahi|nahin|sorry|oops|arre|wait|not (?:him|her|that one))[,.!\s]+)*(?:i\s+meant|i\s+mean|i\s+said|mera matlab)\s+([a-z][\w'-]*(?:\s+[a-z][\w'-]*)?)(?:\s+(?:not\s+[a-z][\w'-]*(?:\s+[a-z][\w'-]*)?|please))?[?.!]*$/i;
const NOT_WHO = /^(?:me|us|you|it|that|this|them|him|her|everyone|everybody|all|same|the same|thanks|thank you|okay|ok|yes|no|today|tomorrow|now|again|here|there|what|who|how|why|when)$/i;
const CHANGE_TTL_MS = 10 * 60_000;

/**
 * "and Neha too" after "check in Amit": the same change, for Neha. Only
 * a change that took one member, made in the last few minutes; the new
 * member is looked up fresh and the step goes through every check again.
 */
function changeAgain(text, context) {
  const lc = context?.lastChange;
  if (!lc?.action || !lc.params || Date.now() - (lc.at || 0) > CHANGE_TTL_MS) return null;
  if (context?.lastIntent?.at && context.lastIntent.at > lc.at) return null;
  const a = getAction(lc.action);
  if (!a?.slots?.member) return null;
  const s = String(text || '').trim();
  let who = null;
  const m = s.match(TOO);
  if (m) who = m[1] || m[2] || m[3];
  // "and Neha" right after a check-in: the desk, one after another
  if (!who && lc.action === 'attendance.check_in') { const k = s.match(/^and\s+([a-z][\w'-]*(?:\s+[a-z][\w'-]*)?)[?.!]*$/i); if (k) who = k[1]; }
  if (!who || NOT_WHO.test(who.trim())) return null;
  const params = JSON.parse(JSON.stringify(lc.params));
  params.member = { name: who.trim() };
  return { steps: [{ action: a.id, params }] };
}

/**
 * Ask the last question again with one thing changed. Only for reads, and
 * only a slot the action already has; ids are never carried into a new
 * name (the new name is resolved fresh).
 */
export function followUp(text, context, env) {
  const again = changeAgain(text, context);
  if (again) return again;
  const li = context?.lastIntent;
  let m = String(text || '').trim().match(FOLLOW);
  // "this month?" after "today's revenue": the same question for another time
  if (!m && li?.action) m = String(text || '').trim().match(BARE_TIME);
  if (!li?.action || !m) return null;
  const a = getAction(li.action);
  if (!a || a.risk !== 'L1') return null;
  const rest = m[1].trim();
  const t = rest.toLowerCase();
  const slots = a.slots || {};
  const params = JSON.parse(JSON.stringify(li.params || {}));
  const num = t.match(/\b(\d+|[a-z]+)\s+(days?|weeks?|months?)\b/);
  const n = num ? (toInt(num[1]) || null) : null;
  const span = n ? n * (num[2].startsWith('week') ? 7 : num[2].startsWith('month') ? 30 : 1) : null;
  if (slots.range) { const r = parseRange(t, env.today); if (r) return { steps: [{ action: a.id, params: { ...params, range: r } }] }; }
  if (slots.day) { const d = parseDay(t, env.today, { future: a.id !== 'attendance.today' }); if (d) { const p = { ...params, day: d }; delete p.within; return { steps: [{ action: a.id, params: p }] }; } }
  if (slots.within) { const w = parseWithin(t, env.today) ?? span; if (w) { const p = { ...params, within: w }; delete p.day; return { steps: [{ action: a.id, params: p }] }; } }
  if (slots.days && span) return { steps: [{ action: a.id, params: { ...params, days: span } }] };
  const name = cutName(rest);
  if (name && slots.member) return { steps: [{ action: a.id, params: { ...params, member: { name } } }] };
  if (name && slots.trainer) return { steps: [{ action: a.id, params: { ...params, trainer: { name } } }] };
  return null;
}

export function hintsFrom(context) {
  const c = context || {};
  return {
    hasList: !!c.lastList?.items?.length && c.lastRef !== 'member',
    anyList: !!c.lastList?.items?.length,
    listLabel: String(c.lastList?.label || 'members').slice(0, 80),
    listSize: c.lastList?.items?.length || 0,
    hasMember: !!c.lastMember && c.lastRef !== 'list',
    lists: Object.keys(c.lists || {}).slice(0, 6),
    lastAction: c.lastIntent?.action || null,
  };
}

const clean = (r) => !!(r?.steps?.length && !r.unknown && !r.partial);

/**
 * A longer request whose parts the rules read only some of: each unread
 * part goes to the trained tier on its own, in order. Returns the whole
 * plan when every part was read, else null (the request goes on as before).
 */
function gapsFilled(rules, env, log) {
  const steps = [];
  for (const c of rules.clauses) {
    if (c.steps) { steps.push(...c.steps); continue; }
    if (c.context || c.unsupported) continue;
    let t = null;
    try { t = trainedPlan(c.text, env); } catch (e) { log('jarvis_trained_failed', e.message); }
    if (!t?.steps) return null;
    // "Kabir is back, log a visit for him": the name said earlier
    for (const st of t.steps) if (c.said && st.params?.member?.ref) st.params = { ...st.params, member: { name: c.said } };
    steps.push(...t.steps);
  }
  return steps.length ? { steps, brain: 'trained', unsupported: rules.unsupported } : null;
}

const isChange = (id) => { const a = getAction(id); return !!a && a.risk !== 'L1'; };
// "what is creatine?": what a word means (not "what is the deal with Rohit")
const DEFINE = /^(?:what(?:'s| is| are)|whats|define|explain|meaning of)\s+(?:a |an |the )?(?!.*\b(?:with|about|for|of|to|from|in|on|status|deal|up)\b)[a-z][\w-]*(?:\s+[a-z][\w-]*){0,2}\??$/i;
// The trained tier's eight closest actions, handed to the model as a hint
// (JARVIS_LLM_SHORTLIST=0 leaves it out).
export function likelyFor(text) {
  if (process.env.JARVIS_LLM_SHORTLIST === '0') return undefined;
  try {
    const ids = classify(text).ranked.filter((r) => r.label !== 'none').flatMap((r) => r.label.split('>'));
    return [...new Set(ids)].slice(0, 8);
  } catch { return undefined; }
}

/**
 * A rule can fire on the wrong words ("how many people showed up" is not
 * a member count). When the rules planned one read and the trained tier is
 * sure of something else, by a clear gap, the trained tier wins. Never the
 * other way round for writes: a rule's write is never swapped for a read,
 * and a question's read is never swapped for a write.
 */
function arbitrate(text, ruled, env) {
  if (ruled.steps?.length !== 1 || getAction(ruled.steps[0].action)?.risk !== 'L1') return null;
  // The rules read something specific out of the sentence -- what was
  // asked about a member, which end of a ranking: a closer reading than
  // the classifier's, which only knows the topic.
  if (ruled.steps[0].params?.focus || ruled.steps[0].params?.rank) return null;
  if (ruled.steps[0].action === 'nav.open' && asksForPage(text)) return null;
  let k;
  try { k = classify(text); } catch { return null; }
  const top = k.ranked[0];
  const mine = k.ranked.find((x) => x.label === ruled.steps[0].action);
  // an action the classifier has no examples of: it can't judge the rules' read
  if (!mine) return null;
  if (!top || top.label === ruled.steps[0].action || top.score < ARBITRATE || top.score - (mine?.score || 0) < ARBITRATE_GAP) return null;
  if (top.label === 'none') return { unknown: true, none: true, brain: 'trained' };
  // nor is a question's read swapped for a change ("do memberships activate
  // only after full payment?" asks about the setting, it doesn't set it)
  if (asksQuestion(text) && top.label.split('>').some((id) => getAction(id) && getAction(id).risk !== 'L1')) return null;
  const t = trainedPlan(text, env, { read: 0, write: 0, margin: 0 });
  return t?.steps ? { steps: t.steps, brain: 'trained', overruled: ruled.steps[0].action } : null;
}

/**
 * -> { steps, brain, heardAs?, unsupported?, partial?, vague? }
 *  | { chit } | { unknown, suggest?, none? } | { unsupported }
 * `alts`: the speech recogniser's other guesses at what was said.
 */
// Words that start or end a spoken request and mean nothing in it: never
// part of a name ("umm Lakshmi ka profile", "renew Deepika, jarvis").
const JARVIS = 'j[ae]r?v[ie]?[sz]|jarvi[sz]|jarbis|jaavis';
const FILLER_HEAD = new RegExp(`^(?:(?:um+|uh+|hmm+|erm|ok(?:ay)?(?: so)?|so|arre|are yaar|listen|please|pls|(?:hey |ok )?(?:${JARVIS})|hey|yaar|bhai|actually|acha|achha|accha|haan)[,.!]?\\s+)+`, 'i');
const FILLER_TAIL = new RegExp(`(?:[,.]?\\s+(?:please|pls|${JARVIS}|yaar|quickly|for me))+[.!?]*$`, 'i');
// Typed and spoken without the apostrophe: "who hasnt paid" is "who hasn't
// paid", not an unknown word (which the trained tier would take for a name).
const CONTRACTED = /\b(has|have|had|did|does|do|is|are|was|were|could|would|should|must|need)nt\b/gi;
const CONTRACTED_ODD = { cant: "can't", wont: "won't", aint: "ain't", shouldve: "should've" };

// How owners start a request out loud, and nothing of the request: "do one
// thing", "no I am saying", "I want you to", "can you please", "one more
// thing". Measured on the benchmark's own requests, these alone lost up to
// a third of what Jarvis otherwise read right (scratch wrap test, 2026-12-13).
const SHELL_HEAD = new RegExp(`^(?:${[
  'do (?:one|1) (?:thing|kaam)', 'one (?:more |last |other )?thing', 'another thing', 'next thing', 'first thing', 'ek kaam karo', 'ek kaam',
  // "Good morning, Jarvis. Tell me how my gym is doing."
  '(?:good (?:morning|afternoon|evening)|hi|hello|hey|namaste|namaskar)(?:\\s+jarvis)?(?=[,.!]?\\s+(?!(?:there|jarvis|please|quickly|for me|yaar)\\b)\\S+\\s+\\S+\\s+\\S)',
  '(?:no[,.!]?\\s+)*(?:i am saying|i\'m saying|i was saying|i said|i say|i mean|what i (?:am saying|mean|want) is|what i want(?: you to do)? is)',
  // ("and", "also", "now" stay: "and for 30 days" follows up the last question)
  'no no', '(?:so )?basically', 'quickly', 'kindly', 'just', 'suno', 'dekho', 'look', 'see',
  'i (?:want|need|would like|wanted) (?:you|u) to', 'i (?:want|need) (?:you|u)', 'i want', 'i need', 'i would like',
  // a polite request, not a capability question ("can you hear me", "can you explain…" stay as they are)
  '(?:can|could|would|will|can\'t) (?:you|u)(?: please| kindly| just| quickly)*(?!\\s+(?:hear|listen|understand|speak|talk|explain|tell me (?:about|something|a joke|a fact)|suggest|recommend|help|do\\b|write|draft|think|be\\b|remember|learn|sing|feel|see me)\\b)',
].join('|')})[,.!:]?\\s+`, 'i');
const SHELL_TAIL = /(?:[,.]?\s+(?:okay|ok|thanks|thank you|asap|immediately|fast|jaldi|abhi|na|then|and (?:then )?(?:tell|let|update|inform) me(?: know)?(?: (?:when|once|after|if) (?:it'?s|it is|its|you'?re|you are|that'?s|done|you'?ve)(?: (?:done|finished|complete|completed|sent))?)?|and confirm(?: (?:it|to me))?))+[.!?]*$/i;
// "I want …" keeps the rest of a "want": "I want to change the theme" is
// "change the theme", "I want the list of who owes" is "the list of who owes".
// "right now" ends a request but means something in "who is missing right now"
const NOW_TAIL = /[,.]?\s+(?:right )?now[.!?]*$/i;
const WANT_TO = /^(?:i (?:want|need|would like|wanted) to|i wanna|i gotta|i have to|i've to)\s+(?!know\b|see\b|understand\b|learn\b|ask\b)/i;

export function tidyRequest(text) {
  const t = String(text || '').replace(/\s+/g, ' ').trim()
    .replace(CONTRACTED, (m, w) => `${w}n't`)
    .replace(/\b(cant|wont|shouldve)\b/gi, (m) => CONTRACTED_ODD[m.toLowerCase()] || m);
  let out = t;
  for (let i = 0; i < 5; i += 1) {
    const next = out.replace(FILLER_HEAD, '').replace(WANT_TO, '').replace(SHELL_HEAD, '')
      .replace(FILLER_TAIL, (m) => (/[?]$/.test(m) ? '?' : '')).replace(SHELL_TAIL, (m, at, all) => (/\b(?:a|an|my|our|big|quick|small|say|send)\s*$/i.test(all.slice(0, at)) && /^\W*\s*(?:thanks|thank you)\b/i.test(m) ? m : /[?]$/.test(m) ? '?' : ''))
      .replace(/\bmissing\b/i.test(out) ? /$^/ : NOW_TAIL, (m) => (/[?]$/.test(m) ? '?' : '')).trim();
    if (next === out || !next) break;
    out = next;
  }
  return out || t;
}

// "Sneha is travelling, pause her plan", "Imran wants to cancel his plan":
// the person the sentence is about, said first, is who "her" or "his" means.
const SUBJECT = /^([a-z][a-z'-]+)(?: ([a-z][a-z'-]+))?\s+(?:is|has|was|wants|wanna|will|just|came|got|had|needs|left|quit|rejoined|asked)\b/i;
const NOT_A_NAME = /^(?:he|she|they|it|this|that|everyone|everybody|someone|somebody|nobody|anyone|the|my|our|who|whose|what|which|any|all|some|members?|people|clients?|there|here|i|we|you|today|now|gym|attendance|revenue|collection)$/i;
function subjectNamed(text, r) {
  if (r?.steps?.length !== 1) return r;
  const st = r.steps[0];
  const slot = getAction(st.action)?.slots?.member;
  if (!slot || slot.type !== 'member' || (st.params?.member && !st.params.member.ref)) return r;
  const m = String(text).match(SUBJECT);
  if (!m) return r;
  const name = [m[1], m[2]].filter(Boolean).join(' ');
  if (name.split(' ').some((w) => NOT_A_NAME.test(w)) || allVocab(name) || name.split(' ').every((w) => COMMON.has(w.toLowerCase()))) return r;
  // a second word that is a word, not a surname ("Sneha back"): just the first
  const two = m[2] && !COMMON.has(m[2].toLowerCase()) && !allVocab(m[2]) ? name : m[1];
  return { ...r, steps: [{ ...st, params: { ...st.params, member: { name: two } } }] };
}

/* "renew the first one", "send a reminder to the second one", "pehle wale
   ko": a place on the list Jarvis just read out. The name goes in its place
   (so the card says who), and the member's id from that list is kept, so
   two members with one name can't be mixed up. */
const ORD = { first: 0, '1st': 0, pehla: 0, pehle: 0, pehli: 0, second: 1, '2nd': 1, dusra: 1, doosra: 1, dusre: 1, doosre: 1, dusri: 1, third: 2, '3rd': 2, teesra: 2, teesre: 2, teesri: 2, tisra: 2, fourth: 3, '4th': 3, chautha: 3, chauthe: 3, fifth: 4, '5th': 4, last: -1, aakhri: -1, akhri: -1 };
const LIST_PICK = /\b(?:the\s+)?(first|1st|second|2nd|third|3rd|fourth|4th|fifth|5th|last|pehla|pehle|pehli|dusra|doosra|dusre|doosre|dusri|teesra|teesre|teesri|tisra|chautha|chauthe|aakhri|akhri)\s+(?:one|member|person|guy|girl|lady|name|wala|wali|vala|vali|wale|waale|vale)\b/i;
function fromList(text, context) {
  const items = context?.lastList?.items;
  const m = String(text || '').match(LIST_PICK);
  if (!m || !items?.length) return null;
  const k = ORD[m[1].toLowerCase()];
  const i = k < 0 ? items.length - 1 : k;
  const names = items.map((x) => x.name).filter(Boolean);
  if (i >= items.length) return { noted: `That list has only ${items.length}: ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}` : names[0]}. Which one?` };
  const it = items[i];
  if (!it?.name) return null;
  return { text: `${text.slice(0, m.index)}${it.name}${text.slice(m.index + m[0].length)}`, member: it, label: context.lastList.label || '' };
}
function keepListMember(out, pick) {
  if (!pick || !out?.steps?.length) return out;
  const same = (n) => String(n || '').trim().toLowerCase() === pick.member.name.toLowerCase();
  for (const st of out.steps) {
    const p = st.params || {};
    if (p.member?.name && same(p.member.name)) p.member = { id: pick.member.id, name: pick.member.name };
    if (Array.isArray(p.members?.names) && p.members.names.length === 1 && same(p.members.names[0])) {
      p.members = { ids: [{ id: pick.member.id, name: pick.member.name }], names: [pick.member.name] };
      // a reminder to someone off "who owes" is about the payment
      if (st.action === 'messages.remind' && !p.kind && !p.text && !p.topic) {
        p.kind = /\b(?:owe|due|unpaid|pending|pay)/i.test(pick.label) ? 'payment' : /\b(?:end|expir|renew)/i.test(pick.label) ? 'renewal' : p.kind;
      }
    }
  }
  return out;
}
/* "remind her" right after "does Sneha owe anything?": a payment reminder,
   not a blank one; after "when does her plan end?", a renewal one. */
function remindAbout(out, context) {
  const li = context?.lastIntent;
  if (!out?.steps?.length || li?.action !== 'members.profile' || context?.lastRef !== 'member') return out;
  const kind = li.params?.focus === 'dues' ? 'payment' : li.params?.focus === 'end' ? 'renewal' : null;
  if (!kind) return out;
  for (const st of out.steps) {
    const p = st.params || {};
    if (st.action === 'messages.remind' && p.members?.ref && !p.kind && !p.text && !p.topic) p.kind = kind;
  }
  return out;
}

/* "change it to 3500" right after "what's the price of the quarterly
   plan?": "it" is the plan just asked about. */
const PLAN_IT = /\b(?:it|its|that|that one|this one|iska|uska|iski|uski)\b/i;
function planAskedAbout(out, text, context) {
  const heard = context?.lastHeard;
  if (context?.lastIntent?.action !== 'plans.list' || !heard?.text || Date.now() - (heard.at || 0) > 10 * 60_000) return out;
  const h = String(heard.text).toLowerCase();
  const word = h.match(/\b(monthly|quarterly|half[- ]?yearly|annual|yearly)\b/) || h.match(/\bthe\s+([a-z][\w-]*(?:\s+[a-z][\w-]*)?)\s+(?:plan|package)\b/);
  if (!word || /^(?:same|new|old|other|current|cheapest|costliest|best)$/.test(word[1])) return out;
  // "make it 1500": a new price for that plan (on a card, like any guess)
  const price = !out?.steps?.length && String(text || '').trim().match(/^(?:(?:ok(?:ay)?|then|so)[,\s]+)?(?:make|change|set|put|update|raise|increase|reduce|lower)\s+(?:it|its price|the price|that)\s+(?:to\s+)?(?:rs\.?\s*|₹\s*|inr\s*)?(\d[\d,]{1,6})(?:\s*(?:rupees|rs|bucks))?[.!]*$/i);
  if (price) return { steps: [{ action: 'plans.set_price', params: { plan: { name: word[1] }, amount: Number(price[1].replace(/,/g, '')) }, guessed: true }], brain: 'rules' };
  const st = out?.steps?.length === 1 ? out.steps[0] : null;
  if (!st || !/^plans\.(?:set_price|archive|update|rename)$/.test(st.action) || st.params?.plan || !PLAN_IT.test(text)) return out;
  st.params = { ...st.params, plan: { name: word[1] } };
  return out;
}

/* "no, I meant Amith" after "check in Amit": the last request again, for
   the one meant. A change goes on a card; if the last request already
   changed something for someone else, the card says so (and "undo that"
   reverses it -- Jarvis never undoes on its own say-so). */
async function meantInstead(text, opts) {
  const m = String(text || '').trim().match(MEANT);
  const c = opts?.context || {};
  const heard = c.lastHeard;
  if (!m || NOT_WHO.test(m[1].trim()) || !heard?.text || Date.now() - (heard.at || 0) > CHANGE_TTL_MS || MEANT.test(heard.text)) return null;
  const who = m[1].trim();
  if (/^(?:monthly|quarterly|annual|yearly|half|cash|upi|card|bank|gpay|paytm|yesterday|today|tomorrow|last|next|this|that|the|a|an|plan|month|months|week|weeks|day|days|morning|evening|all|everyone|both|none|nobody)\b/i.test(who)) return null;
  const before = await planSaid(heard.text, { ...opts, alts: [] });
  if (!before?.steps?.length) return null;
  let swapped = 0;
  const steps = before.steps.map((st) => {
    const p = JSON.parse(JSON.stringify(st.params || {}));
    if (p.member && !p.member.ref) { p.member = { name: who }; swapped += 1; } else if (Array.isArray(p.members?.names) && p.members.names.length === 1) { p.members = { names: [who] }; swapped += 1; }
    return { action: st.action, params: p, guessed: getAction(st.action)?.risk !== 'L1' ? true : undefined };
  });
  if (!swapped) return null;
  const lc = c.lastChange;
  const extra = lc?.who && lc.at >= (heard.at || 0) - 5000 && !lc.who.toLowerCase().startsWith(who.toLowerCase())
    ? [`The earlier one for ${lc.who} still stands${lc.auditId ? ' -- say "undo that" if it was wrong' : ''}.`] : undefined;
  return { steps, brain: 'rules', extra };
}

/* "he'll come for a trial tomorrow" right after adding Sanjay as an enquiry */
const LEAD_HE = /^(?:(?:ok(?:ay)?|and|so|also)[,\s]+)*(he|she|they)\b(?=(?:'ll|’ll|\s+will|\s+is|\s+are|'s|’s|\s+wants|\s+isn'?t|\s+is not|\s+has|\s+came|\s+joined)\b)/i;
function leadNamed(text, context) {
  const l = context?.lastLead;
  if (!l?.name || !/^leads\./.test(context?.lastAction || '') || Date.now() - (l.at || 0) > CHANGE_TTL_MS) return null;
  const m = String(text || '').match(LEAD_HE);
  return m ? `${text.slice(0, m.index)}${String(text).slice(m.index, m.index + m[0].length).replace(/\b(?:he|she|they)$/i, l.name)}${text.slice(m.index + m[0].length)}` : null;
}

export async function plan(text, opts) {
  const meant = await meantInstead(text, opts);
  if (meant) return meant;
  const lead = leadNamed(tidyRequest(text), opts?.context);
  if (lead) text = lead;
  const pick = fromList(tidyRequest(text), opts?.context);
  if (pick?.noted) return { noted: pick.noted, brain: 'rules' };
  const out = remindAbout(keepListMember(await planSaid(pick?.text || text, opts), pick), opts?.context);
  return planAskedAbout(out, text, opts?.context);
}

async function planSaid(text, opts) {
  // before anything else is read into it
  if (smallTalkKind(text) === 'crisis') return { chit: 'crisis', brain: 'talk' };
  const said = tidyRequest(text);
  // "Yes, proceed" reaching the planner means nothing is waiting for it
  // (a pending Confirm, an offer and a question are all answered first)
  const reply = confirmReply(said);
  if (reply === 'yes') return { noted: "There's nothing waiting for a yes right now. Tell me what you'd like to do.", bare: 'yes', brain: 'rules' };
  // ...and "no no, don't don't send": the verb is the one being refused
  if (reply === 'no' && (!/\b(?:send|renew|extend|freeze|add|remove|delete|cancel|mark|record|assign|remind|message|charge)\b/i.test(said)
    || /\b(?:don'?t|dont|do not)\s+(?:(?:don'?t|dont|do not)\s+)*(?:send|renew|extend|freeze|add|remove|delete|cancel|mark|record|assign|remind|message|charge)\s*(?:it|that|this|anything|them)?\s*[.!]*$/i.test(said))) return { noted: 'Okay.', bare: 'no', brain: 'rules' };
  if (reply === 'wait') return { noted: "Sure, I'm here when you're ready.", brain: 'rules' };
  // "do one thing", "listen", "ek kaam karo" on their own: the owner is about
  // to say what -- not a request Jarvis failed to catch
  if (LEAD_IN.test(said)) return { noted: "Sure, go ahead -- I'm listening.", brain: 'rules' };
  // "send a message to Kiran about their membership -- don't don't do it,
  // cancel it": the owner took it back before it was done
  const back = said.match(TAKE_BACK);
  if (back && back.index > 0 && said.slice(0, back.index).trim()) {
    const own = customText(said);
    if (!own || own.at >= back.index) return { noted: "Okay, I've dropped that. Nothing was changed.", brain: 'rules' };
  }
  const no = await prohibition(said, opts);
  if (no) return no;
  const asked = await shouldIQuestion(said, opts);
  if (asked) return asked;
  return outsideTheGym(said, directly(appNounsAreNotNames(said, focused(said, subjectNamed(said, await planCore(said, opts)), opts?.env))));
}

/* Found 2026-12-13 in the owner's own session (Jarvis mode): "do one thing"
   got "I didn't catch an action in that"; "send a message to Kiran about
   there membership don't don't do it cancel it" asked "Did you mean Karan
   Malhotra?" -- for a message the owner had already called off. */
const LEAD_IN = /^(?:(?:ok|okay|so|and|jarvis|listen|haan|arre|bhai|yaar|hey)[,\s]+)*(?:do one thing|one (?:more )?thing|ek kaam karo|ek kaam kar(?:na|o)?|listen(?: to me)?|suno|sun(?:o)? na|i need (?:you to do )?something|i want you to do something|can you do something(?: for me)?|do me a favou?r|i have a (?:task|job|request|small task)(?: for you)?)[.!?,\s]*$/i;
const TAKE_BACK = /(?:^|[\s,.;!-]+)(?:(?:no|nahi|wait|actually|sorry|arre|okay|ok)[,\s]+)*(?:(?:(?:don'?t|dont|do not)[,\s]+)+(?:do|send|make|run|go ahead with)\s+(?:it|that|this|anything)|never ?mind|forget (?:it|that)|rehne do|rahne do|jaane do|(?:wait[,\s]+)+(?:no[,\s]+)*(?:don'?t|dont|do not|cancel|stop)(?:[,\s]+(?:wait|don'?t|dont|it|that|no))*)(?:[\s,.;!]+(?:(?:cancel|drop|leave|forget|scrap|stop)\s+(?:it|that|this)|never ?mind|please))*[\s.!]*$/i;

/* Parts of the app are never a person's name: "show me the branding" is
   not a member called Branding, "send a broadcast about the diwali offer"
   is not a reminder to Broadcast and Diwali. Found on 2026-12-13 by asking
   for every part of the app in an owner's words. */
const APP_NOUN = /^(?:barbell|branding|brand|theme|logo|colou?rs?|referrals?|loyalty|points?|lockers?|templates?|broadcasts?|announcements?|diwali|holi|eid|christmas|festival|offers?|coupons?|invoices?|receipts?|bills?|billing|subscriptions?|pipeline|crm|tournaments?|workouts?|nutrition|diet|meals?|qr|doors?|crowd|community|feed|reports?|settings|pages?|app|waivers?|concerns?|complaints?|setup|imports?|excel|pdf|sheets?|csv|photos?|measurements?|progress|class(?:es)?|sessions?|tasks?|alarms?|weather|timings?|payouts?|dashboard|insights?|analytics|inbox|alerts?|notifications?|everyone|everybody|all)$/i;
const namesIn = (st) => [st.params?.member?.name, ...(st.params?.members?.names || []), st.params?.trainer?.name, typeof st.params?.lead === 'string' ? st.params.lead : st.params?.lead?.name].filter(Boolean);
/* "Don't renew Rahul's membership", "never deactivate Amit", "Rahul ka
   membership renew mat karna": a prohibition. Before this, each one planned
   the very change it forbids (behind Confirm, but backwards). Now nothing
   is planned and Jarvis says, in the owner's own words, what it won't do.
   Only when the rest would be a change: "don't forget to send it", "don't
   worry", "never mind" are not prohibitions. */
const DONT = /^(?:(?:please|pls|ok|okay|no|nahi|and|but|so|jarvis)[,\s]+)*(?:don'?t|dont|do not|never|no need to|there'?s no need to|you (?:don'?t|do not) (?:need|have) to)\s+(?!forget\b|worry\b|mind\b|let\b)(.+)$/i;
const MAT = /\s+(?:mat|na)(?:\s+(?:karo|karna|kar|kijiye|karein|karna hai|bhejo|bhejna|dena|do|daalo|hatao))?\s*[.!]?$/i;
const ACT_VERB = /^(?:send|remind|message|text|whatsapp|call|renew|extend|freeze|unfreeze|pause|cancel|deactivate|reactivate|remove|delete|add|record|mark|assign|charge|refund|change|update|edit|block|archive|create|invite|check|show|open|tell|email|notify)\b/i;
async function prohibition(said, opts) {
  const m = said.match(DONT);
  const rest = m ? m[1] : MAT.test(said) ? said.replace(MAT, ' kar do') : null;
  if (!rest) return null;
  let r;
  try { r = await planCore(rest, { ...opts, log: () => {} }); } catch { return null; }
  const changes = (r.steps || []).filter((st) => isChange(st.action));
  // with an explicit "don't"/"never", any request counts -- even one Jarvis
  // can't do ("don't send reminders to my members" must never become a
  // reminder to someone called "Don't")
  if (!changes.length && !(m && (r.steps?.length || ACT_VERB.test(rest)))) return null;
  const words = m ? m[1].replace(/[.!?]+$/, '').replace(/\bmy\b/gi, 'your').replace(/\bme\b/gi, 'you') : (getAction(changes[0].action)?.title || 'do that').toLowerCase();
  return { noted: `Okay, I won't ${words}. Nothing was changed.`, brain: 'rules' };
}

/* "Should I renew Rahul's membership?" is asking for advice, not a renewal:
   Rahul's membership is shown so the owner can decide. A "should I" with no
   member in it is left to the advice answers. */
const SHOULD_I = /^(?:(?:so|ok|okay|hmm|jarvis)[,\s]+)*(?:should|shall|must|do) (?:i|we) (?:really\s+)?(?!(?:ask|know|see|check|look)\b)/i;
async function shouldIQuestion(said, opts) {
  if (!SHOULD_I.test(said)) return null;
  // the whole sentence first ("should i freeze rahuls membership" reads
  // Rahul there), then without the "should I"
  const changeIn = async (t) => {
    try { return ((await planCore(t, { ...opts, log: () => {} })).steps || []).find((x) => isChange(x.action) && x.params?.member?.name); } catch { return null; }
  };
  const st = (await changeIn(said)) || (await changeIn(said.replace(SHOULD_I, '').replace(/\?+$/, '')));
  if (!st) return null;
  // lead with what the decision turns on: renewing or extending -> when it
  // ends; a payment or a charge -> what they owe; a trainer -> their trainer
  const FOCUS = { 'memberships.renew': 'end', 'memberships.extend': 'end', 'memberships.freeze': 'end', 'memberships.cancel': 'end', 'payments.record': 'dues', 'payments.charge': 'dues', 'trainers.assign': 'trainer', 'members.update': null };
  const focus = FOCUS[st.action] ?? null;
  return { steps: [{ action: 'members.profile', params: { member: st.params.member, ...(focus ? { focus } : {}) } }], brain: 'rules', asked: true };
}

/* "freeze my account", "turn off the speakers": the owner's own life, not
   the gym. Any plan for it is dropped, and Jarvis says it's outside Gym OS
   (everyday.js says how this was found and what it leaves alone). */
function outsideTheGym(text, r) {
  if (!r?.steps?.length || !aboutEverydayLife(text)) return r;
  // "the chase list" is the gym's money, once said plainly
  const plain = plainSay(text);
  if (plain !== text && !aboutEverydayLife(plain)) return r;
  // the words of a note or a message are the owner's own: "light weights
  // only" on Amit's profile is not about the lights at home
  let rest = String(text);
  for (const st of r.steps) for (const k of ['text', 'reason']) {
    const w = st.params?.[k];
    if (typeof w === 'string' && w.length >= 3) rest = rest.replace(new RegExp(w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'), ' ');
  }
  if (rest !== String(text) && !aboutEverydayLife(rest)) return r;
  return { unknown: true, none: true, brain: r.brain };
}

function appNounsAreNotNames(text, r) {
  if (!r?.steps?.some((st) => namesIn(st).some((n) => String(n).split(/\s+/).some((w) => APP_NOUN.test(w.replace(/'s$/i, '')))))) return r;
  const g = guideTopic(text);
  return g ? { talk: 'guide', guide: g, brain: 'talk' } : { unknown: true, brain: r.brain };
}

/* Words that name a part of the app with no action of its own. A trained
   guess near them is a guess about something else ("send Rahul his
   invoice" is not an app invite, "show the CRM pipeline" is not the expiry
   outlook): it gives way to the guide or a plain "I can't do that yet". */
const SETUP = /^(?:set ?up|setup|connect|configure|integrate|link (?:my|the|a)|export)\b|\bgive (?:my |the |our )?(?:managers?|staff|desk|receptionists?)\w* (?:access|permission)|\b(?:to|in|as|into) (?:an? )?(?:excel|csv|pdf|spreadsheet|google sheets?)\b/;
const FEATURE_WORD = /\b(?:barbell|branding|logo|theme|templates?|broadcast|announce\w*|tournaments?|workouts?|diet|nutrition|meal plans?|photos?|measurements?|pipeline|crm|community|feed|qr|waivers?|health (?:form|declaration)|complaints?|concerns?|payouts?|bank account|invoices?|receipts?|excel|pdf|csv|dark mode)\b/;
const FEATURE_OWN = [[/\b(?:branding|logo|theme)\b/, /^(?:settings\.branding|nav\.open)$/], [/\b(?:pipeline|crm)\b/, /^(?:leads\.|nav\.open$)/], [/\b(?:waivers?|health (?:form|declaration))\b/, /^(?:members\.no_waiver|nav\.open|messages\.)/], [/\b(?:complaints?|concerns?)\b/, /^(?:concerns\.|nav\.open|members\.note|messages\.)/]];
function trainedFitsFeatures(text, steps) {
  const t = String(text).toLowerCase();
  if (!FEATURE_WORD.test(t)) return true;
  const own = FEATURE_OWN.find(([w]) => w.test(t));
  return !!own && steps.every((st) => own[1].test(st.action));
}

// "go to settings, in that go to branding and change the theme to royal and
// white": the owner says how they'd do it by hand. Jarvis does the change
// itself, and its result opens the page -- not three pages first.
function directly(r) {
  const steps = r?.steps;
  if (!steps || steps.length < 2) return r;
  const firstChange = steps.findIndex((st) => isChange(st.action));
  if (firstChange <= 0 || !steps.slice(0, firstChange).every((st) => st.action === 'nav.open')) return r;
  return { ...r, steps: steps.slice(firstChange) };
}

// "How much does Rahul owe?" read by the trained tier or a model is a
// member lookup like any other; the question it asked (`focus`) is what
// the answer leads with, whoever read the request.
function focused(text, r, env) {
  if (r?.steps?.length !== 1 || r.steps[0].action !== 'members.profile' || r.steps[0].params?.focus) return r;
  const st = r.steps[0];
  const name = String(st.params?.member?.name || '').toLowerCase();
  const t = String(looksHinglish(text) ? normalizeHinglish(text) : text).toLowerCase();
  const focus = memberFocus(name ? t.replace(name, ' ') : t);
  if (!focus) return r;
  const params = { ...st.params, focus };
  if (focus === 'paid' && !params.range && env?.today) { const rg = parseRange(t, env.today); if (rg) params.range = rg; }
  return { ...r, steps: [{ ...st, params }] };
}

async function planCore(text, { cfg, env, portal, context, log = () => {}, alts = [] }) {
  // "Thanks for your help, that's all!" is goodbye, not the help page:
  // only when every word is thanks, goodbye or filler (replies.js)
  const closing = closingKind(text);
  if (closing) return { chit: closing, brain: 'talk' };
  // Hinglish is read in English first: the raw words can trip an English
  // rule on the one English word in them ("aaj kitne trainers aaye").
  // A phrase a recogniser mishears ("chicken priya", "spending payments")
  // is read as meant first, and said back.
  let rules;
  let heardFirst;
  let ruledOn = text;
  const heard = fixHeard(text);
  if (heard.changes.length) {
    const p = parse(heard.text, env);
    if (clean(p)) { rules = keepNames(p.steps, heard.changes, text) && p; heardFirst = heard.text; ruledOn = heard.text; }
  }
  // "send a message to Rahul that ... kyunki uska subscription khatam hone
  // wala hai": English up to the owner's own words, which are Hinglish and
  // must go as said -- only the request itself decides the reading
  const own = customText(text);
  // a stranger's wording the parser rewrites ("Ravi ka membership freeze hai,
  // use unblock karo" is "unfreeze Ravi"): that reading first, before the
  // word-by-word Hinglish one loses the shape of the sentence
  const plain = !rules && !own ? plainSay(text) : text;
  if (!rules && plain !== text) {
    const p = parse(plain, env);
    if (clean(p)) { rules = p; ruledOn = plain; }
  }
  if (!rules && looksHinglish(own ? text.slice(0, own.at) : text)) {
    const en = parse(normalizeHinglish(text), env);
    if (clean(en)) { rules = en; ruledOn = normalizeHinglish(text); }
  }
  rules = rules || parse(text, env);
  if (rules.unknown) rules = followUp(text, context, env) || rules;
  // A question is never planned as a change, by the rules either: "how much
  // did we get from renewals" is not a payment from someone called
  // "renewals", "is there space for a new member Pooja" doesn't add her.
  // Only a plan of nothing but changes: in "who owes? remind them" the
  // question has its look-up and the change was asked for. The question is
  // read as one below (the guide, the trained tier, the model); failing
  // those, the change is kept but always waits for Confirm.
  let asked = null;
  // a stranger's request the parser said plainly ("Can we pause the membership
  // for Sunita?", "What about a new enquiry? Pooja called...") is a request
  // put politely: it is kept, but always waits for Confirm
  // -- and so is any change read from a stranger's wording: said unusually,
  // it is shown before it runs, never done at once
  if (ruledOn === plain && plain !== text && rules.steps?.some((st) => isChange(st.action))) {
    rules = { ...rules, steps: rules.steps.map((st) => (isChange(st.action) ? { ...st, guessed: true } : st)) };
  } else if (rules.steps?.length && rules.steps.every((st) => isChange(st.action)) && (asksAbout(text) || (ruledOn !== text && asksAbout(ruledOn)))) {
    asked = rules;
    // first, the look-up the rules find when a change is ruled out (a part
    // of the question is enough: "what happens when a member joins and pays")
    const reads = parse(ruledOn, env, { skip: (steps) => steps.some((st) => isChange(st.action)) });
    rules = reads.steps?.length ? { ...reads, partial: false, clauses: undefined } : { unknown: true };
  }
  let base = { ...rules, brain: 'rules', heardAs: heardFirst };
  // Talk, not a request: small talk and gym-business advice are answered
  // the way a person would, before anything tries to find an action in them.
  if (rules.chit || rules.unknown) {
    const kind = smallTalkKind(text);
    if (kind) return { chit: kind, brain: 'talk' };
  }
  if (rules.chit) return base;
  // "How do I get members to renew?" is a question about running the gym,
  // not "renew" with nobody named. Advice wins unless a person is named.
  const named = ((asked && rules.unknown ? asked : rules).steps || []).some((st) => st.params?.member?.name || st.params?.members?.names?.length || st.params?.name || st.params?.trainer?.name);
  // "How do I add a trainer?", "where do I see revenue?": a question about
  // using the app, answered from the app guide with an offer to go there.
  // Only when nothing definite was understood, or the rules found just a
  // page to open or an action with nobody named ("how do I renew" is not
  // "renew"): a real request still runs.
  // ("how does check in work" reads "check" as a member: a word Jarvis
  // knows is never a name here)
  const reallyNamed = (rules.steps || []).some((st) => [st.params?.member?.name, ...(st.params?.members?.names || []), st.params?.name, st.params?.trainer?.name].some((n) => n && !allVocab(n) && !/^(?:someone|somebody|anyone|anybody|a member|member|a client|client|a person|person|people|them|him|her|everyone|my members?)$/i.test(String(n).trim()) && !/\b(?:kaise|kahan|kaha|kya|kyun|karte|karna|hota|hai|hain|how|what|where)\b/i.test(n)));
  // "how do i add a new mmber": the question read with its typos fixed too
  // (a stranger's wording the parser rewrote into a plain request -- "what's
  // the max capacity? set to 120" -- is that request, not a question)
  const guide = !reallyNamed && !(ruledOn === plain && plain !== text) && (guideFor(text) || (() => { try { const f = correctTypos(text); return f.changes.length ? guideFor(f.text) : null; } catch { return null; } })());
  // "how should I price my plans?" is business advice that mentions a page: advice, unless it asks how to use the app
  // (a Hinglish question is also looked up as read: "gym mein zyada log kaise laaye")
  const hiRead = looksHinglish(text) ? normalizeHinglish(text) : null;
  const adviceOf = (x) => adviceFor(x) || (hiRead && hiRead !== x ? adviceFor(hiRead) : null);
  const advised = adviceOf(text);
  if (guide && advised && !guide.strong && !named) return { talk: 'advice', advice: advised, brain: 'talk' };
  // "what are our gym timngs": a slip the typo reading fixes into a request
  // the rules can do -- that beats the guide's general answer
  const slipFixed = guide && !guide.strong && rules.unknown && (() => { try { const f = correctTypos(text); return f.changes.length && clean(parse(f.text, env)); } catch { return false; } })();
  if (guide && !slipFixed && (rules.unknown || named || guide.strong || (rules.steps || []).every((st) => st.action === 'nav.open' || st.action === 'help.capabilities' || getAction(st.action)?.risk !== 'L1'))) {
    return { talk: 'guide', guide, brain: 'talk' };
  }
  // "set up online payments", "give my manager access to payments", "export
  // payments to excel": how it's done in the app, not the payments list
  if (SETUP.test(String(text).toLowerCase().trim()) && !(rules.steps || []).some((st) => isChange(st.action))) {
    const g = guideTopic(text);
    if (g) return { talk: 'guide', guide: g, brain: 'talk' };
  }
  const advice = adviceOf(text);
  if (advice && !named) return { talk: 'advice', advice, brain: 'talk' };
  // "Write a pep talk for my staff meeting": writing, for the model -- not
  // the staff list because the sentence says "staff".
  const featureGuide = guideTopic(text);
  if (isCompose(text) && !reallyNamed && !rules.unsupported && !(featureGuide && ['workouts', 'nutrition', 'tournaments', 'qr', 'branding', 'plans'].includes(featureGuide.key) && /^(?:make|create|build|set ?up|generate|design|prepare)\b/i.test(String(text).trim()))) return { talk: llmAvailable(cfg) ? 'model' : 'none', brain: 'talk' };
  const primary = cfg.llmMode === 'primary' && llmAvailable(cfg);
  // "show pendng payments" was read as "payments" alone (the payments
  // list): the slip is in the word that decides which list. When the
  // typo-fixed sentence plans a different read, that is what was meant, and
  // Jarvis says what it took the words as. Reads only: a change is never
  // swapped in on a spelling guess.
  if (!primary && !rules.unknown && !rules.partial && !rules.vague && rules.steps?.length && rules.steps.every((st) => !isChange(st.action))) {
    try {
      const f = correctTypos(text);
      const ids = (x) => (x.steps || []).map((st) => st.action).join('>');
      const p = f.changes.length ? parse(f.text, env) : null;
      if (p && clean(p) && p.steps.every((st) => !isChange(st.action)) && ids(p) !== ids(rules)) {
        keepNames(p.steps, f.changes, text);
        return arbitrate(f.text, p, env) || { ...p, brain: 'rules', heardAs: f.text };
      }
    } catch { /* the reading as said stands */ }
  }
  if (!primary && !rules.unknown && !rules.partial && !rules.vague) return arbitrate(text, rules, env) || base;

  // 2. A longer request the rules read only part of: the trained tier
  //    reads the rest, part by part ("renew rahul and log a visit for him").
  if (!primary && rules.partial && rules.clauses) {
    const merged = gapsFilled(rules, env, log);
    if (merged) return merged;
  }

  // 3. Second readings, through the same rules. The English reading of a
  //    sentence only when it looks Hinglish: on plain English it can drop
  //    the words that keep two requests apart.
  //    Then the sentence with its typos and mishearings corrected
  //    ("pendng paymnts", "chicken priya"), said back to the owner.
  const others = alts.map((a) => String(a || '').trim()).filter((a) => a && a !== text).slice(0, 4);
  const typo = (x) => { try { const f = correctTypos(x); return f.changes.length ? f : null; } catch { return null; } };
  const fixed = typo(text);
  if (!primary && (rules.unknown || rules.partial)) {
    const hing = (x) => (looksHinglish(x) ? normalizeHinglish(x) : null);
    const seen = new Set([text.toLowerCase().trim()]);
    const readings = [];
    const add = (r, extra = {}) => { if (r && !seen.has(r)) { seen.add(r); readings.push({ text: r, ...extra }); } };
    add(hing(text));
    if (fixed) add(fixed.text, { changes: fixed.changes, shown: true, said: text });
    for (const o of others) add(o, { shown: true });
    for (const o of others) add(hing(o), { shown: true });
    for (const o of others) { const f = typo(o); if (f) add(f.text, { changes: f.changes, shown: true, said: o }); }
    for (const r of readings) {
      const p = parse(r.text, env);
      if (asked && p.steps?.every((st) => isChange(st.action))) continue;
      if (clean(p)) {
        keepNames(p.steps, r.changes, r.said);
        return arbitrate(r.text, p, env) || { ...p, brain: 'rules', heardAs: r.shown ? r.text : undefined };
      }
      if (rules.unknown && p.unsupported && !p.steps) { rules = p; base = { ...p, brain: 'rules' }; break; }
    }
  }

  // 4. The trained tier: for what the rules could not place at all, or a
  //    reminder whose recipients the rules could not work out.
  let trained = null;
  if (rules.vague && !primary) {
    let t = null;
    try { t = trainedPlan(text, env); } catch { /* */ }
    if (t?.steps?.length > 1) return { steps: t.steps, brain: 'trained' };
  }
  if (rules.unknown) {
    for (const r of [text, ...(fixed ? [fixed.text] : []), ...others]) {
      let t = null;
      try { t = trainedPlan(r, env); } catch (e) { log('jarvis_trained_failed', e.message); }
      if (asked && t?.steps?.some((st) => isChange(st.action))) t = null;
      if (!t) continue;
      if (t.steps && fixed && r === fixed.text) keepNames(t.steps, fixed.changes, text);
      if (t.steps && (!trained?.steps || t.score > trained.score)) trained = { ...t, heard: r };
      else if (!trained) trained = { ...t, heard: r };
    }
    // "what is creatine?" asks what a word means: talk, not a look-up of a
    // member called "Creatine"
    if (trained?.steps?.length === 1 && trained.steps[0].action === 'members.profile' && !trained.steps[0].params?.focus && DEFINE.test(text)) trained = { suggest: trained.suggest };
    if (trained?.steps && !trainedFitsFeatures(text, trained.steps)) trained = { suggest: trained.suggest };
    if (trained?.steps && !primary) {
      return { steps: trained.steps, brain: 'trained', heardAs: trained.heard !== text ? trained.heard : undefined, confidence: Math.round(trained.score * 100) / 100 };
    }
  }
  const fallback = { ...base, suggest: trained?.suggest, none: trained?.none };
  if (asked) {
    // the model, if there is one, may read the question; a change it reads
    // into it is no better than the rules' own
    if (llmAvailable(cfg)) {
      try {
        const steps = await llmPlan(cfg, text, { portal, hints: hintsFrom(context), env, likely: likelyFor(text) });
        if (steps.length && !steps.some((st) => isChange(st.action))) return { steps, brain: `model:${cfg.llmProvider}` };
      } catch (e) { log('jarvis_llm_failed', e.message); }
    }
    return { ...asked, steps: asked.steps.map((st) => ({ ...st, guessed: true })), brain: 'rules', asked: true };
  }

  // A general or opinion question ("what is creatine", "why do people
  // quit gyms") is talk: the local model answers it, if there is one.
  const talky = rules.unknown && !rules.unsupported && looksConversational(text);
  // "what is my barbell bill" is about the app, not a general question
  const appTopic = talky ? guideTopic(text) : null;
  if (appTopic && SPECIFIC.includes(appTopic.key)) return { talk: 'guide', guide: appTopic, brain: 'talk' };
  if (talky) return { talk: llmAvailable(cfg) ? 'model' : 'none', brain: 'talk', suggest: trained?.suggest };
  // Nothing could do it, but it's about a part of the app ("create a
  // tournament", "upload a logo", "who came in through the door"): what that
  // part does and a way there -- sooner and surer than a model's guess.
  // ("trainer stuff" keeps its "did you mean" look-ups: only a part of the
  // app with no action of its own is answered this way when there are some)
  if (rules.unknown && !rules.unsupported && !trained?.steps && !primary) {
    const g = guideTopic(text);
    if (g && (!trained?.suggest?.length || SPECIFIC.includes(g.key))) return { talk: 'guide', guide: g, brain: 'talk' };
  }

  // 5. A model, if one is configured.
  if (!llmAvailable(cfg)) return fallback;
  const ask = primary || rules.unknown || rules.partial || rules.vague;
  if (!ask) return base;
  try {
    const steps = await llmPlan(cfg, text, { portal, hints: hintsFrom(context), env, likely: likelyFor(text) });
    // A question the model could only answer with "open a page" is better talked through.
    if (rules.unknown && steps.length === 1 && steps[0].action === 'nav.open' && /\?$|^(how|why|what|should|can|could|would|is|are|do|does)\b/i.test(text.trim()) && !/\b(page|screen|open|go to|take me|where)\b/i.test(text)) return { talk: 'model', brain: 'talk' };
    // A change the model proposes always waits for Confirm, as one the
    // trained tier guesses does: it is the least sure reader of the three.
    if (steps.length) return { steps: steps.map((st) => (isChange(st.action) ? { ...st, guessed: true } : st)), brain: `model:${cfg.llmProvider}`, unsupported: rules.unsupported };
    if (trained?.steps) return { steps: trained.steps, brain: 'trained' };
    return fallback;
  } catch (e) {
    log('jarvis_llm_failed', e.message);
    if (trained?.steps) return { steps: trained.steps, brain: 'trained' };
    return { ...fallback, brainNote: 'The language model was not reachable, so I used the built-in rules.' };
  }
}
