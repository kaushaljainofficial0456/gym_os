// ============================================================
// TIME-BASED ONE-TIME PASSWORDS (RFC 6238 over RFC 4226), A-12.
//
// What every authenticator app (Google Authenticator, Microsoft
// Authenticator, 1Password, Authy) speaks: HMAC-SHA1, 30-second steps,
// six digits. Written on node:crypto rather than a dependency -- it is
// thirty lines, and the RFC test vectors pin it (test/mfaTotp.test.js).
//
// verifyTotp returns the STEP a code matched, not a boolean, so the caller
// can refuse a code that was already used (replay) by remembering the last
// accepted step per account.
// ============================================================
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export const TOTP_PERIOD_SEC = 30;
export const TOTP_DIGITS = 6;

/** RFC 4648 base32, no padding -- the format authenticator apps take. */
export function base32Encode(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

export function base32Decode(str) {
  const clean = String(str || '').toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out = [];
  for (const ch of clean) {
    const v = ALPHABET.indexOf(ch);
    if (v < 0) throw new Error('invalid base32');
    value = (value << 5) | v;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** 160 random bits, the size RFC 4226 recommends. */
export function generateTotpSecret() {
  return base32Encode(randomBytes(20));
}

export function hotp(key, counter, digits = TOTP_DIGITS) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac('sha1', key).update(msg).digest();
  const off = h[h.length - 1] & 0x0f;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** digits).padStart(digits, '0');
}

export const totpStep = (nowMs = Date.now()) => Math.floor(nowMs / 1000 / TOTP_PERIOD_SEC);

/** The code an authenticator shows at this moment (tests and setup checks). */
export function totpNow(secretB32, nowMs = Date.now()) {
  return hotp(base32Decode(secretB32), totpStep(nowMs));
}

/**
 * The step `code` matches within +/- `window` steps of now (clock drift of
 * a phone), or null. Every candidate is compared, in constant time, so the
 * answer takes the same time wherever (or whether) it matches.
 */
export function verifyTotp(secretB32, code, { nowMs = Date.now(), window = 1 } = {}) {
  const given = String(code ?? '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(given)) return null;
  const key = base32Decode(secretB32);
  const step = totpStep(nowMs);
  let matched = null;
  for (let d = -window; d <= window; d += 1) {
    const ok = timingSafeEqual(Buffer.from(hotp(key, step + d)), Buffer.from(given));
    if (ok && matched === null) matched = step + d;
  }
  return matched;
}

/** What the QR code / "add account" link carries. */
export function otpauthUrl({ secret, account, issuer = 'Barbell' }) {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  const q = new URLSearchParams({ secret, issuer, algorithm: 'SHA1', digits: String(TOTP_DIGITS), period: String(TOTP_PERIOD_SEC) });
  return `otpauth://totp/${label}?${q.toString()}`;
}
