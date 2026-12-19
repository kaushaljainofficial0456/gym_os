// ============================================================
// /api/member-invite -- PUBLIC: a member claims the membership their gym
// imported. The person following the link is not signed in.
//
//   GET  /preview?token=   which gym, the member's first name, and (masked)
//                          which email the gym has -- nothing else until the
//                          claim succeeds
//   POST /claim            { token, email, password, emailCode? } -- the
//                          first call emails a 6-digit code (428); the
//                          second, with the code, creates the verified
//                          account, links it to the gym's record and signs in
//   POST /decline          { token } -- "No thanks"; the gym keeps managing
//                          the member, no account is made
//   POST /link             SIGNED IN { token, emailCode? } -- the member
//                          already has a Barbell account: join the gym's
//                          record to it (services/onboarding/linkAccount.js)
//   POST /link-gym         SIGNED IN { orgId, emailCode? } -- the same with
//                          no invite, when the gym's record carries the
//                          account's own email (offered by QR joining)
//
// See services/onboarding/memberInvites.js for the security design.
// ============================================================
import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../validate.js';
import { rateLimit } from '../rateLimit.js';
import { signToken, setAuthCookie, requireAuth, carriedAuthTime } from '../auth.js';
import { proveEmail } from '../services/signupVerification.js';
import {
  findMemberInvite, maskEmail, firstNameOf, markOpened, markCodeRequested, claimMembership, declineInvite,
} from '../services/onboarding/memberInvites.js';
import { linkExistingAccount, linkReasonText, unclaimedByEmail } from '../services/onboarding/linkAccount.js';

const MESSAGES = {
  invalid: 'This link is not valid. Check that you opened the whole link, or ask your gym for a new one.',
  used: 'This membership has already been claimed. Sign in to Barbell to see it.',
  revoked: 'Your gym has sent you a newer link. Use the most recent one.',
  declined: 'You chose not to set up an account with this link. Ask your gym for a new link if you change your mind.',
  expired: 'This link has expired. Ask your gym to send a new one.',
};

