// ============================================================
// TRAINING FOR THE PROGRESS SCREEN -- worked out from the sets a member
// actually did.
//
// A workout_logs row is a SUMMARY of one exercise in one session: its
// `weight` is the heaviest set's and its `reps` the longest set's, which are
// often two different sets. Multiplying them (weight x reps x sets) invents
// work: 60x12, 80x8 and 100x4 is 1,760 kg, and the summary row says 3,600.
// The same goes for an estimated max of "100 kg x 12". So everything here
// reads exercise_set_logs, and falls back to the summary only for old rows
// that never had sets recorded.
// ============================================================
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };
export const round = (v, d = 1) => (v == null ? null : Math.round(v * 10 ** d) / 10 ** d);
const day = (v) => String(v).slice(0, 10);

/** Epley, the formula services/personalRecords.js uses. */
const epley = (weight, reps) => weight * (1 + reps / 30);

// A DAY COUNTS AS TRAINED when either floor is cleared: 3 sets, or 8 minutes.
// Real data holds 32-second "workouts" with one set in them; counting those
// would make a streak measure how often the app was opened.
const MIN_SETS = 3;
const MIN_SECONDS = 8 * 60;
// Ten minutes of cardio is a training day; less is a walk to the shops.
const MIN_CARDIO_SECONDS = 600;
// A session left running overnight is not a 16-hour workout.
const MAX_SESSION_SECONDS = 6 * 3600;

const HELD_OR_TIMED = new Set(['time', 'distance_time']);

/** One entry per exercise per session, all time, oldest first. */
export async function loadExerciseLogs(db, clientId, { exerciseId = null } = {}) {
  const only = exerciseId ? ' AND exercise_id = ?' : '';
  const args = exerciseId ? [clientId, exerciseId] : [clientId];
  const [logs, totals, bests] = await Promise.all([
    db.q(`SELECT wl.id, wl.workout_id, wl.exercise_id, wl.date, wl.sets_done, wl.reps, wl.weight,
                 el.name AS exercise_name, el.primary_muscle, el.tracking_type
            FROM workout_logs wl LEFT JOIN exercise_library el ON el.id = wl.exercise_id
           WHERE wl.client_id = ?${only.replace('exercise_id', 'wl.exercise_id')} ORDER BY wl.date, wl.created_at`, args),
    db.q(`SELECT workout_log_id,
                 SUM(CASE WHEN completed = 1 THEN 1 ELSE 0 END) AS sets,
                 SUM(CASE WHEN completed = 1 THEN COALESCE(actual_reps, 0) ELSE 0 END) AS reps,
                 SUM(CASE WHEN completed = 1 THEN COALESCE(actual_weight, 0) * COALESCE(actual_reps, 0) ELSE 0 END) AS volume,
                 MAX(CASE WHEN completed = 1 THEN actual_weight END) AS top_weight,
                 MAX(CASE WHEN completed = 1 THEN actual_reps END) AS top_reps
            FROM exercise_set_logs WHERE client_id = ?${only} GROUP BY workout_log_id`, args),
    // The set worth the highest estimated max, whole: its own weight and reps.
    db.q(`SELECT workout_log_id, actual_weight, actual_reps FROM (
            SELECT workout_log_id, actual_weight, actual_reps,
                   ROW_NUMBER() OVER (PARTITION BY workout_log_id
                     ORDER BY actual_weight * (1 + actual_reps / 30.0) DESC, actual_weight DESC) AS rn
              FROM exercise_set_logs
             WHERE client_id = ?${only} AND completed = 1 AND actual_weight > 0 AND actual_reps > 0) ranked
           WHERE rn = 1`, args),
  ]);
  const totalBy = new Map(totals.map((t) => [t.workout_log_id, t]));
  const bestBy = new Map(bests.map((b) => [b.workout_log_id, b]));

  return logs.map((l) => {
    const t = totalBy.get(l.id);
    const b = bestBy.get(l.id);
    const weight = num(l.weight); const reps = num(l.reps);
    const set = t
      ? (b ? { weight: num(b.actual_weight), reps: num(b.actual_reps) } : null)
      : (weight > 0 && reps > 0 ? { weight, reps } : null);
    return {
      date: day(l.date),
      workoutId: l.workout_id,
      exerciseId: l.exercise_id,
      exercise: l.exercise_name || 'Exercise',
      muscle: l.primary_muscle || null,
      timed: HELD_OR_TIMED.has(l.tracking_type),
      sets: t ? num(t.sets) : num(l.sets_done),
      reps: t ? num(t.reps) : reps * num(l.sets_done),
      volume: t ? num(t.volume) : weight * reps * num(l.sets_done),
      topWeight: t ? num(t.top_weight) : weight,
      topReps: t ? num(t.top_reps) : reps,
      best: set && { ...set, e1rm: epley(set.weight, set.reps) },
    };
  });
}

