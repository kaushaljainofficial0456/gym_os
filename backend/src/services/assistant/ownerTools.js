// ============================================================
// OWNER ASSISTANT — the tools.
//
// Every number the assistant says comes from one of these functions.
// The language model (when one is configured) only CHOOSES which tool to
// run and phrases the answer; it never writes SQL, never sees another
// gym's rows, and never calculates a figure itself. Without a model the
// deterministic router (intentRouter.js) calls the same functions, so the
// answers are identical either way -- only the wording differs.
//
// SAME DEFINITIONS AS THE DASHBOARD. "Outstanding" is the Manager Portal's
// ledger (services/manager/ledger.js), "expiring" is gymPulse's end-date window,
// "lapsed" is admin analytics' departure rule. An owner who reads ₹X on
// the dashboard and asks the assistant must hear ₹X back -- two screens
// disagreeing about one number destroys trust in both.
//
// Every query is scoped by org_id, portable across SQLite and PostgreSQL
// (no rowid, CASE repeated rather than aliased, COUNT/SUM coerced with
// num() because Postgres returns them as strings), and bounded.
// ============================================================
import { dayKey, shiftDayKey } from '../../utils/time.js';
import { gymPulse } from '../gymPulse.js';
import { loadLedger, duesSummary, owedMemberships } from '../manager/ledger.js';
import { evaluateClients } from '../atRisk.js';
import { effectiveMembershipStatus } from '../enterprise/membershipLifecycle.js';

const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
const clampInt = (v, lo, hi, fallback) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : fallback;
};

export const inr = (n) => `₹${new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 }).format(Math.round(num(n)))}`;

/** "2 Nov" from a YYYY-MM-DD key -- the key is already a calendar date,
 *  so it is formatted in UTC to avoid shifting it by the server's zone. */
export const shortDate = (key) => {
  if (!key) return '—';
  const d = new Date(`${String(key).slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? String(key) : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'UTC' });
};

const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const memberHref = (clientId) => (clientId ? `/app/trainer/clients/${clientId}` : null);
const MAX_ITEMS = 50;

// Rows can carry a NULL lifecycle_status (pre-backfill), which the
// lifecycle module treats as ACTIVE -- mirrored here.
const lifecycleOf = (row) => row.lifecycle_status || 'ACTIVE';
const isOnHold = (row) => ['PAUSED', 'SUSPENDED'].includes(lifecycleOf(row));

// ---------------------------------------------------------------- periods

export const PERIODS = ['today', 'yesterday', 'this_week', 'last_week', 'this_month', 'last_month', 'last_7_days', 'last_30_days', 'this_year'];

const monthStartOf = (key) => `${key.slice(0, 7)}-01`;
const monthEndOf = (key) => {
  const d = new Date(`${monthStartOf(key)}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + 1);
  d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
};
const prevMonthKey = (key) => shiftDayKey(monthStartOf(key), -1);
const mondayOf = (key) => shiftDayKey(key, -((new Date(`${key}T00:00:00Z`).getUTCDay() + 6) % 7));

/** Inclusive [from, to] day keys on the gym's calendar, plus the period
 *  it should be compared against. A month-to-date total is compared
 *  with the SAME number of days of last month, not all of it -- "₹40k
 *  so far vs ₹1.2L last month" on the 5th reads like a collapse. */
export function periodRange(period, today) {
  switch (period) {
    case 'today':
      return { from: today, to: today, label: 'today', prev: { from: shiftDayKey(today, -1), to: shiftDayKey(today, -1), label: 'yesterday' } };
    case 'yesterday': {
      const y = shiftDayKey(today, -1);
      return { from: y, to: y, label: 'yesterday', prev: { from: shiftDayKey(y, -1), to: shiftDayKey(y, -1), label: 'the day before' } };
    }
    case 'this_week': {
      const mon = mondayOf(today);
      const elapsed = daysBetween(mon, today);
      return { from: mon, to: today, label: 'this week', prev: { from: shiftDayKey(mon, -7), to: shiftDayKey(mon, elapsed - 7), label: 'the same days last week' } };
    }
    case 'last_week': {
      const mon = shiftDayKey(mondayOf(today), -7);
      return { from: mon, to: shiftDayKey(mon, 6), label: 'last week', prev: { from: shiftDayKey(mon, -7), to: shiftDayKey(mon, -1), label: 'the week before' } };
    }
    case 'last_month': {
      const end = prevMonthKey(today);
      const start = monthStartOf(end);
      const pEnd = prevMonthKey(start);
      return { from: start, to: end, label: 'last month', prev: { from: monthStartOf(pEnd), to: pEnd, label: 'the month before' } };
    }
    case 'last_7_days':
      return { from: shiftDayKey(today, -6), to: today, label: 'in the last 7 days', prev: { from: shiftDayKey(today, -13), to: shiftDayKey(today, -7), label: 'the 7 days before' } };
    case 'last_30_days':
      return { from: shiftDayKey(today, -29), to: today, label: 'in the last 30 days', prev: { from: shiftDayKey(today, -59), to: shiftDayKey(today, -30), label: 'the 30 days before' } };
    case 'this_year': {
      const start = `${today.slice(0, 4)}-01-01`;
      const lastYear = String(Number(today.slice(0, 4)) - 1);
      return { from: start, to: today, label: 'this year', prev: { from: `${lastYear}-01-01`, to: `${lastYear}${today.slice(4)}`, label: 'the same point last year' } };
    }
    case 'this_month':
    default: {
      const start = monthStartOf(today);
      const prevEnd = prevMonthKey(today);
      const prevStart = monthStartOf(prevEnd);
      const sameDay = shiftDayKey(prevStart, daysBetween(start, today));
      return { from: start, to: today, label: 'this month', prev: { from: prevStart, to: sameDay > prevEnd ? prevEnd : sameDay, label: 'the same days last month' } };
    }
  }
}

