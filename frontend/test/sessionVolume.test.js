import { describe, it, expect } from 'vitest';
import { sessionVolume, toUnit, shortNumber } from '../src/components/workout/volume.js';

const EX = [{ id: 'a', name: 'Bench Press' }, { id: 'b', name: 'Push Up' }, { id: 'c', name: 'Cable Fly' }];

describe('live session volume', () => {
  it('counts only done sets, reps × kg, drop sets included', () => {
    const v = sessionVolume(EX, {
      a: [{ reps: 10, weight: 60, done: true }, { reps: '8', weight: '62.5', done: true }, { reps: 8, weight: 65, done: false }, { reps: 12, weight: 40, done: true, drop: true }],
      c: [{ reps: 15, weight: 20, done: false }],
    });
    expect(v.kg).toBe(10 * 60 + 8 * 62.5 + 12 * 40);
    expect(v.doneSets).toBe(3);
    expect(v.byExercise).toEqual([{ id: 'a', name: 'Bench Press', kg: 1580, reps: 30, sets: 3 }]);
  });

  it('keeps bodyweight reps apart instead of showing 0 kg', () => {
    const v = sessionVolume(EX, { b: [{ reps: 20, weight: 0, done: true }, { reps: 15, weight: '', done: true }] });
    expect(v.kg).toBe(0);
    expect(v.bodyweightReps).toBe(35);
    expect(v.byExercise[0]).toMatchObject({ name: 'Push Up', kg: 0, reps: 35, sets: 2 });
  });

  it('ignores junk numbers rather than producing NaN', () => {
    const v = sessionVolume(EX, { a: [{ reps: 'x', weight: 50, done: true }, { reps: 5, weight: -10, done: true }, { reps: 5, weight: NaN, done: true }] });
    expect(Number.isNaN(v.kg)).toBe(false);
    expect(v.kg).toBe(0);
    expect(sessionVolume(undefined, undefined).kg).toBe(0);
  });

  it('converts and shortens for the box', () => {
    expect(toUnit(100, false)).toBe(100);
    expect(toUnit(100, true)).toBe(220);
    expect(shortNumber(4320)).toBe('4,320');
    expect(shortNumber(12_450)).toBe('12.4k');
    expect(shortNumber(250_000)).toBe('250k');
    expect(shortNumber(1_250_000)).toBe('1.3M');
  });
});
