// ============================================================
// PROVIDER SECRETS — written once, never handed back.
//
// An access provider's API key opens the doors of a real building. The
// rules here are narrow on purpose:
//
//   1. Encrypted at rest (AES-256-GCM, authenticated so a tampered
//      ciphertext fails loudly rather than decrypting to garbage).
//   2. NEVER returned to any API caller. There is no "reveal" endpoint
//      and no code path that selects `ciphertext` into a response; the
//      owner UI shows a four-character hint and nothing else. If someone
//      loses a key they rotate it, which is what they would have to do
//      anyway once it had been displayed on a screen.
//   3. Read only by the adapter that is about to make a request with it.
//
// WHY A SEPARATE TABLE (access_provider_secrets) rather than a column on
// the connection: the owner dashboard SELECTs connections constantly, and
// `SELECT *` is how a secret ends up in a JSON response. Keeping them in
// a table nothing else joins to makes that mistake impossible rather than
// merely discouraged.
//
// KEY MANAGEMENT (rewritten for SEC-31, 2026-12-06 security audit).
//
// ACCESS_SECRET_KEY (32+ characters) is the encryption key. The guard that
// was meant to refuse storing secrets in production without it tested
// `config.isProd`, which config.js never defined, so it never fired: in
// production every secret was encrypted under the DEVELOPMENT key,
// sha256('access-dev:' + JWT_SECRET). Anyone holding JWT_SECRET could
// decrypt them, and rotating JWT_SECRET would have made them unreadable.
//
// Now:
//   * WRITING needs ACCESS_SECRET_KEY in production and staging
//     (config.nodeEnv). Without it a save is refused with a clear 503
//     (AccessSecretsUnavailableError) BEFORE anything is written; it never
//     falls back. Development and test still use the derived key.
//   * READING tries every key a stored secret may be under: ACCESS_SECRET_KEY,
//     then ACCESS_SECRET_KEY_PREVIOUS (for a future rotation), then the
//     legacy JWT_SECRET-derived key. AES-GCM authenticates, so the wrong key
//     fails cleanly and can never yield garbage. Every credential stored
//     before this fix therefore keeps working, with or without the new key:
//     no gate integration stops on the day this deploys.
//   * The stored format stays `v1:iv:tag:data`, readable by the code before
//     this fix whenever ACCESS_SECRET_KEY is set, so a rollback stays safe
//     once the old rows are re-encrypted (scripts/access-secrets.js).
//   * accessSecretsInventory() counts which key each stored secret is under
//     (System Health); nothing here ever returns plaintext except
//     readSecret, for the adapter about to use it.
// ============================================================
import { randomUUID, randomBytes, createCipheriv, createDecipheriv, createHash } from 'node:crypto';
import { config } from '../../config.js';

const ALGO = 'aes-256-gcm';
export const ACCESS_KEY_MIN_LENGTH = 32;

export class AccessSecretsUnavailableError extends Error {
  constructor() {
    super('Door-access credentials cannot be saved right now: this server has no ACCESS_SECRET_KEY. Nothing was changed.');
    this.status = 503;
    this.code = 'access_secrets_unavailable';
  }
}

const deployed = () => config.nodeEnv === 'production' || config.nodeEnv === 'staging';
const keyFrom = (value) => createHash('sha256').update(value).digest();
/** The key every secret was written with before SEC-31, in every environment. */
const legacyKey = () => createHash('sha256').update(`access-dev:${config.jwtSecret}`).digest();
const usable = (v) => typeof v === 'string' && v.length >= ACCESS_KEY_MIN_LENGTH;

/** The key new secrets are written with: { key, source } or null. */
function writeKey(env = process.env) {
  if (usable(env.ACCESS_SECRET_KEY)) return { key: keyFrom(env.ACCESS_SECRET_KEY), source: 'ACCESS_SECRET_KEY' };
  if (deployed()) return null;
  // Development and test only, derived from something that is already a
  // secret rather than a constant in the repository.
  return { key: legacyKey(), source: 'legacy' };
}

