// ============================================================
// MULTI-LOCATION -- /api/branches (docs/GYM_OPERATIONS.md §5.5).
//
//   /api/branches/mine/*  the signed-in MEMBER (role CLIENT): home branch,
//                         the branches they may use today, asking to change
//                         home branch (never changing it directly -- D4)
//   /api/branches/*       the gym's STAFF through the Manager Portal gate:
//                         the owner always; a manager with branches.manage
//                         (their branches' details) and/or branches.transfers
//                         (home branches and change requests), limited to the
//                         branches in their branch scope (D2). Creating,
//                         closing and reopening branches, plan branch rules
//                         and managers' scopes are the owner's alone.
//
// Thin on purpose: shapes in validation/branches.js, every rule in
// services/branches/*; whether a member may use a branch is the eligibility
// service's answer (services/eligibility/memberEligibility.js), never this
// router's. The org always comes from the verified token. Reads and writes
// run through orgRead/orgWrite (row-level security on PostgreSQL).
// Notifications go out after the transaction commits (best-effort).
// ============================================================
import { Router } from 'express';
import { requireAuth, requireRole, orgScope } from '../auth.js';
import { requirePortalAccess, requirePortalPermission } from '../permissions.js';
import { validate } from '../validate.js';
import { rateLimit } from '../rateLimit.js';
import { dayKey } from '../utils/time.js';
import { orgRead, orgWrite } from '../utils/orgTx.js';
import { ServiceError, serviceErrorHandler } from '../utils/serviceError.js';
import { isIndependentOrg } from '../services/orgKind.js';
import { notify } from '../services/enterprise/notifications.js';
import { memberContext } from '../services/documents/signatures.js';
import * as V from '../validation/branches.js';
import {
  branchImpact, createBranch, inScope, listBranchesWithCounts, requireScope, setBranchStatus, setManagerScope, updateBranch,
} from '../services/branches/branches.js';
import {
  applyPlanRuleToCurrent, membershipsBranchRules, planBranchAccess, previewApplyToCurrent, setPlanBranchAccess,
} from '../services/branches/branchAccess.js';
import {
  bulkAssignHome, cancelTransfer, decideTransfer, listTransfers, listUnassigned, memberBranchView, requestTransfer, setHomeBranch,
} from '../services/branches/homeBranch.js';

