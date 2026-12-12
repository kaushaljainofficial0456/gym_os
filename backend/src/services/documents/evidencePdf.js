// ============================================================
// SIGNATURE RECORD PDF -- "Electronic acceptance record".
//
// Rendered on demand from the stored rows (signatures.js#signatureRecord),
// never stored: there is nothing to keep in sync, it works without object
// storage, and every download re-checks the evidence hash, so a record that
// was tampered with in the database says so on its face. Laid out for
// paper like the desk receipt (receiptPdf.js): white page, black text.
//
// Wording is deliberate: this is an electronic acceptance record, not a
// certified digital signature, and the PDF says so. It makes no claim about
// legal validity in any jurisdiction.
//
// pdfkit's built-in fonts only cover Western European characters. Anything
// outside that range is printed as "?" with a note -- the stored text is
// unchanged, and the content hash on the record still identifies it.
// ============================================================
import PDFDocument from 'pdfkit';

const INK = '#111111';
const MUTED = '#555555';
const FAINT = '#8A8A8A';
const RULE = '#DDDDDD';
const WARN = '#9A3412';

// Characters the standard PDF fonts (WinAnsi) can show.
const WIN_ANSI_EXTRA = new Set([...'€‚ƒ„…†‡ˆ‰Š‹ŒŽ‘’“”•–—˜™š›œžŸ']);
function printable(text) {
  let replaced = false;
  const out = Array.from(String(text ?? '')).map((ch) => {
    const c = ch.codePointAt(0);
    if (ch === '\n' || ch === '\t' || (c >= 0x20 && c <= 0x7e) || (c >= 0xa0 && c <= 0xff) || WIN_ANSI_EXTRA.has(ch)) return ch;
    replaced = true;
    return '?';
  }).join('');
  return { text: out, replaced };
}

function fmtTime(iso, tz) {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  let local = null;
  try {
    local = new Intl.DateTimeFormat('en-GB', { timeZone: tz || 'UTC', dateStyle: 'medium', timeStyle: 'long' }).format(d);
  } catch { /* unknown zone: UTC only */ }
  const utc = `${d.toISOString().replace('T', ' ').replace(/\.\d+Z$/, ' UTC')}`;
  return local ? `${local}  (${utc})` : utc;
}

const STATUS_LINE = {
  VALID: 'Current. This is the member\'s latest acceptance of this document.',
  SUPERSEDED: 'Replaced. The member accepted this document again later; this record is kept as history.',
  REVOKED: 'Revoked by the gym. The member is asked to accept the document again.',
};

/**
 * @param {object} r  signatures.js#signatureRecord(...)
 * @param {object} [opts] { tz: the gym's timezone, generatedAt: ISO }
 * @returns {Promise<Buffer>}
 */
