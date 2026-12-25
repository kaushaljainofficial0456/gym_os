// ============================================================
// PERSONAL RECORDS — computed only from COMPLETED sets with real
// weight/reps. Tracks heaviest weight, best reps at that weight,
// estimated 1RM (Epley: w * (1 + reps/30)) and best set volume.
// Recommendations are labelled as estimates, not guarantees.
// ============================================================
import { id, now } from '../ids.js';

export const PR_TYPES = [
  { type: 'heaviest_weight', label: 'Heaviest weight' },
  { type: 'best_reps', label: 'Most reps at weight' },
  { type: 'est_1rm', label: 'Estimated 1RM' },
  { type: 'best_volume', label: 'Best set volume' }
];

const EPS = 1e-9;

// sets: [{ actual_weight, actual_reps, completed }] — only completed count.
export function computePRCandidates(sets) {
  const done = (sets || []).filter(s => s.completed !== 0 && s.completed !== false && Number(s.actual_weight) > 0 && Number(s.actual_reps) >= 1);
  if (!done.length) return null;
  let heaviest = { w: 0, r: 0 };
  for (const s of done) {
    const w = Number(s.actual_weight), r = Number(s.actual_reps);
    if (w > heaviest.w) heaviest = { w, r };
    else if (w === heaviest.w && r > heaviest.r) heaviest = { w, r };
  }
  // The set the figure came from, which is often not the heaviest one.
  let strongest = { v: 0, w: 0, r: 0 };
  for (const s of done) {
    const w = Number(s.actual_weight), r = Number(s.actual_reps), v = w * (1 + r / 30);
    if (v > strongest.v) strongest = { v, w, r };
  }
  const bestVolume = Math.max(...done.map(s => Number(s.actual_weight) * Number(s.actual_reps)));
  return {
    heaviest_weight: { value: heaviest.w, weight: heaviest.w, reps: heaviest.r },
    best_reps: { value: heaviest.r, weight: heaviest.w, reps: heaviest.r },
    est_1rm: { value: round2(strongest.v), weight: strongest.w, reps: strongest.r },
    best_volume: { value: round2(bestVolume), weight: null, reps: null }
  };
}

/**
 * The sets logged for one exercise, with the day each was done.
 *
 * From exercise_set_logs, because a workout_logs row holds the heaviest
 * set's weight beside the longest set's reps -- 100 kg and 12 reps out of
 * 60x12 and 100x4 -- and reading those as one set credits a lift that never
 * happened. The summary row stands in only where no sets were recorded.
 */
async function loggedSets(db, clientId, exerciseId, beforeDate = null) {
  const args = beforeDate ? [clientId, exerciseId, beforeDate] : [clientId, exerciseId];
  const until = beforeDate ? ' AND wl.date < ?' : '';
  const [sets, bare] = await Promise.all([
    db.q(`SELECT wl.date, s.actual_weight, s.actual_reps, s.completed
            FROM exercise_set_logs s JOIN workout_logs wl ON wl.id = s.workout_log_id
           WHERE wl.client_id = ? AND wl.exercise_id = ?${until} ORDER BY wl.date`, args),
    db.q(`SELECT wl.date, wl.weight AS actual_weight, wl.reps AS actual_reps, 1 AS completed
            FROM workout_logs wl
           WHERE wl.client_id = ? AND wl.exercise_id = ?${until}
             AND NOT EXISTS (SELECT 1 FROM exercise_set_logs s WHERE s.workout_log_id = wl.id)
           ORDER BY wl.date`, args),
  ]);
  return [...sets, ...bare].sort((a, b) => String(a.date).localeCompare(String(b.date)));
}

// Baseline from existing workout history (used when no PR rows exist yet,
// so pre-existing performance isn't ignored on first evaluation).
async function historyBaseline(db, clientId, exerciseId, beforeDate) {
  return computePRCandidates(await loggedSets(db, clientId, exerciseId, beforeDate)) || {};
}

