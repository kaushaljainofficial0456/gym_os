// Business insight: inactive members, retention and churn, today's
// worklist, and a one-line "how is the gym doing". Every number is either
// read from an existing report or computed by a rule stated in `basis`.
import { inr, plural, nameList, dayText, daysBetween, firstName, pct } from '../text.js';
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
    // Also the win-back list: the Win-back workflow was this same query and
    // is merged into it.
    description: 'Active members with no visit in the last N days (15 by default), longest gone first: the win-back list, ready for a come-back message.',
    risk: 'L1',
    permissions: ['members.view', 'attendance.view'],
    slots: { days: { type: 'int', default: 15 } },
    examples: ['which members have not visited in 15 days', "who hasn't come in two weeks", 'win back inactive members'],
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
        lists: n ? { win_back: { label: `members not seen in ${r.days} days`, items: r.rows.map((m) => ({ id: m.id, name: m.name })) } } : undefined,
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
    description: 'What to do today, most important first: money to collect, renewals to chase, enquiries to call back, birthdays.',
    risk: 'L1',
    permissions: ['dashboard.view'],
    slots: {},
    examples: ['what do I need to do today', "what's on today", 'daily briefing'],
    async run(ctx) { return get(ctx, '/manager/today'); },
    summarize(ctx, p, r) {
      const dues = r.dues || [];
      const owed = dues.reduce((s, m) => s + Number(m.outstanding || 0), 0);
      const bdays = (r.birthdays || []).filter((b) => b.today);
      // What to do first, said like a person: money in hand, then renewals,
      // then enquiries. Nothing is listed that is zero.
      const jobs = [];
      if (owed > 0) jobs.push({ v: owed, say: `collect ${inr(owed)} from ${plural(dues.length, 'member')}${dues.length > 1 ? `; ${firstName(dues[0].name)} owes the most, ${inr(dues[0].outstanding)}` : ` (${dues[0].name})`}` });
      if (r.renewals.length) {
        // the ones about to end first (soonest first), then the most recently lapsed
        const ahead = r.renewals.filter((m) => m.endDate && m.endDate >= ctx.today);
        const lapsed = r.renewals.filter((m) => !m.endDate || m.endDate < ctx.today).sort((a, b) => String(b.endDate || '').localeCompare(String(a.endDate || '')));
        const soon = [...ahead, ...lapsed].slice(0, 2).map((m) => `${firstName(m.name)}${m.endDate ? (m.endDate < ctx.today ? ` (ended ${dayText(m.endDate, ctx.today)})` : m.endDate === ctx.today ? ' (ends today)' : ` (ends ${dayText(m.endDate, ctx.today)})`) : ''}`);
        jobs.push({ v: 1, say: `chase ${plural(r.renewals.length, 'renewal')}, starting with ${nameList(soon)}` });
      }
      if (r.leads?.length) jobs.push({ v: 0, say: `call back ${plural(r.leads.length, 'enquiry', 'enquiries')}` });
      const order = ['First', 'Then', 'And'];
      const said = jobs.map((j, i) => `${order[Math.min(i, 2)]}, ${j.say}.`);
      const lead = jobs.length === 0 ? 'A clear day: nothing owed, no renewals to chase and no enquiries waiting.'
        : jobs.length === 1 ? `One thing today: ${jobs[0].say}.` : `${jobs.length === 2 ? 'Two' : 'Three'} things today. ${said.join(' ')}`;
      const extra = [
        bdays.length ? `It's ${nameList(bdays.map((b) => firstName(b.name)))}'s birthday.` : null,
        r.checkinsToday ? `${plural(r.checkinsToday, 'check-in')} so far.` : null,
      ].filter(Boolean).join(' ');
      return {
        text: `${lead}${extra ? ` ${extra}` : ''}`,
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
    description: 'How the gym is doing in one line: a verdict, active members, memberships ending soon, money collected this month and visits against last week.',
    risk: 'L1',
    permissions: ['dashboard.view'],
    slots: {},
    examples: ['how is the gym doing', 'give me a summary', 'quick update'],
    async run(ctx) { return get(ctx, '/manager/dashboard'); },
    summarize(ctx, p, r) {
      const m = r.membership || {};
      const f = r.finance || null;
      // A verdict first, from money against the same number of days just
      // before, and visits this week against last week. Then the numbers.
      const days = r.range ? daysBetween(r.range.from, r.range.to) + 1 : 0;
      const dMoney = f && days >= 5 && r.previous?.collectedInRange != null ? pct(f.collectedInRange ?? 0, r.previous.collectedInRange) : null;
      const v = Array.isArray(r.visits) && r.visits.length >= 14 ? r.visits : null;
      const thisWeek = v ? v.slice(7).reduce((a, x) => a + x.count, 0) : null;
      const lastWeek = v ? v.slice(0, 7).reduce((a, x) => a + x.count, 0) : null;
      const dVisits = v && lastWeek ? pct(thisWeek, lastWeek) : null;
      const moves = [dMoney, dVisits].filter((x) => x != null);
      const up = moves.filter((x) => x >= 5).length;
      const down = moves.filter((x) => x <= -5).length;
      const verdict = !moves.length ? '' : up && down ? 'Mixed. ' : up ? 'Looking good. ' : down ? 'Slower than usual. ' : 'Steady. ';
      const change = (d) => (d == null ? '' : Math.round(d) > 0 ? `, up ${Math.round(d)}%` : Math.round(d) < 0 ? `, down ${Math.abs(Math.round(d))}%` : ', level');
      const bits = [];
      if (f) bits.push(`${inr(f.collectedInRange ?? 0)} collected this month${dMoney != null ? `${change(dMoney)} on the ${days} days before` : ''}`);
      bits.push(`${plural(m.active || 0, 'active member')}${m.expiringSoon ? `, ${m.expiringSoon} ending this week` : ''}`);
      if (f && f.pendingAmount > 0) bits.push(`${inr(f.pendingAmount)} owed`);
      if (v) bits.push(`${plural(thisWeek, 'visit')} in the last 7 days${change(dVisits)}`);
      if (r.checkinsToday) bits.push(`${plural(r.checkinsToday, 'check-in')} today`);
      return {
        text: `${verdict}${bits.map((b, i) => (i ? b : b.replace(/^./, (c) => c.toUpperCase()))).join('. ')}.`,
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
