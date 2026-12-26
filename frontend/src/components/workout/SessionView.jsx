/**
 * The session itself, built to be used at arm's length between sets.
 *
 *  - ONE clock, start to finish (ml/docs/SESSION_INTENSITY_DESIGN_NOTE.md
 *    §5b: no per-set or rest timers -- a settled product decision, because
 *    the session duration is the calorie model's input).
 *  - ONE SET AT A TIME. The set you are on is the big one: two numbers with a
 *    less and a more either side, and one wide button to say it is done. The
 *    others are a line each, above and below it. Tap a line to change it.
 *  - The coach's numbers and the last session's are in view, so the
 *    question "what do I put on the bar?" is answered where it is asked.
 *  - The order is the member's: drag the three-line handle (or use the
 *    arrow keys on it) at any point in the session. Two neighbours can be
 *    linked into a superset, and a drop set is one tap after any set.
 *    Neither adds a rest timer -- the one-clock rule above still holds.
 *
 * A tick changes the numbers of one card, so one card is drawn again (each
 * is memoised, with handlers that keep their identity: acts.js), and nothing
 * is animated by its height: the cards move by `translate` (useGlide).
 *
 * Presentation only -- every change goes back through Workout.jsx.
 */
import { Fragment, memo, useEffect, useRef, useState } from 'react';
import { exerciseLabel } from '../../utils.js';
import WeightInput from '../WeightInput.jsx';
import Icon from '../Icon.jsx';
import Glyph from './glyphs.jsx';
import Stepper from './Stepper.jsx';
import { Roll } from '../../design/motion/roll.jsx';
import { useGlide } from '../../design/motion/glide.js';
import { loadedTarget, repsText } from './plan.js';
import { useDragSort } from './useDragSort.js';
import { groupPosition, isLinked, setLabels } from './supersets.js';
import { shortNumber, toUnit } from './volume.js';

export const clock = (sec) => {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const r = String(s % 60).padStart(2, '0');
  return h ? `${h}:${m}:${r}` : `${m}:${r}`;
};

/** Active seconds: wall clock since the start, minus time spent paused. */
const activeSeconds = (startedAt, pausedAt, pausedMs) => {
  if (!startedAt) return 0;
  const end = pausedAt || Date.now();
  return Math.max(0, Math.floor((end - startedAt - (pausedMs || 0)) / 1000));
};

/** Progress as the session is laid out: a piece for each exercise, as long as
 *  its sets, filling as they are done. */
const Pieces = memo(function Pieces({ parts }) {
  return <span className="wk-pieces" aria-hidden="true">{parts.map((p) => <i key={p.id} style={{ flexGrow: p.total || 1 }}><b style={{ transform: `scaleX(${p.total ? p.done / p.total : 0})` }} /></i>)}</span>;
});

/**
 * LIVE VOLUME beside the clock: reps × weight over every set ticked so far,
 * in the member's unit. It rolls up to the new total and the amount just
 * added floats off it ("+600"), so a tick is felt as progress. A bodyweight
 * session shows reps instead of "0 kg". Tap it for the breakdown.
 */
const VolumeBox = memo(function VolumeBox({ kg, reps, imperial, onOpen }) {
  const unit = imperial ? 'lb' : 'kg';
  const weighted = kg > 0 || reps === 0;
  const target = weighted ? toUnit(kg, imperial) : reps;
  const [plus, setPlus] = useState(null);
  const was = useRef(target);
  useEffect(() => {
    const by = target - was.current;
    was.current = target;
    if (by <= 0) return undefined;
    setPlus({ by, id: Date.now() });
    const h = setTimeout(() => setPlus(null), 1100);
    return () => clearTimeout(h);
  }, [target]);
  const label = weighted ? 'Volume' : 'Reps';
  return (
    <button type="button" className="wk-vol" onClick={() => onOpen()} aria-label={`${label} so far: ${Math.round(target).toLocaleString('en-IN')}${weighted ? ` ${unit}` : ''}. Show the breakdown`}>
      <span>{label}</span>
      <b><Roll value={target} from={target} format={shortNumber} />{weighted && <small>{unit}</small>}</b>
      {plus && <i key={plus.id} aria-hidden="true">+{shortNumber(plus.by)}</i>}
    </button>
  );
});

