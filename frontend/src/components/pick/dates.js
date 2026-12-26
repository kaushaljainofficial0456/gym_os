/**
 * Calendar arithmetic for the pickers, on plain strings.
 *
 * A picked day is "YYYY-MM-DD" and a picked time is "HH:MM" (24-hour): the
 * same strings the browser's own date and time fields gave, so nothing that
 * stores or sends them had to change. Days are added and compared as
 * calendar days, never through toISOString(), which answers with the day in
 * London and is wrong in India until 5:30 in the morning.
 */
export const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const DAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const two = (n) => String(n).padStart(2, '0');
export const isDay = (s) => /^\d{4}-\d{2}-\d{2}/.test(String(s || ''));

export const daysIn = (year, month) => new Date(Date.UTC(year, month, 0)).getUTCDate();   // month 1-12
export const dayKey = (year, month, day) => `${String(year).padStart(4, '0')}-${two(month)}-${two(day)}`;
export function parts(key) {
  const [year, month, day] = String(key).slice(0, 10).split('-').map(Number);
  return { year, month, day };
}
export const todayKey = (now = new Date()) => dayKey(now.getFullYear(), now.getMonth() + 1, now.getDate());

const utc = (key) => { const p = parts(key); return Date.UTC(p.year, p.month - 1, p.day); };
export function addDays(key, n) {
  const d = new Date(utc(key) + n * 86400000);
  return dayKey(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
}
export const daysApart = (a, b) => Math.round((utc(b) - utc(a)) / 86400000);
/** 0 = Monday … 6 = Sunday. */
export const weekday = (key) => (new Date(utc(key)).getUTCDay() + 6) % 7;

/** Months are counted in one long line, so "next" is always +1. */
export const monthOf = (key) => { const p = parts(key); return p.year * 12 + p.month - 1; };
export const monthParts = (m) => ({ year: Math.floor(m / 12), month: (((m % 12) + 12) % 12) + 1 });
export const monthName = (m) => { const p = monthParts(m); return `${MONTHS[p.month - 1]} ${p.year}`; };

/** The same day of the month, n months on; the 31st becomes the last day. */
export function addMonths(key, n) {
  const { year, month } = monthParts(monthOf(key) + n);
  return dayKey(year, month, Math.min(parts(key).day, daysIn(year, month)));
}

/** Six weeks of a month, Monday first; null where the month has no day. */
export function monthGrid(m) {
  const { year, month } = monthParts(m);
  const lead = weekday(dayKey(year, month, 1));
  const n = daysIn(year, month);
  return Array.from({ length: 6 }, (_, r) => Array.from({ length: 7 }, (__, c) => {
    const day = r * 7 + c - lead + 1;
    return day >= 1 && day <= n ? dayKey(year, month, day) : null;
  }));
}

export const within = (key, min, max) => (!min || key >= min.slice(0, 10)) && (!max || key <= max.slice(0, 10));
export const clamp = (key, min, max) => (min && key < min.slice(0, 10) ? min.slice(0, 10) : max && key > max.slice(0, 10) ? max.slice(0, 10) : key);

/** "Today, 26 Dec" · "Sat, 2 Jan 2027" — the year only when it is another one. */
export function dayLabel(key, today = todayKey()) {
  if (!isDay(key)) return '';
  const p = parts(key);
  const away = daysApart(today, key);
  const lead = { 0: 'Today', 1: 'Tomorrow', '-1': 'Yesterday' }[away] || DAYS[weekday(key)].slice(0, 3);
  const year = p.year === parts(today).year ? '' : ` ${p.year}`;
  return `${lead}, ${p.day} ${MONTHS[p.month - 1].slice(0, 3)}${year}`;
}
/** Said in full, for a screen reader: "Saturday, 26 December 2026". */
export function dayName(key) {
  const p = parts(key);
  return `${DAYS[weekday(key)]}, ${p.day} ${MONTHS[p.month - 1]} ${p.year}`;
}

export function parseTime(s) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(s || ''));
  if (!m || m[1] > 23 || m[2] > 59) return null;
  return { hour: Number(m[1]), minute: Number(m[2]) };
}
export const timeKey = (hour, minute) => `${two(hour)}:${two(minute)}`;
export function timeLabel(s) {
  const t = parseTime(s);
  return t ? `${(t.hour + 11) % 12 + 1}:${two(t.minute)} ${t.hour < 12 ? 'AM' : 'PM'}` : '';
}
/** Minutes a wheel offers: every `step`, plus the one already saved. */
export function minuteChoices(step, current) {
  const all = Array.from({ length: Math.ceil(60 / step) }, (_, i) => i * step);
  if (current != null && !all.includes(current)) all.push(current);
  return all.sort((a, b) => a - b);
}
