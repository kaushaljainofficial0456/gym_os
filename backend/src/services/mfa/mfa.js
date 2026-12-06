// ============================================================
// TWO-STEP SIGN-IN (TOTP) -- A-12, 2026-12 security hardening.
//
// Who: SUPER_ADMIN (the whole platform) and GYM_OWNER (payouts, refunds,
// every member's data). Opt-in; MFA_REQUIRED_ROLES makes it compulsory for
// the roles it names (e.g. "SUPER_ADMIN"), and it is empty by default, so
// deploying this changes nobody's sign-in until someone opts in or that
// variable is set.
//
// What is stored (users table):
//   mfa_totp_secret_enc     the authenticator secret, AES-256-GCM encrypted
//   mfa_enabled_at          when it was switched on (NULL = off)
//   mfa_last_step           the last 30-second step accepted: a code is
//                           refused if its step is not newer (no replay)
//   mfa_pending_secret_enc  a secret being set up, not yet confirmed
//   mfa_pending_at          ... and when (15 minutes to confirm)
//   mfa_failed_attempts     wrong codes in a row (any instance, any device)
//   mfa_locked_until        no code is checked before this time
// plus mfa_recovery_codes: ten single-use codes per account, each stored as
// HMAC-SHA256(key, random salt + code), the key derived from
// MFA_SECRET_KEY. A code holds 50 random bits: a plain or unsalted hash
// (the first version) could be reversed for every account at once with
// about a day of GPU time from a leaked database (ASVS 2.6.2). With a
// per-code salt and a key that is not in the database, a leaked table is
// useless on its own.
//
// LOCKOUT (2026-12-06 audit). The route limit (6 codes / 15 min / account)
// is counted per server instance until Upstash is connected. The database
// counter is not: after 10 wrong codes in a row the account accepts no code
// for 15 minutes, doubling with each further miss (cap 24 h). A correct
// code, a password change or an administrator reset clears it.
//
// KEY. MFA_SECRET_KEY (32+ characters) encrypts the secrets. In production
// and staging there is no fallback: without it nobody can set two-step up,
// and an account that already has it cannot finish signing in (fail
// closed; System Health says why). Locally it is derived from JWT_SECRET.
// It is its own variable on purpose (SEC-11): rotating JWT_SECRET must not
// make every authenticator unreadable.
//
// CHALLENGE TOKENS. After the password (or Google) step, an account with
// two-step on gets a five-minute challenge token instead of a session. It
// is signed with a key DERIVED from JWT_SECRET for this one purpose, so it
// is not a session token: requireAuth's signature check refuses it.
//
// REQUIRED ROLES fail closed (2026-12-06 audit): an account whose role is in
// MFA_REQUIRED_ROLES gets no session without two-step, ever. If the server
// cannot store secrets (MFA_SECRET_KEY missing), such an account cannot sign
// in at all until the key is set; it used to be let in on the password.
// ============================================================
import jwt from 'jsonwebtoken';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { config } from '../../config.js';
import { id, now } from '../../ids.js';
import { invalidateUserActive, isMissingColumnError } from '../../auth.js';
import { generateTotpSecret, otpauthUrl, verifyTotp, base32Encode } from './totp.js';
import { MFA_ELIGIBLE_ROLES, mfaRequiredRoles } from './policy.js';

export { MFA_ELIGIBLE_ROLES, mfaRequiredRoles };
export const PENDING_TTL_MS = 15 * 60_000;
export const CHALLENGE_TTL_SEC = 5 * 60;
export const RECOVERY_CODE_COUNT = 10;
export const FRESH_SESSION_SEC = 15 * 60;
export const LOCK_AFTER_FAILURES = 10;
export const LOCK_BASE_MS = 15 * 60_000;
export const LOCK_MAX_MS = 24 * 60 * 60_000;

const deployed = () => config.nodeEnv === 'production' || config.nodeEnv === 'staging';

