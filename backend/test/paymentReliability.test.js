// ============================================================
// PAYMENT RELIABILITY — the gym-package payment path end to end at the
// HTTP route level (auth + enterprise routes, the real webhook route with
// its raw body), against the mock provider and Razorpay-shaped webhook
// bodies (https://razorpay.com/docs/webhooks/payloads/payments/ and
// .../payloads/refunds/).
//
// What it pins down:
//   - one invoice per paid order, whether the browser callback or the
//     webhook confirms it first, issued in the payment's own transaction;
//   - no duplicate payment history, invoices or subscriptions however
//     often or concurrently a payment is confirmed;
//   - refunds made in the Razorpay dashboard (refund.* webhooks) update the
//     refund, order and subscription records; pending is never "done";
//   - failures roll back and recover on retry.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { resetRateLimits } from '../src/rateLimit.js';
import {
  _resetMockProviderStateForTests, _setMockRefundOutcomeForTests, _signRawBodyForTests, mockSimulateCheckout,
} from '../src/services/payments/paymentProvider.js';
import { initiateRefund, remainingRefundable } from '../src/services/payments/refunds.js';
import { issueInvoice } from '../src/services/payments/invoices.js';
import { renderInvoicePdf } from '../src/services/payments/invoicePdf.js';
import { applyPaymentIntegritySqlite } from '../scripts/lib/paymentIntegritySchema.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');

/** In-memory SQLite with the real schema + the payment-integrity
 *  constraints, and a fault injector: db.failNext(/regex/) makes the next
 *  matching write throw, inside or outside a transaction. */
async function memDb() {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec(schema);
  for (const ddl of ['contact_email TEXT', 'contact_phone TEXT', 'address TEXT', 'city TEXT', 'country TEXT', 'logo_url TEXT', 'website TEXT', 'instagram_url TEXT', 'description TEXT']) {
    raw.exec(`ALTER TABLE gym_settings ADD COLUMN ${ddl}`);
  }
  raw.exec(`ALTER TABLE trainers ADD COLUMN status TEXT NOT NULL DEFAULT 'ACTIVE'`);
  raw.exec(`ALTER TABLE packages ADD COLUMN status TEXT NOT NULL DEFAULT 'active'`);
  for (const ddl of ['data_json TEXT', `channel TEXT NOT NULL DEFAULT 'in_app'`]) {
    try { raw.exec(`ALTER TABLE notifications ADD COLUMN ${ddl}`); } catch {}
  }
  raw.exec(`ALTER TABLE subscriptions ADD COLUMN lifecycle_status TEXT`);
  const integrity = await applyPaymentIntegritySqlite(raw, () => {});
  assert.deepEqual(integrity.skipped, [], 'all payment-integrity indexes exist');

  let failRule = null;
  const guard = (sql) => {
    if (failRule && failRule.test(sql)) { failRule = null; throw new Error('simulated database failure'); }
  };
  const mk = () => ({
    driver: 'sqlite',
    async q(sql, params = []) { const s = raw.prepare(sql); return params.length ? s.all(...params) : s.all(); },
    async q1(sql, params = []) { return (await mk().q(sql, params))[0] || null; },
    async run(sql, params = []) { guard(sql); const s = raw.prepare(sql); const r = params.length ? s.run(...params) : s.run(); return { changes: Number(r.changes) }; },
    async tx(fn) {
      raw.exec('BEGIN');
      try { const out = await fn(mk()); raw.exec('COMMIT'); return out; }
      catch (e) { try { raw.exec('ROLLBACK'); } catch {} throw e; }
    },
    raw,
  });
  const db = mk();
  db.failNext = (re) => { failRule = re; };
  return db;
}

async function seedPricing(db) {
  const t = '2026-01-01T00:00:00Z';
  await db.run(`INSERT INTO sk_packages (id, name, client_capacity, price, currency, duration_days, version, status, effective_from, created_at) VALUES
    ('p75', '75 Clients', 75, 12000, 'INR', 365, 1, 'active', ?, ?)`, [t, t]);
}

