// ============================================================
// WHICH WAY DID THEY GO? -- shared by every provider that sends canonical
// events (canonical.js). The eSSL terminal route (routes/adms.js) keeps its
// own long-tested copy of the same rule for ADMS status codes.
//
// In order:
//   1. a denied or unclassified event is never a visit (DENIED / UNKNOWN);
//   2. a reader installed one-way says what it means (device.direction);
//   3. the device's own in/out (e.g. Hikvision attendanceStatus);
//   4. otherwise, in 'toggle' mode (one terminal, nobody presses a key):
//      a punch while inside is the way out -- except a second punch within
//      two minutes of arriving, which is the same arrival scanned twice;
//   5. otherwise UNKNOWN, which is stored and never moves presence.
// ============================================================
import { resolveMember } from './ingest.js';
import { RE_ENTRY_RECONCILE_MS } from './presence.js';

/** Two punches this close together are one arrival scanned twice. */
export const DOUBLE_PUNCH_MS = 2 * 60 * 1000;

export async function decideEventType(db, {
  orgId, providerId, branchId = null, deviceUserId, occurredAt, device = null, kind, direction = null, punchMode = 'toggle',
}) {
  if (kind === 'denied') return 'DENIED';
  if (kind !== 'granted') return 'UNKNOWN';
  if (device?.direction === 'entry') return 'ENTRY';
  if (device?.direction === 'exit') return 'EXIT';
  if (direction === 'in') return 'ENTRY';
  if (direction === 'out') return 'EXIT';
  if (punchMode !== 'toggle') return 'UNKNOWN';
  const { userId } = await resolveMember(db, { orgId, providerId, externalUserId: deviceUserId });
  if (!userId) return 'ENTRY';   // unmatched: stored for later mapping, replayed as an arrival
  const branch = device?.branch_id ?? branchId ?? null;
  const open = branch
    ? await db.q1(`SELECT entered_at FROM gym_presence_sessions WHERE org_id = ? AND user_id = ? AND branch_id = ? AND status = 'OPEN'`, [orgId, userId, branch])
    : await db.q1(`SELECT entered_at FROM gym_presence_sessions WHERE org_id = ? AND user_id = ? AND branch_id IS NULL AND status = 'OPEN'`, [orgId, userId]);
  if (!open) return 'ENTRY';
  const sinceEntry = Date.parse(occurredAt) - Date.parse(open.entered_at);
  // Earlier than the open arrival (a late, out-of-order punch) or a double
  // scan: not a departure.
  if (sinceEntry < DOUBLE_PUNCH_MS) return 'ENTRY';
  // An "open visit" hours old is a missed exit, not someone still inside --
  // the same threshold presence.js uses to reconcile it. Without this, a
  // punch delivered days late left a visit open and the member's NEXT
  // arrival was read as a departure.
  if (sinceEntry >= RE_ENTRY_RECONCILE_MS) return 'ENTRY';
  return 'EXIT';
}

export default { decideEventType, DOUBLE_PUNCH_MS };