function Clock({ startedAt, pausedAt, pausedMs }) {
  // The clock owns its tick: only these digits change each second.
  const [elapsed, setElapsed] = useState(() => activeSeconds(startedAt, pausedAt, pausedMs));
  useEffect(() => {
    const tick = () => setElapsed(activeSeconds(startedAt, pausedAt, pausedMs));
    tick();
    if (pausedAt || !startedAt) return undefined;
    const h = setInterval(tick, 1000);
    return () => clearInterval(h);
  }, [startedAt, pausedAt, pausedMs]);
  return <div className="wk-clock" role="timer" aria-live="off">{clock(elapsed)}</div>;
}

export const PlayerHeader = memo(function PlayerHeader({ name, startedAt, pausedAt, pausedMs, parts, doneSets, totalSets, volumeKg, bodyReps, imperial, on }) {
  const paused = !!pausedAt;
  /* It sits under the app header once the page scrolls. Its size never
     changes, only its edges: they reach the sides of the screen, so nothing
     is seen sliding past beside it. */
  const sentinel = useRef(null);
  const [stuck, setStuck] = useState(false);
  useEffect(() => {
    const el = sentinel.current;
    if (!el || typeof IntersectionObserver === 'undefined') return undefined;
    const top = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--app-top')) || 64;
    const io = new IntersectionObserver(([e]) => setStuck(!e.isIntersecting && e.boundingClientRect.top < top + 20),
      { rootMargin: `-${Math.round(top + 1)}px 0px 0px 0px` });
    io.observe(el);
    return () => io.disconnect();
  }, []);
  return (
    <>
      <div ref={sentinel} className="wk-player-mark" aria-hidden="true" />
      <section className="wk-player" data-paused={paused || undefined} data-stuck={stuck || undefined} aria-label="Session">
        <div className="wk-player__row">
          <div className="wk-player__main">
            <p>{paused ? 'Paused' : name || 'Session'}</p>
            <Clock startedAt={startedAt} pausedAt={pausedAt} pausedMs={pausedMs} />
          </div>
          <VolumeBox kg={volumeKg} reps={bodyReps} imperial={imperial} onOpen={on.volume} />
          <button type="button" className="wk-pause" onClick={() => (paused ? on.resume() : on.pause())} aria-label={paused ? 'Resume session' : 'Pause session'}>
            <Icon key={paused} name={paused ? 'play' : 'pause'} size={21} strokeWidth={2.6} className={paused ? 'wk-solid' : undefined} />
          </button>
        </div>
        <div className="wk-player__way" role="img" aria-label={`${doneSets} of ${totalSets} sets done`}>
          <Pieces parts={parts} />
          <small><b>{doneSets}</b> of {totalSets}</small>
        </div>
      </section>
    </>
  );
});

/** What each row is called out loud: "Set 2", "Drop set 1". */
function rowNames(sets) {
  let n = 0;
  let d = 0;
  return sets.map((s) => (s.drop ? `Drop set ${(d += 1)}` : `Set ${(n += 1)}`));
}

const buzz = () => { try { navigator.vibrate?.(12); } catch { /* not supported */ } };

