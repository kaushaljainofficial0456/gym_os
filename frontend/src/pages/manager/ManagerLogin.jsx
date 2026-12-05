/**
 * MANAGER PORTAL SIGN-IN -- /manager/login.
 *
 * Not a second authentication system: it signs in through the same
 * POST /api/auth/login every Barbell account uses (same cookie, same
 * lockout, same deactivation check), then asks the portal whether this
 * account may use it. Someone who is not a manager or owner of a gym is
 * told so here, rather than being let into an empty portal.
 */
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../auth.jsx';
import { api } from '../../api.js';
import { PasswordInput, Button } from '../../components/UI.jsx';
import BrandMark from '../../components/brand/BrandMark.jsx';

export default function ManagerLogin() {
  const { login, logout } = useAuth();
  const nav = useNavigate();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [noAccess, setNoAccess] = useState(false);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    setError(''); setNoAccess(false);
    if (!email.trim() || !password) { setError('Enter your email and password.'); return; }
    setBusy(true);
    try {
      await login(email.trim(), password);
      try {
        await api('/manager/session');
        nav('/manager', { replace: true });
      } catch (err) {
        if (err.status === 403) setNoAccess(true);
        else setError(err.data?.error || err.message || 'Could not open the portal.');
      }
    } catch (err) {
      setError(err.data?.error || err.message || 'Could not sign in.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen grid place-items-center p-5" style={{ background: 'var(--bg)', color: 'var(--ink)' }}>
      <div className="w-full max-w-sm">
        <div className="flex items-center gap-3 mb-6">
          <BrandMark className="w-10 h-10" style={{ color: 'var(--ink)' }} />
          <div>
            <div className="font-grotesk" style={{ fontWeight: 800, fontSize: '1.1rem' }}>Barbell</div>
            <div className="t-sub" style={{ fontSize: '.8rem' }}>Manager Portal</div>
          </div>
        </div>
        <div className="card p-6">
          <h1 className="t-title mb-1" style={{ fontSize: '1.35rem' }}>Sign in</h1>
          <p className="t-sub mb-5" style={{ fontSize: '.85rem' }}>For gym owners and the managers they have added.</p>
          {noAccess ? (
            <div role="alert">
              <p className="mb-4 text-sm">This account doesn't have access to a gym's Manager Portal. Members and trainers use the Barbell app.</p>
              <div className="flex gap-2">
                <button className="btn-secondary flex-1" onClick={() => nav('/app', { replace: true })}>Open the app</button>
                <button className="btn-primary flex-1" onClick={() => logout('/manager/login')}>Sign out</button>
              </div>
            </div>
          ) : (
            <form onSubmit={submit} noValidate className="grid gap-4">
              <label className="field">
                <span className="field-label">Email</span>
                <input className="input" type="email" autoComplete="username" value={email} onChange={(e) => setEmail(e.target.value)} />
              </label>
              <label className="field">
                <span className="field-label">Password</span>
                <PasswordInput autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
              </label>
              {error && <div className="field-error" role="alert">{error}</div>}
              <Button type="submit" loading={busy} className="w-full">Sign in</Button>
              <Link to="/forgot-password" className="text-sm text-center" style={{ color: 'var(--accent)' }}>Forgot your password?</Link>
            </form>
          )}
        </div>
        <p className="t-sub text-center mt-5" style={{ fontSize: '.78rem' }}>
          New manager? Use the setup link your gym owner sent you to choose a password.
        </p>
      </div>
    </div>
  );
}
