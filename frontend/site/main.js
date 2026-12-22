// The marketing page. Text and images are in landing.html and work without
// any of this; three.js loads only after the first paint, one scene at a time
// as each comes near.
import './landing.css';
import { $, $$, reduced, roving, watch, clamp, span, smooth, lerp, damp, fade, inOut } from './util.js';
import { createFilm } from './film.js';
import { createShow } from './show.js';
import { followUp, screens, crowd, tiles, till, worth, gains } from './play.js';
import { bookForm } from './form.js';

const html = document.documentElement;
html.classList.add('js');

const webgl = (() => {
  try { const c = document.createElement('canvas'); return !!(window.WebGL2RenderingContext && c.getContext('webgl2')); } catch { return false; }
})();
// `calm` lays the scroll scenes out as an ordinary page with stills.
const calm = reduced || !webgl;
if (calm) html.classList.add('calm');

/* reveals, once each */
{
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); } }), { rootMargin: '0px 0px -9% 0px', threshold: 0.08 });
  $$('.rv').forEach((el) => {
    const sib = [...el.parentElement.children].filter((c) => c.classList.contains('rv'));
    el.style.setProperty('--d', Math.min(sib.indexOf(el), 4));
    io.observe(el);
  });
}

/* nav: clear at the top, glass after, and ink that suits what is under it */
{
  const nav = $('#nav');
  const lights = $$('.light');
  let raf = 0;
  const paint = () => {
    raf = 0;
    nav.classList.toggle('is-on', scrollY > innerHeight * 0.4);
    nav.classList.toggle('is-light', lights.some((el) => { const r = el.getBoundingClientRect(); return r.top <= 28 && r.bottom > 28; }));
  };
  addEventListener('scroll', () => { if (!raf) raf = requestAnimationFrame(paint); }, { passive: true });
  paint();
}

const film = createFilm($('#film'));
const show = calm ? null : createShow(film);
if (calm) {
  let on = true;
  watch($('.film__frame'), (v) => { on = v; film.setOnscreen(v); });
  setInterval(() => { if (on && film.playing) film.tick(); }, 200);
}
$('[data-watch]').addEventListener('click', () => {
  film.watch();
  if (show) show.cinema(); else $('.film__frame').scrollIntoView({ block: 'center' });
});

const form = bookForm();
till(); followUp(); gains(); screens(); crowd(); tiles();

/* ---------- 3D ---------- */
const loadGL = (name, el, make, margin = '120%') => {
  let done = false;
  watch(el, async (near) => {
    if (!near || done) return;
    done = true;
    try { await make(); html.classList.add(`gl-${name}`); } catch (e) { console.warn(`3D scene "${name}" did not start`, e); }
  }, margin);
};

if (!calm) {
  // The opening scene waits for the page itself, never the other way round.
  const idle = window.requestIdleCallback || ((f) => setTimeout(f, 200));
  idle(() => loadGL('bar', $('.show'), async () => {
    const { createBar } = await import('./gl/bar.js');
    show.attach(await createBar($('.show__gl')));
  }), { timeout: 900 });

  phoneScene();
}

