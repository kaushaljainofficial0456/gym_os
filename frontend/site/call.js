// A sample of the AI voice agent's call, in English or Hindi: a real
// recording, with the words shown as they are said.
//
// calls.json holds, for each recording, how loud it is ten times a second
// (that draws the waveform) and when each sentence is spoken.
import { $, $$, clamp, roving, watch } from './util.js';
import CALLS from './calls.json';

const BARS = 44;
const IDLE = 'Press play. This is how it sounds.';
const mark = (s) => `0:${String(Math.max(0, Math.ceil(s))).padStart(2, '0')}`;

export function sampleCall() {
  const root = $('.call');
  const play = $('.call__play', root); const wave = $('.call__wave', root);
  const say = $('.call__say', root); const time = $('.call__time', root);
  const audio = new Audio(); audio.preload = 'none';
  let lang = 'en'; let raf = 0; let bars = []; let line = null;

  const words = (t) => {
    const { say: list } = CALLS[lang];
    // the sentence being spoken, or the one just finished
    const now = t === null ? null : list.filter(([from]) => from <= t).pop();
    if (now === line) return;
    line = now;
    say.textContent = now ? now[2] : IDLE; say.lang = now ? lang : 'en';
    say.classList.toggle('is-live', !!now);
  };
  const paint = (t) => {
    const { len, loud } = CALLS[lang];
    const done = (t / len) * BARS;
    bars.forEach((b, i) => b.classList.toggle('on', i < done));
    root.style.setProperty('--v', ((loud[Math.min(loud.length - 1, Math.floor(t * 10))] || 0) / 99).toFixed(2));
    time.textContent = mark(t ? len - t : len);
  };
  const load = (code) => {
    lang = code; line = undefined;
    const { loud } = CALLS[code];
    wave.innerHTML = Array.from({ length: BARS }, (_, i) => {
      const part = loud.slice(Math.floor((i / BARS) * loud.length), Math.max(Math.floor(((i + 1) / BARS) * loud.length), Math.floor((i / BARS) * loud.length) + 1));
      return `<i style="--h:${clamp(Math.max(...part) / 99, 0.07, 1).toFixed(2)}"></i>`;
    }).join('');
    bars = [...wave.children];
    audio.src = `/landing/call-${code}.mp3`;
    words(null); paint(0);
  };
  const state = (on) => {
    root.classList.toggle('is-playing', on);
    play.setAttribute('aria-label', on ? 'Pause the sample call' : 'Play the sample call');
  };
  const loop = () => {
    raf = 0;
    if (audio.paused) return;
    words(audio.currentTime); paint(audio.currentTime);
    raf = requestAnimationFrame(loop);
  };
  const start = () => audio.play().catch((e) => { if (e.name !== 'AbortError') { state(false); say.textContent = 'This browser could not play the call.'; } });

  audio.addEventListener('playing', () => { state(true); if (!raf) loop(); });
  audio.addEventListener('pause', () => { state(false); root.style.setProperty('--v', 0); });
  audio.addEventListener('ended', () => { state(false); audio.currentTime = 0; words(null); paint(0); });
  play.addEventListener('click', () => { if (audio.paused) { state(true); start(); } else audio.pause(); });
  roving($$('.call__lang button', root), 'aria-checked', (b) => {
    if (b.dataset.call === lang) return;
    const on = !audio.paused;
    audio.pause(); load(b.dataset.call);
    if (on) start();
  });
  // Nobody should have to hunt for where the voice is coming from.
  watch(root, (v) => { if (!v) audio.pause(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) audio.pause(); });
  load('en');
}
