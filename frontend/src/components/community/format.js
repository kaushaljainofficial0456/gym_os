/** Words and numbers the Community pages share. */
const nf = new Intl.NumberFormat('en-IN');
export const fmt = (n) => nf.format(Math.round(Number(n) || 0));
export const plural = (n, one, many = `${one}s`) => `${fmt(n)} ${Number(n) === 1 ? one : many}`;

/** Total weight lifted gets long: 18,420 kg reads better as 18.4k. */
export const fmtVolume = (kg, u) => {
  const n = (u ? u.weightNum(kg, { decimals: 0 }) : Number(kg)) || 0;
  if (n >= 1000000) return `${+(n / 1000000).toFixed(2)}M`;
  if (n >= 100000) return `${Math.round(n / 1000)}k`;
  if (n >= 10000) return `${(n / 1000).toFixed(1)}k`;
  return fmt(n);
};

/** The four things people here are measured on, in every place they are:
 *  ranks, duels and group challenges. */
export const METRICS = {
  workouts: { label: 'Workouts', most: 'Most workouts', color: 'var(--m-training)', icon: 'strength', unit: ['workout', 'workouts'] },
  active_days: { label: 'Days trained', most: 'Most days trained', color: 'var(--m-energy)', icon: 'calendar', unit: ['day', 'days'] },
  volume: { label: 'Weight lifted', most: 'Most weight lifted', color: 'var(--m-recovery)', icon: 'chart' },
  prs: { label: 'Records', most: 'Most records', color: 'var(--m-strength)', icon: 'medal', unit: ['record', 'records'] },
  streak: { label: 'Streak', most: 'Longest streak', color: 'var(--m-energy)', icon: 'flame', unit: ['day', 'days'] },
};
/** What the ranking boards call the same things. */
export const BOARD_METRIC = { completedWorkouts: 'workouts', activeDays: 'active_days', volume: 'volume', streak: 'streak', prs: 'prs' };

export const metricValue = (metric, v, u) => (metric === 'volume'
  ? `${fmtVolume(v, u)} ${u?.weightUnit || 'kg'}` : plural(v, ...(METRICS[metric]?.unit || ['', ''])));

export const ordinal = (n) => {
  const t = n % 100;
  return `${fmt(n)}${t > 10 && t < 14 ? 'th' : { 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'}`;
};

/** First names, with an initial only where two people share one. */
export function shortNames(people) {
  const parts = people.map((p) => String(p.name || 'Member').trim().split(/\s+/));
  const seen = {};
  for (const w of parts) seen[w[0]] = (seen[w[0]] || 0) + 1;
  return new Map(people.map((p, i) => [p.clientId, seen[parts[i][0]] > 1 && parts[i][1] ? `${parts[i][0]} ${parts[i][1][0]}` : parts[i][0]]));
}
export const firstName = (name) => String(name || 'Member').trim().split(/\s+/)[0];

/** "Priya", "Priya and Arjun", "Priya, Arjun and 3 others". */
export function people(names, total = names.length) {
  const rest = total - Math.min(2, names.length);
  if (rest <= 0) return names.slice(0, 2).join(' and ');
  return `${names.slice(0, 2).join(', ')} and ${rest} ${rest === 1 ? 'other' : 'others'}`;
}

const at = (key) => new Date(`${key}T12:00:00Z`);
export const shiftDay = (key, n) => new Date(at(key).getTime() + n * 86_400_000).toISOString().slice(0, 10);
export const daysBetween = (a, b) => Math.round((at(b) - at(a)) / 86_400_000);
export const weekday = (key, style = 'short') => at(key).toLocaleDateString('en-GB', { weekday: style, timeZone: 'UTC' });
export const dateShort = (key) => at(key).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** Today, Tomorrow, Yesterday, or "Thu 1 Jan". */
export function dayWord(key, today) {
  const d = daysBetween(today, key);
  if (d === 0) return 'Today';
  if (d === 1) return 'Tomorrow';
  if (d === -1) return 'Yesterday';
  return `${weekday(key)} ${dateShort(key)}`;
}

/** "19:00" -> "7:00 pm" */
export function clock(time) {
  const h = Number(String(time).slice(0, 2));
  return `${h % 12 || 12}:${String(time).slice(3, 5)} ${h < 12 ? 'am' : 'pm'}`;
}

/** The person's own calendar day for a stored instant. */
export function localDay(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function ago(iso) {
  const then = Date.parse(iso || '');
  if (!Number.isFinite(then)) return '';
  const mins = Math.max(0, Math.round((Date.now() - then) / 60000));
  if (mins < 1) return 'now';
  if (mins < 60) return `${mins} min`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} h`;
  const days = Math.round(hrs / 24);
  return days < 7 ? `${days} d` : new Date(then).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
}

export const lastTrained = (day, today) => {
  if (!day) return 'No workouts yet';
  const d = daysBetween(day, today);
  if (d <= 0) return 'Trained today';
  if (d === 1) return 'Trained yesterday';
  return d < 14 ? `Trained ${d} days ago` : `Last trained ${dateShort(day)}`;
};
