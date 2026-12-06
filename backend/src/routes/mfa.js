// ============================================================
// TWO-STEP SIGN-IN ROUTES (A-12). Mounted by routes/auth.js at /auth/mfa.
//
//   finishSignIn()      every route that signs an EXISTING account in
//                       (password, and the three Google routes) ends here:
//                       a session, or a challenge when two-step is on (or
//                       required and not yet set up)
//   POST /verify        challenge + code (or recovery code) -> session
//   GET  /              this account's two-step status
//   POST /setup         a new secret to add to an authenticator app
//   POST /enable        the first code confirms it; ten recovery codes
//   POST /disable       a current code turns it off (not when required)
//   POST /recovery-codes  a current code replaces the recovery codes
//
// Answers never use 401 for a wrong code: the apps read any 401 as "your
// session has ended" and sign out. A wrong code is 422; an expired or
// unknown challenge is 410 (start signing in again).
// ============================================================
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, signToken, setAuthCookie, reissueToken, verifyPassword, tokenPredatesPasswordChange } from '../auth.js';
import { rateLimit } from '../rateLimit.js';
import { validate } from '../validate.js';
import { securityEvent, SECURITY_EVENT } from '../services/securityEvents.js';
import {
  isEnrolled, isEligible, mustEnrol, mfaConfigured, mfaRequiredRoles, signChallenge, verifyChallenge,
  mfaStatus, startSetup, confirmSetup, checkSecondFactor, disableMfa, regenerateRecoveryCodes,
  revokeOtherSessions, sessionIsFresh, MfaNotConfiguredError,
} from '../services/mfa/mfa.js';

const CODE = z.string().trim().regex(/^\d{6}$/, 'Enter the 6-digit code');
const RECOVERY = z.string().trim().min(10).max(20);

const userShape = (user, org) => ({
  id: user.id, name: user.name, email: user.email, role: user.role,
  orgId: user.org_id || null, orgName: org?.name || null, orgSlug: org?.slug || null,
});

/** A real session: token, cookie, the sign-in recorded. */
export async function issueSession(db, req, res, user, { method, status = 200, extra = {} }) {
  const org = user.org_id ? await db.q1('SELECT id, name, slug FROM organizations WHERE id = ?', [user.org_id]) : null;
  const token = signToken(user);
  setAuthCookie(res, token);
  void securityEvent(db, SECURITY_EVENT.LOGIN_SUCCEEDED, { req, userId: user.id, orgId: user.org_id || null, data: { method } });
  return res.status(status).json({ token, user: userShape(user, org), ...extra });
}

/**
 * The end of every sign-in of an existing account, once its first factor
 * (password or Google) has been checked. Two-step on: a challenge, no
 * session. Required for this role but not set up: a set-up challenge.
 * Otherwise: the session.
 */
export async function finishSignIn(db, req, res, user, { method }) {
  if (isEnrolled(user)) {
    if (!mfaConfigured()) {
      // Fail closed: the secret cannot be read, so the code cannot be
      // checked. System Health names the missing variable.
      console.error('[mfa] MFA_SECRET_KEY missing: an account with two-step sign-in cannot finish signing in');
      return res.status(503).json({ error: 'Two-step sign-in cannot be checked right now. Please try again shortly.', code: 'mfa_unavailable' });
    }
    return res.json({ mfaRequired: true, mfaToken: signChallenge({ userId: user.id, purpose: 'mfa', method }), methods: ['totp', 'recovery'] });
  }
  if (mustEnrol(user)) {
    return res.json({ mfaEnrollmentRequired: true, mfaToken: signChallenge({ userId: user.id, purpose: 'mfa-enrol', method }) });
  }
  return issueSession(db, req, res, user, { method });
}

const challengeGone = (res) => res.status(410).json({ error: 'This sign-in has expired. Please sign in again.', code: 'mfa_challenge_expired' });
const wrongCode = (res, reason) => res.status(422).json({
  error: reason === 'code_already_used' ? 'That code was already used. Wait for the next one.' : 'That code is not right. Try the current one from your app.',
  code: reason,
});