export class MfaNotConfiguredError extends Error {
  constructor() {
    super('Two-step sign-in is not available on this server yet.');
    this.status = 503;
    this.code = 'mfa_not_configured';
  }
}

/** { key, source } or null when this server cannot encrypt secrets. */
function encryptionKey(env = process.env) {
  const explicit = env.MFA_SECRET_KEY;
  if (explicit && explicit.length >= 32) return { key: createHash('sha256').update(explicit).digest(), source: 'MFA_SECRET_KEY' };
  if (deployed()) return null;
  return { key: createHash('sha256').update(`mfa-dev:${config.jwtSecret}`).digest(), source: 'development' };
}

/** What System Health shows. Names variables, never values. */
export function mfaConfig(env = process.env) {
  const k = encryptionKey(env);
  const required = mfaRequiredRoles(env);
  let problem = null;
  if (!k) {
    problem = (env.MFA_SECRET_KEY ? 'MFA_SECRET_KEY is shorter than 32 characters' : 'MFA_SECRET_KEY is not set')
      + (required.length ? `; accounts in MFA_REQUIRED_ROLES (${required.join(', ')}) cannot sign in until it is set` : '');
  }
  return { configured: !!k, keySource: k?.source || null, requiredRoles: required, problem };
}

export const mfaConfigured = () => !!encryptionKey();

/** Must this account set two-step up before it gets a session? Whether or
 *  not the server can store a secret right now: finishSignIn refuses the
 *  sign-in (503) when it cannot, rather than letting a required account
 *  in on its password alone (fail closed; mfaConfig().problem says why). */
export function mustEnrol(user) {
  return !user?.mfa_enabled_at && mfaRequiredRoles().includes(user?.role);
}

export const isEnrolled = (user) => !!user?.mfa_enabled_at;
export const isEligible = (user) => MFA_ELIGIBLE_ROLES.includes(user?.role);

function encrypt(plaintext) {
  const k = encryptionKey();
  if (!k) throw new MfaNotConfiguredError();
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', k.key, iv);
  const enc = Buffer.concat([c.update(String(plaintext), 'utf8'), c.final()]);
  return `m1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${enc.toString('base64')}`;
}

function decrypt(stored) {
  const k = encryptionKey();
  if (!k) throw new MfaNotConfiguredError();
  const [v, iv, tag, data] = String(stored || '').split(':');
  if (v !== 'm1' || !data) throw new Error('unreadable two-step secret');
  const d = createDecipheriv('aes-256-gcm', k.key, Buffer.from(iv, 'base64'));
  d.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(data, 'base64')), d.final()]).toString('utf8');
}

// ---------------- challenge tokens ----------------
const challengeKey = () => createHmac('sha256', config.jwtSecret).update('barbell:mfa-challenge:v1').digest();

/** purpose: 'mfa' (enter a code) or 'mfa-enrol' (set two-step up first). */
export function signChallenge({ userId, purpose, method }) {
  return jwt.sign({ sub: userId, purpose, method, iat_ms: Date.now() }, challengeKey(), { algorithm: 'HS256', expiresIn: CHALLENGE_TTL_SEC });
}

export function verifyChallenge(token, purpose) {
  try {
    const c = jwt.verify(String(token || ''), challengeKey(), { algorithms: ['HS256'] });
    return c.purpose === purpose && c.sub ? c : null;
  } catch {
    return null;
  }
}

// ---------------- recovery codes ----------------
const RECOVERY_ALPHABET = 'abcdefghijkmnpqrstuvwxyz23456789';   // no l/o/0/1 to misread
const normaliseRecovery = (code) => String(code || '').toLowerCase().replace(/[^a-z0-9]/g, '');
/** The first version's format (unsalted SHA-256). Still READ, so a code
 *  stored before the 2026-12-06 audit keeps working; never written. */
