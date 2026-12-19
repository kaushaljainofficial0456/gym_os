// ============================================================
// OWNER ASSISTANT — "Ask Barbell" for gym owners.
//
//   question → intentRouter (regex, instant, free)
//            → else a member's name in the question → find_member
//            → else a tool-calling model, IF one is configured
//            → else an honest "here's what I can answer"
//
// Whichever path answers, the facts come from ownerTools.js. The model
// path only adds wording and the ability to understand phrasings the
// router does not know; it can never reach a row the tools would not
// return, and it cannot send anything -- reminders come back as a draft
// the owner has to confirm (reminders.js).
//
// No conversation is stored server-side. The browser sends the last few
// turns with each question; only the TOOL NAME of the previous answer is
// acted on ("remind them" -> the list on screen), and every tool call is
// re-run against this org, so a forged history can change wording, not
// data. Analytics record the tool and timing, never the question text
// (same rule as ai_memory: no raw conversation content).
// ============================================================
import { routeIntent, followUps, STARTERS } from './intentRouter.js';
import { OWNER_TOOLS, runOwnerTool, compactForModel } from './ownerTools.js';
import { callProviderWithTools, providerName, isProviderConfigured, ping } from '../intelligence/aiProvider.js';
import { track } from '../events.js';

const MAX_TEXT = 500;
const MAX_HISTORY = 8;
const MAX_MODEL_STEPS = 4;
const MODEL_TIMEOUT_MS = 15_000;

/** Which provider answers the questions the router does not recognise.
 *  ASSISTANT_AI_PROVIDER lets a deployment give the assistant a stronger
 *  tool-calling model than the app-wide AI_PROVIDER (a small local model
 *  is fine for coaching copy but unreliable at picking tools) -- still
 *  behind the same ALLOW_PAID_AI gate as every other caller. */
export function assistantProvider() {
  const p = String(process.env.ASSISTANT_AI_PROVIDER || '').trim().toLowerCase() || providerName();
  if (!p || p === 'mock' || !isProviderConfigured(p)) return null;
  return p;
}

async function providerReady(p) {
  if (!p) return false;
  if (p !== 'ollama') return true;
  const r = await ping();
  // ping() only probes when ollama is the app-wide provider; when it was
  // chosen for the assistant alone, the call itself is the probe.
  return r.available || r.reason === 'provider-not-ollama';
}

export async function assistantStatus() {
  const p = assistantProvider();
  const ready = await providerReady(p);
  return { mode: ready ? 'ai' : 'instant', provider: ready ? p : null, starters: STARTERS };
}

const STOP_WORDS = new Set(['who', 'how', 'what', 'the', 'and', 'for', 'today', 'gym', 'much', 'many', 'paid', 'pay', 'due', 'show', 'tell', 'about', 'with', 'this', 'that', 'week', 'month', 'members', 'member', 'all', 'has', 'have', 'did', 'does', 'kya', 'hai', 'kitna', 'kaun']);

/** Member names mentioned in a question the router did not recognise:
 *  "when does Ananya's plan end" -> Ananya. Full names win; a first name
 *  only counts when it is not an ordinary word and matches at most six
 *  members (beyond that it is not identifying anyone). */
async function membersNamedIn(db, orgId, text) {
  const t = text.toLowerCase();
  const words = new Set((t.match(/[a-z]{3,}/g) || []).filter((w) => !STOP_WORDS.has(w)));
  if (!words.size) return [];
  const rows = await db.q(`SELECT c.id AS client_id, COALESCE(u.name, c.display_name) AS name FROM clients c LEFT JOIN users u ON u.id = c.user_id WHERE c.org_id = ?`, [orgId]);
  const full = rows.filter((r) => r.name && r.name.trim().includes(' ') && t.includes(r.name.toLowerCase()));
  if (full.length) return full.slice(0, 6).map((r) => r.client_id);
  const first = rows.filter((r) => words.has(String(r.name || '').toLowerCase().split(/\s+/)[0]));
  return first.length && first.length <= 6 ? first.map((r) => r.client_id) : [];
}

/** The list the owner is currently looking at, from the last answer. */
function previousTurn(history) {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const h = history[i];
    if (h?.role === 'assistant' && OWNER_TOOLS[h.tool]) {
      const a = h.args && typeof h.args === 'object' ? h.args : {};
      return { tool: h.tool, args: Number.isFinite(Number(a.days)) ? { days: Number(a.days) } : {} };
    }
  }
  return null;
}

function cleanHistory(history) {
  return (Array.isArray(history) ? history : [])
    .filter((h) => h && (h.role === 'user' || h.role === 'assistant') && typeof h.text === 'string')
    .slice(-MAX_HISTORY)
    .map((h) => ({ role: h.role, text: h.text.slice(0, 600), tool: typeof h.tool === 'string' ? h.tool : null, args: h.args || null }));
}