/** Every key a stored secret may be under, most likely first. */
function readKeys(env = process.env) {
  const keys = [];
  if (usable(env.ACCESS_SECRET_KEY)) keys.push({ key: keyFrom(env.ACCESS_SECRET_KEY), source: 'ACCESS_SECRET_KEY' });
  if (usable(env.ACCESS_SECRET_KEY_PREVIOUS)) keys.push({ key: keyFrom(env.ACCESS_SECRET_KEY_PREVIOUS), source: 'ACCESS_SECRET_KEY_PREVIOUS' });
  keys.push({ key: legacyKey(), source: 'legacy' });
  return keys;
}

/** Can this server store a new secret? */
export const accessSecretsWritable = (env = process.env) => !!writeKey(env);

/** For System Health and the boot log. Names variables, never values. */
export function accessSecretsConfig(env = process.env) {
  const w = writeKey(env);
  let problem = null;
  if (!w) {
    problem = (env.ACCESS_SECRET_KEY ? `ACCESS_SECRET_KEY is shorter than ${ACCESS_KEY_MIN_LENGTH} characters` : 'ACCESS_SECRET_KEY is not set')
      + ': new door-access credentials cannot be saved (existing ones keep working)';
  }
  return {
    writable: !!w,
    keySource: w?.source || null,
    previousKey: usable(env.ACCESS_SECRET_KEY_PREVIOUS),
    problem,
  };
}

function decryptWith(key, iv, tag, data) {
  const decipher = createDecipheriv(ALGO, key, Buffer.from(iv, 'base64'));
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
}

/** { plaintext, source } with the first key that authenticates, or throws. */
function openSecret(stored, env = process.env) {
  const parts = String(stored || '').split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('unreadable secret format');
  const [, iv, tag, data] = parts;
  for (const k of readKeys(env)) {
    try { return { plaintext: decryptWith(k.key, iv, tag, data), source: k.source }; } catch { /* next key */ }
  }
  throw new Error('unreadable secret: no configured key opens it');
}

/** Which key a stored secret is under ('ACCESS_SECRET_KEY' | 'ACCESS_SECRET_KEY_PREVIOUS' |
 *  'legacy' | 'unreadable'). Decrypts to find out and throws the plaintext away. */
export function secretKeySource(stored, env = process.env) {
  try { return openSecret(stored, env).source; } catch { return 'unreadable'; }
}

function sealWith(key, plaintext) {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, key, iv);
  const enc = Buffer.concat([cipher.update(String(plaintext), 'utf8'), cipher.final()]);
  return `v1:${iv.toString('base64')}:${cipher.getAuthTag().toString('base64')}:${enc.toString('base64')}`;
}

/** iv:tag:ciphertext, all base64. Self-describing so rotation can tell formats apart. */
export function encryptSecret(plaintext) {
  const w = writeKey();
  if (!w) throw new AccessSecretsUnavailableError();
  return sealWith(w.key, plaintext);
}

export function decryptSecret(stored) {
  return openSecret(stored).plaintext;
}

/** What the owner sees. Four characters is enough to tell two keys apart. */
export function maskSecret(plaintext) {
  const s = String(plaintext || '');
  if (s.length <= 4) return '••••';
  return `••••••••${s.slice(-4)}`;
}

/**
 * Store (or replace) one secret for a provider.
 *
 * Replaces rather than accumulates: a provider has one API key, and
 * keeping the old rows would mean a "rotate" that leaves the previous key
 * working.
 */
export async function storeSecret(db, { orgId, providerId, kind, value }) {
  if (!value) throw new Error('empty secret');
  const ciphertext = encryptSecret(value);   // throws in prod without a key — see header
  await db.run('DELETE FROM access_provider_secrets WHERE provider_id = ? AND kind = ?', [providerId, kind]);
  const id = randomUUID();
  await db.run(
    `INSERT INTO access_provider_secrets (id, org_id, provider_id, kind, ciphertext, hint, rotated_at, created_at)
     VALUES (?,?,?,?,?,?,?,?)`,
    [id, orgId, providerId, kind, ciphertext, String(value).slice(-4), new Date().toISOString(), new Date().toISOString()]);
  return { id, hint: maskSecret(value) };
}

/**
 * Read a secret back, for an adapter that is about to use it.
 *
 * The only function in the codebase that returns plaintext. Route
 * handlers must never call it; adapters call it immediately before an
 * outbound request and never put the result anywhere that is serialized.
 */
