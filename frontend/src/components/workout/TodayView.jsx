/**
 * THE WORKOUT PAGE BEFORE A SESSION.
 *
 *   Stage     today's workout, the muscles it trains lit on the body, and
 *             the one button that starts it
 *   PlanList  what is in it, each exercise opening in place
 *   Week      seven days you can look into
 *   Tools     build, saved, cardio, and logging what you already did
 *
 * Presentation only. Every action is a prop owned by Workout.jsx, so the
 * session logic (start, restore, autosave) stays in one place.
 */
import { memo, useLayoutEffect, useRef, useState } from 'react';
import { exerciseLabel } from '../../utils.js';
import Art from '../Art.jsx';
import Icon from '../Icon.jsx';
import BodyFocus3D from './BodyFocus3D.jsx';
import Glyph from './glyphs.jsx';
import { groupPosition } from './supersets.js';
import { loadedTarget, planWeight, repsText } from './plan.js';

export { loadedTarget, planWeight, repsText };

const words = (s) => String(s || '').replace(/_/g, ' ').toLowerCase();
const sentence = (s) => { const t = words(s); return t.charAt(0).toUpperCase() + t.slice(1); };
/** "5 exercises · 17 sets · about 61 min": only what is known. */
const Facts = ({ parts }) => <p className="wk-facts">{parts.filter(Boolean).map((t, i) => <span key={i}>{t}</span>)}</p>;

export const Stage = memo(function Stage({ workout, meta = {}, focus = [], suggestions = [], program, next, on }) {
  if (!workout) {
    return (
      <section className="wk-stage is-rest" data-glide aria-label="Today">
        <div className="wk-glow" aria-hidden="true" />
        <Art name="moon" size={150} eager className="wk-art" />
        <p className="wk-when">Today</p>
        <h1 className="wk-name">Rest day</h1>
        <p className="wk-lede">{next ? <><span>{next.day}:</span> {next.name}</> : <span>Nothing planned for today</span>}</p>
        <div className="wk-go">
          {on.build && <button type="button" className="btn-primary btn-lg" onClick={on.build}>Build a workout</button>}
          {on.saved && <button type="button" className="btn btn-lg" onClick={on.saved}>Saved workouts</button>}
          {!on.build && <button type="button" className="btn btn-lg" onClick={on.cardio}>Add cardio</button>}
        </div>
      </section>
    );
  }
  const done = workout.status === 'completed';
  const count = meta.exerciseCount || (workout.exercises || []).length;
  const sets = meta.totalSets || (workout.exercises || []).reduce((s, e) => s + (Number(e.sets) || 0), 0);
  const ready = suggestions.filter(loadedTarget).length;
  const kcal = done && meta.calorie?.source === 'persisted' ? meta.calorie.estimated_active_kcal : null;
  const muscles = focus.map((f) => f.muscle);
  const more = focus.length - 4;
  return (
    <section className={`wk-stage${done ? ' is-done' : ''}`} data-glide aria-label="Today">
      <div className="wk-glow" aria-hidden="true" />
      <div className="wk-stage__top">
        <p className="wk-when">Today{done && <span>Done</span>}{!done && program && <small>{program}</small>}</p>
        <button type="button" className="wk-round" onClick={on.share} aria-label="Share this workout"><Glyph name="share" size={19} w={1.9} /></button>
      </div>
      <h1 className="wk-name">{workout.name}</h1>
      <Facts parts={[`${count} ${count === 1 ? 'exercise' : 'exercises'}`, `${sets} sets`,
        done ? workout.duration_min >= 1 && `${Math.round(workout.duration_min)} min` : meta.estMinutes && `about ${meta.estMinutes} min`, kcal != null && `${kcal} kcal`]} />
      <BodyFocus3D muscles={muscles} />
      {focus.length > 0 && (
        <ul className="wk-muscles" aria-label="Muscles">
          {focus.slice(0, 4).map((f) => <li key={f.muscle}>{sentence(f.muscle)}</li>)}
          {more > 0 && <li>+{more}</li>}
        </ul>
      )}
      {!done && ready > 0 && (
        <p className="wk-ready"><Icon name="trending" size={16} />{ready === count ? 'Every lift is ready to go up' : ready === 1 ? '1 lift is ready to go up' : `${ready} lifts are ready to go up`}</p>
      )}
      {done ? (
        <div className="wk-go">
          <button type="button" className="btn-primary btn-lg" onClick={on.review}>See the session</button>
          {on.build && <button type="button" className="btn btn-lg" onClick={on.build}>Build another</button>}
        </div>
      ) : (
        <div className="wk-go is-one">
          <button type="button" data-start-workout className="btn-primary btn-lg" onClick={on.start} disabled={!count}>
            <Icon name="play" size={18} className="wk-solid" />Start workout
          </button>
          {on.saved && <button type="button" className="wk-swap" onClick={on.saved} aria-label="Do a different workout"><Glyph name="swap" size={21} w={1.9} /></button>}
        </div>
      )}
    </section>
  );
});

/** Shaped like the page it becomes, so nothing jumps when it lands. */
export function TodayWaiting() {
  return (
    <div className="wk" aria-busy="true" aria-label="Loading your session">
      <div className="wk-main">
        <div className="wk-stage"><div className="skeleton-text" style={{ width: '20%' }} /><div className="skeleton-title" style={{ width: '58%', height: 40, marginTop: 12 }} /><div className="skeleton-text" style={{ width: '66%', marginTop: 12 }} /><div className="skeleton wk-bodybox" /><div className="skeleton" style={{ height: 54, borderRadius: 999, marginTop: 18 }} /></div>
        <div className="skeleton" style={{ height: 300, borderRadius: 22 }} />
      </div>
      <div className="wk-side"><div className="skeleton" style={{ height: 128, borderRadius: 22 }} /><div className="skeleton" style={{ height: 210, borderRadius: 22 }} /></div>
    </div>
  );
}

