/**
 * What opens from the Workout page: a day of the week, the volume so far,
 * adding cardio, adding exercises, and one exercise looked at closely.
 * Fetched while the page sits idle (see Workout.jsx), so it is there on the
 * first tap without being part of what the tab waits for.
 */
import { useEffect, useMemo, useState } from 'react';
import { exerciseLabel } from '../../utils.js';
import { ACTIVITIES, ACTIVITY_GROUPS, activityFields, activityName } from '../../cardioActivities.js';
import { Sheet } from '../UI.jsx';
import Icon from '../Icon.jsx';
import BodyFocus3D from './BodyFocus3D.jsx';
import ExerciseSearchList from './ExerciseSearchList.jsx';
import ActivityGlyph from './activityGlyphs.jsx';
import Glyph from './glyphs.jsx';
import { CardioSetup } from './CardioLive.jsx';
import { defaultParams, settingsText } from './cardioSession.js';
import { planWeight } from './plan.js';
import { toUnit } from './volume.js';

const words = (s) => String(s || '').replace(/_/g, ' ').toLowerCase();
const sentence = (s) => { const t = words(s); return t.charAt(0).toUpperCase() + t.slice(1); };
const longDate = (key) => new Date(`${key}T12:00:00`).toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
const n0 = (v) => Number(v).toLocaleString('en-IN');
/** What was last shown, kept while a closing sheet slides away. */
function useLast(value) {
  const [last, setLast] = useState(value);
  useEffect(() => { if (value) setLast(value); }, [value]);
  return value || last;
}

/** A DAY OF THIS WEEK that is not done: what is planned, or how to log it.
 *  (A day that is done opens its session instead: Workout.jsx.) */
export function DaySheet({ day, onClose, canStart, onStart, onLog, u }) {
  const d = useLast(day);
  const past = d && (d.kind === 'missed' || d.kind === 'blank');
  const sets = (d?.exercises || []).reduce((s, e) => s + (Number(e.sets) || 0), 0);
  return (
    <Sheet open={!!day} onClose={onClose} title={d ? d.name || (d.kind === 'blank' ? 'Nothing logged' : 'Rest day') : ''} sub={d ? `${longDate(d.date)}${d.isToday ? ', today' : ''}` : ''}
      footer={!d ? null : d.isToday && canStart ? (
        <button type="button" className="btn-primary btn-lg btn-block" onClick={onStart}><Icon name="play" size={18} className="wk-solid" />Start workout</button>
      ) : past ? (
        <button type="button" className="btn-primary btn-lg btn-block" onClick={() => onLog(d)}>Log what you did</button>
      ) : null}>
      {d && (
        <div className="wk-sheet">
          {d.kind === 'missed' && <p className="wk-say is-quiet">Planned, but nothing was logged. If you did it, add it below.</p>}
          {d.exercises.length > 0 && (
            <>
              <h3 className="wk-h">{d.exercises.length} exercises<small>{sets} sets</small></h3>
              <ol className="card wk-plan is-still">
                {d.exercises.map((ex, i) => (
                  <li key={i} className="wk-ex">
                    <div className="wk-ex__row">
                      <i aria-hidden="true">{i + 1}</i>
                      <span className="wk-ex__say"><b>{exerciseLabel(ex.name)}</b><small>{sentence(ex.primary_muscle)}</small></span>
                      <span className="wk-ex__dose">{ex.sets} × {ex.reps}<small>{planWeight(ex.weight, u)}</small></span>
                    </div>
                  </li>
                ))}
              </ol>
            </>
          )}
          {!d.name && d.kind !== 'blank' && <p className="wk-say is-quiet">Nothing is planned for {d.isToday ? 'today' : d.day}.</p>}
          {d.kind === 'blank' && <p className="wk-say is-quiet">No workout was planned or logged on {d.day}.</p>}
        </div>
      )}
    </Sheet>
  );
}

