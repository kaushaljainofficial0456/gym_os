// @vitest-environment jsdom
import { describe, expect, it, beforeEach } from 'vitest';
import { ahead, amountOf, asSavedFood, calorieHint, dayName, eatenOf, monthDays, monthFacts, energy, grams, isPlanMeal, left, mealsOfDay, onDay, openSlot, ranked, readFood, saveTaken, shiftMonth, split, takenOn, weeksOf, windowFor, withDay } from '../src/pages/client/nutrition/day.js';

const TODAY = '2026-12-25';
const food = (over) => ({ id: 'mlg_1', name: 'Dal', slot: 'lunch', calories: 180, protein: 9.5, carbs: 24, fat: 5, eaten: true, ...over });

describe('the days on screen', () => {
  it('today is the last of the last row', () => {
    const w = windowFor(TODAY, TODAY);
    expect(w).toEqual({ from: '2026-12-05', to: TODAY });
    const rows = weeksOf(w.from, w.to);
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.length === 7)).toBe(true);
    expect(rows[2][6]).toBe(TODAY);
  });
  it('a day in the last three weeks moves nothing; an older one brings its own weeks', () => {
    expect(windowFor('2026-12-05', TODAY).to).toBe(TODAY);
    const w = windowFor('2026-11-02', TODAY);
    const rows = weeksOf(w.from, w.to).flat();
    expect(rows).toContain('2026-11-02');
    expect(rows).toHaveLength(21);
    expect(weeksOf(w.from, w.to)[1]).toContain('2026-11-02'); // with a week either side
  });
  it('is named the way people say it', () => {
    expect([dayName(TODAY, TODAY), dayName('2026-12-24', TODAY), dayName('2026-12-23', TODAY)]).toEqual(['Today', 'Yesterday', 'Wednesday 23 Dec']);
    expect(onDay('2026-12-23', TODAY)).toBe('on 23 Dec');
  });
});

describe('a day of food', () => {
  const meals = [
    food({ id: 'm1', name: 'Oats', slot: 'breakfast', source: 'plan', eaten: false, calories: 400 }),
    food({ id: 'mlg_2', name: 'Chai', slot: 'pre_workout', calories: 90.4, protein: 2.25 }),
    food({ id: 'mlg_3', name: 'Dal ', slot: 'before_bed' }),
    food(),
  ];
  it('counts only what was eaten', () => {
    expect(eatenOf(meals)).toEqual({ calories: 450, protein: 21.3, carbs: 72, fat: 15 });
  });
  it('is listed by meal, in the order of a day, and only meals with food', () => {
    expect(mealsOfDay(meals).map((g) => [g.label, g.items.length, g.calories])).toEqual([['Breakfast', 1, 0], ['Lunch', 1, 180], ['Snacks', 1, 90], ['Dinner', 1, 180]]);
    expect(mealsOfDay([meals[3]]).map((g) => g.key)).toEqual(['lunch']);
  });
  it('a change on screen moves the total with it', () => {
    const data = { today: TODAY, days: { [TODAY]: { meals, eaten: eatenOf(meals), water: 1 } } };
    const next = withDay(data, TODAY, (d) => ({ meals: d.meals.filter((m) => m.id !== 'mlg_1') }));
    expect(next.days[TODAY].eaten.calories).toBe(270);
    expect(next.days[TODAY].water).toBe(1);
    expect(data.days[TODAY].meals).toHaveLength(4); // the original is not touched
    expect(withDay(data, '2026-12-01', () => ({ water: 2 })).days['2026-12-01']).toMatchObject({ water: 2, meals: [] });
  });
  it('a ticked meal of a plan that was replaced is an entry, not a plan meal', () => {
    expect(isPlanMeal(meals[0])).toBe(true);
    expect(isPlanMeal(food({ source: 'plan' }))).toBe(false);
  });
  it('filling in a past day starts at the first meal with nothing in it', () => {
    expect(openSlot([])).toBe('breakfast');
    expect(openSlot([food({ slot: 'breakfast' }), food()])).toBe('dinner');
    expect(openSlot([meals[0]])).toBe('breakfast'); // planned, not eaten
    expect(openSlot(['breakfast', 'lunch', 'dinner'].map((slot) => food({ slot })))).toBe('snack');
  });
});

describe('figures', () => {
  it('left, and over', () => {
    expect(left(2550, 1830.4)).toMatchObject({ has: true, over: false, amount: 720 });
    expect(left(2000, 2120)).toMatchObject({ over: true, amount: 120 });
    expect(left(null, 500)).toMatchObject({ has: false, share: 0 });
  });
  it('ranks foods by what they brought, the same food added up', () => {
    const r = ranked([food(), food({ name: 'dal' }), food({ name: 'Egg', protein: 12 }), food({ name: 'Water', protein: 0 }), food({ name: 'No', eaten: false, protein: 50 })], 'protein');
    expect(r.rows.map((x) => [x.name, x.value, x.times])).toEqual([['Dal', 19, 2], ['Egg', 12, 1]]);
    expect(r.rows[0].share).toBeCloseTo(19 / 31);
  });
  it('splits calories by 4/4/9', () => {
    expect(split({ protein: 25, carbs: 25, fat: 0 })).toEqual([0.5, 0.5, 0]);
    expect(split({ protein: 0, carbs: 0, fat: 0 })).toBe(null);
  });
  it('a running day is held against the whole day of burn', () => {
    const day = (partialDay, resting) => ({ bmrPerDay: 1700, today: { partialDay, intakeKcal: 1500, burn: { restingKcal: resting, workoutKcal: 300, cardioKcal: 0 } } });
    expect(energy(day(true, 700))).toMatchObject({ running: true, burn: 2000, gap: 500 });
    expect(energy(day(false, 1700))).toMatchObject({ running: false, burn: 2000, gap: 500 });
    expect(energy({ today: { partialDay: true, intakeKcal: 100, burn: { restingKcal: null } } })).toBe(null);
  });
  it('grams keep a decimal only when small', () => {
    expect([grams(98.4), grams(4.6), grams(7), grams(1200)]).toEqual(['98', '4.6', '7', '1,200']);
  });
});

