// Business insight: inactive members, retention and churn, today's
// worklist, and a one-line "how is the gym doing". Every number is either
// read from an existing report or computed by a rule stated in `basis`.
import { inr, plural, nameList, dayText, daysBetween } from '../text.js';
import { dayKey, shiftDayKey } from '../../../utils/time.js';
import { get, allMembers, listItems, scopedRead } from './_util.js';

/**
 * Last visit per member: the latest desk check-in (attendance) or door
 * entry (access_events), whichever is later, as a gym-calendar day.
 * Read-only.
 */
export async function lastVisits(ctx) {
  // Inside the gym's own scope on Postgres (row security), and filtered by
  // org_id in SQL as well, so a read never depends on one of the two.
  const [desk, door] = await scopedRead(ctx, (db) => Promise.all([
    db.q('SELECT client_id, MAX(date) AS last FROM attendance WHERE org_id = ? AND present = 1 GROUP BY client_id', [ctx.orgId]),
    db.q(`SELECT client_id, MAX(occurred_at) AS last FROM access_events WHERE org_id = ? AND event_type = 'ENTRY' AND client_id IS NOT NULL GROUP BY client_id`, [ctx.orgId]).catch(() => []),
  ]));
  const out = new Map();
  for (const r of desk) if (r.last) out.set(r.client_id, String(r.last).slice(0, 10));
  for (const r of door) {
    if (!r.last) continue;
    const d = dayKey(new Date(r.last), ctx.tz);
    if (!out.has(r.client_id) || d > out.get(r.client_id)) out.set(r.client_id, d);
  }
  return out;
}