async function startApp(db) {
  const authRoutes = (await import('../src/routes/auth.js')).default;
  const enterpriseRoutes = (await import('../src/routes/enterprise.js')).default;
  const app = express();
  // Exactly as index.js: the webhook gets the raw bytes it was signed over.
  app.use('/api/enterprise/payment/webhook', express.raw({ type: 'application/json', limit: '1mb' }));
  app.use(express.json());
  app.use('/api/auth', authRoutes(db));
  app.use('/api/enterprise', enterpriseRoutes(db));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => res.status(err.status || 500).json({ error: err.code || 'server_error' }));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, body, token) => {
    resetRateLimits();
    const res = await fetch(`${base}${p}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    let json = null; try { json = await res.json(); } catch {}
    return { status: res.status, json };
  };
  const webhook = async (bodyObj, { signature, rawBody } = {}) => {
    resetRateLimits();
    const body = rawBody ?? JSON.stringify(bodyObj);
    const res = await fetch(`${base}/api/enterprise/payment/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Razorpay-Signature': signature ?? _signRawBodyForTests(body) },
      body,
    });
    return res.status;
  };
  const close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return { call, webhook, close };
}

let gymSeq = 0;
/** A new gym with an unpaid 75-client package order. */
async function gymWithOrder(api) {
  gymSeq += 1;
  const signup = await api.call('POST', '/api/auth/setup-org', {
    orgName: `Reliability Gym ${gymSeq}`, ownerName: 'Owner Test', email: `owner${gymSeq}@reliability.test`, password: 'ownerpass1',
  });
  assert.equal(signup.status, 201, JSON.stringify(signup.json));
  const token = signup.json.token;
  const orgId = signup.json.user.orgId;
  const quote = await api.call('POST', '/api/enterprise/billing/quote', { kind: 'ORG_PACKAGE', capacity: 75 }, token);
  assert.equal(quote.status, 200);
  const order = await api.call('POST', '/api/enterprise/payment/order', { quoteId: quote.json.quote.id }, token);
  assert.equal(order.status, 200);
  return { token, orgId, order: order.json.order };
}

const paise = (rupees) => Math.round(rupees * 100);

/** Razorpay payment.captured / payment.failed / order.paid body. */
function paymentEvent(event, order, paymentId, { amount = order.amount } = {}) {
  const payment = { id: paymentId, entity: 'payment', amount: paise(amount), currency: 'INR', status: event === 'payment.failed' ? 'failed' : 'captured', order_id: order.provider_order_id, captured: event !== 'payment.failed' };
  const payload = { payment: { entity: payment } };
  if (event === 'order.paid') payload.order = { entity: { id: order.provider_order_id, entity: 'order', amount: paise(order.amount), currency: 'INR', status: 'paid' } };
  return { entity: 'event', account_id: 'acc_test', event, contains: Object.keys(payload), payload, created_at: Math.floor(Date.now() / 1000) };
}

/** Razorpay refund.created / refund.processed / refund.failed body:
 *  payload.refund.entity + payload.payment.entity. */
function refundEvent(event, order, paymentId, { refundId, amount, status, notes = {}, refundedSoFar = amount }) {
  const full = refundedSoFar >= order.amount;
  return {
    entity: 'event', account_id: 'acc_test', event, contains: ['refund', 'payment'],
    payload: {
      refund: { entity: { id: refundId, entity: 'refund', amount: paise(amount), currency: 'INR', payment_id: paymentId, notes, receipt: null, status, speed_processed: 'normal', speed_requested: 'normal', created_at: Math.floor(Date.now() / 1000) } },
      payment: { entity: { id: paymentId, entity: 'payment', amount: paise(order.amount), currency: 'INR', status: full ? 'refunded' : 'captured', order_id: order.provider_order_id, amount_refunded: paise(refundedSoFar), refund_status: full ? 'full' : 'partial', captured: true } },
    },
    created_at: Math.floor(Date.now() / 1000),
  };
}

async function pay(api, g) {
  const s = mockSimulateCheckout(g.order.provider_order_id);
  const r = await api.call('POST', '/api/enterprise/payment/verify', { orderId: g.order.id, providerPaymentId: s.paymentId, signature: s.signature }, g.token);
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return s;
}

