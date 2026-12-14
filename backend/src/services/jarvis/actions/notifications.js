// What is waiting for the owner: unread member messages and open coaching
// alerts. Reads only -- replying and dismissing stay on their pages.
import { plural, nameList } from '../text.js';
import { get, allMembers } from './_util.js';

const SEV = { high: 0, medium: 1, low: 2 };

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
    title: 'Open alerts',
    description: 'Open coaching alerts (missed workouts, low adherence, plateaus), most serious first.',
    risk: 'L1',
    permissions: ['dashboard.view'],
    routes: ['GET /alerts'],
    nav: 'alerts',
    output: 'list',
    slots: {},
    examples: ['any alerts', 'what alerts are open'],
    async run(ctx) { return get(ctx, '/alerts', { status: 'open', limit: 100 }); },
    summarize(ctx, p, r) {
      const rows = (r.alerts || []).sort((a, b) => (SEV[a.severity] ?? 3) - (SEV[b.severity] ?? 3));
      const high = rows.filter((a) => a.severity === 'high').length;
      return {
        text: rows.length ? `${plural(rows.length, 'open alert')}${high ? `, ${high} serious` : ''}: ${nameList(rows.map((a) => `${a.client_name || 'a client'} (${String(a.title).toLowerCase()})`), 3)}.` : 'No open alerts.',
        display: rows.length ? { type: 'list', label: 'Open alerts', items: rows.slice(0, 30).map((a) => ({ title: `${a.client_name || 'Client'} · ${a.title}`, sub: [a.severity, a.client_trainer_name ? `trainer ${a.client_trainer_name}` : null].filter(Boolean).join(' · ') })), basis: { kind: 'actual', note: 'Alerts are raised from logged workouts, meals and check-ins.' } } : null,
        navigate: { page: 'alerts', params: {} },
      };
    },
  },
];
