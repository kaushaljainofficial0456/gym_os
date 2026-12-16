// ============================================================
// ENTRANCE SCREENS -- a display key that can do one thing (audit fix 3).
//
// Before this, the entrance code was shown by signing a staff member in on
// the screen at the door: a public screen holding a 7-day staff session that
// could open every portal page the account could reach. Now staff create a
// DISPLAY KEY for one branch and open its link on the screen. The key:
//
//   * is not a login. It is not a JWT; requireAuth refuses it, and the only
//     route that reads it is GET /api/checkins/display/code;
//   * returns only the current entrance code, its expiry and the branch and
//     gym name -- no member names, no attendance lists, nothing else;
//   * is bound to one gym and one branch, and refused once revoked, once
//     self check-in is turned off, or once the branch closes;
//   * is stored as a SHA-256 hash of its random secret (shown once), and
//     compared in constant time.
//
// Format: SKD1.<orgId>.<displayId>.<secret>. The gym id is not a secret (it
// is in every session token); carrying it lets the lookup run inside that
// gym's row-level-security scope on PostgreSQL, like every other query.
// ============================================================
import crypto from 'node:crypto';
import { id, now } from '../../ids.js';
import { ServiceError } from '../../utils/serviceError.js';
import { audit } from '../manager/audit.js';
import { requireScope } from '../branches/branches.js';
import { GYM_CODE_REFRESH_SEC, signQr } from './qrTokens.js';

export const DISPLAY_KEY_PREFIX = 'SKD1';
export const MAX_DISPLAYS_PER_GYM = 50;
const SAFE = /^[A-Za-z0-9_-]{1,80}$/;

const hashSecret = (secret) => crypto.createHash('sha256').update(`sk-os/display/v1/${secret}`).digest('hex');

/** Split a display key into its parts, or null when it is not one. */
export function parseDisplayKey(key) {
  const parts = String(key || '').trim().split('.');
  if (parts.length !== 4 || parts[0] !== DISPLAY_KEY_PREFIX) return null;
  const [, orgId, displayId, secret] = parts;
  if (!SAFE.test(orgId) || !SAFE.test(displayId) || !/^[A-Za-z0-9_-]{40,60}$/.test(secret)) return null;
  return { orgId, displayId, secret };
}

const invalid = () => new ServiceError(401, 'display_invalid', 'This entrance screen link is not valid. Ask the gym to set the screen up again.');

const displayOut = (d) => ({
  id: d.id, label: d.label, branch: d.branch_id ? { id: d.branch_id, name: d.branch_name || null } : null,
  createdAt: d.created_at, lastSeenAt: d.last_seen_at || null,
});

async function selfCheckinOn(q, orgId) {
  const row = await q.q1('SELECT qr_self_checkin_enabled AS v FROM gym_settings WHERE org_id = ?', [orgId]);
  return Number(row?.v) === 1;
}

/** The gym's live (not revoked) entrance screens, for the staff screen. */
export async function listDisplays(q, { orgId, branchScope = null }) {
  const rows = await q.q(
    `SELECT d.*, b.name AS branch_name FROM checkin_displays d LEFT JOIN branches b ON b.id = d.branch_id
      WHERE d.org_id = ? AND d.revoked_at IS NULL ORDER BY d.created_at DESC`, [orgId]);
  return rows.filter((d) => branchScope == null || branchScope.includes(d.branch_id)).map(displayOut);
}

/**
 * Create an entrance screen for a branch (or the whole gym when it has no
 * branches). Returns the key ONCE; only its hash is kept.
 */