export default function mfaRoutes(db) {
  const r = Router();

  // ---------------- sign-in: the second step ----------------
  // The challenge is checked BEFORE the limiter so the limit is per
  // ACCOUNT (its id comes from a token we signed, not from the request):
  // six codes per 15 minutes. With a +/-1 step window that is ~0.07% of
  // guessing a code in a day, after the password has already been proven.
  const readChallenge = (purpose) => (req, res, next) => {
    req.mfaChallenge = verifyChallenge(req.body?.mfaToken, purpose);
    if (!req.mfaChallenge) return challengeGone(res);
    next();
  };
  const perAccount = (max, windowMs = 15 * 60_000) => rateLimit({
    windowMs, max, keyFn: (req) => `mfa:${req.mfaChallenge?.sub || req.user?.sub || req.ip}`,
  });
  const perIp = rateLimit({ windowMs: 60_000, max: 30 });

  r.post('/verify', perIp, readChallenge('mfa'), perAccount(6),
    validate(z.object({ mfaToken: z.string().min(10), code: CODE.optional(), recoveryCode: RECOVERY.optional() })
      .refine((b) => !!b.code !== !!b.recoveryCode, 'Enter a code or a recovery code')),
    async (req, res) => {
      const c = req.mfaChallenge;
      const user = await db.q1('SELECT * FROM users WHERE id = ?', [c.sub]);
      // Changed since the challenge was issued (disabled, password reset,
      // two-step switched off): the challenge no longer describes this account.
      if (!user || !user.active || !isEnrolled(user)) return challengeGone(res);
      const changedAtMs = user.password_changed_at ? Date.parse(user.password_changed_at) : null;
      if (tokenPredatesPasswordChange(c.iat, changedAtMs)) return challengeGone(res);
      let result;
      try {
        result = await checkSecondFactor(db, user.id, { code: req.body.code, recoveryCode: req.body.recoveryCode });
      } catch (e) {
        if (e instanceof MfaNotConfiguredError) return res.status(503).json({ error: e.message, code: e.code });
        throw e;
      }
      if (!result.ok) {
        void securityEvent(db, SECURITY_EVENT.MFA_FAILED, { req, userId: user.id, orgId: user.org_id || null, data: { reason: result.reason, at: 'sign_in' } });
        return wrongCode(res, result.reason);
      }
      if (result.via === 'recovery') {
        void securityEvent(db, SECURITY_EVENT.MFA_RECOVERY_USED, { req, userId: user.id, orgId: user.org_id || null, data: { left: result.recoveryCodesLeft } });
      }
      return issueSession(db, req, res, user, {
        method: `${c.method || 'password'}+${result.via}`,
        extra: result.via === 'recovery' ? { recoveryCodesLeft: result.recoveryCodesLeft } : {},
      });
    });

  // ---------------- managing it ----------------
  // Who is asking: a signed-in session, or (setup/enable only) the set-up
  // challenge a required account gets at sign-in.
  const actor = ({ allowEnrolChallenge }) => async (req, res, next) => {
    if (allowEnrolChallenge && req.body?.mfaToken) {
      const c = verifyChallenge(req.body.mfaToken, 'mfa-enrol');
      if (!c) return challengeGone(res);
      const user = await db.q1('SELECT * FROM users WHERE id = ?', [c.sub]);
      if (!user || !user.active) return challengeGone(res);
      req.mfaChallenge = c;
      req.mfaUser = user;
      req.mfaVia = 'enrol';
      return next();
    }
    return requireAuth(req, res, (err) => {
      if (err) return next(err);
      if (req.user.demo) return res.status(403).json({ error: 'Two-step sign-in is not available in the demo.' });
      db.q1('SELECT * FROM users WHERE id = ?', [req.user.sub]).then((user) => {
        if (!user) return res.status(404).json({ error: 'Account not found' });
        req.mfaUser = user;
        req.mfaVia = 'session';
        return next();
      }).catch(next);
    });
  };
  const notConfigured = (res) => res.status(503).json({ error: new MfaNotConfiguredError().message, code: 'mfa_not_configured' });

  r.get('/', requireAuth, async (req, res) => {
    const user = await db.q1('SELECT * FROM users WHERE id = ?', [req.user.sub]);
    if (!user) return res.status(404).json({ error: 'Account not found' });
    res.json(await mfaStatus(db, user));
  });

  r.post('/setup', perIp, actor({ allowEnrolChallenge: true }), perAccount(10),
    validate(z.object({ mfaToken: z.string().optional(), password: z.string().max(200).optional() })),
    async (req, res) => {
      const user = req.mfaUser;
      if (!isEligible(user)) return res.status(403).json({ error: 'Two-step sign-in is for gym owners and Barbell administrators.' });
      if (isEnrolled(user)) return res.status(409).json({ error: 'Two-step sign-in is already on.' });
      if (!mfaConfigured()) return notConfigured(res);
      // From an ordinary session, prove it is the account holder at the
      // keyboard (a stolen cookie must not be able to bind the account to
      // the thief's phone): the password, or a sign-in in the last 15
      // minutes (accounts made with Google have no password).
      if (req.mfaVia === 'session') {
        const passwordOk = req.body.password ? await verifyPassword(req.body.password, user.password_hash).catch(() => false) : false;
        if (!passwordOk && !sessionIsFresh(req.user)) {
          return res.status(403).json({ error: 'Enter your password to set up two-step sign-in.', code: 'reauth_required' });
        }
      }
      res.json(await startSetup(db, user));
    });

  r.post('/enable', perIp, actor({ allowEnrolChallenge: true }), perAccount(10),
    validate(z.object({ mfaToken: z.string().optional(), code: CODE })),
    async (req, res) => {
      const user = req.mfaUser;
      if (!isEligible(user)) return res.status(403).json({ error: 'Two-step sign-in is for gym owners and Barbell administrators.' });
      if (!mfaConfigured()) return notConfigured(res);
      const result = await confirmSetup(db, user.id, req.body.code);
      if (!result.ok) {
        if (result.reason === 'already_enabled') return res.status(409).json({ error: 'Two-step sign-in is already on.' });
        if (result.reason === 'setup_expired') return res.status(410).json({ error: 'Setting up took too long. Start again.', code: 'setup_expired' });
        return wrongCode(res, result.reason);
      }
      void securityEvent(db, SECURITY_EVENT.MFA_ENABLED, { req, userId: user.id, orgId: user.org_id || null, data: { via: req.mfaVia } });
      // Every other device is signed out: whoever else may have had a
      // session now needs the code too.
      await revokeOtherSessions(db, user.id);
      if (req.mfaVia === 'enrol') {
        return issueSession(db, req, res, user, { method: `${req.mfaChallenge.method || 'password'}+totp`, extra: { recoveryCodes: result.recoveryCodes } });
      }
      const token = reissueToken(req.user);
      setAuthCookie(res, token);
      res.json({ ok: true, token, recoveryCodes: result.recoveryCodes });
    });

  r.post('/disable', perIp, actor({ allowEnrolChallenge: false }), perAccount(6),
    validate(z.object({ code: CODE.optional(), recoveryCode: RECOVERY.optional() })
      .refine((b) => !!b.code !== !!b.recoveryCode, 'Enter a code or a recovery code')),
    async (req, res) => {
      const user = req.mfaUser;
      if (!isEnrolled(user)) return res.status(409).json({ error: 'Two-step sign-in is already off.' });
      if (mfaRequiredRoles().includes(user.role)) {
        return res.status(409).json({ error: 'Two-step sign-in is required for your account and cannot be turned off.', code: 'mfa_required' });
      }
      const result = await checkSecondFactor(db, user.id, { code: req.body.code, recoveryCode: req.body.recoveryCode });
      if (!result.ok) {
        void securityEvent(db, SECURITY_EVENT.MFA_FAILED, { req, userId: user.id, orgId: user.org_id || null, data: { reason: result.reason, at: 'disable' } });
        return wrongCode(res, result.reason);
      }
      await disableMfa(db, user.id);
      void securityEvent(db, SECURITY_EVENT.MFA_DISABLED, { req, userId: user.id, orgId: user.org_id || null });
      res.json({ ok: true });
    });

  r.post('/recovery-codes', perIp, actor({ allowEnrolChallenge: false }), perAccount(6),
    validate(z.object({ code: CODE })),
    async (req, res) => {
      const user = req.mfaUser;
      if (!isEnrolled(user)) return res.status(409).json({ error: 'Turn on two-step sign-in first.' });
      const result = await checkSecondFactor(db, user.id, { code: req.body.code }, { allowRecovery: false });
      if (!result.ok) {
        void securityEvent(db, SECURITY_EVENT.MFA_FAILED, { req, userId: user.id, orgId: user.org_id || null, data: { reason: result.reason, at: 'recovery_codes' } });
        return wrongCode(res, result.reason);
      }
      const recoveryCodes = await regenerateRecoveryCodes(db, user.id);
      void securityEvent(db, SECURITY_EVENT.MFA_RECOVERY_REGENERATED, { req, userId: user.id, orgId: user.org_id || null });
      res.json({ recoveryCodes });
    });

  return r;
}
