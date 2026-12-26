import { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useAuth } from '../auth.jsx';
import { readLastGym, useBrand } from '../brand/BrandProvider.jsx';
import { consumeReturnTo } from '../api.js';
import { ROLE_KEY, opensManagerPortal } from '../loginDestination.js';
import { announceArrival } from '../components/ArrivalHost.jsx';
import { ArrowRightIcon, PasswordInput } from '../components/UI.jsx';
import { useAuthStage } from '../components/auth/AuthLayout.jsx';
import { AuthTitle, ChoiceRow, Cta, Divider, ErrorNote, Field, GoogleButton, RoleSwitch, googleAvailable, googleBlockedHere } from '../components/auth/authKit.jsx';

// The three top-level paths onto Barbell. Each is a genuinely different
// account-creation story, not a cosmetic split of one login form:
//   - Enterprise: a gym's very first visit, before any account exists ->
//     /setup-org (POST /auth/setup-org).
//   - Gym ecosystem: someone whose account already exists under a gym
//     (trainer, owner, or a gym-code client) -> the sign-in form below.
//   - Independent client: no gym at all -> /independent (Google sign-in,
//     POST /auth/google).
const PATHS = [
  { id: 'enterprise', icon: 'building', title: 'Enterprise', sub: 'Set up a new gym' },
  { id: 'ecosystem', icon: 'strength', title: 'Gym ecosystem', sub: 'Clients, trainers, managers and owners' },
  { id: 'independent', icon: 'user', title: 'Independent client', sub: 'Train solo, no gym needed' },
];

/* Sign-in itself does not depend on the role -- the account knows what it
   is. The switch decides which demo account the demo button opens and
   where "new here" leads, and it is remembered for next time. */
const ROLES = [
  { id: 'CLIENT', label: 'Client' },
  { id: 'TRAINER', label: 'Trainer' },
  { id: 'MANAGER', label: 'Manager' },
  { id: 'GYM_OWNER', label: 'Owner' },
];
// The demo has no manager account; the owner can open the Manager Portal too.
const DEMO = { CLIENT: 'client1@ironforge.in', TRAINER: 'trainer1@ironforge.in', MANAGER: 'owner@ironforge.in', GYM_OWNER: 'owner@ironforge.in' };
const NEW_HERE = {
  CLIENT: ['New here?', 'Create an account', '/signup'],
  TRAINER: ['New trainer?', 'Create an account', '/signup/trainer'],
  // Managers are added by their gym owner and get a setup link by email.
  MANAGER: ['New manager?', 'Use the setup link your gym owner sent you.', null],
  GYM_OWNER: ['New gym?', 'Set it up', '/setup-org'],
};

function lastRole() {
  try {
    const r = localStorage.getItem(ROLE_KEY);
    return ROLES.some((x) => x.id === r) ? r : 'CLIENT';
  } catch { return 'CLIENT'; }
}

