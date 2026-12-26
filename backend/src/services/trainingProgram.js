// ============================================================
// TRAINING PROGRAM — program → training day → template → workout
// A client's active program maps days of the week to workout
// templates. `ensureTodayWorkout` materializes the day's template
// into a `workouts` row (with copied exercises) the first time it
// is viewed, so completion/history/progressive-overload flows work
// exactly as they do for trainer-assigned workouts.
// ============================================================
import { id, now } from '../ids.js';
import { dayKey, shiftDayKey, weekDay, plannerDay, getOrgTz } from '../utils/time.js';
import { suggestNextTarget } from './progressiveOverload.js';
import { requiredItems, parseAvailable, suggestAlternatives } from './equipment.js';
import { estimateWorkoutCalories, buildWorkoutCalorieInput, resolveBodyWeight, completedSetCount, mlCanonicalExerciseId } from './intelligence/calorieModel.js';

export async function getActiveProgram(db, clientId) {
  return db.q1(
    `SELECT * FROM training_programs WHERE client_id = ? AND active = 1 ORDER BY created_at DESC LIMIT 1`,
    [clientId]);
}

export async function getProgramDays(db, programId) {
  return db.q('SELECT * FROM training_days WHERE program_id = ? ORDER BY day_of_week, position', [programId]);
}

// Materialize a template (or inline day) into a real scheduled workout.
export async function materializeWorkout(db, { orgId, clientId, trainerId, templateId, name, dayLabel, scheduledDate }) {
  const wId = id('wko');
  await db.run(
    `INSERT INTO workouts (id, org_id, template_id, client_id, trainer_id, name, day_label, scheduled_date, status, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'assigned', ?)`,
    [wId, orgId, templateId || null, clientId, trainerId || null, name, dayLabel, scheduledDate, now()]);
  const tmplExs = templateId
    ? await db.q('SELECT * FROM workout_exercises WHERE template_id = ? ORDER BY position', [templateId])
    : [];
  for (const ex of tmplExs) {
    await db.run(
      `INSERT INTO workout_exercises (id, workout_id, template_id, exercise_id, position, name, sets, reps, weight, rest_sec, tempo, notes, superset_group)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id('wxe'), wId, ex.exercise_id, ex.position, ex.name, ex.sets, ex.reps, ex.weight,
       ex.rest_sec, ex.tempo || null, ex.notes || null, ex.superset_group || null]);
  }
  return db.q1('SELECT * FROM workouts WHERE id = ?', [wId]);
}

/**
 * A member's saved workout (client_workouts) becomes a real session for
 * one day. Same row shape as POST /me/workouts -- source 'client_custom'
 * -- so it can be replaced by the builder and deleted by its owner.
 *
 * Any other un-started, un-logged client-built session for that day is
 * replaced: a day holds one plan of the member's own, the latest one.
 */
export async function materializeClientWorkout(db, { client, workoutId, scheduledDate }) {
  const cw = await db.q1('SELECT * FROM client_workouts WHERE id = ? AND client_id = ?', [workoutId, client.id]);
  if (!cw) return null;
  const exs = await db.q('SELECT * FROM client_workout_exercises WHERE workout_id = ? ORDER BY position', [cw.id]);
  if (!exs.length) return null;
  const wId = id('wko');
  const createdAt = now();
  await db.run(
    `INSERT INTO workouts (id, org_id, client_id, name, day_label, scheduled_date, status, source, created_at)
     VALUES (?, ?, ?, ?, ?, ?, 'assigned', 'client_custom', ?)`,
    [wId, client.org_id, client.id, String(cw.name).slice(0, 80), String(cw.name).slice(0, 40), scheduledDate, createdAt]);
  for (const [i, ex] of exs.entries()) {
    await db.run(
      `INSERT INTO workout_exercises (id, workout_id, template_id, exercise_id, position, name, sets, reps, weight, rest_sec, tempo, notes, superset_group)
       VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id('wxe'), wId, ex.exercise_id, i, ex.name, ex.sets, ex.reps, ex.weight,
       ex.rest_sec, ex.tempo || null, ex.notes || null, ex.superset_group || null]);
  }
  // Only OLDER rows go. Two requests materializing the same day at once
  // (two tabs, Home and Workout loading together) would otherwise each
  // delete the other's row and leave none; ordering on (created_at, id)
  // makes both agree on one survivor.
  await db.run(
    `DELETE FROM workouts WHERE client_id = ? AND source = 'client_custom' AND status = 'assigned' AND scheduled_date = ? AND id != ?
       AND (created_at < ? OR (created_at = ? AND id < ?))
       AND started_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM workout_logs wl WHERE wl.workout_id = workouts.id)`,
    [client.id, scheduledDate, wId, createdAt, createdAt, wId]);
  // The survivor, which is this row unless a racing request won.
  return (await db.q1('SELECT * FROM workouts WHERE id = ?', [wId]))
    || db.q1(`SELECT * FROM workouts WHERE client_id = ? AND scheduled_date = ? AND status = 'assigned' ORDER BY created_at DESC, id DESC LIMIT 1`,
      [client.id, scheduledDate]);
}

