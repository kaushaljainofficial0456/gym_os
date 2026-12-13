// ============================================================
// CLASS CATALOG -- what a gym offers and when (docs/GYM_OPERATIONS.md §5.4):
//
//   class types   "Spin 45", "Yoga": a name, colour and defaults
//   schedules     a weekly timetable entry: this class, this weekday and
//                 time, this coach, this branch, from a date (until a date)
//   sessions      one actual class on one date, which members book. Made
//                 from a schedule, or created one-off (incl. a 1:1 PT
//                 appointment, capacity 1).
//
// SESSIONS FROM A TIMETABLE. This app has no scheduler (one serverless
// function), so sessions are generated when they are needed: when a
// timetable entry is saved, and topped up whenever someone looks at dates
// past what was generated (ensureSessions). Generation is idempotent --
// INSERT ... ON CONFLICT (schedule_id, local_date) DO NOTHING -- so two
// requests generating at once make each session exactly once.
//
// TIMES. A timetable says "Tuesdays 07:00" in the branch's timezone (else
// the gym's). Each session stores its real UTC instant (starts_at) as well
// as the local date and time it was scheduled for, so "07:00" stays 07:00
// across a daylight-saving change and comparisons are exact.
//
// NOBODY LOSES A BOOKING SILENTLY. Changing a timetable regenerates only
// future sessions nobody has booked; a session with bookings keeps its
// time and is reported back (kept) so staff can deal with it on purpose.
// Ending a timetable does the same. Cancelling a session cancels its
// bookings and tells every booked and waitlisted member.
// ============================================================
import { id } from '../../ids.js';
import { dayKey, shiftDayKey, weekDay, zonedTimeToUtc } from '../../utils/time.js';
import { localParts } from '../access/localTime.js';
import { ServiceError } from '../../utils/serviceError.js';
import { audit } from '../manager/audit.js';
import {
  HORIZON_DAYS, SESSION_SELECT, addMinutes, assertTrainerFree, loadSchedule, loadType, requireBranch, requireTrainer,
  scheduleOut, sessionOut, sessionView, typeOut, tzFor,
} from './shared.js';
import { promoteWaitlist } from './bookings.js';

const pg = (q) => q.driver === 'postgres';
const nowIso = (now) => now.toISOString();
const hhmm = (minutes) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
const pick = (v, fallback) => (v === undefined ? fallback : v);

/* ─────────────── class types ─────────────── */

export async function listTypes(q, orgId, { includeArchived = false } = {}) {
  const rows = await q.q(
    `SELECT * FROM class_types WHERE org_id = ?${includeArchived ? '' : ` AND status = 'ACTIVE'`} ORDER BY status, name`, [orgId]);
  return rows.map(typeOut);
}

async function assertNameFree(q, orgId, name, exceptId = null) {
  const clash = await q.q1(
    `SELECT id FROM class_types WHERE org_id = ? AND status = 'ACTIVE' AND LOWER(name) = LOWER(?)${exceptId ? ' AND id <> ?' : ''}`,
    exceptId ? [orgId, name, exceptId] : [orgId, name]);
  if (clash) throw new ServiceError(409, 'duplicate_name', 'A class with this name already exists.');
}

export async function createType(tx, { orgId, actor, input, now = new Date(), ip = null }) {
  await assertNameFree(tx, orgId, input.name);
  const typeId = id('ctp');
  const ts = nowIso(now);
  await tx.run(
    `INSERT INTO class_types (id, org_id, name, description, category, color, default_duration_min, default_capacity, status, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?)`,
    [typeId, orgId, input.name, input.description || null, input.category || null, input.color || null,
      input.defaultDurationMin ?? 60, input.defaultCapacity ?? 20, actor?.id || null, ts, ts]);
  await audit(tx, { orgId, actor, action: 'class_type.created', entityType: 'class_type', entityId: typeId, after: { name: input.name }, ip });
  return typeOut(await loadType(tx, orgId, typeId));
}

