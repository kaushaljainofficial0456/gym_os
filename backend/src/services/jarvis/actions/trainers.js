// Trainers: roster, a rule-based performance view, and assigning a member.
// Assignment uses PATCH /clients/:id (the route the owner's client page
// uses). That route does not itself check the trainer belongs to the gym,
// so Jarvis only ever sends a trainer id taken from this gym's own roster
// (/admin/trainers) and reads the stored value back afterwards.
import { ActionError } from '../errors.js';
import { resolveTrainer, loadTrainers } from '../resolve.js';
import { plural, nameList, firstName } from '../text.js';
import { send, needMember } from './_util.js';

async function storedTrainer(ctx, memberId) {
  const row = await ctx.db.q1('SELECT trainer_id FROM clients WHERE id = ? AND org_id = ?', [memberId, ctx.orgId]);
  if (!row) throw new ActionError('That member is not in this gym.', { status: 404, code: 'member_not_found' });
  return row.trainer_id || null;
}

/** Explainable score: who is looking after their clients well. */
export function trainerScore(t) {
  const active = t.activeClientCount || 0;
  const riskShare = active ? (t.atRiskClients || 0) / active : 0;
  const present = Math.min(7, t.daysInLast7 || 0) / 7;
  return Math.round((1 - riskShare) * 60 + present * 40);
}

