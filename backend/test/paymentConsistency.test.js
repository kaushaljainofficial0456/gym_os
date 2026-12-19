// ============================================================
// PHASE 0 -- PAYMENT & MEMBERSHIP CONSISTENCY, against the real app.
//
// One month's money movements go through every writer: two desk payments
// (Business tab), a manual refund (Manager Portal), an online payment
// refunded through the provider, a FAILED payment row, and a refund of the
// gym's OWN Barbell plan. Then every screen that reports "collected this
// month" must agree on the same net number:
//
//   Home dashboard   GET /api/dashboard/overview  kpis.monthlyRevenue
//   Business tab     GET /api/dashboard/pulse     money.collectedThisMonth
//   Manager Portal   GET /api/manager/reports     finance.collected
//   Revenue trend    GET /api/dashboard/pulse     series.revenue (this month)
//
//   PAY-01  all four agree, net of manual AND online refunds
//   PAY-02  two partial desk payments that cover the price mark the
//           membership paid (one payment alone used to have to cover it)
//   PAY-03  a full online refund ends the membership the order paid for,
//           not the member's most recent one
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const backendDir = path.resolve(__dirname, '..');
process.env.SQLITE_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'paycons-')), 'p.db');
delete process.env.DATABASE_URL;
for (const script of ['scripts/init-db.js', 'scripts/seed.js']) {
  const r = spawnSync(process.execPath, [script], { cwd: backendDir, env: { ...process.env, DATABASE_URL: '' }, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`${script} failed:\n${r.stderr || r.stdout}`);
}
const { setRateLimitStore } = await import('../src/rateLimit.js');
setRateLimitStore({ increment: async () => ({ count: 0, resetAt: Date.now() }), get: async () => null, set: async () => {}, delete: async () => {} });
const realLog = console.log;
console.log = (...a) => { if (!(typeof a[0] === 'string' && a[0].startsWith('[req]'))) realLog(...a); };
const { buildApp } = await import('../src/index.js');
const app = await buildApp();
const db = app.get('db');
const server = app.listen(0);
await new Promise((r) => server.on('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

const call = async (method, p, { token, body } = {}) => {
  const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await res.json(); } catch { /* none */ }
  return { status: res.status, body: json };
};
const token = (await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'owner@ironforge.in', password: 'demo1234' }) })).json()).token;
const owner = await db.q1(`SELECT * FROM users WHERE email = 'owner@ironforge.in'`);
const org = owner.org_id;
const isoNow = () => new Date().toISOString();
const thisMonth = isoNow().slice(0, 7);

async function screens() {
  const [overview, pulse, reports, bizOverview, analytics] = await Promise.all([
    call('GET', '/api/dashboard/overview', { token }),
    call('GET', '/api/dashboard/pulse', { token }),
    call('GET', '/api/manager/reports', { token }),
    call('GET', '/api/admin/overview', { token }),
    call('GET', '/api/admin/analytics', { token }),
  ]);
  for (const r of [overview, pulse, reports, bizOverview, analytics]) assert.equal(r.status, 200, JSON.stringify(r.body));
  return {
    home: overview.body.kpis.monthlyRevenue,
    business: pulse.body.money.collectedThisMonth,
    manager: reports.body.finance.collected,
    trend: pulse.body.series.revenue.find((m) => m.month === thisMonth)?.value ?? 0,
    businessPage: bizOverview.body.monthlyRevenue,
    businessTrend: bizOverview.body.revenueTrend.find((m) => m.month === thisMonth)?.total ?? 0,
    analytics: analytics.body.series.find((m) => m.month === thisMonth)?.revenue ?? 0,
  };
}