export async function updateType(tx, { orgId, actor, typeId, input, now = new Date(), ip = null }) {
  const t = await loadType(tx, orgId, typeId);
  if (input.name !== undefined && t.status === 'ACTIVE') await assertNameFree(tx, orgId, input.name, typeId);
  const next = {
    name: pick(input.name, t.name),
    description: pick(input.description, t.description),
    category: pick(input.category, t.category),
    color: pick(input.color, t.color),
    default_duration_min: pick(input.defaultDurationMin, t.default_duration_min),
    default_capacity: pick(input.defaultCapacity, t.default_capacity),
  };
  await tx.run(
    `UPDATE class_types SET name = ?, description = ?, category = ?, color = ?, default_duration_min = ?, default_capacity = ?, updated_at = ?
      WHERE id = ? AND org_id = ?`,
    [next.name, next.description, next.category, next.color, next.default_duration_min, next.default_capacity, nowIso(now), typeId, orgId]);
  const after = await loadType(tx, orgId, typeId);
  await audit(tx, { orgId, actor, action: 'class_type.updated', entityType: 'class_type', entityId: typeId, before: typeOut(t), after: typeOut(after), ip });
  return typeOut(after);
}

/** Archive (hide from new timetables and sessions) or restore a class. */
export async function setTypeStatus(tx, { orgId, actor, typeId, status, now = new Date(), ip = null }) {
  const t = await loadType(tx, orgId, typeId);
  if (t.status === status) return typeOut(t);
  if (status === 'ARCHIVED') {
    const live = await tx.q1(`SELECT COUNT(*) AS n FROM class_schedules WHERE org_id = ? AND class_type_id = ? AND status = 'ACTIVE'`, [orgId, typeId]);
    if (Number(live.n)) throw new ServiceError(409, 'has_schedules', 'End this class\'s timetable entries before archiving it.');
  } else {
    await assertNameFree(tx, orgId, t.name, typeId);
  }
  await tx.run('UPDATE class_types SET status = ?, updated_at = ? WHERE id = ? AND org_id = ?', [status, nowIso(now), typeId, orgId]);
  await audit(tx, { orgId, actor, action: status === 'ARCHIVED' ? 'class_type.archived' : 'class_type.restored', entityType: 'class_type', entityId: typeId, before: { status: t.status }, after: { status }, ip });
  return typeOut(await loadType(tx, orgId, typeId));
}

async function requireActiveType(q, orgId, typeId) {
  const t = await loadType(q, orgId, typeId);
  if (t.status !== 'ACTIVE') throw new ServiceError(422, 'class_type_archived', 'That class is archived.');
  return t;
}

/* ─────────────── generating sessions ─────────────── */

/**
 * Make the sessions of one ACTIVE timetable entry, from what was generated
 * so far (never before today) up to `until` (a local date), never more than
 * HORIZON_DAYS ahead and never past the entry's valid_until. Sessions that
 * would already have started are skipped. Idempotent.
 */
async function generateFor(q, s, { until, now }) {
  const tz = await tzFor(q, s.org_id, s.branch_id);
  const today = dayKey(now, tz);
  const cap = shiftDayKey(today, HORIZON_DAYS);
  let end = until < cap ? until : cap;
  if (s.valid_until && s.valid_until < end) end = s.valid_until;
  let start = s.generated_until ? shiftDayKey(s.generated_until, 1) : s.valid_from;
  if (start < s.valid_from) start = s.valid_from;
  if (start < today) start = today;
  const ts = nowIso(now);
  let made = 0;
  for (let d = start; d <= end; d = shiftDayKey(d, 1)) {
    if (weekDay(d) !== Number(s.weekday)) continue;
    const startsAt = zonedTimeToUtc(d, s.start_time, tz);
    if (!startsAt || Date.parse(startsAt) <= now.getTime()) continue;
    const local = localParts(startsAt, tz);
    const r = await q.run(
      `INSERT INTO class_sessions (id, org_id, class_type_id, schedule_id, kind, branch_id, trainer_id, starts_at, ends_at, local_date, local_time, timezone,
                                   capacity, waitlist_capacity, booking_window_days, cancel_cutoff_min, status, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'GROUP', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SCHEDULED', ?, ?, ?)
       ON CONFLICT (schedule_id, local_date) DO NOTHING`,
      [id('cls'), s.org_id, s.class_type_id, s.id, s.branch_id || null, s.trainer_id || null, startsAt, addMinutes(startsAt, Number(s.duration_min)),
        d, local ? hhmm(local.minutes) : s.start_time, tz, s.capacity, s.waitlist_capacity, s.booking_window_days, s.cancel_cutoff_min, s.created_by || null, ts, ts]);
    made += r.changes || 0;
  }
  // Remember how far this entry is generated. Past its last date there is
  // nothing more to make, so record `until` and stop being asked.
  // (end equals valid_until only when the entry's last date was reached.)
  const reached = s.valid_until && end === s.valid_until ? until : end;
  if (!s.generated_until || reached > s.generated_until) {
    await q.run('UPDATE class_schedules SET generated_until = ? WHERE id = ? AND org_id = ? AND (generated_until IS NULL OR generated_until < ?)',
      [reached, s.id, s.org_id, reached]);
  }
  return made;
}