/**
 * Today's plan, top to bottom. A row says what goes on the bar; the arrow is
 * the coach's next step up. Open one for how to do it, what it trains and
 * what you lifted last time.
 */
export const PlanList = memo(function PlanList({ exercises = [], groups = {}, equipMap = {}, suggestionByEx = {}, u }) {
  const [open, setOpen] = useState(null);
  if (!exercises.length) return null;
  const ids = exercises.map((e) => e.id);
  return (
    <section className="wk-part wk-part--plan" data-glide aria-labelledby="wk-plan-h">
      <h2 id="wk-plan-h" className="wk-h">Today&rsquo;s exercises</h2>
      <ol className="card wk-plan">
        {exercises.map((ex, i) => {
          const on = open === ex.id;
          const eq = equipMap[ex.id];
          const s = suggestionByEx[ex.id];
          const up = loadedTarget(s);
          const w = planWeight(ex.weight, u);
          const ss = groupPosition(ids, groups, i);
          const missing = eq?.missing?.length > 0;
          return (
            <li key={ex.id} className="wk-ex" data-glide data-open={on || undefined} data-ss={ss || undefined}>
              <button type="button" className="wk-ex__row" aria-expanded={on} onClick={() => setOpen(on ? null : ex.id)}>
                <i aria-hidden="true">{i + 1}</i>
                <span className="wk-ex__say">
                  <b>{exerciseLabel(ex.name)}</b>
                  <small>{ex.sets} × {ex.reps}{w ? `, ${w}` : ''}{ss && <em>Superset</em>}{missing && <em className="is-warn">Needs {eq.missing.join(', ').toLowerCase()}</em>}</small>
                </span>
                {up && <span className="wk-up" title="Ready to go up"><Icon name="trending" size={14} />{u.fmtWeight(s.suggested.weight)}</span>}
                <span className="wk-ex__chev"><Glyph name="right" size={16} w={2.3} /></span>
              </button>
              {on && (
                <div className="wk-ex__more" data-glide="in">
                  {Number(s?.current?.weight) > 0 && (
                    <p><span>Last time</span><b>{u.fmtWeight(s.current.weight)} × {s.current.reps}</b></p>
                  )}
                  {up && <p><span>Today try</span><b>{u.fmtWeight(s.suggested.weight)} × {s.suggested.reps}</b></p>}
                  <p><span>Trains</span><b>{[ex.primary_muscle, ...String(ex.secondary_muscles || '').split(',').map((m) => m.trim()).filter((m) => m && m !== ex.primary_muscle)].filter(Boolean).map((m, k) => (k ? words(m) : sentence(m))).join(', ') || '—'}</b></p>
                  {ex.equipment && <p><span>With</span><b>{sentence(ex.equipment)}</b></p>}
                  {(ex.cues || ex.notes) && <p className="is-say">{ex.cues || ex.notes}</p>}
                  {missing && !!eq.alternatives?.length && <p className="is-say">Not at your gym? Try {eq.alternatives.slice(0, 2).map((a) => a.name).join(' or ')}.</p>}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
});

const MARK = { done: 'Done', missed: 'Not done' };
/** Seven days. On a phone they are cards that open on today and slide both
 *  ways, so every name can be read; on a wide screen, a list. */
export const Week = memo(function Week({ days, onPick }) {
  const row = useRef(null);
  useLayoutEffect(() => {
    const at = row.current?.querySelector('[data-today]');
    if (at) row.current.scrollLeft = at.offsetLeft - row.current.offsetLeft - 16;
  }, [days[0]?.date]);
  const n = days.filter((d) => d.name).length;
  const done = days.filter((d) => d.kind === 'done').length;
  return (
    <section className="wk-part wk-part--week" data-glide aria-labelledby="wk-week-h">
      <h2 id="wk-week-h" className="wk-h">This week{n > 0 && <small>{done} of {n} done</small>}</h2>
      <ul className="wk-week" ref={row}>
        {days.map((d) => (
          <li key={d.date}>
            <button type="button" className="wk-day" data-kind={d.kind} data-today={d.isToday || undefined} aria-current={d.isToday ? 'date' : undefined} onClick={() => onPick(d)}>
              <span className="wk-day__when">{d.isToday ? 'Today' : d.day.slice(0, 3)} <i>{Number(d.date.slice(8))}</i></span>
              <b>{d.name || (d.kind === 'blank' ? 'Nothing logged' : 'Rest')}</b>
              <small>{d.kind === 'blank' ? '' : MARK[d.kind] || (d.minutes ? `${d.minutes} min` : d.count ? `${d.count} exercises` : '')}</small>
              <span className="wk-day__mark" aria-hidden="true">{d.kind === 'done' && <Icon name="check" size={14} />}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
});

export const Tools = memo(function Tools({ tools, locked }) {
  return (
    <section className="wk-part wk-part--tools" data-glide data-tour="workout-actions" aria-label="Workout tools">
      <div className="wk-tools">
        {tools.map(({ key, label, icon, tint, onClick }) => (
          <button key={key} type="button" className="card wk-tool" onClick={onClick}>
            <span className="cl-chip" style={{ '--t': `var(--m-${tint})`, '--tb': `var(--m-${tint}-bg)`, '--s': '42px' }}><Icon name={icon} size={20} /></span>
            <span>{label}</span>
          </button>
        ))}
      </div>
      {locked && <p className="wk-daynote">Your gym follows your coach&rsquo;s plan, so building your own sessions is turned off.</p>}
    </section>
  );
});