const count = async (db, sql, params) => Number((await db.q1(`SELECT COUNT(*) AS n FROM ${sql}`, params)).n);
const billing = async (db, orgId) => (await db.q1('SELECT status FROM org_billing_state WHERE org_id = ?', [orgId]))?.status;
const orderStatus = async (db, orderId) => (await db.q1('SELECT status FROM payment_orders WHERE id = ?', [orderId])).status;
const activeSubs = (db, orgId) => count(db, `org_subscriptions WHERE org_id = ? AND status = 'ACTIVE'`, [orgId]);
const successTxns = (db, orderId) => count(db, `payment_transactions WHERE order_id = ? AND status = 'SUCCESS'`, [orderId]);
const invoiceCount = (db, orderId) => count(db, 'invoices WHERE order_id = ?', [orderId]);
/** Lets a crashed webhook's event row be re-attempted (it is "stale" after 30 s). */
const ageEvents = (db) => db.run(`UPDATE payment_events SET created_at = '2000-01-01T00:00:00.000Z' WHERE processed_at IS NULL`);

async function setup(t) {
  const db = await memDb();
  await seedPricing(db);
  const api = await startApp(db);
  t.after(() => api.close());
  return { db, api };
}

test.beforeEach(() => { resetRateLimits(); _resetMockProviderStateForTests(); });

// ---------------- 1. browser callback ----------------
test('1. payment success through the browser callback activates the gym with the right plan, expiry and one invoice', async (t) => {
  const { db, api } = await setup(t);
  const g = await gymWithOrder(api);
  assert.notEqual(await billing(db, g.orgId), 'ACTIVE', 'unpaid: not active');
  const s = await pay(api, g);

  assert.equal(await billing(db, g.orgId), 'ACTIVE');
  const sub = await db.q1(`SELECT * FROM org_subscriptions WHERE org_id = ? AND status = 'ACTIVE'`, [g.orgId]);
  assert.equal(sub.client_capacity, 75);
  assert.equal(Math.round((Date.parse(sub.end_date) - Date.parse(sub.start_date)) / 86_400_000), 365);
  assert.equal(await successTxns(db, g.order.id), 1);

  const inv = await db.q1('SELECT * FROM invoices WHERE order_id = ?', [g.order.id]);
  assert.equal(inv.org_id, g.orgId, 'the right gym');
  assert.equal(inv.subject_type, 'ORG_PACKAGE', 'the plan it paid for');
  assert.equal(inv.amount, 12000);
  assert.equal(inv.provider_payment_id, s.paymentId, 'the payment id');
  assert.match(inv.invoice_number, /^SKOS-\d{4}-[0-9A-Z]{6}$/, 'same numbering format as before');
  assert.ok(inv.issued_at.startsWith(new Date().toISOString().slice(0, 10)), 'dated today');
});

// ---------------- 2 + 3. webhook first ----------------
test('2+3. payment success through the webhook alone (browser closed) activates the gym AND issues its invoice', async (t) => {
  const { db, api } = await setup(t);
  const g = await gymWithOrder(api);
  const s = mockSimulateCheckout(g.order.provider_order_id); // paid at Razorpay; the browser never calls back
  assert.equal(await api.webhook(paymentEvent('payment.captured', g.order, s.paymentId)), 200);

  assert.equal(await billing(db, g.orgId), 'ACTIVE');
  assert.equal(await orderStatus(db, g.order.id), 'SUCCESS');
  assert.equal(await invoiceCount(db, g.order.id), 1, 'invoice issued through the webhook');
  const inv = await db.q1('SELECT * FROM invoices WHERE order_id = ?', [g.order.id]);
  assert.equal(inv.provider_payment_id, s.paymentId);
  assert.equal(inv.amount, 12000);

  const listed = await api.call('GET', '/api/enterprise/invoices', undefined, g.token);
  assert.equal(listed.json.invoices.length, 1, 'the owner sees it');
  const pdf = await renderInvoicePdf(db, { invoiceId: inv.id, orgId: g.orgId });
  assert.ok(Buffer.isBuffer(pdf) && pdf.subarray(0, 4).toString() === '%PDF', 'and it renders');
});