/** Top up every ACTIVE timetable entry of the gym to `until` (a local date). */
export async function ensureSessions(q, orgId, { until, now = new Date() }) {
  const rows = await q.q(
    `SELECT * FROM class_schedules WHERE org_id = ? AND status = 'ACTIVE' AND (generated_until IS NULL OR generated_until < ?)`, [orgId, until]);
  let made = 0;
  for (const s of rows) made += await generateFor(q, s, { until, now });
  return made;
}

/* ─────────────── timetable (schedules) ─────────────── */

const SCHEDULE_SELECT = `
  SELECT sc.*, t.name AS class_name, t.color, u.name AS trainer_name, b.name AS branch_name
    FROM class_schedules sc
    JOIN class_types t ON t.id = sc.class_type_id
    LEFT JOIN users u ON u.id = sc.trainer_id
    LEFT JOIN branches b ON b.id = sc.branch_id`;

export async function listSchedules(q, orgId, { includeEnded = false } = {}) {
  const rows = await q.q(
    `${SCHEDULE_SELECT} WHERE sc.org_id = ?${includeEnded ? '' : ` AND sc.status = 'ACTIVE'`} ORDER BY sc.status, sc.weekday, sc.start_time, t.name`, [orgId]);
  return rows.map(scheduleOut);
}

async function scheduleView(q, orgId, scheduleId) {
  const s = await q.q1(`${SCHEDULE_SELECT} WHERE sc.id = ? AND sc.org_id = ?`, [scheduleId, orgId]);
  if (!s) throw new ServiceError(404, 'schedule_not_found', 'Timetable entry not found.');
  return scheduleOut(s);
}

const toMin = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));

/** The same coach on the same weekday at overlapping times, in an ACTIVE entry. */
async function assertScheduleFree(q, orgId, { trainerId, weekday, startTime, durationMin, exceptId = null }) {
  if (!trainerId) return;
  const rows = await q.q(
    `SELECT sc.id, sc.start_time, sc.duration_min, t.name FROM class_schedules sc JOIN class_types t ON t.id = sc.class_type_id
      WHERE sc.org_id = ? AND sc.trainer_id = ? AND sc.weekday = ? AND sc.status = 'ACTIVE'${exceptId ? ' AND sc.id <> ?' : ''}`,
    exceptId ? [orgId, trainerId, weekday, exceptId] : [orgId, trainerId, weekday]);
  const a = toMin(startTime);
  const clash = rows.find((r) => { const b = toMin(r.start_time); return a < b + Number(r.duration_min) && b < a + durationMin; });
  if (clash) throw new ServiceError(409, 'trainer_busy', `That coach already teaches ${clash.name} at ${clash.start_time} on that day.`, { conflictScheduleId: clash.id });
}

const firstWindow = (s, today) => shiftDayKey(today, Math.max(14, Number(s.booking_window_days)) + 1);

