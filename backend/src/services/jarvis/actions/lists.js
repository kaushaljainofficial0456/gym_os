// Working with the last result: "exclude those who have already paid",
// "only the ones on the annual plan", "show that list again". The list in
// the conversation holds member ids and names only; every refinement reads
// each member's current state back from the server (status, balance, plan,
// last visit, trainer) -- memory narrows the selection, it never stands in
// for the facts, and it is never proof of permission.
import { ActionError } from '../errors.js';
import { plural, nameList, daysBetween } from '../text.js';
import { resolvePlan, resolveTrainer } from '../resolve.js';
import { allMembers, listItems, trainerOf, RUNNING } from './_util.js';
import { lastVisits } from './insights.js';
import { shiftDayKey } from '../../../utils/time.js';
import { STATUS_WORDS } from './_util.js';

export const CRITERIA = ['paid', 'owes', 'active', 'expired', 'frozen', 'inactive', 'expiring', 'new', 'plan', 'trainer', 'visited'];
const WORD = {
  paid: 'have nothing to pay', owes: 'owe money', active: 'have a running membership', expired: 'have no running membership', frozen: 'are frozen',
  inactive: (d) => `have not visited in ${d} days`, expiring: (d) => `end within ${d} days`, new: (d) => `joined in the last ${d} days`,
  plan: (p) => `are on ${p}`, trainer: (t) => `train with ${t}`, visited: (d) => `visited in the last ${d} days`,
};

// Words an owner uses for the lists workflows name.
const HINTS = [
  [/\b(ready|cleared|paid)\b/, ['renewal_ready']],
  [/\b(owe|owing|outstanding|dues?|payments?|balances?)\b/, ['renewal_owing', 'owing']],
  [/\b(inactive|win ?back|not seen|missing|absent)\b/, ['win_back']],
  [/\b(declin\w*|falling|dropping)\b/, ['declining']],
];

/** The list a refinement acts on: a named one (by key or by the words for
 *  it), or the last one shown. */
export function sourceList(ctx, key) {
  const c = ctx.conv?.context || {};
  const lists = c.lists || {};
  if (key && lists[key]?.items?.length) return { key, ...lists[key] };
  if (key) {
    const k = String(key).toLowerCase();
    for (const [re, keys] of HINTS) {
      if (!re.test(k)) continue;
      const hit = keys.find((x) => lists[x]?.items?.length);
      if (hit) return { key: hit, ...lists[hit] };
    }
    const byLabel = Object.entries(lists).find(([, l]) => String(l.label || '').toLowerCase().includes(k));
    if (byLabel) return { key: byLabel[0], ...byLabel[1] };
  }
  if (c.lastList?.items?.length) return { key: null, ...c.lastList };
  return null;
}

