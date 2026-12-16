// ============================================================
// QR CHECK-IN TOKENS (docs/GYM_OPERATIONS.md §5.6; Feature 4 in the build
// order). Two kinds, each signed with its OWN key:
//
//   MEMBER_PASS  the member's personal code, shown in the app and scanned
//                by reception (method A). 45 s; the app fetches a new one
//                every 30 s, so a screenshot is dead within seconds.
//                Single use: admitting or denying consumes it.
//   GYM_CODE     the gym's rotating code on a screen at the entrance,
//                scanned by a signed-in member (method B). 45 s; the
//                screen fetches a new one every 15 s. One use per member.
//
// Format:  SKQ1.<base64url(JSON payload)>.<base64url(HMAC-SHA256)>
// Payload: { p: 'M' | 'G', o: orgId, c?: clientId, b?: branchId,
//            j: 96-bit random id, i: issued (s), e: expires (s) }
//
// WHAT IS NOT IN A CODE: names, phone numbers, emails, membership details or
// anything else about a person. A member pass carries only the gym's and the
// member's opaque ids; everything shown to staff is read on the server.
//
// KEYS ARE DOMAIN-SEPARATED: key = HMAC(JWT_SECRET, 'sk-os/qr/v1/' + kind).
// A session token, the trainer attendance QR (routes/attendance.js, signed
// with the raw secret over a different format), an enrollment QR
// (`enr_<id>.<secret>`, a hashed bearer secret) and the two kinds here can
// never be accepted in each other's place: a member pass cannot be used as
// a gym code, and nothing else verifies as either. The trainer QR and
// enrollment QR are not changed by this module.
//
// Pure: no database. Replay is stopped by the qr_token_uses ledger in
// services/checkins/checkins.js.
// ============================================================
import crypto from 'node:crypto';
import { config } from '../../config.js';

export const MEMBER_PASS_TTL_SEC = 45;
export const MEMBER_PASS_REFRESH_SEC = 30;
export const GYM_CODE_TTL_SEC = 45;
export const GYM_CODE_REFRESH_SEC = 15;
/** Clock-skew allowance between the issuing screen and the server. */
export const LEEWAY_SEC = 5;
const PREFIX = 'SKQ1';
const KINDS = { MEMBER_PASS: 'M', GYM_CODE: 'G' };
const MAX_LEN = 600;

const keyFor = (kind) => crypto.createHmac('sha256', config.jwtSecret).update(`sk-os/qr/v1/${kind}`).digest();
const mac = (kind, body) => crypto.createHmac('sha256', keyFor(kind)).update(`${PREFIX}.${body}`).digest('base64url');
const nowSec = () => Math.floor(Date.now() / 1000);

/**
 * Sign a code. `kind` is 'MEMBER_PASS' (needs clientId) or 'GYM_CODE'
 * (branchId optional: null = a gym without branches).
 * Returns { token, jti, expiresAt (ISO) }.
 */
export function signQr(kind, { orgId, clientId = null, branchId = null, ttlSec, at = nowSec() }) {
  const p = KINDS[kind];
  if (!p) throw new Error(`signQr: unknown kind ${kind}`);
  if (!orgId) throw new Error('signQr: orgId required');
  if (kind === 'MEMBER_PASS' && !clientId) throw new Error('signQr: clientId required');
  const ttl = ttlSec ?? (kind === 'MEMBER_PASS' ? MEMBER_PASS_TTL_SEC : GYM_CODE_TTL_SEC);
  const jti = crypto.randomBytes(12).toString('base64url');
  const payload = { p, o: orgId, ...(clientId ? { c: clientId } : {}), ...(branchId ? { b: branchId } : {}), j: jti, i: at, e: at + ttl };
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return { token: `${PREFIX}.${body}.${mac(kind, body)}`, jti, expiresAt: new Date((at + ttl) * 1000).toISOString() };
}

/** What a scanned string looks like, before any signature check (for messages). */
export function sniffQr(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return 'empty';
  if (s.startsWith(`${PREFIX}.`)) return 'gym_qr';
  if (/^enr_[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(s)) return 'enrollment';
  if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(s)) return 'trainer_or_other';
  return 'unknown';
}

