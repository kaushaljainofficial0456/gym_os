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
  let rules;
  if (looksHinglish(text)) {
    const en = parse(normalizeHinglish(text), env);
    if (clean(en)) rules = en;
  }
  rules = rules || parse(text, env);
  if (rules.unknown) rules = followUp(text, context, env) || rules;
  let base = { ...rules, brain: 'rules' };
  if (rules.chit) return base;
  const primary = cfg.llmMode === 'primary' && llmAvailable(cfg);
  if (!primary && !rules.unknown && !rules.partial && !rules.vague) return arbitrate(text, rules, env) || base;

  // 2. Second readings, through the same rules.
  const others = alts.map((a) => String(a || '').trim()).filter((a) => a && a !== text).slice(0, 4);
  if (!primary && (rules.unknown || rules.partial)) {
    const readings = [...new Set([normalizeHinglish(text), ...others, ...others.map(normalizeHinglish)])].filter((r) => r && r !== text.toLowerCase().trim());
    for (const r of readings) {
      const p = parse(r, env);
      if (clean(p)) return arbitrate(text, p, env) || { ...p, brain: 'rules', heardAs: others.includes(r) ? r : undefined };
      if (rules.unknown && p.unsupported && !p.steps) { rules = p; base = { ...p, brain: 'rules' }; break; }
    }
  }

  // 3. The trained tier: for what the rules could not place at all, or a
  //    reminder whose recipients the rules could not work out.
  let trained = null;
  if (rules.vague && !primary) {
    let t = null;
    try { t = trainedPlan(text, env); } catch { /* */ }
    if (t?.steps?.length > 1) return { steps: t.steps, brain: 'trained' };
  }
  if (rules.unknown) {
    for (const r of [text, ...others]) {
      let t = null;
      try { t = trainedPlan(r, env); } catch (e) { log('jarvis_trained_failed', e.message); }
      if (!t) continue;
      if (t.steps && (!trained?.steps || t.score > trained.score)) trained = { ...t, heard: r };
      else if (!trained) trained = { ...t, heard: r };
    }
    if (trained?.steps && !primary) {
      return { steps: trained.steps, brain: 'trained', heardAs: trained.heard !== text ? trained.heard : undefined, confidence: Math.round(trained.score * 100) / 100 };
    }
  }
  const fallback = { ...base, suggest: trained?.suggest, none: trained?.none };

  // 4. A model, if one is configured.
  if (!llmAvailable(cfg)) return fallback;
  const ask = primary || rules.unknown || rules.partial || rules.vague;
  if (!ask) return base;
  try {
    const steps = await llmPlan(cfg, text, { portal, hints: hintsFrom(context), env });
    if (steps.length) return { steps, brain: `model:${cfg.llmProvider}`, unsupported: rules.unsupported };
    if (trained?.steps) return { steps: trained.steps, brain: 'trained' };
    return fallback;
  } catch (e) {
    log('jarvis_llm_failed', e.message);
    if (trained?.steps) return { steps: trained.steps, brain: 'trained' };
    return { ...fallback, brainNote: 'The language model was not reachable, so I used the built-in rules.' };
  }
}
