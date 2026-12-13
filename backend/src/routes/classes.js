// ============================================================
// CLASS BOOKING -- /api/classes (docs/GYM_OPERATIONS.md §5.4).
//
//   /api/classes/mine/*     the signed-in MEMBER (role CLIENT): browse
//                           classes, book, join a waitlist, cancel, history
//   /api/classes/trainer/*  a COACH (role TRAINER): their own classes, the
//                           roster, attendance
//   /api/classes/*          the gym's STAFF through the Manager Portal gate:
//                           the owner always; a manager with
//                           bookings.manage (book/cancel members, attendance)
//                           and/or classes.manage (class types, timetable,
//                           sessions, cancelling a class)
//
// Thin on purpose: shapes in validation/classes.js, every rule in
// services/classes/* and services/eligibility/*. The org always comes from
// the verified token. Reads and writes run through orgRead/orgWrite, so on
// PostgreSQL row-level security backs up each query's own org filter.
// Notifications go out after the transaction commits (best-effort).
// ============================================================
import { Router } from 'express';
import { requireAuth, requireRole, orgScope } from '../auth.js';
import { requirePortalAccess, requirePortalPermission } from '../permissions.js';
import { validate } from '../validate.js';
import { rateLimit } from '../rateLimit.js';
import { dayKey, shiftDayKey } from '../utils/time.js';
import { orgRead, orgWrite } from '../utils/orgTx.js';
import { ServiceError, serviceErrorHandler } from '../utils/serviceError.js';
import { isIndependentOrg } from '../services/orgKind.js';
import { notify } from '../services/enterprise/notifications.js';
import { memberContext } from '../services/documents/signatures.js';
import * as V from '../validation/classes.js';
import {
  cancelSession, createSchedule, createSession, createType, endSchedule, ensureSessions, listBranches, listCoaches,
  listSchedules, listSessions, listTypes, setTypeStatus, updateSchedule, updateSession, updateType,
} from '../services/classes/catalog.js';
import {
  bookSession, cancelBooking, markAttendance, memberBookings, memberSessions, sessionDetail, waitlistPosition,
} from '../services/classes/bookings.js';
import { bookingOut, isUniqueViolation, sessionOut, sessionView, HORIZON_DAYS } from '../services/classes/shared.js';
import { requireScope } from '../services/branches/branches.js';

const MAX_RANGE_DAYS = 62;

