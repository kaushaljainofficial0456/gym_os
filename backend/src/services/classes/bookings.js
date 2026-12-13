// ============================================================
// CLASS BOOKINGS -- booking, cancelling, the waitlist and attendance
// (docs/GYM_OPERATIONS.md §5.4).
//
// HOW A SEAT CAN NEVER BE SOLD TWICE
//   * A seat is taken with ONE conditional statement:
//       UPDATE class_sessions SET booked_count = booked_count + 1
//        WHERE id = ? AND status = 'SCHEDULED' AND booked_count < capacity
//     and only a row it changed gets a booking. The CHECK on class_sessions
//     (booked_count <= capacity) backs that up: even a buggy future caller
//     cannot store an overbooked session. The waitlist works the same way
//     with waitlisted_count / waitlist_capacity.
//   * One active booking per member per session is a partial UNIQUE index
//     (idx_class_bookings_active), so a double-tap cannot create two.
//   * On PostgreSQL every write here takes its locks in ONE order --
//     the member's clients row, then the session row, then booking rows --
//     so two requests for the same member, or the same class, queue
//     instead of deadlocking or reading a stale count. SQLite has one
//     connection and these transactions do no I/O, so each runs whole
//     before the next starts.
//   * Counter, booking row and waitlist promotion change in the SAME
//     transaction: a failure leaves no half-booked seat behind.
//
// Every function takes a transaction (or, for reads, a query handle) and
// the org id from the verified token. Notifications are NOT sent here:
// writes return `notices` for the router to send after the commit.
// ============================================================
import { id } from '../../ids.js';
import { dayKey, shiftDayKey } from '../../utils/time.js';
import { ServiceError } from '../../utils/serviceError.js';
import { audit } from '../manager/audit.js';
import { eligibilityContext, evaluateEligibility } from '../eligibility/memberEligibility.js';
import {
  ACTIVE_BOOKING, SESSION_SELECT, addMinutes, bookingOut, loadSession, sessionOut, sessionView,
} from './shared.js';

const pg = (q) => q.driver === 'postgres';
const nowIso = (now) => now.toISOString();
const ACTIVE_IN = `(${ACTIVE_BOOKING.map((s) => `'${s}'`).join(',')})`;

/** Lock order, PostgreSQL: member, then session, then booking rows. */
async function lockMember(q, orgId, clientId) {
  if (pg(q)) await q.q1('SELECT id FROM clients WHERE id = ? AND org_id = ? FOR UPDATE', [clientId, orgId]);
}
async function lockSession(q, orgId, sessionId) {
  const s = await q.q1(`SELECT * FROM class_sessions WHERE id = ? AND org_id = ?${pg(q) ? ' FOR UPDATE' : ''}`, [sessionId, orgId]);
  if (!s) throw new ServiceError(404, 'session_not_found', 'Class session not found.');
  return s;
}

const started = (s, now) => Date.parse(s.starts_at) <= now.getTime();

/**
 * Can anyone book this session right now, and would they get a seat or a
 * waitlist place? Staff bookings ignore the booking window (a member on the
 * phone asking for next month's class); nothing else.
 * Returns { ok, action: 'BOOK' | 'WAITLIST' | null, code, message, opensOn }.
 */
export function bookability(s, { now = new Date(), staff = false } = {}) {
  if (s.status !== 'SCHEDULED') return { ok: false, action: null, code: 'session_cancelled', message: 'This class was cancelled.' };
  if (started(s, now)) return { ok: false, action: null, code: 'session_started', message: 'This class has already started.' };
  const today = dayKey(now, s.timezone);
  const window = Number(s.booking_window_days);
  if (!staff && s.local_date > shiftDayKey(today, window)) {
    const opensOn = shiftDayKey(s.local_date, -window);
    return { ok: false, action: null, code: 'outside_window', message: `Booking opens on ${opensOn}.`, opensOn };
  }
  if (Number(s.booked_count) < Number(s.capacity)) return { ok: true, action: 'BOOK', code: null, message: null };
  if (Number(s.waitlisted_count) < Number(s.waitlist_capacity)) return { ok: true, action: 'WAITLIST', code: null, message: null };
  return { ok: false, action: null, code: 'full', message: Number(s.waitlist_capacity) ? 'This class and its waitlist are full.' : 'This class is full.' };
}

