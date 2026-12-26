/**
 * GLIDE: things make room for each other, and close up again, smoothly.
 *
 * A row that opens by growing its height asks the browser to lay the whole
 * page out again on every frame, and a phone cannot: the page stutters just
 * when something is supposed to feel alive. Here the page is laid out ONCE,
 * in its new shape. Then everything that was pushed is moved back to where
 * it was and let go. That is `translate` alone, which the graphics chip does
 * by itself, however busy the page is.
 *
 *   const glide = useGlide();
 *   <div ref={glide}>
 *     <section data-glide> ... </section>          moves when pushed
 *     <ul><li data-glide="in"> ... </li></ul>       and fades in when new
 *     <div data-glides> ... </div>                  each child moves
 *
 * It wakes only when something changes size, reads positions while the
 * layout is clean, and leaves nothing behind on the elements. New rows fade
 * in only into a list that was already there: a page that has just opened is
 * simply there. With Reduce Motion nothing moves.
 */
import { useCallback, useRef } from 'react';

const ALL = '[data-glide], [data-glides] > *';
const calm = () => { try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return true; } };
let ease;
const glideEase = () => {
  if (ease) return ease;
  const own = getComputedStyle(document.documentElement).getPropertyValue('--app-glide').trim();
  ease = own && globalThis.CSS?.supports?.('transition-timing-function', own) ? own : 'cubic-bezier(.2, .9, .25, 1)';
  return ease;
};

function watch(box, ms) {
  let was = null;                // element → its place from the top of the box
  let wide = 0;
  const parents = new WeakSet(); // lists that were already on screen
  const topOf = (el) => {
    let y = 0;
    for (let at = el; at && at !== box; at = at.offsetParent) {
      y += at.offsetTop;
      if (!box.contains(at.offsetParent)) return y - box.offsetTop;
    }
    return y;
  };
  const look = () => {
    const now = new Map();
    const moved = new Map();
    const all = box.querySelectorAll(ALL);
    all.forEach((el) => now.set(el, topOf(el)));
    // The phone was turned or the window resized: everything is somewhere
    // else, and none of it moved. It is simply there.
    const resized = wide !== box.offsetWidth;
    wide = box.offsetWidth;
    // Dragged into another order since the last look: they have already been
    // carried there by hand, and where they were says nothing any more.
    const same = (a, b) => [...a.keys()].filter((el) => b.has(el));
    const before = was && same(was, now);
    const sorted = was && same(now, was).some((el, i) => el !== before[i]);
    if (was && !sorted && !resized) {
      const easing = glideEase();
      all.forEach((el) => {
        const outer = moved.get(el.parentElement?.closest(ALL)) || 0;
        if (!was.has(el)) {
          moved.set(el, outer);
          if (el.dataset.glide === 'in' && parents.has(el.parentElement)) {
            el.animate({ opacity: [0, 1], translate: ['0 -10px', '0 0'] }, { duration: ms * 0.8, easing });
          }
          return;
        }
        const by = was.get(el) - now.get(el);
        moved.set(el, by);
        const own = by - outer;          // its parent is already carrying the rest
        if (Math.abs(own) < 1 || Math.abs(own) > 1600) return;
        // `add`: pushed again half-way, it bends towards the new place.
        el.animate({ translate: [`0 ${own}px`, '0 0'] }, { duration: ms, easing, composite: 'add' });
      });
    }
    was = now;
    all.forEach((el) => { parents.add(el.parentElement); ro.observe(el); });
  };
  const ro = new ResizeObserver(look);
  ro.observe(box);
  return () => ro.disconnect();
}

export function useGlide(ms = 420) {
  const stop = useRef(null);
  return useCallback((box) => {
    stop.current?.();
    stop.current = box && typeof ResizeObserver !== 'undefined' && box.animate && !calm() ? watch(box, ms) : null;
  }, [ms]);
}
