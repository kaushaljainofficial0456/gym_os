// ============================================================
// PROOF THAT A SIGN-UP EMAIL BELONGS TO THE PERSON SIGNING UP.
// No account row is written by a self sign-up route until this passes.
//
//   1. The domain can receive mail (MX records) and is not a
//      throwaway-inbox service. This rejects typos and made-up domains;
//      it CANNOT tell whether a particular mailbox exists.
//   2. A 6-digit code is emailed and must come back with the sign-up.
//      Only this proves ownership.
//
// email_otps holds one row per address: an HMAC of the code (never the
// code), its expiry, the wrong-guess count and the send history. A new
// code overwrites the old one, and a used code is marked consumed. All
// three limits are enforced in single SQL statements, so parallel
// requests cannot slip past them on any number of server instances.
//
// In production and staging the code is ALWAYS required, and a missing
// Resend setup is a 503 -- never a silent sign-up and never a pretend
// send. In development it is required when Resend is configured, or
// with REQUIRE_EMAIL_CODE=true (the mock provider then holds the mail).
// ============================================================

import crypto from 'node:crypto';
import dns from 'node:dns/promises';
import { config } from '../config.js';
import { sendEmail, emailConfigSummary } from './notifications/emailProvider.js';

export const CODE_TTL_MS = 10 * 60_000;
export const RESEND_COOLDOWN_S = 60;
export const MAX_ATTEMPTS = 5;
export const MAX_SENDS_PER_HOUR = 5;

const DISPOSABLE = new Set([
  '10minutemail.com', '10minutemail.net', '20minutemail.com', '33mail.com', 'anonaddy.me',
  'burnermail.io', 'byom.de', 'discard.email', 'discardmail.com', 'dispostable.com',
  'dropmail.me', 'emailfake.com', 'emailondeck.com', 'fakeinbox.com', 'fakemail.net',
  'getairmail.com', 'getnada.com', 'grr.la', 'guerrillamail.biz', 'guerrillamail.com',
  'guerrillamail.de', 'guerrillamail.info', 'guerrillamail.net', 'guerrillamail.org',
  'harakirimail.com', 'inboxbear.com', 'inboxkitten.com', 'jetable.org', 'mail-temp.com',
  'mail.tm', 'mailcatch.com', 'maildrop.cc', 'mailexpire.com', 'mailinator.com',
  'mailinator.net', 'mailnesia.com', 'mailpoof.com', 'mailsac.com', 'mintemail.com',
  'moakt.com', 'mohmal.com', 'mytemp.email', 'mytrashmail.com', 'nada.email',
  'sharklasers.com', 'spam4.me', 'spambog.com', 'spamgourmet.com', 'temp-mail.io',
  'temp-mail.org', 'tempail.com', 'tempinbox.com', 'tempmail.com', 'tempmail.net',
  'tempmail.plus', 'tempmailo.com', 'tempr.email', 'throwawaymail.com', 'trash-mail.com',
  'trashmail.com', 'trashmail.de', 'trashmail.net', 'wegwerfmail.de', 'yopmail.com',
  'yopmail.fr', 'yopmail.net',
]);

// A listed domain or any subdomain of one.
function isDisposable(domain) {
  const parts = domain.split('.');
  return parts.some((_, i) => DISPOSABLE.has(parts.slice(i).join('.')));
}

const isDeployed = () => config.nodeEnv === 'production' || config.nodeEnv === 'staging';

// Read per call, not at import, so a test can switch them. Neither switch
// can turn a check OFF in production or staging.
export function domainCheckOn() {
  return isDeployed() || process.env.EMAIL_DOMAIN_CHECK === 'on';
}

export function codeRequired() {
  return isDeployed() || process.env.REQUIRE_EMAIL_CODE === 'true' || emailConfigSummary().requested === 'resend';
}

// What still has to be set before a real code can be sent. Empty in
// development with the mock provider, which holds the mail in memory.
function missingEmailConfig() {
  const { provider, requested } = emailConfigSummary();
  if (!isDeployed() && requested !== 'resend') return [];
  const missing = [];
  if (requested !== 'resend') missing.push('EMAIL_PROVIDER=resend');
  if (provider !== 'resend' && !process.env.RESEND_API_KEY) missing.push('RESEND_API_KEY');
  if (!process.env.EMAIL_FROM) missing.push('EMAIL_FROM');
  return missing;
}

// Node's default DNS timeout can hold a sign-up for most of a minute.
const resolver = new dns.Resolver({ timeout: 3000, tries: 2 });
const mxLookup = (domain) => resolver.resolveMx(domain);

