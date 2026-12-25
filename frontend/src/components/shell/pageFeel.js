/**
 * HOW PAGES MOVE, for every portal: the member app, the owner & trainer
 * workspace and the Manager Portal all use this one hook, so they feel like
 * one product. The CSS half is pageFeel.css.
 *
 *   WHERE A PAGE OPENS. A new page opens at its top. (Pages keep their data
 *   between visits, so they are tall from their first frame, and the last
 *   page's scroll position used to carry over: Progress opened half-way
 *   down.) Going back returns to where you were.
 *
 *   WHICH WAY IT COMES FROM. Along the tab bar, the page arrives from the
 *   side its tab is on. Deeper pages come from the right, and going back
 *   brings the last one in from the left.
 *
 *   CARDS RISE AS YOU REACH THEM. A card below the fold waits, then rises
 *   into place the first time it is scrolled to; cards side by side go one
 *   after another, and the bars inside fill. Each does this once per visit.
 *   What is on screen when the page opens is simply there: a tab must
 *   answer at once.
 *
 *   LIGHT FOLLOWS THE MOUSE. On a computer, the card under the pointer
 *   catches a soft light where the pointer is.
 *
 * It uses the browser's own animations (translate, scale and opacity, which
 * need no layout), and leaves nothing behind on the element afterwards: no
 * style, no layer, no stacking order. When nothing is arriving, nothing
 * runs. With Reduce Motion, cards are never hidden or moved.
 */
import { useCallback, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { wayTo } from './tabs.js';
import './pageFeel.css';

// What counts as one thing arriving. The outermost match is the one that moves.
const RISERS = '.card, .ws-group, .td-hero, .td-now, .td-kpi, .mp-card, .mp-stat, .mp-table-wrap, .mp-list, [data-rise]';
// Already brought in by its own animation, or on its own schedule.
const LEAVE = '.anim-fadeUp, .anim-slideUp, .anim-scaleIn, .opacity-0, [data-still], [role="menu"], [role="dialog"]';
const HOLD_MAX = 40;   // more cards than this and the rest are simply there
const STEP = 55;       // ms between cards that arrive together

const calm = () => {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return true; }
};

let ease;
function spring() {
  if (ease) return ease;
  const css = getComputedStyle(document.documentElement);
  const own = (css.getPropertyValue('--app-glide') || css.getPropertyValue('--ws-spring')).trim();
  ease = own && CSS.supports('transition-timing-function', own) ? own : 'cubic-bezier(.2, .9, .25, 1)';
  return ease;
}

const fillBars = (el, delay) => {
  el.querySelectorAll('[data-fill], .mp-bar > span').forEach((bar, i) => {
    bar.animate({ translate: ['-100% 0', '0 0'] }, { duration: 800, delay: delay + Math.min(i, 8) * 45, easing: spring(), fill: 'backwards' });
  });
};

function watchPage(page) {
  if (typeof IntersectionObserver === 'undefined' || !page.animate) return () => {};
  const met = new WeakSet();
  const waiting = new Map();     // element → its animation, held on its first frame

  const show = (el, delay) => {
    const held = waiting.get(el);
    waiting.delete(el);
    io.unobserve(el);
    held.effect.updateTiming({ delay });
    held.play();
    fillBars(el, delay + 140);
  };
  // A card starts once it is properly in view, not at its first pixel.
  const io = new IntersectionObserver((entries) => {
    const here = entries.filter((e) => e.isIntersecting && waiting.has(e.target));
    here.sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top || a.boundingClientRect.left - b.boundingClientRect.left);
    here.forEach((e, i) => show(e.target, Math.min(i, 4) * STEP));
  }, { rootMargin: '0px 0px -36px 0px' });

  const meet = () => {
    const fold = window.innerHeight;
    page.querySelectorAll(RISERS).forEach((el) => {
      if (met.has(el)) return;
      met.add(el);
      const outer = el.parentElement?.closest(RISERS);
      if ((outer && page.contains(outer)) || el.closest(LEAVE)) return;
      const box = el.getBoundingClientRect();
      if (!box.width) { met.delete(el); return; }     // not shown yet: look again later
      if (box.top < fold - 24) { if (box.bottom > 0) fillBars(el, 160); return; }
      if (waiting.size >= HOLD_MAX) waiting.forEach((_, w) => { if (!w.isConnected) waiting.delete(w); });
      if (waiting.size >= HOLD_MAX) return;
      const anim = el.animate(
        { opacity: [0, 1], translate: ['0 30px', '0 0'], scale: ['.975', '1'] },
        { duration: 620, easing: spring(), fill: 'backwards' },
      );
      anim.pause();
      waiting.set(el, anim);
      io.observe(el);
    });
  };

  let queued = 0;
  const later = () => { queued ||= requestAnimationFrame(() => { queued = 0; meet(); }); };
  const mo = new MutationObserver(later);
  mo.observe(page, { childList: true, subtree: true });
  later();

  // Paper has no scrolling: print everything.
  const all = () => { waiting.forEach((a) => a.cancel()); waiting.clear(); };
  window.addEventListener('beforeprint', all);
  return () => {
    mo.disconnect(); io.disconnect(); cancelAnimationFrame(queued); all();
    window.removeEventListener('beforeprint', all);
  };
}

