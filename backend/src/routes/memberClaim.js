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
//
// See services/onboarding/memberInvites.js for the security design.
// ============================================================
import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../validate.js';
import { rateLimit } from '../rateLimit.js';
import { signToken, setAuthCookie } from '../auth.js';
import { proveEmail } from '../services/signupVerification.js';
import {
  findMemberInvite, maskEmail, firstNameOf, markOpened, markCodeRequested, claimMembership, declineInvite,
} from '../services/onboarding/memberInvites.js';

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
        error: 'This email already has a Barbell account, so this link cannot be used with it. Your membership is safe with your gym. Ask them to change the email on your gym record to one you have not used on Barbell, then send you a new link.' });
    }
    const out = await claimMembership(db, { invite, client, email: req.body.email, password: req.body.password, ip: req.ip });
    if (!out.ok) {
      if (out.reason === 'email_taken') return res.status(409).json({ code: 'existing_account', error: 'This email already has a Barbell account.' });
      return refuse(res, out.reason);
    }
    const user = { id: out.userId, org_id: invite.org_id, role: 'CLIENT', name: client.display_name, email: req.body.email };
    const token = signToken(user);
    setAuthCookie(res, token);
    res.status(201).json({ ok: true, token, user: { id: user.id, name: user.name, email: user.email, role: 'CLIENT', orgId: invite.org_id } });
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
