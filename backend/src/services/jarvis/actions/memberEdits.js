// Member record edits and lookups that the first registry left to the
// Manager Portal: change a member's phone, email or name; resend their app
// invite; search by phone or email; list a trainer's members. Everything
// goes through /manager/members routes (which keep the account-takeover
// guard on email changes) and /clients for trainer lists.
import { ActionError } from '../errors.js';
import { plural, nameList, dayText } from '../text.js';
import { resolveTrainer } from '../resolve.js';
import { get, send, needMember, memberDetail, allMembers, listItems, trainerOf } from './_util.js';
import { STATUS_WORDS } from './_util.js';

const FIELDS = { phone: 'phone number', email: 'email', name: 'name' };
const mask = (field, v) => (field === 'phone' && v ? `…${String(v).slice(-4)}` : v || '—');

export default [
  {
    id: 'members.update',
    module: 'members',
    title: "Change a member's details",
    description: "Change a member's phone number, email address or name.",
    risk: 'L2',
    confirm: true,
    permissions: ['members.edit'],
    routes: ['GET /manager/members/:id', 'PATCH /manager/members/:id'],
    nav: 'member',
    output: 'done',
    slots: {
      member: { type: 'member', required: true, ask: 'Whose details should I change?' },
      field: { type: 'enum', values: ['phone', 'email', 'name'], required: true, ask: 'Phone, email or name?' },
      value: { type: 'text', required: true, ask: 'What should it be?' },
    },
    examples: ["change Rahul's phone to 9876543210", "update Asha's email to asha@example.com"],
    describe: (p) => `Change ${p.member?.name || 'a member'}'s ${FIELDS[p.field] || 'details'}`,
    async prepare(ctx, p) {
      const ask = await needMember(ctx, p, 'that change');
      if (ask) return { ask };
      const value = String(p.value || '').trim();
      if (p.field === 'phone' && !/^[+\d][\d\s-]{6,19}$/.test(value)) return { ask: { slot: 'value', question: 'That doesn\'t look like a phone number. What is the new number?', options: [] } };
      if (p.field === 'email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value)) return { ask: { slot: 'value', question: 'That doesn\'t look like an email address. What is the new address?', options: [] } };
      if (p.field === 'name' && value.length < 2) return { ask: { slot: 'value', question: 'What is the new name?', options: [] } };
      const d = await memberDetail(ctx, p.member.id);
      const before = d.member?.[p.field] ?? null;
      if (String(before || '').toLowerCase() === value.toLowerCase()) throw new ActionError(`That is already ${p.member.name}'s ${FIELDS[p.field]}.`, { status: 409, code: 'no_change' });
      p.value = p.field === 'email' ? value.toLowerCase() : value;
      p.before = before;
      return { preview: { title: `Change ${p.member.name}'s ${FIELDS[p.field]}`, lines: [['Member', p.member.name], ['Now', mask(p.field, before)], ['New', p.field === 'phone' ? p.value : p.value]], warnings: p.field === 'email' ? ['If they have already set up their account, only they can change its email; the server will refuse.'] : [] } };
    },
    async run(ctx, p) { return send(ctx, 'PATCH', `/manager/members/${encodeURIComponent(p.member.id)}`, { [p.field]: p.value }, 'The change did not go through.'); },
    async verify(ctx, p) { const d = await memberDetail(ctx, p.member.id); return { ok: String(d.member?.[p.field] || '').toLowerCase() === String(p.value).toLowerCase() }; },
    undo: {
      label: 'Change it back',
      keep: ['field', 'before', 'value'],
      available: (p) => !!p.before,
      async run(ctx, p) {
        await send(ctx, 'PATCH', `/manager/members/${encodeURIComponent(p.member.id)}`, { [p.field]: p.before });
        return `${p.member.name}'s ${FIELDS[p.field]} is back to what it was.`;
      },
    },
    summarize(ctx, p) {
      return { text: `${p.member.name}'s ${FIELDS[p.field]} is now ${p.field === 'phone' ? mask('phone', p.value) : p.value}.`, display: { type: 'done', items: [['Member', p.member.name], [FIELDS[p.field][0].toUpperCase() + FIELDS[p.field].slice(1), p.value]] }, member: { id: p.member.id, name: p.member.name } };
    },
  },

  {
    id: 'members.invite',
    module: 'members',
    title: 'Send a member their app invite',
    description: 'Send a member the link to set up their Barbell app account (again): by email, or a WhatsApp message ready to send when there is no email.',
    risk: 'L2',
    confirm: false,
    permissions: ['members.edit'],
    routes: ['POST /manager/members/:id/invite', 'POST /manager/onboarding/invites', 'GET /manager/members/:id'],
    nav: 'member',
    output: 'done',
    slots: { member: { type: 'member', required: true, ask: 'Who should get the invite?' } },
    examples: ['resend Rahul his app invite', 'send Asha the app link'],
    describe: (p) => `Send ${p.member?.name || 'a member'} the app invite`,
    async prepare(ctx, p) {
      const ask = await needMember(ctx, p, 'the invite');
      if (ask) return { ask };
      const d = await memberDetail(ctx, p.member.id);
      if (d.member?.account?.claimed) throw new ActionError(`${p.member.name} has already set up their app account.`, { status: 409, code: 'already_claimed' });
      // a member the gym imported can get the link on WhatsApp instead; one
      // registered at the desk already has a login waiting on their email
      const phone = String(d.member?.phone || '').replace(/\D/g, '').length >= 10;
      p.via = d.member?.email ? 'email' : !d.member?.account?.hasAccount && phone ? 'whatsapp' : null;
      if (!p.via) throw new ActionError(`${p.member.name} has no email address on record. Add one first.`, { status: 422, code: 'no_email' });
      return { preview: { title: `Send ${p.member.name} the app invite`, lines: [['Member', p.member.name], ['By', p.via === 'email' ? 'Email' : 'WhatsApp: ready for you to send']] } };
    },
    async run(ctx, p) {
      if (p.via !== 'whatsapp') return send(ctx, 'POST', `/manager/members/${encodeURIComponent(p.member.id)}/invite`, {}, 'The invite could not be sent.');
      const r = await send(ctx, 'POST', '/manager/onboarding/invites', { memberIds: [p.member.id], channel: 'whatsapp' }, 'The invite could not be made.');
      return { whatsappUrl: r.results?.[0]?.whatsappUrl || null, reason: r.results?.[0]?.reason || null };
    },
    async verify(ctx, p) { if (p.via === 'whatsapp') return { ok: true }; const d = await memberDetail(ctx, p.member.id); return { ok: !!d.member?.account?.invite }; },
    summarize(ctx, p, r) {
      const member = { id: p.member.id, name: p.member.name };
      if (p.via === 'whatsapp') {
        return r.whatsappUrl
          ? { text: `${p.member.name}'s app invite is ready on WhatsApp. Tap Send to send it from your phone.`, display: { type: 'whatsapp', sent: [], links: [{ id: p.member.id, name: p.member.name, url: r.whatsappUrl }], message: null }, member }
          : { text: `I couldn't make ${p.member.name}'s invite${r.reason ? `: ${r.reason}` : '.'}`, member };
      }
      // only "sent" when the email really left
      return r.invite?.delivered
        ? { text: `Sent ${p.member.name} the link to set up their app.`, display: { type: 'done', items: [['Member', p.member.name], ['Invite', 'Sent by email']] }, member }
        : { text: `The invite for ${p.member.name} didn't go out: the email could not be sent. You can share a link or QR code from Members, App invites.`, display: { type: 'done', items: [['Member', p.member.name], ['Invite', 'Not sent']] }, member, navigate: { page: 'onboarding', params: {} } };
    },
  },

  {
    id: 'members.search',
    module: 'members',
    title: 'Find a member',
    description: 'Find members by phone number, email or part of a name.',
    risk: 'L1',
    permissions: ['members.view'],
    routes: ['GET /manager/search'],
    nav: 'members',
    output: 'members',
    produces: 'members',
    slots: { query: { type: 'text', required: true, ask: 'What should I search for?' } },
    examples: ['who has the number 98765', 'find the member with email asha@', 'search for Sharma'],
    async run(ctx, p) { return get(ctx, '/manager/search', { q: String(p.query).slice(0, 80) }); },
    summarize(ctx, p, r) {
      const rows = r.members || [];
      return {
        text: rows.length ? `${plural(rows.length, 'match', 'matches')} for "${p.query}": ${nameList(rows.map((m) => m.name), 4)}.` : `No member matches "${p.query}".`,
        display: rows.length ? { type: 'members', label: `Matches for "${p.query}"`, total: rows.length, items: listItems(rows.slice(0, 50), (m) => [STATUS_WORDS[m.status] || m.status, m.planName, m.phone ? `…${String(m.phone).slice(-4)}` : null].filter(Boolean).join(' · ')) } : null,
        list: rows.length ? { kind: 'members', label: `members matching "${p.query}"`, items: rows.map((m) => ({ id: m.id, name: m.name })) } : undefined,
        member: rows.length === 1 ? { id: rows[0].id, name: rows[0].name } : undefined,
        navigate: rows.length === 1 ? { page: 'member', params: { id: rows[0].id } } : { page: 'members', params: { q: p.query } },
      };
    },
  },

  {
    id: 'members.by_trainer',
    module: 'trainers',
    title: "A trainer's members",
    description: 'Members assigned to a trainer, with their membership status.',
    risk: 'L1',
    permissions: ['members.view', 'staff.manage'],
    routes: ['GET /admin/trainers', 'GET /manager/members', 'read clients.trainer_id'],
    nav: 'trainers',
    output: 'members',
    produces: 'members',
    slots: { trainer: { type: 'trainer', required: true, ask: 'Which trainer?' } },
    examples: ["show Amit's clients", 'who does Neha train'],
    async prepare(ctx, p) {
      if (p.trainer?.id && p.trainer.resolved) return {};
      const r = await resolveTrainer(ctx, p.trainer || {});
      if (r.ask) return { ask: { slot: 'trainer', ...r.ask } };
      p.trainer = { id: r.trainer.id, name: r.trainer.name, resolved: true };
      return {};
    },
    async run(ctx, p) {
      const [{ members, truncated }, coach] = await Promise.all([allMembers(ctx, {}), trainerOf(ctx)]);
      return { rows: members.filter((m) => coach.get(m.id) === p.trainer.id && m.status !== 'DEACTIVATED'), truncated };
    },
    summarize(ctx, p, r) {
      const n = r.rows.length;
      return {
        text: n ? `${p.trainer.name} has ${plural(n, 'member')}: ${nameList(r.rows.map((m) => m.name), 4)}.` : `${p.trainer.name} has no members assigned.`,
        display: n ? { type: 'members', label: `${p.trainer.name}'s members`, total: n, truncated: r.truncated, items: listItems(r.rows.slice(0, 100), (m) => [STATUS_WORDS[m.status] || m.status, m.endDate ? `until ${dayText(m.endDate, ctx.today)}` : null].filter(Boolean).join(' · ')), basis: { kind: 'actual', note: 'Members whose assigned trainer is this person.' } } : null,
        list: n ? { kind: 'members', label: `${p.trainer.name}'s members`, items: r.rows.map((m) => ({ id: m.id, name: m.name })) } : undefined,
        trainer: { id: p.trainer.id, name: p.trainer.name },
      };
    },
  },
];
