// ============================================================
// PAYMENT RELIABILITY on a real PostgreSQL server: the schema exactly as
// `db:init` builds it (schema.sql + migrations + RLS, in a schema of its
// own), a connection pool with db.js's transaction semantics, and real
// concurrency -- which SQLite's single connection cannot show.
//
// Self-skips without TEST_DATABASE_URL. Never point that at a real
// database: every test builds and drops its own schema.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const PG_URL = process.env.TEST_DATABASE_URL || '';
const skip = PG_URL ? false : 'set TEST_DATABASE_URL to run the PostgreSQL payment-reliability suite';
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const initDb = path.resolve(__dirname, '..', 'scripts', 'init-db.js');

const prov = await import('../src/services/payments/paymentProvider.js');
const act = await import('../src/services/payments/paymentActivation.js');
const { initiateRefund } = await import('../src/services/payments/refunds.js');
const { issueInvoice } = await import('../src/services/payments/invoices.js');
// Registers the ORG_PACKAGE activation handler and the coupon outcome hook, as in production.
await import('../src/services/enterprise/subscriptionLifecycle.js');
await import('../src/services/coupons/couponEngine.js');
const { translateSql } = await import('../src/db.js');

let seq = 0;
const withSearchPath = (url, schema) => `${url}${url.includes('?') ? '&' : '?'}options=${encodeURIComponent(`-c search_path=${schema}`)}`;

