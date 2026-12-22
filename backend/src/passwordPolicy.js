// ============================================================
// PASSWORD POLICY FOR NEW PASSWORDS (SEC-07, 2026-12 system audit, A-07).
//
// Applies wherever a person CHOOSES a password: sign-up (every kind), gym
// setup, a trainer/owner creating a member account, change-password and
// reset-password. It never applies to signing in -- /auth/login keeps its
// old, looser validation so every existing 6- or 7-character password goes
// on working until its owner next changes it.
//
// Rules: at least 8 characters, at most 200 (bcrypt only reads the first 72
// bytes anyway; 200 was already the cap on independent sign-up), and not on
// a short list of the passwords most often tried first in credential
// stuffing, compared case-insensitively. Deliberately no composition rules
// (forced digits/symbols): length plus a blocklist is the current NIST SP
// 800-63B guidance and does not push people toward "Password@1".
// ============================================================
import { z } from 'zod';

export const PASSWORD_MIN_LENGTH = 8;
export const PASSWORD_MAX_LENGTH = 200;

export const TOO_SHORT_MESSAGE = `Use at least ${PASSWORD_MIN_LENGTH} characters.`;
export const TOO_LONG_MESSAGE = `Use at most ${PASSWORD_MAX_LENGTH} characters.`;
export const TOO_COMMON_MESSAGE = 'That password is too common and easy to guess. Choose another.';

// Only entries of 8+ characters matter (shorter ones already fail the
// length rule). Global top lists plus the India-specific and product-name
// patterns attackers try first against an Indian gym app.
const COMMON = new Set([
  'password', 'password1', 'password12', 'password123', 'password1234', 'password@123', 'password@1',
  'passw0rd', 'p@ssw0rd', 'p@ssword', 'pa$$word', 'passwort', 'motdepasse',
  '12345678', '123456789', '1234567890', '0123456789', '87654321', '987654321', '11111111', '00000000',
  '12341234', '123123123', '12121212', '11223344', '88888888', '99999999', '66666666', '22222222',
  'qwertyui', 'qwertyuiop', 'qwerty12', 'qwerty123', 'qwerty1234', 'qwerty@123', '1qaz2wsx', 'zaq12wsx',
  'q1w2e3r4', '1q2w3e4r', '1q2w3e4r5t', 'qazwsxedc', 'asdfghjk', 'asdfghjkl', 'zxcvbnm1', 'abcd1234',
  'abc12345', 'abcdefgh', 'aa123456', 'a1234567', '1234abcd', 'iloveyou', 'iloveyou1', 'sunshine',
  'princess', 'football', 'baseball', 'superman', 'starwars', 'trustno1', 'whatever', 'computer',
  'internet', 'welcome1', 'welcome123', 'welcome@123', 'letmein1', 'letmein123', 'admin123', 'admin@123',
  'administrator', 'changeme', 'default1', 'monkey123', 'dragon123', 'master123', 'michael1', 'jennifer',
  'india123', 'india@123', 'bharat123', 'hindustan', 'krishna123', 'jaishreeram', 'cricket1', 'sachin10',
  'barbell1', 'barbell123', 'barbell@123', 'gymos123', 'gym12345', 'gym@1234', 'fitness1', 'fitness123',
  'workout1', 'muscle123', 'bodybuilding',
]);

/** True for a password on the common list or made of one repeated character. */
export function isCommonPassword(plain) {
  const p = String(plain ?? '').trim().toLowerCase();
  if (!p) return false;
  if (COMMON.has(p)) return true;
  return /^(.)\1+$/.test(p);
}

/** The reason a NEW password is refused, or null when it is acceptable. */
export function newPasswordProblem(plain) {
  const p = String(plain ?? '');
  if (p.length < PASSWORD_MIN_LENGTH) return TOO_SHORT_MESSAGE;
  if (p.length > PASSWORD_MAX_LENGTH) return TOO_LONG_MESSAGE;
  if (isCommonPassword(p)) return TOO_COMMON_MESSAGE;
  return null;
}

/** Zod schema for a password a person is choosing. Messages are the ones
 *  validate() surfaces in its 422 `issues`. */
export function newPasswordSchema() {
  return z.string()
    .min(PASSWORD_MIN_LENGTH, TOO_SHORT_MESSAGE)
    .max(PASSWORD_MAX_LENGTH, TOO_LONG_MESSAGE)
    .refine((p) => !isCommonPassword(p), TOO_COMMON_MESSAGE);
}
