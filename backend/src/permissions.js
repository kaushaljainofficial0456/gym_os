// ============================================================
// CENTRALIZED PERMISSIONS (Phase 2 production hardening) -- a single
// source of truth for "can this role do X", replacing scattered
// `role === 'GYM_OWNER'` conditions with requirePermission('x.y') so a
// permission's actual grant list lives in exactly one place.
//
// Deliberately additive, not a rewrite: requireRole(...) in auth.js is
// untouched and every existing route keeps using it exactly as before.
// New routes (and any existing route opportunistically migrated later)
// use requirePermission() instead -- see its own comment below for why
// that's a strictly STRONGER check, never a weaker one, when layered
// alongside an existing requireRole gate.
//
// A permission string is 'resource.action' (e.g. 'billing.refund'),
// matching the shape the hardening spec itself asks for.
// ============================================================
import { resolvePortalAccess } from './services/manager/permissions.js';

// SUPER_ADMIN's '*' is the one deliberate wildcard -- everything else
// is an explicit allow-list. A role/permission pair not listed here is
// denied by default (hasPermission returns false), never silently
// allowed -- see requirePermission's own 403 path.
export const PERMISSIONS = Object.freeze({
  SUPER_ADMIN: ['*'],
  GYM_OWNER: [
    'billing.view', 'billing.refund', 'billing.reconcile',
    'members.view', 'members.manage',
    'trainers.view', 'trainers.manage',
    'branches.view', 'branches.manage',
    'reports.view', 'settings.manage',
    /* Access control is split into three permissions rather than one,
       because they are three genuinely different levels of trust:

         access.view    reading the crowd, device health and the event
                        log -- operational, and safe for a manager.
         access.manage  adding devices, mapping members, correcting a
                        presence session. Changes who the building
                        thinks is inside.
         access.connect  provider credentials and webhook secrets. This
                        is the key to the front door, and it is the
                        owner's alone -- a manager who can add a device
                        still cannot point the gym at a different
                        access system. */
    'access.view', 'access.manage', 'access.connect',
  ],
  MANAGER: [
    'billing.view',
    'members.view', 'members.manage',
    'trainers.view', 'trainers.manage',
    'branches.view',
    'reports.view',
    'access.view', 'access.manage',
  ],
  STAFF: [
    'members.view',
    'attendance.manage',
    // Front-desk staff need to see how busy it is and who is inside;
    // they do not configure the hardware.
    'access.view',
  ],
  TRAINER: [
    'clients.manage_assigned',
    'workouts.manage', 'nutrition.manage',
    // The gym's crowd level only -- the aggregate, gated again at the
    // route by whether the owner has enabled trainer visibility. A
    // trainer never reaches the device, provider or event surfaces.
    'access.crowd.view',
  ],
  CLIENT: [
    'self.manage',
  ],
});

export function hasPermission(role, permission) {
  const granted = PERMISSIONS[role];
  if (!granted) return false;
  return granted.includes('*') || granted.includes(permission);
}

/** Call AFTER requireAuth (needs req.user.role). Meant to be layered
 *  ALONGSIDE an existing requireRole(...) gate on a route being
 *  migrated, not as a silent replacement for it -- requireRole answers
 *  "is this role even allowed near this route at all" (coarse, and
 *  every existing test already asserts it), requirePermission answers
 *  the finer "can THIS SPECIFIC role do THIS SPECIFIC action" using
 *  the one shared matrix above instead of a route-local check. Denying
 *  is always the safe failure mode: an unrecognized role or an
 *  unlisted permission both fall through to hasPermission's own
 *  default-false, never an implicit allow. */
export const requirePermission = (permission) => (req, res, next) => {
  if (!hasPermission(req.user?.role, permission)) {
    return res.status(403).json({ error: 'Insufficient permissions', required: permission });
  }
  next();
};

// ============================================================
// MANAGER PORTAL ACCESS for routers outside routes/manager.js.
//
// Same rule, same answers as the Manager Portal's own gate (routes/
// manager.js): the gym's owner always; a MANAGER only with an active
// manager membership at this gym, and then only the permissions the owner
// granted -- re-read from the database on every request
// (services/manager/permissions.js#resolvePortalAccess), never from the
// token. Trainers, members and platform admins get 403. Used by the gym
// operations routers (documents, and later classes/check-ins/branches) so
// they do not each copy the gate.
//
//   r.use(requireAuth, requirePortalAccess(db));
//   r.get('/', requirePortalPermission('documents.view', 'documents.manage'), handler);
// ============================================================

/** Call AFTER requireAuth. Sets req.orgId (from the token) and req.portal. */
export const requirePortalAccess = (db) => async (req, res, next) => {
  try {
    const access = await resolvePortalAccess(db, { userId: req.user?.sub, role: req.user?.role, orgId: req.user?.org });
    if (!access) {
      return res.status(403).json({ error: "You don't have access to the Manager Portal for this gym.", code: 'portal_forbidden' });
    }
    req.orgId = req.user.org;
    req.portal = access;
    next();
  } catch (e) { next(e); }
};

/** Call AFTER requirePortalAccess. Passes when the person holds ANY of the
 *  listed permission keys (owners hold all of them). */
export const requirePortalPermission = (...keys) => (req, res, next) => (
  keys.some((k) => req.portal?.permissions?.includes(k))
    ? next()
    : res.status(403).json({ error: "Your account isn't allowed to do this. Ask the gym owner.", required: keys[0] }));