const inRange = (key, r) => key && key >= r.from && key <= r.to;

// ---------------------------------------------------------------- shared reads

/** One subscription per client, preferring a live one over a finished
 *  one -- the same ordering admin.js's membership routes use, so "this
 *  member's plan" means the same row everywhere. */
async function preferredSubscriptions(db, orgId, clientIds) {
  if (!clientIds.length) return new Map();
  const rows = await db.q(
    `SELECT * FROM subscriptions WHERE org_id = ? AND client_id IN (${clientIds.map(() => '?').join(',')})`,
    [orgId, ...clientIds]);
  const terminal = (s) => ['CANCELLED', 'EXPIRED', 'REFUNDED', 'TRANSFERRED'].includes(s.lifecycle_status) || ['cancelled', 'expired'].includes(s.status);
  const out = new Map();
  for (const s of rows) {
    const cur = out.get(s.client_id);
    if (!cur) { out.set(s.client_id, s); continue; }
    const better = terminal(cur) !== terminal(s) ? !terminal(s) : String(s.end_date || '') > String(cur.end_date || '');
    if (better) out.set(s.client_id, s);
  }
  return out;
}

/** Last visit per client from BOTH sources a gym can have: the manual
 *  attendance register and access-control presence sessions. Returned
 *  as gym-calendar day keys. */
async function lastVisits(db, orgId, tz) {
  const [att, presence] = await Promise.all([
    db.q(`SELECT client_id, MAX(date) AS d FROM attendance
           WHERE org_id = ? AND present = 1 GROUP BY client_id`, [orgId]),
    db.q(`SELECT client_id, MAX(entered_at) AS t FROM gym_presence_sessions
           WHERE org_id = ? AND client_id IS NOT NULL AND is_demo = 0 GROUP BY client_id`, [orgId]).catch(() => []),
  ]);
  const out = new Map();
  for (const r of att) if (r.d) out.set(r.client_id, String(r.d).slice(0, 10));
  for (const r of presence) {
    if (!r.t) continue;
    const k = dayKey(new Date(r.t), tz);
    if (!out.has(r.client_id) || k > out.get(r.client_id)) out.set(r.client_id, k);
  }
  return out;
}

/** Whether this gym records visits at all. Without this, "nobody has
 *  been in for 14 days" and "this gym never records visits" produce the
 *  same list -- every member -- and only one of them is true. */
async function recordsVisits(db, orgId, sinceKey) {
  const [a, p] = await Promise.all([
    db.q1('SELECT COUNT(*) AS n FROM attendance WHERE org_id = ? AND date >= ?', [orgId, sinceKey]),
    db.q1(`SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE org_id = ? AND is_demo = 0 AND entered_at >= ?`, [orgId, sinceKey]).catch(() => ({ n: 0 })),
  ]);
  return num(a?.n) + num(p?.n) > 0;
}

const memberItem = (row, detail, value = null, tone = null) => ({
  clientId: row.client_id, name: row.name || 'Member', detail, value, tone,
  href: memberHref(row.client_id), canMessage: !!row.user_id,
});

// ---------------------------------------------------------------- tools

async function membershipsExpiring(db, ctx, args) {
  const days = clampInt(args.days, 0, 90, 7);
  const until = shiftDayKey(ctx.today, days);
  const [rows, ledger] = await Promise.all([
    db.q(`SELECT s.id AS subscription_id, s.client_id, s.plan_name, s.amount, s.end_date,
                 s.payment_status, s.lifecycle_status, c.user_id, COALESCE(u.name, c.display_name) AS name, COALESCE(u.phone, c.phone) AS phone
            FROM subscriptions s
            JOIN clients c ON c.id = s.client_id AND c.org_id = s.org_id
            LEFT JOIN users u ON u.id = c.user_id
           WHERE s.org_id = ? AND s.status = 'active'
             AND s.end_date IS NOT NULL AND s.end_date >= ? AND s.end_date <= ?
           ORDER BY s.end_date, COALESCE(u.name, c.display_name)`, [ctx.orgId, ctx.today, until]),
    loadLedger(db, ctx.orgId, { tz: ctx.tz, today: ctx.today }),
  ]);
  const dues = duesSummary(ledger.rows);
  const window = days === 0 ? 'today' : days === 1 ? 'by tomorrow' : `in the next ${days} days`;
  const total = rows.reduce((s, r) => s + num(r.amount), 0);
  const items = rows.slice(0, MAX_ITEMS).map((r) => {
    const left = daysBetween(ctx.today, r.end_date);
    const when = left === 0 ? 'ends today' : left === 1 ? 'ends tomorrow' : `ends ${shortDate(r.end_date)} (${left} days)`;
    const hold = isOnHold(r) ? ` · ${lifecycleOf(r).toLowerCase()}` : '';
    return memberItem(r, `${r.plan_name} · ${when}${hold}`, inr(r.amount), left <= 2 ? 'warn' : null);
  });
  const headline = rows.length
    ? `${plural(rows.length, 'membership')} ${rows.length === 1 ? 'ends' : 'end'} ${window} — ${inr(total)} up for renewal.`
    : `No memberships end ${window}.`;
  return {
    tool: 'memberships_expiring', args: { days },
    title: `Expiring ${window}`,
    headline: dues.count ? `${headline} Separately, ${plural(dues.count, 'member')} ${dues.count === 1 ? 'owes' : 'owe'} ${inr(dues.total)}.` : headline,
    stats: [{ label: 'Members', value: String(rows.length) }, { label: 'Renewal value', value: inr(total) }],
    items, more: Math.max(0, rows.length - items.length),
    reminder: rows.length ? { group: 'expiring', days } : null,
    raw: rows,
  };
}

