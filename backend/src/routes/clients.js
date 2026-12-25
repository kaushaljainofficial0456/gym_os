import { Router } from 'express';
import { requireDeliverableEmail } from '../services/signupVerification.js';
import { z } from 'zod';
import { requireAuth, requireRole, orgScope, resolveClient, hashPassword } from '../auth.js';
import { validate, schemas } from '../validate.js';
import { id, now } from '../ids.js';
import { dayKey, daysAgoIso, round1, todayKey} from '../utils/time.js';
import { computeAdherence } from '../services/adherence.js';
import { evaluateClient } from '../services/atRisk.js';
import { validateProgram } from '../services/programValidation.js';
import { track } from '../services/events.js';
import { rateLimit } from '../rateLimit.js';
import { audit as gymAudit } from '../services/manager/audit.js';
import { loadLedger, owesMoney } from '../services/manager/ledger.js';
import { unclaimedMemberWithEmail } from '../services/onboarding/memberInvites.js';
import { saveWeighIn, syncCurrentWeight } from '../services/weighIns.js';

export default function clientRoutes(db) {
  const r = Router();

  // ---- weight logs (self-service) ----
  // Registered BEFORE the router-wide trainer/admin gate below, and given
  // their own requireAuth, so a CLIENT can reach their OWN record here.
  // resolveClient() (called by both handlers) already implements the real
  // per-resource check -- same org AND (self OR assigned trainer OR
  // owner/admin) -- so this doesn't weaken tenant isolation; it just lets
  // the "isClientSelf" branch resolveClient was already written for
  // actually be reachable. ROOT CAUSE of the Progress-page weight-entry
  // bug: the blanket requireRole below ran for every route on this router,
  // including this one, so a client logging their OWN weight from
  // Progress.jsx got a blanket 403 before resolveClient's self-check ever
  // ran -- resolveClient's CLIENT-self branch was dead code. Every other
  // route on this router is trainer/admin client-management (confirmed via
  // a full-repo grep of frontend callers: only Progress.jsx calls
  // `/clients/:id/weights` as self-service; everything else under
  // `/clients/*` is called from trainer/*.jsx pages), so only these two
  // routes move -- the rest keep the exact trainer/admin-only gate they
  // had before.
  //
  // Newest first, for the list where a member corrects one. The chart does
  // not read this (it comes with /me/progress/intel), so the only bound
  // needed is a sane one: about three years of weighing in every day.
  r.get('/:id/weights', requireAuth, async (req, res) => {
    const client = await resolveClient(db, req, res, req.params.id);
    if (!client) return;
    const rows = await db.q(
      'SELECT id, date, weight, source FROM weight_logs WHERE client_id = ? ORDER BY date DESC, created_at DESC LIMIT 1000',
      [client.id]);
    res.json({ weights: rows });
  });

  r.post('/:id/weights', requireAuth, validate(schemas.weightLog), async (req, res) => {
    const client = await resolveClient(db, req, res, req.params.id);
    if (!client) return;
    const d = req.body.date || todayKey(req.tz);
    await saveWeighIn(db, client.id, d, req.body.weight, req.body.source);
    await syncCurrentWeight(db, client.id);
    await db.run('UPDATE clients SET last_checkin_at = ? WHERE id = ?', [now(), client.id]);
    await track(db, { orgId: client.org_id, userId: req.user.sub, type: 'checkin_completed', data: { clientId: client.id } });
    res.status(201).json({ ok: true });
  });

  // A weigh-in could be added and never corrected, so one slip bent the
  // chart, the trend and the goal estimate for good. The row must belong to
  // the client in the path: an id from anyone else's history is a 404.
  const ownWeighIn = async (req, res) => {
    const client = await resolveClient(db, req, res, req.params.id);
    if (!client) return null;
    const row = await db.q1('SELECT id FROM weight_logs WHERE id = ? AND client_id = ?', [req.params.weightId, client.id]);
    if (!row) { res.status(404).json({ error: 'Weigh-in not found' }); return null; }
    return { client, row };
  };

  r.patch('/:id/weights/:weightId', requireAuth, validate(schemas.weightPatch), async (req, res) => {
    const own = await ownWeighIn(req, res);
    if (!own) return;
    await db.run('UPDATE weight_logs SET weight = ?, source = ? WHERE id = ?', [req.body.weight, 'manual', own.row.id]);
    await syncCurrentWeight(db, own.client.id);
    res.json({ ok: true });
  });

  r.delete('/:id/weights/:weightId', requireAuth, async (req, res) => {
    const own = await ownWeighIn(req, res);
    if (!own) return;
    await db.run('DELETE FROM weight_logs WHERE id = ?', [own.row.id]);
    await syncCurrentWeight(db, own.client.id);
    res.json({ ok: true });
  });

  /* MEASUREMENTS LIVE ABOVE THE STAFF GATE, with /:id/weights, because
   * they are a CLIENT-facing feature. They used to sit below it, so the
   * `requireRole('GYM_OWNER','TRAINER','SUPER_ADMIN')` line immediately
   * beneath this block applied to them: every one of these endpoints
   * answered a client with 403 "Insufficient permissions".
   *
   * That meant the "Add today's measurements" button on the client's own
   * Progress page had never once worked. The form opened, validated,
   * submitted and surfaced the error -- so the feature looked built,
   * and only a client account could discover that it was not.
   *
   * Authorization is not weakened by the move: resolveClient() below
   * allows exactly the client themselves, their trainer, and an owner or
   * admin in the same org, which is a tighter rule than role alone.
   */
  r.get('/:id/measurements', requireAuth, async (req, res) => {
    const client = await resolveClient(db, req, res, req.params.id);
    if (!client) return;
    res.json({ measurements: await db.q('SELECT * FROM measurements WHERE client_id = ? ORDER BY taken_at', [client.id]) });
  });

  r.post('/:id/measurements', requireAuth, validate(schemas.measurement), async (req, res) => {
    const client = await resolveClient(db, req, res, req.params.id);
    if (!client) return;
    const b = req.body;
    await db.run(
      `INSERT INTO measurements (id, client_id, taken_at, weight, waist, chest, arms, thighs, hips, neck)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [id('mea'), client.id, b.taken_at || now(), b.weight ?? null, b.waist ?? null, b.chest ?? null,
       b.arms ?? null, b.thighs ?? null, b.hips ?? null, b.neck ?? null]);
    if (b.weight) {
      await db.run('UPDATE clients SET current_weight = ?, last_checkin_at = ? WHERE id = ?', [b.weight, now(), client.id]);
      await db.run('INSERT INTO weight_logs (id, client_id, date, weight, source, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [id('wlg'), client.id, String(b.taken_at || '').slice(0, 10) || todayKey(req.tz), b.weight, 'manual', now()]);
    }
    res.status(201).json({ ok: true });
  });

  /* EDIT AND DELETE, which did not exist.
   *
   * A measurement set could be created and never corrected. A tape read
   * in the wrong column, or a reading typed against yesterday's date,
   * was permanent -- and because these feed the trend charts, one bad
   * row bends a line that the user then has to reason around forever.
   *
   * Both go through resolveClient, so a client can only touch their own
   * rows and a trainer only their own clients' (the row's client_id is
   * re-checked below regardless, so a valid id from ANOTHER client
   * cannot be edited by passing your own in the path).
   */
  r.patch('/:id/measurements/:measurementId', requireAuth, validate(schemas.measurementPatch), async (req, res) => {
    const client = await resolveClient(db, req, res, req.params.id);
    if (!client) return;
    const row = await db.q1('SELECT * FROM measurements WHERE id = ?', [req.params.measurementId]);
    if (!row || row.client_id !== client.id) return res.status(404).json({ error: 'Measurement not found' });

    const FIELDS = ['weight', 'waist', 'chest', 'arms', 'thighs', 'hips', 'neck'];
    const sets = [];
    const params = [];
    for (const f of FIELDS) {
      // `null` is a real instruction here -- it clears a reading that
      // should not have been recorded -- so absence and null differ.
      if (req.body[f] !== undefined) { sets.push(`${f} = ?`); params.push(req.body[f]); }
    }
    if (req.body.taken_at !== undefined) { sets.push('taken_at = ?'); params.push(req.body.taken_at); }
    if (!sets.length) return res.status(400).json({ error: 'Nothing to update' });

    params.push(req.params.measurementId);
    await db.run(`UPDATE measurements SET ${sets.join(', ')} WHERE id = ?`, params);

    /* A corrected weight has to reach the weight series too, or the
     * measurement row and the chart disagree -- the same split-brain the
     * profile editor had. Only the row this measurement created is
     * touched, matched on its own date. */
    if (req.body.weight !== undefined && req.body.weight !== null) {
      const d = String(req.body.taken_at || row.taken_at).slice(0, 10);
      const existing = await db.q1(
        'SELECT id FROM weight_logs WHERE client_id = ? AND date = ? ORDER BY created_at DESC LIMIT 1', [client.id, d]);
      if (existing) await db.run('UPDATE weight_logs SET weight = ? WHERE id = ?', [req.body.weight, existing.id]);
      const latest = await db.q1(
        'SELECT weight FROM measurements WHERE client_id = ? AND weight IS NOT NULL ORDER BY taken_at DESC LIMIT 1', [client.id]);
      if (latest?.weight != null) await db.run('UPDATE clients SET current_weight = ? WHERE id = ?', [latest.weight, client.id]);
    }

    await track(db, { orgId: client.org_id, userId: req.user.sub, type: 'measurement_updated', data: { clientId: client.id, measurementId: req.params.measurementId } });
    res.json({ ok: true });
  });

  r.delete('/:id/measurements/:measurementId', requireAuth, async (req, res) => {
    const client = await resolveClient(db, req, res, req.params.id);
    if (!client) return;
    const row = await db.q1('SELECT * FROM measurements WHERE id = ?', [req.params.measurementId]);
    if (!row || row.client_id !== client.id) return res.status(404).json({ error: 'Measurement not found' });

    await db.run('DELETE FROM measurements WHERE id = ?', [req.params.measurementId]);

    /* The weight series is NOT cascaded. A weight_log row is its own
     * record of a weigh-in -- often the same reading the user also
     * entered from the weight logger -- and silently deleting history
     * the user did not ask to delete is exactly what section 18 of the
     * spec forbids. Removing a tape measurement removes the tape
     * measurement. */
    if (row.weight != null) {
      const latest = await db.q1(
        'SELECT weight FROM measurements WHERE client_id = ? AND weight IS NOT NULL ORDER BY taken_at DESC LIMIT 1', [client.id]);
      if (latest?.weight != null) await db.run('UPDATE clients SET current_weight = ? WHERE id = ?', [latest.weight, client.id]);
    }

    await track(db, { orgId: client.org_id, userId: req.user.sub, type: 'measurement_deleted', data: { clientId: client.id, measurementId: req.params.measurementId } });
    res.json({ ok: true });
  });

  r.use(requireAuth, requireRole('GYM_OWNER', 'TRAINER', 'SUPER_ADMIN'), orgScope);
  const clientCreateLimit = rateLimit({ windowMs: 60_000, max: 20, keyFn: (req) => req.user?.sub || 'anon' });

  async function withEvaluation(c) {
    const ev = await evaluateClient(db, c);
    const user = c.user_id ? await db.q1('SELECT name, email, avatar, phone FROM users WHERE id = ?', [c.user_id]) : null;
    const lastWo = await db.q1(
      `SELECT scheduled_date FROM workouts WHERE client_id = ? AND status = 'completed' ORDER BY scheduled_date DESC LIMIT 1`, [c.id]);
    const w7 = await db.q(
      'SELECT date, weight FROM weight_logs WHERE client_id = ? AND date >= ? ORDER BY date', [c.id, daysAgoIso(7)]);
    const change7 = w7.length >= 2 ? round1(w7[w7.length - 1].weight - w7[0].weight) : null;
    return {
      id: c.id, name: user?.name || c.display_name || 'Client', email: user?.email || c.email || null, avatar: user?.avatar,
      hasAccount: !!c.user_id,
      age: c.age, sex: c.sex, goal: c.goal, trainerId: c.trainer_id,
      startWeight: c.start_weight, currentWeight: c.current_weight, targetWeight: c.target_weight,
      goalDate: c.goal_date, heightCm: c.height_cm,
      change7,
      adherence: ev.adherence.score,
      status: ev.status,
      lastWorkout: lastWo?.scheduled_date || null,
      lastCheckin: c.last_checkin_at,
      rules: ev.rules.slice(0, 3)
    };
  }

  // Bulk list builder: loads evaluations + user meta + last workout + 7-day
  // weight change for ALL rows in ~12 queries total (vs ~13 per client).
  async function withEvaluationBulk(rows, orgId) {
    if (!rows.length) return [];
    const { evaluateClients } = await import('../services/atRisk.js');
    const ids = rows.map((c) => c.id);
    const inClause = ids.map(() => '?').join(',');
    const evs = await evaluateClients(db, rows);
    /* MEMBERSHIP AND THE TRAINER'S NAME, in two more bulk queries.
     *
     * The list could show how a client was TRAINING and nothing about
     * their commercial relationship with the gym -- whether they were
     * paid up, when their membership ends, or even who coaches them
     * (the payload carried a trainer_id and no name, so the column
     * could not be rendered at all). Those are the first things an
     * owner scans a roster for, and the roster could not answer them.
     *
     * Bulk, not per-client: this list runs to 500 rows, and a query per
     * client is how a client list stops loading at 200 members. */
    const trainerIds = [...new Set(rows.map((c) => c.trainer_id).filter(Boolean))];
    const [users, lastWos, w7s, subs, trainerUsers, ledger] = await Promise.all([
      db.q(`SELECT id, name, email, avatar, phone FROM users WHERE id IN (${inClause})`, rows.map((c) => c.user_id)),
      db.q(`SELECT client_id, MAX(scheduled_date) AS d FROM workouts WHERE client_id IN (${inClause}) AND status = 'completed' GROUP BY client_id`, ids),
      db.q(`SELECT client_id, date, weight FROM weight_logs WHERE client_id IN (${inClause}) AND date >= ? ORDER BY client_id, date`, [...ids, daysAgoIso(7)]),
      // Newest first, so the map below keeps the CURRENT membership when
      // a client has renewed and therefore has several rows.
      db.q(`SELECT client_id, status, payment_status, end_date, plan_name
              FROM subscriptions WHERE client_id IN (${inClause})
             ORDER BY start_date DESC`, ids),
      trainerIds.length
        ? db.q(`SELECT id, name FROM users WHERE id IN (${trainerIds.map(() => '?').join(',')})`, trainerIds)
        : Promise.resolve([]),
      loadLedger(db, orgId, { today: dayKey(), clientIds: ids }),
    ]);
    // Yes or no only -- a trainer reads this list too, and amounts are the owner's.
    const owing = new Set(ledger.rows.filter(owesMoney).map((m) => m.id));
    const subBy = new Map();
    for (const sub of subs) if (!subBy.has(sub.client_id)) subBy.set(sub.client_id, sub);
    const trainerBy = new Map(trainerUsers.map((u) => [u.id, u.name]));
    const userBy = new Map(users.map((u) => [u.id, u]));
    const lastBy = new Map(lastWos.map((w) => [w.client_id, w.d]));
    const w7By = new Map();
    for (const w of w7s) { (w7By.get(w.client_id) || w7By.set(w.client_id, []).get(w.client_id)).push(w); }
    return rows.map((c) => {
      const ev = evs.get(c.id);
      const user = userBy.get(c.user_id);
      const w7 = w7By.get(c.id) || [];
      const change7 = w7.length >= 2 ? round1(w7[w7.length - 1].weight - w7[0].weight) : null;
      return {
        id: c.id, name: user?.name || c.display_name || 'Client', email: user?.email || c.email || null, avatar: user?.avatar,
        // Imported by the gym, no Barbell account yet: the app has no
        // training data for them, so the roster says so instead of a status.
        hasAccount: !!c.user_id,
        age: c.age, sex: c.sex, goal: c.goal, trainerId: c.trainer_id,
        trainerName: c.trainer_id ? (trainerBy.get(c.trainer_id) || null) : null,
        // null, not a fabricated "active" -- a client with no subscription
        // row has no membership, which is a different thing from a lapsed
        // one and is exactly what an owner needs to see.
        membership: (() => {
          const sub = subBy.get(c.id);
          if (!sub) return null;
          return {
            status: sub.status,
            paymentStatus: sub.payment_status,
            // From the ledger, not the label: see services/manager/ledger.js.
            owes: owing.has(c.id),
            endDate: sub.end_date || null,
            planName: sub.plan_name || null,
          };
        })(),
        startWeight: c.start_weight, currentWeight: c.current_weight, targetWeight: c.target_weight,
        goalDate: c.goal_date, heightCm: c.height_cm,
        change7,
        adherence: ev.adherence.score,
        status: ev.status,
        lastWorkout: lastBy.get(c.id) || null,
        lastCheckin: c.last_checkin_at,
        rules: (ev.rules || []).slice(0, 3)
      };
    });
  }

  // ---- list with search / filter / sort ----
  // TRAINER scoped: trainers only see clients assigned to them.
  // OWNER/ADMIN see all org clients (unchanged behavior).
  r.get('/', async (req, res) => {
    const { q = '', status = '', goal = '', trainer_id = '', sort = 'status' } = req.query;
    const limit = Math.min(parseInt(req.query.limit, 10) || 500, 1000);
    let rows;
    if (req.user.role === 'TRAINER') {
      // Trainers only see clients assigned to them — no cross-trainer access
      rows = await db.q('SELECT * FROM clients WHERE org_id = ? AND trainer_id = ? ORDER BY created_at DESC LIMIT ?',
        [req.orgId, req.user.sub, limit]);
    } else {
      rows = await db.q('SELECT * FROM clients WHERE org_id = ? ORDER BY created_at DESC LIMIT ?', [req.orgId, limit]);
    }
    let out = await withEvaluationBulk(rows, req.orgId);
    if (q) out = out.filter(x => (x.name || '').toLowerCase().includes(String(q).toLowerCase()));
    if (status) out = out.filter(x => x.status === status);
    if (goal) out = out.filter(x => x.goal === goal);
    if (trainer_id) out = out.filter(x => x.trainerId === trainer_id);
    const sev = { NO_ACCOUNT: -1, ON_TRACK: 0, NEEDS_ATTENTION: 1, AT_RISK: 2, INACTIVE: 3 };
    if (sort === 'name') out.sort((a, b) => a.name.localeCompare(b.name));
    else if (sort === 'adherence') out.sort((a, b) => b.adherence - a.adherence);
    else if (sort === 'status') out.sort((a, b) => sev[b.status] - sev[a.status] || b.adherence - a.adherence);
    else if (sort === 'change') out.sort((a, b) => (b.change7 ?? 0) - (a.change7 ?? 0));
    res.json({ clients: out });
  });

  // ---- create ----
  /**
   * A client's trainer_id may only name a coach of the client's own gym: an
   * active TRAINER (or the gym's owner, who coaches too) whose account is
   * in that gym. Anything else -- another gym's trainer, a member, a
   * made-up id -- is refused, so a client can never be attached to someone
   * outside the gym. Returns the problem as text, or null when it is fine.
   */
  async function trainerProblem(orgId, trainerId) {
    if (trainerId == null) return null;
    const u = await db.q1('SELECT id, org_id, role, active FROM users WHERE id = ?', [String(trainerId)]);
    if (!u || u.org_id !== orgId || !['TRAINER', 'GYM_OWNER'].includes(u.role) || Number(u.active) === 0) {
      return "That trainer isn't on this gym's team.";
    }
    return null;
  }

  r.post('/', clientCreateLimit, validate(schemas.clientCreate), requireDeliverableEmail, async (req, res) => {
    const body = req.body;
    const userId = id('usr');
    const clientId = id('cli');
    const email = body.email.toLowerCase().trim();
    if (!body.password) return res.status(422).json({ error: 'Password is required for new client accounts' });
    const added = await unclaimedMemberWithEmail(db, req.orgId, email);
    if (added) {
      return res.status(409).json({ code: 'member_already_added', memberId: added.id,
        error: 'This person is already a member here, added from the gym\'s list. Ask the front desk to send them their Barbell invite instead of making a second account.' });
    }
    const trainerId = body.trainer_id || (req.user.role === 'TRAINER' ? req.user.sub : null);
    { const bad = await trainerProblem(req.user.org, trainerId); if (bad) return res.status(422).json({ error: bad, code: 'trainer_not_in_gym' }); }
    try {
      // Hashed before the transaction opens — bcrypt is CPU-bound.
      const passwordHash = await hashPassword(body.password);
      // Was three separate db.run() calls: a failure on the second or third
      // insert left a `users` row (role=CLIENT) committed with no matching
      // `clients` row — an account that can authenticate but 404s on every
      // client-portal endpoint, since those all resolve through `clients`.
      // Same db.tx() pattern already used for workout completion.
      await db.tx(async (tx) => {
        await tx.run(
          `INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
           VALUES (?, ?, ?, ?, 'CLIENT', ?, 1, ?)`,
          [userId, req.orgId, email, passwordHash, body.name, now()]);
        await tx.run(
          `INSERT INTO clients (id, user_id, org_id, trainer_id, status, goal, start_weight,
                                current_weight, target_weight, goal_date, height_cm, age, sex, created_at)
           VALUES (?, ?, ?, ?, 'ON_TRACK', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [clientId, userId, req.orgId, trainerId, body.goal, body.start_weight ?? null,
           body.start_weight ?? null, body.target_weight ?? null, body.goal_date ?? null, body.height_cm ?? null, body.age ?? null, body.sex ?? null, now()]);
        await tx.run(
          `INSERT INTO client_profiles (client_id, meals_per_day, sleep_target_h, water_target_l) VALUES (?, 5, 8, 3)`,
          [clientId]);
      });
      await track(db, { orgId: req.orgId, userId: req.user.sub, type: 'client_created', data: { clientId } });
      res.status(201).json({ client: await withEvaluation((await db.q1('SELECT * FROM clients WHERE id = ?', [clientId]))) });
    } catch (e) {
      if (String(e.message).includes('UNIQUE')) return res.status(409).json({ error: 'Email already exists' });
      throw e;
    }
  });

  // ---- full profile bundle ----
  r.get('/:id/overview', async (req, res) => {
    const client = await resolveClient(db, req, res, req.params.id);
    if (!client) return;
    const profile = await db.q1('SELECT * FROM client_profiles WHERE client_id = ?', [client.id]);
    const ev = await evaluateClient(db, client);
    const [weights, measurements, photoRows, workoutHistory, insights] = await Promise.all([
      db.q('SELECT date, weight FROM weight_logs WHERE client_id = ? AND date >= ? ORDER BY date', [client.id, daysAgoIso(90)]),
      db.q('SELECT * FROM measurements WHERE client_id = ? ORDER BY taken_at DESC LIMIT 12', [client.id]),
      db.q('SELECT * FROM progress_photos WHERE client_id = ? ORDER BY taken_at', [client.id]),
      db.q('SELECT * FROM workouts WHERE client_id = ? ORDER BY scheduled_date DESC LIMIT 20', [client.id]),
      db.q('SELECT * FROM coach_insights WHERE client_id = ? ORDER BY created_at DESC LIMIT 10', [client.id])
    ]);
    // Resolve each photo's real, authenticated URL the SAME way GET
    // /:id/photos already does -- this route used to return the raw row
    // (storage_key + a data_url that is ALWAYS null for any photo uploaded
    // through the current storage abstraction, see storage.js). The
    // frontend's PhotosTab/BeforeAfter render `photo.data_url` directly, so
    // every photo uploaded since the storage abstraction shipped was
    // persisted correctly but could never actually be displayed here --
    // confirmed live, "No front photo yet" shown for a photo that
    // genuinely existed on disk and in the database.
    const { objectUrl } = await import('../storage.js');
    const photos = photoRows.map((p) => ({ ...p, imageUrl: objectUrl(p.storage_key) || p.data_url || null }));
    res.json({
      client: {
        id: client.id, name: client.name, email: client.email, avatar: client.avatar, phone: client.phone,
        age: client.age, sex: client.sex, goal: client.goal,
        startWeight: client.start_weight, currentWeight: client.current_weight,
        targetWeight: client.target_weight, goalDate: client.goal_date, heightCm: client.height_cm,
        bmi: client.height_cm ? round1(client.current_weight / ((client.height_cm / 100) ** 2)) : null,
        lastCheckin: client.last_checkin_at, trainerId: client.trainer_id, status: ev.status
      },
      profile,
      adherence: ev.adherence,
      rules: ev.rules,
      weights,
      measurements,
      photos,
      workoutHistory
    });
  });

  // ---- update client (trainer_id, targets, status, name) ----
  /* ---- /api/clients/:id/account — the commercial side of one client ----
   *
   * The client detail screen had seven tabs about TRAINING and not one
   * about the relationship the gym actually runs on. An owner could not
   * see what this member pays, when their membership ends, whether they
   * are behind, or how often they have actually come in -- all of it
   * already in the database, none of it reachable from the one screen
   * built for looking at a single person.
   *
   * PAYMENTS ARE OWNER-ONLY. A trainer coaching this client gets their
   * membership dates and attendance -- both of which change how you coach
   * someone -- and no money at all. That is enforced here rather than by
   * hiding a tab, because a hidden tab is a URL away from not being
   * hidden (spec 40/41).
   */
  r.get('/:id/account', async (req, res) => {
    const client = await resolveClient(db, req, res, req.params.id);
    if (!client) return;
    const isOwner = req.user.role === 'GYM_OWNER' || req.user.role === 'SUPER_ADMIN';
    const today = todayKey(req.tz);

    const [subs, payments, attendance, attCount, ledger] = await Promise.all([
      db.q(`SELECT id, plan_name, amount, currency, start_date, end_date, renewal_date, status, payment_status
              FROM subscriptions WHERE client_id = ? ORDER BY start_date DESC`, [client.id]),
      isOwner
        ? db.q(`SELECT id, amount, currency, method, status, paid_at
                  FROM payments WHERE client_id = ? ORDER BY paid_at DESC LIMIT 24`, [client.id])
        : Promise.resolve(null),
      db.q(`SELECT date FROM attendance WHERE client_id = ? AND present = 1 AND date >= ?
             ORDER BY date DESC`, [client.id, daysAgoIso(90)]),
      db.q1('SELECT COUNT(*) AS n FROM attendance WHERE client_id = ? AND present = 1', [client.id]),
      loadLedger(db, client.org_id, { tz: req.tz, today, clientIds: [client.id] }),
    ]);

    const current = subs[0] || null;
    /* LAPSED IS A DATE, NOT A COLUMN. Nothing expires subscriptions on a
       schedule here, so rows stay 'active' long after they run out --
       believing the column told this gym's owner they had 23 active
       members when 21 had already lapsed. */
    const lapsed = !!(current && current.status === 'active' && current.end_date && current.end_date < today);

    res.json({
      membership: current && {
        ...current,
        lapsed,
        effectiveStatus: lapsed ? 'lapsed' : current.status,
        // Yes or no for everyone; how much is the owner's to see.
        owes: ledger.rows.some(owesMoney),
        ...(isOwner ? { outstanding: ledger.rows[0]?.outstanding || 0 } : null),
      },
      history: subs.slice(1),
      // null (not []) when the caller may not see money, so the UI can
      // tell "no payments" apart from "not yours to look at".
      payments,
      attendance: {
        recentDates: attendance.map((a) => a.date),
        last90: attendance.length,
        allTime: Number(attCount?.n || 0),
        lastVisit: attendance[0]?.date || null,
      },
    });
  });

  r.patch('/:id/equipment', validate(z.object({
    equipment: z.array(z.string().max(40)).max(12)
  })), async (req, res) => {
    const client = await resolveClient(db, req, res, req.params.id);
    if (!client) return;
    await db.run(
      `INSERT INTO client_profiles (client_id, equipment) VALUES (?, ?)
       ON CONFLICT (client_id) DO UPDATE SET equipment = excluded.equipment`,
      [client.id, JSON.stringify(req.body.equipment)]);
    res.json({ ok: true, equipment: req.body.equipment });
  });

  r.patch('/:id', validate(schemas.measurementUpdate), async (req, res) => {
    const client = await resolveClient(db, req, res, req.params.id);
    if (!client) return;
    const b = req.body;
    // A member's own coach may edit the record (resolveClient), but who
    // coaches a member is the gym's decision: only the owner changes it.
    // Before this, a coach could hand their client to anyone -- even a user
    // of another gym. No screen sends trainer_id here; Jarvis does, as the
    // owner.
    const ownerish = req.user.role === 'GYM_OWNER' || req.user.role === 'SUPER_ADMIN';
    if (b.trainer_id !== undefined && !ownerish) {
      return res.status(403).json({ error: 'Only the gym owner can change who coaches a member.', code: 'owner_only' });
    }
    // '' unassigns, like null; any other value must be a coach of this gym.
    const newTrainer = b.trainer_id === undefined ? undefined : (b.trainer_id || null);
    if (newTrainer !== undefined) {
      const bad = await trainerProblem(client.org_id, newTrainer);
      if (bad) return res.status(422).json({ error: bad, code: 'trainer_not_in_gym' });
    }
    const sets = [];
    const vals = [];
    if (b.name !== undefined) { sets.push('name = ?'); vals.push(b.name); }
    if (b.weight !== undefined) { sets.push('current_weight = ?'); vals.push(b.weight); }
    if (b.target_weight !== undefined) { sets.push('target_weight = ?'); vals.push(b.target_weight); }
    if (b.goal_date !== undefined) { sets.push('goal_date = ?'); vals.push(b.goal_date); }
    if (b.status !== undefined) { sets.push('status = ?'); vals.push(b.status); }
    if (newTrainer !== undefined) { sets.push('trainer_id = ?'); vals.push(newTrainer); }
    if (sets.length) {
      vals.push(client.id);
      const moved = newTrainer !== undefined && (newTrainer || null) !== (client.trainer_id || null);
      await db.tx(async (tx) => {
        await tx.run(`UPDATE clients SET ${sets.join(', ')} WHERE id = ?`, vals);
        // Who coaches a member is a staffing decision: it is audited in the
        // gym's log in the same transaction, like Manager Portal changes.
        if (moved) {
          await gymAudit(tx, {
            orgId: client.org_id, actor: { id: req.user.sub, role: req.user.role }, action: 'client.trainer_changed',
            entityType: 'client', entityId: client.id, before: { trainerId: client.trainer_id || null }, after: { trainerId: newTrainer }, ip: req.ip,
          });
        }
      }, { orgId: client.org_id });
    }
    if (b.weight !== undefined) {
      const d = dayKey();
      await db.run('INSERT INTO weight_logs (id, client_id, date, weight, source, created_at) VALUES (?, ?, ?, ?, ?, ?)',
        [id('wlg'), client.id, d, b.weight, 'manual', now()]);
      await db.run('UPDATE clients SET last_checkin_at = ? WHERE id = ?', [now(), client.id]);
    }
    res.json({ ok: true });
  });

  // ---- progress photos ----
  r.get('/:id/photos', async (req, res) => {
    const client = await resolveClient(db, req, res, req.params.id);
    if (!client) return;
    const { objectUrl } = await import('../storage.js');
    const rows = await db.q('SELECT id, view, taken_at, storage_key, data_url, is_before FROM progress_photos WHERE client_id = ? ORDER BY taken_at', [client.id]);
    res.json({ photos: rows.map((p) => ({
      id: p.id, view: p.view, taken_at: p.taken_at, is_before: p.is_before,
      imageUrl: objectUrl(p.storage_key) || p.data_url || null
    })) });
  });

  r.post('/:id/photos', validate(schemas.photo), async (req, res) => {
    const client = await resolveClient(db, req, res, req.params.id);
    if (!client) return;
    const photoId = id('pho');
    // Images are stored as private files (storage_key), never as base64 in the
    // DB. The client still sends a data URL; the server converts + validates it.
    const { saveImage } = await import('../storage.js');
    let storageKey = null;
    let storage = 'data_url';
    try {
      const saved = await saveImage({ dataUrl: req.body.data_url, clientId: client.id, scope: 'photos', fileId: photoId });
      storageKey = saved.storageKey;
      storage = saved.storage;
    } catch (e) {
      return res.status(400).json({ error: e.message });
    }
    await db.run(
      `INSERT INTO progress_photos (id, client_id, view, taken_at, storage_key, storage, is_before)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [photoId, client.id, req.body.view, req.body.taken_at || now(), storageKey, storage, req.body.is_before ? 1 : 0]);
    await track(db, { orgId: client.org_id, userId: req.user.sub, type: 'photo_uploaded', data: { clientId: client.id, storage } });
    res.status(201).json({ ok: true, imageUrl: `/uploads/${storageKey}` });
  });

  r.delete('/:id/photos/:photoId', async (req, res) => {
    const client = await resolveClient(db, req, res, req.params.id);
    if (!client) return;
    const row = await db.q1('SELECT storage_key FROM progress_photos WHERE id = ? AND client_id = ?', [req.params.photoId, client.id]);
    await db.run('DELETE FROM progress_photos WHERE id = ? AND client_id = ?', [req.params.photoId, client.id]);
    const { deleteObject } = await import('../storage.js');
    if (row?.storage_key) await deleteObject(row.storage_key);
    res.json({ ok: true });
  });

  // ---- weekly muscle volume analysis (trainer guidance) ----
  r.get('/:id/volume', async (req, res) => {
    const client = await resolveClient(db, req, res, req.params.id);
    if (!client) return;
    const days = Math.min(14, Math.max(1, parseInt(req.query.days) || 7));
    const { weeklyVolume } = await import('../services/volumeAnalysis.js');
    res.json({ volume: await weeklyVolume(db, client.id, { days }) });
  });

  // ---- client equipment profile ----
  r.get('/:id/equipment', async (req, res) => {
    const client = await resolveClient(db, req, res, req.params.id);
    if (!client) return;
    const { parseAvailable, checkExercises, EQUIPMENT_ITEMS } = await import('../services/equipment.js');
    const profile = await db.q1('SELECT equipment FROM client_profiles WHERE client_id = ?', [client.id]);
    const available = parseAvailable(profile?.equipment);
    // exercises in the client's active program (for this week's schedule)
    const prog = await db.q1('SELECT * FROM training_programs WHERE client_id = ? AND active = 1 LIMIT 1', [client.id]);
    let programExercises = [];
    if (prog) {
      const days = await db.q('SELECT template_id FROM training_days WHERE program_id = ? AND template_id IS NOT NULL', [prog.id]);
      const tplIds = days.map(d => d.template_id);
      if (tplIds.length) {
        programExercises = await db.q(
          `SELECT el.id, we.name, el.equipment FROM workout_exercises we
            LEFT JOIN exercise_library el ON el.id = we.exercise_id
            WHERE we.template_id IN (${tplIds.map(() => '?').join(',')})
            GROUP BY el.id, we.name, el.equipment`, tplIds);
      }
    }
    const issues = checkExercises(programExercises, profile?.equipment);
    res.json({
      items: EQUIPMENT_ITEMS,
      available: [...available],
      full_gym: available.has('full_gym'),
      issues
    });
  });

  // ---- training program ----
  r.get('/:id/program', async (req, res) => {
    const client = await resolveClient(db, req, res, req.params.id);
    if (!client) return;
    const prog = await db.q1(
      'SELECT * FROM training_programs WHERE client_id = ? AND active = 1 ORDER BY created_at DESC LIMIT 1', [client.id]);
    const days = prog ? await db.q('SELECT * FROM training_days WHERE program_id = ? ORDER BY day_of_week', [prog.id]) : [];
    res.json({ program: prog ? { ...prog, days } : null });
  });

  r.put('/:id/program', validate(z.object({
    name: z.string().min(1).max(100),
    split: z.string().max(50).default('CUSTOM'),
    goal: z.string().max(50).optional(),
    experience: z.string().max(50).optional(),
    equipment: z.string().max(200).optional(),
    days_per_week: z.number().int().min(1).max(7).optional(),
    days: z.array(z.object({
      day_of_week: z.number().int().min(0).max(6),
      name: z.string().min(1).max(60),
      focus_muscles: z.string().max(200).optional(),
      template_id: z.string().nullable().optional()
    })).max(7).default([])
  })), async (req, res) => {
    const client = await resolveClient(db, req, res, req.params.id);
    if (!client) return;
    // ---- program integrity validation (backend, not just UI) ----
    const b = req.body;
    const v = validateProgram(b);
    if (!v.ok) {
      return res.status(422).json({ error: 'Invalid training program', issues: v.errors });
    }
    const trainingDays = b.days.filter(d => d.template_id);
    // template_ids must exist in this org (tenant-safe)
    const tplIds = [...new Set(trainingDays.map(d => d.template_id))];
    const placeholders = tplIds.map(() => '?').join(',');
    const found = await db.q(
      `SELECT id FROM workout_templates WHERE id IN (${placeholders}) AND org_id = ?`, [...tplIds, client.org_id]);
    if (found.length !== tplIds.length) {
      return res.status(422).json({ error: 'One or more template_ids do not exist in this organization' });
    }

    const old = await db.q1('SELECT * FROM training_programs WHERE client_id = ? AND active = 1 LIMIT 1', [client.id]);
    if (old) {
      await db.run('UPDATE training_programs SET active = 0 WHERE id = ?', [old.id]);
    }
    const pId = id('tpr');
    await db.run(
      `INSERT INTO training_programs (id, org_id, client_id, trainer_id, name, split, goal, experience, equipment, days_per_week, active, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`,
      [pId, client.org_id, client.id, req.user.sub, b.name, b.split,
       b.goal || null, b.experience || null, b.equipment || null,
       b.days_per_week || trainingDays.length, now()]);
    for (let i = 0; i < b.days.length; i++) {
      const d = b.days[i];
      await db.run(
        `INSERT INTO training_days (id, program_id, day_of_week, name, focus_muscles, template_id, position)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id('tdy'), pId, d.day_of_week, d.name, d.focus_muscles || null, d.template_id || null, i]);
    }
    await track(db, { orgId: client.org_id, userId: req.user.sub, type: 'program_assigned', data: { clientId: client.id, programId: pId, split: b.split } });
    res.status(201).json({ id: pId });
  });

  return r;
}
