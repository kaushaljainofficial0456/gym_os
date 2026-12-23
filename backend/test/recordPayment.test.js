// ============================================================
// "RECORD PAYMENT" BOOKS THE MONEY AGAINST WHAT IS ACTUALLY OWED.
//
// The owner's POST /api/admin/payments picked the membership by its
// payment_status label. The label is not the debt (services/manager/
// ledger.js), so money landed on a cancelled or settled membership, or on
// none at all, and the member still owed it. It also only cleared the label
// when ONE payment covered the whole price, and took more than was owed.
//
// Every case is checked the way the owner sees it: Home's "to collect"
// drops by exactly what was paid.
//
// SQLite by default; with TEST_DATABASE_URL the same tests run on PostgreSQL
// (CI does), plus the double-tap race that needs a real server.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, member, owner, key, today, count } from './helpers/jarvisWorld.js';
import { PG_URL, pgPoolDb } from './helpers/followupsDb.js';
import { shiftDayKey } from '../src/utils/time.js';

const pay = (w, clientId, amount, extra = {}, org = 'A') => w.call('POST', '/admin/payments', {
  token: owner(org), body: { client_id: clientId, amount, method: 'cash', ...extra },
});
const toCollect = async (w, org = 'A') => {
  const r = await w.call('GET', '/dashboard/pulse', { token: owner(org) });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  return r.body.money.outstandingAmount;
};
const labelOf = async (w, subId) => (await w.db.q1('SELECT payment_status FROM subscriptions WHERE id = ?', [subId])).payment_status;
const bookedOn = async (w, paymentId) => (await w.db.q1('SELECT subscription_id FROM payments WHERE id = ?', [paymentId])).subscription_id;
const paymentsIn = (w, org = 'A') => count(w.db, 'SELECT COUNT(*) AS n FROM payments WHERE org_id = ?', [org]);
const setLabel = (w, subId, label) => w.db.run('UPDATE subscriptions SET payment_status = ? WHERE id = ?', [label, subId]);

/** Another membership for the same person, straight into the table. */
async function alsoHas(w, clientId, { id, amount = 1200, label = 'pending', lifecycle = 'ACTIVE', start, end, org = 'A' }) {
  const status = { ACTIVE: 'active', CANCELLED: 'cancelled', EXPIRED: 'expired' }[lifecycle];
  await w.db.run(
    `INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, start_date, end_date, status, payment_status, lifecycle_status)
     VALUES (?, ?, ?, 'Monthly', ?, ?, ?, ?, ?, ?)`, [id, org, clientId, amount, start, end, status, label, lifecycle]);
  return id;
}

/** Record a payment that must be accepted, and must take exactly that much
 *  off Home's "to collect". */
async function paidOff(w, clientId, amount, extra) {
  const before = await toCollect(w);
  const r = await pay(w, clientId, amount, extra);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(await toCollect(w), before - amount, `"to collect" drops by the ${amount} that was paid`);
  return r.body;
}

/** A payment that must be refused, leaving nothing behind. */
async function refused(w, clientId, amount, status, message, extra) {
  const [rows, owed] = [await paymentsIn(w), await toCollect(w)];
  const r = await pay(w, clientId, amount, extra);
  assert.equal(r.status, status, JSON.stringify(r.body));
  assert.match(r.body.error, message);
  assert.equal(await paymentsIn(w), rows, 'nothing was saved');
  assert.equal(await toCollect(w), owed);
}

test('two part payments clear a membership, and it then reads paid', async (t) => {
  const w = await world(t);
  const m = await member(w, 'A', { name: 'Pooja Shah', paid: false }); // 3,000
  await member(w, 'A', { name: 'Someone Else', plan: 'monthly', paid: false }); // 1,200, not hers to clear

  await paidOff(w, m.memberId, 1000);
  assert.equal(await labelOf(w, m.membershipId), 'pending', 'a part payment does not clear it');
  await paidOff(w, m.memberId, 2000);
  assert.equal(await labelOf(w, m.membershipId), 'paid');
  assert.equal(await toCollect(w), 1200);
});