export default [
  {
    id: 'insights.inactive_members',
    module: 'insights',
    title: 'Members who stopped coming',
    description: 'Active members with no visit in the last N days (15 by default).',
    risk: 'L1',
    permissions: ['members.view', 'attendance.view'],
    slots: { days: { type: 'int', default: 15 } },
    examples: ['which members have not visited in 15 days', "who hasn't come in two weeks"],
    async run(ctx, p) {
      const days = Math.max(1, Math.min(365, Number(p.days) || 15));
      const cutoff = shiftDayKey(ctx.today, -days);
      const [{ members, truncated }, visits] = await Promise.all([allMembers(ctx, { status: 'ACTIVE', sort: 'name', dir: 'asc' }), lastVisits(ctx)]);
      const rows = members
        .filter((m) => String(m.registeredAt || '').slice(0, 10) <= cutoff) // joined recently: too early to call
        .map((m) => ({ ...m, last: visits.get(m.id) || null }))
        .filter((m) => !m.last || m.last <= cutoff)
        .sort((a, b) => String(a.last || '').localeCompare(String(b.last || '')));
      return { days, cutoff, rows, truncated, active: members.length };
    },
    summarize(ctx, p, r) {
      const n = r.rows.length;
      const never = r.rows.filter((m) => !m.last).length;
      return {
        text: n ? `${plural(n, 'active member')} ${n === 1 ? 'has' : 'have'} not visited in ${r.days} days${never ? ` (${never} never checked in)` : ''}: ${nameList(r.rows.map((m) => m.name), 4)}.` : `Every active member has visited in the last ${r.days} days.`,
        display: {
          type: 'members', label: `No visit in ${r.days} days`, total: n, truncated: r.truncated,
          items: listItems(r.rows.slice(0, 100), (m) => (m.last ? `last visit ${dayText(m.last, ctx.today)} · ${daysBetween(m.last, ctx.today)} days ago` : 'no visit recorded')),
          basis: { kind: 'actual', note: `Last visit is the latest desk check-in or door entry. Members who joined in the last ${r.days} days are left out. ${n} of ${r.active} active members.` },
        },
        list: { kind: 'members', label: `members with no visit in ${r.days} days`, items: r.rows.map((m) => ({ id: m.id, name: m.name })) },
      };
    },
  },

  {
    id: 'insights.retention',
    module: 'insights',
    title: 'Retention and churn',
    description: 'Joins, departures and churn over six months, and the renewal rate over the last 90 days.',
    risk: 'L1',
    permissions: ['reports.financial', 'staff.manage'],
    slots: {},
    examples: ["what's my churn", 'how is retention', 'renewal rate'],
    async run(ctx) {
      const [a, rep] = await Promise.all([
        get(ctx, '/admin/analytics', { months: 6 }),
        get(ctx, '/manager/reports', { from: shiftDayKey(ctx.today, -89), to: ctx.today }),
      ]);
      return { a, rep };
    },
    summarize(ctx, p, r) {
      const t = r.a.totals || {};
      const m = r.rep.members || {};
      const churn = r.a.churnPct == null ? 'no churn figure yet' : `churn ${r.a.churnPct}%`;
      const renew = m.renewalRate == null ? 'no memberships ended in the last 90 days' : `${m.renewalRate}% of memberships that ended in the last 90 days were renewed`;
      return {
        text: `Last 6 months: ${plural(t.joined || 0, 'member')} joined, ${t.left || 0} left, ${churn}. ${renew.replace(/^./, (x) => x.toUpperCase())}.`,
        display: {
          type: 'metrics', label: 'Retention',
          items: [
            { label: 'Churn (6 mo)', value: r.a.churnPct == null ? '—' : `${r.a.churnPct}%` },
            { label: 'Joined', value: t.joined || 0 },
            { label: 'Left', value: t.left || 0 },
            { label: 'Renewal rate (90 d)', value: m.renewalRate == null ? '—' : `${m.renewalRate}%`, sub: `${m.renewals || 0} of ${m.expirations || 0}` },
          ],
          basis: { kind: 'actual', note: 'Churn = members whose last membership ended (or was cancelled) ÷ (active now + those who left). Renewal = another membership started within 30 days of the end.' },
        },
        navigate: { page: 'analytics' },
      };
    },
  },

  {
    id: 'insights.today',
    module: 'insights',
    title: "Today's worklist",
    description: 'Renewals due, money owed, enquiries to follow up and birthdays today.',
    risk: 'L1',
    permissions: ['dashboard.view'],
    slots: {},
    examples: ['what do I need to do today', "what's on today", 'daily briefing'],
    async run(ctx) { return get(ctx, '/manager/today'); },
    summarize(ctx, p, r) {
      const dues = r.dues || [];
      const owed = dues.reduce((s, m) => s + Number(m.outstanding || 0), 0);
      const bdays = (r.birthdays || []).filter((b) => b.today);
      const parts = [
        `${plural(r.renewals.length, 'renewal')} to chase`,
        r.dues ? `${plural(dues.length, 'member')} owing ${inr(owed)}` : null,
        r.leads ? `${plural(r.leads.length, 'enquiry', 'enquiries')} to follow up` : null,
        bdays.length ? `${plural(bdays.length, 'birthday')} today (${nameList(bdays.map((b) => b.name))})` : null,
        `${plural(r.checkinsToday, 'check-in')} so far`,
      ].filter(Boolean);
      return {
        text: `Today: ${parts.join(', ')}.`,
        display: {
          type: 'metrics', label: 'Today',
          items: [
            { label: 'Renewals', value: r.renewals.length },
            r.dues ? { label: 'Owing', value: inr(owed), sub: plural(dues.length, 'member') } : null,
            r.leads ? { label: 'Enquiries', value: r.leads.length } : null,
            { label: 'Birthdays', value: bdays.length },
            { label: 'Check-ins', value: r.checkinsToday },
          ].filter(Boolean),
        },
        list: { kind: 'members', label: 'members due to renew', items: r.renewals.map((m) => ({ id: m.id, name: m.name })) },
        navigate: { page: 'today' },
      };
    },
  },

  {
    id: 'insights.summary',
    module: 'insights',
    title: 'How the gym is doing',
    description: 'Active members, expiring soon, collected this month, money due and check-ins today in one line.',
    risk: 'L1',
    permissions: ['dashboard.view'],
    slots: {},
    examples: ['how is the gym doing', 'give me a summary', 'quick update'],
    async run(ctx) { return get(ctx, '/manager/dashboard'); },
    summarize(ctx, p, r) {
      const m = r.membership || {};
      const f = r.finance || null;
      const parts = [`${plural(m.active || 0, 'active member')}`, `${m.expiringSoon || 0} expiring this week`];
      if (f) parts.push(`${inr(f.collectedInRange ?? 0)} collected this month`, `${inr(f.pendingAmount ?? 0)} due`);
      if (r.checkinsToday != null) parts.push(`${plural(r.checkinsToday, 'check-in')} today`);
      return {
        text: `${parts.join(', ')}.`,
        display: {
          type: 'metrics', label: 'Gym at a glance',
          items: [
            { label: 'Active', value: m.active || 0 },
            { label: 'Expiring', value: m.expiringSoon || 0, sub: 'next 7 days' },
            f ? { label: 'Collected', value: inr(f.collectedInRange ?? 0), sub: 'this month' } : null,
            f ? { label: 'Due', value: inr(f.pendingAmount ?? 0) } : null,
            r.checkinsToday != null ? { label: 'Check-ins', value: r.checkinsToday, sub: 'today' } : null,
          ].filter(Boolean),
          basis: { kind: 'actual', note: 'The Manager Portal dashboard figures.' },
        },
        navigate: { page: 'portal' },
      };
    },
  },
];
