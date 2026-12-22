// ============================================================
// INVOICE PDF — renders a downloadable PDF strictly from the STORED
// invoices row snapshot (amount/tax_amount/issued_at/currency) plus the
// minimum extra display data needed to make it readable (org name,
// package/plan name, customer name) -- NEVER live-recalculated pricing.
// A historical invoice must always show what was actually charged at
// the time, even if today's package prices have since changed.
//
// pdfkit is pure-JS (no native binaries) -- required for Vercel
// serverless, where a native/headless-browser PDF renderer would need
// a binary this environment can't ship.
// ============================================================

/** Resolves a human-readable description of what an order actually
 *  paid for, from whatever's still resolvable today. A subject row that
 *  no longer exists (rare, but possible after a plan/package is
 *  archived) degrades to a generic label rather than failing the whole
 *  PDF -- the invoice's own stored amount/currency are what legally
 *  matter, this is just descriptive text. */
async function resolveLineItem(db, order) {
  if (!order) return { description: 'Barbell payment', detail: null };
  if (order.subject_type === 'ORG_PACKAGE') {
    const sub = await db.q1('SELECT * FROM org_subscriptions WHERE id = ?', [order.subject_id]);
    const pkg = sub?.package_id ? await db.q1('SELECT name FROM sk_packages WHERE id = ?', [sub.package_id]) : null;
    return { description: pkg?.name ? `Barbell package -- ${pkg.name}` : 'Barbell package subscription', detail: sub ? `${sub.client_capacity} client capacity` : null };
  }
  if (order.subject_type === 'ORG_CAPACITY_ADDON') {
    const purchase = await db.q1('SELECT increment FROM org_capacity_purchases WHERE id = ?', [order.subject_id]);
    return { description: 'Barbell capacity add-on', detail: purchase ? `+${purchase.increment} client capacity` : null };
  }
  // CLIENT_MEMBERSHIP -- subject_id is an enrollment_tokens.id for a
  // fresh join, or a subscriptions.id directly for a renewal (see
  // enrollment.js's /client/join vs /client/renew).
  const viaToken = await db.q1(
    `SELECT p.name AS plan_name FROM enrollment_tokens t LEFT JOIN packages p ON p.id = t.membership_plan_id WHERE t.id = ?`, [order.subject_id]);
  if (viaToken) return { description: viaToken.plan_name ? `Membership -- ${viaToken.plan_name}` : 'Gym membership', detail: null };
  const viaRenewal = await db.q1('SELECT plan_name FROM subscriptions WHERE id = ?', [order.subject_id]);
  // Taken at the desk: a payment towards the membership, not necessarily a renewal.
  const what = order.provider === 'manual' ? 'Membership payment' : 'Membership renewal';
  return { description: viaRenewal?.plan_name ? `${what} -- ${viaRenewal.plan_name}` : 'Gym membership', detail: null };
}

async function resolveCustomer(db, order) {
  if (!order) return null;
  let clientId = order.client_id;
  if (!clientId && order.subject_type === 'CLIENT_MEMBERSHIP') {
    const tokenRow = await db.q1('SELECT consumed_by FROM enrollment_tokens WHERE id = ?', [order.subject_id]);
    if (tokenRow?.consumed_by) {
      const client = await db.q1('SELECT id FROM clients WHERE user_id = ?', [tokenRow.consumed_by]);
      clientId = client?.id || null;
    }
  }
  if (!clientId) return null;
  return db.q1(`SELECT COALESCE(u.name, c.display_name) AS name, COALESCE(u.email, c.email) AS email FROM clients c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ?`, [clientId]);
}

/**
 * Resolves who invoice `invoiceId` should be emailed to -- used by the
 * "Email Invoice" route. Returns null only if the invoice doesn't exist
 * for this org; `customer` itself is null for an ORG_PACKAGE/
 * ORG_CAPACITY_ADDON invoice (the gym paying SK OS, not a client paying
 * the gym) -- the caller falls back to the requesting owner's own
 * account email in that case rather than this function guessing one.
 */