/** One row per MEMBER who owes money: `amount` is what is still owed (not
 *  the plan's price), across all their memberships. Used by the list, the
 *  reminder draft, and the reminder that is actually sent. */
export async function membersWhoOwe(db, { orgId, tz, today, clientIds = null }) {
  const { rows } = await loadLedger(db, orgId, { tz, today, clientIds });
  const dues = duesSummary(rows);
  const list = dues.owing.map((m) => {
    const owed = owedMemberships(m).sort((a, b) => a.startDate.localeCompare(b.startDate));
    const late = owed.find((v) => ['overdue', 'failed'].includes(v.paymentStatus));
    return {
      client_id: m.id, user_id: m.userId, name: m.name, phone: m.phone, amount: m.outstanding,
      // Two unpaid plans: naming one of them beside the total would be wrong.
      plan_name: owed.length === 1 ? owed[0].planName : null, memberships: owed.length,
      start_date: owed[0].startDate, end_date: owed[0].endDate,
      payment_status: late ? late.paymentStatus : 'pending', lifecycle_status: m.current?.status || null,
    };
  });
  const rank = (r) => (r.payment_status === 'pending' ? 1 : 0); // overdue first, then the largest
  return { ...dues, rows: list.sort((a, b) => rank(a) - rank(b) || b.amount - a.amount) };
}

async function duesPending(db, ctx) {
  const { rows, total, overdueCount: overdue } = await membersWhoOwe(db, ctx);
  const items = rows.slice(0, MAX_ITEMS).map((r) => memberItem(
    r, `${r.plan_name || plural(r.memberships, 'membership')} · ${r.payment_status}${r.start_date ? ` since ${shortDate(r.start_date)}` : ''}`,
    inr(r.amount), r.payment_status === 'pending' ? 'warn' : 'bad'));
  return {
    tool: 'dues_pending', args: {},
    title: 'Pending payments',
    headline: rows.length
      ? `${plural(rows.length, 'member')} ${rows.length === 1 ? 'owes' : 'owe'} ${inr(total)} in total${overdue ? ` — ${overdue} overdue or failed` : ''}.`
      : 'Nobody has a pending payment right now.',
    stats: [{ label: 'Members', value: String(rows.length) }, { label: 'Outstanding', value: inr(total) }],
    items, more: Math.max(0, rows.length - items.length),
    reminder: rows.length ? { group: 'dues' } : null,
    raw: rows,
  };
}

async function lapsedMembers(db, ctx, args) {
  const days = clampInt(args.days, 1, 365, 30);
  const since = shiftDayKey(ctx.today, -days);
  // A membership is lapsed when its end date has passed and the member
  // took out nothing that runs later -- the same rule as admin
  // analytics' "left". A renewal leaves its old row behind, which is
  // exactly what the NOT EXISTS keeps out. Cancellations are excluded:
  // somebody decided those, they are not a renewal that slipped.
  const rows = await db.q(
    `SELECT s.id AS subscription_id, s.client_id, s.plan_name, s.amount, s.end_date,
            c.user_id, COALESCE(u.name, c.display_name) AS name, COALESCE(u.phone, c.phone) AS phone
       FROM subscriptions s
       JOIN clients c ON c.id = s.client_id AND c.org_id = s.org_id
       LEFT JOIN users u ON u.id = c.user_id
      WHERE s.org_id = ? AND s.status <> 'cancelled'
        AND s.end_date IS NOT NULL AND s.end_date < ? AND s.end_date >= ?
        AND NOT EXISTS (SELECT 1 FROM subscriptions s2
                         WHERE s2.client_id = s.client_id AND s2.end_date > s.end_date)
      ORDER BY s.end_date DESC`, [ctx.orgId, ctx.today, since]);
  const total = rows.reduce((s, r) => s + num(r.amount), 0);
  const items = rows.slice(0, MAX_ITEMS).map((r) => memberItem(
    r, `${r.plan_name} · ended ${shortDate(r.end_date)} (${daysBetween(r.end_date, ctx.today)} days ago)`, inr(r.amount)));
  return {
    tool: 'lapsed_members', args: { days },
    title: `Didn't renew · last ${days} days`,
    headline: rows.length
      ? `${plural(rows.length, 'member')} let their membership lapse in the last ${days} days without renewing — ${inr(total)} a cycle.`
      : `Everyone whose membership ended in the last ${days} days has renewed.`,
    stats: [{ label: 'Members', value: String(rows.length) }, { label: 'Value per cycle', value: inr(total) }],
    items, more: Math.max(0, rows.length - items.length),
    reminder: rows.length ? { group: 'lapsed', days } : null,
    raw: rows,
  };
}