/** Make `days` (0=Monday..6=Sunday) exactly the days a saved workout
 *  repeats on. Its other days are cleared; a listed day another workout
 *  held is taken over, since the schedule holds one workout per day. */
export async function setClientWorkoutDays(tx, clientId, workoutId, days) {
  const want = [...new Set((days || []).map(Number).filter((d) => Number.isInteger(d) && d >= 0 && d <= 6))];
  await tx.run('DELETE FROM client_workout_schedule WHERE client_id = ? AND workout_id = ?', [clientId, workoutId]);
  for (const dow of want) {
    await tx.run('DELETE FROM client_workout_schedule WHERE client_id = ? AND day_of_week = ?', [clientId, dow]);
    await tx.run('INSERT INTO client_workout_schedule (client_id, day_of_week, workout_id) VALUES (?,?,?)', [clientId, dow, workoutId]);
  }
  return want;
}

/** Is a session already under way today? Nothing should replace it. */
export async function sessionInProgress(db, clientId, day) {
  return !!(await db.q1(
    `SELECT id FROM workouts WHERE client_id = ? AND scheduled_date = ? AND status = 'assigned' AND started_at IS NOT NULL LIMIT 1`,
    [clientId, day]));
}

/**
 * A saved workout becomes today's session now -- the builder's "today"
 * and a shared workout's "Do it today". Never over a session already
 * under way: that returns { today_skipped: 'in_progress' }.
 */
export async function scheduleSavedWorkoutToday(db, client, workoutId, tz) {
  const orgTz = tz || await getOrgTz(db, client.org_id);
  const today = dayKey(new Date(), orgTz);
  if (await sessionInProgress(db, client.id, today)) return { today_workout_id: null, today_skipped: 'in_progress' };
  const w = await materializeClientWorkout(db, { client, workoutId, scheduledDate: today });
  return { today_workout_id: w?.id || null };
}

/**
 * Resolve "today's session" for a client:
 *   1. a workout still to do, scheduled for today (newest first)
 *   2. one already finished today -- the page then reads "Done today"
 *   3. the coach's program day for today (materialized)
 *   4. the member's own weekly schedule for today (materialized)
 *   5. nothing: a rest day
 *
 * THERE IS NO "ANY DAY" FALLBACK ANY MORE. Step 5 used to return the most
 * recent pending workout from ANY date, so a workout a member built on
 * Monday and did not finish was Tuesday's, Wednesday's and every day's
 * after, until it was done -- reported as "after building a workout it
 * always shows that workout only". A coach's assignment is dated (today
 * by default, in the gym's timezone), so it still appears on its day.
 *
 * Step 2 matters for the same reason: with nothing pending today, a
 * finished session used to fall through to the program and be
 * materialized again, so the page offered the workout just done.
 */
