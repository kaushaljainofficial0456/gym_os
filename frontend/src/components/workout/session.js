/**
 * THE SESSION IN PROGRESS, and how it survives.
 *
 * A session lives an hour or more on a phone that locks, loses signal in a
 * basement gym and throws pages away. So it is kept in three places:
 *
 *   on this device   everything, written the moment it changes. It is what a
 *                    reload, or coming back from another tab, starts from,
 *                    before any answer from the server.
 *   on the server    the same, a moment behind (PUT /workouts/:id/progress).
 *                    Used when this device's copy is gone.
 *   the marker       proof that THIS browser is in a session. The server's
 *                    `started_at` outlives a session that was abandoned, so
 *                    it alone never brings one back.
 */
import { getStoredUser } from '../../api.js';
import { groupsFromExercises, normalizeGroups } from './supersets.js';

const MARKER = 'activeWorkoutSession';
const DRAFT = 'activeWorkoutDraft';
const LONGEST_MS = 8 * 3600_000;

const read = (key) => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
const write = (key, value) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* full or blocked: the server still has it */ } };
const who = () => getStoredUser()?.id || null;

/**
 * Rebuild the set checklist when a session is resumed.
 *
 * `fresh` is the plan (prescribed count, prescribed reps/weight), `draft`
 * is what was ticked and typed before the page went away.
 *
 * THE COUNT IS THE LARGER OF THE TWO, and that is the whole point. This
 * used to map over the PLAN's rows only, so sets the user added during the
 * session were silently dropped the moment the tab reloaded, the phone
 * locked, or they switched away and back, with the work logged into them.
 *
 * Taking the max keeps both halves honest: a plan edited to add sets still
 * grows, and sets the user added still survive.
 */
export function mergeDraftSets(fresh, draft) {
  return Object.fromEntries(Object.entries(fresh || {}).map(([exId, rows]) => {
    const saved = Array.isArray(draft?.[exId]) ? draft[exId] : [];
    const count = Math.max(rows.length, saved.length);
    const template = rows[rows.length - 1] || { reps: 0, weight: 0, done: false };
    const out = [];
    for (let i = 0; i < count; i += 1) {
      // Beyond the plan, a row carries the prescription's own numbers as
      // its starting point -- the same thing addSet() does live.
      const base = rows[i] || { ...template, done: false };
      out.push(saved[i] ? { ...base, ...saved[i] } : base);
    }
    return [exId, out];
  }));
}

/**
 * The session's exercises as the user left them: removed ones out, the
 * rest in the order they were dragged into. An exercise the saved order
 * does not know (added after it was saved) keeps its place at the end.
 */
export function sessionLayout(exercises, draft) {
  const removed = new Set(Array.isArray(draft?.__removed) ? draft.__removed : []);
  const pos = new Map((Array.isArray(draft?.__order) ? draft.__order : []).map((id, i) => [id, i]));
  return (exercises || [])
    .filter((e) => !removed.has(e.id))
    .map((e, i) => ({ e, k: pos.has(e.id) ? pos.get(e.id) : 1e6 + i }))
    .sort((a, b) => a.k - b.k)
    .map((x) => x.e);
}

/** One row per prescribed set. */
export const rowsFor = (e, atLeast = 1) => Array.from({ length: Math.max(1, Number(e.sets) || atLeast) }, () => ({
  reps: parseFloat(e.reps) || 0, weight: parseFloat(e.weight) || 0, done: false,
}));
export const buildSets = (list) => Object.fromEntries((list || []).map((e) => [e.id, rowsFor(e)]));

/* ── the marker ── */
export const markSession = (workoutId, startedAt) => write(MARKER, { workoutId, startedAt, user: who() });
export function getMarker() {
  const m = read(MARKER);
  if (!m?.workoutId || !m.startedAt) return null;
  return m.user && who() && m.user !== who() ? null : m;
}
export function clearSession() {
  try { localStorage.removeItem(MARKER); localStorage.removeItem(DRAFT); } catch { /* non-fatal */ }
}

/* ── this device's copy ── */
export const keepDraft = (workout, progress, pausedAt) => write(DRAFT, { user: who(), workout, progress, pausedAt });
const draftFor = (workoutId) => {
  const d = read(DRAFT);
  return d?.workout?.id === workoutId && (!d.user || d.user === who()) ? d : null;
};

/** A session from its plan and what was ticked. */
function resume(workout, progress, startedAt, pausedAt) {
  const list = sessionLayout(workout.exercises, progress);
  const sets = mergeDraftSets(buildSets(list), progress);
  const ids = list.map((e) => e.id);
  return {
    workout, list, sets, startedAt,
    pausedAt: pausedAt || 0,
    pausedMs: progress?.__paused_ms || 0,
    removed: Array.isArray(progress?.__removed) ? progress.__removed.filter((x) => typeof x === 'string') : [],
    groups: progress?.__groups && typeof progress.__groups === 'object' ? normalizeGroups(ids, progress.__groups) : groupsFromExercises(list),
    open: (list.find((e) => (sets[e.id] || []).some((r) => !r.done)) || list[0])?.id ?? null,
  };
}

/** What this device alone can bring back, before the server has answered. */
export function sessionHere(now = Date.now()) {
  const m = getMarker();
  const d = m && now - m.startedAt < LONGEST_MS ? draftFor(m.workoutId) : null;
  return d ? resume(d.workout, d.progress, m.startedAt, d.pausedAt) : null;
}

/** The server's workout, if this browser is in the middle of it. */
export function sessionFrom(workout) {
  const m = getMarker();
  if (!workout?.started_at || workout.status === 'completed' || m?.workoutId !== workout.id) return null;
  const d = draftFor(workout.id);
  let progress = d?.progress || null;
  if (!progress) { try { progress = workout.progress_json ? JSON.parse(workout.progress_json) : null; } catch { progress = null; } }
  return resume(workout, progress, m.startedAt || Date.parse(workout.started_at), d?.pausedAt);
}
