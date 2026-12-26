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
 *   CARDS RISE AS YOU REACH THEM. A card below the fold rises into place
 *   the first time it is scrolled to; cards side by side go one after
 *   another, and the bars inside fill. Each does this once per visit. What
 *   is on screen when the page opens is simply there: a tab must answer at
 *   once. Cards still to come are never hidden while they wait: a page of
 *   held-back cards is a page of layers for the phone to carry, and a fast
 *   flick outran them and showed bare background.
 *
 *   LIGHT FOLLOWS THE MOUSE. On a computer, the card under the pointer
 *   catches a soft light where the pointer is.
 *
 * It uses the browser's own animations (translate and opacity, which need no
 * layout), and leaves nothing behind on the element afterwards: no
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
const STEP = 45;       // ms between cards that arrive together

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
  const below = new WeakSet();   // was under the fold when first looked at
  // Reports where every card is once, when it is met, then when it is
  // reached: just before its top edge comes on screen. Nothing is hidden
  // while it waits, so however fast the page is flicked it is never empty.
  const io = new IntersectionObserver((entries) => {
    const fold = window.innerHeight;
    const rising = [];
    for (const e of entries) {
      const { target: el, boundingClientRect: box } = e;
      if (!e.isIntersecting) { if (box.width && box.top >= fold) below.add(el); continue; }
      io.unobserve(el);
      // Reached by a jump or a flick, it is already well up the screen: there it is.
      if (below.has(el) && box.top > fold - 90) rising.push(e); else if (!below.has(el)) fillBars(el, 120);
    }
    rising.sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top || a.boundingClientRect.left - b.boundingClientRect.left);
    rising.forEach(({ target: el }, i) => {
      const delay = Math.min(i, 4) * STEP;
      el.animate({ opacity: [0.2, 1], translate: ['0 34px', '0 0'] }, { duration: 520, delay, easing: spring(), fill: 'backwards' });
      fillBars(el, delay + 120);
    });
  }, { rootMargin: '0px 0px 28px 0px' });

  const meet = (el) => {
    if (met.has(el)) return;
    met.add(el);
    const outer = el.parentElement?.closest(RISERS);
    if ((outer && page.contains(outer)) || el.closest(LEAVE)) return;
    io.observe(el);
  };
  // Only what is new is looked at, and only parts: a number that is counting
  // changes sixty times a second, and is none of this one's business.
  let fresh = [page];
  let queued = 0;
  const look = () => {
    queued = 0;
    const list = fresh; fresh = [];
    for (const el of list) {
      if (!el.isConnected) continue;
      if (el !== page && el.matches(RISERS)) meet(el);
      if (el.firstElementChild) el.querySelectorAll(RISERS).forEach(meet);
    }
  };
  const mo = new MutationObserver((records) => {
    for (const r of records) for (const n of r.addedNodes) if (n.nodeType === 1) fresh.push(n);
    if (fresh.length) queued ||= requestAnimationFrame(look);
  });
  mo.observe(page, { childList: true, subtree: true });
  queued = requestAnimationFrame(look);
  return () => { mo.disconnect(); io.disconnect(); cancelAnimationFrame(queued); };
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