export async function ensureTodayWorkout(db, clientId, tz) {
  const client = await db.q1('SELECT * FROM clients WHERE id = ?', [clientId]);
  if (!client) return null;
  const orgTz = tz || await getOrgTz(db, client.org_id);
  const d = dayKey(new Date(), orgTz);
  // created_at DESC is a deliberate tiebreaker: two rows on one day must
  // resolve to the same one for every caller, or Home and the Workout
  // page disagree about which session is today's (seen live).
  let w = await db.q1(
    `SELECT * FROM workouts WHERE client_id = ? AND scheduled_date = ? AND status = 'assigned' ORDER BY created_at DESC, id DESC LIMIT 1`,
    [clientId, d]);
  if (w) return w;

  w = await db.q1(
    `SELECT * FROM workouts WHERE client_id = ? AND scheduled_date = ? AND status = 'completed' ORDER BY completed_at DESC, created_at DESC LIMIT 1`,
    [clientId, d]);
  if (w) return w;

  const prog = await getActiveProgram(db, clientId);
  if (prog) {
    const day = await db.q1('SELECT * FROM training_days WHERE program_id = ? AND day_of_week = ?', [prog.id, weekDay(d)]);
    if (day && day.template_id) {
      w = await materializeWorkout(db, {
        orgId: client.org_id, clientId: client.id, trainerId: prog.trainer_id || null,
        templateId: day.template_id, name: day.name, dayLabel: day.name, scheduledDate: d
      });
      // dedupe racing materializations (two tabs / parallel /me calls):
      // remove other un-logged 'assigned' rows for the same client + day
      await db.run(
        `DELETE FROM workouts WHERE client_id = ? AND scheduled_date = ? AND status = 'assigned' AND id != ?
           AND NOT EXISTS (SELECT 1 FROM workout_logs wl WHERE wl.workout_id = workouts.id)`,
        [clientId, d, w.id]);
      return w;
    }
  }

  const mine = await db.q1('SELECT workout_id FROM client_workout_schedule WHERE client_id = ? AND day_of_week = ?', [clientId, plannerDay(d)]);
  if (mine?.workout_id) {
    w = await materializeClientWorkout(db, { client, workoutId: mine.workout_id, scheduledDate: d });
    if (w) return w;
  }
  return null;
}

/** Which muscles a session trains, most-trained first. */
function muscleFocus(exercises) {
  const dist = new Map();
  for (const ex of exercises) {
    if (!ex.primary_muscle) continue;
    dist.set(ex.primary_muscle, (dist.get(ex.primary_muscle) || 0) + 1);
  }
  return [...dist.entries()]
    .map(([muscle, count]) => ({ muscle, count }))
    .sort((a, b) => b.count - a.count);
}

const plannedSets = (exercises) => exercises.reduce((s, e) => s + (e.sets || 0), 0);
const plannedMinutes = (exercises) => Math.max(15, Math.round(plannedSets(exercises) * (1.6 + (exercises[0]?.rest_sec || 90) / 60)));

/** What is planned for a day, in ensureTodayWorkout's order: the coach's
 *  program, then the member's own schedule. `from` is where its exercises
 *  are: table, column, id. */
function plannedOn(date, days, mine) {
  const coach = days.find((d) => d.day_of_week === weekDay(date) && d.template_id);
  if (coach) return { name: coach.name, from: ['workout_exercises', 'template_id', coach.template_id] };
  const saved = mine.find((s) => Number(s.day_of_week) === plannerDay(date));
  return saved ? { name: saved.name, from: ['client_workout_exercises', 'workout_id', saved.id] } : null;
}
const ownSchedule = (db, clientId) => db.q(
  `SELECT s.day_of_week, w.id, w.name FROM client_workout_schedule s
     JOIN client_workouts w ON w.id = s.workout_id
    WHERE s.client_id = ?`, [clientId]);

/**
 * This calendar week, Monday to Sunday: what was done, what is planned and
 * what each day trains. It only reads.
 *
 *   done     a finished session
 *   missed   a session that was there and was not finished
 *   today    today's session, not finished yet
 *   planned  a day still to come
 *   rest     nothing planned; on a day gone by, nothing recorded
 *
 * A past day without a session of its own is never called missed: the plan
 * may be newer than the day.
 */
