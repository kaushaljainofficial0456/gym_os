// The gym itself: how busy it is right now, its opening hours, and its own
// details (name, phone, address…). Each goes through the owner's own
// routes -- the Live crowd card, Front desk > Access settings and
// Settings > Gym details -- so the same checks apply.
import { ActionError } from '../errors.js';
import { get, send } from './_util.js';
import { sayTime, GYM_FIELDS } from '../gymWords.js';

const hoursText = (o, c) => (o && c ? `${sayTime(o)} to ${sayTime(c)}` : 'not set');
const fieldLabel = (f) => GYM_FIELDS[f]?.label || f;
const shown = (f, v) => (v === null || v === undefined || v === '' ? 'empty' : f === 'crowd_capacity' ? `${v} people` : String(v));

export default [
  {
    id: 'attendance.crowd',
    module: 'attendance',
    title: 'Live crowd',
    description: 'How many people are in the gym right now, and how busy it is.',
    risk: 'L1',
    permissions: ['attendance.view'],
    slots: {},
    examples: ['how many people are in the gym right now', 'is the gym busy', 'abhi gym mein kitne log hain'],
    async run(ctx) { return get(ctx, '/admin/crowd'); },
    summarize(ctx, p, r) {
      if (!r || r.enabled === false) {
        return { text: 'Live crowd is turned off, so I can\'t tell how many are inside. Turn it on in Front desk, Live crowd.', navigate: { page: 'crowd' } };
      }
      const c = r.crowd || {};
      const n = r.current ?? c.occupancyCount ?? null;
      if (c.status === 'closed') return { text: `The gym is closed right now${r.hours?.open ? `. It opens at ${sayTime(r.hours.open)}` : ''}.`, display: { type: 'metric', label: 'Live crowd', value: 'Closed' }, navigate: { page: 'crowd' } };
      if (c.status === 'unavailable') return { text: "I can't tell how busy it is right now -- no check-ins or door events have come in yet today.", navigate: { page: 'crowd' } };
      const many = n === null ? '' : `${n} ${n === 1 ? 'person is' : 'people are'} in the gym right now`;
      const level = c.label && !/inside/i.test(c.label) ? c.label.toLowerCase() : '';
      const text = many ? `${many}${level ? ` -- ${level}` : ''}${r.capacity ? `, out of ${r.capacity}` : ''}.` : `The gym is ${level || 'open'} right now.`;
      return {
        text: text.replace(/^./, (x) => x.toUpperCase()),
        display: { type: 'metric', label: 'In the gym now', value: n ?? (c.label || '—'), sub: [level, r.capacity ? `capacity ${r.capacity}` : null, r.source === 'manual_checkin' ? 'from check-ins' : r.source === 'access_control' ? 'from the door' : null].filter(Boolean).join(' · '), basis: { kind: 'actual', note: 'The same count as the Live crowd page.' } },
        navigate: { page: 'crowd' },
      };
    },
  },

  {
    id: 'gym.hours',
    module: 'settings',
    title: 'Opening hours',
    description: "The gym's opening and closing time.",
    risk: 'L1',
    permissions: ['attendance.view'],
    slots: {},
    examples: ['what are the gym timings', 'when do we open', 'gym kab khulta hai'],
    async run(ctx) { return get(ctx, '/admin/access/settings'); },
    summarize(ctx, p, r) {
      const s = r?.settings || {};
      if (!s.crowd_open_time || !s.crowd_close_time) return { text: "Your opening hours aren't set yet. Say \"set the gym timings to 6 am to 10 pm\".", navigate: { page: 'crowd' } };
      return { text: `The gym is open ${hoursText(s.crowd_open_time, s.crowd_close_time)}.`, display: { type: 'metric', label: 'Opening hours', value: hoursText(s.crowd_open_time, s.crowd_close_time) }, navigate: { page: 'crowd' } };
    },
  },

  {
    id: 'settings.hours',
    module: 'settings',
    title: 'Change opening hours',
    description: "Set when the gym opens and closes. Live crowd shows 'closed' outside these hours.",
    risk: 'L2',
    confirm: true,
    permissions: ['staff.manage'],
    slots: {
      open: { type: 'text', ask: 'What time does the gym open?' },
      close: { type: 'text', ask: 'And what time does it close?' },
    },
    examples: ['change the gym timings to 6 am to 10 pm', 'we now close at 11 pm', 'gym subah 5 baje khulega'],
    describe: (p) => `Change opening hours${p.open && p.close ? ` to ${hoursText(p.open, p.close)}` : ''}`,
    async prepare(ctx, p) {
      const cur = (await get(ctx, '/admin/access/settings')).settings || {};
      const valid = (v) => typeof v === 'string' && /^\d{2}:\d{2}$/.test(v);
      p.open = valid(p.open) ? p.open : (valid(cur.crowd_open_time) && valid(p.close) ? cur.crowd_open_time : null);
      p.close = valid(p.close) ? p.close : (valid(cur.crowd_close_time) && p.open ? cur.crowd_close_time : null);
      if (!p.open) return { ask: { slot: 'open', question: 'What time should the gym open and close? For example "6 am to 10 pm".' } };
      if (!p.close) return { ask: { slot: 'close', question: `Opening at ${sayTime(p.open)}. What time should it close?` } };
      if (p.open === p.close) throw new ActionError('Opening and closing can\'t be the same time.', { status: 422, code: 'bad_hours' });
      p.before = { open: cur.crowd_open_time ?? null, close: cur.crowd_close_time ?? null };
      if (cur.crowd_open_time === p.open && cur.crowd_close_time === p.close) throw new ActionError(`The gym is already open ${hoursText(p.open, p.close)}.`, { status: 409, code: 'no_change' });
      return { preview: { title: `Open ${hoursText(p.open, p.close)}`, lines: [['Now', hoursText(cur.crowd_open_time, cur.crowd_close_time)], ['After', hoursText(p.open, p.close)], ['Where it shows', 'Live crowd says "closed" outside these hours']] } };
    },
    async run(ctx, p) { return send(ctx, 'PUT', '/admin/access/settings', { crowd_open_time: p.open, crowd_close_time: p.close }); },
    undo: {
      label: 'Change it back',
      keep: ['before'],
      available: (p) => !!p.before,
      async run(ctx, p) {
        await send(ctx, 'PUT', '/admin/access/settings', { crowd_open_time: p.before.open, crowd_close_time: p.before.close });
        return `Opening hours are back to ${hoursText(p.before.open, p.before.close)}.`;
      },
    },
    async verify(ctx, p) { const s = (await get(ctx, '/admin/access/settings')).settings || {}; return { ok: s.crowd_open_time === p.open && s.crowd_close_time === p.close }; },
    summarize(ctx, p) {
      return { text: `Done. The gym is now open ${hoursText(p.open, p.close)}.`, display: { type: 'done', items: [['Opening hours', hoursText(p.open, p.close)]] }, navigate: { page: 'crowd' } };
    },
  },

  {
    id: 'settings.gym_details',
    module: 'settings',
    title: "Change your gym's details",
    description: "Change the gym's name, tagline, phone, email, address, city, website, Instagram or capacity, as on Settings > Gym details.",
    risk: 'L2',
    confirm: true,
    permissions: ['staff.manage'],
    slots: {
      field: { type: 'enum', values: Object.keys(GYM_FIELDS), required: true, ask: 'What should I change: the gym name, phone, email, address, website or Instagram?' },
      value: { type: 'text', ask: 'What should it be?' },
    },
    examples: ['change the gym phone number to 9876543210', 'update the gym address to 12 MG Road, Indore', 'change my gym name to Iron Temple'],
    describe: (p) => (p.field ? `Change the ${fieldLabel(p.field)}${p.value ? ` to ${shown(p.field, p.value)}` : ''}` : "Change your gym's details"),
    async prepare(ctx, p) {
      if (!GYM_FIELDS[p.field]) return { ask: { slot: 'field', question: 'What should I change: the gym name, phone, email, address, website or Instagram?', options: [['Gym name', 'brand_name'], ['Phone number', 'contact_phone'], ['Address', 'address'], ['Email', 'contact_email']].map(([label, value]) => ({ label, value })) } };
      if (p.value === null || p.value === undefined || p.value === '') return { ask: { slot: 'value', question: `What should the ${fieldLabel(p.field)} be?` } };
      let v = p.value;
      if (p.field === 'contact_phone') { v = String(v).replace(/[^\d+]/g, ''); if (v.replace(/\D/g, '').length < 8) return { ask: { slot: 'value', question: `That doesn't look like a phone number. What's the ${fieldLabel(p.field)}?` } }; }
      if (p.field === 'contact_email' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(v))) return { ask: { slot: 'value', question: 'That doesn\'t look like an email address. What\'s the gym\'s email?' } };
      if (p.field === 'crowd_capacity') { v = Number(String(v).replace(/[^\d]/g, '')); if (!(v >= 1 && v <= 20000)) return { ask: { slot: 'value', question: 'How many people can the gym hold at once?' } }; }
      if (typeof v === 'string') v = v.trim().slice(0, GYM_FIELDS[p.field].max);
      p.value = v;
      const cur = (await get(ctx, '/admin/settings')).settings || {};
      if (String(cur[p.field] ?? '') === String(v)) throw new ActionError(`The ${fieldLabel(p.field)} is already ${shown(p.field, v)}.`, { status: 409, code: 'no_change' });
      p.previous = cur[p.field] ?? null;
      return { preview: { title: `Change the ${fieldLabel(p.field)}`, lines: [['Now', shown(p.field, cur[p.field])], ['After', shown(p.field, v)], ...(p.field === 'brand_name' ? [['Who sees it', 'Your members, in their app']] : [])] } };
    },
    async run(ctx, p) { return send(ctx, 'PUT', '/admin/settings', { [p.field]: p.value }); },
    undo: {
      label: 'Change it back',
      keep: ['field', 'previous', 'value'],
      available: (p) => p.field in GYM_FIELDS,
      async run(ctx, p) {
        await send(ctx, 'PUT', '/admin/settings', { [p.field]: p.previous ?? '' });
        return `The ${fieldLabel(p.field)} is back to ${shown(p.field, p.previous)}.`;
      },
    },
    async verify(ctx, p) { const s = (await get(ctx, '/admin/settings')).settings || {}; return { ok: String(s[p.field] ?? '') === String(p.value) }; },
    summarize(ctx, p) {
      return { text: `Done. The ${fieldLabel(p.field)} is now ${shown(p.field, p.value)}.`, display: { type: 'done', items: [[fieldLabel(p.field).replace(/^./, (x) => x.toUpperCase()), shown(p.field, p.value)]] }, navigate: { page: 'gym_settings' } };
    },
  },
];