export default [
  {
    id: 'trainers.list',
    module: 'trainers',
    title: 'Trainers',
    description: 'Your trainers with how many clients each has and spare capacity -- or which trainer has the most or the fewest clients.',
    risk: 'L1',
    permissions: ['staff.manage'],
    // "which trainer has the most clients": the answer leads with that one
    slots: { rank: { type: 'enum', values: ['most', 'least'] } },
    examples: ['list my trainers', 'who has spare capacity', 'which trainer has the most clients'],
    async run(ctx) {
      const trainers = await loadTrainers(ctx);
      return { trainers };
    },
    summarize(ctx, p, r) {
      const list = r.trainers.filter((t) => t.active !== false);
      let text = list.length ? `${plural(list.length, 'trainer')}: ${nameList(list.map((t) => `${t.name} (${t.activeClientCount})`), 6)}.` : 'No trainers yet. Invite one from Front desk → Join QR codes.';
      if (list.length > 1 && p.rank) {
        const by = [...list].sort((a, b) => (p.rank === 'least' ? (a.activeClientCount || 0) - (b.activeClientCount || 0) : (b.activeClientCount || 0) - (a.activeClientCount || 0)));
        const [top, next] = by;
        const n = top.activeClientCount || 0;
        const tied = by.filter((t) => (t.activeClientCount || 0) === n);
        const load = top.maxClients ? `, ${top.loadPct}% of the ${top.maxClients} limit` : '';
        text = tied.length > 1
          ? `${nameList(tied.map((t) => t.name), 4)} are level, with ${plural(n, 'active client')} each.`
          : p.rank === 'least'
            ? `${top.name} has the fewest: ${plural(n, 'active client')}${load}${top.maxClients && n < top.maxClients ? ', so room for more' : ''}. Next is ${next.name} with ${next.activeClientCount || 0}.`
            : `${top.name} has the most: ${plural(n, 'active client')}${load}. Next is ${next.name} with ${next.activeClientCount || 0}.`;
      }
      return {
        text,
        display: { type: 'list', label: 'Trainers', items: list.map((t) => ({ title: t.name, sub: [`${plural(t.activeClientCount, 'active client')}`, t.maxClients ? `${t.loadPct}% of ${t.maxClients}` : 'no limit set', t.specialization].filter(Boolean).join(' · ') })) },
        navigate: { page: 'trainers' },
      };
    },
  },

  {
    id: 'trainers.performance',
    module: 'trainers',
    title: 'Trainer performance',
    description: 'Trainers ranked by how their clients are doing and whether they have been in this week.',
    risk: 'L1',
    permissions: ['staff.manage'],
    slots: {},
    examples: ['how are my trainers doing', 'trainer performance'],
    async run(ctx) { return { trainers: (await loadTrainers(ctx)).filter((t) => t.active !== false) }; },
    summarize(ctx, p, r) {
      const ranked = r.trainers.map((t) => ({ ...t, score: trainerScore(t) })).sort((a, b) => b.score - a.score);
      if (!ranked.length) return { text: 'No trainers yet.', display: { type: 'list', label: 'Trainers', items: [] } };
      const top = ranked[0];
      const watch = ranked.filter((t) => t.atRiskClients > 0 || t.daysInLast7 === 0);
      return {
        text: `${top.name} leads with ${plural(top.activeClientCount, 'active client')} and ${plural(top.atRiskClients, 'client')} at risk.${watch.length ? ` Worth a word with ${nameList(watch.map((t) => t.name))}: ${watch.map((t) => (t.daysInLast7 === 0 ? `${firstName(t.name)} has not checked in this week` : `${firstName(t.name)} has ${plural(t.atRiskClients, 'client')} at risk`)).join('; ')}.` : ''}`,
        display: {
          type: 'bars', label: 'Trainer score', unit: 'score',
          items: ranked.map((t) => ({ label: firstName(t.name), value: t.score, display: `${t.score}`, sub: `${t.activeClientCount} active · ${t.atRiskClients} at risk · in ${t.daysInLast7}/7 days` })),
          basis: { kind: 'estimate', note: 'Score = 60 × share of active clients not at risk + 40 × days checked in over the last 7. A rule of thumb, not a verdict.' },
        },
        navigate: { page: 'trainers' },
      };
    },
  },

  {
    id: 'trainers.assign',
    module: 'trainers',
    title: 'Assign a trainer',
    description: 'Assign a member to one of your trainers.',
    risk: 'L2',
    confirm: true,
    permissions: ['members.edit', 'staff.manage'],
    slots: {
      member: { type: 'member', required: true, ask: 'Which member?' },
      trainer: { type: 'trainer', required: true, ask: 'Which trainer?' },
    },
    examples: ['assign Rahul to trainer Vikram', 'put Asha with Neha'],
    describe: (p) => `Assign ${p.member?.name || 'the member'} to ${p.trainer?.name || 'a trainer'}`,
    async prepare(ctx, p) {
      const ask = await needMember(ctx, p, 'the assignment');
      if (ask) return { ask };
      if (p.trainer?.pick === 'least' && !p.trainer.resolved) {
        // "the available trainer": the active trainer with the most room,
        // from the same roster numbers the Trainers page shows
        const roster = (await loadTrainers(ctx)).filter((x) => x.active !== false);
        const room = (x) => (x.maxClients ? x.maxClients - (x.activeClientCount || 0) : Infinity);
        const open = roster.filter((x) => room(x) > 0).sort((a, b) => (a.activeClientCount || 0) - (b.activeClientCount || 0) || room(b) - room(a));
        if (!open.length) return { ask: { slot: 'trainer', question: roster.length ? `Every trainer is at capacity. Which trainer should ${firstName(p.member.name)} go to?` : 'There are no active trainers yet. Add one under Trainers first.', options: roster.slice(0, 6).map((x) => ({ label: x.name, value: x.name, id: x.id })) } };
        const t = open[0];
        p.trainer = { id: t.id, name: t.name, activeClientCount: t.activeClientCount, maxClients: t.maxClients, loadPct: t.loadPct, resolved: true, picked: true };
      }
      if (!p.trainer?.id || !p.trainer.resolved) {
        const r = await resolveTrainer(ctx, p.trainer || {});
        if (r.ask) return { ask: { slot: 'trainer', ...r.ask, question: r.ask.question === 'Which trainer?' ? `Which trainer should ${firstName(p.member.name)} go to?` : r.ask.question } };
        p.trainer = { id: r.trainer.id, name: r.trainer.name, activeClientCount: r.trainer.activeClientCount, maxClients: r.trainer.maxClients, loadPct: r.trainer.loadPct, resolved: true };
      }
      p.previousTrainerId = await storedTrainer(ctx, p.member.id);
      if (p.previousTrainerId === p.trainer.id) throw new ActionError(`${p.member.name} is already with ${p.trainer.name}.`, { status: 409, code: 'already_assigned' });
      const warnings = [];
      if (p.trainer.maxClients && p.trainer.activeClientCount >= p.trainer.maxClients) warnings.push(`${p.trainer.name} is at capacity (${p.trainer.activeClientCount} of ${p.trainer.maxClients}).`);
      return { preview: { title: `Assign ${p.member.name} to ${p.trainer.name}`, lines: [['Member', p.member.name], ['Trainer', `${p.trainer.name} · ${plural(p.trainer.activeClientCount || 0, 'active client')}${p.trainer.picked ? ' (the most room right now)' : ''}`], ['Replaces', p.previousTrainerId ? 'their current trainer' : 'nobody (no trainer yet)']], warnings } };
    },
    async run(ctx, p) { return send(ctx, 'PATCH', `/clients/${encodeURIComponent(p.member.id)}`, { trainer_id: p.trainer.id }, 'The trainer could not be assigned.'); },
    async verify(ctx, p) { return { ok: (await storedTrainer(ctx, p.member.id)) === p.trainer.id }; },
    undo: {
      label: 'Put back',
      // PATCH /clients/:id takes null for "no trainer" (and checks that a
      // trainer id belongs to this gym's team), so this always has a way back.
      async run(ctx, p) {
        const prev = p.previousTrainerId || null;
        if (prev) {
          const roster = await loadTrainers(ctx);
          if (!roster.some((t) => t.id === prev)) throw new ActionError('Their previous trainer is no longer on the roster.', { status: 409, code: 'trainer_gone' });
        }
        await send(ctx, 'PATCH', `/clients/${encodeURIComponent(p.member.id)}`, { trainer_id: prev });
        if (((await storedTrainer(ctx, p.member.id)) || null) !== prev) throw new ActionError('The previous trainer could not be put back.', { status: 409, code: 'undo_unverified' });
        return prev ? `${p.member.name} is back with their previous trainer.` : `${p.member.name} has no trainer again.`;
      },
    },
    summarize(ctx, p) {
      return { text: `${p.member.name} is now with ${p.trainer.name}.`, display: { type: 'done', items: [['Member', p.member.name], ['Trainer', p.trainer.name]] }, member: { id: p.member.id, name: p.member.name } };
    },
  },
];