// ---------------- 4. duplicate invoices ----------------
test('4. one invoice per payment: webhook, callback, replays and direct re-issues never add a second', async (t) => {
  const { db, api } = await setup(t);
  const g = await gymWithOrder(api);
  const s = mockSimulateCheckout(g.order.provider_order_id);
  await api.webhook(paymentEvent('payment.captured', g.order, s.paymentId));
  await api.webhook(paymentEvent('order.paid', g.order, s.paymentId));
  await api.call('POST', '/api/enterprise/payment/verify', { orderId: g.order.id, providerPaymentId: s.paymentId, signature: s.signature }, g.token);
  await api.call('POST', '/api/enterprise/payment/verify', { orderId: g.order.id, providerPaymentId: s.paymentId, signature: s.signature }, g.token);
  const order = await db.q1('SELECT * FROM payment_orders WHERE id = ?', [g.order.id]);
  const again = await Promise.all([issueInvoice(db, order), issueInvoice(db, order), issueInvoice(db, order)]);
  assert.equal(new Set(again.map((i) => i.id)).size, 1, 'every call returns the same invoice');
  assert.equal(await invoiceCount(db, g.order.id), 1);
  // The database itself refuses a second invoice for the order.
  await assert.rejects(db.run(
    `INSERT INTO invoices (id, invoice_number, order_id, org_id, subject_type, amount, currency, tax_amount, status, issued_at, created_at)
     VALUES ('inv_dup', 'SKOS-2026-DUP000', ?, ?, 'ORG_PACKAGE', 12000, 'INR', 0, 'ISSUED', '2026-01-01', '2026-01-01')`, [g.order.id, g.orgId]), /UNIQUE/);
});

// ---------------- 5. duplicate payment history ----------------
test('5. repeated verification and duplicate failure webhooks add no duplicate payment history', async (t) => {
  const { db, api } = await setup(t);
  const g = await gymWithOrder(api);
  const s = mockSimulateCheckout(g.order.provider_order_id);
  for (let i = 0; i < 5; i += 1) {
    const r = await api.call('POST', '/api/enterprise/payment/verify', { orderId: g.order.id, providerPaymentId: s.paymentId, signature: s.signature }, g.token);
    assert.equal(r.status, 200);
  }
  assert.equal(await count(db, 'payment_transactions WHERE order_id = ?', [g.order.id]), 1, 'one history row');
  assert.equal(await activeSubs(db, g.orgId), 1);
  assert.equal(await invoiceCount(db, g.order.id), 1);

  const g2 = await gymWithOrder(api);
  const failed = paymentEvent('payment.failed', g2.order, 'pay_failed_1');
  await api.webhook(failed);
  await api.webhook(failed);
  await api.webhook({ ...failed, created_at: failed.created_at + 1 }); // a re-sent copy, new bytes
  assert.equal(await count(db, `payment_transactions WHERE order_id = ? AND status = 'FAILED'`, [g2.order.id]), 1);
  assert.equal(await orderStatus(db, g2.order.id), 'FAILED');
  assert.notEqual(await billing(db, g2.orgId), 'ACTIVE');
});

// ---------------- 6. full refund in the Razorpay dashboard ----------------
test('6. a full refund made in the Razorpay dashboard: pending first (nothing changes), then processed (order refunded, gym cancelled)', async (t) => {
  const { db, api } = await setup(t);
  const g = await gymWithOrder(api);
  const s = await pay(api, g);

  assert.equal(await api.webhook(refundEvent('refund.created', g.order, s.paymentId, { refundId: 'rfnd_dash_1', amount: 12000, status: 'pending' })), 200);
  let r = await db.q1('SELECT * FROM refunds WHERE provider_refund_id = ?', ['rfnd_dash_1']);
  assert.equal(r.status, 'PROCESSING', 'pending is never shown as completed');
  assert.equal(r.provider_status, 'pending');
  assert.equal(r.org_id, g.orgId, 'matched to the right gym');
  assert.equal(await orderStatus(db, g.order.id), 'SUCCESS');
  assert.equal(await billing(db, g.orgId), 'ACTIVE', 'a pending refund changes nothing yet');

  assert.equal(await api.webhook(refundEvent('refund.processed', g.order, s.paymentId, { refundId: 'rfnd_dash_1', amount: 12000, status: 'processed' })), 200);
  r = await db.q1('SELECT * FROM refunds WHERE provider_refund_id = ?', ['rfnd_dash_1']);
  assert.equal(r.status, 'SUCCESS');
  assert.equal(r.type, 'FULL');
  assert.equal(await count(db, 'refunds WHERE payment_order_id = ?', [g.order.id]), 1, 'one record for one refund');
  assert.equal(await orderStatus(db, g.order.id), 'REFUNDED');
  assert.equal(await billing(db, g.orgId), 'CANCELLED');
  assert.equal(await activeSubs(db, g.orgId), 0);
  assert.equal(await invoiceCount(db, g.order.id), 1, 'the invoice (history) is kept');
});