export default function Login() {
  const { login, signInWithGoogle } = useAuth();
  const nav = useNavigate();
  const location = useLocation();
  const navType = useNavigationType();
  // The step lives in history state, not component state, so the phone's
  // back gesture walks back through the flow instead of leaving it.
  const view = location.state?.view === 'signin' ? 'signin' : 'landing';
  const dir = navType === 'POP' ? 'back' : 'fwd';
  // The route's own entrance already animates the first step; only a
  // change of step animates here, or the two slides would add up.
  const firstView = useRef(view);
  const switched = useRef(false);
  if (view !== firstView.current) switched.current = true;
  const stepClass = switched.current ? 'auth-view' : undefined;
  useAuthStage(view === 'landing' ? 'hero' : 'compact');

  const [role, setRoleState] = useState(lastRole);
  // THE GYM'S OWN SIGN-IN. A device that last signed in to a gym (or that
  // arrived from the gym's link) shows that gym's screen -- its colours,
  // mark and name -- after a sign-out or an expired session, the way a
  // gym's own app would. "Not a member of <gym>?" forgets it.
  const { brand: gym, setGuestBrand, forgetLastGym } = useBrand();
  useEffect(() => {
    if (!gym) { const last = readLastGym(); if (last) setGuestBrand(last); }
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const [googleErr, setGoogleErr] = useState('');
  // The demo asks for its own password. The server checks it
  // (backend/src/demoLogin.js); it is never written in this code.
  const [demoOpen, setDemoOpen] = useState(false);
  const [demoPassword, setDemoPassword] = useState('');
  const [demoErr, setDemoErr] = useState('');

  const setRole = (r) => {
    setRoleState(r);
    try { localStorage.setItem(ROLE_KEY, r); } catch { /* storage blocked */ }
  };

  const go = (u) => {
    // A manager account, or an owner who picked Manager, goes straight to
    // the Manager Portal (see loginDestination.js).
    if (opensManagerPortal(u.role, role)) return nav('/manager');
    if (u.role !== 'CLIENT') return nav('/app/trainer');
    announceArrival(u.name);
    // A shared-meal preview (or similar) that sent this visitor to log in
    // gets priority over the default client home -- consumed once, never
    // re-applied to a later, unrelated login. It never auto-completes the
    // action they were headed toward; it only returns them to that page.
    // Without one, GuestOnly sends them home (or to the terms first).
    const back = consumeReturnTo();
    return back ? nav(back) : undefined;
  };

  const run = async (fn) => {
    setBusy(true); setErr('');
    try { go(await fn()); } catch (ex) { setErr(ex.message); } finally { setBusy(false); }
  };
  const submit = (e) => { e.preventDefault(); setGoogleErr(''); run(() => login(email, password)); };
  const demo = async (e) => {
    e.preventDefault();
    setBusy(true); setErr(''); setGoogleErr(''); setDemoErr('');
    try { go(await login(DEMO[role], demoPassword.trim())); } catch (ex) { setDemoErr(ex.message); } finally { setBusy(false); }
  };
  // An account made with Google has no password: this is its way back in.
  // Its error is its own (googleErr) -- shown under the button, never as
  // a red mark on an email and password that had nothing to do with it.
  const google = async (credential) => {
    setBusy(true); setErr(''); setGoogleErr('');
    try { go(await signInWithGoogle(credential)); } catch (ex) { setGoogleErr(ex.message); } finally { setBusy(false); }
  };

  // Setting up a new gym, or training without one, is not this gym's.
  const leaveGym = (to) => { setGuestBrand(null); nav(to); };
  const pickPath = (id) => {
    if (id === 'enterprise') return leaveGym('/setup-org');
    if (id === 'independent') return leaveGym('/independent');
    setErr('');
    return nav('/login', { state: { view: 'signin' } });
  };
  const back = () => (location.key !== 'default' ? nav(-1) : nav('/login', { replace: true, state: null }));

  const [newQ, newA, newTo] = NEW_HERE[role];

  return (
    <>
      {view === 'landing' && gym ? (
        <div key="gym-landing" className={stepClass} data-dir={dir}>
          <AuthTitle eyebrow="Welcome back" title={gym.gymName} sub="Sign in to your gym’s app." />
          <div className="auth-rise">
            <Cta type="button" onClick={() => pickPath('ecosystem')}>Sign in</Cta>
            <p className="auth-foot">New member? <Link to={`/signup?gym=${encodeURIComponent(gym.code)}`}>Create an account</Link></p>
            <Divider />
            <button type="button" className="auth-ghost" onClick={forgetLastGym}>
              Not a member of {gym.gymName}?
            </button>
          </div>
        </div>
      ) : view === 'landing' ? (
        <div key="landing" className={stepClass} data-dir={dir}>
          <AuthTitle eyebrow="Welcome" title="How will you use Barbell?" />
          <div className="auth-rows auth-rise">
            {PATHS.map((p) => (
              <ChoiceRow key={p.id} icon={p.icon} title={p.title} sub={p.sub} onClick={() => pickPath(p.id)} />
            ))}
          </div>
        </div>
      ) : (
        <div key="signin" className={stepClass} data-dir={dir}>
          <AuthTitle eyebrow={gym?.gymName} title="Sign in" onBack={back} />
          <RoleSwitch label="I'm signing in as" options={ROLES} value={role} onChange={setRole} />

          <form onSubmit={submit} className="auth-form">
            <Field id="email" label="Email">
              <input id="email" className="input auth-input" type="email" value={email}
                onChange={(e) => setEmail(e.target.value)}
                autoComplete="username" inputMode="email"
                aria-invalid={err ? 'true' : undefined}
                placeholder="you@yourgym.com" required autoFocus />
            </Field>
            <Field id="password" label="Password"
              aside={<Link to="/forgot-password" className="auth-aside">Forgot password?</Link>}>
              <PasswordInput id="password" className="auth-input" value={password}
                onChange={(e) => setPassword(e.target.value)}
                autoComplete="current-password"
                aria-invalid={err ? 'true' : undefined}
                placeholder="Your password" required />
            </Field>
            <ErrorNote>{err}</ErrorNote>
            <Cta busy={busy}>Sign in</Cta>
          </form>

          {googleAvailable && (
            <>
              <Divider />
              <GoogleButton onCredential={google} onError={setGoogleErr} text="signin_with" />
              {googleErr && <div className="mt-3"><ErrorNote>{googleErr}</ErrorNote></div>}
            </>
          )}
          {/* Inside the Android app Google sign-in is refused, so an account
              made with Google on the website has no way in here except a
              password -- which Forgot password lets them set. */}
          {googleBlockedHere && (
            <p className="auth-hint">
              Signed up with Google? Use <Link to="/forgot-password">Forgot password</Link> to set a
              password for the app.
            </p>
          )}

          <p className="auth-foot">
            {newQ}{' '}
            {!newTo ? newA
              : gym && newTo === '/signup' ? <Link to={`/signup?gym=${encodeURIComponent(gym.code)}`}>{newA}</Link>
              : newTo === '/setup-org' ? <Link to={newTo} onClick={() => setGuestBrand(null)}>{newA}</Link>
                : <Link to={newTo}>{newA}</Link>}
          </p>
          {gym && (
            <button type="button" className="auth-aside auth-not-gym" onClick={forgetLastGym}>Not a member of {gym.gymName}?</button>
          )}

          <Divider />
          {demoOpen ? (
            <form onSubmit={demo} className="auth-form">
              <Field id="demo-password" label="Demo password">
                <PasswordInput id="demo-password" className="auth-input" value={demoPassword}
                  onChange={(e) => setDemoPassword(e.target.value)}
                  autoComplete="off"
                  aria-invalid={demoErr ? 'true' : undefined}
                  placeholder="From the Barbell team" required autoFocus />
              </Field>
              <ErrorNote>{demoErr}</ErrorNote>
              <Cta busy={busy}>Open the {ROLES.find((r) => r.id === role).label.toLowerCase()} demo</Cta>
            </form>
          ) : (
            <button type="button" className="auth-ghost" onClick={() => setDemoOpen(true)} disabled={busy}>
              Explore the demo
              <ArrowRightIcon strokeWidth={1.7} />
            </button>
          )}
        </div>
      )}
    </>
  );
}