/** The member's booking or waitlist place that overlaps this session, if any. */
async function overlapping(q, orgId, clientId, s, statuses = ['BOOKED', 'WAITLISTED']) {
  return q.q1(
    `SELECT b.id, s.local_date, s.local_time, t.name FROM class_bookings b
       JOIN class_sessions s ON s.id = b.session_id JOIN class_types t ON t.id = s.class_type_id
      WHERE b.org_id = ? AND b.client_id = ? AND b.status IN (${statuses.map(() => '?').join(',')}) AND s.status = 'SCHEDULED'
        AND s.id <> ? AND s.starts_at < ? AND s.ends_at > ?
      LIMIT 1`, [orgId, clientId, ...statuses, s.id, s.ends_at, s.starts_at]);
}

async function activeBooking(q, orgId, sessionId, clientId) {
  return q.q1(`SELECT * FROM class_bookings WHERE org_id = ? AND session_id = ? AND client_id = ? AND status IN ${ACTIVE_IN}`, [orgId, sessionId, clientId]);
}

/** 1-based place in the queue (waitlisted earlier, then id, first). */
export async function waitlistPosition(q, b) {
  if (b.status !== 'WAITLISTED') return null;
  const r = await q.q1(
    `SELECT COUNT(*) AS n FROM class_bookings WHERE session_id = ? AND org_id = ? AND status = 'WAITLISTED'
        AND (waitlisted_at < ? OR (waitlisted_at = ? AND id < ?))`, [b.session_id, b.org_id, b.waitlisted_at, b.waitlisted_at, b.id]);
  return Number(r?.n || 0) + 1;
}

const when = (s) => `${s.local_date} at ${s.local_time}`;

/* ─────────────── book ─────────────── */

/**
 * Book `clientId` into a session: a seat if there is one, else a waitlist
 * place if the class has a waitlist, else 409 full.
 * Already booked (a double-tap, a retry): the existing booking, unchanged,
 * with alreadyBooked: true -- never a second row.
 * `actor` is who did it; `source` 'MEMBER' (the member themself) or 'STAFF'.
 */
