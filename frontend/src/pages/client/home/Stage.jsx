/**
 * THE STAGE: this week, one day at a time.
 *
 * It opens on today, and today is what the page is for: what you are
 * training, how much of it, and the one button that starts it. The row of
 * days above it is the week. Tap a day, or swipe the stage, and that day
 * steps in from its side: what you did on Thursday, what is waiting on
 * Monday.
 *
 * Nothing here waits for the week to arrive. Today comes with the page, and
 * the seven days are known from the calendar; what each one held fills in.
 */
import { memo, useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import Art from '../../../components/Art.jsx';
import { planLine } from '../../../components/workout/plan.js';
import { still } from '../../../design/motion/roll.jsx';
import { exerciseLabel } from '../../../utils.js';
import { shiftDay } from '../progress/model.js';
import { LETTERS, artFor, dayName, dayView, nextWord, sentence, todayView, weekOf, weekday } from './model.js';

export function Hello({ name }) {
  return (
    <p className="hm-hello">
      <span>Hi {name.split(' ')[0]}</span>
      <time>{new Date().toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</time>
    </p>
  );
}

const Tick = ({ size = 15 }) => (
  <svg width={size} height={size} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m3.4 8.6 3 3 6.2-7" /></svg>
);

const SAID = { done: 'done', going: 'under way', today: 'planned', planned: 'planned', missed: 'not done', rest: 'rest day', none: 'nothing planned', blank: 'nothing logged' };

function Week({ dates, today, day, views, onPick }) {
  const at = Math.max(0, dates.indexOf(day));
  const box = useRef(null);
  const move = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    const next = step && dates[at + step];
    if (!next) return;
    e.preventDefault();
    onPick(next);
    box.current.querySelector(`[data-day="${next}"]`)?.focus({ preventScroll: true });
  };
  return (
    <div className="hm-week" role="group" aria-label="This week" onKeyDown={move} ref={box}>
      <i className="hm-week-mark" aria-hidden="true" style={{ transform: `translateX(${at * 100}%)` }} />
      {dates.map((k, i) => {
        const v = views[k];
        const on = k === day;
        return (
          <button key={k} type="button" data-day={k} data-kind={v?.kind} data-today={k === today || undefined} aria-pressed={on} tabIndex={on ? 0 : -1}
            onClick={() => onPick(k)} aria-label={`${weekday(k)}${k === today ? ', today' : ''}${v ? `: ${v.kind === 'rest' || v.kind === 'blank' || v.kind === 'none' ? '' : `${v.title}, `}${SAID[v.kind]}` : ''}`}>
            <span>{LETTERS[i]}</span>
            <b>{v?.kind === 'done' ? <Tick /> : Number(k.slice(8))}</b>
          </button>
        );
      })}
    </div>
  );
}

/** The stage follows the finger, and lets go into the next day. Only a clear
 *  sideways move counts: the page still scrolls from here. */
function useSwipe(turn) {
  const live = useRef(turn);
  live.current = turn;
  const stop = useRef(null);
  return useCallback((el) => {
    stop.current?.();
    stop.current = null;
    if (!el || !window.PointerEvent) return;
    let from = null; let going = false; let x = 0; let raf = 0;
    const panel = () => el.querySelector('.hm-day');
    const draw = () => {
      raf = 0;
      const p = panel();
      if (!p || !going) return;
      const pull = live.current(Math.sign(-x), true) ? x : x * 0.22;   // nothing further: it resists
      p.style.translate = `${pull}px 0`;
      p.style.opacity = String(1 - Math.min(0.55, Math.abs(pull) / 420));
    };
    const down = (e) => {
      if (e.pointerType !== 'touch' || !e.isPrimary || e.clientX < 24) return;   // the edge is the phone's own Back
      from = { x: e.clientX, y: e.clientY, t: e.timeStamp }; going = false; x = 0;
    };
    const move = (e) => {
      if (!from) return;
      const dx = e.clientX - from.x; const dy = e.clientY - from.y;
      if (!going) {
        if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { from = null; return; }
        if (Math.abs(dx) < 12 || Math.abs(dx) < Math.abs(dy) * 1.4) return;
        going = true;
        try { el.setPointerCapture(e.pointerId); } catch { /* it has already gone */ }
      }
      x = dx;
      if (!still()) raf ||= requestAnimationFrame(draw);
    };
    const up = (e) => {
      const was = from; from = null;
      if (!going) return;
      cancelAnimationFrame(raf); raf = 0;
      const speed = Math.abs(x) / Math.max(1, e.timeStamp - was.t);
      const p = panel();
      const go = e.type === 'pointerup' && (Math.abs(x) > 72 || (speed > 0.45 && Math.abs(x) > 24)) && live.current(Math.sign(-x));
      going = false;
      if (!p) return;
      const at = p.style.translate;
      p.style.translate = ''; p.style.opacity = '';
      if (!go && at && !still()) p.animate({ translate: [at, '0 0'] }, { duration: 420, easing: 'cubic-bezier(.2,1.2,.3,1)' });
    };
    el.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    stop.current = () => {
      cancelAnimationFrame(raf);
      el.removeEventListener('pointerdown', down); el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up);
    };
  }, []);
}

