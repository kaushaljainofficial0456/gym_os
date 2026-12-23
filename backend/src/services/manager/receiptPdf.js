// ============================================================
// MEMBERSHIP PAYMENT RECEIPT -- the receipt a gym's front desk prints or
// downloads for money taken at the desk.
//
// Unlike the dark on-screen invoice (invoicePdf.js), this is laid out for
// paper: white page, black text, the gym's name on top. It states the
// whole position of the membership, not just this payment -- total
// payable, received so far, outstanding -- because "how much do I still
// owe?" is the first thing a member asks.
//
// It says, in words, that the payment was RECORDED BY GYM STAFF and not
// verified by a payment gateway. A desk receipt must never look like proof
// a bank confirmed the money.
//
// The receipt number is the invoices row the existing receipt machinery
// issues (receiptManualPayment), so a desk payment has one number whether
// it is opened here or from the member's own app.
// ============================================================

const INK = '#111111';
const MUTED = '#555555';
const FAINT = '#8A8A8A';
const RULE = '#DDDDDD';

const money = (n) => 'Rs ' + Number(n || 0).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const METHOD = { cash: 'Cash', upi: 'UPI', bank_transfer: 'Bank transfer', card: 'Card', other: 'Other' };

/**
 * @param {object} r
 *   gymName, gymAddress, gymPhone, receiptNumber, member {name, email, phone},
 *   plan {name, start, end}, payment {amount, method, paidOn, reference, recordedBy, manual},
 *   totals {payable, paid, outstanding, discount, listPrice}
 */
export async function renderMembershipReceiptPdf(r) {
  // Loaded for the first receipt, not at start-up: pdfkit alone was a fifth of
  // the time a sleeping server took to answer whoever woke it.
  const { default: PDFDocument } = await import('pdfkit');
  const margin = 56;
  const doc = new PDFDocument({ size: 'A4', margin, info: { Title: `Receipt ${r.receiptNumber}` } });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve, reject) => { doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });
  const right = doc.page.width - margin;
  const width = right - margin;

  // Header: gym, then "Receipt" and its number.
  doc.font('Helvetica-Bold').fontSize(18).fillColor(INK).text(r.gymName || 'Gym', margin, margin, { width: width - 180 });
  let hy = doc.y + 2;
  doc.font('Helvetica').fontSize(9).fillColor(MUTED);
  if (r.gymAddress) { doc.text(r.gymAddress, margin, hy, { width: width - 180 }); hy = doc.y; }
  if (r.gymPhone) { doc.text(r.gymPhone, margin, hy, { width: width - 180 }); hy = doc.y; }
  doc.font('Helvetica-Bold').fontSize(22).fillColor(INK).text('Receipt', margin, margin, { width, align: 'right' });
  doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(`No. ${r.receiptNumber}`, margin, margin + 28, { width, align: 'right' });
  doc.text(`Date ${String(r.payment.paidOn || '').slice(0, 10)}`, margin, margin + 41, { width, align: 'right' });

  let y = Math.max(hy, margin + 60) + 18;
  doc.moveTo(margin, y).lineTo(right, y).strokeColor(RULE).lineWidth(1).stroke();
  y += 18;

  const label = (t, x, ly) => doc.font('Helvetica').fontSize(8).fillColor(FAINT).text(t.toUpperCase(), x, ly, { characterSpacing: 0.6 });
  // Received from / membership side by side.
  const col2 = margin + width / 2;
  label('Received from', margin, y);
  label('Membership', col2, y);
  y += 13;
  doc.font('Helvetica-Bold').fontSize(11).fillColor(INK).text(r.member.name || 'Member', margin, y, { width: width / 2 - 12 });
  doc.text(r.plan.name || 'Membership', col2, y, { width: width / 2 });
  y += 16;
  doc.font('Helvetica').fontSize(9).fillColor(MUTED);
  let ly = y;
  if (r.member.phone) { doc.text(r.member.phone, margin, ly, { width: width / 2 - 12 }); ly += 12; }
  if (r.member.email) { doc.text(r.member.email, margin, ly, { width: width / 2 - 12 }); ly += 12; }
  doc.text(`${r.plan.start} to ${r.plan.end}`, col2, y, { width: width / 2 });
  y = Math.max(ly, y + 12) + 22;

  // The payment itself.
  doc.moveTo(margin, y).lineTo(right, y).strokeColor(RULE).stroke();
  y += 14;
  const row = (k, v, { bold = false, size = 10 } = {}) => {
    doc.font('Helvetica').fontSize(size).fillColor(MUTED).text(k, margin, y, { width: width - 160 });
    doc.font(bold ? 'Helvetica-Bold' : 'Helvetica').fontSize(size).fillColor(INK).text(v, margin, y, { width, align: 'right' });
    y += size + 9;
  };
  if (r.totals.discount > 0) {
    row('Plan price', money(r.totals.listPrice));
    row('Discount', '- ' + money(r.totals.discount));
  }
  row('Total payable', money(r.totals.payable), { bold: true });
  y += 4;
  doc.moveTo(margin, y).lineTo(right, y).strokeColor(RULE).stroke();
  y += 14;
  row('Amount received (this receipt)', money(r.payment.amount), { bold: true, size: 13 });
  row('Payment method', METHOD[r.payment.method] || r.payment.method || '-');
  if (r.payment.reference) row('Reference', r.payment.reference);
  y += 4;
  doc.moveTo(margin, y).lineTo(right, y).strokeColor(RULE).stroke();
  y += 14;
  row('Received to date', money(r.totals.paid));
  row('Outstanding balance', money(r.totals.outstanding), { bold: true });

  y += 18;
  doc.font('Helvetica').fontSize(8.5).fillColor(FAINT).text(
    r.payment.manual
      ? `Payment recorded by gym staff${r.payment.recordedBy ? ` (${r.payment.recordedBy})` : ''}. Not verified by a payment gateway.`
      : 'Payment verified by the payment gateway.',
    margin, y, { width });

  const footerY = doc.page.height - margin - 10;
  doc.font('Helvetica').fontSize(8).fillColor(FAINT).text(`Thank you for training with ${r.gymName || 'us'}.`, margin, footerY, { width: width - 120 });
  doc.text('Powered by Barbell', margin, footerY, { width, align: 'right' });
  doc.end();
  return done;
}
