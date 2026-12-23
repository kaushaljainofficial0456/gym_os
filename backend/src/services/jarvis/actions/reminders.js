// AI reminders, the page: the on/off switch, who asked to talk to a person,
// and what is left to call and message with. One reminder at a time (pause,
// resume, what is running) is in messages.js. Everything goes through the
// page's own routes (routes/followups.js), so its setup, consent and
// calling-hours rules are the only ones.
import { ActionError } from '../errors.js';
import { pick } from '../resolve.js';
import { plural, nameList, relDay } from '../text.js';
import { get, send } from './_util.js';
import { dayKey } from '../../../utils/time.js';

const PAGE = { page: 'communication', params: {} };
const DAY = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
/** '1111110' (Monday first) -> 'Monday to Saturday'. */
function daysText(mask) {
  const on = [...String(mask || '1111111')].map((c, i) => (c === '1' ? i : -1)).filter((i) => i >= 0);
  if (on.length === 7) return 'every day';
  if (!on.length) return 'on no day';
  const run = on.length > 2 && on.every((d, i) => i === 0 || d === on[i - 1] + 1);
  return run ? `${DAY[on[0]]} to ${DAY[on[on.length - 1]]}` : nameList(on.map((d) => DAY[d]), 7);
}
function clock(hhmm) {
  const [h, m] = String(hhmm || '').split(':').map(Number);
  return Number.isFinite(h) ? `${h % 12 || 12}${m ? `:${String(m).padStart(2, '0')}` : ''} ${h < 12 ? 'am' : 'pm'}` : '';
}
/** Call minutes, WhatsApp and SMS left, from the balance's own units. */
function left(wallet = {}) {
  const n = { call: 0, whatsapp: 0, sms: 0 };
  for (const [unit, v] of Object.entries(wallet)) {
    const product = unit.split(':')[0];
    const k = product === 'voice' || product === 'agent' ? 'call' : product;
    if (k in n) n[k] += Math.max(0, Number(v) || 0);
  }
  return n;
}
const setUp = (o) => !!o.settings?.compliance?.accepted_terms && Math.max(o.reach?.call || 0, o.reach?.sms || 0, o.reach?.whatsapp || 0) > 0;
const NOT_SET_UP = 'AI reminders need their short set-up first: three steps on the AI reminders page, including which members agreed to be contacted.';

