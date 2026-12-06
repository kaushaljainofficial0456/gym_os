// ============================================================
// Security notices for two-step sign-in (A-12; ASVS 2.2.3 / 2.5.x).
//
// The account holder hears about every change to their second factor, so
// nothing about it can happen silently -- least of all by someone else:
//   enabled        a new authenticator now guards the account
//   disabled       it was turned off (by them, with a code)
//   reset          a Barbell administrator turned it off for them
//   recovery_used  a recovery code was used to sign in
//   recovery_new   new recovery codes replaced the old ones
//   locked         ten wrong codes in a row: someone has the password
//
// Best effort: never awaited on a response path, never throws, and an
// email-provider failure changes nothing about the action itself. The
// email holds no code, secret or link that grants access; it says what
// happened, when, and what to do if it was not them. With EMAIL_PROVIDER
// unset the mock provider records it and nothing is sent.
// ============================================================
import { sendEmail } from '../notifications/emailProvider.js';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const NOTICE = {
  enabled: {
    subject: 'Two-step sign-in was turned on for your Barbell account',
    body: 'Two-step sign-in was turned on for your account. From now on, signing in needs a code from your authenticator app. Every other device was signed out.',
  },
  disabled: {
    subject: 'Two-step sign-in was turned off for your Barbell account',
    body: 'Two-step sign-in was turned off for your account. Your password alone now signs you in.',
  },
  reset: {
    subject: 'A Barbell administrator reset your two-step sign-in',
    body: 'A Barbell administrator turned off two-step sign-in for your account, as asked through support. You were signed out on every device. Sign in with your password and turn it on again in Settings.',
  },
  recovery_used: {
    subject: 'A recovery code was used to sign in to your Barbell account',
    body: 'Someone signed in to your account with one of your recovery codes.',
  },
  recovery_new: {
    subject: 'New recovery codes were made for your Barbell account',
    body: 'New two-step recovery codes were made for your account. Your old recovery codes no longer work.',
  },
  locked: {
    subject: 'Someone is trying to sign in to your Barbell account',
    body: 'Someone entered your password correctly, then the wrong two-step code ten times, so two-step sign-in is paused for a while. Your account is safe while they lack your code, but they know your password.',
  },
};

const NOT_YOU = {
  enabled: 'If this was not you, someone else may control your account: reset your password now and contact Barbell support.',
  disabled: 'If this was not you, sign in, change your password and turn two-step sign-in back on.',
  reset: 'If you did not ask for this, contact Barbell support at once and change your password.',
  recovery_used: 'If this was not you, change your password and make new recovery codes in Settings.',
  recovery_new: 'If this was not you, someone has your password, your authenticator code and a signed-in device: change your password now and contact Barbell support.',
  locked: 'Change your password now (Forgot password on the sign-in screen); that also ends the pause for you.',
};

/** Fire-and-forget. `kind` is one of the keys above. */
export function notifyMfaChange(db, userId, kind, { when = new Date() } = {}) {
  const notice = NOTICE[kind];
  if (!notice) return Promise.resolve();
  return (async () => {
    const user = await db.q1('SELECT email, name FROM users WHERE id = ?', [userId]);
    if (!user?.email) return;
    const at = when.toUTCString();
    await sendEmail({
      to: user.email,
      subject: notice.subject,
      html: `<p>Hi ${esc(user.name)},</p><p>${esc(notice.body)}</p><p>When: ${esc(at)}</p><p>${esc(NOT_YOU[kind])}</p>`,
      text: `Hi ${user.name || ''},\n\n${notice.body}\n\nWhen: ${at}\n\n${NOT_YOU[kind]}`,
    });
  })().catch(() => {});
}
