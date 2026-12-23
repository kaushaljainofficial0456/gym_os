// Attendance: who came in today (or on a day), check a member in, and the
// 14-day visit trend. Check-in is the front desk's own route.
import { plural, nameList, relDay, dayText } from '../text.js';
import { get, send, needMember, listItems } from './_util.js';

export default [
  {
    id: 'attendance.today',
    module: 'attendance',
    title: "Today's attendance",
    description: 'Who checked in today, or on a given day.',
    risk: 'L1',
    permissions: ['attendance.view'],
    slots: { day: { type: 'day' } },
    examples: ["show today's attendance", 'who came in yesterday', 'how many check-ins today'],
    async run(ctx, p) { return get(ctx, '/manager/checkins', { date: p.day || ctx.today }); },
    summarize(ctx, p, r) {
      const when = relDay(r.date, ctx.today);
      return {
        text: r.count ? `${plural(r.count, 'member')} checked in ${when}: ${nameList(r.checkins.map((c) => c.name), 5)}.` : `Nobody has checked in ${when} yet.`,
        display: { type: 'members', label: `Checked in ${when}`, total: r.count, items: listItems(r.checkins) },
        list: { kind: 'members', label: `members who checked in ${when}`, items: r.checkins.map((c) => ({ id: c.memberId, name: c.name })) },
        navigate: { page: 'checkin' },
      };
    },
  },

  {
    id: 'attendance.check_in',
    module: 'attendance',
    title: 'Check a member in',
    description: 'Mark a member as here today.',
    risk: 'L2',
    confirm: false,
    permissions: ['checkin.record'],
    slots: { member: { type: 'member', required: true, ask: 'Who should I check in?' } },
    examples: ['check in Rahul', 'mark Asha present'],
    describe: (p) => `Check in ${p.member?.name || 'a member'}`,
    async prepare(ctx, p) {
      const ask = await needMember(ctx, p, 'check-in');
      if (ask) return { ask };
      return { preview: { title: `Check in ${p.member.name}`, lines: [['Member', p.member.name], ['Day', 'Today']] } };
    },
    async run(ctx, p) { return send(ctx, 'POST', `/manager/members/${encodeURIComponent(p.member.id)}/checkin`, {}, 'The check-in could not be saved.'); },
    async verify(ctx, p, r) {
      const day = await get(ctx, '/manager/checkins', { date: r.date || ctx.today });
      return { ok: (day.checkins || []).some((c) => c.memberId === p.member.id) };
    },
    undo: {
      label: 'Undo check-in',
      available: (p, r) => !r?.already,
      async run(ctx, p, r) {
        await send(ctx, 'POST', '/admin/attendance', { client_id: p.member.id, present: false, date: r?.date || ctx.today });
        return `${p.member.name}'s check-in is removed.`;
      },
    },
    summarize(ctx, p, r) {
      const warn = (r.warnings || []).map((w) => (typeof w === 'string' ? w : w.text || w.message)).filter(Boolean);
      return {
        text: r.already ? `${p.member.name} was already checked in today.` : `Checked in ${p.member.name}.${warn.length ? ` Note: ${warn.join(' ')}` : ''}`,
        display: { type: 'done', items: [['Member', p.member.name], ['Day', dayText(r.date || ctx.today, ctx.today)], ...warn.map((w) => ['Note', w])] },
        member: { id: p.member.id, name: p.member.name },
      };
    },
  },

  {
    id: 'attendance.trend',
    module: 'attendance',
    title: 'Attendance trend',
    description: 'Members checking in each day over the last 14 days.',
    risk: 'L1',
    permissions: ['attendance.view', 'dashboard.view'],
    slots: {},
    examples: ['attendance trend', 'how busy have we been this fortnight'],
    async run(ctx) { return get(ctx, '/manager/dashboard'); },
    summarize(ctx, p, r) {
      const v = r.visits || [];
      const total = v.reduce((s, x) => s + x.count, 0);
      const avg = v.length ? Math.round((total / v.length) * 10) / 10 : 0;
      const best = v.slice().sort((a, b) => b.count - a.count)[0];
      return {
        text: v.length ? `About ${avg} members a day over the last ${v.length} days. Busiest: ${dayText(best.date, ctx.today)} with ${best.count}.` : 'No attendance recorded yet.',
        display: { type: 'bars', label: 'Check-ins per day', unit: 'count', items: v.map((x) => ({ label: dayText(x.date, ctx.today), value: x.count, display: String(x.count) })), basis: { kind: 'actual', note: 'Distinct members checked in each day.' } },
        navigate: { page: 'checkin' },
      };
    },
  },
];