export default function memberClaimRoutes(db) {
  const r = Router();
  const limit = rateLimit({ windowMs: 60_000, max: 20, keyFn: (req) => `mclaim:${req.ip || 'anon'}` });
  const prove = proveEmail(db, { always: true });
  const refuse = (res, reason) => res.status(reason === 'invalid' ? 404 : 410).json({ error: MESSAGES[reason] || MESSAGES.invalid, reason });

  r.get('/preview', limit, async (req, res) => {
    const found = await findMemberInvite(db, String(req.query.token || ''));
    if (!found.ok) return refuse(res, found.reason);
    await markOpened(db, found.invite.id);
    const org = await db.q1('SELECT name FROM organizations WHERE id = ?', [found.invite.org_id]);
    res.json({
      gymName: org?.name || 'Your gym',
      firstName: firstNameOf(found.client.display_name),
      emailOnFile: !!found.client.email,
      maskedEmail: maskEmail(found.client.email),
      expiresAt: found.invite.expires_at,
    });
  });

  const claimBody = z.object({
    token: z.string().min(1).max(200),
    email: z.string().trim().toLowerCase().email('Enter a valid email address').max(160),
    password: z.string().min(8, 'Use at least 8 characters').max(200),
    emailCode: z.string().max(12).optional(),
  });
  r.post('/claim', limit, validate(claimBody), async (req, res, next) => {
    const found = await findMemberInvite(db, req.body.token);
    if (!found.ok) return refuse(res, found.reason);
    // The gym has an email for this member: only that address can claim.
    if (found.client.email && found.client.email.toLowerCase() !== req.body.email) {
      return res.status(422).json({ error: `Use the email address your gym has for you (${maskEmail(found.client.email)}). If it has changed, ask the gym to update it and send a new link.`, code: 'EMAIL_MISMATCH' });
    }
    if (!(req.body.emailCode || '').trim()) await markCodeRequested(db, found.invite.id);
    req.claim = found;
    return prove(req, res, next);
  }, async (req, res) => {
    if (!req.emailProven) return res.status(428).json({ error: 'Enter the code from your email.', code: 'EMAIL_CODE_REQUIRED' });
    const { invite, client } = req.claim;
    // Proven now, so saying so reveals nothing the person doesn't know.
    const taken = await db.q1('SELECT id FROM users WHERE email = ?', [req.body.email]);
    if (taken) {
      return res.status(409).json({ code: 'existing_account',
        error: 'This email already has a Barbell account. Sign in to it and link your membership instead: nothing in your account changes.' });
    }
    const out = await claimMembership(db, { invite, client, email: req.body.email, password: req.body.password, ip: req.ip });
    if (!out.ok) {
      if (out.reason === 'email_taken') return res.status(409).json({ code: 'existing_account', error: 'This email already has a Barbell account. Sign in to it and link your membership instead.' });
      return refuse(res, out.reason);
    }
    const user = { id: out.userId, org_id: invite.org_id, role: 'CLIENT', name: client.display_name, email: req.body.email };
    const token = signToken(user);
    setAuthCookie(res, token);
    res.status(201).json({ ok: true, token, user: { id: user.id, name: user.name, email: user.email, role: 'CLIENT', orgId: invite.org_id } });
  });

  /* ───────────── an existing account takes its gym membership ─────────────
     Proof, in this order: (1) signed in as the account (its password or
     Google); (2) control of the email the GYM has for the member -- already
     shown when that is the account's own verified email, otherwise a code
     sent to the gym's address. With no email on file, the gym's single-use
     invite is the proof, as for a new account. Staff accounts are refused
     inside linkExistingAccount, so nobody at the desk can attach a member
     to an account by opening the link themselves. */
  const proveLink = proveEmail(db, { always: true, purpose: 'link' });
  const linkLimit = rateLimit({ windowMs: 60_000, max: 10, keyFn: (req) => `mlink:${req.user?.sub || req.ip || 'anon'}` });
  const sameVerifiedEmail = (me, email) => !!email && !!me?.email && me.email.toLowerCase() === email.toLowerCase() && !!Number(me.email_verified);
  const linked = async (req, res, out, orgId) => {
    if (!out.ok) {
      const status = out.reason === 'used' ? 410 : out.reason === 'merge_conflict' ? 409 : 403;
      return res.status(status).json({ error: linkReasonText(out.reason), reason: out.reason });
    }
    // The account's gym changed: a fresh session says so. auth_time is
    // carried over: linking is not signing in again (as /switch-gym).
    const fresh = await db.q1('SELECT * FROM users WHERE id = ?', [req.user.sub]);
    const token = signToken({ id: fresh.id, org_id: fresh.org_id, role: fresh.role, name: fresh.name, email: fresh.email }, { authTime: carriedAuthTime(req.user) });
    setAuthCookie(res, token);
    res.json({ ok: true, linked: !out.already, memberId: out.clientId, orgId, token });
  };

  r.post('/link', requireAuth, linkLimit, validate(z.object({ token: z.string().min(1).max(200), emailCode: z.string().max(12).optional() })), async (req, res, next) => {
    const found = await findMemberInvite(db, req.body.token);
    if (!found.ok) return refuse(res, found.reason);
    const me = await db.q1('SELECT id, email, email_verified, role FROM users WHERE id = ?', [req.user.sub]);
    if (!me || me.role !== 'CLIENT') return res.status(403).json({ error: linkReasonText('not_member_account'), reason: 'not_member_account' });
    req.claim = found;
    if (!found.client.email || sameVerifiedEmail(me, found.client.email)) { req.emailProven = true; return next(); }
    if (!(req.body.emailCode || '').trim()) await markCodeRequested(db, found.invite.id);
    req.body.email = found.client.email; // the gym's address, never one the caller picks
    return proveLink(req, res, next);
  }, async (req, res) => {
    if (!req.emailProven) return res.status(428).json({ error: 'Enter the code from your email.', code: 'EMAIL_CODE_REQUIRED' });
    const { invite } = req.claim;
    const out = await linkExistingAccount(db, { userId: req.user.sub, orgId: invite.org_id, clientId: invite.client_id, invite, via: `invite:${invite.channel}`, ip: req.ip });
    return linked(req, res, out, invite.org_id);
  });

  r.post('/link-gym', requireAuth, linkLimit, validate(z.object({ orgId: z.string().min(1).max(80), emailCode: z.string().max(12).optional() })), async (req, res, next) => {
    const me = await db.q1('SELECT id, email, email_verified, role FROM users WHERE id = ?', [req.user.sub]);
    if (!me || me.role !== 'CLIENT') return res.status(403).json({ error: linkReasonText('not_member_account'), reason: 'not_member_account' });
    const matches = await unclaimedByEmail(db, req.body.orgId, me.email);
    if (matches.length !== 1) {
      return res.status(404).json({ code: matches.length ? 'ambiguous' : 'no_match',
        error: matches.length ? 'Your gym has more than one member with your email. Ask the front desk to send you your Barbell invite.' : 'Your gym has no membership waiting for this account.' });
    }
    req.match = matches[0];
    if (sameVerifiedEmail(me, me.email)) { req.emailProven = true; return next(); }
    req.body.email = me.email;
    return proveLink(req, res, next);
  }, async (req, res) => {
    if (!req.emailProven) return res.status(428).json({ error: 'Enter the code from your email.', code: 'EMAIL_CODE_REQUIRED' });
    const out = await linkExistingAccount(db, { userId: req.user.sub, orgId: req.body.orgId, clientId: req.match.id, via: 'email_match', ip: req.ip });
    return linked(req, res, out, req.body.orgId);
  });

  r.post('/decline', limit, validate(z.object({ token: z.string().min(1).max(200) })), async (req, res) => {
    const found = await findMemberInvite(db, req.body.token);
    if (!found.ok) return refuse(res, found.reason);
    const ok = await declineInvite(db, { invite: found.invite, ip: req.ip });
    if (!ok) return refuse(res, 'used');
    res.json({ ok: true });
  });

  return r;
}
