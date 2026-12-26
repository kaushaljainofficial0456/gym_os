/**
 * THREE WEEKS OF DAYS, one swipe a week, each with its calories as a ring.
 * It answers "how has the week gone" and is how you get to another day.
 * One marker for the whole strip slides to the day you choose.
 */
import { memo, useEffect, useLayoutEffect, useRef } from 'react';
import { fmtDay } from '../progress/model.js';
import { still } from '../../../design/motion/roll.jsx';
import { dayName, left, n0, weeksOf } from './day.js';

const R = 15.5;
const C = 2 * Math.PI * R;
const LETTERS = ['S', 'M', 'T', 'W', 'T', 'F', 'S'];

export default memo(function DayStrip({ from, to, day, today, days, target, onPick }) {
  const box = useRef(null);
  const placed = useRef(null);
  const weeks = weeksOf(from, to);
  const all = weeks.flat();
  const at = all.indexOf(day);
  const week = Math.floor(at / 7);

  // Its week is brought into view: at once when the strip first draws or
  // shows other weeks, gliding when the day was chosen from here.
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || week < 0) return;
    const x = week * el.clientWidth;
    if (placed.current === from && Math.abs(el.scrollLeft - x) > 2) el.scrollTo({ left: x, behavior: still() ? 'auto' : 'smooth' });
    else el.scrollLeft = x;
    placed.current = from;
  }, [week, from]);

  // Turned on its side, or the window resized: a week is a new width, so the
  // same place is no longer the same week.
  const at0 = useRef(week); at0.current = week;
  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    let wide = el.clientWidth;
    const ro = new ResizeObserver(() => { if (el.clientWidth !== wide) { wide = el.clientWidth; el.scrollLeft = Math.max(0, at0.current) * wide; } });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const move = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    const next = step && all[at + step];
    if (!next) return;
    e.preventDefault();
    onPick(next);
    box.current.querySelector(`[data-day="${next}"]`)?.focus({ preventScroll: true });
  };

  return (
    <div className="nt-strip" ref={box} role="group" aria-label="Choose a day" onKeyDown={move}>
      <div className="nt-strip-in" style={{ '--weeks': weeks.length }}>
        <i className="nt-strip-mark" aria-hidden="true" style={{ transform: `translateX(${Math.max(0, at) * 100}%)` }} />
        {weeks.map((w) => (
          <div key={w[0]} className="nt-week">
            {w.map((k) => {
              const eaten = days?.[k]?.eaten.calories || 0;
              const share = target?.calories ? Math.min(1, left(target.calories, eaten).share) : eaten ? 1 : 0;
              const on = k === day;
              return (
                <button key={k} type="button" data-day={k} data-today={k === today || undefined} aria-pressed={on} tabIndex={on ? 0 : -1}
                  onClick={() => onPick(k)} aria-label={`${dayName(k, today)}${k < today ? '' : `, ${fmtDay(k)}`}: ${eaten ? `${n0(eaten)} kcal` : 'nothing logged'}`}>
                  <span>{LETTERS[new Date(`${k}T00:00:00Z`).getUTCDay()]}</span>
                  <svg viewBox="0 0 38 38" aria-hidden="true">
                    <circle cx="19" cy="19" r={R} />
                    <circle cx="19" cy="19" r={R} className="is-eaten" strokeDasharray={C} style={{ strokeDashoffset: C * (1 - share), opacity: share ? 1 : 0 }} />
                  </svg>
                  <b>{Number(k.slice(8))}</b>
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
});
