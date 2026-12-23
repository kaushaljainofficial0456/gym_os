// ============================================================
// INVITING AN IMPORTED MEMBER TO CLAIM THEIR MEMBERSHIP.
//
// The link: `<frontend>/claim?token=<row id>.<secret>`, 256-bit secret,
// only sha256(secret) stored, compared in constant time, expires after 14
// days, single use (one conditional UPDATE), and a newer invite revokes the
// member's older ones -- the same design as services/manager/invites.js.
//
// THE LINK ALONE CLAIMS NOTHING. Claiming also needs the 6-digit code
// emailed by services/signupVerification.js, so the claimer proves they own
// an email address; when the gym has an email on file for the member it
// must be THAT address. Knowing a member's name or phone number gets
// nobody anywhere: there is no lookup by either, anywhere in this flow.
//
// A claim links the gym's EXISTING clients row to the new, verified users
// row (clients.user_id was NULL). No second member is ever created: the
// UPDATE only succeeds while user_id IS NULL, inside the same transaction
// that creates the account and consumes the invite.
// ============================================================
import crypto from 'node:crypto';
import { id, now } from '../../ids.js';
import { config } from '../../config.js';
import { hashPassword } from '../../auth.js';
import { sendEmail } from '../notifications/emailProvider.js';
import { syncPrimaryMembership } from '../enterprise/gymMemberships.js';
import { audit } from '../manager/audit.js';
import { attachAccount } from '../access/identity.js';

export const MEMBER_INVITE_TTL_MS = 14 * 24 * 60 * 60_000;
export const CHANNELS = ['email', 'sms', 'whatsapp', 'link', 'qr'];

const sha256Hex = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
function safeEqualHex(a, b) {
  const x = Buffer.from(String(a), 'hex'); const y = Buffer.from(String(b), 'hex');
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
}

export const claimLink = (payload, purpose = 'claim') => `${config.frontendUrl}/claim?token=${encodeURIComponent(payload)}${purpose === 'link' ? '&mode=link' : ''}`;

/** New invite for one member; revokes their older unused ones. */
export async function issueMemberInvite(db, { orgId, clientId, channel, sentTo = null, createdBy, ttlMs = MEMBER_INVITE_TTL_MS, purpose = 'claim' }) {
  if (!['claim', 'link'].includes(purpose)) throw new Error(`invalid purpose ${purpose}`);
  if (!CHANNELS.includes(channel)) throw new Error(`invalid channel ${channel}`);
  await db.run(`UPDATE member_invites SET status = 'REVOKED' WHERE client_id = ? AND org_id = ? AND status = 'AVAILABLE'`, [clientId, orgId]);
  // Sending a fresh invite is the gym asking again: a "no thanks" is lifted.
  await db.run('UPDATE clients SET onboarding_declined_at = NULL WHERE id = ? AND org_id = ?', [clientId, orgId]);
  const rowId = id('minv');
  const secret = crypto.randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + ttlMs).toISOString();
  await db.run(
    `INSERT INTO member_invites (id, org_id, client_id, token_hash, channel, sent_to, delivered, status, expires_at, created_by, created_at, purpose)
     VALUES (?, ?, ?, ?, ?, ?, 0, 'AVAILABLE', ?, ?, ?, ?)`,
    [rowId, orgId, clientId, sha256Hex(secret), channel, sentTo, expiresAt, createdBy || null, now(), purpose]);
  const payload = `${rowId}.${secret}`;
  return { id: rowId, payload, link: claimLink(payload, purpose), expiresAt };
}

function parse(payload) {
  if (typeof payload !== 'string' || payload.length > 200) return null;
  const dot = payload.indexOf('.');
  if (dot <= 0 || dot === payload.length - 1) return null;
  return { id: payload.slice(0, dot), secret: payload.slice(dot + 1) };
}

/** Find an invite by its link without using it. */
export async function findMemberInvite(db, payload) {
  const p = parse(payload);
  if (!p) return { ok: false, reason: 'invalid' };
  const row = await db.q1('SELECT * FROM member_invites WHERE id = ?', [p.id]);
  if (!row || !safeEqualHex(sha256Hex(p.secret), row.token_hash)) return { ok: false, reason: 'invalid' };
  if (row.status === 'CONSUMED') return { ok: false, reason: 'used', invite: row };
  if (row.status === 'REVOKED') return { ok: false, reason: 'revoked', invite: row };
  if (row.status === 'DECLINED') return { ok: false, reason: 'declined', invite: row };
  if (row.expires_at < now()) return { ok: false, reason: 'expired', invite: row };
  const client = await db.q1('SELECT * FROM clients WHERE id = ? AND org_id = ?', [row.client_id, row.org_id]);
  if (!client) return { ok: false, reason: 'invalid' };
  if (client.user_id) return { ok: false, reason: 'used', invite: row };
  return { ok: true, invite: row, client };
}

