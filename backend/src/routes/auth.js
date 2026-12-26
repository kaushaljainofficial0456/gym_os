import { Router } from 'express';
import { brandingForOrg } from '../services/branding.js';
import crypto from 'node:crypto';
import { z } from 'zod';
import { newPasswordSchema } from '../passwordPolicy.js';
import { hashPassword, verifyPassword, verifyLoginPassword, needsRehash, signToken, setAuthCookie, clearAuthCookie, requireAuth, reissueToken, carriedAuthTime, invalidateUserActive, isMissingColumnError } from '../auth.js';
import { clearMfaLock, isEnrolled } from '../services/mfa/mfa.js';
import { isMfaRequiredForRole } from '../services/mfa/policy.js';
import { rateLimit, getRateLimitStore, noteRateLimitStoreError } from '../rateLimit.js';
import { accountLoginGate, recordAccountFailure, clearAccountThrottle, describeWait, ACCOUNT_THROTTLE } from '../loginThrottle.js';
import { securityEvent, SECURITY_EVENT } from '../services/securityEvents.js';
import { demoLock, DEMO_CLOSED, DEMO_PASSWORD_WRONG } from '../demoLogin.js';
import mfaRoutes, { finishSignIn } from './mfa.js';
import { validate } from '../validate.js';
import { id, now } from '../ids.js';
import { track } from '../services/events.js';
import { syncPrimaryMembership, listUserMemberships, getActiveMembership } from '../services/enterprise/gymMemberships.js';
import { issueAccountToken, consumeAccountToken } from '../services/accountTokens.js';
import { sendEmail } from '../services/notifications/emailProvider.js';
import { config } from '../config.js';
import { proveEmail, codeRequired } from '../services/signupVerification.js';
import { unclaimedMemberWithEmail, ALREADY_ADDED_MESSAGE } from '../services/onboarding/memberInvites.js';

// Login failed-attempt counter -- 5 failed attempts per email+IP in 60s
// -> 429, reset immediately on a successful login. Deliberately its own
// bespoke counter, NOT the generic rateLimit() middleware below (which
// is also applied to this route, as a broader per-IP ceiling): this one
// counts only FAILURES and resets on success, so a legitimate user who
// mistypes their password twice then gets it right is never penalized
// the way a blanket "every request counts" limiter would.
//
// F-08: goes through the SAME pluggable store rateLimit()'s own
// middleware uses (getRateLimitStore() -- Upstash when configured,
// in-memory otherwise, see rateLimit.js/upstashRateLimitStore.js) rather
// than a separate always-in-memory Map, so this specific brute-force
// guard actually survives across serverless instances too, not just the
// general per-IP limiter. Async now (the store's get/set are), and
// fails OPEN on a store error -- same posture as the general rateLimit()
// middleware and for the same reason: a transient store outage taking
// down login entirely for every user is worse than a narrow brute-force
// window during that outage.
const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 5;
// The key holds a hash, not the address and IP: with Upstash connected it
// is stored at a third party, and a hash counts just as well (2026-12
// production review; loginThrottle.js does the same).
const loginAttemptKey = (email, ip) => `login-attempts:${crypto.createHash('sha256')
  .update(`${email || ''}|${ip || ''}`).digest('hex').slice(0, 32)}`;
// Pure read-only check -- NEVER writes anything. It must not, because
// recordFailure() below is the one and only place that increments; if
// this function also wrote a fresh {count:1} (an earlier version of
// this fix did) or speculatively added 1 before comparing, a single
// failed login would touch the counter through BOTH functions and
// double-count, tripping the limiter after ~2-3 real failures instead
// of the documented 5 (caught by loginAttemptStore.test.js's own
// "first 5 wrong-password attempts are ordinary 401s" case, which
// failed with a 429 on attempt 5 before this was a plain read).
async function rateLimited(email, ip) {
  try {
    const store = getRateLimitStore();
    const key = loginAttemptKey(email, ip);
    const nowMs = Date.now();
    const rec = await store.get(key);
    if (!rec || nowMs - rec.start > RATE_WINDOW_MS) return false;
    return rec.count >= RATE_MAX;
  } catch (e) {
    console.error('[auth] login rate-limit store error, failing open:', e?.message || e);
    noteRateLimitStoreError(e);
    return false;
  }
}
async function recordFailure(email, ip) {
  try {
    const store = getRateLimitStore();
    const key = loginAttemptKey(email, ip);
    const nowMs = Date.now();
    const rec = await store.get(key);
    if (!rec || nowMs - rec.start > RATE_WINDOW_MS) {
      await store.set(key, { start: nowMs, count: 1 }, RATE_WINDOW_MS);
    } else {
      await store.set(key, { start: rec.start, count: rec.count + 1 }, RATE_WINDOW_MS - (nowMs - rec.start));
    }
  } catch (e) {
    console.error('[auth] login rate-limit store error (recording failure), failing open:', e?.message || e);
    noteRateLimitStoreError(e);
  }
}
async function clearLoginAttempts(email, ip) {
  try { await getRateLimitStore().delete(loginAttemptKey(email, ip)); }
  catch (e) { console.error('[auth] login rate-limit store error (clearing), non-fatal:', e?.message || e); noteRateLimitStoreError(e); }
}

// ---- F-10: email verification + password reset ----

// Best-effort, fire-and-forget from every registration route's own
// success path -- a failure here (mock provider is always "ok", but a
// real Resend outage/misconfiguration is possible) must never fail the
// registration itself, same posture as track()'s own .catch(() => {})
// calls throughout this codebase.
async function sendVerificationEmail(db, { userId, email, name }) {
  try {
    const { payload } = await issueAccountToken(db, { userId, purpose: 'EMAIL_VERIFY' });
    const link = `${config.frontendUrl}/verify-email?token=${encodeURIComponent(payload)}`;
    await sendEmail({
      to: email,
      subject: 'Verify your Barbell email',
      html: `<p>Hi ${escapeHtml(name || '')},</p><p>Confirm your email address to finish setting up your Barbell account:</p><p><a href="${link}">${link}</a></p><p>This link expires in 24 hours.</p>`,
      text: `Hi ${name || ''},\n\nConfirm your email address to finish setting up your Barbell account:\n${link}\n\nThis link expires in 24 hours.`,
    });
  } catch (e) {
    console.error('[auth] verification email failed (non-fatal):', e?.message || e);
  }
}

// Minimal HTML-escaping for the one user-supplied string (name) that
// gets interpolated into an email's HTML body -- never trust a name
// field to be script/markup-free. Not a general sanitizer; sufficient
// for the handful of characters that matter inside a plain <p> tag.
function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// A second account for an email that already has one. SQLite says
// "UNIQUE constraint failed"; Postgres (production) says "duplicate key
// value violates unique constraint" with SQLSTATE 23505. Checking only
// for "UNIQUE" missed Postgres entirely, so signing up again with a
// registered email was a 500 in production instead of a clear 409.
// The gym_memberships roles /switch-gym may put in a token. SUPER_ADMIN is
// deliberately absent: a platform role is never minted from a gym's row.
export const TOKEN_ROLES_FROM_MEMBERSHIP = new Set(['GYM_OWNER', 'MANAGER', 'STAFF', 'TRAINER', 'CLIENT']);

function isUniqueViolation(e) {
  return e?.code === '23505' || /UNIQUE constraint|duplicate key/i.test(String(e?.message || ''));
}

/**
 * Store a password the user chose (change or reset) and stamp
 * users.password_changed_at, which requireAuth uses to refuse every token
 * issued before it (SEC-02). Not for the login-time rehash, which keeps
 * the same password and must not sign anyone out.
 * Returns true when the stamp was stored; false on a database that does
 * not have the column yet, where the password still changes and sessions
 * are simply not revoked (the behaviour before this column existed).
 */
