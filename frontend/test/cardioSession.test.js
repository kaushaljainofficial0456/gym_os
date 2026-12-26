// @vitest-environment jsdom
/**
 * LIVE CARDIO MUST ADD UP.
 *
 * The old screen left the piece still running out of the totals and the
 * saved entry, and a run with one setting all the way through (most runs)
 * was never saved at all.
 */
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { begin, closePiece, defaultParams, finished, kcalOf, kcalSoFar, secondsOf, settingsText, stepFor } from '../src/components/workout/cardioSession.js';

const calls = vi.hoisted(() => []);
vi.mock('../src/api.js', () => ({ api: vi.fn(async (path, opts) => { calls.push({ path, body: JSON.parse(opts.body) }); return { ok: true }; }), getStoredUser: () => ({ id: 'u1' }) }));
const { useCardio } = await import('../src/components/workout/useCardio.js');

const run = (speed) => ({ speed: String(speed), incline: '1' });
const item = (over = {}) => ({ id: 'treadmill_run', params: run(8), currentParams: run(8), segments: [], ...over });

describe('pieces', () => {
  it('closes the running piece at its own settings and starts the next', () => {
    const [it1] = closePiece([item()], 'treadmill_run', 600, run(10));
    expect(it1.segments).toEqual([{ params: run(8), durationSec: 600 }]);
    expect(it1.currentParams).toEqual(run(10));
    expect(secondsOf(it1)).toBe(600);
  });

  it('costs each piece at the speed it was run at', () => {
    const slow = kcalOf(item({ segments: [{ params: run(8), durationSec: 600 }] }), 70);
    const fast = kcalOf(item({ segments: [{ params: run(12), durationSec: 600 }] }), 70);
    const both = kcalOf(item({ segments: [{ params: run(8), durationSec: 600 }, { params: run(12), durationSec: 600 }] }), 70);
    expect(fast).toBeGreaterThan(slow);
    expect(both).toBe(slow + fast);
  });

  it('counts the piece still running', () => {
    const items = [item()];
    expect(kcalSoFar(items, 'treadmill_run', 0, 70)).toBe(0);
    expect(kcalSoFar(items, 'treadmill_run', 600, 70)).toBe(kcalOf(closePiece(items, 'treadmill_run', 600)[0], 70));
  });

  it('leaves out an activity that never got going', () => {
    const items = begin([item(), item({ id: 'rowing_machine' })], 'treadmill_run');
    expect(finished(closePiece(items, 'treadmill_run', 300), 70).map((i) => i.id)).toEqual(['treadmill_run']);
  });
});

describe('settings, in words', () => {
  it('says only what is set, in the unit it is in', () => {
    expect(settingsText({ speed: '10', incline: '1' }, 'treadmill_run')).toBe('10 km/h, 1% incline');
    expect(settingsText(defaultParams('jump_rope'), 'jump_rope')).toBe('120 a minute');
    expect(settingsText({ resistance: '6' }, 'cycling')).toBe('Resistance 6');
    expect(settingsText({}, 'treadmill_run')).toBe('');
    expect(settingsText(null)).toBe('');
  });

  it('steps by an amount that means something', () => {
    expect(stepFor({ key: 'speed', unit: 'km/h' })).toBe(0.5);
    expect(stepFor({ key: 'speed', unit: 'RPM' })).toBe(5);
    expect(stepFor({ key: 'resistance' })).toBe(1);
  });
});

describe('useCardio', () => {
  beforeEach(() => { calls.length = 0; localStorage.clear(); vi.useRealTimers(); });

  it('saves a run that had one setting all the way through', async () => {
    const saved = vi.fn();
    const { result } = renderHook(() => useCardio({ weight: 70, onSaved: saved }));
    const t0 = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(t0);
    act(() => result.current.startNow('treadmill_run', run(10)));
    expect(result.current).toMatchObject({ mode: 'execute', activeId: 'treadmill_run' });
    clock.mockReturnValue(t0 + 20 * 60_000);
    act(() => { result.current.end(); });
    clock.mockRestore();
    await waitFor(() => expect(saved).toHaveBeenCalledWith({ saved: 1, failed: 0 }));
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ path: '/me/cardio', body: { activity_id: 'treadmill_run', duration_sec: 1200, source: 'live' } });
    expect(calls[0].body.kcal).toBe(result.current.result.totalCalories);
    expect(result.current.mode).toBe('summary');
    expect(localStorage.getItem('activeCardioSession')).toBeNull();
  });

  it('comes back after a reload, still running', () => {
    const one = renderHook(() => useCardio({ weight: 70 }));
    act(() => one.result.current.startNow('treadmill_run', run(10)));
    one.unmount();
    const two = renderHook(() => useCardio({ weight: 70 }));
    expect(two.result.current).toMatchObject({ mode: 'execute', activeId: 'treadmill_run' });
    expect(two.result.current.active.currentParams).toEqual(run(10));
  });

  it('treats a change in the first seconds as settling in, and a later one as a new piece', () => {
    const { result } = renderHook(() => useCardio({ weight: 70 }));
    const t0 = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(t0);
    act(() => result.current.startNow('treadmill_run', run(8)));
    clock.mockReturnValue(t0 + 3000);
    act(() => result.current.adjust(run(9)));
    expect(result.current.active.segments).toEqual([]);
    clock.mockReturnValue(t0 + 303_000);
    act(() => result.current.adjust(run(12)));
    expect(result.current.active.segments).toEqual([{ params: run(9), durationSec: 303 }]);
    act(() => result.current.adjust(run(12)));
    expect(result.current.active.segments).toHaveLength(1);
    clock.mockRestore();
  });
});