export async function bookSession(tx, { orgId, sessionId, clientId, actor, source = 'MEMBER', now = new Date(), ip = null }) {
  await lockMember(tx, orgId, clientId);
  const s = await lockSession(tx, orgId, sessionId);
  const existing = await activeBooking(tx, orgId, sessionId, clientId);
  if (existing) return { booking: existing, alreadyBooked: true, position: await waitlistPosition(tx, existing), notices: [] };

  const b = bookability(s, { now, staff: source === 'STAFF' });
  if (!b.ok && b.code !== 'full') throw new ServiceError(409, b.code, b.message, b.opensOn ? { opensOn: b.opensOn } : undefined);

  const ctx = await eligibilityContext(tx, { orgId, clientId, purpose: 'BOOKING' });
  const el = await evaluateEligibility(ctx, { day: s.local_date, branchId: s.branch_id });
  if (!el.ok) throw new ServiceError(403, 'not_eligible', el.reasons[0].message, { reasons: el.reasons });

  const clash = await overlapping(tx, orgId, clientId, s);
  if (clash) throw new ServiceError(409, 'overlap', `Already booked into ${clash.name} on ${clash.local_date} at ${clash.local_time}, which overlaps this class.`, { conflictBookingId: clash.id });

  const ts = nowIso(now);
  let status = null;
  const seat = await tx.run(
    `UPDATE class_sessions SET booked_count = booked_count + 1, updated_at = ?
      WHERE id = ? AND org_id = ? AND status = 'SCHEDULED' AND booked_count < capacity`, [ts, s.id, orgId]);
  if (seat.changes) status = 'BOOKED';
  else {
    const wait = await tx.run(
      `UPDATE class_sessions SET waitlisted_count = waitlisted_count + 1, updated_at = ?
        WHERE id = ? AND org_id = ? AND status = 'SCHEDULED' AND waitlisted_count < waitlist_capacity`, [ts, s.id, orgId]);
    if (wait.changes) status = 'WAITLISTED';
  }
  if (!status) throw new ServiceError(409, 'full', Number(s.waitlist_capacity) ? 'This class and its waitlist are full.' : 'This class is full.');

  const bookingId = id('cbk');
  await tx.run(
    `INSERT INTO class_bookings (id, org_id, session_id, client_id, user_id, status, source, booked_by, booked_at, waitlisted_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [bookingId, orgId, s.id, clientId, el.member.userId, status, source, actor?.id || null, ts, status === 'WAITLISTED' ? ts : null, ts]);
  const booking = await tx.q1('SELECT * FROM class_bookings WHERE id = ?', [bookingId]);

  const notices = [];
  if (source === 'STAFF') {
    await audit(tx, { orgId, actor, action: 'class.booking.created', entityType: 'class_booking', entityId: bookingId, after: { sessionId: s.id, clientId, status }, ip });
    const v = await sessionView(tx, orgId, s.id);
    notices.push({
      userId: el.member.userId,
      type: status === 'BOOKED' ? 'class_booked' : 'class_waitlisted',
      title: status === 'BOOKED' ? `You're booked: ${v.class_name}` : `You're on the waitlist: ${v.class_name}`,
      body: `${when(v)}. Booked for you by the gym.`,
      data: { link: '/app/client/classes', sessionId: s.id },
    });
  }
  return { booking, alreadyBooked: false, position: await waitlistPosition(tx, booking), notices };
}

/* ─────────────── waitlist ─────────────── */

/**
 * Fill free seats from the waitlist, first come first served. A waitlisted
 * member who could not book right now (membership lapsed, a document to
 * sign, booked into an overlapping class) is skipped and keeps their place;
 * the next one is offered the seat. Runs inside the caller's transaction,
 * which already holds the session lock. Returns notices for the promoted.
 */
export async function promoteWaitlist(tx, { orgId, sessionId, now = new Date() }) {
  const notices = [];
  let s = await tx.q1('SELECT * FROM class_sessions WHERE id = ? AND org_id = ?', [sessionId, orgId]);
  if (!s || s.status !== 'SCHEDULED' || started(s, now)) return notices;
  if (Number(s.booked_count) >= Number(s.capacity) || Number(s.waitlisted_count) <= 0) return notices;
  const waiting = await tx.q(
    `SELECT * FROM class_bookings WHERE session_id = ? AND org_id = ? AND status = 'WAITLISTED' ORDER BY waitlisted_at, id`, [sessionId, orgId]);
  let name = null;
  for (const w of waiting) {
    if (Number(s.booked_count) >= Number(s.capacity)) break;
    const ctx = await eligibilityContext(tx, { orgId, clientId: w.client_id, purpose: 'BOOKING' });
    const el = await evaluateEligibility(ctx, { day: s.local_date, branchId: s.branch_id });
    if (!el.ok) continue;
    if (await overlapping(tx, orgId, w.client_id, s, ['BOOKED'])) continue;
    const ts = nowIso(now);
    const u = await tx.run(`UPDATE class_bookings SET status = 'BOOKED', promoted_at = ?, updated_at = ? WHERE id = ? AND status = 'WAITLISTED'`, [ts, ts, w.id]);
    if (!u.changes) continue;
    const c = await tx.run(
      `UPDATE class_sessions SET booked_count = booked_count + 1, waitlisted_count = waitlisted_count - 1, updated_at = ?
        WHERE id = ? AND org_id = ? AND booked_count < capacity AND waitlisted_count > 0`, [ts, sessionId, orgId]);
    // The session lock is held, so this cannot miss; if it ever does, throw
    // so the whole transaction (including the booking change) rolls back.
    if (!c.changes) throw new Error(`class_sessions ${sessionId}: counters out of step during waitlist promotion`);
    s = { ...s, booked_count: Number(s.booked_count) + 1, waitlisted_count: Number(s.waitlisted_count) - 1 };
    name ??= (await sessionView(tx, orgId, sessionId)).class_name;
    notices.push({
      userId: w.user_id,
      type: 'class_waitlist_promoted',
      title: `A spot opened up: you're booked into ${name}`,
      body: `${when(s)}. Cancel in the app if you can no longer make it.`,
      data: { link: '/app/client/classes', sessionId },
    });
  }
  return notices;
}

/* ─────────────── cancel ─────────────── */