export async function weekGlance(db, client, tz) {
  const today = dayKey(new Date(), tz || await getOrgTz(db, client.org_id));
  const monday = shiftDayKey(today, -plannerDay(today));
  const [rows, prog, mine] = await Promise.all([
    db.q(
      `SELECT id, name, status, scheduled_date, duration_min FROM workouts
        WHERE client_id = ? AND status != 'draft' AND scheduled_date >= ? AND scheduled_date <= ?
        ORDER BY created_at DESC, id DESC`,
      [client.id, monday, shiftDayKey(monday, 6)]),
    getActiveProgram(db, client.id),
    ownSchedule(db, client.id)
  ]);
  const days = prog ? await getProgramDays(db, prog.id) : [];

  const week = Array.from({ length: 7 }, (_, i) => {
    const date = shiftDayKey(monday, i);
    const here = rows.filter((w) => String(w.scheduled_date).slice(0, 10) === date);
    const done = here.find((w) => w.status === 'completed');
    const open = here.find((w) => w.status === 'assigned');
    // Today's unfinished session comes before one already done today.
    const w = (date === today && open) || done || open || here[0];
    if (w) {
      const status = w.status === 'completed' ? 'done' : date < today ? 'missed' : date === today ? 'today' : 'planned';
      return { date, status, name: w.name, minutes: w.duration_min, from: ['workout_exercises', 'workout_id', w.id] };
    }
    const plan = date < today ? null : plannedOn(date, days, mine);
    return plan ? { date, status: date === today ? 'today' : 'planned', ...plan } : { date, status: 'rest', name: null };
  });

  // Every day's exercises in at most three reads, one for each place they live.
  const sources = new Map();
  for (const { from } of week) {
    if (!from) continue;
    const key = `${from[0]}.${from[1]}`;
    if (!sources.has(key)) sources.set(key, { table: from[0], column: from[1], ids: new Set() });
    sources.get(key).ids.add(from[2]);
  }
  const found = new Map();
  await Promise.all([...sources.values()].map(async ({ table, column, ids }) => {
    const list = await db.q(
      `SELECT x.${column} AS owner, x.sets, x.rest_sec, el.primary_muscle
         FROM ${table} x LEFT JOIN exercise_library el ON el.id = x.exercise_id
        WHERE x.${column} IN (${[...ids].map(() => '?').join(',')}) ORDER BY x.position`, [...ids]);
    for (const x of list) {
      const key = `${table}.${column}.${x.owner}`;
      if (!found.has(key)) found.set(key, []);
      found.get(key).push(x);
    }
  }));

  return {
    today,
    week: week.map(({ from, minutes, ...day }) => {
      const exercises = from ? found.get(from.join('.')) || [] : [];
      // A plan with nothing in it is not a session.
      if (!exercises.length && day.status !== 'done' && day.status !== 'missed') return { date: day.date, status: 'rest', name: null };
      return {
        ...day, focus: muscleFocus(exercises), exerciseCount: exercises.length,
        minutes: day.status === 'done' ? (minutes ? Math.round(minutes) : null) : exercises.length ? plannedMinutes(exercises) : null
      };
    })
  };
}

/**
 * The next session after today, within a week: what a rest day shows.
 *
 * Each day is resolved in ensureTodayWorkout's order (a dated workout, then
 * the coach's program, then the member's own schedule), so what is announced
 * is what will be there. It only reads: the session is still created on its
 * day. A day whose workout has no exercises is passed over.
 */
export async function nextSession(db, client, tz) {
  const today = dayKey(new Date(), tz || await getOrgTz(db, client.org_id));
  const [dated, prog, mine] = await Promise.all([
    db.q(
      `SELECT id, name, scheduled_date FROM workouts
        WHERE client_id = ? AND status = 'assigned' AND scheduled_date > ? AND scheduled_date <= ?
        ORDER BY scheduled_date, created_at DESC, id DESC`,
      [client.id, today, shiftDayKey(today, 7)]),
    getActiveProgram(db, client.id),
    ownSchedule(db, client.id)
  ]);
  const days = prog ? await getProgramDays(db, prog.id) : [];
  const exercisesOf = (table, column, ownerId) => db.q(
    `SELECT x.sets, x.rest_sec, el.primary_muscle
       FROM ${table} x LEFT JOIN exercise_library el ON el.id = x.exercise_id
      WHERE x.${column} = ? ORDER BY x.position`, [ownerId]);

  for (let inDays = 1; inDays <= 7; inDays++) {
    const date = shiftDayKey(today, inDays);
    const own = dated.find((w) => String(w.scheduled_date).slice(0, 10) === date);
    const pick = own ? { name: own.name, from: ['workout_exercises', 'workout_id', own.id] } : plannedOn(date, days, mine);
    const exercises = pick ? await exercisesOf(...pick.from) : [];
    if (!exercises.length) continue;
    return {
      name: pick.name, date, inDays,
      focus: muscleFocus(exercises),
      meta: { exerciseCount: exercises.length, estMinutes: plannedMinutes(exercises) }
    };
  }
  return null;
}