// False only when DNS says for certain that the domain takes no mail. A
// resolver timeout or outage lets the address through to the code, which
// is the check that counts.
export async function domainAcceptsMail(domain, resolveMx = mxLookup) {
  if (isDisposable(domain)) return false;
  try {
    const records = await resolveMx(domain);
    // "." or "" is RFC 7505's null MX: the domain says it takes no mail.
    return records.some((r) => r.exchange && r.exchange !== '.');
  } catch (e) {
    return !['ENOTFOUND', 'ENODATA', 'EBADNAME'].includes(e.code);
  }
}

const UNDELIVERABLE = {
  error: 'That email address cannot receive mail. Check the spelling, and don\'t use a temporary inbox.',
  code: 'EMAIL_UNDELIVERABLE',
};

// For routes where STAFF type someone else's address: no code (the owner
// of the address is not at the keyboard), but no dead addresses either.
export async function requireDeliverableEmail(req, res, next) {
  const email = typeof req.body?.email === 'string' ? req.body.email.toLowerCase().trim() : '';
  if (email.includes('@') && domainCheckOn() && !(await domainAcceptsMail(email.split('@').pop()))) {
    return res.status(422).json(UNDELIVERABLE);
  }
  return next();
}

const hashCode = (email, code) => crypto.createHmac('sha256', config.jwtSecret).update(`email-otp:${email}:${code}`).digest('hex');
const iso = (ms) => new Date(ms).toISOString();

// Stores a fresh code for the address, replacing any earlier one. Returns
// the code, or null when the cooldown or hourly cap refuses a new one.
export async function issueCode(db, email) {
  const nowMs = Date.now();
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const cooled = iso(nowMs - RESEND_COOLDOWN_S * 1000);
  const windowOver = iso(nowMs - 60 * 60_000);
  await db.run('DELETE FROM email_otps WHERE window_started_at < ? AND email <> ?', [iso(nowMs - 24 * 60 * 60_000), email]);
  const res = await db.run(
    `INSERT INTO email_otps (email, code_hash, expires_at, attempts, consumed_at, last_sent_at, window_started_at, send_count)
     VALUES (?, ?, ?, 0, NULL, ?, ?, 1)
     ON CONFLICT (email) DO UPDATE SET
       code_hash = excluded.code_hash, expires_at = excluded.expires_at, attempts = 0, consumed_at = NULL,
       last_sent_at = excluded.last_sent_at,
       send_count = CASE WHEN email_otps.window_started_at <= ? THEN 1 ELSE email_otps.send_count + 1 END,
       window_started_at = CASE WHEN email_otps.window_started_at <= ? THEN excluded.window_started_at ELSE email_otps.window_started_at END
     WHERE email_otps.last_sent_at <= ? AND (email_otps.window_started_at <= ? OR email_otps.send_count < ${MAX_SENDS_PER_HOUR})`,
    [email, hashCode(email, code), iso(nowMs + CODE_TTL_MS), iso(nowMs), iso(nowMs), windowOver, windowOver, cooled, windowOver]);
  return res.changes ? code : null;
}