export async function createSchedule(tx, { orgId, actor, input, now = new Date(), ip = null }) {
  const type = await requireActiveType(tx, orgId, input.classTypeId);
  await requireBranch(tx, orgId, input.branchId);
  await requireTrainer(tx, orgId, input.trainerId);
  const durationMin = input.durationMin ?? Number(type.default_duration_min);
  await assertScheduleFree(tx, orgId, { trainerId: input.trainerId, weekday: input.weekday, startTime: input.startTime, durationMin });
  const tz = await tzFor(tx, orgId, input.branchId);
  const today = dayKey(now, tz);
  const validFrom = input.validFrom || today;
  if (input.validUntil && input.validUntil < validFrom) throw new ServiceError(422, 'invalid_dates', 'The end date is before the start date.');
  const scheduleId = id('csc');
  const ts = nowIso(now);
  await tx.run(
    `INSERT INTO class_schedules (id, org_id, class_type_id, branch_id, trainer_id, weekday, start_time, duration_min, capacity, waitlist_capacity,
                                  booking_window_days, cancel_cutoff_min, valid_from, valid_until, generated_until, status, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'ACTIVE', ?, ?, ?)`,
    [scheduleId, orgId, type.id, input.branchId || null, input.trainerId || null, input.weekday, input.startTime, durationMin,
      input.capacity ?? Number(type.default_capacity), input.waitlistCapacity ?? 0, input.bookingWindowDays ?? 14, input.cancelCutoffMin ?? 120,
      validFrom, input.validUntil || null, actor?.id || null, ts, ts]);
  const s = await loadSchedule(tx, orgId, scheduleId);
  const generated = await generateFor(tx, s, { until: firstWindow(s, today), now });
  await audit(tx, { orgId, actor, action: 'class_schedule.created', entityType: 'class_schedule', entityId: scheduleId, after: { classTypeId: type.id, weekday: input.weekday, startTime: input.startTime }, ip });
  return { schedule: await scheduleView(tx, orgId, scheduleId), generated };
}

/**
 * Apply settings that do not move a session (coach, window, cutoff, and
 * capacity -- never below what is already booked) to a set of future
 * SCHEDULED sessions, then let any new seats go to the waitlist.
 */
async function applyToFutureSessions(tx, { orgId, s, now, where, params }) {
  const ts = nowIso(now);
  await tx.run(
    `UPDATE class_sessions
        SET trainer_id = ?, booking_window_days = ?, cancel_cutoff_min = ?,
            capacity = CASE WHEN booked_count > ? THEN booked_count ELSE ? END,
            waitlist_capacity = CASE WHEN waitlisted_count > ? THEN waitlisted_count ELSE ? END,
            updated_at = ?
      WHERE org_id = ? AND schedule_id = ? AND status = 'SCHEDULED' AND starts_at > ?${where}`,
    [s.trainer_id || null, s.booking_window_days, s.cancel_cutoff_min, s.capacity, s.capacity, s.waitlist_capacity, s.waitlist_capacity, ts,
      orgId, s.id, ts, ...params]);
  const grown = await tx.q(
    `SELECT id FROM class_sessions WHERE org_id = ? AND schedule_id = ? AND status = 'SCHEDULED' AND starts_at > ? AND booked_count < capacity AND waitlisted_count > 0${where}`,
    [orgId, s.id, ts, ...params]);
  const notices = [];
  for (const g of grown) {
    if (pg(tx)) await tx.q1('SELECT id FROM class_sessions WHERE id = ? FOR UPDATE', [g.id]);
    notices.push(...await promoteWaitlist(tx, { orgId, sessionId: g.id, now }));
  }
  return notices;
}

const MOVES = ['weekday', 'startTime', 'durationMin', 'branchId'];

/**
 * Change a timetable entry. Future sessions follow it:
 *   * a change that does not move sessions (coach, capacity, waitlist,
 *     window, cutoff, end date) is applied to every future session in
 *     place -- capacity never below what is booked;
 *   * a change that moves them (weekday, time, duration, branch)
 *     regenerates every future session nobody has booked; booked ones keep
 *     their time and are returned in `kept` for staff to handle.
 */