/** THE VOLUME, exercise by exercise, as each one's share of the total. */
export function VolumeSheet({ open, onClose, volume, imperial }) {
  const unit = imperial ? 'lb' : 'kg';
  return (
    <Sheet open={open} onClose={onClose} title="Volume so far" sub="Reps × weight of every set you have done">
      <div className="wk-sheet">
        <p className="wk-bignum">{n0(toUnit(volume.kg, imperial))}<small>{unit}</small></p>
        {volume.bodyweightReps > 0 && <p className="wk-say is-quiet">Plus {n0(volume.bodyweightReps)} bodyweight {volume.bodyweightReps === 1 ? 'rep' : 'reps'}, which add no load.</p>}
        {volume.byExercise.length > 0 ? (
          <ul className="wk-shares">
            {volume.byExercise.map((x, i) => (
              <li key={x.id} style={{ '--i': i }}>
                <p><b>{exerciseLabel(x.name)}</b><span>{x.kg > 0 ? `${n0(toUnit(x.kg, imperial))} ${unit}` : `${x.reps} reps`}</span></p>
                <span className="wk-bar" aria-hidden="true"><b style={{ transform: `scaleX(${volume.kg > 0 && x.kg > 0 ? Math.max(0.03, x.kg / volume.kg) : 0})` }} /></span>
                <small>{x.sets} {x.sets === 1 ? 'set' : 'sets'}, {x.reps} reps</small>
              </li>
            ))}
          </ul>
        ) : <p className="wk-say is-quiet">Finish a set and it counts here.</p>}
      </div>
    </Sheet>
  );
}

const TINT = { machine: 'energy', outdoor: 'body', sport: 'strength' };

