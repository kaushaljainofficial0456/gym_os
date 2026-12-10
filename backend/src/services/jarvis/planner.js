// Planning: rules first (instant, free, deterministic). A configured model
// is asked only when the rules found nothing or only part of the request
// (or always, with JARVIS_LLM_MODE=primary), and its plan is used only if
// it validates. Any model failure falls back to the rules' answer.
import { parse } from './parser.js';
import { llmAvailable, llmPlan } from './llm.js';

export function hintsFrom(context) {
  const c = context || {};
  return {
    hasList: !!c.lastList?.items?.length && c.lastRef !== 'member',
    listLabel: String(c.lastList?.label || 'members').slice(0, 80),
    listSize: c.lastList?.items?.length || 0,
    hasMember: !!c.lastMember && c.lastRef !== 'list',
  };
}

export async function plan(text, { cfg, env, portal, context, log = () => {} }) {
  const rules = parse(text, env);
  const base = { ...rules, brain: 'rules' };
  if (rules.chit || !llmAvailable(cfg)) return base;
  const ask = cfg.llmMode === 'primary' || rules.unknown || rules.partial;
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
