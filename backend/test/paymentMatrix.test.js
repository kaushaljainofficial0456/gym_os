// ============================================================
// PHASE 0 VERIFICATION -- PAYMENT MATRIX (docs/excellence/PAYMENT_DECISIONS_REQUIRED.md)
//
// One row per money scenario, run through the real routes. Two kinds of
// assertion:
//   INVARIANT -- must always hold (every revenue screen agrees; nothing is
//                double-booked; a failed payment is not revenue).
//   CURRENT   -- what the code does TODAY for a rule the founder has not
//                decided yet (tagged with its decision id). These pin the
//                behaviour so a later decision changes it deliberately.
// Concurrency rows need real PostgreSQL row locks / unique indexes and are
// NOT exercised here (SQLite serialises nothing; see the verification report).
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
process.env.SQLITE_PATH = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'paymatrix-')), 'm.db');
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
const { activateClientMembership } = await import('../src/routes/enrollment.js');
const { initiateRefund } = await import('../src/services/payments/refunds.js');
const app = await buildApp();
const db = app.get('db');
const server = app.listen(0);
await new Promise((r) => server.on('listening', r));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

const call = async (method, p, body) => {
  const res = await fetch(base + p, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
  let json = null; try { json = await res.json(); } catch { /* none */ }
  return { status: res.status, body: json };
};
const token = (await (await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: 'owner@ironforge.in', password: 'demo1234' }) })).json()).token;
const owner = await db.q1(`SELECT * FROM users WHERE email = 'owner@ironforge.in'`);
const org = owner.org_id;
await db.run('UPDATE organizations SET is_demo = 0 WHERE id = ?', [org]); // throwaway DB: allow mock-provider refunds
const iso = () => new Date().toISOString();
const today = iso().slice(0, 10);
const month = today.slice(0, 7);
const r2 = (n) => Math.round(Number(n) * 100) / 100;
const pkg = await db.q1('SELECT * FROM packages WHERE org_id = ? ORDER BY amount DESC LIMIT 1', [org]);
const clients = (await db.q('SELECT id FROM clients WHERE org_id = ? ORDER BY id', [org])).map((c) => c.id);
let nextClient = 5;
const freshClient = async () => {
  const id = clients[nextClient++];
  // A clean slate for this member: no memberships, so "current" is unambiguous.
  await db.run('UPDATE subscriptions SET status = ?, lifecycle_status = ? WHERE client_id = ?', ['cancelled', 'CANCELLED', id]);
  return id;
};
let seq = 0;
const key = (tag) => `matrix-${tag}-${++seq}-0000`;