// Returns new PRs: [{ type, label, value, previous, weight, reps, date }]
export async function evaluatePRs(db, clientId, exerciseId, sets, date) {
  const candidates = computePRCandidates(sets);
  if (!candidates) return [];
  const prs = [];
  const existing = await db.q(
    'SELECT type, value, weight, reps FROM personal_records WHERE client_id = ? AND exercise_id = ?', [clientId, exerciseId]);
  const existingByType = new Map(existing.map(e => [e.type, e.value]));
  // The full row too, so the record being replaced can be persisted with
  // its own weight/reps (see the previous_* columns in schema.sql).
  const existingRowByType = new Map(existing.map(e => [e.type, e]));
  // Baseline from pre-existing workout_logs history, consulted PER TYPE --
  // NOT gated on whether this exercise has ANY personal_records row at all.
  // The 4 types are independent (a session can beat best_reps without
  // beating heaviest_weight), so one type earning its first row must not
  // silently disable the history fallback for a DIFFERENT type that still
  // has none. Found live: a client with a genuine historical deadlift best
  // of 85kg got best_reps/best_volume rows from a 60kg session (their first
  // evaluation ever, existing.length was 0, so history WAS consulted and
  // correctly suppressed a heaviest_weight/est_1rm PR for that low weight).
  // The VERY NEXT session at 70kg -- still 15kg under the true best --
  // re-evaluated with existing.length now 2 (nonzero), so history was
  // skipped entirely, heaviest_weight/est_1rm had no row of their own to
  // compare against, and the client got a false "New Personal Record:
  // Heaviest weight 70kg" notification for a lift 15kg below their actual
  // best. Only computed when at least one type genuinely lacks a row, so
  // this costs nothing extra in the common case where every type already
  // has one.
  const needsBaseline = PR_TYPES.some(({ type }) => candidates[type] && !existingByType.has(type));
  const baseline = needsBaseline ? await historyBaseline(db, clientId, exerciseId, date) : {};
  for (const { type, label } of PR_TYPES) {
    const cand = candidates[type];
    if (!cand) continue;
    const prev = existingByType.get(type) ?? baseline[type]?.value;
    if (prev === undefined || cand.value > prev + EPS) {
      const prevValue = prev !== undefined ? prev : null;
      // Weight/reps of the replaced record are only known when it was a
      // real row; a history-baseline value has no single set behind it.
      const prevRow = existingRowByType.get(type) || null;
      await db.run(
        `INSERT INTO personal_records (id, client_id, exercise_id, type, value, weight, reps, date, created_at,
                                       previous_value, previous_weight, previous_reps)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (client_id, exercise_id, type) DO UPDATE SET
           value = excluded.value, weight = excluded.weight, reps = excluded.reps, date = excluded.date, created_at = excluded.created_at,
           previous_value = excluded.previous_value, previous_weight = excluded.previous_weight, previous_reps = excluded.previous_reps`,
        [id('pr_'), clientId, exerciseId, type, cand.value, cand.weight, cand.reps, date, now(),
         prevValue, prevRow?.weight ?? null, prevRow?.reps ?? null]);
      prs.push({ type, label, value: cand.value, previous: prevValue, weight: cand.weight, reps: cand.reps, date });
    }
  }
  return prs;
}

function round2(v) { return Math.round(v * 100) / 100; }

/**
 * REBUILD a client's records for one exercise from what is actually
 * logged, and delete the row entirely when nothing is left.
 *
 * personal_records holds one rolling best per (client, exercise, type)
 * and carries no workout_id, so a deleted workout cannot cascade into
 * it. Without this, removing a session logged by mistake leaves the
 * record it set standing forever -- the app would keep congratulating
 * someone on a lift they never did, with no trace of where it came from.
 *
 * Recomputed from the logged sets rather than adjusted, because "undo the
 * effect of one session" is not something a running maximum can answer:
 * the previous best might have come from any earlier session, or from
 * none at all.
 */
export async function rebuildPRsForExercise(db, clientId, exerciseId) {
  const sets = await loggedSets(db, clientId, exerciseId);
  const candidates = computePRCandidates(sets);
  if (!candidates) {
    await db.run('DELETE FROM personal_records WHERE client_id = ? AND exercise_id = ?', [clientId, exerciseId]);
    return { cleared: true };
  }

  // The day each best was first reached, so the record still points at a
  // session that exists.
  const dateFor = (type, best) => sets.find((s) => {
    const one = computePRCandidates([s])?.[type];
    return one && one.value === best.value && one.weight === best.weight;
  })?.date || sets[sets.length - 1].date;

  for (const { type } of PR_TYPES) {
    const cand = candidates[type];
    if (!cand) continue;
    await db.run(
      `INSERT INTO personal_records (id, client_id, exercise_id, type, value, weight, reps, date, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (client_id, exercise_id, type) DO UPDATE SET
         value = excluded.value, weight = excluded.weight, reps = excluded.reps, date = excluded.date`,
      [id('pr_'), clientId, exerciseId, type, cand.value, cand.weight, cand.reps,
       dateFor(type, cand), now()]);
  }
  return { cleared: false };
}
