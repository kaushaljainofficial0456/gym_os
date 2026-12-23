// ============================================================
// WHO OWES THE GYM MONEY -- the one definition, for every screen.
//
// Home, the Payments page, the Manager Portal, both assistants and the
// reminders all read this file. They used to work it out separately, and
// Home said "₹9,998 to collect" in a gym where the Members list said
// nobody owed anything: Home added up the FULL price of every membership
// whose payment_status said pending, ignoring the payments already
// recorded against it.
//
//   owed on a membership = its price
//                          - payments recorded against it
//                          - adjustments (refunds and corrections)
//                          never below zero
//   not owed at all        a CANCELLED or REFUNDED membership
//   "owes money"           an ACTIVE member with something owed. Someone the
//                          gym has deactivated is off the to-collect list;
//                          their own page still shows the balance.
//
// `payment_status` never decides whether money is owed. It is a label
// written at one moment -- two part payments can clear a membership and
// leave it reading "pending". It is only used to say which of the people
// who DO owe were marked overdue.
//
// Every query names org_id. No parameter is repeated inside a GROUP BY, so
// they run the same on SQLite and PostgreSQL (test/groupByParamsPg.test.js
// has that story).
// ============================================================
import { toPaise, toRupees, membershipView, pickCurrent, memberStatus } from './memberships.js';

const CLOSED = new Set(['CANCELLED', 'REFUNDED']);
/** Can this membership still have money owed on it? */
export const countsAsOwed = (view) => !CLOSED.has(view.status);
/** What is owed across a member's memberships, in rupees. */
export const outstandingOn = (views) => toRupees(views.filter(countsAsOwed).reduce((s, v) => s + toPaise(v.outstanding), 0));

/** Active as the desk sees it. A member with a Barbell account follows the
 *  account; a member the gym imported (no account yet) follows the
 *  gym's own record (clients.status INACTIVE = deactivated). */
export const isActiveMember = (m) => (m.user_id
  ? !(m.user_active === 0 || m.user_active === '0' || m.user_active === false)
  : (m.client_status ?? m.status) !== 'INACTIVE');

/** On the gym's to-collect list. */
export const owesMoney = (m) => m.active && m.outstanding > 0;
/** The memberships that make up what a member owes. */
export const owedMemberships = (m) => m.memberships.filter((v) => countsAsOwed(v) && v.outstanding > 0);
const isOverdue = (m) => owedMemberships(m).some((v) => ['overdue', 'failed'].includes(v.paymentStatus));

/**
 * Every member of the gym with their memberships and money. `clientIds`
 * narrows it to a few members. Returns { rows, allViews }.
 */
export async function loadLedger(q, orgId, { tz, today, clientIds = null } = {}) {
  const ids = clientIds ? [...new Set(clientIds.filter(Boolean))] : null;
  if (ids && !ids.length) return { rows: [], allViews: [] };
  const only = (col) => (ids ? ` AND ${col} IN (${ids.map(() => '?').join(',')})` : '');
  const params = ids ? [orgId, ...ids] : [orgId];
  const [members, subs, pays, adjs] = await Promise.all([
    q.q(`SELECT c.id, c.user_id, c.created_at, c.sex, c.status AS client_status,
                COALESCE(u.name, c.display_name) AS name, COALESCE(u.email, c.email) AS email, COALESCE(u.phone, c.phone) AS phone, u.active AS user_active
           FROM clients c LEFT JOIN users u ON u.id = c.user_id WHERE c.org_id = ?${only('c.id')}`, params),
    q.q(`SELECT * FROM subscriptions WHERE org_id = ?${only('client_id')}`, params),
    q.q(`SELECT subscription_id, SUM(amount) AS s FROM payments
          WHERE org_id = ? AND status = 'paid' AND subscription_id IS NOT NULL${only('client_id')} GROUP BY subscription_id`, params),
    q.q(`SELECT subscription_id, SUM(amount) AS s FROM payment_adjustments
          WHERE org_id = ? AND subscription_id IS NOT NULL${only('client_id')} GROUP BY subscription_id`, params),
  ]);
  const paid = new Map();
  for (const x of [...pays, ...adjs]) paid.set(x.subscription_id, (paid.get(x.subscription_id) || 0) + toPaise(x.s));
  const viewsBy = new Map();
  const allViews = [];
  for (const s of subs) {
    const v = { ...membershipView(s, paid.get(s.id) || 0, { tz, today }), clientId: s.client_id, paymentStatus: s.payment_status };
    allViews.push(v);
    if (!viewsBy.has(s.client_id)) viewsBy.set(s.client_id, []);
    viewsBy.get(s.client_id).push(v);
  }
  const rows = members.map((m) => {
    const views = viewsBy.get(m.id) || [];
    const current = pickCurrent(views);
    const active = isActiveMember(m);
    return {
      id: m.id, userId: m.user_id || null, name: m.name, email: m.email, phone: m.phone, gender: m.sex || null,
      registeredAt: m.created_at, active, current, outstanding: outstandingOn(views),
      status: memberStatus({ active, current }),
      memberships: views,
    };
  });
  return { rows, allViews };
}

/** The gym's to-collect list and its headline: how much, from how many
 *  PEOPLE (not memberships), and how many of them were marked overdue. */
export function duesSummary(rows) {
  const owing = rows.filter(owesMoney).sort((a, b) => b.outstanding - a.outstanding);
  return {
    owing,
    total: toRupees(owing.reduce((s, m) => s + toPaise(m.outstanding), 0)),
    count: owing.length,
    overdueCount: owing.filter(isOverdue).length,
  };
}
