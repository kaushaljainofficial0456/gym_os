// ============================================================
// JOIN GYM — where a CLIENT or TRAINER with no org yet (see App.jsx's
// needsGymJoin) scans their gym's enrollment QR. Three stages:
// scan -> preview (no commitment yet) -> join (+pay, for a client).
// ============================================================
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ScanLine } from 'lucide-react';
import { api } from '../api.js';
import { useAuth } from '../auth.jsx';
import { useBrand } from '../brand/BrandProvider.jsx';
import QrScanner from '../components/QrScanner.jsx';
import PaymentCheckout from '../components/PaymentCheckout.jsx';
import { Spinner } from '../components/UI.jsx';
import AuthShell from '../components/auth/AuthShell.jsx';
import '../components/auth/auth-flow.css';
import { AuthTitle, Cta, ErrorNote } from '../components/auth/authKit.jsx';
import EmailCode, { useEmailCode } from '../components/auth/EmailCode.jsx';

const HEADLINE = [{ text: 'One scan.' }, { text: "You're in.", accent: true }];

function Done({ title, sub }) {
  return (
    <div className="auth-view text-center">
      <svg className="auth-done" viewBox="0 0 64 64" aria-hidden="true">
        <circle cx="32" cy="32" r="29" pathLength="1" />
        <path d="M20 33.5 28.5 42 45 24" pathLength="1" />
      </svg>
      <h1 className="auth-title">{title}</h1>
      <p className="auth-sub">{sub}</p>
    </div>
  );
}

