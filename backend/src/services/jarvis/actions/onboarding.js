// Bringing a gym onto Barbell: who has their own account, inviting the ones
// who don't, who hasn't signed the health form, and what is left to set up.
// All through the Manager Portal's own routes (routes/memberOnboarding.js
// and /manager/members), so the counts here are the ones on those pages.
import { ActionError } from '../errors.js';
import { plural, nameList, firstName, dayText } from '../text.js';
import { resolveMembers } from '../resolve.js';
import { get, send, allMembers, needMember, memberDetail } from './_util.js';

const APP_STATUS = ['NOT_ON_BARBELL', 'ACTIVE', 'IMPORTED', 'PENDING', 'INVITATION_EXPIRED', 'DECLINED'];
const APP_WORD = {
  NOT_ON_BARBELL: 'not on the app yet', ACTIVE: 'on the app', IMPORTED: 'never invited', PENDING: 'with an invite waiting', INVITATION_EXPIRED: 'whose invite ran out', DECLINED: 'who said no to the invite',
};
const ONE_WORD = { ACTIVE: 'on the app', IMPORTED: 'not invited yet', INVITATION_SENT: 'invite sent', PENDING_VERIFICATION: 'setting up now', INVITATION_EXPIRED: 'invite ran out', DECLINED: 'said no' };
const MAX_INVITES = 200; // the route's own limit

async function onboardingMembers(ctx, status) {
  const out = [];
  let page = 1; let pages = 1; let body;
  do {
    body = await get(ctx, '/manager/onboarding/members', { status, pageSize: 200, page });
    out.push(...(body.members || []));
    pages = body.pages || 1; page += 1;
  } while (page <= pages && page <= 25);
  return { members: out, counts: body.counts || {} };
}
const slimRow = (m) => ({ id: m.id, name: m.name });

