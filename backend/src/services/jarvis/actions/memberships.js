// Memberships: renew, extend, freeze, unfreeze, cancel. Each calls the
// Manager Portal route that owns the rule (dates, credits, activation
// policy, status history) and then reads the membership back.
import { ActionError } from '../errors.js';
import { resolvePlan } from '../resolve.js';
import { inr, dayText, relDay, firstName, plural } from '../text.js';
import { shiftDayKey } from '../../../utils/time.js';
import { send, needMember, memberDetail, targetMembership, METHOD_WORDS } from './_util.js';
import { paymentPlan, paymentLine, METHOD_ASK } from './members.js';

const ENDED = ['CANCELLED', 'REFUNDED', 'TRANSFERRED'];

async function loadTarget(ctx, p, { allowEnded = false } = {}) {
  const d = await memberDetail(ctx, p.member.id);
  const m = targetMembership(d);
  if (!m) throw new ActionError(`${p.member.name} has no membership yet. Say "renew ${firstName(p.member.name)}" to sell one.`, { status: 422, code: 'no_membership' });
  if (!allowEnded && ENDED.includes(m.status)) throw new ActionError(`${p.member.name}'s ${m.planName} membership is cancelled.`, { status: 422, code: 'membership_cancelled' });
  p.membership = { id: m.id, planName: m.planName, endDate: m.endDate, status: m.status };
  return { d, m };
}

const findMembership = (d, id) => (d.memberships || []).find((m) => m.id === id) || null;

