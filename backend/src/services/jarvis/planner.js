// Planning: rules first (instant, free, deterministic). A configured model
// is asked only when the rules found nothing or only part of the request
// (or always, with JARVIS_LLM_MODE=primary), and its plan is used only if
// it validates. Any model failure falls back to the rules' answer.
import { parse, parseRange, parseDay, parseWithin, cutName, toInt } from './parser.js';
import { llmAvailable, llmPlan } from './llm.js';
import { getAction } from './registry.js';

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

export async function plan(text, { cfg, env, portal, context, log = () => {} }) {
  let rules = parse(text, env);
  if (rules.unknown) rules = followUp(text, context, env) || rules;
  const base = { ...rules, brain: 'rules' };
  if (rules.chit || !llmAvailable(cfg)) return base;
  const ask = cfg.llmMode === 'primary' || rules.unknown || rules.partial || rules.vague;
  if (!ask) return base;
  try {
    const steps = await llmPlan(cfg, text, { portal, hints: hintsFrom(context), env });
    if (steps.length) return { steps, brain: `model:${cfg.llmProvider}`, unsupported: rules.unsupported };
    return base;
  } catch (e) {
    log('jarvis_llm_failed', e.message);
    return { ...base, brainNote: 'The language model was not reachable, so I used the built-in rules.' };
  }
}
