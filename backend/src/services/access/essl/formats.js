// ============================================================
// eSSL DATA FORMATS — the small, exact parsers the integration rests on.
//
// What eSSL documents, and what it does not (ESSL_API_CAPABILITIES.md):
//
//   * Every eBioServerNew Web API method answers ONE string. The manual
//     says it is "error or success"; list results are records separated by
//     ';' with fields separated by ','.
//   * GetDeviceLogsByLogId's field ORDER is documented: log id, date-time,
//     employee code, device name, device location, direction.
//   * The DATE FORMAT of that date-time, of GetDeviceLogs' LogDate, and of
//     UpdateEmployeewithExpiryDates' EmployeeExpiryFrom / EmployeeExpiryTo
//     is NOT documented. The webhook sample uses "2025-01-18 16:27:09".
//
// So nothing here guesses a format. A connection names its formats
// explicitly (one of DATE_FORMATS), the default is the one eSSL's own
// webhook sample uses, and a value that does not fit the named format is
// REFUSED -- recorded and shown to the owner -- never coerced. Reading
// "03/04/2026" as March when the gym meant April would end a member's
// access a month early.
// ============================================================

/** The formats a connection may declare. The first is the default. */
export const DATE_FORMATS = Object.freeze(['yyyy-MM-dd', 'dd/MM/yyyy', 'MM/dd/yyyy', 'dd-MM-yyyy']);

const PATTERNS = {
  'yyyy-MM-dd': { re: /^(\d{4})-(\d{1,2})-(\d{1,2})$/, order: ['y', 'm', 'd'] },
  'dd/MM/yyyy': { re: /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/, order: ['d', 'm', 'y'] },
  'MM/dd/yyyy': { re: /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/, order: ['m', 'd', 'y'] },
  'dd-MM-yyyy': { re: /^(\d{1,2})-(\d{1,2})-(\d{4})$/, order: ['d', 'm', 'y'] },
};

const pad = (n) => String(n).padStart(2, '0');

/** A real calendar date in a sane range, as YYYY-MM-DD -- or null. */
export function isoDate(y, m, d) {
  const yy = Number(y); const mm = Number(m); const dd = Number(d);
  if (!Number.isInteger(yy) || !Number.isInteger(mm) || !Number.isInteger(dd)) return null;
  if (yy < 2000 || yy > 2100 || mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
  const t = new Date(Date.UTC(yy, mm - 1, dd));
  // Rejects 2026-02-30 rather than rolling it into March.
  if (t.getUTCFullYear() !== yy || t.getUTCMonth() !== mm - 1 || t.getUTCDate() !== dd) return null;
  return `${yy}-${pad(mm)}-${pad(dd)}`;
}

/** "31/12/2026" under 'dd/MM/yyyy' -> "2026-12-31". Null when it does not fit. */
export function parseDateIn(value, format = DATE_FORMATS[0]) {
  const p = PATTERNS[format];
  if (!p) return null;
  const m = p.re.exec(String(value ?? '').trim());
  if (!m) return null;
  const parts = {};
  p.order.forEach((k, i) => { parts[k] = m[i + 1]; });
  return isoDate(parts.y, parts.m, parts.d);
}

/** "2026-12-31" -> the same date written in `format`. */
export function formatDateAs(iso, format = DATE_FORMATS[0]) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
  if (!m || !PATTERNS[format]) return null;
  const [, y, mo, d] = m;
  if (format === 'yyyy-MM-dd') return `${y}-${mo}-${d}`;
  if (format === 'dd/MM/yyyy') return `${d}/${mo}/${y}`;
  if (format === 'MM/dd/yyyy') return `${mo}/${d}/${y}`;
  return `${d}-${mo}-${y}`;
}

/**
 * A wall-clock date-time in `format` -> "YYYY-MM-DD HH:MM:SS" (still
 * local, no zone). Accepts a 'T' separator and missing seconds. Null on
 * anything else.
 */
