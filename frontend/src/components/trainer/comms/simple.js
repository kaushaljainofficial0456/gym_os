/**
 * AI REMINDERS, THE SIMPLE VIEW -- the small decisions behind it, kept
 * pure so they can be tested: is it set up, when do calls go out, what is
 * left, and which calling quality a new reminder starts with.
 */

/** Setup is the rules confirmed and at least one member who may be contacted. */
export function needsSetup(overview) {
  const r = overview?.reach || {};
  const reachable = Math.max(r.call || 0, r.sms || 0, r.whatsapp || 0);
  return !overview?.settings?.compliance?.accepted_terms || reachable === 0;
}

const DAY = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
/** '1111110' (Monday first) -> 'Mon to Sat'. */
export function daysText(mask) {
  const on = [...String(mask || '1111111')].map((c, i) => (c === '1' ? i : -1)).filter((i) => i >= 0);
  if (on.length === 7) return 'every day';
  if (on.length === 0) return 'no days picked';
  const run = on.every((d, i) => i === 0 || d === on[i - 1] + 1);
  return run && on.length > 2 ? `${DAY[on[0]]} to ${DAY[on[on.length - 1]]}` : on.map((d) => DAY[d]).join(', ');
}

/** '19:30' -> '7:30 pm'. */
export function clock(hhmm) {
  if (!hhmm) return '';
  const [h, m] = String(hhmm).split(':').map(Number);
  return `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}`;
}

/** What is left, in the three things an owner knows: call minutes, WhatsApp, SMS. */
export function balanceLeft(wallet = {}) {
  const left = { call: 0, whatsapp: 0, sms: 0 };
  for (const [unit, n] of Object.entries(wallet || {})) {
    const product = unit.split(':')[0];
    const k = product === 'voice' || product === 'agent' ? 'call' : product;
    if (k in left) left[k] += Math.max(0, Number(n) || 0);
  }
  return left;
}

/** The balance a reminder draws on for one channel, as the server names it. */
export const unitOf = (channel, rule = {}) => (
  channel === 'call' ? `voice:${rule.voice_tier || 'standard'}` : channel === 'agent' ? `agent:${rule.agent_tier || 'advanced'}` : channel);

/** Reminders that are on but have nothing left to send with. */
export function emptyReminders(campaigns = [], wallet = {}) {
  return campaigns.filter((c) => c.status === 'active' && c.sequence.every((s) => !((wallet[unitOf(s.channel, c)] || 0) > 0)));
}

/** A new reminder's call quality: what the gym already has minutes for. */
export function bestVoiceTier(products = [], wallet = {}) {
  const open = products.filter((p) => p.product === 'voice' && p.available);
  if (!open.length) return 'standard';
  const funded = open.filter((p) => (wallet[p.key] || 0) > 0).sort((a, b) => wallet[b.key] - wallet[a.key]);
  return (funded[0] || open.find((p) => p.tier === 'standard') || open[0]).tier;
}

/** The message with example details filled in, so nobody has to read {end_date}. */
export function sample(body, gym) {
  const day = new Date(Date.now() + 3 * 86_400_000).toLocaleDateString('en-IN', { day: 'numeric', month: 'long' });
  const v = { name: 'Rahul', gym: gym || 'your gym', branch: 'Main', plan: 'Quarterly', trainer: 'Asha', owner: 'the owner', gym_phone: 'our number', app_link: 'the app', days_absent: 7, days_since_joining: 3, end_date: day, days_left: 3, amount_due: '₹1,500' };
  return String(body || '').replace(/\{(\w+)\}/g, (m, k) => (k in v ? String(v[k]) : m));
}

/** WhatsApp and SMS need an approved message first; calls never do. */
export function readyMessages(rows, kind, isReady) {
  const groups = new Map();
  for (const t of rows || []) {
    if (!isReady(t)) continue;
    if (!groups.has(t.group_id)) groups.set(t.group_id, { id: t.group_id, name: t.name, body: t.body, purpose: t.purpose });
  }
  return [...groups.values()].sort((a, b) => (b.purpose === kind) - (a.purpose === kind));
}