/** Every activity, grouped, with a search. Used live and for the past. */
export function ActivityList({ added, onPick, onQuick }) {
  const [q, setQ] = useState('');
  const groups = useMemo(() => {
    const want = q.trim().toLowerCase();
    return ACTIVITY_GROUPS.map((g) => ({ ...g, items: ACTIVITIES.filter((a) => a.kind === g.key && (!want || a.name.toLowerCase().includes(want))) })).filter((g) => g.items.length);
  }, [q]);
  return (
    <div className="wk-sheet">
      <label className="wk-search"><Glyph name="search" size={19} /><input className="input" type="search" aria-label="Search activities" placeholder="Search activities" value={q} onChange={(e) => setQ(e.target.value)} /></label>
      {groups.map((g) => (
        <section key={g.key}>
          <h3 className="wk-h">{g.label}</h3>
          <ul className="card cl-list wk-picks">
            {g.items.map((a) => {
              const has = added?.has(a.id);
              return (
                <li key={a.id} className="wk-pickrow">
                  <button type="button" className="wk-pickrow__main" onClick={() => onPick(a.id)} disabled={has}>
                    <span className="cl-chip" style={{ '--t': `var(--m-${TINT[a.kind] || 'energy'})`, '--tb': `var(--m-${TINT[a.kind] || 'energy'}-bg)` }}><ActivityGlyph id={a.id} /></span>
                    <span className="wk-pickrow__say"><b>{a.name}</b><small>{has ? 'In your list' : settingsText(defaultParams(a.id), a.id) || 'By time and effort'}</small></span>
                  </button>
                  {onQuick && <button type="button" className="wk-plus" disabled={has} aria-label={has ? `${a.name} added` : `Add ${a.name}`} onClick={() => onQuick(a.id)}><Glyph name={has ? 'tick' : 'plus'} size={19} w={2.3} /></button>}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
      {!groups.length && <p className="wk-none">No activity called &ldquo;{q.trim()}&rdquo;.</p>}
    </div>
  );
}

/** ADD CARDIO: pick it, set the machine, start. */
export function CardioPicker({ open, onClose, items, running, onStart, onQueue }) {
  const [id, setId] = useState(null);
  useEffect(() => { if (open) setId(null); }, [open]);
  return (
    <Sheet open={open} onClose={onClose} onBack={id ? () => setId(null) : undefined} title={id ? activityName(id) : 'Cardio'}
      sub={id ? (activityFields(id).length ? 'You can change this while it runs' : 'Timed from the moment you start') : 'Machines, outdoor and sports'}>
      {id
        ? <CardioSetup key={id} idPrefix="cardio-new" fields={activityFields(id)} initial={defaultParams(id)} running={running} onStart={(p) => onStart(id, p)} onQueue={(p) => onQueue(id, p)} />
        : <ActivityList added={new Set(items.map((i) => i.id))} onPick={setId} onQuick={(a) => onQueue(a, defaultParams(a), true)} />}
    </Sheet>
  );
}

/** ONE EXERCISE, closely: the muscles it works, and how to do it. */
export function ExerciseDetail({ ex }) {
  const others = String(ex.secondary_muscles || '').split(',').map((m) => m.trim()).filter((m) => m && m !== ex.primary_muscle);
  return (
    <div className="wk-detail">
      <div className="wk-detail__body"><BodyFocus3D muscles={[ex.primary_muscle, ...others].filter(Boolean)} /></div>
      <dl>
        {ex.primary_muscle && <div><dt>Trains</dt><dd>{sentence(ex.primary_muscle)}{others.length > 0 && <small>also {others.map(words).join(', ')}</small>}</dd></div>}
        {ex.equipment && <div><dt>With</dt><dd>{sentence(ex.equipment)}</dd></div>}
        {ex.difficulty && <div><dt>Level</dt><dd>{sentence(ex.difficulty)}</dd></div>}
      </dl>
      {ex.cues && <p className="wk-detail__cue">{ex.cues}</p>}
    </div>
  );
}

/** ADD EXERCISES mid-session: as many as you like, in the order you tap. */
export function AddExercises({ open, onClose, library, inWorkout, saving, onAdd }) {
  const [picks, setPicks] = useState([]);
  const [look, setLook] = useState(null);
  useEffect(() => { if (open) { setPicks([]); setLook(null); } }, [open]);
  const toggle = (x) => setPicks((p) => (p.some((y) => y.id === x.id) ? p.filter((y) => y.id !== x.id) : [...p, x]));
  const has = look && picks.some((p) => p.id === look.id);
  return (
    <Sheet open={open} onClose={onClose} onBack={look ? () => setLook(null) : undefined} title={look ? exerciseLabel(look.name) : 'Add exercises'}
      sub={look ? 'Starts as 3 sets of 10' : 'Tap as many as you like'}
      footer={look ? (
        <button type="button" className={`${has ? 'btn' : 'btn-primary'} btn-lg btn-block`} onClick={() => { toggle(look); setLook(null); }}>{has ? 'Take it out' : 'Choose this one'}</button>
      ) : picks.length ? (
        <button type="button" className="btn-primary btn-lg btn-block" disabled={saving} data-loading={saving ? 'true' : undefined} onClick={() => onAdd(picks, (added) => setPicks((p) => p.filter((x) => !added.includes(x.id))))}>
          Add {picks.length} {picks.length === 1 ? 'exercise' : 'exercises'}
        </button>
      ) : null}>
      {look ? <ExerciseDetail ex={look} /> : (
        <div className="wk-sheet">
          {picks.length > 0 && (
            <div className="wk-tray" aria-label="Chosen exercises">
              {picks.map((x, i) => (
                <button key={x.id} type="button" onClick={() => toggle(x)} aria-label={`Take out ${exerciseLabel(x.name)}`}><b>{i + 1}</b>{exerciseLabel(x.name)}<Glyph name="close" size={15} w={2.3} /></button>
              ))}
            </div>
          )}
          <ExerciseSearchList fallback={library} addedIds={inWorkout} selected={picks.map((x) => x.id)} onToggle={toggle} onPick={setLook} />
        </div>
      )}
    </Sheet>
  );
}