/** Every day with training on it, all time, oldest first. */
export async function loadTrainingDays(db, clientId, logs) {
  const [workouts, cardio] = await Promise.all([
    db.q(`SELECT id, started_at, completed_at, duration_min FROM workouts
           WHERE client_id = ? AND completed_at IS NOT NULL`, [clientId]),
    db.q('SELECT date, duration_sec FROM cardio_sessions WHERE client_id = ?', [clientId]),
  ]);
  const byDate = new Map();
  const at = (date) => {
    if (!byDate.has(date)) byDate.set(date, { date, sets: 0, reps: 0, volume: 0, seconds: 0, cardioSeconds: 0 });
    return byDate.get(date);
  };
  const dateOfWorkout = new Map();
  for (const l of logs) {
    const d = at(l.date);
    d.sets += l.sets; d.reps += l.reps; d.volume += l.volume;
    if (l.workoutId) dateOfWorkout.set(l.workoutId, l.date);
  }
  let hourLong = 0;
  for (const w of workouts) {
    // The day it was DONE; scheduled_date is only the day it was planned for.
    const date = dateOfWorkout.get(w.id);
    if (!date) continue;
    // duration_min leaves out pauses, so it wins over the clock times.
    const sec = w.duration_min != null ? num(w.duration_min) * 60 : (Date.parse(w.completed_at) - Date.parse(w.started_at)) / 1000;
    if (!(sec > 0 && sec <= MAX_SESSION_SECONDS)) continue;
    at(date).seconds += sec;
    if (sec >= 3600) hourLong += 1;
  }
  for (const c of cardio) {
    at(day(c.date)).cardioSeconds += num(c.duration_sec);
    if (num(c.duration_sec) >= 3600) hourLong += 1;
  }

  const days = [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1)).map((d) => ({
    date: d.date, volume: round(d.volume, 0), sets: Math.round(d.sets), reps: Math.round(d.reps),
    minutes: Math.round((d.seconds + d.cardioSeconds) / 60),
    trained: d.sets >= MIN_SETS || (d.sets > 0 && d.seconds >= MIN_SECONDS) || d.cardioSeconds >= MIN_CARDIO_SECONDS,
  }));
  // One per workout, plus one per day of sets logged outside any workout.
  const sessions = new Set(logs.map((l) => l.workoutId || l.date)).size + cardio.filter((c) => num(c.duration_sec) >= MIN_CARDIO_SECONDS).length;
  return { days, sessions, hourLong };
}

export const within = (rows, from, to) => rows.filter((r) => r.date >= from && r.date <= to);

export function summarizeTraining(days) {
  const sum = (k) => days.reduce((s, d) => s + d[k], 0);
  return { trained: days.filter((d) => d.trained).length, sets: sum('sets'), reps: sum('reps'), volume: sum('volume'), minutes: sum('minutes') };
}

/** Sets per muscle, most first. */
export function musclesOf(logs) {
  const by = new Map();
  for (const l of logs) if (l.muscle && l.sets) by.set(l.muscle, (by.get(l.muscle) || 0) + l.sets);
  return [...by].map(([muscle, sets]) => ({ muscle, sets: Math.round(sets) })).sort((a, b) => b.sets - a.sets);
}

