// Staff (trainer) attendance: who is in today, who is late or missing a
// checkout, and correction requests waiting for the owner. Reads and the
// approve/reject decision go through /api/attendance -- the same owner-only
// routes the Attendance → Trainers screen uses.
import { ActionError } from '../errors.js';
import { plural, nameList, dayText } from '../text.js';
import { pick } from '../resolve.js';
import { get, send } from './_util.js';

const STATUS_WORD = {
  PRESENT: 'in', LATE: 'late', ABSENT: 'absent', LEAVE: 'on leave', OFF_DAY: 'off today', MISSING_CHECKOUT: 'missing checkout',
  NOT_CHECKED_IN: 'not checked in yet', PENDING: 'not checked in yet',
  // No shift set: nobody expected them, so no check-in is not "absent".
  NO_RECORD: 'no check-in · no shift set', SCHEDULED: 'scheduled',
};
const hhmm = (iso) => (iso ? String(iso).slice(11, 16) : null);

async function pending(ctx) {
  return (await get(ctx, '/attendance/corrections')).corrections || [];
}

export default [
  {
    id: 'staff.attendance_today',
    module: 'staff',
    title: 'Staff attendance',
    description: "Trainers' attendance for a day: who is in, late, absent, on leave or missing a checkout, and corrections waiting for approval.",
    risk: 'L1',
    permissions: ['staff.manage'],
    routes: ['GET /attendance/roster'],
    nav: 'staff_attendance',
    output: 'members',
    slots: { day: { type: 'day' } },
    examples: ['show staff attendance today', 'which trainers are late', 'employees with pending attendance'],
    async run(ctx, p) { return get(ctx, '/attendance/roster', p.day ? { date: p.day } : {}); },
    summarize(ctx, p, r) {
      const s = r.summary || {};
      const roster = r.roster || [];
      const flagged = roster.filter((x) => ['LATE', 'ABSENT', 'MISSING_CHECKOUT', 'NOT_CHECKED_IN', 'PENDING'].includes(x.status) || x.correctionStatus === 'PENDING');
      const day = r.date === ctx.today ? 'Today' : dayText(r.date, ctx.today);
      const noShift = roster.filter((x) => x.status === 'NO_RECORD').length;
      const parts = [`${s.present || 0} in`, s.late ? `${s.late} late` : null, s.absent ? `${s.absent} absent` : null, s.notCheckedIn ? `${s.notCheckedIn} not checked in yet` : null, s.missingCheckout ? `${s.missingCheckout} missing a checkout` : null, s.leave ? `${s.leave} on leave` : null, noShift ? `${noShift} with no check-in and no shift set` : null].filter(Boolean);
      return {
        text: roster.length ? `${day}, of ${plural(roster.length, 'trainer')}: ${parts.join(', ')}.${noShift ? ` Without a shift I can't call a missing check-in absent.` : ''}${s.pendingCorrections ? ` ${plural(s.pendingCorrections, 'correction')} ${s.pendingCorrections === 1 ? 'is' : 'are'} waiting for you.` : ''}` : 'This gym has no trainers on the roster yet.',
        display: {
          type: 'list', label: `Staff attendance · ${day}`,
          items: (flagged.length ? flagged : roster).map((x) => ({ title: x.name, sub: [STATUS_WORD[x.status] || String(x.status || '').toLowerCase(), x.checkIn ? `in ${hhmm(x.checkIn)}` : null, x.lateMinutes ? `${x.lateMinutes} min late` : null, x.correctionStatus === 'PENDING' ? 'correction pending' : null].filter(Boolean).join(' · ') })),
          basis: { kind: 'actual', note: `${flagged.length ? 'Showing the trainers who need a look; ' : ''}statuses come from check-ins, shifts and the attendance policy.` },
        },
        navigate: { page: 'staff_attendance', params: {} },
      };
    },
  },

  {
    id: 'staff.corrections',
    module: 'staff',
    title: 'Attendance corrections waiting',
    description: 'Trainers\' requests to correct a check-in or check-out time, waiting for the owner to approve or reject.',
    risk: 'L1',
    permissions: ['staff.manage'],
    routes: ['GET /attendance/corrections'],
    nav: 'staff_attendance',
    output: 'list',
    slots: {},
    examples: ['any attendance corrections pending', 'show correction requests'],
    async run(ctx) { return { rows: await pending(ctx) }; },
    summarize(ctx, p, r) {
      const n = r.rows.length;
      return {
        text: n ? `${plural(n, 'correction')} waiting: ${nameList(r.rows.map((c) => `${c.trainerName} (${dayText(c.date, ctx.today)})`), 3)}.` : 'No attendance corrections are waiting.',
        display: n ? { type: 'list', label: 'Corrections waiting', items: r.rows.map((c) => ({ title: `${c.trainerName} · ${dayText(c.date, ctx.today)}`, sub: `wants ${hhmm(c.requestedCheckIn) || '—'}–${hhmm(c.requestedCheckOut) || '—'} (recorded ${hhmm(c.currentCheckIn) || '—'}–${hhmm(c.currentCheckOut) || '—'})${c.reason ? ` · "${String(c.reason).slice(0, 80)}"` : ''}` })), basis: { kind: 'actual', note: 'Pending requests from the attendance log.' } } : null,
        navigate: { page: 'staff_attendance', params: {} },
      };
    },
  },

  {
    id: 'staff.correction_decide',
    module: 'staff',
    title: 'Approve or reject a correction',
    description: "Approve or reject a trainer's attendance correction request.",
    risk: 'L2',
    confirm: true,
    permissions: ['staff.manage'],
    routes: ['GET /attendance/corrections', 'POST /attendance/corrections/:id/:decision'],
    nav: 'staff_attendance',
    output: 'done',
    slots: {
      trainer: { type: 'trainer' },
      decision: { type: 'enum', values: ['approve', 'reject'], required: true, ask: 'Approve it or reject it?' },
    },
    examples: ["approve Vikram's attendance correction", 'reject the correction from Neha'],
    describe: (p) => `${p.decision === 'reject' ? 'Reject' : 'Approve'} ${p.trainer?.name ? `${p.trainer.name}'s` : 'a'} correction`,
    async prepare(ctx, p) {
      const rows = await pending(ctx);
      if (!rows.length) throw new ActionError('No attendance corrections are waiting.', { status: 404, code: 'no_corrections' });
      let pickList = rows;
      if (p.trainer?.name) {
        const out = pick(p.trainer.name, rows, (c) => c.trainerName);
        if (out.none) throw new ActionError(`${p.trainer.name} has no correction waiting.`, { status: 404, code: 'no_corrections' });
        pickList = out.one ? rows.filter((c) => c.trainerId === out.one.trainerId) : out.many;
      }
      if (pickList.length > 1 && !p.correctionId) {
        return { ask: { slot: 'trainer', question: 'Which correction?', options: pickList.slice(0, 6).map((c) => ({ label: `${c.trainerName} · ${dayText(c.date, ctx.today)}`, value: c.trainerName })) } };
      }
      const c = pickList.find((x) => x.id === p.correctionId) || pickList[0];
      p.correctionId = c.id;
      p.trainer = { name: c.trainerName, id: c.trainerId, resolved: true };
      p.date = c.date;
      return {
        preview: {
          title: `${p.decision === 'reject' ? 'Reject' : 'Approve'} ${c.trainerName}'s correction`,
          lines: [['Trainer', c.trainerName], ['Day', dayText(c.date, ctx.today)], ['Recorded', `${hhmm(c.currentCheckIn) || '—'} – ${hhmm(c.currentCheckOut) || '—'}`], ['Requested', `${hhmm(c.requestedCheckIn) || '—'} – ${hhmm(c.requestedCheckOut) || '—'}`], c.reason ? ['Reason', String(c.reason).slice(0, 120)] : null].filter(Boolean),
        },
      };
    },
    async run(ctx, p) { return send(ctx, 'POST', `/attendance/corrections/${encodeURIComponent(p.correctionId)}/${p.decision === 'reject' ? 'reject' : 'approve'}`, {}, 'The correction could not be decided.'); },
    async verify(ctx, p) { return { ok: !(await pending(ctx)).some((c) => c.id === p.correctionId) }; },
    summarize(ctx, p) {
      return { text: `${p.decision === 'reject' ? 'Rejected' : 'Approved'} ${p.trainer.name}'s correction for ${dayText(p.date, ctx.today)}.`, display: { type: 'done', items: [['Trainer', p.trainer.name], ['Day', dayText(p.date, ctx.today)], ['Decision', p.decision === 'reject' ? 'Rejected' : 'Approved']] } };
    },
  },
];