// ---------------- 7. partial refund ----------------
test('7. partial refunds: the gym stays active until the refunds add up to the whole payment', async (t) => {
  const { db, api } = await setup(t);
  const g = await gymWithOrder(api);
  const s = await pay(api, g);

  await api.webhook(refundEvent('refund.processed', g.order, s.paymentId, { refundId: 'rfnd_part_1', amount: 3000, status: 'processed', refundedSoFar: 3000 }));
  assert.equal(await orderStatus(db, g.order.id), 'PARTIALLY_REFUNDED');
  assert.equal(await billing(db, g.orgId), 'ACTIVE', 'a partial refund is a price adjustment, not a cancellation');
  assert.equal((await db.q1('SELECT type FROM refunds WHERE provider_refund_id = ?', ['rfnd_part_1'])).type, 'PARTIAL');
  assert.equal((await remainingRefundable(db, g.order.id)).remaining, 9000);

  await api.webhook(refundEvent('refund.processed', g.order, s.paymentId, { refundId: 'rfnd_part_2', amount: 9000, status: 'processed', refundedSoFar: 12000 }));
  assert.equal(await count(db, 'refunds WHERE payment_order_id = ?', [g.order.id]), 2, 'two refunds, two records');
  assert.equal(await orderStatus(db, g.order.id), 'REFUNDED');
  assert.equal(await billing(db, g.orgId), 'CANCELLED');
});

// ---------------- 8. pending refund (app-initiated) ----------------
test('8. an app refund Razorpay reports as pending stays PROCESSING; the refund.processed webhook completes the SAME record', async (t) => {
  const { db, api } = await setup(t);
  const g = await gymWithOrder(api);
  const s = await pay(api, g);
  _setMockRefundOutcomeForTests('pending');

  const res = await initiateRefund(db, { orderId: g.order.id, orgId: g.orgId, reason: 'test', initiatedBy: null });
  assert.equal(res.ok, true);
  assert.equal(res.pending, true);
  assert.equal(res.refund.status, 'PROCESSING');
  assert.equal(res.refund.provider_status, 'pending');
  assert.equal(await orderStatus(db, g.order.id), 'SUCCESS', 'not refunded until Razorpay says so');
  assert.equal(await billing(db, g.orgId), 'ACTIVE');
  assert.equal((await remainingRefundable(db, g.order.id)).remaining, 0, 'the pending amount is held');
  const second = await initiateRefund(db, { orderId: g.order.id, orgId: g.orgId, amount: 1, initiatedBy: null });
  assert.equal(second.ok, false, 'no second refund while the first is pending');

  await api.webhook(refundEvent('refund.processed', g.order, s.paymentId, {
    refundId: res.refund.provider_refund_id, amount: 12000, status: 'processed', notes: { barbell_refund_id: res.refund.id },
  }));
  const done = await db.q1('SELECT * FROM refunds WHERE id = ?', [res.refund.id]);
  assert.equal(done.status, 'SUCCESS');
  assert.equal(await count(db, 'refunds WHERE payment_order_id = ?', [g.order.id]), 1, 'the webhook completed the app refund, not a copy of it');
  assert.equal(await orderStatus(db, g.order.id), 'REFUNDED');
  assert.equal(await billing(db, g.orgId), 'CANCELLED');
});

test('8b. a refund webhook that beats the API response still lands on the app refund record (matched through its notes)', async (t) => {
  const { db, api } = await setup(t);
  const g = await gymWithOrder(api);
  const s = await pay(api, g);
  // The app wrote its REQUESTED row; Razorpay's webhook arrives before the API answer was saved.
  await db.run(`INSERT INTO refunds (id, payment_order_id, org_id, type, amount, currency, status, created_at, updated_at)
    VALUES ('rfnd_app_early', ?, ?, 'FULL', 12000, 'INR', 'REQUESTED', '2026-01-01', '2026-01-01')`, [g.order.id, g.orgId]);
  await api.webhook(refundEvent('refund.processed', g.order, s.paymentId, { refundId: 'rfnd_rzp_early', amount: 12000, status: 'processed', notes: { barbell_refund_id: 'rfnd_app_early' } }));
  const row = await db.q1('SELECT * FROM refunds WHERE id = ?', ['rfnd_app_early']);
  assert.equal(row.provider_refund_id, 'rfnd_rzp_early');
  assert.equal(row.status, 'SUCCESS');
  assert.equal(await count(db, 'refunds WHERE payment_order_id = ?', [g.order.id]), 1);
});

