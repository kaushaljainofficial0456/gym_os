// The sign-up, reset, settings and add-member forms share this rule with the
// server (backend/src/passwordPolicy.js): new passwords need 8+ characters.
import { describe, expect, it } from 'vitest';
import { PASSWORD_HINT, PASSWORD_MIN_LENGTH, newPasswordTooShort } from '../src/passwordPolicy.js';

describe('new-password rule (client side)', () => {
  it('matches the server minimum', () => {
    expect(PASSWORD_MIN_LENGTH).toBe(8);
    expect(PASSWORD_HINT).toBe('At least 8 characters');
  });

  it('flags 7 characters and accepts 8', () => {
    expect(newPasswordTooShort('kx7#mvq')).toBe('Use at least 8 characters.');
    expect(newPasswordTooShort('kx7#mvqa')).toBeNull();
    expect(newPasswordTooShort('')).toBe('Use at least 8 characters.');
    expect(newPasswordTooShort(undefined)).toBe('Use at least 8 characters.');
  });
});
