// REUSABLE WORKFLOWS -- the owner's recurring jobs as one request each.
// A workflow is built only from registered actions: it runs their reads
// (in parallel, each with its own permission check -- a part the person may
// not see is left out and said so), puts the results into one report, and
// names the lists it found so the next step can act on them ("send the
// ready ones a renewal reminder"). A workflow never writes by itself: any
// message it proposes is a separate registered action that goes through
// the confirmation sheet like every other change.
import { plural, nameList, inr, dayText } from '../text.js';
import { shiftDayKey } from '../../../utils/time.js';
import { allMembers, listItems, RUNNING } from './_util.js';
import { lastVisits } from './insights.js';

/** Run a registered read as part of a workflow. Permission is checked per part. */
async function part(ctx, id, params = {}) {
  const { getAction, permitted } = await import('../registry.js');
  const a = getAction(id);
  if (!a) return { id, skipped: 'missing' };
  if (!permitted(a, ctx.portal)) return { id, title: a.title, skipped: 'permission' };
  const p = { ...params };
  for (const [k, s] of Object.entries(a.slots || {})) if (p[k] === undefined && s.default !== undefined) p[k] = s.default;
  try {
    if (a.prepare) { const pr = await a.prepare(ctx, p); if (pr?.ask) return { id, title: a.title, skipped: 'needs_input' }; }
    const r = await a.run(ctx, p);
    return { id, title: a.title, sum: a.summarize(ctx, p, r) || {} };
  } catch (e) {
    return { id, title: a.title, skipped: 'error', error: e?.message };
  }
}
const parts = (ctx, list) => Promise.all(list.map(([id, params]) => part(ctx, id, params)));
const section = (x, title) => (x.sum?.display ? { title: title || x.title, display: x.sum.display } : x.sum?.text ? { title: title || x.title, display: { type: 'note', text: x.sum.text } } : null);
const leftOut = (xs) => {
  const miss = xs.filter((x) => x.skipped === 'permission').map((x) => x.title);
  const err = xs.filter((x) => x.skipped === 'error').map((x) => x.title);
  return [miss.length ? `Left out (your account can't see it): ${nameList(miss, 4)}.` : null, err.length ? `Could not load: ${nameList(err, 4)}.` : null].filter(Boolean).join(' ');
};
const firstSentence = (s) => String(s || '').split(/(?<=\.)\s/)[0];

