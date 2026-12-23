// Reminders and AI Communication.
//
// A reminder from Jarvis is an in-app message (POST /messages, the same
// route as the Messages inbox): it lands in the member's Barbell app and
// notification centre.
//
// A WhatsApp from Jarvis (messages.whatsapp) is written in each member's
// language by AI Communication (POST /followups/whatsapp/compose) and goes
// one of two ways: on the gym's WhatsApp line through the AI Communication
// engine -- approved template, the member's consent, capacity, delivery
// reports and STOP, exactly as a campaign -- or, where that isn't possible,
// as a link that opens the owner's own WhatsApp with the words filled in.
// Jarvis never places calls or SMS itself, and never says a message was
// sent when it was only written.
import { ActionError } from '../errors.js';
import { resolveMembers, pick } from '../resolve.js';
import { inr, plural, nameList, firstName, relDay } from '../text.js';
import { get, send, memberDetail, targetMembership } from './_util.js';
import { jarvisConfig } from '../config.js';
import { dayStartUtc } from '../../../utils/time.js';

export const MAX_RECIPIENTS = 50;
const KINDS = ['renewal', 'payment', 'general'];
// AI Communication's message purposes
export const WA_KINDS = ['membership_ending', 'payment_due', 'missed_visits', 'onboarding'];
const WA_WHAT = { membership_ending: 'plan-expiry reminder', payment_due: 'payment reminder', missed_visits: 'missed-visit message', onboarding: 'welcome message' };
const KIND_NAME = { membership_ending: 'membership ending', payment_due: 'payment', missed_visits: 'stopped coming', onboarding: 'new member' };
const WA_LANGS = ['en', 'hi', 'kn', 'ta', 'te', 'mr', 'bn', 'gu', 'ml', 'pa'];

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

/* "write yourself", "you decide", "khud likh do": the owner hands the
   writing to Jarvis. Found 2026-12-13 in the owner's own session -- the
   answer "write yourself" became the message ("write yourself" would have
   gone to Rahul). Jarvis writes only what it can write honestly: a fixed
   message for a missed-visit, payment, renewal, welcome or birthday note;
   anything else, it asks for the words. The words are on the card before
   anything is sent. */
