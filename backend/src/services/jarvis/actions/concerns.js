// Private concerns: what members and trainers have raised with the owner in
// confidence. The same routes as the owner's Concerns page (routes/
// concerns.js), so an anonymous one stays anonymous here too: the server
// never sends its author.
import { ActionError } from '../errors.js';
import { plural, dayText } from '../text.js';
import { get, send } from './_util.js';

const KIND = { equipment_issue: 'equipment', hygiene: 'hygiene', trainer_feedback: 'trainer feedback', other: 'something else' };
const STATE = { open: 'open', in_progress: 'in progress', resolved: 'resolved' };
const short = (s, n = 90) => { const t = String(s || '').replace(/\s+/g, ' ').trim(); return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t; };
const dayOf = (ctx, c) => dayText(String(c.created_at).slice(0, 10), ctx.today);

/** The one meant: by words in it, its kind, who raised it, or "the latest". */
function find(rows, about) {
  const t = String(about || '').toLowerCase();
  if (rows.length === 1 && !t) return rows;
  if (!t) return rows;
  if (/\b(?:latest|last|newest|recent)\b/.test(t)) return rows.slice(0, 1);
  const words = t.match(/[\p{L}\d]{3,}/gu)?.filter((w) => !['the', 'concern', 'concerns', 'complaint', 'complaints', 'about', 'issue', 'one', 'that', 'this', 'from'].includes(w)) || [];
  if (!words.length) return rows;
  const score = (c) => { const h = `${c.message} ${KIND[c.category]} ${c.author_label}`.toLowerCase(); return words.filter((w) => h.includes(w.replace(/s$/, ''))).length; };
  const best = Math.max(...rows.map(score));
  return best ? rows.filter((c) => score(c) === best) : [];
}

export default [
  {
    id: 'concerns.list',
    module: 'concerns',
    title: 'Private concerns',
    description: 'Private concerns and complaints members and trainers have raised with the owner: equipment, hygiene, trainer feedback. Open ones by default.',
    risk: 'L1',
    permissions: ['staff.manage'],
    routes: ['GET /concerns/gym'],
    nav: 'concerns',
    output: 'list',
    slots: { status: { type: 'enum', values: ['open', 'in_progress', 'resolved'] }, category: { type: 'enum', values: Object.keys(KIND) } },
    examples: ['any complaints from members', 'show open concerns', 'has anyone complained about hygiene'],
    async run(ctx, p) { return get(ctx, '/concerns/gym', { status: p.status || undefined, category: p.category || undefined, limit: 50 }); },
    summarize(ctx, p, r) {
      const all = r.concerns || [];
      const rows = p.status ? all : all.filter((c) => c.status !== 'resolved');
      const what = `${p.status ? `${STATE[p.status]} ` : 'open '}${p.category ? `${KIND[p.category]} ` : ''}concern`;
      const n = rows.length;
      return {
        text: n ? `${plural(n, what)}. ${n === 1 ? 'It' : 'The latest'} is about ${KIND[rows[0].category]}, from ${rows[0].author_label}, ${dayOf(ctx, rows[0])}: "${short(rows[0].message)}"` : `No ${what}s${p.status === 'resolved' ? '' : '. Nothing is waiting for you'}.`,
        display: n ? { type: 'list', label: 'Private concerns', items: rows.map((c) => ({ title: short(c.message, 140), sub: [KIND[c.category], c.author_label, dayOf(ctx, c), STATE[c.status]].join(' · ') })), basis: { kind: 'actual', note: 'Only you can see these.' } } : null,
        navigate: { page: 'concerns', params: {} },
      };
    },
  },

  {
    id: 'concerns.update',
    module: 'concerns',
    title: 'Update a concern',
    description: 'Mark a private concern as in progress or resolved. The person who raised it is told its status changed.',
    risk: 'L2',
    confirm: true, // the person who raised it gets a notification
    permissions: ['staff.manage'],
    routes: ['GET /concerns/gym', 'PATCH /concerns/:id/status'],
    nav: 'concerns',
    output: 'done',
    slots: {
      status: { type: 'enum', values: ['in_progress', 'resolved', 'open'], required: true, ask: 'Mark it as in progress, or resolved?' },
      about: { type: 'text' },
    },
    examples: ['mark the treadmill concern as resolved', 'the hygiene complaint is in progress'],
    describe: (p) => `Mark a concern ${STATE[p.status] || ''}`,
    async prepare(ctx, p) {
      const r = await get(ctx, '/concerns/gym', { limit: 50 });
      const rows = (r.concerns || []).filter((c) => c.status !== p.status && (p.status === 'open' || c.status !== 'resolved'));
      if (!rows.length) throw new ActionError(p.status === 'resolved' ? 'There are no open concerns to resolve.' : 'There is no concern to change.', { status: 404, code: 'no_concern' });
      const hits = find(rows, p.about);
      if (!hits.length) throw new ActionError(`I couldn't find an open concern about "${short(p.about, 60)}".`, { status: 404, code: 'no_concern' });
      if (hits.length > 1) return { ask: { slot: 'about', question: 'Which concern?', options: hits.slice(0, 6).map((c) => ({ label: `${KIND[c.category]} · ${short(c.message, 50)}`, value: short(c.message, 80).replace(/…$/, '') })) } };
      const c = hits[0];
      p.concernId = c.id; p.before = c.status; p.what = short(c.message);
      return { preview: { title: `Mark concern ${STATE[p.status]}`, lines: [['Concern', short(c.message, 200)], ['From', c.author_label], ['Status', `${STATE[c.status]} → ${STATE[p.status]}`]], warnings: ['They are told the status changed.'] } };
    },
    async run(ctx, p) { return send(ctx, 'PATCH', `/concerns/${encodeURIComponent(p.concernId)}/status`, { status: p.status }, 'The concern could not be updated.'); },
    async verify(ctx, p) {
      const c = (await get(ctx, '/concerns/gym', { status: p.status, limit: 50 })).concerns || [];
      return { ok: c.some((x) => x.id === p.concernId) };
    },
    undo: {
      label: 'Put back',
      keep: ['concernId', 'before'],
      async run(ctx, p) { await send(ctx, 'PATCH', `/concerns/${encodeURIComponent(p.concernId)}/status`, { status: p.before }); return `The concern is ${STATE[p.before]} again.`; },
    },
    summarize(ctx, p) {
      return { text: `Marked the concern "${p.what}" as ${STATE[p.status]}. They've been told.`, display: { type: 'done', items: [['Concern', p.what], ['Status', STATE[p.status]]] }, navigate: { page: 'concerns', params: {} } };
    },
  },
];
