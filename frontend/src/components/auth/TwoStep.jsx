/**
 * TWO-STEP SIGN-IN (A-12): the screens for a code from an authenticator
 * app, shared by the sign-in dialog below and Settings -> Two-step sign-in.
 *
 * Only gym owners and Barbell administrators have it (the backend decides;
 * routes/mfa.js). The server never answers a wrong code with a 401, which
 * api() would read as "signed out": a wrong code is a 422, an expired
 * sign-in a 410.
 */
import { useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { Check, Copy, Download, KeyRound, ShieldCheck } from 'lucide-react';
import { api } from '../../api.js';
import { Modal } from '../UI.jsx';

const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) });

/** '123 456' / '123-456' -> '123456'. Recovery codes look like 'abcde-fghjk'. */
export const cleanCode = (v) => String(v || '').replace(/\D/g, '').slice(0, 6);
const cleanRecovery = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9-]/g, '').slice(0, 20);

/** The six-digit field. one-time-code lets the phone offer the code itself. */
export function CodeField({ id = 'mfa-code', value, onChange, label = 'Code from your app', autoFocus = true }) {
  return (
    <label htmlFor={id} className="block">
      <span className="t-sub block mb-1.5" style={{ fontSize: '.8rem', fontWeight: 600 }}>{label}</span>
      <input id={id} className="input w-full text-center tabular-nums" style={{ fontSize: '1.5rem', letterSpacing: '.35em' }}
        inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]*" maxLength={7} placeholder="000000"
        autoFocus={autoFocus} value={value} onChange={(e) => onChange(cleanCode(e.target.value))} />
    </label>
  );
}

export function RecoveryField({ id = 'mfa-recovery', value, onChange, autoFocus = true }) {
  return (
    <label htmlFor={id} className="block">
      <span className="t-sub block mb-1.5" style={{ fontSize: '.8rem', fontWeight: 600 }}>Recovery code</span>
      <input id={id} className="input w-full text-center" style={{ fontSize: '1.1rem', letterSpacing: '.12em' }}
        autoComplete="off" autoCapitalize="none" spellCheck={false} placeholder="xxxxx-xxxxx"
        autoFocus={autoFocus} value={value} onChange={(e) => onChange(cleanRecovery(e.target.value))} />
    </label>
  );
}

function Problem({ children }) {
  if (!children) return null;
  return <p role="alert" className="text-[13px] mt-3" style={{ color: 'rgb(var(--bad-rgb))' }}>{children}</p>;
}

