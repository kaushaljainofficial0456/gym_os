/**
 * THE WEEK ON THE WORKOUT PAGE, Monday first: what the plan has each day,
 * and what really happened to it.
 *
 * Two answers make it. `rows` is the plan (/tracking/me/week: names and the
 * exercises), `glance` is the calendar (/tracking/me/week-glance: the dates,
 * and which days were trained). The calendar wins wherever both speak: a
 * Monday when "Push A" was logged says Push A, whatever the plan had.
 */
import { shiftDay } from '../../pages/client/progress/model.js';

const LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const ORDER = [1, 2, 3, 4, 5, 6, 0];

/** The Monday of the week `today` is in, from the calendar date alone. */
export const mondayOf = (today) => shiftDay(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));

/**
 * @returns [{ dow, date, day, name, kind, count, minutes, exercises }]
 *   kind: done | today | planned | missed | rest | blank (a past day with
 *   nothing planned and nothing logged)
 */
export function mergeWeek(rows = [], glance = null, today) {
  const plan = new Map(rows.map((r) => [r.day_of_week, r]));
  const monday = glance?.week?.[0]?.date || mondayOf(today);
  return ORDER.map((dow, i) => {
    const date = shiftDay(monday, i);
    const g = glance?.week?.[i];
    const row = plan.get(dow);
    const planned = !!row && row.name !== 'Rest';
    const past = date < today;
    let kind = g?.status;
    if (!g) kind = planned ? (date === today ? 'today' : past ? 'missed' : 'planned') : 'rest';
    if (kind === 'rest' && past) kind = 'blank';
    const name = g?.name || (planned && kind !== 'blank' ? row.name : null);
    // The plan's list belongs to this day only if it is this day's workout.
    const mine = planned && (!g?.name || g.name === row.name);
    return {
      dow, date, day: LONG[dow], kind, name,
      count: g?.exerciseCount || (mine ? row.exercises?.length : 0) || 0,
      minutes: g?.minutes || null,
      exercises: mine && kind !== 'done' ? row.exercises || [] : [],
      isToday: date === today,
    };
  });
}

/** The next day this week that has a workout, after today. */
export const nextThisWeek = (days) => { const at = days.findIndex((d) => d.isToday); return days.slice(at + 1).find((d) => d.kind === 'planned') || null; };
