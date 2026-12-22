import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Field } from './authKit.jsx';

// The emailed sign-up code, shared by every "create account" form. The
// server answers the first submit with EMAIL_CODE_REQUIRED (it has sent
// the code, and created nothing); the form then shows six boxes and the
// next submit carries the code. `body` goes into that request.
const EMPTY = ['', '', '', '', '', ''];

export function useEmailCode(email) {
  const address = email.trim().toLowerCase();
  const [sent, setSent] = useState(null); // { to, resendAt, notice }
  const [digits, setDigits] = useState(EMPTY);
  // Change the address and the code no longer applies.
  const asked = !!sent && sent.to === address;
  const code = digits.join('');
  const complete = code.length === EMPTY.length;
  return {
    asked,
    sent,
    digits,
    setDigits,
    body: asked && complete ? { emailCode: code } : {},
    // Spread on the form's submit button.
    cta: asked ? { disabled: !complete } : {},
    label: (plain) => (asked ? 'Verify and create account' : plain),
    // True when the "error" was only the server asking for the code.
    handle(ex) {
      if (ex.data?.code !== 'EMAIL_CODE_REQUIRED') return false;
      setSent({ to: address, resendAt: Date.now() + (ex.data.retryAfter || 60) * 1000, notice: ex.data.error });
      setDigits(EMPTY);
      return true;
    },
  };
}

function useSecondsUntil(when) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!when) return undefined;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [when]);
  return Math.max(0, Math.ceil(((when || 0) - now) / 1000));
}

export default function EmailCode({ otp, id, busy }) {
  const boxes = useRef([]);
  const wait = useSecondsUntil(otp.asked ? otp.sent.resendAt : 0);
  // A new code was just sent: start again from the first box.
  useEffect(() => { if (otp.asked) boxes.current[0]?.focus(); }, [otp.asked, otp.sent?.resendAt]);
  if (!otp.asked) return null;

  const focus = (i) => boxes.current[Math.max(0, Math.min(i, EMPTY.length - 1))]?.focus();
  // Writes what was typed, pasted or autofilled, starting at box i.
  const fill = (i, text) => {
    const typed = text.replace(/\D/g, '');
    const from = typed.length >= EMPTY.length ? 0 : i;
    const next = [...otp.digits];
    if (!typed) next[i] = '';
    for (let k = 0; k < typed.length && from + k < EMPTY.length; k += 1) next[from + k] = typed[k];
    otp.setDigits(next);
    if (typed) focus(from + typed.length);
  };
  const keyDown = (i) => (e) => {
    if (e.key === 'Backspace' && !otp.digits[i] && i > 0) { e.preventDefault(); fill(i - 1, ''); focus(i - 1); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); focus(i - 1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); focus(i + 1); }
  };
  // A submit with no code asks the server to send a new one. flushSync so
  // the form's submit handler sees the emptied boxes.
  const resend = (e) => {
    const { form } = e.currentTarget;
    flushSync(() => otp.setDigits(EMPTY));
    form.requestSubmit();
  };

  return (
    <Field id={id} label="Code from your email"
      aside={(
        <button type="button" className="auth-aside" onClick={resend} disabled={busy || wait > 0}>
          {wait > 0 ? `Resend in ${wait}s` : 'Resend code'}
        </button>
      )}>
      <div role="group" aria-label="6-digit code" aria-describedby={`${id}-hint`}
        style={{ display: 'grid', gridTemplateColumns: 'repeat(6, minmax(0, 1fr))', gap: 8 }}>
        {otp.digits.map((digit, i) => (
          <input key={i} id={i === 0 ? id : `${id}-${i}`} ref={(el) => { boxes.current[i] = el; }}
            className="input auth-input" style={{ paddingInline: 0, textAlign: 'center', minWidth: 0, width: '100%' }}
            type="text" inputMode="numeric" autoComplete={i === 0 ? 'one-time-code' : 'off'}
            aria-label={`Digit ${i + 1} of 6`} value={digit} readOnly={busy}
            onChange={(e) => fill(i, e.target.value)} onKeyDown={keyDown(i)}
            onFocus={(e) => e.target.select()}
            onPaste={(e) => { e.preventDefault(); fill(i, e.clipboardData.getData('text')); }} />
        ))}
      </div>
      <p id={`${id}-hint`} className="auth-hint" role="status">{otp.sent.notice} Check spam too.</p>
    </Field>
  );
}