/**
 * Cancel a booking or leave the waitlist. A seat given up inside the
 * session's cancellation cutoff is recorded as LATE_CANCELLED (staff may
 * waive that); the freed seat goes to the waitlist in the same transaction.
 * `clientId` restricts it to the member's own booking (member routes).
 * Cancelling an already-cancelled booking is a no-op (alreadyCancelled).
 */
export async function cancelBooking(tx, { orgId, bookingId, actor, clientId = null, staff = false, waiveLate = false, reason = null, now = new Date(), ip = null }) {
  const first = await tx.q1('SELECT * FROM class_bookings WHERE id = ? AND org_id = ?', [bookingId, orgId]);
  if (!first || (clientId && first.client_id !== clientId)) throw new ServiceError(404, 'booking_not_found', 'Booking not found.');
  await lockMember(tx, orgId, first.client_id);
  const s = await lockSession(tx, orgId, first.session_id);
  const b = await tx.q1('SELECT * FROM class_bookings WHERE id = ? AND org_id = ?', [bookingId, orgId]);
  if (b.status === 'CANCELLED' || b.status === 'LATE_CANCELLED') return { booking: b, alreadyCancelled: true, late: b.status === 'LATE_CANCELLED', notices: [] };
  if (b.status !== 'BOOKED' && b.status !== 'WAITLISTED') {
    throw new ServiceError(409, 'not_cancellable', 'Attendance has already been recorded for this booking.');
  }
  if (started(s, now)) throw new ServiceError(409, 'session_started', 'This class has already started.');

  const cutoffAt = Date.parse(addMinutes(s.starts_at, -Number(s.cancel_cutoff_min)));
  const late = b.status === 'BOOKED' && now.getTime() >= cutoffAt && !(staff && waiveLate);
  const status = late ? 'LATE_CANCELLED' : 'CANCELLED';
  const ts = nowIso(now);
  const u = await tx.run(
    `UPDATE class_bookings SET status = ?, cancelled_at = ?, cancelled_by = ?, cancel_reason = ?, updated_at = ?
      WHERE id = ? AND org_id = ? AND status = ?`,
    [status, ts, actor?.id || null, reason || (staff ? 'staff' : 'member'), ts, b.id, orgId, b.status]);
  if (!u.changes) throw new ServiceError(409, 'booking_changed', 'This booking just changed. Refresh and try again.');
  const counter = b.status === 'BOOKED' ? 'booked_count' : 'waitlisted_count';
  const c = await tx.run(`UPDATE class_sessions SET ${counter} = ${counter} - 1, updated_at = ? WHERE id = ? AND org_id = ? AND ${counter} > 0`, [ts, s.id, orgId]);
  if (!c.changes) throw new Error(`class_sessions ${s.id}: ${counter} out of step on cancel`);

  const notices = b.status === 'BOOKED' ? await promoteWaitlist(tx, { orgId, sessionId: s.id, now }) : [];
  if (staff) {
    await audit(tx, { orgId, actor, action: 'class.booking.cancelled', entityType: 'class_booking', entityId: b.id, before: { status: b.status }, after: { status, reason: reason || null }, ip });
    const v = await sessionView(tx, orgId, s.id);
    notices.push({
      userId: b.user_id,
      type: 'class_booking_cancelled',
      title: `Booking cancelled: ${v.class_name}`,
      body: `Your gym cancelled your ${b.status === 'BOOKED' ? 'booking' : 'waitlist place'} for ${when(v)}.`,
      data: { link: '/app/client/classes', sessionId: s.id },
    });
  }
  const booking = await tx.q1('SELECT * FROM class_bookings WHERE id = ?', [b.id]);
  return { booking, alreadyCancelled: false, late, notices };
}

/* ─────────────── attendance ─────────────── */

export const ATTENDANCE_MARKS = ['ATTENDED', 'NO_SHOW', 'BOOKED'];
const MARK_OPENS_MIN = 60;

/**
 * Mark a booked member ATTENDED or NO_SHOW (or back to BOOKED to undo).
 * Opens an hour before the class; NO_SHOW only once it has started.
 * `trainerId` restricts it to that coach's own classes (trainer routes).
 */
