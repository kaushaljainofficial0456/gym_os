// The introduction film: loops silently, and the visitor can turn on the
// sound, change its speed and change the narration language.
//
// The three language files carry the same picture, frame for frame; only the
// sound differs. So a language change loads the other file in the second
// <video>, seeks it to the same moment, and swaps when it is really playing.
// The film never jumps back and never goes black.
import { $, $$, clamp, reduced, roving } from './util.js';
import CAPTIONS from './captions.json';

const LEN = 72;
const NAMES = { en: 'English', hi: 'Hindi', kn: 'Kannada' };

export function createFilm(root) {
  const vids = $$('.film__v', root);
  let live = vids[0];
  let spare = vids[1];
  const bar = $('.film__bar', root);
  const act = (n) => $(`[data-act=${n}]`, bar);
  const seek = $('.film__seek', bar);
  const time = $('.film__time', bar);
  const cc = $('.film__cc', root);
  const langBox = $('.film__lang', bar);
  const langBtns = $$('button', langBox);
  const menu = $('.film__menu', bar);
  const unmute = $('.film__unmute', root);
  const bigPlay = $('.film__play', root);
  const note = $('.film__note', root);

  const wide = innerWidth * Math.min(devicePixelRatio || 1, 2) > 1500 && innerWidth > 900;
  const saver = navigator.connection?.saveData;
  const src = (lang) => `/landing/film-${lang}-${wide && !saver ? 1080 : 720}.mp4`;

  const S = {
    lang: 'en', rate: 1, muted: true,
    wants: !reduced && !saver,   // the visitor (or autoplay) wants it running
    onscreen: true, started: false, ccUser: null, seeking: false, swap: 0,
  };

  // Greet a Hindi or Kannada browser in its own language.
  const nav = (navigator.languages || [navigator.language || '']).map((l) => l.slice(0, 2));
  const first = nav.find((l) => l === 'en' || l === 'hi' || l === 'kn');
  if (first) S.lang = first;

  const prime = (v, lang) => {
    v.src = src(lang);
    v.muted = S.muted;
    v.defaultPlaybackRate = S.rate;
    v.playbackRate = S.rate;
  };
  const start = () => { if (!S.started) { S.started = true; prime(live, S.lang); } };

  const say = (t) => { note.textContent = t; clearTimeout(say.t); if (t) say.t = setTimeout(() => { note.textContent = ''; }, 3200); };

  function paint() {
    const paused = !S.wants;
    root.classList.toggle('is-paused', paused);
    root.classList.toggle('is-loud', !S.muted);
    act('play').setAttribute('aria-label', paused ? 'Play' : 'Pause');
    act('mute').setAttribute('aria-label', S.muted ? 'Turn sound on' : 'Turn sound off');
    act('mute').setAttribute('aria-pressed', !S.muted);
    bigPlay.hidden = !paused;
    unmute.classList.toggle('is-gone', !S.muted || paused);
    unmute.tabIndex = S.muted && !paused ? 0 : -1;
    const r = act('rate');
    r.textContent = `${S.rate}\u00d7`;
    r.setAttribute('aria-label', `Playback speed, ${S.rate === 1 ? 'normal' : `${S.rate} times`}`);
    $$('button', menu).forEach((b) => b.setAttribute('aria-checked', +b.dataset.rate === S.rate));
    langBtns.forEach((b, i) => {
      const on = b.dataset.lang === S.lang;
      b.setAttribute('aria-checked', on);
      b.tabIndex = on ? 0 : -1;
      if (on) langBox.style.setProperty('--l', i);
    });
    act('cc').setAttribute('aria-pressed', ccOn());
  }

  function run() {
    if (S.wants && S.onscreen && !document.hidden) {
      start();
      const p = live.play();
      p?.catch((e) => {
        // Autoplay refused (battery saver, for one): offer the button.
        if (e.name === 'NotAllowedError' && S.wants) { S.wants = false; paint(); }
      });
    } else {
      live.pause();
    }
    root.classList.toggle('is-live', S.wants && S.onscreen);
  }

  const setPlaying = (on) => { S.wants = on; run(); paint(); };
  const setMuted = (m) => { S.muted = m; live.muted = m; if (!m && !S.wants) S.wants = true; run(); paint(); };
  const setRate = (r) => {
    S.rate = r;
    for (const v of vids) { v.defaultPlaybackRate = r; v.playbackRate = r; v.preservesPitch = true; }
    paint();
  };

  function setLang(lang) {
    if (lang === S.lang) return;
    const from = S.lang;
    S.lang = lang;
    paint();
    const id = ++S.swap;
    if (!S.started) return;
    langBox.classList.add('is-busy');
    const v = spare;
    prime(v, lang);
    // Started inside the tap, so phones allow this second video to have sound;
    // then silent until it takes over, so two narrators never overlap.
    v.play()?.catch(() => {});
    v.muted = true;
    const done = () => { clearTimeout(timer); v.onloadedmetadata = v.onseeked = v.onplaying = v.oncanplay = v.onerror = null; langBox.classList.remove('is-busy'); };
    const fail = () => {
      if (id !== S.swap) return;
      done(); v.removeAttribute('src'); v.load();
      S.lang = from; paint(); say(`${NAMES[lang]} did not load. Check your connection and try again.`);
    };
    const timer = setTimeout(fail, 15000);
    v.onerror = fail;
    // Aim a little ahead, by as long as getting there takes. If the first try
    // lands wide (a slow connection), aim again with the time that one took.
    let from0 = 0; let tries = 0;
    const aim = (lead) => { from0 = performance.now(); tries += 1; v.currentTime = (live.currentTime + (live.paused ? 0 : lead * S.rate)) % LEN; };
    v.onloadedmetadata = () => aim(0.35);
    v.onseeked = () => {
      const take = () => {
        if (id !== S.swap) return;
        const off = Math.abs(v.currentTime - live.currentTime);
        if (Math.min(off, LEN - off) > 0.4 && tries < 3) { v.oncanplay = null; aim((performance.now() - from0) / 1000); return; }
        done();
        live.pause();
        v.muted = S.muted; v.playbackRate = S.rate;
        live.classList.remove('is-on'); live.setAttribute('aria-hidden', 'true'); live.tabIndex = -1;
        v.classList.add('is-on'); v.removeAttribute('aria-hidden');
        [live, spare] = [v, live];
        spare.removeAttribute('src'); spare.load();   // stop downloading the old one
        run();
      };
      if (v.readyState >= 3) take(); else v.oncanplay = take;
    };
  }

  /* subtitles: on by themselves when the words on screen (English) are not
     the language chosen and the sound is off; the button overrides that. */
  const ccOn = () => (S.ccUser ?? (S.lang !== 'en' && S.muted));
  let line = null;
  function captions(t) {
    let text = '';
    if (ccOn()) {
      const c = CAPTIONS[S.lang].find((x) => t >= x[0] && t < x[1]);
      if (c) text = c[2];
    }
    if (text === line) return;
    line = text;
    cc.textContent = text;
    cc.lang = S.lang;
    cc.hidden = !text;
  }

  const clock = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;
  let shown = '';
  function tick() {
    const t = live.currentTime || 0;
    if (!S.seeking) {
      seek.value = t;
      seek.style.setProperty('--p', `${(t / LEN) * 100}%`);
    }
    const c = clock(t);
    if (c !== shown) { shown = c; time.textContent = c; seek.setAttribute('aria-valuetext', `${Math.floor(t)} of ${LEN} seconds`); }
    captions(t);
  }

  /* the light the film throws: average colour of its left and right thirds */
  const glow = $('.film__glow', root);
  const g = glow.getContext('2d', { willReadFrequently: true });
  const light = { l: [0, 0, 0], r: [0, 0, 0] };
  function sample() {
    if (live.readyState < 2) return light;
    try {
      g.drawImage(live, 0, 0, 32, 18);
      const d = g.getImageData(0, 0, 32, 18).data;
      const sum = (x0, x1) => {
        const s = [0, 0, 0];
        for (let y = 0; y < 18; y += 1) for (let x = x0; x < x1; x += 1) {
          const i = (y * 32 + x) * 4;
          for (let k = 0; k < 3; k += 1) s[k] += (d[i + k] / 255) ** 2.2;
        }
        return s.map((v) => v / (18 * (x1 - x0)));
      };
      light.l = sum(0, 12); light.r = sum(20, 32);
    } catch { /* a frame that cannot be read just leaves the light as it was */ }
    return light;
  }

  /* wiring */
  act('play').addEventListener('click', () => setPlaying(!S.wants));
  bigPlay.addEventListener('click', () => setPlaying(true));
  act('mute').addEventListener('click', () => setMuted(!S.muted));
  unmute.addEventListener('click', () => setMuted(false));
  act('cc').addEventListener('click', () => { S.ccUser = !ccOn(); paint(); tick(); });
  vids.forEach((v) => v.addEventListener('click', () => (S.muted && S.wants ? setMuted(false) : setPlaying(!S.wants))));
  seek.addEventListener('input', () => {
    S.seeking = true; start();
    const t = +seek.value;
    seek.style.setProperty('--p', `${(t / LEN) * 100}%`);
    if (live.readyState >= 1) live.currentTime = Math.min(t, LEN - 0.1);
  });
  seek.addEventListener('change', () => { S.seeking = false; });
  roving(langBtns, 'aria-checked', (b) => setLang(b.dataset.lang));

  const rateBtn = act('rate');
  const items = $$('button', menu);
  const openMenu = (on, back) => {
    menu.hidden = !on;
    rateBtn.setAttribute('aria-expanded', on);
    if (on) (items.find((b) => +b.dataset.rate === S.rate) || items[0]).focus({ preventScroll: true });
    else if (back) rateBtn.focus({ preventScroll: true });
  };
  rateBtn.addEventListener('click', () => openMenu(menu.hidden));
  items.forEach((b, i) => {
    b.addEventListener('click', () => { setRate(+b.dataset.rate); openMenu(false, true); });
    b.addEventListener('keydown', (e) => {
      const s = { ArrowDown: 1, ArrowUp: -1 }[e.key];
      if (s) { e.preventDefault(); items[(i + s + items.length) % items.length].focus(); }
      if (e.key === 'Escape') { e.stopPropagation(); openMenu(false, true); }
      if (e.key === 'Tab') openMenu(false);
    });
  });
  document.addEventListener('pointerdown', (e) => { if (!menu.hidden && !$('.film__rate', bar).contains(e.target)) openMenu(false); });

  const full = act('full');
  const canFull = root.requestFullscreen || live.webkitEnterFullscreen;
  if (!canFull) full.hidden = true;
  full.addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (root.requestFullscreen) root.requestFullscreen().catch(() => {});
    else { start(); live.webkitEnterFullscreen?.(); }        // iPhone's own player
  });
  let idle = 0;
  const awake = () => {
    root.classList.remove('is-idle');
    clearTimeout(idle);
    if (document.fullscreenElement === root) idle = setTimeout(() => root.classList.add('is-idle'), 2600);
  };
  root.addEventListener('pointermove', awake);
  root.addEventListener('keydown', awake);
  document.addEventListener('fullscreenchange', () => {
    const on = document.fullscreenElement === root;
    full.setAttribute('aria-label', on ? 'Leave full screen' : 'Full screen');
    awake();
  });
  // iPhone's player pauses the video when it closes; carry on if we were on.
  vids.forEach((v) => v.addEventListener('webkitendfullscreen', () => { S.muted = v.muted; setTimeout(run, 300); paint(); }));
  document.addEventListener('visibilitychange', run);

  setRate(1);
  paint();
  run();

  return {
    tick, sample,
    get playing() { return S.wants && S.onscreen; },
    setOnscreen(on) { if (on !== S.onscreen) { S.onscreen = on; run(); } },
    /** From the top, with sound: the "Watch with sound" button. */
    watch() {
      start();
      if (live.readyState >= 1) live.currentTime = 0;
      S.onscreen = true;
      setMuted(false);
    },
    get time() { return clamp(live.currentTime || 0, 0, LEN); },
  };
}
