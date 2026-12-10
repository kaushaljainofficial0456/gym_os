// Formatting for Jarvis replies: rupees the Indian way, dates as the desk
// reads them, and short lists that read well aloud.
import { shiftDayKey } from '../../utils/time.js';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const MONTH_LONG = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

export const inr = (n) => {
  const v = Number(n || 0);
  const abs = Math.abs(v);
  const s = abs.toLocaleString('en-IN', { maximumFractionDigits: abs % 1 ? 2 : 0 });
  return `${v < 0 ? '−' : ''}₹${s}`;
};

/** Spoken form: "1 lakh 20 thousand rupees" reads badly; keep digits, drop the sign. */
export const inrSpoken = (n) => `${Math.round(Number(n || 0)).toLocaleString('en-IN')} rupees`;

export const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** '2026-12-12' -> '12 Dec' (adds the year when it is not this year). */
export function dayText(key, today) {
  const [y, m, d] = String(key || '').slice(0, 10).split('-');
  if (!y || !m || !d) return String(key || '');
  const base = `${Number(d)} ${MON[Number(m) - 1]}`;
  return today && today.slice(0, 4) === y ? base : `${base} ${y}`;
}

/** 'today', 'tomorrow', 'yesterday' when they apply, else the date. */
export function relDay(key, today) {
  if (!today) return dayText(key);
  if (key === today) return 'today';
  if (key === shiftDayKey(today, 1)) return 'tomorrow';
  if (key === shiftDayKey(today, -1)) return 'yesterday';
  return `on ${dayText(key, today)}`;
}

export const monthName = (key) => MONTH_LONG[Number(String(key).slice(5, 7)) - 1] || key;

/** "Asha, Ravi and 3 others" */
export function nameList(names, max = 3) {
  const list = names.filter(Boolean);
  if (!list.length) return '';
  if (list.length <= max) {
    return list.length === 1 ? list[0] : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`;
  }
  const rest = list.length - max;
  return `${list.slice(0, max).join(', ')} and ${plural(rest, 'other')}`;
}

export const firstName = (name) => String(name || '').trim().split(/\s+/)[0] || '';

export const pct = (a, b) => (b ? Math.round(((a - b) / Math.abs(b)) * 1000) / 10 : null);

export const lastDayOfMonth = (key) => {
  const [y, m] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
export const monthStart = (key) => `${key.slice(0, 7)}-01`;
export const prevMonthStart = (key) => {
  const [y, m] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 2, 1)).toISOString().slice(0, 10);
};
export const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** What the voice says: rupees in words, no symbols a synthesiser trips on. */
export const toSpeech = (s) => String(s || '')
  .replace(/−₹/g, 'minus ₹')
  .replace(/₹\s?([\d,]+(?:\.\d+)?)/g, (_, n) => `${n.replace(/,/g, '')} rupees`)
  .replace(/[·•]/g, ',')
  .replace(/\s–\s/g, ' to ')
  .replace(/--/g, ',')
  .replace(/\s+/g, ' ')
  .trim();