export default [
  {
    id: 'memberships.renew',
    module: 'memberships',
    title: 'Renew a membership',
    description: "Sell a member their next membership, starting when the current one ends, with or without payment.",
    risk: 'L2',
    confirm: true,
    permissions: ['memberships.manage'],
    slots: {
      member: { type: 'member', required: true, ask: 'Whose membership should I renew?' },
      plan: { type: 'plan' },
      method: { type: 'method', required: true, ask: 'How did they pay?' },
      amount: { type: 'amount' },
      startDate: { type: 'day' },
    },
    examples: ['renew Rahul for 3 months, paid cash', "renew Asha's membership on the annual plan by UPI"],
    describe: (p) => `Renew ${p.member?.name || 'the membership'}${p.plan?.name ? ` on ${p.plan.name}` : ''}`,
    async prepare(ctx, p) {
      const ask = await needMember(ctx, p, 'the renewal');
      if (ask) return { ask };
      const d = await memberDetail(ctx, p.member.id);
      if (d.member && d.member.active === false) throw new ActionError(`${p.member.name} is deactivated. Reactivate them first.`, { status: 422, code: 'member_inactive' });
      const prev = targetMembership(d);
      if (!p.plan?.id) {
        const r = await resolvePlan(ctx, p.plan?.name || p.plan?.months ? p.plan : (prev?.planId ? { id: prev.planId } : {}))
          .catch((e) => { if (e.code === 'plan_not_found' && prev) return resolvePlan(ctx, {}); throw e; });
        if (r.ask) return { ask: { slot: 'plan', ...r.ask, question: `Which plan should ${firstName(p.member.name)} renew on?` } };
        p.plan = { id: r.plan.id, name: r.plan.name, price: r.plan.price, durationLabel: r.plan.durationLabel };
      }
      const q = await send(ctx, 'POST', `/manager/members/${encodeURIComponent(p.member.id)}/memberships/quote`, { planId: p.plan.id, kind: 'RENEWAL', startDate: p.startDate || null });
      p.quote = { startDate: q.startDate, endDate: q.endDate, listPrice: q.listPrice };
      if (!p.method) return { ask: METHOD_ASK(firstName(p.member.name), q.listPrice) };
      const pay = paymentPlan(p, q.listPrice);
      p.payment = pay;
      const warnings = [];
      if (d.outstanding > 0) warnings.push(`${firstName(p.member.name)} already owes ${inr(d.outstanding)} on an earlier membership.`);
      return {
        preview: {
          title: `Renew ${p.member.name}`,
          lines: [
            ['Member', p.member.name],
            ['Plan', `${p.plan.name} · ${inr(q.listPrice)}`],
            ['Dates', `${dayText(q.startDate, ctx.today)} – ${dayText(q.endDate, ctx.today)}`],
            ['Payment', paymentLine(pay, q.listPrice)],
          ],
          warnings,
        },
      };
    },
    async run(ctx, p) {
      return send(ctx, 'POST', `/manager/members/${encodeURIComponent(p.member.id)}/memberships`, {
        planId: p.plan.id, kind: 'RENEWAL', startDate: p.quote.startDate, discount: 0,
        payment: { status: p.payment.status, amount: p.payment.amount, method: p.payment.method },
        notes: 'Renewed by the owner through Jarvis.', idempotencyKey: ctx.idem('memberships.renew'),
      }, 'The renewal could not be saved.');
    },
    async verify(ctx, p, r) {
      const d = await memberDetail(ctx, p.member.id);
      const m = findMembership(d, r.membershipId);
      const paid = !r.paymentId || (d.payments || []).some((x) => x.id === r.paymentId);
      return { ok: !!m && m.endDate === p.quote.endDate && paid };
    },
    summarize(ctx, p, r) {
      const pay = p.payment.status === 'UNPAID' ? `${inr(p.quote.listPrice)} is due.` : `${inr(p.payment.amount)} recorded by ${METHOD_WORDS[p.payment.method]}${r.receiptNumber ? `, receipt ${r.receiptNumber}` : ''}.`;
      return {
        text: `Renewed ${p.member.name} on ${p.plan.name}, ${dayText(p.quote.startDate, ctx.today)} to ${dayText(p.quote.endDate, ctx.today)}. ${pay}`,
        display: { type: 'done', items: [['Member', p.member.name], ['Plan', p.plan.name], ['Until', dayText(p.quote.endDate, ctx.today)], ['Payment', p.payment.status === 'UNPAID' ? 'Due' : inr(p.payment.amount)], r.receiptNumber ? ['Receipt', r.receiptNumber] : null].filter(Boolean) },
        member: { id: p.member.id, name: p.member.name },
        navigate: { page: 'member', params: { id: p.member.id } },
      };
    },
  },

  {
    id: 'memberships.extend',
    module: 'memberships',
    title: 'Extend a membership',
    description: 'Add free days to the end of a membership (goodwill, a closure, an injury).',
    risk: 'L2',
    confirm: true,
    permissions: ['memberships.manage'],
    slots: {
      member: { type: 'member', required: true, ask: 'Whose membership should I extend?' },
      days: { type: 'int', required: true, ask: 'By how many days?' },
      reason: { type: 'text', default: 'Extended by the owner through Jarvis' },
    },
    examples: ['extend Rahul by 7 days', 'give Asha 3 extra days, gym was closed'],
    describe: (p) => `Extend ${p.member?.name || 'the membership'}${p.days ? ` by ${plural(p.days, 'day')}` : ''}`,
    async prepare(ctx, p) {
      const ask = await needMember(ctx, p, 'the extension');
      if (ask) return { ask };
      const days = Number(p.days);
      if (!Number.isInteger(days) || days < 1) return { ask: { slot: 'days', question: `By how many days should I extend ${firstName(p.member.name)}'s membership?` } };
      if (days > 365) throw new ActionError('An extension can be at most 365 days.', { status: 422, code: 'too_long' });
      const { m } = await loadTarget(ctx, p);
      p.days = days;
      p.newEnd = shiftDayKey(m.endDate, days);
      return { preview: { title: `Extend ${p.member.name}`, lines: [['Member', p.member.name], ['Plan', m.planName], ['End date', `${dayText(m.endDate, ctx.today)} → ${dayText(p.newEnd, ctx.today)}`], ['Reason', p.reason || 'Extended by the owner through Jarvis']] } };
    },
    async run(ctx, p) {
      return send(ctx, 'POST', `/manager/memberships/${encodeURIComponent(p.membership.id)}/extend`, { days: p.days, reason: String(p.reason || 'Extended by the owner through Jarvis').slice(0, 500) });
    },
    async verify(ctx, p, r) {
      const d = await memberDetail(ctx, p.member.id);
      return { ok: findMembership(d, p.membership.id)?.endDate === (r.endDate || p.newEnd) };
    },
    summarize(ctx, p, r) {
      const end = r.endDate || p.newEnd;
      return { text: `Extended ${p.member.name}'s ${p.membership.planName} by ${plural(p.days, 'day')}. It now ends ${relDay(end, ctx.today)}.`, display: { type: 'done', items: [['Member', p.member.name], ['New end', dayText(end, ctx.today)]] }, member: { id: p.member.id, name: p.member.name } };
    },
  },

  {
    id: 'memberships.freeze',
    module: 'memberships',
    title: 'Freeze a membership',
    description: 'Pause a membership. Unfreezing later adds the frozen days back to the end.',
    risk: 'L2',
    confirm: true,
    permissions: ['memberships.manage'],
    slots: {
      member: { type: 'member', required: true, ask: 'Whose membership should I freeze?' },
      reason: { type: 'text', default: 'Frozen by the owner through Jarvis' },
    },
    examples: ['freeze Rahul\'s membership, he is travelling', 'pause Asha'],
    describe: (p) => `Freeze ${p.member?.name || 'the membership'}`,
    async prepare(ctx, p) {
      const ask = await needMember(ctx, p, 'the freeze');
      if (ask) return { ask };
      if (p.later) throw new ActionError(`I can only freeze a membership from today -- I can't set one to start later. Say "freeze ${firstName(p.member.name)}" on the day, and I'll do it then.`, { status: 422, code: 'freeze_later' });
      const { m } = await loadTarget(ctx, p);
      if (m.status === 'PAUSED') throw new ActionError(`${p.member.name}'s membership is already frozen.`, { status: 409, code: 'already_frozen' });
      if (m.endDate < ctx.today) throw new ActionError(`${p.member.name}'s membership already ended ${relDay(m.endDate, ctx.today)}.`, { status: 422, code: 'membership_ended' });
      return { preview: { title: `Freeze ${p.member.name}`, lines: [['Member', p.member.name], ['Plan', `${m.planName}, ends ${dayText(m.endDate, ctx.today)}`], ['Reason', p.reason || 'Frozen by the owner through Jarvis'], p.span ? ['How long', `Until you unfreeze -- it doesn't end by itself. Say "unfreeze ${firstName(p.member.name)}" in ${String(p.span).slice(0, 30)}.`] : null, ['Later', 'Unfreezing adds the frozen days back to the end date.']].filter(Boolean) } };
    },
    async run(ctx, p) {
      return send(ctx, 'POST', `/manager/memberships/${encodeURIComponent(p.membership.id)}/freeze`, { reason: String(p.reason || 'Frozen by the owner through Jarvis').slice(0, 500) });
    },
    async verify(ctx, p) {
      const d = await memberDetail(ctx, p.member.id);
      return { ok: findMembership(d, p.membership.id)?.status === 'PAUSED' };
    },
    summarize(ctx, p) {
      return { text: `${p.member.name}'s membership is frozen. Say "unfreeze ${firstName(p.member.name)}" when they're back; the days are added back then.`, display: { type: 'done', items: [['Member', p.member.name], ['Status', 'Frozen']] }, member: { id: p.member.id, name: p.member.name } };
    },
  },

  {
    id: 'memberships.unfreeze',
    module: 'memberships',
    title: 'Unfreeze a membership',
    description: 'Resume a frozen membership; the frozen days are added to the end date.',
    risk: 'L2',
    confirm: false,
    permissions: ['memberships.manage'],
    slots: { member: { type: 'member', required: true, ask: 'Whose membership should I unfreeze?' } },
    examples: ['unfreeze Rahul', 'Asha is back, resume her membership'],
    describe: (p) => `Unfreeze ${p.member?.name || 'the membership'}`,
    async prepare(ctx, p) {
      const ask = await needMember(ctx, p, 'unfreezing');
      if (ask) return { ask };
      const { m } = await loadTarget(ctx, p);
      if (m.status !== 'PAUSED') throw new ActionError(`${p.member.name}'s membership is not frozen.`, { status: 422, code: 'not_frozen' });
      return { preview: { title: `Unfreeze ${p.member.name}`, lines: [['Member', p.member.name], ['Plan', m.planName]] } };
    },
    async run(ctx, p) { return send(ctx, 'POST', `/manager/memberships/${encodeURIComponent(p.membership.id)}/unfreeze`, {}); },
    async verify(ctx, p, r) {
      const d = await memberDetail(ctx, p.member.id);
      const m = findMembership(d, p.membership.id);
      return { ok: !!m && m.status !== 'PAUSED' && (!r.endDate || m.endDate === r.endDate) };
    },
    summarize(ctx, p, r) {
      const added = r.daysAdded ? ` ${plural(r.daysAdded, 'day')} added back; it now ends ${relDay(r.endDate, ctx.today)}.` : '';
      return { text: `${p.member.name}'s membership is running again.${added}`, display: { type: 'done', items: [['Member', p.member.name], ['Ends', r.endDate ? dayText(r.endDate, ctx.today) : '—']] }, member: { id: p.member.id, name: p.member.name } };
    },
  },

  {
    id: 'memberships.cancel',
    module: 'memberships',
    title: 'Cancel a membership',
    description: 'Cancel a membership. Payments stay recorded; refunds are a separate step.',
    risk: 'L3',
    permissions: ['memberships.manage'],
    slots: {
      member: { type: 'member', required: true, ask: 'Whose membership should I cancel?' },
      reason: { type: 'text', required: true, ask: 'Why is it being cancelled?' },
    },
    examples: ["cancel Rahul's membership, moving city"],
    describe: (p) => `Cancel ${p.member?.name || 'the'} membership`,
    async prepare(ctx, p) {
      const ask = await needMember(ctx, p, 'the cancellation');
      if (ask) return { ask };
      if (String(p.reason || '').trim().length < 3) return { ask: { slot: 'reason', question: `Why is ${firstName(p.member.name)}'s membership being cancelled?` } };
      const { m } = await loadTarget(ctx, p);
      return { preview: { title: `Cancel ${p.member.name}'s membership`, lines: [['Member', p.member.name], ['Plan', `${m.planName}, ${dayText(m.startDate, ctx.today)} – ${dayText(m.endDate, ctx.today)}`], ['Reason', p.reason], ['Money', 'Payments stay recorded. A refund is a separate step.']] } };
    },
    async run(ctx, p) { return send(ctx, 'POST', `/manager/memberships/${encodeURIComponent(p.membership.id)}/cancel`, { reason: String(p.reason).trim().slice(0, 500) }); },
    async verify(ctx, p) {
      const d = await memberDetail(ctx, p.member.id);
      return { ok: findMembership(d, p.membership.id)?.status === 'CANCELLED' };
    },
    summarize(ctx, p) {
      return { text: `Cancelled ${p.member.name}'s ${p.membership.planName} membership. Payments are unchanged.`, display: { type: 'done', items: [['Member', p.member.name], ['Status', 'Cancelled']] }, member: { id: p.member.id, name: p.member.name } };
    },
  },
];
