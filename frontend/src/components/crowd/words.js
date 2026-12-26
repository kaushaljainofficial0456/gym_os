/** The crowd figures' words and colours, shared by Home's card and the
 *  screen it opens. The SERVER decides how busy a number is (a gym sets its
 *  own levels); this only turns its severity into a colour. */
const TONE = {
  none: 'var(--faint)', info: 'var(--accent)', low: 'var(--good)',
  medium: 'var(--warn)', high: 'var(--gold)', critical: 'var(--bad)',
};
export const toneOf = (severity) => TONE[severity] || 'var(--accent)';

/** 18 → "6 PM". */
export const hourLabel = (h) => {
  const n = Number(h);
  if (h == null || !Number.isFinite(n)) return '';
  return `${n % 12 === 0 ? 12 : n % 12} ${n % 24 < 12 ? 'AM' : 'PM'}`;
};
/** "6 – 8 PM", "11 AM – 1 PM". */
export const windowLabel = (w) => {
  if (!w) return null;
  const a = hourLabel(w.startHour); const b = hourLabel(w.endHour);
  return a.slice(-2) === b.slice(-2) ? `${a.slice(0, -3)} – ${b}` : `${a} – ${b}`;
};
