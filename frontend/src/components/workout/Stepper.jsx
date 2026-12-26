/**
 * A number you change with a thumb: less, more, or tap it and type. Hold a
 * button and it keeps going. The field in the middle is an ordinary number
 * input, given by the caller.
 */
import { useEffect, useRef } from 'react';

const Sign = ({ more }) => <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><path d={more ? 'M12 5.5v13M5.5 12h13' : 'M5.5 12h13'} /></svg>;

export default function Stepper({ label, name, onStep, less = true, more = true, children }) {
  const live = useRef(onStep);
  live.current = onStep;
  const hold = useRef({ t: 0, went: false });
  const stop = () => clearTimeout(hold.current.t);
  useEffect(() => stop, []);
  const button = (by, ok) => (
    <button type="button" aria-label={`${by > 0 ? 'More' : 'Less'}: ${name || label}`} disabled={!ok}
      onPointerDown={() => {
        hold.current.went = false;
        const again = (wait) => { hold.current.t = setTimeout(() => { hold.current.went = true; live.current(by); again(Math.max(70, wait * 0.8)); }, wait); };
        again(420);
      }}
      onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop} onContextMenu={(e) => e.preventDefault()}
      onClick={() => { stop(); if (!hold.current.went) onStep(by); hold.current.went = false; }}>
      <Sign more={by > 0} />
    </button>
  );
  return (
    <div className="wk-step">
      {button(-1, less)}
      <label>{children}<span>{label}</span></label>
      {button(1, more)}
    </div>
  );
}