test('a refund counts: what was given back is owed, and paying it again clears it', async (t) => {
  const w = await world(t);
  const m = await member(w, 'A', { name: 'Refund Rhea' }); // paid 3,000
  await w.db.run(
    `INSERT INTO payment_adjustments (id, org_id, client_id, subscription_id, kind, amount, reason, created_by, created_at)
     VALUES ('adj1', 'A', ?, ?, 'REFUND', -500, 'test', 'owner_A', ?)`, [m.memberId, m.membershipId, new Date().toISOString()]);
  await setLabel(w, m.membershipId, 'pending');
  const r = await paidOff(w, m.memberId, 500);
  assert.equal(await bookedOn(w, r.paymentId), m.membershipId);
  assert.equal(await labelOf(w, m.membershipId), 'paid');
});

test('a cancelled membership still labelled pending does not take the money', async (t) => {
  const w = await world(t);
  const m = await member(w, 'A', { name: 'Charu Rao', paid: false }); // 3,000, the real debt
  // It ends later than the real one, which is what the old lookup sorted by.
  const cancelled = await alsoHas(w, m.memberId, { id: 'sub_cancelled', amount: 9000, lifecycle: 'CANCELLED', start: today, end: shiftDayKey(today, 400) });

  const r = await paidOff(w, m.memberId, 3000);
  assert.equal(await bookedOn(w, r.paymentId), m.membershipId);
  assert.equal(await labelOf(w, m.membershipId), 'paid');
  assert.equal(await labelOf(w, cancelled), 'pending', 'left as it was');
});

test('a settled membership still labelled pending does not take the money either', async (t) => {
  const w = await world(t);
  const m = await member(w, 'A', { name: 'Sana Khan' }); // paid in full
  await setLabel(w, m.membershipId, 'pending');
  const old = await alsoHas(w, m.memberId, { id: 'sub_old', lifecycle: 'EXPIRED', start: shiftDayKey(today, -60), end: shiftDayKey(today, -31) });

  const r = await paidOff(w, m.memberId, 1200);
  assert.equal(await bookedOn(w, r.paymentId), old);
  assert.equal(await labelOf(w, old), 'paid');
});

for (const label of ['failed', 'paid', 'overdue']) {
  test(`an unpaid membership labelled "${label}" is still the one being paid`, async (t) => {
    const w = await world(t);
    const m = await member(w, 'A', { name: 'Farah Ali', paid: false });
    await setLabel(w, m.membershipId, label);
    const r = await paidOff(w, m.memberId, 3000);
    assert.equal(await bookedOn(w, r.paymentId), m.membershipId);
    assert.equal(await labelOf(w, m.membershipId), 'paid');
  });
}

test('more than is owed is refused, and nothing is saved', async (t) => {
  const w = await world(t);
  const m = await member(w, 'A', { name: 'Over Om', paid: false });
  await refused(w, m.memberId, 3001, 422, /Only ₹3,000 is outstanding/);
  await paidOff(w, m.memberId, 1000);
  await refused(w, m.memberId, 3000, 422, /Only ₹2,000 is outstanding/);
  assert.equal(await labelOf(w, m.membershipId), 'pending');
});

test('owing on two memberships: the oldest one the payment fits, one payment each', async (t) => {
  const w = await world(t);
  const m = await member(w, 'A', { name: 'Twice Tara', paid: false }); // 3,000
  const old = await alsoHas(w, m.memberId, { id: 'sub_old', lifecycle: 'EXPIRED', start: shiftDayKey(today, -60), end: shiftDayKey(today, -31) }); // 1,200

  // One payment has one membership and one receipt, so a lump sum is not
  // split behind the owner's back; the refusal says what to enter.
  await refused(w, m.memberId, 4200, 422, /₹1,200 for Monthly.*₹3,000 for Quarterly/);

  const first = await paidOff(w, m.memberId, 500);
  assert.equal(await bookedOn(w, first.paymentId), old, 'oldest debt first');
  const whole = await paidOff(w, m.memberId, 3000);
  assert.equal(await bookedOn(w, whole.paymentId), m.membershipId, 'too much for the old one, exactly right for the new one');
  await paidOff(w, m.memberId, 700);
  assert.equal(await toCollect(w), 0);
  assert.deepEqual([await labelOf(w, old), await labelOf(w, m.membershipId)], ['paid', 'paid']);
});

