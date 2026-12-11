// Membership plans beyond price changes: create a plan and archive one.
// Both are L3 -- a plan is what members are charged -- so they always wait
// for the owner's tap. They use /manager/plans, which audits every change.
import { ActionError } from '../errors.js';
import { inr, plural } from '../text.js';
import { resolvePlan, loadPlans } from '../resolve.js';
import { send, allMembers } from './_util.js';

const durationOf = (p) => (p.days ? { durationCount: p.days, durationUnit: 'day' } : p.months ? (p.months % 12 === 0 ? { durationCount: p.months / 12, durationUnit: 'year' } : { durationCount: p.months, durationUnit: 'month' }) : null);
const durationText = (d) => plural(d.durationCount, d.durationUnit);

export default [
  {
    id: 'plans.create',
    module: 'plans',
    title: 'Create a membership plan',
    description: 'Add a new membership plan with a name, price and length.',
    risk: 'L3',
    permissions: ['plans.manage'],
    routes: ['GET /manager/plans', 'POST /manager/plans'],
    nav: 'plans',
    output: 'done',
    slots: {
      name: { type: 'text', required: true, ask: 'What should the plan be called?' },
      amount: { type: 'amount', required: true, ask: 'What price?' },
      months: { type: 'int' },
      days: { type: 'int' },
    },
    examples: ['create a 6 month plan called Half Year for 7000', 'add a 15 day trial plan for 999'],
    describe: (p) => `Create plan ${p.name || ''}`.trim(),
    async prepare(ctx, p) {
      const d = durationOf(p);
      if (!d) return { ask: { slot: 'months', question: 'How many months is the plan for?', options: [{ label: '1 month', value: '1' }, { label: '3 months', value: '3' }, { label: '6 months', value: '6' }, { label: '12 months', value: '12' }] } };
      const name = String(p.name || '').trim().slice(0, 80);
      if (!name) return { ask: { slot: 'name', question: 'What should the plan be called?', options: [] } };
      const plans = await loadPlans(ctx);
      if (plans.some((x) => x.name.trim().toLowerCase() === name.toLowerCase())) throw new ActionError(`There is already a plan called ${name}.`, { status: 409, code: 'plan_exists' });
      p.name = name;
      return { preview: { title: `Create the ${name} plan`, lines: [['Name', name], ['Price', inr(p.amount)], ['Length', durationText(d)]], warnings: ['New members and renewals can be sold on it straight away.'] } };
    },
    async run(ctx, p) {
      const out = await send(ctx, 'POST', '/manager/plans', { name: p.name, price: Number(p.amount), ...durationOf(p) }, 'The plan could not be created.');
      p.planId = out.plan?.id;
      return out;
    },
    async verify(ctx, p, r) {
      const plan = (await loadPlans(ctx)).find((x) => x.id === r.plan?.id);
      return { ok: !!plan && Math.abs(plan.price - Number(p.amount)) < 0.01 };
    },
    undo: {
      label: 'Archive it',
      keep: ['planId', 'name'],
      async run(ctx, p) {
        if (!p.planId) throw new ActionError('That plan cannot be found to archive.', { status: 409, code: 'undo_unavailable' });
        await send(ctx, 'POST', `/manager/plans/${encodeURIComponent(p.planId)}/archive`, {});
        return `The ${p.name} plan is archived.`;
      },
    },
    summarize(ctx, p, r) {
      return { text: `Created the ${p.name} plan: ${inr(p.amount)} for ${durationText(durationOf(p))}.`, display: { type: 'done', items: [['Plan', p.name], ['Price', inr(p.amount)], ['Length', durationText(durationOf(p))]] }, navigate: { page: 'plans', params: {} } };
    },
  },

  {
    id: 'plans.archive',
    module: 'plans',
    title: 'Archive a membership plan',
    description: 'Stop selling a plan. Members already on it keep their membership.',
    risk: 'L3',
    permissions: ['plans.manage'],
    routes: ['GET /manager/plans', 'POST /manager/plans/:id/archive'],
    nav: 'plans',
    output: 'done',
    slots: { plan: { type: 'plan', required: true, ask: 'Which plan should I archive?' } },
    examples: ['archive the quarterly plan', 'stop selling the Gold plan'],
    describe: (p) => `Archive the ${p.plan?.name || ''} plan`,
    async prepare(ctx, p) {
      if (!p.plan?.id || !p.plan.resolved) {
        const r = await resolvePlan(ctx, p.plan || {});
        if (r.ask) return { ask: { slot: 'plan', ...r.ask } };
        p.plan = { id: r.plan.id, name: r.plan.name, resolved: true };
      }
      const { members } = await allMembers(ctx, { status: 'ACTIVE' });
      const on = members.filter((m) => m.plan?.id === p.plan.id).length;
      return { preview: { title: `Archive the ${p.plan.name} plan`, lines: [['Plan', p.plan.name], ['Members on it now', String(on)]], warnings: [on ? `${plural(on, 'member')} keep their current membership; they can't renew on this plan.` : 'Nobody is on it right now.'] } };
    },
    async run(ctx, p) { return send(ctx, 'POST', `/manager/plans/${encodeURIComponent(p.plan.id)}/archive`, {}, 'The plan could not be archived.'); },
    async verify(ctx, p) { return { ok: !(await loadPlans(ctx)).some((x) => x.id === p.plan.id) }; },
    undo: {
      label: 'Bring it back',
      keep: ['plan'],
      async run(ctx, p) {
        await send(ctx, 'POST', `/manager/plans/${encodeURIComponent(p.plan.id)}/unarchive`, {});
        return `The ${p.plan.name} plan is on sale again.`;
      },
    },
    summarize(ctx, p) {
      return { text: `The ${p.plan.name} plan is archived. Members on it keep their membership.`, display: { type: 'done', items: [['Plan', p.plan.name], ['Status', 'Archived']] }, navigate: { page: 'plans', params: {} } };
    },
  },
];