/* the member app: words by the phone, one screen at a time */
function phoneScene() {
  const root = $('.app'); const pin = $('.app__pin');
  const head = $('.app__head'); const steps = $$('.app__steps li');
  const phones = $('.app__phones'); const cards = $$('.ph', phones);
  const tint = $('.app__tint');
  const hues = ['127,184,148', '155,147,224', '222,154,174', '207,180,130'];
  let gl = null; let near = false; let cur = 0; let raf = 0; let last = 0; let hue = -1;
  const FIRST = 0.55; const EACH = 0.85;
  const target = () => clamp((scrollY - root.offsetTop) / pin.clientHeight, -1, 4);
  const draw = (s) => {
    const h = 1 - smooth(span(s, 0.18, 0.5));
    head.style.opacity = h.toFixed(3);
    head.style.transform = `translate3d(0,${(-(1 - h) * 70).toFixed(1)}px,0) scale(${(1 - (1 - h) * 0.05).toFixed(3)})`;
    head.style.visibility = h < 0.01 ? 'hidden' : 'visible';
    let at = 0;
    steps.forEach((li, i) => {
      const a = FIRST + i * EACH; const b = a + EACH;
      const inn = smooth(span(s, a - 0.02, a + 0.18)); const out = i < 3 ? smooth(span(s, b - 0.16, b - 0.02)) : 0;
      fade(li, clamp(inn - out), (1 - inn) * 46 - out * 46);
      if (s > a - 0.1) at = i;
      cards[i].classList.toggle('is-on', at === i);
    });
    cards.forEach((c, i) => c.classList.toggle('is-on', i === at));
    phones.style.opacity = span(s, 0.4, 0.6);
    tint.style.opacity = span(s, 0.2, 0.7);
    if (at !== hue) { hue = at; tint.style.setProperty('--h', hues[at]); }
    gl?.set({ s, first: FIRST, each: EACH });
  };
  const loop = (t) => {
    raf = 0;
    const dt = Math.min(0.05, (t - last) / 1000 || 0.016); last = t;
    const to = target();
    cur = lerp(cur, to, damp(12, dt));
    if (Math.abs(cur - to) < 0.0005) cur = to;
    draw(cur);
    if (near && cur !== to) raf = requestAnimationFrame(loop);
  };
  const kick = () => { if (near && !raf) { last = performance.now(); raf = requestAnimationFrame(loop); } };
  watch(root, (v) => { near = v; kick(); }, '10% 0px');
  addEventListener('scroll', kick, { passive: true });
  addEventListener('resize', kick);
  cur = target(); draw(cur);
  loadGL('phone', root, async () => {
    const { createPhone } = await import('./gl/phone.js');
    gl = await createPhone($('.app__gl'), cards.map((c) => $('img', c).getAttribute('src')));
    draw(cur);
  }, '260%');
}

/* what a member is worth, in plates */
{
  let gl = null; let now = null;
  worth((n) => { now = n; gl?.set(n); });
  if (webgl) {
    loadGL('worth', $('.worth'), async () => {
      const { createStack } = await import('./gl/stack.js');
      gl = await createStack($('.worth__gl'), { still: reduced });
      gl.set(now);
    }, '200%');
  }
}

/* the body */
{
  const DAYS = {
    push: ['Chest, front delts, side delts, triceps', ['CHEST', 'FRONT DELTS', 'SIDE DELTS', 'TRICEPS']],
    pull: ['Lats, upper back, traps, rear delts, biceps, forearms', ['LATS', 'UPPER BACK', 'TRAPS', 'REAR DELTS', 'BICEPS', 'FOREARMS']],
    legs: ['Quads, hamstrings, glutes, calves', ['QUADS', 'HAMSTRINGS', 'GLUTES', 'CALVES']],
  };
  const list = $('.body__list');
  const btns = $$('.chips button');
  let gl = null; let day = 'push';
  roving(btns, 'aria-checked', (b) => { day = b.dataset.day; list.textContent = DAYS[day][0]; gl?.light(DAYS[day][1], day); });
  if (webgl) {
    loadGL('body', $('.body'), async () => {
      const { createBody } = await import('./gl/body.js');
      gl = await createBody($('.body__gl'), {
        still: reduced,
        onPick(name) { btns.forEach((x, i) => { x.setAttribute('aria-checked', 'false'); x.tabIndex = i ? -1 : 0; }); list.textContent = name; },
      });
      gl.light(DAYS[day][1], day);
    }, '260%');
  }
}

/* your name on the plate */
{
  const input = $('#gymName'); const claim = $('[data-claim]'); const sec = $('.name');
  const sw = $$('.sw button');
  let gl = null; let color = sw[0].dataset.c; let timer = 0;
  sw.forEach((b) => b.style.setProperty('--c', b.dataset.c));
  const name = () => input.value.replace(/\s+/g, ' ').trim();
  const push = (kick) => gl?.set({ name: name() || 'Your gym', color }, kick);
  input.addEventListener('input', () => {
    const n = name();
    claim.textContent = n ? `Request a demo for ${n}` : 'Request a demo';
    form.gymName(n);
    clearTimeout(timer); timer = setTimeout(() => push(true), 40);
  });
  input.addEventListener('keydown', (e) => { if (e.key === 'Enter') claim.click(); });
  roving(sw, 'aria-checked', (b) => { color = b.dataset.c; sec.style.setProperty('--plate', color); push(true); });
  if (webgl) {
    loadGL('name', sec, async () => {
      const { createName } = await import('./gl/name.js');
      gl = await createName($('.name__gl'), { still: reduced });
      push(false);
    }, '260%');
  }
}
