import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { forgetReads, isChange, readMark, recall, remember } from '../src/readCache.js';
import { api, readAhead, setSession } from '../src/api.js';
import { useFetch } from '../src/utils.js';

const reply = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
/** An answer the test lets go when it chooses. */
function held() { let go; const p = new Promise((r) => { go = r; }); return { p, go }; }

beforeEach(() => { forgetReads(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe('what a screen last showed', () => {
  it('is shown at once on opening it again, then replaced by the fresh answer', async () => {
    const first = renderHook(() => useFetch(() => Promise.resolve({ n: 1 }), [], { keep: '/x' }));
    expect(first.result.current).toMatchObject({ data: null, loading: true });
    await waitFor(() => expect(first.result.current.data).toEqual({ n: 1 }));
    first.unmount();

    const later = held();
    const again = renderHook(() => useFetch(() => later.p, [], { keep: '/x' }));
    expect(again.result.current).toMatchObject({ data: { n: 1 }, loading: false });
    await act(async () => later.go({ n: 2 }));
    expect(again.result.current).toMatchObject({ data: { n: 2 }, loading: false });
  });

  it('is only for screens that ask for it', async () => {
    const first = renderHook(() => useFetch(() => Promise.resolve({ n: 1 })));
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    first.unmount();
    expect(renderHook(() => useFetch(() => new Promise(() => {}))).result.current).toMatchObject({ data: null, loading: true });
  });

  it('is never used by a reload the person asked for', async () => {
    const answers = [Promise.resolve({ n: 1 }), new Promise(() => {})];
    const h = renderHook(() => useFetch(() => answers.shift(), [], { keep: '/x' }));
    await waitFor(() => expect(h.result.current.data).toEqual({ n: 1 }));
    act(() => h.result.current.reload());
    expect(h.result.current.loading).toBe(true);
  });

  it('a failed refresh is still reported', async () => {
    remember('/x', { n: 1 }, readMark());
    const h = renderHook(() => useFetch(() => Promise.reject(new Error('down')), [], { keep: '/x' }));
    await waitFor(() => expect(h.result.current.error?.message).toBe('down'));
  });

  it('is forgotten after five minutes, and when someone signs in', () => {
    remember('/x', { n: 1 }, readMark(), 1000);
    expect(recall('/x', 1000 + 4 * 60_000)).toEqual({ n: 1 });
    expect(recall('/x', 1000 + 6 * 60_000)).toBeUndefined();
    remember('/x', { n: 1 }, readMark());
    setSession({ user: { id: 'u2' } });
    expect(recall('/x')).toBeUndefined();
  });
});

describe('a change made in the app', () => {
  it('empties the memory, before and after it is saved', async () => {
    const save = held();
    vi.stubGlobal('fetch', vi.fn(() => save.p));
    remember('/x', { n: 1 }, readMark());
    const doing = api('/members/1', { method: 'POST', body: '{}' });
    expect(recall('/x')).toBeUndefined();
    // A read answered while the change was still on its way may be older than it.
    const mark = readMark();
    save.go(reply({ ok: true }));
    await doing;
    remember('/x', { n: 1 }, mark);
    expect(recall('/x')).toBeUndefined();
  });

  it('is any request that is not a read, except the app’s own bookkeeping', () => {
    expect(isChange('/clients')).toBe(false);
    expect(isChange('/clients', 'post')).toBe(true);
    expect(isChange('/jarvis/chat', 'POST')).toBe(true);
    expect(isChange('/notifications/generate', 'POST')).toBe(false);
  });
});

describe('the first screen’s reads, sent early', () => {
  it('are handed to the first caller, once', async () => {
    const fetch = vi.fn(async () => reply({ n: fetch.mock.calls.length }));
    vi.stubGlobal('fetch', fetch);
    readAhead(['/dashboard/overview']);
    expect(await api('/dashboard/overview')).toEqual({ n: 1 });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await api('/dashboard/overview')).toEqual({ n: 2 });
  });

  it('are asked for again when the early one failed', async () => {
    const fetch = vi.fn().mockResolvedValueOnce(reply({ error: 'x' }, 500)).mockResolvedValueOnce(reply({ ok: 1 }));
    vi.stubGlobal('fetch', fetch);
    readAhead(['/dashboard/overview']);
    expect(await api('/dashboard/overview')).toEqual({ ok: 1 });
  });

  it('never survive a change', async () => {
    const fetch = vi.fn(async () => reply({ n: fetch.mock.calls.length }));
    vi.stubGlobal('fetch', fetch);
    readAhead(['/clients']);
    await api('/clients', { method: 'POST', body: '{}' });
    expect(await api('/clients')).toEqual({ n: 3 });
  });
});
