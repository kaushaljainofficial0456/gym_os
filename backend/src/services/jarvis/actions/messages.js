// Reminders and AI Communication.
//
// A reminder from Jarvis is an in-app message (POST /messages, the same
// route as the Messages inbox): it lands in the member's Barbell app and
// notification centre. Jarvis never places calls, SMS or WhatsApp itself --
// those belong to AI Communication campaigns, with their consent, calling
// hours, wallet and TRAI rules. Jarvis can report on campaigns and pause or
// resume one, nothing more.
import { ActionError } from '../errors.js';
import { resolveMembers, pick } from '../resolve.js';
import { inr, plural, nameList, firstName, relDay } from '../text.js';
import { get, send, memberDetail, targetMembership } from './_util.js';
import { jarvisConfig } from '../config.js';
import { dayStartUtc } from '../../../utils/time.js';

export const MAX_RECIPIENTS = 50;
const KINDS = ['renewal', 'payment', 'general'];

export function reminderText(kind, m, today, custom) {
  const first = firstName(m.name);
  if (custom) return custom.replace(/\{name\}/gi, first).slice(0, 2000);
  if (kind === 'payment' && m.outstanding > 0) {
    return `Hi ${first}, a quick reminder that ${inr(m.outstanding)} is due on your${m.planName ? ` ${m.planName}` : ''} membership. You can pay at the front desk. Thank you!`;
  }
  if (kind === 'renewal' && m.endDate) {
    const ended = m.endDate < today;
    return `Hi ${first}, your${m.planName ? ` ${m.planName}` : ''} membership ${ended ? 'ended' : 'ends'} ${relDay(m.endDate, today)}. Renew at the front desk to keep training without a break.`;
  }
  return `Hi ${first}, a reminder from the gym: we'd love to see you this week. Reply here if you need anything.`;
}

/** Guess the reminder kind from what the list was. */
function kindFrom(p, label) {
  if (KINDS.includes(p.kind)) return p.kind;
  const l = String(label || '');
  if (/due|owe|pay/i.test(l)) return 'payment';
  if (/end|expir|renew/i.test(l)) return 'renewal';
  return 'general';
}

/** Reminders Jarvis already sent (or tried to) for this gym today. */
export async function sentToday(ctx) {
  const rows = await ctx.db.q(
    `SELECT params_json FROM jarvis_audit WHERE org_id = ? AND action_id = 'messages.remind' AND status IN ('ok', 'unverified') AND created_at >= ?`,
    [ctx.orgId, dayStartUtc(ctx.today, ctx.tz)],
  );
  let n = 0;
  for (const r of rows) {
    try { n += (JSON.parse(r.params_json || '{}').recipients || []).length || 1; } catch { n += 1; }
  }
  return n;
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i; i += 1; out[k] = await fn(items[k], k); }
  });
  await Promise.all(workers);
  return out;
}