test('someone who owes nothing can still pay: a day pass, a locker, training', async (t) => {
  const w = await world(t);
  await member(w, 'A', { name: 'Still Owing', paid: false });
  const m = await member(w, 'A', { name: 'Paid Priya' });
  const r = await pay(w, m.memberId, 500);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(await bookedOn(w, r.body.paymentId), null, 'not booked against a membership it does not pay for');
  assert.ok(r.body.receipt.number);
  assert.equal(await toCollect(w), 3000, "nobody else's debt moves");
});

test('a named membership must be this member\'s, open, and unpaid', async (t) => {
  const w = await world(t);
  const m = await member(w, 'A', { name: 'Named Nia', paid: false });
  const other = await member(w, 'A', { name: 'Other Ojas', paid: false });
  const elsewhere = await member(w, 'B', { name: 'Gym B', paid: false });
  const cancelled = await alsoHas(w, m.memberId, { id: 'sub_cancelled', lifecycle: 'CANCELLED', start: today, end: shiftDayKey(today, 30) });

  await refused(w, m.memberId, 100, 404, /not found/i, { subscription_id: other.membershipId });
  await refused(w, m.memberId, 100, 404, /not found/i, { subscription_id: elsewhere.membershipId });
  await refused(w, m.memberId, 100, 422, /cancelled/i, { subscription_id: cancelled });
  assert.equal((await pay(w, elsewhere.memberId, 100)).status, 404, "another gym's member");

  const r = await paidOff(w, m.memberId, 3000, { subscription_id: m.membershipId });
  assert.equal(await bookedOn(w, r.paymentId), m.membershipId);
  await refused(w, m.memberId, 100, 422, /Nothing is outstanding/, { subscription_id: m.membershipId });
});

test('a membership waiting for payment starts when it is paid, as it does in the Manager Portal', async (t) => {
  const w = await world(t);
  await w.db.run(`INSERT INTO gym_settings (org_id, membership_activation) VALUES ('A', 'ON_FULL_PAYMENT')`);
  const m = await member(w, 'A', { name: 'Waiting Wasim', paid: false });
  const state = async () => (await w.db.q1('SELECT lifecycle_status, status FROM subscriptions WHERE id = ?', [m.membershipId]));
  assert.equal((await state()).lifecycle_status, 'PENDING_PAYMENT');
  await paidOff(w, m.memberId, 1000);
  assert.equal((await state()).lifecycle_status, 'PENDING_PAYMENT', 'this gym wants the full price first');
  await paidOff(w, m.memberId, 2000);
  assert.deepEqual({ ...(await state()) }, { lifecycle_status: 'ACTIVE', status: 'active' });
});

test('the date, the reference, the receipt and the double-tap guard are as before', async (t) => {
  const w = await world(t);
  const m = await member(w, 'A', { name: 'Receipt Ria', paid: false });
  const day = shiftDayKey(today, -7);
  const r = await paidOff(w, m.memberId, 1000, { paid_on: day, reference: 'UTR 4521', method: 'cheque' });

  const p = await w.db.q1('SELECT * FROM payments WHERE id = ?', [r.paymentId]);
  assert.equal(p.paid_at, `${day}T12:00:00.000Z`);
  assert.equal(p.method, 'cheque');
  const order = await w.db.q1('SELECT * FROM payment_orders WHERE id = ?', [p.external_ref]);
  assert.deepEqual([order.provider, order.provider_order_id, order.subject_id], ['manual', 'UTR 4521', m.membershipId]);
  const invoice = await w.db.q1('SELECT * FROM invoices WHERE order_id = ?', [order.id]);
  assert.equal(invoice.invoice_number, r.receipt.number);
  assert.equal(invoice.issued_at.slice(0, 10), day);

  const again = await pay(w, m.memberId, 1000, { paid_on: day });
  assert.equal(again.status, 409);
  assert.equal(again.body.existingPaymentId, r.paymentId);
  assert.equal(await toCollect(w), 2000);
});

