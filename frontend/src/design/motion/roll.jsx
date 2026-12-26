/**
 * NUMBERS THAT ROLL, and knowing when something is first seen. Two small
 * things every member page uses, kept apart from the charts so a page that
 * has no chart does not download one.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export const still = () => {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
};

/** True from the moment the element is first on screen. */
export function useSeen(amount = 0.3) {
  const ref = useRef(null);
  const [seen, setSeen] = useState(() => still() || typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (seen || !ref.current) return undefined;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setSeen(true); io.disconnect(); }
    }, { threshold: amount });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [seen, amount]);
  return [ref, seen];
}

/** A number that rolls from what it was to what it is. Only the characters of
 *  the one text node change, so sixty steps are not sixty renders, and
 *  nothing that watches the page for new parts is woken by them. */
export function Roll({ value, format = (v) => Math.round(v).toLocaleString('en-IN'), from = 0 }) {
  const el = useRef(null);
  const shown = useRef(null);
  const print = useRef(format);
  print.current = format;
  useLayoutEffect(() => {
    const to = Number(value) || 0;
    const start = shown.current ?? from;
    const put = (v) => {
      shown.current = v;
      const at = el.current;
      if (!at) return;
      if (!at.firstChild) at.append('');
      at.firstChild.data = print.current(v);
    };
    if (still() || start === to) { put(to); return undefined; }
    let raf = 0; let t0 = 0;
    const step = (t) => {
      t0 ||= t;
      const k = Math.min(1, (t - t0) / 420);
      put(k === 1 ? to : start + (to - start) * (1 - 2 ** (-10 * k)));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    put(start);
    raf = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(raf); shown.current = to; };
  }, [value, from]);
  return <span ref={el} className="tabular-nums" />;
}