// Full "today's session" bundle used by the client portal:
// workout + exercises + muscle distribution + session meta + per-exercise next targets.
export async function todaySession(db, clientId, tz) {
  const w = await ensureTodayWorkout(db, clientId, tz);
  if (!w) return null;
  const exercises = await db.q(
    `SELECT we.*, el.primary_muscle, el.secondary_muscles, el.equipment, el.ex_type, el.movement, el.difficulty, el.cues, el.animation_key, el.is_global
       FROM workout_exercises we
       LEFT JOIN exercise_library el ON el.id = we.exercise_id
      WHERE we.workout_id = ? ORDER BY we.position`, [w.id]);

  const focus = muscleFocus(exercises);
  const totalSets = plannedSets(exercises);
  const estMinutes = plannedMinutes(exercises);

  // Calorie estimate — single choke point: the calorieModel service.
  //   completed -> PERSISTED estimate computed from ACTUAL set logs at
  //                completion time (authoritative, never recomputed here)
  //   pending   -> clearly-labelled PREVIEW from planned exercises; it is
  //                never persisted and never treated as actual workload
  let calorie = null;
  if (w.status === 'completed' && w.estimated_active_kcal != null) {
    calorie = {
      schema_version: w.schema_version,
      estimated_active_kcal: w.estimated_active_kcal,
      lower_kcal: w.lower_kcal,
      upper_kcal: w.upper_kcal,
      model_version: w.model_version,
      provider: w.calorie_provider,
      source: 'persisted',
      estimated_at: w.calorie_estimated_at
    };
  } else {
    const client = await db.q1('SELECT age, sex, height_cm FROM clients WHERE id = ?', [clientId]);
    const bodyWeightKg = await resolveBodyWeight(db, clientId, w.scheduled_date || undefined);
    const previewInput = buildWorkoutCalorieInput({
      client,
      workout: w,
      exercises: exercises.map((e) => ({
        id: e.id, exercise_id: e.exercise_id, name: e.name, ex_type: e.ex_type, movement: e.movement,
        equipment: e.equipment, primary_muscle: e.primary_muscle,
        library: { ex_type: e.ex_type, movement: e.movement, equipment: e.equipment, primary_muscle: e.primary_muscle }
      })),
      setsByExercise: Object.fromEntries(exercises.map((e) => [e.id,
        Array.from({ length: e.sets || 0 }, (_, i) => ({
          set_number: i + 1, actual_reps: parseFloat(e.reps) || 0, actual_weight: parseFloat(e.weight) || 0, completed: 1
        }))])),
      durationSeconds: estMinutes * 60,
      bodyWeightKg
    });
    // Exercise-ID canonicalization for the ml provider only (Phase 3B
    // Step 3) — built from the SAME already-fetched rows; never trusts a
    // custom (non-global) exercise's animation_key.
    const mlExerciseCanonical = {};
    for (const e of exercises) {
      if (!e.exercise_id) continue;
      const token = mlCanonicalExerciseId({ animationKey: e.animation_key, isGlobal: e.is_global });
      if (token) mlExerciseCanonical[e.exercise_id] = token;
    }
    const previewCalorie = await estimateWorkoutCalories(previewInput, { mlExerciseCanonical, db, stage: 'preview' });
    calorie = {
      ...previewCalorie,
      source: 'preview',
      completedSets: completedSetCount(previewInput)
    };
  }
  const estKcal = calorie?.estimated_active_kcal ?? null;

  // progressive-overload next targets for exercises with history
  const suggestions = [];
  // One read per exercise, sent together; pushed in the workout's own order.
  const targets = await Promise.all(exercises.map((ex) => (ex.exercise_id
    ? suggestNextTarget(db, clientId, ex.exercise_id, { prescribedReps: parseInt(ex.reps) || null })
    : null)));
  for (const [i, ex] of exercises.entries()) {
    const s = targets[i];
    if (s) suggestions.push({ exercise_id: ex.id, library_id: ex.exercise_id, current: s.current, suggested: s.suggested, rationale: s.rationale, increment: s.increment });
  }

  // equipment availability + alternatives (client profile aware)
  const profile = await db.q1('SELECT equipment FROM client_profiles WHERE client_id = ?', [clientId]);
  const available = parseAvailable(profile?.equipment);
  const equipment = [];
  for (const ex of exercises) {
    const need = requiredItems(ex.equipment);
    const missing = need.filter(i => !available.has(i));
    const alternatives = missing.length && ex.exercise_id
      ? await suggestAlternatives(db, { id: ex.exercise_id, primary_muscle: ex.primary_muscle, equipment: ex.equipment, difficulty: ex.difficulty, movement: ex.movement }, profile?.equipment)
      : [];
    equipment.push({ exercise_id: ex.id, name: ex.name, required: need, missing, ok: missing.length === 0, alternatives });
  }

  return {
    workout: { ...w, exercises },
    focus,
    meta: { totalSets, estMinutes, estKcal, calorie, exerciseCount: exercises.length, doneCount: exercises.filter(e => e.done).length },
    suggestions,
    equipment
  };
}
