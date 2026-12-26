import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { readMark, recall, remember } from './readCache.js';

/** `d` as YYYY-MM-DD on the device's own calendar. Never
 *  d.toISOString().slice(0, 10): that is the UTC date, which in India stays
 *  yesterday until 5:30am -- "today" marked the wrong day, and a date picker
 *  opened on yesterday. */
export const localDateKey = (d = new Date()) => (
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
);

/** How far a new weigh-in is from the last one, or null if it is believable.
 *  Catches the classic slip -- 22.7 typed for 82.7 -- which otherwise sets
 *  "current weight" and tells the member they beat their goal by 36 kg. */
export function weightJump(kg, lastKg, limit = 0.15) {
  const last = Number(lastKg);
  if (!Number.isFinite(last) || last <= 0 || !Number.isFinite(kg)) return null;
  const diff = kg - last;
  return Math.abs(diff) / last > limit ? diff : null;
}

/** A body weight for display: one decimal, what a scale shows. Stored values
 *  are raw floats (a pound entry converts to 45.31387776300001). */
export const kg1 = (v) => (v == null || !Number.isFinite(Number(v)) ? '—' : String(Math.round(Number(v) * 10) / 10));

// Indian grouping (12,49,875): the amounts are rupees and the readers are in India.
export const fmtK = (n) => Number(n || 0).toLocaleString('en-IN');
// ₹1.4L, ₹35K, ₹2.1Cr: for a chart axis, where ₹12,49,875 has no room.
export const fmtMoneyShort = (n) => {
  const v = Math.round(Number(n) || 0);
  if (v >= 1e7) return `₹${+(v / 1e7).toFixed(1)}Cr`;
  if (v >= 1e5) return `₹${+(v / 1e5).toFixed(1)}L`;
  if (v >= 1e3) return `₹${+(v / 1e3).toFixed(1)}K`;
  return `₹${v}`;
};
export const fmt1 = (n) => (Math.round(Number(n || 0) * 10) / 10).toFixed(1);
export const fmtDate = (iso) => {
  if (!iso) return '—';
  const d = new Date(iso);
  return d.toLocaleDateString('en-US', { day: 'numeric', month: 'short' });
};
/** "21 Dec 2026": a date a person reads, never the raw "2026-12-21". */
export const fmtDayYear = (iso) => {
  if (!iso) return '—';
  const d = new Date(String(iso).length === 10 ? `${iso}T12:00:00` : iso);
  return Number.isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
};
export const daysAgoLabel = (iso) => {
  if (!iso) return '—';
  const days = Math.round((Date.now() - new Date(iso).getTime()) / 86400000);
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  return `${days}d ago`;
};
export const cls = (...xs) => xs.filter(Boolean).join(' ');

/* PR record types whose `value` is a WEIGHT and therefore follows the
   member's unit preference; best_reps is a count and must not be
   converted. Lived as an identical private const in both Progress.jsx and
   Workout.jsx, with a comment in each saying it mirrored the other -- the
   session recap needed a third copy, which is the point at which a mirror
   becomes a home. */
export const PR_WEIGHT_TYPES = new Set(['heaviest_weight', 'est_1rm', 'best_volume']);

/**
 * Turn a machine-shaped name into something a person reads.
 *
 * Exercise names arrive from the library as identifiers — `leg_press`,
 * `barbell_row`, `squat` — and several screens rendered them raw, so a
 * client's session read "leg_press · 3 sets · 12 reps". Purely a display
 * concern: the stored value is untouched, which matters because it's the
 * key the logging routes and the PR tracker match on.
 *
 * A name that already contains a space is assumed to be human-authored
 * ("Bulgarian Split Squat" typed by a coach) and is returned unchanged —
 * re-casing it would fight the coach's own capitalisation.
 */
export const exerciseLabel = (name) => {
  if (typeof name !== 'string' || !name) return '';
  if (name.includes(' ')) return name;
  return name
    .replace(/[_-]+/g, ' ')
    .replace(/\b\p{Ll}/gu, (c) => c.toUpperCase());
};

export const STATUS_META = {
  ON_TRACK: { label: 'On track', cls: 'text-good border-good/40 bg-good/10' },
  NEEDS_ATTENTION: { label: 'Needs attention', cls: 'text-warn border-warn/40 bg-warn/10' },
  AT_RISK: { label: 'At risk', cls: 'text-bad border-bad/40 bg-bad/10' },
  INACTIVE: { label: 'Inactive', cls: 'text-mute border-line bg-white/5' },
  // Imported by the gym, no Barbell account yet: the app has no data on them.
  NO_ACCOUNT: { label: 'Not on Barbell yet', cls: 'text-mute border-line bg-white/5' }
};
export const GOAL_LABEL = {
  FAT_LOSS: 'Fat Loss', MUSCLE_GAIN: 'Muscle Gain', RECOMP: 'Recomposition',
  STRENGTH: 'Strength', GENERAL: 'General Fitness'
};

export function useCountUp(target, dur = 900, dec = 0) {
  const [val, setVal] = useState(0);
  const raf = useRef();
  useEffect(() => {
    const t0 = performance.now();
    const tick = (t) => {
      const p = Math.min(1, (t - t0) / dur);
      const e = 1 - Math.pow(1 - p, 3);
      setVal(Number((target * e).toFixed(dec)));
      if (p < 1) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf.current);
  }, [target, dur, dec]);
  return val;
}

