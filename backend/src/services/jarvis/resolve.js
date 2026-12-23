// ============================================================
// RESOLUTION -- turning what the owner said into ids, through the same
// search the front desk uses (/manager/search, /manager/plans,
// /admin/trainers). Never a guess: one clear match is used, several close
// ones become a question with options, none becomes "I couldn't find".
// ============================================================
import { ActionError } from './errors.js';

export const norm = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();

export function levenshtein(a, b) {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const cur = [i];
    for (let j = 1; j <= b.length; j += 1) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
}
export const similarity = (a, b) => {
  const x = norm(a); const y = norm(b);
  if (!x || !y) return 0;
  return 1 - levenshtein(x, y) / Math.max(x.length, y.length);
};

/**
 * How a name SOUNDS, for names a speech recogniser spells its own way:
 * Rahul/Raul, Priya/Preeya, Kabir/Kabeer, Vikram/Wikram, Bhavna/Bavna,
 * Shreya/Sreya, Mohammed/Mohamad. Indian names in Latin letters have many
 * spellings; these are the common ones folded together.
 */
export function soundKey(word) {
  let w = norm(word).replace(/\s+/g, '');
  if (!w) return '';
  w = w.replace(/(?!^)h(?=[aeiou]|$)/g, (h, i) => (/[cskpbdtgj]/.test(w[i - 1]) ? h : '')).replace(/ch/g, 'C').replace(/sh/g, 's').replace(/ph/g, 'f').replace(/bh/g, 'b').replace(/dh/g, 'd').replace(/th/g, 't')
    .replace(/kh/g, 'k').replace(/gh/g, 'g').replace(/jh/g, 'j').replace(/c/g, 'k').replace(/C/g, 'c').replace(/q/g, 'k')
    .replace(/x/g, 'ks').replace(/w/g, 'v').replace(/z/g, 'j')
    .replace(/(ee|ii|ey|ie)/g, 'i').replace(/(oo|uu|ou)/g, 'u').replace(/aa/g, 'a').replace(/(ai|ei|ay)/g, 'e').replace(/au/g, 'o')
    .replace(/y$/, 'i').replace(/(?!^)h/g, '').replace(/(.)\1+/g, '$1');
  if (w.length > 3) w = w.replace(/a$/, '');
  return w;
}

/** How alike two names sound, 0..1 (token by token, as nameScore does). */
export function soundScore(query, name) {
  const qt = norm(query).split(' ').filter(Boolean).map(soundKey);
  const nt = norm(name).split(' ').filter(Boolean).map(soundKey);
  if (!qt.length || !nt.length) return 0;
  const sim = (a, b) => (a === b ? 1 : 1 - levenshtein(a, b) / Math.max(a.length, b.length));
  const per = qt.map((t) => Math.max(...nt.map((w) => sim(t, w))));
  if (per.some((v) => v < 0.6)) return 0;
  return per.reduce((s, v) => s + v, 0) / per.length;
}

/** How well a spoken name matches a stored name, 0..1. */
export function nameScore(query, name) {
  const q = norm(query);
  const n = norm(name);
  if (!q || !n) return 0;
  if (q === n) return 1;
  const qt = q.split(' ');
  const nt = n.split(' ');
  if (n.startsWith(`${q} `) || n.startsWith(q)) return qt.length > 1 ? 0.96 : 0.92;
  // Every spoken token matches the start of some name token ("rahul s").
  if (qt.every((t) => nt.some((w) => w.startsWith(t)))) return 0.9;
  if (nt.includes(qt[0]) && qt.length === 1) return 0.88; // surname alone
  // Fuzzy: best token-to-token similarity, averaged over spoken tokens.
  const per = qt.map((t) => Math.max(...nt.map((w) => similarity(t, w))));
  const avg = per.reduce((s, v) => s + v, 0) / per.length;
  // A spoken word with no plausible counterpart ("Vikram B" against
  // "Vikram A") rules the name out: whole-string similarity would otherwise
  // let a short wrong surname through on the strength of the first name.
  // Sounds the same, spelt differently: a strong match, just short of an
  // exact one, so a real exact match elsewhere still wins.
  const sound = soundScore(q, n);
  const heard = sound >= 0.999 ? 0.9 : sound * 0.84;
  if (per.some((v) => v < 0.5)) return Math.max(avg * 0.9, heard);
  return Math.max(avg * 0.9, similarity(q, n) * 0.9, heard);
}

/** Rank candidates; decide if one clearly wins. */
export function pick(query, candidates, nameOf = (c) => c.name) {
  const ranked = candidates
    .map((c) => ({ c, score: nameScore(query, nameOf(c)) }))
    .filter((x) => x.score >= 0.7)
    .sort((a, b) => b.score - a.score);
  if (!ranked.length) return { none: true };
  const [best, second] = ranked;
  const clear = best.score >= 0.86 && (!second || best.score - second.score >= 0.06 || (best.score === 1 && second.score < 1));
  if (clear) return { one: best.c, score: best.score };
  const close = ranked.filter((x) => x.score >= best.score - 0.08).slice(0, 5).map((x) => x.c);
  if (close.length === 1 && best.score >= 0.78) return { one: best.c, score: best.score };
  return { many: close };
}

