/**
 * The Progress page's dates and columns. Pure, so the arithmetic is tested
 * (test/progressModel.test.js) and no section does its own.
 *
 * EVERY COLUMN COVERS THE SAME NUMBER OF DAYS. Calendar weeks and months
 * start and end mid-week, so the first and last column of a chart were
 * always short and read as a bad week. The longer periods are whole weeks
 * instead (13, 26, 52), cut into equal blocks counted back from today.
 */
export const PERIODS = [
  { value: 7, label: '1W', name: 'week' },
  { value: 30, label: '1M', name: 'month' },
  { value: 91, label: '3M', name: '3 months' },
  { value: 182, label: '6M', name: '6 months' },
  { value: 364, label: '1Y', name: 'year' },
];
export const periodName = (days) => PERIODS.find((p) => p.value === days)?.name || `${days} days`;

const DAY = 86400000;
const at = (key) => Date.parse(`${key}T00:00:00Z`);
export const shiftDay = (key, n) => new Date(at(key) + n * DAY).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((at(b) - at(a)) / DAY);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const month = (key) => MONTHS[Number(key.slice(5, 7)) - 1];
/** "25 Dec", and "25 Dec 2025" once it is not this year's. */
export const fmtDay = (key, today = null) => `${Number(key.slice(8, 10))} ${month(key)}${today && key.slice(0, 4) !== today.slice(0, 4) ? ` ${key.slice(0, 4)}` : ''}`;
export const fmtWeekday = (key) => WEEKDAYS[new Date(at(key)).getUTCDay()];
/** "8–14 Dec", "28 Nov – 4 Dec". */
export function fmtRange(from, to) {
  if (from === to) return fmtDay(from);
  return from.slice(0, 7) === to.slice(0, 7)
    ? `${Number(from.slice(8))}–${fmtDay(to)}`
    : `${fmtDay(from)} – ${fmtDay(to)}`;
}

/** Calendar days, not hours: at 6 pm today is still "Today". */
export function relDay(key, today) {
  if (!key) return '';
  const n = daysBetween(key, today);
  if (n <= 0) return 'Today';
  if (n === 1) return 'Yesterday';
  if (n < 7) return `${n} days ago`;
  return fmtDay(key, today);
}

/** "Yesterday" after other words is "yesterday"; "3 Dec" stays as it is. */
export const midSentence = (s) => (/^(Today|Yesterday)$/.test(s) ? s.toLowerCase() : s);

/** The columns a period is drawn in: days up to a month, then weeks, then
 *  blocks of four weeks. */
export function blocks(since, today) {
  const total = daysBetween(since, today) + 1;
  const size = total <= 31 ? 1 : total <= 182 ? 7 : 28;
  const out = [];
  for (let end = total - 1; end >= 0; end -= size) {
    const from = shiftDay(since, Math.max(0, end - size + 1));
    const to = shiftDay(since, end);
    out.unshift({
      from, to, size,
      label: total <= 7 ? fmtWeekday(from) : size === 28 ? month(from) : fmtDay(from),
      tip: size > 1 ? fmtRange(from, to) : from === today ? 'Today, so far' : `${fmtWeekday(from)} ${fmtDay(from)}`,
    });
  }
  return out;
}

/** Puts dated rows into those columns; `read(rows)` makes the number, and
 *  null means there is nothing to say about that column. */
export function fill(cols, rows, read) {
  if (!cols.length) return [];
  const { from, size } = cols[cols.length - 1];
  const groups = cols.map(() => []);
  for (const r of rows) {
    const i = cols.length - 1 + Math.floor(daysBetween(from, r.date) / size);
    groups[Math.max(0, Math.min(cols.length - 1, i))].push(r);
  }
  return cols.map((c, i) => ({ label: c.label, tip: c.tip, value: groups[i].length ? read(groups[i]) : null }));
}

export const sum = (rows, key) => rows.reduce((t, r) => t + (Number(r[key]) || 0), 0);
export const average = (rows, key) => (rows.length ? sum(rows, key) / rows.length : null);

/** One value per calendar day between the first and last reading, null where
 *  there was none, so the distance along a line is real time. */
export function daily(points) {
  if (!points.length) return [];
  const by = new Map(points.map((p) => [p.date, p]));
  const n = daysBetween(points[0].date, points[points.length - 1].date);
  return Array.from({ length: n + 1 }, (_, i) => {
    const date = shiftDay(points[0].date, i);
    return by.get(date) || { date, value: null };
  });
}

/** "about 9 weeks", "about 7 months"; nothing for a guess past two years. */
export function fmtWeeks(weeks) {
  if (!weeks || weeks > 104) return null;
  const w = Math.max(1, Math.round(weeks));
  return w > 16 ? `about ${Math.round(w / 4.345)} months` : `about ${w} week${w === 1 ? '' : 's'}`;
}

/** 135 -> "2 h 15 min". */
export function fmtMinutes(min) {
  const m = Math.round(min || 0);
  if (m < 60) return `${m} min`;
  return m % 60 && m < 600 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${Math.round(m / 60)} h`;
}

const NAMES = { ABS: 'Abs', POSTERIOR_CHAIN: 'Posterior chain', FULL_BODY: 'Full body' };
/** "UPPER_BACK" -> "Upper back". */
export function muscleName(m) {
  const key = String(m || '').trim().toUpperCase().replace(/[\s-]+/g, '_');
  return NAMES[key] || (key.charAt(0) + key.slice(1).toLowerCase()).replace(/_/g, ' ');
}

/** Twelve weeks, Monday first, ending with this one. */
export function calendar(today, { trained = [], food = [] }, weeks = 12) {
  const t = new Set(trained); const f = new Set(food);
  const monday = shiftDay(today, -((new Date(at(today)).getUTCDay() + 6) % 7));
  return Array.from({ length: weeks }, (_, w) => {
    const start = shiftDay(monday, (w - weeks + 1) * 7);
    return {
      start,
      days: Array.from({ length: 7 }, (_, d) => {
        const date = shiftDay(start, d);
        return { date, future: date > today, trained: t.has(date), food: f.has(date) };
      }),
    };
  });
}
