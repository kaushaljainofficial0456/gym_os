// Finance: revenue for a day or range, the monthly report, this month vs
// last, the 6-month trend. Every number comes from GET /manager/reports or
// /manager/dashboard -- the same figures the Reports page shows.
import { inr, plural, pct, monthName, monthStart, prevMonthStart, lastDayOfMonth, dayText } from '../text.js';
import { get, METHOD_WORDS } from './_util.js';

const BASIS = { kind: 'actual', note: 'Payments by the date they were paid, minus refunds made in the same period -- the same figures as Reports.' };

function rangeLabel(r, today) {
  if (r.label) return r.label;
  if (r.from === r.to) return r.from === today ? 'today' : `on ${dayText(r.from, today)}`;
  return `${dayText(r.from, today)} – ${dayText(r.to, today)}`;
}

/** Same day-of-month last month, clipped to that month's length. */
export function sameDayLastMonth(today) {
  const start = prevMonthStart(today);
  const last = lastDayOfMonth(start);
  const day = Math.min(Number(today.slice(8, 10)), Number(last.slice(8, 10)));
  return `${start.slice(0, 8)}${String(day).padStart(2, '0')}`;
}

export default [
  {
    id: 'finance.revenue',
    module: 'finance',
    title: 'Revenue collected',
    description: 'Money collected today, on a day, this week, this month or any range.',
    risk: 'L1',
    permissions: ['reports.financial'],
    slots: { range: { type: 'range' } },
    examples: ["what's today's revenue", 'how much did we collect this month', 'revenue yesterday'],
    async run(ctx, p) {
      const range = { from: p.range?.from || ctx.today, to: p.range?.to || ctx.today, label: p.range?.label };
      const rep = await get(ctx, '/manager/reports', { from: range.from, to: range.to });
      // "how are collections?" early in the day: nothing yet today says
      // little, so the month so far comes with it
      let month = null;
      if (!p.range && !rep.finance?.payments && ctx.today.slice(8) !== '01') {
        month = (await get(ctx, '/manager/reports', { from: monthStart(ctx.today), to: ctx.today })).finance;
      }
      return { range, finance: rep.finance, members: rep.members, month };
    },
    summarize(ctx, p, r) {
      const f = r.finance;
      const label = rangeLabel(r.range, ctx.today);
      const refunds = f.refunds > 0 ? ` That is after ${inr(f.refunds)} in refunds.` : '';
      const top = (f.byMethod || []).slice().sort((a, b) => b.amount - a.amount)[0];
      return {
        text: f.payments ? `You collected ${inr(f.collected)} ${label} from ${plural(f.payments, 'payment')}.${refunds}`
          : `No money collected ${label}${!r.range?.to || r.range.to >= ctx.today ? ' yet' : ''}.${r.month?.payments ? ` This month so far: ${inr(r.month.collected)} from ${plural(r.month.payments, 'payment')}.` : ''}`,
        speak: f.payments ? `${inr(f.collected).replace('₹', '')} rupees collected ${label}, from ${plural(f.payments, 'payment')}.` : undefined,
        display: {
          type: 'metric', label: `Collected ${label}`, value: inr(f.collected), sub: [`${plural(f.payments || 0, 'payment')}`, top ? `mostly ${METHOD_WORDS[top.key] || top.key}` : null, f.refunds ? `${inr(f.refunds)} refunded` : null].filter(Boolean).join(' · '), basis: BASIS,
        },
        navigate: { page: 'reports', params: { from: r.range.from, to: r.range.to } },
      };
    },
  },

  {
    id: 'finance.report',
    module: 'finance',
    title: 'Finance report',
    description: 'The finance report for a month or range: collected, refunds, dues, new members, renewals, by plan and method.',
    risk: 'L1',
    permissions: ['reports.financial'],
    slots: { range: { type: 'range' } },
    examples: ['give me the monthly finance report', 'finance report for last month'],
    async run(ctx, p) {
      const range = { from: p.range?.from || monthStart(ctx.today), to: p.range?.to || ctx.today, label: p.range?.label || `for ${monthName(ctx.today)} so far` };
      const rep = await get(ctx, '/manager/reports', { from: range.from, to: range.to });
      return { ...rep, range }; // the report's own range has no label
    },
    summarize(ctx, p, r) {
      const f = r.finance;
      const m = r.members;
      const label = rangeLabel(r.range, ctx.today);
      const plan = (f.byPlan || []).slice().sort((a, b) => b.amount - a.amount)[0];
      const method = (f.byMethod || []).slice().sort((a, b) => b.amount - a.amount)[0];
      const renew = m.renewalRate == null ? 'no memberships ended' : `${m.renewalRate}% renewal rate`;
      return {
        text: `Report ${label}: ${inr(f.collected)} collected from ${plural(f.payments, 'payment')}${f.refunds ? `, ${inr(f.refunds)} refunded` : ''}. ${inr(f.pendingDues)} is still due. ${plural(m.newRegistrations, 'new member')}, ${plural(m.renewals, 'renewal')}, ${renew}.`,
        display: {
          type: 'metrics', label: `Finance ${label}`,
          items: [
            { label: 'Collected', value: inr(f.collected), sub: plural(f.payments, 'payment') },
            { label: 'Refunds', value: inr(f.refunds) },
            { label: 'Still due', value: inr(f.pendingDues) },
            { label: 'New members', value: m.newRegistrations },
            { label: 'Renewals', value: m.renewals, sub: m.renewalRate == null ? 'none ended' : `${m.renewalRate}% of ${m.expirations} ending` },
            plan ? { label: 'Top plan', value: plan.key, sub: inr(plan.amount) } : null,
            method ? { label: 'Top method', value: METHOD_WORDS[method.key] || method.key, sub: inr(method.amount) } : null,
          ].filter(Boolean),
          basis: BASIS,
        },
        navigate: { page: 'reports', params: { from: r.range.from, to: r.range.to } },
      };
    },
  },

  {
    id: 'finance.compare',
    module: 'finance',
    title: 'This month vs last month',
    description: 'Collections and new members this month so far against the same days last month, and last month in full.',
    risk: 'L1',
    permissions: ['reports.financial'],
    slots: {},
    examples: ['compare this month with last month', 'how are we doing vs last month'],
    async run(ctx) {
      const t = ctx.today;
      const thisFrom = monthStart(t);
      const lastFrom = prevMonthStart(t);
      const lastSame = sameDayLastMonth(t);
      const lastEnd = lastDayOfMonth(lastFrom);
      const [now, then, full] = await Promise.all([
        get(ctx, '/manager/reports', { from: thisFrom, to: t }),
        get(ctx, '/manager/reports', { from: lastFrom, to: lastSame }),
        get(ctx, '/manager/reports', { from: lastFrom, to: lastEnd }),
      ]);
      return { t, thisFrom, lastFrom, lastSame, lastEnd, now, then, full };
    },
    summarize(ctx, p, r) {
      const a = r.now.finance.collected;
      const b = r.then.finance.collected;
      const d = pct(a, b);
      const dir = d == null ? '' : d > 0 ? `up ${d}%` : d < 0 ? `down ${Math.abs(d)}%` : 'level';
      const thisM = monthName(r.t);
      const lastM = monthName(r.lastFrom);
      return {
        text: `${thisM} so far: ${inr(a)}. Same point in ${lastM}: ${inr(b)}${dir ? `, ${dir}` : ''}. ${lastM} finished at ${inr(r.full.finance.collected)}. New members: ${r.now.members.newRegistrations} vs ${r.then.members.newRegistrations}.`,
        display: {
          type: 'compare', label: `${thisM} vs ${lastM}`, unit: 'inr',
          a: { label: `${thisM} 1–${Number(r.t.slice(8))}`, value: a },
          b: { label: `${lastM} 1–${Number(r.lastSame.slice(8))}`, value: b },
          delta: d,
          extra: [
            { label: `${lastM} in full`, value: inr(r.full.finance.collected) },
            { label: 'New members', value: `${r.now.members.newRegistrations} vs ${r.then.members.newRegistrations}` },
            { label: 'Renewals', value: `${r.now.members.renewals} vs ${r.then.members.renewals}` },
          ],
          basis: { kind: 'actual', note: 'Like for like: the same number of days into each month. Payments by paid date, minus refunds.' },
        },
        navigate: { page: 'reports' },
      };
    },
  },

  {
    id: 'finance.trend',
    module: 'finance',
    title: 'Revenue trend',
    description: 'Money collected in each of the last six months.',
    risk: 'L1',
    permissions: ['reports.financial', 'dashboard.view'],
    slots: {},
    examples: ['show the revenue trend', 'revenue over the last 6 months'],
    async run(ctx) { return get(ctx, '/manager/dashboard'); },
    summarize(ctx, p, r) {
      const trend = r.finance?.trend || [];
      const best = trend.slice().sort((x, y) => y.amount - x.amount)[0];
      const last = trend[trend.length - 1];
      return {
        text: trend.length ? `Over the last ${trend.length} months the best was ${monthName(`${best.key}-01`)} at ${inr(best.amount)}. ${monthName(`${last.key}-01`)} so far: ${inr(last.amount)}.` : 'No revenue recorded yet.',
        display: { type: 'bars', label: 'Collected per month', unit: 'inr', items: trend.map((x) => ({ label: monthName(`${x.key}-01`).slice(0, 3), value: x.amount, display: inr(x.amount) })), basis: BASIS },
        navigate: { page: 'reports' },
      };
    },
  },
];
