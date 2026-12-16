// ============================================================
// QR CHECK-IN (docs/GYM_OPERATIONS.md §5.6; Feature 4 in the build order).
//
// Two flows, kept apart (they share only recordEntry below):
//
//   A. STAFF SCAN. The member shows their personal code (MEMBER_PASS); the
//      desk scans it. inspectPass() is read-only and shows staff who it is
//      and whether they may come in. Staff then choose: admitPass() (Admit,
//      or Override & admit with a reason and the checkin.override
//      permission) or denyPass(). Nothing is recorded until staff decide
//      (D2: no auto-admit).
//   B. SELF CHECK-IN. A signed-in member scans the gym's rotating entrance
//      code (GYM_CODE): selfCheckIn(). Off until the owner turns it on
//      (gym_settings.qr_self_checkin_enabled, D1).
//
// "MAY THIS MEMBER COME IN?" is answered by the one eligibility service
// (services/eligibility/memberEligibility.js, purpose CHECKIN): membership
// dates and status (awaiting payment refused, D4), the branches the member's
// valid memberships permit (Feature 3), and documents marked "required for
// check-in" (Feature 1). Nothing here re-implements any of it.
//
// RECORDING reuses what already exists (D3), without duplicates:
//   * the daily `attendance` row the desk check-in writes (set once a day);
//   * the access engine: ingestAccessEvent() with source 'manual' and the
//     already-verified member (D9) -- an access_event, a presence session at
//     the branch, the DENIED log for refusals, and the engine's own audit of
//     manual events. No access provider is created, so a gym's crowd figure
//     keeps coming from wherever it came from before.
//   * AT A GYM WITH A LIVE DOOR FEED (hasLiveAccessFeed), the door owns
//     "who is inside": a QR arrival must not add a person the door will
//     never let out. So there the presence session the QR entry opened is
//     closed again at once (exit time unknown, 'estimated') and the event's
//     occupancy delta is set to 0. Attendance and the access event stay; the
//     door's own sessions are never touched, and the member's next door
//     scan opens a session as usual. Without a door feed nothing changes:
//     the crowd figure comes from the manual log, not from sessions.
// QR CHECK-IN DOES NOT OPEN A DOOR. It records that the member came in.
//
// REPLAY: every use of a code is a row in qr_token_uses, keyed by the use
// ('M:<jti>' -- a personal code works once; 'G:<jti>:<client>' -- an
// entrance code works once per member). DUPLICATES: a member already inside
// the branch (an open presence session from the last four hours, the access
// engine's own rule -- or, at a door-feed gym, a QR arrival at the branch in
// those four hours) is told so, and nothing new is counted.
// CONCURRENCY: on PostgreSQL every write here first locks the member's row,
// so simultaneous scans for one member run one after another; SQLite has one
// writer. The ledger's primary key is the last line of defence.
// ============================================================
import { ServiceError } from '../../utils/serviceError.js';
import { lockMemberRow, markMemberAttendance } from '../attendance/memberAttendance.js';
import { now } from '../../ids.js';
import { dayKey } from '../../utils/time.js';
import { audit } from '../manager/audit.js';
import { ingestAccessEvent } from '../access/ingest.js';
import { RE_ENTRY_RECONCILE_MS, closeSession } from '../access/presence.js';
import { hasLiveAccessFeed } from '../access/liveCrowd.js';
import { requireScope } from '../branches/branches.js';
import { checkEligibility, eligibilityContext, permittedBranchesOn } from '../eligibility/memberEligibility.js';
import { GYM_CODE_REFRESH_SEC, MEMBER_PASS_REFRESH_SEC, signQr, verifyQr } from './qrTokens.js';

/** Staff may still decide on a pass this long after it expired, if they inspected it in time. */
export const DECISION_GRACE_SEC = 120;
const LEDGER_KEEP_MS = 24 * 3600_000;

/* ─────────────── settings ─────────────── */

export async function selfCheckinEnabled(q, orgId) {
  try {
    const s = await q.q1('SELECT qr_self_checkin_enabled FROM gym_settings WHERE org_id = ?', [orgId]);
    return Number(s?.qr_self_checkin_enabled) === 1;
  } catch {
    return false; // before the migration: off, like every other gym
  }
}