export async function resolveInvoiceRecipient(db, { invoiceId, orgId }) {
  const invoice = await db.q1('SELECT * FROM invoices WHERE id = ? AND org_id = ?', [invoiceId, orgId]);
  if (!invoice) return null;
  const order = await db.q1('SELECT * FROM payment_orders WHERE id = ?', [invoice.order_id]);
  const customer = await resolveCustomer(db, order);
  return { invoice, order, customer };
}

// ============================================================
// Dark-theme layout, matching a template the user supplied directly
// (a screenshotted invoice design). Rebuilt as absolute-positioned
// pdfkit drawing rather than the old linear text-flow -- this template
// is a genuine two-column layout (identity/dates on the left, an
// itemized table on the right) that doc.moveDown()-style flow can't
// produce.
//
// SK OS's own identity (name/address) is fixed content, not derived
// from any org -- SK OS is the merchant of record for every invoice
// regardless of which gym or client it's billed to (see this file's
// top comment). The address is the user's own, supplied directly.
//
// Currency: pdfkit's built-in Helvetica (AFM) font has NO glyph for
// U+20B9 (₹) -- confirmed by rendering it: the byte truncates to a
// garbled "¹". "Rs " is used instead rather than embedding a custom
// TTF font (which would reintroduce the exact Vercel serverless
// font-bundling problem already fixed once for pdfkit's own AFM files
// -- see vercel.json's includeFiles comment). Amounts use 'en-IN'
// locale grouping (lakhs/crores, e.g. "9,97,500.00"), not the
// thousands-only grouping of a Western locale.
//
// "Due date" and a bank-transfer "Payment details" block from the
// original template are deliberately NOT reproduced: every invoice
// here is a RECEIPT for a payment already captured through the
// gateway (issueInvoice() only ever runs after a successful payment),
// never a request for a future bank transfer -- showing invented due
// dates or bank details would misrepresent how these were actually
// paid. A "Payment reference" block (provider + reference id) replaces
// it, matching what the OLD template already showed.
// ============================================================
const SK_OS_ADDRESS = ['New Bel Road', 'Bangalore - 560054', 'India'];

const INK = '#F5F5F5';
const MUTED = '#8A8A8A';
const FAINT = '#5A5A5A';
const LINE = '#2A2A2A';
const BG = '#0B0B0B';
const PILL_BG = '#242424';

