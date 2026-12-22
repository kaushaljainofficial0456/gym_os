import { createContext, useContext, useEffect, useState } from 'react';
import { api, getStoredUser, getToken, setSession, clearSession } from './api.js';

const AuthCtx = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(getStoredUser());
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      const token = getToken();
      if (!token) { setReady(true); return; }
      try {
        const { user: fresh } = await api('/auth/me');
        // The Admin Console only ever trusts a SUPER_ADMIN session --
        // never a frontend-only role check: every /api/console/* route
        // independently enforces this server-side too (see console.js),
        // this is purely so a non-admin token doesn't sit in a confusing
        // half-logged-in UI state.
        if (fresh.role !== 'SUPER_ADMIN') { await clearSession(); if (alive) setUser(null); }
        else if (alive) { setUser(fresh); setSession({ token, user: fresh }); }
      } catch {
        if (alive) setUser(null);
      } finally {
        if (alive) setReady(true);
      }
    })();
    return () => { alive = false; };
  }, []);

  // Finishes any sign-in once the server has issued a session: from the
  // password alone, or after two-step sign-in (A-12).
  const finish = async ({ token, user: loggedInUser }) => {
    if (loggedInUser?.role !== 'SUPER_ADMIN') {
      // await before throwing: /auth/login has already handed this
      // non-admin a valid sk_token cookie, and it must be revoked before
      // the caller surfaces the rejection.
      await clearSession();
      throw new Error('This account does not have Admin Console access.');
    }
    setSession({ token, user: loggedInUser });
    setUser(loggedInUser);
    return { done: true };
  };

  // With two-step sign-in on, a correct password answers { mfaRequired,
  // mfaToken } and no session; an account that must have it but has not
  // set it up answers { mfaEnrollmentRequired, mfaToken }. Login.jsx then
  // shows the code step (or set-up) and calls verifyCode / enrol below.
  const login = async (email, password) => {
    const res = await api('/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) });
    if (res.mfaRequired) return { step: 'verify', mfaToken: res.mfaToken };
    if (res.mfaEnrollmentRequired) return { step: 'enrol', mfaToken: res.mfaToken };
    return finish(res);
  };
  const post = (path, body) => api(path, { method: 'POST', body: JSON.stringify(body) });
  const verifyCode = async (mfaToken, { code, recoveryCode }) =>
    finish(await post('/auth/mfa/verify', code ? { mfaToken, code } : { mfaToken, recoveryCode }));
  // Set-up during sign-in: the key, then the first code. enrolConfirm's
  // answer holds the session AND the recovery codes; Login.jsx shows the
  // codes, then calls finish() with it.
  const enrolStart = (mfaToken) => post('/auth/mfa/setup', { mfaToken });
  const enrolConfirm = (mfaToken, code) => post('/auth/mfa/enable', { mfaToken, code });

  // async + await: clearSession() now also POSTs /auth/logout to clear the
  // httpOnly sk_token cookie this console was silently holding (see
  // api.js's clearSession). Nothing navigates here, so the await is not
  // guarding against a cancelled request -- it is so `logout()` does not
  // resolve until the session is genuinely gone server-side, and any
  // caller that chains a redirect onto it inherits that guarantee.
  const logout = async () => { await clearSession(); setUser(null); };

  return <AuthCtx.Provider value={{ user, ready, authed: !!user, login, verifyCode, enrolStart, enrolConfirm, finish, logout }}>{children}</AuthCtx.Provider>;
}

export const useAuth = () => useContext(AuthCtx);
