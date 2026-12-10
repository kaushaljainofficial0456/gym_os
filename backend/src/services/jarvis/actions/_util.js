// Small helpers shared by the action modules. Every read and write goes
// through ctx.call -- the same routes, permission checks and validation the
// Manager Portal uses.
import { ActionError } from '../errors.js';
import { resolveMember } from '../resolve.js';

export async function get(ctx, path, query) {
  const res = await ctx.call('GET', path, { query });
  if (res.status >= 400) throw ActionError.fromRoute(res);
  return res.body;
}

export async function send(ctx, method, path, body, fallback) {
  const res = await ctx.call(method, path, { body });
  if (res.status >= 400) throw ActionError.fromRoute(res, fallback);
  return res.body || {};
}

/** Resolve the `member` slot in place; returns an ask when it can't. */
export async function needMember(ctx, p, purpose) {
  if (p.member?.id && p.member.resolved) return null;
  const r = await resolveMember(ctx, p.member || {}, { purpose });
  if (r.ask) return { slot: 'member', ...r.ask };
  p.member = { ...r.member, resolved: true };
  return null;
}

/** The member's detail page data: memberships, payments, attendance. */
export async function memberDetail(ctx, memberId) {
  return get(ctx, `/manager/members/${encodeURIComponent(memberId)}`);
}

/**
 * The membership an action should act on: the current one, else the most
 * recent that is not cancelled. Null when the member has none.
 */
export function targetMembership(detail) {
  if (detail?.current?.id) return detail.current;
  const list = (detail?.memberships || []).filter((m) => !['CANCELLED', 'REFUNDED', 'TRANSFERRED'].includes(m.status));
  return list.sort((a, b) => String(b.endDate).localeCompare(String(a.endDate)))[0] || null;
}

export const memberRef = (m) => ({ id: m.id, name: m.name });

export const STATUS_WORDS = {
  ACTIVE: 'active', EXPIRING: 'expiring soon', EXPIRED: 'expired', PENDING_PAYMENT: 'waiting for payment', PAUSED: 'frozen',
  UPCOMING: 'starting soon', CANCELLED: 'cancelled', NO_MEMBERSHIP: 'without a membership', DEACTIVATED: 'deactivated',
};

export const METHOD_WORDS = { cash: 'cash', upi: 'UPI', bank_transfer: 'bank transfer', card: 'card', other: 'other' };

/** Page through the member directory (100 a page), at most `maxPages`. */
export async function allMembers(ctx, query, { maxPages = 30 } = {}) {
  const out = [];
  let page = 1;
  let pages = 1;
  let truncated = false;
  do {
    const body = await get(ctx, '/manager/members', { ...query, pageSize: 100, page });
    out.push(...(body.members || []));
    pages = body.pages || 1;
    page += 1;
    if (page > maxPages && page <= pages) { truncated = true; break; }
  } while (page <= pages);
  return { members: out, truncated };
}

export const listItems = (members, sub) => members.map((m) => ({ id: m.id, name: m.name, sub: sub ? sub(m) : undefined }));
