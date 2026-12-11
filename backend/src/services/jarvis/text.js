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

/* ── What the voice says ──
   Written for the ear, the way a person would say it: rupees in words,
   "14 Dec" as "December 14th", no brackets or symbols a synthesiser reads
   out or stumbles on, phone numbers digit by digit, and a long answer cut
   to its first few sentences ("the rest is on your screen") -- nobody
   wants twenty names read aloud. */
const MONTHS = { jan: 'January', feb: 'February', mar: 'March', apr: 'April', may: 'May', jun: 'June', jul: 'July', aug: 'August', sep: 'September', sept: 'September', oct: 'October', nov: 'November', dec: 'December' };
// capitalised only: "I may 5 times" is not a date
const SPOKEN_MON = '(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)[a-z]*\\.?';
const nth = (n) => `${n}${[11, 12, 13].includes(n % 100) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th')}`;
const spokenMonth = (m) => MONTHS[m.toLowerCase().replace(/\.$/, '').slice(0, m.toLowerCase().startsWith('sept') ? 4 : 3)] || m;
const ISO_MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const SPOKEN_MAX = 330;

export function toSpeech(s, { max = 0 } = {}) {
  let t = String(s || '')
    .replace(/\n+/g, '. ')
    .replace(/−₹/g, 'minus ₹')
    .replace(/₹\s?([\d,]+(?:\.\d+)?)/g, (_, n) => `${n.replace(/,/g, '')} rupees`)
    // dates: 2026-12-14, 14 Dec, Dec 14 -> December 14th
    .replace(/\b(20\d\d)-(\d\d)-(\d\d)\b/g, (m, y, mo, d) => (ISO_MONTHS[Number(mo) - 1] ? `${ISO_MONTHS[Number(mo) - 1]} ${nth(Number(d))}` : m))
    .replace(new RegExp(`\\b(\\d{1,2})\\s+${SPOKEN_MON}(?:\\s+(20\\d\\d))?\\b`, 'g'), (m, d, mo, y) => `${spokenMonth(mo)} ${nth(Number(d))}${y ? `, ${y}` : ''}`)
    .replace(new RegExp(`\\b${SPOKEN_MON}\\s+(\\d{1,2})\\b(?!:)`, 'g'), (m, mo, d) => `${spokenMonth(mo)} ${nth(Number(d))}`)
    // phone numbers and long codes: digit by digit, in groups
    .replace(/(?:\+91[\s-]?)?\b\d{5}[\s-]?\d{5}\b/g, (m) => m.replace(/\D/g, '').slice(-10).replace(/(\d{5})(\d{5})/, '$1 $2').split('').join(' ').replace(/\s{3}/g, ', '))
    // brackets: an aside the eye can skip but the ear can't
    .replace(/\s*\([^)]{0,80}\)/g, '')
    .replace(/\s*\[[^\]]{0,80}\]/g, '')
    .replace(/[·•|]/g, ',')
    .replace(/\s[–—]\s/g, ', ')
    .replace(/(\d)\s?[–-]\s?(\d)/g, '$1 to $2')
    .replace(/--/g, ',')
    .replace(/&/g, ' and ')
    .replace(/\be\.g\.\s?/gi, 'for example ')
    .replace(/\bi\.e\.\s?/gi, 'that is ')
    .replace(/\betc\.?/gi, 'and so on')
    .replace(/\bvs\.?\s/gi, 'versus ')
    .replace(/\b(\d+)\s?%/g, '$1 percent')
    .replace(/\bapprox\.?\s/gi, 'about ')
    .replace(/[“”"*_#`>]/g, '')
    .replace(/\s+([,.!?;:])/g, '$1')
    .replace(/([,;:])(?:\s*[,;:])+/g, '$1')
    .replace(/\.(?:\s*\.)+/g, '.')
    .replace(/\s+/g, ' ')
    .trim();
  if (max && t.length > max) {
    const sentences = t.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [t];
    let out = '';
    for (const x of sentences) { if (out && (out + x).length > max) break; out += x; }
    if (out.length > max * 1.4) out = `${out.slice(0, max).replace(/[,;:]?\s+\S*$/, '')}.`;
    t = `${out.trim()} The rest is on your screen.`;
  }
  return t;
}
