// ============================================================
// PAY NOW -- the member's own page behind a fee reminder's link.
//
// A fee reminder (WhatsApp "Pay now" button, or {pay_link} in a message)
// opens /pay/<token>. The page shows what that member owes the gym RIGHT
// NOW and a "Pay with UPI" button that opens their UPI app (GPay, PhonePe,
// Paytm...) with the gym's UPI id and the amount filled in. The money goes
// straight to the gym's own UPI: no payment gateway, no fee, nothing held by
// Barbell.
//
// Because the money does not pass through Barbell, nothing can confirm it
// automatically. "I've paid" puts the member in the owner's "Needs your
// attention" list with the UPI reference they typed, so the desk checks its
// UPI app and records the payment (which also stops the reminders).
//
// What the token reveals: the gym's name, the member's FIRST name and the
// amount owed. Nothing else about the member, and nothing about anyone else.
// ============================================================
import { readPayToken } from './config.js';
import { firstName } from './render.js';
import { openCallback } from './studio.js';

const err = (msg, status = 422) => Object.assign(new Error(msg), { status });
const r2 = (v) => Math.round(Number(v || 0) * 100) / 100;

/** name@bank, the shape every UPI app accepts. */
export const UPI_ID = /^[a-zA-Z0-9.\-_]{2,256}@[a-zA-Z][a-zA-Z0-9.\-]{1,63}$/;
export const isUpiId = (v) => UPI_ID.test(String(v || '').trim());

/** upi://pay?... -- the UPI deep link (NPCI's URL scheme) with the amount filled in. */
export function upiLink({ vpa, payee, amount, note }) {
  const q = new URLSearchParams();
  q.set('pa', String(vpa).trim());
  if (payee) q.set('pn', String(payee).slice(0, 50));
  if (Number(amount) > 0) q.set('am', r2(amount).toFixed(2));
  q.set('cu', 'INR');
  if (note) q.set('tn', String(note).slice(0, 50));
  return `upi://pay?${q.toString()}`;
}

const TERMINAL = new Set(['cancelled', 'refunded', 'transferred']);

/** What one member owes their gym now: payable minus payments and adjustments, per membership. */
export async function outstandingFor(db, orgId, clientId) {
  const subs = await db.q('SELECT id, amount, status FROM subscriptions WHERE org_id = ? AND client_id = ?', [orgId, clientId]);
  let owed = 0;
  for (const s of subs) {
    if (TERMINAL.has(String(s.status || '').toLowerCase())) continue;
    const p = await db.q1(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE org_id = ? AND subscription_id = ? AND status = 'paid'`, [orgId, s.id]);
    const a = await db.q1('SELECT COALESCE(SUM(amount), 0) AS s FROM payment_adjustments WHERE org_id = ? AND subscription_id = ?', [orgId, s.id]);
    owed += Math.max(0, Number(s.amount || 0) - Number(p?.s || 0) - Number(a?.s || 0));
  }
  return r2(owed);
}

async function memberOf(db, token) {
  const clientId = readPayToken(token);
  if (!clientId) throw err('This link is not valid', 404);
  const c = await db.q1(
    `SELECT c.id, c.org_id, c.trainer_id, COALESCE(u.name, c.display_name) AS name, COALESCE(u.phone, c.phone) AS phone
       FROM clients c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ?`, [clientId]);
  if (!c) throw err('This link is not valid', 404);
  return c;
}

/** Everything the public pay page shows. */
export async function payPage(db, token) {
  const c = await memberOf(db, token);
  const org = await db.q1('SELECT name FROM organizations WHERE id = ?', [c.org_id]);
  const s = await db.q1('SELECT gym_display_name, upi_id, upi_name FROM followup_settings WHERE org_id = ?', [c.org_id]);
  const gym = s?.gym_display_name || org?.name || 'Your gym';
  const amount = await outstandingFor(db, c.org_id, c.id);
  const name = firstName(c.name) || null;
  const upi = s?.upi_id && isUpiId(s.upi_id)
    ? { id: s.upi_id, payee: s.upi_name || gym, link: amount > 0 ? upiLink({ vpa: s.upi_id, payee: s.upi_name || gym, amount, note: `${gym} membership${name ? ` - ${name}` : ''}` }) : null }
    : null;
  return { gym, name, amount, currency: 'INR', upi };
}

/**
 * The member says they paid. Opens a call back for the desk (one at a time
 * per member: a second tap while one is open changes nothing).
 */
export async function reportPaid(db, token, { reference = null } = {}) {
  const c = await memberOf(db, token);
  const amount = await outstandingFor(db, c.org_id, c.id);
  if (amount <= 0) return { ok: true, nothing_due: true };
  const ref = reference ? String(reference).replace(/[^\w-]/g, '').slice(0, 40) : '';
  await openCallback(db, {
    orgId: c.org_id, clientId: c.id, phone: c.phone || null, channel: 'whatsapp', priority: 'normal',
    reason: `Says they paid ₹${amount.toLocaleString('en-IN')} by UPI${ref ? ` (UPI ref ${ref})` : ''}. Check your UPI app, then record the payment.`,
  });
  return { ok: true };
}