async function collections(db, ctx, args) {
  const period = PERIODS.includes(args.period) ? args.period : 'this_month';
  const r = periodRange(period, ctx.today);
  // paid_at is a UTC instant and the period is on the gym's calendar,
  // so rows are pulled with a day of slack and bucketed by local day in
  // JS -- a string compare against the UTC timestamp would move every
  // payment taken before 05:30 IST into the previous day.
  const rows = await db.q(
    `SELECT p.amount, p.method, p.paid_at, p.client_id, COALESCE(u.name, c.display_name) AS name
       FROM payments p
       LEFT JOIN clients c ON c.id = p.client_id
       LEFT JOIN users u ON u.id = c.user_id
      WHERE p.org_id = ? AND p.status = 'paid' AND p.paid_at IS NOT NULL AND p.paid_at >= ?
      ORDER BY p.paid_at DESC`, [ctx.orgId, shiftDayKey(r.prev.from < r.from ? r.prev.from : r.from, -1)]);
  const withDay = rows.map((p) => ({ ...p, day: dayKey(new Date(p.paid_at), ctx.tz) }));
  const cur = withDay.filter((p) => inRange(p.day, r));
  const prev = withDay.filter((p) => inRange(p.day, r.prev));
  const total = cur.reduce((s, p) => s + num(p.amount), 0);
  const prevTotal = prev.reduce((s, p) => s + num(p.amount), 0);
  const byMethod = new Map();
  for (const p of cur) byMethod.set(p.method || 'other', (byMethod.get(p.method || 'other') || 0) + num(p.amount));
  const change = prevTotal > 0 ? Math.round(((total - prevTotal) / prevTotal) * 100) : null;
  const compare = change === null
    ? (prevTotal === 0 && total > 0 ? ` Nothing was collected ${r.prev.label}.` : '')
    : change === 0
      ? ` That's level with ${r.prev.label} (${inr(prevTotal)}).`
      : ` That's ${change > 0 ? 'up' : 'down'} ${Math.abs(change)}% on ${r.prev.label} (${inr(prevTotal)}).`;
  const items = cur.slice(0, MAX_ITEMS).map((p) => ({
    clientId: p.client_id, name: p.name || 'Member', detail: `${p.method || 'payment'} · ${shortDate(p.day)}`,
    value: inr(p.amount), tone: null, href: memberHref(p.client_id), canMessage: false,
  }));
  return {
    tool: 'collections', args: { period },
    title: `Collected ${r.label}`,
    headline: cur.length
      ? `You collected ${inr(total)} ${r.label} from ${plural(cur.length, 'payment')}.${compare}`
      : `No payments recorded ${r.label}.${prevTotal ? ` ${r.prev.label[0].toUpperCase()}${r.prev.label.slice(1)} it was ${inr(prevTotal)}.` : ''}`,
    stats: [
      { label: 'Collected', value: inr(total) },
      { label: 'Payments', value: String(cur.length) },
      ...[...byMethod.entries()].sort((a, b) => b[1] - a[1]).slice(0, 2).map(([m, v]) => ({ label: m.toUpperCase(), value: inr(v) })),
    ],
    items, more: Math.max(0, cur.length - items.length),
    note: 'Counts payments recorded in Barbell (cash, UPI and online).',
    raw: { total, count: cur.length, prevTotal, change, from: r.from, to: r.to },
  };
}

async function inactiveMembers(db, ctx, args) {
  const days = clampInt(args.days, 3, 180, 14);
  const cutoff = shiftDayKey(ctx.today, -days);
  const recorded = await recordsVisits(db, ctx.orgId, shiftDayKey(ctx.today, -60));
  if (!recorded) {
    return {
      tool: 'inactive_members', args: { days },
      title: 'Not coming in',
      headline: "Your gym hasn't recorded any visits in the last 60 days, so I can't tell who stopped coming. Connect a biometric device under Door access, or mark attendance, and I'll be able to answer this.",
      stats: [], items: [], more: 0, raw: [],
    };
  }
  const [members, visits] = await Promise.all([
    db.q(`SELECT c.id AS client_id, c.user_id, c.created_at, COALESCE(u.name, c.display_name) AS name, COALESCE(u.phone, c.phone) AS phone,
                 s.plan_name, s.start_date, s.end_date, s.lifecycle_status
            FROM clients c
            JOIN subscriptions s ON s.client_id = c.id AND s.org_id = c.org_id
            LEFT JOIN users u ON u.id = c.user_id
           WHERE c.org_id = ? AND s.status = 'active'
             AND (s.end_date IS NULL OR s.end_date >= ?)`, [ctx.orgId, ctx.today]),
    lastVisits(db, ctx.orgId, ctx.tz),
  ]);
  const seen = new Set();
  const rows = [];
  for (const m of members) {
    if (seen.has(m.client_id) || isOnHold(m)) continue;
    seen.add(m.client_id);
    const last = visits.get(m.client_id) || null;
    // Someone who joined last week and has not come yet has not
    // "stopped coming" -- they never started. Judge them from the day
    // they joined, not from the beginning of time.
    const joined = String(m.start_date || m.created_at || '').slice(0, 10);
    const reference = last || joined;
    if (reference && reference >= cutoff) continue;
    rows.push({ ...m, last, away: reference ? daysBetween(reference, ctx.today) : null });
  }
  rows.sort((a, b) => (b.away ?? 9999) - (a.away ?? 9999));
  const items = rows.slice(0, MAX_ITEMS).map((r) => memberItem(
    r, r.last ? `last in ${shortDate(r.last)} (${r.away} days ago)` : 'no visit recorded since joining',
    r.plan_name, r.away === null || r.away > days * 2 ? 'bad' : 'warn'));
  return {
    tool: 'inactive_members', args: { days },
    title: `No visit in ${days}+ days`,
    headline: rows.length
      ? `${plural(rows.length, 'paying member')} ${rows.length === 1 ? "hasn't" : "haven't"} come in for ${days}+ days. They're the likeliest not to renew.`
      : `Every paying member has been in within the last ${days} days.`,
    stats: [{ label: 'Members', value: String(rows.length) }, { label: 'Active members', value: String(seen.size) }],
    items, more: Math.max(0, rows.length - items.length),
    raw: rows,
  };
}

