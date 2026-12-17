/**
 * TRAINING VOLUME, live, for the session in progress: the sum of reps ×
 * weight over every set ticked done -- the number lifters track session
 * to session ("I moved 6,240 kg today").
 *
 *   - Only DONE sets count: a planned set is not volume yet.
 *   - Drop sets count like any other set (they are real work).
 *   - Weight is in kg, as stored; the caller converts for display.
 *   - Bodyweight sets (weight 0) add no load, so their reps are counted
 *     separately: a push-up session shows reps instead of "0 kg".
 *
 * Pure, so the header, the breakdown sheet and the tests agree.
 */

const num = (v) => {
  const n = typeof v === 'string' ? parseFloat(v) : Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
};

/**
 * @param exercises  the session's exercises, in order ({ id, name })
 * @param setsById   { [exerciseId]: [{ reps, weight, done, drop }] }
 * @returns {{ kg: number, reps: number, bodyweightReps: number, doneSets: number,
 *             byExercise: Array<{ id, name, kg, reps, sets }> }}
 */
export function sessionVolume(exercises = [], setsById = {}) {
  let kg = 0; let reps = 0; let bodyweightReps = 0; let doneSets = 0;
  const byExercise = [];
  for (const ex of exercises) {
    const rows = setsById?.[ex.id] || [];
    let exKg = 0; let exReps = 0; let exSets = 0;
    for (const row of rows) {
      if (!row?.done) continue;
      const r = Math.round(num(row.reps));
      const w = num(row.weight);
      exSets += 1;
      exReps += r;
      if (w > 0) exKg += r * w;
      else bodyweightReps += r;
    }
    if (exSets) byExercise.push({ id: ex.id, name: ex.name, kg: exKg, reps: exReps, sets: exSets });
    kg += exKg; reps += exReps; doneSets += exSets;
  }
  return { kg, reps, bodyweightReps, doneSets, byExercise };
}

/** kg -> the member's unit, rounded to a whole number. */
export const toUnit = (kg, imperial) => Math.round(imperial ? kg * 2.2046226 : kg);

/** 4,320 · 12.4k · 1.2M -- short enough for the box beside the clock. */
export function shortNumber(n) {
  const v = Math.round(n);
  if (v < 10_000) return v.toLocaleString('en-IN');
  if (v < 1_000_000) return `${(v / 1000).toFixed(v < 100_000 ? 1 : 0).replace(/\.0$/, '')}k`;
  return `${(v / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
}