const legacyHashRecovery = (code) => createHash('sha256').update(`barbell-recovery:${normaliseRecovery(code)}`).digest('hex');
function recoveryKey() {
  const k = encryptionKey();
  if (!k) throw new MfaNotConfiguredError();
  return createHmac('sha256', k.key).update('barbell:recovery-code:v2').digest();
}
const macRecovery = (key, salt, code) => createHmac('sha256', key).update(salt).update(normaliseRecovery(code)).digest();
/** 'r2:<salt>:<mac>': a random 16-byte salt per code, keyed HMAC. */
function hashRecovery(code) {
  const salt = randomBytes(16);
  return `r2:${salt.toString('base64')}:${macRecovery(recoveryKey(), salt, code).toString('base64')}`;
}
function recoveryMatches(stored, code, key) {
  const s = String(stored || '');
  if (s.startsWith('r2:')) {
    const [, salt, mac] = s.split(':');
    const want = Buffer.from(mac || '', 'base64');
    const got = macRecovery(key, Buffer.from(salt || '', 'base64'), code);
    return want.length === got.length && timingSafeEqual(want, got);
  }
  const want = Buffer.from(s, 'utf8');
  const got = Buffer.from(legacyHashRecovery(code), 'utf8');
  return want.length === got.length && timingSafeEqual(want, got);
}

function newRecoveryCode() {
  const bytes = randomBytes(10);
  let s = '';
  for (const b of bytes) s += RECOVERY_ALPHABET[b & 31];
  return `${s.slice(0, 5)}-${s.slice(5)}`;
}

async function replaceRecoveryCodes(db, userId) {
  const codes = Array.from({ length: RECOVERY_CODE_COUNT }, newRecoveryCode);
  await db.run('DELETE FROM mfa_recovery_codes WHERE user_id = ?', [userId]);
  const at = now();
  for (const code of codes) {
    await db.run('INSERT INTO mfa_recovery_codes (id, user_id, code_hash, created_at) VALUES (?, ?, ?, ?)',
      [id('mrc'), userId, hashRecovery(code), at]);
  }
  return codes;
}

export async function recoveryCodesLeft(db, userId) {
  const row = await db.q1('SELECT COUNT(*) AS n FROM mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL', [userId]);
  return Number(row?.n || 0);
}

// ---------------- the account's state ----------------
export async function mfaStatus(db, user) {
  const enabled = isEnrolled(user);
  return {
    enabled,
    enabledAt: user?.mfa_enabled_at || null,
    recoveryCodesLeft: enabled ? await recoveryCodesLeft(db, user.id) : 0,
    eligible: isEligible(user),
    required: mfaRequiredRoles().includes(user?.role),
    available: mfaConfigured(),
  };
}

/** Step 1 of setting up: a new secret, held as pending until confirmed. */
export async function startSetup(db, user) {
  const secret = generateTotpSecret();
  await db.run('UPDATE users SET mfa_pending_secret_enc = ?, mfa_pending_at = ? WHERE id = ?', [encrypt(secret), now(), user.id]);
  return { secret, otpauthUrl: otpauthUrl({ secret, account: user.email }), account: user.email, issuer: 'Barbell' };
}

/** Step 2: the first code from the app proves it was added. Returns
 *  { ok: true, recoveryCodes } or { ok: false, reason }. */
