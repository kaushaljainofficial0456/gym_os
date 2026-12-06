import { useState } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuth } from '../auth.jsx';

// User-supplied full-bleed background video for the login screen only
// (2026-08-29) -- hosted on the user's own Cloudflare R2 bucket.
// Autoplay requires muted + playsInline for browsers to allow it
// without a user gesture; loop keeps it running for however long the
// login screen is up.
const LOGIN_VIDEO_URL = 'https://pub-86dc5b5484314368ac5436a674b0d919.r2.dev/cloudinarry%20to%20cloudflare/202606021731-e_hqa6sn.mp4';

const digits = (v) => String(v || '').replace(/\D/g, '').slice(0, 6);

export default function Login() {
  const { authed, ready, login, verifyCode, enrolStart, enrolConfirm, finish } = useAuth();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Two-step sign-in (A-12): 'password' -> 'verify', or for an account
  // that must set it up: 'enrol' (the key) -> 'codes' (recovery codes).
  const [stage, setStage] = useState('password');
  const [mfaToken, setMfaToken] = useState('');
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [setup, setSetup] = useState(null);
  const [enabled, setEnabled] = useState(null);

  if (ready && authed) return <Navigate to="/" replace />;

  const run = async (fn) => {
    setBusy(true); setError('');
    try { await fn(); } catch (err) {
      // 410: the sign-in expired (5 minutes) or changed: start again.
      if (err.status === 410 && err.data?.code !== 'setup_expired') { setStage('password'); setCode(''); setSetup(null); }
      setError(err.message || 'Sign-in failed');
    } finally { setBusy(false); }
  };
  const submit = (e) => {
    e.preventDefault();
    run(async () => {
      const res = await login(email, password);
      if (res?.step === 'verify') { setMfaToken(res.mfaToken); setStage('verify'); setCode(''); }
      if (res?.step === 'enrol') { setMfaToken(res.mfaToken); setSetup(await enrolStart(res.mfaToken)); setStage('enrol'); setCode(''); }
    });
  };
  const submitCode = (e) => {
    e.preventDefault();
    run(async () => {
      try { await verifyCode(mfaToken, useRecovery ? { recoveryCode: code } : { code }); }
      catch (err) { setCode(''); throw err; }
    });
  };
  const submitEnrol = (e) => {
    e.preventDefault();
    run(async () => {
      try { setEnabled(await enrolConfirm(mfaToken, code)); setStage('codes'); }
      catch (err) {
        setCode('');
        if (err.data?.code === 'setup_expired') setSetup(await enrolStart(mfaToken));
        throw err;
      }
    });
  };
  const back = () => { setStage('password'); setCode(''); setError(''); setSetup(null); setUseRecovery(false); };

  return (
    <div className="login-screen">
      <video className="login-video" src={LOGIN_VIDEO_URL} autoPlay muted loop playsInline aria-hidden="true" />
      <div className="login-scrim" aria-hidden="true" />
      <div className="login-box anim-scaleIn">
        <h1>Barbell Admin Console</h1>
        <p className="login-sub">{stage === 'password' ? 'Platform operator access only.' : 'Two-step sign-in'}</p>
        {stage === 'verify' && (
          <form onSubmit={submitCode}>
            <div className="field">
              <label htmlFor="mfa-code">{useRecovery ? 'Recovery code' : 'Code from your authenticator app'}</label>
              <input id="mfa-code" className="input-ghost" required autoFocus
                inputMode={useRecovery ? 'text' : 'numeric'} autoComplete={useRecovery ? 'off' : 'one-time-code'}
                value={code} onChange={(e) => setCode(useRecovery ? e.target.value.trim().slice(0, 20) : digits(e.target.value))} />
            </div>
            <button className="btn" type="submit" disabled={busy || (!useRecovery && code.length !== 6)} style={{ width: '100%' }}>
              {busy ? 'Checking…' : 'Sign in'}
            </button>
            <button type="button" className="btn ghost" style={{ width: '100%', marginTop: 10 }} onClick={() => { setUseRecovery(!useRecovery); setCode(''); setError(''); }}>
              {useRecovery ? 'Use a code from my app' : 'Use a recovery code'}
            </button>
            <button type="button" className="btn ghost" style={{ width: '100%', marginTop: 10 }} onClick={back}>Back</button>
            {error && <div className="error-text anim-shake">{error}</div>}
          </form>
        )}
        {stage === 'enrol' && setup && (
          <form onSubmit={submitEnrol}>
            <p className="login-sub" style={{ marginTop: 0 }}>
              This account needs two-step sign-in. In an authenticator app, add an account with this key (or open the link on your phone), then enter the code it shows.
            </p>
            <div className="field">
              <label>Key</label>
              <code style={{ display: 'block', wordBreak: 'break-all', letterSpacing: '.06em', color: '#fdfaf8' }}>{setup.secret.replace(/(.{4})/g, '$1 ').trim()}</code>
              <a href={setup.otpauthUrl} style={{ color: 'rgba(255,255,255,.75)', fontSize: 12 }}>Open in an authenticator app</a>
            </div>
            <div className="field">
              <label htmlFor="mfa-enrol-code">Code from the app</label>
              <input id="mfa-enrol-code" className="input-ghost" required autoFocus inputMode="numeric" autoComplete="one-time-code"
                value={code} onChange={(e) => setCode(digits(e.target.value))} />
            </div>
            <button className="btn" type="submit" disabled={busy || code.length !== 6} style={{ width: '100%' }}>
              {busy ? 'Checking…' : 'Turn on and sign in'}
            </button>
            <button type="button" className="btn ghost" style={{ width: '100%', marginTop: 10 }} onClick={back}>Back</button>
            {error && <div className="error-text anim-shake">{error}</div>}
          </form>
        )}
        {stage === 'codes' && enabled && (
          <div>
            <p className="login-sub" style={{ marginTop: 0 }}>
              Recovery codes: each gets you in once if you lose your phone. Save them now; they will not be shown again.
            </p>
            <pre style={{ color: '#fdfaf8', fontSize: 14, lineHeight: 1.7, columns: 2, margin: '0 0 16px' }}>{(enabled.recoveryCodes || []).join('\n')}</pre>
            <button className="btn" type="button" style={{ width: '100%' }} onClick={() => run(() => finish(enabled))}>I have saved them. Continue</button>
            {error && <div className="error-text anim-shake">{error}</div>}
          </div>
        )}
        {stage === 'password' && (
        <form onSubmit={submit}>
          <div className="field">
            <label>Email</label>
            <input className="input-ghost" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} autoFocus />
          </div>
          <div className="field">
            <label>Password</label>
            <input className="input-ghost" type="password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <button className="btn" type="submit" disabled={busy} style={{ width: '100%' }}>
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
          {error && <div className={`error-text ${error ? 'anim-shake' : ''}`}>{error}</div>}
        </form>
        )}
      </div>
    </div>
  );
}
