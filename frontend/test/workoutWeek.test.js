/** The week on the Workout page: the plan and the calendar, put together. */
import { describe, it, expect } from 'vitest';
import { mergeWeek, mondayOf, nextThisWeek } from '../src/components/workout/week.js';

const row = (day_of_week, name, n = 3) => ({ day_of_week, name, exercises: name === 'Rest' ? [] : Array.from({ length: n }, (_, i) => ({ name: `Lift ${i}` })) });
const plan = [row(1, 'Push'), row(2, 'Rest'), row(3, 'Pull'), row(4, 'Rest'), row(5, 'Legs', 5), row(6, 'Rest'), row(0, 'Rest')];
const TODAY = '2026-12-23'; // a Wednesday

describe('mondayOf', () => {
  it('is the Monday of the same week, for every day of it', () => {
    for (const d of ['21', '22', '23', '24', '25', '26', '27']) expect(mondayOf(`2026-12-${d}`)).toBe('2026-12-21');
    expect(mondayOf('2027-01-01')).toBe('2026-12-28');
  });
});

describe('mergeWeek', () => {
  it('is seven days, Monday first, before the calendar has answered', () => {
    const days = mergeWeek(plan, null, TODAY);
    expect(days.map((d) => d.date)).toEqual(['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27']);
    expect(days.map((d) => d.kind)).toEqual(['missed', 'blank', 'today', 'rest', 'planned', 'rest', 'rest']);
    expect(days.filter((d) => d.isToday)).toHaveLength(1);
  });

  it('says what was really trained, not what the plan had', () => {
    const week = mergeWeek(plan, null, TODAY).map((d) => ({ date: d.date, status: d.kind === 'blank' ? 'rest' : d.kind }));
    week[0] = { ...week[0], status: 'done', name: 'Back A', exerciseCount: 6, minutes: 52 };
    const [mon] = mergeWeek(plan, { week }, TODAY);
    expect(mon).toMatchObject({ kind: 'done', name: 'Back A', count: 6, minutes: 52, exercises: [] });
  });

  it('never lists the plan’s exercises under another workout’s name', () => {
    const week = mergeWeek(plan, null, TODAY).map((d) => ({ date: d.date, status: d.kind }));
    week[2] = { ...week[2], status: 'today', name: 'My own thing', exerciseCount: 2 };
    expect(mergeWeek(plan, { week }, TODAY)[2]).toMatchObject({ name: 'My own thing', count: 2, exercises: [] });
  });

  it('is a quiet week with no plan at all', () => {
    const days = mergeWeek([], null, TODAY);
    expect(days.map((d) => d.kind)).toEqual(['blank', 'blank', 'rest', 'rest', 'rest', 'rest', 'rest']);
    expect(nextThisWeek(days)).toBeNull();
  });
});

describe('nextThisWeek', () => {
  it('is the next planned day after today, never today or a missed one', () => {
    expect(nextThisWeek(mergeWeek(plan, null, TODAY))).toMatchObject({ day: 'Friday', name: 'Legs' });
  });
});