/**
 * The new answer, with every part that did not change being the very object
 * that is already on screen. A screen that reads everything again after a
 * change gets back mostly what it had; without this each card is told it
 * changed, and draws itself again for nothing, in the middle of the
 * animation the change started.
 */
export function sameParts(was, now) {
  if (Object.is(was, now)) return was;
  if (!was || !now || typeof was !== 'object' || typeof now !== 'object' || Array.isArray(was) !== Array.isArray(now)) return now;
  const keys = Object.keys(now);
  let same = keys.length === Object.keys(was).length;
  const out = Array.isArray(now) ? [] : {};
  for (const k of keys) {
    out[k] = sameParts(was[k], now[k]);
    if (out[k] !== was[k] || !(k in was)) same = false;
  }
  return same ? was : out;
}

/** `keep`: a key (the path read). The last answer for it is shown at once when
 *  the screen is opened again, while the fresh one is fetched -- see
 *  readCache.js for what keeps that honest and which screens must not. */
export function useFetch(fn, deps = [], { keep } = {}) {
  const [data, setData] = useState(() => recall(keep) ?? null);
  const [loading, setLoading] = useState(() => recall(keep) === undefined);
  const [error, setError] = useState(null);
  const [tick, setTick] = useState(0);
  // A silent reload (see reload() below) skips the loading-flag toggle for
  // ONE upcoming fetch -- read once per effect run, then reset, so it never
  // silently "leaks" into a later non-silent reload.
  const silentNext = useRef(false);
  const lastTick = useRef(tick);
  const puts = useRef(0);
  useEffect(() => {
    let alive = true;
    const began = puts.current;
    const silent = silentNext.current;
    silentNext.current = false;
    // Opening a screen (or switching its filter) may show what is remembered;
    // an asked-for reload never does.
    const opening = lastTick.current === tick;
    lastTick.current = tick;
    const last = opening ? recall(keep) : undefined;
    if (last !== undefined) { setData(last); setLoading(false); } else if (!silent) setLoading(true);
    const mark = readMark();
    fn()
      .then((d) => { remember(keep, d, mark); if (alive && began === puts.current) { setData((was) => (keep ? sameParts(was, d) : d)); setError(null); } })
      .catch((e) => { if (alive) setError(e); })
      .finally(() => { if (alive && !silent) setLoading(false); });
    return () => { alive = false; };
  }, [...deps, tick]);
  // Stable identity (was a fresh arrow fn every render) so consumers that
  // pass the whole { data, loading, error, reload } object down — e.g. via
  // Outlet context — don't get a new object on every unrelated re-render.
  //
  // reload({ silent: true }): refetches WITHOUT toggling `loading` --
  // `data` stays exactly as it was (still rendered) until the fresh
  // response arrives, then swaps in place. Fixes a real bug (follow-up
  // hardening pass, Sections 5/15): every consumer that called a bare
  // reload() after a small action (logging one food, toggling a meal,
  // editing a quantity) BRIEFLY set `loading: true` on this shared
  // Outlet-context value -- and any page gating its whole render on
  // `home.loading` (Nutrition.jsx's own `if (home.loading) return
  // <Spinner/>`) would unmount ITS ENTIRE TREE, including any open
  // modal/sheet, then remount fresh once the refetch finished. That's
  // the actual mechanism behind "the page reloads" after tapping +,
  // not a real navigation/window reload -- confirmed by reading this
  // hook's own state machine, not assumed. Every EXISTING bare reload()
  // call keeps its exact old behavior (opt-in only, zero risk to
  // whichever callers genuinely want a full blocking refresh, e.g. a
  // real page-level retry after an error).
  const reload = useCallback((opts) => {
    if (opts?.silent) silentNext.current = true;
    setTick((t) => t + 1);
  }, []);
  // put(data): what the screen shows from now on, before the server has saved
  // it. An answer already on its way was read before the change, so it is
  // dropped: it would undo the tap for a moment. Always reload() once saved.
  const put = useCallback((d) => { puts.current += 1; setData(d); setLoading(false); }, []);
  return useMemo(() => ({ data, loading, error, reload, put }), [data, loading, error, reload, put]);
}

// Tiny deterministic SVGs for empty/loading states are in UI.jsx.
export const WEEKDAY = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];

/**
 * Format a prescribed load for display.
 *
 * `workout_exercises.weight` is FREE TEXT and the data proves it: the same
 * column holds "60 kg", "60", "BW" and whatever else a coach typed. So a
 * unit can only be appended to a bare number -- anything containing
 * letters already states its own unit, and appending to it produced
 * "60 kg kg". Lives here rather than in a component because the trainer's
 * builder and the PUBLIC shared-workout page both render this same field,
 * and they disagreed: one printed "60 kg" and a bare "22.5" side by side.
 */
export function formatLoad(value) {
  const w = String(value ?? '').trim();
  if (!w) return null;
  if (/^(bw|bodyweight)$/i.test(w)) return 'Bodyweight';
  if (/^\d+(\.\d+)?$/.test(w)) return `${w} kg`;
  return w;
}