/**
 * A member the gym added from its list, not on Barbell yet, with this email.
 * A brand-new account for the same person in the same gym would be a second
 * record (the membership stays on the first, out of their sight), so the
 * sign-up paths send them to the gym's invite instead.
 */
export async function unclaimedMemberWithEmail(db, orgId, email) {
  if (!orgId || !email) return null;
  return db.q1(`SELECT id FROM clients WHERE org_id = ? AND user_id IS NULL AND LOWER(email) = ? AND status != 'INACTIVE'`,
    [orgId, String(email).toLowerCase().trim()]);
}
export const ALREADY_ADDED_MESSAGE = 'Your gym has already added you to Barbell. Open the invite link your gym sent you (or ask the front desk for it) to set up your account. Your membership is waiting there.';

/** "riya.sharma@gmail.com" -> "r***a@g***.com": enough to recognise, not to learn. */
export function maskEmail(email) {
  const [local, domain] = String(email || '').split('@');
  if (!domain) return null;
  const dot = domain.lastIndexOf('.');
  const host = dot > 0 ? domain.slice(0, dot) : domain;
  const tld = dot > 0 ? domain.slice(dot) : '';
  const l = local.length <= 2 ? `${local[0]}*` : `${local[0]}***${local[local.length - 1]}`;
  return `${l}@${host[0]}***${tld}`;
}
export const firstNameOf = (n) => String(n || '').trim().split(/\s+/)[0] || '';

/** Marks the invite opened (first view only). */
export const markOpened = (db, inviteId) => db.run('UPDATE member_invites SET opened_at = ? WHERE id = ? AND opened_at IS NULL', [now(), inviteId]);
export const markCodeRequested = (db, inviteId) => db.run('UPDATE member_invites SET code_requested_at = ? WHERE id = ?', [now(), inviteId]);

/**
 * Claim: consume the invite, create the verified account, link it to the
 * gym's member record -- all or nothing. The caller has already proven the
 * email (6-digit code) and checked it against the gym's copy.
 * Returns { ok, userId } or { ok:false, reason }.
 */
export async function claimMembership(db, { invite, client, email, password, ip }) {
  const userId = id('usr');
  const ts = now();
  const passwordHash = await hashPassword(password);
  try {
    await db.tx(async (tx) => {
      const won = await tx.run(
        `UPDATE member_invites SET status = 'CONSUMED', consumed_at = ?, consumed_user_id = NULL
          WHERE id = ? AND status = 'AVAILABLE' AND expires_at >= ?`, [ts, invite.id, ts]);
      if (won.changes !== 1) throw Object.assign(new Error('used'), { reason: 'used' });
      await tx.run(
        `INSERT INTO users (id, org_id, email, password_hash, role, name, phone, active, email_verified, created_at)
         VALUES (?, ?, ?, ?, 'CLIENT', ?, ?, 1, 1, ?)`,
        [userId, invite.org_id, email, passwordHash, client.display_name || firstNameOf(email), client.phone || null, ts]);
      const linked = await tx.run('UPDATE clients SET user_id = ?, onboarding_declined_at = NULL WHERE id = ? AND org_id = ? AND user_id IS NULL',
        [userId, client.id, invite.org_id]);
      if (linked.changes !== 1) throw Object.assign(new Error('used'), { reason: 'used' });
      await attachAccount(tx, { orgId: invite.org_id, clientId: client.id, userId });
      await tx.run('UPDATE member_invites SET consumed_user_id = ? WHERE id = ?', [userId, invite.id]);
      // Every other open link for this member stops working.
      await tx.run(`UPDATE member_invites SET status = 'REVOKED' WHERE client_id = ? AND status = 'AVAILABLE'`, [client.id]);
      await syncPrimaryMembership(tx, { userId, orgId: invite.org_id, role: 'CLIENT' });
      await audit(tx, { orgId: invite.org_id, actor: { id: userId, role: 'CLIENT' }, action: 'member.claimed', entityType: 'member', entityId: client.id, ip,
        after: { inviteId: invite.id, channel: invite.channel, email } });
    }, { orgId: invite.org_id });
  } catch (e) {
    if (e?.reason) return { ok: false, reason: e.reason };
    if (e?.code === '23505' || /UNIQUE constraint|duplicate key/i.test(String(e?.message || ''))) return { ok: false, reason: 'email_taken' };
    throw e;
  }
  return { ok: true, userId };
}

