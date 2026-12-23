// Business intelligence for Jarvis 2.0: explainable answers to "why" and
// "which" questions, from the gym's own records. Every figure is either a
// count read from the database or a rule stated in `basis`; a risk score or
// a "reason" is labelled an estimate, never presented as fact. No profit:
// Gym OS records money in, not expenses.
import { inr, plural, nameList, dayText, daysBetween, pct, monthStart, prevMonthStart, lastDayOfMonth } from '../text.js';
import { shiftDayKey } from '../../../utils/time.js';
import { get, allMembers, listItems, visitDays, trainerOf, scopedRead, RUNNING } from './_util.js';
import { lastVisits } from './insights.js';
import { loadTrainers } from '../resolve.js';
import { dayStartUtc } from '../../../utils/time.js';

const WEEKDAY = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const weekdayOf = (key) => new Date(`${key}T00:00:00Z`).getUTCDay();
const countIn = (days, from, to) => { let n = 0; for (const d of days || []) if (d >= from && d <= to) n += 1; return n; };
const signed = (n) => (n > 0 ? `+${n}` : `${n}`);
const pctText = (p) => (p == null ? 'n/a' : `${p > 0 ? '+' : ''}${p}%`);

/** Recent vs earlier visits for each running member: the core of several insights. */
async function visitTrend(ctx, { window = 14 } = {}) {
  const t = ctx.today;
  const recentFrom = shiftDayKey(t, -(window - 1));
  const priorFrom = shiftDayKey(t, -(window * 2 - 1));
  const priorTo = shiftDayKey(t, -window);
  const [{ members, truncated }, days] = await Promise.all([allMembers(ctx, {}), visitDays(ctx, priorFrom, t)]);
  const rows = members.filter((m) => RUNNING.has(m.status)).map((m) => {
    const d = days.get(m.id);
    return { ...m, recent: countIn(d, recentFrom, t), prior: countIn(d, priorFrom, priorTo) };
  });
  return { rows, truncated, window, recentFrom, priorFrom, priorTo };
}
const declining = (m) => m.prior >= 4 && m.recent <= m.prior / 2;