const parseQuery = (schema, req) => {
  const out = schema.safeParse({ ...req.query });
  if (!out.success) throw new ServiceError(422, 'invalid_query', 'Validation failed', { issues: out.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
  return out.data;
};

/** from/to (local dates) with defaults, never longer than MAX_RANGE_DAYS. */
function range(qy, today, defaultDays) {
  const from = qy.from || today;
  let to = qy.to || shiftDayKey(from, defaultDays - 1);
  const max = shiftDayKey(from, MAX_RANGE_DAYS - 1);
  if (to > max) to = max;
  return { from, to };
}

export default function classesRoutes(db) {
  const r = Router();
  const read = (req, fn) => orgRead(db, req.orgId, fn);
  const write = (req, fn) => orgWrite(db, req.orgId, fn);
  const today = (req) => dayKey(new Date(), req.tz);
  const userLimit = (max) => rateLimit({ windowMs: 60_000, max, keyFn: (req) => req.user?.sub || req.ip || 'anon' });
  const bookLimit = userLimit(30);
  const writeLimit = userLimit(60);
  const wrap = (fn) => async (req, res, next) => { try { await fn(req, res, next); } catch (e) { next(e); } };
  const send = async (req, notices = []) => {
    for (const n of notices) if (n.userId) await notify(db, { orgId: req.orgId, ...n });
  };
  /** Sessions are generated lazily from the timetable: top up to `until`. */
  const topUp = (req, until) => {
    const cap = shiftDayKey(today(req), HORIZON_DAYS);
    return write(req, (tx) => ensureSessions(tx, req.orgId, { until: until < cap ? until : cap }));
  };

  /**
   * Book, treating a lost race on the one-active-booking index as what it
   * is -- the same member already booked a moment ago -- and answering with
   * that booking instead of an error. The failed transaction rolled back
   * whole, so no seat was taken for it.
   */
  const book = async (req, { sessionId, clientId, source, guard = null }) => {
    try {
      return await write(req, async (tx) => {
        if (guard) await guard(tx);
        return bookSession(tx, { orgId: req.orgId, sessionId, clientId, actor: { id: req.user.sub, role: req.portal?.role || req.user.role }, source, ip: req.ip });
      });
    } catch (e) {
      if (!isUniqueViolation(e)) throw e;
      const existing = await read(req, (q) => q.q1(
        `SELECT * FROM class_bookings WHERE org_id = ? AND session_id = ? AND client_id = ? AND status IN ('BOOKED','WAITLISTED','ATTENDED','NO_SHOW')`,
        [req.orgId, sessionId, clientId]));
      if (!existing) throw e;
      return { booking: existing, alreadyBooked: true, position: await read(req, (q) => waitlistPosition(q, existing)), notices: [] };
    }
  };

  r.use(requireAuth);

  /* ─────────────── member ─────────────── */
  const mine = Router();
  mine.use(requireRole('CLIENT'), orgScope);
  /** The member's clients row at this gym, or "classes are off" for this account. */
  const memberOf = async (req) => {
    if (await isIndependentOrg(db, req.orgId)) return { off: 'no_gym' };
    const member = await read(req, (q) => memberContext(q, { orgId: req.orgId, userId: req.user.sub }));
    return member ? { member } : { off: 'not_a_member' };
  };
  const withMember = wrap(async (req, res, next) => {
    const m = await memberOf(req);
    if (m.off) throw new ServiceError(404, m.off, 'Class booking is available for gym members only.');
    req.member = m.member;
    next();
  });

  mine.get('/sessions', wrap(async (req, res) => {
    const m = await memberOf(req);
    if (m.off) return res.json({ enabled: false, reason: m.off, sessions: [], classTypes: [], branches: [] });
    const qy = parseQuery(V.rangeQuery, req);
    const { from, to } = range(qy, today(req), 14);
    await topUp(req, to);
    const [sessions, classTypes, branches] = await Promise.all([
      read(req, (q) => memberSessions(q, { orgId: req.orgId, clientId: m.member.id, from, to, branchId: qy.branchId || null, classTypeId: qy.classTypeId || null })),
      read(req, (q) => listTypes(q, req.orgId)),
      read(req, (q) => listBranches(q, req.orgId)),
    ]);
    res.json({ enabled: true, from, to, today: today(req), sessions, classTypes, branches });
  }));

  mine.get('/bookings', withMember, wrap(async (req, res) => {
    res.json(await read(req, (q) => memberBookings(q, { orgId: req.orgId, clientId: req.member.id })));
  }));

  mine.post('/sessions/:id/book', bookLimit, withMember, wrap(async (req, res) => {
    const out = await book(req, { sessionId: req.params.id, clientId: req.member.id, source: 'MEMBER' });
    await send(req, out.notices);
    const session = await read(req, (q) => sessionView(q, req.orgId, req.params.id));
    res.status(out.alreadyBooked ? 200 : 201).json({ booking: bookingOut(out.booking), position: out.position, alreadyBooked: out.alreadyBooked, session: sessionOut(session) });
  }));

  mine.post('/bookings/:id/cancel', bookLimit, withMember, wrap(async (req, res) => {
    const out = await write(req, (tx) => cancelBooking(tx, { orgId: req.orgId, bookingId: req.params.id, clientId: req.member.id, actor: { id: req.user.sub, role: 'CLIENT' } }));
    await send(req, out.notices);
    res.json({ booking: bookingOut(out.booking), late: out.late, alreadyCancelled: out.alreadyCancelled });
  }));

  mine.use((req, res) => res.status(404).json({ error: 'Not found' }));
  r.use('/mine', mine);

  /* ─────────────── coach ─────────────── */
  const coach = Router();
  coach.use(requireRole('TRAINER'), orgScope);
  coach.use(wrap(async (req, res, next) => {
    if (await isIndependentOrg(db, req.orgId)) throw new ServiceError(404, 'no_gym', 'Classes are available at gyms only.');
    next();
  }));

  coach.get('/sessions', wrap(async (req, res) => {
    const qy = parseQuery(V.rangeQuery, req);
    const { from, to } = range(qy, today(req), 14);
    await topUp(req, to);
    res.json({ from, to, today: today(req), sessions: await read(req, (q) => listSessions(q, req.orgId, { from, to, trainerId: req.user.sub })) });
  }));

  coach.get('/sessions/:id', wrap(async (req, res) => {
    const out = await read(req, (q) => sessionDetail(q, req.orgId, req.params.id));
    if (out.session.trainerId !== req.user.sub) throw new ServiceError(404, 'session_not_found', 'Class session not found.');
    res.json(out);
  }));

  coach.post('/bookings/:id/attendance', writeLimit, validate(V.attendanceSchema), wrap(async (req, res) => {
    const out = await write(req, (tx) => markAttendance(tx, { orgId: req.orgId, bookingId: req.params.id, status: req.body.status, actor: { id: req.user.sub, role: 'TRAINER' }, trainerId: req.user.sub, ip: req.ip }));
    res.json({ booking: bookingOut(out.booking), changed: out.changed });
  }));

  coach.use((req, res) => res.status(404).json({ error: 'Not found' }));
  r.use('/trainer', coach);

  /* ─────────────── staff ─────────────── */
  const staff = Router();
  staff.use(requirePortalAccess(db));
  const canView = requirePortalPermission('bookings.manage', 'classes.manage');
  const canBook = requirePortalPermission('bookings.manage');
  const canManage = requirePortalPermission('classes.manage');
  const actorOf = (req) => ({ id: req.user.sub, role: req.portal.role });
  const perms = (req) => ({
    canBook: req.portal.permissions.includes('bookings.manage'), canManage: req.portal.permissions.includes('classes.manage'),
    branchScope: req.portal.branchScope ?? null,
  });

  // BRANCH SCOPE (multi-location, D2). A manager the owner limited to some
  // branches changes and books classes only at those branches; class types
  // and classes with no branch are whole-gym, for the owner or an unlimited
  // manager. Checked inside the write's transaction, against the row as it
  // is. Nothing changes for the owner or an unlimited manager (no query).
  const scoped = (req) => req.portal.branchScope != null;
  const SESSION_BRANCH = 'SELECT branch_id FROM class_sessions WHERE id = ? AND org_id = ?';
  const SCHEDULE_BRANCH = 'SELECT branch_id FROM class_schedules WHERE id = ? AND org_id = ?';
  const BOOKING_BRANCH = 'SELECT s.branch_id FROM class_bookings b JOIN class_sessions s ON s.id = b.session_id WHERE b.id = ? AND b.org_id = ?';
  /** The row's branch must be in scope (a missing row is left to the service's 404). */
  const rowInScope = async (req, tx, sql, rowId) => {
    if (!scoped(req)) return;
    const row = await tx.q1(sql, [rowId, req.orgId]);
    if (row) requireScope(req.portal, row.branch_id || null, row.branch_id ? 'that branch' : 'classes for the whole gym');
  };
  /** A branch named in the request (to create at, or move to) must be in scope. */
  const inputInScope = (req, branchId) => {
    if (scoped(req) && branchId !== undefined) requireScope(req.portal, branchId || null, branchId ? 'that branch' : 'classes for the whole gym');
  };
  const wholeGym = (req) => {
    if (scoped(req)) throw new ServiceError(403, 'branch_out_of_scope', 'Class types are shared by every branch. Ask the gym owner.');
  };

  /** Everything the Classes screen needs for a date range, in one call. */
  staff.get('/overview', canView, wrap(async (req, res) => {
    const qy = parseQuery(V.rangeQuery, req);
    const { from, to } = range(qy, today(req), 7);
    await topUp(req, to);
    const [sessions, classTypes, coaches, branches] = await Promise.all([
      read(req, (q) => listSessions(q, req.orgId, { from, to, branchId: qy.branchId || null, trainerId: qy.trainerId || null, classTypeId: qy.classTypeId || null })),
      read(req, (q) => listTypes(q, req.orgId, { includeArchived: true })),
      read(req, (q) => listCoaches(q, req.orgId)),
      read(req, (q) => listBranches(q, req.orgId)),
    ]);
    res.json({ from, to, today: today(req), sessions, classTypes, coaches, branches, ...perms(req) });
  }));

  /* class types */
  staff.get('/types', canView, wrap(async (req, res) => {
    res.json({ classTypes: await read(req, (q) => listTypes(q, req.orgId, { includeArchived: true })), ...perms(req) });
  }));
  staff.post('/types', writeLimit, canManage, validate(V.createTypeSchema), wrap(async (req, res) => {
    wholeGym(req);
    res.status(201).json(await write(req, (tx) => createType(tx, { orgId: req.orgId, actor: actorOf(req), input: req.body, ip: req.ip })));
  }));
  staff.patch('/types/:id', writeLimit, canManage, validate(V.updateTypeSchema), wrap(async (req, res) => {
    wholeGym(req);
    res.json(await write(req, (tx) => updateType(tx, { orgId: req.orgId, actor: actorOf(req), typeId: req.params.id, input: req.body, ip: req.ip })));
  }));
  staff.post('/types/:id/status', writeLimit, canManage, validate(V.typeStatusSchema), wrap(async (req, res) => {
    wholeGym(req);
    res.json(await write(req, (tx) => setTypeStatus(tx, { orgId: req.orgId, actor: actorOf(req), typeId: req.params.id, status: req.body.status, ip: req.ip })));
  }));

  /* timetable */
  staff.get('/schedules', canView, wrap(async (req, res) => {
    const [schedules, classTypes, coaches, branches] = await Promise.all([
      read(req, (q) => listSchedules(q, req.orgId, { includeEnded: req.query.includeEnded === '1' })),
      read(req, (q) => listTypes(q, req.orgId)),
      read(req, (q) => listCoaches(q, req.orgId)),
      read(req, (q) => listBranches(q, req.orgId)),
    ]);
    res.json({ schedules, classTypes, coaches, branches, ...perms(req) });
  }));
  staff.post('/schedules', writeLimit, canManage, validate(V.createScheduleSchema), wrap(async (req, res) => {
    inputInScope(req, req.body.branchId ?? null);
    res.status(201).json(await write(req, (tx) => createSchedule(tx, { orgId: req.orgId, actor: actorOf(req), input: req.body, ip: req.ip })));
  }));
  staff.patch('/schedules/:id', writeLimit, canManage, validate(V.updateScheduleSchema), wrap(async (req, res) => {
    inputInScope(req, req.body.branchId);
    const out = await write(req, async (tx) => {
      await rowInScope(req, tx, SCHEDULE_BRANCH, req.params.id);
      return updateSchedule(tx, { orgId: req.orgId, actor: actorOf(req), scheduleId: req.params.id, input: req.body, ip: req.ip });
    });
    await send(req, out.notices);
    res.json({ schedule: out.schedule, removed: out.removed, generated: out.generated, kept: out.kept });
  }));
  staff.post('/schedules/:id/end', writeLimit, canManage, validate(V.endScheduleSchema), wrap(async (req, res) => {
    res.json(await write(req, async (tx) => {
      await rowInScope(req, tx, SCHEDULE_BRANCH, req.params.id);
      return endSchedule(tx, { orgId: req.orgId, actor: actorOf(req), scheduleId: req.params.id, endDate: req.body.endDate || null, ip: req.ip });
    }));
  }));

  /* sessions */
  staff.get('/sessions', canView, wrap(async (req, res) => {
    const qy = parseQuery(V.rangeQuery, req);
    const { from, to } = range(qy, today(req), 7);
    await topUp(req, to);
    res.json({ from, to, sessions: await read(req, (q) => listSessions(q, req.orgId, { from, to, branchId: qy.branchId || null, trainerId: qy.trainerId || null, classTypeId: qy.classTypeId || null })) });
  }));
  staff.post('/sessions', writeLimit, canManage, validate(V.createSessionSchema), wrap(async (req, res) => {
    inputInScope(req, req.body.branchId ?? null);
    res.status(201).json(await write(req, (tx) => createSession(tx, { orgId: req.orgId, actor: actorOf(req), input: req.body, ip: req.ip })));
  }));
  staff.get('/sessions/:id', canView, wrap(async (req, res) => {
    res.json({ ...await read(req, (q) => sessionDetail(q, req.orgId, req.params.id)), ...perms(req) });
  }));
  staff.patch('/sessions/:id', writeLimit, canManage, validate(V.updateSessionSchema), wrap(async (req, res) => {
    inputInScope(req, req.body.branchId);
    const out = await write(req, async (tx) => {
      await rowInScope(req, tx, SESSION_BRANCH, req.params.id);
      return updateSession(tx, { orgId: req.orgId, actor: actorOf(req), sessionId: req.params.id, input: req.body, ip: req.ip });
    });
    await send(req, out.notices);
    res.json({ ...await read(req, (q) => sessionDetail(q, req.orgId, req.params.id)), ...perms(req) });
  }));
  staff.post('/sessions/:id/cancel', writeLimit, canManage, validate(V.cancelSessionSchema), wrap(async (req, res) => {
    const out = await write(req, async (tx) => {
      await rowInScope(req, tx, SESSION_BRANCH, req.params.id);
      return cancelSession(tx, { orgId: req.orgId, actor: actorOf(req), sessionId: req.params.id, reason: req.body.reason || null, ip: req.ip });
    });
    await send(req, out.notices);
    res.json({ ...await read(req, (q) => sessionDetail(q, req.orgId, req.params.id)), cancelledBookings: out.cancelledBookings, ...perms(req) });
  }));

  /* bookings, by staff */
  staff.post('/sessions/:id/bookings', bookLimit, canBook, validate(V.staffBookSchema), wrap(async (req, res) => {
    const out = await book(req, { sessionId: req.params.id, clientId: req.body.clientId, source: 'STAFF', guard: (tx) => rowInScope(req, tx, SESSION_BRANCH, req.params.id) });
    await send(req, out.notices);
    res.status(out.alreadyBooked ? 200 : 201).json({ booking: bookingOut(out.booking), position: out.position, alreadyBooked: out.alreadyBooked });
  }));
  staff.post('/bookings/:id/cancel', bookLimit, canBook, validate(V.staffCancelSchema), wrap(async (req, res) => {
    const out = await write(req, async (tx) => {
      await rowInScope(req, tx, BOOKING_BRANCH, req.params.id);
      return cancelBooking(tx, {
        orgId: req.orgId, bookingId: req.params.id, actor: actorOf(req), staff: true, waiveLate: !!req.body.waiveLate, reason: req.body.reason || null, ip: req.ip,
      });
    });
    await send(req, out.notices);
    res.json({ booking: bookingOut(out.booking), late: out.late, alreadyCancelled: out.alreadyCancelled });
  }));
  staff.post('/bookings/:id/attendance', writeLimit, canBook, validate(V.attendanceSchema), wrap(async (req, res) => {
    const out = await write(req, async (tx) => {
      await rowInScope(req, tx, BOOKING_BRANCH, req.params.id);
      return markAttendance(tx, { orgId: req.orgId, bookingId: req.params.id, status: req.body.status, actor: actorOf(req), ip: req.ip });
    });
    res.json({ booking: bookingOut(out.booking), changed: out.changed });
  }));

  /** One member's bookings (the member page's Classes card). */
  staff.get('/clients/:clientId/bookings', canView, wrap(async (req, res) => {
    const exists = await read(req, (q) => q.q1('SELECT id FROM clients WHERE id = ? AND org_id = ?', [req.params.clientId, req.orgId]));
    if (!exists) throw new ServiceError(404, 'not_found', 'Member not found.');
    res.json({ ...await read(req, (q) => memberBookings(q, { orgId: req.orgId, clientId: req.params.clientId })), ...perms(req) });
  }));

  r.use('/', staff);
  r.use(serviceErrorHandler);
  return r;
}