/** One listener for the whole page; it writes two variables on one card, at
 *  most once a frame. Cards with artwork of their own are left alone. */
function followPointer(page) {
  if (!window.matchMedia('(hover: hover) and (pointer: fine)').matches) return () => {};
  let card = null; let at = null; let raf = 0;
  const off = () => { card?.removeAttribute('data-lit'); card = null; };
  const draw = () => {
    raf = 0;
    if (!card) return;
    const box = card.getBoundingClientRect();
    card.style.setProperty('--lx', `${Math.round(at.clientX - box.left)}px`);
    card.style.setProperty('--ly', `${Math.round(at.clientY - box.top)}px`);
  };
  const move = (e) => {
    at = e;
    const now = e.target.closest?.(RISERS) || null;
    if (now !== card) {
      off();
      if (now && !/radial|url/.test(getComputedStyle(now).backgroundImage)) { card = now; card.setAttribute('data-lit', ''); }
    }
    if (card) raf ||= requestAnimationFrame(draw);
  };
  page.addEventListener('pointermove', move, { passive: true });
  page.addEventListener('pointerleave', off);
  return () => { page.removeEventListener('pointermove', move); page.removeEventListener('pointerleave', off); cancelAnimationFrame(raf); off(); };
}

// Where each visited page was left, by history entry.
const left = new Map();

/**
 * @param tabs  the tab bar's items, in order
 * @returns     props for the element the routed page is drawn in (keyed by
 *              the path, so it is a new element for every page)
 */
export default function usePageFeel(tabs) {
  const loc = useLocation();
  const type = useNavigationType();
  const last = useRef({ path: loc.pathname, from: null });
  if (last.current.path !== loc.pathname) {
    last.current = { path: loc.pathname, from: wayTo(last.current.path, loc.pathname, type, tabs) };
  }

  // Keep the place of the page being left, then open the next one.
  const opened = useRef(loc.pathname);
  useLayoutEffect(() => {
    const { key } = loc;
    let undo;
    if (opened.current !== loc.pathname) {
      opened.current = loc.pathname;
      if (type === 'POP') undo = returnTo(left.get(key)); else window.scrollTo(0, 0);
    } else left.set(key, window.scrollY);
    const note = () => left.set(key, window.scrollY);
    window.addEventListener('scroll', note, { passive: true });
    return () => { window.removeEventListener('scroll', note); undo?.(); };
  }, [loc.key]); // eslint-disable-line react-hooks/exhaustive-deps

  const stop = useRef(null);
  const ref = useCallback((el) => {
    stop.current?.forEach((f) => f());
    stop.current = el && !calm() ? [watchPage(el), followPointer(el)] : null;
  }, []);

  return { ref, 'data-from': last.current.from || undefined };
}

/* The page may still be loading, and too short to scroll that far: keep
   trying for a second, unless the person starts scrolling themselves. */
function returnTo(y) {
  if (!y) { window.scrollTo(0, 0); return undefined; }
  const until = performance.now() + 1000;
  let raf = 0;
  const stop = () => { cancelAnimationFrame(raf); ['wheel', 'touchstart', 'keydown'].forEach((e) => window.removeEventListener(e, stop)); };
  const go = () => {
    window.scrollTo(0, y);
    if (Math.abs(window.scrollY - y) > 1 && performance.now() < until) raf = requestAnimationFrame(go);
    else stop();
  };
  ['wheel', 'touchstart', 'keydown'].forEach((e) => window.addEventListener(e, stop, { passive: true }));
  go();
  return stop;
}
