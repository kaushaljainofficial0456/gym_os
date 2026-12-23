/**
 * THE BAR -- Jarvis's one mark, and its state at a glance.
 *
 * A row of rounded bars, the way the Barbell logo draws one. At rest they
 * stand as a loaded barbell. When there is a voice they become it: the
 * newest sound in the middle, running out to the ends -- the owner's while
 * listening, Jarvis's own while it speaks. While it thinks, one soft
 * swell rolls along the bar. Then the plates spring back on.
 *
 * Waiting for "Jarvis", the shaft hums when the microphone hears a sound:
 * the owner can see that it hears before it ever has to answer.
 *
 * Idle draws nothing: the frame loop runs only while something is
 * happening, and stops by itself once the bars have settled. The heights
 * go straight onto the elements, so a voice never re-renders React. With
 * reduced motion each state is one still shape. The words beside the bar
 * always say the state too: shape and colour are never the only signal.
 */
import { useEffect, useMemo, useRef } from 'react';
import { onLevel, onMic } from './speech.js';

export const STATE_LABEL = {
  idle: 'Tap to talk',
  standby: 'Listening for “Jarvis”',
  awake: 'Listening…',
  followup: 'Listening for your answer…',
  listening: 'Listening…',
  transcribing: 'Catching that…',
  thinking: 'Thinking…',
  working: 'Working on it…',
  executing: 'Working on it…',
  done: 'Done',
  error: 'Something needs a look',
  confirm: 'Waiting for your OK',
  speaking: 'Speaking…',
  paused: 'Paused',
  starting: 'Starting…',
  disabled: 'Voice is unavailable',
};

const KIND = {
  listening: 'voice', awake: 'voice', followup: 'voice', speaking: 'voice',
  transcribing: 'think', thinking: 'think', working: 'think', executing: 'think', starting: 'think',
};

/* From the end inwards: sleeve, plates, collar. Everything between is the
   shaft, a line of dots (`dot` is a bar as tall as it is wide). */
const SIZES = {
  lg: { n: 43, dot: 0.044, load: [0.044, 0.044, 0.34, 0.66, 0.94, 0.94, 0.55] },
  sm: { n: 17, dot: 0.1, load: [0.1, 0.52, 0.94, 0.57] },
  xs: { n: 13, dot: 0.12, load: [0.48, 0.94, 0.57] },
};

const clip = (v) => `inset(${((1 - Math.min(1, v)) * 50).toFixed(2)}% 0 round 99px)`;
/** Something alive for a microphone that gives no level of its own. */
const murmur = (t) => 0.46 + 0.26 * Math.sin(t / 173) * Math.sin(t / 97 + 1.3) + 0.2 * Math.sin(t / 61);

export default function VoiceBar({ state, level = 0, size = 'lg' }) {
  const { n, dot, load } = SIZES[size];
  const rest = useMemo(() => Array.from({ length: n }, (_, i) => load[Math.min(i, n - 1 - i)] ?? dot), [n, dot, load]);
  // uneven on purpose, and always the same: a voice, not a gear
  const grain = useMemo(() => Array.from({ length: n }, (_, i) => 0.62 + 0.38 * Math.abs(Math.sin(i * 2.4 + 0.6))), [n]);
  const root = useRef(null);
  const now = useRef(null); // the heights on screen
  const pace = useRef(null); // and how fast each is moving
  const heard = useRef(level);
  heard.current = level;

  useEffect(() => {
    const bars = [...(root.current?.children || [])];
    const draw = (hs) => bars.forEach((el, i) => { el.style.clipPath = clip(hs[i]); });
    const kind = KIND[state] || 'rest';
    const mid = (n - 1) / 2;

    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
      now.current = kind === 'rest' ? [...rest] : rest.map((_, i) => Math.max(dot, 0.7 * grain[i] * (1 - 0.72 * ((i - mid) / mid) ** 2)));
      draw(now.current);
      return undefined;
    }

    // First seen as a bare bar; the plates go on as it settles.
    now.current ||= rest.map(() => dot);
    const h = now.current;
    const v = pace.current ||= rest.map(() => 0);
    let spoken = null; // stays null for a browser voice that reports nothing
    const off = state === 'speaking' ? onLevel((v) => { spoken = v; }) : null;
    let mic = null; // stays null where the microphone gives no level
    const trail = new Array(14).fill(0); // the last moments of the voice, newest first
    let raf = 0;
    let last = performance.now();
    let pushed = 0;
    let hum = 0;
    const offMic = ['standby', 'awake', 'followup'].includes(state) ? onMic((v) => {
      mic = v;
      if (v && !raf) { last = performance.now(); raf = requestAnimationFrame(frame); }
    }) : null;

    const target = (i, t) => {
      const x = (i - mid) / mid;
      if (kind === 'voice') {
        const v = trail[Math.round(Math.abs(x) * (trail.length - 1))];
        return Math.max(dot, Math.min(1, v * grain[i] * (1 - 0.62 * x * x)));
      }
      if (kind === 'think') {
        const at = ((t / 1500) % 1) * 2.8 - 1.4;
        return dot + 0.62 * Math.exp(-(((x - at) / 0.3) ** 2));
      }
      // the plates stay on; what's between them hums
      if (hum > 0.01 && rest[i] === dot && Math.abs(x) < 0.86) return Math.max(dot, Math.min(0.62, trail[Math.round(Math.abs(x) * (trail.length - 1))] * grain[i] * (1 - 0.5 * x * x)));
      return rest[i];
    };
    function frame(t) {
      raf = 0;
      const dt = Math.min(64, t - last);
      last = t;
      if (state === 'standby') hum += ((mic || 0) - hum) * (mic ? 0.4 : 0.06);
      if ((kind === 'voice' || hum > 0.01) && t - pushed > 42) {
        pushed = t;
        const known = state === 'speaking' ? spoken : state === 'listening' ? heard.current : mic;
        const loud = known == null ? murmur(t) : known * (0.6 + 0.7 * murmur(t));
        trail.unshift(Math.max(0, Math.min(1, loud)));
        trail.pop();
      }
      const settling = kind === 'rest' && hum <= 0.01;
      const k = 1 - Math.exp(-dt / 55);
      let moving = !settling;
      for (let i = 0; i < n; i += 1) {
        if (settling) {
          // a plate has weight: it goes on, sits a little past, and rests.
          // Small steps, so a slow frame can't throw it.
          for (let left = dt; left > 0; left -= 8) {
            const s = Math.min(8, left) / 1000;
            v[i] += ((rest[i] - h[i]) * 260 - v[i] * 17) * s;
            h[i] = Math.max(dot * 0.8, h[i] + v[i] * s);
          }
          if (Math.abs(rest[i] - h[i]) > 0.003 || Math.abs(v[i]) > 0.03) moving = true;
          else { h[i] = rest[i]; v[i] = 0; }
        } else { h[i] += (target(i, t) - h[i]) * k; v[i] = 0; }
      }
      draw(h);
      if (moving) raf = requestAnimationFrame(frame);
    }
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); off?.(); offMic?.(); };
  }, [state, n, dot, rest, grain]);

  return (
    <span ref={root} className={`jv-bar is-${size}`} data-state={state} aria-hidden="true">
      {rest.map((v, i) => <i key={i} style={{ clipPath: clip(now.current ? now.current[i] : dot) }} />)}
    </span>
  );
}
