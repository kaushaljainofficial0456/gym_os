// ============================================================
// THE LOCK ON THE SEEDED DEMO ACCOUNTS.
//
// scripts/seed.js and scripts/seed-badass-builders.js create gyms whose
// owner, trainer and client passwords are written in this (public)
// repository. On a deployed server that means anybody can sign in to them,
// so there those passwords do not count: the only one that opens a demo
// account is DEMO_PASSWORD, set in the server's environment.
//
//   DEMO_PASSWORD set        only it opens the demo accounts, anywhere
//   not set, or unusable     staging/production: demo accounts are closed
//                            development: the seeded passwords work as before
//
// Changing the variable (and redeploying) changes the password. Nothing is
// stored in the database, so changing or resetting a demo account's own
// password does not open it either.
//
// Not the 30-minute founder-approved demo (services/demo/): those accounts
// have no password at all.
// ============================================================
import { createHash, timingSafeEqual } from 'node:crypto';
import { config } from './config.js';

const DEMO_ACCOUNT = /^(?:(?:owner|trainer\d+|client\d+)@ironforge\.in|[^@]+@badassbuilders\.demo)$/;

// Published in the seed scripts and the README, so they protect nothing.
const PUBLISHED = new Set(['demo1234', 'badass123', 'trainer123', 'demo123']);
const MIN_LENGTH = 8;

export const DEMO_CLOSED = { error: 'The demo is closed right now.', code: 'DEMO_CLOSED' };
export const DEMO_PASSWORD_WRONG = { error: 'That demo password is not right.', code: 'DEMO_PASSWORD_WRONG' };

export const isSeededDemoEmail = (email) => DEMO_ACCOUNT.test(String(email || '').trim().toLowerCase());

const digest = (s) => createHash('sha256').update(String(s)).digest();

/**
 * How this email signs in:
 *   { mode: 'normal' }           its own stored password
 *   { mode: 'closed' }           not at all
 *   { mode: 'locked', matches }  only with DEMO_PASSWORD
 */
export function demoLock(email, { password = process.env.DEMO_PASSWORD, nodeEnv = config.nodeEnv } = {}) {
  if (!isSeededDemoEmail(email)) return { mode: 'normal' };
  const secret = String(password || '').trim();
  if (!secret && nodeEnv !== 'staging' && nodeEnv !== 'production') return { mode: 'normal' };
  if (secret.length < MIN_LENGTH || PUBLISHED.has(secret.toLowerCase())) return { mode: 'closed' };
  const want = digest(secret);
  return { mode: 'locked', matches: (given) => timingSafeEqual(digest(given), want) };
}