export default [
  {
    id: 'lists.filter',
    module: 'lists',
    title: 'Narrow the list',
    description: 'Keep or remove members of the last list by what is true of them now: paid or owing, running or expired, frozen, not visiting, ending soon, new, on a plan, or with a trainer.',
    risk: 'L1',
    permissions: ['members.view'],
    routes: ['GET /manager/members', 'read attendance (for visits)', 'read clients.trainer_id (for trainers)'],
    nav: 'members',
    output: 'members',
    produces: 'members',
    slots: {
      mode: { type: 'enum', values: ['keep', 'exclude'], default: 'keep' },
      criterion: { type: 'enum', values: CRITERIA, required: true, ask: 'Narrow it by what -- paid, owing, frozen, not visiting...?' },
      days: { type: 'int' },
      plan: { type: 'plan' },
      trainer: { type: 'trainer' },
      list: { type: 'text' },
    },
    examples: ['exclude those who have already paid', 'only the ones who owe money', 'remove the frozen ones', 'just the ones on the annual plan'],
    async prepare(ctx, p) {
      // With no list on screen, "only the ones who owe" means everyone who owes.
      if (!sourceList(ctx, p.list) && p.mode === 'exclude') throw new ActionError('There is no list to narrow yet. Ask for one first, for example "who expires this week".', { status: 422, code: 'no_list' });
      if (p.criterion === 'plan' && !(p.plan?.id && p.plan.resolved)) {
        const r = await resolvePlan(ctx, p.plan || {});
        if (r.ask) return { ask: { slot: 'plan', ...r.ask } };
        p.plan = { id: r.plan.id, name: r.plan.name, resolved: true };
      }
      if (p.criterion === 'trainer' && !(p.trainer?.id && p.trainer.resolved)) {
        const r = await resolveTrainer(ctx, p.trainer || {});
        if (r.ask) return { ask: { slot: 'trainer', ...r.ask } };
        p.trainer = { id: r.trainer.id, name: r.trainer.name, resolved: true };
      }
      return {};
    },
    async run(ctx, p) {
      const t = ctx.today;
      const dflt = { inactive: 14, expiring: 7, new: 30, visited: 14 };
      const days = Math.max(1, Math.min(365, Number(p.days) || dflt[p.criterion] || 14));
      const [{ members }, visits, coach] = await Promise.all([
        allMembers(ctx, {}),
        ['inactive', 'visited'].includes(p.criterion) ? lastVisits(ctx) : null,
        p.criterion === 'trainer' ? trainerOf(ctx) : null,
      ]);
      const byId = new Map(members.map((m) => [m.id, m]));
      const src = sourceList(ctx, p.list) || { key: null, label: 'members', items: members.filter((m) => m.status !== 'DEACTIVATED').map((m) => ({ id: m.id, name: m.name })), whole: true };
      const test = (m) => {
        switch (p.criterion) {
          case 'paid': return !(Number(m.outstanding) > 0);
          case 'owes': return Number(m.outstanding) > 0;
          case 'active': return RUNNING.has(m.status);
          case 'expired': return ['EXPIRED', 'NO_MEMBERSHIP', 'CANCELLED', 'DEACTIVATED'].includes(m.status);
          case 'frozen': return m.status === 'PAUSED';
          case 'inactive': { const lv = visits.get(m.id); return !lv || lv < shiftDayKey(t, -days); }
          case 'visited': { const lv = visits.get(m.id); return !!lv && lv >= shiftDayKey(t, -days); }
          case 'expiring': return !!m.endDate && m.endDate >= t && m.endDate <= shiftDayKey(t, days);
          case 'new': return !!m.registeredAt && daysBetween(String(m.registeredAt).slice(0, 10), t) <= days;
          case 'plan': return m.plan?.id === p.plan.id;
          case 'trainer': return coach.get(m.id) === p.trainer.id;
          default: return true;
        }
      };
      const kept = []; const dropped = []; const gone = [];
      for (const it of src.items) {
        const m = byId.get(it.id);
        if (!m) { gone.push(it); continue; } // no longer in this gym's directory
        const hit = test(m);
        ((p.mode === 'exclude' ? !hit : hit) ? kept : dropped).push(m);
      }
      const w = WORD[p.criterion];
      const phrase = typeof w === 'function' ? w(p.criterion === 'plan' ? p.plan.name : p.criterion === 'trainer' ? p.trainer.name : days) : w;
      return { src, kept, dropped, gone, phrase, mode: p.mode || 'keep' };
    },
    summarize(ctx, p, r) {
      const how = r.mode === 'exclude' ? `without those who ${r.phrase}` : `only those who ${r.phrase}`;
      const label = (r.src.whole ? `members who ${r.phrase}` : `${r.src.label || 'the list'}, ${how}`).slice(0, 120);
      const gone = r.gone.length ? ` ${plural(r.gone.length, 'member')} from the list ${r.gone.length === 1 ? 'is' : 'are'} no longer in the directory.` : '';
      return {
        text: r.kept.length
          ? r.src.whole ? `${plural(r.kept.length, 'member')} ${r.phrase}: ${nameList(r.kept.map((m) => m.name), 4)}.` : `${plural(r.kept.length, 'member')} left of ${r.src.items.length}${r.dropped.length ? ` -- removed ${r.dropped.length} (${nameList(r.dropped.map((m) => m.name), 3)})` : ''}: ${nameList(r.kept.map((m) => m.name), 4)}.${gone}`
          : r.src.whole ? `No members ${r.phrase.replace(/^have /, 'have ')}.` : `Nobody is left: ${r.mode === 'exclude' ? `all ${r.src.items.length} ${r.phrase}` : `none of the ${r.src.items.length} ${r.phrase}`}.${gone}`,
        display: { type: 'members', label: label[0].toUpperCase() + label.slice(1), total: r.kept.length, items: listItems(r.kept.slice(0, 100), (m) => [STATUS_WORDS[m.status] || m.status, Number(m.outstanding) > 0 ? `owes ₹${Number(m.outstanding).toLocaleString('en-IN')}` : null].filter(Boolean).join(' · ')), basis: { kind: 'actual', note: 'Each member\'s status, balance, plan and visits were read again just now.' } },
        list: { kind: 'members', label, items: r.kept.map((m) => ({ id: m.id, name: m.name })) },
      };
    },
  },

  {
    id: 'lists.show',
    module: 'lists',
    title: 'Show a list again',
    description: 'Show the last list (or a named one from a workflow) again with current status.',
    risk: 'L1',
    permissions: ['members.view'],
    routes: ['GET /manager/members'],
    nav: 'members',
    output: 'members',
    produces: 'members',
    slots: { list: { type: 'text' } },
    examples: ['show that list again', 'show me the outstanding-payment list'],
    async run(ctx, p) {
      const src = sourceList(ctx, p.list);
      if (!src) throw new ActionError('There is no list to show yet.', { status: 422, code: 'no_list' });
      const { members } = await allMembers(ctx, {});
      const byId = new Map(members.map((m) => [m.id, m]));
      return { src, rows: src.items.map((it) => byId.get(it.id)).filter(Boolean) };
    },
    summarize(ctx, p, r) {
      const label = r.src.label || 'Your list';
      return {
        text: `${label[0].toUpperCase() + label.slice(1)}: ${plural(r.rows.length, 'member')} -- ${nameList(r.rows.map((m) => m.name), 5)}.`,
        display: { type: 'members', label: label[0].toUpperCase() + label.slice(1), total: r.rows.length, items: listItems(r.rows.slice(0, 100), (m) => [STATUS_WORDS[m.status] || m.status, Number(m.outstanding) > 0 ? `owes ₹${Number(m.outstanding).toLocaleString('en-IN')}` : null].filter(Boolean).join(' · ')) },
        list: { kind: 'members', label: r.src.label, items: r.rows.map((m) => ({ id: m.id, name: m.name })) },
      };
    },
  },
];
