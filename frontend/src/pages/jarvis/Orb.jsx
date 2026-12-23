/**
 * THE ORB -- Jarvis's one control and its state at a glance.
 *
 * A reactor of rings around a glowing core, with a circle of bars that
 * moves with the voice: the owner's while listening, Jarvis's own while
 * it speaks (the level is written straight to a CSS variable, so the
 * voice never re-renders React). Thinking turns the arcs; done flashes
 * green; an error turns red; Jarvis mode's standby breathes slowly.
 *
 * A tap starts listening; a tap while listening sends what was heard;
 * while Jarvis is busy it stops waiting. The label under it always says
 * the state in words -- colour and motion are never the only signal. With
 * reduced motion everything holds still. Nothing animates while idle.
 */
import { useEffect, useRef } from 'react';
import { onLevel } from './speech.js';

const BARS = 56;
const TICKS = 72;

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
  confirm: 'Waiting for your confirmation',
  speaking: 'Speaking…',
  paused: 'Paused',
  starting: 'Starting…',
  disabled: 'Voice is unavailable',
};

/* a fixed, uneven envelope so the ring reads as a voice, not a gear */
const K = Array.from({ length: BARS }, (_, i) => {
  const a = (i / BARS) * Math.PI * 2;
  return (0.45 + 0.35 * Math.abs(Math.sin(a * 3)) + 0.2 * Math.abs(Math.cos(a * 7))).toFixed(3);
});

export default function Orb({ state, level = 0, onPress, label, disabled, size = 'lg', as = 'button' }) {
  const ref = useRef(null);
  const speaking = state === 'speaking';

  // Jarvis's voice level, straight onto the element.
  useEffect(() => {
    if (!speaking) return undefined;
    const el = ref.current;
    const off = onLevel((v) => el?.style.setProperty('--lvl', v.toFixed(3)));
    return () => { off(); el?.style.setProperty('--lvl', '0'); };
  }, [speaking]);
  // The owner's voice level (the mic hook's state).
  useEffect(() => {
    if (speaking) return;
    ref.current?.style.setProperty('--lvl', (['listening', 'awake', 'followup'].includes(state) ? level : 0).toFixed(3));
  }, [level, state, speaking]);

  const body = (
    <>
      <svg className="jv-orb-svg" viewBox="0 0 200 200" aria-hidden="true">
        <g className="jv-orb-ticks">
          {Array.from({ length: TICKS }, (_, i) => (
            <line key={i} x1="100" y1="3" x2="100" y2={i % 6 === 0 ? 10 : 7} transform={`rotate(${(i * 360) / TICKS} 100 100)`} />
          ))}
        </g>
        <circle className="jv-orb-track" cx="100" cy="100" r="68" />
      </svg>
      {/* HTML, not SVG: a turning HTML element runs on the compositor;
          a turning SVG shape repaints every frame. */}
      <span className="jv-orb-arc a1" aria-hidden="true" />
      <span className="jv-orb-arc a2" aria-hidden="true" />
      <span className="jv-orb-core" aria-hidden="true"><span className="jv-orb-heart" /></span>
      <span className="jv-orb-bars" aria-hidden="true">
        {K.map((k, i) => <i key={i} style={{ '--a': `${(i * 360) / BARS}deg`, '--k': k }} />)}
      </span>
    </>
  );

  return (
    <div className={`jv-orb-wrap is-${size}`} data-state={state}>
      {as === 'button' ? (
        <button ref={ref} type="button" className="jv-orb" data-state={state} onClick={onPress} disabled={disabled}
          aria-label={label} aria-pressed={['listening', 'awake'].includes(state)}>
          {body}
        </button>
      ) : (
        <span ref={ref} className="jv-orb" data-state={state} aria-hidden="true">{body}</span>
      )}
    </div>
  );
}