export async function confirmSetup(db, userId, code, { nowMs = Date.now() } = {}) {
  const row = await db.q1('SELECT mfa_pending_secret_enc, mfa_pending_at, mfa_enabled_at FROM users WHERE id = ?', [userId]);
  if (!row) return { ok: false, reason: 'no_account' };
  if (row.mfa_enabled_at) return { ok: false, reason: 'already_enabled' };
  if (!row.mfa_pending_secret_enc || !row.mfa_pending_at || nowMs - Date.parse(row.mfa_pending_at) > PENDING_TTL_MS) {
    return { ok: false, reason: 'setup_expired' };
  }
  const secret = decrypt(row.mfa_pending_secret_enc);
  const step = verifyTotp(secret, code, { nowMs });
  if (step === null) return { ok: false, reason: 'wrong_code' };
  const res = await db.run(
    `UPDATE users SET mfa_totp_secret_enc = ?, mfa_enabled_at = ?, mfa_last_step = ?, mfa_pending_secret_enc = NULL, mfa_pending_at = NULL
      WHERE id = ? AND mfa_enabled_at IS NULL`,
    [row.mfa_pending_secret_enc, new Date(nowMs).toISOString(), step, userId]);
  if (res.changes !== 1) return { ok: false, reason: 'already_enabled' };
  return { ok: true, recoveryCodes: await replaceRecoveryCodes(db, userId) };
}

/**
 * The second step at sign-in (or before disabling / new recovery codes).
 * A TOTP code is accepted once: its step must be newer than the last one
 * accepted, claimed with a conditional UPDATE so two requests racing with
 * the same code cannot both win. A recovery code is spent the same way.
 * Returns { ok: true, via: 'totp'|'recovery', recoveryCodesLeft? } or
 * { ok: false, reason }.
 */
export async function checkSecondFactor(db, userId, { code, recoveryCode } = {}, { nowMs = Date.now(), allowRecovery = true } = {}) {
  const row = await db.q1(
    'SELECT mfa_totp_secret_enc, mfa_enabled_at, mfa_last_step, mfa_failed_attempts, mfa_locked_until FROM users WHERE id = ?', [userId]);
  if (!row?.mfa_enabled_at || !row.mfa_totp_secret_enc) return { ok: false, reason: 'not_enabled' };
  // Locked: no code is even looked at, the right one included, so a guess
  // made during the lock teaches nothing.
  const lockedUntil = row.mfa_locked_until ? Date.parse(row.mfa_locked_until) : NaN;
  if (Number.isFinite(lockedUntil) && lockedUntil > nowMs) {
    return { ok: false, reason: 'locked', retryAfterSec: Math.ceil((lockedUntil - nowMs) / 1000) };
  }
  const result = recoveryCode
    ? await spendRecoveryCode(db, userId, recoveryCode, { nowMs, allowRecovery })
    : await acceptTotp(db, userId, row, code, { nowMs });
  if (result.ok) {
    if (Number(row.mfa_failed_attempts || 0) > 0 || row.mfa_locked_until) {
      await db.run('UPDATE users SET mfa_failed_attempts = 0, mfa_locked_until = NULL WHERE id = ?', [userId]);
    }
    return result;
  }
  return { ...result, ...(await recordFailure(db, userId, nowMs)) };
}

async function acceptTotp(db, userId, row, code, { nowMs }) {
  const step = verifyTotp(decrypt(row.mfa_totp_secret_enc), code, { nowMs });
  if (step === null) return { ok: false, reason: 'wrong_code' };
  const res = await db.run(
    'UPDATE users SET mfa_last_step = ? WHERE id = ? AND (mfa_last_step IS NULL OR mfa_last_step < ?)',
    [step, userId, step]);
  if (res.changes !== 1) return { ok: false, reason: 'code_already_used' };
  return { ok: true, via: 'totp' };
}

/** A recovery code is found by trying the account's unused ones (at most
 *  ten; each has its own salt), then claimed by id with a conditional
 *  UPDATE so two requests racing with the same code cannot both win. */
async function spendRecoveryCode(db, userId, recoveryCode, { nowMs, allowRecovery }) {
  if (!allowRecovery) return { ok: false, reason: 'wrong_code' };
  const key = recoveryKey();
  const unused = await db.q('SELECT id, code_hash FROM mfa_recovery_codes WHERE user_id = ? AND used_at IS NULL', [userId]);
  let match = null;
  for (const r of unused) if (recoveryMatches(r.code_hash, recoveryCode, key) && !match) match = r;
  if (!match) return { ok: false, reason: 'wrong_code' };
  const res = await db.run('UPDATE mfa_recovery_codes SET used_at = ? WHERE id = ? AND used_at IS NULL',
    [new Date(nowMs).toISOString(), match.id]);
  if (res.changes !== 1) return { ok: false, reason: 'wrong_code' };
  return { ok: true, via: 'recovery', recoveryCodesLeft: await recoveryCodesLeft(db, userId) };
}

