// ============================================================
// CLASS BOOKING -- shared pieces: lookups, the shapes the API returns, and
// the checks both the catalog (classes, timetables, sessions) and bookings
// need. docs/GYM_OPERATIONS.md §5.4.
//
// Every query filters by org_id from the verified token; on PostgreSQL the
// callers also run inside orgRead/orgWrite, so row-level security backs
// that filter up.
// ============================================================
import { ServiceError } from '../../utils/serviceError.js';
import { getOrgTz } from '../../utils/time.js';

/** Bookings that hold a place (a seat or a waitlist spot) or record one. */
export const ACTIVE_BOOKING = ['BOOKED', 'WAITLISTED', 'ATTENDED', 'NO_SHOW'];
/** How far ahead sessions are generated from a timetable, at most. */
export const HORIZON_DAYS = 90;

export const iso = (d) => new Date(d).toISOString();
export const addMinutes = (isoStr, min) => new Date(new Date(isoStr).getTime() + min * 60_000).toISOString();
export const durationOf = (s) => Math.round((Date.parse(s.ends_at) - Date.parse(s.starts_at)) / 60_000);
const n = (v) => (v == null ? 0 : Number(v));

export function isUniqueViolation(e) {
  const msg = String(e?.message || e || '');
  return /UNIQUE constraint failed/i.test(msg) || /duplicate key value violates unique constraint/i.test(msg) || e?.code === '23505';
}

/* ─────────────── lookups ─────────────── */

/** The timezone a session at this branch runs in: the branch's, else the gym's. */
export async function tzFor(q, orgId, branchId) {
  if (branchId) {
    const b = await q.q1('SELECT timezone FROM branches WHERE id = ? AND org_id = ?', [branchId, orgId]);
    if (b?.timezone) return b.timezone;
  }
  return getOrgTz(q, orgId);
}

/** A branch of this gym that is open, or a 422. */
export async function requireBranch(q, orgId, branchId) {
  if (!branchId) return null;
  const b = await q.q1('SELECT id, name, status, timezone FROM branches WHERE id = ? AND org_id = ?', [branchId, orgId]);
  if (!b) throw new ServiceError(422, 'invalid_branch', 'That branch does not belong to this gym.');
  if (b.status !== 'ACTIVE') throw new ServiceError(422, 'branch_inactive', 'That branch is not open.');
  return b;
}

/** A coach of this gym (an active trainer, or the owner), or a 422. */
export async function requireTrainer(q, orgId, trainerId) {
  if (!trainerId) return null;
  const t = await q.q1(
    `SELECT id, name FROM users WHERE id = ? AND org_id = ? AND role IN ('TRAINER','GYM_OWNER') AND active = 1`, [trainerId, orgId]);
  if (!t) throw new ServiceError(422, 'invalid_trainer', 'That coach is not an active trainer at this gym.');
  return t;
}

export async function loadType(q, orgId, typeId) {
  const t = await q.q1('SELECT * FROM class_types WHERE id = ? AND org_id = ?', [typeId, orgId]);
  if (!t) throw new ServiceError(404, 'class_type_not_found', 'Class not found.');
  return t;
}

export async function loadSchedule(q, orgId, scheduleId) {
  const s = await q.q1('SELECT * FROM class_schedules WHERE id = ? AND org_id = ?', [scheduleId, orgId]);
  if (!s) throw new ServiceError(404, 'schedule_not_found', 'Timetable entry not found.');
  return s;
}

export async function loadSession(q, orgId, sessionId) {
  const s = await q.q1('SELECT * FROM class_sessions WHERE id = ? AND org_id = ?', [sessionId, orgId]);
  if (!s) throw new ServiceError(404, 'session_not_found', 'Class session not found.');
  return s;
}

/**
 * Refuse a coach being in two places at once: another SCHEDULED session of
 * the same coach overlapping [startsAt, endsAt).
 */