export async function markAttendance(tx, { orgId, bookingId, status, actor, trainerId = null, now = new Date(), ip = null }) {
  if (!ATTENDANCE_MARKS.includes(status)) throw new ServiceError(422, 'invalid_status', 'Unknown attendance mark.');
  const first = await tx.q1('SELECT * FROM class_bookings WHERE id = ? AND org_id = ?', [bookingId, orgId]);
  if (!first) throw new ServiceError(404, 'booking_not_found', 'Booking not found.');
  const s = await lockSession(tx, orgId, first.session_id);
  if (trainerId && s.trainer_id !== trainerId) throw new ServiceError(404, 'booking_not_found', 'Booking not found.');
  const b = await tx.q1('SELECT * FROM class_bookings WHERE id = ? AND org_id = ?', [bookingId, orgId]);
  if (!['BOOKED', 'ATTENDED', 'NO_SHOW'].includes(b.status)) throw new ServiceError(409, 'not_markable', 'Only a booked member can be marked.');
  if (s.status !== 'SCHEDULED') throw new ServiceError(409, 'session_cancelled', 'This class was cancelled.');
  if (now.getTime() < Date.parse(s.starts_at) - MARK_OPENS_MIN * 60_000) throw new ServiceError(409, 'too_early', 'Attendance opens an hour before the class.');
  if (status === 'NO_SHOW' && !started(s, now)) throw new ServiceError(409, 'too_early', 'A no-show can be marked once the class has started.');
  if (b.status === status) return { booking: b, changed: false };
  const ts = nowIso(now);
  const u = await tx.run(
    `UPDATE class_bookings SET status = ?, attended_at = ?, marked_by = ?, marked_at = ?, updated_at = ? WHERE id = ? AND org_id = ? AND status = ?`,
    [status, status === 'ATTENDED' ? ts : null, status === 'BOOKED' ? null : (actor?.id || null), status === 'BOOKED' ? null : ts, ts, b.id, orgId, b.status]);
  if (!u.changes) throw new ServiceError(409, 'booking_changed', 'This booking just changed. Refresh and try again.');
  await audit(tx, { orgId, actor, action: 'class.attendance.marked', entityType: 'class_booking', entityId: b.id, before: { status: b.status }, after: { status }, ip });
  return { booking: await tx.q1('SELECT * FROM class_bookings WHERE id = ?', [b.id]), changed: true };
}

/* ─────────────── reads ─────────────── */

const BOOKING_SELECT = `
  SELECT b.*, u.name AS member_name, u.email AS member_email
    FROM class_bookings b JOIN clients c ON c.id = b.client_id LEFT JOIN users u ON u.id = c.user_id`;

/** A session with its roster, waitlist (in order) and cancellations. */
export async function sessionDetail(q, orgId, sessionId) {
  const s = await sessionView(q, orgId, sessionId);
  const rows = await q.q(`${BOOKING_SELECT} WHERE b.session_id = ? AND b.org_id = ? ORDER BY b.booked_at, b.id`, [sessionId, orgId]);
  const roster = rows.filter((b) => ['BOOKED', 'ATTENDED', 'NO_SHOW'].includes(b.status)).map(bookingOut);
  const waitlist = rows.filter((b) => b.status === 'WAITLISTED')
    .sort((a, b) => (a.waitlisted_at === b.waitlisted_at ? (a.id < b.id ? -1 : 1) : (a.waitlisted_at < b.waitlisted_at ? -1 : 1)))
    .map((b, i) => ({ ...bookingOut(b), position: i + 1 }));
  const cancelled = rows.filter((b) => b.status === 'CANCELLED' || b.status === 'LATE_CANCELLED').map(bookingOut);
  return { session: sessionOut(s), roster, waitlist, cancelled };
}

