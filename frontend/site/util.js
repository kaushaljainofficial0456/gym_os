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
export const phone = () => innerWidth <= 760;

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