describe('a food typed in by hand', () => {
  const f = { name: ' Whey ', amount: '1', unit: 'scoop', calories: '', protein: '24', carbs: '3', fat: '1,5' };
  it('works out the calories when only the macros are given', () => {
    expect(readFood(f).food).toEqual({ name: 'Whey', quantity: 1, unit: 'scoop', calories: 122, protein: 24, carbs: 3, fat: 1.5 });
    expect(readFood({ ...f, calories: '120' }).food.calories).toBe(120); // typed is typed
    expect(readFood({ name: 'Coke', amount: '330', unit: 'ml', calories: '139' }).food).toMatchObject({ calories: 139, protein: 0 });
  });
  it('says what is missing instead of guessing', () => {
    expect(readFood({ ...f, name: '' }).error).toMatch(/name/);
    expect(readFood({ ...f, amount: '' }).error).toMatch(/amount/);
    expect(readFood({ ...f, protein: '-2' }).error).toMatch(/0 or more/);
    expect(readFood({ ...f, protein: 'abc' }).error).toMatch(/0 or more/);
    expect(readFood({ name: 'X', amount: '1' }).error).toMatch(/calories/);
    expect(readFood({ ...f, protein: '5000' }).error).toMatch(/too big/);
  });
  it('points out calories that do not fit the macros', () => {
    expect(calorieHint(f)).toBe('The macros come to 122 kcal');
    expect(calorieHint({ ...f, calories: '120' })).toBe(null);
    expect(calorieHint({ ...f, calories: '400' })).toBe('The macros come to 122 kcal, not 400');
    expect(calorieHint({ calories: '139' })).toBe(null);
  });
  it('is saved per 100 when weighed, and per its own unit when not', () => {
    expect(asSavedFood({ name: 'Paneer', quantity: 50, unit: 'g', calories: 148, protein: 9, carbs: 2, fat: 11.5 })).toEqual({ name: 'Paneer', unit: 'g', serving: '100 g', calories: 296, protein: 18, carbs: 4, fat: 23 });
    expect(asSavedFood(readFood(f).food).serving).toBe('1 scoop');
  });
  it('amounts read the way they were logged', () => {
    expect([amountOf({ quantity: 2, unit: 'roti' }), amountOf({ quantity: 1.333, unit: null }), amountOf({ quantity: null })]).toEqual(['2 roti', '1.33 serving', '']);
    expect([ahead('2026-12-28', TODAY), ahead('2027-01-08', TODAY)]).toEqual(['Monday', '8 Jan 2027']);
  });
});

describe('a month of food', () => {
  it('lays its days out under the right weekdays', () => {
    expect([shiftMonth('2026-12', 1), shiftMonth('2026-01', -1), shiftMonth('2026-12', -13)]).toEqual(['2027-01', '2025-12', '2025-11']);
    const dec = monthDays('2026-12');
    expect([dec.lead, dec.days.length, dec.days[30]]).toEqual([2, 31, '2026-12-31']); // a Tuesday
    expect(monthDays('2028-02').days).toHaveLength(29);
  });
  it('averages the days with food, and not today', () => {
    const day = (date, calories, ...names) => ({ date, calories, protein: 100, carbs: 0, fat: 0, logs: names.map((name) => ({ name, calories: 200, eaten: true })) });
    const f = monthFacts([day('2026-12-01', 2000, 'Dal', 'Roti'), day('2026-12-03', 1000, 'dal '), day('2026-12-04', 0), day(TODAY, 100, 'Poha')], { calories: 2100 }, TODAY);
    expect(f).toMatchObject({ average: { calories: 1500, protein: 100 }, counted: 2, logged: 3, onTarget: 1 });
    expect(f.most[0]).toEqual({ name: 'Dal', times: 2, calories: 200 });
    expect(monthFacts([day(TODAY, 100, 'Poha')], null, TODAY)).toMatchObject({ average: null, onTarget: null, logged: 1 });
  });
});

describe('supplements taken', () => {
  beforeEach(() => localStorage.clear());
  it('are kept for the day and gone the next', () => {
    saveTaken('c1', TODAY, ['s1']);
    expect(takenOn('c1', TODAY)).toEqual(['s1']);
    expect(takenOn('c1', '2026-12-26')).toEqual([]);
    expect(takenOn('c2', TODAY)).toEqual([]);
  });
});