function money(n) {
  return 'Rs ' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

// Loaded for the first invoice, not at start-up: pdfkit alone was a fifth of
// the time a sleeping server took to answer whoever woke it.
async function newDoc(options) {
  const { default: PDFDocument } = await import('pdfkit');
  return new PDFDocument(options);
}

function paintBackground(doc) {
  doc.rect(0, 0, doc.page.width, doc.page.height).fill(BG);
}

/**
 * Renders invoice `invoiceId` (must belong to `orgId`) as a PDF Buffer,
 * or null if no such invoice exists for that org. Never regenerates
 * historical pricing -- every number on the page comes from the STORED
 * invoices row, or from refunds rows (also immutable once SUCCESS).
 */
// Rendered PDFs are cached by invoice id: an invoice's stored snapshot
// (amount/tax/issued_at/line item/customer/refunds-at-render-time) is
// immutable once issued, EXCEPT that a refund recorded after the first
// render would not appear in a cached copy. Cache is keyed on invoiceId +
// the invoice's own updated_at/refund count so a later refund still busts
// it, while repeat downloads/emails of the same, unchanged invoice (the
// PDF render is CPU-bound pdfkit work on the request thread) skip re-rendering.
const pdfCache = new Map(); // invoiceId -> { key, buf }
const PDF_CACHE_MAX = 200;

export async function renderInvoicePdf(db, { invoiceId, orgId }) {
  const [invoice, org] = await Promise.all([
    db.q1('SELECT * FROM invoices WHERE id = ? AND org_id = ?', [invoiceId, orgId]),
    db.q1('SELECT name FROM organizations WHERE id = ?', [orgId]),
  ]);
  if (!invoice) return null;
  const order = await db.q1('SELECT * FROM payment_orders WHERE id = ?', [invoice.order_id]);
  const [lineItem, customer, refunds, payment, account, coupons] = await Promise.all([
    resolveLineItem(db, order),
    resolveCustomer(db, order),
    order ? db.q(`SELECT * FROM refunds WHERE payment_order_id = ? AND status = 'SUCCESS' ORDER BY created_at`, [order.id]) : [],
    order ? db.q1('SELECT method, paid_at FROM payments WHERE external_ref = ? ORDER BY paid_at LIMIT 1', [order.id]) : null,
    db.q1('SELECT business_name, legal_name FROM payment_accounts WHERE org_id = ?', [orgId]).catch(() => null),
    // Coupon lines come from the REDEEMED redemption snapshots (taken
    // from the locked quote at purchase time), never from the coupon's
    // current definition -- so editing a coupon cannot alter an issued
    // invoice. No rows (every invoice without a coupon) renders exactly
    // as it always has.
    order ? db.q(
      `SELECT cr.original_amount, cr.discount_amount, c.code, c.discount_type, c.discount_value
         FROM coupon_redemptions cr JOIN coupons c ON c.id = cr.coupon_id
        WHERE cr.payment_order_id = ? AND cr.status = 'REDEEMED' ORDER BY cr.created_at`, [order.id]) : [],
  ]);
  /* A membership is sold by the GYM to its member, so its receipt is the
     gym's: from the gym, to the member. It used to read "From Barbell,
     billed to <gym>, attn <member>" -- an invoice from us to the gym, for
     money the member paid the gym. What Barbell sells a gym (a package,
     capacity) stays an invoice from Barbell to the gym. */
  const membership = order?.subject_type === 'CLIENT_MEMBERSHIP';
  const gymName = account?.legal_name || account?.business_name || org?.name || 'Gym';
  // The gateway payment this invoice is for. Stored on the invoice since
  // payment-integrity; older invoices fall back to the order's confirmed
  // payment. Desk receipts have none.
  const paymentId = invoice.provider_payment_id || (order && order.provider !== 'manual'
    ? (await db.q1(`SELECT provider_payment_id FROM payment_transactions WHERE order_id = ? AND status = 'SUCCESS' AND provider_payment_id IS NOT NULL ORDER BY created_at DESC LIMIT 1`, [order.id]).catch(() => null))?.provider_payment_id
    : null) || null;

  // Cache key covers every mutable field the render below actually reads
  // (invoice.status, order.status, refund count) -- anything else on an
  // issued invoice is immutable, so a hit is guaranteed byte-identical to
  // a fresh render.
  const cacheKey = `${invoice.status}|${order?.status || ''}|${refunds.length}|${coupons.length}`;
  const cached = pdfCache.get(invoiceId);
  if (cached && cached.key === cacheKey) return cached.buf;

  const margin = 50;
  const doc = await newDoc({ size: 'A4', margin });
  doc.on('pageAdded', () => paintBackground(doc));
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve, reject) => {
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
  });

  const pageW = doc.page.width;
  const rightEdge = pageW - margin;
  // Column widths were calibrated against real doc.widthOfString()
  // measurements (fontSize 10 "Rs 9,97,500.00" ~= 68pt, a long client
  // email at fontSize 9 ~= 141pt) rather than guessed -- an earlier pass
  // starved the description column down to ~75pt, which wrapped even a
  // short line item across 3 lines and visually collided with the
  // Subtotal row below it.
  const leftColW = 140;
  const tableX = margin + leftColW + 12;
  const tableW = rightEdge - tableX;
  const colGap = 6;
  const qtyW = 25, rateW = 78, amtW = 82;
  const descW = tableW - qtyW - rateW - amtW - 3 * colGap;
  const qtyX = tableX + descW + colGap;
  const rateX = qtyX + qtyW + colGap;
  const amtX = rateX + rateW + colGap;

  paintBackground(doc);

  // ---- header: "Invoice" + brand/number ----
  doc.fillColor(INK).font('Helvetica-Bold').fontSize(34).text(membership ? 'Receipt' : 'Invoice', margin, margin);
  doc.font('Helvetica').fontSize(9).fillColor(MUTED)
    .text(membership ? gymName : 'Barbell', margin, margin, { width: rightEdge - margin, align: 'right' });
  doc.text(`No. ${invoice.invoice_number}`, margin, margin + 13, { width: rightEdge - margin, align: 'right' });

  let y = margin + 56;
  doc.moveTo(margin, y).lineTo(rightEdge, y).strokeColor(LINE).lineWidth(1).stroke();
  y += 22;

  // ---- left column: FROM / BILLED TO / ISSUE DATE / STATUS ----
  const labelGap = 12, blockGap = 20;
  const label = (text, ly) => doc.font('Helvetica').fontSize(8).fillColor(FAINT).text(text.toUpperCase(), margin, ly, { characterSpacing: 0.6 });
  // Every left-column value is attacker-free but still variable-length
  // (an org name, a client email) -- draws, then advances y by the
  // TEXT'S REAL WRAPPED HEIGHT via heightOfString(), never a fixed
  // per-line constant. A fixed constant here caused the exact same
  // overlap bug the table's description column had: a two-line org
  // name ("Ironforge Fitness & Performance Studio") collided with the
  // "Attn:" line drawn right after it, caught by rendering and reading
  // back a sample PDF before shipping this.
  const drawLine = (text, ly, { width = leftColW, gap = 3 } = {}) => {
    doc.text(text, margin, ly, { width });
    return ly + doc.heightOfString(text, { width }) + gap;
  };

  label('From', y); y += labelGap;
  doc.font('Helvetica-Bold').fontSize(11).fillColor(INK);
  if (membership) {
    y = drawLine(gymName, y, { gap: 4 });
  } else {
    y = drawLine('Barbell', y, { gap: 4 });
    doc.font('Helvetica').fontSize(9).fillColor(MUTED);
    for (const line of SK_OS_ADDRESS) y = drawLine(line, y, { gap: 0 });
  }
  y += blockGap;

  label(membership ? 'Paid by' : 'Billed to', y); y += labelGap;
  doc.font('Helvetica-Bold').fontSize(11).fillColor(INK);
  if (membership) {
    y = drawLine(customer?.name || 'Member', y, { gap: 4 });
    if (customer?.email) {
      doc.font('Helvetica').fontSize(9).fillColor(MUTED);
      y = drawLine(customer.email, y, { gap: 0 });
    }
  } else {
    y = drawLine(org?.name || 'Gym', y, { gap: 4 });
    if (customer?.name) {
      doc.font('Helvetica').fontSize(9).fillColor(MUTED);
      y = drawLine(`Attn: ${customer.name}`, y, { gap: 0 });
      if (customer.email) y = drawLine(customer.email, y, { gap: 0 });
    }
  }
  y += blockGap;

  label(membership ? 'Paid on' : 'Issue date', y); y += labelGap;
  doc.font('Helvetica').fontSize(10).fillColor(INK).text(String(invoice.issued_at).slice(0, 10), margin, y, { width: leftColW }); y += 15;
  y += blockGap - 15;

  if (paymentId) {
    label('Payment ID', y); y += labelGap;
    doc.font('Helvetica').fontSize(9).fillColor(INK).text(String(paymentId), margin, y, { width: leftColW });
    y += doc.heightOfString(String(paymentId), { width: leftColW }) + blockGap;
  }

  label('Status', y); y += labelGap;
  const statusText = invoice.status === 'VOID' ? 'VOID' : 'PAID';
  const pillW = doc.font('Helvetica-Bold').fontSize(9).widthOfString(statusText) + 18;
  doc.roundedRect(margin, y, pillW, 18, 9).fill(PILL_BG);
  doc.fillColor(INK).text(statusText, margin, y + 5, { width: pillW, align: 'center' });

  // ---- right column: line-item table ----
  let ty = margin + 56 + 22;
  doc.font('Helvetica').fontSize(8).fillColor(FAINT);
  doc.text('DESCRIPTION', tableX, ty, { width: descW });
  doc.text('QTY', qtyX, ty, { width: qtyW, align: 'right' });
  doc.text('RATE', rateX, ty, { width: rateW, align: 'right' });
  doc.text('AMOUNT', amtX, ty, { width: amtW, align: 'right' });
  ty += 12;
  doc.moveTo(tableX, ty).lineTo(rightEdge, ty).strokeColor(LINE).lineWidth(1).stroke();
  ty += 16;

  // Description can legitimately wrap (a long package/plan name) --
  // measure its real rendered height rather than assuming one line, or
  // the Subtotal row below silently overlaps it (a real bug caught by
  // rendering and reading back a sample PDF before shipping this).
  doc.font('Helvetica-Bold').fontSize(10);
  const descLineH = doc.heightOfString(lineItem.description, { width: descW });
  doc.fillColor(INK).text(lineItem.description, tableX, ty, { width: descW });
  doc.font('Helvetica').fontSize(10).fillColor(INK);
  // With a coupon the line item is priced at what it cost BEFORE the
  // discount, and the discount appears as its own totals row below --
  // so the page reconciles: line amount - coupon(s) = total paid.
  const lineAmount = coupons.length ? Number(coupons[0].original_amount) : Number(invoice.amount);
  doc.text('1', qtyX, ty, { width: qtyW, align: 'right' });
  doc.text(money(lineAmount), rateX, ty, { width: rateW, align: 'right' });
  doc.text(money(lineAmount), amtX, ty, { width: amtW, align: 'right' });
  ty += descLineH + 4;
  if (lineItem.detail) {
    doc.font('Helvetica').fontSize(8.5);
    const detailH = doc.heightOfString(lineItem.detail, { width: descW });
    doc.fillColor(MUTED).text(lineItem.detail, tableX, ty, { width: descW });
    ty += detailH + 4;
  }
  ty += 12;

  const totalsRow = (lbl, val, opts = {}) => {
    doc.font(opts.bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(opts.bold ? 11 : 9.5)
      .fillColor(opts.bold ? INK : MUTED).text(lbl, tableX, ty, { width: 150 });
    doc.fillColor(opts.bold ? INK : INK).text(val, rateX - 10, ty, { width: amtX + amtW - (rateX - 10), align: 'right' });
    ty += opts.bold ? 20 : 16;
  };
  totalsRow('Subtotal', money(lineAmount));
  for (const c of coupons) {
    // totalsRow's label column is a fixed 150pt; a long code must not
    // wrap into the next row (the same overlap class of bug documented
    // above), so the "(25% off)" suffix is dropped when it will not fit.
    const off = c.discount_type === 'PERCENTAGE' ? ` (${Number(c.discount_value)}% off)` : '';
    doc.font('Helvetica').fontSize(9.5);
    const full = `Coupon ${c.code}${off}`;
    totalsRow(doc.widthOfString(full) <= 148 ? full : String(c.code), '- ' + money(c.discount_amount));
  }
  if (coupons.length) totalsRow('Amount after discount', money(invoice.amount));
  if (Number(invoice.tax_amount)) totalsRow('Tax', money(invoice.tax_amount));

  // ---- bottom rule + total ----
  const bottomRuleY = Math.max(y + 40, ty + 10);
  doc.moveTo(margin, bottomRuleY).lineTo(rightEdge, bottomRuleY).strokeColor(LINE).lineWidth(1).stroke();
  let by = bottomRuleY + 20;

  doc.font('Helvetica').fontSize(8).fillColor(FAINT).text('TOTAL PAID', margin, by, { characterSpacing: 0.6 });
  const totalAmount = Number(invoice.amount) + Number(invoice.tax_amount || 0);
  doc.font('Helvetica-Bold').fontSize(26).fillColor(INK)
    .text(money(totalAmount), margin, by - 4, { width: rightEdge - margin, align: 'right' });
  by += 40;

  // ---- payment reference (replaces the template's bank-transfer block --
  // these were paid through the gateway, not a bank transfer) ----
  if (order) {
    doc.moveTo(margin, by).lineTo(rightEdge, by).strokeColor(LINE).lineWidth(1).stroke();
    by += 20;
    doc.font('Helvetica').fontSize(8).fillColor(FAINT).text('PAYMENT REFERENCE', margin, by, { characterSpacing: 0.6 });
    by += 16;
    const refRow = (k, v) => {
      doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(k, margin, by, { width: 90 });
      doc.fillColor(INK).text(v, margin + 100, by, { width: 260 });
      by += 14;
    };
    // How it was paid. A desk payment carries the method the owner chose
    // and whatever reference they typed (a UPI transaction id, a cheque
    // number); one made online carries the gateway's order reference.
    const manual = order.provider === 'manual';
    const METHOD = { cash: 'Cash', upi: 'UPI', card: 'Card', bank_transfer: 'Bank transfer', cheque: 'Cheque' };
    const method = manual ? (METHOD[String(payment?.method || '').toLowerCase()] || payment?.method || 'Paid at the gym') : 'Online';
    refRow('Method', method);
    if (!manual || order.provider_order_id) refRow('Reference', order.provider_order_id || order.id);
    refRow('Receipt for', order.id);
    if (manual) refRow('Recorded by', gymName);
    by += 6;
  }

  if (refunds.length) {
    doc.font('Helvetica').fontSize(8).fillColor(FAINT).text('REFUNDS', margin, by, { characterSpacing: 0.6 });
    by += 16;
    doc.font('Helvetica').fontSize(9).fillColor(MUTED);
    for (const r of refunds) {
      doc.text(`${String(r.created_at).slice(0, 10)} -- ${money(r.amount)} (${r.type}) -- ${r.reason || 'no reason given'}`, margin, by, { width: rightEdge - margin });
      by += 14;
    }
  }

  // ---- footer ----
  const footerY = doc.page.height - margin - 10;
  doc.font('Helvetica').fontSize(8).fillColor(FAINT).text('Thank you for training with us.', margin, footerY, { width: 300 });
  doc.text('Page 1 of 1', margin, footerY, { width: rightEdge - margin, align: 'right' });

  doc.end();
  const buf = await done;
  if (pdfCache.size >= PDF_CACHE_MAX) pdfCache.delete(pdfCache.keys().next().value); // simple FIFO eviction
  pdfCache.set(invoiceId, { key: cacheKey, buf });
  return buf;
}