// A member with nothing else going on, and a membership due at the desk.
const client = await db.q1(`SELECT c.id FROM clients c WHERE c.org_id = ? ORDER BY c.id LIMIT 1 OFFSET 3`, [org]);
const today = isoNow().slice(0, 10);
await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, currency, start_date, end_date, status, payment_status, lifecycle_status)
              VALUES ('sub_p0_due', ?, ?, 'Phase0 Plan', 1000, 'INR', ?, ?, 'active', 'pending', 'ACTIVE')`, [org, client.id, today, '2099-01-01']);

let before;
test('baseline: the screens agree before anything happens (seeded data)', async () => {
  before = await screens();
  // The seed has no refunds, so even the old code agreed here -- except the
  // Home dashboard, which also counted non-paid rows. Record, don't assert.
  assert.equal(before.business, before.manager);
});

test('PAY-02: two partial desk payments that cover the price mark the membership paid', async () => {
  const a = await call('POST', '/api/admin/payments', { token, body: { client_id: client.id, amount: 400, subscription_id: 'sub_p0_due' } });
  assert.equal(a.status, 201, JSON.stringify(a.body));
  assert.equal((await db.q1(`SELECT payment_status FROM subscriptions WHERE id = 'sub_p0_due'`)).payment_status, 'pending', '400 of 1000 is not paid');
  const b = await call('POST', '/api/admin/payments', { token, body: { client_id: client.id, amount: 600, subscription_id: 'sub_p0_due' } });
  assert.equal(b.status, 201, JSON.stringify(b.body));
  assert.equal((await db.q1(`SELECT payment_status FROM subscriptions WHERE id = 'sub_p0_due'`)).payment_status, 'paid', '400 + 600 covers 1000');
});

test('PAY-02: the double-tap guard still answers 409 and books nothing', async () => {
  const n0 = (await db.q1('SELECT COUNT(*) AS n FROM payments WHERE client_id = ?', [client.id])).n;
  const dup = await call('POST', '/api/admin/payments', { token, body: { client_id: client.id, amount: 600, subscription_id: 'sub_p0_due' } });
  assert.equal(dup.status, 409);
  assert.ok(dup.body.existingPaymentId);
  assert.equal((await db.q1('SELECT COUNT(*) AS n FROM payments WHERE client_id = ?', [client.id])).n, n0);
});

test('PAY-01: every screen reports the same net collected, after manual and online refunds', async () => {
  // Manual refund of 100 at the desk, against the 600 payment.
  const pay600 = await db.q1(`SELECT id FROM payments WHERE subscription_id = 'sub_p0_due' AND amount = 600`);
  const refund = await call('POST', `/api/manager/payments/${pay600.id}/adjust`, { token, body: { kind: 'REFUND', amount: 100, reason: 'Phase 0 test refund', idempotencyKey: 'phase0-refund-0001' } });
  assert.equal(refund.status, 201, JSON.stringify(refund.body));
  // An online payment of 300, then 250 of it refunded through the provider
  // (the provider path writes only refunds + payment_orders -- simulated here).
  const t = isoNow();
  await db.run(`INSERT INTO payment_orders (id, subject_type, org_id, client_id, amount, currency, provider, status, created_at, updated_at)
                VALUES ('ord_p0_online', 'CLIENT_MEMBERSHIP', ?, ?, 300, 'INR', 'razorpay', 'PARTIALLY_REFUNDED', ?, ?)`, [org, client.id, t, t]);
  await db.run(`INSERT INTO payments (id, org_id, client_id, subscription_id, amount, currency, method, status, paid_at, external_ref)
                VALUES ('pay_p0_online', ?, ?, 'sub_p0_due', 300, 'INR', 'razorpay', 'paid', ?, 'ord_p0_online')`, [org, client.id, t]);
  await db.run(`INSERT INTO refunds (id, payment_order_id, org_id, client_id, type, amount, currency, status, created_at, updated_at)
                VALUES ('rf_p0_online', 'ord_p0_online', ?, ?, 'PARTIAL', 250, 'INR', 'SUCCESS', ?, ?)`, [org, client.id, t, t]);
  // Noise that must NOT move "collected": a failed payment, and a refund of
  // the gym's own Barbell plan (no member payment behind it).
  await db.run(`INSERT INTO payments (id, org_id, client_id, amount, currency, method, status, paid_at)
                VALUES ('pay_p0_failed', ?, ?, 777, 'INR', 'upi', 'failed', ?)`, [org, client.id, t]);
  await db.run(`INSERT INTO payment_orders (id, subject_type, org_id, amount, currency, provider, status, created_at, updated_at)
                VALUES ('ord_p0_orgplan', 'ORG_PACKAGE', ?, 999, 'INR', 'razorpay', 'REFUNDED', ?, ?)`, [org, t, t]);
  await db.run(`INSERT INTO refunds (id, payment_order_id, org_id, type, amount, currency, status, created_at, updated_at)
                VALUES ('rf_p0_orgplan', 'ord_p0_orgplan', ?, 'FULL', 999, 'INR', 'SUCCESS', ?, ?)`, [org, t, t]);

  const after = await screens();
  const expected = 400 + 600 - 100 + 300 - 250; // = 950
  assert.equal(Math.round((after.business - before.business) * 100) / 100, expected, 'Business tab');
  assert.equal(Math.round((after.manager - before.manager) * 100) / 100, expected, 'Manager Portal');
  assert.equal(Math.round((after.trend - before.trend) * 100) / 100, expected, 'revenue trend, this month');
  assert.equal(after.home, after.business, 'Home dashboard == Business tab');
  assert.equal(after.business, after.manager, 'Business tab == Manager Portal');
  assert.equal(after.businessPage, after.business, 'Business page overview == pulse');
  assert.equal(after.businessTrend, after.business, 'Business page 6-month trend, this month');
  assert.equal(after.analytics, Math.round(after.business), 'Business analytics revenue, this month (rounded)');
});

test('PAY-01: the Manager Portal breaks the refunds out (gross vs refunds)', async () => {
  const r = await call('GET', '/api/manager/reports', { token });
  const f = r.body.finance;
  assert.equal(Math.round((f.gross - f.refunds) * 100) / 100, f.collected);
  assert.ok(f.refunds >= 350, 'manual 100 + online 250');
});

test('PAY-03: a full online refund ends the membership that order paid for, not the newest one', async () => {
  const { initiateRefund } = await import('../src/services/payments/refunds.js');
  const t = isoNow();
  // The order paid for an OLDER membership; the member has since bought a newer one.
  await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, currency, start_date, end_date, status, payment_status, lifecycle_status)
                VALUES ('sub_p0_old', ?, ?, 'Old Plan', 500, 'INR', ?, '2098-01-01', 'active', 'paid', 'ACTIVE')`, [org, client.id, today]);
  await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, currency, start_date, end_date, status, payment_status, lifecycle_status)
                VALUES ('sub_p0_new', ?, ?, 'New Plan', 500, 'INR', ?, '2100-01-01', 'active', 'paid', 'ACTIVE')`, [org, client.id, today]);
  await db.run(`INSERT INTO payment_orders (id, subject_type, org_id, client_id, amount, currency, provider, status, created_at, updated_at)
                VALUES ('ord_p0_old', 'CLIENT_MEMBERSHIP', ?, ?, 500, 'INR', 'mock', 'SUCCESS', ?, ?)`, [org, client.id, t, t]);
  await db.run(`INSERT INTO payments (id, org_id, client_id, subscription_id, amount, currency, method, status, paid_at, external_ref)
                VALUES ('pay_p0_old', ?, ?, 'sub_p0_old', 500, 'INR', 'mock', 'paid', ?, 'ord_p0_old')`, [org, client.id, t]);
  await db.run(`INSERT INTO payment_transactions (id, order_id, provider, provider_payment_id, amount, currency, status, created_at)
                VALUES ('ptx_p0_old', 'ord_p0_old', 'mock', 'mock_pay_p0_old', 500, 'INR', 'SUCCESS', ?)`, [t]);
  await db.run('UPDATE organizations SET is_demo = 0 WHERE id = ?', [org]); // throwaway test DB: allow the mock refund
  const r = await initiateRefund(db, { orderId: 'ord_p0_old', orgId: org, initiatedBy: owner.id, reason: 'phase0' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await db.q1(`SELECT lifecycle_status FROM subscriptions WHERE id = 'sub_p0_old'`)).lifecycle_status, 'REFUNDED');
  assert.equal((await db.q1(`SELECT lifecycle_status FROM subscriptions WHERE id = 'sub_p0_new'`)).lifecycle_status, 'ACTIVE', 'the newer membership is untouched');
});
