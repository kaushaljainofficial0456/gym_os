/**
 * CLASS BOOKING -- pieces shared by the Manager Portal, the coach's and the
 * member's screens: labels, date helpers, status badges.
 *
 * Every rule (who may book, seats, the waitlist, cutoffs) is decided by the
 * server (routes/classes.js); these screens show what it says.
 */

export const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const SHORT_DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const parse = (k) => { const [y, m, d] = String(k).split('-').map(Number); return Date.UTC(y, m - 1, d); };
/** YYYY-MM-DD, `n` days after `k` (calendar arithmetic, no timezone). */
export const addDays = (k, n) => new Date(parse(k) + n * 86_400_000).toISOString().slice(0, 10);
export const weekdayOf = (k) => new Date(parse(k)).getUTCDay();
/** "Tue 15 Dec" */
export function dayLabel(k) {
  if (!k) return '';
  const d = new Date(parse(k));
  return `${SHORT_DAYS[d.getUTCDay()]} ${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
}
/** "Today", "Tomorrow" or "Tue 15 Dec", relative to the gym's today. */
export function relativeDay(k, today) {
  if (k === today) return 'Today';
  if (today && k === addDays(today, 1)) return 'Tomorrow';
  return dayLabel(k);
}
/** "07:00" → "7:00 am" */
export function timeLabel(hhmm) {
  if (!hhmm) return '';
  const [h, m] = hhmm.split(':').map(Number);
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}
/** 45 → "45 min", 90 → "1 h 30 min" */
export function durationLabel(min) {
  if (!min) return '';
  const h = Math.floor(min / 60);
  const m = min % 60;
  return h ? `${h} h${m ? ` ${m} min` : ''}` : `${m} min`;
}
/** 120 → "2 hours", 30 → "30 minutes", 0 → "any time before it starts" */
export function cutoffLabel(min) {
  if (!min) return 'any time before it starts';
  if (min % 1440 === 0) return `${min / 1440} day${min === 1440 ? '' : 's'}`;
  if (min % 60 === 0) return `${min / 60} hour${min === 60 ? '' : 's'}`;
  return `${min} minutes`;
}

/** Monday of the week containing `k`. */
export const weekStart = (k) => addDays(k, -((weekdayOf(k) + 6) % 7));

/** The seats line: "3 of 12 left", "Full · 2 waiting". */
export function seatsText(s) {
  if (s.status === 'CANCELLED') return 'Cancelled';
  const left = s.spotsLeft ?? Math.max(0, s.capacity - s.booked);
  const wait = s.waitlisted ? ` · ${s.waitlisted} waiting` : '';
  if (left > 0) return `${left} of ${s.capacity} left${wait}`;
  return `Full${wait}`;
}

export const BOOKING_STATUS = {
  BOOKED: ['Booked', 'badge-good'],
  WAITLISTED: ['Waitlist', 'badge-warn'],
  CANCELLED: ['Cancelled', ''],
  LATE_CANCELLED: ['Late cancel', 'badge-bad'],
  ATTENDED: ['Attended', 'badge-good'],
  NO_SHOW: ['No-show', 'badge-bad'],
};

/** Status carries a label, never colour alone. */
export function BookingBadge({ status, position }) {
  const [label, cls] = BOOKING_STATUS[status] || [status, ''];
  return <span className={`badge ${cls}`}>{status === 'WAITLISTED' && position ? `Waitlist #${position}` : label}</span>;
}

/** The class's colour as a small dot (decorative: the name is beside it). */
export function ClassDot({ color }) {
  return <span aria-hidden="true" style={{ width: 10, height: 10, borderRadius: 999, background: color || 'var(--accent)', flex: '0 0 auto', display: 'inline-block' }} />;
}

export const errText = (e) => e?.data?.error || e?.message || 'Something went wrong. Please try again.';