/** The set you are on. */
function SetNow({ name, set, u, onPatch, onToggle }) {
  const reps = Number(set.reps) || 0;
  const shown = Number(u.weightNum(set.weight, { decimals: 1 })) || 0;
  // Small weights move in small steps: a 2.5 kg jump on a 6 kg dumbbell is a
  // different exercise.
  const step = u.isImperial ? (by) => (shown + by * 0.1 < 20 ? 2.5 : 5) : (by) => (shown + by * 0.1 < 10 ? 1 : 2.5);
  const word = name.toLowerCase();
  return (
    <div className="wk-now" data-glide="in">
      <div className="wk-now__fields">
        <Stepper label="Reps" name={`${word} reps`} less={reps > 0} onStep={(by) => onPatch('reps', Math.max(0, (Number(set.reps) || 0) + by))}>
          <input type="number" inputMode="numeric" min={0} value={set.reps} aria-label={`${name} reps`} onChange={(e) => onPatch('reps', e.target.value)} onFocus={(e) => e.target.select()} />
        </Stepper>
        <Stepper label={u.isImperial ? 'lb' : 'kg'} name={`${word} weight`} less={shown > 0} onStep={(by) => onPatch('weight', u.toKg(String(Math.max(0, Math.round((shown + by * step(by)) * 10) / 10))))}>
          <WeightInput valueKg={set.weight} ariaLabel={`${name} weight in ${u.isImperial ? 'pounds' : 'kilograms'}`} onChangeKg={(kg) => onPatch('weight', kg)} />
        </Stepper>
      </div>
      <button type="button" className={`${set.done ? 'btn' : 'btn-primary'} wk-now__do`} aria-pressed={!!set.done} aria-label={`Mark ${word} ${set.done ? 'not done' : 'done'}`}
        onClick={() => { if (!set.done) buzz(); onToggle(); }}>
        {set.done ? `Undo ${word}` : <><Glyph name="tick" size={20} w={2.6} />{name} done</>}
      </button>
    </div>
  );
}

function SetRow({ label, name, set, now, u, onPatch, onToggle, onOpen }) {
  const w = Number(u.weightNum(set.weight, { decimals: 1 })) || 0;
  return (
    <div className="wk-set" data-glide="in" data-now={now || undefined} data-done={set.done || undefined}>
      <div className="wk-set__line">
        <span className="wk-set__n" data-drop={set.drop || undefined} title={set.drop ? 'Drop set: same move, lighter, no rest' : undefined}>{label}</span>
        <button type="button" className="wk-set__v" onClick={onOpen} aria-expanded={now} aria-label={`${name}: ${set.reps || 0} reps${w ? `, ${w} ${u.isImperial ? 'pounds' : 'kilograms'}` : ''}. Change it`}>
          {now ? <span>{name}</span> : <><b>{set.reps || 0}</b><small>reps</small>{w > 0 && <><b>{w}</b><small>{u.isImperial ? 'lb' : 'kg'}</small></>}</>}
        </button>
        {!now && (
          <button type="button" className="wk-check" aria-pressed={!!set.done} aria-label={`Mark ${name.toLowerCase()} ${set.done ? 'not done' : 'done'}`}
            onClick={() => { if (!set.done) buzz(); onToggle(); }}><Glyph name="tick" size={19} w={2.8} /></button>
        )}
      </div>
      {now && <SetNow name={name} set={set} u={u} onPatch={onPatch} onToggle={onToggle} />}
    </div>
  );
}

/** The three-line handle that reorders a card (see useDragSort). */
export function Grip({ name, grip }) {
  return (
    <button type="button" className="wk-grip" {...grip} aria-label={`Move ${name}. Drag, or use the arrow keys.`} title="Drag to reorder"><Glyph name="grip" size={21} w={2} /></button>
  );
}

/**
 * One exercise in the session.
 *
 *  - The ring on the left fills with the sets done; the minus inside it takes
 *    the exercise out of today (asked first -- see Workout.jsx). A finished
 *    exercise shows a tick there instead: a tick that deletes would be a trap.
 *  - The lines on the right drag it to a new place in the order.
 *  - Inside: the sets, "Add set", and "Drop set", a lighter set straight
 *    after the one just done.
 */