/** "Collected this month" on every screen that shows it. */
async function screens() {
  const [home, pulse, reports, biz, analytics] = await Promise.all([
    call('GET', '/api/dashboard/overview'), call('GET', '/api/dashboard/pulse'), call('GET', '/api/manager/reports'),
    call('GET', '/api/admin/overview'), call('GET', '/api/admin/analytics'),
  ]);
  for (const r of [home, pulse, reports, biz, analytics]) assert.equal(r.status, 200, JSON.stringify(r.body));
  return {
    home: r2(home.body.kpis.monthlyRevenue), pulse: r2(pulse.body.money.collectedThisMonth), manager: r2(reports.body.finance.collected),
    pulseTrend: r2(pulse.body.series.revenue.find((m) => m.month === month)?.value ?? 0), business: r2(biz.body.monthlyRevenue),
    businessTrend: r2(biz.body.revenueTrend.find((m) => m.month === month)?.total ?? 0),
    analytics: analytics.body.series.find((m) => m.month === month)?.revenue ?? 0,
  };
}
/** INVARIANT: every screen moved by exactly `delta` since `before`. */
async function assertAllMoved(before, delta, label) {
  const after = await screens();
  for (const k of ['home', 'pulse', 'manager', 'pulseTrend', 'business', 'businessTrend']) {
    assert.equal(r2(after[k] - before[k]), r2(delta), `${label}: ${k} moved ${r2(after[k] - before[k])}, expected ${delta}`);
  }
  assert.equal(after.analytics - before.analytics, Math.round(after.pulse) - Math.round(before.pulse), `${label}: analytics (rounded)`);
  return after;
}
const membershipView = async (clientId, subId) => {
  const r = await call('GET', `/api/manager/members/${clientId}`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const all = r.body.memberships || r.body.member?.memberships || [];
  return all.find((m) => m.id === subId);
};
const subRow = (id) => db.q1('SELECT * FROM subscriptions WHERE id = ?', [id]);

test('M1 full payment -- Business "+ New subscription": membership paid, revenue +price everywhere', async () => {
  const c = await freshClient();
  const before = await screens();
  const r = await call('POST', '/api/admin/subscriptions', { client_id: c, package_id: pkg.id });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal((await subRow(r.body.id)).payment_status, 'paid');
  await assertAllMoved(before, pkg.amount, 'M1');
});

test('M2 full payment -- Manager Portal new membership paid in full', async () => {
  const c = await freshClient();
  const before = await screens();
  const r = await call('POST', `/api/manager/members/${c}/memberships`, { planId: pkg.id, kind: 'NEW', payment: { status: 'PAID', amount: pkg.amount, method: 'cash' }, idempotencyKey: key('m2') });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const v = await membershipView(c, r.body.membershipId);
  assert.equal(v.paymentState, 'PAID');
  await assertAllMoved(before, pkg.amount, 'M2');
});

test('M3 multiple partial payments -- Manager Portal: PARTIAL then PAID, outstanding falls to 0', async () => {
  const c = await freshClient();
  const before = await screens();
  const third = Math.round(pkg.amount / 3);
  const m = await call('POST', `/api/manager/members/${c}/memberships`, { planId: pkg.id, kind: 'NEW', payment: { status: 'PARTIAL', amount: third, method: 'upi' }, idempotencyKey: key('m3') });
  assert.equal(m.status, 201, JSON.stringify(m.body));
  assert.equal((await membershipView(c, m.body.membershipId)).paymentState, 'PARTIAL');
  const p2 = await call('POST', `/api/manager/memberships/${m.body.membershipId}/payments`, { amount: pkg.amount - third, method: 'cash', idempotencyKey: key('m3b') });
  assert.equal(p2.status, 201, JSON.stringify(p2.body));
  const v = await membershipView(c, m.body.membershipId);
  assert.equal(v.paymentState, 'PAID');
  assert.equal(Number(v.outstanding), 0);
  assert.equal((await subRow(m.body.membershipId)).payment_status, 'paid', 'the legacy column the Business tab reads agrees');
  await assertAllMoved(before, pkg.amount, 'M3');
});

test('M4 multiple partial payments -- Business desk payments against a due membership (PAY-02)', async () => {
  const c = await freshClient();
  await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, currency, start_date, end_date, status, payment_status, lifecycle_status)
                VALUES ('sub_m4', ?, ?, 'Due plan', 900, 'INR', ?, '2099-01-01', 'active', 'pending', 'ACTIVE')`, [org, c, today]);
  const before = await screens();
  for (const amount of [300, 250]) assert.equal((await call('POST', '/api/admin/payments', { client_id: c, amount, subscription_id: 'sub_m4' })).status, 201);
  assert.equal((await subRow('sub_m4')).payment_status, 'pending', '550 of 900');
  assert.equal((await call('POST', '/api/admin/payments', { client_id: c, amount: 350, subscription_id: 'sub_m4' })).status, 201);
  assert.equal((await subRow('sub_m4')).payment_status, 'paid', '900 of 900');
  assert.equal((await membershipView(c, 'sub_m4')).paymentState, 'PAID', 'Manager Portal agrees');
  await assertAllMoved(before, 900, 'M4');
});

test('M5 failed payments -- a failed row and a failed online order are never revenue', async () => {
  const c = await freshClient();
  const before = await screens();
  const t = iso();
  await db.run(`INSERT INTO payments (id, org_id, client_id, amount, currency, method, status, paid_at) VALUES ('pay_m5', ?, ?, 4321, 'INR', 'upi', 'failed', ?)`, [org, c, t]);
  await db.run(`INSERT INTO payment_orders (id, subject_type, org_id, client_id, amount, currency, provider, status, created_at, updated_at)
                VALUES ('ord_m5', 'CLIENT_MEMBERSHIP', ?, ?, 999, 'INR', 'razorpay', 'FAILED', ?, ?)`, [org, c, t, t]);
  await assertAllMoved(before, 0, 'M5');
});

test('M6 duplicate requests -- Manager Portal idempotency key replays, Business double tap is refused', async () => {
  const c = await freshClient();
  const before = await screens();
  const k = key('m6');
  const body = { planId: pkg.id, kind: 'NEW', payment: { status: 'PAID', amount: pkg.amount, method: 'cash' }, idempotencyKey: k };
  const first = await call('POST', `/api/manager/members/${c}/memberships`, body);
  const again = await call('POST', `/api/manager/members/${c}/memberships`, body);
  assert.equal(first.status, 201);
  assert.equal(again.status, 200);
  assert.equal(again.body.replayed, true);
  const pk = key('m6p');
  await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, currency, start_date, end_date, status, payment_status, lifecycle_status)
                VALUES ('sub_m6', ?, ?, 'Due', 500, 'INR', ?, '2099-01-01', 'active', 'pending', 'ACTIVE')`, [org, c, today]);
  const p1 = await call('POST', '/api/manager/memberships/sub_m6/payments', { amount: 200, method: 'cash', idempotencyKey: pk });
  const p2 = await call('POST', '/api/manager/memberships/sub_m6/payments', { amount: 200, method: 'cash', idempotencyKey: pk });
  assert.equal(p1.status, 201);
  assert.equal(p2.status, 200);
  const d1 = await call('POST', '/api/admin/payments', { client_id: c, amount: 77 });
  const d2 = await call('POST', '/api/admin/payments', { client_id: c, amount: 77 });
  assert.equal(d1.status, 201);
  assert.equal(d2.status, 409);
  await assertAllMoved(before, pkg.amount + 200 + 77, 'M6');
});

