/**
 * LOG A PAST WORKOUT — the session you did but forgot to start in the app.
 *
 * ARCHITECTURALLY THIS IS NOT A NEW KIND OF WORKOUT. It creates an ordinary
 * workout row and completes it through the ordinary completion endpoint,
 * just with the timestamps it actually happened at. Everything downstream
 * — workout_logs, the PR engine, the skos-cal calorie model, Progress,
 * volume, streaks — runs unchanged, because none of it is reimplemented
 * here. The only differences are the date/time being in the past and
 * `source: manual_retroactive` for provenance.
 *
 * INTENSITY reuses the app's existing per-set RIR (reps in reserve) rather
 * than inventing a second intensity scale: the calorie model already reads
 * RIR, so a four-step "how hard was it" maps onto the input the model
 * genuinely consumes instead of a new number nothing else understands.
 */
import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api.js';
import { useUnits } from '../../unitsContext.jsx';
import WeightInput from '../../components/WeightInput.jsx';
import { Sheet } from '../../components/UI.jsx';
import { DateField, TimeField } from '../../components/pick/index.js';
import Icon from '../../components/Icon.jsx';
import Choice from '../../components/workout/Choice.jsx';
import Glyph from '../../components/workout/glyphs.jsx';
import { useGlide } from '../../design/motion/glide.js';
import { exerciseLabel, localDateKey } from '../../utils.js';

// Easy -> lots left in the tank; Very hard -> nothing left. These are the
// RIR values the existing calorie model already reasons about.
const INTENSITY = [
  { key: 'easy', label: 'Easy', rir: 4 },
  { key: 'moderate', label: 'Moderate', rir: 2 },
  { key: 'hard', label: 'Hard', rir: 1 },
  { key: 'max', label: 'Very hard', rir: 0 },
];

const pad = (n) => String(n).padStart(2, '0');

/** A start time that has ALREADY happened: now minus the session length,
 *  rounded down to five minutes.
 *
 *  A fixed 19:00 default meant opening this sheet before 7pm greeted the
 *  user with "that time is in the future" before they had typed anything --
 *  an error state as the opening impression, for a form they had not filled
 *  in yet. Defaulting to a plausible just-finished session also matches why
 *  people open this at all: they just left the gym. */
const justFinished = () => {
  const d = new Date(Date.now() - 60 * 60000);
  d.setMinutes(Math.floor(d.getMinutes() / 5) * 5, 0, 0);
  // The day it STARTED: just after midnight that is yesterday, not today.
  return { date: localDateKey(d), time: `${pad(d.getHours())}:${pad(d.getMinutes())}` };
};

