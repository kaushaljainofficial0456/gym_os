// @vitest-environment jsdom
/** A session in progress survives a locked phone, a reload and no signal. */
import { beforeEach, describe, it, expect, vi } from 'vitest';

let user = { id: 'u1' };
vi.mock('../src/api.js', () => ({ api: vi.fn(), getStoredUser: () => user }));
const { buildSets, clearSession, getMarker, keepDraft, markSession, sessionFrom, sessionHere } = await import('../src/components/workout/session.js');

const workout = {
  id: 'w1', name: 'Push', status: 'scheduled', started_at: '2026-12-23T10:00:00Z',
  exercises: [{ id: 'a', name: 'Bench', sets: 3, reps: '8', weight: '60' }, { id: 'b', name: 'Dip', sets: 2, reps: '10', weight: 'BW' }, { id: 'c', name: 'Fly', sets: 2, reps: '12', weight: '10' }],
};
const progress = () => {
  const sets = buildSets(workout.exercises);
  sets.a[0].done = true; sets.a[1].weight = 62.5;
  return { ...sets, __paused_ms: 4000, __order: ['b', 'a', 'c'], __removed: ['c'], __groups: {} };
};

beforeEach(() => { localStorage.clear(); user = { id: 'u1' }; });

describe('this device alone', () => {
  it('brings back the sets, the order, what was removed and the clock', () => {
    const t0 = Date.now() - 600_000;
    markSession('w1', t0); keepDraft(workout, progress(), 0);
    const s = sessionHere();
    expect(s.list.map((e) => e.id)).toEqual(['b', 'a']);
    expect(s.removed).toEqual(['c']);
    expect(s.sets.a[0].done).toBe(true);
    expect(s.sets.a[1].weight).toBe(62.5);
    expect(s).toMatchObject({ startedAt: t0, pausedMs: 4000, pausedAt: 0, open: 'b' });
  });

  it('is nobody else’s', () => {
    markSession('w1', Date.now()); keepDraft(workout, progress(), 0);
    user = { id: 'u2' };
    expect(getMarker()).toBeNull();
    expect(sessionHere()).toBeNull();
  });

  it('is not brought back the next day, or once it is over', () => {
    markSession('w1', Date.now() - 9 * 3600_000); keepDraft(workout, progress(), 0);
    expect(sessionHere()).toBeNull();
    markSession('w1', Date.now());
    expect(sessionHere()).not.toBeNull();
    clearSession();
    expect(sessionHere()).toBeNull();
  });
});

describe('with the server’s answer', () => {
  it('uses the server’s copy when this device’s is gone', () => {
    markSession('w1', Date.now());
    const s = sessionFrom({ ...workout, progress_json: JSON.stringify(progress()) });
    expect(s.sets.a[0].done).toBe(true);
    expect(s.list.map((e) => e.id)).toEqual(['b', 'a']);
  });

  it('prefers this device’s copy: it is never behind', () => {
    markSession('w1', Date.now());
    const mine = progress(); mine.a[1].done = true;
    keepDraft(workout, mine, 0);
    expect(sessionFrom({ ...workout, progress_json: JSON.stringify(progress()) }).sets.a[1].done).toBe(true);
  });

  it('never opens a workout this browser did not start, or one that is finished', () => {
    expect(sessionFrom(workout)).toBeNull();
    markSession('w1', Date.now());
    expect(sessionFrom({ ...workout, status: 'completed' })).toBeNull();
    expect(sessionFrom({ ...workout, started_at: null })).toBeNull();
    expect(sessionFrom({ ...workout, id: 'w2' })).toBeNull();
  });
});