export async function storeNewPassword(db, userId, passwordHash) {
  let stamped = true;
  try {
    await db.run('UPDATE users SET password_hash = ?, password_changed_at = ? WHERE id = ?', [passwordHash, now(), userId]);
  } catch (e) {
    if (!isMissingColumnError(e)) throw e;
    stamped = false;
    await db.run('UPDATE users SET password_hash = ? WHERE id = ?', [passwordHash, userId]);
  }
  // A two-step lockout ends with the password (services/mfa/mfa.js): the
  // guesser had the old one; the owner must be able to sign in now.
  await clearMfaLock(db, userId);
  invalidateUserActive(userId);
  return stamped;
}

export default function authRoutes(db) {
  const r = Router();
  const provenEmail = proveEmail(db);
  // A new self-made account: already proven by its emailed code, or (no
  // code required) sent the verification link as before.
  async function confirmEmail(req, { userId, email, name }) {
    if (req.emailProven) await db.run('UPDATE users SET email_verified = 1 WHERE id = ?', [userId]);
    else sendVerificationEmail(db, { userId, email, name }).catch(() => {});
  }
  // A mistyped gym code is reported before any code is emailed or spent.
  async function knownGymCode(req, res, next) {
    if (!req.body.gymCode) return next();
    const org = await db.q1('SELECT id FROM organizations WHERE slug = ?', [req.body.gymCode.toLowerCase().trim()]);
    if (!org) return res.status(404).json({ error: 'Gym code not found. Check with your trainer or gym owner.' });
    return next();
  }
  // Two-step sign-in: the second step, and setting it up (A-12).
  r.use('/mfa', mfaRoutes(db));
  // Per-IP ceiling on auth endpoints (login + org setup) — 30/min.
  r.post('/login', rateLimit({ windowMs: 60_000, max: 30 }),
    validate(z.object({
      email: z.string().email(),
      password: z.string().min(4)
    })), async (req, res) => {
    const email = req.body.email.toLowerCase().trim();
    const ip = req.ip || req.socket?.remoteAddress;
    if (await rateLimited(email, ip)) {
      return res.status(429).json({ error: 'Too many login attempts. Try again in a minute.' });
    }
    // SEC-06 / A-06: failures per ACCOUNT across every IP. Past ~20 in 15
    // minutes the account is slowed down (growing gaps between attempts),
    // never locked. Runs before the account lookup, so it behaves the same
    // for an email with no account. See loginThrottle.js.
    const gate = await accountLoginGate(email);
    if (!gate.ok) {
      res.set('Retry-After', String(gate.retryAfterSec));
      return res.status(429).json({
        error: `Too many failed sign-ins for this account. Try again in ${describeWait(gate.retryAfterSec)}, or reset your password.`,
        code: 'ACCOUNT_SLOWDOWN',
        retryAfter: gate.retryAfterSec,
      });
    }
    // The seeded demo accounts' own passwords are public: on a deployed
    // server only DEMO_PASSWORD opens them (demoLogin.js).
    const demo = demoLock(email);
    if (demo.mode === 'closed') return res.status(403).json(DEMO_CLOSED);
    const user = await db.q1('SELECT * FROM users WHERE email = ?', [email]);
    // verifyLoginPassword spends a full bcrypt comparison even when there is
    // no such account, so response time does not reveal which emails exist.
    const passwordOk = demo.mode === 'locked'
      ? !!user && demo.matches(req.body.password)
      : await verifyLoginPassword(user, req.body.password);
    if (!passwordOk) {
      await recordFailure(email, ip);
      await recordAccountFailure(email, gate.ticket);
      // Recorded for an unknown email too (without a user id), the same
      // way and not awaited, so neither the write nor its timing tells a
      // caller which emails have accounts. See services/securityEvents.js.
      void securityEvent(db, SECURITY_EVENT.LOGIN_FAILED, {
        req, userId: user?.id || null, orgId: user?.org_id || null,
        data: { method: 'password', reason: user ? 'wrong_password' : 'unknown_account' },
      });
      // This failure is the one that starts the account's slow-down (A-06).
      if (Number.isFinite(gate.ticket?.count) && gate.ticket.count >= ACCOUNT_THROTTLE.threshold) {
        void securityEvent(db, SECURITY_EVENT.ACCOUNT_SLOWED, { req, userId: user?.id || null, orgId: user?.org_id || null });
      }
      // 403, not 401: the app reads any 401 as an expired session.
      if (demo.mode === 'locked') return res.status(403).json(DEMO_PASSWORD_WRONG);
      return res.status(401).json({ error: 'Invalid email or password' });
    }
    await clearLoginAttempts(email, ip);
    await clearAccountThrottle(email);
    if (!user.active) {
      void securityEvent(db, SECURITY_EVENT.LOGIN_FAILED, { req, userId: user.id, orgId: user.org_id || null, data: { method: 'password', reason: 'account_disabled' } });
      return res.status(403).json({ error: 'Account disabled' });
    }
    // F-12h: transparent bcrypt-cost upgrade. The password just verified
    // successfully against the OLD hash -- this is the one moment the
    // plaintext is available to re-hash at the current (higher) cost.
    // Best-effort: a failure here must never block a legitimate login
    // that already succeeded.
    if (demo.mode === 'normal' && needsRehash(user.password_hash)) {
      await hashPassword(req.body.password)
        .then((rehashed) => db.run('UPDATE users SET password_hash = ? WHERE id = ?', [rehashed, user.id]))
        .catch((e) => console.error('[auth] password rehash-on-login failed (non-fatal):', e?.message || e));
    }
    // A session, or the two-step challenge when this account has it on
    // (A-12; routes/mfa.js).
    return finishSignIn(db, req, res, user, { method: 'password' });
  });

  // Self-service client signup (pre-auth). Distinct from POST /clients
  // (staff-created accounts, requires an authenticated trainer/owner
  // session) -- this is how a client joins on their own, given the gym
  // code their trainer/owner shares with them. Mirrors setup-org's shape:
  // one db.tx() insert of users + clients + client_profiles (never two
  // separate calls -- a failure on the second/third insert must not leave
  // an orphaned account that can log in but 404s everywhere), then
  // auto-login via the same signed-cookie + token response as /login.
  // Deliberately collects only name/email/password/gymCode here -- goal,
  // weight, height etc. are collected right after by OnboardingWizard
  // (ClientLayout already shows it automatically while onboarding_completed
  // is false), so this form stays a 30-second signup, not a full profile.
  // gymCode is now OPTIONAL -- this is the one behavior change to an
  // existing route in this whole Enterprise build, and it's additive
  // only: every EXISTING caller that already sends a real gymCode gets
  // byte-for-byte the same response as before (same branch, untouched
  // below). Omitting it is the NEW path: the spec's "client enters SK
  // OS, creates an account, THEN scans a gym QR separately" flow --
  // this account is created with org_id NULL and no clients row at all
  // yet (clients.org_id is NOT NULL, so a real clients row literally
  // cannot exist before a gym is known), and the frontend is told to
  // show "Join your gym" instead of the normal app shell. See
  // enrollment.js's /enrollment/client/join for what completes this.
  r.post('/register', rateLimit({ windowMs: 60_000, max: 10 }),
    validate(z.object({
      name: z.string().min(1).max(80),
      email: z.string().trim().email(),
      password: newPasswordSchema(),
      gymCode: z.string().min(1).max(80).optional(),
      emailCode: z.string().max(12).optional()
    })), knownGymCode, provenEmail, async (req, res) => {
    const email = req.body.email.toLowerCase().trim();

    if (!req.body.gymCode) {
      const userId = id('usr');
      try {
        const passwordHash = await hashPassword(req.body.password);
        await db.run(
          `INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
           VALUES (?, NULL, ?, ?, 'CLIENT', ?, 1, ?)`,
          [userId, email, passwordHash, req.body.name, now()]);
        await track(db, { userId, type: 'client_self_registered_pending_gym', data: {} });
        await confirmEmail(req, { userId, email, name: req.body.name });
        const user = { id: userId, org_id: null, role: 'CLIENT', name: req.body.name, email };
        const token = signToken(user);
        setAuthCookie(res, token);
        return res.status(201).json({
          token,
          user: { id: userId, name: req.body.name, email, role: 'CLIENT', orgId: null, pendingGymEnrollment: true }
        });
      } catch (e) {
        if (isUniqueViolation(e)) return res.status(409).json({ error: 'Email already registered' });
        throw e;
      }
    }

    const slug = req.body.gymCode.toLowerCase().trim();
    const org = await db.q1('SELECT id, name, slug FROM organizations WHERE slug = ?', [slug]);
    if (!org) return res.status(404).json({ error: 'Gym code not found. Check with your trainer or gym owner.' });
    if (await unclaimedMemberWithEmail(db, org.id, email)) return res.status(409).json({ code: 'member_already_added', error: ALREADY_ADDED_MESSAGE });
    const userId = id('usr');
    const clientId = id('cli');
    try {
      const passwordHash = await hashPassword(req.body.password);
      await db.tx(async (tx) => {
        await tx.run(
          `INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
           VALUES (?, ?, ?, ?, 'CLIENT', ?, 1, ?)`,
          [userId, org.id, email, passwordHash, req.body.name, now()]);
        // goal defaults to 'GENERAL' here (not the clients table's own
        // DB-level default of 'FAT_LOSS') to match POST /clients' documented
        // default when a goal isn't supplied -- the wizard sets the real
        // one moments later, so the account shouldn't silently pick one.
        await tx.run(
          `INSERT INTO clients (id, user_id, org_id, status, goal, created_at)
           VALUES (?, ?, ?, 'ON_TRACK', 'GENERAL', ?)`,
          [clientId, userId, org.id, now()]);
        await tx.run(
          `INSERT INTO client_profiles (client_id, meals_per_day, sleep_target_h, water_target_l) VALUES (?, 5, 8, 3)`,
          [clientId]);
      });
      await track(db, { orgId: org.id, userId, type: 'client_self_registered', data: {} });
      await confirmEmail(req, { userId, email, name: req.body.name });
      const user = { id: userId, org_id: org.id, role: 'CLIENT', name: req.body.name, email };
      const token = signToken(user);
      setAuthCookie(res, token);
      res.status(201).json({
        token,
        user: { id: userId, name: req.body.name, email, role: 'CLIENT', orgId: org.id, orgName: org.name, orgSlug: org.slug }
      });
    } catch (e) {
      if (isUniqueViolation(e)) return res.status(409).json({ error: 'Email already registered' });
      throw e;
    }
  });

  // Trainer self-registration -- did not exist before (trainers were
  // previously only ever created BY an owner/admin). Same
  // pending-enrollment shape as /register's gymCode-less path: org_id
  // NULL, no `trainers` row yet, "Join a gym" screen until a QR scan
  // completes it via /enrollment/trainer/join.
  r.post('/register-trainer', rateLimit({ windowMs: 60_000, max: 10 }),
    validate(z.object({
      name: z.string().min(1).max(80),
      email: z.string().trim().email(),
      password: newPasswordSchema(),
      emailCode: z.string().max(12).optional()
    })), provenEmail, async (req, res) => {
    const email = req.body.email.toLowerCase().trim();
    const userId = id('usr');
    try {
      const passwordHash = await hashPassword(req.body.password);
      await db.run(
        `INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
         VALUES (?, NULL, ?, ?, 'TRAINER', ?, 1, ?)`,
        [userId, email, passwordHash, req.body.name, now()]);
      await track(db, { userId, type: 'trainer_self_registered_pending_gym', data: {} });
      await confirmEmail(req, { userId, email, name: req.body.name });
      const user = { id: userId, org_id: null, role: 'TRAINER', name: req.body.name, email };
      const token = signToken(user);
      setAuthCookie(res, token);
      res.status(201).json({
        token,
        user: { id: userId, name: req.body.name, email, role: 'TRAINER', orgId: null, pendingGymEnrollment: true }
      });
    } catch (e) {
      if (isUniqueViolation(e)) return res.status(409).json({ error: 'Email already registered' });
      throw e;
    }
  });

  // Google Sign-In for independent clients -- the "Independent client" path
  // on the login screen. Independent clients have no gym: no gym code to
  // type, so email/password self-signup doesn't fit; Google gives identity
  // (email, name, picture) with one tap instead. This verifies a Google
  // Identity Services ID token (the `credential` GIS hands the frontend --
  // see IndependentLogin.jsx) against Google's own public keys, so it needs
  // ONLY GOOGLE_CLIENT_ID as the expected audience -- no client secret. A
  // client secret is for exchanging an auth CODE for tokens (offline access
  // to call Google APIs later); this app never does that, it only needs to
  // know who signed in, once, at login time.
  const googleClientId = process.env.GOOGLE_CLIENT_ID || '';
  // Built for the first Google sign-in, not at start-up (its library is slow
  // to load, and nearly every request that wakes a sleeping server is not one).
  let googleClient = null;
  const getGoogleClient = async () => {
    if (!googleClient) {
      const { OAuth2Client } = await import('google-auth-library');
      googleClient = new OAuth2Client(googleClientId);
    }
    return googleClient;
  };

  // Who Google says just signed in -- or null, once the request has been
  // answered. Shared by every Google route below so they verify the same
  // way. `verified` is Google's own email_verified claim: a Google account
  // can carry an address Google never confirmed, and signing such an
  // account into an EXISTING Barbell account with that address would hand
  // it to whoever typed the address. Only the routes know whether an
  // existing account is involved, so they decide what `verified` gates.
  async function googleIdentity(req, res) {
    if (!googleClientId) {
      res.status(503).json({ error: 'Google sign-in is not configured on this server yet.' });
      return null;
    }
    let payload;
    try {
      const ticket = await (await getGoogleClient()).verifyIdToken({ idToken: req.body.credential, audience: googleClientId });
      payload = ticket.getPayload();
    } catch {
      res.status(401).json({ error: 'Could not verify Google sign-in. Please try again.' });
      return null;
    }
    if (!payload?.email) {
      res.status(401).json({ error: 'Google did not share an email for this account.' });
      return null;
    }
    return {
      ...payload,
      email: payload.email.toLowerCase().trim(),
      verified: payload.email_verified === true || payload.email_verified === 'true',
    };
  }
  const GOOGLE_UNPROVEN = 'Google has not verified this email address. Sign up with email and password instead.';
  const GOOGLE_UNVERIFIED = 'Google has not verified this email address, so it cannot sign in to an existing account. Sign in with your password instead.';

  // All independent clients share one pseudo-organization rather than a
  // schema change to make clients.org_id nullable -- `organizations.type`
  // already had an 'independent' value reserved (see the setup-org schema
  // above), so this reuses it rather than inventing a second mechanism.
  // INSERT ... ON CONFLICT DO NOTHING + a SELECT-back is race-safe under
  // concurrent first-time signups (two requests racing to create it both
  // land on the same row), unlike a SELECT-then-INSERT-if-missing check.
  // The gym_settings row turns off gym-only features for these clients:
  // crowd_enabled=0 (no physical gym to have a live crowd) and
  // community_enabled=0 (the community is a GYM community -- there are no
  // fellow members here), plus full self-service permissions (custom
  // workout mode, every allow_* on) since there's no trainer to prescribe
  // anything. community_enabled was originally omitted from this INSERT,
  // so it inherited the schema's DEFAULT 1 and independent clients were
  // offered a community to join; because this INSERT is ON CONFLICT DO
  // NOTHING, fixing it here does NOT repair orgs already created -- the
  // structural gate in services/orgKind.js is what covers those.
  const INDEPENDENT_ORG_SLUG = 'independent';
  async function ensureIndependentOrg() {
    const existing = await db.q1('SELECT id FROM organizations WHERE slug = ?', [INDEPENDENT_ORG_SLUG]);
    if (existing) return existing.id;
    const orgId = id('org');
    await db.run(
      `INSERT INTO organizations (id, name, slug, type, created_at) VALUES (?, ?, ?, 'independent', ?)
       ON CONFLICT (slug) DO NOTHING`,
      [orgId, 'Independent Clients', INDEPENDENT_ORG_SLUG, now()]);
    const row = await db.q1('SELECT id FROM organizations WHERE slug = ?', [INDEPENDENT_ORG_SLUG]);
    await db.run(
      `INSERT INTO gym_settings (org_id, brand_name, tagline, crowd_capacity, crowd_enabled, community_enabled, community_leaderboard_enabled, workout_mode_default, allow_substitute, allow_add_exercise, allow_edit_targets, updated_at)
       VALUES (?, 'Barbell', 'Your own coach, in your pocket.', 150, 0, 0, 0, 'custom', 1, 1, 1, ?)
       ON CONFLICT (org_id) DO NOTHING`,
      [row.id, now()]);
    return row.id;
  }

  r.post('/google', rateLimit({ windowMs: 60_000, max: 20 }),
    validate(z.object({ credential: z.string().min(20) })), async (req, res) => {
    const payload = await googleIdentity(req, res);
    if (!payload) return;
    const email = payload.email;

    const existing = await db.q1('SELECT * FROM users WHERE email = ?', [email]);
    if (existing) {
      if (existing.role !== 'CLIENT') {
        // A staff account (trainer/owner) already owns this email -- Google
        // sign-in only ever creates/logs into CLIENT accounts, so this must
        // fail rather than silently cross role boundaries.
        return res.status(409).json({ error: 'This email is registered to a staff account. Sign in from the Gym ecosystem option instead.' });
      }
      if (!payload.verified) return res.status(403).json({ error: GOOGLE_UNVERIFIED });
      if (!existing.active) return res.status(403).json({ error: 'Account disabled' });
      return finishSignIn(db, req, res, existing, { method: 'google' });
    }

    if (!payload.verified && codeRequired()) return res.status(403).json({ error: GOOGLE_UNPROVEN });
    const name = String(payload.name || email.split('@')[0]).slice(0, 80);
    try {
      // Google users never set a password -- a random unusable hash fills
      // the NOT NULL column without anyone knowing (or needing) it. They
      // get back in with Google, or set a real password through Forgot
      // password (the way in from the Android app, where Google refuses
      // to sign in inside an embedded WebView).
      const passwordHash = await hashPassword(crypto.randomUUID() + crypto.randomUUID());
      // F-10: email_verified mirrors Google's own claim -- when Google has
      // confirmed the address (nearly always), issuing this app's own
      // separate verification email would be redundant, not safer.
      const { userId, orgId } = await createIndependentClient({
        email, name, passwordHash, avatar: payload.picture || null, emailVerified: payload.verified,
      });
      await track(db, { orgId, userId, type: 'client_google_registered', data: {} });
      sendIndependentSession(res, 201, { userId, orgId, name, email });
    } catch (e) {
      if (isUniqueViolation(e)) return res.status(409).json({ error: 'Email already registered' });
      throw e;
    }
  });

  // A new Independent client's rows -- user, client and profile -- in one
  // transaction, so a failure part-way never leaves an account that can
  // sign in but has no client to load. Shared by Google and email sign-up
  // so the two can never build a different account.
  async function createIndependentClient({ email, name, passwordHash, avatar = null, emailVerified = false }) {
    const orgId = await ensureIndependentOrg();
    const userId = id('usr');
    const clientId = id('cli');
    await db.tx(async (tx) => {
      await tx.run(
        `INSERT INTO users (id, org_id, email, password_hash, role, name, avatar, active, email_verified, created_at)
         VALUES (?, ?, ?, ?, 'CLIENT', ?, ?, 1, ?, ?)`,
        [userId, orgId, email, passwordHash, name, avatar, emailVerified ? 1 : 0, now()]);
      await tx.run(
        `INSERT INTO clients (id, user_id, org_id, status, goal, created_at)
         VALUES (?, ?, ?, 'ON_TRACK', 'GENERAL', ?)`,
        [clientId, userId, orgId, now()]);
      await tx.run(
        `INSERT INTO client_profiles (client_id, meals_per_day, sleep_target_h, water_target_l) VALUES (?, 5, 8, 3)`,
        [clientId]);
    });
    await syncPrimaryMembership(db, { userId, orgId, role: 'CLIENT' }).catch(() => {});
    return { userId, orgId, clientId };
  }

  function sendIndependentSession(res, status, { userId, orgId, name, email }, { authTime } = {}) {
    const token = signToken({ id: userId, org_id: orgId, role: 'CLIENT', name, email }, { authTime });
    setAuthCookie(res, token);
    res.status(status).json({
      token,
      user: { id: userId, name, email, role: 'CLIENT', orgId, orgName: 'Independent Clients', orgSlug: INDEPENDENT_ORG_SLUG }
    });
  }

  // Email + password sign-up for Independent clients. Google used to be
  // the ONLY way to become one, and Google refuses to sign in inside an
  // embedded WebView -- which is exactly what the Barbell Android app is
  // -- so nobody could create an Independent account in the app at all.
  // Signing back in afterwards is the ordinary POST /auth/login, which
  // already works for every role.
  r.post('/register-independent', rateLimit({ windowMs: 60_000, max: 10 }),
    validate(z.object({
      name: z.string().trim().min(1).max(80),
      email: z.string().trim().email(),
      password: newPasswordSchema(),
      emailCode: z.string().max(12).optional()
    })), provenEmail, async (req, res) => {
    const email = req.body.email.toLowerCase().trim();
    const name = req.body.name;
    const taken = await db.q1('SELECT id FROM users WHERE email = ?', [email]);
    if (taken) {
      return res.status(409).json({
        error: 'An account with this email already exists. Sign in instead, or use Forgot password if you signed up with Google.',
        code: 'EMAIL_TAKEN',
      });
    }
    try {
      const passwordHash = await hashPassword(req.body.password);
      const { userId, orgId } = await createIndependentClient({ email, name, passwordHash });
      await track(db, { orgId, userId, type: 'client_independent_registered', data: {} });
      await confirmEmail(req, { userId, email, name });
      sendIndependentSession(res, 201, { userId, orgId, name, email });
    } catch (e) {
      if (isUniqueViolation(e)) return res.status(409).json({ error: 'An account with this email already exists. Sign in instead.', code: 'EMAIL_TAKEN' });
      throw e;
    }
  });

  // "Train on my own" from the Join your gym screen. A client who signed
  // up through "Create an account" without a gym code is held on that
  // screen until they scan a gym's QR -- with no way out if they never
  // meant to join a gym. This moves such an account into the shared
  // Independent org instead. Scanning a gym's QR later still works: an
  // Independent client brings their whole history into the gym (see
  // enrollment.js's activateClientMembership).
  r.post('/independent', requireAuth, rateLimit({ windowMs: 60_000, max: 10 }), async (req, res) => {
    const user = await db.q1('SELECT id, org_id, role, name, email, active FROM users WHERE id = ?', [req.user.sub]);
    if (!user || !user.active) return res.status(403).json({ error: 'Account disabled' });
    if (user.role !== 'CLIENT') return res.status(403).json({ error: 'Only a client account can train independently.' });
    if (user.org_id) {
      const org = await db.q1('SELECT slug FROM organizations WHERE id = ?', [user.org_id]);
      if (org?.slug === INDEPENDENT_ORG_SLUG) {
        // Already independent (a double tap, or a second device): answer
        // with a fresh session rather than an error.
        return sendIndependentSession(res, 200, { userId: user.id, orgId: user.org_id, name: user.name, email: user.email }, { authTime: carriedAuthTime(req.user) });
      }
      return res.status(409).json({ error: 'You already belong to a gym.' });
    }
    const orgId = await ensureIndependentOrg();
    const existingClient = await db.q1('SELECT id, org_id FROM clients WHERE user_id = ?', [user.id]);
    if (existingClient) return res.status(409).json({ error: 'You already belong to a gym.' });
    const clientId = id('cli');
    const ALREADY_IN_A_GYM = 'already_in_a_gym';
    try {
      await db.tx(async (tx) => {
        // org_id IS NULL in the WHERE: a QR join that lands between the
        // read above and this write keeps its gym rather than being undone.
        const moved = await tx.run('UPDATE users SET org_id = ? WHERE id = ? AND org_id IS NULL', [orgId, user.id]);
        if (!moved.changes) throw new Error(ALREADY_IN_A_GYM);
        await tx.run(
          `INSERT INTO clients (id, user_id, org_id, status, goal, created_at)
           VALUES (?, ?, ?, 'ON_TRACK', 'GENERAL', ?)`,
          [clientId, user.id, orgId, now()]);
        await tx.run(
          `INSERT INTO client_profiles (client_id, meals_per_day, sleep_target_h, water_target_l) VALUES (?, 5, 8, 3)`,
          [clientId]);
      });
    } catch (e) {
      if (e.message === ALREADY_IN_A_GYM || isUniqueViolation(e)) return res.status(409).json({ error: 'You already belong to a gym.' });
      throw e;
    }
    await syncPrimaryMembership(db, { userId: user.id, orgId, role: 'CLIENT' }).catch(() => {});
    await track(db, { orgId, userId: user.id, type: 'client_chose_independent', data: {} }).catch(() => {});
    sendIndependentSession(res, 200, { userId: user.id, orgId, name: user.name, email: user.email }, { authTime: carriedAuthTime(req.user) });
  });

  // Google Sign-In for GYM OWNERS -- the "Enterprise" flow's Google
  // option. Shares the SAME googleClient/GOOGLE_CLIENT_ID as the
  // independent-client route above: a Google OAuth Client ID is not a
  // secret (it's the expected token AUDIENCE, meant to be public --
  // unlike a client secret, which this app never uses at all, see the
  // /google route's own comment on why), so reusing it across both
  // entry points is fine.
  //
  // An EXISTING GYM_OWNER logs straight in via Google -- no password
  // needed, identity is proven by the verified token instead. A
  // brand-new signup creates the org + owner in one call, mirroring
  // /setup-org's own transaction exactly (organizations, users,
  // org_billing_state, gym_memberships), just with Google-verified
  // identity standing in for a password.
  //
  // Deliberately a SEPARATE route from /google above rather than one
  // handler branched by an `intent` parameter: the two outcomes (join
  // the one shared "independent" pseudo-org vs. create a brand new
  // org) are different enough that forcing them through one function
  // would make both harder to read, and a bug in this path can never
  // accidentally reach the independent-client flow's own tested
  // behavior, or vice versa.
  r.post('/google/enterprise', rateLimit({ windowMs: 60_000, max: 20 }),
    validate(z.object({ credential: z.string().min(20), orgName: z.string().min(2).max(80).optional() })), async (req, res) => {
    const payload = await googleIdentity(req, res);
    if (!payload) return;
    const email = payload.email;

    const existing = await db.q1('SELECT * FROM users WHERE email = ?', [email]);
    if (existing) {
      if (existing.role !== 'GYM_OWNER') {
        // A client/trainer/admin account already owns this email --
        // Google sign-in from the Enterprise screen only ever
        // creates/logs into GYM_OWNER accounts, so this must fail
        // rather than silently cross role boundaries (mirrors the
        // /google route's own reverse-direction check).
        return res.status(409).json({ error: 'This email is registered to a different kind of account. Sign in from the right option on the login screen.' });
      }
      if (!payload.verified) return res.status(403).json({ error: GOOGLE_UNVERIFIED });
      if (!existing.active) return res.status(403).json({ error: 'Account disabled' });
      // Google proves the email, not the person at the keyboard: an owner
      // with two-step on still enters a code (A-12).
      return finishSignIn(db, req, res, existing, { method: 'google' });
    }

    // Brand-new gym owner -- creating an org needs a name, which Google
    // never supplies, so the frontend collects it (see SetupOrg.jsx)
    // and sends it alongside the credential. Same opt-in invite gate as
    // /setup-org (SETUP_SECRET) -- checked here too since this is
    // another path to the identical "create a new org" outcome; a
    // deployment that locks one must lock both.
    const setupSecretEnterprise = process.env.SETUP_SECRET || '';
    if (setupSecretEnterprise) {
      const provided = req.headers['x-setup-secret'] || '';
      const providedBuf = Buffer.from(provided, 'utf8');
      const secretBuf = Buffer.from(setupSecretEnterprise, 'utf8');
      const lengthOk = providedBuf.length === secretBuf.length;
      const contentOk = lengthOk && crypto.timingSafeEqual(providedBuf, secretBuf);
      if (!contentOk) return res.status(403).json({ error: 'Setup not available. An invitation is required.' });
    }
    if (!payload.verified && codeRequired()) return res.status(403).json({ error: GOOGLE_UNPROVEN });
    if (!req.body.orgName) return res.status(422).json({ error: 'orgName is required to create a new gym.' });

    const orgId = id('org');
    const userId = id('usr');
    const orgName = req.body.orgName;
    // Same slugify + collision-safe suffix as /setup-org -- see that
    // route's own comment on why .toLowerCase() must cover the WHOLE
    // string, id() suffix included.
    const slug = (orgName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + orgId.slice(-4)).toLowerCase();
    const name = String(payload.name || email.split('@')[0]).slice(0, 80);
    try {
      // Google users never set a password -- see the /google route's
      // own comment on why a random unusable hash is correct here.
      const passwordHash = await hashPassword(crypto.randomUUID() + crypto.randomUUID());
      await db.tx(async (tx) => {
        await tx.run('INSERT INTO organizations (id, name, slug, type, created_at) VALUES (?, ?, ?, ?, ?)', [orgId, orgName, slug, 'gym', now()]);
        await tx.run(
          // F-10: email_verified mirrors Google's claim -- see the
          // /auth/google route's own comment.
          `INSERT INTO users (id, org_id, email, password_hash, role, name, avatar, active, email_verified, created_at)
           VALUES (?, ?, ?, ?, 'GYM_OWNER', ?, ?, 1, ?, ?)`,
          [userId, orgId, email, passwordHash, name, payload.picture || null, payload.verified ? 1 : 0, now()]);
        // Enterprise (gym) signups start in SETUP, exactly like
        // /setup-org's own gym-type branch.
        await tx.run(`INSERT INTO org_billing_state (org_id, status, updated_at) VALUES (?, 'SETUP', ?)`, [orgId, now()]);
      });
      await track(db, { orgId, userId, type: 'org_created_via_google', data: { orgName } });
      await syncPrimaryMembership(db, { userId, orgId, role: 'GYM_OWNER' }).catch(() => {});
      // Through finishSignIn like every other owner sign-in (2026-12-06
      // audit): with GYM_OWNER in MFA_REQUIRED_ROLES the new owner sets two-
      // step up before the first session, instead of getting one without.
      // Otherwise the same 201 and the same user shape as before.
      return finishSignIn(db, req, res, { id: userId, org_id: orgId, role: 'GYM_OWNER', name, email }, { method: 'google', status: 201 });
    } catch (e) {
      if (isUniqueViolation(e)) return res.status(409).json({ error: 'Email already registered' });
      throw e;
    }
  });

  // "Continue with Google" on the Sign in screen: signs an EXISTING
  // account in -- client, trainer or owner -- and never creates one.
  // Without it, anyone who signed up with Google had no way back in from
  // Sign in (they have no password), and a Google-made gym owner could
  // only get in by pretending to set up a new gym. Creating accounts
  // stays with the two routes above, which know which kind to create.
  const GOOGLE_SIGNIN_ROLES = ['CLIENT', 'TRAINER', 'GYM_OWNER'];
  r.post('/google/signin', rateLimit({ windowMs: 60_000, max: 20 }),
    validate(z.object({ credential: z.string().min(20) })), async (req, res) => {
    const payload = await googleIdentity(req, res);
    if (!payload) return;
    const user = await db.q1('SELECT * FROM users WHERE email = ?', [payload.email]);
    if (!user || !GOOGLE_SIGNIN_ROLES.includes(user.role)) {
      // The address is the caller's own, just proven by Google, so saying
      // there is no account for it discloses nothing about anyone else.
      return res.status(404).json({
        error: `There's no Barbell account for ${payload.email} yet. To create one, go back and choose Independent client, or Enterprise for a new gym.`,
        code: 'NO_ACCOUNT',
      });
    }
    if (!payload.verified) return res.status(403).json({ error: GOOGLE_UNVERIFIED });
    if (!user.active) return res.status(403).json({ error: 'Account disabled' });
    return finishSignIn(db, req, res, user, { method: 'google' });
  });

  // Create a new organization + owner (multi-tenant onboarding). This is
  // the backend for the "Enterprise" option on the login screen -- a gym's
  // very first visit, before any account exists.
  //
  // GATE POSTURE (changed): this used to fail-locked in production/staging
  // unless SETUP_SECRET was set (and since it never was, the endpoint was
  // permanently 403 in the deployed app -- effectively disabled). Now that
  // "Enterprise" is a first-class, public entry point on the login screen
  // -- exactly like any SaaS's own "start free trial" -- a fail-locked
  // default defeats the point of self-serve onboarding. The gate is now
  // OPT-IN: set SETUP_SECRET to require the X-Setup-Secret header (for a
  // deployment that wants invite-only onboarding); leave it unset and
  // setup is open to anyone, in every environment. This is a deliberate
  // security-posture change, not an oversight -- flagged to the user.
  const setupSecret = process.env.SETUP_SECRET || '';
  // Only gates when a secret has actually been configured.
  function invited(req, res, next) {
    if (!setupSecret) return next();
    const providedBuf = Buffer.from(req.headers['x-setup-secret'] || '', 'utf8');
    const secretBuf = Buffer.from(setupSecret, 'utf8');
    // timingSafeEqual requires equal-length buffers; compare length first.
    if (providedBuf.length === secretBuf.length && crypto.timingSafeEqual(providedBuf, secretBuf)) return next();
    return res.status(403).json({ error: 'Setup not available. An invitation is required.' });
  }
  r.post('/setup-org', rateLimit({ windowMs: 60_000, max: 10 }),
    validate(z.object({
      orgName: z.string().min(2).max(80),
      ownerName: z.string().min(2).max(80),
      email: z.string().trim().email(),
      password: newPasswordSchema(),
      type: z.enum(['gym', 'independent']).default('gym'),
      // Enterprise signup's optional gym-profile fields (spec: "Gym
      // Contact Number, Country, City, Address"). All optional so
      // /independent's own setup-org call (type: 'independent', no
      // profile form) is completely unaffected.
      contactPhone: z.string().max(30).optional(),
      country: z.string().max(60).optional(),
      city: z.string().max(60).optional(),
      address: z.string().max(300).optional(),
      emailCode: z.string().max(12).optional()
    })), invited, provenEmail, async (req, res) => {
    const { orgName, ownerName, email, password, type } = req.body;
    const orgId = id('org');
    const userId = id('usr');
    // .toLowerCase() applies to the WHOLE string, including the orgId
    // suffix -- id() generates mixed-case nanoid-style ids, so without this
    // the stored slug could contain uppercase letters while /auth/register
    // always lowercases the gym code it's given before looking it up
    // (case-insensitive by design, since a client typing a code shouldn't
    // need to match its exact casing). A slug with real uppercase in it
    // would then never match ANY input a client could type -- gym-code
    // signup silently unusable for that org. Found while reproducing an
    // unrelated report by creating a real test org and hitting exactly
    // this.
    const slug = (orgName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') + '-' + orgId.slice(-4)).toLowerCase();
    try {
      // Hashed before the transaction opens — bcrypt is CPU-bound, no reason
      // to hold a DB connection (Postgres: a pooled one) for it.
      const passwordHash = await hashPassword(password);
      // Was two separate db.run() calls: a failure on the second (e.g. a
      // duplicate email) left the organization row committed with no
      // owner — an orphaned org, unrecoverable except by hand, and its slug
      // permanently unavailable to a retry. Same db.tx() pattern already
      // used for workout completion.
      const { contactPhone, country, city, address } = req.body;
      await db.tx(async (tx) => {
        await tx.run('INSERT INTO organizations (id, name, slug, type, created_at) VALUES (?, ?, ?, ?, ?)',
          [orgId, orgName, slug, type, now()]);
        await tx.run(
          `INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
           VALUES (?, ?, ?, ?, 'GYM_OWNER', ?, 1, ?)`,
          [userId, orgId, email.toLowerCase().trim(), passwordHash, ownerName, now()]);
        // Enterprise (gym) signups start in SETUP -- the dashboard gates
        // most features behind onboarding + a purchased package (see
        // enterprise.js). Independent-client-style orgs (type:
        // 'independent', used only by /auth/google's own org bootstrap,
        // never by this route's own UI) have no such concept and never
        // read this table, so leaving it unset for them is correct.
        if (type === 'gym') {
          await tx.run(`INSERT INTO org_billing_state (org_id, status, updated_at) VALUES (?, 'SETUP', ?)`, [orgId, now()]);
        }
        if (contactPhone || country || city || address) {
          await tx.run(
            `INSERT INTO gym_settings (org_id, contact_email, contact_phone, address, city, country, updated_at) VALUES (?,?,?,?,?,?,?)`,
            [orgId, email.toLowerCase().trim(), contactPhone || null, address || null, city || null, country || null, now()]);
        }
      });
      await track(db, { orgId, userId, type: 'org_created', data: { orgName } });
      await confirmEmail(req, { userId, email: email.toLowerCase().trim(), name: ownerName });
      // Phase 2: mirrors the primary org_id/role relationship just
      // created into gym_memberships too, so multi-gym features (switch-
      // gym, permission checks scoped per-membership) see this owner's
      // home gym from day one, without needing a separate backfill.
      await syncPrimaryMembership(db, { userId, orgId, role: 'GYM_OWNER' }).catch(() => {});
      // See /google/enterprise: a new owner is signed in by finishSignIn.
      const user = { id: userId, org_id: orgId, role: 'GYM_OWNER', name: ownerName, email: email.toLowerCase().trim() };
      return finishSignIn(db, req, res, user, { method: 'password', status: 201 });
    } catch (e) {
      if (isUniqueViolation(e)) return res.status(409).json({ error: 'Email already registered' });
      throw e;
    }
  });

  // ---- password change (authenticated) ----
  // Per ACCOUNT, after sign-in: whoever holds a session (a stolen cookie, an
  // unlocked phone) could otherwise test guesses at the current password
  // here without limit -- each one a full password check (2026-12 security
  // hardening). Ten an hour is far beyond any real use.
  const changePasswordLimit = rateLimit({ windowMs: 60 * 60_000, max: 10, keyFn: (req) => `user:${req.user?.sub || req.ip}` });
  r.post('/change-password', requireAuth, changePasswordLimit, validate(z.object({
    current_password: z.string().min(1),
    new_password: newPasswordSchema()
  })), async (req, res) => {
    const user = await db.q1('SELECT * FROM users WHERE id = ?', [req.user.sub]);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (!(await verifyPassword(req.body.current_password, user.password_hash))) {
      // 403, never 401: the app reads any 401 as an expired session and signs
      // out, so one mistyped password threw the member back to the login page.
      // Recorded: from a stolen session, this is what a takeover tries first.
      void securityEvent(db, SECURITY_EVENT.PASSWORD_CHANGE_REFUSED, { req, userId: user.id, orgId: user.org_id || null });
      return res.status(403).json({ error: 'Current password is incorrect' });
    }
    await storeNewPassword(db, user.id, await hashPassword(req.body.new_password));
    void securityEvent(db, SECURITY_EVENT.PASSWORD_CHANGED, { req, userId: user.id, orgId: user.org_id || null });
    // F-10 / SEC-02 (2026-12 audit): this device stays signed in -- the
    // caller just proved both passwords from an authenticated session --
    // but every OTHER session is signed out: requireAuth refuses tokens
    // issued before users.password_changed_at. So this device gets a fresh
    // token (same gym and role as the one it used) as a cookie -- which is
    // all the web app and the Android app (a WebView on the live site, same
    // cookie) need -- and in the body for any client that sends a Bearer
    // token instead, which must swap it in or be signed out on its next
    // request like every other device.
    // A demo-session token is never re-minted: reissueToken would drop its
    // `demo` claim (and requireAuth would refuse the result anyway).
    if (req.user.demo) return res.json({ ok: true });
    const token = reissueToken(req.user);
    setAuthCookie(res, token);
    res.json({ ok: true, token });
  });

  // ---- Phase 2: multi-gym identity ----
  // A user's SINGLE primary org (users.org_id, still the source of
  // truth for every existing route) is what the JWT's `org` claim
  // normally carries. These two routes are the ADDITIVE layer on top:
  // list every gym this user also has an active membership at, and
  // (only if one genuinely exists -- never a bare client-supplied org
  // id) re-sign a fresh token scoped to it for this session. Switching
  // never mutates users.org_id/role -- it's a per-session context
  // change, not a permanent identity change.
  r.get('/my-gyms', requireAuth, async (req, res) => {
    const memberships = await listUserMemberships(db, req.user.sub);
    res.json({ memberships, currentOrgId: req.user.org || null });
  });

  r.post('/switch-gym', requireAuth, validate(z.object({ orgId: z.string().min(1) })), async (req, res) => {
    const membership = await getActiveMembership(db, { userId: req.user.sub, orgId: req.body.orgId });
    if (!membership) return res.status(403).json({ error: 'You do not have an active membership at that gym' });
    // The token carries the membership's role for that gym (multiGymAccess
    // tests pin this) -- with one exception. gym_memberships.role's CHECK
    // also allows SUPER_ADMIN, and this copied it into the token verbatim:
    // a SUPER_ADMIN membership row (nothing writes one today, but the
    // column allows it) would have minted a platform-admin token scoped to
    // a gym. The platform role comes only from users.role at login, never
    // from a gym's membership row. (2026-12 system audit, SEC-04.)
    if (!TOKEN_ROLES_FROM_MEMBERSHIP.has(membership.role)) {
      return res.status(403).json({ error: 'That membership cannot be used to sign in to this gym' });
    }
    const role = membership.role;
    const user = await db.q1('SELECT * FROM users WHERE id = ?', [req.user.sub]);
    if (!user) return res.status(404).json({ error: 'User not found' });
    // A membership can carry a role that needs two-step sign-in when the
    // account's own role does not (2026-12-06 audit): never mint a session
    // in such a role for an account without it (requireAuth would refuse
    // the token anyway; this says why).
    if (isMfaRequiredForRole(role) && !isEnrolled(user)) {
      return res.status(403).json({ error: 'Two-step sign-in is required to act as owner of that gym. Turn it on first.', code: 'mfa_required' });
    }
    // auth_time carried over: switching gym is not signing in again.
    const token = signToken({ id: user.id, org_id: membership.org_id, role, name: user.name, email: user.email }, { authTime: carriedAuthTime(req.user) });
    setAuthCookie(res, token);
    const org = await db.q1('SELECT id, name, slug FROM organizations WHERE id = ?', [membership.org_id]);
    res.json({ token, user: { id: user.id, name: user.name, email: user.email, role, orgId: membership.org_id, orgName: org?.name || null, orgSlug: org?.slug || null } });
  });

  r.get('/me', requireAuth, async (req, res) => {
    const user = await db.q1(
      `SELECT u.id, u.name, u.email, u.role, u.org_id, u.avatar, u.phone,
              u.terms_accepted_at, u.terms_version,
              o.name AS org_name, o.slug AS org_slug
         FROM users u LEFT JOIN organizations o ON o.id = u.org_id
        WHERE u.id = ?`, [req.user.sub]);
    if (!user) return res.status(404).json({ error: 'User not found' });
    // Demo context, when this is one. Derived from the SERVER-SIDE
    // session requireAuth already resolved and validated (req.demoSession)
    // -- never from anything the client sent, and never stored on the user
    // row. Present so the app shell knows to render the demo banner and
    // the role switcher without having to make a second probe request on
    // every page load; nothing is authorized by these fields.
    // camelCase twins of the org fields: every other auth route (login,
    // register, google, setup-org) answers orgId/orgName/orgSlug, and the
    // app shell reads those -- after a page refresh, which goes through
    // here, the workspace header lost the gym's name and showed
    // "Workspace", and Billing sent no gym name to the payment sheet.
    // The gym's own look (colours, logo URL, display name), or null for no
    // gym / an independent client -- see services/branding.js. On the user
    // so the cached copy paints the right theme before this even answers.
    const branding = await brandingForOrg(db, user.org_id).catch(() => null);
    const body = { user: { ...user, orgId: user.org_id, orgName: user.org_name, orgSlug: user.org_slug, branding } };
    if (req.demoSession) {
      body.demo = {
        persona: req.user.persona || 'OWNER',
        startedAt: req.demoSession.started_at,
        expiresAt: req.demoSession.expires_at,
        remainingMs: req.demoRemainingMs ?? null,
        serverTime: new Date().toISOString(),
      };
    }
    res.json(body);
  });

  // ---- logout (F-05) ----
  // The httpOnly sk_token cookie is, by design, unreadable and
  // unremovable by client-side JS (that's the whole point of httpOnly --
  // an XSS payload can't steal it, but it also can't clear it via
  // document.cookie the way a plain cookie could be). Clearing it is
  // therefore ONLY possible through a server response with a matching
  // Set-Cookie that expires it -- see clearAuthCookie in auth.js -- so
  // this route is what makes browser "log out" genuinely end the
  // session server-side, not just forget local UI state.
  //
  // Deliberately NOT gated behind requireAuth: a caller with an already-
  // expired/invalid/missing token still needs logout to succeed (it's
  // idempotent -- clearing a cookie that's already gone, or was never
  // valid, is harmless) rather than 401ing on the one request whose job
  // is to clean up after exactly that situation. No request body, no
  // DB read or write -- nothing here needs a verified identity.
  const logoutLimit = rateLimit({ windowMs: 60_000, max: 30, keyFn: (req) => req.ip || 'anon' });
  r.post('/logout', logoutLimit, (req, res) => {
    clearAuthCookie(res);
    res.json({ ok: true });
  });

  // ---- email verification ----
  r.post('/verify-email', rateLimit({ windowMs: 60_000, max: 20 }),
    validate(z.object({ token: z.string().min(1) })), async (req, res) => {
    const result = await consumeAccountToken(db, req.body.token, { purpose: 'EMAIL_VERIFY' });
    if (!result.ok) {
      const messages = {
        malformed_token: 'This verification link is invalid.',
        not_found: 'This verification link is invalid or has expired.',
        invalid_secret: 'This verification link is invalid.',
        wrong_purpose: 'This verification link is invalid.',
        already_consumed: 'This verification link has already been used.',
        expired: 'This verification link has expired. Request a new one.',
      };
      return res.status(422).json({ error: messages[result.reason] || 'This verification link is invalid.', reason: result.reason });
    }
    await db.run('UPDATE users SET email_verified = 1 WHERE id = ?', [result.userId]);
    res.json({ ok: true });
  });

  // Requires auth (unlike forgot-password below): this re-issues a
  // verification link for the CALLER's own account, never for an email
  // address supplied in the body -- there is no account-enumeration
  // concern to guard against here the way forgot-password has to.
  const resendVerifyLimit = rateLimit({ windowMs: 60_000, max: 3, keyFn: (req) => req.user?.sub || 'anon' });
  r.post('/resend-verification', requireAuth, resendVerifyLimit, async (req, res) => {
    const user = await db.q1('SELECT id, email, name, email_verified FROM users WHERE id = ?', [req.user.sub]);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (user.email_verified) return res.json({ ok: true, alreadyVerified: true });
    await sendVerificationEmail(db, { userId: user.id, email: user.email, name: user.name });
    res.json({ ok: true });
  });

  // ---- password reset ----
  // ALWAYS a generic response, whether or not the email belongs to a
  // real account -- an attacker must never be able to tell the
  // difference (spec: "generic response that doesn't reveal whether an
  // email exists"). The real work (issuing a token, sending the email)
  // only happens when the account genuinely exists; either way this
  // route answers identically and in roughly the same shape either way.
  const forgotPasswordLimit = rateLimit({ windowMs: 60_000, max: 5, keyFn: (req) => req.ip || 'anon' });
  r.post('/forgot-password', forgotPasswordLimit,
    validate(z.object({ email: z.string().email() })), async (req, res) => {
    const email = req.body.email.toLowerCase().trim();
    const GENERIC = { ok: true, message: 'If an account exists for that email, a password reset link has been sent.' };
    const user = await db.q1('SELECT id, name, org_id FROM users WHERE email = ?', [email]);
    if (!user) return res.json(GENERIC);
    void securityEvent(db, SECURITY_EVENT.PASSWORD_RESET_REQUESTED, { req, userId: user.id, orgId: user.org_id || null });
    try {
      const { payload } = await issueAccountToken(db, { userId: user.id, purpose: 'PASSWORD_RESET' });
      const link = `${config.frontendUrl}/reset-password?token=${encodeURIComponent(payload)}`;
      await sendEmail({
        to: email,
        subject: 'Reset your Barbell password',
        html: `<p>Hi ${escapeHtml(user.name || '')},</p><p>Someone requested a password reset for this account. If this was you, set a new password here:</p><p><a href="${link}">${link}</a></p><p>This link expires in 1 hour. If you didn't request this, you can safely ignore this email -- your password has not been changed.</p>`,
        text: `Hi ${user.name || ''},\n\nSomeone requested a password reset for this account. If this was you, set a new password here:\n${link}\n\nThis link expires in 1 hour. If you didn't request this, you can safely ignore this email -- your password has not been changed.`,
      });
    } catch (e) {
      // Still answer generically -- an email-provider hiccup must never
      // leak "this address exists" via a differently-shaped error, and
      // must never surface provider/infra details to the caller either.
      console.error('[auth] forgot-password email failed (non-fatal):', e?.message || e);
    }
    res.json(GENERIC);
  });

  const resetPasswordLimit = rateLimit({ windowMs: 60_000, max: 10, keyFn: (req) => req.ip || 'anon' });
  r.post('/reset-password', resetPasswordLimit,
    validate(z.object({ token: z.string().min(1), newPassword: newPasswordSchema() })), async (req, res) => {
    const result = await consumeAccountToken(db, req.body.token, { purpose: 'PASSWORD_RESET' });
    if (!result.ok) {
      const messages = {
        malformed_token: 'This reset link is invalid.',
        not_found: 'This reset link is invalid or has expired.',
        invalid_secret: 'This reset link is invalid.',
        wrong_purpose: 'This reset link is invalid.',
        already_consumed: 'This reset link has already been used. Request a new one.',
        expired: 'This reset link has expired. Request a new one.',
      };
      return res.status(422).json({ error: messages[result.reason] || 'This reset link is invalid.', reason: result.reason });
    }
    await storeNewPassword(db, result.userId, await hashPassword(req.body.newPassword));
    // The reset link was opened from the inbox, so the address is proven.
    await db.run('UPDATE users SET email_verified = 1 WHERE id = ?', [result.userId]);
    // A reset is the owner's way out of a sign-in slow-down (A-06): the new
    // password works at once even while someone keeps guessing the old one.
    const resetUser = await db.q1('SELECT email, org_id FROM users WHERE id = ?', [result.userId]);
    if (resetUser?.email) await clearAccountThrottle(resetUser.email);
    void securityEvent(db, SECURITY_EVENT.PASSWORD_RESET, { req, userId: result.userId, orgId: resetUser?.org_id || null });
    // Clears THIS browser's own session cookie, if the reset happened to
    // be performed from an already-logged-in tab -- forces a fresh
    // login with the new password on this device. Every OTHER device is
    // signed out too (SEC-02, 2026-12 audit): storeNewPassword stamps
    // users.password_changed_at and requireAuth refuses any token issued
    // before it. No extra query on the hot path -- the stamp rides on the
    // same cached `active` lookup requireAuth already made (30 s TTL, so
    // another warm instance honours the reset within 30 s). On a database
    // without the column yet, the reset still works and revocation is
    // simply not enforced (the previous behaviour).
    clearAuthCookie(res);
    res.json({ ok: true });
  });

  // ---- Legal consent / Terms & Conditions ----
  // Current required terms version. Bump this value when terms are
  // materially updated — every user who accepted an older version
  // (or has never accepted) will be prompted again.
  const REQUIRED_TERMS_VERSION = '1.0';

  // Returns the user's terms acceptance status.
  r.get('/terms/status', requireAuth, async (req, res) => {
    const user = await db.q1(
      'SELECT terms_accepted_at, terms_version FROM users WHERE id = ?',
      [req.user.sub]);
    if (!user) return res.status(404).json({ error: 'User not found' });
    const accepted = !!user.terms_accepted_at && user.terms_version === REQUIRED_TERMS_VERSION;
    res.json({
      accepted,
      requiredVersion: REQUIRED_TERMS_VERSION,
      acceptedVersion: user.terms_version || null,
      acceptedAt: user.terms_accepted_at || null,
    });
  });

  // Record the user's acceptance of the current terms version.
  r.post('/terms/accept', requireAuth, async (req, res) => {
    const { version } = req.body || {};
    if (version !== REQUIRED_TERMS_VERSION) {
      return res.status(400).json({ error: 'Invalid terms version' });
    }
    await db.run(
      'UPDATE users SET terms_accepted_at = ?, terms_version = ? WHERE id = ?',
      [now(), version, req.user.sub]);
    res.json({ ok: true, acceptedAt: now(), version });
  });

  return r;
}
