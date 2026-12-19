// ============================================================
// MEMBER ROSTER IMPORT (CSV) — the documented way to bring membership
// dates in from an eSSL installation.
//
// Neither eBioServerNew's nor eTimeTrackLite's published API returns a
// member's validity dates (ESSL_API_CAPABILITIES.md). What every gym's
// software CAN do is export a member / employee list. So when the gym's
// eSSL software owns expiry dates (MODE A), this is how they arrive:
// employee code, name, phone and the start / expiry dates, one row each.
//
// Strict where it matters: the date format is named by the owner, a date
// that does not fit it rejects that ROW (with its line number) rather
// than being guessed, and a file without an employee-code column is
// refused outright.
// ============================================================
import { parseCsv } from '../jobs.js';
import { parseDateIn, DATE_FORMATS, EMPLOYEE_CODE } from './formats.js';

const norm = (h) => String(h || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '');

export const ROSTER_COLUMNS = Object.freeze({
  code: ['code', 'employee_code', 'employeecode', 'emp_code', 'empcode', 'user_id', 'userid', 'pin', 'member_code', 'membercode', 'enroll_no', 'enrollment_no'],
  name: ['name', 'employee_name', 'employeename', 'emp_name', 'member_name', 'full_name'],
  phone: ['phone', 'mobile', 'mobile_no', 'mobile_number', 'phone_no', 'phone_number', 'contact', 'contact_no'],
  validFrom: ['start', 'start_date', 'valid_from', 'from_date', 'membership_start', 'expiry_from', 'validity_from'],
  validTo: ['end', 'end_date', 'valid_to', 'to_date', 'expiry', 'expiry_date', 'expiry_to', 'valid_till', 'membership_end', 'validity_to'],
});

/** Which source column feeds which field: first alias present wins. */
export function resolveColumns(header) {
  const byNorm = new Map(header.map((h) => [norm(h), h]));
  const out = {};
  for (const [field, aliases] of Object.entries(ROSTER_COLUMNS)) {
    const hit = aliases.find((a) => byNorm.has(a));
    if (hit) out[field] = byNorm.get(hit);
  }
  return out;
}

/**
 * CSV text -> { rows, errors, columns, truncated }.
 * rows: [{ line, code, name, phone, validFrom, validTo }]
 */
export function parseRoster(text, { dateFormat = DATE_FORMATS[0], maxRows = 5000 } = {}) {
  if (!DATE_FORMATS.includes(dateFormat)) throw Object.assign(new Error('Unknown date format.'), { status: 400 });
  const { header, records, truncated } = parseCsv(text, { maxRows });
  const columns = resolveColumns(header);
  if (!columns.code) {
    throw Object.assign(new Error('The file needs an employee code column (for example "Employee Code" or "PIN").'), { status: 400 });
  }
  const rows = [];
  const errors = [];
  const seen = new Set();
  records.forEach((r, i) => {
    const line = i + 2;   // 1-based, after the header
    const code = String(r[columns.code] ?? '').trim();
    if (!EMPLOYEE_CODE.test(code)) { errors.push({ line, reason: 'missing or unreadable employee code' }); return; }
    if (seen.has(code)) { errors.push({ line, reason: `employee code ${code} appears more than once` }); return; }
    const rawFrom = columns.validFrom ? String(r[columns.validFrom] ?? '').trim() : '';
    const rawTo = columns.validTo ? String(r[columns.validTo] ?? '').trim() : '';
    const validFrom = rawFrom ? parseDateIn(rawFrom, dateFormat) : null;
    const validTo = rawTo ? parseDateIn(rawTo, dateFormat) : null;
    if (rawFrom && !validFrom) { errors.push({ line, reason: `start date "${rawFrom.slice(0, 20)}" is not ${dateFormat}` }); return; }
    if (rawTo && !validTo) { errors.push({ line, reason: `expiry date "${rawTo.slice(0, 20)}" is not ${dateFormat}` }); return; }
    if (validFrom && validTo && validFrom > validTo) { errors.push({ line, reason: 'start date is after the expiry date' }); return; }
    seen.add(code);
    rows.push({
      line,
      code,
      name: columns.name ? String(r[columns.name] ?? '').trim().slice(0, 120) || null : null,
      phone: columns.phone ? String(r[columns.phone] ?? '').trim() || null : null,
      validFrom,
      validTo,
    });
  });
  return { rows, errors, columns, truncated: !!truncated };
}

export default { parseRoster, resolveColumns, ROSTER_COLUMNS };
