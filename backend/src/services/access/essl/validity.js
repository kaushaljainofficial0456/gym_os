// ============================================================
// MEMBERSHIP VALIDITY — who owns a member's expiry date, and what happens
// when the gym's eSSL system and Barbell disagree about it.
//
// FIELD OWNERSHIP is a per-connection decision (config.membership_source),
// never a race between two systems:
//
//   'barbell' (MODE B, the default)
//       Barbell's subscriptions are the truth. A validity window seen in
//       eSSL is compared and, if different, recorded as DRIFT -- nothing
//       is written to the membership. (Barbell may PUSH its own window to
//       eSSL; see commands.js.)
//
//   'essl' (MODE A)
//       The gym keeps managing memberships in its eSSL software. Barbell
//       follows -- carefully:
//         * a LATER end date (a renewal or extension) is applied to the
//           member's current Barbell membership, and recorded;
//         * an EARLIER end date is PROPOSED, never applied: cutting a paid
//           membership short is the owner's decision, not an import's;
//         * a member with no Barbell membership to update is PROPOSED as
//           NO_MEMBERSHIP -- Barbell never invents a subscription (with an
//           amount and plan it does not know) out of a date range;
//         * a membership somebody deliberately PAUSED or SUSPENDED is not
//           extended automatically either.
//
//   'off'  validity is not looked at.
//
// DATES ARE CALENDAR DAYS IN THE GYM'S TIMEZONE, compared as YYYY-MM-DD
// strings and written the same way -- never converted through a UTC
// instant, which is how an expiry silently moves by a day.
//
// IDEMPOTENT. The same window seen twice is one change row (unique
// idempotency key), and a replayed import is a no-op once applied. That
// is also what keeps the renewal-calling workflow from double-firing: it
// reads subscriptions.end_date, so an applied extension changes the one
// input it plans from, and a replay changes nothing.
// ============================================================
import { randomUUID } from 'node:crypto';
import { writeAudit } from '../audit.js';
import { isIsoDate } from './formats.js';

const nowIso = () => new Date().toISOString();
const day = (v) => (v ? String(v).slice(0, 10) : null);

/** Lifecycle states an automatic extension must not touch. */
const HANDS_OFF = new Set(['PAUSED', 'SUSPENDED', 'REFUND_PENDING', 'REFUNDED', 'CANCELLED', 'TRANSFERRED', 'PENDING_PAYMENT']);

export function membershipSourceOf(config) {
  const v = String(config?.membership_source || 'barbell');
  return ['barbell', 'essl', 'off'].includes(v) ? v : 'barbell';
}

/** The membership an external window should be compared with: the latest-ending, not cancelled. */
export async function currentSubscription(db, orgId, clientId) {
  return db.q1(
    `SELECT * FROM subscriptions WHERE org_id = ? AND client_id = ? AND status != 'cancelled'
      ORDER BY end_date DESC LIMIT 1`, [orgId, clientId]);
}

