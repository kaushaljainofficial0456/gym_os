/**
 * Live cardio: what is lined up, what is running, and what was done.
 *
 * What is running is kept on this device, so forty minutes on a bike are not
 * lost to a locked phone or a look at another tab. It is saved to the
 * member's history the moment it ends.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { api, getStoredUser } from '../../api.js';
import { activityName } from '../../cardioActivities.js';
import { begin, closePiece, finished, secondsOf } from './cardioSession.js';

const KEY = 'activeCardioSession';
const LONGEST_MS = 6 * 3600_000;
const who = () => getStoredUser()?.id || null;
const IDLE = { items: [], mode: 'browse', activeId: null, since: 0, result: null };

function fromHere() {
  try {
    const s = JSON.parse(localStorage.getItem(KEY));
    if (s?.mode === 'execute' && s.user === who() && Date.now() - s.since < LONGEST_MS && s.items?.some((x) => x.id === s.activeId)) {
      return { ...IDLE, items: s.items, mode: 'execute', activeId: s.activeId, since: s.since };
    }
  } catch { /* nothing kept */ }
  return IDLE;
}

export function useCardio({ weight, onSaved }) {
  const [s, set] = useState(fromHere);
  const now = useRef(s);
  now.current = s;
  const kg = useRef(weight);
  kg.current = weight;
  const told = useRef(onSaved);
  told.current = onSaved;

  useEffect(() => {
    try {
      if (s.mode === 'execute') localStorage.setItem(KEY, JSON.stringify({ user: who(), items: s.items, mode: s.mode, activeId: s.activeId, since: s.since }));
      else localStorage.removeItem(KEY);
    } catch { /* full or blocked */ }
  }, [s]);

  const seconds = () => Math.max(0, Math.floor((Date.now() - now.current.since) / 1000));
  const run = (items, id) => set({ items: begin(items, id), mode: 'execute', activeId: id, since: Date.now(), result: null });

  const add = useCallback((id, params) => set((x) => (x.items.some((i) => i.id === id) ? x : { ...x, items: [...x.items, { id, params, segments: [], currentParams: { ...params } }] })), []);
  const remove = useCallback((id) => set((x) => ({ ...x, items: x.items.filter((i) => i.id !== id) })), []);
  const start = useCallback(() => { if (now.current.items.length) run(now.current.items, now.current.items[0].id); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const startNow = useCallback((id, params) => run([{ id, params, segments: [], currentParams: { ...params } }, ...now.current.items.filter((i) => i.id !== id)], id), []); // eslint-disable-line react-hooks/exhaustive-deps
  const adjust = useCallback((params) => {
    const { items, activeId } = now.current;
    const was = items.find((i) => i.id === activeId)?.currentParams || {};
    const same = [...new Set([...Object.keys(was), ...Object.keys(params)])].every((k) => String(was[k] ?? '') === String(params[k] ?? ''));
    if (same) return;
    // Settling the machine in the first seconds is not a piece of its own.
    if (seconds() < 8) { set((x) => ({ ...x, items: x.items.map((i) => (i.id === activeId ? { ...i, currentParams: { ...params } } : i)) })); return; }
    const closed = closePiece(items, activeId, seconds(), params);
    set((x) => ({ ...x, items: closed, since: Date.now() }));
  }, []);
  const nextOf = (x) => x.items[x.items.findIndex((i) => i.id === x.activeId) + 1] || null;
  const next = useCallback(() => {
    const x = now.current;
    const to = nextOf(x);
    if (to) set({ ...x, items: begin(closePiece(x.items, x.activeId, seconds()), to.id), activeId: to.id, since: Date.now() });
  }, []);
  const end = useCallback(() => {
    const x = now.current;
    if (x.mode !== 'execute') return null;
    const done = finished(closePiece(x.items, x.activeId, seconds()), kg.current);
    const result = { totalCalories: done.reduce((n, i) => n + i.calories, 0), items: done };
    // Each activity on its own: one that fails to save takes no other with it.
    const saves = done.filter((i) => secondsOf(i) >= 30).map((i) => api('/me/cardio', {
      method: 'POST',
      body: JSON.stringify({
        activity_id: i.id, activity_name: activityName(i.id), duration_sec: Math.round(secondsOf(i)),
        effort: i.effort || undefined, params: i.currentParams || i.params || {}, kcal: i.calories, source: 'live',
      }),
    }));
    Promise.allSettled(saves).then((r) => told.current?.({ saved: r.filter((q) => q.status === 'fulfilled').length, failed: r.filter((q) => q.status === 'rejected').length }));
    set({ ...IDLE, mode: 'summary', result });
    return result;
  }, []);
  const clear = useCallback(() => set(IDLE), []);

  return { ...s, active: s.items.find((i) => i.id === s.activeId) || null, following: s.mode === 'execute' ? nextOf(s) : null, add, remove, start, startNow, adjust, next, end, clear };
}
