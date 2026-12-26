/**
 * A MONTH AT A TIME. Swipe it, or use the arrows; the months sit side by
 * side on one strip that slides, so nothing is redrawn while it moves. The
 * mark on the picked day glides from one day to the next.
 */
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { DAYS, addDays, addMonths, clamp, dayName, daysIn, monthGrid, monthName, monthOf, monthParts, parts, todayKey, weekday, within } from './dates.js';
import { tick } from './feel.js';
import { Chevron } from './glyphs.jsx';

const Month = memo(function Month({ m, at, value, focus, today, min, max, onPick, shown }) {
  const rows = monthGrid(m);
  let mark = null;
  if (value && monthOf(value) === m) {
    const lead = weekday(`${value.slice(0, 8)}01`);
    const at = parts(value).day - 1 + lead;
    mark = { transform: `translate3d(${(at % 7) * 100}%, ${Math.floor(at / 7) * 100}%, 0)` };
  }
  return (
    <div className="pk-month" role="grid" aria-label={monthName(m)} aria-hidden={shown ? undefined : true} style={{ '--m': at }}>
      {mark && <i className="pk-mark" aria-hidden="true" style={mark} />}
      {rows.map((row, r) => (
        <div className="pk-week" role="row" key={r}>
          {row.map((key, c) => (key ? (
            <button type="button" role="gridcell" key={key} data-day={key} aria-label={dayName(key)} aria-selected={key === value}
              aria-current={key === today ? 'date' : undefined} disabled={!within(key, min, max)}
              tabIndex={shown && key === focus ? 0 : -1} data-first={shown && key === focus ? '' : undefined}
              onClick={() => onPick(key)}><span>{parts(key).day}</span></button>
          ) : <span role="gridcell" key={`e${c}`} />))}
        </div>
      ))}
    </div>
  );
});

/** @param start  the day to open at when nothing is picked yet
 *  @param onTitle  called with the day in hand when the month's name is pressed */
export default function Calendar({ value, start, onPick, min, max, today = todayKey(), onTitle, titleOpen }) {
  const [focus, setFocus] = useState(() => clamp(start || value || today, min, max));
  const [at, setAt] = useState(() => monthOf(focus));
  // Months are placed from the one it opened on: counted from year 0 the
  // strip would sit millions of pixels away, where a browser rounds.
  const [base] = useState(at);
  const was = useRef(at);
  const jump = Math.abs(at - was.current) > 1;
  useEffect(() => { was.current = at; }, [at]);
  const [way, setWay] = useState(null);
  const box = useRef(null);
  const strip = useRef(null);
  const moveFocus = useRef(false);

  const first = min ? monthOf(min) : -Infinity;
  const last = max ? monthOf(max) : Infinity;
  const turn = useCallback((n) => {
    setAt((m) => {
      const to = Math.max(first, Math.min(last, m + n));
      if (to !== m) {
        setWay(n > 0 ? 'next' : 'prev');
        setFocus((f) => clamp(addMonths(f, to - monthOf(f)), min, max));
      }
      return to;
    });
  }, [first, last, min, max]);

  // A day chosen from outside (Today, Yesterday) brings its month along.
  const given = useRef(value);
  useEffect(() => {
    if (!value || value === given.current) return;
    given.current = value;
    const m = monthOf(value);
    setAt((was) => { if (m !== was) setWay(m > was ? 'next' : 'prev'); return m; });
    setFocus(value);
  }, [value]);

  useEffect(() => {
    if (!moveFocus.current) return;
    moveFocus.current = false;
    box.current?.querySelector(`[data-day="${focus}"]`)?.focus({ preventScroll: true });
  }, [focus, at]);

  const onKeyDown = (e) => {
    const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[e.key];
    let to;
    if (by) to = addDays(focus, by);
    else if (e.key === 'Home') to = addDays(focus, -weekday(focus));
    else if (e.key === 'End') to = addDays(focus, 6 - weekday(focus));
    else if (e.key === 'PageUp' || e.key === 'PageDown') to = addMonths(focus, (e.key === 'PageUp' ? -1 : 1) * (e.shiftKey ? 12 : 1));
    else return;
    e.preventDefault();
    to = clamp(to, min, max);
    moveFocus.current = true;
    const m = monthOf(to);
    if (m !== at) { setWay(m > at ? 'next' : 'prev'); setAt(m); }
    setFocus(to);
  };

  /* Swiping. The strip follows the finger by writing one variable; React
     hears about it once, on release. */
  const dragged = useRef(false);
  const onPointerDown = (e) => {
    if (e.button) return;
    const el = strip.current;
    const x0 = e.clientX; const y0 = e.clientY; const t0 = performance.now();
    const w = el.parentElement.clientWidth;
    let dx = 0; let on = false;
    dragged.current = false;
    const move = (ev) => {
      dx = ev.clientX - x0;
      if (!on) {
        if (Math.abs(ev.clientY - y0) > 10 && Math.abs(ev.clientY - y0) > Math.abs(dx)) { done(); return; }
        if (Math.abs(dx) < 8) return;
        on = true; dragged.current = true;
        el.dataset.held = '';
      }
      const stuck = (dx > 0 && at <= first) || (dx < 0 && at >= last);
      el.style.setProperty('--dx', `${stuck ? dx * 0.25 : dx}px`);
    };
    const done = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', done);
      delete el.dataset.held;
      el.style.setProperty('--dx', '0px');
      setTimeout(() => { dragged.current = false; }, 0);
    };
    const up = () => {
      const quick = Math.abs(dx) / Math.max(1, performance.now() - t0) > 0.35;
      const go = on && (Math.abs(dx) > w * 0.28 || (quick && Math.abs(dx) > 24));
      done();
      if (go) turn(dx < 0 ? 1 : -1);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', done);
  };
  const pick = useCallback((key) => { if (dragged.current) return; tick(); setFocus(key); onPick(key); }, [onPick]);

  return (
    <div className="pk-cal" ref={box}>
      <div className="pk-cal-head">
        <button type="button" className="pk-title" onClick={() => onTitle?.(focus)} aria-expanded={titleOpen} aria-label={`${monthName(at)}. Choose another month or year`}>
          <span key={at} data-way={way || undefined}>{monthName(at)}</span><Chevron way="down" />
        </button>
        <button type="button" className="pk-step" onClick={() => turn(-1)} disabled={at <= first} aria-label="Previous month"><Chevron way="left" /></button>
        <button type="button" className="pk-step" onClick={() => turn(1)} disabled={at >= last} aria-label="Next month"><Chevron way="right" /></button>
      </div>
      <div className="pk-weekdays" aria-hidden="true">{DAYS.map((d) => <span key={d}>{d.slice(0, 3)}</span>)}</div>
      <div className="pk-window" onPointerDown={onPointerDown} onKeyDown={onKeyDown}>
        <div className="pk-strip" ref={strip} style={{ '--at': at - base }} data-jump={jump || undefined}>
          {[at - 1, at, at + 1].filter((m) => m >= first && m <= last).map((m) => (
            <Month key={m} m={m} at={m - base} value={value} focus={focus} today={today} min={min} max={max} onPick={pick} shown={m === at} />
          ))}
        </div>
      </div>
      <p className="pk-hear" aria-live="polite">{monthName(at)}</p>
    </div>
  );
}

/** Day, month and year as three numbers, kept to a real date. */
export function fit(year, month, day) { return Math.min(day, daysIn(year, month)); }
export { monthParts };
