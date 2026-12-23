// Members: counts, lists, profiles, registration, notes, (de)activation.
// Registration goes through POST /manager/members -- the same duplicate
// checks, payment rules, receipt and invite as the front-desk form.
import { ActionError } from '../errors.js';
import { resolvePlan, loadTrainers } from '../resolve.js';
import { inr, plural, dayText, relDay, nameList, firstName, daysBetween } from '../text.js';
import { shiftDayKey } from '../../../utils/time.js';
import { get, send, needMember, memberDetail, targetMembership, allMembers, listItems, trainerOf, STATUS_WORDS, METHOD_WORDS } from './_util.js';
import { indianMobileDigits } from '../parser.js';
import { MEMBER_FOCI, focusAnswer } from './memberAnswers.js';

const PHONE_RE = /^[+\d][\d\s-]{6,19}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const COUNT_STATUSES = ['ACTIVE', 'EXPIRING', 'EXPIRED', 'PENDING_PAYMENT', 'PAUSED', 'INACTIVE', 'OWES', 'ALL'];
const COUNT_ONE = {
  ACTIVE: 'active member', EXPIRING: 'member expiring within 7 days', EXPIRED: 'member whose membership has expired',
  PENDING_PAYMENT: 'member waiting for payment', PAUSED: 'frozen membership', INACTIVE: 'inactive member',
  OWES: 'member with money due', ALL: 'member on the books',
};
const COUNT_WORDS = {
  ACTIVE: 'active members', EXPIRING: 'members expiring within 7 days', EXPIRED: 'members whose membership has expired',
  PENDING_PAYMENT: 'members waiting for payment', PAUSED: 'frozen memberships', INACTIVE: 'inactive members',
  OWES: 'members with money due', ALL: 'members on the books',
};

/** Payment wording shared by registration and renewal previews. */
export function paymentPlan(p, price) {
  if (p.method === 'unpaid' || !p.method) return { status: 'UNPAID', amount: 0, method: null };
  const amount = p.amount != null && p.amount > 0 ? Math.min(p.amount, price) : price;
  return { status: amount >= price ? 'PAID' : 'PARTIAL', amount, method: p.method };
}
export const paymentLine = (pay, price) => (pay.status === 'UNPAID'
  ? `Not paid yet -- ${inr(price)} will show as due`
  : `${inr(pay.amount)} by ${METHOD_WORDS[pay.method] || pay.method}${pay.status === 'PARTIAL' ? ` (${inr(price - pay.amount)} left due)` : ''}`);

export const METHOD_ASK = (who, price) => ({
  slot: 'method',
  question: `How did ${who} pay${price ? ` the ${inr(price)}` : ''}?`,
  options: [
    { label: 'Cash', value: 'cash' }, { label: 'UPI', value: 'upi' }, { label: 'Card', value: 'card' },
    { label: 'Bank transfer', value: 'bank_transfer' }, { label: 'Not paid yet', value: 'unpaid' },
  ],
});

