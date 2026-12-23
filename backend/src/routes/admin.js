import { Router } from 'express';
import { requireAuth, requireRole, orgScope } from '../auth.js';
import { endGymMembership } from '../services/enterprise/gymExit.js';
import { z } from 'zod';
import { validate } from '../validate.js';
import { rateLimit } from '../rateLimit.js';
import { receiptManualPayment } from '../services/payments/receipts.js';
import { id, now } from '../ids.js';
import { dayKey, shiftDayKey, addDays, daysAgoIso } from '../utils/time.js';
import { track } from '../services/events.js';
import { liveCrowd } from '../services/access/liveCrowd.js';
import { transitionMembership, effectiveMembershipStatus } from '../services/enterprise/membershipLifecycle.js';
import { loadLedger, duesSummary, owesMoney } from '../services/manager/ledger.js';
import { toPaise, toRupees } from '../services/manager/memberships.js';
import { activationPolicyOf, insertDeskPayment, lockMemberPayments, membershipToPay, recordMembershipPayment } from '../services/manager/membershipPayments.js';
import { runReconciliationSweep, listReconciliationIssues, resolveReconciliationIssue } from '../services/payments/reconciliation.js';
import { initiateRefund, listRefunds } from '../services/payments/refunds.js';
import { requirePermission } from '../permissions.js';
import { createTicket, listTicketsForOrg, getTicket, listMessages, addMessage } from '../services/support/tickets.js';

/** Postgres returns COUNT()/SUM() as a bigint STRING. Every numeric
 *  comparison downstream needs a real number, not "40". */