export const ExerciseCard = memo(function ExerciseCard({ ex, sets, open, suggestion, u, act, grip, cardRef, style, dragging, groupPos }) {
  const [chosen, setChosen] = useState(null);          // a set opened by hand
  const done = sets.filter((s) => s.done).length;
  const complete = sets.length > 0 && done === sets.length;
  const upNext = sets.findIndex((s) => !s.done);
  const now = chosen != null && chosen < sets.length ? chosen : upNext;
  const name = exerciseLabel(ex.name);
  const labels = setLabels(sets);
  const names = rowNames(sets);
  const drops = sets.filter((s) => s.drop).length;
  const last = Number(suggestion?.current?.weight) > 0 ? suggestion : null;
  const target = loadedTarget(last);
  const full = 2 * Math.PI * 18;

  /* The next exercise opened by itself: bring it into view if the one before
     it left it above the clock or too far down. */
  const el = useRef(null);
  const wasOpen = useRef(open);
  useEffect(() => {
    if (open && !wasOpen.current && el.current) {
      const r = el.current.getBoundingClientRect();
      if (r.top < 170 || r.top > window.innerHeight * 0.62) el.current.scrollIntoView({ block: 'start', behavior: 'smooth' });
    }
    if (!open) setChosen(null);
    wasOpen.current = open;
  }, [open]);

  return (
    <section ref={(n) => { el.current = n; cardRef?.(n); }} style={style} className={`card wk-exc${dragging ? ' is-dragging' : ''}`} data-glide data-open={open || undefined} data-done={complete || undefined} data-ss={groupPos || undefined} aria-label={name}>
      <div className="wk-exc__head">
        <button type="button" className="wk-ring" disabled={complete} onClick={() => act.remove(ex.id)} aria-label={complete ? `${name} is done` : `Remove ${name} from this session`} title={complete ? undefined : 'Remove from this session'}>
          <svg viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="18" /><circle cx="20" cy="20" r="18" strokeDasharray={`${full} ${full}`} style={{ strokeDashoffset: full * (1 - (sets.length ? done / sets.length : 0)), opacity: done ? 1 : 0 }} /></svg>
          {complete ? <span className="wk-ring__tick"><Glyph name="tick" size={19} w={2.8} /></span> : <Glyph name="minus" size={16} w={2.4} />}
        </button>
        <button type="button" className="wk-exc__toggle" onClick={() => act.open(open ? null : ex.id)} aria-expanded={open}>
          <b>{name}</b>
          <small>{complete ? `${sets.length} ${sets.length === 1 ? 'set' : 'sets'} done` : done ? `${done} of ${sets.length} sets` : `${sets.length} ${sets.length === 1 ? 'set' : 'sets'}`}{!complete && ex.reps ? `, ${repsText(ex.reps)}` : ''}{drops > 0 && <em>{drops === 1 ? '1 drop' : `${drops} drops`}</em>}</small>
        </button>
        {grip && <Grip name={name} grip={grip} />}
      </div>

      {open && (
        <div className="wk-sets">
          {last && (
            <div className="wk-last">
              <span>Last time <b>{u.fmtWeight(last.current.weight)} × {last.current.reps}</b></span>
              {target
                ? (sets.some((st) => !st.done && Number(st.weight) !== Number(target.suggested.weight))
                  ? <button type="button" onClick={() => act.useTarget(ex.id, target.suggested)} aria-label={`Use ${u.fmtWeight(target.suggested.weight)} for ${target.suggested.reps} reps`}><Icon name="trending" size={15} />{u.fmtWeight(target.suggested.weight)}</button>
                  : <span>Going up <b>{u.fmtWeight(target.suggested.weight)}</b></span>)
                : last.suggested.reps > last.current.reps && <span>Aim for <b>{last.suggested.reps} reps</b></span>}
            </div>
          )}
          {sets.map((st, i) => (
            <SetRow key={i} label={labels[i]} name={names[i]} set={st} u={u} now={i === now}
              onOpen={() => setChosen(i === now && chosen != null ? null : i)}
              onPatch={(field, value) => act.patch(ex.id, i, field, value)}
              onToggle={() => { setChosen(null); act.tick(ex.id, i); }} />
          ))}
          <div className="wk-more" data-glide>
            <button type="button" onClick={() => act.addSet(ex.id)} disabled={sets.length >= 20}><Icon name="plus" size={16} strokeWidth={2.2} />Add set</button>
            <button type="button" onClick={() => act.addDrop(ex.id)} disabled={!sets.length || sets.length >= 20} title="Same exercise, lighter weight, no rest"><Glyph name="drop" size={16} />Drop set</button>
            <button type="button" className="is-less" onClick={() => act.removeSet(ex.id, sets.length - 1)} disabled={sets.length <= 1} aria-label="Remove the last set" title="Remove the last set"><Glyph name="minus" size={17} w={2.4} /></button>
          </div>
        </div>
      )}
    </section>
  );
  // `grip` and `cardRef` are new on every render and only matter when the
  // order does, which `at` says.
}, (a, b) => ['ex', 'sets', 'open', 'suggestion', 'u', 'act', 'dragging', 'groupPos', 'at'].every((k) => a[k] === b[k]) && a.style?.transform === b.style?.transform);

