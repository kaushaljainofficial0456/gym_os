import { describe, it, expect } from 'vitest';
import {
  PERIODS, blocks, fill, sum, average, daily, relDay, fmtRange, fmtDay, fmtWeeks, fmtMinutes, muscleName, calendar, shiftDay, daysBetween,
} from '../src/pages/client/progress/model.js';

const TODAY = '2026-12-25'; // a Friday
const since = (days) => shiftDay(TODAY, -(days - 1));

describe('columns', () => {
  it('cuts every period into equal blocks that end today', () => {
    // A short first or last column reads as a bad week that never happened.
    const counts = {};
    for (const { value } of PERIODS) {
      const cols = blocks(since(value), TODAY);
      counts[value] = cols.length;
      expect(cols[0].from).toBe(since(value));
      expect(cols[cols.length - 1].to).toBe(TODAY);
      expect(new Set(cols.map((c) => daysBetween(c.from, c.to) + 1)).size, `${value} days`).toBe(1);
      cols.slice(1).forEach((c, i) => expect(c.from).toBe(shiftDay(cols[i].to, 1)));
    }
    expect(counts).toEqual({ 7: 7, 30: 30, 91: 13, 182: 26, 364: 13 });
  });

  it('puts each day in the column that says its dates, and loses none', () => {
    for (const { value } of PERIODS) {
      const cols = blocks(since(value), TODAY);
      const rows = Array.from({ length: value }, (_, i) => ({ date: shiftDay(TODAY, -i), n: 1 }));
      const out = fill(cols, rows, (r) => sum(r, 'n'));
      expect(out.map((c) => c.value)).toEqual(cols.map((c) => c.size));
      cols.forEach((c, i) => expect(fill(cols, [{ date: c.from, n: 1 }], (r) => r.length)[i].value).toBe(1));
    }
  });

  it('leaves a column with nothing in it empty, not zero', () => {
    const out = fill(blocks(since(7), TODAY), [{ date: TODAY, kcal: 2000 }], (r) => average(r, 'kcal'));
    expect(out.map((c) => c.value)).toEqual([null, null, null, null, null, null, 2000]);
  });

  it('names a week by its days', () => {
    expect(blocks(since(7), TODAY).map((c) => c.label)).toEqual(['Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri']);
    expect(blocks(since(91), TODAY)[12].tip).toBe('19–25 Dec');
  });
});

describe('dates', () => {
  it('counts calendar days', () => {
    // The old page rounded hours, so from noon on today was "Yesterday".
    expect(relDay(TODAY, TODAY)).toBe('Today');
    expect(relDay('2026-12-24', TODAY)).toBe('Yesterday');
    expect(relDay('2026-12-21', TODAY)).toBe('4 days ago');
    expect(relDay('2026-12-01', TODAY)).toBe('1 Dec');
    expect(relDay('2025-12-01', TODAY)).toBe('1 Dec 2025');
  });

  it('says a range once', () => {
    expect(fmtRange('2026-12-08', '2026-12-14')).toBe('8–14 Dec');
    expect(fmtRange('2026-11-28', '2026-12-04')).toBe('28 Nov – 4 Dec');
    expect(fmtRange(TODAY, TODAY)).toBe(fmtDay(TODAY));
  });

  it('spaces readings by time, with gaps left empty', () => {
    const out = daily([{ date: '2026-12-20', value: 80 }, { date: '2026-12-24', value: 79 }]);
    expect(out.map((p) => p.value)).toEqual([80, null, null, null, 79]);
    expect(daily([])).toEqual([]);
  });

  it('draws twelve weeks from Monday and marks the days still to come', () => {
    const weeks = calendar(TODAY, { trained: [TODAY], food: ['2026-12-24'] });
    expect(weeks).toHaveLength(12);
    expect(weeks[11].start).toBe('2026-12-21');
    expect(weeks[11].days.map((d) => d.future)).toEqual([false, false, false, false, false, true, true]);
    expect(weeks[11].days[4]).toMatchObject({ trained: true, food: false });
    expect(weeks[11].days[3]).toMatchObject({ trained: false, food: true });
  });
});

describe('words', () => {
  it('gives an estimate only as exactly as it is known', () => {
    expect(fmtWeeks(1.2)).toBe('about 1 week');
    expect(fmtWeeks(9.4)).toBe('about 9 weeks');
    expect(fmtWeeks(30)).toBe('about 7 months');
    expect(fmtWeeks(300)).toBeNull();
    expect(fmtWeeks(null)).toBeNull();
  });

  it('writes times and muscles as a person would', () => {
    expect(fmtMinutes(45)).toBe('45 min');
    expect(fmtMinutes(135)).toBe('2 h 15 min');
    expect(fmtMinutes(1234)).toBe('21 h');
    expect(muscleName('UPPER_BACK')).toBe('Upper back');
    expect(muscleName('chest')).toBe('Chest');
  });
});