export default [
  {
    id: 'messages.remind',
    module: 'messages',
    title: 'Send reminders',
    description: 'Send renewal, payment or general reminders to members as in-app messages. Two or more recipients always need confirmation.',
    risk: 'L2',
    riskFor: (p) => ((p.recipients?.length || 0) > 1 ? 'L3' : 'L2'),
    confirm: true,
    permissions: ['members.view'],
    slots: {
      members: { type: 'members', required: true, ask: 'Who should get the reminder?' },
      kind: { type: 'enum', values: KINDS },
      text: { type: 'text' },
      // "message them about the new batch timings": what it is about. Jarvis
      // asks for the words; it never makes up an announcement.
      topic: { type: 'text' },
    },
    examples: ['send them a renewal reminder', 'remind Rahul about his payment', 'message everyone who owes money'],
    describe: (p) => `Send ${p.kind ? `${p.kind} ` : ''}reminders${p.members?.names ? ` to ${nameList(p.members.names)}` : ' to them'}`,
    async prepare(ctx, p) {
      const r = await resolveMembers(ctx, p.members || {});
      if (r.ask) return { ask: { slot: 'members', ...r.ask } };
      const unique = [...new Map(r.members.map((m) => [m.id, m])).values()];
      if (!unique.length) throw new ActionError('There is nobody on that list to remind.', { status: 422, code: 'no_recipients' });
      if (unique.length > MAX_RECIPIENTS) throw new ActionError(`That is ${unique.length} members. I send at most ${MAX_RECIPIENTS} reminders at once -- narrow the list first.`, { status: 422, code: 'too_many_recipients' });
      const cap = jarvisConfig().dailyMessageCap;
      const already = await sentToday(ctx);
      if (already + unique.length > cap) {
        const left = Math.max(0, cap - already);
        throw new ActionError(left
          ? `Jarvis has sent ${already} reminders for this gym today; the daily limit is ${cap}, so I can send ${left} more. Narrow the list, or send the rest tomorrow.`
          : `Jarvis has reached today's limit of ${cap} reminders for this gym. Try again tomorrow, or message members from the Messages page.`, { status: 422, code: 'daily_cap' });
      }
      const kind = kindFrom(p, r.label);
      if (!p.text && p.topic && kind === 'general') {
        const about = String(p.topic).trim().slice(0, 100);
        return { ask: { slot: 'text', question: `What should the message about ${about} say? I'll send your words as they are.` } };
      }
      const details = await mapLimit(unique, 5, async (m) => {
        const d = await memberDetail(ctx, m.id);
        const cur = targetMembership(d);
        return { id: d.member.id, name: d.member.name, active: d.member.active !== false, planName: cur?.planName || null, endDate: cur?.endDate || null, outstanding: d.outstanding || 0 };
      });
      const skipped = details.filter((m) => !m.active);
      const recipients = details.filter((m) => m.active).map((m) => ({ ...m, body: reminderText(kind, m, ctx.today, p.text ? String(p.text).trim() : null) }));
      if (!recipients.length) throw new ActionError('Everyone on that list is deactivated, so nobody would see a reminder.', { status: 422, code: 'no_recipients' });
      p.kind = kind;
      p.recipients = recipients;
      p.skipped = skipped.map((m) => m.name);
      const lines = [
        ['To', recipients.length <= 6 ? nameList(recipients.map((m) => m.name), 6) : `${plural(recipients.length, 'member')}: ${nameList(recipients.map((m) => m.name), 5)}`],
        ['Type', { renewal: 'Renewal reminder', payment: 'Payment reminder', general: 'Message' }[kind]],
        ['Example', recipients[0].body],
        ['Sent as', 'An in-app message and notification in their Barbell app. No SMS, WhatsApp or calls.'],
      ];
      const warnings = skipped.length ? [`Skipping ${nameList(p.skipped)} -- deactivated.`] : [];
      return { preview: { title: recipients.length > 1 ? `Send ${plural(recipients.length, 'reminder')}` : `Send a reminder to ${recipients[0].name}`, lines, warnings, recipients: recipients.map((m) => ({ id: m.id, name: m.name })) } };
    },
    async run(ctx, p) {
      const sent = [];
      const failed = [];
      const notSent = [];
      for (const [k, m] of p.recipients.entries()) {
        // The owner can stop a bulk send; check every few messages.
        if (k > 0 && k % 5 === 0 && ctx.stopRequested && await ctx.stopRequested()) { notSent.push(...p.recipients.slice(k).map((x) => x.name)); break; }
        const res = await ctx.call('POST', '/messages', { body: { client_id: m.id, type: 'message', body: m.body } });
        if (res.status === 201 && res.body?.id) sent.push({ id: res.body.id, memberId: m.id, name: m.name });
        else failed.push({ memberId: m.id, name: m.name, error: res.body?.error || `status ${res.status}` });
      }
      if (!sent.length) throw new ActionError(`No reminders could be sent: ${failed[0]?.error || 'unknown error'}.`, { status: 422, code: 'send_failed' });
      return { sent, failed, notSent };
    },
    async verify(ctx, p, r) {
      const ids = r.sent.map((s) => s.id);
      const marks = ids.map(() => '?').join(',');
      const row = await ctx.db.q1(`SELECT COUNT(*) AS n FROM messages WHERE org_id = ? AND id IN (${marks})`, [ctx.orgId, ...ids]);
      return { ok: Number(row?.n || 0) === ids.length };
    },
    summarize(ctx, p, r) {
      const what = { renewal: 'renewal reminder', payment: 'payment reminder', general: 'message' }[p.kind];
      const fail = r.failed.length ? ` ${plural(r.failed.length, 'could not be sent', 'could not be sent')}: ${nameList(r.failed.map((f) => f.name))}.` : '';
      const stopped = r.notSent?.length ? ` You stopped it before ${plural(r.notSent.length, 'member')} got one (${nameList(r.notSent, 3)}).` : '';
      return {
        text: `Sent a ${what} to ${r.sent.length === 1 ? r.sent[0].name : plural(r.sent.length, 'member')} in the app.${fail}${stopped}`,
        display: { type: 'done', items: [['Sent', String(r.sent.length)], ['Type', what], r.failed.length ? ['Failed', nameList(r.failed.map((f) => f.name))] : null, p.skipped?.length ? ['Skipped', nameList(p.skipped)] : null].filter(Boolean) },
        navigate: { page: 'messages' },
      };
    },
  },

  {
    id: 'followups.status',
    module: 'ai_communication',
    title: 'AI Communication campaigns',
    description: 'Which AI Communication campaigns (calls, SMS, WhatsApp follow-ups) are running or paused.',
    risk: 'L1',
    permissions: ['staff.manage'],
    slots: {},
    examples: ['are my call campaigns running', 'AI communication status'],
    async run(ctx) { return get(ctx, '/followups/rules'); },
    summarize(ctx, p, r) {
      const c = r.campaigns || [];
      const running = c.filter((x) => x.status === 'active');
      const paused = c.filter((x) => x.status !== 'active');
      return {
        text: c.length ? `${plural(running.length, 'campaign')} running${running.length ? ` (${nameList(running.map((x) => x.name))})` : ''}, ${paused.length} paused.` : 'No AI Communication campaigns are set up yet. Open AI Communication to create one.',
        display: { type: 'list', label: 'AI Communication campaigns', items: c.map((x) => ({ title: x.name, sub: `${x.status === 'active' ? 'Running' : 'Paused'}${x.schedule ? ` · ${typeof x.schedule === 'string' ? x.schedule : ''}` : ''}` })) },
        navigate: { page: 'communication' },
      };
    },
  },

  {
    id: 'followups.campaign',
    module: 'ai_communication',
    title: 'Pause or resume a campaign',
    description: 'Pause an AI Communication campaign, or resume one. Resuming starts automated calls or messages, so it is always confirmed.',
    risk: 'L2',
    riskFor: (p) => (p.status === 'active' ? 'L3' : 'L2'),
    confirm: true,
    permissions: ['staff.manage'],
    slots: {
      campaign: { type: 'campaign', required: true, ask: 'Which campaign?' },
      status: { type: 'enum', values: ['active', 'paused'], required: true, ask: 'Pause it or resume it?' },
    },
    examples: ['pause the renewal calls campaign', 'resume payment reminders'],
    describe: (p) => `${p.status === 'active' ? 'Resume' : 'Pause'} ${p.campaign?.name || 'the campaign'}`,
    async prepare(ctx, p) {
      const { campaigns = [] } = await get(ctx, '/followups/rules');
      if (!campaigns.length) throw new ActionError('There are no AI Communication campaigns yet.', { status: 422, code: 'no_campaigns' });
      if (!p.campaign?.id) {
        const out = pick(String(p.campaign?.name || ''), campaigns);
        if (!out.one) return { ask: { slot: 'campaign', question: 'Which campaign?', options: (out.many || campaigns).slice(0, 6).map((c) => ({ label: c.name, value: c.name })) } };
        p.campaign = { id: out.one.id, name: out.one.name, status: out.one.status };
      }
      if (!['active', 'paused'].includes(p.status)) return { ask: { slot: 'status', question: `Pause or resume ${p.campaign.name}?`, options: [{ label: 'Pause', value: 'paused' }, { label: 'Resume', value: 'active' }] } };
      if (p.campaign.status === p.status) throw new ActionError(`${p.campaign.name} is already ${p.status === 'active' ? 'running' : 'paused'}.`, { status: 409, code: 'no_change' });
      return { preview: { title: `${p.status === 'active' ? 'Resume' : 'Pause'} ${p.campaign.name}`, lines: [['Campaign', p.campaign.name], ['Effect', p.status === 'active' ? 'Automated calls or messages to members start again, within your calling hours and budget.' : 'Calls and messages still queued for today are skipped.']] } };
    },
    async run(ctx, p) { return send(ctx, 'POST', `/followups/rules/${encodeURIComponent(p.campaign.id)}/status`, { status: p.status }); },
    async verify(ctx, p) {
      const { campaigns = [] } = await get(ctx, '/followups/rules');
      return { ok: campaigns.find((c) => c.id === p.campaign.id)?.status === p.status };
    },
    summarize(ctx, p) {
      return { text: `${p.campaign.name} is ${p.status === 'active' ? 'running again' : 'paused'}.`, display: { type: 'done', items: [['Campaign', p.campaign.name], ['Status', p.status === 'active' ? 'Running' : 'Paused']] }, navigate: { page: 'communication' } };
    },
  },
];