/** One more wrong code. Atomic increment (any instance); from the tenth in a
 *  row the account is locked: 15 min, doubling per further miss, cap 24 h. */
async function recordFailure(db, userId, nowMs) {
  await db.run('UPDATE users SET mfa_failed_attempts = COALESCE(mfa_failed_attempts, 0) + 1 WHERE id = ?', [userId]);
  const n = Number((await db.q1('SELECT mfa_failed_attempts FROM users WHERE id = ?', [userId]))?.mfa_failed_attempts || 0);
  if (n < LOCK_AFTER_FAILURES) return { failures: n };
  const ms = Math.min(LOCK_MAX_MS, LOCK_BASE_MS * 2 ** Math.min(n - LOCK_AFTER_FAILURES, 10));
  await db.run('UPDATE users SET mfa_locked_until = ? WHERE id = ?', [new Date(nowMs + ms).toISOString(), userId]);
  return { failures: n, lockedNow: true, retryAfterSec: Math.ceil(ms / 1000) };
}

/** A password change (or reset) ends a lock: whoever was guessing had the
 *  old password, and the owner must be able to get back in at once. */
export async function clearMfaLock(db, userId) {
  try {
    await db.run('UPDATE users SET mfa_failed_attempts = 0, mfa_locked_until = NULL WHERE id = ?', [userId]);
  } catch (e) {
    if (!isMissingColumnError(e)) throw e;
  }
}

export async function disableMfa(db, userId) {
  await db.run(
    `UPDATE users SET mfa_totp_secret_enc = NULL, mfa_enabled_at = NULL, mfa_last_step = NULL,
       mfa_pending_secret_enc = NULL, mfa_pending_at = NULL, mfa_failed_attempts = 0, mfa_locked_until = NULL WHERE id = ?`, [userId]);
  await db.run('DELETE FROM mfa_recovery_codes WHERE user_id = ?', [userId]);
}

export async function regenerateRecoveryCodes(db, userId) {
  return replaceRecoveryCodes(db, userId);
}

/**
 * Signs out every OTHER device: the same stamp a password change sets
 * (users.password_changed_at, read by requireAuth -- SEC-02). The caller
 * re-issues this device's token afterwards. On a database without the
 * column (migration A-05 not applied) this does nothing, as before.
 */
export async function revokeOtherSessions(db, userId) {
  try {
    await db.run('UPDATE users SET password_changed_at = ? WHERE id = ?', [now(), userId]);
  } catch (e) {
    if (!isMissingColumnError(e)) throw e;
  }
  invalidateUserActive(userId);
}

/** Proof the person at the keyboard just signed in (for setting two-step
 *  up from an existing session without a password: Google accounts).
 *  `auth_time` is when the password or Google was last actually checked;
 *  it is copied, never refreshed, when a token is re-signed (switch gym,
 *  change password, joining a gym). It used to be `iat`, which every
 *  re-sign renews: a stolen session could call POST /auth/switch-gym, look
 *  "fresh", and bind the thief's phone to the account without the password
 *  (2026-12-06 audit). A token without `auth_time` is never fresh. */
export const sessionIsFresh = (claims, nowMs = Date.now()) =>
  typeof claims?.auth_time === 'number' && claims.auth_time > 0 && nowMs / 1000 - claims.auth_time <= FRESH_SESSION_SEC;

// Exposed for tests only.
export const _internals = { hashRecovery, legacyHashRecovery, recoveryMatches, normaliseRecovery, encrypt, decrypt, base32Encode };
