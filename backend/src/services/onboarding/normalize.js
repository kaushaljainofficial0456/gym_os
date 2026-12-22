// ============================================================
// WHAT A MEMBER-SHEET CELL MEANS -- column mapping, phones, emails, dates,
// money. Pure functions: no database, so every rule is unit-tested.
//
// The rules that matter to a gym owner:
//   * existing start and expiry dates are kept exactly as the sheet says;
//   * a payment is imported only when the sheet has an "amount paid"
//     column -- nothing is assumed paid or owed when the sheet is silent;
//   * a membership is imported only when the sheet gives an expiry date and
//     a way to know its start (a start date, a joining date, or a plan whose
//     length is known -- the last is reported as a warning on the row);
//   * a problem that makes a row unsafe is an ERROR (row not imported);
//     anything the gym can fix later is a WARNING (row imported, noted).
// ============================================================

import { EMPLOYEE_NO } from '../access/identity.js';

/** Fields a column can be mapped to, with the header words that suggest them. */
export const FIELDS = [
  { key: 'name', label: 'Full name', synonyms: ['name', 'full name', 'member name', 'member', 'customer name', 'client name', 'naam'] },
  { key: 'firstName', label: 'First name', synonyms: ['first name', 'firstname', 'given name', 'fname'] },
  { key: 'lastName', label: 'Last name', synonyms: ['last name', 'lastname', 'surname', 'family name', 'lname'] },
  { key: 'phone', label: 'Phone', synonyms: ['phone', 'mobile', 'mobile no', 'mobile number', 'phone number', 'contact', 'contact no', 'contact number', 'whatsapp', 'cell'] },
  { key: 'email', label: 'Email', synonyms: ['email', 'e-mail', 'email id', 'email address', 'mail'] },
  { key: 'gender', label: 'Gender', synonyms: ['gender', 'sex'] },
  { key: 'dateOfBirth', label: 'Date of birth', synonyms: ['dob', 'date of birth', 'birthday', 'birth date'] },
  { key: 'plan', label: 'Plan', synonyms: ['plan', 'package', 'membership', 'membership plan', 'membership type', 'plan name', 'scheme'] },
  { key: 'startDate', label: 'Membership start', synonyms: ['start', 'start date', 'membership start', 'from', 'from date', 'valid from', 'renewal date'] },
  { key: 'endDate', label: 'Membership expiry', synonyms: ['end', 'end date', 'expiry', 'expiry date', 'expires', 'expire date', 'valid till', 'valid until', 'to date', 'due date', 'membership end'] },
  { key: 'joinedDate', label: 'Joined the gym on', synonyms: ['joined', 'joining date', 'date of joining', 'doj', 'join date', 'member since', 'admission date'] },
  { key: 'totalFee', label: 'Membership fee', synonyms: ['fee', 'fees', 'total fee', 'amount', 'price', 'plan amount', 'total amount', 'membership fee'] },
  { key: 'amountPaid', label: 'Amount paid', synonyms: ['paid', 'amount paid', 'paid amount', 'received', 'amount received', 'payment'] },
  { key: 'paymentDate', label: 'Payment date', synonyms: ['payment date', 'paid on', 'date of payment', 'paid date'] },
  { key: 'paymentMethod', label: 'Payment method', synonyms: ['payment method', 'mode', 'payment mode', 'paid by', 'method'] },
  { key: 'trainer', label: 'Trainer', synonyms: ['trainer', 'coach', 'personal trainer', 'pt', 'assigned trainer'] },
  { key: 'emergencyContactName', label: 'Emergency contact name', synonyms: ['emergency contact', 'emergency contact name', 'emergency name', 'guardian'] },
  { key: 'emergencyContactPhone', label: 'Emergency contact phone', synonyms: ['emergency phone', 'emergency contact phone', 'emergency number', 'emergency mobile', 'guardian phone'] },
  { key: 'address', label: 'Address', synonyms: ['address', 'residential address', 'location', 'area'] },
  { key: 'notes', label: 'Notes', synonyms: ['notes', 'note', 'remarks', 'comments', 'comment'] },
  { key: 'memberCode', label: "Gym's member ID", synonyms: ['member id', 'membership id', 'id', 'member no', 'membership no', 'reg no', 'registration no', 'card no', 'roll no'] },
  // The number this person already has on the gym's Hikvision terminal, so
  // their door scans are recognised from day one.
  { key: 'employeeNo', label: 'Employee No. on the fingerprint or face machine', synonyms: ['employee no', 'employee number', 'employee id', 'employeeno', 'emp no', 'emp id', 'hikvision employee no', 'hikvision id', 'hikvision no'] },
];
export const FIELD_KEYS = new Set(FIELDS.map((f) => f.key));

