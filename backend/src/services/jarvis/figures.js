// ============================================================
// THE GYM'S HEADLINE FIGURES, for conversation.
//
// "Should I run a discount this month?" deserves an answer that knows how
// the month is going. Before the conversation model answers, Jarvis reads
// the dashboard (GET /manager/dashboard, as the owner -- the route checks
// their permissions) and gives the model a few totals.
//
//  - Totals only: no member names, phones, notes or single payments.
//  - Only to a model the gym runs itself (Ollama, or a local OpenAI-style
//    server). A hosted provider gets none of it, unless the operator
//    allows totals with JARVIS_CLOUD_DATA=totals.
//  - Numbers made by this code, labelled as data: there is no free text in
//    them for a model to take as an instruction.
// ============================================================
import { isLocalUrl } from './llm.js';
import { inr, dayText, pct } from './text.js';

/** May the gym's totals go to this conversation model? */
export function figuresAllowed(cfg) {
  if (cfg?.llmProvider === 'cloud') return cfg.cloudData === 'totals';
  return cfg?.llmProvider === 'ollama' || (cfg?.llmProvider === 'openai_compat' && isLocalUrl(cfg.llmBaseUrl));
}

const change = (a, b) => { const d = pct(a, b); const r = d == null ? null : Math.round(d); return r == null ? '' : r > 0 ? ` (up ${r}%)` : r < 0 ? ` (down ${Math.abs(r)}%)` : ' (level)'; };

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const monthName = (key) => MONTHS[Number(String(key).slice(5, 7)) - 1] || key;

/** A few lines of totals, or [] when they can't be read or shouldn't be. */
export async function gymFigures(ctx, cfg) {
  if (!figuresAllowed(cfg) || !ctx?.portal?.permissions?.includes('dashboard.view')) return [];
  let res;
  try { res = await ctx.call('GET', '/manager/dashboard'); } catch { return []; }
  if (!res || res.status >= 400 || !res.body) return [];
  const r = res.body;
  const m = r.membership || {};
  // One figure a line, named plainly: a small model misreads run-on sentences.
  const out = [`Today: ${dayText(ctx.today)}`];
  out.push(`Members with a running membership: ${m.active ?? 0}`);
  out.push(`Of those, memberships ending in the next 7 days: ${m.expiringSoon ?? 0}`);
  out.push(`Members whose membership expired and was not renewed: ${m.expired ?? 0}`);
  out.push(`New members this month: ${m.newInRange ?? 0}`);
  out.push(`Renewals this month: ${m.renewalsInRange ?? 0}`);
  const f = r.finance;
  if (f) {
    // Dated, and against the whole of last month: "the 12 days before"
    // read to a small model as "nothing was collected".
    const span = r.range?.from && r.range?.to ? ` (${dayText(r.range.from, ctx.today)} to ${dayText(r.range.to, ctx.today)})` : '';
    out.push(`Money collected this month so far${span}: ${inr(f.collectedInRange ?? 0)}`);
    const trend = Array.isArray(f.trend) ? f.trend : [];
    const last = trend.length >= 2 ? trend[trend.length - 2] : null;
    if (last) out.push(`Money collected in all of ${monthName(last.key)}: ${inr(last.amount ?? 0)}`);
    out.push(`Money owed to the gym: ${inr(f.pendingAmount ?? 0)}, by ${m.owing ?? 0} members`);
  }
  if (Array.isArray(r.visits) && r.visits.length >= 14) {
    const now = r.visits.slice(7).reduce((a, x) => a + x.count, 0);
    const before = r.visits.slice(0, 7).reduce((a, x) => a + x.count, 0);
    out.push(`Member visits in the last 7 days: ${now}; in the 7 days before: ${before}${change(now, before)}`);
    if (r.checkinsToday != null) out.push(`Check-ins so far today: ${r.checkinsToday}`);
  }
  return out;
}
