// Plans, gym settings, staff, enquiries, navigation and "what can you do".
import { ActionError } from '../errors.js';
import { resolvePlan } from '../resolve.js';
import { inr, plural, nameList, dayText } from '../text.js';
import { NAV_PAGES, navPage, cleanNavParams } from '../nav.js';
import { get, send } from './_util.js';
import { colourName, pairName } from '../colours.js';

const POLICY_WORDS = {
  ON_CREATE: 'as soon as they are created',
  ON_ANY_PAYMENT: 'once any payment comes in',
  ON_FULL_PAYMENT: 'only when fully paid',
};
const PHONE_RE = /^[+\d][\d\s-]{6,19}$/;

export default [
  {
    id: 'plans.list',
    module: 'plans',
    title: 'Membership plans',
    description: 'The plans you sell, with price and length.',
    risk: 'L1',
    permissions: ['members.view'],
    slots: {},
    examples: ['what plans do we have', 'show membership prices'],
    async run(ctx) { return get(ctx, '/manager/plans'); },
    summarize(ctx, p, r) {
      const plans = r.plans || [];
      return {
        text: plans.length ? `${plural(plans.length, 'plan')}: ${nameList(plans.map((x) => `${x.name} ${inr(x.price)}`), 6)}.` : 'No plans yet. Create one in the Manager Portal → Plans.',
        display: { type: 'list', label: 'Plans', items: plans.map((x) => ({ title: `${x.name} · ${inr(x.price)}`, sub: x.durationLabel })) },
        navigate: { page: 'plans' },
      };
    },
  },

  {
    id: 'plans.set_price',
    module: 'plans',
    title: 'Change a plan price',
    description: 'Change what a plan costs from now on. Memberships already sold keep their price.',
    risk: 'L3',
    permissions: ['plans.manage'],
    slots: {
      plan: { type: 'plan', required: true, ask: 'Which plan?' },
      amount: { type: 'amount', required: true, ask: 'What should the new price be?' },
    },
    examples: ['change the quarterly plan price to 4500'],
    describe: (p) => `Set ${p.plan?.name || 'the plan'} to ${p.amount ? inr(p.amount) : 'a new price'}`,
    async prepare(ctx, p) {
      if (!p.plan?.id) {
        const r = await resolvePlan(ctx, p.plan || {});
        if (r.ask) return { ask: { slot: 'plan', ...r.ask } };
        p.plan = { id: r.plan.id, name: r.plan.name, price: r.plan.price };
      }
      const amount = Number(p.amount);
      if (!(amount > 0)) return { ask: { slot: 'amount', question: `What should ${p.plan.name} cost from now on?` } };
      if (amount > 10_000_000) throw new ActionError('That price is too large.', { status: 422, code: 'too_large' });
      if (Math.round(amount * 100) === Math.round(Number(p.plan.price) * 100)) throw new ActionError(`${p.plan.name} already costs ${inr(amount)}.`, { status: 409, code: 'no_change' });
      p.amount = amount;
      return { preview: { title: `Change ${p.plan.name} price`, lines: [['Plan', p.plan.name], ['Price', `${inr(p.plan.price)} → ${inr(amount)}`], ['Applies to', 'Memberships sold from now on. Existing members keep their price.']] } };
    },
    async run(ctx, p) { return send(ctx, 'PATCH', `/manager/plans/${encodeURIComponent(p.plan.id)}`, { price: p.amount }, 'The price could not be changed.'); },
    async verify(ctx, p) {
      const { plans = [] } = await get(ctx, '/manager/plans');
      return { ok: Math.round(Number(plans.find((x) => x.id === p.plan.id)?.price) * 100) === Math.round(p.amount * 100) };
    },
    summarize(ctx, p) {
      return { text: `${p.plan.name} now costs ${inr(p.amount)} for new sales. Existing memberships are unchanged.`, display: { type: 'done', items: [['Plan', p.plan.name], ['New price', inr(p.amount)]] }, navigate: { page: 'plans' } };
    },
  },

  {
    id: 'settings.read',
    module: 'settings',
    title: 'Membership settings',
    description: 'When a new membership becomes active (on creation, on any payment, or when fully paid).',
    risk: 'L1',
    permissions: ['dashboard.view'],
    slots: {},
    examples: ['what is my activation policy', 'when do memberships activate'],
    async run(ctx) { return get(ctx, '/manager/settings'); },
    summarize(ctx, p, r) {
      return { text: `New memberships become active ${POLICY_WORDS[r.activationPolicy] || r.activationPolicy}.`, display: { type: 'metric', label: 'Membership activation', value: POLICY_WORDS[r.activationPolicy] || r.activationPolicy }, navigate: { page: 'portal_settings' } };
    },
  },

  {
    id: 'settings.activation_policy',
    module: 'settings',
    title: 'Change when memberships activate',
    description: 'Set whether a new membership is active on creation, after any payment, or only when fully paid.',
    risk: 'L3',
    permissions: ['staff.manage'],
    slots: { policy: { type: 'enum', values: Object.keys(POLICY_WORDS), required: true, ask: 'When should new memberships become active?' } },
    examples: ['only activate memberships when fully paid'],
    describe: (p) => `Activate memberships ${POLICY_WORDS[p.policy] || '…'}`,
    async prepare(ctx, p) {
      if (!POLICY_WORDS[p.policy]) return { ask: { slot: 'policy', question: 'When should new memberships become active?', options: Object.entries(POLICY_WORDS).map(([value, label]) => ({ label: label.replace(/^./, (x) => x.toUpperCase()), value })) } };
      const cur = await get(ctx, '/manager/settings');
      if (cur.activationPolicy === p.policy) throw new ActionError(`Memberships already activate ${POLICY_WORDS[p.policy]}.`, { status: 409, code: 'no_change' });
      p.previous = cur.activationPolicy;
      return { preview: { title: 'Change membership activation', lines: [['Now', `Active ${POLICY_WORDS[cur.activationPolicy] || cur.activationPolicy}`], ['After', `Active ${POLICY_WORDS[p.policy]}`], ['Applies to', 'Memberships sold from now on.']] } };
    },
    async run(ctx, p) { return send(ctx, 'PUT', '/manager/settings', { activationPolicy: p.policy }); },
    async verify(ctx, p) { return { ok: (await get(ctx, '/manager/settings')).activationPolicy === p.policy }; },
    summarize(ctx, p) {
      return { text: `New memberships now become active ${POLICY_WORDS[p.policy]}.`, display: { type: 'done', items: [['Activation', POLICY_WORDS[p.policy]]] }, navigate: { page: 'portal_settings' } };
    },
  },

  /*
   * "change the theme of the gym to royal and white", "make the app black
   * and yellow", "reset my gym's colours": the gym's two brand colours,
   * through the same owner-only route as Settings > Branding. Members see
   * them in their app, so it waits for Confirm. The logo needs a picture:
   * that stays on the Branding page.
   */
  {
    id: 'settings.branding',
    module: 'settings',
    title: "Change your gym's colours",
    description: "Set the gym's two brand colours (the theme members see in their app), or go back to the Barbell look.",
    risk: 'L2',
    confirm: true,
    permissions: ['staff.manage'],
    slots: {
      colours: { type: 'colours', required: true, ask: 'Which two colours? Say them like "royal blue and white".' },
      reset: { type: 'bool' },
    },
    examples: ['change the theme of my gym to royal blue and white', 'make the app colours black and yellow', "reset my gym's colours"],
    describe: (p) => (p.reset ? 'Go back to the Barbell look' : `Change your gym's colours${p.colours?.length === 2 ? ` to ${pairName(p.colours[0], p.colours[1])}` : ''}`),
    async prepare(ctx, p) {
      const cur = (await get(ctx, '/branding')).branding;
      if (!cur) throw new ActionError('Only a gym can have its own colours.', { status: 409, code: 'no_gym' });
      const now = cur.primary && cur.secondary ? pairName(cur.primary, cur.secondary) : 'the Barbell look';
      if (p.reset) {
        if (!cur.primary && !cur.secondary) throw new ActionError('Your gym already uses the Barbell look.', { status: 409, code: 'no_change' });
        p.colours = [null, null];
        p.before = [cur.primary || null, cur.secondary || null];
        return { preview: { title: 'Go back to the Barbell look', lines: [['Now', now], ['After', 'the Barbell look'], ['Logo', 'stays as it is']] } };
      }
      let c = Array.isArray(p.colours) ? p.colours.filter(Boolean) : [];
      // "red", then asked for the second: "black" -- red and black
      if (c.length === 1 && p.first && p.first !== c[0]) c = [p.first, c[0]];
      if (c.length === 1) p.first = c[0];
      if (c.length < 2) {
        const question = c.length === 1 ? `And the second colour, to go with ${colourName(c[0])}? For example black or white.` : 'Which two colours? Say them like "royal blue and white".';
        const options = c.length === 1 ? [] : [['Royal blue and white'], ['Black and yellow'], ['Red and black'], ['Navy and gold']].map(([l]) => ({ label: l, value: l.toLowerCase() }));
        return { ask: { slot: 'colours', question, options } };
      }
      p.colours = c.slice(0, 2);
      p.before = [cur.primary || null, cur.secondary || null];
      if (cur.primary === p.colours[0] && cur.secondary === p.colours[1]) throw new ActionError(`Your gym's colours are already ${now}.`, { status: 409, code: 'no_change' });
      return { preview: { title: `Change your gym's colours to ${pairName(p.colours[0], p.colours[1])}`, lines: [['Now', now], ['Main colour', `${colourName(p.colours[0])} (${p.colours[0]})`], ['Second colour', `${colourName(p.colours[1])} (${p.colours[1]})`], ['Who sees it', 'Your members, in their app, and your join link']] } };
    },
    async run(ctx, p) { return send(ctx, 'PUT', '/branding', { primary: p.colours[0], secondary: p.colours[1] }); },
    undo: {
      label: 'Change it back',
      keep: ['before'],
      available: (p) => Array.isArray(p.before),
      async run(ctx, p) {
        await send(ctx, 'PUT', '/branding', { primary: p.before[0], secondary: p.before[1] });
        return p.before[0] ? `Your gym's colours are back to ${pairName(p.before[0], p.before[1])}.` : 'Your gym is back to the Barbell look.';
      },
    },
    async verify(ctx, p) { const b = (await get(ctx, '/branding')).branding || {}; return { ok: (b.primary || null) === p.colours[0] && (b.secondary || null) === p.colours[1] }; },
    summarize(ctx, p) {
      const text = p.colours[0] ? `Done. Your gym's colours are now ${pairName(p.colours[0], p.colours[1])}. Members see them in their app.` : "Done. Your gym is back to the Barbell look.";
      return { text, display: { type: 'done', items: [['Colours', p.colours[0] ? pairName(p.colours[0], p.colours[1]) : 'Barbell look']] }, navigate: { page: 'branding' } };
    },
  },

  {
    id: 'staff.list',
    module: 'staff',
    title: 'Front-desk staff',
    description: 'Your Manager Portal staff and whether their accounts are set up.',
    risk: 'L1',
    permissions: ['staff.manage'],
    slots: {},
    examples: ['who are my managers', 'list front desk staff'],
    async run(ctx) { return get(ctx, '/manager/staff'); },
    summarize(ctx, p, r) {
      const s = r.staff || [];
      return {
        text: s.length ? `${plural(s.length, 'staff member')}: ${nameList(s.map((x) => x.name), 6)}.` : 'No front-desk staff yet. Add them in the Manager Portal → Staff.',
        display: { type: 'list', label: 'Staff', items: s.map((x) => ({ title: x.name, sub: [x.status === 'ACTIVE' ? 'Active' : 'Deactivated', x.accountSetUp ? null : 'invite not accepted'].filter(Boolean).join(' · ') })) },
        navigate: { page: 'staff' },
      };
    },
  },

  {
    id: 'leads.due',
    module: 'leads',
    title: 'Enquiries to follow up',
    description: 'Enquiries (leads) due a follow-up today or overdue.',
    risk: 'L1',
    permissions: ['leads.manage'],
    slots: {},
    examples: ['which enquiries need a call', 'leads to follow up'],
    async run(ctx) { return get(ctx, '/manager/leads', { status: 'DUE' }); },
    summarize(ctx, p, r) {
      const l = r.leads || [];
      return {
        text: l.length ? `${plural(l.length, 'enquiry', 'enquiries')} to follow up: ${nameList(l.map((x) => x.name), 4)}.` : 'No enquiries are due a follow-up.',
        display: { type: 'list', label: 'Enquiries to follow up', items: l.slice(0, 50).map((x) => ({ title: x.name, sub: [x.interest, x.nextFollowUp ? `due ${dayText(x.nextFollowUp, ctx.today)}` : 'no date', x.status.toLowerCase()].filter(Boolean).join(' · ') })) },
        navigate: { page: 'leads' },
      };
    },
  },

  {
    id: 'leads.add',
    module: 'leads',
    title: 'Add an enquiry',
    description: 'Save a walk-in or phone enquiry to follow up.',
    risk: 'L2',
    confirm: false,
    permissions: ['leads.manage'],
    slots: {
      name: { type: 'name', required: true, ask: "What's their name?" },
      phone: { type: 'phone', required: true, ask: "What's their phone number?" },
      interest: { type: 'text' },
    },
    examples: ['new enquiry Meera 9876543210 interested in yoga'],
    describe: (p) => `Add enquiry ${p.name || ''}`.trim(),
    async prepare(ctx, p) {
      if (String(p.name || '').trim().length < 2) return { ask: { slot: 'name', question: "What's the person's name?" } };
      if (!p.phone || !PHONE_RE.test(String(p.phone).trim())) return { ask: { slot: 'phone', question: `What's ${String(p.name).trim().split(' ')[0]}'s phone number?` } };
      p.name = String(p.name).trim(); p.phone = String(p.phone).trim();
      return { preview: { title: `Add enquiry ${p.name}`, lines: [['Name', p.name], ['Phone', p.phone], p.interest ? ['Interested in', p.interest] : null].filter(Boolean) } };
    },
    async run(ctx, p) {
      return send(ctx, 'POST', '/manager/leads', { name: p.name, phone: p.phone, source: 'walk_in', interest: p.interest ? String(p.interest).slice(0, 120) : null, notes: 'Added by the owner through Jarvis.' }, 'The enquiry could not be saved.');
    },
    async verify(ctx, p, r) {
      const { leads = [] } = await get(ctx, '/manager/leads', { q: p.name });
      return { ok: leads.some((l) => l.id === r.lead?.id) };
    },
    summarize(ctx, p, r) {
      return { text: `Saved ${p.name} as a new enquiry, to follow up ${r.lead?.nextFollowUp === ctx.today ? 'today' : `on ${dayText(r.lead?.nextFollowUp, ctx.today)}`}.`, display: { type: 'done', items: [['Enquiry', p.name], ['Phone', p.phone]] }, navigate: { page: 'leads' }, lead: { name: p.name } };
    },
  },

  {
    id: 'nav.open',
    module: 'navigation',
    title: 'Open a page',
    description: 'Open a page of the owner dashboard or Manager Portal.',
    risk: 'L1',
    permissions: [],
    slots: { page: { type: 'page', required: true, ask: 'Which page?' }, params: { type: 'text' } },
    examples: ['open payments', 'take me to the members page', 'show expired members on the members page'],
    async prepare(ctx, p) {
      if (!navPage(p.page)) return { ask: { slot: 'page', question: 'Which page should I open?', options: NAV_PAGES.slice(0, 8).map((x) => ({ label: x.label, value: x.label })) } };
      return {};
    },
    async run(ctx, p) { return { page: p.page, params: cleanNavParams(p.page, p.params) }; },
    summarize(ctx, p, r) {
      const page = navPage(r.page);
      return { text: `Opening ${page.label}.`, navigate: { page: r.page, params: r.params, now: true } };
    },
  },

  {
    id: 'help.capabilities',
    module: 'help',
    title: 'What Jarvis can do',
    description: 'The things you can ask for.',
    risk: 'L1',
    permissions: [],
    slots: {},
    examples: ['what can you do', 'help'],
    async run() { return {}; },
    summarize() {
      return {
        text: 'I can look up members, renewals, dues, attendance, revenue and reports; register and renew members, record payments, freeze, extend, assign trainers, check people in, send in-app reminders and open any page. Anything that changes money, access or messages members asks you first.',
        display: {
          type: 'list', label: 'Try saying',
          items: [
            { title: "What's today's revenue?" }, { title: 'Who expires tomorrow?' }, { title: 'Send them a renewal reminder' },
            { title: 'Renew Rahul for 3 months, paid by UPI' }, { title: "Who hasn't visited in 15 days?" }, { title: 'Compare this month with last month' },
          ],
        },
      };
    },
  },
];
