// ============================================================
// eBioServerNew WEB HOOK — decoding what the gym's server pushes.
//
// From eSSL's "eBioServerNew Web Hook Help Manual" (v1.2, 25 March 2025):
//
//   * eBioServerNew POSTs Content-Type application/json to the URL set in
//     its Utilities screen, and expects the URL to answer "Success".
//   * Each punch is an object with EmployeeCode, DownloadDate, LogDate,
//     DeviceName, SerialNumber, Direction ("IN"), DeviceDirection,
//     WorkCode, VerificationType and GPS. The number of logs per push is
//     configurable; the manual shows one object.
//   * With a password set, the body is instead { "data": "<base64>" }:
//     the JSON above, AES-256-CBC encrypted. The key is the password,
//     which must be 32 characters -- a shorter one is right-padded with
//     the character '1' to 32 ("essl1234" -> "essl1234" + 24 x "1").
//
// WHAT THE MANUAL DOES NOT SAY, AND HOW IT WAS SETTLED. It names the mode
// (CBC) and key size (256 bit) but not the IV. Decrypting the manual's own
// published sample with that key succeeds with an all-zero IV and PKCS#7
// padding, and with nothing else tried (see ESSL_API_CAPABILITIES.md) --
// so that is what this does, and the unit tests pin it with a vector
// generated the same way.
//
// WHAT IT IS NOT. CBC without a MAC proves nothing about who sent a body;
// a zero IV makes equal plaintexts encrypt equally. So decryption is
// treated as an obfuscation layer, not authentication. What authenticates
// a delivery is the unguessable per-connection token in the URL (compared
// in constant time), the optional public-IP pin, and the rule that a
// SerialNumber must be a terminal registered to THIS connection. Every
// event is still stored 'unverified', and a replayed delivery is harmless
// because each punch's id is derived from serial + code + device time.
// ============================================================
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';

export const KEY_LENGTH = 32;
const ZERO_IV = Buffer.alloc(16, 0);

/** The 32-byte key eBioServerNew derives from the configured password. */
export function webhookKeyBytes(password) {
  const s = String(password ?? '');
  if (!s) throw new Error('empty webhook password');
  const padded = s.length >= KEY_LENGTH ? s.slice(0, KEY_LENGTH) : s + '1'.repeat(KEY_LENGTH - s.length);
  const key = Buffer.from(padded, 'utf8');
  if (key.length !== KEY_LENGTH) throw new Error('the webhook password must be plain ASCII');
  return key;
}

/** A fresh 32-character key an owner can type into eBioServerNew. */
export function generateWebhookPassword() {
  // Letters and digits only: it is typed by hand into a Windows dialog,
  // and must be exactly 32 single-byte characters.
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  const bytes = randomBytes(KEY_LENGTH);
  let out = '';
  for (let i = 0; i < KEY_LENGTH; i += 1) out += alphabet[bytes[i] % alphabet.length];
  return out;
}

export function decryptWebhookData(b64, password) {
  const buf = Buffer.from(String(b64 || '').replace(/\s+/g, ''), 'base64');
  if (!buf.length || buf.length % 16 !== 0) throw new Error('encrypted data is not a whole number of AES blocks');
  const d = createDecipheriv('aes-256-cbc', webhookKeyBytes(password), ZERO_IV);
  return Buffer.concat([d.update(buf), d.final()]).toString('utf8');
}

/** The inverse, for tests and the setup screen's self-check. */
export function encryptWebhookData(plaintext, password) {
  const c = createCipheriv('aes-256-cbc', webhookKeyBytes(password), ZERO_IV);
  return Buffer.concat([c.update(String(plaintext), 'utf8'), c.final()]).toString('base64');
}

/**
 * JSON.parse that survives the one malformation eSSL's own documentation
 * shows: typographic quotes (“ ”) around a key or value. Anything else
 * that is not JSON stays not-JSON.
 */
export function parseLenientJson(text) {
  const s = String(text ?? '').replace(/^﻿/, '').trim();
  try { return JSON.parse(s); } catch { /* fall through */ }
  try { return JSON.parse(s.replace(/[“”]/g, '"')); } catch { return undefined; }
}

const MAX_PUNCHES = 500;

/**
 * A delivery body (string) -> the list of punch objects inside it.
 *
 * Returns { punches, encrypted, error }. `error` is set when the body
 * cannot be read at all -- the caller answers 400 so eBioServer can show
 * the failure rather than believe the push succeeded.
 */
export function readDelivery(rawBody, { password = null, requireEncryption = false } = {}) {
  const outer = parseLenientJson(rawBody);
  if (outer === undefined) return { punches: [], encrypted: false, error: 'body is not JSON' };
  let inner = outer;
  let encrypted = false;
  if (outer && typeof outer === 'object' && !Array.isArray(outer) && typeof outer.data === 'string') {
    if (!password) return { punches: [], encrypted: true, error: 'encrypted delivery, but no webhook key is set for this connection' };
    let plain;
    try { plain = decryptWebhookData(outer.data, password); } catch {
      return { punches: [], encrypted: true, error: 'could not decrypt -- the webhook key in eBioServerNew does not match this connection' };
    }
    inner = parseLenientJson(plain);
    if (inner === undefined) return { punches: [], encrypted: true, error: 'decrypted data is not JSON' };
    encrypted = true;
  } else if (requireEncryption) {
    return { punches: [], encrypted: false, error: 'this connection only accepts encrypted deliveries' };
  }
  const list = Array.isArray(inner) ? inner
    : Array.isArray(inner?.data) ? inner.data
      : Array.isArray(inner?.logs) ? inner.logs
        : (inner && typeof inner === 'object') ? [inner] : [];
  return { punches: list.slice(0, MAX_PUNCHES).filter((p) => p && typeof p === 'object'), encrypted, error: null };
}

/**
 * One punch object -> the documented fields, as strings, and nothing else.
 * GPS is dropped on purpose: a terminal's coordinates are not something a
 * gym's attendance needs.
 */
export function pickPunch(p) {
  const s = (v) => (v == null ? null : String(v).trim() || null);
  return {
    code: s(p.EmployeeCode),
    logDate: s(p.LogDate),
    serial: s(p.SerialNumber),
    direction: s(p.Direction),
    deviceDirection: s(p.DeviceDirection),
    deviceName: s(p.DeviceName),
    workCode: s(p.WorkCode),
  };
}

export default {
  webhookKeyBytes, generateWebhookPassword, decryptWebhookData, encryptWebhookData,
  parseLenientJson, readDelivery, pickPunch, KEY_LENGTH,
};
