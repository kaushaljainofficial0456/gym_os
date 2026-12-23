// The opening scene, page side: moves the film and the words with the scroll,
// and tells the 3D scene where the film is.
//
// On a wide window the film grows to a cinema screen and stays while you
// scroll. On a phone it and the words are an ordinary part of the page, so
// the browser scrolls them by itself, and only the bar underneath is driven.
import { $, $$, clamp, lerp, span, inOut, smooth, damp, fade, tall, low, topIn } from './util.js';
import { T, setClock } from './timeline.js';

export function createShow(film) {
  const root = $('.show');
  const front = $('.show__front');
  const pin = $('.show__pin');
  const box = $('.load');
  const copy = $('.show__copy');
  const filmEl = $('#film');
  const frame = $('.film__frame');
  const unmute = $('.film__unmute');
  const bar = $('.film__bar');
  const glow = $('.film__glow');
  const intro = $('.load__intro');
  const steps = $$('.load__steps li');
  const end = $('.load__end');
  const still = $('.load__still');
  const moved = [frame, glow, bar, copy, filmEl];
  let gl = null;
  let M = null;            // measurements, taken with nothing moved
  let shape = null; let up = false;   // up: the film scrolls with the page
  let cur = 0;
  let raf = 0;
  let last = 0;
  let near = true;
  let lightAt = 0;

  const left = (el) => { let x = 0; for (let e = el; e && e !== front; e = e.offsetParent) x += e.offsetLeft; return x; };
  function measure() {
    const now = tall() ? 'tall' : low() ? 'low' : 'wide';
    if (shape !== now) {
      shape = now; up = now !== 'wide'; setClock(now);
      moved.forEach((el) => el.removeAttribute('style'));
      unmute.style.removeProperty('--inv');
    }
    // A screen is counted with the phone's toolbar showing, so it never changes length mid-scroll.
    // The 3D fills the taller one there is without it.
    const W = pin.clientWidth; const H = box.clientHeight; const full = pin.clientHeight;
    const w = frame.offsetWidth; const h = frame.offsetHeight;
    const cx = left(frame) + w / 2; const cy = topIn(frame, front) + h / 2;
    const barH = bar.offsetHeight;
    const nav = 56; const gap = 14;
    // Grown: as wide as the window allows with the controls still under it.
    const room = H - nav - barH - gap * 2 - 10;
    const big = Math.max(1, Math.min((W * 0.94) / w, room / h));
    // On phones: the bar lies in what is left under the player, or just peeks over the edge.
    const foot = Math.min((topIn(bar, front) + barH + 16) / full, 0.9);
    M = { W, H, w, h, cx, cy, big, bigCy: nav + (room - h * big) / 2 + (h * big) / 2, filmEnd: (cy + h / 2) / H, y0: root.offsetTop, k: H / full, foot, follow: shape === 'tall', zone: up ? [shape === 'low' ? 0.2 : 0.03, foot, shape === 'low' ? 0.8 : 0.97, Math.max(foot + (W / full) * 0.42, 0.97 * (H / full))] : null };
  }

  const scrolled = () => clamp((scrollY - M.y0) / M.H, 0, T.end + 1);

  /** The film, its light and the words, on a wide window. */
  function wide(s) {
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
    fade(copy, o, -(1 - o) * 60);
    return { see: gone < 0.6, scale, cy };
  }

  let onscreen = null;
  function draw(s) {
    const { see, scale, cy } = up ? { see: s < M.filmEnd - 0.06, scale: 1, cy: M.cy } : wide(s);

    if (shape !== 'low') {
      const io = span(s, T.intro[0], T.intro[0] + 0.24) - span(s, T.intro[1], T.intro[1] + 0.12);
      fade(intro, clamp(io), (1 - span(s, T.intro[0], T.intro[0] + 0.24)) * 40 - span(s, T.intro[1], T.intro[1] + 0.12) * 40);
    }
    steps.forEach((li, i) => {
      const [a] = T.plate(i);
      const b = i < 3 ? T.plate(i + 1)[0] : T.lift[0] - 0.02;
      const inn = smooth(span(s, a + 0.06, a + 0.22)); const out = smooth(span(s, b - 0.02, b + 0.1));
      fade(li, clamp(inn - out), (1 - inn) * 40 - out * 40);
    });
    const e = smooth(span(s, T.lift[0] + 0.18, T.lift[0] + 0.45));
    fade(end, e, (1 - e) * 40);

    const on = near && see;
    if (on !== onscreen) { onscreen = on; film.setOnscreen(on); }
    if (gl) gl.set({ s, film: { w: M.w, cx: M.cx, cy, scale, zone: M.zone, k: M.k, foot: M.foot, follow: M.follow } });
    else still.style.setProperty('--still', smooth(span(s, T.strip[0] + 0.2, T.strip[1])).toFixed(3));
  }

  function loop(t) {
    raf = 0;
    const dt = Math.min(0.05, (t - last) / 1000 || 0.016);
    last = t;
    const target = scrolled();
    cur = lerp(cur, target, damp(18, dt));
    if (Math.abs(cur - target) < 0.0005) cur = target;
    draw(cur);
    if (film.playing) {
      film.tick();
      if (t - lightAt > 120) { lightAt = t; const l = film.sample(); gl?.set({ light: l }); }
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
  const again = () => { measure(); kick(); };
  const ro = new ResizeObserver(again); ro.observe(pin); ro.observe(box); ro.observe(front);
  document.fonts?.ready.then(again);
  document.addEventListener('visibilitychange', kick);
  document.addEventListener('fullscreenchange', () => setTimeout(again, 60));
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
    /** Where to scroll so that the film fills the window. */
    get cinema() { return up ? M.y0 : M.y0 + M.H * 0.92; },
  };
}