/** The gym's members, for sound-alike matching (at most 1,000, read once per request). */
async function roster_(ctx) {
  if (ctx._roster) return ctx._roster;
  const out = [];
  for (let page = 1; page <= 10; page += 1) {
    const res = await ctx.call('GET', '/manager/members', { query: { pageSize: 100, page } });
    if (res.status >= 400) break;
    // the directory nests the plan; the search route sends its name flat
    out.push(...(res.body?.members || []).map((m) => ({ ...m, planName: m.plan?.name || null })));
    if (page >= (res.body?.pages || 1)) break;
  }
  ctx._roster = out;
  return out;
}

async function search(ctx, q) {
  const res = await ctx.call('GET', '/manager/search', { query: { q } });
  if (res.status >= 400) throw ActionError.fromRoute(res);
  return res.body?.members || [];
}

/**
 * A member from a spoken name or a reference to the last result.
 * Returns { member } | { ask: { question, options } } and throws when the
 * name matches nobody.
 */
export async function resolveMember(ctx, raw, { purpose = 'that' } = {}) {
  if (raw?.id) return { member: { id: raw.id, name: raw.name || null } };
  if (raw?.ref) {
    // "him", "her", "that member": whichever was mentioned last -- a
    // single member, or a list (one item is that member; several is a
    // question, never a guess).
    const c = ctx.conv?.context || {};
    const listFirst = c.lastRef === 'list' || !c.lastMember;
    if (listFirst && c.lastList?.items?.length === 1) return { member: c.lastList.items[0] };
    if (listFirst && c.lastList?.items?.length > 1) {
      return { ask: { question: 'Which of them do you mean?', options: c.lastList.items.slice(0, 6).map((m) => ({ label: m.name, value: m.name, id: m.id })) } };
    }
    if (c.lastMember) return { member: c.lastMember };
    return { ask: { question: `Which member do you mean for ${purpose}?`, options: [] } };
  }
  const name = String(raw?.name || '').trim();
  if (!name) return { ask: { question: 'Which member?', options: [] } };
  let found = await search(ctx, name);
  // "Manojs membership", typed without the apostrophe: nobody is called
  // "Manojs", so try "Manoj" -- only when the name as said found no one.
  if (!found.length && /[a-z]{3}s$/i.test(name) && !/ss$/i.test(name)) {
    const bare = name.replace(/s$/i, '');
    const again = await search(ctx, bare);
    const hit = pick(bare, again);
    if (hit.one && hit.score >= 0.9) return { member: { id: hit.one.id, name: hit.one.name, status: hit.one.status, planName: hit.one.planName, endDate: hit.one.endDate, outstanding: hit.one.outstanding } };
  }
  if (!found.length) {
    const tokens = norm(name).split(' ').filter((t) => t.length >= 3);
    const seen = new Map();
    for (const t of tokens) for (const m of await search(ctx, t)) seen.set(m.id, m);
    if (!seen.size && tokens[0]) for (const m of await search(ctx, tokens[0].slice(0, 3))) seen.set(m.id, m);
    found = [...seen.values()];
  }
  // Still nobody, or nobody close: the recogniser may have spelt the name
  // its own way ("Raul" for Rahul). Compare how the names sound, across
  // the gym's own roster (read once per request, through the same route).
  let out = pick(name, found);
  if (out.none) {
    const roster = await roster_(ctx);
    const close = roster.filter((m) => soundScore(name, m.name) >= 0.75);
    if (close.length) out = pick(name, close);
  }
  if (out.one) return { member: { id: out.one.id, name: out.one.name, status: out.one.status, planName: out.one.planName, endDate: out.one.endDate, outstanding: out.one.outstanding } };
  if (out.many) {
    return {
      ask: {
        question: out.many.length === 1 ? `Did you mean ${out.many[0].name}?` : `I found more than one ${name}. Which one?`,
        // Two members can share a name: each option carries its id (kept in
        // the server's own conversation state, never taken from the client)
        // and a label that tells them apart, which is what a tap sends back.
        options: out.many.map((m) => {
          const hint = [m.planName, m.phone ? `…${String(m.phone).slice(-4)}` : null].filter(Boolean).join(' · ');
          return { label: hint ? `${m.name} · ${hint}` : m.name, value: m.name, id: m.id, hint };
        }),
      },
    };
  }
  throw new ActionError(`I couldn't find a member called ${name}.`, { status: 404, code: 'member_not_found' });
}