export async function updateSchedule(tx, { orgId, actor, scheduleId, input, now = new Date(), ip = null }) {
  if (pg(tx)) await tx.q1('SELECT id FROM class_schedules WHERE id = ? AND org_id = ? FOR UPDATE', [scheduleId, orgId]);
  const before = await loadSchedule(tx, orgId, scheduleId);
  if (before.status !== 'ACTIVE') throw new ServiceError(409, 'schedule_ended', 'This timetable entry has ended.');
  if (input.branchId !== undefined) await requireBranch(tx, orgId, input.branchId);
  if (input.trainerId !== undefined) await requireTrainer(tx, orgId, input.trainerId);
  const next = {
    trainer_id: pick(input.trainerId, before.trainer_id),
    branch_id: pick(input.branchId, before.branch_id),
    weekday: pick(input.weekday, Number(before.weekday)),
    start_time: pick(input.startTime, before.start_time),
    duration_min: pick(input.durationMin, Number(before.duration_min)),
    capacity: pick(input.capacity, Number(before.capacity)),
    waitlist_capacity: pick(input.waitlistCapacity, Number(before.waitlist_capacity)),
    booking_window_days: pick(input.bookingWindowDays, Number(before.booking_window_days)),
    cancel_cutoff_min: pick(input.cancelCutoffMin, Number(before.cancel_cutoff_min)),
    valid_until: pick(input.validUntil, before.valid_until),
  };
  const tz = await tzFor(tx, orgId, next.branch_id);
  const today = dayKey(now, tz);
  if (next.valid_until && (next.valid_until < before.valid_from || next.valid_until < today)) {
    throw new ServiceError(422, 'invalid_dates', 'The end date must be today or later, and not before the start date.');
  }
  await assertScheduleFree(tx, orgId, { trainerId: next.trainer_id, weekday: next.weekday, startTime: next.start_time, durationMin: next.duration_min, exceptId: scheduleId });
  const moves = MOVES.some((k) => input[k] !== undefined && String(input[k] ?? '') !== String({
    weekday: before.weekday, startTime: before.start_time, durationMin: before.duration_min, branchId: before.branch_id ?? '',
  }[k] ?? ''));
  const ts = nowIso(now);
  await tx.run(
    `UPDATE class_schedules SET trainer_id = ?, branch_id = ?, weekday = ?, start_time = ?, duration_min = ?, capacity = ?, waitlist_capacity = ?,
            booking_window_days = ?, cancel_cutoff_min = ?, valid_until = ?, updated_at = ?${moves ? ', generated_until = NULL' : ''}
      WHERE id = ? AND org_id = ?`,
    [next.trainer_id || null, next.branch_id || null, next.weekday, next.start_time, next.duration_min, next.capacity, next.waitlist_capacity,
      next.booking_window_days, next.cancel_cutoff_min, next.valid_until || null, ts, scheduleId, orgId]);
  const s = await loadSchedule(tx, orgId, scheduleId);

  let removed = 0;
  if (moves) {
    const del = await tx.run(
      `DELETE FROM class_sessions WHERE org_id = ? AND schedule_id = ? AND status = 'SCHEDULED' AND starts_at > ? AND booked_count = 0 AND waitlisted_count = 0`,
      [orgId, scheduleId, ts]);
    removed = del.changes || 0;
  }
  // Past a new end date: drop what nobody booked (kept ones are reported).
  if (s.valid_until) {
    const del = await tx.run(
      `DELETE FROM class_sessions WHERE org_id = ? AND schedule_id = ? AND status = 'SCHEDULED' AND local_date > ? AND booked_count = 0 AND waitlisted_count = 0`,
      [orgId, scheduleId, s.valid_until]);
    removed += del.changes || 0;
  }
  const notices = await applyToFutureSessions(tx, { orgId, s, now, where: '', params: [] });
  const kept = await keptSessions(tx, orgId, s, ts, moves);
  const generated = await generateFor(tx, s, { until: firstWindow(s, today), now });
  await audit(tx, { orgId, actor, action: 'class_schedule.updated', entityType: 'class_schedule', entityId: scheduleId, before: scheduleOut(before), after: scheduleOut(s), ip });
  return { schedule: await scheduleView(tx, orgId, scheduleId), removed, generated, kept, notices };
}

/** Future booked sessions that no longer match the entry (moved, or past its end). */
async function keptSessions(tx, orgId, s, ts, moved) {
  const rows = await tx.q(
    `${SESSION_SELECT} WHERE s.org_id = ? AND s.schedule_id = ? AND s.status = 'SCHEDULED' AND s.starts_at > ? AND (s.booked_count > 0 OR s.waitlisted_count > 0)
     ORDER BY s.starts_at`, [orgId, s.id, ts]);
  return rows.filter((r) => (s.valid_until && r.local_date > s.valid_until)
    || (moved && (weekDay(r.local_date) !== Number(s.weekday) || r.local_time !== s.start_time
      || Math.round((Date.parse(r.ends_at) - Date.parse(r.starts_at)) / 60_000) !== Number(s.duration_min)
      || (r.branch_id || null) !== (s.branch_id || null))))
    .map(sessionOut);
}

/**
 * End a timetable entry: no sessions after `endDate` (default today).
 * Future sessions nobody booked are removed; booked ones stay and are
 * returned in `kept`, for staff to run or cancel on purpose.
 */
