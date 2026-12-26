/**
 * ONE DRUM of a picker.
 *
 * It is a real scrolling list with the browser's own snapping, so a flick
 * has the phone's own momentum and runs off the main thread. One frame
 * callback turns the few rows in view (transform and opacity only) and says
 * which one is in the middle. React does not render while it turns.
 *
 * Fingers and trackpads scroll it. A mouse wheel moves it one row a notch, a
 * mouse can also drag it, and a keyboard has the arrows, Page Up and Down,
 * Home, End and typing the number.
 */
import { memo, useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { calm, tick } from './feel.js';

export const ROW = 40;
const AROUND = 2;                       // rows above and below the middle one

export default memo(function Wheel({ items, index, onChange, label, format = String, wide, autoFocus }) {
  const ref = useRef(null);
  const frame = useRef(0);
  const said = useRef(index);           // the last row this drum reported
  const aim = useRef(null);             // where it is on its way to
  const change = useRef(onChange);
  change.current = onChange;
  const last = items.length - 1;
  const hold = (i) => Math.max(0, Math.min(last, i));

  const paint = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    const at = el.scrollTop / ROW;
    const rows = el.firstElementChild.children;
    for (let i = Math.max(0, Math.floor(at) - 4); i <= Math.min(last, Math.ceil(at) + 4); i += 1) {
      const d = i - at;
      const far = Math.min(Math.abs(d), 3);
      rows[i].style.transform = `rotateX(${(d * -21).toFixed(1)}deg) scale(${(1 - far * 0.06).toFixed(3)})`;
      rows[i].style.opacity = Math.max(0.12, 1 - far * 0.34).toFixed(2);
    }
    if (aim.current !== null && Math.abs(aim.current - at) < 0.02) aim.current = null;
    const now = Math.max(0, Math.min(last, Math.round(at)));
    if (now !== said.current) { said.current = now; tick(); change.current(now); }
  }, [last]);

  const go = useCallback((i, how) => {
    aim.current = Math.max(0, Math.min(last, i));
    ref.current?.scrollTo({ top: aim.current * ROW, behavior: how || (calm() ? 'auto' : 'smooth') });
  }, [last]);

  // Opens on its row, and stays on it when the list itself changes (28 days
  // instead of 31).
  useLayoutEffect(() => { go(said.current, 'auto'); paint(); }, [go, paint]);
  // Follows a change that came from somewhere else, such as a shortcut.
  useEffect(() => {
    if (index === said.current) return;
    said.current = index;
    go(index);
  }, [index, go]);
  useEffect(() => () => cancelAnimationFrame(frame.current), []);
  useEffect(() => { if (autoFocus) ref.current?.focus({ preventScroll: true }); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /* A mouse notch is worth one row. Left to the browser it is two and a half,
     and the snap then drags it back. */
  useEffect(() => {
    const el = ref.current;
    let sum = 0; let at = 0;
    const onWheel = (e) => {
      e.preventDefault();
      const now = performance.now();
      if (now - at > 220) sum = 0;
      at = now;
      sum += e.deltaMode === 1 ? e.deltaY * 34 : e.deltaY;
      const rows = Math.trunc(sum / 60);
      if (!rows) return;
      sum -= rows * 60;
      go((aim.current ?? said.current) + rows);
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [go]);

  const drag = useRef(null);
  const onPointerDown = (e) => {
    if (e.pointerType !== 'mouse' || e.button) return;
    const el = ref.current;
    const from = { y: e.clientY, top: el.scrollTop, moved: false };
    aim.current = null;
    drag.current = from;
    const move = (ev) => {
      const dy = ev.clientY - from.y;
      if (!from.moved && Math.abs(dy) < 4) return;
      from.moved = true;
      el.style.scrollSnapType = 'none';
      el.scrollTop = from.top - dy;
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      if (!from.moved) return;
      go(Math.round(el.scrollTop / ROW));
      setTimeout(() => { el.style.scrollSnapType = ''; drag.current = null; }, 260);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const typed = useRef({ text: '', at: 0 });
  const onKeyDown = (e) => {
    const step = { ArrowUp: -1, ArrowDown: 1, PageUp: -5, PageDown: 5, Home: -items.length, End: items.length }[e.key];
    if (step) { e.preventDefault(); go(hold((aim.current ?? said.current) + step), Math.abs(step) > 5 ? 'auto' : undefined); return; }
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      const all = [...(e.currentTarget.parentElement?.querySelectorAll('.pk-wheel') || [])];
      const next = all[all.indexOf(e.currentTarget) + (e.key === 'ArrowRight' ? 1 : -1)];
      if (next) { e.preventDefault(); next.focus(); }
      return;
    }
    if (e.key.length !== 1 || !/[0-9a-z]/i.test(e.key) || e.ctrlKey || e.metaKey) return;
    const now = Date.now();
    const text = (now - typed.current.at < 800 ? typed.current.text : '') + e.key.toLowerCase();
    typed.current = { text, at: now };
    const names = items.map((it) => String(format(it)).toLowerCase());
    let i = names.findIndex((n) => n === text || n === text.padStart(2, '0'));
    if (i < 0) i = names.findIndex((n) => n.startsWith(text));
    if (i >= 0) { e.preventDefault(); go(i); }
  };

  return (
    <div className="pk-wheel" data-wide={wide || undefined} ref={ref} tabIndex={0} role="listbox" aria-label={label}
      style={{ height: ROW * (AROUND * 2 + 1) }}
      onScroll={() => { cancelAnimationFrame(frame.current); frame.current = requestAnimationFrame(paint); }}
      onTouchStart={() => { aim.current = null; }} onPointerDown={onPointerDown} onKeyDown={onKeyDown}>
      <div style={{ padding: `${ROW * AROUND}px 0` }}>
        {items.map((it, i) => (
          <div key={it} role="option" aria-selected={i === index} className="pk-wheel-row" style={{ height: ROW }}
            onClick={() => { if (!drag.current?.moved) go(i); }}>{format(it)}</div>
        ))}
      </div>
    </div>
  );
});

/** Drums side by side, with the band that says which row counts. */
export function Drums({ children, label }) {
  return <div className="pk-drums" role="group" aria-label={label} style={{ '--row': `${ROW}px` }}>{children}</div>;
}