export async function assertTrainerFree(q, orgId, { trainerId, startsAt, endsAt, exceptId = null }) {
  if (!trainerId) return;
  const clash = await q.q1(
    `SELECT s.id, s.local_date, s.local_time, t.name FROM class_sessions s JOIN class_types t ON t.id = s.class_type_id
      WHERE s.org_id = ? AND s.trainer_id = ? AND s.status = 'SCHEDULED' AND s.starts_at < ? AND s.ends_at > ?${exceptId ? ' AND s.id <> ?' : ''}
      LIMIT 1`, exceptId ? [orgId, trainerId, endsAt, startsAt, exceptId] : [orgId, trainerId, endsAt, startsAt]);
  if (clash) {
    throw new ServiceError(409, 'trainer_busy', `That coach already has ${clash.name} on ${clash.local_date} at ${clash.local_time}.`, { conflictSessionId: clash.id });
  }
}

/* ─────────────── what the API returns ─────────────── */

export const typeOut = (t) => ({
  id: t.id,
  name: t.name,
  description: t.description || null,
  category: t.category || null,
  color: t.color || null,
  defaultDurationMin: n(t.default_duration_min),
  defaultCapacity: n(t.default_capacity),
  status: t.status,
  createdAt: t.created_at,
  updatedAt: t.updated_at,
});

export const scheduleOut = (s) => ({
  id: s.id,
  classTypeId: s.class_type_id,
  className: s.class_name ?? null,
  color: s.color ?? null,
  branchId: s.branch_id || null,
  branchName: s.branch_name ?? null,
  trainerId: s.trainer_id || null,
  trainerName: s.trainer_name ?? null,
  weekday: n(s.weekday),
  startTime: s.start_time,
  durationMin: n(s.duration_min),
  capacity: n(s.capacity),
  waitlistCapacity: n(s.waitlist_capacity),
  bookingWindowDays: n(s.booking_window_days),
  cancelCutoffMin: n(s.cancel_cutoff_min),
  validFrom: s.valid_from,
  validUntil: s.valid_until || null,
  status: s.status,
  createdAt: s.created_at,
  updatedAt: s.updated_at,
});

export const sessionOut = (s) => ({
  id: s.id,
  classTypeId: s.class_type_id,
  name: s.class_name ?? null,
  category: s.category ?? null,
  color: s.color ?? null,
  description: s.class_description ?? null,
  kind: s.kind,
  scheduleId: s.schedule_id || null,
  branchId: s.branch_id || null,
  branchName: s.branch_name ?? null,
  trainerId: s.trainer_id || null,
  trainerName: s.trainer_name ?? null,
  startsAt: s.starts_at,
  endsAt: s.ends_at,
  date: s.local_date,
  time: s.local_time,
  durationMin: durationOf(s),
  timezone: s.timezone,
  capacity: n(s.capacity),
  booked: n(s.booked_count),
  spotsLeft: Math.max(0, n(s.capacity) - n(s.booked_count)),
  waitlistCapacity: n(s.waitlist_capacity),
  waitlisted: n(s.waitlisted_count),
  bookingWindowDays: n(s.booking_window_days),
  cancelCutoffMin: n(s.cancel_cutoff_min),
  notes: s.notes || null,
  status: s.status,
  cancelReason: s.cancel_reason || null,
  cancelledAt: s.cancelled_at || null,
});

export const bookingOut = (b) => ({
  id: b.id,
  sessionId: b.session_id,
  clientId: b.client_id,
  memberName: b.member_name ?? null,
  memberEmail: b.member_email ?? null,
  status: b.status,
  source: b.source,
  bookedAt: b.booked_at,
  waitlistedAt: b.waitlisted_at || null,
  promotedAt: b.promoted_at || null,
  cancelledAt: b.cancelled_at || null,
  cancelReason: b.cancel_reason || null,
  attendedAt: b.attended_at || null,
  markedAt: b.marked_at || null,
});

/** SELECT list + joins that give a session row its display fields. */
export const SESSION_SELECT = `
  SELECT s.*, t.name AS class_name, t.category, t.color, t.description AS class_description,
         u.name AS trainer_name, b.name AS branch_name
    FROM class_sessions s
    JOIN class_types t ON t.id = s.class_type_id
    LEFT JOIN users u ON u.id = s.trainer_id
    LEFT JOIN branches b ON b.id = s.branch_id`;

export async function sessionView(q, orgId, sessionId) {
  const s = await q.q1(`${SESSION_SELECT} WHERE s.id = ? AND s.org_id = ?`, [sessionId, orgId]);
  if (!s) throw new ServiceError(404, 'session_not_found', 'Class session not found.');
  return s;
}
