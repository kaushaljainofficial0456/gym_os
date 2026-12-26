import { describe, expect, it } from 'vitest';
import { sameParts } from '../src/utils.js';

describe('what did not change stays the same object', () => {
  const was = { today: '2026-12-26', days: { a: { meals: [{ id: 1, kcal: 90 }], water: 1 }, b: { meals: [], water: 2 } }, target: null };
  it('an equal answer is the one already on screen', () => {
    expect(sameParts(was, JSON.parse(JSON.stringify(was)))).toBe(was);
  });
  it('only what changed is new, all the way up', () => {
    const now = JSON.parse(JSON.stringify(was)); now.days.b.water = 2.25;
    const got = sameParts(was, now);
    expect(got).toEqual(now);
    expect(got).not.toBe(was);
    expect(got.days.a).toBe(was.days.a);
    expect(got.days.b).not.toBe(was.days.b);
    expect(got.days.b.meals).toBe(was.days.b.meals);
  });
  it('sees things added, taken away, and changed in kind', () => {
    expect(sameParts([1, 2], [1])).toEqual([1]);
    expect(sameParts([1], [1, 2])).toEqual([1, 2]);
    expect(sameParts({ a: 1, b: undefined }, { a: 1 })).toEqual({ a: 1 });
    expect(Object.keys(sameParts({ a: 1 }, { a: 1, b: undefined }))).toEqual(['a', 'b']);
    expect(sameParts({ a: [] }, { a: {} })).toEqual({ a: {} });
    expect(sameParts(null, { a: 1 })).toEqual({ a: 1 });
  });
});
