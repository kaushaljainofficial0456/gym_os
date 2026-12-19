import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, setReturnTo } from '../api.js';
import { useAuth } from '../auth.jsx';
import { announceArrival } from '../components/ArrivalHost.jsx';
import { PasswordInput, Spinner } from '../components/UI.jsx';
import { useAuthStage } from '../components/auth/AuthLayout.jsx';
import { AuthTitle, Cta, ErrorNote, Field } from '../components/auth/authKit.jsx';
import EmailCode, { useEmailCode } from '../components/auth/EmailCode.jsx';

const HEADLINE = [{ text: 'Your gym.' }, { text: 'Now on Barbell.', accent: true }];

// /claim?token=… -- the link a gym sends a member it imported. The member
// proves the email (a 6-digit code, the same step as every sign-up), picks
// a password, and the account is joined to the membership the gym already
// has for them: dates, plan and payments stay exactly as the gym set them.
// The link alone is not enough (the code is), and it works once.
//
// Someone who ALREADY has a Barbell account links instead (&mode=link, sent
// from "Link Existing Barbell Account", or chosen here): they sign in, and
// the gym's record joins that account. Nothing in the account changes.
export default function ClaimMembership() {
  useAuthStage('compact', HEADLINE, 'member');
  const nav = useNavigate();
  const { user, refreshSession, logout } = useAuth();
  const [params] = useSearchParams();
  const token = params.get('token') || '';
  const [linking, setLinking] = useState(params.get('mode') === 'link');
  const [invite, setInvite] = useState(null);
  const [dead, setDead] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [declined, setDeclined] = useState(false);
  const otp = useEmailCode(email);

  useEffect(() => {
    if (!token) { setDead('This link is incomplete. Open the whole link from your gym\'s message.'); return; }
    api(`/member-invite/preview?token=${encodeURIComponent(token)}`)
      .then(setInvite)
      .catch((e) => setDead(e.data?.error || e.message));
  }, [token]);

  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      await api('/member-invite/claim', { method: 'POST', body: JSON.stringify({ token, email, password, ...otp.body }) });
      const user = await refreshSession();
      announceArrival(user?.name);
      nav('/app/client', { replace: true });
    } catch (ex) {
      if (ex.data?.code === 'existing_account') { setLinking(true); setErr(''); return; }
      if (!otp.handle(ex)) setErr(ex.data?.error || ex.message);
    }
    finally { setBusy(false); }
  };

  const linkCode = useEmailCode('link');
  const link = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try {
      await api('/member-invite/link', { method: 'POST', body: JSON.stringify({ token, ...linkCode.body }) });
      const me = await refreshSession();
      announceArrival(me?.name);
      nav('/app/client', { replace: true });
    } catch (ex) { if (!linkCode.handle(ex)) setErr(ex.data?.error || ex.message); }
    finally { setBusy(false); }
  };
  // Sign out but stay on this link, so the right person can sign in to it.
  const stayAfterSignOut = () => logout(`/claim?token=${encodeURIComponent(token)}&mode=link`);
  const signInToLink = () => {
    setReturnTo(`/claim?token=${encodeURIComponent(token)}&mode=link`);
    nav('/login', { state: { view: 'signin' } });
  };

  const decline = async () => {
    if (!window.confirm('Skip the app? Your membership at the gym is not affected.')) return;
    setBusy(true); setErr('');
    try { await api('/member-invite/decline', { method: 'POST', body: JSON.stringify({ token }) }); setDeclined(true); }
    catch (ex) { setErr(ex.data?.error || ex.message); }
    finally { setBusy(false); }
  };

  if (dead) {
    return (
      <>
        <AuthTitle title="This link can't be used" sub={dead} />
        <p className="auth-foot">Already set up? <Link to="/login" state={{ view: 'signin' }}>Sign in</Link></p>
      </>
    );
  }
  if (declined) {
    return <AuthTitle title="No problem" sub={`Your membership at ${invite.gymName} carries on as before. Ask the front desk for a new link any time.`} />;
  }
  if (!invite) return <div className="py-20 grid place-items-center"><Spinner /></div>;

  if (linking) {
    const signedIn = !!user;
    const member = user?.role === 'CLIENT';
    return (
      <>
        <AuthTitle eyebrow={invite.gymName} title="Link your membership to your Barbell account"
          sub="Your workouts, meals and settings stay as they are. Your membership, its dates and payments are added to your account." />
        {!signedIn ? (
          <>
            <p className="auth-hint">Sign in to the account you already use, then come back here to confirm.</p>
            <Cta onClick={signInToLink}>Sign in to link</Cta>
          </>
        ) : !member ? (
          <>
            <ErrorNote>{`You are signed in as ${user.name || user.email}, a staff account. A membership can only be linked to the member's own account. Sign out, then the member signs in.`}</ErrorNote>
            <Cta onClick={stayAfterSignOut}>Sign out</Cta>
          </>
        ) : (
          <form onSubmit={link} className="auth-form">
            <p className="auth-hint">Signed in as <b>{user.email}</b>.{invite.emailOnFile && <> To confirm it is you, we may send a code to the email your gym has ({invite.maskedEmail}).</>}</p>
            <EmailCode otp={linkCode} id="link-code" busy={busy} />
            <ErrorNote>{err}</ErrorNote>
            <Cta busy={busy} {...linkCode.cta}>{linkCode.asked ? 'Verify and link' : 'Link my membership'}</Cta>
            <p className="auth-hint"><button type="button" className="auth-aside" onClick={stayAfterSignOut} disabled={busy}>Not you? Sign out</button></p>
          </form>
        )}
        <p className="auth-foot">No Barbell account yet? <button type="button" onClick={() => { setLinking(false); setErr(''); }}>Create one instead</button></p>
      </>
    );
  }

  return (
    <>
      <AuthTitle eyebrow={invite.gymName} title={`Hi ${invite.firstName}, set up your account`}
        sub="Your membership is already here. Choose a password to see it, and your workouts, on Barbell." />
      <form onSubmit={submit} className="auth-form">
        <Field id="claim-email" label="Email">
          <input id="claim-email" className="input auth-input" type="email" value={email} onChange={(e) => setEmail(e.target.value)}
            autoComplete="email" inputMode="email" required autoFocus
            placeholder={invite.emailOnFile ? invite.maskedEmail : 'you@example.com'} />
        </Field>
        {invite.emailOnFile && <p className="auth-hint" style={{ marginTop: -6 }}>Use the email your gym has: {invite.maskedEmail}</p>}
        <Field id="claim-password" label="Password">
          <PasswordInput id="claim-password" className="auth-input" autoComplete="new-password" value={password}
            onChange={(e) => setPassword(e.target.value)} placeholder="At least 8 characters" required minLength={8} />
        </Field>
        <EmailCode otp={otp} id="claim-code" busy={busy} />
        <ErrorNote>{err}</ErrorNote>
        <Cta busy={busy} {...otp.cta}>{otp.asked ? 'Verify and set up' : 'Set up my account'}</Cta>
      </form>
      <p className="auth-foot">Already on Barbell? <button type="button" onClick={() => { setLinking(true); setErr(''); }}>Link your existing account</button></p>
      <p className="auth-hint"><button type="button" className="auth-aside" onClick={decline} disabled={busy}>No thanks, I don't want the app</button></p>
    </>
  );
}