export function parseLocalDateTime(value, format = DATE_FORMATS[0]) {
  const s = String(value ?? '').trim();
  const m = /^(\S+)[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(s);
  if (!m) return null;
  const date = parseDateIn(m[1], format);
  const h = Number(m[2]); const mi = Number(m[3]); const se = Number(m[4] ?? 0);
  if (!date || h > 23 || mi > 59 || se > 59) return null;
  return `${date} ${pad(h)}:${pad(mi)}:${pad(se)}`;
}

/** A gym-local YYYY-MM-DD, strictly -- for values Barbell itself produced. */
export function isIsoDate(v) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(v || ''));
  return !!m && isoDate(m[1], m[2], m[3]) === String(v);
}

/**
 * Is an eSSL result string a refusal? The manual promises only that the
 * answer is "error or success", so this errs towards treating unclear
 * answers as errors: reporting success that did not happen is the one
 * outcome this integration must never produce.
 */
export function classifyResult(result) {
  const s = String(result ?? '').trim();
  if (!s) return { ok: false, empty: true, message: 'The eSSL server returned an empty answer.' };
  if (/\b(error|invalid|fail(ed|ure)?|exception|denied|unauthori[sz]ed|not\s+(found|exist|exists|valid|registered|authorized|authorised)|wrong|incorrect)\b/i.test(s)) {
    return { ok: false, message: s.slice(0, 300) };
  }
  return { ok: true, message: s.slice(0, 300) };
}

/** "a,b;c,d;" -> [['a','b'],['c','d']] -- eSSL's documented list shape. */
export function splitRecords(result) {
  return String(result ?? '')
    .split(';')
    .map((r) => r.trim())
    .filter(Boolean)
    .map((r) => r.split(',').map((f) => f.trim()));
}

/**
 * GetDeviceLogsByLogId -> punches, in the documented field order:
 *   log id, date-time, employee code, device name, location, direction.
 * Device and location names may themselves contain commas, so the fixed
 * ends (id, time, code at the front; direction at the back) are read
 * first and whatever is between is the device + location.
 */
export function parseDeviceLogs(result, { dateFormat = DATE_FORMATS[0] } = {}) {
  const punches = [];
  let bad = 0;
  for (const f of splitRecords(result)) {
    if (f.length < 4 || !/^\d+$/.test(f[0])) { bad += 1; continue; }
    const local = parseLocalDateTime(f[1], dateFormat);
    const code = f[2];
    if (!local || !code) { bad += 1; continue; }
    const tail = f.length >= 6 ? f[f.length - 1] : null;
    const middle = f.slice(3, f.length >= 6 ? -1 : undefined);
    punches.push({
      logId: f[0],
      local,
      code,
      deviceName: middle[0] || null,
      location: middle.length > 1 ? middle.slice(1).join(',') : null,
      direction: tail,
    });
  }
  return { punches, bad };
}

/** "IN" / "OUT" (and the obvious spellings) -> ENTRY / EXIT, else null. */
export function directionOf(raw) {
  const t = String(raw ?? '').trim().toUpperCase();
  if (['IN', 'ENTRY', 'CHECKIN', 'CHECK-IN', 'I'].includes(t)) return 'ENTRY';
  if (['OUT', 'EXIT', 'CHECKOUT', 'CHECK-OUT', 'O'].includes(t)) return 'EXIT';
  return null;
}

/**
 * The last ten digits of an Indian-style phone number, or null. Used ONLY
 * to compare two numbers inside one gym; never displayed, never sent on.
 */
export function phoneLast10(raw) {
  const digits = String(raw ?? '').replace(/\D/g, '');
  if (digits.length < 10) return null;
  return digits.slice(-10);
}

/** Employee codes: printable, bounded, no separators. */
export const EMPLOYEE_CODE = /^[A-Za-z0-9._\-/]{1,40}$/;

export default {
  DATE_FORMATS, parseDateIn, formatDateAs, parseLocalDateTime, isIsoDate, isoDate,
  classifyResult, splitRecords, parseDeviceLogs, directionOf, phoneLast10, EMPLOYEE_CODE,
};