/** Runs the real db:init against `schema`. Returns its output. */
function runInitDb(schema) {
  return execFileSync(process.execPath, [initDb], {
    env: { ...process.env, DATABASE_URL: withSearchPath(PG_URL, schema), NODE_ENV: 'test' },
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/** A fresh schema built by db:init, and a pooled db over it with db.js's
 *  semantics (one connection per transaction). */
async function pgDb(t) {
  const { default: pg } = await import('pg');
  const schema = `payrel_${process.pid}_${++seq}`;
  const admin = new pg.Client({ connectionString: PG_URL });
  await admin.connect();
  await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  await admin.query(`CREATE SCHEMA ${schema}`);
  runInitDb(schema);
  const pool = new pg.Pool({ connectionString: PG_URL, max: 12, options: `-c search_path=${schema}` });
  t.after(async () => { await pool.end(); await admin.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`); await admin.end(); });
  const wrap = (exec) => ({
    driver: 'postgres',
    async q(sql, p = []) { return (await exec(translateSql(sql), p)).rows; },
    async q1(sql, p = []) { return (await exec(translateSql(sql), p)).rows[0] || null; },
    async run(sql, p = []) { const r = await exec(translateSql(sql), p); return { changes: r.rowCount ?? 0 }; },
  });
  const db = {
    ...wrap((s, p) => pool.query(s, p)),
    async tx(fn) {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        const out = await fn(wrap((s, p) => c.query(s, p)));
        await c.query('COMMIT');
        return out;
      } catch (e) { try { await c.query('ROLLBACK'); } catch { /* */ } throw e; } finally { c.release(); }
    },
  };
  return { db, schema, admin, pool };
}

/** A gym with a PENDING 75-client package and its unpaid gateway order. */
async function gymWithOrder(db, n) {
  const ts = new Date().toISOString();
  const org = `org_pg_${n}`;
  await db.run(`INSERT INTO organizations (id, name, slug, created_at) VALUES (?, ?, ?, ?)`, [org, `PG Gym ${n}`, `pg-gym-${n}-${Date.now()}`, ts]);
  await db.run(`INSERT INTO org_billing_state (org_id, status, updated_at) VALUES (?, 'PAYMENT_PENDING', ?)`, [org, ts]);
  await db.run(`INSERT INTO sk_packages (id, name, client_capacity, price, currency, duration_days, version, status, effective_from, created_at)
    VALUES ('pgp75', '75 Clients', 75, 12000, 'INR', 365, 1, 'active', ?, ?) ON CONFLICT DO NOTHING`, [ts, ts]);
  const sub = `osub_pg_${n}`;
  await db.run(`INSERT INTO org_subscriptions (id, org_id, package_id, client_capacity, price, currency, status, created_at, updated_at)
    VALUES (?, ?, 'pgp75', 75, 12000, 'INR', 'PENDING_PAYMENT', ?, ?)`, [sub, org, ts, ts]);
  const orderId = `pord_pg_${n}`;
  const gw = await prov.createProviderOrder({ amount: 12000, currency: 'INR', receipt: orderId });
  await db.run(`INSERT INTO payment_orders (id, subject_type, subject_id, org_id, amount, currency, provider, provider_order_id, status, idempotency_key, created_at, updated_at)
    VALUES (?, 'ORG_PACKAGE', ?, ?, 12000, 'INR', ?, ?, 'CREATED', ?, ?, ?)`, [orderId, sub, org, gw.provider, gw.providerOrderId, `org-pkg-${sub}`, ts, ts]);
  await db.run('UPDATE org_subscriptions SET payment_order_id = ? WHERE id = ?', [orderId, sub]);
  return { org, sub, order: await db.q1('SELECT * FROM payment_orders WHERE id = ?', [orderId]) };
}

const paymentBody = (event, order, paymentId) => JSON.stringify({
  entity: 'event', event, contains: ['payment'],
  payload: { payment: { entity: { id: paymentId, entity: 'payment', amount: 1200000, currency: 'INR', status: 'captured', order_id: order.provider_order_id, captured: true } } },
});
const refundBody = (event, order, paymentId, { refundId, amount, status, notes = {} }) => JSON.stringify({
  entity: 'event', event, contains: ['refund', 'payment'],
  payload: {
    refund: { entity: { id: refundId, entity: 'refund', amount: amount * 100, currency: 'INR', payment_id: paymentId, notes, status } },
    payment: { entity: { id: paymentId, entity: 'payment', amount: 1200000, currency: 'INR', status: 'refunded', order_id: order.provider_order_id, amount_refunded: amount * 100, refund_status: 'full', captured: true } },
  },
});
const deliver = (db, body) => act.recordWebhookEvent(db, { rawBody: body, signature: prov._signRawBodyForTests(body) });
const n = async (db, sql, p = []) => Number((await db.q1(`SELECT COUNT(*) AS c FROM ${sql}`, p)).c);
const status = async (db, table, col, id) => (await db.q1(`SELECT status FROM ${table} WHERE ${col} = ?`, [id]))?.status;

test.beforeEach(() => prov._resetMockProviderStateForTests());

test('PG: db:init creates the payment-integrity columns and unique indexes, and re-running it is harmless', { skip }, async (t) => {
  const { db, schema } = await pgDb(t);
  const idx = (await db.q(`SELECT indexname FROM pg_indexes WHERE schemaname = ?`, [schema])).map((r) => r.indexname);
  for (const name of ['idx_invoices_one_per_order', 'idx_payment_txns_unique_outcome', 'idx_refunds_provider_refund_id']) assert.ok(idx.includes(name), `${name} exists`);
  const cols = await db.q(`SELECT table_name, column_name FROM information_schema.columns WHERE table_schema = ? AND column_name IN ('provider_payment_id','provider_status') AND table_name IN ('invoices','refunds')`, [schema]);
  assert.equal(cols.length, 2);
  runInitDb(schema); // idempotent
});

test('PG: existing duplicate rows are never deleted -- the index is skipped with a warning and db:init still succeeds', { skip }, async (t) => {
  const { db, schema } = await pgDb(t);
  const g = await gymWithOrder(db, 'dup');
  await db.run('DROP INDEX idx_invoices_one_per_order');
  for (const i of [1, 2]) {
    await db.run(`INSERT INTO invoices (id, invoice_number, order_id, org_id, subject_type, amount, currency, tax_amount, status, issued_at, created_at)
      VALUES (?, ?, ?, ?, 'ORG_PACKAGE', 12000, 'INR', 0, 'ISSUED', '2026-01-01', '2026-01-01')`, [`inv_old_${i}`, `SKOS-2026-OLD00${i}`, g.order.id, g.org]);
  }
  const run = spawnSync(process.execPath, [initDb], { env: { ...process.env, DATABASE_URL: withSearchPath(PG_URL, schema), NODE_ENV: 'test' }, encoding: 'utf8' });
  assert.equal(run.status, 0, `db:init must still succeed: ${run.stderr}`);
  assert.match(run.stderr, /idx_invoices_one_per_order not created -- existing duplicate rows found\. Nothing was deleted/);
  assert.equal(await n(db, 'invoices WHERE order_id = ?', [g.order.id]), 2, 'both old invoices kept');
  const idx = (await db.q(`SELECT indexname FROM pg_indexes WHERE schemaname = ?`, [schema])).map((r) => r.indexname);
  assert.ok(!idx.includes('idx_invoices_one_per_order'));
});

test('PG concurrency: 24 simultaneous confirmations (browser + payment.captured + order.paid) activate once, with one history row and one invoice', { skip }, async (t) => {
  const { db } = await pgDb(t);
  const g = await gymWithOrder(db, 'race');
  const s = prov.mockSimulateCheckout(g.order.provider_order_id);
  const jobs = [];
  for (let i = 0; i < 8; i += 1) {
    jobs.push(act.recordCheckoutVerification(db, { orderId: g.order.id, providerPaymentId: s.paymentId, signature: s.signature }));
    jobs.push(deliver(db, paymentBody('payment.captured', g.order, s.paymentId)));
    jobs.push(deliver(db, paymentBody('order.paid', g.order, s.paymentId)));
  }
  const results = await Promise.allSettled(jobs);
  assert.deepEqual(results.filter((r) => r.status === 'rejected').map((r) => r.reason?.message), [], 'no confirmation errors out');
  assert.equal(await status(db, 'payment_orders', 'id', g.order.id), 'SUCCESS');
  assert.equal(await status(db, 'org_billing_state', 'org_id', g.org), 'ACTIVE');
  assert.equal(await n(db, `org_subscriptions WHERE org_id = ? AND status = 'ACTIVE'`, [g.org]), 1);
  assert.equal(await n(db, `payment_transactions WHERE order_id = ?`, [g.order.id]), 1);
  assert.equal(await n(db, 'invoices WHERE order_id = ?', [g.order.id]), 1);
  assert.equal((await db.q1('SELECT provider_payment_id FROM invoices WHERE order_id = ?', [g.order.id])).provider_payment_id, s.paymentId);
});

test('PG concurrency: 10 simultaneous issueInvoice calls create one invoice', { skip }, async (t) => {
  const { db } = await pgDb(t);
  const g = await gymWithOrder(db, 'inv');
  const s = prov.mockSimulateCheckout(g.order.provider_order_id);
  await act.recordCheckoutVerification(db, { orderId: g.order.id, providerPaymentId: s.paymentId, signature: s.signature });
  await db.run('DELETE FROM invoices WHERE order_id = ?', [g.order.id]);
  const order = await db.q1('SELECT * FROM payment_orders WHERE id = ?', [g.order.id]);
  const out = await Promise.all(Array.from({ length: 10 }, () => db.tx((tx) => issueInvoice(tx, order))));
  assert.equal(new Set(out.map((i) => i.id)).size, 1);
  assert.equal(await n(db, 'invoices WHERE order_id = ?', [g.order.id]), 1);
});

test('PG concurrency: 15 simultaneous deliveries of one refund.processed record one refund and cancel the gym once', { skip }, async (t) => {
  const { db } = await pgDb(t);
  const g = await gymWithOrder(db, 'rfnd');
  const s = prov.mockSimulateCheckout(g.order.provider_order_id);
  await act.recordCheckoutVerification(db, { orderId: g.order.id, providerPaymentId: s.paymentId, signature: s.signature });
  const body = refundBody('refund.processed', g.order, s.paymentId, { refundId: 'rfnd_pg_race', amount: 12000, status: 'processed' });
  const results = await Promise.allSettled(Array.from({ length: 15 }, () => deliver(db, body)));
  assert.deepEqual(results.filter((r) => r.status === 'rejected').map((r) => r.reason?.message), []);
  assert.equal(await n(db, 'refunds WHERE payment_order_id = ?', [g.order.id]), 1);
  assert.equal(await status(db, 'refunds', 'provider_refund_id', 'rfnd_pg_race'), 'SUCCESS');
  assert.equal(await status(db, 'payment_orders', 'id', g.order.id), 'REFUNDED');
  assert.equal(await status(db, 'org_billing_state', 'org_id', g.org), 'CANCELLED');
  // A late payment webhook cannot bring it back.
  await deliver(db, paymentBody('payment.captured', g.order, s.paymentId));
  assert.equal(await status(db, 'org_billing_state', 'org_id', g.org), 'CANCELLED');
});

test('PG: a real database error while issuing the invoice rolls back the payment; the retry completes it once', { skip }, async (t) => {
  const { db, schema } = await pgDb(t);
  const g = await gymWithOrder(db, 'fail_inv');
  const s = prov.mockSimulateCheckout(g.order.provider_order_id);
  // A genuine server-side failure: a trigger that rejects invoice inserts while armed.
  await db.run('CREATE TABLE fault_flags (name TEXT PRIMARY KEY)');
  await db.run(`CREATE FUNCTION ${schema}.reject_insert() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF EXISTS (SELECT 1 FROM ${schema}.fault_flags WHERE name = TG_TABLE_NAME) THEN RAISE EXCEPTION 'simulated failure on %', TG_TABLE_NAME; END IF; RETURN NEW; END $$`);
  await db.run(`CREATE TRIGGER invoices_fault BEFORE INSERT ON invoices FOR EACH ROW EXECUTE FUNCTION ${schema}.reject_insert()`);
  await db.run(`INSERT INTO fault_flags VALUES ('invoices')`);

  await assert.rejects(act.recordCheckoutVerification(db, { orderId: g.order.id, providerPaymentId: s.paymentId, signature: s.signature }), /simulated failure/);
  await assert.rejects(deliver(db, paymentBody('payment.captured', g.order, s.paymentId)), /simulated failure/);
  assert.equal(await status(db, 'payment_orders', 'id', g.order.id), 'CREATED');
  assert.equal(await n(db, 'payment_transactions WHERE order_id = ?', [g.order.id]), 0);
  assert.equal(await status(db, 'org_billing_state', 'org_id', g.org), 'PAYMENT_PENDING');
  assert.equal(await status(db, 'org_subscriptions', 'id', g.sub), 'PENDING_PAYMENT');

  await db.run(`DELETE FROM fault_flags`);
  const ok = await act.recordCheckoutVerification(db, { orderId: g.order.id, providerPaymentId: s.paymentId, signature: s.signature });
  assert.equal(ok.ok, true);
  await db.run(`UPDATE payment_events SET created_at = '2000-01-01T00:00:00Z' WHERE processed_at IS NULL`);
  await deliver(db, paymentBody('payment.captured', g.order, s.paymentId)); // Razorpay's retry
  assert.equal(await status(db, 'org_billing_state', 'org_id', g.org), 'ACTIVE');
  assert.equal(await n(db, 'invoices WHERE order_id = ?', [g.order.id]), 1);
  assert.equal(await n(db, 'payment_transactions WHERE order_id = ?', [g.order.id]), 1);
});

test('PG: a real database error while recording a refund webhook leaves no partial state; the retry records it once', { skip }, async (t) => {
  const { db, schema } = await pgDb(t);
  const g = await gymWithOrder(db, 'fail_rfnd');
  const s = prov.mockSimulateCheckout(g.order.provider_order_id);
  await act.recordCheckoutVerification(db, { orderId: g.order.id, providerPaymentId: s.paymentId, signature: s.signature });
  await db.run('CREATE TABLE fault_flags (name TEXT PRIMARY KEY)');
  await db.run(`CREATE FUNCTION ${schema}.reject_insert() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN IF EXISTS (SELECT 1 FROM ${schema}.fault_flags WHERE name = TG_TABLE_NAME) THEN RAISE EXCEPTION 'simulated failure on %', TG_TABLE_NAME; END IF; RETURN NEW; END $$`);
  await db.run(`CREATE TRIGGER refunds_fault BEFORE INSERT ON refunds FOR EACH ROW EXECUTE FUNCTION ${schema}.reject_insert()`);
  await db.run(`INSERT INTO fault_flags VALUES ('refunds')`);

  const body = refundBody('refund.processed', g.order, s.paymentId, { refundId: 'rfnd_pg_fail', amount: 12000, status: 'processed' });
  await assert.rejects(deliver(db, body), /simulated failure/);
  assert.equal(await n(db, 'refunds WHERE payment_order_id = ?', [g.order.id]), 0);
  assert.equal(await status(db, 'payment_orders', 'id', g.order.id), 'SUCCESS');
  assert.equal(await status(db, 'org_billing_state', 'org_id', g.org), 'ACTIVE');

  await db.run(`DELETE FROM fault_flags`);
  await db.run(`UPDATE payment_events SET created_at = '2000-01-01T00:00:00Z' WHERE processed_at IS NULL`);
  const ok = await deliver(db, body);
  assert.equal(ok.ok, true);
  assert.equal(await n(db, 'refunds WHERE payment_order_id = ?', [g.order.id]), 1);
  assert.equal(await status(db, 'payment_orders', 'id', g.order.id), 'REFUNDED');
});

test('PG: an app refund Razorpay reports as pending stays PROCESSING until refund.processed completes the same record', { skip }, async (t) => {
  const { db } = await pgDb(t);
  const g = await gymWithOrder(db, 'pend');
  const s = prov.mockSimulateCheckout(g.order.provider_order_id);
  await act.recordCheckoutVerification(db, { orderId: g.order.id, providerPaymentId: s.paymentId, signature: s.signature });
  prov._setMockRefundOutcomeForTests('pending');
  const r = await initiateRefund(db, { orderId: g.order.id, orgId: g.org, initiatedBy: null });
  assert.equal(r.ok, true);
  assert.equal(r.refund.status, 'PROCESSING');
  assert.equal(await status(db, 'payment_orders', 'id', g.order.id), 'SUCCESS');
  await deliver(db, refundBody('refund.processed', g.order, s.paymentId, { refundId: r.refund.provider_refund_id, amount: 12000, status: 'processed', notes: { barbell_refund_id: r.refund.id } }));
  assert.equal(await status(db, 'refunds', 'id', r.refund.id), 'SUCCESS');
  assert.equal(await n(db, 'refunds WHERE payment_order_id = ?', [g.order.id]), 1);
  assert.equal(await status(db, 'payment_orders', 'id', g.order.id), 'REFUNDED');
});