export async function endSchedule(tx, { orgId, actor, scheduleId, endDate = null, now = new Date(), ip = null }) {
  if (pg(tx)) await tx.q1('SELECT id FROM class_schedules WHERE id = ? AND org_id = ? FOR UPDATE', [scheduleId, orgId]);
  const before = await loadSchedule(tx, orgId, scheduleId);
  if (before.status === 'ENDED') return { schedule: await scheduleView(tx, orgId, scheduleId), removed: 0, kept: [] };
  const tz = await tzFor(tx, orgId, before.branch_id);
  const today = dayKey(now, tz);
  let last = endDate || today;
  if (last < today) last = today;
  if (last < before.valid_from) last = before.valid_from;
  const ts = nowIso(now);
  await tx.run(`UPDATE class_schedules SET status = 'ENDED', valid_until = ?, updated_at = ? WHERE id = ? AND org_id = ?`, [last, ts, scheduleId, orgId]);
  const del = await tx.run(
    `DELETE FROM class_sessions WHERE org_id = ? AND schedule_id = ? AND status = 'SCHEDULED' AND local_date > ? AND booked_count = 0 AND waitlisted_count = 0`,
    [orgId, scheduleId, last]);
  const s = await loadSchedule(tx, orgId, scheduleId);
  const kept = await keptSessions(tx, orgId, s, ts, false);
  await audit(tx, { orgId, actor, action: 'class_schedule.ended', entityType: 'class_schedule', entityId: scheduleId, before: { status: before.status, validUntil: before.valid_until }, after: { status: 'ENDED', validUntil: last }, ip });
  return { schedule: await scheduleView(tx, orgId, scheduleId), removed: del.changes || 0, kept };
}

/* ─────────────── sessions ─────────────── */

/** Sessions between two local dates (inclusive), for staff and coaches. */
export async function listSessions(q, orgId, { from, to, branchId = null, trainerId = null, classTypeId = null, includeCancelled = true }) {
  const where = ['s.org_id = ?', 's.local_date >= ?', 's.local_date <= ?'];
  const params = [orgId, from, to];
  if (!includeCancelled) where.push(`s.status = 'SCHEDULED'`);
  if (branchId) { where.push('s.branch_id = ?'); params.push(branchId); }
  if (trainerId) { where.push('s.trainer_id = ?'); params.push(trainerId); }
  if (classTypeId) { where.push('s.class_type_id = ?'); params.push(classTypeId); }
  const rows = await q.q(`${SESSION_SELECT} WHERE ${where.join(' AND ')} ORDER BY s.starts_at, s.id LIMIT 1000`, params);
  return rows.map(sessionOut);
}

/** A one-off session (a workshop, an extra class) or a 1:1 PT appointment. */
export async function createSession(tx, { orgId, actor, input, now = new Date(), ip = null }) {
  const type = await requireActiveType(tx, orgId, input.classTypeId);
  await requireBranch(tx, orgId, input.branchId);
  const kind = input.kind || 'GROUP';
  if (kind === 'PT' && !input.trainerId) throw new ServiceError(422, 'trainer_required', 'A personal training session needs a coach.');
  await requireTrainer(tx, orgId, input.trainerId);
  const tz = await tzFor(tx, orgId, input.branchId);
  const startsAt = zonedTimeToUtc(input.date, input.startTime, tz);
  if (!startsAt) throw new ServiceError(422, 'invalid_time', 'That date or time is not valid.');
  if (Date.parse(startsAt) <= now.getTime()) throw new ServiceError(422, 'in_past', 'That time has already passed.');
  const durationMin = input.durationMin ?? Number(type.default_duration_min);
  const endsAt = addMinutes(startsAt, durationMin);
  await assertTrainerFree(tx, orgId, { trainerId: input.trainerId, startsAt, endsAt });
  const capacity = kind === 'PT' ? 1 : (input.capacity ?? Number(type.default_capacity));
  const waitlist = kind === 'PT' ? 0 : (input.waitlistCapacity ?? 0);
  const local = localParts(startsAt, tz);
  const sessionId = id('cls');
  const ts = nowIso(now);
  await tx.run(
    `INSERT INTO class_sessions (id, org_id, class_type_id, schedule_id, kind, branch_id, trainer_id, starts_at, ends_at, local_date, local_time, timezone,
                                 capacity, waitlist_capacity, booking_window_days, cancel_cutoff_min, notes, status, created_by, created_at, updated_at)
     VALUES (?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SCHEDULED', ?, ?, ?)`,
    [sessionId, orgId, type.id, kind, input.branchId || null, input.trainerId || null, startsAt, endsAt, local.day, hhmm(local.minutes), tz,
      capacity, waitlist, input.bookingWindowDays ?? 14, input.cancelCutoffMin ?? 120, input.notes || null, actor?.id || null, ts, ts]);
  await audit(tx, { orgId, actor, action: 'class_session.created', entityType: 'class_session', entityId: sessionId, after: { classTypeId: type.id, kind, startsAt }, ip });
  return sessionOut(await sessionView(tx, orgId, sessionId));
}

