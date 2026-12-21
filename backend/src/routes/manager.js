// ============================================================
// /api/manager -- THE MANAGER PORTAL API.
//
// The gym's front office: register the people who buy a membership at the
// desk, sell and renew memberships, record the money taken in cash/UPI/card,
// print receipts, see the gym's numbers, and (owner only) manage the
// managers.
//
// WHO GETS IN. Every route below runs behind three gates, in order:
//   1. requireAuth   -- a valid session (deactivated accounts and
//                       suspended gyms are already refused there);
//   2. portal        -- the person is this gym's owner, or holds an ACTIVE
//                       MANAGER membership at it, re-read from the database
//                       on every request (services/manager/permissions.js);
//   3. can(perm)     -- the specific permission the owner granted.
// The gym is ALWAYS the one in the verified token (req.user.org). No route
// reads a gym id from the URL, the query or the body, so there is nothing
// to change to reach another gym's data; every query also carries
// `org_id = ?`, and on PostgreSQL runs inside a transaction that sets
// app.org_id so row-level security backs that filter up (scoped()).
//
// MONEY. Prices come from the plan row, never the request. Paid/outstanding
// are derived from payments + adjustments, never stored. Payment rows are
// immutable: corrections and refunds are adjustments with a reason. Every
// write that moves money carries an idempotency key, so a double tap or a
// retried request lands once.
// ============================================================
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, invalidateUserActive } from '../auth.js';
import { validate } from '../validate.js';
import { rateLimit } from '../rateLimit.js';
import { id, now } from '../ids.js';
import { dayKey, shiftDayKey } from '../utils/time.js';
import { requireDeliverableEmail } from '../services/signupVerification.js';
import { track } from '../services/events.js';
import { notify, notifyOwners } from '../services/enterprise/notifications.js';
import { syncPrimaryMembership } from '../services/enterprise/gymMemberships.js';
import { isValidTransition } from '../services/enterprise/membershipLifecycle.js';
import { receiptManualPayment } from '../services/payments/receipts.js';
import {
  resolvePortalAccess, PERMISSION_CATALOGUE, DEFAULT_MANAGER_PERMISSIONS, sanitizePermissions, parseStoredPermissions,
} from '../services/manager/permissions.js';
import {
  toPaise, toRupees, isDayKey, membershipEndDate, approxDays, planDuration, durationLabel,
  settleRegistration, validateAdditionalPayment, paymentStateFor, legacyPaymentStatus, activationSatisfied,
  membershipView, pickCurrent, memberStatus, DURATION_UNITS, PAYMENT_METHODS, ACTIVATION_POLICIES,
} from '../services/manager/memberships.js';
import { audit } from '../services/manager/audit.js';
import { payLink } from '../services/followups/config.js';
import { issueInvite, sendInviteEmail, unusablePasswordHash, previewInvite, acceptInvite, revokeInvites } from '../services/manager/invites.js';
import { renderMembershipReceiptPdf } from '../services/manager/receiptPdf.js';
import memberOnboardingRoutes from './memberOnboarding.js';
import { issueMemberInvite, sendMemberInviteEmail } from '../services/onboarding/memberInvites.js';
import { lockMemberWrites } from '../services/onboarding/importEngine.js';
import {
  WAIVER_VERSION, formFor, checkSubmission, recordDeclaration, isDeletedAccount, latestDeclaration, declarationStatus, declarationView,
} from '../services/manager/healthDeclaration.js';

const isUniqueViolation = (e) => e?.code === '23505' || /UNIQUE constraint|duplicate key/i.test(String(e?.message || ''));
const n = (v) => { const x = Number(v); return Number.isFinite(x) ? x : 0; };
const normPhone = (p) => String(p || '').replace(/\D/g, '').slice(-10);

// Coarse status kept in step with lifecycle_status -- the same map
// membershipLifecycle.js uses, so every existing screen reads these rows
// the same way it reads every other subscription.
const COARSE = {
  ACTIVE: 'active', PAUSED: 'active', SUSPENDED: 'active', REFUND_PENDING: 'active',
  EXPIRED: 'expired', CANCELLED: 'cancelled', REFUNDED: 'cancelled', TRANSFERRED: 'cancelled',
  PENDING_PAYMENT: 'overdue', // a membership awaiting payment is money owed, which is what 'overdue' means to the owner views
};

const money = z.number().finite().min(0).max(10_000_000);
const dayStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const idemKey = z.string().trim().min(8).max(80);
const optText = (max) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));

const paymentInput = z.object({
  status: z.enum(['PAID', 'PARTIAL', 'UNPAID']),
  amount: money.optional().default(0),
  method: z.enum(PAYMENT_METHODS).optional().nullable(),
  paidOn: dayStr.optional().nullable(),
  reference: optText(80),
  notes: optText(500),
});