/** Owner only (the route checks). Audited. */
export async function setSelfCheckin(tx, { orgId, enabled, actor, ip = null }) {
  const before = await selfCheckinEnabled(tx, orgId);
  const v = enabled ? 1 : 0;
  const r = await tx.run('UPDATE gym_settings SET qr_self_checkin_enabled = ? WHERE org_id = ?', [v, orgId]);
  if (!r.changes) await tx.run('INSERT INTO gym_settings (org_id, qr_self_checkin_enabled) VALUES (?, ?)', [orgId, v]);
  if (before !== !!enabled) {
    await audit(tx, { orgId, actor, action: enabled ? 'checkin.self_enabled' : 'checkin.self_disabled', entityType: 'gym_settings', entityId: orgId, before: { selfCheckin: before }, after: { selfCheckin: !!enabled }, ip });
  }
  return { selfCheckinEnabled: !!enabled };
}

/* ─────────────── shared helpers ─────────────── */

async function gymBranches(q, orgId) {
  return q.q('SELECT id, name, status, timezone FROM branches WHERE org_id = ? ORDER BY name, id', [orgId]);
}

/**
 * The branch a check-in is for. A gym with branches must name one of its
 * own (open or not -- a closed branch is refused by eligibility with its
 * own reason); a gym without branches checks in with none.
 */
async function resolveBranch(q, orgId, branchId) {
  const branches = await gymBranches(q, orgId);
  if (!branches.length) return { branch: null, hasBranches: false };
  if (!branchId) throw new ServiceError(422, 'branch_required', 'Choose the branch you are checking members in at.');
  const branch = branches.find((b) => b.id === branchId);
  if (!branch) throw new ServiceError(404, 'branch_not_found', 'That branch is not part of this gym.');
  return { branch, hasBranches: true };
}

const localDay = (branch, gymTz) => dayKey(new Date(), branch?.timezone || gymTz);

// The same member-row lock the desk check-in takes (one queue per member).
const lockMember = (q, orgId, clientId) => lockMemberRow(q, orgId, clientId);

async function loadMember(q, orgId, clientId) {
  return q.q1(
    `SELECT c.id, c.user_id, u.name, u.phone, u.active FROM clients c JOIN users u ON u.id = c.user_id
      WHERE c.id = ? AND c.org_id = ?`, [clientId, orgId]);
}

const maskPhone = (p) => {
  const d = String(p || '').replace(/\D/g, '');
  return d.length >= 4 ? `•••• ${d.slice(-4)}` : null;
};

/** Already inside this branch: the access engine's own "same arrival" window. */
async function openVisit(q, { orgId, branchId, userId, clientId = null }) {
  const since = new Date(Date.now() - RE_ENTRY_RECONCILE_MS).toISOString();
  const session = await (branchId == null
    ? q.q1(`SELECT id, entered_at FROM gym_presence_sessions WHERE org_id = ? AND user_id = ? AND branch_id IS NULL AND status = 'OPEN' AND entered_at >= ?`, [orgId, userId, since])
    : q.q1(`SELECT id, entered_at FROM gym_presence_sessions WHERE org_id = ? AND user_id = ? AND branch_id = ? AND status = 'OPEN' AND entered_at >= ?`, [orgId, userId, branchId, since]));
  if (session || !clientId || !(await hasLiveAccessFeed(q, orgId))) return session;
  // Door-feed gym: a QR arrival leaves no open session (see recordEntry).
  const qr = await recentQrEntry(q, { orgId, branchId, clientId, since });
  return qr ? { id: qr.id, entered_at: qr.occurred_at } : null;
}

/** The member's last counted QR arrival at this branch since `since`. */
async function recentQrEntry(q, { orgId, branchId, clientId, since }) {
  const where = `org_id = ? AND client_id = ? AND event_type = 'ENTRY' AND processing_status = 'PROCESSED'
    AND source = 'manual' AND payload_json LIKE '{"method":"qr_%' AND occurred_at >= ?`;
  return branchId == null
    ? q.q1(`SELECT id, occurred_at FROM access_events WHERE ${where} AND branch_id IS NULL ORDER BY occurred_at DESC LIMIT 1`, [orgId, clientId, since])
    : q.q1(`SELECT id, occurred_at FROM access_events WHERE ${where} AND branch_id = ? ORDER BY occurred_at DESC LIMIT 1`, [orgId, clientId, since, branchId]);
}

