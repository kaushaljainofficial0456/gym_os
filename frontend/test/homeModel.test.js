/** What Home says about a day, the goal, and how its cards share a row. */
import { describe, it, expect } from 'vitest';
import { artFor, dayName, dayView, goalView, nextWord, spans, todayView, weekOf } from '../src/pages/client/home/model.js';

describe('the days', () => {
  it('are the seven of this week, Monday first', () => {
    expect(weekOf('2026-12-27')).toEqual(['2026-12-21', '2026-12-22', '2026-12-23', '2026-12-24', '2026-12-25', '2026-12-26', '2026-12-27']);
  });
  it('have names that are never wrong around a month’s end', () => {
    expect(dayName('2027-01-01', '2026-12-31')).toBe('Tomorrow');
    expect(dayName('2026-12-30', '2026-12-31')).toBe('Yesterday');
    expect(dayName('2026-12-31', '2026-12-31')).toBe('Today');
    expect(nextWord({ date: '2027-01-02', inDays: 7 })).toBe('Next Saturday');
  });
});

describe('today', () => {
  const list = (done) => [{ done: done > 0 }, { done: done > 1 }];
  it('is a workout, one under way, or one done', () => {
    expect(todayView({ todayWorkout: { name: 'Push', exercises: list(0), meta: { estMinutes: 40 } } })).toMatchObject({ kind: 'today', count: 2, minutes: 40 });
    expect(todayView({ todayWorkout: { name: 'Push', exercises: list(1) } })).toMatchObject({ kind: 'going', done: 1 });
    expect(todayView({ todayWorkout: { name: 'Push', exercises: list(1), status: 'completed', duration_min: 41.6 } })).toMatchObject({ kind: 'done', minutes: 42 });
  });
  it('is a rest day with what comes next, or nothing planned at all', () => {
    expect(todayView({ nextWorkout: { focus: [], meta: { exerciseCount: 4, estMinutes: 30 } } })).toMatchObject({ kind: 'rest', title: 'Rest day', count: 4 });
    expect(todayView({}).kind).toBe('none');
  });
  it('never calls a past rest day anything but nothing logged', () => {
    expect(dayView({ date: '2026-12-20', status: 'rest' }, '2026-12-23')).toEqual({ kind: 'blank', title: 'Nothing logged' });
    expect(dayView({ date: '2026-12-24', status: 'rest' }, '2026-12-23').kind).toBe('rest');
  });
  it('shows the object that fits', () => {
    expect(artFor({ kind: 'today', title: 'Leg Day' })).toBe('kettlebell');
    expect(artFor({ kind: 'today', title: 'Push' })).toBe('dumbbell');
    expect(artFor({ kind: 'done', title: 'Push' })).toBe('trophy');
  });
});

describe('the goal', () => {
  it('works losing and gaining, and stops at both ends', () => {
    expect(goalView({ startWeight: 90, currentWeight: 85, targetWeight: 80 })).toMatchObject({ share: 0.5, togo: 5, reached: false });
    expect(goalView({ startWeight: 68, currentWeight: 72, targetWeight: 76 })).toMatchObject({ share: 0.5, togo: 4 });
    expect(goalView({ startWeight: 90, currentWeight: 95, targetWeight: 80 })).toMatchObject({ share: 0 });
    expect(goalView({ startWeight: 90, currentWeight: 78, targetWeight: 80 })).toMatchObject({ share: 1, reached: true });
    expect(goalView({ currentWeight: null, targetWeight: 80 })).toBeNull();
  });
});

describe('the cards', () => {
  const card = (key, phone, wide) => ({ key, phone, wide });
  it('never leave a hole, whatever is hidden', () => {
    const all = [card('fuel', 2, 6), card('water', 1, 3), card('energy', 1, 3), card('goal', 1, 4), card('gym', 1, 4), card('photo', 1, 4)];
    for (let mask = 1; mask < 1 << all.length; mask += 1) {
      const shown = spans(all.filter((_, i) => mask & (1 << i)));
      for (const [k, of] of [['phone', 2], ['wide', 12]]) {
        let used = 0;
        for (const c of shown) { used += c[k]; if (used === of) used = 0; expect(used).toBeLessThan(of); }
        expect(used).toBe(0);
      }
    }
  });
});
