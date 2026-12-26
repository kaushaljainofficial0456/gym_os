/**
 * SAVED WORKOUTS: the member's own workouts, a row each.
 *
 * A row says what it is and when it comes round. Tap it and it opens in
 * place with everything about it: the exercises, the days it repeats on,
 * and what you can do with it. "Do it today" is one tap from the list.
 *
 * A day holds one workout, so picking a day another one has moves it (the
 * note under the days says so before you tap). The coach's days are theirs.
 */
import { useEffect, useState } from 'react';
import { exerciseLabel } from '../../utils.js';
import { useGlide } from '../../design/motion/glide.js';
import { Sheet } from '../UI.jsx';
import Icon from '../Icon.jsx';
import Glyph from './glyphs.jsx';
import { planLine } from './plan.js';
import { DayNotes, DayPicker, dayList } from './days.jsx';

function Row({ w, days, taken, coachDays, open, onOpen, on, busy, u }) {
  const exs = w.exercises || [];
  // The days it really runs on: the coach's program wins on its own days.
  const runs = new Set([...days].filter((d) => !coachDays.has(d)));
  const sets = exs.reduce((a, e) => a + (Number(e.sets) || 0), 0);
  return (
    <li className="wk-saved" data-glide data-open={open || undefined}>
      <div className="wk-saved__row">
        <button type="button" className="wk-saved__main" aria-expanded={open} onClick={onOpen}>
          <span className="wk-pickrow__say">
            <b>{w.name}</b>
            <small>{exs.length} {exs.length === 1 ? 'exercise' : 'exercises'}{runs.size ? `, every ${dayList(runs)}` : `, ${sets} sets`}</small>
          </span>
          <Glyph name="right" size={17} w={2.2} className="cl-chev" />
        </button>
        <button type="button" className="wk-today" onClick={on.today} disabled={busy} data-loading={busy ? 'true' : undefined} aria-label={`Do ${w.name} today`}>Do today</button>
      </div>
      {open && (
        <div className="wk-saved__more" data-glide="in">
          <ol className="wk-lines">
            {exs.map((e, i) => <li key={e.id || i}><span>{exerciseLabel(e.name)}</span><small>{planLine(e, u)}</small></li>)}
          </ol>
          <p className="wk-label">Repeat every week</p>
          <DayPicker value={days} onToggle={on.day} taken={taken} locked={coachDays} label={`Days ${w.name} repeats on`} />
          <DayNotes value={days} taken={taken} locked={coachDays} />
          <div className="wk-saved__do">
            <button type="button" onClick={on.edit}><Glyph name="edit" size={17} w={1.8} />Edit</button>
            <button type="button" onClick={on.share} aria-label={`Share ${w.name}`}><Glyph name="share" size={17} w={1.8} />Share</button>
            <button type="button" className="is-bad" onClick={on.remove} aria-label={`Delete ${w.name}`}><Glyph name="bin" size={17} w={1.8} />Delete</button>
          </div>
        </div>
      )}
    </li>
  );
}

export default function SavedWorkouts({ open, onClose, planner, coachDays, u, onNew, onEdit, onDoToday, onShare, onDelete, onSetDays, busyId }) {
  const [at, setAt] = useState(null);
  const glide = useGlide(360);
  useEffect(() => { if (!open) setAt(null); }, [open]);
  // Newest first: what was just built or copied is what is wanted next.
  const workouts = [...(planner?.workouts || [])].sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  const schedule = planner?.schedule || [];
  const daysOf = (id) => new Set(schedule.filter((s) => s.workout_id === id).map((s) => s.day_of_week));
  const takenFor = (id) => {
    const out = {};
    for (const s of schedule) {
      if (s.workout_id === id) continue;
      const other = workouts.find((x) => x.id === s.workout_id);
      if (other) out[s.day_of_week] = other.name;
    }
    return out;
  };
  return (
    <Sheet open={open} onClose={onClose} title="Saved workouts" sub="Do one today, or repeat it every week" wide
      footer={<button type="button" className="btn-primary btn-lg btn-block" onClick={onNew}><Icon name="plus" size={18} strokeWidth={2.3} />Build a workout</button>}>
      <div className="wk-sheet" ref={glide}>
        {!planner && <div className="wk-waiting" aria-label="Loading your workouts">{[0, 1, 2, 3].map((i) => <span key={i} className="skeleton" />)}</div>}
        {planner && !workouts.length && <p className="wk-none">Nothing saved yet. Build a workout once and it is here every time you train.</p>}
        {workouts.length > 0 && (
          <ul className="card cl-list wk-savedlist">
            {workouts.map((w) => {
              const days = daysOf(w.id);
              return (
                <Row key={w.id} w={w} u={u} days={days} taken={takenFor(w.id)} coachDays={coachDays} busy={busyId === w.id} open={at === w.id} onOpen={() => setAt(at === w.id ? null : w.id)}
                  on={{
                    today: () => onDoToday(w), edit: () => onEdit(w, [...days]), share: () => onShare(w), remove: () => onDelete(w),
                    day: (d) => {
                      const next = new Set(days);
                      if (next.has(d)) next.delete(d); else next.add(d);
                      onSetDays(w, [...next], d, !days.has(d));
                    },
                  }} />
              );
            })}
          </ul>
        )}
      </div>
    </Sheet>
  );
}
