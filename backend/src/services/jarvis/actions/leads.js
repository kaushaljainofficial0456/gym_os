// Enquiries (leads): list them by stage and move one along -- contacted,
// on a trial, lost (with a reason) or a new follow-up date -- through the
// Manager Portal's /manager/leads routes. Converting an enquiry into a
// member is the registration form (members.add, or the new-member page
// opened with the enquiry), because it takes a membership and a payment.
import { ActionError } from '../errors.js';
import { plural, nameList, dayText } from '../text.js';
import { pick } from '../resolve.js';
import { get, send } from './_util.js';

const STAGES = ['NEW', 'CONTACTED', 'TRIAL', 'LOST', 'CONVERTED'];
const STAGE_WORD = { NEW: 'new', CONTACTED: 'contacted', TRIAL: 'on a trial', LOST: 'lost', CONVERTED: 'joined' };

async function allLeads(ctx) { return (await get(ctx, '/manager/leads', {})).leads || []; }

async function findLead(ctx, name) {
  const rows = (await allLeads(ctx)).filter((l) => l.status !== 'CONVERTED');
  if (!name) return { ask: { slot: 'lead', question: 'Which enquiry?', options: rows.slice(0, 6).map((l) => ({ label: `${l.name} · ${STAGE_WORD[l.status] || l.status}`, value: l.name })) } };
  const out = pick(name, rows);
  if (out.one) return { lead: out.one };
  if (out.many) return { ask: { slot: 'lead', question: `Which ${name}?`, options: out.many.map((l) => ({ label: `${l.name} · …${String(l.phone || '').slice(-4)}`, value: l.name })) } };
  throw new ActionError(`I couldn't find an open enquiry from ${name}.`, { status: 404, code: 'lead_not_found' });
}

export default [
  {
    id: 'leads.list',
    module: 'leads',
    title: 'Enquiries',
    description: 'Enquiries at a stage: new, contacted, on a trial, lost or joined (all open ones by default).',
    risk: 'L1',
    permissions: ['leads.manage'],
    routes: ['GET /manager/leads'],
    nav: 'leads',
    output: 'list',
    slots: { stage: { type: 'enum', values: [...STAGES, 'OPEN', 'ALL'], default: 'OPEN' } },
    examples: ['show open enquiries', 'which enquiries are on a trial', 'list lost leads'],
    async run(ctx, p) {
      const rows = await allLeads(ctx);
      const st = p.stage || 'OPEN';
      const list = st === 'ALL' ? rows : st === 'OPEN' ? rows.filter((l) => ['NEW', 'CONTACTED', 'TRIAL'].includes(l.status)) : rows.filter((l) => l.status === st);
      return { stage: st, rows: list };
    },
    summarize(ctx, p, r) {
      const word = r.stage === 'OPEN' ? 'open' : r.stage === 'ALL' ? '' : STAGE_WORD[r.stage];
      const n = r.rows.length;
      return {
        text: n ? `${plural(n, `${word ? `${word} ` : ''}enquiry`, `${word ? `${word} ` : ''}enquiries`)}: ${nameList(r.rows.map((l) => l.name), 4)}.` : `No ${word} enquiries.`,
        display: n ? { type: 'list', label: `${word ? word[0].toUpperCase() + word.slice(1) : 'All'} enquiries`, items: r.rows.slice(0, 50).map((l) => ({ title: l.name, sub: [STAGE_WORD[l.status], l.interest, l.nextFollowUp ? `follow up ${dayText(l.nextFollowUp, ctx.today)}` : null].filter(Boolean).join(' · ') })), basis: { kind: 'actual', note: 'From the enquiries list.' } } : null,
        navigate: { page: 'leads', params: {} },
      };
    },
  },

  {
    id: 'leads.update',
    module: 'leads',
    title: 'Update an enquiry',
    description: 'Mark an enquiry as contacted, on a trial or lost (with a reason), or set its next follow-up date.',
    risk: 'L2',
    confirm: false,
    permissions: ['leads.manage'],
    routes: ['GET /manager/leads', 'PATCH /manager/leads/:id'],
    nav: 'leads',
    output: 'done',
    slots: {
      lead: { type: 'text', required: true, ask: 'Which enquiry?' },
      stage: { type: 'enum', values: ['CONTACTED', 'TRIAL', 'LOST', 'NEW'] },
      followUp: { type: 'day' },
      reason: { type: 'text' },
    },
    examples: ['mark Priya\'s enquiry as contacted', 'Rohan is on a trial', 'mark Neha lost, she joined another gym', 'follow up with Arjun on Friday'],
    describe: (p) => `Update ${p.lead || 'an enquiry'}`,
    async prepare(ctx, p) {
      if (!p.stage && !p.followUp) throw new ActionError('Tell me what to change: contacted, trial, lost, or a follow-up date.', { status: 422, code: 'nothing_to_change' });
      const r = await findLead(ctx, typeof p.lead === 'string' ? p.lead : p.lead?.name);
      if (r.ask) return { ask: r.ask };
      const l = r.lead;
      if (p.stage === 'LOST' && !p.reason && !l.lostReason) return { ask: { slot: 'reason', question: `Why was ${l.name} lost?`, options: [] } };
      p.leadId = l.id;
      p.lead = l.name;
      p.before = { status: l.status, nextFollowUp: l.nextFollowUp || null };
      return { preview: { title: `Update ${l.name}`, lines: [['Enquiry', l.name], p.stage ? ['Stage', `${STAGE_WORD[l.status]} → ${STAGE_WORD[p.stage]}`] : null, p.followUp ? ['Follow up', dayText(p.followUp, ctx.today)] : null, p.reason ? ['Reason', p.reason] : null].filter(Boolean) } };
    },
    async run(ctx, p) {
      const body = {};
      if (p.stage) body.status = p.stage;
      if (p.followUp) body.nextFollowUp = p.followUp;
      if (p.stage === 'LOST' && p.reason) body.lostReason = String(p.reason).slice(0, 200);
      return send(ctx, 'PATCH', `/manager/leads/${encodeURIComponent(p.leadId)}`, body, 'The enquiry could not be updated.');
    },
    async verify(ctx, p) {
      const l = (await allLeads(ctx)).find((x) => x.id === p.leadId);
      return { ok: !!l && (!p.stage || l.status === p.stage) && (!p.followUp || l.nextFollowUp === p.followUp) };
    },
    undo: {
      label: 'Put back',
      keep: ['leadId', 'lead', 'before'],
      async run(ctx, p) {
        await send(ctx, 'PATCH', `/manager/leads/${encodeURIComponent(p.leadId)}`, { status: p.before.status === 'CONVERTED' ? undefined : p.before.status, nextFollowUp: p.before.nextFollowUp });
        return `${p.lead}'s enquiry is back as it was.`;
      },
    },
    summarize(ctx, p) {
      const what = [p.stage ? `marked ${STAGE_WORD[p.stage]}` : null, p.followUp ? `follow-up set for ${dayText(p.followUp, ctx.today)}` : null].filter(Boolean).join(', ');
      return { text: `${p.lead}: ${what}.`, display: { type: 'done', items: [['Enquiry', p.lead], p.stage ? ['Stage', STAGE_WORD[p.stage]] : null, p.followUp ? ['Follow up', dayText(p.followUp, ctx.today)] : null].filter(Boolean) }, lead: { name: p.lead } };
    },
  },
];
