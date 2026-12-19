// ============================================================
// INVOICES — metadata only (see invoices table comment in schema.sql);
// the PDF itself is rendered on demand from these fields by the PDF
// route (invoicePdf.js), never stored as a blob.
//
// ONE invoice per payment order, however many times or ways a payment is
// confirmed (browser callback, webhook, reconciliation, a repeat of any of
// them). paymentActivation.js issues it INSIDE the transaction that marks
// the order paid, so "paid" and "has an invoice" commit together or not at
// all; the UNIQUE index on invoices(order_id) (see
// scripts/lib/paymentIntegritySchema.js) is the backstop for any other
// caller.
// ============================================================
import crypto from 'node:crypto';
import { id, now } from '../../ids.js';

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/** Same format as every invoice already issued: SKOS-<year>-<6 chars>.
 *  Not gapless (it never had to be), only unique -- invoice_number is
 *  UNIQUE. Drawn from crypto so it is always exactly 6 characters (the
 *  old Math.random() slice could come out shorter). */
function newInvoiceNumber() {
  const bytes = crypto.randomBytes(6);
  let s = '';
  for (const b of bytes) s += ALPHABET[b % ALPHABET.length];
  return `SKOS-${new Date().getFullYear()}-${s}`;
}

/** The gateway payment id behind a successful order, if there is one. */
async function successfulPaymentId(db, orderId) {
  const row = await db.q1(
    `SELECT provider_payment_id FROM payment_transactions
      WHERE order_id = ? AND status = 'SUCCESS' AND provider_payment_id IS NOT NULL
      ORDER BY created_at DESC LIMIT 1`, [orderId]);
  return row?.provider_payment_id || null;
}

/** Issues the invoice for a SUCCESSFUL payment_order, or returns the one it
 *  already has. Safe inside a transaction (pass the transaction as `db`)
 *  and safe to call any number of times: it never creates a second invoice
 *  for an order and never rewrites an existing one. */
export async function issueInvoice(db, order, { issuedAt, providerPaymentId } = {}) {
  const existing = await db.q1('SELECT * FROM invoices WHERE order_id = ?', [order.id]);
  if (existing) return existing;
  const paymentId = providerPaymentId || (await successfulPaymentId(db, order.id));
  const nowIso = now();
  // ON CONFLICT DO NOTHING (no target: any unique constraint) so a racing
  // second insert for the same order -- or, astronomically rarely, an
  // invoice-number collision -- is a no-op rather than an error. That
  // matters inside a PostgreSQL transaction, where a failed INSERT would
  // abort everything else the transaction did.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const invoiceId = id('inv');
    // A payment taken at the desk is receipted for the day it was paid,
    // which the owner may enter after the fact; everything else, today.
    await db.run(
      `INSERT INTO invoices (id, invoice_number, order_id, org_id, subject_type, amount, currency, tax_amount, status, issued_at, created_at, provider_payment_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, 'ISSUED', ?, ?, ?)
       ON CONFLICT DO NOTHING`,
      [invoiceId, newInvoiceNumber(), order.id, order.org_id, order.subject_type, order.amount, order.currency, issuedAt || nowIso, nowIso, paymentId]);
    const row = await db.q1('SELECT * FROM invoices WHERE order_id = ? ORDER BY created_at LIMIT 1', [order.id]);
    if (row) return row;
  }
  throw new Error(`issueInvoice: could not issue an invoice for order ${order.id}`);
}
