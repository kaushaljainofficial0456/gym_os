/**
 * WORKOUT: today's session, the one button that starts it, and the session
 * itself.
 *
 * Three screens in one route, because a session has to survive a look at
 * another tab, a locked phone and a reload:
 *
 *   browse    today's workout and the week (components/workout/TodayView)
 *   execute   the session (components/workout/SessionView)
 *   summary   the recap (components/workout/SessionRecap)
 *
 * This file owns what a session IS: its sets, its order, its clock and how
 * it is saved. How each screen looks lives with the screen. The sheets are
 * fetched while the page sits idle, so none of them is part of the wait.
 */
import { Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { lazyWithReload as lazy } from '../../lazyWithReload.js';
import { api } from '../../api.js';
import { useFetch, exerciseLabel, localDateKey } from '../../utils.js';
import { warmAll } from '../../warmTabs.js';
import { ErrorState, useConfirm } from '../../components/UI.jsx';
import Icon from '../../components/Icon.jsx';
import Glyph from '../../components/workout/glyphs.jsx';
import { useUnits } from '../../unitsContext.jsx';
import { useGlide } from '../../design/motion/glide.js';
import { Later, useLater } from '../../design/motion/later.js';
import { SessionRow } from './SessionHistory.jsx';
import { PlanList, Stage, TodayWaiting, Tools, Week } from '../../components/workout/TodayView.jsx';
import { ExerciseCard, PlayerHeader, SortableExercises } from '../../components/workout/SessionView.jsx';
import CardioLive from '../../components/workout/CardioLive.jsx';
import { kcalSoFar, secondsOf, settingsText } from '../../components/workout/cardioSession.js';
import { useCardio } from '../../components/workout/useCardio.js';
import { acts } from '../../components/workout/acts.js';
import { mergeWeek, nextThisWeek } from '../../components/workout/week.js';
import { DAY_LONG, dayList, plannerToday } from '../../components/workout/days.jsx';
import { moveItem } from '../../components/workout/useDragSort.js';
import { sessionVolume } from '../../components/workout/volume.js';
import {
  buildSets, clearSession, getMarker, keepDraft, markSession, rowsFor, sessionFrom, sessionHere,
} from '../../components/workout/session.js';
import {
  groupMembers, groupsAfterMove, groupsFromExercises, insertDropSet, isLinked, normalizeGroups, sessionNote, toggleLink,
} from '../../components/workout/supersets.js';
import { activityFields, activityName } from '../../cardioActivities.js';
import { burnSourceLabel, isWearableSource } from '../../healthProviderLabels.js';
import '../../components/workout/workout.css';

export { mergeDraftSets, sessionLayout } from '../../components/workout/session.js';

const load = {
  sheets: () => import('../../components/workout/Sheets.jsx'),
  builder: () => import('../../components/workout/WorkoutBuilder.jsx'),
  saved: () => import('../../components/workout/SavedWorkouts.jsx'),
  past: () => import('./LogPastWorkout.jsx'),
  pastCardio: () => import('./LogPastCardio.jsx'),
  recap: () => import('../../components/workout/SessionRecap.jsx'),
  share: () => import('../../components/workout/ShareWorkoutSheet.jsx'),
};
const part = (name) => lazy(() => load.sheets().then((m) => ({ default: m[name] })));
const DaySheet = part('DaySheet');
const VolumeSheet = part('VolumeSheet');
const CardioPicker = part('CardioPicker');
const AddExercises = part('AddExercises');
const WorkoutBuilder = lazy(load.builder);
const SavedWorkouts = lazy(load.saved);
const LogPastWorkout = lazy(load.past);
const LogPastCardio = lazy(load.pastCardio);
const SessionRecap = lazy(load.recap);
const ShareWorkoutSheet = lazy(load.share);
const ShareToCommunitiesSheet = lazy(() => import('../../components/community/friend/ShareToCommunitiesSheet.jsx'));

const TODAY = '/tracking/me/today';
const WEEK = '/tracking/me/week';
const GLANCE = '/tracking/me/week-glance';
const HISTORY = '/tracking/me/workouts';
const RULES = '/me/permissions';
const NONE = [];
const send = (path, method, body) => api(path, { method, ...(body ? { body: JSON.stringify(body) } : {}) });

/** A sheet is drawn from the first time it is opened, and stays, so it can
 *  slide away. */
function Once({ when, children }) {
  const seen = useRef(false);
  if (when) seen.current = true;
  return seen.current ? <Suspense fallback={null}>{children()}</Suspense> : null;
}

export default function Workout() {
  const u = useUnits();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const today = useFetch(() => api(TODAY), [], { keep: TODAY });
  const week = useFetch(() => api(WEEK), [], { keep: WEEK });
  const glance = useFetch(() => api(GLANCE), [], { keep: GLANCE });
  const hist = useFetch(() => api(HISTORY), [], { keep: HISTORY });
  const perms = useFetch(() => api(RULES), [], { keep: RULES });
  const later = useLater();
  const glide = useGlide();

  /* ── what is open ── */
  const [toast, setToast] = useState('');
  const [builder, setBuilder] = useState(null); // { mode: 'new' | 'edit', initial, defaultWhen }
  const [library, setLibrary] = useState(null);
  const [adding, setAdding] = useState(false);
  const [addSaving, setAddSaving] = useState(false);
  const [volumeOpen, setVolumeOpen] = useState(false);
  const [savedOpen, setSavedOpen] = useState(false);
  const [past, setPast] = useState(null);       // { day } while Log past workout is open
  const [pastCardio, setPastCardio] = useState(false);
  const [cardioOpen, setCardioOpen] = useState(false);
  const [planner, setPlanner] = useState(null); // { workouts, schedule }: days are 0=Mon..6=Sun
  const [busyPlan, setBusyPlan] = useState(null);
  const [day, setDay] = useState(null);
  const [sharing, setSharing] = useState(null); // { workoutId, workoutName, exercises }
  const [communities, setCommunities] = useState(null);
  const [confirm, confirmDialog] = useConfirm();

  /* ── the session ── what this device kept is there on the first frame,
     before the server has said anything (session.js). */
  const [first] = useState(sessionHere);
  const [mode, setMode] = useState(first ? 'execute' : 'browse'); // browse | execute | summary
  const [running, setRunning] = useState(first?.workout || null); // the workout being done
  const [list, setList] = useState(first?.list || NONE);          // its exercises, as ordered now
  /* Per-set checklist: exSets[exerciseId] = [{ reps, weight, done, drop }].
     Each set keeps its own numbers, so a last set that fell from 60 to 50 is
     logged as it happened. */
  const [exSets, setExSets] = useState(first?.sets || {});
  const [groups, setGroups] = useState(first?.groups || {});      // supersets: { exerciseId: key }
  const [removed, setRemoved] = useState(first?.removed || NONE); // so a reload does not bring them back
  const [openEx, setOpenEx] = useState(first?.open || null);
  const [startedAt, setStartedAt] = useState(first?.startedAt || 0);
  const [pausedAt, setPausedAt] = useState(first?.pausedAt || 0); // when the pause began, 0 = running
  const [pausedMs, setPausedMs] = useState(first?.pausedMs || 0); // every pause before this one
  const [submitting, setSubmitting] = useState(false);
  const finishing = useRef(false);
  const dropHinted = useRef(false);

  /* ── the recap ── */
  const [result, setResult] = useState(null);
  const [intensity, setIntensity] = useState(null);
  /* Declining the estimate is a real answer, and is not the same as not
     having answered yet. */
  const [skipped, setSkipped] = useState(false);
  const [burn, setBurn] = useState(null);
  const [burnLoading, setBurnLoading] = useState(false);
  const [burnSource, setBurnSource] = useState(null);

  const [weight, setWeight] = useState(null);
  useEffect(() => { api('/me/profile').then((r) => { if (r.client?.current_weight) setWeight(Number(r.client.current_weight)); }).catch(() => {}); }, []);
  const cardio = useCardio({
    weight,
    onSaved: ({ saved, failed }) => {
      if (failed) setToast('Your cardio could not be saved. Add it with Log cardio.');
      else if (saved) setToast('Cardio saved');
      reload();
    },
  });

  const session = today.data;
  const workout = session?.workout || null;
  const planned = workout?.exercises || NONE;
  const locked = perms.data?.workout_mode === 'prescribed';
  const canBuild = !locked && perms.data?.can_create_workout !== false;
  const weekRows = week.data?.week || NONE;
  const todayKey = glance.data?.today || localDateKey();
  const days = useMemo(() => mergeWeek(weekRows, glance.data, todayKey), [weekRows, glance.data, todayKey]);
  const equipMap = useMemo(() => Object.fromEntries((session?.equipment || []).map((e) => [e.exercise_id, e])), [session]);
  const suggestionByEx = useMemo(() => Object.fromEntries((session?.suggestions || []).map((x) => [x.exercise_id, x])), [session]);
  const plannedGroups = useMemo(() => groupsFromExercises(planned), [planned]);
  /* The coach's program days in the saved-workout numbering (0=Mon..6=Sun;
     /me/week counts 1=Mon..0=Sun). A saved workout cannot take one: the
     program wins on its days, so offering them would only mislead. */
  const coachDays = useMemo(() => new Set(weekRows.filter((d) => d.source === 'program').map((d) => (d.day_of_week + 6) % 7)), [weekRows]);

  useEffect(() => warmAll(Object.values(load), { delay: 500 }), []);
  useEffect(() => {
    if (!toast) return undefined;
    const h = setTimeout(() => setToast(''), 2600);
    return () => clearTimeout(h);
  }, [toast]);

  // silent: a bare reload() swaps this page for its placeholder while it
  // refetches, unmounting anything open (see utils.js's useFetch).
  const reload = () => [today, week, glance, hist].forEach((f) => f.reload({ silent: true }));
  const loadLibrary = useCallback(() => api('/workouts/exercises').then((r) => setLibrary(r.exercises || [])).catch(() => setToast('Could not load the exercises')), []);
  const loadPlanner = () => api('/me/planner').then(setPlanner).catch((e) => setToast(e.message || 'Could not load your workouts'));

  // A workout someone shared and the member just added (SharedInboxSheet):
  // today's session, the week and Saved workouts may all have changed.
  useEffect(() => {
    const changed = () => { reload(); api('/me/planner').then(setPlanner).catch(() => {}); };
    window.addEventListener('skos:plan-changed', changed);
    return () => window.removeEventListener('skos:plan-changed', changed);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // Links from elsewhere: ?log=2026-12-24 (Home, a day with nothing logged).
  const asked = params.get('log');
  useEffect(() => {
    if (!asked) return;
    if (/^\d{4}-\d{2}-\d{2}$/.test(asked)) openPast(asked);
    setParams((p) => { p.delete('log'); return p; }, { replace: true });
  }, [asked]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ── keeping it ── on this device at once; on the server a moment after
     the last change (four quick ticks are one request), and at once when the
     page is left. A save that fails never interrupts a set: the next one
     sends everything again. */
  const unsent = useRef(null);
  const flush = useRef(() => {});
  flush.current = () => {
    const p = unsent.current;
    unsent.current = null;
    // Finishing closes the workout on the server; a save still queued from
    // the last tick would only be refused. Finish sends everything itself.
    if (p && !finishing.current) send(`/workouts/${p.id}/progress`, 'PUT', { progress: p.progress }).catch(() => {});
  };
  useEffect(() => {
    if (mode !== 'execute' || !running) return undefined;
    const progress = { ...exSets, __paused_ms: pausedMs, __order: list.map((e) => e.id), __removed: removed, __groups: groups };
    keepDraft(running, progress, pausedAt);
    unsent.current = { id: running.id, progress };
    const h = setTimeout(() => flush.current(), 800);
    return () => clearTimeout(h);
  }, [mode, running, exSets, list, removed, groups, pausedMs, pausedAt]);
  useEffect(() => {
    const leave = () => { if (document.visibilityState === 'hidden') flush.current(); };
    document.addEventListener('visibilitychange', leave);
    return () => { document.removeEventListener('visibilitychange', leave); flush.current(); };
  }, []);

  const enter = (s) => {
    setRunning(s.workout); setList(s.list); setExSets(s.sets); setGroups(s.groups); setRemoved(s.removed); setOpenEx(s.open);
    setStartedAt(s.startedAt); setPausedAt(s.pausedAt); setPausedMs(s.pausedMs); setMode('execute');
  };
  const leave = () => {
    clearSession();
    unsent.current = null;
    setMode('browse'); setRunning(null); setList(NONE); setExSets({}); setGroups({}); setRemoved(NONE);
    setStartedAt(0); setPausedAt(0); setPausedMs(0);
  };

  /* The server's answer about it. Before anything is painted, so a session
     it knows of never flashes past as "Start workout". */
  useLayoutEffect(() => {
    if (!workout) return;
    if (mode === 'browse') { const s = sessionFrom(workout); if (s) enter(s); else clearSession(); }
    // Finished somewhere else (another phone, the coach) meanwhile.
    else if (mode === 'execute' && running?.id === workout.id && workout.status === 'completed' && !finishing.current) { leave(); setToast('This workout is already finished'); }
    // The app was closed before the start got through.
    else if (mode === 'execute' && running?.id === workout.id && !workout.started_at) tellStart(workout.id);
  }, [workout?.id, workout?.started_at, workout?.status]); // eslint-disable-line react-hooks/exhaustive-deps

  /* ── planning ── */
  const openBuilder = (opts = {}) => {
    if (!library) loadLibrary();
    if (!planner) loadPlanner();
    setBuilder({ mode: 'new', initial: null, defaultWhen: 'today', ...opts });
  };
  const openSaved = () => { setSavedOpen(true); loadPlanner(); };
  const openPast = (date = null) => { if (!library) loadLibrary(); setPast({ day: date }); };
  const openAdd = () => { if (!library) loadLibrary(); setAdding(true); };

  const deletePlan = async (w) => {
    setToast(''); // an earlier message would sit over the question
    if (!(await confirm({ title: `Delete "${w.name}"?`, body: 'Its repeat days are cleared too. Sessions you already did stay in your history.', confirmLabel: 'Delete workout' }))) return;
    try {
      await send(`/me/planner/workouts/${w.id}`, 'DELETE');
      setToast('Workout deleted');
      loadPlanner();
      week.reload({ silent: true }); glance.reload({ silent: true });
    } catch (e) { setToast(e.message); }
  };

  /** One day chip on a saved workout. A day holds one workout, so turning
   *  a day on that another workout had moves it, and the toast says so. */
  const setPlanDays = async (w, next, d, turnedOn) => {
    const prior = (planner?.schedule || []).find((x) => x.day_of_week === d && x.workout_id !== w.id);
    const priorName = prior && (planner?.workouts || []).find((x) => x.id === prior.workout_id)?.name;
    // Optimistic: the chip flips under the thumb, the server confirms.
    setPlanner((p) => p && {
      ...p,
      schedule: [
        ...p.schedule.filter((x) => x.workout_id !== w.id && !next.includes(x.day_of_week)),
        ...next.map((x) => ({ day_of_week: x, workout_id: w.id })),
      ],
    });
    try {
      const r = await send(`/me/planner/workouts/${w.id}/days`, 'PUT', { days: next });
      if (r?.schedule) setPlanner((p) => p && { ...p, schedule: r.schedule });
      setToast(turnedOn
        ? (priorName ? `${DAY_LONG[d]} moved from ${priorName} to ${w.name}` : `${w.name} every ${DAY_LONG[d]}`)
        : `${w.name} is off ${DAY_LONG[d]}s`);
      week.reload({ silent: true }); glance.reload({ silent: true });
      if (d === plannerToday()) today.reload({ silent: true });
    } catch (e) {
      setToast(e.message || 'Could not change the days');
      loadPlanner();
    }
  };

  const doToday = async (w) => {
    if (busyPlan) return;
    setBusyPlan(w.id);
    try {
      await send('/me/workouts', 'POST', {
        name: w.name,
        exercises: (w.exercises || []).map((e) => ({ exercise_id: e.exercise_id, sets: e.sets, reps: e.reps, weight: e.weight, rest_sec: e.rest_sec, superset_group: e.superset_group || null })),
      });
      setSavedOpen(false);
      setToast(`${w.name} is today's workout`);
      reload();
      window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (e) { setToast(e.message || 'Could not make it today’s workout'); }
    setBusyPlan(null);
  };

  /** After the builder saves: say plainly what happened and where. */
  const built = ({ kind, name, days: on, res, keepCopy }) => {
    setBuilder(null);
    if (kind === 'edit') setToast(`${name} saved`);
    else if (kind === 'today') setToast(keepCopy ? `${name} is today's workout, and saved` : `${name} is today's workout`);
    else if (kind === 'weekly') {
      setToast(res?.today_workout_id ? `${name}: today, and every ${dayList(on)}`
        : res?.today_skipped === 'in_progress' ? `Saved for every ${dayList(on)}. Today's session already started, so it begins next time.`
          : `${name} every ${dayList(on)}`);
    } else setToast(`${name} saved. Find it in Saved workouts`);
    reload();
    if (kind !== 'today' || keepCopy || planner) loadPlanner();
  };

  /* ── the session: starting it ── it opens on the tap. The server hears of
     it behind that, and again if it did not get through: a basement gym has
     no signal, and the session needs none. (Its time is kept here, and
     finishing works whether or not the start arrived.) */
  const tellStart = async (id, tries = 0) => {
    try {
      const res = await send(`/workouts/${id}/start`, 'POST');
      if (res.already_completed && getMarker()?.workoutId === id && !finishing.current) { leave(); setToast('This workout is already finished'); reload(); }
    } catch (e) {
      if (getMarker()?.workoutId !== id || finishing.current) return;
      if (e.status === 403 || e.status === 404) { leave(); setToast(e.message || 'Could not start the workout'); reload(); }
      else if (tries < 5) setTimeout(() => { if (getMarker()?.workoutId === id) tellStart(id, tries + 1); }, 2000 * 2 ** tries);
    }
  };
  const start = () => {
    if (!workout || mode === 'execute') return;
    finishing.current = false;
    const now = Date.now();
    markSession(workout.id, now);
    window.scrollTo(0, 0);
    enter({ workout, list: planned, sets: buildSets(planned), groups: plannedGroups, removed: NONE, open: planned[0]?.id ?? null, startedAt: now, pausedAt: 0, pausedMs: 0 });
    tellStart(workout.id);
  };

  /* ── the session: its sets ── */
  const patch = (exId, i, field, value) => setExSets((prev) => {
    const rows = prev[exId];
    if (!rows?.[i]) return prev;
    /* The next sets follow a weight or a rep count you change, until one of
       them has been set by hand or done: 62.5 for this set is 62.5 for the
       ones after it. */
    const was = rows[i][field];
    let follow = !rows[i].done && !rows[i].drop;
    return {
      ...prev,
      [exId]: rows.map((r, k) => {
        if (k === i) return { ...r, [field]: value };
        if (k < i || !follow) return r;
        if (r.done || r.drop || r[field] !== was) { follow = false; return r; }
        return { ...r, [field]: value };
      }),
    };
  });

  const tick = (exId, i) => {
    const rows = exSets[exId];
    if (!rows?.[i]) return;
    const done = !rows[i].done;
    const next = { ...exSets, [exId]: rows.map((r, k) => (k === i ? { ...r, done } : r)) };
    setExSets(next);
    if (!done) return;
    const unfinished = (id) => (next[id] || NONE).some((r) => !r.done);
    /* In a superset the next thing to do is the PARTNER's set, not this
       exercise's next one: open the next member that still has a set to
       do, going round. Only when the whole superset is done does it move
       on, like any finished exercise. */
    const members = groupMembers(list.map((e) => e.id), groups, exId);
    if (members.length > 1) {
      const at = members.indexOf(exId);
      for (let k = 1; k <= members.length; k += 1) {
        const m = members[(at + k) % members.length];
        if (unfinished(m)) { setOpenEx(m); return; }
      }
    }
    // The next thing to do is already open, on a screen held at arm's length.
    if (!unfinished(exId)) setOpenEx(list.find((e) => !members.includes(e.id) && unfinished(e.id))?.id ?? null);
  };

  const addSet = (exId) => setExSets((prev) => {
    const rows = prev[exId] || NONE;
    const last = rows[rows.length - 1];
    return last ? { ...prev, [exId]: [...rows, { reps: last.reps, weight: last.weight, done: false }] } : prev;
  });
  const removeSet = (exId, i) => setExSets((prev) => ((prev[exId] || NONE).length > 1 ? { ...prev, [exId]: prev[exId].filter((_, k) => k !== i) } : prev));
  const addDrop = (exId) => {
    setExSets((prev) => ({ ...prev, [exId]: insertDropSet(prev[exId] || []) }));
    if (!dropHinted.current) { dropHinted.current = true; setToast('Drop set added: same move, about 20% lighter, no rest'); }
  };
  // The coach's step up, for every set still to do; a set that is done keeps
  // what was really lifted.
  const useTarget = (exId, target) => setExSets((prev) => ({
    ...prev, [exId]: (prev[exId] || NONE).map((r) => (r.done ? r : { ...r, weight: target.weight, ...(target.reps ? { reps: target.reps } : {}) })),
  }));

  /* ── the session: its exercises ── */
  const removeExercise = async (exId) => {
    const ex = list.find((e) => e.id === exId);
    if (!ex) return;
    const some = (exSets[exId] || NONE).some((r) => r.done);
    if (!(await confirm({ title: `Remove ${exerciseLabel(ex.name)}?`, body: some ? 'The sets you have done for it will not be logged.' : 'It comes out of today only.', confirmLabel: 'Remove' }))) return;
    const rest = list.filter((e) => e.id !== exId);
    setList(rest);
    setRemoved((r) => (r.includes(exId) ? r : [...r, exId]));
    setGroups((g) => { const n = { ...g }; delete n[exId]; return normalizeGroups(rest.map((e) => e.id), n); });
    setExSets((prev) => { const n = { ...prev }; delete n[exId]; return n; });
    if (openEx === exId) setOpenEx(rest.find((e) => (exSets[e.id] || NONE).some((r) => !r.done))?.id ?? null);
  };
  const moveExercise = (from, to) => {
    const next = moveItem(list, from, to);
    setList(next);
    setGroups((g) => groupsAfterMove(next.map((e) => e.id), g, to));
  };
  const toggleSuperset = (i) => {
    const ids = list.map((e) => e.id);
    const next = toggleLink(ids, groups, i);
    setGroups(next);
    if (isLinked(ids, next, i)) {
      const names = groupMembers(ids, next, ids[i]).map((id) => exerciseLabel(list.find((e) => e.id === id)?.name || ''));
      setToast(`Superset: ${names.join(', then ')}. Rest after the round.`);
    }
  };
  const addExercises = async (picks, took) => {
    if (!running?.id || addSaving || !picks.length) return;
    setAddSaving(true);
    const added = [];
    let failed = null;
    // One at a time, in the order picked: the server appends each to the
    // end, so the session reads in the order the member chose.
    for (const x of picks) {
      try {
        added.push((await send(`/workouts/${running.id}/exercises`, 'POST', { exercise_id: x.id, name: x.name, sets: 3, reps: '10', weight: 'BW' })).exercise);
      } catch (e) { failed = { name: x.name, message: e.message }; break; }
    }
    if (added.length) {
      setRunning((w) => ({ ...w, exercises: [...(w.exercises || []), ...added] }));
      setList((prev) => [...prev, ...added]);
      setExSets((prev) => ({ ...prev, ...Object.fromEntries(added.map((e) => [e.id, rowsFor(e, 3)])) }));
      setOpenEx(added[0].id); // ready to go
    }
    if (failed) {
      setToast(added.length ? `Added ${added.length} of ${picks.length}. Couldn’t add ${exerciseLabel(failed.name)}` : (failed.message || `Couldn’t add ${exerciseLabel(failed.name)}`));
      took(added.map((a) => a.exercise_id));
    } else {
      setAdding(false);
      setToast(added.length === 1 ? `${exerciseLabel(added[0].name)} added` : `${added.length} exercises added`);
    }
    setAddSaving(false);
  };

  const pause = () => { if (!pausedAt) setPausedAt(Date.now()); };
  const resume = () => { if (pausedAt) { setPausedMs((ms) => ms + (Date.now() - pausedAt)); setPausedAt(0); } };

  const volume = useMemo(() => sessionVolume(list, exSets), [list, exSets]);
  const parts = useMemo(() => list.map((e) => ({ id: e.id, total: (exSets[e.id] || NONE).length, done: (exSets[e.id] || NONE).filter((r) => r.done).length })), [list, exSets]);
  const totalSets = parts.reduce((n, p) => n + p.total, 0);
  const doneSets = parts.reduce((n, p) => n + p.done, 0);

  /* ── the session: finishing ── only sets that were done are logged, each
     with the numbers it was really done with. */
  const finish = async () => {
    if (submitting) return;
    const ids = list.map((e) => e.id);
    const logs = list.map((e) => {
      const rows = (exSets[e.id] || NONE).filter((r) => r.done);
      if (!rows.length) return null;
      // How it was done, for history: its superset partners and drops.
      const notes = sessionNote({
        partners: groupMembers(ids, groups, e.id).filter((id) => id !== e.id).map((id) => exerciseLabel(list.find((x) => x.id === id)?.name || '')).filter(Boolean),
        drops: rows.filter((r) => r.drop).length,
      });
      return {
        exercise_id: e.id,
        ...(notes ? { notes } : {}),
        sets: rows.map((r, i) => ({ set_number: i + 1, actual_reps: Number(r.reps) || 0, actual_weight: Number(r.weight) || 0 })),
      };
    }).filter(Boolean);
    if (!logs.length) { leave(); setToast('Session ended. No sets were logged.'); return; }
    const left = totalSets - doneSets;
    if (left > 0 && !(await confirm({ title: 'Finish now?', body: `${doneSets} of ${totalSets} sets are done. The other ${left === 1 ? 'one is' : `${left} are`} not logged.`, confirmLabel: 'Finish workout', cancelLabel: 'Keep going', danger: false }))) return;

    finishing.current = true;
    setSubmitting(true);
    // Paused time never counts towards the session or its calories.
    const paused = pausedAt ? pausedMs + (Date.now() - pausedAt) : pausedMs;
    const activeMs = Math.max(0, Date.now() - startedAt - paused);
    try {
      const res = await send(`/workouts/${running.id}/complete`, 'POST', { logs, duration_seconds: Math.round(activeMs / 1000), paused_ms: Math.round(paused) });
      /* Everything the recap shows is taken from THIS session now: today's
         workout is about to be read again, and may be the next one. Built
         from what was done, not from what was prescribed. */
      const breakdown = logs.map((l) => {
        const ex = list.find((e) => e.id === l.exercise_id) || {};
        return {
          id: l.exercise_id, name: ex.name, muscle: ex.primary_muscle || null, sets: l.sets.length,
          reps: l.sets.reduce((a, st) => a + st.actual_reps, 0),
          volume: l.sets.reduce((a, st) => a + st.actual_reps * st.actual_weight, 0),
        };
      });
      setResult({
        name: running.name, workoutId: running.id, exerciseList: list, prs: res.prs || [], breakdown,
        volume: breakdown.reduce((n, b) => n + b.volume, 0),
        durationMin: res.duration_min ?? Math.max(1, Math.round(activeMs / 60000)),
        exercises: list.length, setsPlanned: totalSets, setsDone: doneSets, calorie: res.calorie || null,
      });
      setBurn(null); setIntensity(null); setSkipped(false); setBurnSource(null);
      if (cardio.mode === 'execute') cardio.end();
      leave();
      window.scrollTo(0, 0);
      setMode('summary');
      reload();
    } catch (e) {
      finishing.current = false;
      if (e.status === 409 || e.status === 404) { leave(); reload(); setToast(e.status === 409 ? 'This workout is already saved' : e.message); }
      // Anything else (no signal, most of all): nothing is lost, try again.
      else setToast(e.message ? `Not saved yet. ${e.message}` : 'Not saved yet. Your sets are safe here, so try again.');
    }
    setSubmitting(false);
  };

  /* One tap, asked once. The answer is saved WITH the session and the stored
     estimate is worked out again from it (POST /workouts/:id/effort), so the
     figure on this screen is the one history and the energy balance count. */
  const rate = async (tier) => {
    if (!result?.workoutId || burnLoading) return;
    setIntensity(tier);
    setBurnLoading(true);
    try {
      const c = (await send(`/workouts/${result.workoutId}/effort`, 'POST', { effort: tier }))?.calorie;
      setBurn(c ? { kcal: c.estimated_active_kcal, lower_kcal: c.lower_kcal, upper_kcal: c.upper_kcal, notes: c.note ? [c.note] : [], model_version: c.model_version } : null);
      checkSource(); // in its own time
    } catch { setBurn(null); }
    setBurnLoading(false);
  };
  /* Did a watch measure this session? Best effort, after the recap is on
     screen, and never waited for. Only a real device counts
     (isWearableSource is an allowlist): the app's own model names must not be
     shown as if they had measured something. */
  const checkSource = async () => {
    try {
      await api('/health/daily-intelligence?refresh=1');
      const { workouts: seen } = await api(`/health/workouts?date=${localDateKey()}`);
      const match = seen?.find((c) => c.skos_workout_id === result?.workoutId);
      if (!isWearableSource(match?.primary_energy_source)) return;
      setBurnSource(burnSourceLabel({ providers: [match.primary_energy_source] }));
      // A device that measured the session beats any estimate.
      if (Number(match.active_kcal) > 0) setBurn((b) => ({ ...(b || {}), kcal: Math.round(match.active_kcal), lower_kcal: null, upper_kcal: null, notes: [], model_version: null, measured: true }));
    } catch { /* the recap already has an estimate */ }
  };

  /* ── handlers that never change identity ── so a card is drawn again only
     when what it shows has changed (acts.js). */
  const live = useRef({});
  live.current = {
    start, build: () => openBuilder(), saved: openSaved, cardio: () => setCardioOpen(true), past: () => openPast(), pastCardio: () => setPastCardio(true),
    records: () => nav('/app/client/progress?section=prs'),
    share: () => setSharing({ workoutId: workout.id, workoutName: workout.name, exercises: planned }),
    review: () => nav(`/app/client/day/${workout.scheduled_date}`),
    volume: () => setVolumeOpen(true), pause, resume, open: setOpenEx, patch, tick, addSet, addDrop, removeSet, useTarget, remove: removeExercise,
  };
  const on = useMemo(() => acts(live, ['start', 'build', 'saved', 'cardio', 'past', 'pastCardio', 'records', 'share', 'review', 'volume', 'pause', 'resume', 'open', 'patch', 'tick', 'addSet', 'addDrop', 'removeSet', 'useTarget', 'remove']), []);
  const stageOn = useMemo(() => (canBuild ? on : { ...on, build: null, saved: null }), [on, canBuild]);
  const tools = useMemo(() => [
    canBuild && { key: 'build', label: 'Build workout', icon: 'strength', tint: 'training', onClick: on.build },
    canBuild && { key: 'saved', label: 'Saved', icon: 'clipboard', tint: 'recovery', onClick: on.saved },
    { key: 'cardio', label: 'Cardio', icon: 'run', tint: 'energy', onClick: on.cardio },
    { key: 'past', label: 'Log past', icon: 'calendar', tint: 'body', onClick: on.past },
    { key: 'pastCardio', label: 'Log cardio', icon: 'heart', tint: 'nutrition', onClick: on.pastCardio },
    { key: 'prs', label: 'My records', icon: 'trophy', tint: 'strength', onClick: on.records },
  ].filter(Boolean), [on, canBuild]);
  const pickDay = useCallback((d) => (d.kind === 'done' ? nav(`/app/client/day/${d.date}`) : setDay(d)), [nav]);
  const planFor = useCallback((date) => {
    const row = weekRows.find((r) => r.day_of_week === new Date(`${date}T12:00:00`).getDay());
    return row && row.name !== 'Rest' ? row : null;
  }, [weekRows]);

  if (mode === 'browse') {
    if (today.error && !today.data) return <ErrorState error={today.error} onRetry={today.reload} />;
    if (!today.data || (perms.loading && !perms.data)) return <TodayWaiting />;
  }

  const cardioPanel = cardio.mode === 'execute' && cardio.active && (
    <CardioLive
      key={cardio.activeId}
      name={activityName(cardio.activeId)}
      fields={activityFields(cardio.activeId)}
      currentParams={cardio.active.currentParams || {}}
      segments={cardio.active.segments || []}
      id={cardio.activeId}
      before={secondsOf(cardio.active)}
      since={cardio.since}
      kcalAt={(seconds) => kcalSoFar(cardio.items, cardio.activeId, seconds, weight)}
      onAdjust={cardio.adjust}
      onEnd={cardio.end}
      next={cardio.following && activityName(cardio.following.id)}
      onNext={cardio.next}
    />
  );
  const sheets = (
    <>
      <Once when={!!builder}>{() => (
        <WorkoutBuilder open={!!builder} onClose={() => setBuilder(null)} mode={builder?.mode} initial={builder?.initial} defaultWhen={builder?.defaultWhen}
          libList={library} loadLib={loadLibrary} schedule={planner?.schedule || NONE} workouts={planner?.workouts || NONE} coachDays={coachDays} toast={setToast} onSaved={built} />
      )}</Once>
      <Once when={savedOpen}>{() => (
        <SavedWorkouts open={savedOpen} onClose={() => setSavedOpen(false)} planner={planner} coachDays={coachDays} busyId={busyPlan} u={u}
          onNew={() => { setSavedOpen(false); openBuilder({ defaultWhen: 'later' }); }}
          onEdit={(w, on2) => { setSavedOpen(false); openBuilder({ mode: 'edit', initial: { ...w, days: on2 }, defaultWhen: 'weekly' }); }}
          onDoToday={doToday} onDelete={deletePlan} onSetDays={setPlanDays}
          onShare={(w) => setSharing({ workoutId: w.id, workoutName: w.name, exercises: w.exercises || [] })} />
      )}</Once>
      <Once when={!!past}>{() => (
        <LogPastWorkout open={!!past} day={past?.day} planFor={planFor} onClose={() => setPast(null)} libList={library} loadLib={loadLibrary} toast={setToast} onSaved={reload} />
      )}</Once>
      <Once when={pastCardio}>{() => (
        <LogPastCardio open={pastCardio} onClose={() => setPastCardio(false)} bodyWeightKg={weight} toast={setToast} onSaved={reload} />
      )}</Once>
      <Once when={cardioOpen}>{() => (
        <CardioPicker open={cardioOpen} onClose={() => setCardioOpen(false)} items={cardio.mode === 'summary' ? NONE : cardio.items} running={cardio.mode === 'execute'}
          onStart={(id, p) => { setCardioOpen(false); cardio.startNow(id, p); window.scrollTo({ top: 0, behavior: 'smooth' }); }}
          onQueue={(id, p, stay) => { if (cardio.mode === 'summary') cardio.clear(); cardio.add(id, p); if (!stay) setCardioOpen(false); }} />
      )}</Once>
      <Once when={!!day}>{() => (
        <DaySheet day={day} onClose={() => setDay(null)} u={u} canStart={!!workout && workout.status !== 'completed' && mode === 'browse'}
          onStart={() => { setDay(null); start(); }} onLog={(d) => { setDay(null); openPast(d.date); }} />
      )}</Once>
      <Once when={adding}>{() => (
        <AddExercises open={adding} onClose={() => setAdding(false)} library={library} saving={addSaving} onAdd={addExercises}
          inWorkout={new Set(list.map((e) => e.exercise_id).filter(Boolean))} />
      )}</Once>
      <Once when={volumeOpen}>{() => <VolumeSheet open={volumeOpen} onClose={() => setVolumeOpen(false)} volume={volume} imperial={!!u.isImperial} />}</Once>
      <Once when={!!sharing}>{() => (
        <ShareWorkoutSheet open={!!sharing} onClose={() => setSharing(null)} workoutId={sharing?.workoutId} workoutName={sharing?.workoutName} exercises={sharing?.exercises || NONE} t={{}} />
      )}</Once>
      {communities && <Suspense fallback={null}><ShareToCommunitiesSheet workoutId={communities} onClose={() => setCommunities(null)} toast={setToast} /></Suspense>}
      {confirmDialog}
      {toast && <div className={`toast anim-toast${mode === 'execute' ? ' wk-toast' : ''}`} role="status" key={toast}>{toast}</div>}
    </>
  );

  // ═══ the session ═══
  if (mode === 'execute') {
    const all = doneSets > 0 && doneSets === totalSets;
    return (
      <div className="wk-session" ref={glide}>
        <PlayerHeader name={running?.name} startedAt={startedAt} pausedAt={pausedAt} pausedMs={pausedMs} parts={parts} doneSets={doneSets} totalSets={totalSets}
          volumeKg={volume.kg} bodyReps={volume.bodyweightReps} imperial={!!u.isImperial} on={on} />
        {cardioPanel}
        <Later>{(rest) => (
          <>
            <SortableExercises items={rest ? list : list.slice(0, Math.max(1, list.findIndex((e) => e.id === openEx) + 1))}
              groups={groups} onMove={moveExercise} onToggleLink={toggleSuperset} edges={{ top: 170, bottom: 160 }}
              renderItem={(ex, sort) => <ExerciseCard {...sort} ex={ex} sets={exSets[ex.id] || NONE} open={openEx === ex.id} u={u} suggestion={suggestionByEx[ex.id]} act={on} />} />
            {rest && (
              <div className="wk-addrow" data-glide>
                <button type="button" className="wk-add" onClick={openAdd}><Icon name="plus" size={18} strokeWidth={2.2} />Add exercise</button>
                {cardio.mode !== 'execute' && <button type="button" className="wk-add" onClick={() => setCardioOpen(true)}><Icon name="run" size={18} />Add cardio</button>}
              </div>
            )}
          </>
        )}</Later>
        <div className="wk-endbar">
          <button type="button" className={`${all ? 'btn-primary' : 'btn'} btn-lg btn-block`} onClick={finish} disabled={submitting} data-loading={submitting ? 'true' : undefined}>
            {doneSets === 0 ? 'End session' : 'Finish workout'}
          </button>
        </div>
        {sheets}
      </div>
    );
  }

  // ═══ the recap ═══
  if (mode === 'summary') {
    return (
      <>
        <Suspense fallback={null}>
          <SessionRecap
            result={result}
            /* The question is the only decision on the first screen, and Skip
               is a real answer: it lands on the same recap, minus the estimate. */
            askIntensity={!!result?.workoutId && !intensity && !skipped}
            onPickIntensity={(t) => { window.scrollTo(0, 0); rate(t); }}
            onSkipIntensity={() => { window.scrollTo(0, 0); setSkipped(true); }}
            intensity={intensity} burn={burn} burnLoading={burnLoading} burnSource={burnSource}
            cardioResult={cardio.result} cardioName={activityName} u={u}
            onShareWorkout={() => setSharing({ workoutId: result.workoutId, workoutName: result.name, exercises: result.exerciseList || [] })}
            onShareCommunities={() => setCommunities(result.workoutId)}
            onDone={() => { finishing.current = false; setMode('browse'); setResult(null); cardio.clear(); window.scrollTo(0, 0); }}
          />
        </Suspense>
        {sheets}
      </>
    );
  }

  // ═══ before a session ═══
  const recent = (hist.data?.workouts || NONE).filter((w) => w.id !== workout?.id).slice(0, 4);
  return (
    <div className="wk" ref={glide}>
      <div className="wk-main">
        {cardioPanel}
        {cardio.mode === 'summary' && cardio.result?.items.length > 0 && (
          <section className="card wk-didcardio" data-glide="in" aria-label="Cardio finished">
            <p className="wk-bignum">{cardio.result.totalCalories}<small>kcal</small></p>
            <ol className="wk-lines">
              {cardio.result.items.map((i) => <li key={i.id}><span>{activityName(i.id)}</span><small>{Math.max(1, Math.round(secondsOf(i) / 60))} min, {i.calories} kcal</small></li>)}
            </ol>
            <button type="button" className="btn btn-lg btn-block" onClick={cardio.clear}>Done</button>
          </section>
        )}
        {cardio.mode === 'browse' && cardio.items.length > 0 && (
          <section className="card wk-queue" data-glide="in" aria-label="Cardio, ready to start">
            <ol>
              {cardio.items.map((i) => (
                <li key={i.id} data-glide="in">
                  <span className="wk-pickrow__say"><b>{activityName(i.id)}</b><small>{settingsText(i.params, i.id) || 'Ready'}</small></span>
                  <button type="button" className="wk-plus is-quiet" aria-label={`Remove ${activityName(i.id)}`} onClick={() => cardio.remove(i.id)}><Glyph name="close" size={18} /></button>
                </li>
              ))}
            </ol>
            <button type="button" className="btn-primary btn-lg btn-block" onClick={cardio.start}><Icon name="play" size={18} className="wk-solid" />Start cardio</button>
          </section>
        )}
        <Stage workout={workout} meta={session.meta} focus={session.focus || NONE} suggestions={session.suggestions || NONE} program={week.data?.program?.name} next={nextThisWeek(days)} on={stageOn} />
        <Tools tools={tools} locked={locked} />
        {workout && <PlanList exercises={planned} groups={plannedGroups} equipMap={equipMap} suggestionByEx={suggestionByEx} u={u} />}
      </div>
      <div className="wk-side">
        <Week days={days} onPick={pickDay} />
        {later && recent.length > 0 && (
          <section className="wk-part" data-glide aria-labelledby="wk-recent-h">
            <h2 id="wk-recent-h" className="wk-h">Recent sessions<button type="button" onClick={() => nav('/app/client/history')}>See all</button></h2>
            <div className="card cl-list">
              {recent.map((w) => <SessionRow key={w.id} w={w} onOpen={() => nav(`/app/client/day/${w.scheduled_date}`)} />)}
            </div>
          </section>
        )}
      </div>
      {sheets}
    </div>
  );
}
