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
import { parse, parseRange, parseDay, parseWithin, cutName, toInt } from './parser.js';
import { llmAvailable, llmPlan } from './llm.js';
import { getAction } from './registry.js';
import { normalizeHinglish, looksHinglish } from './hinglish.js';
import { correctTypos, keepNames, fixHeard, allVocab } from './spell.js';
import { smallTalkKind, adviceFor, looksConversational } from './talk.js';
import { guideFor } from './appGuide.js';
import { trainedPlan, classify, ARBITRATE, ARBITRATE_GAP } from './intent.js';

// "what about last month?", "and Asha?", "same for Neha", "now for 30 days"
const FOLLOW = /^(?:(?:and|ok|okay|so|now|then)\s+)?(?:what about|how about|and for|same for|same thing for|do the same for|same but for|now for|and)\s+(.+?)[?.!]*$/i;

/**
 * Ask the last question again with one thing changed. Only for reads, and
 * only a slot the action already has; ids are never carried into a new
 * name (the new name is resolved fresh).
 */
export function followUp(text, context, env) {
  const li = context?.lastIntent;
  const m = String(text || '').trim().match(FOLLOW);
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

/**
 * A rule can fire on the wrong words ("how many people showed up" is not
 * a member count). When the rules planned one read and the trained tier is
 * sure of something else, by a clear gap, the trained tier wins. Never the
 * other way round for writes: a rule's write is never swapped for a read.
 */
function arbitrate(text, ruled, env) {
  if (ruled.steps?.length !== 1 || getAction(ruled.steps[0].action)?.risk !== 'L1') return null;
  let k;
  try { k = classify(text); } catch { return null; }
  const top = k.ranked[0];
  const mine = k.ranked.find((x) => x.label === ruled.steps[0].action);
  if (!top || top.label === ruled.steps[0].action || top.score < ARBITRATE || top.score - (mine?.score || 0) < ARBITRATE_GAP) return null;
  if (top.label === 'none') return { unknown: true, none: true, brain: 'trained' };
  const t = trainedPlan(text, env, { read: 0, write: 0, margin: 0 });
  return t?.steps ? { steps: t.steps, brain: 'trained', overruled: ruled.steps[0].action } : null;
}

/**
 * -> { steps, brain, heardAs?, unsupported?, partial?, vague? }
 *  | { chit } | { unknown, suggest?, none? } | { unsupported }
 * `alts`: the speech recogniser's other guesses at what was said.
 */
export async function plan(text, { cfg, env, portal, context, log = () => {}, alts = [] }) {
  // Hinglish is read in English first: the raw words can trip an English
  // rule on the one English word in them ("aaj kitne trainers aaye").
  // A phrase a recogniser mishears ("chicken priya", "spending payments")
  // is read as meant first, and said back.
  let rules;
  let heardFirst;
  const heard = fixHeard(text);
  if (heard.changes.length) {
    const p = parse(heard.text, env);
    if (clean(p)) { rules = keepNames(p.steps, heard.changes) && p; heardFirst = heard.text; }
  }
  if (!rules && looksHinglish(text)) {
    const en = parse(normalizeHinglish(text), env);
    if (clean(en)) rules = en;
  }
  rules = rules || parse(text, env);
  if (rules.unknown) rules = followUp(text, context, env) || rules;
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
  const named = (rules.steps || []).some((st) => st.params?.member?.name || st.params?.members?.names?.length || st.params?.name || st.params?.trainer?.name);
  // "How do I add a trainer?", "where do I see revenue?": a question about
  // using the app, answered from the app guide with an offer to go there.
  // Only when nothing definite was understood, or the rules found just a
  // page to open or an action with nobody named ("how do I renew" is not
  // "renew"): a real request still runs.
  // ("how does check in work" reads "check" as a member: a word Jarvis
  // knows is never a name here)
  const reallyNamed = (rules.steps || []).some((st) => [st.params?.member?.name, ...(st.params?.members?.names || []), st.params?.name, st.params?.trainer?.name].some((n) => n && !allVocab(n) && !/^(?:someone|somebody|anyone|anybody|a member|member|a client|client|a person|person|people|them|him|her|everyone|my members?)$/i.test(String(n).trim())));
  const guide = !reallyNamed && guideFor(text);
  if (guide && (rules.unknown || named || guide.strong || (rules.steps || []).every((st) => st.action === 'nav.open' || st.action === 'help.capabilities' || getAction(st.action)?.risk !== 'L1'))) {
    return { talk: 'guide', guide, brain: 'talk' };
  }
  const advice = adviceFor(text);
  if (advice && !named) return { talk: 'advice', advice, brain: 'talk' };
  const primary = cfg.llmMode === 'primary' && llmAvailable(cfg);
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
    if (fixed) add(fixed.text, { changes: fixed.changes, shown: true });
    for (const o of others) add(o, { shown: true });
    for (const o of others) add(hing(o), { shown: true });
    for (const o of others) { const f = typo(o); if (f) add(f.text, { changes: f.changes, shown: true }); }
    for (const r of readings) {
      const p = parse(r.text, env);
      if (clean(p)) {
        keepNames(p.steps, r.changes);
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
      if (!t) continue;
      if (t.steps && fixed && r === fixed.text) keepNames(t.steps, fixed.changes);
      if (t.steps && (!trained?.steps || t.score > trained.score)) trained = { ...t, heard: r };
      else if (!trained) trained = { ...t, heard: r };
    }
    if (trained?.steps && !primary) {
      return { steps: trained.steps, brain: 'trained', heardAs: trained.heard !== text ? trained.heard : undefined, confidence: Math.round(trained.score * 100) / 100 };
    }
  }
  const fallback = { ...base, suggest: trained?.suggest, none: trained?.none };

  // A general or opinion question ("what is creatine", "why do people
  // quit gyms") is talk: the local model answers it, if there is one.
  const talky = rules.unknown && !rules.unsupported && looksConversational(text);
  if (talky) return { talk: llmAvailable(cfg) ? 'model' : 'none', brain: 'talk', suggest: trained?.suggest };

  // 5. A model, if one is configured.
  if (!llmAvailable(cfg)) return fallback;
  const ask = primary || rules.unknown || rules.partial || rules.vague;
  if (!ask) return base;
  try {
    const steps = await llmPlan(cfg, text, { portal, hints: hintsFrom(context), env });
    // A question the model could only answer with "open a page" is better talked through.
    if (rules.unknown && steps.length === 1 && steps[0].action === 'nav.open' && /\?$|^(how|why|what|should|can|could|would|is|are|do|does)\b/i.test(text.trim()) && !/\b(page|screen|open|go to|take me|where)\b/i.test(text)) return { talk: 'model', brain: 'talk' };
    if (steps.length) return { steps, brain: `model:${cfg.llmProvider}`, unsupported: rules.unsupported };
    if (trained?.steps) return { steps: trained.steps, brain: 'trained' };
    return fallback;
  } catch (e) {
    log('jarvis_llm_failed', e.message);
    if (trained?.steps) return { steps: trained.steps, brain: 'trained' };
    return { ...fallback, brainNote: 'The language model was not reachable, so I used the built-in rules.' };
  }
}