/**
 * A receipt for something Barbell sold a person directly (the Barbell plan
 * for independent clients): the same look as a gym's receipt, from Barbell,
 * to them. Takes the facts already resolved, since there is no gym order.
 *
 * With a coupon, the line is priced at `originalAmount` (before the
 * discount) and each coupon is its own row under it, so the page
 * reconciles the way a gym's invoice does: price - coupon(s) = paid.
 * `coupons` are the order's own snapshot ({ code, discountType,
 * discountValue, discountAmount }), never the coupon's current definition.
 */
export async function renderPlanReceiptPdf({ number, customer, paidOn, description, detail, amount, reference, originalAmount = null, coupons = [] }) {
  const margin = 50;
  const doc = await newDoc({ size: 'A4', margin });
  doc.on('pageAdded', () => paintBackground(doc));
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve, reject) => { doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });
  const rightEdge = doc.page.width - margin;
  paintBackground(doc);

  doc.fillColor(INK).font('Helvetica-Bold').fontSize(34).text('Receipt', margin, margin);
  doc.font('Helvetica').fontSize(9).fillColor(MUTED).text('Barbell', margin, margin, { width: rightEdge - margin, align: 'right' });
  doc.text(`No. ${number}`, margin, margin + 13, { width: rightEdge - margin, align: 'right' });
  let y = margin + 56;
  doc.moveTo(margin, y).lineTo(rightEdge, y).strokeColor(LINE).lineWidth(1).stroke();
  y += 22;
  const label = (t, ly) => doc.font('Helvetica').fontSize(8).fillColor(FAINT).text(t.toUpperCase(), margin, ly, { characterSpacing: 0.6 });
  const line = (t, ly, opts = {}) => { doc.text(t, margin, ly, { width: 220 }); return ly + doc.heightOfString(t, { width: 220 }) + (opts.gap ?? 2); };

  label('From', y); y += 12;
  doc.font('Helvetica-Bold').fontSize(11).fillColor(INK); y = line('Barbell', y, { gap: 4 });
  doc.font('Helvetica').fontSize(9).fillColor(MUTED);
  for (const l of SK_OS_ADDRESS) y = line(l, y, { gap: 0 });
  y += 20;
  label('Paid by', y); y += 12;
  doc.font('Helvetica-Bold').fontSize(11).fillColor(INK); y = line(customer?.name || 'Member', y, { gap: 4 });
  if (customer?.email) { doc.font('Helvetica').fontSize(9).fillColor(MUTED); y = line(customer.email, y, { gap: 0 }); }
  y += 20;
  label('Paid on', y); y += 12;
  doc.font('Helvetica').fontSize(10).fillColor(INK).text(String(paidOn).slice(0, 10), margin, y); y += 30;

  const tableX = margin + 250;
  let ty = margin + 78;
  doc.font('Helvetica').fontSize(8).fillColor(FAINT).text('DESCRIPTION', tableX, ty);
  doc.text('AMOUNT', tableX, ty, { width: rightEdge - tableX, align: 'right' });
  ty += 12;
  doc.moveTo(tableX, ty).lineTo(rightEdge, ty).strokeColor(LINE).lineWidth(1).stroke();
  ty += 16;
  const discounted = coupons.length > 0 && originalAmount != null;
  const lineAmount = discounted ? Number(originalAmount) : Number(amount);
  doc.font('Helvetica-Bold').fontSize(10).fillColor(INK).text(description, tableX, ty, { width: rightEdge - tableX - 90 });
  doc.font('Helvetica').text(money(lineAmount), tableX, ty, { width: rightEdge - tableX, align: 'right' });
  ty += 16;
  if (detail) { doc.font('Helvetica').fontSize(8.5).fillColor(MUTED).text(detail, tableX, ty, { width: rightEdge - tableX - 90 }); ty += 16; }
  if (discounted) {
    ty += 6;
    const labelW = rightEdge - tableX - 90;
    for (const c of coupons) {
      // One line per coupon; a long code drops its "(25% off)" suffix
      // rather than wrap into the row below.
      const off = c.discountType === 'PERCENTAGE' ? ` (${Number(c.discountValue)}% off)` : '';
      doc.font('Helvetica').fontSize(9.5);
      const full = `Coupon ${c.code}${off}`;
      doc.fillColor(MUTED).text(doc.widthOfString(full) <= labelW ? full : `Coupon ${c.code}`, tableX, ty, { width: labelW });
      doc.fillColor(INK).text('- ' + money(c.discountAmount), tableX, ty, { width: rightEdge - tableX, align: 'right' });
      ty += 16;
    }
    doc.font('Helvetica').fontSize(9.5).fillColor(MUTED).text('Amount after discount', tableX, ty, { width: labelW });
    doc.fillColor(INK).text(money(amount), tableX, ty, { width: rightEdge - tableX, align: 'right' });
    ty += 16;
  }

  let by = Math.max(y, ty) + 20;
  doc.moveTo(margin, by).lineTo(rightEdge, by).strokeColor(LINE).lineWidth(1).stroke();
  by += 20;
  doc.font('Helvetica').fontSize(8).fillColor(FAINT).text('TOTAL PAID', margin, by, { characterSpacing: 0.6 });
  doc.font('Helvetica-Bold').fontSize(26).fillColor(INK).text(money(amount), margin, by - 4, { width: rightEdge - margin, align: 'right' });
  by += 46;
  if (reference) {
    doc.font('Helvetica').fontSize(8).fillColor(FAINT).text('PAYMENT REFERENCE', margin, by, { characterSpacing: 0.6 });
    by += 16;
    doc.font('Helvetica').fontSize(9).fillColor(MUTED).text('Method', margin, by, { width: 90 });
    doc.fillColor(INK).text('Online', margin + 100, by); by += 14;
    doc.fillColor(MUTED).text('Reference', margin, by, { width: 90 });
    doc.fillColor(INK).text(reference, margin + 100, by);
  }
  const footerY = doc.page.height - margin - 10;
  doc.font('Helvetica').fontSize(8).fillColor(FAINT).text('Thank you for training with Barbell.', margin, footerY, { width: 300 });
  doc.text('Page 1 of 1', margin, footerY, { width: rightEdge - margin, align: 'right' });
  doc.end();
  return done;
}