// Spends one attempt, then consumes the code if it matches.
export async function checkCode(db, email, given) {
  const spent = await db.run(
    `UPDATE email_otps SET attempts = attempts + 1
      WHERE email = ? AND consumed_at IS NULL AND expires_at > ? AND attempts < ${MAX_ATTEMPTS}`,
    [email, iso(Date.now())]);
  const row = await db.q1('SELECT code_hash, attempts, consumed_at, expires_at FROM email_otps WHERE email = ?', [email]);
  if (!spent.changes) {
    const locked = row && !row.consumed_at && row.expires_at > iso(Date.now()) && Number(row.attempts) >= MAX_ATTEMPTS;
    return locked ? 'locked' : 'expired';
  }
  const a = Buffer.from(hashCode(email, given));
  const b = Buffer.from(row.code_hash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return 'wrong';
  const used = await db.run(
    'UPDATE email_otps SET consumed_at = ? WHERE email = ? AND code_hash = ? AND consumed_at IS NULL',
    [iso(Date.now()), email, row.code_hash]);
  return used.changes ? 'ok' : 'expired';
}

const REFUSALS = {
  wrong: [422, 'EMAIL_CODE_WRONG', 'That code is wrong.'],
  expired: [422, 'EMAIL_CODE_EXPIRED', 'That code has expired or was already used. Send a new one.'],
  locked: [429, 'EMAIL_CODE_LOCKED', 'Too many wrong codes. Send a new one.'],
};

// The same answer whether or not the address already has an account, so
// this cannot be used to find out who is registered. The address's owner
// learns which from the email itself.
// `link`: proving an address to link a gym membership to the signed-in
// account. That address may already have an account (often the person's
// own), so the code is always sent, worded for linking, and the reply names
// the address only masked (it may be the gym's copy of someone's email).
const maskAddress = (email) => {
  const [u = '', d = ''] = String(email).split('@');
  const dot = d.lastIndexOf('.');
  const host = dot > 0 ? d.slice(0, dot) : d;
  return `${u[0] || ''}***${u.length > 1 ? u.slice(-1) : ''}@${host[0] || ''}***${dot > 0 ? d.slice(dot) : ''}`;
};
async function sendCode(db, email, res, { purpose = 'signup' } = {}) {
  const code = await issueCode(db, email);
  if (!code) {
    const row = await db.q1('SELECT last_sent_at FROM email_otps WHERE email = ?', [email]);
    const wait = Math.ceil((Date.parse(row.last_sent_at) + RESEND_COOLDOWN_S * 1000 - Date.now()) / 1000);
    // Not a positive wait (including a failed send's blank timestamp): the
    // hourly cap is what refused.
    if (!(wait > 0)) {
      return res.status(429).json({ error: 'Too many codes sent to this address. Try again in an hour.', code: 'EMAIL_CODE_LIMIT' });
    }
    return res.status(428).json({ error: `A code was already sent. You can send another in ${wait} seconds.`, code: 'EMAIL_CODE_REQUIRED', retryAfter: wait });
  }
  const taken = purpose === 'link' ? null : await db.q1('SELECT id FROM users WHERE email = ?', [email]);
  const linkText = `Your Barbell code to link your gym membership to your account is ${code}. It expires in 10 minutes. If you didn't ask for it, ignore this email: nothing is linked without the code.`;
  const text = purpose === 'link' ? linkText : taken
    ? 'Someone tried to create a Barbell account with this email, but you already have one. Sign in instead, or use "Forgot password". If it wasn\'t you, ignore this email.'
    : `Your Barbell sign-up code is ${code}. It expires in 10 minutes. If you didn't ask for it, ignore this email.`;
  const sent = await sendEmail({
    to: email,
    subject: purpose === 'link' ? 'Your Barbell code to link your gym membership' : taken ? 'You already have a Barbell account' : 'Your Barbell sign-up code',
    text,
    html: purpose === 'link' ? `<p>Your Barbell code to link your gym membership to your account is <strong style="font-size:22px;letter-spacing:3px">${code}</strong>.</p><p>It expires in 10 minutes. If you didn't ask for it, ignore this email: nothing is linked without the code.</p>` : `<p>${taken ? text : `Your Barbell sign-up code is <strong style="font-size:22px;letter-spacing:3px">${code}</strong>.</p><p>It expires in 10 minutes. If you didn't ask for it, ignore this email.`}</p>`,
  });
  if (!sent.ok) {
    // Nothing went out: kill the code and lift the cooldown so a retry works.
    await db.run("UPDATE email_otps SET code_hash = '', last_sent_at = '' WHERE email = ?", [email]);
    console.error('[auth] sign-up code email failed:', sent.error);
    return res.status(503).json({ error: 'We could not send the email. Check the address and try again in a moment.', code: 'EMAIL_SEND_FAILED' });
  }
  // 428 Precondition Required: nothing has been created yet.
  return res.status(428).json({ error: `We sent an email to ${purpose === 'link' ? maskAddress(email) : email}. Enter the 6-digit code to finish.`, code: 'EMAIL_CODE_REQUIRED', retryAfter: RESEND_COOLDOWN_S });
}

// Express middleware for the self sign-up routes, after validate().
// Sets req.emailProven when the code checked out.
// { always: true } -- for claiming a membership a gym imported: the code is
// required in every environment (in development it goes to the mock
// outbox), because there the code is the only proof of who is claiming.
// { purpose: 'link' } -- see sendCode.
export function proveEmail(db, { always = false, purpose = 'signup' } = {}) {
  return async (req, res, next) => {
    const email = req.body.email.toLowerCase().trim();
    if (domainCheckOn() && !(await domainAcceptsMail(email.split('@').pop()))) {
      return res.status(422).json(UNDELIVERABLE);
    }
    if (!always && !codeRequired()) return next();

    const missing = missingEmailConfig();
    if (missing.length) {
      console.error(`[auth] sign-up is closed: email delivery is not configured. Set ${missing.join(', ')}.`);
      return res.status(503).json({ error: 'Sign-up is unavailable: email delivery is not set up on this server.', code: 'EMAIL_NOT_CONFIGURED' });
    }

    const given = (req.body.emailCode || '').trim();
    if (!given) return sendCode(db, email, res, { purpose });
    const outcome = await checkCode(db, email, given);
    if (outcome !== 'ok') {
      const [status, code, error] = REFUSALS[outcome];
      return res.status(status).json({ error, code });
    }
    req.emailProven = true;
    return next();
  };
}