test('M7 partial refund -- manual (Manager Portal): reduces paid AND revenue; membership becomes PARTIAL', async () => {
  const c = await freshClient();
  const m = await call('POST', `/api/manager/members/${c}/memberships`, { planId: pkg.id, kind: 'NEW', payment: { status: 'PAID', amount: pkg.amount, method: 'cash' }, idempotencyKey: key('m7') });
  const pay = await db.q1('SELECT id FROM payments WHERE subscription_id = ?', [m.body.membershipId]);
  const before = await screens();
  const r = await call('POST', `/api/manager/payments/${pay.id}/adjust`, { kind: 'REFUND', amount: 100, reason: 'matrix partial refund', idempotencyKey: key('m7r') });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const v = await membershipView(c, m.body.membershipId);
  assert.equal(v.paymentState, 'PARTIAL');
  assert.equal(Number(v.outstanding), 100);
  await assertAllMoved(before, -100, 'M7');
});

test('M8 full refund -- manual (Manager Portal): CURRENT D-16 -- money returned but the membership stays ACTIVE and now shows the full price owed', async () => {
  const c = await freshClient();
  const m = await call('POST', `/api/manager/members/${c}/memberships`, { planId: pkg.id, kind: 'NEW', payment: { status: 'PAID', amount: pkg.amount, method: 'cash' }, idempotencyKey: key('m8') });
  const pay = await db.q1('SELECT id FROM payments WHERE subscription_id = ?', [m.body.membershipId]);
  const before = await screens();
  const r = await call('POST', `/api/manager/payments/${pay.id}/adjust`, { kind: 'REFUND', amount: pkg.amount, reason: 'matrix full refund', idempotencyKey: key('m8r') });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const v = await membershipView(c, m.body.membershipId);
  assert.equal(v.paymentState, 'UNPAID');
  assert.equal(Number(v.outstanding), pkg.amount, 'CURRENT: the refunded member is shown as owing the full price');
  assert.notEqual(v.status, 'REFUNDED', 'CURRENT: a manual full refund does not end the membership');
  await assertAllMoved(before, -pkg.amount, 'M8');
});

