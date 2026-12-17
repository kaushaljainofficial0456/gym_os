// ============================================================
// READING A GYM'S MEMBER SHEET -- CSV or Excel (.xlsx), no dependencies.
//
// A gym's member list comes out of Excel, Google Sheets, an old gym
// software's export or a phone's notes app. This turns any of those into
// { headers, rows } -- strings only, nothing interpreted yet (normalize.js
// decides what a cell means once the columns are mapped).
//
// Defences, because the file is untrusted input:
//   * size, row, column and cell-length caps (MAX_*), checked while reading;
//   * an .xlsx is a zip: entries are inflated with a hard output cap, so a
//     zip bomb stops at the cap instead of filling memory;
//   * text encodings: UTF-8 (with or without BOM), UTF-16 LE/BE (Excel's
//     "Unicode text"), and Windows-1252 for old exports that are not UTF-8;
//   * nothing in a cell is ever evaluated. Formula-looking cells are
//     reported by normalize.js and neutralised whenever data goes back out
//     as CSV (csvCell below).
// ============================================================
import zlib from 'node:zlib';

export const MAX_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_ROWS = 5000;
export const MAX_COLUMNS = 60;
export const MAX_CELL_CHARS = 500;
const MAX_XLSX_ENTRY_BYTES = 40 * 1024 * 1024;

export class SheetError extends Error {
  constructor(message) { super(message); this.name = 'SheetError'; }
}

/* ───────────────────────── text decoding ───────────────────────── */

export function decodeText(buf) {
  if (buf.length >= 3 && buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8');
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf.subarray(2));
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf.subarray(2));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buf);
  } catch {
    // Not valid UTF-8: an older Excel "CSV" saved in the Windows code page.
    return new TextDecoder('windows-1252').decode(buf);
  }
}

/* ───────────────────────── CSV ───────────────────────── */

function detectDelimiter(text) {
  const firstLine = text.slice(0, 4000).split(/\r?\n/)[0] || '';
  let best = ',';
  let bestCount = -1;
  for (const d of [',', ';', '\t', '|']) {
    let count = 0;
    let quoted = false;
    for (const ch of firstLine) {
      if (ch === '"') quoted = !quoted;
      else if (ch === d && !quoted) count += 1;
    }
    if (count > bestCount) { best = d; bestCount = count; }
  }
  return best;
}

/** RFC 4180 CSV (quotes, doubled quotes, CR/LF/CRLF, embedded newlines). */
export function parseCsv(text) {
  const delim = detectDelimiter(text);
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  let i = 0;
  const pushCell = () => {
    if (row.length >= MAX_COLUMNS) throw new SheetError(`The file has more than ${MAX_COLUMNS} columns. Remove the extra columns and try again.`);
    row.push(cell);
    cell = '';
  };
  const pushRow = () => {
    pushCell();
    if (row.some((c) => c.trim() !== '')) {
      rows.push(row);
      if (rows.length > MAX_ROWS + 1) throw new SheetError(`The file has more than ${MAX_ROWS.toLocaleString('en-IN')} rows. Split it into smaller files.`);
    }
    row = [];
  };
  while (i < text.length) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') { cell += '"'; i += 2; continue; }
        quoted = false; i += 1; continue;
      }
      cell += ch; i += 1; continue;
    }
    if (ch === '"' && cell.trim() === '') { cell = ''; quoted = true; i += 1; continue; }
    if (ch === delim) { pushCell(); i += 1; continue; }
    if (ch === '\r') { pushRow(); i += text[i + 1] === '\n' ? 2 : 1; continue; }
    if (ch === '\n') { pushRow(); i += 1; continue; }
    cell += ch; i += 1;
  }
  if (cell !== '' || row.length) pushRow();
  return rows;
}

/* ───────────────────────── XLSX (zip + XML) ───────────────────────── */

function readZipEntries(buf) {
  // End of central directory: the last 22+ bytes (plus up to 64 KB comment).
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65_535); i -= 1) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new SheetError('This Excel file could not be read. Save it again as .xlsx or .csv.');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entries = new Map();
  for (let n = 0; n < count; n += 1) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new SheetError('This Excel file is damaged. Save it again as .xlsx or .csv.');
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString('utf8');
    entries.set(name, { method, compSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  const read = (name) => {
    const e = entries.get(name);
    if (!e) return null;
    const lo = e.localOffset;
    if (lo + 30 > buf.length || buf.readUInt32LE(lo) !== 0x04034b50) throw new SheetError('This Excel file is damaged. Save it again as .xlsx or .csv.');
    const start = lo + 30 + buf.readUInt16LE(lo + 26) + buf.readUInt16LE(lo + 28);
    const data = buf.subarray(start, start + e.compSize);
    try {
      if (e.method === 0) return data.toString('utf8');
      if (e.method === 8) return zlib.inflateRawSync(data, { maxOutputLength: MAX_XLSX_ENTRY_BYTES }).toString('utf8');
    } catch {
      throw new SheetError('This Excel file is too large or damaged to read. Save it as .csv and try again.');
    }
    throw new SheetError('This Excel file uses a format we cannot read. Save it as .csv and try again.');
  };
  return { names: [...entries.keys()], read };
}

const decodeXml = (s) => s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e) => {
  const k = e.toLowerCase();
  if (k === 'amp') return '&';
  if (k === 'lt') return '<';
  if (k === 'gt') return '>';
  if (k === 'quot') return '"';
  if (k === 'apos') return "'";
  const code = k.startsWith('#x') ? parseInt(k.slice(2), 16) : parseInt(k.slice(1), 10);
  return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : '';
});
const textRuns = (xml) => [...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>|<t(?:\s[^>]*)?\/>/g)].map((m) => decodeXml(m[1] || '')).join('');

