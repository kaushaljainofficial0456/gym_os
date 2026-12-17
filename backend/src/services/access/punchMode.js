// ============================================================
// PUNCH MODE — which way a punch went, on a terminal that does not say.
//
// Most gyms have one fingerprint or face terminal at reception, and
// members use it on the way in AND on the way out. The terminal knows a
// person matched; it usually does not know -- or is not told -- which way
// they were going. Every vendor adapter for such terminals has the same
// three questions to answer, and this module is the one answer to each,
// so an eSSL terminal and the next vendor's behave alike:
//
//   1. A reader installed as entry-only or exit-only says so itself, and
//      that beats anything the punch claims.
//   2. TOGGLE mode (the common gym): a punch while the member is inside is
//      the way out; while outside, the way in. Except --
//   3. DOUBLE PUNCH: two punches seconds apart are one arrival scanned
//      twice, not an arrival and a departure. Without this, toggle mode
//      would check a member straight back out at the door.
//
//   STATUS mode: the member pressed an In / Out key, and the vendor's own
//   status code decides. Reading that code is vendor-specific (ZKTeco's is
//   admsStatusDirection in adms.js), so adapters pass in what it means as
//   `statusDirection` and this module never sees a vendor code.
//
// Plus one guard every terminal needs: a device clock that has run fast
// writes punches "in the future", which would wedge the presence state
// machine. Those are refused and reported by the caller.
//
// Extracted unchanged from the ADMS route (routes/adms.js), which still
// behaves exactly as it did; this is now the shared implementation.
// ============================================================
import { resolveMember } from './ingest.js';

/** Two punches by one member this close together are one arrival scanned
 *  twice, not an arrival and a departure. */
export const DOUBLE_PUNCH_MS = 2 * 60 * 1000;

/** How far ahead of the server clock a punch may be before it is refused. */
export const MAX_CLOCK_AHEAD_MS = 15 * 60 * 1000;

export const PUNCH_MODES = Object.freeze(['toggle', 'status']);

/**
 * A connection's configured mode. Toggle unless the owner said members
 * press In / Out: one terminal at reception with no keys pressed is the
 * common gym, and read as 'status' every one of its punches would be an
 * arrival.
 */
export function normalizePunchMode(value) {
  return value === 'status' ? 'status' : 'toggle';
}

/** True when a punch is stamped further ahead of `nowMs` than a sane clock allows. */
export function isClockAhead(occurredAt, nowMs = Date.now()) {
  return Date.parse(occurredAt) > nowMs + MAX_CLOCK_AHEAD_MS;
}

/**
 * Direction from what is already known, without the database.
 *
 * `statusDirection` is the adapter's reading of the vendor's own state
 * code -- 'ENTRY' | 'EXIT' | 'UNKNOWN' -- and is used only in status mode.
 */
export function resolvePunchDirection({ device, punchMode = 'status', isInside = false, statusDirection = 'UNKNOWN' }) {
  if (device?.direction === 'entry') return 'ENTRY';
  if (device?.direction === 'exit') return 'EXIT';
  if (punchMode === 'toggle') return isInside ? 'EXIT' : 'ENTRY';
  return statusDirection || 'UNKNOWN';
}

/**
 * The member's open visit at this branch, if they are inside -- or null,
 * including when the identifier is not mapped to anyone yet.
 *
 * branch_id NULL (a single-branch gym) is matched with IS NULL: `= NULL`
 * is never true in SQL, and would make every member look outside.
 */
export async function openVisitFor(db, { orgId, providerId, branchId = null, externalUserId }) {
  const { userId } = await resolveMember(db, { orgId, providerId, externalUserId });
  if (!userId) return null;
  return branchId
    ? db.q1(`SELECT entered_at FROM gym_presence_sessions
              WHERE org_id = ? AND user_id = ? AND branch_id = ? AND status = 'OPEN'`, [orgId, userId, branchId])
    : db.q1(`SELECT entered_at FROM gym_presence_sessions
              WHERE org_id = ? AND user_id = ? AND branch_id IS NULL AND status = 'OPEN'`, [orgId, userId]);
}

/**
 * Which way one punch went: 'ENTRY' | 'EXIT' | 'UNKNOWN'.
 *
 * Call punches IN ORDER: in toggle mode each punch's meaning depends on
 * the presence state the previous one left behind.
 */
export async function resolvePunchType(db, {
  orgId, providerId, branchId = null, externalUserId, occurredAt, device, punchMode, statusDirection = 'UNKNOWN',
}) {
  if (normalizePunchMode(punchMode) !== 'toggle') {
    return resolvePunchDirection({ device, punchMode: 'status', statusDirection });
  }
  const open = await openVisitFor(db, { orgId, providerId, branchId, externalUserId });
  const doubleScan = open && Date.parse(occurredAt) - Date.parse(open.entered_at) < DOUBLE_PUNCH_MS;
  if (doubleScan) return 'ENTRY';
  return resolvePunchDirection({ device, punchMode: 'toggle', isInside: !!open, statusDirection });
}

export default {
  DOUBLE_PUNCH_MS, MAX_CLOCK_AHEAD_MS, PUNCH_MODES,
  normalizePunchMode, isClockAhead, resolvePunchDirection, openVisitFor, resolvePunchType,
};