export async function renderSignatureRecordPdf(r, { tz = 'UTC', generatedAt = new Date().toISOString() } = {}) {
  const margin = 56;
  const doc = new PDFDocument({ size: 'A4', margin, info: { Title: `Acceptance record ${r.id}`, Subject: r.document.title } });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((resolve, reject) => { doc.on('end', () => resolve(Buffer.concat(chunks))); doc.on('error', reject); });
  const width = doc.page.width - margin * 2;
  let anyReplaced = false;
  const t = (s) => { const p = printable(s); anyReplaced = anyReplaced || p.replaced; return p.text; };

  // Header.
  doc.font('Helvetica-Bold').fontSize(16).fillColor(INK).text(t(r.gymName), margin, margin, { width });
  doc.font('Helvetica-Bold').fontSize(20).text('Electronic acceptance record', { width });
  doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(`Record ${r.id}`, { width });
  doc.moveDown(0.6);
  doc.moveTo(margin, doc.y).lineTo(margin + width, doc.y).strokeColor(RULE).lineWidth(1).stroke();
  doc.moveDown(0.8);

  // Status and integrity.
  const statusText = r.status === 'REVOKED'
    ? `${STATUS_LINE.REVOKED} Revoked ${fmtTime(r.revokedAt, tz)}. Reason: ${r.revokeReason || '-'}`
    : r.status === 'SUPERSEDED'
      ? `${STATUS_LINE.SUPERSEDED} Replaced ${fmtTime(r.supersededAt, tz)}.`
      : STATUS_LINE.VALID;
  doc.font('Helvetica-Bold').fontSize(10).fillColor(r.status === 'VALID' ? INK : WARN).text(`Status: ${r.status}`, { width });
  doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(t(statusText), { width });
  doc.moveDown(0.4);
  const intact = r.integrity.evidenceIntact && r.integrity.versionMatches;
  doc.font('Helvetica-Bold').fontSize(9).fillColor(intact ? INK : WARN)
    .text(intact
      ? 'Integrity check: passed. The stored evidence matches its hash and the accepted version is unchanged.'
      : 'Integrity check: FAILED. The stored record no longer matches the hash taken at signing. Treat it as unreliable.', { width });
  doc.moveDown(1);

  const label = (s) => { doc.font('Helvetica').fontSize(8).fillColor(FAINT).text(s.toUpperCase(), { width, characterSpacing: 0.6 }); };
  const field = (k, v) => {
    doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(`${k}: `, { continued: true, width });
    doc.fillColor(INK).text(t(v == null || v === '' ? '-' : String(v)), { width });
  };

  label('Document');
  field('Title', r.document.title);
  field('Type', r.document.kindLabel);
  field('Version', r.version ? `${r.version.versionNumber}${r.version.publishedAt ? `, published ${fmtTime(r.version.publishedAt, tz)}` : ''}` : '-');
  field('Format', r.version?.format === 'PDF' ? `PDF file "${r.version.fileName || 'document.pdf'}"` : 'Text');
  field('Content SHA-256', r.contentSha256);
  doc.moveDown(0.8);

  label('Accepted by');
  field('Name typed by the member', r.signerName);
  field('Member account', [r.member.name, r.signerEmail || r.member.email].filter(Boolean).join(', '));
  field('Member id', r.member.id);
  doc.moveDown(0.8);

  label('When and how');
  field('Accepted at', fmtTime(r.signedAt, tz));
  field('IP address', r.ip);
  field('Device', r.userAgent);
  field('Renewal due', r.expiresAt ? fmtTime(r.expiresAt, tz) : 'Does not expire');
  doc.moveDown(0.8);

  label('Statement the member agreed to');
  doc.font('Helvetica-Oblique').fontSize(10).fillColor(INK).text(`"${t(r.consentText)}"`, { width });
  doc.moveDown(0.8);

  if (r.signatureImage) {
    label('Drawn signature');
    try {
      const buf = Buffer.from(String(r.signatureImage).split(',')[1] || '', 'base64');
      if (doc.y + 90 > doc.page.height - margin) doc.addPage();
      doc.image(buf, margin, doc.y + 4, { fit: [220, 80] });
      doc.y += 90;
    } catch {
      doc.font('Helvetica').fontSize(9).fillColor(MUTED).text('(stored, but could not be drawn here)', { width });
    }
    doc.moveDown(0.4);
  }

  label('Evidence SHA-256');
  doc.font('Courier').fontSize(8).fillColor(INK).text(r.evidenceSha256, { width });
  doc.moveDown(1);

  // The accepted text itself (text documents), or a pointer to the file.
  label(`Document as accepted (version ${r.version?.versionNumber ?? '-'})`);
  if (r.version?.format === 'TEXT') {
    doc.font('Helvetica').fontSize(9.5).fillColor(INK).text(t(r.version.bodyText || ''), { width, lineGap: 2 });
  } else {
    doc.font('Helvetica').fontSize(9).fillColor(MUTED).text(
      t(`The accepted document is the PDF file "${r.version?.fileName || 'document.pdf'}"${r.version?.fileSize ? ` (${Math.round(r.version.fileSize / 1024)} KB)` : ''}. `
        + 'Its SHA-256 above identifies the exact file. Download it from the same screen as this record.'), { width });
  }
  doc.moveDown(1.2);

  // Footer note.
  doc.moveTo(margin, doc.y).lineTo(margin + width, doc.y).strokeColor(RULE).stroke();
  doc.moveDown(0.6);
  doc.font('Helvetica').fontSize(7.5).fillColor(FAINT).text(
    `Generated ${fmtTime(generatedAt, tz)} from the record stored when the member accepted this document. `
    + 'This is an electronic acceptance record, not a certified digital signature. Whether it meets the legal requirements '
    + 'that apply to your gym is for the gym to confirm with its own adviser.'
    + (anyReplaced ? ' Some characters could not be shown in this PDF and appear as "?"; the stored text is unchanged.' : ''),
    { width });

  doc.end();
  return done;
}