export async function createDisplay(tx, { orgId, branchId = null, label, portal, actor, ip = null }) {
  const branches = await tx.q('SELECT id, name, status FROM branches WHERE org_id = ?', [orgId]);
  let branch = null;
  if (branches.length) {
    branch = branches.find((b) => b.id === branchId);
    if (!branch) throw new ServiceError(422, 'branch_required', 'Choose the branch this screen is at.');
    if (branch.status !== 'ACTIVE') throw new ServiceError(409, 'branch_inactive', `${branch.name} is closed.`);
  } else if (branchId) {
    throw new ServiceError(422, 'branch_unknown', 'This gym has no branches.');
  }
  requireScope(portal, branch?.id ?? null, 'this branch');
  const live = await tx.q1('SELECT COUNT(*) AS n FROM checkin_displays WHERE org_id = ? AND revoked_at IS NULL', [orgId]);
  if (Number(live?.n) >= MAX_DISPLAYS_PER_GYM) throw new ServiceError(409, 'too_many_displays', 'Remove an entrance screen you no longer use first.');
  const displayId = id('dsp');
  const secret = crypto.randomBytes(32).toString('base64url');
  const at = now();
  const name = String(label || '').trim().slice(0, 60) || (branch ? `${branch.name} entrance` : 'Entrance');
  await tx.run(
    `INSERT INTO checkin_displays (id, org_id, branch_id, label, secret_hash, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`, [displayId, orgId, branch?.id ?? null, name, hashSecret(secret), actor.id, at]);
  await audit(tx, { orgId, actor, ip, action: 'checkin.display_created', entityType: 'checkin_display', entityId: displayId, after: { branchId: branch?.id ?? null, label: name } });
  return {
    display: displayOut({ id: displayId, label: name, branch_id: branch?.id ?? null, branch_name: branch?.name, created_at: at }),
    key: `${DISPLAY_KEY_PREFIX}.${orgId}.${displayId}.${secret}`,
  };
}

/** Stop a screen. It is refused from its next refresh. */
export async function revokeDisplay(tx, { orgId, displayId, portal, actor, ip = null }) {
  const d = await tx.q1('SELECT id, branch_id, label FROM checkin_displays WHERE id = ? AND org_id = ? AND revoked_at IS NULL', [displayId, orgId]);
  if (!d) throw new ServiceError(404, 'display_not_found', 'That entrance screen is not set up (or was already removed).');
  requireScope(portal, d.branch_id ?? null, 'this branch');
  await tx.run('UPDATE checkin_displays SET revoked_at = ?, revoked_by = ? WHERE id = ? AND org_id = ?', [now(), actor.id, d.id, orgId]);
  await audit(tx, { orgId, actor, ip, action: 'checkin.display_revoked', entityType: 'checkin_display', entityId: d.id, before: { label: d.label, branchId: d.branch_id ?? null } });
  return { revoked: true };
}

/**
 * What the entrance screen gets: the current entrance code for its branch,
 * and nothing else. `parsed` is parseDisplayKey()'s answer; the caller runs
 * this inside parsed.orgId's scope.
 */
export async function displayCode(tx, parsed) {
  const d = await tx.q1(
    `SELECT d.id, d.org_id, d.branch_id, d.secret_hash, d.revoked_at, b.name AS branch_name, b.status AS branch_status, o.name AS gym_name
       FROM checkin_displays d JOIN organizations o ON o.id = d.org_id LEFT JOIN branches b ON b.id = d.branch_id
      WHERE d.id = ? AND d.org_id = ?`, [parsed.displayId, parsed.orgId]);
  const want = Buffer.from(hashSecret(parsed.secret), 'hex');
  const have = Buffer.from(d?.secret_hash || '0'.repeat(64), 'hex');
  const match = have.length === want.length && crypto.timingSafeEqual(have, want);
  if (!d || !match) throw invalid();
  if (d.revoked_at) throw new ServiceError(401, 'display_revoked', 'This entrance screen was switched off by the gym.');
  if (!(await selfCheckinOn(tx, d.org_id))) throw new ServiceError(409, 'self_checkin_disabled', 'Self check-in is turned off. Please check in at the desk.');
  if (d.branch_id && d.branch_status !== 'ACTIVE') throw new ServiceError(409, 'branch_inactive', 'This branch is closed.');
  // Seen at most once a minute: a busy screen should not write every 15 s.
  await tx.run(`UPDATE checkin_displays SET last_seen_at = ? WHERE id = ? AND org_id = ? AND (last_seen_at IS NULL OR last_seen_at < ?)`,
    [now(), d.id, d.org_id, new Date(Date.now() - 60_000).toISOString()]);
  const { token, expiresAt } = signQr('GYM_CODE', { orgId: d.org_id, branchId: d.branch_id ?? null });
  return {
    token, expiresAt, refreshInSec: GYM_CODE_REFRESH_SEC,
    gym: { name: d.gym_name }, branch: d.branch_id ? { name: d.branch_name } : null,
  };
}
