/**
 * ARRIVAL — the moment between signing in and the home screen.
 *
 * The brand's black, the badge drawing itself in and the person's name in
 * the serif. About two seconds, and a tap anywhere skips it -- a ceremony
 * nobody can hurry is a delay. (The rotating quote under the name was cut:
 * it was text to read on the way into the app, not part of the welcome.)
 *
 * Portalled to <body>: it is opened from inside the sign-in panel, whose
 * entrance animation transforms it, and a transformed ancestor turns
 * position:fixed into "fixed to that box".
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import BrandMark from './brand/BrandMark.jsx';
import './auth/auth.css';

const HOLD_MS = 1500;
const FADE_MS = 520;

export default function MotivationalWelcome({ name, onComplete }) {
  const [leaving, setLeaving] = useState(false);
  const done = useRef(onComplete);
  done.current = onComplete;
  const first = String(name || '').trim().split(/\s+/)[0];

  useEffect(() => {
    const out = setTimeout(() => setLeaving(true), HOLD_MS);
    return () => clearTimeout(out);
  }, []);
  useEffect(() => {
    if (!leaving) return undefined;
    const t = setTimeout(() => done.current?.(), FADE_MS);
    return () => clearTimeout(t);
  }, [leaving]);

  return createPortal(
    <div className={`arrival${leaving ? ' is-leaving' : ''}`} role="status" aria-live="polite" onClick={() => setLeaving(true)}>
      <div className="auth-aurora" />
      <div className="arrival__inner">
        <BrandMark animate className="arrival__mark" />
        <h2 className="arrival__hello">
          <span className="auth-word"><span style={{ animationDelay: '350ms' }}>{first ? `Welcome, ${first}.` : 'Welcome.'}</span></span>
        </h2>
      </div>
    </div>,
    document.body,
  );
}