async function onlineMembership(c, subId, amount, orderId) {
  const t = iso();
  await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, currency, start_date, end_date, status, payment_status, lifecycle_status)
                VALUES (?, ?, ?, 'Online plan', ?, 'INR', ?, '2099-01-01', 'active', 'paid', 'ACTIVE')`, [subId, org, c, amount, today]);
  await db.run(`INSERT INTO payment_orders (id, subject_type, org_id, client_id, amount, currency, provider, status, created_at, updated_at)
                VALUES (?, 'CLIENT_MEMBERSHIP', ?, ?, ?, 'INR', 'mock', 'SUCCESS', ?, ?)`, [orderId, org, c, amount, t, t]);
  await db.run(`INSERT INTO payment_transactions (id, order_id, provider, provider_payment_id, amount, currency, status, created_at)
                VALUES (?, ?, 'mock', ?, ?, 'INR', 'SUCCESS', ?)`, [`ptx_${orderId}`, orderId, `mock_${orderId}`, amount, t]);
  await db.run(`INSERT INTO payments (id, org_id, client_id, subscription_id, amount, currency, method, status, paid_at, external_ref)
                VALUES (?, ?, ?, ?, ?, 'INR', 'mock', 'paid', ?, ?)`, [`pay_${orderId}`, org, c, subId, amount, t, orderId]);
}

test('M9 partial refund -- online: revenue falls; CURRENT D-13 -- the membership still counts as fully paid', async () => {
  const c = await freshClient();
  await onlineMembership(c, 'sub_m9', 1200, 'ord_m9');
  const before = await screens();
  const r = await initiateRefund(db, { orderId: 'ord_m9', orgId: org, amount: 200, initiatedBy: owner.id, reason: 'matrix online partial' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const v = await membershipView(c, 'sub_m9');
  assert.equal(v.paymentState, 'PAID', 'CURRENT D-13: an online partial refund does not reduce what the member has paid');
  assert.equal((await subRow('sub_m9')).lifecycle_status, 'ACTIVE');
  await assertAllMoved(before, -200, 'M9');
});

test('M10 full refund -- online: membership REFUNDED, revenue falls by the price', async () => {
  const c = await freshClient();
  await onlineMembership(c, 'sub_m10', 800, 'ord_m10');
  const before = await screens();
  const r = await initiateRefund(db, { orderId: 'ord_m10', orgId: org, initiatedBy: owner.id, reason: 'matrix online full' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await subRow('sub_m10')).lifecycle_status, 'REFUNDED');
  await assertAllMoved(before, -800, 'M10');
});

test('M11 refund of an OLDER membership -- the newer one is untouched (PAY-03)', async () => {
  const c = await freshClient();
  await onlineMembership(c, 'sub_m11_old', 500, 'ord_m11');
  await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, currency, start_date, end_date, status, payment_status, lifecycle_status)
                VALUES ('sub_m11_new', ?, ?, 'Newer', 500, 'INR', ?, '2100-06-01', 'active', 'paid', 'ACTIVE')`, [org, c, today]);
  const r = await initiateRefund(db, { orderId: 'ord_m11', orgId: org, initiatedBy: owner.id, reason: 'matrix older' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await subRow('sub_m11_old')).lifecycle_status, 'REFUNDED');
  assert.equal((await subRow('sub_m11_new')).lifecycle_status, 'ACTIVE');
});

test('M12 renewal (online) extends the SAME membership and books the money; CURRENT D-14 -- refunding the renewal order ends the whole membership', async () => {
  const c = await freshClient();
  await onlineMembership(c, 'sub_m12', 600, 'ord_m12_join');
  const endBefore = (await subRow('sub_m12')).end_date;
  const before = await screens();
  const t = iso();
  await db.run(`INSERT INTO payment_orders (id, subject_type, subject_id, org_id, client_id, amount, currency, provider, status, created_at, updated_at)
                VALUES ('ord_m12_renew', 'CLIENT_MEMBERSHIP', 'sub_m12', ?, ?, 600, 'INR', 'mock', 'SUCCESS', ?, ?)`, [org, c, t, t]);
  await db.run(`INSERT INTO payment_transactions (id, order_id, provider, provider_payment_id, amount, currency, status, created_at)
                VALUES ('ptx_m12_renew', 'ord_m12_renew', 'mock', 'mock_m12_renew', 600, 'INR', 'SUCCESS', ?)`, [t]);
  const order = await db.q1(`SELECT * FROM payment_orders WHERE id = 'ord_m12_renew'`);
  await db.tx((tx) => activateClientMembership(db, order, tx));
  const after = await subRow('sub_m12');
  assert.ok(after.end_date > endBefore, 'end date extended');
  assert.equal((await db.q1(`SELECT COUNT(*) AS n FROM subscriptions WHERE client_id = ? AND status = 'active'`, [c])).n, 1, 'no second membership row');
  await assertAllMoved(before, 600, 'M12 renewal');
  const r = await initiateRefund(db, { orderId: 'ord_m12_renew', orgId: org, initiatedBy: owner.id, reason: 'matrix renewal refund' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await subRow('sub_m12')).lifecycle_status, 'REFUNDED', 'CURRENT D-14: the originally paid period is ended too');
});