/** The secret as a QR code, as text in groups of four, and as an app link. */
export function SetupPanel({ setup }) {
  const [copied, setCopied] = useState(false);
  const grouped = setup.secret.replace(/(.{4})/g, '$1 ').trim();
  const copy = async () => {
    try { await navigator.clipboard.writeText(setup.secret); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { /* clipboard blocked */ }
  };
  return (
    <div className="space-y-3">
      <p className="t-sub" style={{ fontSize: '.85rem' }}>
        In an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password and the like), add an account and scan this code.
      </p>
      <div className="flex justify-center">
        <div className="rounded-xl p-3" style={{ background: '#fff' }}>
          <QRCodeSVG value={setup.otpauthUrl} size={176} level="M" aria-label="QR code for your authenticator app" />
        </div>
      </div>
      <div className="rounded-xl px-3 py-2.5" style={{ border: '1px solid var(--line)' }}>
        <div className="t-sub" style={{ fontSize: '.75rem' }}>Can’t scan? Type this key instead</div>
        <div className="flex items-center gap-2 mt-1">
          <code className="flex-1 break-all tabular-nums" style={{ fontSize: '.9rem', letterSpacing: '.04em' }} data-testid="mfa-secret">{grouped}</code>
          <button type="button" className="btn btn-sm shrink-0" onClick={copy} aria-label="Copy key">
            {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
          </button>
        </div>
        <a className="t-sub underline mt-1.5 inline-block" style={{ fontSize: '.75rem' }} href={setup.otpauthUrl}>Open in an authenticator app on this phone</a>
      </div>
    </div>
  );
}

/** The ten single-use codes, shown once. */
export function RecoveryCodes({ codes }) {
  const [copied, setCopied] = useState(false);
  const text = codes.join('\n');
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 1800); } catch { /* clipboard blocked */ }
  };
  const download = () => {
    const blob = new Blob([`Barbell recovery codes\nEach code works once, in place of a code from your app.\n\n${text}\n`], { type: 'text/plain' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'barbell-recovery-codes.txt';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  return (
    <div className="space-y-3">
      <p className="t-sub" style={{ fontSize: '.85rem' }}>
        If you lose your phone, each of these gets you in once. Keep them somewhere safe, away from your phone. They will not be shown again.
      </p>
      <ul className="grid grid-cols-2 gap-1.5 rounded-xl p-3" style={{ border: '1px solid var(--line)' }} data-testid="mfa-recovery-codes">
        {codes.map((c) => <li key={c} className="tabular-nums text-center" style={{ fontFamily: 'ui-monospace, monospace', fontSize: '.9rem' }}>{c}</li>)}
      </ul>
      <div className="flex gap-2">
        <button type="button" className="btn btn-sm flex-1" onClick={copy}>
          {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />} {copied ? 'Copied' : 'Copy'}
        </button>
        <button type="button" className="btn btn-sm flex-1" onClick={download}><Download size={14} aria-hidden="true" /> Download</button>
      </div>
    </div>
  );
}

/**
 * Turning it on: setup -> scan -> code -> recovery codes. Used from the
 * sign-in dialog (an account that must have it: `mfaToken` is the set-up
 * challenge) and from Settings (a signed-in session: `mfaToken` is absent,
 * and the server may ask for the password first).
 *
 * onEnabled(res) runs once the codes are saved: `res` is the enable answer
 * (with a session in it when it came from sign-in). onTurnedOn(res) runs
 * as soon as the server has switched it on, before the codes are saved.
 */
export function EnrolFlow({ mfaToken, onEnabled, onTurnedOn, onExpired }) {
  const [step, setStep] = useState('start');
  const [setup, setSetup] = useState(null);
  const [password, setPassword] = useState('');
  const [needPassword, setNeedPassword] = useState(false);
  const [code, setCode] = useState('');
  const [done, setDone] = useState(null);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const begin = async (e) => {
    e?.preventDefault();
    setBusy(true); setErr('');
    try {
      const body = mfaToken ? { mfaToken } : (password ? { password } : {});
      setSetup(await post('/auth/mfa/setup', body));
      setStep('scan'); setCode('');
    } catch (ex) {
      if (ex.status === 410 && mfaToken) return onExpired?.(ex);
      if (ex.data?.code === 'reauth_required') { setNeedPassword(true); setErr(needPassword ? 'That password is not right.' : ''); }
      else setErr(ex.message);
    } finally { setBusy(false); }
  };

  const enable = async (e) => {
    e.preventDefault();
    if (code.length !== 6) { setErr('Enter the 6-digit code from your app.'); return; }
    setBusy(true); setErr('');
    try {
      const res = await post('/auth/mfa/enable', mfaToken ? { mfaToken, code } : { code });
      setDone(res);
      setStep('codes');
      onTurnedOn?.(res);
    } catch (ex) {
      if (ex.data?.code === 'setup_expired') { setStep('start'); setSetup(null); setErr(ex.message); }
      else if (ex.status === 410 && mfaToken) onExpired?.(ex);
      else setErr(ex.message);
      setCode('');
    } finally { setBusy(false); }
  };

  if (step === 'start') {
    return (
      <form onSubmit={begin} className="space-y-4">
        <div className="flex gap-3 items-start">
          <ShieldCheck size={22} aria-hidden="true" className="shrink-0 mt-0.5" />
          <p className="t-sub" style={{ fontSize: '.85rem' }}>
            {mfaToken ? 'Your account needs two-step sign-in before you can continue. ' : ''}
            After your password, Barbell will ask for a 6-digit code from an authenticator app on your phone. Someone who learns your password still cannot get in.
          </p>
        </div>
        {needPassword && (
          <label htmlFor="mfa-password" className="block">
            <span className="t-sub block mb-1.5" style={{ fontSize: '.8rem', fontWeight: 600 }}>Your password</span>
            <input id="mfa-password" type="password" className="input w-full" autoComplete="current-password" autoFocus
              value={password} onChange={(e) => setPassword(e.target.value)} />
            <span className="t-sub block mt-1.5" style={{ fontSize: '.75rem' }}>
              Made your account with Google? Sign out, sign back in with Google, and set this up within 15 minutes.
            </span>
          </label>
        )}
        <Problem>{err}</Problem>
        <button type="submit" className="btn-primary w-full" disabled={busy || (needPassword && !password)}>
          {busy ? 'One moment…' : 'Set up'}
        </button>
      </form>
    );
  }

  if (step === 'scan') {
    return (
      <form onSubmit={enable} className="space-y-4">
        <SetupPanel setup={setup} />
        <CodeField value={code} onChange={setCode} label="Then enter the code it shows" autoFocus={false} />
        <Problem>{err}</Problem>
        <button type="submit" className="btn-primary w-full" disabled={busy || code.length !== 6}>
          {busy ? 'Checking…' : 'Turn on'}
        </button>
      </form>
    );
  }

  return (
    <div className="space-y-4">
      <p className="flex items-center gap-2" style={{ fontWeight: 600 }}>
        <ShieldCheck size={18} aria-hidden="true" style={{ color: 'rgb(var(--good-rgb, 34 197 94))' }} /> Two-step sign-in is on
      </p>
      <RecoveryCodes codes={done.recoveryCodes || []} />
      <label className="flex items-center gap-2 text-[13px]">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} /> I have saved these codes
      </label>
      <button type="button" className="btn-primary w-full" disabled={!saved} onClick={() => onEnabled(done)}>Continue</button>
    </div>
  );
}

/**
 * The second step at sign-in. AuthProvider renders it while a sign-in is
 * waiting on it:
 *   challenge = { kind: 'verify' | 'enrol', mfaToken }
 * onDone(session) finishes the sign-in with the session the server issued;
 * onCancel(error?) abandons it (an expired sign-in passes its message).
 */
export default function TwoStepDialog({ challenge, onDone, onCancel }) {
  const [useRecovery, setUseRecovery] = useState(false);
  const [code, setCode] = useState('');
  const [recovery, setRecovery] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [lowCodes, setLowCodes] = useState(null);
  // Set up during sign-in: the session exists from the moment it is on.
  const [issued, setIssued] = useState(null);
  const open = !!challenge;
  const enrol = challenge?.kind === 'enrol';

  const verify = async (e) => {
    e.preventDefault();
    if (!useRecovery && code.length !== 6) { setErr('Enter the 6-digit code from your app.'); return; }
    if (useRecovery && recovery.replace(/-/g, '').length < 10) { setErr('Enter one of your recovery codes.'); return; }
    setBusy(true); setErr('');
    try {
      const res = await post('/auth/mfa/verify', useRecovery
        ? { mfaToken: challenge.mfaToken, recoveryCode: recovery }
        : { mfaToken: challenge.mfaToken, code });
      if (typeof res.recoveryCodesLeft === 'number') setLowCodes(res);
      else onDone(res);
    } catch (ex) {
      if (ex.status === 410) { onCancel(ex); return; }
      setErr(ex.message);
      setCode(''); setRecovery('');
    } finally { setBusy(false); }
  };

  // Once the server has issued the session (a recovery code was used, or
  // set-up finished), closing carries on into the app rather than leaving
  // a signed-in browser on the sign-in form.
  const close = () => (issued || lowCodes ? onDone(issued || lowCodes) : onCancel());

  return (
    <Modal open={open} onClose={close} title={enrol ? 'Set up two-step sign-in' : 'Two-step sign-in'}
      sub={enrol ? 'Required for your account' : 'One more step'}>
      {enrol && open && (
        <EnrolFlow mfaToken={challenge.mfaToken} onEnabled={onDone} onTurnedOn={setIssued} onExpired={onCancel} />
      )}
      {!enrol && open && lowCodes && (
        <div className="space-y-4">
          <p className="t-sub" style={{ fontSize: '.85rem' }}>
            You signed in with a recovery code. {lowCodes.recoveryCodesLeft === 0
              ? 'That was your last one.'
              : `You have ${lowCodes.recoveryCodesLeft} left.`} Make new ones in Settings → Two-step sign-in.
          </p>
          <button type="button" className="btn-primary w-full" onClick={() => onDone(lowCodes)}>Continue</button>
        </div>
      )}
      {!enrol && open && !lowCodes && (
        <form onSubmit={verify} className="space-y-4">
          <p className="t-sub" style={{ fontSize: '.85rem' }}>
            {useRecovery ? 'Enter one of the recovery codes you saved when you set this up. Each works once.'
              : 'Open your authenticator app and enter the 6-digit code for Barbell.'}
          </p>
          {useRecovery
            ? <RecoveryField value={recovery} onChange={setRecovery} />
            : <CodeField value={code} onChange={setCode} />}
          <Problem>{err}</Problem>
          <button type="submit" className="btn-primary w-full" disabled={busy}>{busy ? 'Checking…' : 'Sign in'}</button>
          <button type="button" className="btn btn-sm w-full" onClick={() => { setUseRecovery(!useRecovery); setErr(''); }}>
            <KeyRound size={14} aria-hidden="true" /> {useRecovery ? 'Use a code from my app' : 'Use a recovery code'}
          </button>
        </form>
      )}
    </Modal>
  );
}