/** Column letters -> zero-based index ("A" -> 0, "AB" -> 27). */
function colIndex(ref) {
  const letters = /^[A-Z]+/.exec(ref || '')?.[0] || '';
  let n = 0;
  for (const ch of letters) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

export function parseXlsx(buf) {
  const zip = readZipEntries(buf);
  const workbook = zip.read('xl/workbook.xml');
  if (!workbook) throw new SheetError('This file is not an Excel workbook. Use .xlsx or .csv.');
  // The first sheet in the workbook's own order, resolved through its rels.
  const firstSheet = /<sheet\b[^>]*\br:id="([^"]+)"/.exec(workbook)?.[1] || /<sheet\b[^>]*\bid="([^"]+)"/.exec(workbook)?.[1];
  let sheetPath = 'xl/worksheets/sheet1.xml';
  const rels = zip.read('xl/_rels/workbook.xml.rels');
  if (firstSheet && rels) {
    const rel = [...rels.matchAll(/<Relationship\b[^>]*>/g)].map((m) => m[0]).find((tag) => tag.includes(`Id="${firstSheet}"`));
    const target = rel && /Target="([^"]+)"/.exec(rel)?.[1];
    if (target) sheetPath = target.startsWith('/') ? target.slice(1) : `xl/${target.replace(/^\.\//, '')}`;
  }
  const sheet = zip.read(sheetPath);
  if (!sheet) throw new SheetError('The first sheet of this workbook is empty or missing.');
  const sharedXml = zip.read('xl/sharedStrings.xml');
  const shared = sharedXml ? [...sharedXml.matchAll(/<si\b[^>]*>([\s\S]*?)<\/si>/g)].map((m) => textRuns(m[1])) : [];

  const rows = [];
  for (const rm of sheet.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const row = [];
    for (const cm of rm[1].matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cm[1];
      const body = cm[2] || '';
      const ref = /\br="([A-Z]+\d+)"/.exec(attrs)?.[1];
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1] || 'n';
      const idx = ref ? colIndex(ref) : row.length;
      if (idx >= MAX_COLUMNS) throw new SheetError(`The sheet has more than ${MAX_COLUMNS} columns. Remove the extra columns and try again.`);
      let value = '';
      if (type === 's') value = shared[Number(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1])] ?? '';
      else if (type === 'inlineStr') value = textRuns(body);
      else value = decodeXml(/<v>([\s\S]*?)<\/v>/.exec(body)?.[1] ?? '');
      while (row.length < idx) row.push('');
      row[idx] = value;
    }
    if (row.some((c) => String(c).trim() !== '')) {
      rows.push(row);
      if (rows.length > MAX_ROWS + 1) throw new SheetError(`The sheet has more than ${MAX_ROWS.toLocaleString('en-IN')} rows. Split it into smaller files.`);
    }
  }
  return rows;
}

/* ───────────────────────── entry point ───────────────────────── */

const isZip = (buf) => buf.length > 4 && buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04;
const isOle = (buf) => buf.length > 8 && buf.readUInt32LE(0) === 0xe011cfd0;

/**
 * Read an uploaded member sheet. Returns { headers, rows } where every row
 * is an array of trimmed strings aligned to headers. Throws SheetError with
 * a message written for the person at the desk.
 */
export function readSheet(buf, fileName = '') {
  if (!buf || !buf.length) throw new SheetError('The file is empty.');
  if (buf.length > MAX_FILE_BYTES) throw new SheetError('The file is larger than 5 MB. Split it into smaller files.');
  const lower = String(fileName).toLowerCase();
  if (isOle(buf) || lower.endsWith('.xls')) {
    throw new SheetError('This is an old Excel (.xls) file. In Excel choose File > Save As > Excel Workbook (.xlsx) or CSV, then upload that.');
  }
  let rows;
  if (isZip(buf) || lower.endsWith('.xlsx')) rows = parseXlsx(buf);
  else rows = parseCsv(decodeText(buf));
  if (!rows.length) throw new SheetError('No rows were found in the file.');

  const width = Math.min(MAX_COLUMNS, Math.max(...rows.map((r) => r.length)));
  const clean = (v) => String(v ?? '').replace(/\u0000/g, '').trim();
  let headers = rows[0].map(clean);
  while (headers.length < width) headers.push('');
  headers = headers.map((h, i) => h || `Column ${i + 1}`);
  // Duplicate header names get a suffix, so a mapping is never ambiguous.
  const seen = new Map();
  headers = headers.map((h) => {
    const n = (seen.get(h.toLowerCase()) || 0) + 1;
    seen.set(h.toLowerCase(), n);
    return n > 1 ? `${h} (${n})` : h;
  });
  const body = rows.slice(1).map((r) => headers.map((_, i) => clean(r[i]).slice(0, MAX_CELL_CHARS)));
  if (!body.length) throw new SheetError('The file has a header row but no members under it.');
  if (body.length > MAX_ROWS) throw new SheetError(`The file has more than ${MAX_ROWS.toLocaleString('en-IN')} members. Split it into smaller files.`);
  return { headers, rows: body };
}

/** One CSV cell for a file a person will open in Excel: quoted, and a
 *  leading = + - @ (or tab/CR) neutralised so it is shown, never run. */
export function csvCell(v) {
  let s = v == null ? '' : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) || s !== s.trim() ? `"${s.replace(/"/g, '""')}"` : s;
}
export const csvLine = (cells) => cells.map(csvCell).join(',');
