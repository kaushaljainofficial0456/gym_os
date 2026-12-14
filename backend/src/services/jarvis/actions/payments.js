// Payments: record a payment against what is owed, list dues and recent
// payments, refund. Money is never moved back automatically: a refund is
// its own action, always confirmed.
import { ActionError } from '../errors.js';
import { inr, plural, dayText, nameList, firstName } from '../text.js';
import { shiftDayKey } from '../../../utils/time.js';
import { get, send, needMember, memberDetail, allMembers, listItems, METHOD_WORDS } from './_util.js';
import { METHOD_ASK } from './members.js';

const toPaise = (r) => Math.round(Number(r || 0) * 100);

export default [
  {
    id: 'payments.record',
    module: 'payments',
    title: 'Record a payment',
    description: 'Record money a member paid against what they owe. Issues the receipt like the front desk.',
    risk: 'L2',
    confirm: true,
    permissions: ['payments.record'],
    slots: {
      member: { type: 'member', required: true, ask: 'Who paid?' },
      amount: { type: 'amount' },
      method: { type: 'method', required: true, ask: 'How did they pay?' },
    },
    examples: ['Rahul paid 2000 by UPI', 'record cash payment from Asha'],
    describe: (p) => `Record ${p.amount ? `${inr(p.amount)} ` : 'a payment '}from ${p.member?.name || 'the member'}`,
    async prepare(ctx, p) {
      const ask = await needMember(ctx, p, 'the payment');
      if (ask) return { ask };
      const d = await memberDetail(ctx, p.member.id);
      const owing = (d.memberships || []).filter((m) => m.outstanding > 0 && !['CANCELLED', 'REFUNDED', 'TRANSFERRED'].includes(m.status))
        .sort((a, b) => (a.id === d.current?.id ? -1 : b.id === d.current?.id ? 1 : String(a.startDate).localeCompare(String(b.startDate))));
      if (!owing.length) throw new ActionError(`${p.member.name} has nothing outstanding. To sell a new membership say "renew ${firstName(p.member.name)}".`, { status: 422, code: 'nothing_due' });
      const m = owing[0];
      const amount = p.amount != null ? Number(p.amount) : m.outstanding;
      if (!(amount > 0)) return { ask: { slot: 'amount', question: `How much did ${firstName(p.member.name)} pay?` } };
      if (toPaise(amount) > toPaise(m.outstanding)) throw new ActionError(`Only ${inr(m.outstanding)} is outstanding on ${firstName(p.member.name)}'s ${m.planName}. Record that, or less.`, { status: 422, code: 'overpayment' });
      if (!p.method || p.method === 'unpaid') return { ask: { ...METHOD_ASK(firstName(p.member.name), amount), options: METHOD_ASK('', 0).options.filter((o) => o.value !== 'unpaid') } };
      p.amount = amount;
      p.membership = { id: m.id, planName: m.planName, outstanding: m.outstanding };
      return { preview: { title: `Record ${inr(amount)} from ${p.member.name}`, lines: [['Member', p.member.name], ['For', `${m.planName} (${inr(m.outstanding)} due)`], ['Amount', inr(amount)], ['Method', METHOD_WORDS[p.method]], ['After this', amount >= m.outstanding ? 'Fully paid' : `${inr(m.outstanding - amount)} still due`]] } };
    },
    async run(ctx, p) {
      return send(ctx, 'POST', `/manager/memberships/${encodeURIComponent(p.membership.id)}/payments`, {
        amount: p.amount, method: p.method, notes: 'Recorded by the owner through Jarvis.', idempotencyKey: ctx.idem('payments.record'),
      }, 'The payment could not be recorded.');
    },
    async verify(ctx, p, r) {
      const d = await memberDetail(ctx, p.member.id);
      const pay = (d.payments || []).find((x) => x.id === r.paymentId);
      return { ok: !!pay && toPaise(pay.amount) === toPaise(p.amount) };
    },
    summarize(ctx, p, r) {
      const left = r.outstanding > 0 ? ` ${inr(r.outstanding)} is still due.` : ' Nothing is due now.';
      return {
        text: `Recorded ${inr(p.amount)} by ${METHOD_WORDS[p.method]} from ${p.member.name}${r.receiptNumber ? `, receipt ${r.receiptNumber}` : ''}.${left}${r.activated ? ' Their membership is now active.' : ''}`,
        display: { type: 'done', items: [['Member', p.member.name], ['Amount', inr(p.amount)], ['Method', METHOD_WORDS[p.method]], r.receiptNumber ? ['Receipt', r.receiptNumber] : null, ['Still due', inr(r.outstanding || 0)]].filter(Boolean) },
        member: { id: p.member.id, name: p.member.name },
      };
    },
  },

  {
    id: 'payments.pending',
    module: 'payments',
    title: 'Pending payments',
    // Also the collection list: "chase the dues", "collection report" (the
    // Payment collection workflow was the same list and is merged into this).
    description: 'Who owes money: every outstanding balance, highest first, with the total and how many are over a month old. Also the collection list ("chase the pending dues", "collection report").',
    risk: 'L1',
    permissions: ['members.view'],
    slots: {},
    examples: ['show pending payments', 'who owes money', 'outstanding dues', 'collection report'],
    async run(ctx) { return allMembers(ctx, { owes: '1', sort: 'outstanding', dir: 'desc' }); },
    summarize(ctx, p, r) {
      const total = r.members.reduce((s, m) => s + toPaise(m.outstanding), 0) / 100;
      const n = r.members.length;
      // a balance on a membership that started over a month ago is the hard one to collect
      const old = r.members.filter((m) => m.startDate && m.startDate < shiftDayKey(ctx.today, -30)).length;
      return {
        text: n ? `${plural(n, 'member owes', 'members owe')} ${inr(total)} in total. Highest: ${nameList(r.members.slice(0, 3).map((m) => `${m.name} ${inr(m.outstanding)}`), 3)}.${old ? ` ${old === n ? (n === 1 ? 'It is' : 'All are') : `${old} of them ${old === 1 ? 'is' : 'are'}`} on memberships over a month old.` : ''}` : 'Nobody owes anything right now.',
        display: { type: 'members', label: `Money due · ${inr(total)}`, total: n, items: listItems(r.members.slice(0, 100), (m) => `owes ${inr(m.outstanding)}${m.plan?.name ? ` · ${m.plan.name}` : ''}`), basis: { kind: 'actual', note: 'What each active member still owes on their memberships, after refunds and corrections.' } },
        list: { kind: 'members', label: 'members with money due', items: r.members.map((m) => ({ id: m.id, name: m.name })) },
        lists: n ? { owing: { label: 'members who owe money', items: r.members.map((m) => ({ id: m.id, name: m.name })) } } : undefined,
        navigate: { page: 'members', params: { owes: '1' } },
      };
    },
  },

  {
    id: 'payments.list',
    module: 'payments',
    title: 'Payments received',
    description: 'Payments recorded on a day or over a range, newest first.',
    risk: 'L1',
    permissions: ['reports.financial'],
    slots: { range: { type: 'range' } },
    examples: ["show today's payments", 'payments this week'],
    async run(ctx, p) {
      const from = p.range?.from || ctx.today;
      const to = p.range?.to || ctx.today;
      const body = await get(ctx, '/manager/payments', { from, to, pageSize: 100 });
      return { from, to, ...body };
    },
    summarize(ctx, p, r) {
      const label = p.range?.label || 'today';
      return {
        text: r.total ? `${plural(r.total, 'payment')} ${label}, ${inr(r.netTotal)} net.` : `No payments recorded ${label}.`,
        display: { type: 'list', label: `Payments ${label} · ${inr(r.netTotal || 0)}`, items: (r.payments || []).slice(0, 50).map((x) => ({ title: `${x.memberName} · ${inr(x.amount)}`, sub: [METHOD_WORDS[x.method] || x.method, dayText(String(x.paidAt).slice(0, 10), ctx.today), x.receiptNumber].filter(Boolean).join(' · ') })) },
        navigate: { page: 'payments', params: { from: r.from, to: r.to } },
      };
    },
  },

  {
    id: 'payments.refund',
    module: 'payments',
    title: 'Refund a payment',
    description: "Refund part or all of a member's latest payment. Always confirmed; the refund is recorded against that payment.",
    risk: 'L3',
    permissions: ['payments.adjust'],
    slots: {
      member: { type: 'member', required: true, ask: 'Who is the refund for?' },
      amount: { type: 'amount', required: true, ask: 'How much should I refund?' },
      reason: { type: 'text', required: true, ask: 'What is the reason for the refund?' },
      method: { type: 'method' },
    },
    examples: ['refund 500 to Rahul, double charged'],
    describe: (p) => `Refund ${p.amount ? inr(p.amount) : ''} to ${p.member?.name || 'the member'}`,
    async prepare(ctx, p) {
      const ask = await needMember(ctx, p, 'the refund');
      if (ask) return { ask };
      if (!(Number(p.amount) > 0)) return { ask: { slot: 'amount', question: `How much should I refund to ${firstName(p.member.name)}?` } };
      if (String(p.reason || '').trim().length < 5) return { ask: { slot: 'reason', question: 'What is the reason for the refund? (at least a few words)' } };
      const d = await memberDetail(ctx, p.member.id);
      const adjusted = new Map();
      for (const a of d.adjustments || []) if (a.paymentId) adjusted.set(a.paymentId, (adjusted.get(a.paymentId) || 0) + toPaise(a.amount));
      const pays = (d.payments || []).filter((x) => x.membershipId)
        .map((x) => ({ ...x, left: (toPaise(x.amount) + (adjusted.get(x.id) || 0)) / 100 }))
        .sort((a, b) => String(b.paidAt).localeCompare(String(a.paidAt)));
      const pay = pays.find((x) => toPaise(x.left) >= toPaise(p.amount));
      if (!pay) throw new ActionError(pays.length ? `No single payment from ${p.member.name} covers ${inr(p.amount)}. The largest refundable is ${inr(Math.max(...pays.map((x) => x.left)))}.` : `${p.member.name} has no payments to refund.`, { status: 422, code: 'refund_too_large' });
      p.amount = Number(p.amount);
      p.payment = { id: pay.id, amount: pay.amount, left: pay.left, paidAt: pay.paidAt, method: pay.method, receiptNumber: pay.receiptNumber };
      p.method = p.method && p.method !== 'unpaid' ? p.method : pay.method;
      return { preview: { title: `Refund ${inr(p.amount)} to ${p.member.name}`, lines: [['Member', p.member.name], ['From payment', `${inr(pay.amount)} on ${dayText(String(pay.paidAt).slice(0, 10), ctx.today)}${pay.receiptNumber ? ` · ${pay.receiptNumber}` : ''}`], ['Refund', `${inr(p.amount)} by ${METHOD_WORDS[p.method] || p.method}`], ['Reason', p.reason], ['Note', 'This records the refund. Hand the money back yourself.']] } };
    },
    async run(ctx, p) {
      return send(ctx, 'POST', `/manager/payments/${encodeURIComponent(p.payment.id)}/adjust`, {
        kind: 'REFUND', direction: 'decrease', amount: p.amount, method: p.method || null, reason: String(p.reason).trim().slice(0, 500), idempotencyKey: ctx.idem('payments.refund'),
      }, 'The refund could not be recorded.');
    },
    async verify(ctx, p, r) {
      const d = await memberDetail(ctx, p.member.id);
      return { ok: (d.adjustments || []).some((a) => a.id === r.adjustmentId && a.kind === 'REFUND') };
    },
    summarize(ctx, p) {
      return { text: `Recorded a refund of ${inr(p.amount)} to ${p.member.name}. Remember to hand the money back.`, display: { type: 'done', items: [['Member', p.member.name], ['Refund', inr(p.amount)], ['Reason', p.reason]] }, member: { id: p.member.id, name: p.member.name } };
    },
  },
];