const squash = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/** Best guess at which column holds which field. { field: header }. */
export function suggestMapping(headers) {
  const out = {};
  const used = new Set();
  // Exact synonym matches first, then "header contains synonym".
  for (const pass of ['exact', 'contains']) {
    for (const f of FIELDS) {
      if (out[f.key]) continue;
      const hit = headers.find((h) => {
        if (used.has(h)) return false;
        const s = squash(h);
        return f.synonyms.some((syn) => (pass === 'exact' ? s === syn : syn.length > 3 && s.includes(syn)));
      });
      if (hit) { out[f.key] = hit; used.add(hit); }
    }
  }
  if (out.name) { delete out.firstName; delete out.lastName; }
  return out;
}

/* ───────────────────────── phones & emails ───────────────────────── */

/**
 * A phone number as the gym will dial it, or an error.
 *   "98765 43210", "+91-98765-43210", "09876543210" -> "+919876543210"
 *   "+44 7700 900123" -> "+447700900123"
 * key: the last 10 digits, the same rule the desk's duplicate check uses.
 */
export function normalizePhone(input) {
  const raw = String(input || '').trim();
  if (!raw) return { value: null };
  if (/e\+?\d+$/i.test(raw)) return { error: 'Excel turned this phone number into a number like 9.87E+09. Format the phone column as Text and export again.' };
  const plus = raw.startsWith('+') || raw.startsWith('00');
  let d = raw.replace(/\D/g, '');
  if (raw.startsWith('00')) d = d.slice(2);
  if (!plus) {
    if (d.length === 11 && d.startsWith('0')) d = d.slice(1);
    if (d.length === 12 && d.startsWith('91')) d = d.slice(2);
    if (d.length === 10 && /^[6-9]/.test(d)) return { value: `+91${d}`, key: d };
    return { error: `"${raw}" is not a valid mobile number.` };
  }
  if (d.startsWith('91')) {
    const local = d.slice(2);
    if (local.length === 10 && /^[6-9]/.test(local)) return { value: `+91${local}`, key: local };
    return { error: `"${raw}" is not a valid Indian mobile number.` };
  }
  if (d.length < 8 || d.length > 15) return { error: `"${raw}" is not a valid phone number.` };
  return { value: `+${d}`, key: d.slice(-10) };
}

const EMAIL_RE = /^[^\s@<>()[\]\\,;:"]+@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/i;
export function normalizeEmail(input) {
  const s = String(input || '').trim().toLowerCase().replace(/^mailto:/, '');
  if (!s) return { value: null };
  if (s.length > 160 || !EMAIL_RE.test(s)) return { error: `"${String(input).trim()}" is not a valid email address.` };
  return { value: s };
}

/* ───────────────────────── dates ───────────────────────── */

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };
const pad = (n) => String(n).padStart(2, '0');
function validYmd(y, m, d) {
  if (!(y >= 1900 && y <= 2100 && m >= 1 && m <= 12 && d >= 1)) return null;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return d <= last ? `${y}-${pad(m)}-${pad(d)}` : null;
}

/**
 * Which way round a sheet writes its dates, decided from the whole column:
 * a first number above 12 means day-first, a second above 12 month-first.
 * Indian gyms write day-first, so that is the answer when nothing decides.
 */
export function detectDateOrder(values) {
  let dmy = 0; let mdy = 0;
  for (const v of values) {
    const m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})$/.exec(String(v || '').trim());
    if (!m) continue;
    if (Number(m[1]) > 12) dmy += 1;
    if (Number(m[2]) > 12) mdy += 1;
  }
  return mdy > dmy ? 'MDY' : 'DMY';
}

/** A date cell -> "YYYY-MM-DD", or { error }. Accepts ISO, 05/12/2026,
 *  5-12-26, 5 Dec 2026, Dec 5 2026, and Excel's day numbers (46000). */