export default [
  {
    id: 'workflows.briefing',
    module: 'workflows',
    title: 'Morning briefing',
    description: "The full morning report in one card: money in, check-ins, memberships ending this week, dues, enquiries to follow up, staff attendance and alerts.",
    risk: 'L1',
    permissions: ['dashboard.view'],
    routes: ['composed of: finance.revenue, attendance.today, members.expiring, payments.pending, leads.due, staff.attendance_today, alerts.list'],
    nav: 'today',
    output: 'report',
    slots: {},
    examples: ['give me a complete overview of my gym today', 'morning briefing', 'how is today looking'],
    async run(ctx) {
      const today = { from: ctx.today, to: ctx.today, label: 'today' };
      return { xs: await parts(ctx, [['finance.revenue', { range: today }], ['attendance.today', {}], ['members.expiring', { within: 7 }], ['payments.pending', {}], ['leads.due', {}], ['staff.attendance_today', {}], ['alerts.list', {}]]) };
    },
    summarize(ctx, p, r) {
      const ok = r.xs.filter((x) => x.sum);
      const TITLES = { 'finance.revenue': 'Money in today', 'attendance.today': 'Check-ins', 'members.expiring': 'Ending this week', 'payments.pending': 'Dues', 'leads.due': 'Enquiries to follow up', 'staff.attendance_today': 'Staff', 'alerts.list': 'Alerts' };
      const note = leftOut(r.xs);
      return {
        text: `Here is today. ${ok.map((x) => firstSentence(x.sum.text)).filter(Boolean).join(' ')}${note ? ` ${note}` : ''}`,
        speak: `Here is today. ${ok.slice(0, 4).map((x) => firstSentence(x.sum.speak || x.sum.text)).join(' ')}`,
        display: { type: 'report', sections: ok.map((x) => section(x, TITLES[x.id])).filter(Boolean), basis: { kind: 'actual', note: 'Each section is read live from its own page\'s data.' } },
        list: ok.find((x) => x.id === 'members.expiring')?.sum.list,
      };
    },
  },

  {
    id: 'workflows.renewal_desk',
    module: 'workflows',
    title: 'Renewal desk',
    description: 'Memberships ending soon, split into members who have cleared their dues (ready for a renewal reminder) and members who still owe money.',
    risk: 'L1',
    permissions: ['members.view'],
    routes: ['GET /manager/members'],
    nav: 'today',
    output: 'report',
    produces: 'members',
    slots: { within: { type: 'int', default: 7 } },
    examples: ['find memberships expiring this week and separate the ones who owe money', 'renewal desk'],
    async run(ctx, p) {
      const within = Math.max(1, Math.min(60, Number(p.within) || 7));
      const t = ctx.today;
      const until = shiftDayKey(t, within);
      const { members, truncated } = await allMembers(ctx, { status: 'ACTIVE' });
      const ending = members.filter((m) => m.endDate && m.endDate >= t && m.endDate <= until).sort((a, b) => String(a.endDate).localeCompare(String(b.endDate)));
      return { within, until, ready: ending.filter((m) => !(Number(m.outstanding) > 0)), owing: ending.filter((m) => Number(m.outstanding) > 0), truncated };
    },
    summarize(ctx, p, r) {
      const n = r.ready.length + r.owing.length;
      const owed = r.owing.reduce((s, m) => s + Number(m.outstanding), 0);
      const days = r.within === 7 ? 'this week' : `in the next ${r.within} days`;
      return {
        text: n ? `${plural(n, 'membership')} end ${days}. ${r.ready.length} ${r.ready.length === 1 ? 'has' : 'have'} cleared their dues and ${r.ready.length === 1 ? 'is' : 'are'} ready for a renewal reminder${r.ready.length ? ` (${nameList(r.ready.map((m) => m.name), 3)})` : ''}. ${r.owing.length} still owe ${inr(owed)}${r.owing.length ? ` (${nameList(r.owing.map((m) => m.name), 3)})` : ''}.${r.ready.length ? ' Say "send the ready ones a renewal reminder" and I\'ll prepare it.' : ''}` : `No membership ends ${days}.`,
        display: {
          type: 'report',
          sections: [
            { title: 'Ending', display: { type: 'metrics', items: [{ label: 'Ending', value: String(n) }, { label: 'Dues cleared', value: String(r.ready.length) }, { label: 'Still owe', value: String(r.owing.length), sub: owed ? inr(owed) : undefined }] } },
            ...(r.ready.length ? [{ title: 'Ready for a renewal reminder', display: { type: 'members', label: 'Dues cleared', total: r.ready.length, items: listItems(r.ready, (m) => `ends ${dayText(m.endDate, ctx.today)}`) } }] : []),
            ...(r.owing.length ? [{ title: 'Outstanding payments', display: { type: 'members', label: 'Still owe', total: r.owing.length, items: listItems(r.owing, (m) => `owes ${inr(m.outstanding)} · ends ${dayText(m.endDate, ctx.today)}`) } }] : []),
          ],
          basis: { kind: 'actual', note: 'Current memberships whose end date falls in the window, split by unpaid balance.' },
        },
        lists: {
          renewal_ready: { label: `members ending ${days} with dues cleared`, items: r.ready.map((m) => ({ id: m.id, name: m.name })) },
          renewal_owing: { label: `members ending ${days} who still owe`, items: r.owing.map((m) => ({ id: m.id, name: m.name })) },
        },
        // The working list is everyone ending, so "the ones who owe" and
        // "those who have cleared their dues" both narrow it.
        list: n ? { kind: 'members', label: `members ending ${days}`, items: [...r.ready, ...r.owing].map((m) => ({ id: m.id, name: m.name })) } : undefined,
        navigate: { page: 'today', params: {} },
      };
    },
  },

  {
    id: 'workflows.trainer_review',
    module: 'workflows',
    title: 'Trainer review',
    description: "A full review of all trainers in one report: each one's workload, clients at risk and client engagement side by side.",
    risk: 'L1',
    permissions: ['staff.manage'],
    routes: ['composed of: trainers.performance, insights.trainer_engagement'],
    nav: 'trainers',
    output: 'report',
    slots: {},
    examples: ['compare trainer workloads and client engagement', 'trainer performance review'],
    async run(ctx) { return { xs: await parts(ctx, [['trainers.performance', {}], ['insights.trainer_engagement', {}]]) }; },
    summarize(ctx, p, r) {
      const ok = r.xs.filter((x) => x.sum);
      const note = leftOut(r.xs);
      return { text: `${ok.map((x) => x.sum.text).join(' ')}${note ? ` ${note}` : ''}`, display: { type: 'report', sections: ok.map((x) => section(x)).filter(Boolean) }, navigate: { page: 'trainers', params: {} } };
    },
  },

  {
    id: 'workflows.monthly_review',
    module: 'workflows',
    title: 'Monthly business review',
    description: 'This month against last month: money in, revenue by plan and by renewals, collections, members joining and leaving, attendance, enquiries and trainers. Actual figures only; no profit (expenses are not recorded).',
    risk: 'L1',
    permissions: ['reports.financial', 'dashboard.view'],
    routes: ['composed of: finance.compare, insights.plan_revenue, insights.renewal_revenue, insights.collection, insights.retention, insights.attendance_drop, insights.lead_funnel, trainers.performance'],
    nav: 'reports',
    output: 'report',
    slots: {},
    examples: ['generate a complete monthly business report', 'monthly review', 'how did this month go'],
    async run(ctx) {
      return { xs: await parts(ctx, [['finance.compare', {}], ['insights.plan_revenue', {}], ['insights.renewal_revenue', {}], ['insights.collection', {}], ['insights.retention', {}], ['insights.attendance_drop', {}], ['insights.lead_funnel', {}], ['trainers.performance', {}]]) };
    },
    summarize(ctx, p, r) {
      const ok = r.xs.filter((x) => x.sum);
      const TITLES = { 'finance.compare': 'Money in', 'insights.plan_revenue': 'Plans', 'insights.renewal_revenue': 'Renewals', 'insights.collection': 'Collections', 'insights.retention': 'Members joining and leaving', 'insights.attendance_drop': 'Attendance', 'insights.lead_funnel': 'Enquiries', 'trainers.performance': 'Trainers' };
      const note = leftOut(r.xs);
      return {
        text: `Monthly review. ${ok.map((x) => firstSentence(x.sum.text)).join(' ')} Gym OS records money in, not expenses, so this review has no profit figure.${note ? ` ${note}` : ''}`,
        speak: `Here is your monthly review. ${ok.slice(0, 3).map((x) => firstSentence(x.sum.speak || x.sum.text)).join(' ')}`,
        display: { type: 'report', sections: ok.map((x) => section(x, TITLES[x.id])).filter(Boolean), basis: { kind: 'actual', note: 'Every section is an actual figure from the gym\'s records; each says how it was counted.' } },
        navigate: { page: 'reports', params: {} },
      };
    },
  },

  {
    id: 'workflows.attendance_watch',
    module: 'workflows',
    title: 'Attendance monitoring',
    description: 'A full attendance check-up in one report: falling visits, members who stopped coming, and the busiest and quietest days.',
    risk: 'L1',
    permissions: ['attendance.view', 'members.view'],
    routes: ['composed of: insights.declining, insights.inactive_members, insights.attendance_patterns'],
    nav: 'attendance',
    output: 'report',
    produces: 'members',
    slots: {},
    examples: ['identify members with declining attendance', 'attendance monitoring'],
    async run(ctx) { return { xs: await parts(ctx, [['insights.declining', {}], ['insights.inactive_members', { days: 14 }], ['insights.attendance_patterns', {}]]) }; },
    summarize(ctx, p, r) {
      const ok = r.xs.filter((x) => x.sum);
      const note = leftOut(r.xs);
      const dec = ok.find((x) => x.id === 'insights.declining');
      return {
        text: `${ok.map((x) => firstSentence(x.sum.text)).join(' ')}${note ? ` ${note}` : ''}`,
        display: { type: 'report', sections: ok.map((x) => section(x)).filter(Boolean) },
        list: dec?.sum.list,
        lists: dec?.sum.list ? { declining: { label: dec.sum.list.label, items: dec.sum.list.items } } : undefined,
      };
    },
  },
];