test('M13 outstanding -- CURRENT D-17: Business pulse counts the FULL price of a part-paid membership as owed; Manager Portal counts the balance', async () => {
  const c = await freshClient();
  const m = await call('POST', `/api/manager/members/${c}/memberships`, { planId: pkg.id, kind: 'NEW', payment: { status: 'PARTIAL', amount: 100, method: 'cash' }, idempotencyKey: key('m13') });
  assert.equal(m.status, 201);
  const v = await membershipView(c, m.body.membershipId);
  assert.equal(Number(v.outstanding), pkg.amount - 100, 'Manager Portal: balance');
  const pulseRows = await db.q(`SELECT COALESCE(SUM(amount), 0) AS s FROM subscriptions WHERE id = ? AND payment_status IN ('pending','overdue','failed')`, [m.body.membershipId]);
  assert.equal(Number(pulseRows[0].s), pkg.amount, 'Business pulse query: full price');
});

/* ── D-17 investigation: the two "outstanding" totals, end to end ──
   M13 pins the per-membership rule. M14/M15 compare what the two SCREENS
   actually show, so a future D-17 decision changes them on purpose. */
async function owedTotals() {
  const [pulse, reports] = await Promise.all([call('GET', '/api/dashboard/pulse'), call('GET', '/api/manager/reports')]);
  assert.equal(pulse.status, 200); assert.equal(reports.status, 200);
  return { business: r2(pulse.body.money.outstandingAmount), manager: r2(reports.body.finance.pendingDues) };
}

test('M14 outstanding on screen -- CURRENT D-17: a part-paid membership adds the full price to the Business pulse, the balance to the Manager Portal', async () => {
  const c = await freshClient();
  const before = await owedTotals();
  const m = await call('POST', `/api/manager/members/${c}/memberships`, { planId: pkg.id, kind: 'NEW', payment: { status: 'PARTIAL', amount: 100, method: 'cash' }, idempotencyKey: key('m14') });
  assert.equal(m.status, 201, JSON.stringify(m.body));
  const after = await owedTotals();
  assert.equal(r2(after.business - before.business), r2(pkg.amount), 'Business pulse: +full price');
  assert.equal(r2(after.manager - before.manager), r2(pkg.amount - 100), 'Manager Portal: +balance');
});

test('M15 outstanding after CANCELLING an unpaid balance -- CURRENT D-17: the Manager Portal drops it; record what the Business pulse does', async () => {
  const c = await freshClient();
  const m = await call('POST', `/api/manager/members/${c}/memberships`, { planId: pkg.id, kind: 'NEW', payment: { status: 'PARTIAL', amount: 100, method: 'cash' }, idempotencyKey: key('m15') });
  assert.equal(m.status, 201, JSON.stringify(m.body));
  const before = await owedTotals();
  const x = await call('POST', `/api/manager/memberships/${m.body.membershipId}/cancel`, { reason: 'matrix cancel with balance' });
  assert.equal(x.status, 200, JSON.stringify(x.body));
  const after = await owedTotals();
  const row = await subRow(m.body.membershipId);
  assert.equal(r2(after.manager - before.manager), r2(-(pkg.amount - 100)), 'Manager Portal: the cancelled balance is no longer owed');
  // CURRENT (D-17, observed 2026-12-08): cancelling does not touch payment_status, and the
  // pulse ignores the membership status -- so the Business tab keeps the FULL price of a
  // cancelled membership as owed, indefinitely.
  assert.equal(row.payment_status, 'pending', 'CURRENT: payment_status is left pending');
  assert.equal(r2(after.business - before.business), 0, 'CURRENT: the Business pulse still counts the full price as owed');
});
