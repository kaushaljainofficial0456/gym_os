/**
 * BUILD A WORKOUT -- and say when it is for.
 *
 * Two short steps in one sheet, so neither screen asks two things at once:
 *
 *   1. What: pick exercises (search, or tap + to add), set sets/reps/weight,
 *      drag them into order, link neighbours into a superset.
 *   2. When: Today, Every week on the days you pick, or Just save it.
 *
 * "Today" makes it today's session (POST /me/workouts), optionally keeping
 * a copy in Saved workouts. "Every week" and "Just save" create a saved
 * workout (POST /me/planner/workouts); repeat days that include today make
 * it today's session too, on the server, so nothing waits a week.
 *
 * The same sheet edits a saved workout (mode 'edit'): step 2 is then only
 * the repeat days.
 */
import { useEffect, useMemo, useState } from 'react';
import { api } from '../../api.js';
import { exerciseLabel } from '../../utils.js';
import { useGlide } from '../../design/motion/glide.js';
import { Sheet } from '../UI.jsx';
import Icon from '../Icon.jsx';
import Glyph from './glyphs.jsx';
import ExerciseSearchList from './ExerciseSearchList.jsx';
import { ExerciseDetail } from './Sheets.jsx';
import { SortableExercises, Grip } from './SessionView.jsx';
import { moveItem } from './useDragSort.js';
import { groupsAfterMove, normalizeGroups, toggleLink } from './supersets.js';
import { DAY_SHORT, DAY_LONG, plannerToday, dayList, DayNotes, DayPicker } from './days.jsx';

export { DAY_SHORT, DAY_LONG, plannerToday, dayList, DayPicker };

const MUSCLE = (m) => {
  const s = String(m || '').replace(/_/g, ' ').toLowerCase();
  return s ? s[0].toUpperCase() + s.slice(1) : '';
};

/** A name for a workout nobody named: its two main muscles. */
export function suggestName(exs) {
  const seen = [];
  for (const e of exs) {
    const m = MUSCLE(e.muscle);
    if (m && !seen.includes(m)) seen.push(m);
  }
  return seen.length ? seen.slice(0, 2).join(' & ') : 'My workout';
}

function BuilderRow({ ex, onChange, onRemove, cardRef, style, grip, dragging, groupPos }) {
  const name = exerciseLabel(ex.name);
  const field = (k, label, type = 'text', mode) => (
    <label>
      <input type={type} inputMode={mode} min={type === 'number' ? 1 : undefined} value={ex[k] ?? ''} aria-label={`${name} ${label.toLowerCase()}`} onFocus={(e) => e.target.select()}
        onChange={(e) => onChange({ [k]: e.target.value })} />
      <span>{label}</span>
    </label>
  );
  return (
    <div ref={cardRef} style={style} className={`card wk-bex${dragging ? ' is-dragging' : ''}`} data-glide data-ss={groupPos || undefined}>
      <button type="button" className="wk-bex__remove" onClick={onRemove} aria-label={`Remove ${name}`} title="Remove"><Glyph name="minus" size={17} w={2.4} /></button>
      <div className="wk-bex__body">
        <b>{name}</b>
        <div className="wk-bex__fields">
          {field('sets', 'Sets', 'number', 'numeric')}
          {field('reps', 'Reps')}
          {field('weight', 'Weight')}
        </div>
      </div>
      <Grip name={name} grip={grip} />
    </div>
  );
}

function When({ id, on, icon, tint, title, sub, onPick, children }) {
  return (
    <div className="wk-for" data-on={on || undefined} data-glide>
      <button type="button" role="radio" aria-checked={on} id={id} onClick={onPick}>
        <span className="cl-chip" style={{ '--t': `var(--m-${tint})`, '--tb': `var(--m-${tint}-bg)`, '--s': '42px' }}><Icon name={icon} size={19} /></span>
        <span className="wk-pickrow__say"><b>{title}</b><small>{sub}</small></span>
        <i aria-hidden="true" />
      </button>
      {on && children && <div className="wk-for__more" data-glide="in">{children}</div>}
    </div>
  );
}