async function findMember(db, ctx, args) {
  const q = String(args.query || '').trim().toLowerCase().slice(0, 80);
  const ids = Array.isArray(args.clientIds) ? args.clientIds.slice(0, 6) : null;
  if (!q && !ids?.length) {
    return { tool: 'find_member', args: {}, title: 'Find a member', headline: 'Who should I look up? Give me a name or phone number.', stats: [], items: [], more: 0, raw: [] };
  }
  const digits = q.replace(/\D/g, '');
  const rows = ids?.length
    ? await db.q(
      `SELECT c.id AS client_id, c.user_id, c.trainer_id, c.status, c.created_at, COALESCE(u.name, c.display_name) AS name, COALESCE(u.phone, c.phone) AS phone, COALESCE(u.email, c.email) AS email
         FROM clients c LEFT JOIN users u ON u.id = c.user_id
        WHERE c.org_id = ? AND c.id IN (${ids.map(() => '?').join(',')}) ORDER BY COALESCE(u.name, c.display_name)`, [ctx.orgId, ...ids])
    : await db.q(
      `SELECT c.id AS client_id, c.user_id, c.trainer_id, c.status, c.created_at, COALESCE(u.name, c.display_name) AS name, COALESCE(u.phone, c.phone) AS phone, COALESCE(u.email, c.email) AS email
         FROM clients c LEFT JOIN users u ON u.id = c.user_id
        WHERE c.org_id = ? AND (LOWER(COALESCE(u.name, c.display_name, '')) LIKE ? OR LOWER(COALESCE(u.email, c.email, '')) LIKE ?
              OR (? <> '' AND REPLACE(REPLACE(COALESCE(u.phone, c.phone, ''), ' ', ''), '-', '') LIKE ?))
        ORDER BY COALESCE(u.name, c.display_name) LIMIT 6`, [ctx.orgId, `%${q}%`, `%${q}%`, digits.length >= 4 ? digits : '', `%${digits}%`]);
  if (!rows.length) {
    return { tool: 'find_member', args: { query: q }, title: 'Find a member', headline: `I couldn't find a member matching "${q}".`, stats: [], items: [], more: 0, raw: [] };
  }
  const clientIds = rows.map((r) => r.client_id);
  const inClause = clientIds.map(() => '?').join(',');
  const trainerIds = [...new Set(rows.map((r) => r.trainer_id).filter(Boolean))];
  const [subs, ledger, visits, paid, trainers] = await Promise.all([
    preferredSubscriptions(db, ctx.orgId, clientIds),
    loadLedger(db, ctx.orgId, { tz: ctx.tz, today: ctx.today, clientIds }),
    lastVisits(db, ctx.orgId, ctx.tz),
    db.q(`SELECT client_id, COALESCE(SUM(amount), 0) AS total, MAX(paid_at) AS last
            FROM payments WHERE org_id = ? AND status = 'paid' AND client_id IN (${inClause})
           GROUP BY client_id`, [ctx.orgId, ...clientIds]),
    trainerIds.length ? db.q(`SELECT id, name FROM users WHERE id IN (${trainerIds.map(() => '?').join(',')})`, trainerIds) : [],
  ]);
  const owedBy = new Map(ledger.rows.map((m) => [m.id, m.outstanding]));
  const paidBy = new Map(paid.map((p) => [p.client_id, p]));
  const trainerBy = new Map(trainers.map((t) => [t.id, t.name]));
  const describe = (r) => {
    const s = subs.get(r.client_id);
    const status = s ? effectiveMembershipStatus(s, { tz: ctx.tz, today: ctx.today }) : null;
    const plan = s ? `${s.plan_name} · ${String(status).toLowerCase()} · ${status === 'EXPIRED' ? 'ended' : 'ends'} ${shortDate(s.end_date)}` : 'no membership';
    const owed = owedBy.get(r.client_id) || 0;
    const money = owed > 0 ? ` · ${inr(owed)} pending` : '';
    const last = visits.get(r.client_id);
    return { s, status, plan, owed, money, last, paid: paidBy.get(r.client_id), trainer: trainerBy.get(r.trainer_id) || null };
  };
  const items = rows.map((r) => {
    const d = describe(r);
    return memberItem(r, `${d.plan}${d.money}${d.last ? ` · last in ${shortDate(d.last)}` : ''}`,
      d.paid ? `${inr(d.paid.total)} paid` : null, d.status === 'EXPIRED' || d.owed > 0 ? 'warn' : null);
  });
  let headline = `${plural(rows.length, 'member')} match "${q}".`;
  if (rows.length === 1) {
    const r = rows[0];
    const d = describe(r);
    const parts = [d.s ? `${r.name} is on ${d.s.plan_name} (${String(d.status).toLowerCase()}), ${d.status === 'EXPIRED' ? 'ended' : 'ending'} ${shortDate(d.s.end_date)}.` : `${r.name} has no membership on record.`];
    if (d.owed > 0) parts.push(`${inr(d.owed)} is pending.`);
    parts.push(d.last ? `Last visit: ${shortDate(d.last)}.` : 'No visit recorded.');
    if (d.paid) parts.push(`Paid ${inr(d.paid.total)} in total.`);
    if (d.trainer) parts.push(`Trainer: ${d.trainer}.`);
    headline = parts.join(' ');
  }
  return {
    tool: 'find_member', args: q ? { query: q } : { clientIds },
    title: rows.length === 1 ? rows[0].name : 'Matching members',
    headline, stats: [], items, more: 0,
    raw: rows.map((r) => ({ ...r, ...describe(r) })),
  };
}