export default [
  {
    id: 'followups.power',
    module: 'ai_communication',
    title: 'Turn AI reminders on or off',
    description: 'The main switch for all automatic reminders to members (AI calls, WhatsApp, SMS). Turning them on contacts members, so it is always confirmed. One reminder only: followups.campaign.',
    risk: 'L2',
    riskFor: (p) => (p.on === false ? 'L2' : 'L3'),
    confirm: true,
    permissions: ['staff.manage'],
    routes: ['GET /followups/overview', 'PUT /followups/settings'],
    nav: 'communication',
    output: 'done',
    slots: { on: { type: 'bool', required: true, ask: 'Turn AI reminders on or off?' } },
    examples: ['turn on AI reminders', 'switch off all automatic reminders'],
    describe: (p) => `Turn AI reminders ${p.on ? 'on' : 'off'}`,
    async prepare(ctx, p) {
      if (typeof p.on !== 'boolean') return { ask: { slot: 'on', question: 'Turn AI reminders on or off?', options: [{ label: 'On', value: 'yes' }, { label: 'Off', value: 'no' }] } };
      const o = await get(ctx, '/followups/overview');
      if (!!o.settings.enabled === p.on) throw new ActionError(`AI reminders are already ${p.on ? 'on' : 'off'}.`, { status: 409, code: 'no_change' });
      if (p.on && !setUp(o)) throw new ActionError(NOT_SET_UP, { status: 422, code: 'setup_needed' });
      const active = (o.campaigns || []).filter((c) => c.status === 'active');
      return { preview: {
        title: `Turn AI reminders ${p.on ? 'on' : 'off'}`,
        lines: p.on
          ? [['Reminders', active.length ? nameList(active.map((c) => c.name), 5) : 'None is switched on yet'], ['When', `${daysText(o.settings.days_mask)}, ${clock(o.settings.window_start)} to ${clock(o.settings.window_end)}`], ['Who', `Only the members who agreed, ${Math.max(o.reach.call, o.reach.sms, o.reach.whatsapp)} of ${o.reach.total}`]]
          : [['Effect', 'Nobody is called or messaged automatically until you turn them on again.']],
      } };
    },
    async run(ctx, p) { return send(ctx, 'PUT', '/followups/settings', { enabled: p.on }); },
    async verify(ctx, p) { return { ok: !!(await get(ctx, '/followups/settings')).settings.enabled === p.on }; },
    summarize(ctx, p) { return { text: `AI reminders are ${p.on ? 'on' : 'off'}.`, display: { type: 'done', items: [['AI reminders', p.on ? 'On' : 'Off']] }, navigate: PAGE }; },
  },

  {
    id: 'followups.overview',
    module: 'ai_communication',
    title: 'AI reminders today',
    description: 'Whether AI reminders are on, the hours members are contacted, what went out today, the call minutes and messages left, and how many members can be contacted.',
    risk: 'L1',
    permissions: ['staff.manage'],
    routes: ['GET /followups/overview'],
    nav: 'communication',
    output: 'answer',
    slots: { about: { type: 'enum', values: ['balance', 'hours', 'reach', 'today'] } },
    examples: ['how many call minutes are left', 'what are the calling hours for AI reminders', 'how many members can be contacted', 'did any AI calls go out today'],
    // The page's own look-up, so it does what opening the page does: a gym's
    // one-time trial units are added the first time, and a test server plays a
    // simulated round. It never sends anything from a live server.
    async run(ctx) { return get(ctx, '/followups/overview'); },
    summarize(ctx, p, o) {
      const s = o.settings; const t = o.today; const bal = left(o.wallet);
      const have = [bal.call ? plural(bal.call, 'call minute') : '', bal.whatsapp ? `${bal.whatsapp} WhatsApp` : '', bal.sms ? `${bal.sms} SMS` : ''].filter(Boolean);
      const most = Math.max(o.reach.call, o.reach.sms, o.reach.whatsapp);
      const say = {
        balance: have.length ? `You have ${nameList(have, 3)} left. They never expire.` : 'Your AI reminders balance is empty. Top it up on the AI reminders page, under Balance.',
        hours: `Members are contacted ${daysText(s.days_mask)}, ${clock(s.window_start)} to ${clock(s.window_end)}.`,
        reach: `${most} of ${plural(o.reach.total, 'member')} can be contacted${most < o.reach.total ? `. The rest haven't agreed, opted out, or have no phone number` : ''}.`,
        today: t.calls + t.messages > 0 ? `Today: ${[t.calls ? `${plural(t.calls, 'call')}, ${t.connected} answered` : '', t.messages ? plural(t.messages, 'message') : ''].filter(Boolean).join(', and ')}.` : 'No AI calls or messages have gone out today.',
      };
      const status = s.enabled ? 'AI reminders are on.' : 'AI reminders are off, so nobody is contacted automatically.';
      const waiting = o.callbacks_open ? ` ${plural(o.callbacks_open, 'member wants', 'members want')} to talk to you.` : '';
      return {
        text: p.about ? say[p.about] : setUp(o) ? `${status} ${s.enabled ? `${say.today} ` : ''}${say.balance}${waiting}` : NOT_SET_UP,
        display: { type: 'done', items: [['AI reminders', setUp(o) ? (s.enabled ? 'On' : 'Off') : 'Not set up'], ['Hours', `${daysText(s.days_mask)}, ${clock(s.window_start)} to ${clock(s.window_end)}`], ['Left', have.join(' · ') || 'Nothing'], ['Can be contacted', `${most} of ${o.reach.total}`]] },
        navigate: PAGE,
      };
    },
  },

  {
    id: 'followups.callbacks',
    module: 'ai_communication',
    title: 'Members who want to talk to you',
    description: 'Members who asked, on an AI call or WhatsApp, to talk to a person, and have not been called back yet.',
    risk: 'L1',
    permissions: ['staff.manage'],
    routes: ['GET /followups/callbacks'],
    nav: 'communication',
    output: 'list',
    slots: {},
    examples: ['who wants to talk to me', 'who asked for a call back'],
    async run(ctx) { return get(ctx, '/followups/callbacks'); },
    summarize(ctx, p, r) {
      const rows = r.callbacks || [];
      if (!rows.length) return { text: 'Nobody is waiting for a call back.', navigate: PAGE };
      return {
        text: `${plural(rows.length, 'member wants', 'members want')} to talk to you: ${nameList(rows.map((c) => c.member_name), 4)}.`,
        display: { type: 'list', label: 'Want to talk to you', items: rows.slice(0, 30).map((c) => ({ id: c.client_id, title: c.member_name, sub: [c.reason || 'Asked for a call', c.phone, c.created_at ? relDay(dayKey(new Date(c.created_at), ctx.tz), ctx.today) : null].filter(Boolean).join(' · ') })) },
        list: { kind: 'members', label: 'members who want to talk to you', items: rows.map((c) => ({ id: c.client_id, name: c.member_name })) },
        navigate: { page: 'communication', params: { tab: 'callbacks' } },
      };
    },
  },

  {
    id: 'followups.callback_done',
    module: 'ai_communication',
    title: 'Mark a call back done',
    description: 'You have talked to a member who asked for a call back: take them off the "Want to talk to you" list. Their automatic reminders carry on.',
    risk: 'L2',
    permissions: ['staff.manage'],
    routes: ['GET /followups/callbacks', 'PUT /followups/callbacks/:id'],
    nav: 'communication',
    output: 'done',
    slots: { member: { type: 'name' } },
    examples: ["mark Rahul's call back done", 'I have called Priya back'],
    describe: (p) => `Mark ${p.member?.name || p.member || 'the'} call back done`,
    async prepare(ctx, p) {
      if (p.callback?.id) return {};
      const { callbacks = [] } = await get(ctx, '/followups/callbacks');
      if (!callbacks.length) throw new ActionError('Nobody is waiting for a call back.', { status: 409, code: 'no_callbacks' });
      const said = String(p.member?.name || p.member || '').trim();
      const rows = callbacks.map((c) => ({ id: c.id, name: c.member_name }));
      const out = said ? pick(said, rows) : rows.length === 1 ? { one: rows[0] } : {};
      if (!out.one) {
        if (said && !out.many?.length) throw new ActionError(`${said} isn't waiting for a call back. ${nameList(rows.map((x) => x.name), 4)} ${rows.length === 1 ? 'is' : 'are'}.`, { status: 422, code: 'not_waiting' });
        return { ask: { slot: 'member', question: 'Whose call back is done?', options: (out.many || rows).slice(0, 6).map((x) => ({ label: x.name, value: x.name })) } };
      }
      p.callback = { id: out.one.id, name: out.one.name };
      return { preview: { title: `${out.one.name}'s call back is done`, lines: [['Member', out.one.name], ['Effect', 'Comes off the list of people waiting to talk to you']] } };
    },
    async run(ctx, p) { return send(ctx, 'PUT', `/followups/callbacks/${encodeURIComponent(p.callback.id)}`, { status: 'completed' }); },
    async verify(ctx, p) { return { ok: !(await get(ctx, '/followups/callbacks')).callbacks.some((c) => c.id === p.callback.id) }; },
    summarize(ctx, p) { return { text: `Done. ${p.callback.name} is off the call back list.`, display: { type: 'done', items: [['Member', p.callback.name], ['Call back', 'Done']] }, navigate: PAGE }; },
  },
];
