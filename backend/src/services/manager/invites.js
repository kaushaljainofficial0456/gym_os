// ============================================================
// ACCOUNT INVITES -- how a member the front desk registered, or a manager
// the owner added, gets into their own account.
//
// No temporary passwords. Nobody at the gym ever knows, types or sends a
// password for someone else. The account is created with a password hash
// that can never verify (a bcrypt hash of 32 random bytes nobody kept), and
// the person receives a single-use link to choose their own.
//
// Same bearer-secret design as services/accountTokens.js:
//   * payload is `<row id>.<random secret>`; only sha256(secret) is stored;
//   * the secret is compared in constant time;
//   * consumption is one atomic conditional UPDATE, so two clicks on the
//     same link have exactly one winner;
//   * issuing a new invite revokes the person's older unused ones, so only
//     the newest link works.
// ============================================================
import crypto from 'node:crypto';
import { id, now } from '../../ids.js';
import { hashPassword } from '../../auth.js';
import { config } from '../../config.js';
import { sendEmail, emailConfigSummary } from '../notifications/emailProvider.js';

const SECRET_BYTES = 32;
export const INVITE_TTL_MS = 7 * 24 * 60 * 60_000; // a week: long enough to reach someone at the desk, short enough to matter

const sha256Hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
function safeEqualHex(a, b) {
  const x = Buffer.from(a, 'hex'); const y = Buffer.from(b, 'hex');
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

/** A password hash nothing can log in with. */
export async function unusablePasswordHash() {
  return hashPassword(crypto.randomBytes(32).toString('base64url'));
}

export async function issueInvite(db, { userId, orgId, kind, createdBy, ttlMs = INVITE_TTL_MS }) {
  if (kind !== 'MEMBER' && kind !== 'MANAGER') throw new Error(`invalid invite kind: ${kind}`);
  await db.run(`UPDATE account_invites SET status = 'REVOKED' WHERE user_id = ? AND status = 'AVAILABLE'`, [userId]);
  const rowId = id('inv8');
  const secret = crypto.randomBytes(SECRET_BYTES).toString('base64url');
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  await db.run(
    `INSERT INTO account_invites (id, user_id, org_id, kind, token_hash, status, expires_at, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, 'AVAILABLE', ?, ?, ?)`,
    [rowId, userId, orgId, kind, sha256Hex(secret), expiresAt, createdBy || null, now()]);
  return { payload: `${rowId}.${secret}`, id: rowId, expiresAt };
}

/** Make every unused link for this person stop working -- when the gym
 *  switches their account off. `q` may be a transaction. */
export async function revokeInvites(q, userId) {
  await q.run(`UPDATE account_invites SET status = 'REVOKED' WHERE user_id = ? AND status = 'AVAILABLE'`, [userId]);
}

function parse(payload) {
  if (typeof payload !== 'string') return null;
  const dot = payload.indexOf('.');
  if (dot <= 0 || dot === payload.length - 1 || payload.length > 200) return null;
  return { id: payload.slice(0, dot), secret: payload.slice(dot + 1) };
}

/** Look an invite up without using it -- for the "set your password" page
 *  to say whose account and which gym. */
export async function previewInvite(db, payload) {
  const p = parse(payload);
  if (!p) return { ok: false, reason: 'malformed' };
  const row = await db.q1('SELECT * FROM account_invites WHERE id = ?', [p.id]);
  if (!row || !safeEqualHex(sha256Hex(p.secret), row.token_hash)) return { ok: false, reason: 'invalid' };
  if (row.status !== 'AVAILABLE') return { ok: false, reason: row.status === 'CONSUMED' ? 'used' : 'revoked' };
  if (row.expires_at < now()) return { ok: false, reason: 'expired' };
  // An account the gym has switched off since the link was sent must not
  // be claimable through it (deactivation also revokes open links; this
  // covers links issued before that rule, and any other path to inactive).
  const user = await db.q1('SELECT active FROM users WHERE id = ?', [row.user_id]);
  if (!user || Number(user.active) !== 1) return { ok: false, reason: 'inactive' };
  return { ok: true, invite: row };
}

/** Use an invite: atomically mark it consumed, then set the password the
 *  person chose. Returns { ok, userId, kind, orgId } or { ok:false, reason }. */
export async function acceptInvite(db, payload, newPassword) {
  const pre = await previewInvite(db, payload);
  if (!pre.ok) return pre;
  const row = pre.invite;
  const nowIso = now();
  const won = await db.run(
    `UPDATE account_invites SET status = 'CONSUMED', consumed_at = ? WHERE id = ? AND status = 'AVAILABLE' AND expires_at >= ?`,
    [nowIso, row.id, nowIso]);
  if (won.changes !== 1) return { ok: false, reason: 'used' };
  // Following the link proves they control the address it was sent to.
  await db.run('UPDATE users SET password_hash = ?, email_verified = 1 WHERE id = ?', [await hashPassword(newPassword), row.user_id]);
  return { ok: true, userId: row.user_id, kind: row.kind, orgId: row.org_id };
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export const inviteLink = (payload) => `${config.frontendUrl}/account/setup?token=${encodeURIComponent(payload)}`;

/**
 * Email the invite. Reports what actually happened: `delivered` is true
 * only when a real provider accepted the message. With no provider
 * configured (local development) the email goes to the mock outbox and
 * this says so -- the UI tells the manager the invite was NOT sent rather
 * than implying it was.
 */
/** Why a setup link must not be emailed, or null. In production a link to
 *  localhost (FRONTEND_URL unset) or over plain http would reach the member
 *  broken or unsafe, so it is refused rather than sent. */
export function inviteLinkProblem(link, nodeEnv = config.nodeEnv) {
  if (nodeEnv !== 'production') return null;
  let u;
  try { u = new URL(link); } catch { return 'FRONTEND_URL is not a valid URL'; }
  if (/^(localhost|127\.0\.0\.1|\[::1\])$/i.test(u.hostname)) return 'FRONTEND_URL is not set for production (links would point to localhost)';
  if (u.protocol !== 'https:') return 'FRONTEND_URL must use https in production';
  return null;
}

/** Why invite email cannot go out from production, or null. Resend's shared
 *  test sender (onboarding@resend.dev) only delivers to the Resend account's
 *  own address, so production needs EMAIL_FROM on a domain verified in
 *  Resend. Says which setting is wrong, never its value or the key. */
export function emailSetupProblem(summary = emailConfigSummary(), nodeEnv = config.nodeEnv, env = process.env) {
  if (nodeEnv !== 'production') return null;
  if (summary.provider !== 'resend') return 'EMAIL_PROVIDER=resend and RESEND_API_KEY are not both set';
  if (!env.EMAIL_FROM) return 'EMAIL_FROM is not set';
  const m = /<([^<>\s]+@[^<>\s]+)>\s*$/.exec(summary.from) || /^\s*([^<>\s]+@[^<>\s]+)\s*$/.exec(summary.from);
  if (!m) return 'EMAIL_FROM is not a valid sender address';
  const domain = m[1].split('@')[1].toLowerCase();
  if (domain === 'resend.dev' || domain.endsWith('.resend.dev')) return 'EMAIL_FROM uses Resend\'s test domain; use a domain verified in Resend';
  return null;
}

const NOT_CONFIGURED = 'The server is not configured to send setup links. Ask the Barbell team.';

export async function sendInviteEmail({ to, name, gymName, kind, payload }) {
  const link = inviteLink(payload);
  const linkProblem = inviteLinkProblem(link) || emailSetupProblem();
  if (linkProblem) {
    console.error(`[invites] setup link not sent: ${linkProblem}`);
    return { attempted: true, delivered: false, provider: null, error: NOT_CONFIGURED };
  }
  const what = kind === 'MANAGER'
    ? `${gymName} has added you as a manager on Barbell.`
    : `Welcome to ${gymName}! Your membership is set up, and your Barbell account is ready for you.`;
  const result = await sendEmail({
    to,
    subject: kind === 'MANAGER' ? `You've been added as a manager at ${gymName}` : `Welcome to ${gymName} -- set up your Barbell account`,
    html: `<p>Hi ${escapeHtml(name)},</p><p>${escapeHtml(what)}</p><p>Choose your password to get started:</p><p><a href="${link}">${link}</a></p><p>This link works once and expires in 7 days. If you weren't expecting this, you can ignore it.</p>`,
    text: `Hi ${name},\n\n${what}\n\nChoose your password to get started:\n${link}\n\nThis link works once and expires in 7 days. If you weren't expecting this, you can ignore it.`,
  }).catch((e) => ({ ok: false, error: String(e?.message || e) }));
  // The provider's own error stays in the server log (it can name the
  // account or the sending domain); the owner gets a plain sentence.
  if (!result?.ok) console.error(`[invites] setup link email failed (${result?.provider || 'no provider'}): ${String(result?.error || 'unknown').slice(0, 200)}`);
  return {
    attempted: true,
    delivered: !!result?.ok && result?.provider && result.provider !== 'mock',
    provider: result?.provider || null,
    error: result?.ok ? null : 'The email could not be sent. Try again in a few minutes, or ask the Barbell team.',
  };
}