// ---------------- 9. failed refund ----------------
test('9. failed refunds: the app call failing, or Razorpay failing a pending refund, change nothing else', async (t) => {
  const { db, api } = await setup(t);
  const g = await gymWithOrder(api);
  const s = await pay(api, g);

  _setMockRefundOutcomeForTests('failed');
  const res = await initiateRefund(db, { orderId: g.order.id, orgId: g.orgId, initiatedBy: null });
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'provider_refund_failed');
  assert.equal(res.refund.status, 'FAILED');

  _setMockRefundOutcomeForTests('error');
  const res2 = await initiateRefund(db, { orderId: g.order.id, orgId: g.orgId, initiatedBy: null });
  assert.equal(res2.ok, false);
  assert.equal(await count(db, `refunds WHERE payment_order_id = ? AND status = 'FAILED'`, [g.order.id]), 2);

  await api.webhook(refundEvent('refund.created', g.order, s.paymentId, { refundId: 'rfnd_fail_dash', amount: 12000, status: 'pending' }));
  await api.webhook(refundEvent('refund.failed', g.order, s.paymentId, { refundId: 'rfnd_fail_dash', amount: 12000, status: 'failed' }));
  const r = await db.q1('SELECT * FROM refunds WHERE provider_refund_id = ?', ['rfnd_fail_dash']);
  assert.equal(r.status, 'FAILED');
  assert.ok(r.failure_reason);
  assert.equal(await orderStatus(db, g.order.id), 'SUCCESS');
  assert.equal(await billing(db, g.orgId), 'ACTIVE');
  assert.equal((await remainingRefundable(db, g.order.id)).remaining, 12000, 'a failed refund releases its amount');
});

// ---------------- 10. duplicate refund webhooks ----------------
test('10. the same refund webhook delivered repeatedly, or out of order, is recorded once and never un-done', async (t) => {
  const { db, api } = await setup(t);
  const g = await gymWithOrder(api);
  const s = await pay(api, g);
  const processed = refundEvent('refund.processed', g.order, s.paymentId, { refundId: 'rfnd_dup', amount: 12000, status: 'processed' });
  const codes = await Promise.all([api.webhook(processed), api.webhook(processed), api.webhook(processed)]);
  assert.deepEqual(codes, [200, 200, 200]);
  // refund.created arriving AFTER refund.processed (Razorpay does not guarantee order).
  await api.webhook(refundEvent('refund.created', g.order, s.paymentId, { refundId: 'rfnd_dup', amount: 12000, status: 'pending' }));
  assert.equal(await count(db, 'refunds WHERE provider_refund_id = ?', ['rfnd_dup']), 1);
  assert.equal((await db.q1('SELECT status FROM refunds WHERE provider_refund_id = ?', ['rfnd_dup'])).status, 'SUCCESS', 'stays processed');
  assert.equal(await orderStatus(db, g.order.id), 'REFUNDED');
});

// ---------------- 11. late payment webhook after refund ----------------
test('11. a payment webhook arriving after a refund never re-activates the gym', async (t) => {
  const { db, api } = await setup(t);
  const g = await gymWithOrder(api);
  const s = await pay(api, g);
  await api.webhook(refundEvent('refund.processed', g.order, s.paymentId, { refundId: 'rfnd_late', amount: 12000, status: 'processed' }));
  assert.equal(await billing(db, g.orgId), 'CANCELLED');

  await api.webhook(paymentEvent('payment.captured', g.order, s.paymentId));
  await api.webhook(paymentEvent('order.paid', g.order, s.paymentId));
  await api.webhook(paymentEvent('payment.failed', g.order, s.paymentId));
  await api.call('POST', '/api/enterprise/payment/verify', { orderId: g.order.id, providerPaymentId: s.paymentId, signature: s.signature }, g.token);
  assert.equal(await orderStatus(db, g.order.id), 'REFUNDED');
  assert.equal(await billing(db, g.orgId), 'CANCELLED');
  assert.equal(await activeSubs(db, g.orgId), 0);
  assert.equal(await successTxns(db, g.order.id), 1);
  assert.equal(await invoiceCount(db, g.order.id), 1);

  // A partial refund is guarded the same way.
  const g2 = await gymWithOrder(api);
  const s2 = await pay(api, g2);
  await api.webhook(refundEvent('refund.processed', g2.order, s2.paymentId, { refundId: 'rfnd_late_p', amount: 2000, status: 'processed', refundedSoFar: 2000 }));
  await api.webhook(paymentEvent('payment.captured', g2.order, s2.paymentId));
  assert.equal(await orderStatus(db, g2.order.id), 'PARTIALLY_REFUNDED');
  assert.equal(await activeSubs(db, g2.orgId), 1);
});