async function gymToday(db, ctx) {
  const [pulse, today] = await Promise.all([
    gymPulse(db, ctx.orgId, { tz: ctx.tz, days: 7 }),
    collections(db, ctx, { period: 'today' }),
  ]);
  const { checkIns, trainersIn, trainersTotal } = pulse.today;
  const { collectedThisMonth, outstandingAmount, outstandingCount } = pulse.money;
  const parts = [`${plural(checkIns, 'check-in')} today`];
  if (trainersTotal) parts.push(`${trainersIn} of ${trainersTotal} trainers in`);
  parts.push(`${inr(today.raw.total)} collected today (${inr(collectedThisMonth)} this month)`);
  return {
    tool: 'gym_today', args: {},
    title: `Today · ${shortDate(ctx.today)}`,
    headline: `${parts.join(', ')}.${outstandingCount ? ` ${inr(outstandingAmount)} is outstanding across ${plural(outstandingCount, 'member')}.` : ''}${pulse.members.expiringSoon ? ` ${plural(pulse.members.expiringSoon, 'membership')} end in the next 30 days.` : ''}`,
    stats: [
      { label: 'Check-ins', value: String(checkIns) },
      { label: 'Collected today', value: inr(today.raw.total) },
      { label: 'This month', value: inr(collectedThisMonth) },
      { label: 'Outstanding', value: inr(outstandingAmount) },
    ],
    items: [], more: 0,
    raw: { pulse, collectedToday: today.raw.total },
  };
}

async function newJoins(db, ctx, args) {
  const period = PERIODS.includes(args.period) ? args.period : 'this_month';
  const r = periodRange(period, ctx.today);
  const rows = await db.q(
    `SELECT c.id AS client_id, c.user_id, c.created_at, COALESCE(u.name, c.display_name) AS name
       FROM clients c LEFT JOIN users u ON u.id = c.user_id
      WHERE c.org_id = ? AND c.created_at >= ?
      ORDER BY c.created_at DESC`, [ctx.orgId, shiftDayKey(r.prev.from < r.from ? r.prev.from : r.from, -1)]);
  const withDay = rows.map((c) => ({ ...c, day: dayKey(new Date(c.created_at), ctx.tz) }));
  const cur = withDay.filter((c) => inRange(c.day, r));
  const prevN = withDay.filter((c) => inRange(c.day, r.prev)).length;
  const subs = await preferredSubscriptions(db, ctx.orgId, cur.slice(0, MAX_ITEMS).map((c) => c.client_id));
  const items = cur.slice(0, MAX_ITEMS).map((c) => memberItem(
    c, `joined ${shortDate(c.day)}`, subs.get(c.client_id)?.plan_name || 'no plan yet'));
  return {
    tool: 'new_joins', args: { period },
    title: `New members ${r.label}`,
    headline: cur.length
      ? `${plural(cur.length, 'new member')} joined ${r.label} (${prevN} ${r.prev.label}).`
      : `No new members joined ${r.label}.`,
    stats: [{ label: 'Joined', value: String(cur.length) }, { label: 'Compared with', value: String(prevN) }],
    items, more: Math.max(0, cur.length - items.length),
    raw: cur,
  };
}

async function trainersOverview(db, ctx) {
  const since = shiftDayKey(ctx.today, -6);
  const [rows, attended, unassigned] = await Promise.all([
    db.q(`SELECT t.user_id, u.name, t.max_clients,
                 (SELECT COUNT(*) FROM clients c WHERE c.trainer_id = t.user_id AND c.org_id = t.org_id AND c.status <> 'INACTIVE') AS active_clients,
                 (SELECT COUNT(*) FROM clients c WHERE c.trainer_id = t.user_id AND c.org_id = t.org_id AND c.status = 'AT_RISK') AS at_risk
            FROM trainers t JOIN users u ON u.id = t.user_id
           WHERE t.org_id = ? ORDER BY u.name`, [ctx.orgId]),
    db.q(`SELECT trainer_id, COUNT(*) AS n FROM trainer_attendance
           WHERE org_id = ? AND date >= ? AND check_in IS NOT NULL GROUP BY trainer_id`, [ctx.orgId, since]).catch(() => []),
    db.q1(`SELECT COUNT(*) AS n FROM clients
            WHERE org_id = ? AND (trainer_id IS NULL OR trainer_id NOT IN (SELECT user_id FROM trainers WHERE org_id = ?))`,
    [ctx.orgId, ctx.orgId]),
  ]);
  const daysIn = new Map(attended.map((a) => [a.trainer_id, num(a.n)]));
  const items = rows.map((t) => ({
    clientId: null, name: t.name,
    detail: `${plural(num(t.active_clients), 'active client')}${num(t.at_risk) ? ` · ${num(t.at_risk)} at risk` : ''}${num(t.max_clients) ? ` · cap ${num(t.max_clients)}` : ''}`,
    value: `${daysIn.get(t.user_id) || 0}/7 days in`,
    tone: num(t.at_risk) ? 'warn' : null, href: '/app/trainer/trainers', canMessage: false,
  }));
  const busiest = [...rows].sort((a, b) => num(b.active_clients) - num(a.active_clients))[0];
  const un = num(unassigned?.n);
  return {
    tool: 'trainers_overview', args: {},
    title: 'Trainers',
    headline: rows.length
      ? `${plural(rows.length, 'trainer')}. ${busiest ? `${busiest.name} has the most active clients (${num(busiest.active_clients)}).` : ''}${un ? ` ${plural(un, 'member')} ${un === 1 ? 'has' : 'have'} no trainer.` : ''}`
      : 'No trainers have joined your gym yet.',
    stats: [{ label: 'Trainers', value: String(rows.length) }, { label: 'Unassigned members', value: String(un) }],
    items, more: 0,
    raw: rows,
  };
}