export default [
  {
    id: 'insights.at_risk',
    module: 'analytics',
    title: 'Members at risk of leaving',
    description: 'Running members showing warning signs: no recent visits, visits falling, membership ending without renewal, or money owed. A rule-based score, not a prediction.',
    risk: 'L1',
    permissions: ['members.view', 'attendance.view'],
    routes: ['GET /manager/members', 'read attendance, access_events'],
    nav: 'members',
    output: 'members',
    produces: 'members',
    slots: {},
    examples: ['which members are at risk of leaving', 'who might quit', 'members likely to churn'],
    async run(ctx) {
      const [{ rows, truncated }, last] = await Promise.all([visitTrend(ctx, { window: 14 }), lastVisits(ctx)]);
      const t = ctx.today;
      const scored = rows.map((m) => {
        const why = [];
        let score = 0;
        const lv = last.get(m.id) || null;
        const idle = lv ? daysBetween(lv, t) : null;
        const joinedDays = daysBetween(String(m.registeredAt || t).slice(0, 10), t);
        if ((idle == null && joinedDays > 14) || idle >= 14) { score += 3; why.push(idle == null ? 'never checked in' : `no visit for ${idle} days`); }
        else if (declining(m)) { score += 2; why.push(`visits fell from ${m.prior} to ${m.recent} in two weeks`); }
        if (m.endDate && m.endDate >= t && daysBetween(t, m.endDate) <= 14) { score += 2; why.push(`membership ends ${dayText(m.endDate, t)}`); }
        if (Number(m.outstanding) > 0) { score += 1; why.push(`owes ${inr(m.outstanding)}`); }
        if (joinedDays <= 60 && m.recent + m.prior <= 2 && joinedDays > 14) { score += 1; why.push('new and not settling in'); }
        return { ...m, score, why, last: lv };
      }).filter((m) => m.score >= 3).sort((a, b) => b.score - a.score || String(a.name).localeCompare(String(b.name)));
      return { rows: scored, truncated, running: rows.length };
    },
    summarize(ctx, p, r) {
      const n = r.rows.length;
      const high = r.rows.filter((m) => m.score >= 5).length;
      return {
        text: n ? `${plural(n, 'member')} show warning signs${high ? ` (${high} strongly)` : ''}: ${nameList(r.rows.map((m) => m.name), 4)}. Top reason for ${r.rows[0].name}: ${r.rows[0].why[0]}.` : `No running member shows two or more warning signs right now (${plural(r.running, 'member')} checked).`,
        display: {
          type: 'members', label: 'At risk of leaving', total: n, truncated: r.truncated,
          items: listItems(r.rows.slice(0, 100), (m) => m.why.join(' · ')),
          basis: { kind: 'estimate', note: 'A rule-based score from records, not a prediction: no visit for 14+ days or never (3), visits halved over two weeks (2), membership ending within 14 days (2), money owed (1), new and not settling in (1). Members scoring 3 or more are listed.' },
        },
        list: { kind: 'members', label: 'members at risk of leaving', items: r.rows.map((m) => ({ id: m.id, name: m.name })) },
        navigate: { page: 'members', params: {} },
      };
    },
  },

  {
    id: 'insights.attendance_drop',
    module: 'analytics',
    title: 'Why attendance changed',
    description: 'Compares visits this month so far with the same days last month and breaks the change down: regulars who stopped (and whether their membership ended), new members, and weekdays.',
    risk: 'L1',
    permissions: ['attendance.view', 'members.view'],
    routes: ['GET /manager/members', 'read attendance, access_events'],
    nav: 'attendance',
    output: 'report',
    produces: 'members',
    slots: {},
    examples: ['why has attendance fallen this month', 'why are fewer people coming', 'is attendance down'],
    async run(ctx) {
      const t = ctx.today;
      const aFrom = monthStart(t);
      const n = daysBetween(aFrom, t) + 1;
      const bFrom = prevMonthStart(t);
      const bLast = lastDayOfMonth(bFrom);
      const bTo = [shiftDayKey(bFrom, n - 1), bLast].sort()[0];
      const [{ members }, days] = await Promise.all([allMembers(ctx, {}), visitDays(ctx, bFrom, t)]);
      const byId = new Map(members.map((m) => [m.id, m]));
      let a = 0; let b = 0;
      const wa = Array(7).fill(0); const wb = Array(7).fill(0);
      const stopped = []; const started = [];
      for (const [id, set] of days) {
        let ia = 0; let ib = 0;
        for (const d of set) {
          if (d >= aFrom && d <= t) { ia += 1; wa[weekdayOf(d)] += 1; }
          else if (d >= bFrom && d <= bTo) { ib += 1; wb[weekdayOf(d)] += 1; }
        }
        a += ia; b += ib;
        if (ib >= 3 && ia === 0) stopped.push({ id, prior: ib, m: byId.get(id) });
        if (ia > 0 && ib === 0) started.push({ id, m: byId.get(id) });
      }
      const stillRunning = stopped.filter((s) => s.m && RUNNING.has(s.m.status));
      const ended = stopped.filter((s) => s.m && ['EXPIRED', 'CANCELLED', 'NO_MEMBERSHIP'].includes(s.m.status));
      const paused = stopped.filter((s) => s.m && s.m.status === 'PAUSED');
      const weekdays = WEEKDAY.map((label, i) => ({ label, a: wa[i], b: wb[i], delta: wa[i] - wb[i] }));
      return { a, b, aFrom, t, bFrom, bTo, n, stopped, stillRunning, ended, paused, started, weekdays, change: pct(a, b) };
    },
    summarize(ctx, p, r) {
      const dir = r.a < r.b ? 'down' : r.a > r.b ? 'up' : 'flat';
      const reasons = [];
      if (r.ended.length) reasons.push(`${plural(r.ended.length, 'regular')} stopped after their membership ended`);
      if (r.paused.length) reasons.push(`${r.paused.length} ${r.paused.length === 1 ? 'is' : 'are'} on a freeze`);
      if (r.stillRunning.length) reasons.push(`${r.stillRunning.length} with a running membership simply stopped coming`);
      if (r.started.length) reasons.push(`${plural(r.started.length, 'member')} came this month who didn't last month`);
      const worst = [...r.weekdays].sort((x, y) => x.delta - y.delta)[0];
      const head = r.b === 0 && r.a === 0 ? 'No visits are recorded for this month or last month yet.'
        : `Visits are ${dir}: ${r.a} in the first ${plural(r.n, 'day')} of this month against ${r.b} on the same days last month (${pctText(r.change)}).`;
      return {
        text: `${head}${reasons.length ? ` Where it came from: ${reasons.join('; ')}.` : ''}${worst && worst.delta < 0 ? ` ${worst.label}days fell most (${signed(worst.delta)}).` : ''}`,
        display: {
          type: 'report',
          sections: [
            { title: 'Visits', display: { type: 'compare', label: 'Member visits', unit: 'count', a: { label: `This month (${r.n} days)`, value: r.a }, b: { label: 'Same days last month', value: r.b }, delta: r.change } },
            { title: 'Where the change came from', display: { type: 'metrics', items: [
              { label: 'Regulars who stopped', value: String(r.stopped.length), sub: '3+ visits last month, none this month' },
              { label: 'Membership ended', value: String(r.ended.length) },
              { label: 'Frozen', value: String(r.paused.length) },
              { label: 'Still paying, not coming', value: String(r.stillRunning.length) },
              { label: 'New faces this month', value: String(r.started.length) },
            ] } },
            { title: 'By weekday', display: { type: 'bars', label: 'Visits this month by weekday', unit: 'count', items: r.weekdays.map((w) => ({ label: w.label, value: w.a, sub: `last month ${w.b} (${signed(w.delta)})` })) } },
            ...(r.stillRunning.length ? [{ title: 'Still paying, stopped coming', display: { type: 'members', label: 'Worth a call', total: r.stillRunning.length, items: listItems(r.stillRunning.map((s) => s.m).slice(0, 50), (m) => `${m.planName || m.plan?.name || 'membership'} until ${m.endDate ? dayText(m.endDate, ctx.today) : '—'}`) } }] : []),
          ],
          basis: { kind: 'actual', note: 'Counts are member visits (desk check-ins and door entries, one per member per day) on the same calendar days of each month. The groups show where the change came from; they are not proof of why.' },
        },
        list: r.stillRunning.length ? { kind: 'members', label: 'members who are still paying but stopped coming', items: r.stillRunning.map((s) => ({ id: s.id, name: s.m.name })) } : undefined,
      };
    },
  },

  {
    id: 'insights.declining',
    module: 'analytics',
    title: 'Members whose attendance is falling',
    description: 'Running members whose visits in the last two weeks are half or less of the two weeks before (at least 4 visits before).',
    risk: 'L1',
    permissions: ['attendance.view', 'members.view'],
    routes: ['GET /manager/members', 'read attendance, access_events'],
    nav: 'attendance',
    output: 'members',
    produces: 'members',
    slots: {},
    examples: ['whose attendance is declining', 'members coming less often'],
    async run(ctx) {
      const tr = await visitTrend(ctx, { window: 14 });
      return { ...tr, rows: tr.rows.filter(declining).sort((a, b) => (a.recent - a.prior) - (b.recent - b.prior)) };
    },
    summarize(ctx, p, r) {
      const n = r.rows.length;
      return {
        text: n ? `${plural(n, 'member')} ${n === 1 ? 'is' : 'are'} coming much less: ${nameList(r.rows.map((m) => m.name), 4)}.` : 'No running member has halved their visits over the last two weeks.',
        display: {
          type: 'members', label: 'Attendance falling', total: n, truncated: r.truncated,
          items: listItems(r.rows.slice(0, 100), (m) => `${m.prior} visits → ${m.recent} (last 2 weeks)`),
          basis: { kind: 'actual', note: `Visits in ${dayText(r.recentFrom, ctx.today)} to today against the 14 days before. Listed when they halved from at least 4.` },
        },
        list: { kind: 'members', label: 'members whose attendance is falling', items: r.rows.map((m) => ({ id: m.id, name: m.name })) },
      };
    },
  },

  {
    id: 'insights.trainer_engagement',
    module: 'analytics',
    title: "Trainers' client engagement",
    description: 'For each trainer: running clients, clients whose visits are falling, clients who have not visited for 14 days, and visits per client per week.',
    risk: 'L1',
    permissions: ['staff.manage', 'attendance.view', 'members.view'],
    routes: ['GET /admin/trainers', 'GET /manager/members', 'read clients.trainer_id, attendance, access_events'],
    nav: 'trainers',
    output: 'bars',
    slots: {},
    examples: ['which trainer has the most clients with declining attendance', 'trainer client engagement', 'are trainers keeping clients coming'],
    async run(ctx) {
      const [tr, trainers, coach] = await Promise.all([visitTrend(ctx, { window: 14 }), loadTrainers(ctx), trainerOf(ctx)]);
      const by = new Map(trainers.map((t) => [t.id, { id: t.id, name: t.name, clients: 0, falling: 0, idle: 0, visits: 0, names: [] }]));
      let unassigned = 0;
      for (const m of tr.rows) {
        const t = by.get(coach.get(m.id));
        if (!t) { unassigned += 1; continue; }
        t.clients += 1;
        t.visits += m.recent;
        if (declining(m)) { t.falling += 1; t.names.push(m.name); }
        if (m.recent === 0) t.idle += 1;
      }
      const rows = [...by.values()].filter((t) => t.clients > 0).sort((a, b) => b.falling - a.falling || b.idle - a.idle);
      return { rows, unassigned, trainers: trainers.length };
    },
    summarize(ctx, p, r) {
      if (!r.rows.length) return { text: r.trainers ? 'None of your trainers has a running member assigned yet.' : 'This gym has no trainers yet.' };
      const top = r.rows[0];
      const perWeek = (t) => (t.clients ? Math.round((t.visits / t.clients / 2) * 10) / 10 : 0);
      return {
        text: top.falling ? `${top.name} has the most clients with falling attendance: ${top.falling} of ${top.clients}${top.names.length ? ` (${nameList(top.names, 3)})` : ''}.` : `No trainer has a client whose visits halved over the last two weeks. ${top.name} has ${plural(top.idle, 'client')} with no visit in two weeks.`,
        display: {
          type: 'bars', label: 'Clients with falling attendance, by trainer', unit: 'count',
          items: r.rows.map((t) => ({ label: t.name, value: t.falling, display: `${t.falling} of ${t.clients}`, sub: `${t.idle} not seen in 14 days · ${perWeek(t)} visits/client/week` })),
          basis: { kind: 'actual', note: `Running members assigned to each trainer. "Falling" means visits in the last 14 days are half or less of the 14 before (from at least 4). ${r.unassigned} running members have no trainer.` },
        },
        navigate: { page: 'trainers', params: {} },
      };
    },
  },

  {
    id: 'insights.plan_revenue',
    module: 'analytics',
    title: 'Revenue by plan',
    description: 'Which membership plans bring in the most money in a period, with how many running members each plan has.',
    risk: 'L1',
    permissions: ['reports.financial', 'members.view'],
    routes: ['GET /manager/reports', 'GET /manager/members'],
    nav: 'reports',
    output: 'bars',
    slots: { range: { type: 'range' } },
    examples: ['which plan generates the most revenue', 'revenue by plan this year', 'best selling plan'],
    async run(ctx, p) {
      const from = p.range?.from || monthStart(ctx.today);
      const to = p.range?.to || ctx.today;
      const [rep, { members }] = await Promise.all([get(ctx, '/manager/reports', { from, to }), allMembers(ctx, {})]);
      const counts = new Map();
      for (const m of members) if (RUNNING.has(m.status) && m.plan?.name) counts.set(m.plan.name, (counts.get(m.plan.name) || 0) + 1);
      const plans = (rep.money?.byPlan || []).filter((x) => x.amount > 0);
      return { from, to, label: p.range?.label || 'this month', plans, counts, total: rep.money?.total || 0 };
    },
    summarize(ctx, p, r) {
      if (!r.plans.length) return { text: `No plan money came in ${r.label}.` };
      const top = r.plans[0];
      const share = r.total ? Math.round((top.amount / r.total) * 100) : null;
      return {
        text: `${top.key} brought in the most ${r.label}: ${inr(top.amount)}${share != null ? ` (${share}% of ${inr(r.total)})` : ''}.${r.plans[1] ? ` Next: ${r.plans[1].key} at ${inr(r.plans[1].amount)}.` : ''}`,
        display: {
          type: 'bars', label: `Money in by plan · ${r.label}`, unit: 'inr',
          items: r.plans.slice(0, 10).map((x) => ({ label: x.key, value: x.amount, sub: `${plural(r.counts.get(x.key) || 0, 'running member')}` })),
          basis: { kind: 'actual', note: 'Payments received in the period by the plan they paid for, net of refunds made in the period (Reports).' },
        },
        navigate: { page: 'reports', params: {} },
      };
    },
  },

  {
    id: 'insights.renewal_revenue',
    module: 'analytics',
    title: 'Revenue from renewals',
    description: 'Money received in a period split by what it paid for: new memberships, renewals, upgrades and changes.',
    risk: 'L1',
    permissions: ['reports.financial'],
    routes: ['read payments, subscriptions.kind'],
    nav: 'reports',
    output: 'bars',
    slots: { range: { type: 'range' } },
    examples: ['how much revenue are we collecting from renewals', 'renewal vs new member revenue'],
    async run(ctx, p) {
      const from = p.range?.from || monthStart(ctx.today);
      const to = p.range?.to || ctx.today;
      const rows = await scopedRead(ctx, (q) => q.q(
        `SELECT p.amount, COALESCE(s.kind, 'NEW') AS kind FROM payments p LEFT JOIN subscriptions s ON s.id = p.subscription_id
          WHERE p.org_id = ? AND p.status = 'paid' AND p.paid_at >= ? AND p.paid_at < ?`,
        [ctx.orgId, dayStartUtc(from, ctx.tz), dayStartUtc(shiftDayKey(to, 1), ctx.tz)]));
      const by = new Map();
      for (const x of rows) { const k = String(x.kind || 'NEW').toUpperCase(); const v = by.get(k) || { amount: 0, count: 0 }; v.amount += Number(x.amount) || 0; v.count += 1; by.set(k, v); }
      const total = [...by.values()].reduce((s, v) => s + v.amount, 0);
      return { from, to, label: p.range?.label || 'this month', by, total };
    },
    summarize(ctx, p, r) {
      const WORD = { NEW: 'New memberships', RENEWAL: 'Renewals', UPGRADE: 'Upgrades', DOWNGRADE: 'Downgrades', CHANGE: 'Plan changes' };
      const ren = r.by.get('RENEWAL') || { amount: 0, count: 0 };
      if (!r.total) return { text: `No payments came in ${r.label}.` };
      const share = Math.round((ren.amount / r.total) * 100);
      return {
        text: `Renewals brought in ${inr(ren.amount)} ${r.label} from ${plural(ren.count, 'payment')}, ${share}% of ${inr(r.total)} received.`,
        display: {
          type: 'bars', label: `Money in by kind · ${r.label}`, unit: 'inr',
          items: [...r.by.entries()].sort((a, b) => b[1].amount - a[1].amount).map(([k, v]) => ({ label: WORD[k] || k, value: v.amount, sub: plural(v.count, 'payment') })),
          basis: { kind: 'actual', note: 'Payments received in the period (before refunds), grouped by the kind of membership each paid for.' },
        },
      };
    },
  },

  {
    id: 'insights.collection',
    module: 'analytics',
    title: 'How well dues are being collected',
    description: 'How good the gym is at collecting: money collected this month against what is still owed, how old the unpaid money is, and the share of running memberships paid in full.',
    risk: 'L1',
    permissions: ['reports.financial', 'members.view'],
    routes: ['GET /manager/reports', 'GET /manager/members'],
    nav: 'payments',
    output: 'report',
    produces: 'members',
    slots: {},
    examples: ['how is collection going', 'collection efficiency', 'how much money is stuck in dues'],
    async run(ctx) {
      const t = ctx.today;
      const [rep, { members, truncated }] = await Promise.all([get(ctx, '/manager/reports', { from: monthStart(t), to: t }), allMembers(ctx, {})]);
      const running = members.filter((m) => RUNNING.has(m.status));
      // Deactivated members are off the to-collect list, as on Home and Members.
      const owing = members.filter((m) => m.status !== 'DEACTIVATED' && Number(m.outstanding) > 0).sort((a, b) => b.outstanding - a.outstanding);
      const age = { fresh: 0, month: 0, old: 0 };
      for (const m of owing) {
        const d = m.startDate ? daysBetween(m.startDate, t) : 0;
        if (d <= 30) age.fresh += Number(m.outstanding); else if (d <= 60) age.month += Number(m.outstanding); else age.old += Number(m.outstanding);
      }
      const paid = running.filter((m) => m.paymentState === 'PAID').length;
      return { collected: rep.money?.total || 0, owing, owed: owing.reduce((s, m) => s + Number(m.outstanding), 0), age, paid, running: running.length, truncated };
    },
    summarize(ctx, p, r) {
      const rate = r.running ? Math.round((r.paid / r.running) * 100) : null;
      return {
        text: `${inr(r.collected)} collected this month. ${r.owing.length ? `${inr(r.owed)} is still owed by ${plural(r.owing.length, 'member')}${r.age.old ? `, ${inr(r.age.old)} of it on memberships over 60 days old` : ''}.` : 'Nobody owes money.'}${rate != null ? ` ${rate}% of running memberships are fully paid.` : ''}`,
        display: {
          type: 'report',
          sections: [
            { title: 'Collection', display: { type: 'metrics', items: [
              { label: 'Collected this month', value: inr(r.collected) },
              { label: 'Still owed', value: inr(r.owed), sub: plural(r.owing.length, 'member') },
              { label: 'Fully paid', value: rate == null ? '—' : `${rate}%`, sub: `${r.paid} of ${r.running} running` },
            ] } },
            { title: 'Owed, by age of membership', display: { type: 'bars', unit: 'inr', label: 'Outstanding', items: [
              { label: 'Started ≤30 days ago', value: r.age.fresh }, { label: '31–60 days', value: r.age.month }, { label: 'Over 60 days', value: r.age.old },
            ] } },
            ...(r.owing.length ? [{ title: 'Largest balances', display: { type: 'members', label: 'Who owes most', total: r.owing.length, truncated: r.truncated, items: listItems(r.owing.slice(0, 50), (m) => `owes ${inr(m.outstanding)}`) } }] : []),
          ],
          basis: { kind: 'actual', note: 'Collected is money in this month, net of refunds (Reports). Owed is the unpaid balance on each member\'s memberships. "Fully paid" counts running memberships with nothing outstanding.' },
        },
        list: r.owing.length ? { kind: 'members', label: 'members who owe money', items: r.owing.map((m) => ({ id: m.id, name: m.name })) } : undefined,
        navigate: { page: 'members', params: { owes: '1' } },
      };
    },
  },

  {
    id: 'insights.expiry_outlook',
    module: 'analytics',
    title: 'Memberships ending in the next four weeks',
    description: 'How many current memberships end in each of the next four weeks, and how many of those members owe money.',
    risk: 'L1',
    permissions: ['members.view'],
    routes: ['GET /manager/members'],
    nav: 'today',
    output: 'bars',
    slots: {},
    examples: ['membership expiry trend', 'how many renewals are coming up this month'],
    async run(ctx) {
      const t = ctx.today;
      const { members } = await allMembers(ctx, { status: 'ACTIVE' });
      const weeks = [0, 1, 2, 3].map((w) => ({ from: shiftDayKey(t, w * 7), to: shiftDayKey(t, w * 7 + 6), count: 0, owing: 0 }));
      for (const m of members) {
        const wk = weeks.find((w) => m.endDate && m.endDate >= w.from && m.endDate <= w.to);
        if (wk) { wk.count += 1; if (Number(m.outstanding) > 0) wk.owing += 1; }
      }
      return { weeks, total: weeks.reduce((s, w) => s + w.count, 0) };
    },
    summarize(ctx, p, r) {
      const busiest = [...r.weeks].sort((a, b) => b.count - a.count)[0];
      return {
        text: r.total ? `${plural(r.total, 'membership')} end in the next four weeks; the busiest week starts ${dayText(busiest.from, ctx.today)} with ${busiest.count}.` : 'No membership ends in the next four weeks.',
        display: {
          type: 'bars', label: 'Memberships ending, by week', unit: 'count',
          items: r.weeks.map((w, i) => ({ label: i === 0 ? 'This week' : `Week of ${dayText(w.from, ctx.today)}`, value: w.count, sub: w.owing ? `${w.owing} owe money` : undefined })),
          basis: { kind: 'actual', note: 'End dates of current memberships, in 7-day blocks from today.' },
        },
        navigate: { page: 'today', params: {} },
      };
    },
  },

  {
    id: 'insights.lead_funnel',
    module: 'analytics',
    title: 'How enquiries are converting',
    description: 'Enquiries by stage, how many joined, and how many follow-ups are overdue.',
    risk: 'L1',
    permissions: ['leads.manage'],
    routes: ['GET /manager/leads'],
    nav: 'leads',
    output: 'report',
    slots: {},
    examples: ['how are enquiries converting', 'lead follow-up performance', 'how many leads joined'],
    async run(ctx) {
      const body = await get(ctx, '/manager/leads', {});
      const rows = body.leads || [];
      const by = (s) => rows.filter((l) => l.status === s).length;
      const open = rows.filter((l) => ['NEW', 'CONTACTED', 'TRIAL'].includes(l.status));
      const overdue = open.filter((l) => l.nextFollowUp && l.nextFollowUp < ctx.today);
      const sources = new Map();
      for (const l of rows) { const s = sources.get(l.source || 'other') || { all: 0, joined: 0 }; s.all += 1; if (l.status === 'CONVERTED') s.joined += 1; sources.set(l.source || 'other', s); }
      return { total: rows.length, stages: { NEW: by('NEW'), CONTACTED: by('CONTACTED'), TRIAL: by('TRIAL'), CONVERTED: by('CONVERTED'), LOST: by('LOST') }, open: open.length, overdue, sources };
    },
    summarize(ctx, p, r) {
      if (!r.total) return { text: 'No enquiries are recorded yet.' };
      const conv = Math.round((r.stages.CONVERTED / r.total) * 100);
      return {
        text: `${plural(r.total, 'enquiry', 'enquiries')} so far: ${r.stages.CONVERTED} joined (${conv}%), ${r.stages.LOST} lost, ${r.open} still open${r.overdue.length ? `, ${r.overdue.length} with an overdue follow-up` : ''}.`,
        display: {
          type: 'report',
          sections: [
            { title: 'Stages', display: { type: 'bars', unit: 'count', label: 'Enquiries by stage', items: [['New', 'NEW'], ['Contacted', 'CONTACTED'], ['Trial', 'TRIAL'], ['Joined', 'CONVERTED'], ['Lost', 'LOST']].map(([label, k]) => ({ label, value: r.stages[k] })) } },
            { title: 'By source', display: { type: 'bars', unit: 'count', label: 'Joined of all, by source', items: [...r.sources.entries()].map(([k, v]) => ({ label: k, value: v.joined, display: `${v.joined} of ${v.all}` })) } },
            ...(r.overdue.length ? [{ title: 'Overdue follow-ups', display: { type: 'list', label: 'Follow up', items: r.overdue.slice(0, 20).map((l) => ({ title: l.name, sub: `due ${dayText(l.nextFollowUp, ctx.today)}${l.interest ? ` · ${l.interest}` : ''}` })) } }] : []),
          ],
          basis: { kind: 'actual', note: 'All enquiries on record. "Joined" means the enquiry was converted into a member.' },
        },
        navigate: { page: 'leads', params: {} },
      };
    },
  },

  {
    id: 'insights.attendance_patterns',
    module: 'analytics',
    title: 'When members come in',
    description: 'Busiest weekdays over the last four weeks, and busiest hours where door entries are recorded.',
    risk: 'L1',
    permissions: ['attendance.view'],
    routes: ['read attendance, access_events'],
    nav: 'crowd',
    output: 'report',
    slots: {},
    examples: ['what are the busiest days', 'when is the gym busiest', 'attendance patterns'],
    async run(ctx) {
      const t = ctx.today;
      const from = shiftDayKey(t, -27);
      const [days, hours] = await Promise.all([
        visitDays(ctx, from, t),
        scopedRead(ctx, (q) => q.q(`SELECT occurred_at FROM access_events WHERE org_id = ? AND event_type = 'ENTRY' AND occurred_at >= ?`, [ctx.orgId, dayStartUtc(from, ctx.tz)])).catch(() => []),
      ]);
      const wd = Array(7).fill(0);
      for (const set of days.values()) for (const d of set) wd[weekdayOf(d)] += 1;
      const hr = Array(24).fill(0);
      const fmt = new Intl.DateTimeFormat('en-GB', { timeZone: ctx.tz, hour: '2-digit', hourCycle: 'h23' });
      for (const h of hours) { const x = Number(fmt.format(new Date(h.occurred_at))); if (x >= 0 && x < 24) hr[x] += 1; }
      return { weekdays: wd.map((v, i) => ({ label: WEEKDAY[i], value: Math.round((v / 4) * 10) / 10 })), hours: hr, doorEntries: hours.length };
    },
    summarize(ctx, p, r) {
      const best = [...r.weekdays].sort((a, b) => b.value - a.value)[0];
      const quiet = [...r.weekdays].sort((a, b) => a.value - b.value)[0];
      const peakH = r.hours.indexOf(Math.max(...r.hours));
      const hourText = r.doorEntries ? ` Door entries peak around ${String(peakH).padStart(2, '0')}:00.` : '';
      return {
        text: best.value ? `${best.label}days are busiest (about ${best.value} member visits) and ${quiet.label}days quietest (${quiet.value}).${hourText}` : 'No visits are recorded in the last four weeks.',
        display: {
          type: 'report',
          sections: [
            { title: 'Average visits by weekday (last 4 weeks)', display: { type: 'bars', unit: 'count', label: 'Visits per weekday', items: r.weekdays } },
            ...(r.doorEntries ? [{ title: 'Door entries by hour', display: { type: 'bars', unit: 'count', label: 'Entries by hour', items: r.hours.map((v, h) => ({ label: `${String(h).padStart(2, '0')}:00`, value: v })).filter((x) => x.value > 0) } }] : []),
          ],
          basis: { kind: 'actual', note: `Desk check-ins and door entries, one visit per member per day, over 28 days.${r.doorEntries ? '' : ' Hours need door entries; desk check-ins have no time.'}` },
        },
      };
    },
  },

  {
    id: 'insights.attention',
    module: 'analytics',
    title: 'Coaching clients who need attention',
    description: 'Clients slipping on their training plan, from the coaching dashboard (adherence and goal signals).',
    risk: 'L1',
    permissions: ['dashboard.view'],
    routes: ['GET /dashboard/attention'],
    nav: 'alerts',
    output: 'members',
    produces: 'members',
    slots: {},
    examples: ['which clients need attention', 'who is slipping on their plan'],
    async run(ctx) { return get(ctx, '/dashboard/attention'); },
    summarize(ctx, p, r) {
      const rows = r.clients || [];
      return {
        text: rows.length ? `${plural(rows.length, 'coaching client')} need attention: ${nameList(rows.map((c) => c.name), 4)}.` : 'No coaching client is flagged right now.',
        display: {
          type: 'members', label: 'Needs attention', total: rows.length,
          items: rows.slice(0, 50).map((c) => ({ id: c.clientId, name: c.name, sub: [c.status && String(c.status).replace(/_/g, ' ').toLowerCase(), c.adherence != null ? `adherence ${c.adherence}%` : null].filter(Boolean).join(' · ') })),
          basis: { kind: 'actual', note: 'Flags from the coaching dashboard: logged workouts and meals against each client\'s plan.' },
        },
        list: { kind: 'members', label: 'coaching clients who need attention', items: rows.map((c) => ({ id: c.clientId, name: c.name })) },
        navigate: { page: 'alerts', params: {} },
      };
    },
  },
];
