export const $ = (s, r = document) => r.querySelector(s);
export const $$ = (s, r = document) => [...r.querySelectorAll(s)];
export const clamp = (v, a = 0, b = 1) => Math.min(b, Math.max(a, v));
export const lerp = (a, b, t) => a + (b - a) * t;
/** 0..1 as v goes from a to b. */
export const span = (v, a, b) => clamp((v - a) / (b - a));
export const smooth = (t) => t * t * (3 - 2 * t);
export const outCubic = (t) => 1 - (1 - t) ** 3;
export const inOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2);
/** Frame-rate independent damping: how far to move this frame. */
export const damp = (rate, dt) => 1 - Math.exp(-rate * dt);

export const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Phones and upright tablets: words above or below the 3D, never beside it. Same test as landing.css. */
const upright = matchMedia('(max-width:760px),(max-aspect-ratio:9/10)');
export const tall = () => upright.matches;
/** A phone on its side: too short to hold the film still, wide enough for words beside the 3D. */
const short = matchMedia('(max-height:500px)');
export const low = () => short.matches && !upright.matches;

/** How far down inside `root` an element sits, whatever it is moved by. */
export function topIn(el, root) { let y = 0; for (let e = el; e && e !== root; e = e.offsetParent) y += e.offsetTop; return y; }

/** Scrolls by the page's own smooth scroller when it has one (main.js), else by the browser's. */
export const scroller = { to(y) { scrollTo({ top: y, behavior: reduced ? 'auto' : 'smooth' }); } };

/** Shows an element at opacity o, and takes it out of reach when it is gone. */
export function fade(el, o, y = 0) {
  el.style.opacity = o.toFixed(3);
  el.style.visibility = o < 0.01 ? 'hidden' : 'visible';
  if (y !== null) el.style.transform = `translate3d(0,${y.toFixed(1)}px,0)`;
}

/** Arrow keys and roving tabindex for a group of radio-like buttons. */
export function roving(buttons, attr, onPick) {
  const pick = (b, focus) => {
    buttons.forEach((x) => {
      const on = x === b;
      x.setAttribute(attr, on);
      x.tabIndex = on ? 0 : -1;
    });
    if (focus) b.focus();
    onPick(b);
  };
  buttons.forEach((b, i) => {
    b.addEventListener('click', () => pick(b));
    b.addEventListener('keydown', (e) => {
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!step) return;
      e.preventDefault();
      pick(buttons[(i + step + buttons.length) % buttons.length], true);
    });
  });
  return pick;
}

/** Calls back with true or false as the element comes and goes. */
export function watch(el, cb, rootMargin = '0px') {
  new IntersectionObserver((es) => cb(es[es.length - 1].isIntersecting), { rootMargin }).observe(el);
}