async function recordChange(db, change) {
  const ts = nowIso();
  try {
    await db.run(
      `INSERT INTO access_membership_changes (id, org_id, provider_id, external_member_id, client_id, subscription_id, kind, status,
         before_start, before_end, after_start, after_end, idempotency_key, reason, decided_by, decided_at, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [randomUUID(), change.orgId, change.providerId, change.externalMemberId, change.clientId, change.subscriptionId || null,
        change.kind, change.status, change.beforeStart || null, change.beforeEnd || null, change.afterStart || null,
        change.afterEnd || null, change.key, change.reason || null, change.decidedBy || null,
        change.status === 'APPLIED' ? ts : null, ts, ts]);
    return { created: true };
  } catch (e) {
    if (/UNIQUE|duplicate key/i.test(String(e?.message || ''))) return { created: false };
    throw e;
  }
}

/** Older open proposals for the same person are replaced by the newest observation. */
async function supersedeOpen(db, orgId, externalMemberId, exceptKey) {
  await db.run(
    `UPDATE access_membership_changes SET status = 'SUPERSEDED', updated_at = ?
      WHERE org_id = ? AND external_member_id = ? AND status = 'PROPOSED' AND idempotency_key != ?`,
    [nowIso(), orgId, externalMemberId, exceptKey]);
}

/**
 * Write a new end date onto a membership, as the existing renewal path
 * does: end_date and renewal_date move together, an EXPIRED membership
 * becomes ACTIVE again (a valid lifecycle transition) with a history row.
 */
export async function applyEndDate(db, { sub, orgId, newEnd, newStart = null, reason, actorUserId = null }) {
  return db.tx(async (tx) => {
    const fresh = await tx.q1('SELECT * FROM subscriptions WHERE id = ? AND org_id = ?', [sub.id, orgId]);
    if (!fresh) return { ok: false, reason: 'not_found' };
    const lifecycle = fresh.lifecycle_status || 'ACTIVE';
    const reactivate = lifecycle === 'EXPIRED' || fresh.status === 'expired';
    const start = newStart && newStart <= newEnd ? newStart : null;
    await tx.run(
      `UPDATE subscriptions SET end_date = ?, renewal_date = ?, start_date = COALESCE(?, start_date)
         ${reactivate ? ", status = 'active', lifecycle_status = 'ACTIVE'" : ''}
        WHERE id = ? AND org_id = ?`,
      [newEnd, newEnd, start, fresh.id, orgId]);
    if (reactivate) {
      await tx.run(
        `INSERT INTO membership_status_history (id, subscription_id, org_id, previous_status, new_status, reason, changed_by, created_at)
         VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, ?)`,
        [randomUUID(), fresh.id, orgId, lifecycle, reason, actorUserId, nowIso()]);
    }
    return { ok: true, reactivated: reactivate };
  });
}

/**
 * Compare one directory row's validity with Barbell and act per the
 * connection's ownership mode. Returns a short summary for the job log.
 */
export async function reconcileValidity(db, { provider, extMember, actorUserId = null, autoApply = true }) {
  const config = provider.config || {};
  const mode = membershipSourceOf(config);
  if (mode === 'off') return { action: 'off' };
  const validTo = extMember.valid_to;
  const validFrom = extMember.valid_from || null;
  if (!validTo) return { action: 'no_validity' };
  if (!isIsoDate(validTo) || (validFrom && !isIsoDate(validFrom))) return { action: 'invalid_dates' };
  if (extMember.match_status !== 'MATCHED' || !extMember.matched_user_id) return { action: 'unmatched' };

  const orgId = extMember.org_id;
  const client = await db.q1('SELECT id FROM clients WHERE user_id = ? AND org_id = ?', [extMember.matched_user_id, orgId]);
  if (!client) return { action: 'staff' };   // trainers / staff carry no membership
  const sub = await currentSubscription(db, orgId, client.id);
  const base = {
    orgId, providerId: provider.id, externalMemberId: extMember.id, clientId: client.id, subscriptionId: sub?.id || null,
    beforeStart: day(sub?.start_date), beforeEnd: day(sub?.end_date), afterStart: validFrom, afterEnd: validTo,
  };
  const window = `${validFrom || ''}..${validTo}`;

  if (mode === 'barbell') {
    if (!sub || day(sub.end_date) === validTo) return { action: 'in_sync' };
    const key = `drift:${extMember.id}:${sub.id}:${day(sub.end_date)}:${window}`;
    const r = await recordChange(db, { ...base, kind: 'DRIFT', status: 'INFO', key,
      reason: 'Barbell owns membership dates for this connection; the eSSL value was recorded, not applied.' });
    return { action: r.created ? 'drift_recorded' : 'drift_known' };
  }

  // mode === 'essl'
  if (!sub) {
    const key = `nomem:${extMember.id}:${window}`;
    await supersedeOpen(db, orgId, extMember.id, key);
    const r = await recordChange(db, { ...base, kind: 'NO_MEMBERSHIP', status: 'PROPOSED', key,
      reason: 'eSSL shows a membership window but this member has no Barbell membership to update. Create one, then re-check.' });
    return { action: r.created ? 'proposed_no_membership' : 'already_proposed' };
  }
  const currentEnd = day(sub.end_date);
  if (currentEnd === validTo) return { action: 'in_sync' };

  const lifecycle = sub.lifecycle_status || 'ACTIVE';
  // autoApply is false when the change was set off by someone who may not
  // change membership dates (a manager mapping a code): proposed instead.
  if (autoApply && validTo > currentEnd && !HANDS_OFF.has(lifecycle)) {
    const key = `ext:${extMember.id}:${sub.id}:${currentEnd}->${validTo}`;
    const r = await recordChange(db, { ...base, kind: 'EXTENSION', status: 'APPLIED', key,
      reason: `eSSL extended the membership from ${currentEnd} to ${validTo}.` });
    if (!r.created) return { action: 'already_applied' };
    await supersedeOpen(db, orgId, extMember.id, key);
    const applied = await applyEndDate(db, { sub, orgId, newEnd: validTo, reason: 'essl_extension', actorUserId });
    await writeAudit(db, {
      orgId, actorUserId, action: 'membership.extended_from_essl', entityType: 'subscription', entityId: sub.id,
      reason: `eSSL code ${extMember.external_user_id}`,
      before: { end: currentEnd, status: sub.status }, after: { end: validTo, reactivated: !!applied.reactivated },
    });
    return { action: 'extended', from: currentEnd, to: validTo, clientId: client.id };
  }

  const kind = validTo > currentEnd ? 'EXTENSION' : 'REDUCTION';
  const key = `prop:${extMember.id}:${sub.id}:${currentEnd}->${validTo}`;
  await supersedeOpen(db, orgId, extMember.id, key);
  const r = await recordChange(db, { ...base, kind, status: 'PROPOSED', key,
    reason: kind === 'REDUCTION'
      ? `eSSL shows an EARLIER end (${validTo}) than Barbell (${currentEnd}). Shortening a membership needs your approval.`
      : !autoApply
        ? `eSSL shows a later end (${validTo}). Mapped by a manager, so the extension waits for the owner.`
        : `The membership is ${lifecycle.toLowerCase().replace('_', ' ')}; extending it needs your approval.` });
  return { action: r.created ? 'proposed' : 'already_proposed', kind };
}

/**
 * The owner's decision on a PROPOSED change. Apply re-checks against the
 * membership as it is NOW: if it moved since the proposal (a renewal at
 * the desk, say), the proposal is stale and is superseded, not applied.
 */
export async function decideChange(db, { orgId, changeId, decision, actorUserId, reason = null }) {
  const ch = await db.q1('SELECT * FROM access_membership_changes WHERE id = ? AND org_id = ?', [changeId, orgId]);
  if (!ch) return { status: 404, error: 'Not found.' };
  if (ch.status !== 'PROPOSED') return { status: 409, error: `This change is already ${ch.status.toLowerCase()}.` };
  const ts = nowIso();
  if (decision === 'reject') {
    await db.run(`UPDATE access_membership_changes SET status = 'REJECTED', decided_by = ?, decided_at = ?, reason = COALESCE(?, reason), updated_at = ?
                   WHERE id = ?`, [actorUserId, ts, reason, ts, ch.id]);
    await writeAudit(db, { orgId, actorUserId, action: 'membership.essl_change_rejected', entityType: 'access_membership_change', entityId: ch.id, reason });
    return { change: await db.q1('SELECT * FROM access_membership_changes WHERE id = ?', [ch.id]) };
  }
  if (ch.kind === 'NO_MEMBERSHIP') {
    return { status: 400, error: 'Create the membership in Barbell first; this cannot be applied as a date change.' };
  }
  const sub = ch.subscription_id ? await db.q1('SELECT * FROM subscriptions WHERE id = ? AND org_id = ?', [ch.subscription_id, orgId]) : null;
  if (!sub || day(sub.end_date) !== ch.before_end) {
    await db.run(`UPDATE access_membership_changes SET status = 'SUPERSEDED', reason = ?, updated_at = ? WHERE id = ?`,
      ['The membership changed after this was proposed; nothing was applied.', ts, ch.id]);
    return { status: 409, error: 'The membership changed since this was proposed, so it was not applied.' };
  }
  if (!isIsoDate(ch.after_end)) return { status: 400, error: 'The proposed date is not valid.' };
  await applyEndDate(db, { sub, orgId, newEnd: ch.after_end, reason: 'essl_change_approved', actorUserId });
  await db.run(`UPDATE access_membership_changes SET status = 'APPLIED', decided_by = ?, decided_at = ?, updated_at = ? WHERE id = ?`,
    [actorUserId, ts, ts, ch.id]);
  await writeAudit(db, {
    orgId, actorUserId, action: 'membership.essl_change_applied', entityType: 'subscription', entityId: sub.id,
    reason, before: { end: ch.before_end }, after: { end: ch.after_end },
  });
  return { change: await db.q1('SELECT * FROM access_membership_changes WHERE id = ?', [ch.id]), clientId: ch.client_id };
}

export default { membershipSourceOf, currentSubscription, applyEndDate, reconcileValidity, decideChange };