// ---------------- 12. simultaneous callback + webhook ----------------
test('12. browser callback and webhooks at the same moment: one activation, one history row, one invoice', async (t) => {
  const { db, api } = await setup(t);
  const g = await gymWithOrder(api);
  const s = mockSimulateCheckout(g.order.provider_order_id);
  const verify = () => api.call('POST', '/api/enterprise/payment/verify', { orderId: g.order.id, providerPaymentId: s.paymentId, signature: s.signature }, g.token);
  const results = await Promise.all([
    verify(), api.webhook(paymentEvent('payment.captured', g.order, s.paymentId)), verify(),
    api.webhook(paymentEvent('order.paid', g.order, s.paymentId)), verify(),
  ]);
  assert.deepEqual([results[0].status, results[1], results[2].status, results[3], results[4].status], [200, 200, 200, 200, 200]);
  assert.equal(await activeSubs(db, g.orgId), 1);
  assert.equal(await count(db, 'org_subscriptions WHERE org_id = ?', [g.orgId]), 1);
  assert.equal(await successTxns(db, g.order.id), 1);
  assert.equal(await invoiceCount(db, g.order.id), 1);
});

// ---------------- 13. DB failure during invoice creation ----------------
test('13. a database failure while issuing the invoice rolls the whole payment back; the retry completes it once', async (t) => {
  const { db, api } = await setup(t);
  const g = await gymWithOrder(api);
  const s = mockSimulateCheckout(g.order.provider_order_id);

  db.failNext(/INSERT INTO invoices/);
  const first = await api.call('POST', '/api/enterprise/payment/verify', { orderId: g.order.id, providerPaymentId: s.paymentId, signature: s.signature }, g.token);
  assert.equal(first.status, 500);
  assert.equal(await orderStatus(db, g.order.id), 'CREATED', 'not marked paid');
  assert.equal(await count(db, 'payment_transactions WHERE order_id = ?', [g.order.id]), 0, 'no half-written history');
  assert.notEqual(await billing(db, g.orgId), 'ACTIVE', 'not activated without its invoice');
  assert.equal(await invoiceCount(db, g.order.id), 0);

  // The webhook can fail the same way; Razorpay retries it.
  db.failNext(/INSERT INTO invoices/);
  assert.equal(await api.webhook(paymentEvent('payment.captured', g.order, s.paymentId)), 500);
  assert.equal(await orderStatus(db, g.order.id), 'CREATED');
  await ageEvents(db);
  assert.equal(await api.webhook(paymentEvent('payment.captured', g.order, s.paymentId)), 200, 'the retry succeeds');

  assert.equal(await billing(db, g.orgId), 'ACTIVE');
  assert.equal(await invoiceCount(db, g.order.id), 1);
  assert.equal(await successTxns(db, g.order.id), 1);
  const late = await api.call('POST', '/api/enterprise/payment/verify', { orderId: g.order.id, providerPaymentId: s.paymentId, signature: s.signature }, g.token);
  assert.equal(late.status, 200);
  assert.equal(await invoiceCount(db, g.order.id), 1);
});

test('13b. an order paid before this fix with no invoice gets exactly one on its next confirmation', async (t) => {
  const { db, api } = await setup(t);
  const g = await gymWithOrder(api);
  const s = await pay(api, g);
  await db.run('DELETE FROM invoices WHERE order_id = ?', [g.order.id]); // the old webhook-first gap
  await api.call('POST', '/api/enterprise/payment/verify', { orderId: g.order.id, providerPaymentId: s.paymentId, signature: s.signature }, g.token);
  assert.equal(await invoiceCount(db, g.order.id), 1);
  assert.equal(await successTxns(db, g.order.id), 1, 'and still no duplicate history');
});