export default [
  {
    id: 'members.app_status',
    module: 'members',
    title: 'Who is on the app',
    description: "How many members have their own Barbell app account, and who doesn't yet, was never invited, has an invite waiting, or whose invite ran out.",
    risk: 'L1',
    permissions: ['members.view'],
    routes: ['GET /manager/onboarding/members'],
    nav: 'onboarding',
    output: 'list',
    slots: { status: { type: 'enum', values: APP_STATUS }, member: { type: 'member' } },
    examples: ['who is not on the app yet', 'how many members use the app', 'whose invite has expired', 'is Rahul on the app'],
    async prepare(ctx, p) { const ask = p.member ? await needMember(ctx, p, 'that') : null; return ask ? { ask } : {}; },
    async run(ctx, p) {
      if (p.member?.id) {
        const all = await onboardingMembers(ctx, undefined);
        return { one: all.members.find((m) => m.id === p.member.id) || null };
      }
      return onboardingMembers(ctx, p.status || 'NOT_ON_BARBELL');
    },
    summarize(ctx, p, r) {
      if (p.member?.id) {
        const m = r.one; const who = p.member.name;
        const day = (x) => (x ? dayText(String(x).slice(0, 10), ctx.today) : null);
        const sent = day(m?.invite?.sentAt);
        const text = !m ? `I couldn't find ${who} on the app list.` : {
          ACTIVE: `Yes, ${who} is on the app.`,
          IMPORTED: `No, ${who} isn't on the app, and hasn't been invited yet. Say "invite ${firstName(who)} to the app" and I'll send it.`,
          INVITATION_SENT: `Not yet. ${who}'s invite ${sent ? `went out ${sent} and ` : ''}hasn't been accepted.`,
          PENDING_VERIFICATION: `Almost. ${who} opened the invite and still has to confirm their email.`,
          INVITATION_EXPIRED: `No. ${who}'s invite ran out before they used it. Say "resend ${firstName(who)}'s app invite" for a new one.`,
          DECLINED: `No, ${who} said no to the invite.`,
        }[m.onboarding];
        return { text, display: m ? { type: 'done', items: [['Member', who], ['App', ONE_WORD[m.onboarding]], sent ? ['Invite sent', sent] : null].filter(Boolean) } : null, member: { id: p.member.id, name: who }, navigate: { page: 'member', params: { id: p.member.id } } };
      }
      const c = r.counts;
      const st = p.status || 'NOT_ON_BARBELL';
      const n = r.members.length;
      const nav = { page: 'onboarding', params: { status: st } };
      if (!c.total) return { text: "There are no members in Barbell yet. You can bring your list in from Members, Import.", navigate: { page: 'import_members', params: {} } };
      const head = `${c.onBarbell} of ${plural(c.total, 'member')} ${c.onBarbell === 1 ? 'is' : 'are'} on the app.`;
      const text = !p.status
        ? `${head}${c.notOnBarbell ? ` ${c.notOnBarbell} ${c.notOnBarbell === 1 ? "isn't" : "aren't"}: ${[c.neverInvited ? `${c.neverInvited} never invited` : '', c.invitationsPending ? `${c.invitationsPending} with an invite waiting` : '', c.invitationsExpired ? `${c.invitationsExpired} whose invite ran out` : '', c.declined ? `${c.declined} who said no` : ''].filter(Boolean).join(', ')}.` : ' Everyone is in.'}`
        : n ? `${plural(n, 'member')} ${APP_WORD[st]}: ${nameList(r.members.map((m) => m.name), 5)}.` : `No members ${APP_WORD[st]}.`;
      return {
        text,
        display: n ? { type: 'list', label: `Members ${APP_WORD[st]}`, items: r.members.slice(0, 50).map((m) => ({ id: m.id, title: m.name, sub: [ONE_WORD[m.onboarding], m.email ? null : 'no email'].filter(Boolean).join(' · ') })), basis: { kind: 'actual', note: 'From Members, App invites.' } } : null,
        list: n ? { kind: 'members', label: `members ${APP_WORD[st]}`, items: r.members.map(slimRow) } : undefined,
        navigate: nav,
      };
    },
  },

  {
    id: 'members.invite_many',
    module: 'members',
    title: 'Invite members to the app',
    description: "Invite several members who aren't on the app yet: by email where there is one, with a WhatsApp message ready to send for the rest. Everyone not on the app if nobody is named.",
    risk: 'L3',
    permissions: ['members.view', 'members.edit'],
    routes: ['GET /manager/onboarding/members', 'POST /manager/onboarding/invites'],
    nav: 'onboarding',
    output: 'done',
    slots: { members: { type: 'members' } },
    examples: ["invite everyone who isn't on the app", 'send app invites to all members who are not on Barbell', 'invite them to the app'],
    describe: () => 'Invite members to the app',
    async prepare(ctx, p) {
      const { members: open } = await onboardingMembers(ctx, 'NOT_ON_BARBELL');
      let want = open;
      if (p.members && (p.members.ref || p.members.names?.length || p.members.ids || p.members.list)) {
        const r = await resolveMembers(ctx, p.members);
        if (r.ask) return { ask: { slot: 'members', ...r.ask } };
        const ids = new Set(r.members.map((m) => m.id));
        want = open.filter((m) => ids.has(m.id));
        if (!want.length) throw new ActionError(ids.size === 1 ? 'They are already on the app.' : 'All of them are already on the app.', { status: 409, code: 'already_claimed' });
      }
      // accounts the gym made at the desk get their own set-up link, one at a time (members.invite)
      const can = want.filter((m) => m.canInvite && !m.deactivated);
      const email = can.filter((m) => m.email);
      const wa = can.filter((m) => !m.email && String(m.phone || '').replace(/\D/g, '').length >= 10);
      if (!email.length && !wa.length) {
        throw new ActionError(!want.length ? 'Everyone is already on the app.'
          : can.length ? 'None of them has an email or a phone number on record, so there is nowhere to send an invite.'
            : `They were registered at the desk and already have a set-up link. Send it again one at a time, like "resend ${firstName(want[0].name)}'s app invite".`, { status: 422, code: 'nobody_to_invite' });
      }
      p.byEmail = email.slice(0, MAX_INVITES).map(slimRow);
      p.byWhatsApp = wa.slice(0, 50).map(slimRow);
      const all = [...p.byEmail, ...p.byWhatsApp];
      const left = email.length + wa.length - all.length;
      return {
        preview: {
          title: `Invite ${plural(all.length, 'member')} to the app`,
          lines: [
            ['To', all.length <= 6 ? nameList(all.map((m) => m.name), 6) : `${plural(all.length, 'member')}: ${nameList(all.map((m) => m.name), 5)}`],
            p.byEmail.length ? ['By email', plural(p.byEmail.length, 'member')] : null,
            p.byWhatsApp.length ? ['By WhatsApp', `${plural(p.byWhatsApp.length, 'member')} with no email: a message ready for you to send`] : null,
            ['What', 'A link to set up their own Barbell account. It works for 14 days, and older links stop working.'],
          ].filter(Boolean),
          warnings: [want.length - can.length > 0 ? `${plural(want.length - can.length, 'member')} registered at the desk already ${want.length - can.length === 1 ? 'has' : 'have'} a set-up link.` : null, left > 0 ? `${left} more after this: ask me again for the rest.` : null].filter(Boolean),
          recipients: all,
        },
      };
    },
    async run(ctx, p) {
      const post = (ids, channel) => (ids.length ? send(ctx, 'POST', '/manager/onboarding/invites', { memberIds: ids.map((m) => m.id), channel }, 'The invites could not be sent.') : { results: [] });
      const mail = await post(p.byEmail, 'email');
      const wa = await post(p.byWhatsApp, 'whatsapp');
      const all = [...(mail.results || []), ...(wa.results || [])];
      return {
        sent: all.filter((x) => x.result === 'sent').map((x) => ({ id: x.memberId, name: x.name })),
        links: all.filter((x) => x.whatsappUrl).map((x) => ({ id: x.memberId, name: x.name, url: x.whatsappUrl })),
        failed: all.filter((x) => x.result === 'not_sent' || x.result === 'skipped').map((x) => ({ name: x.name, reason: x.reason })),
      };
    },
    async verify(ctx, p, r) {
      const ids = [...r.sent, ...r.links].map((x) => x.id);
      if (!ids.length) return { ok: true };
      const { members } = await onboardingMembers(ctx, 'PENDING');
      const waiting = new Set(members.map((m) => m.id));
      return { ok: ids.every((x) => waiting.has(x)) };
    },
    summarize(ctx, p, r) {
      const parts = [];
      if (r.sent.length) parts.push(`Emailed the app invite to ${r.sent.length === 1 ? r.sent[0].name : plural(r.sent.length, 'member')}.`);
      if (r.links.length) parts.push(`${r.links.length === 1 ? `${r.links[0].name}'s invite is` : `${r.links.length} invites are`} ready on WhatsApp. Tap Send on each to send it from your phone.`);
      if (r.failed.length) parts.push(`${plural(r.failed.length, 'invite')} didn't go: ${r.failed[0].reason}`);
      if (!parts.length) parts.push('No invites were sent.');
      return {
        text: parts.join(' '),
        display: r.links.length ? { type: 'whatsapp', sent: [], links: r.links, message: null } : { type: 'done', items: [['Emailed', String(r.sent.length)], r.failed.length ? ['Not sent', String(r.failed.length)] : null].filter(Boolean) },
        navigate: { page: 'onboarding', params: {} },
      };
    },
  },

  {
    id: 'members.no_waiver',
    module: 'members',
    title: 'Health forms not signed',
    description: "Members training now who haven't signed the current health declaration and waiver.",
    risk: 'L1',
    permissions: ['members.view'],
    routes: ['GET /manager/members?waiver=missing'],
    nav: 'members',
    output: 'list',
    slots: { member: { type: 'member' } },
    examples: ["who hasn't signed the health form", 'which members have no waiver', 'has Rahul signed the waiver'],
    async prepare(ctx, p) { const ask = p.member ? await needMember(ctx, p, 'that') : null; return ask ? { ask } : {}; },
    async run(ctx, p) {
      if (p.member?.id) return { one: (await memberDetail(ctx, p.member.id)).health || null };
      const [rows, first] = await Promise.all([allMembers(ctx, { waiver: 'missing' }), get(ctx, '/manager/members', { pageSize: 1 })]);
      return { members: rows.members, training: Number(first.counts?.ACTIVE || 0) };
    },
    summarize(ctx, p, r) {
      if (p.member?.id) {
        const st = r.one?.status || 'NONE'; const who = p.member.name;
        const text = st === 'CURRENT' ? `Yes, ${who} has signed the health form.` : st === 'EXPIRED' ? `${who} signed the health form before, but it has run out or changed since, so they need to sign it again.` : `No, ${who} hasn't signed the health form yet. They can sign it in their app, or on your device from their page.`;
        return { text, display: { type: 'done', items: [['Member', who], ['Health form', st === 'CURRENT' ? 'Signed' : st === 'EXPIRED' ? 'Needs signing again' : 'Not signed']] }, member: { id: p.member.id, name: who }, navigate: { page: 'member', params: { id: p.member.id } } };
      }
      const rows = r.members;
      const n = rows.length;
      return {
        text: !r.training ? 'Nobody has a running membership, so there is no health form to chase.' : n ? `${n} of ${plural(r.training, 'member')} training now ${n === 1 ? "hasn't" : "haven't"} signed the health form: ${nameList(rows.map((m) => m.name), 5)}. They can sign it in their app, or on your device from their page.` : 'Every member training now has signed the health form.',
        display: n ? { type: 'list', label: 'No signed health form', items: rows.slice(0, 50).map((m) => ({ id: m.id, title: m.name, sub: m.current?.planName || '' })), basis: { kind: 'actual', note: 'From each member\'s health declaration.' } } : null,
        list: n ? { kind: 'members', label: 'members with no signed health form', items: rows.map(slimRow) } : undefined,
        navigate: { page: 'members', params: { waiver: 'missing' } },
      };
    },
  },

  {
    id: 'gym.setup',
    module: 'settings',
    title: 'Setting up the gym',
    description: 'The set-up checklist: what is done, what is left, and what is needed before launching.',
    risk: 'L1',
    permissions: ['dashboard.view'],
    routes: ['GET /manager/onboarding/setup'],
    nav: 'setup',
    output: 'report',
    slots: {},
    examples: ['what is left to set up', 'is my gym fully set up', 'show the setup checklist'],
    async run(ctx) { return get(ctx, '/manager/onboarding/setup', {}); },
    summarize(ctx, p, r) {
      const left = r.steps.filter((s) => s.state === 'TODO' && s.key !== 'launch');
      const must = left.filter((s) => s.required);
      const { done, total } = r.progress;
      const text = !left.length ? `Set-up is complete${r.launched ? '.' : ". The last step is to launch, from the set-up page."}`
        : `${done} of ${total} set-up steps are done. ${must.length ? `Still needed: ${nameList(must.map((s) => s.title.toLowerCase()), 4)}.` : `Left, all optional: ${nameList(left.map((s) => s.title.toLowerCase()), 4)}.`}`;
      return {
        text,
        display: { type: 'list', label: 'Set-up', items: r.steps.map((s) => ({ title: s.title, sub: s.state === 'DONE' ? (s.detail || 'Done') : s.state === 'SKIPPED' ? 'Skipped' : `${s.required ? 'Needed' : 'Optional'}. ${s.why}` })), basis: { kind: 'actual', note: 'From the set-up checklist.' } },
        navigate: { page: 'setup', params: {} },
      };
    },
  },
];