async function ledgerUse(q, useId) {
  return q.q1('SELECT id, outcome, used_at FROM qr_token_uses WHERE id = ?', [useId]);
}

async function writeLedger(tx, { useId, orgId, purpose, clientId, branchId, outcome, usedBy, expiresAt }) {
  // Old uses are only history once their code has expired; keep a day of it.
  await tx.run('DELETE FROM qr_token_uses WHERE org_id = ? AND expires_at < ?', [orgId, new Date(Date.now() - LEDGER_KEEP_MS).toISOString()]);
  await tx.run(
    `INSERT INTO qr_token_uses (id, org_id, purpose, client_id, branch_id, outcome, used_by, used_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [useId, orgId, purpose, clientId, branchId, outcome, usedBy, now(), expiresAt]);
}

const replayed = () => new ServiceError(409, 'qr_replayed', 'This code has already been used. A new one is needed.');

/**
 * Record an arrival: the access event (and presence session) through the
 * access engine, then the day's attendance row if it is not already set.
 * Returns { duplicate, attendanceAlready, eventId, at }.
 */
async function recordEntry(tx, { orgId, branchId, member, method, actorUserId, attendanceDay }) {
  const at = now();
  const doorFeed = await hasLiveAccessFeed(tx, orgId);
  if (doorFeed) {
    // Same arrival scanned again (no session is left open to say so).
    const since = new Date(Date.parse(at) - RE_ENTRY_RECONCILE_MS).toISOString();
    const prior = await recentQrEntry(tx, { orgId, branchId, clientId: member.id, since });
    if (prior) {
      const { already } = await markMemberAttendance(tx, { orgId, clientId: member.id, day: attendanceDay });
      return { duplicate: true, attendanceAlready: already, eventId: prior.id, at: prior.occurred_at };
    }
  }
  const ev = await ingestAccessEvent(tx, {
    orgId, branchId, eventType: 'ENTRY', occurredAt: at, source: 'manual', verificationStatus: 'verified',
    payload: { method }, actorUserId, identity: { userId: member.user_id, clientId: member.id },
  });
  if (doorFeed && ev.outcome === 'entered') {
    // The door owns occupancy here: close only the session THIS event opened.
    const opened = await tx.q1(`SELECT * FROM gym_presence_sessions WHERE org_id = ? AND entry_event_id = ? AND status = 'OPEN'`, [orgId, ev.eventId]);
    if (opened) await closeSession(tx, opened, { exitedAt: null, reason: 'unknown', confidence: 'estimated' });
    await tx.run('UPDATE access_events SET affected_occupancy = 0 WHERE id = ? AND org_id = ?', [ev.eventId, orgId]);
  }
  const { already: attendanceAlready } = await markMemberAttendance(tx, { orgId, clientId: member.id, day: attendanceDay });
  return { duplicate: ev.outcome === 'duplicate_entry', attendanceAlready, eventId: ev.eventId, at };
}

async function recordDenied(tx, { orgId, branchId, member, method, actorUserId, reasons }) {
  await ingestAccessEvent(tx, {
    orgId, branchId, eventType: 'DENIED', occurredAt: now(), source: 'manual', verificationStatus: 'verified',
    payload: { method, reasons: reasons.map((r) => r.code) }, actorUserId,
    identity: { userId: member.user_id, clientId: member.id },
  });
}

const reasonsOut = (rs) => rs.map((r) => ({ code: r.code, message: r.message }));

/* ─────────────── method A: the member's personal code ─────────────── */

/** A fresh personal code for the signed-in member. */
export async function issueMemberPass(q, { orgId, clientId, day }) {
  const { token, expiresAt } = signQr('MEMBER_PASS', { orgId, clientId });
  const ctx = await eligibilityContext(q, { orgId, clientId, purpose: 'CHECKIN' });
  const permitted = await permittedBranchesOn(ctx, { day });
  const selfCheckin = await selfCheckinEnabled(q, orgId);
  return { token, expiresAt, refreshInSec: MEMBER_PASS_REFRESH_SEC, permitted, selfCheckinEnabled: selfCheckin };
}

/** Verify a personal code for staff: signature, expiry, gym, not used. */
function verifyPass(token, orgId, { grace = 0 } = {}) {
  const v = verifyQr(token, 'MEMBER_PASS', { graceSec: grace });
  if (!v.ok) throw new ServiceError(v.code === 'qr_expired' ? 410 : 422, v.code, v.message);
  // A code from another gym is refused without saying anything about it.
  if (v.payload.orgId !== orgId) throw new ServiceError(403, 'qr_other_gym', 'That code belongs to a different gym.');
  return v.payload;
}

/**
 * What staff see after scanning (read-only): who it is, whether they may
 * come in at this branch today and, if not, why. Nothing is recorded.
 */
export async function inspectPass(q, { orgId, token, branchId = null, portal, gymTz }) {
  const pass = verifyPass(token, orgId);
  const { branch } = await resolveBranch(q, orgId, branchId);
  requireScope(portal, branch?.id ?? null, 'this branch');
  if (await ledgerUse(q, `M:${pass.jti}`)) throw replayed();
  const member = await loadMember(q, orgId, pass.clientId);
  if (!member) throw new ServiceError(404, 'member_not_found', 'This member is no longer at this gym.');
  const day = localDay(branch, gymTz);
  const el = await checkEligibility(q, { orgId, clientId: member.id, branchId: branch?.id ?? null, day, purpose: 'CHECKIN' });
  const inside = await openVisit(q, { orgId, branchId: branch?.id ?? null, userId: member.user_id, clientId: member.id });
  return {
    member: { id: member.id, name: member.name, phone: maskPhone(member.phone) },
    branch: branch ? { id: branch.id, name: branch.name } : null,
    day,
    eligible: el.ok,
    reasons: reasonsOut(el.reasons),
    membership: el.membership,
    alreadyInside: inside ? { since: inside.entered_at } : null,
    canOverride: portal.permissions.includes('checkin.override'),
    expiresAt: pass.expiresAt,
  };
}

/**
 * Staff tapped Admit (or Override & admit). Re-checks everything inside the
 * transaction -- what staff saw may be seconds old.
 * Returns { result: 'ADMITTED' | 'OVERRIDDEN' | 'DUPLICATE', ... }.
 */
export async function admitPass(tx, { orgId, token, branchId = null, override = null, portal, actor, ip = null, gymTz }) {
  const pass = verifyPass(token, orgId, { grace: DECISION_GRACE_SEC });
  const { branch } = await resolveBranch(tx, orgId, branchId);
  requireScope(portal, branch?.id ?? null, 'this branch');
  const reason = override ? String(override.reason || '').trim() : '';
  if (override) {
    if (!portal.permissions.includes('checkin.override')) {
      throw new ServiceError(403, 'override_forbidden', 'You do not have permission to admit a member whose check fails.');
    }
    if (reason.length < 3) throw new ServiceError(422, 'override_reason_required', 'Say why you are letting them in.');
  }
  await lockMember(tx, orgId, pass.clientId);
  const useId = `M:${pass.jti}`;
  if (await ledgerUse(tx, useId)) throw replayed();
  const member = await loadMember(tx, orgId, pass.clientId);
  if (!member) throw new ServiceError(404, 'member_not_found', 'This member is no longer at this gym.');
  const day = localDay(branch, gymTz);
  const el = await checkEligibility(tx, { orgId, clientId: member.id, branchId: branch?.id ?? null, day, purpose: 'CHECKIN' });
  if (!el.ok && !override) {
    // Nothing is consumed: staff can still deny, or override with permission.
    throw new ServiceError(403, 'not_eligible', el.reasons[0]?.message || 'This member cannot check in.', { reasons: reasonsOut(el.reasons) });
  }
  const overriding = !el.ok && !!override;
  const rec = await recordEntry(tx, {
    orgId, branchId: branch?.id ?? null, member, method: overriding ? 'qr_staff_override' : 'qr_staff',
    actorUserId: actor.id, attendanceDay: dayKey(new Date(), gymTz),
  });
  const result = rec.duplicate ? 'DUPLICATE' : overriding ? 'OVERRIDDEN' : 'ADMITTED';
  await writeLedger(tx, { useId, orgId, purpose: 'MEMBER_PASS', clientId: member.id, branchId: branch?.id ?? null, outcome: result, usedBy: actor.id, expiresAt: pass.expiresAt });
  await audit(tx, {
    orgId, actor, ip, action: overriding ? 'checkin.qr_override' : 'checkin.qr_admitted', entityType: 'member', entityId: member.id,
    after: { branchId: branch?.id ?? null, result, ...(overriding ? { reason, reasons: el.reasons.map((r) => r.code) } : {}) },
  });
  return {
    result, member: { id: member.id, name: member.name }, branch: branch ? { id: branch.id, name: branch.name } : null,
    checkedInAt: rec.at, attendanceDate: dayKey(new Date(), gymTz), reasons: overriding ? reasonsOut(el.reasons) : [],
  };
}

/** Staff tapped Deny. Consumes the code, logs a refused entry, audited. */
export async function denyPass(tx, { orgId, token, branchId = null, reason = null, portal, actor, ip = null, gymTz }) {
  const pass = verifyPass(token, orgId, { grace: DECISION_GRACE_SEC });
  const { branch } = await resolveBranch(tx, orgId, branchId);
  requireScope(portal, branch?.id ?? null, 'this branch');
  await lockMember(tx, orgId, pass.clientId);
  const useId = `M:${pass.jti}`;
  if (await ledgerUse(tx, useId)) throw replayed();
  const member = await loadMember(tx, orgId, pass.clientId);
  if (!member) throw new ServiceError(404, 'member_not_found', 'This member is no longer at this gym.');
  const el = await checkEligibility(tx, { orgId, clientId: member.id, branchId: branch?.id ?? null, day: localDay(branch, gymTz), purpose: 'CHECKIN' });
  const why = String(reason || '').trim().slice(0, 300) || null;
  await recordDenied(tx, { orgId, branchId: branch?.id ?? null, member, method: 'qr_staff', actorUserId: actor.id, reasons: [{ code: 'STAFF_DENIED' }, ...el.reasons] });
  await writeLedger(tx, { useId, orgId, purpose: 'MEMBER_PASS', clientId: member.id, branchId: branch?.id ?? null, outcome: 'DENIED', usedBy: actor.id, expiresAt: pass.expiresAt });
  await audit(tx, { orgId, actor, ip, action: 'checkin.qr_denied', entityType: 'member', entityId: member.id, after: { branchId: branch?.id ?? null, reason: why } });
  return { result: 'DENIED', member: { id: member.id, name: member.name } };
}

/* ─────────────── method B: the gym's entrance code ─────────────── */

/** A fresh entrance code for a screen at the door (staff only; the route checks). */
export async function issueGymCode(q, { orgId, branchId = null, portal }) {
  if (!(await selfCheckinEnabled(q, orgId))) {
    throw new ServiceError(409, 'self_checkin_disabled', 'Member self check-in is turned off. The gym owner can turn it on.');
  }
  const { branch } = await resolveBranch(q, orgId, branchId);
  requireScope(portal, branch?.id ?? null, 'this branch');
  if (branch && branch.status !== 'ACTIVE') throw new ServiceError(409, 'branch_inactive', `${branch.name} is closed.`);
  const { token, expiresAt } = signQr('GYM_CODE', { orgId, branchId: branch?.id ?? null });
  return { token, expiresAt, refreshInSec: GYM_CODE_REFRESH_SEC, branch: branch ? { id: branch.id, name: branch.name } : null };
}

/**
 * A signed-in member scanned the entrance code. The member is the one in the
 * session token, never anyone named by the code.
 * Returns { result: 'CHECKED_IN' | 'DUPLICATE' | 'REFUSED', ... }; a refusal
 * is recorded (and committed) like any other refused entry.
 */
export async function selfCheckIn(tx, { orgId, clientId, code, gymTz }) {
  if (!(await selfCheckinEnabled(tx, orgId))) {
    throw new ServiceError(403, 'self_checkin_disabled', 'Self check-in is not turned on at this gym. Show your code at the desk instead.');
  }
  const v = verifyQr(code, 'GYM_CODE');
  if (!v.ok) throw new ServiceError(v.code === 'qr_expired' ? 410 : 422, v.code, v.message);
  if (v.payload.orgId !== orgId) throw new ServiceError(403, 'qr_other_gym', 'That code is for a different gym.');
  const { branch } = await resolveBranch(tx, orgId, v.payload.branchId);
  await lockMember(tx, orgId, clientId);
  const useId = `G:${v.payload.jti}:${clientId}`;
  if (await ledgerUse(tx, useId)) throw replayed();
  const member = await loadMember(tx, orgId, clientId);
  if (!member) throw new ServiceError(404, 'not_a_member', 'Check-in is for gym members.');
  const el = await checkEligibility(tx, { orgId, clientId, branchId: branch?.id ?? null, day: localDay(branch, gymTz), purpose: 'CHECKIN' });
  const branchOut = branch ? { id: branch.id, name: branch.name } : null;
  if (!el.ok) {
    await recordDenied(tx, { orgId, branchId: branch?.id ?? null, member, method: 'qr_self', actorUserId: member.user_id, reasons: el.reasons });
    await writeLedger(tx, { useId, orgId, purpose: 'GYM_CODE', clientId, branchId: branch?.id ?? null, outcome: 'DENIED', usedBy: member.user_id, expiresAt: v.payload.expiresAt });
    return { result: 'REFUSED', branch: branchOut, reasons: reasonsOut(el.reasons) };
  }
  const rec = await recordEntry(tx, {
    orgId, branchId: branch?.id ?? null, member, method: 'qr_self', actorUserId: member.user_id, attendanceDay: dayKey(new Date(), gymTz),
  });
  const result = rec.duplicate ? 'DUPLICATE' : 'CHECKED_IN';
  await writeLedger(tx, { useId, orgId, purpose: 'GYM_CODE', clientId, branchId: branch?.id ?? null, outcome: rec.duplicate ? 'DUPLICATE' : 'ADMITTED', usedBy: member.user_id, expiresAt: v.payload.expiresAt });
  return { result, branch: branchOut, checkedInAt: rec.at, membership: el.membership };
}

/* ─────────────── history ─────────────── */

/* A QR event is a manual access event whose payload names a QR method
   (written by recordEntry/recordDenied above, method first). No external
   event id is sent: the replay ledger already makes each use count once. */
const QR_EVENT = `e.source = 'manual' AND e.payload_json LIKE '{"method":"qr_%'`;
const EVENT_SELECT = `SELECT e.id, e.occurred_at, e.event_type, e.processing_status, e.payload_json, e.branch_id, e.client_id,
    u.name AS member_name, b.name AS branch_name
  FROM access_events e LEFT JOIN users u ON u.id = e.user_id LEFT JOIN branches b ON b.id = e.branch_id`;

function eventOut(e) {
  let p = {};
  try { p = JSON.parse(e.payload_json || '{}') || {}; } catch { p = {}; }
  const outcome = e.event_type === 'DENIED' ? 'REFUSED' : e.processing_status === 'IGNORED_DUPLICATE' ? 'DUPLICATE' : 'CHECKED_IN';
  return {
    id: e.id, at: e.occurred_at, outcome, method: p.method || null, reasons: Array.isArray(p.reasons) ? p.reasons : [],
    member: e.client_id ? { id: e.client_id, name: e.member_name || null } : null,
    branch: e.branch_id ? { id: e.branch_id, name: e.branch_name || null } : null,
  };
}

/** QR check-ins and refusals since `sinceIso`, newest first (staff screen). */
export async function recentCheckins(q, { orgId, sinceIso, branchScope = null, limit = 200 }) {
  const rows = await q.q(
    `${EVENT_SELECT} WHERE e.org_id = ? AND ${QR_EVENT} AND e.occurred_at >= ?
      ORDER BY e.occurred_at DESC LIMIT ?`, [orgId, sinceIso, limit]);
  return rows.filter((e) => branchScope == null || branchScope.includes(e.branch_id)).map(eventOut);
}

/** One member's own QR check-ins (member screen). */
export async function memberCheckins(q, { orgId, clientId, limit = 10 }) {
  const rows = await q.q(
    `${EVENT_SELECT} WHERE e.org_id = ? AND e.client_id = ? AND ${QR_EVENT}
      ORDER BY e.occurred_at DESC LIMIT ?`, [orgId, clientId, limit]);
  return rows.map(eventOut);
}

export async function checkinBranches(q, orgId) {
  return (await gymBranches(q, orgId)).map((b) => ({ id: b.id, name: b.name, status: b.status }));
}