// ---------------- 14. DB failure during refund processing ----------------
test('14. a database failure while recording a refund webhook changes nothing; Razorpay\'s retry records it once', async (t) => {
  const { db, api } = await setup(t);
  const g = await gymWithOrder(api);
  const s = await pay(api, g);
  const processed = refundEvent('refund.processed', g.order, s.paymentId, { refundId: 'rfnd_crash', amount: 12000, status: 'processed' });

  db.failNext(/INSERT INTO refunds/);
  assert.equal(await api.webhook(processed), 500, 'a 500 makes Razorpay retry');
  assert.equal(await count(db, 'refunds WHERE payment_order_id = ?', [g.order.id]), 0);
  assert.equal(await orderStatus(db, g.order.id), 'SUCCESS');
  assert.equal(await billing(db, g.orgId), 'ACTIVE');

  // A failure while settling the order (after the refund row) also rolls back that step.
  await ageEvents(db);
  db.failNext(/UPDATE org_subscriptions SET status = 'CANCELLED'/);
  assert.equal(await api.webhook(processed), 500);
  assert.equal(await orderStatus(db, g.order.id), 'SUCCESS', 'order not half-settled');
  assert.equal(await billing(db, g.orgId), 'ACTIVE');

  await ageEvents(db);
  assert.equal(await api.webhook(processed), 200);
  assert.equal(await count(db, 'refunds WHERE payment_order_id = ?', [g.order.id]), 1);
  assert.equal(await orderStatus(db, g.order.id), 'REFUNDED');
  assert.equal(await billing(db, g.orgId), 'CANCELLED');
});

// ---------------- 15. incorrect signatures ----------------
test('15. incorrect signatures are rejected and change nothing (payment and refund webhooks, checkout callback)', async (t) => {
  const { db, api } = await setup(t);
  const g = await gymWithOrder(api);
  const s = mockSimulateCheckout(g.order.provider_order_id);

  assert.equal(await api.webhook(paymentEvent('payment.captured', g.order, s.paymentId), { signature: 'f'.repeat(64) }), 401);
  assert.equal(await api.webhook(paymentEvent('payment.captured', g.order, s.paymentId), { signature: '' }), 401);
  // Signed body, then tampered (an underpayment dressed up as the full amount).
  const genuine = JSON.stringify(paymentEvent('payment.captured', g.order, s.paymentId, { amount: 1 }));
  const tampered = genuine.replace('"amount":100', `"amount":${paise(12000)}`);
  assert.notEqual(tampered, genuine);
  assert.equal(await api.webhook(null, { rawBody: tampered, signature: _signRawBodyForTests(genuine) }), 401);
  const forged = await api.call('POST', '/api/enterprise/payment/verify', { orderId: g.order.id, providerPaymentId: s.paymentId, signature: '0'.repeat(64) }, g.token);
  assert.equal(forged.status, 422);
  assert.equal(await orderStatus(db, g.order.id), 'CREATED');
  assert.notEqual(await billing(db, g.orgId), 'ACTIVE');
  assert.equal(await count(db, 'payment_events', []), 0, 'unverified bodies are not even logged');

  await pay(api, g);
  assert.equal(await api.webhook(refundEvent('refund.processed', g.order, s.paymentId, { refundId: 'rfnd_forged', amount: 12000, status: 'processed' }), { signature: 'a'.repeat(64) }), 401);
  assert.equal(await count(db, 'refunds', []), 0);
  assert.equal(await billing(db, g.orgId), 'ACTIVE');
});

test('15b. a correctly signed refund that does not match the gym\'s payment is logged and ignored', async (t) => {
  const { db, api } = await setup(t);
  const g = await gymWithOrder(api);
  await pay(api, g);
  // Right order, wrong payment id.
  assert.equal(await api.webhook(refundEvent('refund.processed', g.order, 'pay_someone_else', { refundId: 'rfnd_wrong', amount: 12000, status: 'processed' })), 200);
  assert.equal(await count(db, 'refunds', []), 0);
  assert.equal(await orderStatus(db, g.order.id), 'SUCCESS');
  assert.equal(await billing(db, g.orgId), 'ACTIVE');
});
