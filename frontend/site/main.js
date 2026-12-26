// The marketing page. Text and images are in landing.html and work without
// any of this; three.js loads only after the first paint, one scene at a time
// as each comes near.
import './landing.css';
import { $, $$, reduced, roving, watch, scroller } from './util.js';
import { createFilm } from './film.js';
import { createShow } from './show.js';
import { followUp, screens, crowd, tiles, till, worth, rail } from './play.js';
import { sampleCall } from './call.js';
import { createDevice } from './device.js';
import { bookForm } from './form.js';
import { countVisit } from './visit.js';

const html = document.documentElement;
html.classList.add('js');
if (import.meta.env.PROD) countVisit();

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

/* nav: clear at the top, out of the way while reading on, back on the way up, in ink that suits what is under it */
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
  let on = false; let away = false; let was = scrollY; let turn = was;     // turn: where the scroll last changed direction
  const hide = (v) => { if (v !== away) { away = v; nav.classList.toggle('is-away', v); } };
  const paint = () => {
    const y = Math.max(0, scrollY); const now = y > 40;
    if (now !== on) { on = now; nav.classList.toggle('is-on', on); }
    if ((y - was) * (was - turn) < 0) turn = was;
    was = y;
    if (y < 5 || y < turn - 24) hide(false);
    else if (y > turn + 12 && !nav.classList.contains('is-open')) hide(true);
  };
  addEventListener('scroll', paint, { passive: true });
  paint();
  nav.addEventListener('focusin', () => { if (nav.querySelector(':focus-visible')) hide(false); });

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
till(); followUp(); rail(); screens(); crowd(); tiles(); sampleCall();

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

/* the member app: scrolling picks the screen, and the styles do the moving */
function phoneScene() {
  const root = $('.app'); const pin = $('.app__pin');
  const words = [$('.app__head'), ...$$('.app__steps li')];
  const dev = createDevice(root, $$('.app__phones img'));
  pin.append(dev.el);
  const FIRST = 0.42; let each = 0.5; let y0 = 0; let H = 1; let at = -1;
  const pick = () => {
    const s = (scrollY - y0) / H;
    const n = s < FIRST ? 0 : Math.min(4, 1 + Math.floor((s - FIRST) / each));
    if (n === at) return;
    at = n; pin.dataset.step = n; dev.step(n);
    words.forEach((el, i) => el.classList.toggle('is-on', i === n));
  };
  // `.app__in` is a screen with the phone's toolbar showing: a length that never changes mid-scroll.
  const measure = () => { y0 = root.offsetTop; H = $('.app__in').clientHeight || 1; each = ((root.offsetHeight - pin.clientHeight) / H - FIRST) / 4; pick(); };
  addEventListener('scroll', pick, { passive: true });
  // The sections above settle as images and fonts arrive, so measure again when the page changes height.
  new ResizeObserver(measure).observe(document.body);
  measure();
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
