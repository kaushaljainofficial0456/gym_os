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
// plus mfa_recovery_codes: ten single-use codes per account, SHA-256
// hashed (each holds 50 random bits, so a fast hash is enough).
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
// ============================================================
import jwt from 'jsonwebtoken';
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes } from 'node:crypto';
import { config } from '../../config.js';
import { id, now } from '../../ids.js';
import { invalidateUserActive, isMissingColumnError } from '../../auth.js';
import { generateTotpSecret, otpauthUrl, verifyTotp, base32Encode } from './totp.js';

export const MFA_ELIGIBLE_ROLES = Object.freeze(['SUPER_ADMIN', 'GYM_OWNER']);
export const PENDING_TTL_MS = 15 * 60_000;
export const CHALLENGE_TTL_SEC = 5 * 60;
export const RECOVERY_CODE_COUNT = 10;
export const FRESH_SESSION_SEC = 15 * 60;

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
      + (required.length ? `; MFA_REQUIRED_ROLES (${required.join(', ')}) is NOT being enforced` : '');
  }
  return { configured: !!k, keySource: k?.source || null, requiredRoles: required, problem };
}

export const mfaConfigured = () => !!encryptionKey();

/** MFA_REQUIRED_ROLES="SUPER_ADMIN,GYM_OWNER" -> the eligible roles named. */
export function mfaRequiredRoles(env = process.env) {
  return String(env.MFA_REQUIRED_ROLES || '').split(',').map((s) => s.trim().toUpperCase())
    .filter((r) => MFA_ELIGIBLE_ROLES.includes(r));
}

/** Must this account set two-step up before it gets a session? Only when
 *  the server can actually store a secret -- otherwise nobody in the role
 *  could sign in at all (logged loudly instead; see mfaConfig().problem). */
export function mustEnrol(user) {
  return !user?.mfa_enabled_at && mfaRequiredRoles().includes(user?.role) && mfaConfigured();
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
  return jwt.sign({ sub: userId, purpose, method }, challengeKey(), { algorithm: 'HS256', expiresIn: CHALLENGE_TTL_SEC });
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
const hashRecovery = (code) => createHash('sha256').update(`barbell-recovery:${normaliseRecovery(code)}`).digest('hex');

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
  const row = await db.q1('SELECT mfa_totp_secret_enc, mfa_enabled_at, mfa_last_step FROM users WHERE id = ?', [userId]);
  if (!row?.mfa_enabled_at || !row.mfa_totp_secret_enc) return { ok: false, reason: 'not_enabled' };
  if (recoveryCode) {
    if (!allowRecovery) return { ok: false, reason: 'wrong_code' };
    const res = await db.run(
      'UPDATE mfa_recovery_codes SET used_at = ? WHERE user_id = ? AND code_hash = ? AND used_at IS NULL',
      [new Date(nowMs).toISOString(), userId, hashRecovery(recoveryCode)]);
    if (res.changes !== 1) return { ok: false, reason: 'wrong_code' };
    return { ok: true, via: 'recovery', recoveryCodesLeft: await recoveryCodesLeft(db, userId) };
  }
  const step = verifyTotp(decrypt(row.mfa_totp_secret_enc), code, { nowMs });
  if (step === null) return { ok: false, reason: 'wrong_code' };
  const res = await db.run(
    'UPDATE users SET mfa_last_step = ? WHERE id = ? AND (mfa_last_step IS NULL OR mfa_last_step < ?)',
    [step, userId, step]);
  if (res.changes !== 1) return { ok: false, reason: 'code_already_used' };
  return { ok: true, via: 'totp' };
}

export async function disableMfa(db, userId) {
  await db.run(
    `UPDATE users SET mfa_totp_secret_enc = NULL, mfa_enabled_at = NULL, mfa_last_step = NULL,
       mfa_pending_secret_enc = NULL, mfa_pending_at = NULL WHERE id = ?`, [userId]);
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
 *  up from an existing session without a password: Google accounts). */
export const sessionIsFresh = (claims, nowMs = Date.now()) =>
  typeof claims?.iat === 'number' && nowMs / 1000 - claims.iat <= FRESH_SESSION_SEC;

// Exposed for tests only.
export const _internals = { hashRecovery, normaliseRecovery, encrypt, decrypt, base32Encode };
