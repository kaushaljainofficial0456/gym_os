// The client-side half of the new-password rule (backend/src/passwordPolicy.js,
// SEC-07 / A-07). Only the length is checked here, so the form can say so
// before a round trip; the common-password list stays on the server, which
// answers with a readable reason that api() shows. Sign-in forms do not use
// this: existing shorter passwords keep working.
export const PASSWORD_MIN_LENGTH = 8;

export const PASSWORD_HINT = `At least ${PASSWORD_MIN_LENGTH} characters`;

/** A message when a NEW password is too short, else null. */
export function newPasswordTooShort(password) {
  return String(password ?? '').length < PASSWORD_MIN_LENGTH
    ? `Use at least ${PASSWORD_MIN_LENGTH} characters.`
    : null;
}