/**
 * Verify a code of the EXPECTED kind. Never throws.
 * Returns { ok: true, payload: { kind, orgId, clientId, branchId, jti, issuedAt, expiresAt } }
 *      or { ok: false, code, message }, where code is one of:
 *   qr_unrecognised  not a GymOS check-in code (an enrollment or trainer QR,
 *                    a URL, junk) -- says which, when it can tell
 *   qr_wrong_kind    a member pass where a gym code was expected, or back
 *   qr_invalid       bad signature, malformed, or not yet valid
 *   qr_expired       past its expiry (plus leeway, plus `graceSec` when the
 *                    caller allows a decision on a code already inspected)
 */
export function verifyQr(raw, expectedKind, { at = nowSec(), graceSec = 0 } = {}) {
  const want = KINDS[expectedKind];
  if (!want) throw new Error(`verifyQr: unknown kind ${expectedKind}`);
  const s = String(raw ?? '').trim();
  const sniff = sniffQr(s);
  if (sniff !== 'gym_qr') {
    const message = sniff === 'enrollment'
      ? 'That is a gym joining code, not a check-in code.'
      : sniff === 'trainer_or_other'
        ? 'That is not a member check-in code (it may be the trainer attendance code).'
        : 'That is not a GymOS check-in code.';
    return { ok: false, code: 'qr_unrecognised', message };
  }
  if (s.length > MAX_LEN) return { ok: false, code: 'qr_invalid', message: 'That code is not valid.' };
  const parts = s.split('.');
  if (parts.length !== 3 || !parts[1] || !parts[2]) return { ok: false, code: 'qr_invalid', message: 'That code is not valid.' };
  const [, body, sig] = parts;
  let payload;
  try { payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')); } catch { payload = null; }
  if (!payload || typeof payload !== 'object' || typeof payload.p !== 'string') {
    return { ok: false, code: 'qr_invalid', message: 'That code is not valid.' };
  }
  // Which kind it CLAIMS to be decides the key; a claim we do not expect is
  // reported as the wrong kind only if its own signature holds, so the
  // message cannot be used to probe signatures.
  const claimed = Object.keys(KINDS).find((k) => KINDS[k] === payload.p);
  if (!claimed) return { ok: false, code: 'qr_invalid', message: 'That code is not valid.' };
  const expect = Buffer.from(mac(claimed, body));
  const got = Buffer.from(sig);
  if (expect.length !== got.length || !crypto.timingSafeEqual(expect, got)) {
    return { ok: false, code: 'qr_invalid', message: 'That code is not valid.' };
  }
  if (claimed !== expectedKind) {
    return {
      ok: false, code: 'qr_wrong_kind',
      message: expectedKind === 'MEMBER_PASS'
        ? 'That is the gym’s entrance code. Scan the member’s personal code from their app.'
        : 'That is a member’s personal code. Scan the code on the gym’s entrance screen.',
    };
  }
  const ok = typeof payload.o === 'string' && payload.o && typeof payload.j === 'string' && payload.j
    && Number.isInteger(payload.i) && Number.isInteger(payload.e) && payload.e > payload.i
    && (claimed !== 'MEMBER_PASS' || (typeof payload.c === 'string' && payload.c))
    && (payload.b === undefined || (typeof payload.b === 'string' && payload.b));
  if (!ok) return { ok: false, code: 'qr_invalid', message: 'That code is not valid.' };
  if (payload.i > at + LEEWAY_SEC) return { ok: false, code: 'qr_invalid', message: 'That code is not valid yet. Check the time on the device showing it.' };
  if (payload.e + LEEWAY_SEC + graceSec < at) {
    return {
      ok: false, code: 'qr_expired',
      message: claimed === 'MEMBER_PASS' ? 'That code has expired. Ask the member to refresh it in the app.' : 'That code has expired. Scan the code on the screen again.',
    };
  }
  return {
    ok: true,
    payload: {
      kind: claimed, orgId: payload.o, clientId: payload.c || null, branchId: payload.b || null, jti: payload.j,
      issuedAt: new Date(payload.i * 1000).toISOString(), expiresAt: new Date(payload.e * 1000).toISOString(),
    },
  };
}