export const OWN_DRAFT = /^(?:(?:ok|okay|just|please|jarvis|arre|yaar|no|nahi|so)[,\s]+)*(?:(?:you|u|aap|ap|tum|tu)\s+)?(?:(?:can|could|should|just|please|go ahead and)\s+)*(?:(?:write|draft|compose|frame|make|create|type)(?:\s+(?:it|one|something|that|the (?:message|text|words)|a (?:message|good one|nice one|short one)))?(?:\s+(?:yourself|your ?self|by yourself|on your own|for me|yourself only|whatever you (?:think|like|want)))?|(?:you\s+)?decide|(?:it'?s\s+)?up to you|your (?:choice|call|wish)|whatever you (?:think|like|want)(?: to (?:write|say))?|anything(?: (?:is fine|works|good|you like))?|(?:khud|apne aap|apne se|apni taraf se|aap hi|tum hi)\s+(?:likh|likho|likh do|likh dena|likh dijiye|bana do|banao|dekh lo)|(?:likh|likho|likh do)\s+(?:khud|do|dena|na)|kuch bhi(?:\s+likh do)?)[.!\s]*$/i;
const ABOUT_ONLY = /^(?:(?:it'?s|its|it is|the message is|that'?s)\s+)?(?:about|regarding|re)\s+(.{3,100}?)[.!\s]*$/i;
const DRAFTS = [
  [/\b(?:not (?:been )?(?:coming|come|came|showing up|attending|visiting|regular)|isn'?t coming|hasn'?t (?:come|been)|haven'?t (?:seen|come)|absent|absence|missing|miss(?:ed|es|ing)?|stopped coming|nahi aa\w*|gayab|irregular|skipp\w*|inactive|away|where (?:he|she) (?:is|has been))\b/i,
    { text: "Hi {name}, we haven't seen you at the gym for a while -- is everything okay? We'd love to have you back. Reply here if there's anything we can do to help." }],
  [/\b(?:pay|paid|payment|dues?|fees?|owe\w*|balance|pending|outstanding|paise|baaki|baki)\b/i, { kind: 'payment' }],
  [/\b(?:renew\w*|expir\w*|ending|ends|end date|membership|subscription|plan|khatam|khatm|validity)\b/i, { kind: 'renewal' }],
  [/\b(?:welcome|joined|joining|new member|swagat)\b/i, { text: "Welcome to the gym, {name}! We're glad you joined -- message us here any time you need help." }],
  [/\b(?:birthday|bday|janamdin|janmdin)\b/i, { text: 'Happy birthday, {name}! Wishing you a great year ahead from all of us at the gym.' }],
];
export const draftFor = (topic) => (DRAFTS.find(([re]) => re.test(String(topic || ''))) || [])[1] || null;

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
      // "it's about his missed classes": what it is about, for Jarvis to write
      const aboutOnly = p.text && !p.topic ? String(p.text).trim().match(ABOUT_ONLY) : null;
      if (aboutOnly) { p.topic = aboutOnly[1]; p.text = 'write it'; }
      if (p.text && OWN_DRAFT.test(String(p.text).trim())) {
        const d = draftFor(p.topic);
        if (!d && p.topic) return { ask: { slot: 'text', question: `I write messages myself only about missed visits, a payment, a renewal, a welcome or a birthday. What should the message about ${String(p.topic).trim().slice(0, 100)} say? I'll send your words as they are.` } };
        if (!d) return { ask: { slot: 'topic', question: "Sure -- what's it about? I can write one about missed visits, a payment, a renewal, a welcome or a birthday." } };
        p.text = d.text || null;
        if (d.kind) p.kind = d.kind; else if (!KINDS.includes(p.kind)) p.kind = 'general';
        p.drafted = true;
      }
      const kind = kindFrom(p, r.label);
      if (!p.text && !p.topic && p.ownWords && kind === 'general') {
        const who = unique.length === 1 ? firstName(unique[0].name) : 'them';
        return { ask: { slot: 'text', question: `What should the message to ${who} say? I'll send your words as they are -- or tell me what it's about and I'll write it.` } };
      }
      if (!p.text && p.topic && kind === 'general') {
        const about = String(p.topic).trim().slice(0, 100);
        return { ask: { slot: 'text', question: draftFor(p.topic)
          ? `What should the message about ${about} say? I'll send your words as they are -- or say "you write it" and I'll write one.`
          : `What should the message about ${about} say? I'll send your words as they are.` } };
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
        [p.drafted ? 'Written by Jarvis' : 'Example', recipients[0].body],
        ['Sent as', 'An in-app message and notification in their Barbell app. No SMS, WhatsApp or calls.'],
      ];
      const warnings = skipped.length ? [`Skipping ${nameList(p.skipped)} -- deactivated.`] : [];
      const noun = kind === 'general' ? 'message' : 'reminder';
      // the owner's words, or the ones Jarvis wrote, are read back before
      // anything is sent -- in Jarvis mode the card may not be looked at
      const body = recipients[0].body;
      const say = recipients.length === 1 && (p.text || p.drafted) && body.length <= 300 ? `${p.drafted ? "Here's what I wrote" : 'Sending'} to ${recipients[0].name}: “${body.replace(/[.!?]+$/, '')}”` : undefined;
      return { preview: { title: recipients.length > 1 ? `Send ${plural(recipients.length, noun)}` : `Send a ${noun} to ${recipients[0].name}`, ...(say ? { say } : {}), lines, warnings, recipients: recipients.map((m) => ({ id: m.id, name: m.name })) } };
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
    id: 'messages.whatsapp',
    module: 'messages',
    title: 'Send a WhatsApp message',
    description: "Write a WhatsApp message to members in each member's own language -- a plan-expiry, payment, missed-visit or welcome reminder, or the owner's own words -- and send it on the gym's WhatsApp line when that is set up, else open the owner's WhatsApp with it ready to send.",
    risk: 'L2',
    // only the gym's line sends anything; a link just opens the owner's WhatsApp
    riskFor: (p) => (!p.recipients?.some((m) => m.auto) ? 'L1' : p.recipients.length > 1 ? 'L3' : 'L2'),
    // a link sends nothing -- the owner's tap on Send in WhatsApp is the confirmation
    confirm: (p) => !!p.recipients?.some((m) => m.auto),
    permissions: ['members.view'],
    slots: {
      members: { type: 'members', required: true, ask: 'Who should get the WhatsApp?' },
      kind: { type: 'enum', values: WA_KINDS },
      text: { type: 'text' },
      // "whatsapp them about the new batch timings": Jarvis asks for the words
      topic: { type: 'text' },
      language: { type: 'enum', values: WA_LANGS },
    },
    examples: ['remind rahul about his plan expiry on whatsapp', 'whatsapp priya about her pending payment', 'rahul ko whatsapp pe payment reminder bhejo'],
    describe: (p) => `WhatsApp ${p.members?.names ? nameList(p.members.names) : 'them'}${p.kind ? ` a ${WA_WHAT[p.kind]}` : ''}`,
    async prepare(ctx, p) {
      const r = await resolveMembers(ctx, p.members || {});
      if (r.ask) return { ask: { slot: 'members', ...r.ask } };
      const unique = [...new Map(r.members.map((m) => [m.id, m])).values()];
      if (!unique.length) throw new ActionError('There is nobody on that list to message.', { status: 422, code: 'no_recipients' });
      if (unique.length > MAX_RECIPIENTS) throw new ActionError(`That is ${unique.length} members. I send at most ${MAX_RECIPIENTS} WhatsApps at once -- narrow the list first.`, { status: 422, code: 'too_many_recipients' });
      const kind = WA_KINDS.includes(p.kind) ? p.kind : null;
      if (!p.text && !kind && p.topic) return { ask: { slot: 'text', question: `What should the WhatsApp about ${String(p.topic).trim().slice(0, 100)} say? I'll send your words.` } };
      const c = await send(ctx, 'POST', '/followups/whatsapp/compose', { client_ids: unique.map((m) => m.id), kind, text: p.text ? String(p.text).trim() : null, language: WA_LANGS.includes(p.language) ? p.language : null });
      const msgs = c.messages || [];
      const ready = msgs.filter((m) => !m.blocked && m.text);
      const blocked = msgs.filter((m) => m.blocked);
      if (!ready.length) {
        // nothing true to remind them of: ask for the words, never make some up
        if (!p.text && blocked.every((m) => /^nothing to say/.test(m.blocked))) return { ask: { slot: 'text', question: `What should the WhatsApp to ${nameList(blocked.map((m) => firstName(m.name)), 3)} say? I'll send your words.` } };
        // say how to fix it: a number on the member's profile is all it takes
        const noPhone = blocked.length === 1 && /no mobile number/.test(blocked[0].blocked);
        throw new ActionError(noPhone
          ? `I can't WhatsApp ${firstName(blocked[0].name)}: there's no mobile number on their profile. Add it there and ask me again -- the in-app message still works.`
          : `I can't WhatsApp ${nameList(blocked.map((m) => `${firstName(m.name)} (${m.blocked})`), 3)}.`, { status: 422, code: 'no_recipients' });
      }
      p.recipients = ready.map((m) => ({ id: m.id, name: m.name, kind: m.kind, language: m.language, languageName: m.languageName, text: m.text, link: m.link, auto: !!m.canSend, why: m.why }));
      p.blocked = blocked.map((m) => ({ name: m.name, why: m.blocked }));
      p.mode = c.mode;
      const auto = p.recipients.filter((m) => m.auto);
      const langs = [...new Set(p.recipients.map((m) => m.languageName))];
      const kinds = [...new Set(p.recipients.map((m) => m.kind).filter(Boolean))];
      const how = auto.length === p.recipients.length
        ? `On the gym's WhatsApp line${c.mode === 'test' ? ' (test mode: simulated, nothing really goes out)' : ''}.`
        : auto.length
          ? `${plural(auto.length, 'member')} on the gym's WhatsApp line; the rest open your WhatsApp to send.`
          : 'Opens your WhatsApp with the message ready -- you tap Send.';
      const lines = [
        ['To', p.recipients.length <= 6 ? nameList(p.recipients.map((m) => m.name), 6) : `${plural(p.recipients.length, 'member')}: ${nameList(p.recipients.map((m) => m.name), 5)}`],
        ['What', p.text ? 'Your message' : (kinds.length === 1 ? WA_WHAT[kinds[0]] : 'What each member needs to hear').replace(/^./, (x) => x.toUpperCase())],
        ['Language', langs.join(', ')],
        ['Message', p.recipients[0].text],
        ['Sent', how],
      ];
      const warnings = [
        ...p.blocked.map((b) => `Not ${firstName(b.name)}: ${b.why}.`),
        ...(auto.length < p.recipients.length && p.recipients.find((m) => !m.auto)?.why ? [`Not from the gym's line: ${p.recipients.find((m) => !m.auto).why}.`] : []),
      ];
      return { preview: { title: p.recipients.length > 1 ? `WhatsApp ${plural(p.recipients.length, 'member')}` : `WhatsApp ${p.recipients[0].name}`, lines, warnings, recipients: p.recipients.map((m) => ({ id: m.id, name: m.name })) } };
    },
    async run(ctx, p) {
      const sent = [];
      const failed = [];
      const links = [];
      const notSent = [];
      for (const [k, m] of p.recipients.entries()) {
        if (!m.auto) { links.push({ id: m.id, name: m.name, url: m.link, language: m.languageName }); continue; }
        if (k > 0 && k % 5 === 0 && ctx.stopRequested && await ctx.stopRequested()) { notSent.push(...p.recipients.slice(k).filter((x) => x.auto).map((x) => x.name)); break; }
        const res = await ctx.call('POST', '/followups/whatsapp/send', { body: { client_id: m.id, kind: m.kind, language: m.language } });
        const job = res.body?.job;
        if (res.status === 200 && job && ['sent', 'delivered', 'read'].includes(job.status)) sent.push({ id: job.id, memberId: m.id, name: m.name, language: m.languageName, simulated: !!job.simulated });
        else {
          // couldn't go on the gym's line: the owner can still send it themselves
          failed.push({ memberId: m.id, name: m.name, error: job?.error || res.body?.error || `status ${res.status}` });
          if (m.link) links.push({ id: m.id, name: m.name, url: m.link, language: m.languageName });
        }
      }
      return { sent, failed, links, notSent };
    },
    async verify(ctx, p, r) {
      if (!r.sent.length) return { ok: true };
      const ids = r.sent.map((s) => s.id);
      const row = await ctx.db.q1(`SELECT COUNT(*) AS n FROM followup_jobs WHERE org_id = ? AND channel = 'whatsapp' AND status IN ('sent','delivered','read') AND id IN (${ids.map(() => '?').join(',')})`, [ctx.orgId, ...ids]);
      return { ok: Number(row?.n || 0) === ids.length };
    },
    summarize(ctx, p, r) {
      const kinds = [...new Set(p.recipients.map((m) => m.kind).filter(Boolean))];
      const what = p.text ? 'message' : kinds.length === 1 ? WA_WHAT[kinds[0]] : 'message';
      const langs = [...new Set(p.recipients.map((m) => m.languageName))];
      const inLang = langs.length === 1 ? `, in ${langs[0]}` : '';
      const who = (list) => (list.length === 1 ? firstName(list[0].name) : plural(list.length, 'member'));
      const parts = [];
      const real = r.sent.filter((s) => !s.simulated);
      const sim = r.sent.filter((s) => s.simulated);
      if (real.length) parts.push(`Done. Sent ${who(real)} a ${what} on WhatsApp${inLang}.`);
      if (sim.length) parts.push(`Test mode: the WhatsApp to ${who(sim)} was simulated, not really sent.`);
      if (r.links.length) {
        const tap = r.links.length === 1 ? 'Tap Send on WhatsApp to send it from your phone.' : 'Tap Send on WhatsApp for each one to send it from your phone.';
        parts.push(real.length || sim.length
          ? `${who(r.links)}'s ${r.links.length === 1 ? 'is' : 'are'} ready too. ${tap}`
          : `Ready. I've written ${who(r.links)}${r.links.length === 1 ? "'s" : "'"} ${what}${inLang}. ${tap}`);
      }
      if (r.failed.length) parts.push(`${nameList(r.failed.map((f) => firstName(f.name)), 3)} couldn't get it from the gym's line (${r.failed[0].error}).`);
      if (r.notSent?.length) parts.push(`You stopped it before ${plural(r.notSent.length, 'member')} got one.`);
      if (p.blocked?.length) parts.push(`Not ${nameList(p.blocked.map((b) => firstName(b.name)), 3)}: ${p.blocked[0].why}.`);
      return {
        text: parts.join(' '),
        display: { type: 'whatsapp', sent: r.sent.map((s) => ({ name: s.name, simulated: s.simulated })), links: r.links, message: p.recipients[0]?.text || null, language: langs.join(', '), lang: new Set(p.recipients.map((m) => m.language)).size === 1 ? p.recipients[0].language : undefined },
      };
    },
  },

  {
    id: 'followups.status',
    module: 'ai_communication',
    title: 'AI reminders running',
    description: 'Which automatic reminders to members (AI calls, SMS, WhatsApp) are running or paused, each by name.',
    risk: 'L1',
    permissions: ['staff.manage'],
    slots: {},
    examples: ['are my call campaigns running', 'which AI reminders are on'],
    async run(ctx) { return get(ctx, '/followups/rules'); },
    summarize(ctx, p, r) {
      const c = r.campaigns || [];
      const running = c.filter((x) => x.status === 'active');
      const paused = c.filter((x) => x.status !== 'active');
      return {
        text: c.length ? `${plural(running.length, 'reminder')} running${running.length ? ` (${nameList(running.map((x) => x.name))})` : ''}, ${paused.length} paused.` : 'No AI reminders are set up yet. Turn one on from the AI reminders page.',
        display: { type: 'list', label: 'AI reminders', items: c.map((x) => ({ title: x.name, sub: `${x.status === 'active' ? 'Running' : 'Paused'}${x.schedule ? ` · ${typeof x.schedule === 'string' ? x.schedule : ''}` : ''}` })) },
        navigate: { page: 'communication' },
      };
    },
  },

  {
    id: 'followups.campaign',
    module: 'ai_communication',
    title: 'Pause or resume a reminder',
    description: 'Pause one automatic reminder (also called a campaign), or resume it: membership ending, payment pending, stopped coming, or new member. Resuming starts automated calls or messages, so it is always confirmed. All of them at once: followups.power.',
    risk: 'L2',
    riskFor: (p) => (p.status === 'active' ? 'L3' : 'L2'),
    confirm: true,
    permissions: ['staff.manage'],
    slots: {
      campaign: { type: 'campaign', required: true, ask: 'Which reminder?' },
      kind: { type: 'enum', values: WA_KINDS },
      status: { type: 'enum', values: ['active', 'paused'], required: true, ask: 'Pause it or resume it?' },
    },
    examples: ['pause the renewal calls campaign', 'turn off the fee reminder', 'resume payment reminders'],
    describe: (p) => `${p.status === 'active' ? 'Resume' : 'Pause'} ${p.campaign?.name || 'the reminder'}`,
    async prepare(ctx, p) {
      const { campaigns = [] } = await get(ctx, '/followups/rules');
      if (!campaigns.length) throw new ActionError('No AI reminders are set up yet. The AI reminders page starts one with a single switch.', { status: 422, code: 'no_campaigns' });
      if (!p.campaign?.id) {
        // "the fee reminder": the one about payments, whatever it is called
        const ofKind = WA_KINDS.includes(p.kind) ? campaigns.filter((c) => c.kind === p.kind) : null;
        const named = pick(String(p.campaign?.name || ''), campaigns);
        if (ofKind && !ofKind.length && !named.one) throw new ActionError(`There is no ${KIND_NAME[p.kind]} reminder yet. Switch it on once on the AI reminders page, and I can pause and resume it after that.`, { status: 422, code: 'no_such_reminder' });
        const out = named.one || !ofKind ? named : ofKind.length === 1 ? { one: ofKind[0] } : { many: ofKind };
        if (!out.one) return { ask: { slot: 'campaign', question: 'Which reminder?', options: (out.many || campaigns).slice(0, 6).map((c) => ({ label: c.name, value: c.name })) } };
        p.campaign = { id: out.one.id, name: out.one.name, status: out.one.status };
      }
      if (!['active', 'paused'].includes(p.status)) return { ask: { slot: 'status', question: `Pause or resume ${p.campaign.name}?`, options: [{ label: 'Pause', value: 'paused' }, { label: 'Resume', value: 'active' }] } };
      if (p.campaign.status === p.status) throw new ActionError(`${p.campaign.name} is already ${p.status === 'active' ? 'running' : 'paused'}.`, { status: 409, code: 'no_change' });
      return { preview: { title: `${p.status === 'active' ? 'Resume' : 'Pause'} ${p.campaign.name}`, lines: [['Reminder', p.campaign.name], ['Effect', p.status === 'active' ? 'Automated calls or messages to members start again, within your calling hours and budget.' : 'Calls and messages still queued for today are skipped.']] } };
    },
    async run(ctx, p) { return send(ctx, 'POST', `/followups/rules/${encodeURIComponent(p.campaign.id)}/status`, { status: p.status }); },
    async verify(ctx, p) {
      const { campaigns = [] } = await get(ctx, '/followups/rules');
      return { ok: campaigns.find((c) => c.id === p.campaign.id)?.status === p.status };
    },
    summarize(ctx, p) {
      return { text: `${p.campaign.name} is ${p.status === 'active' ? 'running again' : 'paused'}.`, display: { type: 'done', items: [['Reminder', p.campaign.name], ['Status', p.status === 'active' ? 'Running' : 'Paused']] }, navigate: { page: 'communication' } };
    },
  },
];

