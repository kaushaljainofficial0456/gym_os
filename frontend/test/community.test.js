import { describe, expect, it } from 'vitest';
import {
  clock, dayWord, fmtVolume, lastTrained, ordinal, people, shiftDay, shortNames,
} from '../src/components/community/format.js';
import { running } from '../src/components/community/Week.jsx';
import { lanes, nextUp } from '../src/components/community/Ranks.jsx';
import { byExercise } from '../src/components/community/Feed.jsx';
import { cleanCode, showCode } from '../src/components/community/GroupSheet.jsx';
import { firstRoom } from '../src/pages/client/Community.jsx';

describe('words and numbers', () => {
  it('says a day the way people do, across a month end', () => {
    expect(dayWord('2026-12-31', '2026-12-31')).toBe('Today');
    expect(dayWord('2027-01-01', '2026-12-31')).toBe('Tomorrow');
    expect(dayWord('2026-12-30', '2026-12-31')).toBe('Yesterday');
    expect(dayWord('2027-01-03', '2026-12-31')).toBe('Sun 3 Jan');
    expect(shiftDay('2028-02-28', 1)).toBe('2028-02-29');
  });
  it('writes clock times and places', () => {
    expect([clock('00:05'), clock('12:00'), clock('19:30')]).toEqual(['12:05 am', '12:00 pm', '7:30 pm']);
    expect([1, 2, 3, 4, 11, 12, 13, 21, 112].map(ordinal)).toEqual(['1st', '2nd', '3rd', '4th', '11th', '12th', '13th', '21st', '112th']);
  });
  it('shortens long weights without changing small ones', () => {
    expect([950, 9_999, 18_420, 211_400, 1_060_000].map((n) => fmtVolume(n))).toEqual(['950', '9,999', '18.4k', '211k', '1.06M']);
  });
  it('names a few people and counts the rest', () => {
    expect(people(['Priya'])).toBe('Priya');
    expect(people(['Priya', 'Arjun'])).toBe('Priya and Arjun');
    expect(people(['Priya', 'Arjun', 'Isha'])).toBe('Priya, Arjun and 1 other');
  });
  it('adds an initial only where two people share a first name', () => {
    const names = shortNames([{ clientId: 'a', name: 'Rahul Sharma' }, { clientId: 'b', name: 'Rahul Mehta' }, { clientId: 'c', name: 'Isha Patel' }]);
    expect([...names.values()]).toEqual(['Rahul S', 'Rahul M', 'Isha']);
  });
  it('says when someone last trained', () => {
    expect(lastTrained(null, '2026-12-26')).toBe('No workouts yet');
    expect(lastTrained('2026-12-25', '2026-12-26')).toBe('Trained yesterday');
    expect(lastTrained('2026-12-20', '2026-12-26')).toBe('Trained 6 days ago');
  });
});

describe('the week so far', () => {
  it('climbs day by day and stops at today', () => {
    const activity = [{ date: '2026-12-21', workouts: 3 }, { date: '2026-12-23', workouts: 2 }];
    expect(running(activity, '2026-12-21', '2026-12-23')).toEqual([3, 3, 5, null, null, null, null]);
  });
  it('is flat, not broken, with nothing logged', () => {
    expect(running(undefined, '2026-12-21', '2026-12-22')).toEqual([0, 0, null, null, null, null, null]);
  });
});

describe('ranks', () => {
  const board = Array.from({ length: 25 }, (_, i) => ({ clientId: `c${i + 1}`, name: `P${i + 1}`, value: 25 - i }));
  it('shows the first ten, then you between the people around you', () => {
    const { rows, cut } = lanes(board, 'c17', false);
    expect(rows.map((r) => r.clientId).slice(9)).toEqual(['c10', 'c16', 'c17', 'c18']);
    expect(cut).toBe(10);
  });
  it('has no gap when you are just below the first ten, and none when you are not on the board', () => {
    expect(lanes(board, 'c11', false)).toMatchObject({ cut: null });
    expect(lanes(board, 'c11', false).rows.map((r) => r.clientId)).toEqual(board.slice(0, 12).map((r) => r.clientId));
    expect(lanes(board, 'nobody', false).rows).toHaveLength(10);
    expect(lanes(board, 'c17', true).rows).toHaveLength(25);
  });
  it('measures you against the next person with more, not one you are level with', () => {
    const level = [{ clientId: 'a', name: 'A', value: 5 }, { clientId: 'b', name: 'B', value: 4 }, { clientId: 'you', name: 'You', value: 4 }];
    expect(nextUp(level, 'you', 'workouts')).toEqual({ text: '1 workout', name: 'A' });
    expect(nextUp(level, 'a', 'workouts')).toMatchObject({ lead: true, text: '1 workout', name: 'B' });
    expect(nextUp(level, 'gone', 'workouts')).toBeNull();
  });
});

describe('the feed', () => {
  it('shows each lift once, by its heaviest set', () => {
    const list = byExercise([{ exercise: 'Squat', type: 'est_1rm', value: 120 }, { exercise: 'Squat', type: 'heaviest_weight', value: 100 }, { exercise: 'Bench', type: 'best_reps', value: 9 }]);
    expect(list.map((r) => [r.exercise, r.type])).toEqual([['Squat', 'heaviest_weight'], ['Bench', 'best_reps']]);
  });
});

describe('groups', () => {
  it('reads a code however it was pasted', () => {
    expect(cleanCode('https://app.example/community/join/hr7v-zyxu')).toBe('HR7VZYXU');
    expect(cleanCode(' hr7v zyxu ')).toBe('HR7VZYXU');
    expect(showCode('HR7VZYXU')).toBe('HR7V-ZYXU');
  });
  it('opens where you were last, else a community you are in', () => {
    const rooms = [{ key: 'gym', joined: false }, { key: 'g1', joined: true }, { key: 'g2', joined: true }];
    expect(firstRoom(rooms, 'g2')).toBe('g2');
    expect(firstRoom(rooms, 'left-this-one')).toBe('g1');
    expect(firstRoom(rooms.slice(0, 1), null)).toBe('gym');
    expect(firstRoom([], null)).toBeNull();
  });
});