export function parseDate(input, order = 'DMY') {
  const s = String(input || '').trim();
  if (!s) return { value: null };
  let m;
  if ((m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/.exec(s))) {
    const v = validYmd(+m[1], +m[2], +m[3]);
    return v ? { value: v } : { error: `"${s}" is not a real date.` };
  }
  if ((m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{2}|\d{4})$/.exec(s))) {
    let y = +m[3];
    if (m[3].length === 2) y += y > 50 ? 1900 : 2000;
    const [d, mo] = order === 'MDY' ? [+m[2], +m[1]] : [+m[1], +m[2]];
    const v = validYmd(y, mo, d);
    return v ? { value: v } : { error: `"${s}" is not a real date.` };
  }
  if ((m = /^(\d{1,2})(?:st|nd|rd|th)?[\s-]+([a-z]{3,9})[,\s-]+(\d{2}|\d{4})$/i.exec(s))) {
    const mo = MONTHS[m[2].toLowerCase().slice(0, 4)] || MONTHS[m[2].toLowerCase().slice(0, 3)];
    let y = +m[3]; if (m[3].length === 2) y += 2000;
    const v = mo && validYmd(y, mo, +m[1]);
    return v ? { value: v } : { error: `"${s}" is not a date we can read.` };
  }
  if ((m = /^([a-z]{3,9})[\s-]+(\d{1,2})(?:st|nd|rd|th)?,?[\s-]+(\d{4})$/i.exec(s))) {
    const mo = MONTHS[m[1].toLowerCase().slice(0, 4)] || MONTHS[m[1].toLowerCase().slice(0, 3)];
    const v = mo && validYmd(+m[3], mo, +m[2]);
    return v ? { value: v } : { error: `"${s}" is not a date we can read.` };
  }
  if (/^\d{5}(\.\d+)?$/.test(s)) {
    // Excel's day number (1900 date system; 25569 = 1970-01-01).
    const serial = Math.floor(Number(s));
    if (serial > 1 && serial < 80000) return { value: new Date((serial - 25569) * 86_400_000).toISOString().slice(0, 10) };
  }
  return { error: `"${s}" is not a date we can read. Use a format like 05/12/2026 or 2026-12-05.` };
}

/** Rupees from "₹1,500", "Rs. 1500/-", "1500.00". */
export function parseMoney(input) {
  const s = String(input || '').trim();
  if (!s) return { value: null };
  const cleaned = s.replace(/₹|rs\.?|inr|\/-|,|\s/gi, '');
  if (!/^\d+(\.\d{1,2})?$/.test(cleaned)) return { error: `"${s}" is not an amount of money.` };
  const v = Number(cleaned);
  if (v > 10_000_000) return { error: `"${s}" is too large for a membership fee.` };
  return { value: v };
}

const GENDERS = { m: 'male', male: 'male', man: 'male', boy: 'male', f: 'female', female: 'female', woman: 'female', girl: 'female', other: 'other', o: 'other' };
export const normalizeGender = (v) => GENDERS[String(v || '').trim().toLowerCase()] || null;

const METHODS = { cash: 'cash', upi: 'upi', gpay: 'upi', phonepe: 'upi', paytm: 'upi', 'google pay': 'upi', card: 'card', 'credit card': 'card', 'debit card': 'card', bank: 'bank_transfer', 'bank transfer': 'bank_transfer', neft: 'bank_transfer', imps: 'bank_transfer', cheque: 'other', online: 'other' };
export const normalizeMethod = (v) => METHODS[String(v || '').trim().toLowerCase()] || (String(v || '').trim() ? 'other' : null);

/** A cell that a spreadsheet would run as a formula if exported again. */
export const looksLikeFormula = (v) => /^[=@]/.test(String(v || '').trim()) || /^[+-][^\d\s]/.test(String(v || '').trim());

/* ───────────────────────── one row ───────────────────────── */