export default function WorkoutBuilder({
  open, onClose, mode = 'new', initial = null, defaultWhen = 'today', libList, loadLib,
  schedule = [], workouts = [], coachDays = new Set(), onSaved, toast,
}) {
  const [step, setStep] = useState('what');
  const [name, setName] = useState('');
  const [exs, setExs] = useState([]);            // { key, exercise_id, name, muscle, sets, reps, weight, rest_sec }
  const [groups, setGroups] = useState({});      // key -> superset key
  const [detail, setDetail] = useState(null);    // library exercise being looked at
  const [picking, setPicking] = useState(true);  // step 1: the search, or the list being built
  const [when, setWhen] = useState(defaultWhen);
  const [days, setDays] = useState(new Set());
  const [keepCopy, setKeepCopy] = useState(false);
  const [saving, setSaving] = useState(false);
  const glide = useGlide(360);

  // Fresh state every time it opens, from `initial` when editing.
  useEffect(() => {
    if (!open) return;
    setStep('what');
    setDetail(null);
    setPicking(!initial?.exercises?.length);
    setSaving(false);
    setKeepCopy(false);
    setWhen(mode === 'edit' ? 'weekly' : defaultWhen);
    if (initial) {
      const list = (initial.exercises || []).map((e, i) => ({
        key: `${e.exercise_id || 'x'}_${i}`, exercise_id: e.exercise_id, name: e.name, muscle: e.primary_muscle || e.muscle,
        sets: e.sets ?? 3, reps: e.reps ?? '10', weight: e.weight ?? 'BW', rest_sec: e.rest_sec ?? 90, superset_group: e.superset_group,
      }));
      setName(initial.name || '');
      setExs(list);
      setGroups(normalizeGroups(list.map((e) => e.key), Object.fromEntries(list.filter((e) => e.superset_group).map((e) => [e.key, String(e.superset_group)]))));
      setDays(new Set(initial.days || []));
    } else {
      setName(''); setExs([]); setGroups({}); setDays(new Set());
    }
    if (!libList) loadLib?.();
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  const keys = exs.map((e) => e.key);
  const addedIds = useMemo(() => new Set(exs.map((e) => e.exercise_id)), [exs]);
  const totalSets = exs.reduce((a, e) => a + (parseInt(e.sets, 10) || 0), 0);
  const supersets = new Set(Object.values(groups)).size;
  const finalName = name.trim() || suggestName(exs);

  // Which saved workout holds each day now, other than this one.
  const taken = useMemo(() => {
    const out = {};
    for (const s of schedule) {
      if (initial?.id && s.workout_id === initial.id) continue;
      const w = workouts.find((x) => x.id === s.workout_id);
      if (w) out[s.day_of_week] = w.name;
    }
    return out;
  }, [schedule, workouts, initial]);

  const add = (x) => {
    setExs((list) => (list.some((e) => e.exercise_id === x.id) ? list : [...list, {
      key: `${x.id}_${Date.now().toString(36)}`, exercise_id: x.id, name: x.name, muscle: x.primary_muscle, sets: 3, reps: '10', weight: 'BW', rest_sec: 90,
    }]));
  };
  const remove = (key) => {
    const next = exs.filter((e) => e.key !== key);
    setExs(next);
    setGroups((g) => { const n = { ...g }; delete n[key]; return normalizeGroups(next.map((e) => e.key), n); });
  };
  const move = (from, to) => {
    const next = moveItem(exs, from, to);
    setExs(next);
    setGroups((g) => groupsAfterMove(next.map((e) => e.key), g, to));
  };
  const link = (i) => setGroups((g) => toggleLink(keys, g, i));
  const toggleDay = (d) => setDays((s) => { const n = new Set(s); if (n.has(d)) n.delete(d); else n.add(d); return n; });

  const payloadExercises = () => exs.map((e) => ({
    exercise_id: e.exercise_id, name: e.name, sets: e.sets, reps: String(e.reps ?? ''), weight: String(e.weight ?? ''),
    rest_sec: e.rest_sec, superset_group: groups[e.key] || null,
  }));

  const save = async () => {
    if (saving || !exs.length) return;
    setSaving(true);
    try {
      let res;
      let kind = when;
      if (mode === 'edit') {
        kind = 'edit';
        res = await api(`/me/planner/workouts/${initial.id}`, { method: 'PUT', body: JSON.stringify({ name: finalName, exercises: payloadExercises(), days: [...days] }) });
      } else if (when === 'today' && !keepCopy) {
        res = await api('/me/workouts', { method: 'POST', body: JSON.stringify({ name: finalName, exercises: payloadExercises() }) });
      } else {
        const body = { name: finalName, exercises: payloadExercises() };
        if (when === 'today') body.today = true;
        if (when === 'weekly') body.days = [...days];
        res = await api('/me/planner/workouts', { method: 'POST', body: JSON.stringify(body) });
      }
      onSaved?.({ kind, name: finalName, days: [...days], res, keepCopy });
    } catch (e) {
      toast?.(e.message || 'Could not save the workout');
      setSaving(false);
    }
  };

  const many = (n, one, more = `${one}s`) => `${n} ${n === 1 ? one : more}`;
  const summary = `${many(exs.length, 'exercise')}, ${many(totalSets, 'set')}${supersets ? `, ${many(supersets, 'superset')}` : ''}`;
  const whenLabel = mode === 'edit' ? 'Save changes'
    : when === 'today' ? (keepCopy ? 'Do it today and keep it' : 'Do it today')
      : when === 'weekly' ? (days.size ? `Repeat every ${dayList(days)}` : 'Pick at least one day')
        : 'Save workout';

  // Where Back goes: out of an exercise, back to the list, back to the first step.
  const back = step === 'when' ? () => setStep('what')
    : detail ? () => setDetail(null)
      : picking && exs.length ? () => setPicking(false) : undefined;
  const title = detail ? exerciseLabel(detail.name) : mode === 'edit' ? 'Edit workout' : 'Build a workout';
  const sub = step === 'when' ? (mode === 'edit' ? 'Its name and days' : 'Name it, and say when')
    : detail ? 'Starts as 3 sets of 10'
      : picking ? 'Add the exercises' : summary;

  const footer = step === 'when' ? (
    <button type="button" className="btn-primary btn-lg btn-block" onClick={save} data-loading={saving ? 'true' : undefined}
      disabled={saving || (mode !== 'edit' && when === 'weekly' && !days.size)}>{whenLabel}</button>
  ) : detail ? (
    <button type="button" className="btn-primary btn-lg btn-block" disabled={addedIds.has(detail.id)} onClick={() => { add(detail); setDetail(null); }}>
      {addedIds.has(detail.id) ? 'In your workout' : 'Add to the workout'}
    </button>
  ) : picking ? (exs.length > 0 && (
    <button type="button" className="btn-primary btn-lg btn-block wk-added" onClick={() => setPicking(false)}>
      Continue with {many(exs.length, 'exercise')}
    </button>
  )) : (
    <button type="button" className="btn-primary btn-lg btn-block" disabled={!exs.length} onClick={() => setStep('when')}>Next</button>
  );

  return (
    <Sheet open={open} onClose={onClose} onBack={back} title={title} sub={sub} footer={footer || null}>
      {step === 'what' ? (
        detail ? <ExerciseDetail ex={detail} />
          : picking ? <ExerciseSearchList fallback={libList} addedIds={addedIds} onPick={setDetail} onQuickAdd={add} />
            : (
              <div className="wk-sheet">
                <SortableExercises
                  items={exs}
                  groups={groups}
                  onMove={move}
                  onToggleLink={link}
                  edges={{ top: 0, bottom: 0 }}
                  renderItem={(ex, sortProps) => (
                    <BuilderRow ex={ex} {...sortProps} onRemove={() => remove(ex.key)}
                      onChange={(patch) => setExs((list) => list.map((y) => (y.key === ex.key ? { ...y, ...patch } : y)))} />
                  )}
                />
                {!exs.length && <p className="wk-none">No exercises yet.</p>}
                <button type="button" className="wk-add" onClick={() => setPicking(true)}><Icon name="plus" size={18} strokeWidth={2.2} />Add exercises</button>
              </div>
            )
      ) : (
        <div className="wk-sheet" ref={glide}>
          <label className="wk-field"><span className="wk-label">Name</span>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder={suggestName(exs)} aria-label="Workout name" />
          </label>
          {mode === 'edit' ? (
            <div>
              <p className="wk-label">Repeat every week</p>
              <DayPicker value={days} onToggle={toggleDay} taken={taken} locked={coachDays} />
              <DayNotes value={days} taken={taken} locked={coachDays} />
            </div>
          ) : (
            <div>
              <p className="wk-label">When is it for?</p>
              <div className="card cl-list" role="radiogroup" aria-label="When is this workout for?">
                <When id="when-today" on={when === 'today'} icon="play" tint="body" title="Today" sub="It becomes today’s workout" onPick={() => setWhen('today')}>
                  <label className="wk-checkline"><input type="checkbox" checked={keepCopy} onChange={(e) => setKeepCopy(e.target.checked)} /><span>Keep it in Saved workouts too</span></label>
                </When>
                <When id="when-weekly" on={when === 'weekly'} icon="calendar" tint="training" title="Every week" sub={days.size ? `Every ${dayList(days)}` : 'On the days you pick'} onPick={() => setWhen('weekly')}>
                  <DayPicker value={days} onToggle={toggleDay} taken={taken} locked={coachDays} />
                  <DayNotes value={days} taken={taken} locked={coachDays} />
                </When>
                <When id="when-later" on={when === 'later'} icon="clipboard" tint="strength" title="Just save it" sub="Do it any day you like" onPick={() => setWhen('later')} />
              </div>
            </div>
          )}
        </div>
      )}
    </Sheet>
  );
}