/** The member said no thanks. The gym keeps managing them. */
export async function declineInvite(db, { invite, ip }) {
  const ts = now();
  const won = await db.run(`UPDATE member_invites SET status = 'DECLINED', consumed_at = ? WHERE id = ? AND status = 'AVAILABLE'`, [ts, invite.id]);
  if (won.changes !== 1) return false;
  await db.run('UPDATE clients SET onboarding_declined_at = ? WHERE id = ? AND org_id = ? AND user_id IS NULL', [ts, invite.client_id, invite.org_id]);
  await audit(db, { orgId: invite.org_id, actor: { id: null, role: 'CLIENT' }, action: 'member.invite_declined', entityType: 'member', entityId: invite.client_id, ip }).catch(() => {});
  return true;
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** The words of an invite, the same in an email, an SMS or a WhatsApp message. */
export const inviteMessage = ({ name, gymName, link, purpose = 'claim' }) => purpose === 'link'
  ? `Hi ${firstNameOf(name) || 'there'}, ${gymName} has your membership on Barbell. You already use Barbell: open this link, sign in and confirm to add it to your account (nothing in your account changes). It works once, for 14 days: ${link}`
  :
  `Hi ${firstNameOf(name) || 'there'}, ${gymName} is now on Barbell. Your membership is already there: open this link to see it and set up your account: ${link} (works once, for 14 days).`;

/** Email an invite. `delivered` is true only when a real provider accepted it. */
export async function sendMemberInviteEmail({ to, name, gymName, link, purpose = 'claim' }) {
  const result = await sendEmail(purpose === 'link' ? {
    to,
    subject: `${gymName}: link your membership to your Barbell account`,
    text: `Hi ${firstNameOf(name) || 'there'},\n\n${gymName} runs on Barbell and has your membership there. If you already use Barbell, open this link, sign in to your account, and confirm: your membership, its dates and payments join your account. Nothing in your account is changed or replaced.\n${link}\n\nThe link works once and expires in 14 days. If you don't have a Barbell account, the same link lets you create one.`,
    html: `<p>Hi ${escapeHtml(firstNameOf(name) || 'there')},</p><p>${escapeHtml(gymName)} runs on Barbell and has your membership there. If you already use Barbell, open this link, sign in to your account, and confirm: your membership, its dates and payments join your account. Nothing in your account is changed or replaced.</p><p><a href="${link}">Link my membership</a></p><p>The link works once and expires in 14 days. If you don't have a Barbell account, the same link lets you create one.</p>`,
  } : {
    to,
    subject: `${gymName} is on Barbell -- your membership is waiting`,
    text: `Hi ${firstNameOf(name) || 'there'},\n\n${gymName} now runs on Barbell, and your membership is already set up there.\n\nOpen this link to see your membership and create your account:\n${link}\n\nYou'll confirm your email with a 6-digit code. The link works once and expires in 14 days. If you don't want an account, you can ignore this email or choose "No thanks" on the page -- the gym will keep looking after your membership as before.`,
    html: `<p>Hi ${escapeHtml(firstNameOf(name) || 'there')},</p><p>${escapeHtml(gymName)} now runs on Barbell, and your membership is already set up there.</p><p><a href="${link}">See your membership and create your account</a></p><p>You'll confirm your email with a 6-digit code. The link works once and expires in 14 days. If you don't want an account, ignore this email or choose "No thanks" on the page -- the gym will keep looking after your membership as before.</p>`,
  }).catch((e) => ({ ok: false, error: String(e?.message || e) }));
  return {
    delivered: !!result?.ok && !!result?.provider && result.provider !== 'mock',
    provider: result?.provider || null,
    error: result?.ok ? null : (result?.error || 'Email could not be sent'),
  };
}

/* ───────────────────────── onboarding status ─────────────────────────
   IMPORTED              a gym record, never invited
   INVITATION_SENT       an invite is open and nobody has used it yet
   PENDING_VERIFICATION  the link was opened (or a code asked for), not finished
   ACTIVE                the person has a verified Barbell account
   INVITATION_EXPIRED    the latest invite ran out unused
   DECLINED              the member chose "No thanks"
   Members the desk registered before this feature (a users row whose
   owner never set it up) follow the same rules through account_invites. */
export const ONBOARDING_STATUSES = ['IMPORTED', 'INVITATION_SENT', 'PENDING_VERIFICATION', 'ACTIVE', 'INVITATION_EXPIRED', 'DECLINED'];

export function onboardingStatus({ hasUser, verified, declinedAt, invite, legacyInvite }, nowIso = now()) {
  if (hasUser) {
    if (verified) return 'ACTIVE';
    const li = legacyInvite;
    if (li?.status === 'AVAILABLE') return li.expires_at < nowIso ? 'INVITATION_EXPIRED' : 'INVITATION_SENT';
    return li ? 'INVITATION_EXPIRED' : 'IMPORTED';
  }
  if (declinedAt || invite?.status === 'DECLINED') return 'DECLINED';
  if (!invite || invite.status === 'REVOKED') return invite ? 'INVITATION_EXPIRED' : 'IMPORTED';
  if (invite.status === 'AVAILABLE') {
    if (invite.expires_at < nowIso) return 'INVITATION_EXPIRED';
    return invite.opened_at || invite.code_requested_at ? 'PENDING_VERIFICATION' : 'INVITATION_SENT';
  }
  return 'IMPORTED';
}