/** Sessions of one exercise, one per day: the best set of the day. */
function sessionsOf(logs, kind) {
  const by = new Map();
  for (const l of logs) {
    const value = kind === 'weight' ? l.best?.e1rm : l.topReps;
    if (!value) continue;
    const set = kind === 'weight' ? { weight: l.best.weight, reps: l.best.reps } : { weight: null, reps: l.topReps };
    const s = by.get(l.date) || { date: l.date, value: 0, sets: 0, volume: 0, topWeight: 0 };
    if (value > s.value) Object.assign(s, { value, ...set });
    s.sets += l.sets; s.volume += l.volume; s.topWeight = Math.max(s.topWeight, l.topWeight);
    by.set(l.date, s);
  }
  // NEW BEST: heavier than ever before, or a set worth a higher estimated
  // max. The first time an exercise is done beats nothing, so it is not one.
  let bestValue = null; let bestWeight = null;
  return [...by.values()].sort((a, b) => (a.date < b.date ? -1 : 1)).map((s) => {
    const newBest = bestValue != null && (s.value > bestValue + 1e-6 || (kind === 'weight' && s.topWeight > bestWeight + 1e-6));
    bestValue = Math.max(bestValue ?? 0, s.value); bestWeight = Math.max(bestWeight ?? 0, s.topWeight);
    return { ...s, newBest };
  });
}

const top = (list) => list.reduce((m, s) => (s.value >= m.value ? s : m));
const setOf = (s) => ({ date: s.date, weight: s.weight, reps: s.reps, value: round(s.value, 1) });

/** At most `n` values, evenly picked, always with the first and the last. */
const thin = (list, n) => (list.length <= n ? list : Array.from({ length: n }, (_, i) => list[Math.round((i / (n - 1)) * (list.length - 1))]));

/**
 * EVERY LIFT: its best set lately against its best set before the period.
 *
 * "Lately" is the best of the last three sessions, not simply the last one:
 * a planned light day is not lost strength. Exercises done without weight
 * are followed by reps; held and timed ones are left out ("45 reps" of
 * plank). `change` is null when there is nothing earlier to compare with.
 */
export function buildLifts(logs, since) {
  const by = new Map();
  for (const l of logs) {
    if (!l.exerciseId || l.timed) continue;
    if (!by.has(l.exerciseId)) by.set(l.exerciseId, []);
    by.get(l.exerciseId).push(l);
  }
  const lifts = [];
  const newBests = [];
  for (const [exerciseId, rows] of by) {
    const kind = rows.some((r) => r.best) ? 'weight' : 'reps';
    const sessions = sessionsOf(rows, kind);
    if (!sessions.length) continue;
    const { exercise, muscle } = rows[rows.length - 1];
    const before = sessions.filter((s) => s.date < since);
    const during = sessions.slice(before.length);
    const now = top(sessions.slice(-3));
    const from = !during.length ? null : before.length ? top(before.slice(-3)) : during.length > 1 ? during[0] : null;
    for (const s of sessions) if (s.newBest) newBests.push({ date: s.date, exerciseId, exercise, weight: s.weight, reps: s.reps });
    lifts.push({
      exerciseId, exercise, muscle, kind,
      sessions: during.length, lastDate: sessions[sessions.length - 1].date,
      now: setOf(now), from: from && setOf(from), best: setOf(top(sessions)),
      change: from ? round(((now.value - from.value) / from.value) * 100, 1) : null,
      spark: thin([...before.slice(-1), ...during], 24).map((s) => round(s.value, 1)),
      newBest: during.some((s) => s.newBest),
    });
  }
  lifts.sort((a, b) => (b.change ?? -Infinity) - (a.change ?? -Infinity) || b.lastDate.localeCompare(a.lastDate) || b.sessions - a.sessions);
  newBests.sort((a, b) => b.date.localeCompare(a.date));
  return { lifts, newBests };
}

/** One exercise, session by session, for its own page. */
export async function exerciseHistory(db, { clientId, exerciseId }) {
  const logs = await loadExerciseLogs(db, clientId, { exerciseId });
  const kind = logs.some((l) => l.best) ? 'weight' : 'reps';
  return sessionsOf(logs, kind).map((s) => ({
    date: s.date, weight: s.weight, reps: s.reps, sets: Math.round(s.sets),
    est1rm: kind === 'weight' ? round(s.value, 1) : null,
    topWeight: kind === 'weight' ? s.topWeight : null,
    volume: round(s.volume, 0),
    isPr: s.newBest,
  }));
}
