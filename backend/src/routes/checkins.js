// ============================================================
// QR CHECK-IN -- /api/checkins (docs/GYM_OPERATIONS.md §5.6).
//
//   /api/checkins/mine/*  the signed-in MEMBER (role CLIENT, on the gym's
//                         member list): their personal code (method A) and
//                         scanning the gym's entrance code (method B).
//   /api/checkins/*       the gym's STAFF through the Manager Portal gate:
//                         checkin.record to scan members' codes, decide, see
//                         the day's QR check-ins and show the entrance code;
//                         checkin.override to admit despite a failed check;
//                         the owner alone turns member self check-in on/off.
//                         A manager limited to some branches works only at
//                         those (Feature 3, D2).
//   /api/checkins/display/code  the ENTRANCE SCREEN, with no login: a display
//                         key (X-Display-Key header) made by staff for one
//                         branch returns the current entrance code and the
//                         branch name, and nothing else (audit fix 3,
//                         services/checkins/displays.js).
//
// Thin on purpose: shapes in validation/checkins.js, rules in
// services/checkins/*, eligibility in the shared eligibility service. The gym
// always comes from the verified session, never from a code: a code from
// another gym is refused. Every route is rate-limited. Writes run through
// orgWrite (row-level security on PostgreSQL).
// ============================================================
import { Router } from 'express';
import { requireAuth, requireRole, orgScope } from '../auth.js';
import { requirePortalAccess, requirePortalPermission } from '../permissions.js';
import { validate } from '../validate.js';
import { rateLimit } from '../rateLimit.js';
import { dayKey, zonedTimeToUtc } from '../utils/time.js';
import { orgRead, orgWrite } from '../utils/orgTx.js';
import { ServiceError, serviceErrorHandler } from '../utils/serviceError.js';
import { isIndependentOrg } from '../services/orgKind.js';
import { memberContext } from '../services/documents/signatures.js';
import * as V from '../validation/checkins.js';
import {
  admitPass, checkinBranches, denyPass, inspectPass, issueGymCode, issueMemberPass, memberCheckins,
  recentCheckins, selfCheckIn, selfCheckinEnabled, setSelfCheckin,
} from '../services/checkins/checkins.js';
import { createDisplay, displayCode, listDisplays, parseDisplayKey, revokeDisplay } from '../services/checkins/displays.js';

