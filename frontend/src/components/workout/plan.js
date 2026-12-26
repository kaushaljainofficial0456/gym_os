/** How a planned exercise is written, the same on Home, Workout and in a
 *  session. */
const LB_PER_KG = 2.20462;

/** A plan's weight is free text: '80', '80 kg', '176 lb', 'BW'. A number
 *  (with or without a unit) is shown in the member's own units -- '80 kg'
 *  read as text sat in kilograms beside targets already in pounds --
 *  and anything else ('BW', 'band') as written. */
export function planWeight(w, u) {
  if (w === '' || w == null) return '';
  const m = String(w).trim().match(/^(\d+(?:\.\d+)?)\s*(kg|kgs|kilograms?|lb|lbs|pounds?)?$/i);
  if (!m) return String(w);
  const n = Number(m[1]);
  if (!(n > 0)) return String(w);
  const kg = /^(lb|lbs|pound)/i.test(m[2] || '') ? n / LB_PER_KG : n;
  return u.fmtWeight(kg);
}

/** A target worth showing: the overload service also suggests adding load
 *  to moves done with none (a plank, a push-up), which reads as nonsense. */
export function loadedTarget(s) {
  return s && Number(s.increment) > 0 && Number(s.current?.weight) > 0 ? s : null;
}

/** '8' reads as '8 reps'; '45 sec' and 'AMRAP' read as written. */
export function repsText(r) {
  if (r == null || r === '') return '';
  return /^\d+(?:\s*-\s*\d+)?$/.test(String(r).trim()) ? `${r} reps` : String(r);
}

/** "4 × 8 · 60 kg", or as much of it as the plan says. */
export function planLine(ex, u) {
  const amount = [ex.sets, ex.reps].filter((v) => v !== '' && v != null).join(' × ');
  return [amount, planWeight(ex.weight, u)].filter(Boolean).join(', ');
}
