// The opening scene, page side: moves the film and the words with the scroll,
// and tells the 3D scene where the film is.
import { $, $$, clamp, lerp, span, inOut, smooth, damp, fade, phone } from './util.js';
import { T } from './timeline.js';

export function createShow(film) {
  const root = $('.show');
  const pin = $('.show__pin');
  const copy = $('.show__copy');
  const filmEl = $('#film');
  const frame = $('.film__frame');
  const unmute = $('.film__unmute');
  const bar = $('.film__bar');
  const glow = $('.film__glow');
  const intro = $('.load__intro');
  const steps = $$('.load__steps li');
  const end = $('.load__end');
  let gl = null;
  let M = null;            // measurements, taken with nothing moved
  let cur = 0;
  let raf = 0;
  let last = 0;
  let near = true;
  let lightAt = 0;

  const top = (el) => { let y = 0; let e = el; while (e && e !== pin) { y += e.offsetTop; e = e.offsetParent; } return y; };
  const left = (el) => { let x = 0; let e = el; while (e && e !== pin) { x += e.offsetLeft; e = e.offsetParent; } return x; };
  function measure() {
    const W = pin.clientWidth; const H = pin.clientHeight;
    const w = frame.offsetWidth; const h = frame.offsetHeight;
    const cx = left(frame) + w / 2; const cy = top(frame) + h / 2;
    const barH = bar.offsetHeight;
    const nav = 56; const gap = 14;
    const small = phone();
    // Grown: as wide as the window allows with the controls still under it.
    const room = H - nav - barH - gap * 2 - (small ? 0 : 10);
    const big = Math.max(1, Math.min((small ? W - 16 : W * 0.94) / w, room / h));
    M = { W, H, w, h, cx, cy, big, bigCy: nav + (room - h * big) / 2 + (h * big) / 2, gap, y0: root.offsetTop, barY: top(bar) - (cy + h / 2) };
  }

  const scrolled = () => clamp((scrollY - M.y0) / M.H, 0, T.end + 1);

  let onscreen = null;
  function draw(s) {
    const open = inOut(span(s, ...T.open));
    const gone = smooth(span(s, T.strip[0], T.strip[0] + 0.42));
    const scale = lerp(1, M.big, open) * (1 - gone * 0.12);
    const cy = lerp(M.cy, M.bigCy, open);
    frame.style.transform = `translate3d(0,${(cy - M.cy).toFixed(2)}px,0) scale(${scale.toFixed(4)})`;
    frame.style.opacity = (1 - gone).toFixed(3);
    unmute.style.setProperty('--inv', (1 / scale).toFixed(4));   // the chip keeps its size
    glow.style.transform = `translate(-50%,-50%) translate3d(0,${(cy - M.cy).toFixed(2)}px,0) scale(${scale.toFixed(4)})`;
    glow.style.visibility = gone > 0.5 ? 'hidden' : 'visible';
    const barShift = (cy + (M.h * scale) / 2) - (M.cy + M.h / 2);
    bar.style.transform = `translate3d(0,${barShift.toFixed(2)}px,0)`;
    bar.style.opacity = (1 - smooth(clamp(gone * 1.8))).toFixed(3);
    filmEl.style.visibility = gone > 0.99 ? 'hidden' : 'visible';
    const o = 1 - smooth(span(s, 0.06, 0.42));
    copy.style.opacity = o.toFixed(3);
    copy.style.transform = `translate3d(0,${(-(1 - o) * 60).toFixed(1)}px,0)`;
    copy.style.visibility = o < 0.01 ? 'hidden' : 'visible';

    const io = span(s, T.intro[0], T.intro[0] + 0.24) - span(s, T.intro[1], T.intro[1] + 0.12);
    fade(intro, clamp(io), (1 - span(s, T.intro[0], T.intro[0] + 0.24)) * 40 - span(s, T.intro[1], T.intro[1] + 0.12) * 40);
    steps.forEach((li, i) => {
      const [a] = T.plate(i);
      const b = i < 3 ? T.plate(i + 1)[0] : T.lift[0] - 0.02;
      const inn = smooth(span(s, a + 0.1, a + 0.28)); const out = smooth(span(s, b - 0.02, b + 0.12));
      fade(li, clamp(inn - out), (1 - inn) * 46 - out * 46);
    });
    const e = smooth(span(s, T.lift[0] + 0.18, T.lift[0] + 0.45));
    fade(end, e, (1 - e) * 46);

    const see = near && gone < 0.6;
    if (see !== onscreen) { onscreen = see; film.setOnscreen(see); }
    gl?.set({ s, film: { w: M.w, cx: M.cx, cy, scale } });
  }

  function loop(t) {
    raf = 0;
    const dt = Math.min(0.05, (t - last) / 1000 || 0.016);
    last = t;
    const target = scrolled();
    cur = lerp(cur, target, damp(14, dt));
    if (Math.abs(cur - target) < 0.0005) cur = target;
    draw(cur);
    if (film.playing) {
      film.tick();
      if (t - lightAt > 70) { lightAt = t; const l = film.sample(); gl?.set({ light: l }); }
    }
    if (near && (cur !== target || film.playing)) raf = requestAnimationFrame(loop);
  }
  const kick = () => { if (!raf && near) { last = performance.now(); raf = requestAnimationFrame(loop); } };

  measure();
  filmEl.classList.add('is-ready');
  // Hand the entrance over to the scroll once it has played.
  const take = () => { filmEl.classList.add('is-driven'); measure(); kick(); };
  setTimeout(take, 1500);
  addEventListener('scroll', () => { if (!filmEl.classList.contains('is-driven') && scrollY > 4) take(); kick(); }, { passive: true });
  new ResizeObserver(() => { measure(); kick(); }).observe(pin);
  document.fonts?.ready.then(() => { measure(); kick(); });
  document.addEventListener('visibilitychange', kick);
  document.addEventListener('fullscreenchange', () => setTimeout(() => { measure(); kick(); }, 60));
  new IntersectionObserver(([e]) => {
    near = e.isIntersecting;
    if (near) kick(); else { onscreen = false; film.setOnscreen(false); }
  }).observe(root);
  addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'mouse' || !near) return;
    gl?.set({ px: (e.clientX / innerWidth) * 2 - 1, py: (e.clientY / innerHeight) * 2 - 1 });
  }, { passive: true });
  cur = scrolled();
  kick();

  return {
    attach(scene) { gl = scene; draw(cur); kick(); },
    kick,
    /** Scroll to where the film fills the window. */
    cinema() { scrollTo({ top: M.y0 + M.H * 0.92, behavior: 'smooth' }); },
  };
}