/**
 * Edit one session. Capacity and waitlist never below what is already
 * taken (more seats go to the waitlist at once). The date, time, duration
 * or branch only while nobody is booked or waiting -- people booked a
 * time; moving it under them is a cancel-and-rebook, done on purpose. A
 * timetable session keeps its date (move the timetable, or cancel it and
 * add a one-off).
 */
export async function updateSession(tx, { orgId, actor, sessionId, input, now = new Date(), ip = null }) {
  const s = await tx.q1(`SELECT * FROM class_sessions WHERE id = ? AND org_id = ?${pg(tx) ? ' FOR UPDATE' : ''}`, [sessionId, orgId]);
  if (!s) throw new ServiceError(404, 'session_not_found', 'Class session not found.');
  if (s.status !== 'SCHEDULED') throw new ServiceError(409, 'session_cancelled', 'This class was cancelled.');
  if (Date.parse(s.starts_at) <= now.getTime()) throw new ServiceError(409, 'session_started', 'This class has already started.');
  const booked = Number(s.booked_count);
  const waiting = Number(s.waitlisted_count);
  if (s.kind === 'PT' && (input.capacity !== undefined && input.capacity !== 1)) throw new ServiceError(422, 'pt_capacity', 'A personal training session is for one member.');
  if (input.capacity !== undefined && input.capacity < booked) throw new ServiceError(409, 'capacity_below_booked', `${booked} members are already booked.`);
  if (input.waitlistCapacity !== undefined && input.waitlistCapacity < waiting) throw new ServiceError(409, 'waitlist_below_waiting', `${waiting} members are already waiting.`);
  if (input.trainerId !== undefined) await requireTrainer(tx, orgId, input.trainerId);
  if (input.branchId !== undefined) await requireBranch(tx, orgId, input.branchId);
  if (s.kind === 'PT' && input.trainerId === null) throw new ServiceError(422, 'trainer_required', 'A personal training session needs a coach.');

  const movesAsked = ['date', 'startTime', 'durationMin', 'branchId'].some((k) => input[k] !== undefined);
  let startsAt = s.starts_at;
  let endsAt = s.ends_at;
  let localDate = s.local_date;
  let localTime = s.local_time;
  let tz = s.timezone;
  const branchId = pick(input.branchId, s.branch_id);
  if (movesAsked) {
    if (booked || waiting) throw new ServiceError(409, 'has_bookings', 'Members are booked into this class. Cancel the class and add a new one to move it.');
    if (s.schedule_id && input.date !== undefined && input.date !== s.local_date) {
      throw new ServiceError(409, 'timetable_session', 'A timetable class keeps its date. Change the timetable, or cancel this class and add a one-off.');
    }
    tz = await tzFor(tx, orgId, branchId);
    const date = pick(input.date, s.local_date);
    const time = pick(input.startTime, s.local_time);
    startsAt = zonedTimeToUtc(date, time, tz);
    if (!startsAt) throw new ServiceError(422, 'invalid_time', 'That date or time is not valid.');
    if (Date.parse(startsAt) <= now.getTime()) throw new ServiceError(422, 'in_past', 'That time has already passed.');
    endsAt = addMinutes(startsAt, pick(input.durationMin, Math.round((Date.parse(s.ends_at) - Date.parse(s.starts_at)) / 60_000)));
    const local = localParts(startsAt, tz);
    localDate = local.day;
    localTime = hhmm(local.minutes);
  }
  const trainerId = pick(input.trainerId, s.trainer_id);
  if (movesAsked || input.trainerId !== undefined) await assertTrainerFree(tx, orgId, { trainerId, startsAt, endsAt, exceptId: s.id });
  const ts = nowIso(now);
  await tx.run(
    `UPDATE class_sessions SET trainer_id = ?, branch_id = ?, starts_at = ?, ends_at = ?, local_date = ?, local_time = ?, timezone = ?,
            capacity = ?, waitlist_capacity = ?, booking_window_days = ?, cancel_cutoff_min = ?, notes = ?, updated_at = ?
      WHERE id = ? AND org_id = ?`,
    [trainerId || null, branchId || null, startsAt, endsAt, localDate, localTime, tz,
      pick(input.capacity, Number(s.capacity)), pick(input.waitlistCapacity, Number(s.waitlist_capacity)),
      pick(input.bookingWindowDays, Number(s.booking_window_days)), pick(input.cancelCutoffMin, Number(s.cancel_cutoff_min)),
      pick(input.notes, s.notes), ts, s.id, orgId]);
  const notices = await promoteWaitlist(tx, { orgId, sessionId: s.id, now });
  const after = await sessionView(tx, orgId, s.id);
  await audit(tx, { orgId, actor, action: 'class_session.updated', entityType: 'class_session', entityId: s.id, before: sessionOut({ ...s }), after: sessionOut(after), ip });
  return { session: sessionOut(after), notices };
}