export default function checkinsRoutes(db) {
  const r = Router();
  const read = (req, fn) => orgRead(db, req.orgId, fn);
  const write = (req, fn) => orgWrite(db, req.orgId, fn);
  const today = (req) => dayKey(new Date(), req.tz);
  const userLimit = (max) => rateLimit({ windowMs: 60_000, max, keyFn: (req) => req.user?.sub || req.ip || 'anon' });
  const wrap = (fn) => async (req, res, next) => { try { await fn(req, res, next); } catch (e) { next(e); } };

  /* ─────────────── entrance screen (no login) ───────────────
     Mounted BEFORE requireAuth: the display key is the only credential this
     route accepts, and this is the only route that accepts it. A session
     token sent here is ignored. Rate-limited per screen and per address. */
  const displayLimit = rateLimit({ windowMs: 60_000, max: 30, keyFn: (req) => `${parseDisplayKey(req.get('x-display-key'))?.displayId || 'bad'}:${req.ip || 'anon'}` });
  const badKeyLimit = rateLimit({ windowMs: 60_000, max: 20, keyFn: (req) => `display-bad:${req.ip || 'anon'}` });
  r.get('/display/code', displayLimit, wrap(async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const parsed = parseDisplayKey(req.get('x-display-key'));
    if (!parsed) return badKeyLimit(req, res, () => next(new ServiceError(401, 'display_invalid', 'This entrance screen link is not valid. Ask the gym to set the screen up again.')));
    res.json(await orgWrite(db, parsed.orgId, (tx) => displayCode(tx, parsed)));
  }));

  r.use(requireAuth);

  /* ─────────────── member ─────────────── */
  const mine = Router();
  mine.use(requireRole('CLIENT'), orgScope);
  const memberOf = async (req) => {
    if (await isIndependentOrg(db, req.orgId)) return { off: 'no_gym' };
    const member = await read(req, (q) => memberContext(q, { orgId: req.orgId, userId: req.user.sub }));
    return member ? { member } : { off: 'not_a_member' };
  };

  // The app asks every 30 s while the code is on screen.
  mine.get('/pass', userLimit(20), wrap(async (req, res) => {
    const m = await memberOf(req);
    if (m.off) return res.json({ enabled: false, reason: m.off });
    const out = await read(req, async (q) => ({
      ...(await issueMemberPass(q, { orgId: req.orgId, clientId: m.member.id, day: today(req) })),
      recent: await memberCheckins(q, { orgId: req.orgId, clientId: m.member.id, limit: 5 }),
    }));
    res.set('Cache-Control', 'no-store');
    res.json({ enabled: true, member: { name: m.member.name }, ...out });
  }));

  mine.post('/self', userLimit(10), validate(V.selfSchema), wrap(async (req, res) => {
    const m = await memberOf(req);
    if (m.off) throw new ServiceError(403, m.off, 'Check-in is for gym members.');
    const out = await write(req, (tx) => selfCheckIn(tx, { orgId: req.orgId, clientId: m.member.id, code: req.body.code, gymTz: req.tz }));
    // A refusal is recorded (and committed) and answered as a refusal.
    if (out.result === 'REFUSED') {
      return res.status(403).json({ error: out.reasons[0]?.message || 'You cannot check in here.', code: 'not_eligible', ...out });
    }
    res.status(out.result === 'DUPLICATE' ? 200 : 201).json(out);
  }));

  mine.use((req, res) => res.status(404).json({ error: 'Not found' }));
  r.use('/mine', mine);

  /* ─────────────── staff ─────────────── */
  const staff = Router();
  staff.use(requirePortalAccess(db));
  const canCheckin = requirePortalPermission('checkin.record');
  const ownerOnly = (req, res, next) => (req.portal.role === 'GYM_OWNER'
    ? next()
    : res.status(403).json({ error: 'Only the gym owner can do this.', code: 'owner_only' }));
  const actorOf = (req) => ({ id: req.user.sub, role: req.portal.role });
  const scanLimit = userLimit(60);

  /** The desk's screen: branches, the switch, and today's QR check-ins. */
  staff.get('/', canCheckin, wrap(async (req, res) => {
    const since = zonedTimeToUtc(today(req), '00:00', req.tz);
    const out = await read(req, async (q) => ({
      branches: await checkinBranches(q, req.orgId),
      selfCheckinEnabled: await selfCheckinEnabled(q, req.orgId),
      recent: await recentCheckins(q, { orgId: req.orgId, sinceIso: new Date(since).toISOString(), branchScope: req.portal.branchScope ?? null }),
    }));
    res.json({
      today: today(req), ...out, branchScope: req.portal.branchScope ?? null,
      canOverride: req.portal.permissions.includes('checkin.override'), canChangeSettings: req.portal.role === 'GYM_OWNER',
    });
  }));

  staff.post('/inspect', scanLimit, canCheckin, validate(V.inspectSchema), wrap(async (req, res) => {
    const out = await read(req, (q) => inspectPass(q, { orgId: req.orgId, token: req.body.token, branchId: req.body.branchId || null, portal: req.portal, gymTz: req.tz }));
    res.json(out);
  }));

  staff.post('/admit', scanLimit, canCheckin, validate(V.admitSchema), wrap(async (req, res) => {
    const out = await write(req, (tx) => admitPass(tx, {
      orgId: req.orgId, token: req.body.token, branchId: req.body.branchId || null, override: req.body.override || null,
      portal: req.portal, actor: actorOf(req), ip: req.ip, gymTz: req.tz,
    }));
    res.status(out.result === 'DUPLICATE' ? 200 : 201).json(out);
  }));

  staff.post('/deny', scanLimit, canCheckin, validate(V.denySchema), wrap(async (req, res) => {
    const out = await write(req, (tx) => denyPass(tx, {
      orgId: req.orgId, token: req.body.token, branchId: req.body.branchId || null, reason: req.body.reason || null,
      portal: req.portal, actor: actorOf(req), ip: req.ip, gymTz: req.tz,
    }));
    res.json(out);
  }));

  /** The entrance screen asks every 15 s. */
  staff.get('/display-code', userLimit(30), canCheckin, wrap(async (req, res) => {
    const qy = V.displayQuery.safeParse({ ...req.query });
    if (!qy.success) throw new ServiceError(422, 'invalid_query', 'Unknown branch.');
    const out = await read(req, (q) => issueGymCode(q, { orgId: req.orgId, branchId: qy.data.branchId || null, portal: req.portal }));
    res.set('Cache-Control', 'no-store');
    res.json(out);
  }));

  /* Entrance screens: staff who may show the entrance code may set up a
     screen for it (their branches only), see the gym's screens and switch
     one off. The key is in the POST answer once and never again. */
  staff.get('/displays', canCheckin, wrap(async (req, res) => {
    res.json({ displays: await read(req, (q) => listDisplays(q, { orgId: req.orgId, branchScope: req.portal.branchScope ?? null })) });
  }));

  staff.post('/displays', userLimit(10), canCheckin, validate(V.displayCreateSchema), wrap(async (req, res) => {
    const out = await write(req, (tx) => createDisplay(tx, { orgId: req.orgId, branchId: req.body.branchId || null, label: req.body.label, portal: req.portal, actor: actorOf(req), ip: req.ip }));
    res.set('Cache-Control', 'no-store');
    res.status(201).json(out);
  }));

  staff.delete('/displays/:id', userLimit(20), canCheckin, wrap(async (req, res) => {
    res.json(await write(req, (tx) => revokeDisplay(tx, { orgId: req.orgId, displayId: String(req.params.id).slice(0, 64), portal: req.portal, actor: actorOf(req), ip: req.ip })));
  }));

  staff.get('/settings', ownerOnly, wrap(async (req, res) => {
    res.json({ selfCheckinEnabled: await read(req, (q) => selfCheckinEnabled(q, req.orgId)) });
  }));

  staff.put('/settings', userLimit(20), ownerOnly, validate(V.settingsSchema), wrap(async (req, res) => {
    res.json(await write(req, (tx) => setSelfCheckin(tx, { orgId: req.orgId, enabled: req.body.selfCheckinEnabled, actor: actorOf(req), ip: req.ip })));
  }));

  r.use(staff);
  r.use(serviceErrorHandler);
  return r;
}