async function atRiskMembers(db, ctx) {
  const clients = await db.q(`SELECT * FROM clients WHERE org_id = ? AND status <> 'INACTIVE'`, [ctx.orgId]);
  if (!clients.length) {
    return { tool: 'at_risk_members', args: {}, title: 'Drifting members', headline: 'You have no active members yet.', stats: [], items: [], more: 0, raw: [] };
  }
  const evs = await evaluateClients(db, clients);
  const userIds = [...new Set(clients.map((c) => c.user_id).filter(Boolean))];
  const users = userIds.length ? await db.q(`SELECT id, name FROM users WHERE id IN (${userIds.map(() => '?').join(',')})`, userIds) : [];
  const nameBy = new Map(users.map((u) => [u.id, u.name]));
  const flagged = clients
    .map((c) => ({ c, ev: evs.get(c.id) }))
    .filter(({ ev }) => ev && (ev.status === 'AT_RISK' || ev.status === 'NEEDS_ATTENTION'))
    .sort((a, b) => (a.ev.status === b.ev.status ? b.ev.rules.length - a.ev.rules.length : a.ev.status === 'AT_RISK' ? -1 : 1));
  const atRisk = flagged.filter((f) => f.ev.status === 'AT_RISK').length;
  const items = flagged.slice(0, MAX_ITEMS).map(({ c, ev }) => memberItem(
    { client_id: c.id, user_id: c.user_id, name: nameBy.get(c.user_id) },
    ev.rules[0]?.title || (ev.status === 'AT_RISK' ? 'At risk' : 'Needs attention'),
    `${Math.round(num(ev.adherence?.score))}% adherence`, ev.status === 'AT_RISK' ? 'bad' : 'warn'));
  return {
    tool: 'at_risk_members', args: {},
    title: 'Drifting members',
    headline: flagged.length
      ? `${plural(flagged.length, 'member')} ${flagged.length === 1 ? 'is' : 'are'} drifting — ${atRisk} at risk, ${flagged.length - atRisk} needing attention.`
      : 'Nobody is drifting right now — every active member is on track.',
    stats: [{ label: 'At risk', value: String(atRisk) }, { label: 'Needs attention', value: String(flagged.length - atRisk) }],
    items, more: Math.max(0, flagged.length - items.length),
    raw: flagged.map(({ c, ev }) => ({ client_id: c.id, status: ev.status })),
  };
}

// ---------------------------------------------------------------- reminder drafts

export const REMINDER_GROUPS = ['expiring', 'dues', 'lapsed'];

/** Builds a reminder DRAFT from one of the three money lists. Nothing is
 *  sent here -- the owner has to press Send, and that request goes to a
 *  separate endpoint that re-reads every member from the database
 *  (reminders.js). Paused/suspended members and members without an app
 *  account are left out and said so, never silently dropped. */
async function proposeReminders(db, ctx, args) {
  const group = REMINDER_GROUPS.includes(args.group) ? args.group : 'expiring';
  const source = group === 'dues' ? await duesPending(db, ctx)
    : group === 'lapsed' ? await lapsedMembers(db, ctx, { days: args.days })
      : await membershipsExpiring(db, ctx, { days: args.days });
  const who = String(args.member_name || '').trim().toLowerCase();
  let rows = source.raw;
  if (who) rows = rows.filter((r) => String(r.name || '').toLowerCase().includes(who));
  const reachable = rows.filter((r) => r.user_id && r.client_id && !isOnHold(r));
  const skipped = rows.length - reachable.length;
  const ids = [...new Set(reachable.map((r) => r.client_id))];
  const label = group === 'dues' ? 'payment reminder' : group === 'lapsed' ? '"we miss you" note' : 'renewal reminder';
  if (!ids.length) {
    return {
      ...source,
      headline: who
        ? `I couldn't find "${args.member_name}" in that list, so there's no one to remind.`
        : `${source.headline} There's no one I can send a ${label} to.`,
      proposal: null,
    };
  }
  return {
    ...source,
    headline: `Here's a ${label} for ${plural(ids.length, 'member')}. Check it, then press Send — nothing goes out until you do.${skipped ? ` ${plural(skipped, 'member')} left out (paused, suspended, or no app account).` : ''}`,
    proposal: {
      type: 'send_reminders', reason: group, memberIds: ids,
      label: `Send ${label} to ${plural(ids.length, 'member')}`,
      preview: reminderText(group, { name: reachable[0].name, plan: reachable[0].plan_name, endDate: reachable[0].end_date, amount: reachable[0].amount, gymName: ctx.gymName }).body,
      names: reachable.slice(0, 8).map((r) => r.name),
    },
  };
}

/** The words a member receives. Shared by the draft preview above and by
 *  the send itself, so the preview is exactly what goes out. */