export default function LogPastWorkout({ open, onClose, onSaved, libList, loadLib, toast, day = null, planFor = null }) {
  const u = useUnits();
  const [date, setDate] = useState(() => justFinished().date);
  const [startTime, setStartTime] = useState(() => justFinished().time);
  const [durationMin, setDurationMin] = useState(60);
  const [intensity, setIntensity] = useState('moderate');
  const [rows, setRows] = useState([]);          // { exercise_id, name, sets, reps, weight }
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [overlaps, setOverlaps] = useState([]);
  const [confirmDupe, setConfirmDupe] = useState(false);
  const glide = useGlide(360);

  useEffect(() => { if (open && !libList) loadLib?.(); }, [open, libList, loadLib]);

  // Reset every time the sheet opens: a half-filled previous attempt
  // reappearing is its own small bug.
  useEffect(() => {
    if (!open) return;
    const last = justFinished();
    setDate(day && day < last.date ? day : last.date);
    setStartTime(last.time);
    setDurationMin(60);
    setIntensity('moderate');
    setRows([]); setSearch(''); setError(null); setOverlaps([]); setConfirmDupe(false);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const startedAtIso = useMemo(() => {
    const d = new Date(`${date}T${startTime}:00`);
    return Number.isNaN(d.getTime()) ? null : d.toISOString();
  }, [date, startTime]);

  /* END TIME AND DURATION ARE THE SAME FACT, entered from either side.
   *
   * The form only took a duration, so someone who remembers "I got there
   * at 7 and left at half eight" had to do the subtraction themselves --
   * and the end time was shown as a read-only consequence, which is the
   * one thing people actually know. Now duration derives the end, typing
   * an end derives the duration, and neither is the privileged one. */
  const endTime = useMemo(() => {
    if (!startedAtIso) return '';
    const end = new Date(Date.parse(startedAtIso) + Number(durationMin) * 60000);
    return `${pad(end.getHours())}:${pad(end.getMinutes())}`;
  }, [startedAtIso, durationMin]);

  const onEndTimeChange = (value) => {
    if (!value || !startedAtIso) return;
    const [h, m] = value.split(':').map(Number);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return;
    const start = new Date(startedAtIso);
    const end = new Date(start);
    end.setHours(h, m, 0, 0);
    // A session that ends "before" it started ran past midnight -- 23:30
    // to 00:45 is a real hour and a quarter, not a negative one.
    let mins = Math.round((end - start) / 60000);
    if (mins <= 0) mins += 24 * 60;
    if (mins > 0 && mins <= 360) setDurationMin(mins);
  };

  const isFuture = startedAtIso ? Date.parse(startedAtIso) > Date.now() : false;

  // Ask the server whether something is already logged around this time,
  // rather than silently creating a second session for one workout.
  useEffect(() => {
    if (!open || !startedAtIso || isFuture) { setOverlaps([]); return; }
    let cancelled = false;
    const t = setTimeout(async () => {
      try {
        const q = `date=${date}&started_at=${encodeURIComponent(startedAtIso)}&duration_min=${durationMin}`;
        const r = await api(`/me/workouts/overlapping?${q}`);
        if (!cancelled) { setOverlaps(r.overlapping || []); setConfirmDupe(false); }
      } catch { /* advisory only — never block logging on this check */ }
    }, 350);
    return () => { cancelled = true; clearTimeout(t); };
  }, [open, date, startedAtIso, durationMin, isFuture]);

  const results = useMemo(() => {
    const q = search.trim().toLowerCase();
    const all = libList || [];
    if (!q) return all.slice(0, 8);
    return all.filter((e) => e.name.toLowerCase().includes(q)).slice(0, 8);
  }, [libList, search]);

  /* SETS ARE A LIST, not a count.
   *
   * This used to hold one reps value and one weight per exercise and
   * multiply it out, so a real session -- 60kg, 60kg, then 50kg when the
   * last set fell apart -- could only be logged as three sets at 60. That
   * inflates volume and hands the PR engine a lift that never happened.
   * Now each set is its own row, seeded from the previous one so the
   * common case (three identical sets) is still three taps. */
  const addExercise = (e) => {
    if (rows.some((r) => r.exercise_id === e.id)) return;
    const weight = e.equipment === 'BODYWEIGHT' ? 0 : 20;
    setRows((rs) => [...rs, { exercise_id: e.id, name: e.name, sets: [0, 1, 2].map(() => ({ reps: 8, weight })) }]);
    setSearch('');
  };

  /* What was planned that day, ready to fill in: most missed logs are the
     day's own workout, done as written. */
  const plan = useMemo(() => {
    const p = planFor?.(date);
    if (!p?.exercises?.length || !libList) return null;
    const byName = new Map(libList.map((e) => [e.name, e]));
    const known = p.exercises.map((e) => ({ e, lib: byName.get(e.name) })).filter((x) => x.lib);
    return known.length ? { name: p.name, known } : null;
  }, [date, planFor, libList]);
  const fillPlan = () => setRows(plan.known.map(({ e, lib }) => ({
    exercise_id: lib.id, name: lib.name,
    sets: Array.from({ length: Math.max(1, Number(e.sets) || 3) }, () => ({ reps: parseInt(e.reps, 10) || 8, weight: parseFloat(e.weight) || 0 })),
  })));
  const removeRow = (i) => setRows((rs) => rs.filter((_, j) => j !== i));

  const patchSet = (i, si, patch) => setRows((rs) => rs.map((r, j) => (
    j === i ? { ...r, sets: r.sets.map((st, k) => (k === si ? { ...st, ...patch } : st)) } : r
  )));
  // A new set copies the one above it: the next set is usually the same
  // weight, and retyping it every time is the tax this screen existed to
  // avoid.
  const addSet = (i) => setRows((rs) => rs.map((r, j) => (
    j === i ? { ...r, sets: [...r.sets, { ...(r.sets[r.sets.length - 1] || { reps: 8, weight: 20 }) }] } : r
  )));
  const removeSet = (i, si) => setRows((rs) => rs.map((r, j) => (
    j === i && r.sets.length > 1 ? { ...r, sets: r.sets.filter((_, k) => k !== si) } : r
  )));

  const canSave = rows.length > 0 && startedAtIso && !isFuture && Number(durationMin) > 0
    && (overlaps.length === 0 || confirmDupe);

  const save = async () => {
    setSaving(true); setError(null);
    try {
      const rir = INTENSITY.find((i) => i.key === intensity)?.rir ?? 2;
      // 1. create the workout, at the time it actually happened
      const created = await api('/me/workouts', {
        method: 'POST',
        body: JSON.stringify({
          name: `Workout · ${new Date(`${date}T00:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`,
          date,
          started_at: startedAtIso,
          exercises: rows.map((r) => ({
            exercise_id: r.exercise_id,
            sets: r.sets.length,
            // The prescription line still wants one representative figure;
            // the real per-set numbers go in the completion below.
            reps: String(r.sets[0]?.reps ?? 0),
            weight: String(r.sets[0]?.weight ?? 0),
            rest_sec: 90,
          })),
        }),
      });
      // 2. complete it through the SAME endpoint a live session uses, so
      //    PRs, the calorie model and history all behave identically.
      const byExercise = new Map((created.exercises || []).map((e) => [e.exercise_id, e.id]));
      const logs = rows.map((r) => ({
        exercise_id: byExercise.get(r.exercise_id),
        // Each set exactly as entered -- this is what reaches workout_logs,
        // the PR engine and the calorie model.
        sets: r.sets.map((st) => ({
          actual_reps: Number(st.reps) || 0,
          actual_weight: Number(st.weight) || 0,
          rir, completed: true,
        })),
      })).filter((l) => l.exercise_id && l.sets.length);

      const res = await api(`/workouts/${created.id}/complete`, {
        method: 'POST',
        body: JSON.stringify({
          logs,
          performed_date: date,
          started_at: startedAtIso,
          completed_at: new Date(Date.parse(startedAtIso) + Number(durationMin) * 60000).toISOString(),
          duration_seconds: Number(durationMin) * 60,
        }),
      });
      const kcal = res?.calorie?.estimated_active_kcal;
      toast?.(kcal ? `Workout logged · ~${Math.round(kcal)} kcal` : 'Workout logged');
      onSaved?.(res);
      onClose?.();
    } catch (e) {
      setError(e.message || "Couldn't save that workout. Try again.");
    }
    setSaving(false);
  };

  if (!open) return null;

  /* THIS SHEET USED TO BUILD ITS OWN OVERLAY, and that is why its blocks
     sat on top of each other on a phone. It positioned itself with
     `fixed inset-0` -- but `position: fixed` is resolved against the
     nearest TRANSFORMED ancestor, not the viewport, and this app animates
     cards in with transforms (anim-fadeUp / anim-scaleIn). Opened from
     inside one of those, the overlay anchored to the card instead of the
     screen and everything stacked.
     The shared Sheet portals to document.body, so it cannot inherit an
     ancestor's transform. It also brings the three things this hand-rolled
     copy never had: the page behind stops scrolling, Escape closes, and
     the save button clears the phone's home indicator
     (env(safe-area-inset-bottom)) instead of sitting under it. On mobile
     it is a bottom sheet rather than a centred modal, which is what the
     rest of the app already does. */
  return (
    <Sheet open={open} onClose={onClose} wide title="Log a past workout" sub="Something you already did"
      footer={<button type="button" className="btn-primary btn-lg btn-block" disabled={!canSave || saving} data-loading={saving ? 'true' : undefined} onClick={save}>Save workout</button>}>
      <div className="wk-sheet" ref={glide}>
        <section data-glide>
          <h3 className="wk-h">When</h3>
          <div className="wk-form">
            <label className="wk-field is-wide"><span className="wk-label">Date</span>
              <DateField required value={date} max={localDateKey(new Date())} onChange={(e) => setDate(e.target.value)} />
            </label>
            <label className="wk-field"><span className="wk-label">Started</span>
              <TimeField required value={startTime} onChange={(e) => setStartTime(e.target.value)} aria-label="Start time" />
            </label>
            {/* Either end of the session, whichever you remember. */}
            <label className="wk-field"><span className="wk-label">Finished</span>
              <TimeField value={endTime} onChange={(e) => onEndTimeChange(e.target.value)} aria-label="End time" />
            </label>
          </div>
          <Choice label="How long" value={Number(durationMin)} onChange={setDurationMin} options={[30, 45, 60, 75, 90].map((m) => [m, `${m} min`])} />
          {![30, 45, 60, 75, 90].includes(Number(durationMin)) && <p className="wk-daynote">{durationMin} minutes in all.</p>}
          {isFuture && <p role="alert" className="wk-alert">That time has not come yet. Pick a session you have already done.</p>}
        </section>

        {overlaps.length > 0 && !isFuture && (
          <section className="wk-warn" data-glide="in">
            <b>You already have a workout around this time</b>
            <p>{overlaps.map((o) => o.name).join(', ')}</p>
            <label className="wk-checkline"><input type="checkbox" checked={confirmDupe} onChange={(e) => setConfirmDupe(e.target.checked)} /><span>This was another session, log it too</span></label>
          </section>
        )}

        <section data-glide>
          <h3 className="wk-h">Exercises{rows.length > 0 && <small>{rows.length}</small>}</h3>
          {plan && !rows.length && (
            <button type="button" className="card wk-fill" onClick={fillPlan}>
              <span className="cl-chip" style={{ '--t': 'var(--m-training)', '--tb': 'var(--m-training-bg)', '--s': '42px' }}><Icon name="clipboard" size={19} /></span>
              <span className="wk-pickrow__say"><b>Fill in {plan.name}</b><small>{plan.known.length} exercises, as planned that day</small></span>
              <Glyph name="right" size={17} w={2.2} className="cl-chev" />
            </button>
          )}
          <label className="wk-search"><Glyph name="search" size={19} /><input className="input" type="search" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={rows.length ? 'Add another exercise' : 'Search exercises'} aria-label="Search exercises" /></label>
          {search.trim() && (
            <ul className="card cl-list wk-picks wk-gap">
              {results.map((e) => (
                <li key={e.id} className="wk-pickrow">
                  <button type="button" className="wk-pickrow__main" onClick={() => addExercise(e)}>
                    <span className="wk-pickrow__say"><b>{exerciseLabel(e.name)}</b><small>{String(e.primary_muscle || '').toLowerCase().replace(/^./, (c) => c.toUpperCase())}</small></span>
                    <span className="wk-plus" aria-hidden="true"><Glyph name="plus" size={19} w={2.4} /></span>
                  </button>
                </li>
              ))}
              {!results.length && <li className="wk-none">Nothing called &ldquo;{search.trim()}&rdquo;.</li>}
            </ul>
          )}

          <div className="wk-logged">
            {rows.map((r, i) => (
              <article key={r.exercise_id} className="card" data-glide="in" aria-label={exerciseLabel(r.name)}>
                <header><b>{exerciseLabel(r.name)}</b><button type="button" onClick={() => removeRow(i)} aria-label={`Remove ${exerciseLabel(r.name)}`}><Glyph name="bin" size={18} w={1.8} /></button></header>
                {/* One row per set, because that is how the session happened:
                    60, 60, then 50 must not be logged as three sets at 60. */}
                {r.sets.map((st, si) => (
                  <div key={si} className="wk-logset" data-glide="in">
                    <span>{si + 1}</span>
                    <label><input type="number" min="0" inputMode="numeric" value={st.reps} aria-label={`${r.name} set ${si + 1} reps`} onFocus={(e) => e.target.select()} onChange={(e) => patchSet(i, si, { reps: e.target.value })} /><small>reps</small></label>
                    {/* Weight is the one field whose stored value and typed
                        value differ, so it uses the kg-canonical input. */}
                    <label><WeightInput valueKg={st.weight} onChangeKg={(kg) => patchSet(i, si, { weight: kg })} ariaLabel={`${r.name} set ${si + 1} weight in ${u.isImperial ? 'pounds' : 'kilograms'}`} /><small>{u.weightUnit}</small></label>
                    <button type="button" onClick={() => removeSet(i, si)} disabled={r.sets.length <= 1} aria-label={`Remove set ${si + 1} of ${r.name}`}><Glyph name="minus" size={17} w={2.4} /></button>
                  </div>
                ))}
                <button type="button" className="wk-logset__add" onClick={() => addSet(i)}><Icon name="plus" size={16} strokeWidth={2.2} />Add set</button>
              </article>
            ))}
          </div>
        </section>

        <section data-glide>
          <h3 className="wk-h">How hard was it?</h3>
          <Choice label="How hard was it?" value={intensity} onChange={setIntensity} options={INTENSITY.map((o) => [o.key, o.label])} />
          <p className="wk-daynote">Used to estimate the calories you burned.</p>
        </section>

        {error && <p role="alert" className="wk-alert">{error}</p>}
      </div>
    </Sheet>
  );
}