/**
 * Cancel one session: every booking and waitlist place on it is cancelled
 * (reason session_cancelled) and each of those members is told.
 */
export async function cancelSession(tx, { orgId, actor, sessionId, reason = null, now = new Date(), ip = null }) {
  const s = await tx.q1(`SELECT * FROM class_sessions WHERE id = ? AND org_id = ?${pg(tx) ? ' FOR UPDATE' : ''}`, [sessionId, orgId]);
  if (!s) throw new ServiceError(404, 'session_not_found', 'Class session not found.');
  if (s.status === 'CANCELLED') return { session: sessionOut(await sessionView(tx, orgId, sessionId)), cancelledBookings: 0, notices: [], alreadyCancelled: true };
  if (Date.parse(s.starts_at) <= now.getTime()) throw new ServiceError(409, 'session_started', 'This class has already started.');
  const affected = await tx.q(`SELECT id, user_id, status FROM class_bookings WHERE session_id = ? AND org_id = ? AND status IN ('BOOKED','WAITLISTED')`, [sessionId, orgId]);
  const ts = nowIso(now);
  await tx.run(
    `UPDATE class_bookings SET status = 'CANCELLED', cancelled_at = ?, cancelled_by = ?, cancel_reason = 'session_cancelled', updated_at = ?
      WHERE session_id = ? AND org_id = ? AND status IN ('BOOKED','WAITLISTED')`, [ts, actor?.id || null, ts, sessionId, orgId]);
  await tx.run(
    `UPDATE class_sessions SET status = 'CANCELLED', cancel_reason = ?, cancelled_at = ?, cancelled_by = ?, booked_count = 0, waitlisted_count = 0, updated_at = ?
      WHERE id = ? AND org_id = ?`, [reason || null, ts, actor?.id || null, ts, sessionId, orgId]);
  const v = await sessionView(tx, orgId, sessionId);
  await audit(tx, { orgId, actor, action: 'class_session.cancelled', entityType: 'class_session', entityId: sessionId, before: { status: 'SCHEDULED', booked: Number(s.booked_count), waitlisted: Number(s.waitlisted_count) }, after: { status: 'CANCELLED', reason: reason || null }, ip });
  const notices = affected.filter((b) => b.user_id).map((b) => ({
    userId: b.user_id,
    type: 'class_session_cancelled',
    title: `Class cancelled: ${v.class_name}`,
    body: `${v.local_date} at ${v.local_time} is cancelled${reason ? `: ${reason}` : '.'}`,
    data: { link: '/app/client/classes', sessionId },
  }));
  return { session: sessionOut(v), cancelledBookings: affected.length, notices, alreadyCancelled: false };
}

/** Coaches who can teach (for pickers): active trainers and the owner. */
export async function listCoaches(q, orgId) {
  return q.q(`SELECT id, name, role FROM users WHERE org_id = ? AND role IN ('TRAINER','GYM_OWNER') AND active = 1 ORDER BY name`, [orgId]);
}

/** Open branches (for pickers). */
export async function listBranches(q, orgId) {
  return q.q(`SELECT id, name, timezone FROM branches WHERE org_id = ? AND status = 'ACTIVE' ORDER BY name`, [orgId]);
}