export function reminderText(reason, { name, plan, endDate, amount, gymName }) {
  const first = String(name || '').split(' ')[0] || 'there';
  const gym = gymName || 'the gym';
  // Plan names are usually just "Monthly" / "Quarterly" -- "your Monthly
  // at Iron House" is not a sentence, so the noun is added unless the
  // owner's plan name already carries one.
  const membership = !plan ? 'membership' : /\b(membership|plan|pass|package)\b/i.test(plan) ? plan : `${plan} membership`;
  if (reason === 'dues') {
    return {
      title: 'Payment reminder',
      body: `Hi ${first}, a payment of ${inr(amount)} is pending for your ${membership} at ${gym}. You can pay from the Membership screen in the app or at the front desk.`,
    };
  }
  if (reason === 'lapsed') {
    return {
      title: `We miss you at ${gym}`,
      body: `Hi ${first}, your ${membership} at ${gym} ended on ${shortDate(endDate)}. Renew from the Membership screen in the app whenever you're ready to get back to it.`,
    };
  }
  return {
    title: 'Your membership is ending soon',
    body: `Hi ${first}, your ${membership} at ${gym} ends on ${shortDate(endDate)}. Renew from the Membership screen in the app or at the front desk to keep training without a break.`,
  };
}

// ---------------------------------------------------------------- registry

const PERIOD_PARAM = { type: 'string', enum: PERIODS, description: 'Time period, on the gym\'s calendar. Default this_month.' };

/** name -> { run, description, parameters }. `parameters` is the JSON
 *  schema a language model sees; `run` clamps and validates its own
 *  arguments, so a model passing nonsense gets a sane default, not an
 *  error and never an unbounded query. */
export const OWNER_TOOLS = {
  gym_today: {
    run: gymToday,
    description: 'Today at a glance: check-ins, trainers in, money collected today and this month, outstanding dues, memberships ending in 30 days.',
    parameters: { type: 'object', properties: {} },
  },
  memberships_expiring: {
    run: membershipsExpiring,
    description: 'Members whose membership ends within the next N days (who is due for renewal). days=0 means today.',
    parameters: { type: 'object', properties: { days: { type: 'integer', minimum: 0, maximum: 90, description: 'Window in days from today. Default 7.' } } },
  },
  dues_pending: {
    run: duesPending,
    description: 'Members who still owe money on a membership (unpaid or part-paid), how much each owes, and the total outstanding.',
    parameters: { type: 'object', properties: {} },
  },
  lapsed_members: {
    run: lapsedMembers,
    description: 'Members whose membership ended in the last N days and who have NOT renewed (lost revenue to win back).',
    parameters: { type: 'object', properties: { days: { type: 'integer', minimum: 1, maximum: 365, description: 'How far back. Default 30.' } } },
  },
  collections: {
    run: collections,
    description: 'Money collected (recorded payments) in a period, with a comparison to the previous equivalent period and a breakdown by payment method.',
    parameters: { type: 'object', properties: { period: PERIOD_PARAM } },
  },
  inactive_members: {
    run: inactiveMembers,
    description: 'Paying members who have not visited the gym in N or more days (who stopped coming).',
    parameters: { type: 'object', properties: { days: { type: 'integer', minimum: 3, maximum: 180, description: 'Days without a visit. Default 14.' } } },
  },
  find_member: {
    run: findMember,
    description: 'Look up one member by name, phone or email: plan, status, end date, dues, last visit, total paid, trainer.',
    parameters: { type: 'object', properties: { query: { type: 'string', description: 'Name, phone number or email.' } }, required: ['query'] },
  },
  new_joins: {
    run: newJoins,
    description: 'Members who joined in a period, compared with the previous equivalent period.',
    parameters: { type: 'object', properties: { period: PERIOD_PARAM } },
  },
  trainers_overview: {
    run: trainersOverview,
    description: 'Each trainer\'s active clients, at-risk clients, days checked in over the last 7 days, and how many members have no trainer.',
    parameters: { type: 'object', properties: {} },
  },
  at_risk_members: {
    run: atRiskMembers,
    description: 'Members drifting off their training (missed workouts, no logging, stalled progress), from the coaching engine.',
    parameters: { type: 'object', properties: {} },
  },
  propose_reminders: {
    run: proposeReminders,
    description: 'Prepare (NOT send) an in-app reminder to members in one group: expiring = renewal due, dues = payment pending, lapsed = did not renew. The owner must press Send in the app. Optionally narrow to one member by name.',
    parameters: {
      type: 'object',
      properties: {
        group: { type: 'string', enum: REMINDER_GROUPS },
        days: { type: 'integer', minimum: 0, maximum: 365, description: 'Window for expiring (ahead) or lapsed (back).' },
        member_name: { type: 'string', description: 'Only this member (partial name is fine).' },
      },
      required: ['group'],
    },
  },
};

export async function runOwnerTool(db, ctx, name, args = {}) {
  const tool = OWNER_TOOLS[name];
  if (!tool) throw Object.assign(new Error(`Unknown tool ${name}`), { status: 400 });
  return tool.run(db, ctx, args && typeof args === 'object' ? args : {});
}

/** The slice of a result a language model gets to read: enough to phrase
 *  an answer, capped so a 400-member list cannot blow the context. */
export function compactForModel(result) {
  return {
    headline: result.headline,
    stats: result.stats,
    items: (result.items || []).slice(0, 20).map(({ name, detail, value }) => ({ name, detail, value })),
    more_not_shown: Math.max(0, (result.items || []).length - 20) + (result.more || 0),
    reminder_draft_ready: !!result.proposal,
  };
}

export const todayFor = (tz) => dayKey(new Date(), tz);