test('the Manager Portal and Record payment see each other\'s payments', async (t) => {
  const w = await world(t);
  const m = await member(w, 'A', { name: 'Both Bela', paid: false });
  const desk = await w.call('POST', `/manager/memberships/${m.membershipId}/payments`, {
    token: owner('A'), body: { amount: 1000, method: 'cash', idempotencyKey: key() },
  });
  assert.equal(desk.status, 201, JSON.stringify(desk.body));
  await refused(w, m.memberId, 3000, 422, /Only ₹2,000 is outstanding/);
  await paidOff(w, m.memberId, 2000);
  const more = await w.call('POST', `/manager/memberships/${m.membershipId}/payments`, {
    token: owner('A'), body: { amount: 10, method: 'cash', idempotencyKey: key() },
  });
  assert.equal(more.status, 422);
  assert.equal(await labelOf(w, m.membershipId), 'paid');
});

test('someone the gym has switched off can still settle what they owe', async (t) => {
  const w = await world(t);
  const m = await member(w, 'A', { name: 'Gone Gauri', paid: false });
  assert.equal((await w.call('POST', `/manager/members/${m.memberId}/deactivate`, { token: owner('A'), body: { reason: 'left town' } })).status, 200);
  const r = await pay(w, m.memberId, 3000);
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(await bookedOn(w, r.body.paymentId), m.membershipId);
  assert.equal((await w.call('GET', `/manager/members/${m.memberId}`, { token: owner('A') })).body.outstanding, 0);
});

// Two requests really in flight together, each on its own connection. Only
// a real server can show this: SQLite runs one request to its end first.
test('PostgreSQL: payments sent at the same moment are counted one after the other', { skip: !PG_URL && 'needs TEST_DATABASE_URL' }, async (t) => {
  const pool = await pgPoolDb({ t });
  const w = await world(t, { db: { ...pool.db, exec: (sql) => pool.admin.query(sql) } });
  const paidRows = async (clientId) => (await w.db.q('SELECT amount FROM payments WHERE client_id = ?', [clientId])).map((p) => Number(p.amount)).sort((a, b) => a - b);
  const codes = (rs) => rs.map((r) => r.status).sort();
  const day = shiftDayKey(today, -3); // typed in after the fact, so paid_at does not give the repeat away

  for (let i = 0; i < 5; i += 1) {
    const twice = await member(w, 'A', { name: `Tap ${i}`, paid: false });
    assert.deepEqual(codes(await Promise.all([1, 2].map(() => pay(w, twice.memberId, 1000, { paid_on: day })))), [201, 409], 'a double tap on a debt');
    assert.deepEqual(await paidRows(twice.memberId), [1000]);

    const loose = await member(w, 'A', { name: `Pass ${i}`, plan: 'monthly' }); // paid 1,200, owes nothing
    assert.deepEqual(codes(await Promise.all([1, 2].map(() => pay(w, loose.memberId, 500, { paid_on: day })))), [201, 409], 'a double tap on a day pass');
    assert.deepEqual(await paidRows(loose.memberId), [500, 1200]);

    const parts = await member(w, 'A', { name: `Parts ${i}`, paid: false });
    assert.deepEqual(codes(await Promise.all([1000, 2000].map((a) => pay(w, parts.memberId, a)))), [201, 201], 'two halves of one debt');
    assert.equal(await labelOf(w, parts.membershipId), 'paid', 'neither missed the other');

    const over = await member(w, 'A', { name: `Over ${i}`, paid: false });
    assert.deepEqual(codes(await Promise.all([2000, 2500].map((a) => pay(w, over.memberId, a)))), [201, 422], 'together they are more than is owed');

    // The Manager Portal's own retry, same request id: saved once, and the
    // second is told so rather than refused.
    const retry = await member(w, 'A', { name: `Retry ${i}`, paid: false });
    const idempotencyKey = key();
    const send = () => w.call('POST', `/manager/memberships/${retry.membershipId}/payments`, { token: owner('A'), body: { amount: 1000, method: 'cash', idempotencyKey } });
    assert.deepEqual(codes(await Promise.all([send(), send()])), [200, 201]);
    assert.deepEqual(await paidRows(retry.memberId), [1000]);
  }
});