const addMonths = (key, n) => {
  const [y, m, d] = key.split('-').map(Number);
  const idx = (m - 1) + n;
  const ny = y + Math.floor(idx / 12);
  const nm = ((idx % 12) + 12) % 12;
  const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
  return new Date(Date.UTC(ny, nm, Math.min(d, last))).toISOString().slice(0, 10);
};
const addDays = (key, n) => new Date(Date.parse(`${key}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
/** Start of a membership that ends on `end` and lasts count x unit (inclusive last day). */
export function startFromEnd(end, count, unit) {
  const after = addDays(end, 1);
  if (unit === 'day') return addDays(after, -count);
  if (unit === 'week') return addDays(after, -7 * count);
  if (unit === 'month') return addMonths(after, -count);
  if (unit === 'year') return addMonths(after, -12 * count);
  return null;
}

/**
 * Turn one mapped sheet row into what will be imported, plus its issues.
 *   ctx.plans     [{ id, name, durationCount, durationUnit, price }]
 *   ctx.trainers  [{ id, name, email }]
 *   ctx.today     "YYYY-MM-DD" (gym time zone)
 *   ctx.dateOrder 'DMY' | 'MDY'
 *   ctx.defaultPlanId  plan for rows whose plan cell is blank/unknown
 *   ctx.hasPaidColumn  whether "amount paid" is mapped at all
 * Returns { data, issues: [{ level: 'error'|'warning', field, message }] }.
 */
export function normalizeRow(cells, ctx) {
  const issues = [];
  const err = (field, message) => issues.push({ level: 'error', field, message });
  const warn = (field, message) => issues.push({ level: 'warning', field, message });
  const get = (k) => String(cells[k] ?? '').trim();
  const data = {};

  for (const [k, v] of Object.entries(cells)) {
    if (['name', 'firstName', 'lastName', 'notes', 'address', 'emergencyContactName', 'plan', 'trainer', 'memberCode'].includes(k) && looksLikeFormula(v)) {
      err(k, `This cell starts like a spreadsheet formula ("${String(v).slice(0, 20)}"). Remove the leading = + - or @.`);
    }
  }

  const name = (get('name') || [get('firstName'), get('lastName')].filter(Boolean).join(' ')).replace(/\s+/g, ' ').trim();
  if (!name) err('name', 'Name is missing.');
  else if (name.length < 2) err('name', 'Name is too short.');
  else if (name.length > 80) err('name', 'Name is longer than 80 characters.');
  data.name = name;

  const phone = normalizePhone(get('phone'));
  if (phone.error) err('phone', phone.error);
  data.phone = phone.value || null;
  data.phoneKey = phone.key || null;

  const email = normalizeEmail(get('email'));
  if (email.error) { warn('email', `${email.error} The member is imported without an email.`); data.email = null; } else data.email = email.value;

  if (!data.phone && !data.email && !phone.error) err('phone', 'Add a phone number or an email, so the gym can reach this member and invite them.');
  else if (!data.phone && !phone.error) warn('phone', 'No phone number.');

  if (get('gender')) {
    data.gender = normalizeGender(get('gender'));
    if (!data.gender) warn('gender', `Gender "${get('gender')}" was not understood and was left blank.`);
  } else data.gender = null;

  const date = (k, label) => {
    const out = parseDate(get(k), ctx.dateOrder);
    if (out.error) { err(k, `${label}: ${out.error}`); return null; }
    return out.value;
  };
  data.dateOfBirth = date('dateOfBirth', 'Date of birth');
  if (data.dateOfBirth && data.dateOfBirth >= ctx.today) { err('dateOfBirth', 'Date of birth must be in the past.'); data.dateOfBirth = null; }
  const start = date('startDate', 'Start date');
  const end = date('endDate', 'Expiry date');
  const joined = date('joinedDate', 'Joining date');
  data.joinedDate = joined;

  // Plan: the sheet's own plan name, matched to this gym's plans.
  const planText = get('plan');
  let plan = null;
  if (planText) {
    plan = ctx.plans.find((p) => squash(p.name) === squash(planText)) || null;
    if (!plan && ctx.defaultPlanId) {
      plan = ctx.plans.find((p) => p.id === ctx.defaultPlanId) || null;
      if (plan) warn('plan', `Plan "${planText}" is not one of your plans; recorded as "${plan.name}".`);
    } else if (!plan) warn('plan', `Plan "${planText}" is not one of your plans in Barbell. The membership keeps the name "${planText}".`);
  } else if (ctx.defaultPlanId) plan = ctx.plans.find((p) => p.id === ctx.defaultPlanId) || null;
  data.planId = plan?.id || null;
  data.planName = plan?.name || planText || null;

  // Membership: only with an expiry date, and a start we can stand behind.
  data.membership = null;
  if (end) {
    let mStart = start || null;
    let derived = false;
    if (!mStart && plan?.durationCount && plan?.durationUnit) { mStart = startFromEnd(end, plan.durationCount, plan.durationUnit); derived = true; }
    if (!mStart && joined && joined <= end) mStart = joined;
    if (!mStart) warn('startDate', 'No start date, and no plan length to work it out: the member is imported without a membership. Add it from their profile.');
    else if (mStart > end) err('endDate', 'The expiry date is before the start date.');
    else if (end > addMonths(ctx.today, 120)) err('endDate', 'The expiry date is more than 10 years away.');
    else if (end < '2000-01-01') err('endDate', 'The expiry date is before the year 2000.');
    else {
      if (derived) warn('startDate', `No start date: worked out as ${mStart} from the ${plan.name} plan's length.`);
      data.membership = { start: mStart, end, expired: end < ctx.today, startDerived: derived };
    }
  } else if (start) {
    warn('endDate', 'No expiry date: the member is imported without a membership. Add it from their profile.');
  }

  // Money: only what the sheet actually says.
  const fee = parseMoney(get('totalFee'));
  const paid = parseMoney(get('amountPaid'));
  if (fee.error) err('totalFee', fee.error);
  if (paid.error) err('amountPaid', paid.error);
  data.payment = null;
  data.fee = null;
  if (data.membership && !fee.error && !paid.error) {
    if (ctx.hasPaidColumn) {
      const paidAmt = paid.value ?? 0;
      const feeAmt = fee.value ?? (paid.value ?? null);
      if (feeAmt != null && paidAmt > feeAmt) err('amountPaid', 'Amount paid is more than the membership fee.');
      else {
        data.fee = feeAmt ?? 0;
        if (paidAmt > 0) {
          const pd = date('paymentDate', 'Payment date');
          if (pd && pd > ctx.today) err('paymentDate', 'The payment date is in the future.');
          data.payment = { amount: paidAmt, paidOn: pd || data.membership.start, method: normalizeMethod(get('paymentMethod')) || 'other' };
          if (data.payment.paidOn > ctx.today) data.payment.paidOn = ctx.today;
          if (!pd) warn('paymentDate', `No payment date: the payment is dated ${data.payment.paidOn}, the membership start.`);
        }
      }
    } else {
      data.fee = fee.value ?? null; // shown on the membership as its price; no dues assumed
    }
  }

  const trainerText = get('trainer');
  data.trainerId = null;
  if (trainerText) {
    const t = squash(trainerText);
    const hit = ctx.trainers.filter((x) => squash(x.name) === t || (x.email && x.email.toLowerCase() === trainerText.toLowerCase()));
    if (hit.length === 1) data.trainerId = hit[0].id;
    else warn('trainer', `Trainer "${trainerText}" was not found${hit.length > 1 ? ' (more than one trainer has that name)' : ''}; no trainer assigned.`);
  }

  const ecPhone = get('emergencyContactPhone');
  data.emergencyContactName = get('emergencyContactName') || null;
  data.emergencyContactPhone = null;
  if (ecPhone) {
    const p = normalizePhone(ecPhone);
    if (p.error) warn('emergencyContactPhone', `Emergency contact: ${p.error} Left blank.`);
    else data.emergencyContactPhone = p.value;
  }
  data.address = get('address').slice(0, 300) || null;
  const code = get('memberCode');
  data.notes = [code ? `Gym member ID: ${code}` : '', get('notes')].filter(Boolean).join('\n').slice(0, 1000) || null;
  data.memberCode = code || null;
  // "1001.0" is how some spreadsheets write the number 1001.
  const employeeNo = get('employeeNo').replace(/^(\d+)\.0+$/, '$1');
  data.employeeNo = employeeNo || null;
  if (employeeNo && !EMPLOYEE_NO.test(employeeNo)) {
    err('employeeNo', `Employee No. "${employeeNo.slice(0, 40)}" is not one a machine uses. Letters, digits, dots, dashes and underscores only, up to 64 characters; if the file shows something like 1.0E+10, format that column as Text.`);
    data.employeeNo = null;
  }
  return { data, issues };
}
