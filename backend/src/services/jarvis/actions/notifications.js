// What is waiting for the owner: unread member messages, and the people on
// Needs attention (open coaching alerts), who can be marked as dealt with.
import { plural, nameList } from '../text.js';
import { ActionError } from '../errors.js';
import { get, send, allMembers, needMember } from './_util.js';

const SEV = { high: 0, medium: 1, low: 2 };
/* The page's own words (Alerts.jsx): the rule engine writes for a coach. */
const WHY = {
  LOW_PROTEIN: 'Not eating enough protein', LOW_NUTRITION: 'Not following the diet plan', LOW_WORKOUT: 'Missing workouts', NO_WORKOUT: 'Missing workouts',
  POOR_SLEEP: 'Not sleeping enough', MISSED_CHECKIN: 'Missed the weekly check-in', PLATEAU: 'Weight has not changed', INACTIVE: 'Has not used the app',
};
/** Open alerts as the page lists them: one row per person, the worst first.
 *  Someone who stopped using the app is one problem, not five. */
async function openPeople(ctx) {
  const { alerts = [] } = await get(ctx, '/alerts', { status: 'open', limit: 500 });
  const people = new Map();
  for (const a of [...alerts].sort((x, y) => (SEV[x.severity] ?? 3) - (SEV[y.severity] ?? 3))) {
    const p = people.get(a.client_id) || { id: a.client_id, name: a.client_name || 'A member', trainer: a.client_trainer_name || null, serious: a.severity === 'high', alerts: [], why: [] };
    p.alerts.push(a.id);
    const why = WHY[a.type] || a.title;
    if (a.type === 'INACTIVE') p.why = [why];
    else if (!p.why.includes(why) && !p.why.includes(WHY.INACTIVE)) p.why.push(why);
    people.set(a.client_id, p);
  }
  return [...people.values()];
}

export default [
  {
    id: 'messages.unread',
    module: 'notifications',
    title: 'Unread messages',
    description: 'How many member messages are unread, and from whom.',
    risk: 'L1',
    permissions: ['members.view'],
    routes: ['GET /messages/unread', 'GET /manager/members'],
    nav: 'messages',
    output: 'list',
    slots: {},
    examples: ['do I have any unread messages', 'who messaged me'],
    async run(ctx) {
      const body = await get(ctx, '/messages/unread');
      const ids = Object.keys(body.byClient || {});
      let names = new Map();
      if (ids.length) names = new Map((await allMembers(ctx, {}, { maxPages: 10 })).members.map((m) => [m.id, m.name]));
      return { total: Number(body.total) || 0, rows: ids.map((id) => ({ id, name: names.get(id) || 'A member', n: Number(body.byClient[id]) || 0 })).sort((a, b) => b.n - a.n) };
    },
    summarize(ctx, p, r) {
      return {
        text: r.total ? `${plural(r.total, 'unread message')} from ${nameList(r.rows.map((x) => x.name), 4)}.` : 'No unread messages.',
        display: r.total ? { type: 'list', label: 'Unread', items: r.rows.slice(0, 20).map((x) => ({ title: x.name, sub: plural(x.n, 'message') })) } : null,
        navigate: { page: 'messages', params: {} },
      };
    },
  },

  {
    id: 'alerts.list',
    module: 'notifications',
    title: 'Needs attention',
    description: 'The Needs attention list: members with open alerts (missed workouts, not using the app, weight plateau), one row per person, most serious first.',
    risk: 'L1',
    permissions: ['dashboard.view'],
    routes: ['GET /alerts'],
    nav: 'alerts',
    output: 'list',
    slots: {},
    examples: ['any alerts', 'what alerts are open'],
    async run(ctx) { return openPeople(ctx); },
    summarize(ctx, p, r) {
      const high = r.filter((x) => x.serious).length;
      return {
        text: r.length ? `${plural(r.length, 'person needs', 'people need')} attention${high ? `, ${high} serious` : ''}: ${nameList(r.map((x) => `${x.name} (${x.why[0].toLowerCase()})`), 3)}.` : 'No open alerts. Everyone is on track.',
        display: r.length ? { type: 'list', label: 'Needs attention', items: r.slice(0, 30).map((x) => ({ id: x.id, title: x.name, sub: [x.why.join(', '), x.trainer ? `trainer ${x.trainer}` : null].filter(Boolean).join(' · ') })), basis: { kind: 'actual', note: 'Raised from logged workouts, meals and check-ins.' } } : null,
        list: r.length ? { kind: 'members', label: 'members who need attention', items: r.map((x) => ({ id: x.id, name: x.name })) } : undefined,
        navigate: { page: 'alerts', params: {} },
      };
    },
  },

  {
    id: 'alerts.done',
    module: 'notifications',
    title: 'Deal with a person in Needs attention',
    description: 'You have dealt with a member on the Needs attention list: mark them done (they come back after 7 days if nothing has changed), or say it is not a problem (30 days).',
    risk: 'L2',
    permissions: ['dashboard.view'],
    routes: ['GET /alerts', 'POST /alerts/:id/action'],
    nav: 'alerts',
    output: 'done',
    slots: { member: { type: 'member', required: true, ask: 'Who have you dealt with?' }, outcome: { type: 'enum', values: ['done', 'not_a_problem'], default: 'done' } },
    examples: ['mark Rahul as done in needs attention', "Priya's alert is not a problem", "dismiss Aman's alerts"],
    describe: (p) => `Take ${p.member?.name || 'them'} off Needs attention`,
    async prepare(ctx, p) {
      const ask = await needMember(ctx, p, 'taking them off Needs attention');
      if (ask) return { ask };
      const mine = (await openPeople(ctx)).find((x) => x.id === p.member.id);
      if (!mine) throw new ActionError(`${p.member.name} isn't on the Needs attention list.`, { status: 409, code: 'no_open_alert' });
      p.alerts = mine.alerts;
      return { preview: { title: `${p.member.name}: ${p.outcome === 'not_a_problem' ? 'not a problem' : 'done'}`, lines: [['Why they were listed', mine.why.join(', ')], ['Comes back', `After ${p.outcome === 'not_a_problem' ? 30 : 7} days if nothing changes, sooner if it gets worse`]] } };
    },
    async run(ctx, p) {
      for (const id of p.alerts) await send(ctx, 'POST', `/alerts/${encodeURIComponent(id)}/action`, { action: p.outcome === 'not_a_problem' ? 'dismiss' : 'follow_up' });
      return { n: p.alerts.length };
    },
    async verify(ctx, p) { return { ok: !(await openPeople(ctx)).some((x) => x.id === p.member.id && x.alerts.some((a) => p.alerts.includes(a))) }; },
    summarize(ctx, p) {
      return { text: `Done. ${p.member.name} is off the Needs attention list.`, display: { type: 'done', items: [['Member', p.member.name], ['Marked', p.outcome === 'not_a_problem' ? 'Not a problem' : 'Done']] }, member: { id: p.member.id, name: p.member.name }, navigate: { page: 'alerts', params: {} } };
    },
  },
];