/** A member's bookings: what is coming up, and recent history. */
export async function memberBookings(q, { orgId, clientId, now = new Date(), limit = 50 }) {
  const rows = await q.q(
    `SELECT b.*, s.starts_at, s.ends_at, s.local_date, s.local_time, s.timezone, s.status AS session_status, s.cancel_reason AS session_cancel_reason,
            s.cancel_cutoff_min, s.branch_id, t.name AS class_name, t.color, u.name AS trainer_name, br.name AS branch_name
       FROM class_bookings b
       JOIN class_sessions s ON s.id = b.session_id
       JOIN class_types t ON t.id = s.class_type_id
       LEFT JOIN users u ON u.id = s.trainer_id
       LEFT JOIN branches br ON br.id = s.branch_id
      WHERE b.org_id = ? AND b.client_id = ?
      ORDER BY s.starts_at DESC LIMIT ?`, [orgId, clientId, Math.min(200, Math.max(1, limit))]);
  const nowMs = now.getTime();
  const out = await Promise.all(rows.map(async (r) => ({
    ...bookingOut(r),
    position: await waitlistPosition(q, r),
    session: {
      id: r.session_id, name: r.class_name, color: r.color || null, trainerName: r.trainer_name || null, branchName: r.branch_name || null,
      startsAt: r.starts_at, endsAt: r.ends_at, date: r.local_date, time: r.local_time, timezone: r.timezone, status: r.session_status,
      cancelReason: r.session_cancel_reason || null,
    },
    cancelCutoffAt: addMinutes(r.starts_at, -Number(r.cancel_cutoff_min)),
    canCancel: (r.status === 'BOOKED' || r.status === 'WAITLISTED') && r.session_status === 'SCHEDULED' && Date.parse(r.starts_at) > nowMs,
  })));
  const upcoming = out.filter((b) => (b.status === 'BOOKED' || b.status === 'WAITLISTED') && b.session.status === 'SCHEDULED' && Date.parse(b.session.endsAt) > nowMs)
    .sort((a, b) => a.session.startsAt.localeCompare(b.session.startsAt));
  const upcomingIds = new Set(upcoming.map((b) => b.id));
  const history = out.filter((b) => !upcomingIds.has(b.id));
  return { upcoming, history };
}

/**
 * What a member sees when browsing classes: the bookable sessions in
 * [from, to] (local dates), each with their own booking (if any) and
 * whether they can book it -- and if not, the reason in plain words.
 */
export async function memberSessions(q, { orgId, clientId, from, to, branchId = null, classTypeId = null, now = new Date() }) {
  const where = ['s.org_id = ?', 's.local_date >= ?', 's.local_date <= ?', `s.status = 'SCHEDULED'`, 's.starts_at > ?', `t.status = 'ACTIVE'`];
  const params = [orgId, from, to, nowIso(now)];
  if (branchId) { where.push('s.branch_id = ?'); params.push(branchId); }
  if (classTypeId) { where.push('s.class_type_id = ?'); params.push(classTypeId); }
  const rows = await q.q(`${SESSION_SELECT} WHERE ${where.join(' AND ')} ORDER BY s.starts_at, s.id LIMIT 500`, params);
  const mine = rows.length
    ? await q.q(`SELECT * FROM class_bookings WHERE org_id = ? AND client_id = ? AND status IN ${ACTIVE_IN} AND session_id IN (${rows.map(() => '?').join(',')})`,
      [orgId, clientId, ...rows.map((r) => r.id)])
    : [];
  const bySession = new Map(mine.map((b) => [b.session_id, b]));
  const ctx = await eligibilityContext(q, { orgId, clientId, purpose: 'BOOKING' });
  const sessions = [];
  for (const r of rows) {
    const b = bySession.get(r.id);
    const view = sessionOut(r);
    if (b) {
      // The same rule as memberBookings and cancelBooking: only a booking
      // or waitlist place, and only before the class starts.
      const canCancel = (b.status === 'BOOKED' || b.status === 'WAITLISTED') && r.status === 'SCHEDULED' && Date.parse(r.starts_at) > now.getTime();
      sessions.push({ ...view, myBooking: { id: b.id, status: b.status, position: await waitlistPosition(q, b), canCancel }, canBook: false, action: null, blocked: null });
      continue;
    }
    const able = bookability(r, { now });
    let blocked = able.ok ? null : { code: able.code, message: able.message, ...(able.opensOn ? { opensOn: able.opensOn } : {}) };
    if (!blocked) {
      const el = await evaluateEligibility(ctx, { day: r.local_date, branchId: r.branch_id });
      if (!el.ok) blocked = { code: el.reasons[0].code, message: el.reasons[0].message, reasons: el.reasons };
    }
    sessions.push({ ...view, myBooking: null, canBook: !blocked, action: blocked ? null : able.action, blocked });
  }
  return sessions;
}