const int = (v) => {
  if (v == null) return 0;
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/* The settings this endpoint actually applies. Partial updates are
   deliberate -- omitting a field leaves it unchanged -- but a field
   nobody recognises is a DIFFERENT thing, and it used to return
   {"ok":true} while discarding the value. A typo, a stale client, a
   renamed column: all reported "Saved" and saved nothing, which is the
   one outcome a settings screen must never produce (spec 42/47). */
export const SETTING_KEYS = new Set([
  'brand_name', 'tagline', 'crowd_capacity', 'crowd_enabled', 'workout_mode_default',
  // Gym Crowd Live. The three thresholds decide what "busy" means for
  // THIS gym; the two visibility flags decide how much of it members
  // see. Both are enforced server-side in services/crowdStatus.js --
  // a value the API sends is a value a member can read out of the
  // network tab, whatever the component renders.
  'crowd_threshold_quiet', 'crowd_threshold_moderate', 'crowd_threshold_busy',
  'crowd_show_exact_count', 'crowd_client_visible',
  'allow_substitute', 'allow_add_exercise', 'allow_edit_targets',
  'community_enabled', 'community_leaderboard_enabled',
  'contact_email', 'contact_phone', 'address', 'city', 'country',
  'logo_url', 'website', 'instagram_url', 'description',
  // Returned by GET and echoed back by clients that send the whole
  // object; accepted and ignored rather than refused, because rejecting
  // a field we ourselves handed them would be our bug, not theirs.
  'org_id', 'updated_at',
  // Read-only here on purpose: these live on the same row but are owned
  // by PUT /attendance/policy, which validates them properly and writes
  // an audit trail. GET hands them out, so they must be accepted;
  // changing them from this endpoint would bypass that.
  'attendance_mode', 'attendance_grace_min', 'attendance_require_qr',
  // Same rule for the access-control and opening-hours columns, owned by
  // PUT /access/settings. They were missing here, so once those columns
  // existed every "Save gym settings" (which sends back the whole object
  // GET gave it) was refused with a 422 and nothing saved.
  'crowd_trainer_visible', 'crowd_open_time', 'crowd_close_time',
  'access_auto_close_hours', 'access_grace_days', 'access_sync_enabled',
  // And for the gym's own look, owned by PUT /api/branding (which checks
  // the colours are real colours and the logo is a real image). GET below
  // leaves the logo itself out -- it is an image, not a setting.
  'brand_primary', 'brand_secondary', 'brand_logo', 'brand_updated_at',
]);

export default function adminRoutes(db) {
  const r = Router();
  r.use(requireAuth, requireRole('GYM_OWNER', 'SUPER_ADMIN'), orgScope);

  // subscriptions/payments/attendance all take a client_id straight from the
  // request body (not the URL, so resolveClient's usual path-param flow
  // doesn't apply) and, unlike every other client_id-bearing write route in
  // this codebase, were never checking it belongs to the authenticated org
  // before using it — an owner in one org could hand-craft a client_id
  // belonging to a DIFFERENT org and the INSERT would silently attach a
  // subscription/payment/attendance row to it. Client ids are unguessable
  // random strings (see ids.js), so this was low practical exploitability,
  // not a live incident — but it's exactly the tenant-isolation gap this
  // audit exists to close, and every other write route in the app already
  // enforces it. Real behavior for every legitimate caller is unchanged:
  // the frontend only ever sends client ids from this org's own client list.
  // Returns the client row if it belongs to this org, else writes a 404
  // and returns null (mirrors resolveClient's not-found shape in auth.js).
  async function requireOrgClient(req, res, clientId) {
    const client = await db.q1('SELECT * FROM clients WHERE id = ? AND org_id = ?', [clientId, req.orgId]);
    if (!client) { res.status(404).json({ error: 'Client not found' }); return null; }
    return client;
  }

  const safeParse = (json) => { try { return JSON.parse(json || 'null'); } catch { return null; } };

  r.get('/overview', async (req, res) => {
    const orgId = req.orgId;
    const clients = await db.q('SELECT * FROM clients WHERE org_id = ?', [orgId]);
    /* The GYM's today. dayKey() with no timezone falls back to the
       configured default (Asia/Kolkata), so every gym outside it saw
       another country's date on its own dashboard -- "attendance today"
       counted a day that had not started, or had already ended, for the
       building the owner was standing in. Line ~331 in this same file
       already does it correctly; this one was missed. */
    const today = dayKey(new Date(), req.tz);
    const monthStart = today.slice(0, 7) + '-01';
    // First day of the month 5 months back -- e.g. today in 2026-09 -> 2026-04-01.
    // Widened from `monthStart` alone: a real bug, found live while auditing
    // this route -- `payments` used to be fetched ONLY from `monthStart`
    // onward, then the loop below tried to build a "last 6 months" trend by
    // filtering THAT SAME month-scoped array. Every month except the
    // current one could only ever match zero rows, so the Business
    // dashboard's "Revenue · 6 months" chart silently showed 0 for the 5
    // prior months regardless of actual payment history -- and, worse,
    // fell into the "No revenue recorded yet" empty state whenever the
    // CURRENT month happened to have no payments yet, even for a gym with
    // a real revenue history. Fixing the query window is the actual fix;
    // `monthlyRevenue` below is now filtered back down to just this month
    // from the wider set, so it keeps reporting exactly what it did before.
    const trendStart = (() => { const d = new Date(); d.setUTCDate(1); d.setUTCMonth(d.getUTCMonth() - 5); return d.toISOString().slice(0, 10); })();

    const [payments, subs, renewalsDue, ledger, attendance, packages, activeSubs] = await Promise.all([
      /* Selected `amount, paid_at` only, so the payments table on the
         business page could show a date and a figure and nothing else --
         no member name, which is the first thing an owner wants from a
         payments list, and no status, which the UI then hard-coded to a
         green "PAID" chip on every row regardless of what the row
         actually said. Both columns exist; they were simply not asked
         for. The name comes from a join because payments store client_id
         and nothing human-readable. */
      db.q(`SELECT p.id, p.amount, p.paid_at, p.status, p.method, p.client_id,
                   COALESCE(u.name, c.display_name) AS client_name
              FROM payments p
              LEFT JOIN clients c ON c.id = p.client_id
              LEFT JOIN users u ON u.id = c.user_id
             WHERE p.org_id = ? AND p.paid_at >= ?
             ORDER BY p.paid_at`, [orgId, trendStart]),
      db.q(`SELECT * FROM subscriptions WHERE org_id = ?`, [orgId]),
      /* RENEWALS DUE HAD NO LOWER BOUND. `renewal_date <= +30d` counts
         every subscription whose renewal date has already PASSED, and
         nothing in this app expires one, so the lapsed rows never leave
         the set: this gym was shown "Renewals due 23" when exactly 2
         fall in the next month. A renewal you can still act on is one
         that has not happened yet. Same definition as gymPulse's
         expiringSoon, deliberately -- two screens disagreeing about the
         same number is worse than either being wrong alone. */
      db.q(`SELECT COUNT(*) AS n FROM subscriptions
             WHERE org_id = ? AND status = 'active'
               AND renewal_date IS NOT NULL AND renewal_date >= ? AND renewal_date <= ?`,
      // Upper bound stepped on the same calendar as `today`, so the
      // window is 30 of the gym's days rather than 30 of UTC's.
      [orgId, today, shiftDayKey(today, 30)]),
      /* Who owes money: the price of each membership less what was paid on
         it, the same ledger Home and the Manager Portal read -- not a
         count of rows whose payment_status label says so. */
      loadLedger(db, orgId, { tz: req.tz, today }),
      /* `present` was never filtered, so a member explicitly marked
         ABSENT counted towards "attendance today". The column exists
         precisely to record that they did not come. */
      db.q('SELECT COUNT(*) AS n FROM attendance WHERE org_id = ? AND date = ? AND present = 1', [orgId, today]),
      db.q('SELECT * FROM packages WHERE org_id = ?', [orgId]),
      db.q(`SELECT s.*, COALESCE(u.name, c.display_name) AS client_name FROM subscriptions s
             JOIN clients c ON c.id = s.client_id
             LEFT JOIN users u ON u.id = c.user_id
            WHERE s.org_id = ? ORDER BY s.end_date DESC LIMIT 50`, [orgId])
    ]);

    // `payments` now spans the full 6-month trend window (see trendStart
    // above) -- monthlyRevenue must filter back down to just the CURRENT
    // month itself, or it would silently start summing the whole window.
    const monthlyRevenue = payments.filter(p => (p.paid_at || '').slice(0, 7) === monthStart.slice(0, 7))
      .reduce((s, p) => s + Number(p.amount), 0);
    // revenue trend: last 6 months by payment month
    const trend = [];
    for (let i = 5; i >= 0; i--) {
      const d = new Date(); d.setUTCMonth(d.getUTCMonth() - i);
      const key = d.toISOString().slice(0, 7);
      const total = payments.filter(p => (p.paid_at || '').slice(0, 7) === key).reduce((s, p) => s + Number(p.amount), 0);
      trend.push({ month: key, total });
    }

    res.json({
      activeMembers: clients.filter(c => c.status !== 'INACTIVE').length,
      totalMembers: clients.length,
      monthlyRevenue,
      renewalsThisMonth: Number(renewalsDue[0]?.n || 0),
      overdue: duesSummary(ledger.rows).count,
      attendanceToday: Number(attendance[0]?.n || 0),
      revenueTrend: trend,
      packages,
      activeSubscriptions: activeSubs,
      recentPayments: payments.slice(-8).reverse()
    });
  });

  r.get('/packages', async (req, res) => {
    res.json({ packages: await db.q('SELECT * FROM packages WHERE org_id = ?', [req.orgId]) });
  });

  r.post('/packages', validate(z.object({
    name: z.string().min(1).max(80),
    amount: z.number().positive(),
    currency: z.string().default('INR'),
    period_days: z.number().int().min(1).default(30),
    features: z.string().max(500).optional()
  })), async (req, res) => {
    const b = req.body;
    const pId = id('pkg');
    await db.run(
      `INSERT INTO packages (id, org_id, name, amount, currency, period_days, features)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [pId, req.orgId, b.name, b.amount, b.currency, b.period_days, b.features || null]);
    res.status(201).json({ id: pId });
  });

  r.post('/subscriptions', validate(z.object({
    client_id: z.string().min(1),
    package_id: z.string().min(1),
    start_date: z.string().optional()
  })), async (req, res) => {
    const client = await requireOrgClient(req, res, req.body.client_id);
    if (!client) return;
    const pkg = await db.q1('SELECT * FROM packages WHERE id = ? AND org_id = ?', [req.body.package_id, req.orgId]);
    if (!pkg) return res.status(404).json({ error: 'Package not found' });
    const start = req.body.start_date || dayKey(new Date(), req.tz);
    const end = addDays(new Date(start + 'T00:00:00Z'), pkg.period_days).toISOString().slice(0, 10);
    const subId = id('sub');
    const payId = id('pay');
    // Was two sequential db.run() calls: a failure on the second insert left
    // an 'active, paid' subscription committed with no matching payment
    // row -- a real bookkeeping gap for a money-related flow. Same db.tx()
    // pattern already used in clients.js's client-creation route for the
    // identical class of bug (a users row committed with no clients row).
    await db.tx(async (tx) => {
      // /admin/members' own query assumes at most one active subscription
      // per client (`LEFT JOIN subscriptions s ON s.client_id = c.id AND
      // s.status = 'active'`) -- without this, creating a subscription for
      // a client who already has one active produces TWO matching rows,
      // and that LEFT JOIN returns one output row per match: the client
      // silently appears TWICE in the Members table. Retiring any prior
      // active subscription first (same idea as membershipLifecycle.js's
      // CANCELLED terminal state) keeps that invariant true instead of
      // relying on every caller to never violate it.
      await tx.run(
        `UPDATE subscriptions SET status = 'cancelled', lifecycle_status = 'CANCELLED' WHERE client_id = ? AND status = 'active'`,
        [req.body.client_id]);
      // lifecycle_status: was omitted here -- enrollment.js's own
      // subscription-INSERT (the other place a subscription gets created)
      // sets it to 'ACTIVE' on creation; this route never did, so a
      // subscription created via "+ New subscription" stayed NULL until
      // init-db.js's startup backfill next ran (guarded by `WHERE
      // lifecycle_status IS NULL`, so it never fires between restarts) --
      // in a production server that's up for days, `MembershipActions` in
      // Business.jsx has no Suspend/Resume/Cancel button for that row the
      // whole time, since it only matches lifecycle_status 'ACTIVE' /
      // 'SUSPENDED' / 'PAUSED', never NULL.
      await tx.run(
        `INSERT INTO subscriptions (id, org_id, client_id, package_id, plan_name, amount, currency, start_date, end_date, renewal_date, status, payment_status, lifecycle_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', 'paid', 'ACTIVE')`,
        [subId, req.orgId, req.body.client_id, pkg.id, pkg.name, pkg.amount, pkg.currency, start, end, end]);
      await tx.run(
        `INSERT INTO payments (id, org_id, client_id, subscription_id, amount, currency, method, status, paid_at)
         VALUES (?, ?, ?, ?, ?, ?, 'cash', 'paid', ?)`,
        [payId, req.orgId, req.body.client_id, subId, pkg.amount, pkg.currency, now()]);
    });
    // Best-effort, after the money is booked: a receipt failing to issue
    // must never undo the membership. The receipt route issues it on
    // first download if this did not.
    const payment = await db.q1('SELECT * FROM payments WHERE id = ?', [payId]);
    await receiptManualPayment(db, payment).catch(() => {});
    await track(db, { orgId: req.orgId, userId: req.user.sub, type: 'subscription_renewed', data: { subscriptionId: subId, amount: pkg.amount } });
    res.status(201).json({ id: subId, paymentId: payId });
  });

  r.post('/payments', validate(z.object({
    client_id: z.string().min(1),
    amount: z.number().positive(),
    method: z.string().max(30).default('cash'),
    subscription_id: z.string().optional(),
    // The day it was paid, which the owner may be entering after the
    // fact; today when left out. Never in the future.
    paid_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
    // A UPI transaction id, a cheque number: printed on the receipt.
    reference: z.string().trim().max(60).optional(),
  })), async (req, res) => {
    const client = await requireOrgClient(req, res, req.body.client_id);
    if (!client) return;
    const b = req.body;
    const today = dayKey(new Date(), req.tz); // the gym's today, not UTC's
    if (b.paid_on && b.paid_on > today) return res.status(422).json({ error: 'A payment cannot be dated in the future.' });
    const paidAt = b.paid_on && b.paid_on !== today ? `${b.paid_on}T12:00:00.000Z` : now();
    const amountPaise = toPaise(b.amount);
    if (amountPaise <= 0) return res.status(422).json({ error: 'Enter an amount greater than zero.' });
    const activationPolicy = await activationPolicyOf(db, req.orgId);
    const entry = {
      orgId: req.orgId, clientId: client.id, method: b.method, paidAt, reference: b.reference || null,
      actor: { id: req.user.sub, role: req.user.role }, ip: req.ip,
    };

    // One transaction, one payment per member at a time: everything below
    // reads what has been recorded so far and then adds to it.
    const out = await db.tx(async (tx) => {
      await lockMemberPayments(tx, client.id);

      /* A DOUBLE-CLICK MUST NOT BOOK THE MONEY TWICE.
       *
       * Two identical concurrent POSTs both returned 201 and wrote two
       * payment rows -- so a double tap, or a retry after a connection
       * blip, silently recorded a member as having paid twice. That is
       * wrong in the direction that inflates revenue and clears a debt
       * nobody settled, and it is the exact case spec 47 names.
       *
       * The guard is a short window rather than a client-supplied
       * idempotency key: this is a human filling in a form, and the real
       * failure is the same hand hitting the same button twice within a
       * couple of seconds. A member genuinely paying the identical amount
       * twice inside 60 seconds is not a thing that happens at a gym
       * counter -- and if it ever did, the second one is a minute away.
       *
       * REPORTED, NOT SWALLOWED. A silent 201 would tell the owner it
       * saved when it deliberately did not; they need to know the first
       * one landed. */
      const since = new Date(Date.now() - 60_000).toISOString();
      // When it was RECORDED, not the date typed in: an owner entering last
      // week's payment twice in a row is the same double tap. (Rows from
      // before created_at was kept go by their receipt order, and older
      // ones still by paid_at.)
      const dupe = await tx.q1(
        `SELECT p.id, p.paid_at FROM payments p
           LEFT JOIN payment_orders o ON o.id = p.external_ref AND o.provider = 'manual'
          WHERE p.org_id = ? AND p.client_id = ? AND p.amount = ? AND p.status = 'paid'
            AND (p.created_at >= ? OR o.created_at >= ? OR p.paid_at >= ?)
          ORDER BY p.paid_at DESC`,
        [req.orgId, client.id, toRupees(amountPaise), since, since, since]);
      if (dupe) {
        return {
          status: 409, existingPaymentId: dupe.id,
          error: 'An identical payment for this member was recorded moments ago. '
               + 'If this is a second, separate payment, try again in a minute.',
        };
      }

      // Which membership this is for comes from what is owed, not from
      // payment_status: a cancelled or settled one can still say pending,
      // and one that says failed (or paid) can still be owed.
      let subscriptionId = b.subscription_id || null;
      if (!subscriptionId) {
        const ledger = await loadLedger(tx, req.orgId, { tz: req.tz, today, clientIds: [client.id] });
        const pick = membershipToPay(ledger.rows[0], amountPaise);
        if (!pick.ok) return { status: 422, error: pick.error };
        subscriptionId = pick.membership?.id || null;
      }
      if (subscriptionId) return recordMembershipPayment(tx, { ...entry, subscriptionId, amount: b.amount, activationPolicy });
      // They owe nothing: a day pass, a locker, personal training. It is
      // income with a receipt, and belongs to no membership.
      return { status: 201, payId: await insertDeskPayment(tx, { ...entry, amountPaise }) };
    }, { orgId: req.orgId });
    if (out.status !== 201) {
      return res.status(out.status).json({ error: out.error, ...(out.existingPaymentId ? { existingPaymentId: out.existingPaymentId } : null) });
    }
    const payment = await db.q1('SELECT * FROM payments WHERE id = ?', [out.payId]);
    const receipt = await receiptManualPayment(db, payment, { reference: b.reference || null }).catch(() => null);
    res.status(201).json({ ok: true, paymentId: out.payId, receipt: receipt ? { number: receipt.invoice_number } : null });
  });

  /* MEMBER CHECK-INS for one of the gym's days: EVERY member, with their
     mark if they have one. It used to return only members who already had
     a row that day, so on a new day the list was empty and there was nobody
     to mark -- the card could display attendance but never take it. And
     "today" was UTC's day, not the gym's. */
  const DAY = /^\d{4}-\d{2}-\d{2}$/;
  r.get('/attendance', async (req, res) => {
    const today = dayKey(new Date(), req.tz);
    const d = DAY.test(String(req.query.date || '')) ? req.query.date : today;
    const rows = await db.q(
      `SELECT c.id AS client_id, COALESCE(u.name, c.display_name) AS client_name, a.id, a.present, a.date
         FROM clients c
         LEFT JOIN users u ON u.id = c.user_id
         LEFT JOIN attendance a ON a.client_id = c.id AND a.org_id = c.org_id AND a.date = ?
        WHERE c.org_id = ?
        ORDER BY COALESCE(u.name, c.display_name)`, [d, req.orgId]);
    res.json({
      date: d,
      attendance: rows.map((r) => ({ ...r, present: r.present == null ? null : Number(r.present) === 1, marked: r.present != null })),
    });
  });

  r.post('/attendance', validate(z.object({
    client_id: z.string().min(1),
    present: z.boolean().default(true),
    // The day being marked. It was always today (and UTC's today), so
    // correcting yesterday from the date picker silently changed TODAY.
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  })), async (req, res) => {
    const client = await requireOrgClient(req, res, req.body.client_id);
    if (!client) return;
    const today = dayKey(new Date(), req.tz);
    if (req.body.date && req.body.date > today) return res.status(422).json({ error: 'You cannot mark attendance for a future day.' });
    const d = req.body.date || today;
    const existing = await db.q1('SELECT id FROM attendance WHERE org_id = ? AND client_id = ? AND date = ?',
      [req.orgId, req.body.client_id, d]);
    if (existing) {
      await db.run('UPDATE attendance SET present = ? WHERE id = ?', [req.body.present ? 1 : 0, existing.id]);
    } else {
      await db.run('INSERT INTO attendance (id, org_id, client_id, date, present) VALUES (?, ?, ?, ?, ?)',
        [id('att'), req.orgId, req.body.client_id, d, req.body.present ? 1 : 0]);
    }
    res.status(201).json({ ok: true });
  });

  /* ---- ANALYTICS ----
     The business page had exactly one chart -- revenue by month -- and
     no way to answer why it moved. Revenue is an OUTPUT; an owner
     deciding anything needs the inputs underneath it: how many people
     joined, how many left, and whether the gym is actually being used.

     Every series below comes from a real column. There is deliberately
     no LTV, no forecast and no projected churn: this schema records
     joins, subscription states, payments and attendance, and inventing a
     number on top of that would be the one thing an owner might
     genuinely plan around.

     `months` is clamped rather than trusted -- an unbounded window here
     is an easy way to make the server scan an entire payments table. */
  r.get('/analytics', async (req, res) => {
    const orgId = req.orgId;
    const months = Math.max(3, Math.min(24, Number(req.query.months) || 6));

    const startDate = (() => {
      const d = new Date();
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() - (months - 1));
      return d.toISOString().slice(0, 10);
    })();

    const [clients, payments, subs, attendance] = await Promise.all([
      db.q('SELECT id, created_at, status FROM clients WHERE org_id = ?', [orgId]),
      db.q('SELECT amount, paid_at FROM payments WHERE org_id = ? AND paid_at >= ?', [orgId, startDate]),
      db.q('SELECT client_id, status, start_date, end_date FROM subscriptions WHERE org_id = ?', [orgId]),
      db.q('SELECT date, present FROM attendance WHERE org_id = ? AND date >= ?', [orgId, startDate]),
    ]);

    // The month buckets, oldest first, built from the calendar rather
    // than from whatever months happen to have data -- a month with no
    // revenue is a zero on the chart, not a missing point, and those
    // are very different stories.
    const today = dayKey(new Date(), req.tz);

    /* WHAT COUNTS AS A DEPARTURE.
     *
     * This asked for status 'expired' or 'cancelled' -- and nothing in
     * this app ever sets either. Subscriptions stay 'active' forever, so
     * `left` was structurally always 0, and CHURN with it: this gym was
     * shown "0% churn" while 21 of its 25 memberships had already run
     * out. A metric that cannot produce a non-zero answer is worse than
     * no metric, because it reads as good news (spec 30: do not call
     * something churn unless the calculation is defined).
     *
     * A subscription is a departure when its end date has PASSED and the
     * client did not take out another one that runs later. That second
     * clause is what keeps renewals out: someone on their fourth
     * quarterly plan has three expired rows behind them and has not left
     * at all. An explicit cancellation counts whatever the dates say.
     *
     * An end date in the FUTURE is a renewal date, not a departure --
     * which is what the original comment correctly said; the bug was
     * only in believing the status column alongside it. */
    const latestEndByClient = new Map();
    for (const sb of subs) {
      if (!sb.end_date) continue;
      const best = latestEndByClient.get(sb.client_id);
      if (!best || sb.end_date > best) latestEndByClient.set(sb.client_id, sb.end_date);
    }
    const departed = (sb) => {
      if (sb.status === 'cancelled') return true;
      if (!sb.end_date || sb.end_date >= today) return false;
      // Superseded by a later plan for the same client => a renewal.
      return latestEndByClient.get(sb.client_id) === sb.end_date;
    };

    const buckets = [];
    for (let i = months - 1; i >= 0; i--) {
      const d = new Date();
      d.setUTCDate(1);
      d.setUTCMonth(d.getUTCMonth() - i);
      buckets.push(d.toISOString().slice(0, 7));
    }
    const inMonth = (value, key) => String(value || '').slice(0, 7) === key;

    const series = buckets.map((key) => {
      const joined = clients.filter((c) => inMonth(c.created_at, key)).length;
      const left = subs.filter((sb) => inMonth(sb.end_date, key) && departed(sb)).length;
      const revenue = payments.filter((p) => inMonth(p.paid_at, key))
        .reduce((n, p) => n + Number(p.amount || 0), 0);
      const visits = attendance.filter((a) => inMonth(a.date, key) && int(a.present) === 1).length;
      return { month: key, joined, left, net: joined - left, revenue: Math.round(revenue), visits };
    });

    const totals = series.reduce((acc, m) => ({
      joined: acc.joined + m.joined,
      left: acc.left + m.left,
      revenue: acc.revenue + m.revenue,
      visits: acc.visits + m.visits,
    }), { joined: 0, left: 0, revenue: 0, visits: 0 });

    /* Churn over the window: departures measured against the members who
       were there to leave. Reported as null rather than 0 when there was
       nobody on the books -- 0% churn on an empty gym is a meaningless
       number that reads like an achievement. */
    const activeNow = clients.filter((c) => c.status !== 'INACTIVE').length;
    const exposed = activeNow + totals.left;
    const churnPct = exposed > 0 ? Math.round((totals.left / exposed) * 1000) / 10 : null;

    res.json({
      months,
      series,
      totals,
      churnPct,
      activeMembers: activeNow,
      totalMembers: clients.length,
      // Stated explicitly so the page can say "no data yet" instead of
      // drawing a flat line along zero and implying the gym is dead.
      hasRevenue: totals.revenue > 0,
      hasAttendance: totals.visits > 0,
    });
  });

  /* ---- STAFF ----
     The owner had no way to see their own trainers at all: no list, no
     load, no capacity. "Who can take another client" and "who is
     carrying forty of them" are the two questions that decide every
     assignment, and both were answerable only by opening clients one at
     a time and reading the trainer field.

     Counts are computed in SQL rather than by pulling every client into
     JS -- a gym with 400 members should not ship 400 rows to answer
     "how many each". */
  r.get('/trainers', async (req, res) => {
    const rows = await db.q(
      `SELECT t.user_id, t.specialization, t.bio, t.max_clients,
              u.name, u.email, u.avatar, u.active, u.created_at,
              (SELECT COUNT(*) FROM clients c
                WHERE c.trainer_id = t.user_id AND c.org_id = t.org_id) AS client_count,
              (SELECT COUNT(*) FROM clients c
                WHERE c.trainer_id = t.user_id AND c.org_id = t.org_id
                  AND c.status <> 'INACTIVE') AS active_client_count
         FROM trainers t
         JOIN users u ON u.id = t.user_id
        WHERE t.org_id = ?
        ORDER BY u.name`, [req.orgId]);

    /* HOW THE ROSTER IS ACTUALLY DOING, and whether the coach turned up.
     *
     * This screen could say how many clients each trainer HAS and nothing
     * about how those clients are faring or whether the trainer has been
     * in this week -- so "who needs a conversation?", the question an
     * owner opens this page to answer, had no data behind it. Both
     * already exist: client status is evaluated everywhere else in the
     * product, and trainer_attendance has been recording days all along.
     *
     * Two grouped queries for the whole roster, not one per trainer. */
    const since = daysAgoIso(7);
    const [outcomes, attended] = await Promise.all([
      db.q(`SELECT trainer_id,
                   SUM(CASE WHEN status = 'AT_RISK' THEN 1 ELSE 0 END) AS at_risk,
                   SUM(CASE WHEN status = 'INACTIVE' THEN 1 ELSE 0 END) AS inactive
              FROM clients
             WHERE org_id = ? AND trainer_id IS NOT NULL
             GROUP BY trainer_id`, [req.orgId]),
      db.q(`SELECT trainer_id, COUNT(*) AS n
              FROM trainer_attendance
             WHERE org_id = ? AND date >= ? AND check_in IS NOT NULL
             GROUP BY trainer_id`, [req.orgId, since]).catch(() => []),
    ]);
    const outcomeBy = new Map(outcomes.map((o) => [o.trainer_id, o]));
    const attendedBy = new Map(attended.map((a) => [a.trainer_id, int(a.n)]));

    // Postgres returns COUNT() as a bigint STRING; left raw, every
    // capacity comparison below would be a string compare ("9" > "40").
    const trainers = rows.map((t) => {
      const clients = int(t.client_count);
      const active = int(t.active_client_count);
      const max = int(t.max_clients) || 0;
      return {
        id: t.user_id,
        name: t.name,
        email: t.email,
        avatar: t.avatar || null,
        active: int(t.active) === 1,
        specialization: t.specialization || null,
        bio: t.bio || null,
        maxClients: max,
        clientCount: clients,
        activeClientCount: active,
        // A capacity with no ceiling set is unknown, not 0% full. Null
        // renders as "no limit set" rather than as a full green ring.
        loadPct: max > 0 ? Math.round((active / max) * 100) : null,
        atRiskClients: int(outcomeBy.get(t.user_id)?.at_risk),
        inactiveClients: int(outcomeBy.get(t.user_id)?.inactive),
        // Days checked in over the last 7. Zero is a real answer here --
        // it means they have not been in, which is the point.
        daysInLast7: attendedBy.get(t.user_id) || 0,
        createdAt: t.created_at,
      };
    });

    res.json({
      trainers,
      // Unassigned clients are the actionable number on this screen:
      // nobody is looking after them.
      unassigned: int((await db.q1(
        `SELECT COUNT(*) AS n FROM clients
          WHERE org_id = ? AND (trainer_id IS NULL OR trainer_id NOT IN
                (SELECT user_id FROM trainers WHERE org_id = ?))`,
        [req.orgId, req.orgId]))?.n),
    });
  });

  r.get('/members', async (req, res) => {
    const [rows, ledger] = await Promise.all([db.q(
      `SELECT c.id, COALESCE(u.name, c.display_name) AS name, c.status, c.goal, c.current_weight, s.id AS subscription_id, s.plan_name, s.amount AS plan_amount, s.start_date, s.end_date, s.payment_status, s.lifecycle_status
         FROM clients c
         LEFT JOIN users u ON u.id = c.user_id
         LEFT JOIN subscriptions s ON s.id = (
             -- The member's CURRENT subscription: active if they have one,
             -- otherwise the latest (an overdue one is exactly the member
             -- an owner needs to see, and joining on status = 'active'
             -- dropped them from this list as "no plan").
             SELECT s2.id FROM subscriptions s2 WHERE s2.client_id = c.id
              ORDER BY CASE WHEN s2.status = 'active' THEN 0 ELSE 1 END, s2.start_date DESC, s2.id DESC LIMIT 1)
        WHERE c.org_id = ? ORDER BY COALESCE(u.name, c.display_name)`, [req.orgId]),
    loadLedger(db, req.orgId, { tz: req.tz, today: dayKey(new Date(), req.tz) })]);
    // Money comes from the ledger, across ALL of a member's memberships:
    // the label on the one shown here can say pending after it was paid.
    const moneyOf = new Map(ledger.rows.map((m) => [m.id, { outstanding: m.outstanding, owes: owesMoney(m) }]));
    /* Same derivation the client's own membership card uses. Without it
       the owner's roster and the member's own screen disagree about the
       same subscription -- the roster saying ACTIVE while the member is
       told they have expired. */
    res.json({
      members: rows.map((m) => ({
        ...m, ...moneyOf.get(m.id),
        ...(m.subscription_id ? { lifecycle_status: effectiveMembershipStatus(m, { tz: req.tz }) } : null),
      })),
    });
  });

  // ---- spreadsheet exports (members, payments) ----
  // What every gym owner eventually asks for: the roster and the money in
  // a file their accountant can open. Owner-only, like this whole router.
  //
  // Each cell is quoted and escaped, and one that starts with = + - @ (or
  // a tab/CR) is prefixed with ' -- a member who names themselves
  // =HYPERLINK(...) must not get a formula run on the owner's machine
  // when the file opens in Excel. The BOM makes Excel read UTF-8, so
  // names in any script and the rupee sign survive.
  const csvCell = (v) => {
    if (v == null) return '';
    let s = String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const sendCsv = (res, name, header, rows) => {
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${name}"`);
    res.send('﻿' + [header, ...rows].map((r) => r.map(csvCell).join(',')).join('\r\n') + '\r\n');
  };
  const exportLimit = rateLimit({ windowMs: 60_000, max: 10, keyFn: (req) => req.user?.sub || 'anon' });

  r.get('/export/members.csv', exportLimit, async (req, res) => {
    const rows = await db.q(
      `SELECT COALESCE(u.name, c.display_name) AS name, COALESCE(u.email, c.email) AS email, COALESCE(u.phone, c.phone) AS phone, c.goal, c.status, c.created_at, tu.name AS trainer_name,
              s.id AS subscription_id, s.plan_name, s.start_date, s.end_date, s.payment_status, s.lifecycle_status
         FROM clients c
         LEFT JOIN users u ON u.id = c.user_id
         LEFT JOIN users tu ON tu.id = c.trainer_id
         LEFT JOIN subscriptions s ON s.id = (
             -- The member's CURRENT subscription: active if they have one,
             -- otherwise the latest (an overdue one is exactly the member
             -- an owner needs to see, and joining on status = 'active'
             -- dropped them from this list as "no plan").
             SELECT s2.id FROM subscriptions s2 WHERE s2.client_id = c.id
              ORDER BY CASE WHEN s2.status = 'active' THEN 0 ELSE 1 END, s2.start_date DESC, s2.id DESC LIMIT 1)
        WHERE c.org_id = ? ORDER BY COALESCE(u.name, c.display_name)`, [req.orgId]);
    sendCsv(res, `members-${dayKey(new Date(), req.tz)}.csv`,
      ['Name', 'Email', 'Phone', 'Goal', 'Coaching status', 'Trainer', 'Joined', 'Plan', 'Plan start', 'Plan end', 'Payment', 'Membership'],
      rows.map((m) => [
        m.name, m.email, m.phone, m.goal, m.status, m.trainer_name, String(m.created_at || '').slice(0, 10),
        m.plan_name, m.start_date, m.end_date, m.payment_status,
        m.subscription_id ? effectiveMembershipStatus(m, { tz: req.tz }) : 'No membership',
      ]));
  });

  r.get('/export/payments.csv', exportLimit, async (req, res) => {
    const day = /^\d{4}-\d{2}-\d{2}$/;
    const from = day.test(req.query.from || '') ? req.query.from : null;
    const to = day.test(req.query.to || '') ? req.query.to : null;
    const conds = ['p.org_id = ?'];
    const params = [req.orgId];
    if (from) { conds.push('p.paid_at >= ?'); params.push(from); }
    if (to) { conds.push('p.paid_at < ?'); params.push(`${to}T23:59:59.999Z`); }
    const rows = await db.q(
      `SELECT p.paid_at, p.amount, p.currency, p.method, p.status, p.external_ref, COALESCE(u.name, c.display_name) AS name, COALESCE(u.email, c.email) AS email
         FROM payments p
         LEFT JOIN clients c ON c.id = p.client_id
         LEFT JOIN users u ON u.id = c.user_id
        WHERE ${conds.join(' AND ')} ORDER BY p.paid_at DESC`, params);
    sendCsv(res, `payments-${from || 'all'}${to ? `-to-${to}` : ''}.csv`,
      ['Date', 'Member', 'Email', 'Amount', 'Currency', 'Method', 'Status', 'Reference'],
      rows.map((p) => [
        String(p.paid_at || '').slice(0, 10), p.name || 'Unknown member', p.email, Number(p.amount) || 0,
        p.currency || 'INR', p.method, p.status, p.external_ref,
      ]));
  });

  // ---- membership lifecycle actions (suspend / resume / cancel) ----
  // "Dangerous actions require confirmation" (spec) is a frontend
  // concern; the backend's own guard is transitionMembership's explicit
  // state graph -- an invalid jump (e.g. cancel -> resume) is rejected
  // outright, never silently applied.
  const membershipActionLimit = rateLimit({ windowMs: 60_000, max: 30, keyFn: (req) => req.user?.sub || 'anon' });
  const MEMBERSHIP_ACTIONS = { suspend: 'SUSPENDED', resume: 'ACTIVE', pause: 'PAUSED', cancel: 'CANCELLED' };
  r.post('/members/:clientId/membership/:action', membershipActionLimit, validate(z.object({ reason: z.string().max(500).optional() })), async (req, res) => {
    const toStatus = MEMBERSHIP_ACTIONS[req.params.action];
    if (!toStatus) return res.status(400).json({ error: 'Unknown membership action' });
    const client = await requireOrgClient(req, res, req.params.clientId);
    if (!client) return;
    // `ORDER BY end_date DESC` alone picks whichever subscription happens
    // to expire furthest in the future -- for a client with an old
    // CANCELLED row and a new ACTIVE one on the same period length (same
    // end_date), that's a tie with no tiebreaker, and even without a tie
    // a longer-period cancelled plan could out-rank a shorter active one.
    // Found live: right after fixing POST /subscriptions to retire a
    // client's prior active subscription (a few lines up) instead of
    // leaving both rows around, suspend/resume on the NEW subscription
    // started failing with "invalid_transition, from: CANCELLED" -- this
    // was operating on the OLD, just-cancelled row. Preferring an
    // active/non-terminal row first, before falling back to recency, is
    // what every caller of this endpoint actually means by "this
    // client's membership".
    const subscription = await db.q1(
      `SELECT * FROM subscriptions WHERE client_id = ?
        ORDER BY CASE WHEN lifecycle_status IN ('CANCELLED','EXPIRED','REFUNDED','TRANSFERRED') OR status IN ('cancelled','expired') THEN 1 ELSE 0 END,
                 end_date DESC LIMIT 1`,
      [client.id]);
    if (!subscription) return res.status(404).json({ error: 'No membership found for this client' });
    const result = await transitionMembership(db, {
      subscriptionId: subscription.id, orgId: req.orgId, toStatus, reason: req.body.reason || null, changedBy: req.user.sub,
    });
    if (!result.ok) {
      const code = result.reason === 'not_found' ? 404 : 409;
      return res.status(code).json({ error: result.reason, from: result.from, to: result.to });
    }
    res.json({ ok: true, subscription: result.subscription });
  });

  /* REVOKE — end someone's membership of THIS gym.
   *
   * Distinct from cancelling a subscription, which stops the billing but
   * leaves them a member. This ends the relationship: they stop being
   * this gym's client and go back to using the app on their own.
   *
   * What it deliberately does NOT do is delete anything of theirs. Their
   * workouts, meals, measurements and records are their own record of
   * their training, and a gym ending a membership is not grounds for
   * taking it away -- see services/enterprise/gymExit.js. Payments and
   * completed sessions stay attached to this gym, because they happened
   * here and the gym's own books have to keep showing them.
   */
  r.post('/members/:clientId/revoke', membershipActionLimit,
    validate(z.object({ reason: z.string().max(500).optional() })), async (req, res) => {
      const client = await requireOrgClient(req, res, req.params.clientId);
      if (!client) return;
      const result = await endGymMembership(db, {
        clientId: client.id,
        reason: 'revoked',
        endedBy: req.user.sub,
      });
      if (!result.ok) {
        return res.status(result.reason === 'not_in_a_gym' ? 409 : 404).json({ error: result.reason });
      }
      res.json({ ok: true, clientId: client.id });
    });

  // ---- refunds (Phase 1 production hardening) ----
  // Deliberately its OWN route, not folded into MEMBERSHIP_ACTIONS above
  // -- a refund needs an orderId + optional amount, which the other 4
  // actions (suspend/resume/pause/cancel) never take. See refunds.js's
  // own header comment for why orderId is required rather than
  // "whichever payment is most recent" -- a client can have several
  // (join + renewals) and guessing wrong would refund the wrong one.
  const refundLimit = rateLimit({ windowMs: 60_000, max: 10, keyFn: (req) => req.user?.sub || 'anon' });
  r.post('/members/:clientId/membership/refund', refundLimit, requirePermission('billing.refund'), validate(z.object({
    orderId: z.string().min(1), amount: z.number().positive().optional(), reason: z.string().max(500).optional(),
  })), async (req, res) => {
    const client = await requireOrgClient(req, res, req.params.clientId);
    if (!client) return;
    const order = await db.q1('SELECT * FROM payment_orders WHERE id = ? AND org_id = ?', [req.body.orderId, req.orgId]);
    if (!order) return res.status(404).json({ error: 'Payment order not found' });
    if (order.client_id && order.client_id !== client.id) {
      return res.status(409).json({ error: 'That payment order does not belong to this client' });
    }
    const result = await initiateRefund(db, {
      orderId: order.id, orgId: req.orgId, amount: req.body.amount, reason: req.body.reason, initiatedBy: req.user.sub,
    });
    if (!result.ok) return res.status(409).json({ error: result.reason, ...result });
    res.json(result);
  });

  r.get('/members/:clientId/membership/refunds', async (req, res) => {
    const client = await requireOrgClient(req, res, req.params.clientId);
    if (!client) return;
    const all = await listRefunds(db, { orgId: req.orgId });
    res.json({ refunds: all.filter((r) => r.client_id === client.id) });
  });

  r.get('/members/:clientId/membership/history', async (req, res) => {
    const client = await requireOrgClient(req, res, req.params.clientId);
    if (!client) return;
    // Same fix as the membership-action route above: prefer this client's
    // active subscription over a cancelled one with a later end_date.
    const subscription = await db.q1(
      `SELECT id FROM subscriptions WHERE client_id = ?
        ORDER BY CASE WHEN lifecycle_status IN ('CANCELLED','EXPIRED','REFUNDED','TRANSFERRED') OR status IN ('cancelled','expired') THEN 1 ELSE 0 END,
                 end_date DESC LIMIT 1`,
      [client.id]);
    if (!subscription) return res.json({ history: [] });
    const history = await db.q('SELECT * FROM membership_status_history WHERE subscription_id = ? AND org_id = ? ORDER BY created_at DESC', [subscription.id, req.orgId]);
    res.json({ history });
  });

  // ---- gym settings (branding, crowd capacity, default client permissions) ----
  r.get('/settings', async (req, res) => {
    const s = await db.q1('SELECT * FROM gym_settings WHERE org_id = ?', [req.orgId]);
    // The logo is up to 300 kB of image; the settings screen neither shows
    // nor edits it (Branding does), so it is not sent here.
    if (s) delete s.brand_logo;
    res.json({ settings: s || { org_id: req.orgId, brand_name: 'Barbell', tagline: 'Your fitness OS.', crowd_capacity: 150, crowd_enabled: 1, workout_mode_default: 'hybrid', allow_substitute: 1, allow_add_exercise: 1, allow_edit_targets: 1, community_enabled: 1, community_leaderboard_enabled: 1 } });
  });

  r.put('/settings', async (req, res) => {
    const unknown = Object.keys(req.body || {}).filter((k) => !SETTING_KEYS.has(k));
    if (unknown.length) {
      return res.status(422).json({
        error: `Unknown setting${unknown.length > 1 ? 's' : ''}: ${unknown.join(', ')}`,
      });
    }
    const { crowd_threshold_quiet, crowd_threshold_moderate, crowd_threshold_busy,
      crowd_show_exact_count, crowd_client_visible } = req.body || {};
    const { brand_name, tagline, crowd_capacity, crowd_enabled, workout_mode_default, allow_substitute, allow_add_exercise, allow_edit_targets,
      community_enabled, community_leaderboard_enabled,
      contact_email, contact_phone, address, city, country, logo_url, website, instagram_url, description } = req.body || {};
    const existing = await db.q1('SELECT * FROM gym_settings WHERE org_id = ?', [req.orgId]);
    // Gym PROFILE fields (spec: "Do not allow owner to edit: gym_id,
    // organization_id..." -- everything else, including these, IS
    // editable) -- partial-update semantics like every other settings
    // field here: omit a field to leave it unchanged, explicit null/''
    // to clear it. Never touches organizations.id/slug.
    const pick = (incoming, current) => (incoming !== undefined ? (incoming === null || incoming === '' ? null : String(incoming).slice(0, 300)) : (current ?? null));
    const clampPct = (incoming, current, fallback) => {
      if (incoming === undefined) return current ?? fallback;
      const n = parseInt(incoming, 10);
      return Number.isFinite(n) ? Math.max(1, Math.min(99, n)) : (current ?? fallback);
    };
    // Same three-state convention as every other flag on this row:
    // omitted means unchanged, false/0 means off, anything else means on.
    const boolish = (incoming, current) => (
      incoming === false || incoming === 0 ? 0 : (incoming === undefined ? (current ?? 1) : 1));
    await db.run(
      `INSERT INTO gym_settings (org_id, brand_name, tagline, crowd_capacity, crowd_enabled, workout_mode_default, allow_substitute, allow_add_exercise, allow_edit_targets,
         community_enabled, community_leaderboard_enabled,
         contact_email, contact_phone, address, city, country, logo_url, website, instagram_url, description,
         crowd_threshold_quiet, crowd_threshold_moderate, crowd_threshold_busy,
         crowd_show_exact_count, crowd_client_visible, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(org_id) DO UPDATE SET brand_name=excluded.brand_name, tagline=excluded.tagline,
         crowd_threshold_quiet=excluded.crowd_threshold_quiet,
         crowd_threshold_moderate=excluded.crowd_threshold_moderate,
         crowd_threshold_busy=excluded.crowd_threshold_busy,
         crowd_show_exact_count=excluded.crowd_show_exact_count,
         crowd_client_visible=excluded.crowd_client_visible,
         crowd_capacity=excluded.crowd_capacity, crowd_enabled=excluded.crowd_enabled,
         workout_mode_default=excluded.workout_mode_default, allow_substitute=excluded.allow_substitute,
         allow_add_exercise=excluded.allow_add_exercise, allow_edit_targets=excluded.allow_edit_targets,
         community_enabled=excluded.community_enabled, community_leaderboard_enabled=excluded.community_leaderboard_enabled,
         contact_email=excluded.contact_email, contact_phone=excluded.contact_phone, address=excluded.address,
         city=excluded.city, country=excluded.country, logo_url=excluded.logo_url, website=excluded.website,
         instagram_url=excluded.instagram_url, description=excluded.description,
         updated_at=excluded.updated_at`,
      [req.orgId,
       String(brand_name ?? existing?.brand_name ?? 'Barbell').slice(0, 40),
       String(tagline ?? existing?.tagline ?? 'Your fitness OS.').slice(0, 80),
       Math.max(1, Math.min(2000, parseInt(crowd_capacity, 10) || existing?.crowd_capacity || 150)),
       crowd_enabled === false || crowd_enabled === 0 ? 0 : (crowd_enabled === undefined ? (existing?.crowd_enabled ?? 1) : 1),
       ['prescribed','custom','hybrid'].includes(workout_mode_default) ? workout_mode_default : (existing?.workout_mode_default || 'hybrid'),
       allow_substitute === false || allow_substitute === 0 ? 0 : (allow_substitute === undefined ? (existing?.allow_substitute ?? 1) : 1),
       allow_add_exercise === false || allow_add_exercise === 0 ? 0 : (allow_add_exercise === undefined ? (existing?.allow_add_exercise ?? 1) : 1),
       allow_edit_targets === false || allow_edit_targets === 0 ? 0 : (allow_edit_targets === undefined ? (existing?.allow_edit_targets ?? 1) : 1),
       community_enabled === false || community_enabled === 0 ? 0 : (community_enabled === undefined ? (existing?.community_enabled ?? 1) : 1),
       community_leaderboard_enabled === false || community_leaderboard_enabled === 0 ? 0 : (community_leaderboard_enabled === undefined ? (existing?.community_leaderboard_enabled ?? 1) : 1),
       pick(contact_email, existing?.contact_email), pick(contact_phone, existing?.contact_phone), pick(address, existing?.address),
       pick(city, existing?.city), pick(country, existing?.country), pick(logo_url, existing?.logo_url),
       pick(website, existing?.website), pick(instagram_url, existing?.instagram_url), pick(description, existing?.description),
       /* Clamped to 1..99 and stored as given. The ORDERING is repaired at
          read time in crowdStatus.js rather than here, so a half-finished
          form cannot lock a gym out of a band -- and so a single place
          owns the rule. */
       clampPct(crowd_threshold_quiet, existing?.crowd_threshold_quiet, 30),
       clampPct(crowd_threshold_moderate, existing?.crowd_threshold_moderate, 60),
       clampPct(crowd_threshold_busy, existing?.crowd_threshold_busy, 80),
       boolish(crowd_show_exact_count, existing?.crowd_show_exact_count),
       boolish(crowd_client_visible, existing?.crowd_client_visible),
       now()]);
    track(db, 'gym_settings_updated', req.orgId, req.user.sub, {});
    res.json({ ok: true });
  });

  // ---- live crowd (attendance events → occupancy engine) ----
  r.get('/crowd', async (req, res) => {
    const settings = await db.q1('SELECT * FROM gym_settings WHERE org_id = ?', [req.orgId]);
    // Same resolver as the member card, so the two can never disagree.
    const snapshot = await liveCrowd(db, req.orgId, req.tz, settings);
    res.json(snapshot);
  });

  // ---- payment reconciliation (Phase 1 production hardening) ----
  // Owner-triggered, org-scoped only -- see reconciliation.js's own
  // header comment for why this is a sweep, not a background worker
  // (no cron infra exists in this codebase), and why it never silently
  // rewrites a financial record.
  const reconciliationLimit = rateLimit({ windowMs: 60_000, max: 10, keyFn: (req) => req.user?.sub || 'anon' });
  r.post('/reconciliation/run', reconciliationLimit, async (req, res) => {
    const summary = await runReconciliationSweep(db, { orgId: req.orgId });
    await track(db, { type: 'reconciliation_swept', orgId: req.orgId, userId: req.user.sub, data: summary }).catch(() => {});
    res.json(summary);
  });

  r.get('/reconciliation', async (req, res) => {
    const status = ['OPEN', 'RESOLVED', 'DISMISSED'].includes(req.query.status) ? req.query.status : null;
    const issues = await listReconciliationIssues(db, { orgId: req.orgId, status });
    res.json({ issues: issues.map((i) => ({ ...i, expected_json: safeParse(i.expected_json), actual_json: safeParse(i.actual_json) })) });
  });

  r.post('/reconciliation/:id/resolve', validate(z.object({ note: z.string().max(500).optional(), dismiss: z.boolean().optional() })), async (req, res) => {
    const ok = await resolveReconciliationIssue(db, {
      orgId: req.orgId, issueId: req.params.id, resolvedBy: req.user.sub, note: req.body.note, dismiss: !!req.body.dismiss,
    });
    if (!ok) return res.status(409).json({ error: 'Issue not found or already resolved' });
    res.json({ ok: true });
  });

  // ---- branches (Phase 2 production hardening) ----
  // Architecture-ready, not UI-forced -- a single-branch gym never has
  // to touch this. Demonstrates requirePermission() layered alongside
  // this router's existing requireRole('GYM_OWNER','SUPER_ADMIN') gate
  // (see permissions.js's own comment on why that's additive, not a
  // replacement): MANAGER-level gym_memberships holders will be able to
  // view branches once a MANAGER can authenticate as themselves (a
  // later pass), but creating/editing one stays GYM_OWNER/SUPER_ADMIN-
  // only per the permission matrix.
  r.get('/branches', requirePermission('branches.view'), async (req, res) => {
    const branches = await db.q('SELECT * FROM branches WHERE org_id = ? ORDER BY created_at', [req.orgId]);
    res.json({ branches });
  });

  r.post('/branches', requirePermission('branches.manage'), validate(z.object({
    name: z.string().min(1).max(120), address: z.string().max(300).optional(), phone: z.string().max(30).optional(), timezone: z.string().max(60).optional(),
  })), async (req, res) => {
    const branchId = id('brch');
    await db.run(
      `INSERT INTO branches (id, org_id, name, address, phone, timezone, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [branchId, req.orgId, req.body.name, req.body.address || null, req.body.phone || null, req.body.timezone || null, now(), now()]);
    await track(db, { type: 'branch_created', orgId: req.orgId, userId: req.user.sub, data: { branchId } }).catch(() => {});
    res.status(201).json({ id: branchId });
  });

  r.post('/branches/:id/status', requirePermission('branches.manage'), validate(z.object({ status: z.enum(['ACTIVE', 'INACTIVE']) })), async (req, res) => {
    const result = await db.run(`UPDATE branches SET status = ?, updated_at = ? WHERE id = ? AND org_id = ?`, [req.body.status, now(), req.params.id, req.orgId]);
    if (result.changes === 0) return res.status(404).json({ error: 'Branch not found' });
    res.json({ ok: true });
  });

  // ---- support tickets (Phase 3b) ----
  // Owner-facing: this org's own tickets only. Every read here goes
  // through listMessages(..., { includeInternal: false }) -- an admin's
  // internal note must never reach this surface, not just be hidden by
  // the frontend (see tickets.js's own header comment).
  r.post('/support', validate(z.object({
    category: z.enum(['PAYMENT', 'SUBSCRIPTION', 'QR', 'CLIENT', 'TRAINER', 'ACCOUNT', 'TECHNICAL', 'BILLING', 'OTHER']),
    priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).optional(),
    subject: z.string().min(1).max(200),
    body: z.string().min(1).max(4000),
  })), async (req, res) => {
    const ticket = await createTicket(db, { orgId: req.orgId, createdBy: req.user.sub, category: req.body.category, priority: req.body.priority, subject: req.body.subject, body: req.body.body });
    res.status(201).json({ ticket });
  });

  r.get('/support', async (req, res) => {
    const status = ['OPEN', 'IN_PROGRESS', 'WAITING_FOR_GYM', 'RESOLVED', 'CLOSED'].includes(req.query.status) ? req.query.status : null;
    const tickets = await listTicketsForOrg(db, { orgId: req.orgId, status });
    res.json({ tickets });
  });

  r.get('/support/:id', async (req, res) => {
    const ticket = await getTicket(db, { ticketId: req.params.id, orgId: req.orgId });
    if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
    const messages = await listMessages(db, { ticketId: ticket.id, includeInternal: false });
    res.json({ ticket, messages });
  });

  r.post('/support/:id/messages', validate(z.object({ body: z.string().min(1).max(4000) })), async (req, res) => {
    const ticket = await getTicket(db, { ticketId: req.params.id, orgId: req.orgId });
    if (!ticket) return res.status(404).json({ error: 'Ticket not found' });
    const message = await addMessage(db, { ticketId: ticket.id, authorId: req.user.sub, body: req.body.body, internal: false });
    res.status(201).json({ message });
  });

  // ---- recent errors, backend + frontend (real observability, no external service) ----
  // Two sources land here: the global error handler (src/index.js)
  // persists every unhandled REQUEST failure as 'server_error'; the
  // frontend's ErrorBoundary (clientError.js) persists every RENDER
  // crash as 'client_error'. Both are org-scoped where known, message
  // already truncated and never containing a raw stack trace or secret.
  // Without this route the only way to see what actually broke on a live
  // deployment was direct DB access -- this is the same "what's actually
  // happening in production" question that took a full manual debugging
  // session to answer for the food-AI provider config; this route
  // answers the general version of it going forward.
  r.get('/errors', async (req, res) => {
    const limit = Math.min(200, Math.max(1, Number(req.query.limit) || 50));
    const rows = await db.q(
      `SELECT id, type, user_id, data_json, created_at FROM events
        WHERE org_id = ? AND type IN ('server_error', 'client_error')
        ORDER BY created_at DESC LIMIT ?`,
      [req.orgId, limit]);
    const errors = rows.map((r) => {
      let data = {};
      try { data = JSON.parse(r.data_json || '{}'); } catch { /* leave empty */ }
      return { id: r.id, source: r.type === 'client_error' ? 'client' : 'server', user_id: r.user_id, created_at: r.created_at, ...data };
    });
    res.json({ errors, count: errors.length });
  });

  return r;
}