function Muscles({ focus = [] }) {
  if (!focus.length) return null;
  const shown = focus.slice(0, 3);
  const more = focus.length - shown.length;
  return (
    <ul className="hm-muscles">
      {shown.map((f) => <li key={f.muscle}>{sentence(f.muscle)}</li>)}
      {more > 0 && <li>+{more}</li>}
    </ul>
  );
}

/** "5 exercises · about 61 min", what it trains and, for today, the
 *  exercises themselves. */
function Facts({ v, units }) {
  const [open, setOpen] = useState(false);
  if (!v.count) return null;
  const facts = (
    <>
      <span>{v.count} {v.count === 1 ? 'exercise' : 'exercises'}</span>
      {!!v.minutes && <><i aria-hidden="true">·</i><span>{v.kind === 'done' ? '' : 'about '}{v.minutes} min</span></>}
    </>
  );
  if (!v.list?.length) return <><p className="hm-facts">{facts}</p><Muscles focus={v.focus} /></>;
  return (
    <>
      <button type="button" className="hm-facts" aria-expanded={open} aria-controls="hm-list" onClick={() => setOpen((o) => !o)}>
        {facts}
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>
      </button>
      <Muscles focus={v.focus} />
      <ol className="hm-list" id="hm-list" data-open={open || undefined}>
        {v.list.map((ex, i) => (
          <li key={ex.id || i} data-done={!!ex.done || undefined} style={{ '--i': Math.min(i, 8) }}>
            <i aria-hidden="true">{ex.done ? <Tick size={13} /> : i + 1}</i>
            <span>{exerciseLabel(ex.name)}{!!ex.done && <span className="sr-only">, done</span>}</span>
            <small>{planLine(ex, units)}</small>
          </li>
        ))}
      </ol>
    </>
  );
}

const ACT = {
  today: { label: 'Start workout', to: '/app/client/workout', main: true },
  going: { label: 'Resume workout', to: '/app/client/workout', main: true },
  none: { label: 'Open workouts', to: '/app/client/workout' },
  planned: { label: 'View training week', to: '/app/client/workout' },
};
function actionFor(v, day, isToday) {
  if (v.kind === 'done') return isToday ? { label: 'Review session', to: '/app/client/workout', main: true } : { label: 'See the day', to: `/app/client/day/${day}` };
  if (v.kind === 'missed' || v.kind === 'blank') return { label: 'Log a workout', to: `/app/client/workout?log=${day}` };
  if (v.kind === 'rest') return { label: 'View training week', to: '/app/client/workout' };
  return ACT[v.kind];
}
const STATE = { done: 'Done', going: 'Under way', missed: 'Not done' };

export default memo(function Stage({ data, glance, units }) {
  const today = glance?.today || data.today;
  const dates = glance ? glance.week.map((d) => d.date) : weekOf(today);
  const [picked, setPicked] = useState(null);
  const way = useRef(0);
  const day = picked && dates.includes(picked) ? picked : today;

  const views = { [today]: todayView(data) };
  glance?.week.forEach((d) => { if (d.date !== today) views[d.date] = dayView(d, today); });
  const v = views[day] || views[today];

  const pick = useCallback((k) => { way.current = k > day ? 1 : -1; if (k !== day) setPicked(k); }, [day]);
  const swipe = useSwipe((step, asking) => {
    const next = shiftDay(day, step);
    if (!glance || !dates.includes(next)) return false;
    if (!asking) pick(next);
    return true;
  });
  // Midnight has passed, or another week has arrived: back to today.
  useEffect(() => { setPicked(null); way.current = 0; }, [today]);

  const isToday = day === today;
  const act = actionFor(v, day, isToday);
  const art = artFor(v);
  return (
    <section className="hm-stage" data-tour="home-hero" data-kind={v.kind} ref={swipe} aria-label="Your training">
      <div className="hm-glow" aria-hidden="true" />
      <Hello name={data.client.name} />
      <Week dates={dates} today={today} day={day} views={views} onPick={pick} />
      <div className="hm-day" key={day} data-way={way.current < 0 ? 'prev' : way.current > 0 ? 'next' : undefined} aria-live={way.current ? 'polite' : undefined}>
        <Art key={art} name={art} size={150} eager className="home-art" />
        <p className="hm-when">{dayName(day, today)}{STATE[v.kind] && <span data-kind={v.kind}>{STATE[v.kind]}</span>}</p>
        <h1 className="home-title">{v.title}</h1>
        {isToday && (v.next || v.kind === 'none') && (
          <p className="hm-next">{v.next ? <><span>{nextWord(v.next)}:</span> {v.next.name}</> : <span>Nothing planned for the week ahead</span>}</p>
        )}
        <Facts v={v} units={units} />
        {v.kind === 'going' && (
          <div className="hm-going">
            <span aria-hidden="true"><b style={{ transform: `scaleX(${v.done / v.count})` }} /></span>
            <small>{v.done} of {v.count} done</small>
          </div>
        )}
        <Link to={act.to} className={`${act.main ? 'btn-primary' : 'btn'} btn-lg btn-block hm-cta`}>{act.label}</Link>
      </div>
    </section>
  );
});
