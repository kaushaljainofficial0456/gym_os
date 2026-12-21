import { createContext, lazy, Suspense, useContext, useEffect, useRef, useState } from 'react';
import { api, getStoredUser, setSession, setStoredUser, clearSession, clearStoredUser } from './api.js';

// Only gym owners and Barbell administrators ever see it, so it (and its QR
// library) loads on demand rather than in every member's first download.
const TwoStepDialog = lazy(() => import('./components/auth/TwoStep.jsx'));

/** Roles that work in the trainer/owner workspace rather than the client app. */
export const isTrainerRole = (role) => ['GYM_OWNER', 'TRAINER', 'SUPER_ADMIN'].includes(role);

const AuthCtx = createContext(null);

export function AuthProvider({ children }) {
  // getStoredUser() is only an OPTIMISTIC first-paint value (see api.js's
  // own comment on why USER_KEY exists) -- never proof of a valid session
  // by itself. The effect below ALWAYS re-validates against the server via
  // /auth/me, regardless of whether this cache is present.
  //
  // Root cause of "signed in, but the app forces me through the login
  // flow again": this used to skip the /auth/me check entirely whenever
  // getStoredUser() returned null (cleared localStorage, a private window,
  // a fresh device/browser profile) -- `ready` was set `true` immediately
  // with `user` left `null`, so the app decided "not authenticated"
  // without ever asking the server, even though the httpOnly sk_token
  // cookie (the actual, sole source of truth -- see auth.js's own comment)
  // could still be perfectly valid for up to 7 days. Every route that
  // gates on `authed` (App.jsx's <Require>/<GuestOnly>) inherited that
  // wrong answer. Now this always asks first; `ready` stays false (every
  // gated route shows its loading spinner, not a premature verdict) until
  // the real answer comes back -- matching every other login-adjacent
  // action in this file, which already re-fetches /auth/me rather than
  // trusting a locally-assembled user object.
  const [user, setUser] = useState(getStoredUser());
  const [ready, setReady] = useState(false);
  // The live demo session this browser is inside, or null. Comes from
  // /auth/me, which derives it SERVER-SIDE from the validated session --
  // never persisted to localStorage alongside the user, because unlike
  // the cached user object (a first-paint convenience) a stale demo block
  // would make the app render a countdown for a demo that is already
  // over. Absent until /auth/me answers, which is the correct default.
  const [demo, setDemo] = useState(null);
  // A sign-in waiting on its second step (A-12): { kind, mfaToken }. The
  // promise it settles lives in a ref so a re-render never loses it.
  const [challenge, setChallenge] = useState(null);
  const pending = useRef(null);

  useEffect(() => {
    let alive = true;
    // Only the server saying "no session" (a 401, already handled inside
    // api()) means signed out. Anything else -- a cold start, a 5xx, a
    // dropped connection, a 429 -- used to land in the same catch, so a
    // signed-in person opening the app at the wrong moment was shown the
    // login screen with their session still valid. Those are retried, and
    // if the server is still not answering, the cached user carries on:
    // each screen then shows its own error and "Try again", which is true,
    // instead of a login screen, which is not.
    const signedOut = (e) => e?.status === 401 || e?.message === 'Session expired' || e?.message === 'Demo session ended';
    const check = async () => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          return await api('/auth/me');
        } catch (e) {
          if (signedOut(e) || attempt >= 2) throw e;
          await new Promise((r) => setTimeout(r, 1200 * (attempt + 1)));
        }
      }
    };
    check()
      .then(({ user: u, demo: d }) => { if (!alive) return; setStoredUser(u); setUser(u); setDemo(d || null); })
      // clearStoredUser, not clearSession: a 401 went through api()'s own
      // 401 branch, which already POSTed the logout.
      .catch((e) => {
        if (!alive) return;
        if (signedOut(e) || !getStoredUser()) { clearStoredUser(); setUser(null); setDemo(null); }
      })
      .finally(() => { if (alive) setReady(true); });
    return () => { alive = false; };
  }, []);

  // Two-step sign-in (A-12). For an owner or administrator who has it on,
  // a correct password answers { mfaRequired, mfaToken } and NO session:
  // the dialog asks for the code and hands back the session the server
  // issues then. An account that must have it but does not yet answers
  // { mfaEnrollmentRequired, mfaToken }: the dialog sets it up first.
  // Everyone else gets their session straight away, exactly as before.
  // Closing the dialog rejects with an empty message, so the sign-in form
  // shows no error, just itself again.
  const secondStep = (res) => {
    if (!res?.mfaRequired && !res?.mfaEnrollmentRequired) return Promise.resolve(res);
    return new Promise((resolve, reject) => {
      pending.current = { resolve, reject };
      setChallenge({ kind: res.mfaRequired ? 'verify' : 'enrol', mfaToken: res.mfaToken });
    });
  };
  const settleChallenge = (session, error) => {
    const p = pending.current;
    pending.current = null;
    setChallenge(null);
    if (!p) return;
    if (session) p.resolve(session);
    else p.reject(error || Object.assign(new Error(''), { cancelled: true }));
  };

  // Every sign-in ends here: the second step if there is one, then the
  // session, then /auth/me for the full user (the sign-in answers are a
  // minimal shape: no terms status and the like).
  const completeSignIn = async (res) => {
    const session = await secondStep(res);
    setSession(session);
    const { user: full } = await api('/auth/me');
    setStoredUser(full);
    setUser(full);
    return full;
  };

  const login = async (email, password) => {
    const res = await api('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    return completeSignIn(res);
  };

  const register = async (data) => {
    const res = await api('/auth/register', { method: 'POST', body: JSON.stringify(data) });
    setSession(res);
    // Re-fetch /auth/me so the user object includes terms status and all
    // server-side fields (the register response is a minimal shape).
    const { user: full } = await api('/auth/me');
    setStoredUser(full);
    setUser(full);
    return { user: full, clientId: res.clientId };
  };

  // Self-serve TRAINER signup -- no gym yet (org_id null, role TRAINER).
  // Distinct from `register` (which is CLIENT-shaped and hits a
  // different backend route) rather than overloading one function with
  // a role switch, matching how setupOrg/loginWithGoogle are already
  // each their own named action for their own distinct account-creation
  // story.
  const registerTrainer = async (data) => {
    const res = await api('/auth/register-trainer', { method: 'POST', body: JSON.stringify(data) });
    setSession(res);
    const { user: full } = await api('/auth/me');
    setStoredUser(full);
    setUser(full);
    return full;
  };

  const completeOnboarding = async (data) => {
    await api('/auth/complete-onboarding', { method: 'POST', body: JSON.stringify(data) });
  };

  // "Enterprise" on the login screen -- a gym's very first visit, before
  // any account exists. Creates the org + its GYM_OWNER account in one call.
  // A new owner may have to set two-step sign-in up first, when Barbell
  // requires it for owners (MFA_REQUIRED_ROLES): same path as signing in.
  const setupOrg = async (data) => {
    const res = await api('/auth/setup-org', { method: 'POST', body: JSON.stringify(data) });
    return completeSignIn(res);
  };

  // "Independent client" on the login screen -- Google Identity Services
  // hands back a signed `credential` (ID token); the backend verifies it
  // and finds-or-creates a CLIENT account under the shared independent org.
  const loginWithGoogle = async (credential) => {
    const res = await api('/auth/google', { method: 'POST', body: JSON.stringify({ credential }) });
    return completeSignIn(res);
  };

  // "Independent client" with email and password (POST
  // /auth/register-independent) -- the way in where Google cannot be used,
  // above all the Android app, whose WebView Google refuses to sign into.
  const registerIndependent = async (data) => {
    const res = await api('/auth/register-independent', { method: 'POST', body: JSON.stringify(data) });
    setSession(res);
    const { user: full } = await api('/auth/me');
    setStoredUser(full);
    setUser(full);
    return full;
  };

  // Sign in screen's Google option -- signs an EXISTING account in, any
  // role, and never creates one (POST /auth/google/signin). Without it an
  // account made with Google had no way back in from Sign in.
  const signInWithGoogle = async (credential) => {
    const res = await api('/auth/google/signin', { method: 'POST', body: JSON.stringify({ credential }) });
    return completeSignIn(res);
  };

  // "Enterprise" screen's Google option -- same ID-token verification as
  // above, but a SEPARATE backend route (POST /auth/google/enterprise):
  // an existing GYM_OWNER logs straight in; a brand-new signup creates a
  // real org (needs orgName, which Google never supplies -- see
  // SetupOrg.jsx for where that comes from), mirroring setupOrg() above.
  const loginWithGoogleEnterprise = async (credential, orgName) => {
    const res = await api('/auth/google/enterprise', { method: 'POST', body: JSON.stringify({ credential, orgName }) });
    return completeSignIn(res);
  };

  // `await` is load-bearing, not decoration: clearSession()'s POST
  // /auth/logout is the ONLY thing that can clear the httpOnly sk_token
  // cookie, and a full-page navigation cancels requests still in flight.
  // Firing it and navigating on the same tick (what this used to do) meant
  // the request was usually killed before the server saw it, the cookie
  // survived, and the reloaded app re-authenticated the user via /auth/me
  // and bounced them out of /login right back into the app -- i.e. "Sign
  // out" silently did nothing. See api.js's clearSession for the full
  // write-up. clearSession never rejects, so there is no failure path
  // here that can strand the user on a half-logged-out screen.
  //
  // replace(), not href: logging out should not leave the app page the
  // user just left behind as the Back-button destination.
  // `to`: where the signed-out screen is. The Manager Portal passes its own
  // sign-in page; everything else keeps /login.
  const logout = async (to = '/login') => {
    await clearSession();
    setUser(null);
    location.replace(typeof to === 'string' && to.startsWith('/') ? to : '/login');
  };

  // Called after a QR join/renewal/trainer-join completes and the API
  // handed back a FRESH token (org membership just changed mid-session,
  // so the old token's stale claims are no longer good enough -- see
  // enrollment.js's own comment on why each of those routes re-signs).
  // F-05: the `newToken` param is accepted (existing callers still pass
  // it) but no longer stored anywhere client-side -- the SAME response
  // that returned it already re-set the httpOnly sk_token cookie
  // server-side (every enrollment.js/auth.js route that hands back a
  // token also calls setAuthCookie), so /auth/me below picks up the new
  // claims automatically via the cookie. Re-fetching rather than trusting
  // a caller-assembled user object means this can never drift from what
  // the server actually thinks is true.
  const refreshSession = async (_newToken) => {
    const { user: u, demo: d } = await api('/auth/me');
    setStoredUser(u);
    setUser(u);
    // Kept in step with the user it belongs to: the demo role switcher
    // calls this after changing persona, and the banner reads `demo` to
    // know which identity is current.
    setDemo(d || null);
    return u;
  };

  const isTrainer = user && isTrainerRole(user.role);
  const isOwner = user && ['GYM_OWNER', 'SUPER_ADMIN'].includes(user.role);
  const isClient = user && user.role === 'CLIENT';
  // /auth/login|register|setup-org|google return camelCase `orgSlug`;
  // /auth/me (re-validated on page refresh) returns the raw DB row's
  // `org_slug` -- a pre-existing inconsistency across this API, not
  // introduced here. Both are checked so this doesn't flip after a refresh.
  const isIndependent = isClient && (user.orgSlug === 'independent' || user.org_slug === 'independent');

  // Legal consent: terms_accepted_at / terms_version come from /auth/me.
  // A user has accepted current terms iff both fields are present and
  // the version matches the required version the backend enforces.
  const REQUIRED_TERMS_VERSION = '1.0';
  const termsAccepted = !!(user?.terms_accepted_at && user?.terms_version === REQUIRED_TERMS_VERSION);

  // Accept terms after user reviews and checks the consent box.
  const acceptTerms = async () => {
    await api('/auth/terms/accept', { method: 'POST', body: JSON.stringify({ version: REQUIRED_TERMS_VERSION }) });
    // Re-fetch /auth/me so the user object carries the updated fields.
    const { user: fresh } = await api('/auth/me');
    setStoredUser(fresh);
    setUser(fresh);
    return fresh;
  };

  return (
    <AuthCtx.Provider value={{ user, demo, ready, login, register, registerTrainer, setupOrg, loginWithGoogle, registerIndependent, signInWithGoogle, loginWithGoogleEnterprise, completeOnboarding, refreshSession, logout, isTrainer, isOwner, isClient, isIndependent, termsAccepted, acceptTerms, requiredTermsVersion: REQUIRED_TERMS_VERSION }}>
      {children}
      {challenge && (
        <Suspense fallback={null}>
          <TwoStepDialog challenge={challenge}
            onDone={(session) => settleChallenge(session)}
            onCancel={(error) => settleChallenge(null, error)} />
        </Suspense>
      )}
    </AuthCtx.Provider>
  );
}

export const useAuth = () => useContext(AuthCtx);
