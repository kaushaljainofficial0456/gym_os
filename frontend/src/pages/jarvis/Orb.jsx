/**
 * THE ORB -- Jarvis's one control and its state at a glance.
 *
 * A tap starts listening; a tap while listening sends what was heard;
 * while Jarvis is busy it stops waiting. The ring and the waveform say
 * which state it is in (idle, listening, thinking, executing, done,
 * error), and so does the label under it -- colour and motion are never
 * the only signal. With reduced motion everything holds still.
 */
const BARS = 28;

export const STATE_LABEL = {
  idle: 'Tap to talk',
  listening: 'Listening…',
  transcribing: 'Catching that…',
  thinking: 'Thinking…',
  executing: 'Working on it…',
  done: 'Done',
  error: 'Something needs a look',
  confirm: 'Waiting for your confirmation',
  speaking: 'Speaking…',
  disabled: 'Voice is unavailable',
};

export default function Orb({ state, level = 0, onPress, label, disabled }) {
  const live = state === 'listening';
  const bars = Array.from({ length: BARS }, (_, i) => {
    // A fixed, symmetric envelope so the waveform reads as a voice shape,
    // scaled by the live level while listening.
    const t = i / (BARS - 1);
    const env = Math.sin(Math.PI * t) ** 1.4;
    const h = live ? 0.18 + env * (0.25 + level * 0.75) : 0.12 + env * 0.18;
    return <span key={i} className="jv-bar" style={{ '--h': h.toFixed(3), '--i': i }} />;
  });
  return (
    <div className="jv-orb-wrap" data-state={state}>
      <button
        type="button"
        className="jv-orb"
        data-state={state}
        onClick={onPress}
        disabled={disabled}
        aria-label={label}
        aria-pressed={live}
      >
        <span className="jv-orb-glow" aria-hidden="true" />
        <span className="jv-orb-ring" aria-hidden="true" />
        <span className="jv-orb-core" aria-hidden="true">
          <span className="jv-wave">{bars}</span>
        </span>
      </button>
    </div>
  );
}