export default function JoinGym() {
  const { user, refreshSession, logout } = useAuth();
  const nav = useNavigate();
  const [scanning, setScanning] = useState(false);
  const [payload, setPayload] = useState('');
  const [preview, setPreview] = useState(null);
  const [order, setOrder] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [done, setDone] = useState(false);
  // Joined a gym that takes payments at the desk for now: in, with this due.
  const [dueAtDesk, setDueAtDesk] = useState(null);
  // The gym already has this person (server-side check, see enrollment.js):
  // { kind: 'link' | 'maybe' | 'member', gym, text }.
  const [found, setFound] = useState(null);
  const linkCode = useEmailCode('link');
  const isClient = user?.role === 'CLIENT';
  // The scanned gym's own look, from the moment its preview is on screen:
  // "join this gym" already looks like that gym's app. Dropped when the
  // person goes back to scan a different code, and on leaving -- by then
  // a successful join has made it their own brand anyway.
  const { setPreviewBrand } = useBrand();
  useEffect(() => { setPreviewBrand(preview?.branding || null); }, [preview, setPreviewBrand]);
  useEffect(() => () => setPreviewBrand(null), [setPreviewBrand]);

  const onScanned = async (value) => {
    setScanning(false);
    setPayload(value);
    setErr(''); setBusy(true);
    try {
      const p = await api('/enrollment/preview', { method: 'POST', body: JSON.stringify({ payload: value }) });
      if (p.purpose !== user.role) {
        setErr(`This QR code is for a ${p.purpose.toLowerCase()} — you're signed in as a ${user.role.toLowerCase()}.`);
        return;
      }
      setPreview(p);
    } catch (e) { setErr(e.message); }
    finally { setBusy(false); }
  };

  const join = async (opts = {}) => {
    setBusy(true); setErr('');
    try {
      if (isClient) {
        const res = await api('/enrollment/client/join', { method: 'POST', body: JSON.stringify({ payload, ...opts }) });
        // A FREE membership has no payment step at all -- the server has
        // already enrolled them. Without this branch the screen sat on the
        // join prompt showing neither a payment sheet nor a success state,
        // so a member who WAS enrolled looked like a failed scan.
        if (res.free || res.payAtDesk) {
          if (res.token) await refreshSession(res.token);
          setDone(true);
          if (res.payAtDesk) { setDueAtDesk(res.amountDue); return; }
          setTimeout(() => nav('/app/client', { replace: true }), 1400);
          return;
        }
        setOrder(res.order);
      } else {
        const res = await api('/enrollment/trainer/join', { method: 'POST', body: JSON.stringify({ payload }) });
        await refreshSession(res.token);
        setDone(true);
        // Signal TrainerLayout to start the guided app tour on next render.
        // Consumed once by TrainerLayout and cleared immediately.
        localStorage.setItem('sk-os-start-tour-next', '1');
        setTimeout(() => nav('/app/trainer', { replace: true }), 1400);
      }
    } catch (e) {
      const code = e.data?.code;
      if (code === 'membership_waiting') setFound({ kind: 'link', gym: e.data.gym, text: e.data.error });
      else if (code === 'possible_member') setFound({ kind: 'maybe', gym: e.data.gym, text: e.data.error });
      else if (code === 'already_member_here') setFound({ kind: 'member', gym: e.data.gym, text: e.data.error });
      else setErr(e.data?.error || e.message);
    }
    finally { setBusy(false); }
  };

  // Their gym membership joins this account: nothing in the account changes.
  const linkMembership = async (e) => {
    e?.preventDefault();
    setBusy(true); setErr('');
    try {
      const res = await api('/member-invite/link-gym', { method: 'POST', body: JSON.stringify({ orgId: found.gym.id, ...linkCode.body }) });
      if (res.token) await refreshSession(res.token);
      setDone(true);
      setTimeout(() => nav('/app/client', { replace: true }), 1400);
    } catch (ex) { if (!linkCode.handle(ex)) setErr(ex.data?.error || ex.message); }
    finally { setBusy(false); }
  };

  const onPaid = async (paymentId, signature) => {
    setBusy(true); setErr('');
    try {
      const res = await api('/enrollment/client/payment/verify', { method: 'POST', body: JSON.stringify({ orderId: order.id, providerPaymentId: paymentId, signature }) });
      if (res.token) await refreshSession(res.token);
      setDone(true);
      setTimeout(() => nav('/app/client', { replace: true }), 1400);
    } catch (e) { setErr(e.message); }
    finally { setBusy(false); }
  };

  // A client who signed up without a gym code waits here for a QR scan.
  // Someone with no gym at all had no way past this screen; this moves
  // their account into the Independent org (POST /auth/independent). They
  // can still join a gym later by scanning its QR, history included.
  const trainSolo = async () => {
    setBusy(true); setErr('');
    try {
      await api('/auth/independent', { method: 'POST' });
      await refreshSession();
      nav('/app/client', { replace: true });
    } catch (e) { setErr(e.message); setBusy(false); }
  };

  const plan = preview?.membershipPlan;

  return (
    <AuthShell variant="compact" headline={HEADLINE} showcase={isClient ? 'member' : 'coach'}>
      {done && dueAtDesk ? (
        <div className="auth-view">
          <Done title="You're in."
            sub={`Welcome to ${preview?.gym?.name || 'your gym'}. Pay ₹${Number(dueAtDesk).toLocaleString('en-IN')} at the front desk; they'll give you a receipt, and it will appear in your Membership page.`} />
          <button type="button" className="btn-primary w-full mt-4" onClick={() => nav('/app/client', { replace: true })}>Go to my dashboard</button>
        </div>
      ) : done ? (
        <Done title="You're in." sub={`Welcome to ${preview?.gym?.name || 'your gym'}. Taking you to your dashboard…`} />
      ) : order ? (
        <div className="auth-view">
          <AuthTitle eyebrow={preview?.gym?.name} title="Complete your membership" sub={plan?.name} onBack={() => setOrder(null)} />
          <PaymentCheckout order={order} orgName={preview?.gym?.name} onComplete={onPaid} />
          {err && <div className="mt-4"><ErrorNote>{err}</ErrorNote></div>}
        </div>
      ) : found ? (
        <div className="auth-view">
          <AuthTitle eyebrow={found.gym?.name || preview?.gym?.name} title={found.kind === 'link' ? 'Your membership is already here' : found.kind === 'maybe' ? 'Are you already a member?' : "You're already a member"}
            sub={found.text} onBack={() => { setFound(null); setErr(''); }} />
          {found.kind === 'link' && (
            <form onSubmit={linkMembership} className="auth-form">
              <p className="auth-hint">Your workouts and settings stay as they are; your membership, dates and payments are added to your account.</p>
              <EmailCode otp={linkCode} id="join-link-code" busy={busy} />
              <ErrorNote>{err}</ErrorNote>
              <Cta busy={busy} {...linkCode.cta}>{linkCode.asked ? 'Verify and link' : 'Link my membership'}</Cta>
            </form>
          )}
          {found.kind === 'maybe' && (
            <>
              <ErrorNote>{err}</ErrorNote>
              <Cta busy={busy} onClick={() => join({ confirmNewMember: true })}>I'm someone else, join as a new member</Cta>
            </>
          )}
          {found.kind === 'member' && <Cta onClick={() => nav('/app/client', { replace: true })}>Go to my dashboard</Cta>}
        </div>
      ) : preview ? (
        <div className="auth-view">
          <AuthTitle eyebrow="Your gym" title={preview.gym.name} />
          {plan && (
            <dl className="auth-facts">
              <div><dt>Membership</dt><dd>{plan.name}</dd></div>
              <div><dt>Price</dt><dd>₹{Number(plan.amount).toLocaleString('en-IN')}</dd></div>
              <div><dt>Length</dt><dd>{plan.period_days} days</dd></div>
            </dl>
          )}
          <ErrorNote>{err}</ErrorNote>
          <Cta busy={busy} onClick={() => join()}>{isClient && plan ? 'Continue to payment' : 'Join this gym'}</Cta>
          <button type="button" className="auth-ghost mt-3" onClick={() => { setPreview(null); setPayload(''); setErr(''); }}>
            Scan a different code
          </button>
        </div>
      ) : (
        <>
          <AuthTitle eyebrow={user?.name ? `Hi ${user.name.split(' ')[0]}` : undefined} title="Join your gym"
            sub="Scan the QR code your gym gave you." />
          <button type="button" className="auth-qr" onClick={() => setScanning(true)} disabled={busy} aria-label="Scan QR code">
            {busy ? <Spinner /> : <ScanLine size={30} strokeWidth={1.3} aria-hidden="true" />}
            <span className="auth-qr__sweep" aria-hidden="true" />
          </button>
          <ErrorNote>{err}</ErrorNote>
          <Cta onClick={() => setScanning(true)} disabled={busy}>Scan QR code</Cta>
          {isClient && (
            <button type="button" className="auth-ghost mt-3" onClick={trainSolo} disabled={busy}>
              No gym? Train on my own
            </button>
          )}
        </>
      )}

      {!done && (
        <p className="auth-foot"><button type="button" onClick={logout}>Not now — sign out</button></p>
      )}

      <QrScanner open={scanning} onClose={() => setScanning(false)} onScanned={onScanned} />
    </AuthShell>
  );
}