export default function branchesRoutes(db) {
  const r = Router();
  const read = (req, fn) => orgRead(db, req.orgId, fn);
  const write = (req, fn) => orgWrite(db, req.orgId, fn);
  const today = (req) => dayKey(new Date(), req.tz);
  const userLimit = (max) => rateLimit({ windowMs: 60_000, max, keyFn: (req) => req.user?.sub || req.ip || 'anon' });
  const requestLimit = userLimit(10);
  const writeLimit = userLimit(60);
  const wrap = (fn) => async (req, res, next) => { try { await fn(req, res, next); } catch (e) { next(e); } };
  const send = async (req, notices = []) => {
    for (const n of notices) if (n.userId) await notify(db, { orgId: req.orgId, ...n });
  };

  r.use(requireAuth);

  /* ─────────────── member ─────────────── */
  const mine = Router();
  mine.use(requireRole('CLIENT'), orgScope);
  const memberOf = async (req) => {
    if (await isIndependentOrg(db, req.orgId)) return { off: 'no_gym' };
    const member = await read(req, (q) => memberContext(q, { orgId: req.orgId, userId: req.user.sub }));
    return member ? { member } : { off: 'not_a_member' };
  };
  const withMember = wrap(async (req, res, next) => {
    const m = await memberOf(req);
    if (m.off) throw new ServiceError(404, m.off, 'Branches are available for gym members only.');
    req.member = m.member;
    next();
  });

  mine.get('/', wrap(async (req, res) => {
    const m = await memberOf(req);
    if (m.off) return res.json({ enabled: false, reason: m.off });
    const view = await read(req, (q) => memberBranchView(q, { orgId: req.orgId, clientId: m.member.id, day: today(req) }));
    res.json({ enabled: true, today: today(req), ...view });
  }));

  mine.post('/transfer-requests', requestLimit, withMember, validate(V.transferRequestSchema), wrap(async (req, res) => {
    const out = await write(req, (tx) => requestTransfer(tx, {
      orgId: req.orgId, clientId: req.member.id, userId: req.user.sub, toBranchId: req.body.toBranchId, reason: req.body.reason || null,
    }));
    await send(req, out.notices);
    res.status(201).json({ request: out.request });
  }));

  mine.post('/transfer-requests/:id/cancel', requestLimit, withMember, wrap(async (req, res) => {
    const request = await write(req, (tx) => cancelTransfer(tx, { orgId: req.orgId, clientId: req.member.id, requestId: req.params.id, userId: req.user.sub }));
    res.json({ request });
  }));

  mine.use((req, res) => res.status(404).json({ error: 'Not found' }));
  r.use('/mine', mine);

  /* ─────────────── staff ─────────────── */
  const staff = Router();
  staff.use(requirePortalAccess(db));
  const ownerOnly = (req, res, next) => (req.portal.role === 'GYM_OWNER'
    ? next()
    : res.status(403).json({ error: 'Only the gym owner can do this.', code: 'owner_only' }));
  const canTransfer = requirePortalPermission('branches.transfers');
  const canManage = requirePortalPermission('branches.manage');
  const actorOf = (req) => ({ id: req.user.sub, role: req.portal.role });
  const scopeOf = (req) => req.portal.branchScope ?? null;
  const has = (req, perm) => req.portal.permissions.includes(perm);

  /** The gym's branches with counts, and what this person may do with each. */
  staff.get('/', wrap(async (req, res) => {
    const out = await read(req, (q) => listBranchesWithCounts(q, { orgId: req.orgId }));
    const owner = req.portal.role === 'GYM_OWNER';
    res.json({
      ...out,
      branches: out.branches.map((b) => ({ ...b, canEdit: owner || (has(req, 'branches.manage') && inScope(scopeOf(req), b.id)) })),
      scope: scopeOf(req),
      canCreate: owner,
      canTransfer: has(req, 'branches.transfers'),
      canSetPlanRules: owner,
    });
  }));

  staff.post('/', writeLimit, ownerOnly, validate(V.createBranchSchema), wrap(async (req, res) => {
    const branch = await write(req, (tx) => createBranch(tx, { orgId: req.orgId, input: req.body, actor: actorOf(req), ip: req.ip }));
    res.status(201).json({ branch });
  }));

  staff.patch('/:id', writeLimit, canManage, validate(V.updateBranchSchema), wrap(async (req, res) => {
    requireScope(req.portal, req.params.id);
    const branch = await write(req, (tx) => updateBranch(tx, {
      orgId: req.orgId, branchId: req.params.id, input: req.body, canChangeTimezone: req.portal.role === 'GYM_OWNER', actor: actorOf(req), ip: req.ip,
    }));
    res.json({ branch });
  }));

  staff.get('/:id/impact', ownerOnly, wrap(async (req, res) => {
    res.json(await read(req, (q) => branchImpact(q, { orgId: req.orgId, branchId: req.params.id })));
  }));

  staff.post('/:id/status', writeLimit, ownerOnly, validate(V.branchStatusSchema), wrap(async (req, res) => {
    res.json(await write(req, (tx) => setBranchStatus(tx, { orgId: req.orgId, branchId: req.params.id, status: req.body.status, actor: actorOf(req), ip: req.ip })));
  }));

  /* home branches */
  staff.get('/members/unassigned', canTransfer, wrap(async (req, res) => {
    res.json(await read(req, (q) => listUnassigned(q, { orgId: req.orgId, today: today(req), limit: req.query.limit })));
  }));

  staff.post('/members/home', writeLimit, canTransfer, validate(V.bulkHomeSchema), wrap(async (req, res) => {
    const out = await write(req, (tx) => bulkAssignHome(tx, {
      orgId: req.orgId, clientIds: req.body.clientIds, branchId: req.body.branchId, portal: req.portal, actor: actorOf(req), ip: req.ip,
    }));
    await send(req, out.notices);
    res.json({ assigned: out.assigned, skipped: out.skipped });
  }));

  staff.put('/members/:clientId/home', writeLimit, canTransfer, validate(V.setHomeSchema), wrap(async (req, res) => {
    const out = await write(req, (tx) => setHomeBranch(tx, {
      orgId: req.orgId, clientId: req.params.clientId, branchId: req.body.branchId, portal: req.portal, actor: actorOf(req), ip: req.ip,
    }));
    await send(req, out.notices);
    res.json({ changed: out.changed, homeBranch: out.homeBranch });
  }));

  /** One member's branches (the member page): home branch, where they may
   *  train today, each membership's saved rule, their pending request. */
  staff.get('/members/:clientId', requirePortalPermission('members.view'), wrap(async (req, res) => {
    const out = await read(req, async (q) => {
      const view = await memberBranchView(q, { orgId: req.orgId, clientId: req.params.clientId, day: today(req) });
      const memberships = await membershipsBranchRules(q, { orgId: req.orgId, clientId: req.params.clientId, homeBranchId: view.homeBranch?.id || null });
      return { ...view, memberships };
    });
    res.json({ ...out, canChangeHome: has(req, 'branches.transfers') });
  }));

  /* change requests */
  staff.get('/transfers', canTransfer, wrap(async (req, res) => {
    const qy = V.transfersQuery.safeParse({ ...req.query });
    if (!qy.success) throw new ServiceError(422, 'invalid_query', 'Unknown status.');
    res.json({ requests: await read(req, (q) => listTransfers(q, { orgId: req.orgId, status: qy.data.status || 'PENDING', scope: scopeOf(req) })) });
  }));

  for (const [path, decision] of [['approve', 'APPROVE'], ['reject', 'REJECT']]) {
    staff.post(`/transfers/:id/${path}`, writeLimit, canTransfer, validate(V.decideSchema), wrap(async (req, res) => {
      const out = await write(req, (tx) => decideTransfer(tx, {
        orgId: req.orgId, requestId: req.params.id, decision, note: req.body.note || null, portal: req.portal, actor: actorOf(req), ip: req.ip,
      }));
      await send(req, out.notices);
      res.json({ request: out.request });
    }));
  }

  /* plan branch rules (owner) */
  staff.get('/plans/:id/access', ownerOnly, wrap(async (req, res) => {
    const out = await read(req, async (q) => ({
      rule: await planBranchAccess(q, { orgId: req.orgId, packageId: req.params.id }),
      preview: await previewApplyToCurrent(q, { orgId: req.orgId, packageId: req.params.id, today: today(req) }),
    }));
    res.json(out);
  }));

  staff.put('/plans/:id/access', writeLimit, ownerOnly, validate(V.planAccessSchema), wrap(async (req, res) => {
    const rule = await write(req, (tx) => setPlanBranchAccess(tx, {
      orgId: req.orgId, packageId: req.params.id, access: req.body.access, branchIds: req.body.branchIds, actor: actorOf(req), ip: req.ip,
    }));
    // The new rule applies to sales from now on; what applying it to the
    // current members would change comes back so the screen can offer it.
    const preview = await read(req, (q) => previewApplyToCurrent(q, { orgId: req.orgId, packageId: req.params.id, today: today(req) }));
    res.json({ rule, preview });
  }));

  staff.post('/plans/:id/access/apply', writeLimit, ownerOnly, validate(V.applyToCurrentSchema), wrap(async (req, res) => {
    res.json(await write(req, (tx) => applyPlanRuleToCurrent(tx, {
      orgId: req.orgId, packageId: req.params.id, today: today(req), confirmMembers: req.body.confirmMembers, actor: actorOf(req), ip: req.ip,
    })));
  }));

  /* managers' branch scopes (owner) */
  staff.put('/staff/:id/scope', writeLimit, ownerOnly, validate(V.managerScopeSchema), wrap(async (req, res) => {
    res.json(await write(req, (tx) => setManagerScope(tx, { orgId: req.orgId, membershipId: req.params.id, branchIds: req.body.branchIds, actor: actorOf(req), ip: req.ip })));
  }));

  r.use('/', staff);
  r.use(serviceErrorHandler);
  return r;
}