/** Several members: a reference to the last list, or names. */
export async function resolveMembers(ctx, raw) {
  if (Array.isArray(raw?.ids) && raw.ids.length) return { members: raw.ids.map((x) => (typeof x === 'object' ? x : { id: x })) };
  if (raw?.list) {
    // A list a workflow named ("the ready-to-renew list"). Server-held
    // context; the ids are checked again by the route each action calls.
    const l = ctx.conv?.context?.lists?.[raw.list];
    if (!l?.items?.length) return { ask: { question: 'That list is no longer available. Ask me for it again first.', options: [] } };
    return { members: l.items, label: l.label || null };
  }
  if (raw?.ref) {
    // "them": the last list, unless a single member was mentioned since.
    const c = ctx.conv?.context || {};
    const useMember = c.lastMember && (c.lastRef === 'member' || !c.lastList?.items?.length);
    const items = useMember ? [c.lastMember] : (c.lastList?.items || []);
    if (!items.length) return { ask: { question: 'Which members? Ask me for a list first, for example "who expires this week".', options: [] } };
    return { members: items, label: useMember ? null : c.lastList?.label || null };
  }
  if (Array.isArray(raw?.names) && raw.names.length) {
    const members = [];
    for (const n of raw.names) {
      const r = await resolveMember(ctx, { name: n });
      if (r.ask) return r;
      members.push(r.member);
    }
    return { members };
  }
  return { ask: { question: 'Which members?', options: [] } };
}

export async function loadTrainers(ctx) {
  const res = await ctx.call('GET', '/admin/trainers');
  if (res.status >= 400) throw ActionError.fromRoute(res);
  return res.body?.trainers || [];
}

export async function resolveTrainer(ctx, raw) {
  const trainers = (await loadTrainers(ctx)).filter((t) => t.active !== false);
  if (raw?.id) {
    const t = trainers.find((x) => x.id === raw.id);
    if (!t) throw new ActionError('That trainer is not on this gym\'s roster.', { status: 422, code: 'trainer_not_in_gym' });
    return { trainer: t };
  }
  const name = String(raw?.name || '').trim();
  if (!trainers.length) throw new ActionError('This gym has no trainers yet. Invite one from Front desk → Join codes.', { status: 422, code: 'no_trainers' });
  if (!name) return { ask: { question: 'Which trainer?', options: trainers.slice(0, 6).map((t) => ({ label: t.name, value: t.name })) } };
  const out = pick(name, trainers);
  if (out.one) return { trainer: out.one };
  if (out.many) return { ask: { question: `Which trainer do you mean?`, options: out.many.map((t) => ({ label: t.name, value: t.name })) } };
  throw new ActionError(`I couldn't find a trainer called ${name}. Your trainers are ${trainers.slice(0, 5).map((t) => t.name).join(', ')}.`, { status: 404, code: 'trainer_not_found' });
}

export async function loadPlans(ctx) {
  const res = await ctx.call('GET', '/manager/plans');
  if (res.status >= 400) throw ActionError.fromRoute(res);
  return res.body?.plans || [];
}

const UNIT_MONTHS = { day: 1 / 30, week: 7 / 30, month: 1, year: 12 };

/** A plan by name ("quarterly", "Gold") or by length ("3 months"). */
export async function resolvePlan(ctx, raw) {
  const plans = await loadPlans(ctx);
  if (!plans.length) throw new ActionError('This gym has no membership plans yet. Create one in the Manager Portal → Plans.', { status: 422, code: 'no_plans' });
  if (raw?.id) {
    const p = plans.find((x) => x.id === raw.id);
    if (!p) throw new ActionError('That plan is not available at this gym.', { status: 422, code: 'plan_not_found' });
    return { plan: p };
  }
  if (raw?.months) {
    const byLen = plans.filter((p) => Math.abs(p.durationCount * (UNIT_MONTHS[p.durationUnit] || 1) - raw.months) < 0.01);
    if (byLen.length === 1) return { plan: byLen[0] };
    if (byLen.length > 1 && !raw.name) return { ask: { question: 'Which plan?', options: byLen.map((p) => ({ label: `${p.name} · ₹${p.price.toLocaleString('en-IN')}`, value: p.name })) } };
  }
  if (raw?.name) {
    const out = pick(raw.name, plans);
    if (out.one) return { plan: out.one };
    if (out.many) return { ask: { question: 'Which plan?', options: out.many.map((p) => ({ label: `${p.name} · ₹${p.price.toLocaleString('en-IN')}`, value: p.name })) } };
  }
  return { ask: { question: 'Which plan?', options: plans.slice(0, 6).map((p) => ({ label: [p.name, `₹${p.price.toLocaleString('en-IN')}`, String(p.durationLabel || '').toLowerCase() === String(p.name).toLowerCase() ? null : p.durationLabel].filter(Boolean).join(' · '), value: p.name })) } };
}
