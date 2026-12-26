/**
 * WHAT HOME SAYS, worked out away from how it looks: the day on the stage,
 * the way to the goal, and how the cards share a row.
 */
import { localDateKey } from '../../../utils.js';
import { shiftDay } from '../progress/model.js';

/** "UPPER CHEST" -> "Upper chest": the API sends muscle names in capitals. */
export const sentence = (s) => { const t = String(s || '').toLowerCase(); return t.charAt(0).toUpperCase() + t.slice(1); };

const asDate = (key) => new Date(`${key}T00:00:00Z`);
// The weekday is read from the calendar date itself, so the phone's own
// timezone cannot shift it.
export const weekday = (key) => asDate(key).toLocaleDateString(undefined, { weekday: 'long', timeZone: 'UTC' });
export const LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];

/** The seven days, Monday first. They are known before the server answers,
 *  so the row is drawn in its final shape from the first frame. */
export function weekOf(today = localDateKey()) {
  const monday = shiftDay(today, -((asDate(today).getUTCDay() + 6) % 7));
  return Array.from({ length: 7 }, (_, i) => shiftDay(monday, i));
}

/** "Tomorrow", "Yesterday", or the day's name. */
export function dayName(key, today) {
  if (key === today) return 'Today';
  if (key === shiftDay(today, 1)) return 'Tomorrow';
  if (key === shiftDay(today, -1)) return 'Yesterday';
  return weekday(key);
}

/** A rest day's next session: "Tomorrow", "Friday", "Next Saturday". */
export const nextWord = ({ date, inDays }) => (inDays === 1 ? 'Tomorrow' : inDays === 7 ? `Next ${weekday(date)}` : weekday(date));

/** Today, from Home's own answer: it is the one the Workout page agrees with. */
export function todayView({ todayWorkout: w, nextWorkout: next }) {
  if (!w) {
    return next
      ? { kind: 'rest', title: 'Rest day', next, focus: next.focus, count: next.meta.exerciseCount, minutes: next.meta.estMinutes }
      : { kind: 'none', title: 'No workout today' };
  }
  const list = w.exercises || [];
  const done = list.filter((e) => e.done).length;
  // A finished session is finished even if an exercise was skipped or
  // taken out of it.
  const complete = w.status === 'completed' || (list.length > 0 && done === list.length);
  return {
    kind: complete ? 'done' : done ? 'going' : 'today',
    title: w.name, focus: w.focus, count: list.length, minutes: complete ? w.duration_min && Math.round(w.duration_min) : w.meta?.estMinutes, done, list,
  };
}

/** Any other day of the week, from the week's own answer. */
export function dayView(day, today) {
  const past = day.date < today;
  if (day.status === 'rest') return { kind: past ? 'blank' : 'rest', title: past ? 'Nothing logged' : 'Rest day' };
  return { kind: day.status, title: day.name, focus: day.focus, count: day.exerciseCount, minutes: day.minutes };
}

/** The object beside the headline says what kind of day it is before a word
 *  is read: iron on a training day (the kettlebell for legs and core), the
 *  cup once it is done, the moon when it is a rest day, a calendar when
 *  nothing is planned at all. */
export function artFor({ kind, title }) {
  if (kind === 'done') return 'trophy';
  if (kind === 'rest') return 'moon';
  if (kind === 'none' || kind === 'blank') return 'calendar';
  return /leg|lower|core|abs|glute|full/i.test(title) ? 'kettlebell' : 'dumbbell';
}

/**
 * The way to the goal. Distance to the target works in both directions:
 * gaining from 68 towards 76 is as much progress as losing.
 * `share` is how far along the way they are; the wrong way is 0, not less.
 */
export function goalView({ startWeight, currentWeight, targetWeight }) {
  const now = Number(currentWeight); const to = Number(targetWeight); const from = Number(startWeight) || now;
  if (!(now > 0) || !(to > 0)) return null;
  const span = to - from;
  const moved = now - from;
  const reached = span === 0 ? now === to : Math.sign(span) * (now - to) >= 0;
  const share = reached ? 1 : span === 0 || Math.sign(moved) !== Math.sign(span) ? 0 : Math.min(1, moved / span);
  return { now, to, from, share, reached, togo: Math.round(Math.abs(to - now) * 10) / 10 };
}

/**
 * How wide each card is. On a phone two small cards share a row and one left
 * over takes all of it, so there is never a hole, whatever a member hides or
 * moves. On a wide screen the same order fills rows of twelve.
 *
 * @param cards [{ key, phone: 1|2, wide: 1..12 }]
 */
export function spans(cards) {
  const fill = (size, columns) => {
    const out = [];
    for (let i = 0; i < cards.length;) {
      const row = [];
      let used = 0;
      while (i < cards.length && used + cards[i][size] <= columns) { row.push(cards[i][size]); used += cards[i][size]; i += 1; }
      for (let k = 0; used < columns; k = (k + 1) % row.length) { row[k] += 1; used += 1; }
      out.push(...row);
    }
    return out;
  };
  const phone = fill('phone', 2);
  const wide = fill('wide', 12);
  return cards.map((c, i) => ({ key: c.key, phone: phone[i], wide: wide[i] }));
}
