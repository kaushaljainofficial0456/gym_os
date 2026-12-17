/**
 * ACCOUNT SETUP -- /account/setup?token=...
 *
 * Where a member registered at the front desk, or a manager added by the
 * owner, chooses their own password from the one-time link they were
 * emailed. Public on purpose: they have no password yet. The link works
 * once; after it the person signs in normally.
 */
import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api.js';
import { PasswordInput, Button, Spinner } from '../components/UI.jsx';
import BrandMark from '../components/brand/BrandMark.jsx';

export default function AccountSetup() {
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [invite, setInvite] = useState(null);
  const [loadError, setLoadError] = useState('');
  const [pw, setPw] = useState('');
  const [pw2, setPw2] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState(null);

  useEffect(() => {
    if (!token) { setLoadError('This link is not valid.'); return; }
    api(`/manager/invites/preview?token=${encodeURIComponent(token)}`)
      .then(setInvite)
      .catch((e) => setLoadError(e.data?.error || e.message || 'This link is not valid.'));
  }, [token]);

  const submit = async (e) => {
    e.preventDefault();
    if (busy) return;
    if (pw.length < 8) { setError('Use at least 8 characters.'); return; }
    if (pw !== pw2) { setError("The passwords don't match."); return; }
    setBusy(true); setError('');
    try {
      const out = await api('/manager/invites/accept', { method: 'POST', body: JSON.stringify({ token, password: pw }) });
      setDone(out);
    } catch (err) {
      setError(err.data?.error || err.message || 'Could not set the password.');
    } finally { setBusy(false); }
  };

  return (
    <div className="min-h-screen grid place-items-center p-5" style={{ background: 'var(--bg)', color: 'var(--ink)' }}>
      <div className="w-full max-w-sm">
        <div className="flex items-center gap-3 mb-6">
          <BrandMark className="w-10 h-10" style={{ color: 'var(--ink)' }} />
          <div className="font-grotesk" style={{ fontWeight: 800, fontSize: '1.1rem' }}>Barbell</div>
        </div>
        <div className="card p-6">
          {loadError ? (
            <>
              <h1 className="t-title mb-2" style={{ fontSize: '1.3rem' }}>Link not usable</h1>
              <p className="t-sub mb-5">{loadError}</p>
              <Link className="btn-primary w-full" to="/login">Go to sign in</Link>
            </>
          ) : done ? (
            <>
              <h1 className="t-title mb-2" style={{ fontSize: '1.3rem' }}>You're all set</h1>
              <p className="t-sub mb-5">Your password is saved. Sign in with {invite?.email}.</p>
              <Link className="btn-primary w-full" to={done.kind === 'MANAGER' ? '/manager/login' : '/login'}>Sign in</Link>
            </>
          ) : !invite ? <Spinner /> : (
            <form onSubmit={submit} noValidate className="grid gap-4">
              <div>
                <h1 className="t-title mb-1" style={{ fontSize: '1.3rem' }}>Hi {invite.name.split(' ')[0] || 'there'}</h1>
                <p className="t-sub" style={{ fontSize: '.86rem' }}>
                  {invite.kind === 'MANAGER'
                    ? `${invite.gymName} added you as a manager. Choose a password to get started.`
                    : `Your membership at ${invite.gymName} is set up. Choose a password for your Barbell account.`}
                </p>
              </div>
              <label className="field"><span className="field-label">Email</span><input className="input" value={invite.email} disabled readOnly autoComplete="username" /></label>
              <label className="field"><span className="field-label">New password</span><PasswordInput autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /><span className="field-hint">At least 8 characters.</span></label>
              <label className="field"><span className="field-label">Confirm password</span><PasswordInput autoComplete="new-password" value={pw2} onChange={(e) => setPw2(e.target.value)} /></label>
              {error && <div className="field-error" role="alert">{error}</div>}
              <Button type="submit" loading={busy} className="w-full">Save password</Button>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
