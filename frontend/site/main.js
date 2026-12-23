// The marketing page. Text and images are in landing.html and work without
// any of this; three.js loads only after the first paint, one scene at a time
// as each comes near.
import './landing.css';
import { $, $$, reduced, roving, watch, clamp, span, smooth, lerp, damp, fade, scroller } from './util.js';
import { createFilm } from './film.js';
import { createShow } from './show.js';
import { followUp, screens, crowd, tiles, till, worth, rail } from './play.js';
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
  const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); } }), { rootMargin: matchMedia('(hover:hover)').matches ? '0px 0px -9% 0px' : '0px', threshold: 0.01 });
  $$('.rv').forEach((el) => {
    const sib = [...el.parentElement.children].filter((c) => c.classList.contains('rv'));
    el.style.setProperty('--d', Math.min(sib.indexOf(el), 4));
    io.observe(el);
  });
}

/* nav: clear at the top, solid after, and ink that suits what is under it */
{
  const nav = $('#nav');
  const lights = $$('.light');
  const under = lights.map(() => false);
  // A line just under the top of the window: is a light section crossing it?
  let line = null;
  const rule = () => {
    line?.disconnect();
    line = new IntersectionObserver((es) => {
      es.forEach((e) => { under[lights.indexOf(e.target)] = e.isIntersecting; });
      nav.classList.toggle('is-light', under.includes(true));
    }, { rootMargin: `-28px 0px -${Math.max(0, innerHeight - 31)}px 0px` });
    lights.forEach((el) => line.observe(el));
  };
  rule(); addEventListener('resize', rule);
  let on = false;
  const paint = () => { const now = scrollY > 120; if (now !== on) { on = now; nav.classList.toggle('is-on', on); } };
  addEventListener('scroll', paint, { passive: true });
  paint();

  /* the menu, on narrow windows */
  const btn = $('.nav__menu'); const menu = $('#menu');
  const open = (v) => { nav.classList.toggle('is-open', v); btn.setAttribute('aria-expanded', v); btn.setAttribute('aria-label', v ? 'Close menu' : 'Menu'); };
  btn.addEventListener('click', () => open(!nav.classList.contains('is-open')));
  menu.addEventListener('click', (e) => { if (e.target.closest('a')) open(false); });
  nav.addEventListener('keydown', (e) => { if (e.key === 'Escape' && nav.classList.contains('is-open')) { open(false); btn.focus(); } });
  document.addEventListener('pointerdown', (e) => { if (!nav.contains(e.target)) open(false); });
  nav.addEventListener('focusout', (e) => { if (e.relatedTarget && !nav.contains(e.relatedTarget)) open(false); });
}

/* A mouse wheel moves in jumps, so there the page glides. Fingers and
   trackpads on phones already do, better than any script could: left alone. */
if (!reduced && matchMedia('(hover:hover) and (pointer:fine)').matches) {
  import('lenis').then(({ default: Lenis }) => {
    const lenis = new Lenis({ autoRaf: true, lerp: 0.115, anchors: true, stopInertiaOnNavigate: true });
    scroller.to = (y) => lenis.scrollTo(y, { duration: 1.1 });
  }).catch(() => {});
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
  if (show) scroller.to(show.cinema); else $('.film__frame').scrollIntoView({ block: 'center' });
});

const form = bookForm();
till(); followUp(); rail(); screens(); crowd(); tiles();

/* ---------- 3D ---------- */
const idle = window.requestIdleCallback || ((f) => setTimeout(f, 200));
const rest = [];
let building = Promise.resolve();
const loadGL = (name, el, make, margin = '120%') => {
  let done = false;
  const start = () => {
    if (done) return building;
    done = true;
    // One at a time: two scenes building at once would be felt in the scroll.
    building = building.then(async () => {
      try { await make(); html.classList.add(`gl-${name}`); } catch (e) { console.warn(`3D scene "${name}" did not start`, e); }
    });
    return building;
  };
  rest.push([el, start]);
  watch(el, (near) => { if (near) start(); }, margin);
};
/* The rest are built one by one, in page order, whenever the page is still:
   someone who watches the film a while then scrolls past nothing half made.
   Not on a slow or metered line: there, only as reached. */
let moved = 0;
addEventListener('scroll', () => { moved = performance.now(); }, { passive: true });
async function ahead() {
  const net = navigator.connection;
  if (net?.saveData || /2g|3g/.test(net?.effectiveType || '')) return;
  rest.sort(([a], [b]) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
  const still = (then) => { if (performance.now() - moved > 700) idle(then, { timeout: 1500 }); else setTimeout(still, 350, then); };
  for (const [, start] of rest) {
    await new Promise((d) => { setTimeout(still, 300, d); });
    await start();
  }
}

if (!calm) {
  // The opening scene waits for the page itself, never the other way round.
  idle(() => loadGL('bar', $('.show'), async () => {
    const { createBar } = await import('./gl/bar.js');
    show.attach(await createBar($('.show__gl')));
    ahead();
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
  const FIRST = 0.5; let EACH = 0.85; let y0 = 0; let H = 1;
  const measure = () => { y0 = root.offsetTop; H = pin.clientHeight || 1; EACH = (root.offsetHeight / H - 1 - FIRST) / 4.05; };
  const target = () => clamp((scrollY - y0) / H, -1, 5);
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
    });
    if (!gl) phones.style.opacity = span(s, 0.4, 0.6);
    tint.style.opacity = span(s, 0.2, 0.7);
    if (at !== hue) { hue = at; tint.style.setProperty('--h', hues[at]); cards.forEach((c, i) => c.classList.toggle('is-on', i === at)); }
    gl?.set({ s, first: FIRST, each: EACH });
  };
  const loop = (t) => {
    raf = 0;
    const dt = Math.min(0.05, (t - last) / 1000 || 0.016); last = t;
    const to = target();
    cur = lerp(cur, to, damp(16, dt));
    if (Math.abs(cur - to) < 0.0005) cur = to;
    draw(cur);
    if (near && cur !== to) raf = requestAnimationFrame(loop);
  };
  const kick = () => { if (near && !raf) { last = performance.now(); raf = requestAnimationFrame(loop); } };
  watch(root, (v) => { near = v; kick(); }, '10% 0px');
  addEventListener('scroll', kick, { passive: true });
  // The sections above settle as images and fonts arrive, so measure again when the page changes height.
  new ResizeObserver(() => { measure(); kick(); }).observe(document.body);
  measure(); cur = target(); draw(cur);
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