export async function readSecret(db, { providerId, kind }) {
  const row = await db.q1(
    'SELECT ciphertext FROM access_provider_secrets WHERE provider_id = ? AND kind = ?', [providerId, kind]);
  if (!row) return null;
  return decryptSecret(row.ciphertext);
}

/** Safe for an API response: which secrets exist, and their last four. */
export async function describeSecrets(db, providerId) {
  const rows = await db.q(
    'SELECT kind, hint, rotated_at FROM access_provider_secrets WHERE provider_id = ?', [providerId]);
  return rows.map((r) => ({
    kind: r.kind,
    masked: r.hint ? `••••••••${r.hint}` : '••••••••',
    rotatedAt: r.rotated_at,
  }));
}

/**
 * Which key every stored secret is under -- counts only, for System Health
 * and scripts/access-secrets.js. Decrypts each to find out and keeps
 * nothing. `legacy` > 0 means credentials still depend on JWT_SECRET (do
 * not rotate it) and are unreadable to code older than this fix once
 * ACCESS_SECRET_KEY is set (do not roll back) until re-encrypted.
 */
export async function accessSecretsInventory(db, env = process.env) {
  const byKey = { ACCESS_SECRET_KEY: 0, ACCESS_SECRET_KEY_PREVIOUS: 0, legacy: 0, unreadable: 0 };
  try {
    const rows = await db.q('SELECT ciphertext FROM access_provider_secrets LIMIT 5000');
    for (const r of rows) byKey[secretKeySource(r.ciphertext, env)] += 1;
    return { available: true, total: rows.length, byKey };
  } catch {
    return { available: false, total: 0, byKey };
  }
}

/**
 * Re-encrypt stored secrets under one key, row by row. Plaintext stays in
 * this function; nothing is logged or returned but counts.
 *
 *   to: 'ACCESS_SECRET_KEY'  (forward) every row not yet under it: needs
 *                            ACCESS_SECRET_KEY set
 *   to: 'legacy'             (rollback) every row under ACCESS_SECRET_KEY or
 *                            _PREVIOUS back to the JWT_SECRET-derived key,
 *                            for returning to code older than this fix
 *                            WITHOUT ACCESS_SECRET_KEY
 *
 * Dry run unless apply is true. Each write is compare-and-swap on the old
 * ciphertext, so a secret rotated meanwhile is left alone (counted as
 * skipped), and a row is never written unless its new ciphertext was just
 * verified to decrypt back to the same value. Unreadable rows are counted
 * and never touched.
 */
export async function reencryptSecrets(db, { to = 'ACCESS_SECRET_KEY', apply = false, env = process.env } = {}) {
  let target;
  if (to === 'ACCESS_SECRET_KEY') {
    if (!usable(env.ACCESS_SECRET_KEY)) throw new Error(`ACCESS_SECRET_KEY (${ACCESS_KEY_MIN_LENGTH}+ characters) must be set to re-encrypt under it`);
    target = { key: keyFrom(env.ACCESS_SECRET_KEY), source: 'ACCESS_SECRET_KEY' };
  } else if (to === 'legacy') {
    target = { key: legacyKey(), source: 'legacy' };
  } else {
    throw new Error(`unknown target key: ${to}`);
  }
  const counts = { total: 0, already: 0, changed: 0, wouldChange: 0, skipped: 0, unreadable: 0 };
  const rows = await db.q('SELECT id, ciphertext FROM access_provider_secrets');
  for (const row of rows) {
    counts.total += 1;
    let opened;
    try { opened = openSecret(row.ciphertext, env); } catch { counts.unreadable += 1; continue; }
    if (opened.source === target.source) { counts.already += 1; continue; }
    if (!apply) { counts.wouldChange += 1; continue; }
    const sealed = sealWith(target.key, opened.plaintext);
    const [, iv, tag, data] = sealed.split(':');
    if (decryptWith(target.key, iv, tag, data) !== opened.plaintext) { counts.skipped += 1; continue; }
    const res = await db.run('UPDATE access_provider_secrets SET ciphertext = ? WHERE id = ? AND ciphertext = ?',
      [sealed, row.id, row.ciphertext]);
    if (res.changes === 1) counts.changed += 1; else counts.skipped += 1;
  }
  return counts;
}

export default { storeSecret, readSecret, describeSecrets, maskSecret, encryptSecret, decryptSecret };
