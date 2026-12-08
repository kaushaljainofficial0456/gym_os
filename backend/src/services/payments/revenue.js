// ============================================================
// PHASE 0 (PAY-01): ONE definition of "money collected" for every screen.
//
// Before this, three screens answered "what did the gym take this month"
// three ways: the Manager Portal netted out manual refunds, the Business
// tab counted gross payments, and the Home dashboard summed every payment
// row whatever its status -- and none of them subtracted an online
// (Razorpay) refund, which only ever lands in the `refunds` table and
// leaves the original payments row untouched. So one gym could see three
// different numbers for the same month.
//
//   net = payments with status 'paid'         (by paid_at)
//       + payment_adjustments, signed         (by created_at: a refund is
//                                               money out on the day it
//                                               was given back)
//       - successful online refunds of a member's payment (by updated_at,
//         the moment the provider confirmed it). Only refunds whose order
//         produced a payments row in THIS gym count: the gym's own
//         Barbell-plan refunds are not member revenue.
//
// `from` / `to` are day keys (YYYY-MM-DD), `to` inclusive -- the same
// convention as the Manager Portal's own date range.
// ============================================================
import { shiftDayKey } from '../../utils/time.js';

const paise = (v) => Math.round(Number(v || 0) * 100);
const rupees = (p) => Math.round(p) / 100;

const ONLINE_REFUNDS_SQL = `
  FROM refunds r
 WHERE r.org_id = ? AND r.status = 'SUCCESS'
   AND EXISTS (SELECT 1 FROM payments p WHERE p.org_id = r.org_id AND p.external_ref = r.payment_order_id)`;

/** Net money collected in [from, to]. */
export async function collectedBetween(db, orgId, from, to) {
  const end = shiftDayKey(to, 1);
  const [pays, adjs, refs] = await Promise.all([
    db.q1(`SELECT COALESCE(SUM(amount), 0) AS s, COUNT(*) AS n FROM payments
            WHERE org_id = ? AND status = 'paid' AND paid_at >= ? AND paid_at < ?`, [orgId, from, end]),
    db.q1(`SELECT COALESCE(SUM(amount), 0) AS s FROM payment_adjustments
            WHERE org_id = ? AND created_at >= ? AND created_at < ?`, [orgId, from, end]),
    db.q1(`SELECT COALESCE(SUM(r.amount), 0) AS s ${ONLINE_REFUNDS_SQL} AND r.updated_at >= ? AND r.updated_at < ?`, [orgId, from, end]),
  ]);
  const gross = paise(pays?.s);
  const adjustments = paise(adjs?.s); // signed
  const onlineRefunds = paise(refs?.s); // positive
  return {
    gross: rupees(gross),
    adjustments: rupees(adjustments),
    onlineRefunds: rupees(onlineRefunds),
    net: rupees(gross + adjustments - onlineRefunds),
    count: Number(pays?.n || 0),
  };
}

/** Net collected per calendar month (YYYY-MM), most recent first. Months
 *  with no money movement at all are absent, not zero. */
export async function collectedByMonth(db, orgId) {
  const [pays, adjs, refs] = await Promise.all([
    db.q(`SELECT substr(paid_at, 1, 7) AS month, COALESCE(SUM(amount), 0) AS s FROM payments
           WHERE org_id = ? AND status = 'paid' AND paid_at IS NOT NULL GROUP BY substr(paid_at, 1, 7)`, [orgId]),
    db.q(`SELECT substr(created_at, 1, 7) AS month, COALESCE(SUM(amount), 0) AS s FROM payment_adjustments
           WHERE org_id = ? GROUP BY substr(created_at, 1, 7)`, [orgId]),
    db.q(`SELECT substr(r.updated_at, 1, 7) AS month, COALESCE(SUM(r.amount), 0) AS s ${ONLINE_REFUNDS_SQL}
           GROUP BY substr(r.updated_at, 1, 7)`, [orgId]),
  ]);
  const m = new Map();
  const add = (rows, sign) => { for (const r of rows) m.set(r.month, (m.get(r.month) || 0) + sign * paise(r.s)); };
  add(pays, 1); add(adjs, 1); add(refs, -1);
  return [...m.entries()].sort((a, b) => b[0].localeCompare(a[0])).map(([month, p]) => ({ month, total: rupees(p) }));
}

/** Successful online refunds in [from, to] as rows, for screens that break
 *  money down by method/plan/day (the Manager Portal's reports). */
export async function onlineRefundRows(db, orgId, from, to) {
  return db.q(
    `SELECT r.amount, r.updated_at,
            (SELECT s.plan_name FROM payments p LEFT JOIN subscriptions s ON s.id = p.subscription_id
              WHERE p.org_id = r.org_id AND p.external_ref = r.payment_order_id LIMIT 1) AS plan_name
     ${ONLINE_REFUNDS_SQL} AND r.updated_at >= ? AND r.updated_at < ?`, [orgId, from, shiftDayKey(to, 1)]);
}