export default function managerRoutes(db) {
  const r = Router();

  /* ─────────────── public: accepting an invite ───────────────
     Mounted before requireAuth: the person following an invite link is,
     by definition, not signed in yet. Rate limited per address; the
     token itself is 256 bits and single-use. */
  const inviteLimit = rateLimit({ windowMs: 60_000, max: 20, keyFn: (req) => req.ip || 'anon' });
  const INVITE_ERRORS = {
    malformed: 'This link is not valid.', invalid: 'This link is not valid.',
    used: 'This link has already been used. Sign in, or ask the gym to send a new one.',
    revoked: 'A newer link has been sent. Use the most recent email.',
    expired: 'This link has expired. Ask the gym to send a new one.',
    inactive: 'This account has been switched off. Ask the gym.',
  };
  r.get('/invites/preview', inviteLimit, async (req, res) => {
    const out = await previewInvite(db, String(req.query.token || ''));
    if (!out.ok) return res.status(422).json({ error: INVITE_ERRORS[out.reason] || INVITE_ERRORS.invalid, reason: out.reason });
    const [user, org] = await Promise.all([
      db.q1('SELECT name, email FROM users WHERE id = ?', [out.invite.user_id]),
      db.q1('SELECT name FROM organizations WHERE id = ?', [out.invite.org_id]),
    ]);
    res.json({ name: user?.name || '', email: user?.email || '', gymName: org?.name || '', kind: out.invite.kind });
  });
  r.post('/invites/accept', inviteLimit, validate(z.object({
    token: z.string().min(1).max(200),
    password: z.string().min(8, 'Use at least 8 characters').max(200),
  })), async (req, res) => {
    const out = await acceptInvite(db, req.body.token, req.body.password);
    if (!out.ok) return res.status(422).json({ error: INVITE_ERRORS[out.reason] || INVITE_ERRORS.invalid, reason: out.reason });
    await audit(db, { orgId: out.orgId, actor: { id: out.userId, role: out.kind === 'MANAGER' ? 'MANAGER' : 'CLIENT' }, action: 'account.claimed', entityType: 'user', entityId: out.userId }).catch(() => {});
    res.json({ ok: true, kind: out.kind });
  });

  /* ─────────────── everything else: signed in, portal access ─────────────── */
  r.use(requireAuth);
  r.use(async (req, res, next) => {
    try {
      const access = await resolvePortalAccess(db, { userId: req.user.sub, role: req.user.role, orgId: req.user.org });
      if (!access) {
        return res.status(403).json({ error: "You don't have access to the Manager Portal for this gym.", code: 'portal_forbidden' });
      }
      req.orgId = req.user.org;
      req.portal = access;
      next();
    } catch (e) { next(e); }
  });
  const can = (...perms) => (req, res, next) => (perms.some((p) => req.portal.permissions.includes(p))
    ? next()
    : res.status(403).json({ error: "Your account isn't allowed to do this. Ask the gym owner.", required: perms[0] }));
  const ownerOnly = (req, res, next) => (req.portal.role === 'GYM_OWNER'
    ? next()
    : res.status(403).json({ error: 'Only the gym owner can do this.' }));
  const actorOf = (req) => ({ id: req.user.sub, role: req.portal.role });
  const today = (req) => dayKey(new Date(), req.tz);
  const writeLimit = rateLimit({ windowMs: 60_000, max: 60, keyFn: (req) => req.user?.sub || 'anon' });

  /** Read inside a transaction that sets app.org_id on PostgreSQL, so RLS
   *  backs up every query's own org filter. SQLite (dev/tests) has no RLS
   *  and a single connection, so it reads directly. */
  const scoped = (req, fn) => (db.driver === 'postgres' ? db.tx(fn, { orgId: req.orgId }) : fn(db));
  /** Writes are always one transaction (atomic), org-scoped on PostgreSQL. */
  const write = (req, fn) => db.tx(fn, { orgId: req.orgId });

  /* Existing members: import, invitations, who is on Barbell (see the file). */
  r.use('/onboarding', memberOnboardingRoutes(db, { can, scoped, write, actorOf, today }));

  async function gymSettings(q, orgId) {
    const row = await q.q1('SELECT membership_activation FROM gym_settings WHERE org_id = ?', [orgId]).catch(() => null);
    const policy = ACTIVATION_POLICIES.includes(row?.membership_activation) ? row.membership_activation : 'ON_CREATE';
    // Read on its own: on a database not yet migrated the column is missing,
    // and that must not reset the activation policy above to its default.
    const health = await q.q1('SELECT health_form_in_app FROM gym_settings WHERE org_id = ?', [orgId]).catch(() => null);
    return { activationPolicy: policy, healthFormInApp: !!Number(health?.health_form_in_app) };
  }

  /** The member row for this gym, or null. The ONE way any member route
   *  finds a member: by id AND this gym. */
  const getMember = (q, orgId, clientId) => q.q1(
    `SELECT c.*, COALESCE(u.name, c.display_name) AS name, COALESCE(u.email, c.email) AS email, COALESCE(u.phone, c.phone) AS phone,
            u.active AS user_active, u.email_verified, u.terms_accepted_at, u.avatar, u.role AS user_role
       FROM clients c LEFT JOIN users u ON u.id = c.user_id
      WHERE c.id = ? AND c.org_id = ?`, [clientId, orgId]);
  /** Active as the desk sees it. A member with a Barbell account follows the
   *  account; a member the gym imported (no account yet) follows the
   *  gym's own record (clients.status INACTIVE = deactivated). */
  const isActive = (m) => (m.user_id
    ? !(m.user_active === 0 || m.user_active === '0' || m.user_active === false)
    : (m.client_status ?? m.status) !== 'INACTIVE');
  const getMembership = (q, orgId, subId) => q.q1('SELECT * FROM subscriptions WHERE id = ? AND org_id = ?', [subId, orgId]);

  /** Paid so far on one membership, in paise: payments + adjustments. */
  async function paidOn(q, orgId, subId) {
    const [p, a] = await Promise.all([
      q.q1(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE org_id = ? AND subscription_id = ? AND status = 'paid'`, [orgId, subId]),
      q.q1(`SELECT COALESCE(SUM(amount), 0) AS s FROM payment_adjustments WHERE org_id = ? AND subscription_id = ?`, [orgId, subId]),
    ]);
    return toPaise(n(p?.s)) + toPaise(n(a?.s));
  }

  /** Every member of the gym with their memberships and money -- the one
   *  dataset the directory, dashboard and reports all derive from, so they
   *  can never disagree about who is active or what is owed. */
  async function loadGym(q, req) {
    const orgId = req.orgId;
    const [members, subs, pays, adjs, signed] = await Promise.all([
      q.q(`SELECT c.id, c.user_id, c.created_at, c.sex, c.registered_by, c.status AS client_status,
                  COALESCE(u.name, c.display_name) AS name, COALESCE(u.email, c.email) AS email, COALESCE(u.phone, c.phone) AS phone, u.active AS user_active
             FROM clients c LEFT JOIN users u ON u.id = c.user_id WHERE c.org_id = ?`, [orgId]),
      q.q('SELECT * FROM subscriptions WHERE org_id = ?', [orgId]),
      q.q(`SELECT subscription_id, SUM(amount) AS s FROM payments
            WHERE org_id = ? AND status = 'paid' AND subscription_id IS NOT NULL GROUP BY subscription_id`, [orgId]),
      q.q(`SELECT subscription_id, SUM(amount) AS s FROM payment_adjustments
            WHERE org_id = ? AND subscription_id IS NOT NULL GROUP BY subscription_id`, [orgId]),
      q.q(`SELECT client_id, MAX(created_at) AS at FROM health_declarations
            WHERE org_id = ? AND waiver_version = ? GROUP BY client_id`, [orgId, WAIVER_VERSION]),
    ]);
    const signedAt = new Map(signed.map((s) => [s.client_id, s.at]));
    const paid = new Map();
    for (const p of pays) paid.set(p.subscription_id, (paid.get(p.subscription_id) || 0) + toPaise(n(p.s)));
    for (const a of adjs) paid.set(a.subscription_id, (paid.get(a.subscription_id) || 0) + toPaise(n(a.s)));
    const t = today(req);
    const viewsBy = new Map();
    const allViews = [];
    for (const s of subs) {
      const v = { ...membershipView(s, paid.get(s.id) || 0, { tz: req.tz, today: t }), clientId: s.client_id };
      allViews.push(v);
      if (!viewsBy.has(s.client_id)) viewsBy.set(s.client_id, []);
      viewsBy.get(s.client_id).push(v);
    }
    const rows = members.map((m) => {
      const views = viewsBy.get(m.id) || [];
      const current = pickCurrent(views);
      const active = isActive(m);
      const outstanding = views.filter((v) => !['CANCELLED', 'REFUNDED'].includes(v.status)).reduce((s, v) => s + toPaise(v.outstanding), 0);
      return {
        id: m.id, name: m.name, email: m.email, phone: m.phone, gender: m.sex || null,
        registeredAt: m.created_at, active, current, outstanding: toRupees(outstanding),
        status: memberStatus({ active, current }),
        memberships: views,
        waiver: declarationStatus(signedAt.has(m.id) ? { waiver_version: WAIVER_VERSION, created_at: signedAt.get(m.id) } : null),
      };
    });
    return { rows, allViews, today: t };
  }

  const memberRowOut = (m) => ({
    id: m.id, name: m.name, email: m.email, phone: m.phone, gender: m.gender,
    registeredAt: m.registeredAt, status: m.status, outstanding: m.outstanding,
    plan: m.current ? { id: m.current.planId, name: m.current.planName } : null,
    startDate: m.current?.startDate || null, endDate: m.current?.endDate || null,
    paymentState: m.current?.paymentState || null,
    membershipStatus: m.current?.status || null,
    waiver: m.waiver,
  });
  /** Training now, so they should have a current health declaration. */
  const needsWaiver = (m) => m.active && (m.status === 'ACTIVE' || m.status === 'EXPIRING') && m.waiver !== 'CURRENT';

  /* ───────────────────────── session ───────────────────────── */
  r.get('/session', async (req, res) => {
    const [user, org, settings] = await Promise.all([
      db.q1('SELECT id, name, email, phone FROM users WHERE id = ?', [req.user.sub]),
      db.q1('SELECT id, name, currency, timezone FROM organizations WHERE id = ?', [req.orgId]),
      gymSettings(db, req.orgId),
    ]);
    res.json({
      user, role: req.portal.role, permissions: req.portal.permissions,
      gym: { id: org?.id, name: org?.name, currency: org?.currency || 'INR', timezone: org?.timezone || req.tz },
      settings, today: today(req),
      catalogue: { permissions: PERMISSION_CATALOGUE, paymentMethods: PAYMENT_METHODS, durationUnits: DURATION_UNITS, activationPolicies: ACTIVATION_POLICIES },
    });
  });

  /* ───────────────────────── plans ───────────────────────── */
  const planOut = (p) => {
    const d = planDuration(p);
    return {
      id: p.id, name: p.name, description: p.description || null, price: n(p.amount), currency: p.currency || 'INR',
      durationCount: d.count, durationUnit: d.unit, durationLabel: durationLabel(d),
      benefits: String(p.features || '').split('\n').map((s) => s.trim()).filter(Boolean),
      archived: String(p.status || 'active').toLowerCase() === 'archived',
    };
  };
  const planBody = z.object({
    name: z.string().trim().min(1).max(80),
    description: optText(500),
    price: money,
    durationCount: z.number().int().min(1).max(3650),
    durationUnit: z.enum(DURATION_UNITS),
    benefits: z.array(z.string().trim().min(1).max(120)).max(20).optional().default([]),
  });

  r.get('/plans', can('members.view', 'plans.manage'), async (req, res) => {
    const rows = await scoped(req, (q) => q.q('SELECT * FROM packages WHERE org_id = ? ORDER BY amount ASC, name ASC', [req.orgId]));
    const plans = rows.map(planOut);
    res.json({ plans: req.query.archived === '1' ? plans : plans.filter((p) => !p.archived) });
  });

  r.post('/plans', writeLimit, can('plans.manage'), validate(planBody), async (req, res) => {
    const b = req.body;
    const pId = id('pkg');
    const ts = now();
    const plan = await write(req, async (tx) => {
      await tx.run(
        `INSERT INTO packages (id, org_id, name, amount, currency, period_days, features, description, duration_count, duration_unit, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, 'active', ?, ?)`,
        [pId, req.orgId, b.name, toRupees(toPaise(b.price)), approxDays(b.durationCount, b.durationUnit), b.benefits.join('\n') || null,
          b.description, b.durationCount, b.durationUnit, ts, ts]);
      const row = await tx.q1('SELECT * FROM packages WHERE id = ?', [pId]);
      await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: 'plan.created', entityType: 'plan', entityId: pId, after: row, ip: req.ip });
      return row;
    });
    res.status(201).json({ plan: planOut(plan) });
  });

  r.patch('/plans/:id', writeLimit, can('plans.manage'), validate(planBody.partial()), async (req, res) => {
    const out = await write(req, async (tx) => {
      const before = await tx.q1('SELECT * FROM packages WHERE id = ? AND org_id = ?', [req.params.id, req.orgId]);
      if (!before) return null;
      const b = req.body;
      const d = planDuration(before);
      const count = b.durationCount ?? d.count;
      const unit = b.durationUnit ?? d.unit;
      await tx.run(
        `UPDATE packages SET name = ?, description = ?, amount = ?, features = ?, duration_count = ?, duration_unit = ?, period_days = ?, updated_at = ?
          WHERE id = ? AND org_id = ?`,
        [b.name ?? before.name, b.description !== undefined ? b.description : before.description,
          b.price !== undefined ? toRupees(toPaise(b.price)) : before.amount,
          b.benefits !== undefined ? (b.benefits.join('\n') || null) : before.features,
          count, unit, approxDays(count, unit), now(), before.id, req.orgId]);
      const after = await tx.q1('SELECT * FROM packages WHERE id = ?', [before.id]);
      await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: 'plan.updated', entityType: 'plan', entityId: before.id, before, after, ip: req.ip });
      return after;
    });
    if (!out) return res.status(404).json({ error: 'Plan not found' });
    // A price change applies to memberships sold from now on. Every
    // existing membership kept the price it was sold at (subscriptions.amount).
    res.json({ plan: planOut(out) });
  });

  for (const [action, status] of [['archive', 'archived'], ['unarchive', 'active']]) {
    r.post(`/plans/:id/${action}`, writeLimit, can('plans.manage'), async (req, res) => {
      const ok = await write(req, async (tx) => {
        const before = await tx.q1('SELECT * FROM packages WHERE id = ? AND org_id = ?', [req.params.id, req.orgId]);
        if (!before) return false;
        await tx.run('UPDATE packages SET status = ?, updated_at = ? WHERE id = ? AND org_id = ?', [status, now(), before.id, req.orgId]);
        await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: `plan.${action}d`, entityType: 'plan', entityId: before.id, ip: req.ip });
        return true;
      });
      if (!ok) return res.status(404).json({ error: 'Plan not found' });
      res.json({ ok: true });
    });
  }

  /* ───────────────────────── members: directory ───────────────────────── */
  const INACTIVE = new Set(['EXPIRED', 'NO_MEMBERSHIP', 'DEACTIVATED', 'CANCELLED']);
  r.get('/members', can('members.view'), async (req, res) => {
    const { rows } = await scoped(req, (q) => loadGym(q, req));
    const qs = req.query;
    const text = String(qs.q || '').trim().toLowerCase();
    const digits = text.replace(/\D/g, '');
    let out = rows;
    if (text) {
      out = out.filter((m) => (m.name || '').toLowerCase().includes(text) || (m.email || '').toLowerCase().includes(text)
        || (digits.length >= 3 && normPhone(m.phone).includes(digits)));
    }
    const status = String(qs.status || '');
    if (status === 'INACTIVE') out = out.filter((m) => INACTIVE.has(m.status));
    else if (status === 'ACTIVE') out = out.filter((m) => m.status === 'ACTIVE' || m.status === 'EXPIRING');
    else if (status) out = out.filter((m) => m.status === status);
    if (qs.plan) out = out.filter((m) => m.current?.planId === qs.plan);
    if (qs.payment) out = out.filter((m) => m.current?.paymentState === qs.payment);
    if (qs.owes === '1') out = out.filter((m) => m.active && m.outstanding > 0);
    if (qs.waiver === 'missing') out = out.filter(needsWaiver);
    if (isDayKey(qs.from)) out = out.filter((m) => String(m.registeredAt || '').slice(0, 10) >= qs.from);
    if (isDayKey(qs.to)) out = out.filter((m) => String(m.registeredAt || '').slice(0, 10) <= qs.to);
    const dir = qs.dir === 'asc' ? 1 : -1;
    const sort = String(qs.sort || 'registered');
    const key = {
      name: (m) => (m.name || '').toLowerCase(),
      registered: (m) => m.registeredAt || '',
      expiry: (m) => m.current?.endDate || '',
      outstanding: (m) => m.outstanding,
    }[sort] || ((m) => m.registeredAt || '');
    out = [...out].sort((a, b) => {
      const x = key(a); const y = key(b);
      return (x < y ? -1 : x > y ? 1 : 0) * (sort === 'name' && !qs.dir ? 1 : dir);
    });
    const pageSize = Math.min(100, Math.max(1, parseInt(qs.pageSize, 10) || 25));
    const total = out.length;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(pages, Math.max(1, parseInt(qs.page, 10) || 1));
    // The money columns are part of the front-desk job (who still owes) --
    // shown to anyone who can see members.
    // Gym-wide counts for the status tabs (not narrowed by the filters, so a
    // tab's number does not change as you click between tabs).
    const counts = {
      ALL: rows.length,
      ACTIVE: rows.filter((m) => m.status === 'ACTIVE' || m.status === 'EXPIRING').length,
      EXPIRING: rows.filter((m) => m.status === 'EXPIRING').length,
      EXPIRED: rows.filter((m) => m.status === 'EXPIRED').length,
      PENDING_PAYMENT: rows.filter((m) => m.status === 'PENDING_PAYMENT').length,
      PAUSED: rows.filter((m) => m.status === 'PAUSED').length,
      OWES: rows.filter((m) => m.active && m.outstanding > 0).length,
      NO_WAIVER: rows.filter(needsWaiver).length,
    };
    res.json({
      members: out.slice((page - 1) * pageSize, page * pageSize).map(memberRowOut),
      total, page, pageSize, pages, counts,
    });
  });

  /* ───────────────────────── members: register ───────────────────────── */
  const registerBody = z.object({
    name: z.string().trim().min(2, 'Enter the full name').max(80),
    email: z.string().trim().toLowerCase().email('Enter a valid email address').max(160),
    phone: z.string().trim().min(7, 'Enter a valid phone number').max(20).regex(/^[+\d][\d\s-]{6,19}$/, 'Enter a valid phone number'),
    gender: z.enum(['male', 'female', 'other', 'prefer_not_to_say']),
    dateOfBirth: dayStr.optional().nullable(),
    address: optText(300),
    emergencyContactName: optText(80),
    emergencyContactPhone: optText(20),
    referralSource: optText(80),
    notes: optText(1000),
    planId: z.string().min(1),
    startDate: dayStr.optional().nullable(),
    discount: money.optional().default(0),
    payment: paymentInput,
    sendInvite: z.boolean().optional().default(true),
    confirmDuplicatePhone: z.boolean().optional().default(false),
    leadId: z.string().max(60).optional().nullable(),
    idempotencyKey: idemKey,
  });

  /** Shared money checks for anything that sells a membership. */
  function checkPayment(req, p) {
    const t = today(req);
    if (p.status !== 'UNPAID' && !p.method) return 'Choose how the member paid.';
    if (p.paidOn && p.paidOn > t) return 'A payment cannot be dated in the future.';
    if (p.paidOn && p.paidOn < shiftDayKey(t, -366)) return 'That payment date is more than a year ago.';
    return null;
  }
  function checkStart(req, start) {
    const t = today(req);
    if (!isDayKey(start)) return 'Enter a valid start date.';
    if (start < shiftDayKey(t, -366) || start > shiftDayKey(t, 366)) return 'The start date must be within a year of today.';
    return null;
  }
  const paidAtFor = (req, paidOn) => (paidOn && paidOn !== today(req) ? `${paidOn}T12:00:00.000Z` : now());

  r.post('/members', writeLimit, can('members.create'), validate(registerBody), requireDeliverableEmail, async (req, res) => {
    const b = req.body;
    const orgId = req.orgId;
    if (b.payment.status !== 'UNPAID' && !req.portal.permissions.includes('payments.record')) {
      return res.status(403).json({ error: "Your account can't record payments. Register the member as unpaid, or ask the owner." });
    }

    // A retried submit returns what the first one created.
    const replay = await scoped(req, (q) => q.q1('SELECT id, client_id FROM subscriptions WHERE org_id = ? AND idempotency_key = ?', [orgId, b.idempotencyKey]));
    if (replay) return res.status(200).json({ replayed: true, memberId: replay.client_id, membershipId: replay.id });

    const importedHere = await scoped(req, (q) => q.q1('SELECT id FROM clients WHERE org_id = ? AND user_id IS NULL AND LOWER(email) = ?', [orgId, b.email]));
    if (importedHere) {
      return res.status(409).json({ code: 'member_exists', memberId: importedHere.id,
        error: 'This person is already a member here. Open their profile to renew or add a membership.' });
    }
    const existing = await db.q1('SELECT id, org_id, role FROM users WHERE email = ?', [b.email]);
    if (existing) {
      const sameGymClient = existing.role === 'CLIENT' && existing.org_id === orgId
        ? await db.q1('SELECT id FROM clients WHERE user_id = ? AND org_id = ?', [existing.id, orgId]) : null;
      if (sameGymClient) {
        return res.status(409).json({ code: 'member_exists', memberId: sameGymClient.id,
          error: 'This person is already a member here. Open their profile to renew or add a membership.' });
      }
      if (existing.role === 'CLIENT' && !existing.org_id) {
        // They have their own Barbell account and belong to no gym. Their
        // workouts, meals and health data are theirs: a gym does not get
        // to attach that account to itself because someone at the desk
        // typed their email. They join with the gym's code (consenting),
        // and then appear here to have a membership added.
        return res.status(409).json({ code: 'existing_account',
          error: 'This email already has a Barbell account. Ask the member to join your gym from their app (Join gym, with your gym code) -- they will then appear here and you can add their membership.' });
      }
      // Belongs to another gym, or is staff somewhere: say nothing about where.
      return res.status(409).json({ code: 'email_in_use', error: 'This email is already used by another Barbell account. Use a different email.' });
    }

    if (!b.confirmDuplicatePhone) {
      const dupes = await scoped(req, (q) => q.q(
        `SELECT c.id, COALESCE(u.name, c.display_name) AS name, COALESCE(u.phone, c.phone) AS phone FROM clients c LEFT JOIN users u ON u.id = c.user_id
          WHERE c.org_id = ? AND COALESCE(u.phone, c.phone) IS NOT NULL`, [orgId]));
      const hit = dupes.find((d) => normPhone(d.phone) && normPhone(d.phone) === normPhone(b.phone));
      if (hit) {
        return res.status(409).json({ code: 'phone_duplicate', memberId: hit.id, memberName: hit.name,
          error: `${hit.name} already uses this phone number. If this is a different person (family members often share), confirm to continue.` });
      }
    }

    const plan = await scoped(req, (q) => q.q1(`SELECT * FROM packages WHERE id = ? AND org_id = ? AND LOWER(COALESCE(status, 'active')) <> 'archived'`, [b.planId, orgId]));
    if (!plan) return res.status(422).json({ error: 'Choose a membership plan from this gym.' });

    const start = b.startDate || today(req);
    const startErr = checkStart(req, start) || checkPayment(req, b.payment);
    if (startErr) return res.status(422).json({ error: startErr });
    if (b.dateOfBirth && b.dateOfBirth >= today(req)) return res.status(422).json({ error: 'Date of birth must be in the past.' });

    const settle = settleRegistration({
      listPricePaise: toPaise(plan.amount), discountPaise: toPaise(b.discount),
      status: b.payment.status, amountPaise: toPaise(b.payment.amount),
    });
    if (!settle.ok) return res.status(422).json({ error: settle.error });

    const d = planDuration(plan);
    const end = membershipEndDate(start, d.count, d.unit);
    const { activationPolicy } = await gymSettings(db, orgId);
    const lifecycle = activationSatisfied(activationPolicy, settle.state) ? 'ACTIVE' : 'PENDING_PAYMENT';

    const userId = id('usr');
    const clientId = id('cli');
    const subId = id('sub');
    const payId = settle.receivedPaise > 0 ? id('pay') : null;
    const ts = now();
    const passwordHash = await unusablePasswordHash();
    try {
      await write(req, async (tx) => {
        // An import may be adding this same person right now: wait for it,
        // then look again (the checks above ran before the transaction).
        await lockMemberWrites(tx, orgId);
        const raced = await tx.q1('SELECT id FROM clients WHERE org_id = ? AND user_id IS NULL AND LOWER(email) = ?', [orgId, b.email]);
        if (raced) throw Object.assign(new Error('member_exists'), { memberExists: raced.id });
        await tx.run(
          `INSERT INTO users (id, org_id, email, password_hash, role, name, phone, active, email_verified, created_at)
           VALUES (?, ?, ?, ?, 'CLIENT', ?, ?, 1, 0, ?)`,
          [userId, orgId, b.email, passwordHash, b.name, b.phone, ts]);
        await tx.run(
          `INSERT INTO clients (id, user_id, org_id, status, goal, sex, date_of_birth, address, emergency_contact_name, emergency_contact_phone,
                                referral_source, registration_notes, registered_by, created_at)
           VALUES (?, ?, ?, 'ON_TRACK', 'GENERAL', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [clientId, userId, orgId, b.gender, b.dateOfBirth || null, b.address, b.emergencyContactName, b.emergencyContactPhone,
            b.referralSource, b.notes, req.user.sub, ts]);
        await tx.run(`INSERT INTO client_profiles (client_id, meals_per_day, sleep_target_h, water_target_l) VALUES (?, 5, 8, 3)`, [clientId]);
        await tx.run(`INSERT INTO client_gym_periods (id, client_id, org_id, joined_at, created_at) VALUES (?, ?, ?, ?, ?)`, [id('cgp'), clientId, orgId, ts, ts]);
        await syncPrimaryMembership(tx, { userId, orgId, role: 'CLIENT' });
        await tx.run(
          `INSERT INTO subscriptions (id, org_id, client_id, package_id, plan_name, amount, currency, start_date, end_date, renewal_date,
                                      status, payment_status, lifecycle_status, list_price, discount_amount, kind, created_by, created_at, notes, idempotency_key)
           VALUES (?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, ?, 'NEW', ?, ?, ?, ?)`,
          [subId, orgId, clientId, plan.id, plan.name, toRupees(settle.payablePaise), start, end, end,
            COARSE[lifecycle], legacyPaymentStatus(settle.state), lifecycle, toRupees(toPaise(plan.amount)), toRupees(toPaise(b.discount)),
            req.user.sub, ts, b.payment.notes, b.idempotencyKey]);
        if (payId) {
          await tx.run(
            `INSERT INTO payments (id, org_id, client_id, subscription_id, amount, currency, method, status, paid_at, recorded_by, reference, notes, created_at, idempotency_key)
             VALUES (?, ?, ?, ?, ?, 'INR', ?, 'paid', ?, ?, ?, ?, ?, ?)`,
            [payId, orgId, clientId, subId, toRupees(settle.receivedPaise), b.payment.method, paidAtFor(req, b.payment.paidOn),
              req.user.sub, b.payment.reference, b.payment.notes, ts, `${b.idempotencyKey}:initial`]);
        }
        await tx.run(
          `INSERT INTO membership_status_history (id, subscription_id, org_id, previous_status, new_status, reason, changed_by, created_at)
           VALUES (?, ?, ?, NULL, ?, 'Registered at the desk', ?, ?)`, [id('msh'), subId, orgId, lifecycle, req.user.sub, ts]);
        await audit(tx, { orgId, actor: actorOf(req), action: 'member.registered', entityType: 'member', entityId: clientId, ip: req.ip,
          after: { name: b.name, email: b.email, phone: b.phone, planId: plan.id, membershipId: subId, start, end,
            listPrice: n(plan.amount), discount: b.discount, payable: toRupees(settle.payablePaise), received: toRupees(settle.receivedPaise),
            paymentState: settle.state, lifecycle, method: b.payment.method || null } });
        if (payId) {
          await audit(tx, { orgId, actor: actorOf(req), action: 'payment.recorded', entityType: 'member', entityId: clientId, ip: req.ip,
            after: { paymentId: payId, membershipId: subId, amount: toRupees(settle.receivedPaise), method: b.payment.method, reference: b.payment.reference } });
        }
        // Registered from an enquiry: the enquiry is closed as converted in
        // the same transaction, so it can never be left open for someone
        // who already joined (or marked converted for someone who did not).
        if (b.leadId) {
          await tx.run(`UPDATE gym_leads SET status = 'CONVERTED', converted_client_id = ?, next_follow_up = NULL, updated_at = ?
                         WHERE id = ? AND org_id = ? AND status <> 'CONVERTED'`, [clientId, ts, b.leadId, orgId]);
        }
      });
    } catch (e) {
      if (e?.memberExists) {
        return res.status(409).json({ code: 'member_exists', memberId: e.memberExists,
          error: 'This person is already a member here. Open their profile to renew or add a membership.' });
      }
      if (isUniqueViolation(e)) {
        const again = await db.q1('SELECT id, client_id FROM subscriptions WHERE org_id = ? AND idempotency_key = ?', [orgId, b.idempotencyKey]);
        if (again) return res.status(200).json({ replayed: true, memberId: again.client_id, membershipId: again.id });
        return res.status(409).json({ code: 'email_in_use', error: 'This email was just registered. Refresh the member list.' });
      }
      throw e;
    }

    // After the commit: things that must never undo a registration if they fail.
    let receiptNumber = null;
    if (payId) {
      const payment = await db.q1('SELECT * FROM payments WHERE id = ?', [payId]);
      receiptNumber = (await receiptManualPayment(db, payment, { reference: b.payment.reference }).catch(() => null))?.invoice_number || null;
    }
    let invite = { attempted: false, delivered: false };
    if (b.sendInvite) {
      const org = await db.q1('SELECT name FROM organizations WHERE id = ?', [orgId]);
      const token = await issueInvite(db, { userId, orgId, kind: 'MEMBER', createdBy: req.user.sub });
      invite = await sendInviteEmail({ to: b.email, name: b.name, gymName: org?.name || 'your gym', kind: 'MEMBER', payload: token.payload });
    }
    await notify(db, { orgId, userId, type: 'membership_activated', title: `Welcome! Your ${plan.name} membership is set up`, data: { subscriptionId: subId } });
    if (req.portal.role === 'MANAGER') {
      await notifyOwners(db, orgId, { type: 'client_joined', title: `New member registered: ${b.name}`, body: `${plan.name} -- by ${req.user.name || 'a manager'}`, data: { clientId } });
    }
    await track(db, { type: 'client_enrolled', orgId, userId, data: { clientId, via: 'manager_portal' } }).catch(() => {});
    res.status(201).json({ memberId: clientId, membershipId: subId, paymentId: payId, receiptNumber, invite, lifecycle, paymentState: settle.state });
  });

  /* ───────────────────────── members: detail ───────────────────────── */
  r.get('/members/:id', can('members.view'), async (req, res) => {
    const out = await scoped(req, async (q) => {
      const m = await getMember(q, req.orgId, req.params.id);
      if (!m) return null;
      const t = today(req);
      const [subs, payments, adjustments, notes, activity, invite, attendance, workouts, meals, regBy, health] = await Promise.all([
        q.q('SELECT * FROM subscriptions WHERE org_id = ? AND client_id = ? ORDER BY start_date DESC, id DESC', [req.orgId, m.id]),
        q.q(`SELECT p.*, i.invoice_number, o.provider, ru.name AS recorded_by_name
               FROM payments p
               LEFT JOIN payment_orders o ON o.id = p.external_ref
               LEFT JOIN invoices i ON i.order_id = o.id
               LEFT JOIN users ru ON ru.id = p.recorded_by
              WHERE p.org_id = ? AND p.client_id = ? ORDER BY p.paid_at DESC`, [req.orgId, m.id]),
        q.q(`SELECT a.*, u.name AS created_by_name FROM payment_adjustments a LEFT JOIN users u ON u.id = a.created_by
              WHERE a.org_id = ? AND a.client_id = ? ORDER BY a.created_at DESC`, [req.orgId, m.id]),
        q.q(`SELECT nt.*, u.name AS author FROM member_notes nt LEFT JOIN users u ON u.id = nt.created_by
              WHERE nt.org_id = ? AND nt.client_id = ? ORDER BY nt.created_at DESC`, [req.orgId, m.id]),
        q.q(`SELECT g.*, u.name AS actor_name FROM gym_audit_logs g LEFT JOIN users u ON u.id = g.actor_id
              WHERE g.org_id = ? AND g.entity_type = 'member' AND g.entity_id = ? ORDER BY g.created_at DESC LIMIT 50`, [req.orgId, m.id]),
        m.user_id
          ? q.q1(`SELECT status, expires_at, created_at FROM account_invites WHERE user_id = ? AND org_id = ? ORDER BY created_at DESC LIMIT 1`, [m.user_id, req.orgId])
          : q.q1(`SELECT status, expires_at, created_at, opened_at, channel FROM member_invites WHERE client_id = ? AND org_id = ? ORDER BY created_at DESC LIMIT 1`, [m.id, req.orgId]),
        q.q(`SELECT date, present FROM attendance WHERE org_id = ? AND client_id = ? ORDER BY date DESC LIMIT 60`, [req.orgId, m.id]),
        q.q1(`SELECT COUNT(DISTINCT date) AS days, MAX(date) AS last FROM workout_logs WHERE client_id = ? AND date >= ?`, [m.id, shiftDayKey(t, -30)]),
        q.q1(`SELECT COUNT(DISTINCT date) AS days, MAX(date) AS last FROM meal_logs WHERE client_id = ? AND eaten = 1 AND date >= ?`, [m.id, shiftDayKey(t, -7)]),
        m.registered_by ? q.q1('SELECT name FROM users WHERE id = ?', [m.registered_by]) : null,
        latestDeclaration(q, req.orgId, m.id),
      ]);
      const paidBy = new Map();
      for (const p of payments) if (p.status === 'paid' && p.subscription_id) paidBy.set(p.subscription_id, (paidBy.get(p.subscription_id) || 0) + toPaise(p.amount));
      for (const a of adjustments) if (a.subscription_id) paidBy.set(a.subscription_id, (paidBy.get(a.subscription_id) || 0) + toPaise(a.amount));
      const views = subs.map((s) => membershipView(s, paidBy.get(s.id) || 0, { tz: req.tz, today: t }));
      const current = pickCurrent(views);
      const active = isActive(m);
      const history = await q.q(
        `SELECT h.*, u.name AS changed_by_name FROM membership_status_history h LEFT JOIN users u ON u.id = h.changed_by
          WHERE h.org_id = ? AND h.subscription_id IN (SELECT id FROM subscriptions WHERE client_id = ? AND org_id = ?) ORDER BY h.created_at DESC`,
        [req.orgId, m.id, req.orgId]);
      return {
        member: {
          id: m.id, name: m.name, email: m.email, phone: m.phone, gender: m.sex, dateOfBirth: m.date_of_birth, photo: m.avatar || null,
          address: m.address, emergencyContactName: m.emergency_contact_name, emergencyContactPhone: m.emergency_contact_phone,
          referralSource: m.referral_source, registrationNotes: m.registration_notes,
          registeredAt: m.created_at, registeredBy: regBy?.name || null, active,
          status: memberStatus({ active, current }),
          account: {
            // No Barbell account yet: a member the gym imported. They join
            // by claiming this record (Members > On Barbell).
            hasAccount: !!m.user_id,
            declinedAt: m.onboarding_declined_at || null,
            claimed: !!Number(m.email_verified),
            invite: invite ? { status: invite.status, expiresAt: invite.expires_at, sentAt: invite.created_at } : null,
          },
        },
        current,
        memberships: views,
        outstanding: toRupees(views.filter((v) => !['CANCELLED', 'REFUNDED'].includes(v.status)).reduce((s, v) => s + toPaise(v.outstanding), 0)),
        // The member's own "Pay now" page, for the desk's WhatsApp reminder
        // (only once the gym has a UPI id to be paid on).
        payLink: (await q.q1('SELECT upi_id FROM followup_settings WHERE org_id = ?', [req.orgId]))?.upi_id ? payLink(m.id) : null,
        payments: payments.map((p) => ({
          id: p.id, membershipId: p.subscription_id, amount: n(p.amount), method: p.method, status: p.status,
          paidAt: p.paid_at, reference: p.reference || null, notes: p.notes || null,
          receiptNumber: p.invoice_number || null,
          manual: !p.provider || p.provider === 'manual',
          recordedBy: p.recorded_by_name || null,
        })),
        adjustments: adjustments.map((a) => ({
          id: a.id, membershipId: a.subscription_id, paymentId: a.payment_id, kind: a.kind, amount: n(a.amount),
          method: a.method, reason: a.reason, createdAt: a.created_at, createdBy: a.created_by_name || null,
        })),
        statusHistory: history.map((h) => ({ membershipId: h.subscription_id, from: h.previous_status, to: h.new_status, reason: h.reason, at: h.created_at, by: h.changed_by_name || null })),
        notes: notes.map((x) => ({ id: x.id, body: x.body, author: x.author || null, createdAt: x.created_at })),
        activity: activity.map((a) => ({ action: a.action, actor: a.actor_name || null, at: a.created_at })),
        attendance: req.portal.permissions.includes('attendance.view') ? attendance.filter((a) => Number(a.present) === 1).map((a) => a.date) : null,
        // Activity, not content: how much the member is using Barbell, never
        // what they ate or lifted. That stays between them and their coach.
        // Waiver status for everyone who can see the member; the health
        // flag (some answer was yes) only with health.view.
        health: healthForViewer(req, declarationView(health)),
        engagement: { workoutDays30: Number(workouts?.days || 0), lastWorkout: workouts?.last || null, mealDays7: Number(meals?.days || 0) },
      };
    });
    if (!out) return res.status(404).json({ error: 'Member not found' });
    res.json(out);
  });

  /* ───────────────────────── members: edit ───────────────────────── */
  r.patch('/members/:id', writeLimit, can('members.edit'), validate(z.object({
    name: z.string().trim().min(2).max(80).optional(),
    email: z.string().trim().toLowerCase().email().max(160).optional(),
    phone: z.string().trim().min(7).max(20).regex(/^[+\d][\d\s-]{6,19}$/, 'Enter a valid phone number').optional(),
    gender: z.enum(['male', 'female', 'other', 'prefer_not_to_say']).optional(),
    dateOfBirth: dayStr.optional().nullable(),
    address: optText(300),
    emergencyContactName: optText(80),
    emergencyContactPhone: optText(20),
    referralSource: optText(80),
    registrationNotes: optText(1000),
  })), requireDeliverableEmail, async (req, res) => {
    const b = req.body;
    const t = today(req);
    if (b.dateOfBirth && b.dateOfBirth >= t) return res.status(422).json({ error: 'Date of birth must be in the past.' });
    let result;
    try {
      result = await write(req, async (tx) => {
        const m = await getMember(tx, req.orgId, req.params.id);
        if (!m) return { status: 404 };
        if (!m.user_id) {
          // A member the gym imported: no account, so the gym's own record is
          // the only copy -- and the desk may correct it.
          if (b.email && b.email !== m.email) {
            const taken = await tx.q1('SELECT id FROM clients WHERE org_id = ? AND id <> ? AND LOWER(email) = ?', [req.orgId, m.id, b.email]);
            if (taken) return { status: 409, error: 'Another member here already has this email.' };
          }
          const before0 = { name: m.name, email: m.email, phone: m.phone };
          const pick0 = (k, cur) => (b[k] !== undefined ? b[k] : cur);
          await tx.run(
            `UPDATE clients SET display_name = ?, email = ?, phone = ?, sex = ?, date_of_birth = ?, address = ?, emergency_contact_name = ?, emergency_contact_phone = ?,
                    referral_source = ?, registration_notes = ? WHERE id = ? AND org_id = ? AND user_id IS NULL`,
            [pick0('name', m.name), pick0('email', m.email), pick0('phone', m.phone), pick0('gender', m.sex), pick0('dateOfBirth', m.date_of_birth), pick0('address', m.address),
              pick0('emergencyContactName', m.emergency_contact_name), pick0('emergencyContactPhone', m.emergency_contact_phone), pick0('referralSource', m.referral_source),
              pick0('registrationNotes', m.registration_notes), m.id, req.orgId]);
          if (b.email !== undefined && b.email !== m.email) {
            // An open invite may have been meant for the old address.
            await tx.run(`UPDATE member_invites SET status = 'REVOKED' WHERE client_id = ? AND status = 'AVAILABLE'`, [m.id]);
          }
          await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: 'member.updated', entityType: 'member', entityId: m.id, before: before0,
            after: { name: pick0('name', m.name), email: pick0('email', m.email), phone: pick0('phone', m.phone) }, ip: req.ip });
          return { status: 200 };
        }
        if (b.email && b.email !== m.email) {
          // The email is the member's sign-in. Once they have set their own
          // password it is theirs to change, not the front desk's.
          // "Set up" is any sign the account is the member's own: a verified
          // address, terms accepted at their first sign-in, or an account
          // they created themselves (no registered_by). email_verified alone
          // was not enough -- most self-registered members never click the
          // verification link, and the desk could then move their sign-in
          // to another address and reset the password: an account takeover.
          const ownedByMember = Number(m.email_verified) || m.terms_accepted_at || !m.registered_by;
          if (ownedByMember) return { status: 409, error: 'This member has already set up their account, so only they can change its email.' };
          const taken = await tx.q1('SELECT id FROM users WHERE email = ? AND id <> ?', [b.email, m.user_id]);
          if (taken) return { status: 409, error: 'This email is already used by another Barbell account.' };
        }
        const before = { name: m.name, email: m.email, phone: m.phone, gender: m.sex, dateOfBirth: m.date_of_birth, address: m.address,
          emergencyContactName: m.emergency_contact_name, emergencyContactPhone: m.emergency_contact_phone, referralSource: m.referral_source, registrationNotes: m.registration_notes };
        const pick = (k, cur) => (b[k] !== undefined ? b[k] : cur);
        await tx.run('UPDATE users SET name = ?, email = ?, phone = ? WHERE id = ?', [pick('name', m.name), pick('email', m.email), pick('phone', m.phone), m.user_id]);
        await tx.run(
          `UPDATE clients SET sex = ?, date_of_birth = ?, address = ?, emergency_contact_name = ?, emergency_contact_phone = ?, referral_source = ?, registration_notes = ?
            WHERE id = ? AND org_id = ?`,
          [pick('gender', m.sex), pick('dateOfBirth', m.date_of_birth), pick('address', m.address), pick('emergencyContactName', m.emergency_contact_name),
            pick('emergencyContactPhone', m.emergency_contact_phone), pick('referralSource', m.referral_source), pick('registrationNotes', m.registration_notes), m.id, req.orgId]);
        const after = Object.fromEntries(Object.keys(before).map((k) => [k, b[k] !== undefined ? b[k] : before[k]]));
        await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: 'member.updated', entityType: 'member', entityId: m.id, before, after, ip: req.ip });
        return { status: 200, emailChanged: b.email && b.email !== m.email, userId: m.user_id };
      });
    } catch (e) {
      if (isUniqueViolation(e)) return res.status(409).json({ error: 'This email is already used by another Barbell account.' });
      throw e;
    }
    if (result.status !== 200) return res.status(result.status).json({ error: result.error || 'Member not found' });
    if (result.emailChanged) {
      // The old link went to the old address: revoke it. The desk resends.
      await db.run(`UPDATE account_invites SET status = 'REVOKED' WHERE user_id = ? AND status = 'AVAILABLE'`, [result.userId]);
    }
    res.json({ ok: true });
  });

  for (const [action, active] of [['deactivate', 0], ['reactivate', 1]]) {
    r.post(`/members/:id/${action}`, writeLimit, can('members.deactivate'), validate(z.object({ reason: z.string().trim().min(3, 'Give a reason').max(500) })), async (req, res) => {
      const out = await write(req, async (tx) => {
        const m = await getMember(tx, req.orgId, req.params.id);
        if (!m) return null;
        if (m.user_id && m.user_role !== 'CLIENT') return { error: 'Only member accounts can be changed here.' };
        // The account stops signing in; nothing is deleted. Memberships,
        // payments and receipts stay exactly as they are. A member with no
        // account yet is deactivated on the gym's record alone.
        if (m.user_id) {
          await tx.run('UPDATE users SET active = ? WHERE id = ?', [active, m.user_id]);
          if (!active) await revokeInvites(tx, m.user_id);
        }
        await tx.run('UPDATE clients SET status = ? WHERE id = ? AND org_id = ?', [active ? 'ON_TRACK' : 'INACTIVE', m.id, req.orgId]);
        await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: `member.${action}d`, entityType: 'member', entityId: m.id, after: { reason: req.body.reason }, ip: req.ip });
        return { userId: m.user_id };
      });
      if (!out) return res.status(404).json({ error: 'Member not found' });
      if (out.error) return res.status(422).json({ error: out.error });
      if (out.userId) invalidateUserActive(out.userId);
      res.json({ ok: true });
    });
  }

  r.post('/members/:id/notes', writeLimit, can('members.edit'), validate(z.object({ body: z.string().trim().min(1).max(2000) })), async (req, res) => {
    const ok = await write(req, async (tx) => {
      const m = await getMember(tx, req.orgId, req.params.id);
      if (!m) return false;
      await tx.run('INSERT INTO member_notes (id, org_id, client_id, body, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [id('mnote'), req.orgId, m.id, req.body.body, req.user.sub, now()]);
      return true;
    });
    if (!ok) return res.status(404).json({ error: 'Member not found' });
    res.status(201).json({ ok: true });
  });

  /* Health declaration and waiver (services/manager/healthDeclaration.js).
     The medical answers are their OWN permission, never part of members.view:
       health.view    the answers, the member's own words, the health flag
                      and the signing history (each opening is audit-logged)
       health.record  take a declaration at the desk -- the member fills it
                      in on the gym's device; staff never answer for them
     Without health.view a caller sees only the waiver's status and who
     signed when. The answers never go into the audit log or an error. */
  const gymName = async (q, orgId) => (await q.q1('SELECT name FROM organizations WHERE id = ?', [orgId]))?.name || '';
  const seesHealth = (req) => req.portal.permissions.includes('health.view');
  /** A declarationView with the medical part removed unless allowed. */
  function healthForViewer(req, view) {
    if (!view || seesHealth(req)) return view;
    const { flagged, answers, details, ...rest } = view; // eslint-disable-line no-unused-vars
    return rest;
  }

  r.get('/members/:id/health', can('health.view', 'health.record'), async (req, res) => {
    const full = seesHealth(req);
    const out = await scoped(req, async (q) => {
      const m = await getMember(q, req.orgId, req.params.id);
      if (!m) return null;
      const [latest, history, gym] = await Promise.all([
        latestDeclaration(q, req.orgId, m.id),
        full ? q.q(`SELECT h.created_at, h.source, h.flagged, u.name AS recorded_by_name FROM health_declarations h
               LEFT JOIN users u ON u.id = h.recorded_by WHERE h.org_id = ? AND h.client_id = ? ORDER BY h.created_at DESC LIMIT 20`, [req.orgId, m.id]) : [],
        gymName(q, req.orgId),
      ]);
      return {
        member: { id: m.id, name: m.name },
        form: formFor(gym),
        current: full ? declarationView(latest, { full: true }) : healthForViewer(req, declarationView(latest)),
        history: history.map((h) => ({ signedAt: h.created_at, source: h.source, flagged: !!Number(h.flagged), recordedBy: h.recorded_by_name || null })),
        canRead: full,
        hasAnswers: !!latest,
      };
    });
    if (!out) return res.status(404).json({ error: 'Member not found' });
    // Who read a member's medical answers, and when -- never what they said.
    if (full && out.hasAnswers) {
      await write(req, (tx) => audit(tx, { orgId: req.orgId, actor: actorOf(req), action: 'member.health_viewed', entityType: 'member', entityId: out.member.id, ip: req.ip }));
    }
    delete out.hasAnswers;
    res.json(out);
  });
  r.post('/members/:id/health', writeLimit, can('health.record'), async (req, res) => {
    const checked = checkSubmission(req.body);
    if (checked.error) return res.status(400).json({ error: checked.error });
    const out = await write(req, async (tx) => {
      // The lock account deletion takes on the member's row (routes/me.js):
      // a declaration is never saved into an account being closed, and the
      // check below then reads the account as it is after any deletion.
      if (db.driver === 'postgres') await tx.q1('SELECT id FROM clients WHERE id = ? AND org_id = ? FOR UPDATE', [req.params.id, req.orgId]);
      const m = await getMember(tx, req.orgId, req.params.id);
      if (!m) return null;
      // A member who deleted their account is not asked to sign again. (A
      // member the gym only switched off is: that account still exists.)
      if (isDeletedAccount(m.email)) return { deleted: true };
      const row = await recordDeclaration(tx, {
        id: id('hdec'), now: now(), orgId: req.orgId, clientId: m.id, gymName: await gymName(tx, req.orgId),
        value: checked.value, source: 'DESK', recordedBy: req.user.sub, ip: req.ip,
      });
      await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: 'member.health_declared', entityType: 'member', entityId: m.id,
        after: { source: 'DESK', waiverVersion: row.waiver_version }, ip: req.ip });
      // Who took it at the desk, as the GET shows it.
      const by = await tx.q1('SELECT name FROM users WHERE id = ?', [req.user.sub]);
      return { ...row, recorded_by_name: by?.name || null };
    });
    if (!out) return res.status(404).json({ error: 'Member not found' });
    if (out.deleted) return res.status(409).json({ error: 'This member deleted their Barbell account.' });
    res.status(201).json({ ok: true, health: healthForViewer(req, declarationView(out)) });
  });

  /* Member photo. Stored where the member's own profile photo lives
     (users.avatar, a <=1 MB data URL -- the same rule as POST /me/avatar),
     so the desk and the member's app show one photo, not two. */
  const PHOTO_MIME = new Set(['image/png', 'image/jpeg', 'image/webp']);
  const PHOTO_MAX_BYTES = 1024 * 1024;
  r.post('/members/:id/photo', writeLimit, can('members.edit'), validate(z.object({ image: z.string().max(1_500_000) })), async (req, res) => {
    const mt = req.body.image.match(/^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i);
    if (!mt || !PHOTO_MIME.has(mt[1].toLowerCase())) return res.status(422).json({ error: 'Use a PNG, JPEG or WebP image.' });
    if (Buffer.byteLength(mt[2], 'base64') > PHOTO_MAX_BYTES) return res.status(413).json({ error: 'Image too large (max 1 MB).' });
    const ok = await write(req, async (tx) => {
      const m = await getMember(tx, req.orgId, req.params.id);
      if (!m) return false;
      if (!m.user_id) return 'no_account';
      await tx.run('UPDATE users SET avatar = ? WHERE id = ?', [req.body.image, m.user_id]);
      await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: 'member.photo_updated', entityType: 'member', entityId: m.id, ip: req.ip });
      return true;
    });
    if (!ok) return res.status(404).json({ error: 'Member not found' });
    if (ok === 'no_account') return res.status(422).json({ error: 'A photo can be added once this member has joined Barbell.' });
    res.json({ ok: true });
  });
  r.delete('/members/:id/photo', writeLimit, can('members.edit'), async (req, res) => {
    const ok = await write(req, async (tx) => {
      const m = await getMember(tx, req.orgId, req.params.id);
      if (!m) return false;
      if (m.user_id) await tx.run('UPDATE users SET avatar = NULL WHERE id = ?', [m.user_id]);
      await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: 'member.photo_removed', entityType: 'member', entityId: m.id, ip: req.ip });
      return true;
    });
    if (!ok) return res.status(404).json({ error: 'Member not found' });
    res.json({ ok: true });
  });

  r.post('/members/:id/invite', rateLimit({ windowMs: 60_000, max: 5, keyFn: (req) => req.user?.sub || 'anon' }), can('members.edit', 'members.create'), async (req, res) => {
    const m = await scoped(req, (q) => getMember(q, req.orgId, req.params.id));
    if (!m) return res.status(404).json({ error: 'Member not found' });
    if (!m.user_id) {
      // Imported member: the claim invite (single-use, plus the email code).
      if (!m.email) return res.status(422).json({ error: 'No email on file. Send the invite by WhatsApp or copy the link instead.' });
      const org0 = await db.q1('SELECT name FROM organizations WHERE id = ?', [req.orgId]);
      const inv = await write(req, (tx) => issueMemberInvite(tx, { orgId: req.orgId, clientId: m.id, channel: 'email', sentTo: m.email, createdBy: req.user.sub }));
      const sent = await sendMemberInviteEmail({ to: m.email, name: m.name, gymName: org0?.name || 'your gym', link: inv.link });
      if (sent.delivered) await db.run('UPDATE member_invites SET delivered = 1 WHERE id = ?', [inv.id]);
      await audit(db, { orgId: req.orgId, actor: actorOf(req), action: 'member.invite_sent', entityType: 'member', entityId: m.id, after: { delivered: sent.delivered }, ip: req.ip });
      return res.json({ invite: { attempted: true, ...sent } });
    }
    if (Number(m.email_verified)) return res.status(409).json({ error: 'This member has already set up their account.' });
    if (Number(m.user_active) !== 1) return res.status(409).json({ error: 'This member is deactivated. Reactivate them first.' });
    const org = await db.q1('SELECT name FROM organizations WHERE id = ?', [req.orgId]);
    const token = await issueInvite(db, { userId: m.user_id, orgId: req.orgId, kind: 'MEMBER', createdBy: req.user.sub });
    const invite = await sendInviteEmail({ to: m.email, name: m.name, gymName: org?.name || 'your gym', kind: 'MEMBER', payload: token.payload });
    await audit(db, { orgId: req.orgId, actor: actorOf(req), action: 'member.invite_sent', entityType: 'member', entityId: m.id, after: { delivered: invite.delivered }, ip: req.ip });
    res.json({ invite });
  });

  /* ───────────────────────── memberships ───────────────────────── */

  /** Insert one lifecycle transition, with its history row, inside `tx`. */
  async function transition(tx, req, sub, to, reason) {
    const from = sub.lifecycle_status || 'ACTIVE';
    if (!isValidTransition(from, to)) return { ok: false, error: `A ${from.toLowerCase().replace('_', ' ')} membership can't be changed to ${to.toLowerCase().replace('_', ' ')}.` };
    await tx.run('UPDATE subscriptions SET lifecycle_status = ?, status = ? WHERE id = ? AND org_id = ?', [to, COARSE[to] || sub.status, sub.id, req.orgId]);
    await tx.run(
      `INSERT INTO membership_status_history (id, subscription_id, org_id, previous_status, new_status, reason, changed_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [id('msh'), sub.id, req.orgId, from, to, reason, req.user.sub, now()]);
    return { ok: true };
  }

  /** What a new membership for this member would be: dates, price, and
   *  (for a plan change) a suggested credit for the unused part of the
   *  current one. Computed here so the screen and the sale agree. */
  async function quote(q, req, member, { planId, kind, startDate }) {
    const plan = await q.q1(`SELECT * FROM packages WHERE id = ? AND org_id = ? AND LOWER(COALESCE(status, 'active')) <> 'archived'`, [planId, req.orgId]);
    if (!plan) return { error: 'Choose a membership plan from this gym.' };
    const t = today(req);
    const subs = await q.q('SELECT * FROM subscriptions WHERE org_id = ? AND client_id = ?', [req.orgId, member.id]);
    const paid = new Map();
    for (const s of subs) paid.set(s.id, await paidOn(q, req.orgId, s.id));
    const views = subs.map((s) => membershipView(s, paid.get(s.id), { tz: req.tz, today: t }));
    const current = pickCurrent(views);
    const live = current && ['ACTIVE', 'UPCOMING', 'PAUSED', 'SUSPENDED', 'PENDING_PAYMENT'].includes(current.status) ? current : null;
    let start = startDate || null;
    let credit = 0;
    if (kind === 'RENEWAL') {
      const lastLive = views.filter((v) => ['ACTIVE', 'UPCOMING', 'PAUSED', 'SUSPENDED', 'PENDING_PAYMENT'].includes(v.status))
        .sort((a, b) => b.endDate.localeCompare(a.endDate))[0];
      const earliest = lastLive ? shiftDayKey(lastLive.endDate, 1) : t;
      if (!start) start = earliest > t ? earliest : t;
      if (lastLive && start <= lastLive.endDate) return { error: `This member is covered until ${lastLive.endDate}. A renewal starts on ${shiftDayKey(lastLive.endDate, 1)} or later.` };
    } else if (kind === 'UPGRADE' || kind === 'DOWNGRADE') {
      if (!live) return { error: 'This member has no current membership to change. Sell a new membership instead.' };
      if (!start) start = t;
      if (start < t) return { error: 'A plan change starts today or later.' };
      // Unused value of what they have actually paid for the current plan,
      // pro rata by days left. A suggestion only -- the desk decides.
      const total = Math.max(1, (Date.parse(`${live.endDate}T00:00:00Z`) - Date.parse(`${live.startDate}T00:00:00Z`)) / 86_400_000 + 1);
      const left = Math.max(0, (Date.parse(`${live.endDate}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000 + 1);
      credit = toRupees(Math.floor(toPaise(live.paid) * Math.min(1, left / total)));
    } else {
      if (live && live.status !== 'UPCOMING') return { error: 'This member already has a current membership. Renew it or change their plan instead.' };
      if (!start) start = t;
    }
    const startErr = checkStart(req, start);
    if (startErr) return { error: startErr };
    const d = planDuration(plan);
    const end = membershipEndDate(start, d.count, d.unit);
    return {
      plan, start, end, listPrice: n(plan.amount), suggestedCredit: Math.min(credit, n(plan.amount)),
      replaces: (kind === 'UPGRADE' || kind === 'DOWNGRADE') ? live : null,
    };
  }

  const membershipKind = z.enum(['NEW', 'RENEWAL', 'UPGRADE', 'DOWNGRADE']);
  r.post('/members/:id/memberships/quote', can('memberships.manage'), validate(z.object({
    planId: z.string().min(1), kind: membershipKind, startDate: dayStr.optional().nullable(),
  })), async (req, res) => {
    const out = await scoped(req, async (q) => {
      const m = await getMember(q, req.orgId, req.params.id);
      if (!m) return { status: 404 };
      return quote(q, req, m, req.body);
    });
    if (out.status === 404) return res.status(404).json({ error: 'Member not found' });
    if (out.error) return res.status(422).json({ error: out.error });
    res.json({ startDate: out.start, endDate: out.end, listPrice: out.listPrice, suggestedCredit: out.suggestedCredit,
      replaces: out.replaces ? { id: out.replaces.id, planName: out.replaces.planName, endDate: out.replaces.endDate } : null });
  });

  r.post('/members/:id/memberships', writeLimit, can('memberships.manage'), validate(z.object({
    planId: z.string().min(1),
    kind: membershipKind,
    startDate: dayStr.optional().nullable(),
    discount: money.optional().default(0),
    payment: paymentInput,
    notes: optText(500),
    idempotencyKey: idemKey,
  })), async (req, res) => {
    const b = req.body;
    if (b.payment.status !== 'UNPAID' && !req.portal.permissions.includes('payments.record')) {
      return res.status(403).json({ error: "Your account can't record payments. Save it as unpaid, or ask the owner." });
    }
    const payErr = checkPayment(req, b.payment);
    if (payErr) return res.status(422).json({ error: payErr });
    const replay = await scoped(req, (q) => q.q1('SELECT id FROM subscriptions WHERE org_id = ? AND idempotency_key = ?', [req.orgId, b.idempotencyKey]));
    if (replay) return res.status(200).json({ replayed: true, membershipId: replay.id });
    const { activationPolicy } = await gymSettings(db, req.orgId);

    let out;
    try {
      out = await write(req, async (tx) => {
        const m = await getMember(tx, req.orgId, req.params.id);
        if (!m) return { status: 404, error: 'Member not found' };
        if (!isActive(m)) return { status: 422, error: 'Reactivate this member before selling them a membership.' };
        const qt = await quote(tx, req, m, b);
        if (qt.error) return { status: 422, error: qt.error };
        const settle = settleRegistration({ listPricePaise: toPaise(qt.plan.amount), discountPaise: toPaise(b.discount), status: b.payment.status, amountPaise: toPaise(b.payment.amount) });
        if (!settle.ok) return { status: 422, error: settle.error };
        const lifecycle = activationSatisfied(activationPolicy, settle.state) ? 'ACTIVE' : 'PENDING_PAYMENT';
        const subId = id('sub');
        const payId = settle.receivedPaise > 0 ? id('pay') : null;
        const ts = now();
        if (qt.replaces) {
          const old = await getMembership(tx, req.orgId, qt.replaces.id);
          const tr = await transition(tx, req, old, 'CANCELLED', `Changed to ${qt.plan.name}`);
          if (!tr.ok) return { status: 422, error: tr.error };
        }
        await tx.run(
          `INSERT INTO subscriptions (id, org_id, client_id, package_id, plan_name, amount, currency, start_date, end_date, renewal_date,
                                      status, payment_status, lifecycle_status, list_price, discount_amount, kind, previous_subscription_id, created_by, created_at, notes, idempotency_key)
           VALUES (?, ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [subId, req.orgId, m.id, qt.plan.id, qt.plan.name, toRupees(settle.payablePaise), qt.start, qt.end, qt.end,
            COARSE[lifecycle], legacyPaymentStatus(settle.state), lifecycle, toRupees(toPaise(qt.plan.amount)), toRupees(toPaise(b.discount)),
            b.kind, qt.replaces?.id || null, req.user.sub, ts, b.notes, b.idempotencyKey]);
        if (payId) {
          await tx.run(
            `INSERT INTO payments (id, org_id, client_id, subscription_id, amount, currency, method, status, paid_at, recorded_by, reference, notes, created_at, idempotency_key)
             VALUES (?, ?, ?, ?, ?, 'INR', ?, 'paid', ?, ?, ?, ?, ?, ?)`,
            [payId, req.orgId, m.id, subId, toRupees(settle.receivedPaise), b.payment.method, paidAtFor(req, b.payment.paidOn), req.user.sub,
              b.payment.reference, b.payment.notes, ts, `${b.idempotencyKey}:initial`]);
        }
        await tx.run(
          `INSERT INTO membership_status_history (id, subscription_id, org_id, previous_status, new_status, reason, changed_by, created_at)
           VALUES (?, ?, ?, NULL, ?, ?, ?, ?)`, [id('msh'), subId, req.orgId, lifecycle, { NEW: 'New membership', RENEWAL: 'Renewal', UPGRADE: 'Upgrade', DOWNGRADE: 'Downgrade' }[b.kind], req.user.sub, ts]);
        await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: `membership.${b.kind.toLowerCase()}`, entityType: 'member', entityId: m.id, ip: req.ip,
          after: { membershipId: subId, planId: qt.plan.id, start: qt.start, end: qt.end, payable: toRupees(settle.payablePaise), received: toRupees(settle.receivedPaise), discount: b.discount, replaces: qt.replaces?.id || null } });
        if (payId) {
          await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: 'payment.recorded', entityType: 'member', entityId: m.id, ip: req.ip,
            after: { paymentId: payId, membershipId: subId, amount: toRupees(settle.receivedPaise), method: b.payment.method } });
        }
        return { status: 201, subId, payId, userId: m.user_id, planName: qt.plan.name, state: settle.state, lifecycle };
      });
    } catch (e) {
      if (isUniqueViolation(e)) {
        const again = await db.q1('SELECT id FROM subscriptions WHERE org_id = ? AND idempotency_key = ?', [req.orgId, b.idempotencyKey]);
        if (again) return res.status(200).json({ replayed: true, membershipId: again.id });
      }
      throw e;
    }
    if (out.status !== 201) return res.status(out.status).json({ error: out.error });
    let receiptNumber = null;
    if (out.payId) {
      const payment = await db.q1('SELECT * FROM payments WHERE id = ?', [out.payId]);
      receiptNumber = (await receiptManualPayment(db, payment, { reference: b.payment.reference }).catch(() => null))?.invoice_number || null;
    }
    await notify(db, { orgId: req.orgId, userId: out.userId, type: b.kind === 'RENEWAL' ? 'membership_renewed' : 'membership_activated',
      title: b.kind === 'RENEWAL' ? `Your ${out.planName} membership is renewed` : `Your ${out.planName} membership is set up`, data: { subscriptionId: out.subId } });
    res.status(201).json({ membershipId: out.subId, paymentId: out.payId, receiptNumber, paymentState: out.state, lifecycle: out.lifecycle });
  });

  /** Load a membership of this gym with its member, for the actions below. */
  async function membershipAction(req, res, fn) {
    const out = await write(req, async (tx) => {
      const sub = await getMembership(tx, req.orgId, req.params.id);
      if (!sub) return { status: 404, error: 'Membership not found' };
      return fn(tx, sub);
    });
    if (out.status && out.status >= 400) return res.status(out.status).json({ error: out.error });
    res.json({ ok: true, ...(out.body || {}) });
  }

  r.post('/memberships/:id/extend', writeLimit, can('memberships.manage'), validate(z.object({
    days: z.number().int().min(1).max(365), reason: z.string().trim().min(3, 'Give a reason').max(500),
  })), (req, res) => membershipAction(req, res, async (tx, sub) => {
    if (['CANCELLED', 'REFUNDED', 'TRANSFERRED'].includes(sub.lifecycle_status)) return { status: 422, error: 'A cancelled membership cannot be extended.' };
    const end = shiftDayKey(String(sub.end_date).slice(0, 10), req.body.days);
    await tx.run('UPDATE subscriptions SET end_date = ?, renewal_date = ? WHERE id = ? AND org_id = ?', [end, end, sub.id, req.orgId]);
    if (sub.lifecycle_status === 'EXPIRED') await transition(tx, req, sub, 'ACTIVE', `Extended by ${req.body.days} days`);
    await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: 'membership.extended', entityType: 'member', entityId: sub.client_id, ip: req.ip,
      before: { membershipId: sub.id, endDate: sub.end_date }, after: { membershipId: sub.id, endDate: end, days: req.body.days, reason: req.body.reason } });
    return { body: { endDate: end } };
  }));

  r.post('/memberships/:id/freeze', writeLimit, can('memberships.manage'), validate(z.object({ reason: z.string().trim().min(3, 'Give a reason').max(500) })),
    (req, res) => membershipAction(req, res, async (tx, sub) => {
      const t = today(req);
      if (String(sub.end_date).slice(0, 10) < t) return { status: 422, error: 'This membership has already ended.' };
      const tr = await transition(tx, req, sub, 'PAUSED', req.body.reason);
      if (!tr.ok) return { status: 422, error: tr.error };
      await tx.run('UPDATE subscriptions SET paused_at = ? WHERE id = ? AND org_id = ?', [t, sub.id, req.orgId]);
      await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: 'membership.frozen', entityType: 'member', entityId: sub.client_id, after: { membershipId: sub.id, reason: req.body.reason }, ip: req.ip });
      return {};
    }));

  r.post('/memberships/:id/unfreeze', writeLimit, can('memberships.manage'), (req, res) => membershipAction(req, res, async (tx, sub) => {
    if (sub.lifecycle_status !== 'PAUSED') return { status: 422, error: 'This membership is not frozen.' };
    // The member gets back the days it was frozen: the end date moves out
    // by however long it was paused.
    const t = today(req);
    const from = sub.paused_at ? String(sub.paused_at).slice(0, 10) : t;
    const days = Math.max(0, Math.round((Date.parse(`${t}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000));
    const end = shiftDayKey(String(sub.end_date).slice(0, 10), days);
    const tr = await transition(tx, req, sub, 'ACTIVE', days ? `Unfrozen; ${days} day(s) added` : 'Unfrozen');
    if (!tr.ok) return { status: 422, error: tr.error };
    await tx.run('UPDATE subscriptions SET paused_at = NULL, end_date = ?, renewal_date = ? WHERE id = ? AND org_id = ?', [end, end, sub.id, req.orgId]);
    await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: 'membership.unfrozen', entityType: 'member', entityId: sub.client_id, after: { membershipId: sub.id, daysAdded: days, endDate: end }, ip: req.ip });
    return { body: { endDate: end, daysAdded: days } };
  }));

  r.post('/memberships/:id/cancel', writeLimit, can('memberships.manage'), validate(z.object({ reason: z.string().trim().min(3, 'Give a reason').max(500) })),
    (req, res) => membershipAction(req, res, async (tx, sub) => {
      const tr = await transition(tx, req, sub, 'CANCELLED', req.body.reason);
      if (!tr.ok) return { status: 422, error: tr.error };
      await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: 'membership.cancelled', entityType: 'member', entityId: sub.client_id, after: { membershipId: sub.id, reason: req.body.reason }, ip: req.ip });
      return {};
    }));

  /* ───────────────────────── payments ───────────────────────── */
  r.post('/memberships/:id/payments', writeLimit, can('payments.record'), validate(z.object({
    amount: money.refine((v) => v > 0, 'Enter an amount greater than zero'),
    method: z.enum(PAYMENT_METHODS),
    paidOn: dayStr.optional().nullable(),
    reference: optText(80),
    notes: optText(500),
    idempotencyKey: idemKey,
  })), async (req, res) => {
    const b = req.body;
    const payErr = checkPayment(req, { ...b, status: 'PAID' });
    if (payErr) return res.status(422).json({ error: payErr });
    const prior = await scoped(req, (q) => q.q1('SELECT id, subscription_id FROM payments WHERE org_id = ? AND idempotency_key = ?', [req.orgId, b.idempotencyKey]));
    if (prior) {
      if (prior.subscription_id !== req.params.id) return res.status(409).json({ error: 'That request id was already used for a different payment.' });
      return res.status(200).json({ replayed: true, paymentId: prior.id });
    }
    const { activationPolicy } = await gymSettings(db, req.orgId);
    let out;
    try {
      out = await write(req, async (tx) => {
        const sub = await getMembership(tx, req.orgId, req.params.id);
        if (!sub) return { status: 404, error: 'Membership not found' };
        if (['CANCELLED', 'REFUNDED', 'TRANSFERRED'].includes(sub.lifecycle_status)) return { status: 422, error: 'This membership is cancelled. Payments cannot be added to it.' };
        // A second tab or a second person entering the same payment: the
        // same amount on the same membership seconds apart.
        const since = new Date(Date.now() - 30_000).toISOString();
        const recent = await tx.q1(`SELECT id FROM payments WHERE org_id = ? AND subscription_id = ? AND amount = ? AND created_at >= ?`, [req.orgId, sub.id, toRupees(toPaise(b.amount)), since]);
        if (recent) return { status: 409, error: 'The same amount was recorded on this membership a few seconds ago. Check the payment history before recording it again.' };
        const paid = await paidOn(tx, req.orgId, sub.id);
        const payable = toPaise(sub.amount);
        const check = validateAdditionalPayment({ outstandingPaise: Math.max(0, payable - paid), amountPaise: toPaise(b.amount) });
        if (!check.ok) return { status: 422, error: check.error };
        const payId = id('pay');
        const ts = now();
        await tx.run(
          `INSERT INTO payments (id, org_id, client_id, subscription_id, amount, currency, method, status, paid_at, recorded_by, reference, notes, created_at, idempotency_key)
           VALUES (?, ?, ?, ?, ?, 'INR', ?, 'paid', ?, ?, ?, ?, ?, ?)`,
          [payId, req.orgId, sub.client_id, sub.id, toRupees(toPaise(b.amount)), b.method, paidAtFor(req, b.paidOn), req.user.sub, b.reference, b.notes, ts, b.idempotencyKey]);
        const state = paymentStateFor(payable, paid + toPaise(b.amount));
        await tx.run('UPDATE subscriptions SET payment_status = ? WHERE id = ? AND org_id = ?', [legacyPaymentStatus(state), sub.id, req.orgId]);
        let activated = false;
        if (sub.lifecycle_status === 'PENDING_PAYMENT' && activationSatisfied(activationPolicy, state)) {
          activated = (await transition(tx, req, sub, 'ACTIVE', 'Payment received')).ok;
        }
        await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: 'payment.recorded', entityType: 'member', entityId: sub.client_id, ip: req.ip,
          after: { paymentId: payId, membershipId: sub.id, amount: toRupees(toPaise(b.amount)), method: b.method, reference: b.reference, paymentState: state } });
        const user = await tx.q1('SELECT user_id FROM clients WHERE id = ?', [sub.client_id]);
        return { status: 201, payId, state, activated, userId: user?.user_id, outstanding: toRupees(Math.max(0, payable - paid - toPaise(b.amount))) };
      });
    } catch (e) {
      if (isUniqueViolation(e)) {
        const again = await db.q1('SELECT id FROM payments WHERE org_id = ? AND idempotency_key = ?', [req.orgId, b.idempotencyKey]);
        if (again) return res.status(200).json({ replayed: true, paymentId: again.id });
      }
      throw e;
    }
    if (out.status !== 201) return res.status(out.status).json({ error: out.error });
    const payment = await db.q1('SELECT * FROM payments WHERE id = ?', [out.payId]);
    const receipt = await receiptManualPayment(db, payment, { reference: b.reference }).catch(() => null);
    if (out.userId) await notify(db, { orgId: req.orgId, userId: out.userId, type: 'payment_received', title: `Payment of ₹${toRupees(toPaise(b.amount)).toLocaleString('en-IN')} received`, data: { paymentId: out.payId } });
    res.status(201).json({ paymentId: out.payId, receiptNumber: receipt?.invoice_number || null, paymentState: out.state, outstanding: out.outstanding, activated: out.activated });
  });

  r.post('/payments/:id/adjust', writeLimit, can('payments.adjust'), validate(z.object({
    kind: z.enum(['REFUND', 'CORRECTION']),
    direction: z.enum(['decrease', 'increase']).optional().default('decrease'),
    amount: money.refine((v) => v > 0, 'Enter an amount greater than zero'),
    method: z.enum(PAYMENT_METHODS).optional().nullable(),
    reason: z.string().trim().min(5, 'Explain the adjustment (at least 5 characters)').max(500),
    idempotencyKey: idemKey,
  })), async (req, res) => {
    const b = req.body;
    if (b.kind === 'REFUND' && b.direction !== 'decrease') return res.status(422).json({ error: 'A refund always reduces what was paid.' });
    const prior = await scoped(req, (q) => q.q1('SELECT id FROM payment_adjustments WHERE org_id = ? AND idempotency_key = ?', [req.orgId, b.idempotencyKey]));
    if (prior) return res.status(200).json({ replayed: true, adjustmentId: prior.id });
    let out;
    try {
      out = await write(req, async (tx) => {
        const pay = await tx.q1('SELECT * FROM payments WHERE id = ? AND org_id = ?', [req.params.id, req.orgId]);
        if (!pay) return { status: 404, error: 'Payment not found' };
        if (!pay.subscription_id) return { status: 422, error: 'This payment is not linked to a membership.' };
        const sub = await getMembership(tx, req.orgId, pay.subscription_id);
        const paid = await paidOn(tx, req.orgId, sub.id);
        const amt = toPaise(b.amount);
        if (b.direction === 'decrease') {
          const adjOnThis = await tx.q1('SELECT COALESCE(SUM(amount), 0) AS s FROM payment_adjustments WHERE org_id = ? AND payment_id = ?', [req.orgId, pay.id]);
          const leftOnPayment = toPaise(pay.amount) + toPaise(n(adjOnThis?.s));
          if (amt > leftOnPayment) return { status: 422, error: `At most ₹${toRupees(leftOnPayment).toLocaleString('en-IN')} of this payment can be ${b.kind === 'REFUND' ? 'refunded' : 'reduced'}.` };
          if (amt > paid) return { status: 422, error: 'That is more than this membership has been paid.' };
        } else {
          const outstanding = toPaise(sub.amount) - paid;
          if (amt > outstanding) return { status: 422, error: `Only ₹${toRupees(Math.max(0, outstanding)).toLocaleString('en-IN')} is outstanding on this membership.` };
        }
        const signed = b.direction === 'decrease' ? -amt : amt;
        const adjId = id('padj');
        await tx.run(
          `INSERT INTO payment_adjustments (id, org_id, client_id, subscription_id, payment_id, kind, amount, method, reason, created_by, idempotency_key, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [adjId, req.orgId, pay.client_id, sub.id, pay.id, b.kind, toRupees(signed), b.method || null, b.reason, req.user.sub, b.idempotencyKey, now()]);
        const state = paymentStateFor(toPaise(sub.amount), paid + signed);
        await tx.run('UPDATE subscriptions SET payment_status = ? WHERE id = ? AND org_id = ?', [legacyPaymentStatus(state), sub.id, req.orgId]);
        await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: b.kind === 'REFUND' ? 'payment.refunded' : 'payment.corrected', entityType: 'member', entityId: pay.client_id, ip: req.ip,
          before: { paymentId: pay.id, paid: toRupees(paid) }, after: { adjustmentId: adjId, amount: toRupees(signed), reason: b.reason, paid: toRupees(paid + signed) } });
        return { status: 201, adjId, state };
      });
    } catch (e) {
      if (isUniqueViolation(e)) {
        const again = await db.q1('SELECT id FROM payment_adjustments WHERE org_id = ? AND idempotency_key = ?', [req.orgId, b.idempotencyKey]);
        if (again) return res.status(200).json({ replayed: true, adjustmentId: again.id });
      }
      throw e;
    }
    if (out.status !== 201) return res.status(out.status).json({ error: out.error });
    res.status(201).json({ adjustmentId: out.adjId, paymentState: out.state });
  });

  r.get('/payments', can('payments.record', 'reports.financial'), async (req, res) => {
    const qs = req.query;
    const conds = ['p.org_id = ?'];
    const params = [req.orgId];
    if (isDayKey(qs.from)) { conds.push('p.paid_at >= ?'); params.push(qs.from); }
    if (isDayKey(qs.to)) { conds.push('p.paid_at < ?'); params.push(`${shiftDayKey(qs.to, 1)}`); }
    if (PAYMENT_METHODS.includes(qs.method)) { conds.push('p.method = ?'); params.push(qs.method); }
    const rows = await scoped(req, (q) => q.q(
      `SELECT p.*, COALESCE(u.name, c.display_name) AS member_name, s.plan_name, i.invoice_number, o.provider, ru.name AS recorded_by_name,
              (SELECT COALESCE(SUM(a.amount), 0) FROM payment_adjustments a WHERE a.payment_id = p.id) AS adjusted
         FROM payments p
         LEFT JOIN clients c ON c.id = p.client_id
         LEFT JOIN users u ON u.id = c.user_id
         LEFT JOIN subscriptions s ON s.id = p.subscription_id
         LEFT JOIN payment_orders o ON o.id = p.external_ref
         LEFT JOIN invoices i ON i.order_id = o.id
         LEFT JOIN users ru ON ru.id = p.recorded_by
        WHERE ${conds.join(' AND ')}
        ORDER BY p.paid_at DESC LIMIT 2000`, params));
    const text = String(qs.q || '').trim().toLowerCase();
    let list = rows.map((p) => ({
      id: p.id, memberId: p.client_id, memberName: p.member_name || 'Unknown member', planName: p.plan_name || null,
      membershipId: p.subscription_id, amount: n(p.amount), adjusted: n(p.adjusted), method: p.method, paidAt: p.paid_at,
      reference: p.reference || null, receiptNumber: p.invoice_number || null,
      manual: !p.provider || p.provider === 'manual', recordedBy: p.recorded_by_name || null,
    }));
    if (text) list = list.filter((p) => p.memberName.toLowerCase().includes(text) || (p.receiptNumber || '').toLowerCase().includes(text) || (p.reference || '').toLowerCase().includes(text));
    const pageSize = Math.min(100, Math.max(1, parseInt(qs.pageSize, 10) || 25));
    const total = list.length;
    const pages = Math.max(1, Math.ceil(total / pageSize));
    const page = Math.min(pages, Math.max(1, parseInt(qs.page, 10) || 1));
    const sum = toRupees(list.reduce((s, p) => s + toPaise(p.amount) + toPaise(p.adjusted), 0));
    res.json({ payments: list.slice((page - 1) * pageSize, page * pageSize), total, page, pageSize, pages, netTotal: sum });
  });

  r.get('/payments/:id/receipt', rateLimit({ windowMs: 60_000, max: 60, keyFn: (req) => req.user?.sub || 'anon' }), can('receipts.generate'), async (req, res) => {
    const data = await scoped(req, async (q) => {
      const pay = await q.q1('SELECT * FROM payments WHERE id = ? AND org_id = ?', [req.params.id, req.orgId]);
      if (!pay) return null;
      const [member, sub, org, settings, recorder] = await Promise.all([
        q.q1('SELECT COALESCE(u.name, c.display_name) AS name, COALESCE(u.email, c.email) AS email, COALESCE(u.phone, c.phone) AS phone FROM clients c LEFT JOIN users u ON u.id = c.user_id WHERE c.id = ? AND c.org_id = ?', [pay.client_id, req.orgId]),
        pay.subscription_id ? getMembership(q, req.orgId, pay.subscription_id) : null,
        q.q1('SELECT name FROM organizations WHERE id = ?', [req.orgId]),
        q.q1('SELECT address, city, contact_phone FROM gym_settings WHERE org_id = ?', [req.orgId]).catch(() => null),
        pay.recorded_by ? q.q1('SELECT name FROM users WHERE id = ?', [pay.recorded_by]) : null,
      ]);
      return { pay, member, sub, org, settings, recorder };
    });
    if (!data) return res.status(404).json({ error: 'Payment not found' });
    const { pay, member, sub, org, settings, recorder } = data;
    // Issued (idempotently) through the same machinery the member's own app
    // uses, so a payment has one receipt number wherever it is opened.
    const invoice = await receiptManualPayment(db, pay, { reference: pay.reference }).catch(() => null);
    const order = pay.external_ref ? await db.q1('SELECT provider FROM payment_orders WHERE id = ?', [pay.external_ref]) : null;
    // Position of the membership as of THIS payment: everything recorded up
    // to and including it, so a reprinted receipt shows what was true then.
    let paidToDate = toPaise(pay.amount);
    if (sub) {
      const upto = await db.q1(`SELECT COALESCE(SUM(amount), 0) AS s FROM payments WHERE org_id = ? AND subscription_id = ? AND status = 'paid' AND paid_at <= ?`, [req.orgId, sub.id, pay.paid_at]);
      const adj = await db.q1(`SELECT COALESCE(SUM(amount), 0) AS s FROM payment_adjustments WHERE org_id = ? AND subscription_id = ? AND created_at <= ?`, [req.orgId, sub.id, pay.created_at || pay.paid_at]);
      paidToDate = toPaise(n(upto?.s)) + toPaise(n(adj?.s));
    }
    const payable = sub ? toPaise(sub.amount) : toPaise(pay.amount);
    const pdf = await renderMembershipReceiptPdf({
      gymName: org?.name, gymAddress: [settings?.address, settings?.city].filter(Boolean).join(', '), gymPhone: settings?.contact_phone || null,
      receiptNumber: invoice?.invoice_number || pay.id,
      member: { name: member?.name, email: member?.email, phone: member?.phone },
      plan: { name: sub?.plan_name || 'Membership', start: String(sub?.start_date || '').slice(0, 10), end: String(sub?.end_date || '').slice(0, 10) },
      payment: { amount: n(pay.amount), method: pay.method, paidOn: pay.paid_at, reference: pay.reference, recordedBy: recorder?.name || null,
        manual: !order || order.provider === 'manual' },
      totals: { payable: toRupees(payable), paid: toRupees(paidToDate), outstanding: toRupees(Math.max(0, payable - paidToDate)),
        discount: n(sub?.discount_amount), listPrice: sub?.list_price != null ? n(sub.list_price) : toRupees(payable) },
    });
    await audit(db, { orgId: req.orgId, actor: actorOf(req), action: 'receipt.downloaded', entityType: 'member', entityId: pay.client_id, after: { paymentId: pay.id }, ip: req.ip }).catch(() => {});
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${req.query.inline === '1' ? 'inline' : 'attachment'}; filename="receipt-${invoice?.invoice_number || pay.id}.pdf"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(pdf);
  });

  /* ───────────────────────── dashboard & reports ───────────────────────── */
  function range(req) {
    const t = today(req);
    const from = isDayKey(req.query.from) ? req.query.from : `${t.slice(0, 7)}-01`;
    const to = isDayKey(req.query.to) ? req.query.to : t;
    return from <= to ? { from, to } : { from: to, to: from };
  }
  const inRange = (iso, { from, to }) => { const d = String(iso || '').slice(0, 10); return d >= from && d <= to; };

  /** Net money in a window: payments by paid date, adjustments by date made. */
  async function moneyIn(q, req, rg) {
    const [pays, adjs] = await Promise.all([
      q.q(`SELECT p.amount, p.method, p.paid_at, s.package_id, s.plan_name FROM payments p LEFT JOIN subscriptions s ON s.id = p.subscription_id
            WHERE p.org_id = ? AND p.status = 'paid' AND p.paid_at >= ? AND p.paid_at < ?`, [req.orgId, rg.from, shiftDayKey(rg.to, 1)]),
      q.q(`SELECT a.amount, a.method, a.created_at, s.package_id, s.plan_name FROM payment_adjustments a LEFT JOIN subscriptions s ON s.id = a.subscription_id
            WHERE a.org_id = ? AND a.created_at >= ? AND a.created_at < ?`, [req.orgId, rg.from, shiftDayKey(rg.to, 1)]),
    ]);
    const rows = [
      ...pays.map((p) => ({ paise: toPaise(p.amount), method: p.method || 'other', day: String(p.paid_at).slice(0, 10), plan: p.plan_name || 'No plan', refund: false })),
      ...adjs.map((a) => ({ paise: toPaise(a.amount), method: a.method || 'other', day: String(a.created_at).slice(0, 10), plan: a.plan_name || 'No plan', refund: true })),
    ];
    const group = (keyFn) => {
      const m = new Map();
      for (const x of rows) m.set(keyFn(x), (m.get(keyFn(x)) || 0) + x.paise);
      return [...m.entries()].map(([key, p]) => ({ key, amount: toRupees(p) })).sort((a, b) => b.amount - a.amount);
    };
    return {
      total: toRupees(rows.reduce((s, x) => s + x.paise, 0)),
      gross: toRupees(rows.filter((x) => !x.refund).reduce((s, x) => s + x.paise, 0)),
      refunds: toRupees(-rows.filter((x) => x.refund && x.paise < 0).reduce((s, x) => s + x.paise, 0)),
      // Methods are grouped case-insensitively: older rows store 'UPI', the
      // desk stores 'upi', and they are the same way of paying.
      byMethod: group((x) => String(x.method).trim().toLowerCase().replace(/\s+/g, '_')),
      byPlan: group((x) => x.plan),
      byMonth: group((x) => x.day.slice(0, 7)).sort((a, b) => a.key.localeCompare(b.key)),
      count: pays.length,
    };
  }

  r.get('/dashboard', can('dashboard.view'), async (req, res) => {
    const rg = range(req);
    const fin = req.portal.permissions.includes('reports.financial');
    const out = await scoped(req, async (q) => {
      const { rows, allViews, today: t } = await loadGym(q, req);
      const live = rows.filter((m) => m.active);
      const membership = {
        total: rows.length,
        active: live.filter((m) => m.status === 'ACTIVE' || m.status === 'EXPIRING').length,
        expired: live.filter((m) => m.status === 'EXPIRED').length,
        expiringSoon: live.filter((m) => m.status === 'EXPIRING').length,
        inactive: rows.filter((m) => INACTIVE.has(m.status)).length,
        pendingPayment: live.filter((m) => m.status === 'PENDING_PAYMENT').length,
        newInRange: rows.filter((m) => inRange(m.registeredAt, rg)).length,
        renewalsInRange: allViews.filter((v) => v.kind === 'RENEWAL' && inRange(v.createdAt, rg)).length,
        owing: live.filter((m) => m.outstanding > 0).length,
        noWaiver: rows.filter(needsWaiver).length,
      };
      // The same-length window just before this one, so each headline number
      // can say whether it went up or down.
      const days = Math.round((Date.parse(`${rg.to}T00:00:00Z`) - Date.parse(`${rg.from}T00:00:00Z`)) / 86400000) + 1;
      const prev = { from: shiftDayKey(rg.from, -days), to: shiftDayKey(rg.from, -1) };
      const previous = {
        range: prev,
        newInRange: rows.filter((m) => inRange(m.registeredAt, prev)).length,
        renewalsInRange: allViews.filter((v) => v.kind === 'RENEWAL' && inRange(v.createdAt, prev)).length,
      };
      const openViews = allViews.filter((v) => !['CANCELLED', 'REFUNDED'].includes(v.status));
      const nameOf = new Map(rows.map((m) => [m.id, m.name]));
      const upcoming = live.filter((m) => m.current && ['ACTIVE'].includes(m.current.status) && m.current.daysLeft != null && m.current.daysLeft <= 14)
        .sort((a, b) => a.current.endDate.localeCompare(b.current.endDate)).slice(0, 8)
        .map((m) => ({ id: m.id, name: m.name, planName: m.current.planName, endDate: m.current.endDate, daysLeft: m.current.daysLeft, outstanding: fin || req.portal.permissions.includes('payments.record') ? m.outstanding : null }));
      const recentMembers = [...rows].sort((a, b) => String(b.registeredAt).localeCompare(String(a.registeredAt))).slice(0, 6)
        .map((m) => ({ id: m.id, name: m.name, registeredAt: m.registeredAt, planName: m.current?.planName || null, paymentState: m.current?.paymentState || null }));
      const seeVisits = req.portal.permissions.includes('attendance.view') || req.portal.permissions.includes('checkin.record');
      const visitsFrom = shiftDayKey(t, -13);
      const [checkins, activity, visitRows] = await Promise.all([
        req.portal.permissions.includes('attendance.view')
          ? q.q1(`SELECT COUNT(DISTINCT client_id) AS n FROM attendance WHERE org_id = ? AND date = ? AND present = 1`, [req.orgId, t]) : null,
        q.q(`SELECT g.action, g.entity_id, g.created_at, u.name AS actor FROM gym_audit_logs g LEFT JOIN users u ON u.id = g.actor_id
              WHERE g.org_id = ? AND g.entity_type = 'member' ORDER BY g.created_at DESC LIMIT 10`, [req.orgId]),
        seeVisits
          ? q.q(`SELECT date, COUNT(DISTINCT client_id) AS n FROM attendance WHERE org_id = ? AND date >= ? AND date <= ? AND present = 1 GROUP BY date`, [req.orgId, visitsFrom, t]) : null,
      ]);
      // Visits per day for the last 14 days, zero-filled so quiet days show.
      let visits = null;
      if (visitRows) {
        const byDay = new Map(visitRows.map((v) => [String(v.date).slice(0, 10), Number(v.n || 0)]));
        visits = [];
        for (let i = 0; i < 14; i += 1) { const d = shiftDayKey(visitsFrom, i); visits.push({ date: d, count: byDay.get(d) || 0 }); }
      }
      const body = {
        range: rg, today: t, membership, previous, visits,
        checkinsToday: checkins ? Number(checkins.n || 0) : null,
        upcomingExpirations: upcoming,
        recentRegistrations: recentMembers,
        activity: activity.map((a) => ({ action: a.action, memberId: a.entity_id, memberName: nameOf.get(a.entity_id) || null, actor: a.actor, at: a.created_at })),
      };
      if (fin) {
        const [inRangeMoney, allTime, recentPays, prevMoney] = await Promise.all([
          moneyIn(q, req, rg),
          moneyIn(q, req, { from: '1970-01-01', to: t }),
          q.q(`SELECT p.id, p.amount, p.method, p.paid_at, p.client_id, COALESCE(u.name, c.display_name) AS name FROM payments p LEFT JOIN clients c ON c.id = p.client_id LEFT JOIN users u ON u.id = c.user_id
                WHERE p.org_id = ? AND p.status = 'paid' ORDER BY p.paid_at DESC LIMIT 8`, [req.orgId]),
          moneyIn(q, req, prev),
        ]);
        previous.collectedInRange = prevMoney.total;
        const trendFrom = (() => { const [y, mo] = t.split('-').map(Number); const d = new Date(Date.UTC(y, mo - 6, 1)); return d.toISOString().slice(0, 10); })();
        const trendMoney = await moneyIn(q, req, { from: trendFrom, to: t });
        const months = [];
        for (let i = 5; i >= 0; i -= 1) { const [y, mo] = t.split('-').map(Number); months.push(new Date(Date.UTC(y, mo - 1 - i, 1)).toISOString().slice(0, 7)); }
        const byMonth = new Map(trendMoney.byMonth.map((x) => [x.key, x.amount]));
        body.finance = {
          trend: months.map((key) => ({ key, amount: byMonth.get(key) || 0 })),
          totalCollected: allTime.total,
          collectedInRange: inRangeMoney.total,
          refundsInRange: inRangeMoney.refunds,
          pendingAmount: toRupees(openViews.reduce((s, v) => s + toPaise(v.outstanding), 0)),
          partiallyPaid: openViews.filter((v) => v.paymentState === 'PARTIAL').length,
          unpaid: openViews.filter((v) => v.paymentState === 'UNPAID').length,
          byPlan: inRangeMoney.byPlan,
          byMethod: inRangeMoney.byMethod,
          recentPayments: recentPays.map((p) => ({ id: p.id, memberId: p.client_id, memberName: p.name || 'Unknown member', amount: n(p.amount), method: p.method, paidAt: p.paid_at })),
        };
      }
      return body;
    });
    res.json(out);
  });

  async function buildReport(q, req, rg) {
    const { rows, allViews } = await loadGym(q, req);
    const money = await moneyIn(q, req, rg);
    const ended = allViews.filter((v) => v.endDate >= rg.from && v.endDate <= rg.to && v.status !== 'CANCELLED');
    // A membership that ended in the window counts as renewed when the same
    // member has another membership starting within 30 days after it.
    const byMember = new Map();
    for (const v of allViews) { if (!byMember.has(v.clientId)) byMember.set(v.clientId, []); byMember.get(v.clientId).push(v); }
    const renewed = ended.filter((v) => (byMember.get(v.clientId) || []).some((o) => o.id !== v.id && o.status !== 'CANCELLED'
      && o.startDate > v.startDate && o.startDate <= shiftDayKey(v.endDate, 30)));
    const regByMonth = new Map();
    for (const m of rows) if (inRange(m.registeredAt, rg)) { const k = String(m.registeredAt).slice(0, 7); regByMonth.set(k, (regByMonth.get(k) || 0) + 1); }
    const activeNow = rows.filter((m) => m.active && (m.status === 'ACTIVE' || m.status === 'EXPIRING'));
    const planDist = new Map();
    for (const m of activeNow) { const k = m.current?.planName || 'No plan'; planDist.set(k, (planDist.get(k) || 0) + 1); }
    const openViews = allViews.filter((v) => !['CANCELLED', 'REFUNDED'].includes(v.status));
    return {
      range: rg,
      members: {
        total: rows.length, active: activeNow.length,
        newRegistrations: rows.filter((m) => inRange(m.registeredAt, rg)).length,
        expirations: ended.length, renewals: renewed.length,
        renewalRate: ended.length ? Math.round((renewed.length / ended.length) * 1000) / 10 : null,
      },
      registrationsByMonth: [...regByMonth.entries()].map(([key, count]) => ({ key, count })).sort((a, b) => a.key.localeCompare(b.key)),
      planDistribution: [...planDist.entries()].map(([key, count]) => ({ key, count })).sort((a, b) => b.count - a.count),
      finance: {
        collected: money.total, gross: money.gross, refunds: money.refunds, payments: money.count,
        pendingDues: toRupees(openViews.reduce((s, v) => s + toPaise(v.outstanding), 0)),
        byMethod: money.byMethod, byPlan: money.byPlan, byMonth: money.byMonth,
      },
      rows, openViews,
    };
  }

  r.get('/reports', can('reports.financial'), async (req, res) => {
    const rg = range(req);
    const rep = await scoped(req, (q) => buildReport(q, req, rg));
    const { rows, openViews, ...body } = rep;
    res.json(body);
  });

  const csvCell = (v) => {
    if (v == null) return '';
    let s = String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // never let a cell run as a spreadsheet formula
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const sendCsv = (res, name, header, rows) => {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send('﻿' + [header, ...rows].map((x) => x.map(csvCell).join(',')).join('\r\n') + '\r\n');
  };
  r.get('/reports/export/:kind.csv', rateLimit({ windowMs: 60_000, max: 10, keyFn: (req) => req.user?.sub || 'anon' }), can('reports.financial'), async (req, res) => {
    const rg = range(req);
    const kind = req.params.kind;
    if (kind === 'members') {
      const { rows } = await scoped(req, (q) => loadGym(q, req));
      return sendCsv(res, `members-${today(req)}.csv`,
        ['Name', 'Email', 'Phone', 'Registered', 'Plan', 'Start', 'Expiry', 'Membership', 'Payment', 'Outstanding (INR)'],
        rows.map((m) => [m.name, m.email, m.phone, String(m.registeredAt || '').slice(0, 10), m.current?.planName, m.current?.startDate, m.current?.endDate,
          m.status, m.current?.paymentState, m.outstanding]));
    }
    if (kind === 'payments') {
      const rows = await scoped(req, (q) => q.q(
        `SELECT p.paid_at, p.amount, p.method, p.reference, COALESCE(u.name, c.display_name) AS name, s.plan_name, i.invoice_number, ru.name AS recorded_by
           FROM payments p LEFT JOIN clients c ON c.id = p.client_id LEFT JOIN users u ON u.id = c.user_id
           LEFT JOIN subscriptions s ON s.id = p.subscription_id LEFT JOIN payment_orders o ON o.id = p.external_ref
           LEFT JOIN invoices i ON i.order_id = o.id LEFT JOIN users ru ON ru.id = p.recorded_by
          WHERE p.org_id = ? AND p.status = 'paid' AND p.paid_at >= ? AND p.paid_at < ? ORDER BY p.paid_at`, [req.orgId, rg.from, shiftDayKey(rg.to, 1)]));
      return sendCsv(res, `payments-${rg.from}-to-${rg.to}.csv`,
        ['Date', 'Member', 'Plan', 'Amount (INR)', 'Method', 'Reference', 'Receipt', 'Recorded by'],
        rows.map((p) => [String(p.paid_at).slice(0, 10), p.name, p.plan_name, n(p.amount), p.method, p.reference, p.invoice_number, p.recorded_by]));
    }
    if (kind === 'dues') {
      const { rows } = await scoped(req, (q) => loadGym(q, req));
      const out = [];
      for (const m of rows) for (const v of m.memberships) if (toPaise(v.outstanding) > 0 && !['CANCELLED', 'REFUNDED'].includes(v.status)) out.push([m.name, m.phone, v.planName, v.startDate, v.endDate, v.payable, v.paid, v.outstanding, v.status]);
      return sendCsv(res, `dues-${today(req)}.csv`, ['Member', 'Phone', 'Plan', 'Start', 'End', 'Payable', 'Paid', 'Outstanding', 'Membership'], out);
    }
    res.status(404).json({ error: 'Unknown export' });
  });

  /* ───────────────────────── settings ───────────────────────── */
  r.get('/settings', async (req, res) => {
    res.json(await gymSettings(db, req.orgId));
  });
  r.put('/settings', writeLimit, ownerOnly, validate(z.object({
    activationPolicy: z.enum(ACTIVATION_POLICIES).optional(),
    healthFormInApp: z.boolean().optional(),
  }).refine((b) => b.activationPolicy !== undefined || b.healthFormInApp !== undefined, 'Nothing to change')), async (req, res) => {
    await write(req, async (tx) => {
      const before = await gymSettings(tx, req.orgId);
      const row = await tx.q1('SELECT org_id FROM gym_settings WHERE org_id = ?', [req.orgId]);
      if (!row) await tx.run('INSERT INTO gym_settings (org_id, membership_activation) VALUES (?, ?)', [req.orgId, req.body.activationPolicy || before.activationPolicy]);
      else if (req.body.activationPolicy) await tx.run('UPDATE gym_settings SET membership_activation = ? WHERE org_id = ?', [req.body.activationPolicy, req.orgId]);
      if (req.body.healthFormInApp !== undefined) {
        await tx.run('UPDATE gym_settings SET health_form_in_app = ? WHERE org_id = ?', [req.body.healthFormInApp ? 1 : 0, req.orgId]);
      }
      await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: 'settings.updated', entityType: 'gym', entityId: req.orgId, before, after: req.body, ip: req.ip });
    });
    res.json({ ok: true });
  });

  /* ───────────────────────── staff (owner only) ───────────────────────── */
  const staffOut = (m) => ({
    id: m.id, userId: m.user_id, name: m.name, email: m.email, phone: m.phone,
    status: m.status === 'ACTIVE' && Number(m.active) === 1 ? 'ACTIVE' : 'DEACTIVATED',
    accountSetUp: !!Number(m.email_verified), permissions: parseStoredPermissions(m.permissions_json),
    joinedAt: m.joined_at,
    invite: inviteState(m),
  });
  /** Where the setup link stands, for the owner: ACCEPTED, SENT,
   *  NOT_DELIVERED (created but the email did not go out), EXPIRED,
   *  REVOKED, or NONE. From account_invites plus the delivery outcome
   *  recorded in the audit log when it was sent. */
  function inviteState(m) {
    if (Number(m.email_verified)) return { state: 'ACCEPTED' };
    if (!m.invite_status) return { state: 'NONE' };
    const base = { sentAt: m.invite_created_at, expiresAt: m.invite_expires_at };
    if (m.invite_status === 'CONSUMED') return { state: 'ACCEPTED' };
    if (m.invite_status === 'REVOKED') return { state: 'REVOKED', ...base };
    if (m.invite_expires_at < now()) return { state: 'EXPIRED', ...base };
    let delivered = null;
    try { delivered = m.invite_delivery ? !!JSON.parse(m.invite_delivery).delivered : null; } catch { /* unreadable: unknown */ }
    return { state: delivered === false ? 'NOT_DELIVERED' : 'SENT', ...base };
  }
  /** Record whether an invite email went out (never the link or token). */
  const auditInviteSent = (req, staffId, invite) => audit(db, { orgId: req.orgId, actor: actorOf(req), action: 'manager.invite_sent',
    entityType: 'staff', entityId: staffId, after: { delivered: !!invite.delivered, provider: invite.provider || null }, ip: req.ip });
  const getStaff = (q, orgId, membershipId) => q.q1(
    `SELECT m.*, u.name, u.email, u.phone, u.active, u.email_verified, u.role AS user_role
       FROM gym_memberships m JOIN users u ON u.id = m.user_id
      WHERE m.id = ? AND m.org_id = ? AND m.role = 'MANAGER'`, [membershipId, orgId]);

  r.get('/staff', ownerOnly, async (req, res) => {
    const rows = await scoped(req, (q) => q.q(
      `SELECT m.*, u.name, u.email, u.phone, u.active, u.email_verified,
              (SELECT i.status FROM account_invites i WHERE i.user_id = m.user_id AND i.org_id = m.org_id ORDER BY i.created_at DESC LIMIT 1) AS invite_status,
              (SELECT i.expires_at FROM account_invites i WHERE i.user_id = m.user_id AND i.org_id = m.org_id ORDER BY i.created_at DESC LIMIT 1) AS invite_expires_at,
              (SELECT i.created_at FROM account_invites i WHERE i.user_id = m.user_id AND i.org_id = m.org_id ORDER BY i.created_at DESC LIMIT 1) AS invite_created_at,
              (SELECT g.after_json FROM gym_audit_logs g WHERE g.org_id = m.org_id AND g.entity_id = m.id AND g.action = 'manager.invite_sent' ORDER BY g.created_at DESC LIMIT 1) AS invite_delivery
         FROM gym_memberships m JOIN users u ON u.id = m.user_id
        WHERE m.org_id = ? AND m.role = 'MANAGER' ORDER BY u.name`, [req.orgId]));
    res.json({ staff: rows.map(staffOut), defaults: DEFAULT_MANAGER_PERMISSIONS });
  });

  r.post('/staff', writeLimit, ownerOnly, validate(z.object({
    name: z.string().trim().min(2).max(80),
    email: z.string().trim().toLowerCase().email().max(160),
    phone: z.string().trim().max(20).optional().nullable(),
    permissions: z.array(z.string()).max(30).optional(),
  })), requireDeliverableEmail, async (req, res) => {
    const b = req.body;
    const existing = await db.q1('SELECT id FROM users WHERE email = ?', [b.email]);
    if (existing) return res.status(409).json({ error: 'This email already has a Barbell account. Use a different email for the manager.' });
    const userId = id('usr');
    const memId = id('gmem');
    const perms = b.permissions ? sanitizePermissions(b.permissions) : [...DEFAULT_MANAGER_PERMISSIONS];
    const ts = now();
    const hash = await unusablePasswordHash();
    try {
      await write(req, async (tx) => {
        await tx.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, phone, active, email_verified, created_at) VALUES (?, ?, ?, ?, 'MANAGER', ?, ?, 1, 0, ?)`,
          [userId, req.orgId, b.email, hash, b.name, b.phone || null, ts]);
        await tx.run(`INSERT INTO gym_memberships (id, user_id, org_id, role, status, joined_at, created_at, updated_at, permissions_json, invited_by)
                      VALUES (?, ?, ?, 'MANAGER', 'ACTIVE', ?, ?, ?, ?, ?)`, [memId, userId, req.orgId, ts, ts, ts, JSON.stringify(perms), req.user.sub]);
        await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: 'manager.created', entityType: 'staff', entityId: memId, after: { name: b.name, email: b.email, permissions: perms }, ip: req.ip });
      });
    } catch (e) {
      if (isUniqueViolation(e)) return res.status(409).json({ error: 'This email already has a Barbell account.' });
      throw e;
    }
    const org = await db.q1('SELECT name FROM organizations WHERE id = ?', [req.orgId]);
    const token = await issueInvite(db, { userId, orgId: req.orgId, kind: 'MANAGER', createdBy: req.user.sub });
    const invite = await sendInviteEmail({ to: b.email, name: b.name, gymName: org?.name || 'your gym', kind: 'MANAGER', payload: token.payload });
    await auditInviteSent(req, memId, invite);
    res.status(201).json({ id: memId, invite });
  });

  r.patch('/staff/:id', writeLimit, ownerOnly, validate(z.object({ permissions: z.array(z.string()).max(30) })), async (req, res) => {
    const ok = await write(req, async (tx) => {
      const m = await getStaff(tx, req.orgId, req.params.id);
      if (!m) return false;
      const perms = sanitizePermissions(req.body.permissions);
      await tx.run('UPDATE gym_memberships SET permissions_json = ?, updated_at = ? WHERE id = ? AND org_id = ?', [JSON.stringify(perms), now(), m.id, req.orgId]);
      await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: 'manager.permissions_changed', entityType: 'staff', entityId: m.id,
        before: { permissions: parseStoredPermissions(m.permissions_json) }, after: { permissions: perms }, ip: req.ip });
      return true;
    });
    if (!ok) return res.status(404).json({ error: 'Manager not found' });
    res.json({ ok: true });
  });

  for (const [action, on] of [['deactivate', false], ['reactivate', true]]) {
    r.post(`/staff/:id/${action}`, writeLimit, ownerOnly, async (req, res) => {
      const out = await write(req, async (tx) => {
        const m = await getStaff(tx, req.orgId, req.params.id);
        if (!m) return null;
        await tx.run(`UPDATE gym_memberships SET status = ?, left_at = ?, updated_at = ? WHERE id = ? AND org_id = ?`,
          [on ? 'ACTIVE' : 'SUSPENDED', on ? null : now(), now(), m.id, req.orgId]);
        // A manager-only account has no other door into the product, so the
        // account itself is switched off too -- every open session ends on
        // its next request (requireAuth's deactivated-account check).
        if (m.user_role === 'MANAGER') await tx.run('UPDATE users SET active = ? WHERE id = ? AND org_id = ?', [on ? 1 : 0, m.user_id, req.orgId]);
        // A set-up link sent before the switch-off must stop working too.
        if (!on) await revokeInvites(tx, m.user_id);
        await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: `manager.${action}d`, entityType: 'staff', entityId: m.id, ip: req.ip });
        return { userId: m.user_id };
      });
      if (!out) return res.status(404).json({ error: 'Manager not found' });
      invalidateUserActive(out.userId);
      res.json({ ok: true });
    });
  }

  r.post('/staff/:id/invite', rateLimit({ windowMs: 60_000, max: 5, keyFn: (req) => req.user?.sub || 'anon' }), ownerOnly, async (req, res) => {
    const m = await scoped(req, (q) => getStaff(q, req.orgId, req.params.id));
    if (!m) return res.status(404).json({ error: 'Manager not found' });
    if (Number(m.email_verified)) return res.status(409).json({ error: 'This manager has already set up their account.' });
    if (m.status !== 'ACTIVE' || Number(m.active) !== 1) return res.status(409).json({ error: 'This manager is deactivated. Reactivate them first.' });
    const org = await db.q1('SELECT name FROM organizations WHERE id = ?', [req.orgId]);
    const token = await issueInvite(db, { userId: m.user_id, orgId: req.orgId, kind: 'MANAGER', createdBy: req.user.sub });
    const invite = await sendInviteEmail({ to: m.email, name: m.name, gymName: org?.name || 'your gym', kind: 'MANAGER', payload: token.payload });
    await auditInviteSent(req, m.id, invite);
    res.json({ invite });
  });

  r.get('/audit', ownerOnly, async (req, res) => {
    const rows = await scoped(req, (q) => q.q(
      // The name of what each entry is about (the member, enquiry, plan or
      // manager), so the log reads "checked in Rhea", not just "checked in".
      `SELECT g.*, u.name AS actor_name,
              COALESCE(cu.name, c.display_name, l.name, p.name, su.name, uu.name) AS subject_name
         FROM gym_audit_logs g
         LEFT JOIN users u ON u.id = g.actor_id
         LEFT JOIN clients c ON g.entity_type = 'member' AND c.id = g.entity_id AND c.org_id = g.org_id
         LEFT JOIN users cu ON cu.id = c.user_id
         LEFT JOIN gym_leads l ON g.entity_type = 'lead' AND l.id = g.entity_id AND l.org_id = g.org_id
         LEFT JOIN packages p ON g.entity_type = 'plan' AND p.id = g.entity_id AND p.org_id = g.org_id
         LEFT JOIN gym_memberships gm ON g.entity_type = 'staff' AND gm.id = g.entity_id AND gm.org_id = g.org_id
         LEFT JOIN users su ON su.id = gm.user_id
         LEFT JOIN users uu ON g.entity_type = 'user' AND uu.id = g.entity_id
        WHERE g.org_id = ? ORDER BY g.created_at DESC LIMIT 200`, [req.orgId]));
    res.json({ entries: rows.map((g) => ({ id: g.id, action: g.action, actor: g.actor_name, actorRole: g.actor_role, entityType: g.entity_type, entityId: g.entity_id, subject: g.subject_name || null, at: g.created_at })) });
  });

  /* ───────────────────────── global search ─────────────────────────
     One box that finds a member (name, email, phone) or an enquiry, so the
     desk is two keystrokes from anyone who walks up. */
  r.get('/search', can('members.view', 'leads.manage'), async (req, res) => {
    const text = String(req.query.q || '').trim().toLowerCase().slice(0, 80);
    if (text.length < 2) return res.json({ members: [], leads: [] });
    const digits = text.replace(/\D/g, '');
    const hit = (name, email, phone) => (name || '').toLowerCase().includes(text) || (email || '').toLowerCase().includes(text)
      || (digits.length >= 3 && normPhone(phone).includes(digits));
    const out = await scoped(req, async (q) => {
      const members = req.portal.permissions.includes('members.view') ? (await loadGym(q, req)).rows.filter((m) => hit(m.name, m.email, m.phone))
        .slice(0, 8).map((m) => ({ id: m.id, name: m.name, phone: m.phone, status: m.status, planName: m.current?.planName || null, endDate: m.current?.endDate || null, outstanding: m.outstanding })) : [];
      const leads = req.portal.permissions.includes('leads.manage') ? (await q.q(
        `SELECT id, name, phone, email, status FROM gym_leads WHERE org_id = ? AND status NOT IN ('CONVERTED') ORDER BY updated_at DESC LIMIT 500`, [req.orgId]))
        .filter((l) => hit(l.name, l.email, l.phone)).slice(0, 5).map((l) => ({ id: l.id, name: l.name, phone: l.phone, status: l.status })) : [];
      return { members, leads };
    });
    res.json(out);
  });

  /* ───────────────────────── front-desk check-in ─────────────────────────
     A check-in is a row in the gym's existing `attendance` table for today,
     so the owner's attendance screens and crowd numbers see it. The desk is
     WARNED about an expired membership or money owed -- it is not blocked;
     whether to let someone train is the gym's call, made by a person. */
  const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  /** '2026-11-09' -> '9 Nov 2026', as the desk reads dates. */
  const dayText = (k) => { const [y, mo, d] = String(k || '').split('-'); return y && mo && d ? `${Number(d)} ${MON[Number(mo) - 1]} ${y}` : String(k || ''); };
  const checkinWarnings = (m) => {
    const w = [];
    if (!m.active) w.push({ code: 'deactivated', text: 'This member is deactivated.' });
    else if (!m.current) w.push({ code: 'no_membership', text: 'No membership on record.' });
    else if (m.status === 'EXPIRED') w.push({ code: 'expired', text: `Membership ended on ${dayText(m.current.endDate)}.` });
    else if (m.status === 'PENDING_PAYMENT') w.push({ code: 'pending_payment', text: 'Membership is waiting for payment.' });
    else if (m.status === 'PAUSED') w.push({ code: 'frozen', text: 'Membership is frozen.' });
    else if (m.status === 'UPCOMING') w.push({ code: 'upcoming', text: `Membership starts on ${dayText(m.current.startDate)}.` });
    else if (m.status === 'CANCELLED' || m.status === 'NO_MEMBERSHIP') w.push({ code: 'no_membership', text: 'No current membership.' });
    if (m.active && m.status === 'EXPIRING') w.push({ code: 'expiring', text: `Membership ends on ${dayText(m.current.endDate)} (${m.current.daysLeft} day${m.current.daysLeft === 1 ? '' : 's'} left).` });
    if (m.outstanding > 0) w.push({ code: 'owes', text: `Owes ₹${m.outstanding.toLocaleString('en-IN')}.` });
    return w;
  };

  r.get('/checkins', can('checkin.record', 'attendance.view'), async (req, res) => {
    const t = today(req);
    const date = isDayKey(req.query.date) && req.query.date <= t ? req.query.date : t;
    const out = await scoped(req, async (q) => {
      const rows = await q.q(`SELECT a.client_id, a.date, COALESCE(u.name, c.display_name) AS name, COALESCE(u.phone, c.phone) AS phone, u.avatar
                                FROM attendance a JOIN clients c ON c.id = a.client_id LEFT JOIN users u ON u.id = c.user_id
                               WHERE a.org_id = ? AND a.date = ? AND a.present = 1 ORDER BY COALESCE(u.name, c.display_name)`, [req.orgId, date]);
      return rows.map((r0) => ({ memberId: r0.client_id, name: r0.name, phone: r0.phone, photo: r0.avatar || null }));
    });
    res.json({ date, checkins: out, count: out.length });
  });

  r.post('/members/:id/checkin', writeLimit, can('checkin.record'), async (req, res) => {
    const t = today(req);
    const out = await write(req, async (tx) => {
      const exists = await getMember(tx, req.orgId, req.params.id);
      if (!exists) return { status: 404 };
      const { rows } = await loadGym(tx, req);
      const m = rows.find((x) => x.id === exists.id);
      if (!m.active) return { status: 422, error: 'This member is deactivated. Reactivate them before checking them in.' };
      const prior = await tx.q1('SELECT id, present FROM attendance WHERE org_id = ? AND client_id = ? AND date = ?', [req.orgId, m.id, t]);
      let already = false;
      if (prior && Number(prior.present) === 1) already = true;
      else if (prior) await tx.run('UPDATE attendance SET present = 1 WHERE id = ?', [prior.id]);
      else await tx.run('INSERT INTO attendance (id, org_id, client_id, date, present) VALUES (?, ?, ?, ?, 1)', [id('att'), req.orgId, m.id, t]);
      if (!already) await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: 'member.checked_in', entityType: 'member', entityId: m.id, ip: req.ip, after: { date: t } });
      return { body: { already, date: t, member: { id: m.id, name: m.name, status: m.status, planName: m.current?.planName || null, endDate: m.current?.endDate || null }, warnings: checkinWarnings(m) } };
    });
    if (out.status === 404) return res.status(404).json({ error: 'Member not found' });
    if (out.status) return res.status(out.status).json({ error: out.error });
    res.status(out.body.already ? 200 : 201).json(out.body);
  });

  /* ───────────────────────── today: the desk's worklist ─────────────────────────
     Who to call today, and why: memberships ending or just ended without a
     renewal, money owed, enquiries due a follow-up, birthdays. Every list
     is computed from the same data the directory uses. Calling or
     messaging is done by a person (tel: / WhatsApp links in the UI) --
     nothing here sends anything by itself. */
  r.get('/today', can('dashboard.view'), async (req, res) => {
    const out = await scoped(req, async (q) => {
      const { rows, today: t } = await loadGym(q, req);
      const live = rows.filter((m) => m.active);
      // Each list carries member contact details (and dues carry money), so
      // each follows the permission that guards the same data elsewhere:
      // dashboard.view alone opens the page, not the member directory.
      const has = (k) => req.portal.permissions.includes(k);
      const seesMembers = has('members.view');
      const seesMoney = has('payments.record') || has('reports.financial');
      const pick = (m) => ({ id: m.id, name: m.name, phone: m.phone, planName: m.current?.planName || null, endDate: m.current?.endDate || null, daysLeft: m.current?.daysLeft ?? null, outstanding: seesMoney ? m.outstanding : null, status: m.status });
      const hasLater = (m) => m.memberships.some((v) => v.id !== m.current?.id && ['ACTIVE', 'UPCOMING', 'PENDING_PAYMENT', 'PAUSED'].includes(v.status) && m.current && v.startDate > m.current.startDate);
      const renewals = live.filter((m) => m.current && !hasLater(m) && (
        (m.status === 'EXPIRING') || (m.status === 'EXPIRED' && m.current.endDate >= shiftDayKey(t, -30))))
        .sort((a, b) => a.current.endDate.localeCompare(b.current.endDate)).map(pick);
      const upi = seesMoney ? (await q.q1('SELECT upi_id FROM followup_settings WHERE org_id = ?', [req.orgId]))?.upi_id : null;
      const dues = live.filter((m) => m.outstanding > 0).sort((a, b) => b.outstanding - a.outstanding).map((m) => ({ ...pick(m), payLink: upi ? payLink(m.id) : null }));
      const md = t.slice(5);
      const soon = new Set([0, 1, 2, 3, 4, 5, 6].map((d) => shiftDayKey(t, d).slice(5)));
      const dobs = await q.q('SELECT c.id, c.date_of_birth FROM clients c WHERE c.org_id = ? AND c.date_of_birth IS NOT NULL', [req.orgId]);
      const dobOf = new Map(dobs.map((d) => [d.id, String(d.date_of_birth).slice(0, 10)]));
      const birthdays = live.filter((m) => dobOf.has(m.id) && soon.has(dobOf.get(m.id).slice(5)))
        .map((m) => ({ ...pick(m), dateOfBirth: dobOf.get(m.id), today: dobOf.get(m.id).slice(5) === md }))
        .sort((a, b) => Number(b.today) - Number(a.today) || a.dateOfBirth.slice(5).localeCompare(b.dateOfBirth.slice(5)));
      const leads = req.portal.permissions.includes('leads.manage') ? await q.q(
        `SELECT id, name, phone, status, source, interest, next_follow_up FROM gym_leads
          WHERE org_id = ? AND status IN ('NEW','CONTACTED','TRIAL') AND (next_follow_up IS NULL OR next_follow_up <= ?)
          ORDER BY COALESCE(next_follow_up, created_at) ASC LIMIT 100`, [req.orgId, t]) : null;
      const checkins = await q.q1('SELECT COUNT(DISTINCT client_id) AS n FROM attendance WHERE org_id = ? AND date = ? AND present = 1', [req.orgId, t]);
      return {
        today: t,
        renewals: seesMembers ? renewals : null,
        dues: seesMembers && seesMoney ? dues : null,
        birthdays: seesMembers ? birthdays : null,
        leads: leads && leads.map((l) => ({ id: l.id, name: l.name, phone: l.phone, status: l.status, source: l.source, interest: l.interest, nextFollowUp: l.next_follow_up })),
        checkinsToday: Number(checkins?.n || 0),
      };
    });
    res.json(out);
  });

  /* ───────────────────────── enquiries (leads) ───────────────────────── */
  const LEAD_SOURCES = ['walk_in', 'phone', 'instagram', 'facebook', 'google', 'website', 'referral', 'other'];
  const LEAD_STATUSES = ['NEW', 'CONTACTED', 'TRIAL', 'CONVERTED', 'LOST'];
  const leadOut = (l) => ({
    id: l.id, name: l.name, phone: l.phone, email: l.email || null, source: l.source, interest: l.interest || null, status: l.status,
    nextFollowUp: l.next_follow_up || null, notes: l.notes || null, lostReason: l.lost_reason || null,
    convertedMemberId: l.converted_client_id || null, createdAt: l.created_at, updatedAt: l.updated_at, createdBy: l.created_by_name || null,
  });
  const leadFields = {
    name: z.string().trim().min(2, 'Enter their name').max(80),
    phone: z.string().trim().min(7, 'Enter a valid phone number').max(20).regex(/^[+\d][\d\s-]{6,19}$/, 'Enter a valid phone number'),
    email: z.string().trim().toLowerCase().email('Enter a valid email address').max(160).optional().nullable().or(z.literal('').transform(() => null)),
    source: z.enum(LEAD_SOURCES).optional().default('walk_in'),
    interest: optText(120),
    nextFollowUp: dayStr.optional().nullable(),
    notes: optText(1000),
  };

  r.get('/leads', can('leads.manage'), async (req, res) => {
    const t = today(req);
    const rows = await scoped(req, (q) => q.q(
      `SELECT l.*, u.name AS created_by_name FROM gym_leads l LEFT JOIN users u ON u.id = l.created_by WHERE l.org_id = ? ORDER BY l.updated_at DESC LIMIT 2000`, [req.orgId]));
    const counts = Object.fromEntries(LEAD_STATUSES.map((s0) => [s0, rows.filter((l) => l.status === s0).length]));
    const open = rows.filter((l) => ['NEW', 'CONTACTED', 'TRIAL'].includes(l.status));
    counts.DUE = open.filter((l) => !l.next_follow_up || l.next_follow_up <= t).length;
    let list = rows;
    const st = String(req.query.status || '');
    if (st === 'DUE') list = open.filter((l) => !l.next_follow_up || l.next_follow_up <= t);
    else if (st === 'OPEN') list = open;
    else if (LEAD_STATUSES.includes(st)) list = rows.filter((l) => l.status === st);
    const text = String(req.query.q || '').trim().toLowerCase();
    if (text) {
      const digits = text.replace(/\D/g, '');
      list = list.filter((l) => l.name.toLowerCase().includes(text) || (l.email || '').toLowerCase().includes(text) || (digits.length >= 3 && normPhone(l.phone).includes(digits)));
    }
    const decided = counts.CONVERTED + counts.LOST;
    res.json({ leads: list.map(leadOut), counts, conversionRate: decided ? Math.round((counts.CONVERTED / decided) * 1000) / 10 : null, sources: LEAD_SOURCES, today: t });
  });

  r.post('/leads', writeLimit, can('leads.manage'), validate(z.object(leadFields)), async (req, res) => {
    const b = req.body;
    const ts = now();
    const lid = id('lead');
    // Already a member? Say so rather than start chasing a paying member.
    const member = await scoped(req, async (q) => (await q.q(
      `SELECT c.id, COALESCE(u.name, c.display_name) AS name, COALESCE(u.phone, c.phone) AS phone FROM clients c LEFT JOIN users u ON u.id = c.user_id
        WHERE c.org_id = ? AND COALESCE(u.phone, c.phone) IS NOT NULL`, [req.orgId]))
      .find((m0) => normPhone(m0.phone) && normPhone(m0.phone) === normPhone(b.phone)));
    if (member && !req.query.force) return res.status(409).json({ code: 'is_member', memberId: member.id, error: `${member.name} is already a member with this phone number.` });
    await write(req, async (tx) => {
      await tx.run(`INSERT INTO gym_leads (id, org_id, name, phone, email, source, interest, status, next_follow_up, notes, created_by, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, 'NEW', ?, ?, ?, ?, ?)`,
        [lid, req.orgId, b.name, b.phone, b.email || null, b.source, b.interest, b.nextFollowUp || today(req), b.notes, req.user.sub, ts, ts]);
      await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: 'lead.created', entityType: 'lead', entityId: lid, after: { name: b.name, source: b.source }, ip: req.ip });
    });
    const row = await scoped(req, (q) => q.q1('SELECT * FROM gym_leads WHERE id = ?', [lid]));
    res.status(201).json({ lead: leadOut(row) });
  });

  r.patch('/leads/:id', writeLimit, can('leads.manage'), validate(z.object({
    // A partial edit: no defaults and no null-ing transforms, so a field
    // that is not sent is left exactly as it was.
    name: leadFields.name.optional(),
    phone: leadFields.phone.optional(),
    email: z.string().trim().toLowerCase().max(160).optional().nullable()
      .refine((v) => !v || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v), 'Enter a valid email address'),
    source: z.enum(LEAD_SOURCES).optional(),
    interest: z.string().trim().max(120).optional().nullable(),
    nextFollowUp: dayStr.optional().nullable(),
    notes: z.string().trim().max(1000).optional().nullable(),
    status: z.enum(['NEW', 'CONTACTED', 'TRIAL', 'LOST']).optional(),
    lostReason: z.string().trim().max(200).optional().nullable(),
  })), async (req, res) => {
    const b = req.body;
    const out = await write(req, async (tx) => {
      const before = await tx.q1('SELECT * FROM gym_leads WHERE id = ? AND org_id = ?', [req.params.id, req.orgId]);
      if (!before) return { status: 404 };
      if (before.status === 'CONVERTED') return { status: 422, error: 'This enquiry already joined as a member.' };
      if (b.status === 'LOST' && !(b.lostReason || before.lost_reason)) return { status: 422, error: 'Say why the enquiry was lost.' };
      const v = (k, col) => (b[k] !== undefined ? (b[k] === '' ? null : b[k]) : before[col]);
      const status = b.status || before.status;
      await tx.run(`UPDATE gym_leads SET name = ?, phone = ?, email = ?, source = ?, interest = ?, status = ?, next_follow_up = ?, notes = ?, lost_reason = ?, updated_at = ?
                     WHERE id = ? AND org_id = ?`,
        [v('name', 'name'), v('phone', 'phone'), v('email', 'email'), v('source', 'source'), v('interest', 'interest'), status,
          status === 'LOST' ? null : v('nextFollowUp', 'next_follow_up'), v('notes', 'notes'), status === 'LOST' ? v('lostReason', 'lost_reason') : null, now(), before.id, req.orgId]);
      await audit(tx, { orgId: req.orgId, actor: actorOf(req), action: b.status && b.status !== before.status ? `lead.${b.status.toLowerCase()}` : 'lead.updated',
        entityType: 'lead', entityId: before.id, before: { status: before.status, nextFollowUp: before.next_follow_up }, after: { status, nextFollowUp: b.nextFollowUp ?? before.next_follow_up }, ip: req.ip });
      return { row: await tx.q1('SELECT * FROM gym_leads WHERE id = ?', [before.id]) };
    });
    if (out.status === 404) return res.status(404).json({ error: 'Enquiry not found' });
    if (out.status) return res.status(out.status).json({ error: out.error });
    res.json({ lead: leadOut(out.row) });
  });

  return r;
}