function systemPrompt(ctx) {
  return [
    `You are the assistant inside Barbell, the gym management app, talking to the owner of ${ctx.gymName || 'this gym'}.`,
    `Today is ${ctx.today} (timezone ${ctx.tz}). Money is in Indian rupees.`,
    'Answer questions about this gym\'s members, renewals, dues, collections, attendance, new joins and trainers by calling the tools. Call a tool for every factual question -- you know nothing about this gym except what tools return in this conversation.',
    'Never state a number, name or date that did not come from a tool result. If no tool covers the question, say so in one sentence and suggest a question you can answer.',
    'Keep replies to 1-3 short sentences. The app shows the full list from each tool under your reply, so give the headline and what to do about it -- do not repeat every row.',
    'Use ₹ with Indian grouping (₹1,25,000). Reply in the language the owner used: English, Hindi or Hinglish.',
    'To message members, call propose_reminders. It only prepares a draft; the owner must press Send in the app. Never say a reminder was sent.',
    'You cannot change memberships, record payments, give discounts or answer medical questions -- say so if asked.',
  ].join('\n');
}

async function runModel(db, ctx, { text, history }, llm) {
  const tools = Object.entries(OWNER_TOOLS).map(([name, t]) => ({ name, description: t.description, parameters: t.parameters }));
  const messages = [
    ...history.map((h) => ({ role: h.role, content: h.text })),
    { role: 'user', content: text },
  ];
  const results = [];
  let proposal = null;
  for (let step = 0; step < MAX_MODEL_STEPS; step += 1) {
    const out = await llm({ system: systemPrompt(ctx), messages, tools });
    const calls = (out.toolCalls || []).filter((c) => c && c.name).slice(0, 3);
    if (!calls.length) return { reply: String(out.content || '').trim(), results, proposal, model: out.model };
    messages.push({ role: 'assistant', content: out.content || '', toolCalls: calls });
    for (const call of calls) {
      if (!OWNER_TOOLS[call.name]) {
        messages.push({ role: 'tool', toolCallId: call.id, name: call.name, content: JSON.stringify({ error: `No tool called ${call.name}.` }) });
        continue;
      }
      const r = await runOwnerTool(db, ctx, call.name, call.arguments);
      const dupe = results.findIndex((x) => x.tool === r.tool && JSON.stringify(x.args) === JSON.stringify(r.args));
      if (dupe === -1) results.push(r); else results[dupe] = r;
      if (r.proposal) proposal = r.proposal;
      messages.push({ role: 'tool', toolCallId: call.id, name: call.name, content: JSON.stringify(compactForModel(r)) });
    }
  }
  // Out of steps without a final sentence: the facts are still good.
  return { reply: results.at(-1)?.headline || '', results, proposal };
}

/** What the browser receives for one tool result. `raw` (phone numbers,
 *  full rows) stays on the server. */
const forClient = ({ raw, reminder, proposal, ...rest }) => rest;

/**
 * @param ctx  { orgId, userId, tz, today, gymName }
 * @param deps { llm } -- injectable model call for tests; defaults to the
 *             configured provider.
 */
export async function answerOwner(db, ctx, { text, history = [] }, deps = {}) {
  const started = Date.now();
  const question = String(text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT);
  const past = cleanHistory(history);

  const done = async (out) => {
    await track(db, { type: 'assistant_asked', orgId: ctx.orgId, userId: ctx.userId, data: { tool: out.tool, mode: out.mode, ms: Date.now() - started } }).catch(() => {});
    return {
      reply: out.reply,
      results: (out.results || []).map(forClient),
      proposal: out.proposal || null,
      // After a draft, "Remind them" again would be noise -- move on.
      suggestions: out.suggestions || followUps(out.proposal ? 'propose_reminders' : out.tool),
      mode: out.mode,
      tool: out.tool,
      args: out.args,
    };
  };

  if (!question) return done({ reply: 'Ask me anything about your members, renewals, dues or collections.', mode: 'instant', tool: null, args: null, suggestions: STARTERS });

  let intent = routeIntent(question, { last: previousTurn(past), today: ctx.today });
  if (!intent) {
    const ids = await membersNamedIn(db, ctx.orgId, question);
    if (ids.length) intent = { tool: 'find_member', args: { clientIds: ids } };
  }
  if (intent) {
    const r = await runOwnerTool(db, ctx, intent.tool, intent.args);
    return done({ reply: r.headline, results: [r], proposal: r.proposal, mode: 'instant', tool: r.tool, args: r.args });
  }

  const provider = deps.llm ? null : assistantProvider();
  if (deps.llm || await providerReady(provider)) {
    const llm = deps.llm || ((req) => callProviderWithTools(provider, { ...req, timeoutMs: MODEL_TIMEOUT_MS }));
    try {
      const out = await runModel(db, ctx, { text: question, history: past }, llm);
      if (out.reply || out.results.length) {
        const lastResult = out.results.at(-1);
        return done({
          reply: out.reply || lastResult.headline, results: out.results, proposal: out.proposal, mode: 'ai',
          tool: lastResult?.tool || null, args: lastResult?.args || null,
        });
      }
    } catch (e) {
      // A model outage degrades to the instant answers below, never to a 500.
      console.error('[assistant] model call failed:', e?.message || e);
    }
  }

  return done({
    reply: "I can't answer that one yet. Ask me who's due for renewal, who hasn't paid, what you collected, who stopped coming, who joined, how your trainers are doing — or name a member to look them up.",
    mode: 'instant', tool: null, args: null, suggestions: STARTERS.slice(0, 4),
  });
}