export default [
  {
    id: 'members.count',
    module: 'members',
    title: 'Count members',
    description: 'How many members are active, expiring, expired, frozen, owing money or on the books.',
    risk: 'L1',
    permissions: ['members.view'],
    slots: { status: { type: 'enum', values: COUNT_STATUSES, default: 'ACTIVE' } },
    examples: ['how many active members do I have', 'how many members are expiring'],
    async run(ctx, p) {
      const status = COUNT_STATUSES.includes(p.status) ? p.status : 'ACTIVE';
      if (status === 'INACTIVE') {
        const body = await get(ctx, '/manager/members', { status: 'INACTIVE', pageSize: 1 });
        return { status, n: body.total, counts: body.counts };
      }
      const body = await get(ctx, '/manager/members', { pageSize: 1 });
      return { status, n: body.counts?.[status] ?? 0, counts: body.counts };
    },
    summarize(ctx, p, r) {
      const c = r.counts || {};
      const sub = r.status === 'ACTIVE'
        ? `${c.EXPIRING || 0} of them expire within 7 days · ${c.ALL || 0} on the books`
        : `${c.ACTIVE || 0} active · ${c.ALL || 0} on the books`;
      return {
        text: `You have ${r.n} ${r.n === 1 ? COUNT_ONE[r.status] : COUNT_WORDS[r.status]}.`,
        display: { type: 'metric', label: COUNT_WORDS[r.status].replace(/^./, (x) => x.toUpperCase()), value: r.n, sub, basis: { kind: 'actual', note: 'Counted from the member directory, the same numbers as the Members page tabs.' } },
        navigate: { page: 'members', params: { status: r.status === 'ALL' ? undefined : r.status } },
      };
    },
  },

  {
    id: 'members.list',
    module: 'members',
    title: 'List members',
    description: 'A list of members by status or plan, or everyone who owes money.',
    risk: 'L1',
    permissions: ['members.view'],
    slots: {
      status: { type: 'enum', values: ['ACTIVE', 'EXPIRING', 'EXPIRED', 'PENDING_PAYMENT', 'PAUSED', 'INACTIVE'] },
      owes: { type: 'bool' },
      plan: { type: 'plan' },
    },
    examples: ['show expired members', 'list members on the quarterly plan'],
    async prepare(ctx, p) {
      if (p.plan && !p.plan.id) {
        const r = await resolvePlan(ctx, p.plan);
        if (r.ask) return { ask: { slot: 'plan', ...r.ask } };
        p.plan = { id: r.plan.id, name: r.plan.name };
      }
      return {};
    },
    async run(ctx, p) {
      const q = { sort: 'name', dir: 'asc' };
      if (p.status) q.status = p.status;
      if (p.owes) { q.owes = '1'; q.sort = 'outstanding'; q.dir = 'desc'; }
      if (p.plan?.id) q.plan = p.plan.id;
      return allMembers(ctx, q);
    },
    summarize(ctx, p, r) {
      const label = [p.status ? STATUS_WORDS[p.status] || p.status.toLowerCase() : null, p.plan?.name ? `on ${p.plan.name}` : null, p.owes ? 'with money due' : null]
        .filter(Boolean).join(' ') || 'all';
      const n = r.members.length;
      return {
        text: n ? `${plural(n, 'member')} ${label === 'all' ? 'in total' : label}: ${nameList(r.members.map((m) => m.name), 4)}.` : `No members ${label}.`,
        display: { type: 'members', label: `Members · ${label}`, total: n, truncated: r.truncated,
          items: listItems(r.members.slice(0, 100), (m) => [m.plan?.name, m.endDate ? `ends ${dayText(m.endDate, ctx.today)}` : null, m.outstanding > 0 ? `owes ${inr(m.outstanding)}` : null].filter(Boolean).join(' · ')) },
        list: { kind: 'members', label: `members ${label}`, items: r.members.map((m) => ({ id: m.id, name: m.name })) },
        navigate: { page: 'members', params: { status: p.status, owes: p.owes ? '1' : undefined } },
      };
    },
  },

  {
    id: 'members.joined',
    module: 'members',
    title: 'New members',
    description: 'Members who registered today, this week, this month or over a range.',
    risk: 'L1',
    permissions: ['members.view'],
    slots: { range: { type: 'range' } },
    examples: ['how many new members this month', 'who joined this week'],
    async run(ctx, p) {
      const from = p.range?.from || `${ctx.today.slice(0, 7)}-01`;
      const to = p.range?.to || ctx.today;
      const r = await allMembers(ctx, { from, to, sort: 'registered', dir: 'desc' });
      return { ...r, from, to, label: p.range?.label || (p.range ? `${dayText(from, ctx.today)} – ${dayText(to, ctx.today)}` : 'this month') };
    },
    summarize(ctx, p, r) {
      const n = r.members.length;
      return {
        text: n ? `${plural(n, 'new member')} ${r.label}: ${nameList(r.members.map((m) => m.name), 4)}.` : `No new members ${r.label}.`,
        display: { type: 'members', label: `Joined ${r.label}`, total: n, items: listItems(r.members.slice(0, 100), (m) => [m.plan?.name, `joined ${dayText(String(m.registeredAt).slice(0, 10), ctx.today)}`].filter(Boolean).join(' · ')) },
        list: { kind: 'members', label: `members who joined ${r.label}`, items: r.members.map((m) => ({ id: m.id, name: m.name })) },
        navigate: { page: 'members', params: {} },
      };
    },
  },

  {
    id: 'members.expiring',
    module: 'members',
    title: 'Memberships ending soon',
    description: 'Who has a membership ending today, tomorrow, on a date or within N days and has not renewed.',
    risk: 'L1',
    permissions: ['members.view', 'dashboard.view'],
    slots: { within: { type: 'int', default: 7 }, day: { type: 'day' } },
    examples: ['who expires tomorrow', 'memberships ending this week', 'who is expiring in the next 10 days'],
    async run(ctx, p) {
      const today = ctx.today;
      const from = p.day || today;
      const to = p.day || shiftDayKey(today, Math.max(0, Math.min(90, p.within ?? 7)));
      if (to <= shiftDayKey(today, 7)) {
        // The front-desk worklist: ending within 7 days, renewals already
        // sold are left out.
        const body = await get(ctx, '/manager/today');
        const rows = (body.renewals || []).filter((m) => m.endDate >= from && m.endDate <= to);
        return { from, to, rows, renewalsExcluded: true };
      }
      const { members, truncated } = await allMembers(ctx, { status: 'ACTIVE', sort: 'expiry', dir: 'asc' });
      const rows = members.filter((m) => m.endDate && m.endDate >= from && m.endDate <= to)
        .map((m) => ({ id: m.id, name: m.name, phone: m.phone, planName: m.plan?.name || null, endDate: m.endDate, outstanding: m.outstanding }));
      return { from, to, rows, truncated, renewalsExcluded: false };
    },
    summarize(ctx, p, r) {
      const when = p.day ? relDay(p.day, ctx.today) : `in the next ${plural(daysBetween(ctx.today, r.to), 'day')}`;
      const n = r.rows.length;
      const text = n
        ? `${plural(n, 'membership')} ${n === 1 ? 'ends' : 'end'} ${when}: ${nameList(r.rows.map((m) => m.name), 4)}.`
        : `No memberships end ${when}.`;
      return {
        text,
        display: {
          type: 'members', label: `Ending ${when}`, total: n,
          items: listItems(r.rows, (m) => [m.planName, `ends ${relDay(m.endDate, ctx.today)}`, m.outstanding > 0 ? `owes ${inr(m.outstanding)}` : null].filter(Boolean).join(' · ')),
          basis: { kind: 'actual', note: r.renewalsExcluded ? 'Members who already have a renewal lined up are left out.' : 'Taken from active memberships sorted by end date.' },
        },
        list: { kind: 'members', label: `members ending ${when}`, items: r.rows.map((m) => ({ id: m.id, name: m.name })) },
        navigate: { page: 'today' },
      };
    },
  },

  {
    id: 'members.profile',
    module: 'members',
    title: 'Look up a member',
    description: "A member's status, plan, end date, money due and last visit -- or one thing about them: phone, email, plan, end date, dues, whether they paid, last visit, how often they come, trainer, joining date, birthday, address, emergency contact or latest note.",
    risk: 'L1',
    permissions: ['members.view'],
    slots: {
      member: { type: 'member', required: true, ask: 'Which member?' },
      // what the owner asked about, answered first ("what's Rahul's number")
      focus: { type: 'enum', values: MEMBER_FOCI },
      // "did Aman pay last month": the period a payment question is about
      range: { type: 'range' },
    },
    examples: ['tell me about Rahul Sharma', "what's Asha's status", 'when does Priya expire', "what's Rahul's phone number", 'did Aman pay this month', "who is Vikram's trainer"],
    async prepare(ctx, p) {
      const ask = await needMember(ctx, p, 'that');
      return ask ? { ask } : {};
    },
    async run(ctx, p) {
      const d = await memberDetail(ctx, p.member.id);
      if (p.focus === 'trainer') {
        // The member page has no trainer; the assignment lives on the
        // member row, the names on the trainer roster.
        try {
          const [coach, trainers] = await Promise.all([trainerOf(ctx), loadTrainers(ctx)]);
          const id = coach.get(d.member.id);
          d.trainer = id ? { id, name: trainers.find((x) => x.id === id)?.name || null } : null;
        } catch { d.trainer = undefined; }
      }
      return d;
    },
    summarize(ctx, p, d) {
      const m = d.member;
      const cur = targetMembership(d);
      const parts = [`${m.name} is ${STATUS_WORDS[m.status] || m.status.toLowerCase()}`];
      if (cur) parts[0] += ` on ${cur.planName}, ${cur.endDate < ctx.today ? 'ended' : 'ending'} ${relDay(cur.endDate, ctx.today)}`;
      if (d.outstanding > 0) parts.push(`${firstName(m.name)} owes ${inr(d.outstanding)}`);
      const last = Array.isArray(d.attendance) && d.attendance.length ? d.attendance[0] : null;
      if (d.attendance) parts.push(last ? `Last visit ${relDay(last, ctx.today)}` : 'No visits recorded');
      const answer = focusAnswer(ctx, p.focus, d, p.range);
      const contact = { phone: m.phone ? { label: 'Phone', value: m.phone } : null, email: m.email ? { label: 'Email', value: m.email } : null, trainer: d.trainer?.name ? { label: 'Trainer', value: d.trainer.name } : null }[p.focus] || null;
      return {
        text: answer || `${parts.join('. ')}.`,
        display: {
          type: 'metrics', label: m.name,
          items: [
            contact,
            { label: 'Status', value: STATUS_WORDS[m.status] || m.status },
            cur ? { label: 'Plan', value: cur.planName, sub: `${dayText(cur.startDate, ctx.today)} – ${dayText(cur.endDate, ctx.today)}` } : null,
            { label: 'Due', value: inr(d.outstanding || 0) },
            d.attendance ? { label: 'Last visit', value: last ? dayText(last, ctx.today) : 'None' } : null,
          ].filter(Boolean),
        },
        member: { id: m.id, name: m.name },
        navigate: { page: 'member', params: { id: m.id } },
      };
    },
  },

  {
    id: 'members.add',
    module: 'members',
    title: 'Register a new member',
    description: 'Register a member with a plan and, if they paid, the payment. Sends their sign-in invite like the front desk.',
    risk: 'L2',
    confirm: true,
    permissions: ['members.create'],
    produces: 'member',
    slots: {
      name: { type: 'name', required: true, ask: "What's the new member's full name?" },
      phone: { type: 'phone', required: true, ask: "What's their phone number?" },
      email: { type: 'email', required: true, ask: "What's their email? It becomes their sign-in." },
      plan: { type: 'plan', required: true, ask: 'Which plan are they joining?' },
      method: { type: 'method', required: true, ask: 'How did they pay?' },
      amount: { type: 'amount' },
      gender: { type: 'enum', values: ['male', 'female', 'other', 'prefer_not_to_say'], default: 'prefer_not_to_say' },
      startDate: { type: 'day' },
    },
    examples: ['add a new member Rahul Sharma, 9876543210, rahul@example.com, quarterly plan, paid by UPI'],
    describe: (p) => `Register ${p.name || 'a new member'}${p.plan?.name ? ` on ${p.plan.name}` : ''}`,
    async prepare(ctx, p) {
      const name = String(p.name || '').trim();
      if (name.length < 2) return { ask: { slot: 'name', question: "What's the new member's full name?" } };
      if (!p.phone || !PHONE_RE.test(String(p.phone).trim())) return { ask: { slot: 'phone', question: `What's ${firstName(name)}'s phone number?` } };
      // 15 digits is almost always a mis-heard or mis-typed mobile: say so
      // once, and take the number as it is if the owner says it's right.
      if (!indianMobileDigits(p.phone) && !p.phoneChecked) {
        p.phoneChecked = true;
        const n = String(p.phone).replace(/\D/g, '').length;
        return { ask: { slot: 'phone', current: String(p.phone).trim(), question: `That number has ${n} digits, and Indian mobile numbers have 10. What's ${firstName(name)}'s number? Or say "keep it" to use it as it is.` } };
      }
      if (!p.email || !EMAIL_RE.test(String(p.email).trim())) return { ask: { slot: 'email', question: `What's ${firstName(name)}'s email? It becomes their sign-in.` } };
      if (!p.plan?.id) {
        const r = await resolvePlan(ctx, p.plan || {});
        if (r.ask) return { ask: { slot: 'plan', ...r.ask, question: r.ask.question === 'Which plan?' ? `Which plan is ${firstName(name)} joining?` : r.ask.question } };
        p.plan = { id: r.plan.id, name: r.plan.name, price: r.plan.price, durationLabel: r.plan.durationLabel };
      }
      if (!p.method) return { ask: METHOD_ASK(firstName(name), p.plan.price) };
      // The same duplicate checks the desk form runs, before anything is
      // written: an existing member is never registered twice.
      // (POST /manager/members refuses these too; asking first means the
      // owner hears it before confirming, not after.) Search results carry
      // no email, so this is a read of the same rows the route checks, with
      // the route's own answers -- another gym's account is never named.
      const email = String(p.email).trim().toLowerCase();
      const owner = await ctx.db.q1('SELECT id, org_id, role FROM users WHERE LOWER(email) = ?', [email]);
      if (owner) {
        const same = owner.role === 'CLIENT' && owner.org_id === ctx.orgId
          ? await ctx.db.q1('SELECT c.id, u.name FROM clients c JOIN users u ON u.id = c.user_id WHERE c.user_id = ? AND c.org_id = ?', [owner.id, ctx.orgId]) : null;
        if (same) throw new ActionError(`${same.name} is already a member with ${email}. Say "renew ${firstName(same.name)}" to add a membership instead.`, { status: 409, code: 'member_exists' });
        throw new ActionError('That email already belongs to another Barbell account, so it cannot be used for a new member. Use a different email, or ask them to join your gym from their app with your gym code.', { status: 409, code: 'email_in_use' });
      }
      const digits = String(p.phone).replace(/\D/g, '');
      const byPhone = await get(ctx, '/manager/search', { q: digits.slice(-10) });
      const samePhone = (byPhone.members || []).find((m) => String(m.phone || '').replace(/\D/g, '').endsWith(digits.slice(-10)));
      const warnings = [];
      if (samePhone) {
        warnings.push(`${samePhone.name} already uses this phone number. Confirm only if this is a different person (family members often share).`);
        p.confirmDuplicatePhone = true;
      }
      p.name = name; p.email = email; p.phone = String(p.phone).trim();
      const pay = paymentPlan(p, p.plan.price);
      p.payment = pay;
      return {
        preview: {
          title: `Register ${name}`,
          lines: [
            ['Name', name], ['Phone', p.phone], ['Email', email],
            ['Plan', `${p.plan.name} · ${inr(p.plan.price)}${p.plan.durationLabel && p.plan.durationLabel.toLowerCase() !== String(p.plan.name).toLowerCase() ? ` · ${p.plan.durationLabel}` : ''}`],
            ['Starts', p.startDate ? dayText(p.startDate, ctx.today) : 'Today'],
            ['Payment', paymentLine(pay, p.plan.price)],
            ['Invite', `Sign-in link emailed to ${email}`],
          ],
          warnings,
        },
      };
    },
    async run(ctx, p) {
      return send(ctx, 'POST', '/manager/members', {
        name: p.name, email: p.email, phone: p.phone, gender: p.gender || 'prefer_not_to_say', planId: p.plan.id,
        startDate: p.startDate || null, discount: 0,
        payment: { status: p.payment.status, amount: p.payment.amount, method: p.payment.method },
        sendInvite: true, confirmDuplicatePhone: !!p.confirmDuplicatePhone,
        notes: 'Registered by the owner through Jarvis.',
        idempotencyKey: ctx.idem('members.add'),
      }, 'The member could not be registered.');
    },
    async verify(ctx, p, r) {
      const d = await memberDetail(ctx, r.memberId);
      const hasMembership = (d.memberships || []).some((m) => m.id === r.membershipId);
      const hasPayment = !r.paymentId || (d.payments || []).some((x) => x.id === r.paymentId);
      return { ok: !!d.member && hasMembership && hasPayment, note: hasMembership ? null : 'The membership was not found after saving.' };
    },
    summarize(ctx, p, r) {
      const first = firstName(p.name);
      const pay = p.payment.status === 'UNPAID' ? `${inr(p.plan.price)} is due.` : `${inr(p.payment.amount)} recorded by ${METHOD_WORDS[p.payment.method]}${r.receiptNumber ? `, receipt ${r.receiptNumber}` : ''}.`;
      const invite = r.invite?.attempted && !r.invite?.delivered ? ' The invite email could not be sent -- resend it from their profile.' : '';
      return {
        text: `Registered ${p.name} on ${p.plan.name}. ${pay}${r.lifecycle === 'PENDING_PAYMENT' ? ` ${first}'s membership starts once payment comes in.` : ''}${invite}`,
        display: { type: 'done', items: [['Member', p.name], ['Plan', p.plan.name], ['Payment', p.payment.status === 'UNPAID' ? 'Due' : inr(p.payment.amount)], r.receiptNumber ? ['Receipt', r.receiptNumber] : null].filter(Boolean) },
        member: { id: r.memberId, name: p.name },
        navigate: { page: 'member', params: { id: r.memberId } },
      };
    },
  },

  {
    id: 'members.note',
    module: 'members',
    title: 'Add a note to a member',
    description: "Add a staff note to a member's profile.",
    risk: 'L2',
    confirm: false,
    permissions: ['members.edit'],
    slots: {
      member: { type: 'member', required: true, ask: 'Which member is the note for?' },
      text: { type: 'text', required: true, ask: 'What should the note say?' },
    },
    examples: ['add a note to Rahul: wants morning slots'],
    describe: (p) => `Add a note${p.member?.name ? ` to ${p.member.name}` : ''}`,
    async prepare(ctx, p) {
      const ask = await needMember(ctx, p, 'the note');
      if (ask) return { ask };
      if (!String(p.text || '').trim()) return { ask: { slot: 'text', question: 'What should the note say?' } };
      p.text = String(p.text).trim().slice(0, 2000);
      return { preview: { title: `Note on ${p.member.name}`, lines: [['Note', p.text]] } };
    },
    async run(ctx, p) { return send(ctx, 'POST', `/manager/members/${encodeURIComponent(p.member.id)}/notes`, { body: p.text }); },
    async verify(ctx, p) {
      const d = await memberDetail(ctx, p.member.id);
      return { ok: (d.notes || []).some((n) => n.body === p.text) };
    },
    summarize(ctx, p) {
      return { text: `Added the note to ${p.member.name}'s profile.`, display: { type: 'done', items: [['Member', p.member.name], ['Note', p.text]] }, member: { id: p.member.id, name: p.member.name } };
    },
  },

  {
    id: 'members.deactivate',
    module: 'members',
    title: 'Deactivate a member',
    description: 'Stop a member signing in and remove them from active lists. Nothing is deleted.',
    risk: 'L3',
    permissions: ['members.deactivate'],
    slots: {
      member: { type: 'member', required: true, ask: 'Which member should I deactivate?' },
      reason: { type: 'text', required: true, ask: 'Why? It goes in their history.' },
    },
    examples: ['deactivate Rahul Sharma, moved city'],
    describe: (p) => `Deactivate ${p.member?.name || 'a member'}`,
    async prepare(ctx, p) {
      const ask = await needMember(ctx, p, 'deactivation');
      if (ask) return { ask };
      if (String(p.reason || '').trim().length < 3) return { ask: { slot: 'reason', question: `Why are you deactivating ${firstName(p.member.name)}? It goes in their history.` } };
      return { preview: { title: `Deactivate ${p.member.name}`, lines: [['Member', p.member.name], ['Reason', p.reason], ['Effect', 'They can no longer sign in. Memberships, payments and receipts are kept. You can reactivate them later.']] } };
    },
    async run(ctx, p) { return send(ctx, 'POST', `/manager/members/${encodeURIComponent(p.member.id)}/deactivate`, { reason: String(p.reason).trim() }); },
    async verify(ctx, p) { const d = await memberDetail(ctx, p.member.id); return { ok: d.member?.active === false }; },
    summarize(ctx, p) {
      return { text: `${p.member.name} is deactivated. Say "reactivate ${firstName(p.member.name)}" if that was a mistake.`, display: { type: 'done', items: [['Member', p.member.name], ['Status', 'Deactivated']] }, member: { id: p.member.id, name: p.member.name } };
    },
  },

  {
    id: 'members.reactivate',
    module: 'members',
    title: 'Reactivate a member',
    description: 'Let a deactivated member sign in again.',
    risk: 'L2',
    confirm: false,
    permissions: ['members.deactivate'],
    slots: { member: { type: 'member', required: true, ask: 'Which member should I reactivate?' }, reason: { type: 'text', default: 'Reactivated by the owner through Jarvis' } },
    examples: ['reactivate Rahul'],
    describe: (p) => `Reactivate ${p.member?.name || 'a member'}`,
    async prepare(ctx, p) {
      const ask = await needMember(ctx, p, 'reactivation');
      if (ask) return { ask };
      return { preview: { title: `Reactivate ${p.member.name}`, lines: [['Member', p.member.name]] } };
    },
    async run(ctx, p) { return send(ctx, 'POST', `/manager/members/${encodeURIComponent(p.member.id)}/reactivate`, { reason: String(p.reason || 'Reactivated by the owner through Jarvis').slice(0, 500) }); },
    async verify(ctx, p) { const d = await memberDetail(ctx, p.member.id); return { ok: d.member?.active === true }; },
    undo: {
      label: 'Deactivate again',
      async run(ctx, p) {
        await send(ctx, 'POST', `/manager/members/${encodeURIComponent(p.member.id)}/deactivate`, { reason: 'Undo of a reactivation made through Jarvis' });
        return `${p.member.name} is deactivated again.`;
      },
    },
    summarize(ctx, p) {
      return { text: `${p.member.name} is active again and can sign in.`, display: { type: 'done', items: [['Member', p.member.name], ['Status', 'Active']] }, member: { id: p.member.id, name: p.member.name } };
    },
  },
];