/**
 * Between two cards: tap to do them as a superset, tap again to undo.
 *
 * Linked, the pair is joined by one line that runs THROUGH the pill: it
 * drops from the exercise above and curves into the pill's right end, and
 * leaves from its left end, curving down into the exercise below -- so it
 * reads as "this, then that" instead of a rule struck through the label.
 * The curves draw themselves in when the link is made.
 */
export function SupersetLink({ linked, onToggle, a, b, hidden }) {
  return (
    <div className={`wk-link${linked ? ' is-on' : ''}`} data-glide style={hidden ? { visibility: 'hidden' } : undefined}>
      <span className="wk-link__pill">
        {linked && <span className="wk-link__arc wk-link__arc--in" aria-hidden="true" />}
        <button type="button" className="wk-link__btn" aria-pressed={linked} onClick={onToggle}
          aria-label={linked ? `${a} and ${b} are a superset. Tap to separate them.` : `Make ${a} and ${b} a superset`}
          title={linked ? 'Tap to separate' : 'Do these back to back, then rest'}>
          <Glyph name="link" size={14} w={2} />
          Superset
          {linked && <Glyph name="close" size={13} w={2.4} />}
        </button>
        {linked && <span className="wk-link__arc wk-link__arc--out" aria-hidden="true" />}
      </span>
    </div>
  );
}

/**
 * A list of exercises that can be dragged into a new order, with the
 * superset link between each pair. Used by the session and the builder,
 * so both read and work the same way.
 *
 * renderItem(item, { cardRef, style, grip, dragging, groupPos, at }) draws one.
 */
export function SortableExercises({ items, groups = {}, onMove, onToggleLink, renderItem, edges, className = '' }) {
  const ids = items.map((e) => e.key ?? e.id);
  const nameOf = (id) => exerciseLabel(items[ids.indexOf(id)]?.name || 'Exercise');
  const sort = useDragSort({ ids, onMove, nameOf, edges });
  const glide = useGlide(360);
  return (
    <div ref={glide} className={`wk-exlist${sort.drag ? ' is-sorting' : ''} ${className}`}>
      {items.map((it, i) => {
        const id = ids[i];
        return (
          <Fragment key={id}>
            {renderItem(it, {
              cardRef: sort.itemRef(id),
              style: sort.styleFor(id),
              grip: sort.handleProps(id),
              dragging: sort.drag?.id === id,
              groupPos: groupPosition(ids, groups, i),
              at: ids.join(),
            })}
            {i < items.length - 1 && onToggleLink && (
              <SupersetLink linked={isLinked(ids, groups, i)} hidden={!!sort.drag} onToggle={() => onToggleLink(i)}
                a={exerciseLabel(it.name)} b={exerciseLabel(items[i + 1].name)} />
            )}
          </Fragment>
        );
      })}
      <div className="sr-only" aria-live="polite">{sort.announcement}</div>
    </div>
  );
}
