// ============================================================
// PRIVATE CONCERNS -- /api/concerns
//
//   GET    /options        what the form offers this caller (client/trainer)
//   POST   /               raise a concern (client/trainer of a gym)
//   GET    /mine           the caller's own concerns ("My concerns")
//   GET    /gym            the owner's list: filters, pages, open count
//   GET    /trainer        a trainer's read-only list (allowlisted categories)
//   GET    /:id            one concern, shaped for the caller's audience
//   GET    /:id/photo      its photo, through the same access check
//   PATCH  /:id/status     owner only
//   POST   /:id/seen       author only: clears the "Updated" badge
//
// Every decision goes through services/concerns/access.js, which reads
// the visibility table in services/concerns/policy.js. The caller's role
// and gym come from the database there, never from the body or query.
//
// A concern the caller may not see is a 404, never a 403, so a guessed id
// says nothing about whether it exists. The list endpoints filter in SQL.
//
// NOTHING HERE LOGS A MESSAGE BODY. Concerns are not written to the
// community tables, the event log, notifications (beyond a content-free
// "status changed" note to the author) or any cache shared across users;
// responses are sent with Cache-Control: private, no-store.
// ============================================================
import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../auth.js';
import { config } from '../config.js';
import { id, now } from '../ids.js';
import { saveImage, deleteObject, getObjectStream, localObjectPath, STORAGE_DRIVER } from '../storage.js';
import {
  CONCERN_CATEGORIES, CONCERN_STATUSES, CATEGORY_LABELS, MESSAGE_MIN, MESSAGE_MAX,
  DAILY_LIMIT, DAILY_WINDOW_MS, PHOTO_MAX_BYTES, PHOTO_MIME_TYPES,
  anonymousAllowed, formOptions, isKnownCategory,
} from '../services/concerns/policy.js';
import {
  resolveConcernActor, canSubmit, submittableCategories, concernAudience,
  canChangeStatus, gymListFilter,
} from '../services/concerns/access.js';
import { toAuthor, toOwner, toTrainer } from '../services/concerns/serializers.js';

/** @typedef {import('../services/concerns/access.js').Db} Db */
/** @typedef {import('../services/concerns/access.js').ConcernRow} ConcernRow */
/** @typedef {import('../services/concerns/access.js').ConcernActor} ConcernActor */
/** @typedef {import('express').Request} Request */
/** @typedef {import('express').Response} Response */

const NOT_FOUND = { error: 'Not found' };
/** @type {Record<string, string>} */
const PHOTO_CONTENT_TYPES = { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
const STATUS_LABELS = /** @type {const} */ ({ open: 'Open', in_progress: 'In progress', resolved: 'Resolved' });

/** Columns every handler reads. Never `SELECT *`: a column added to the
 *  table later must not flow anywhere by default. */
const COLS = 'id, org_id, author_user_id, category, message, photo_key, is_anonymous, status, author_unseen_update, created_at, updated_at, status_updated_at';

const createSchema = z.object({
  category: z.enum(/** @type {[string, ...string[]]} */ ([...CONCERN_CATEGORIES])),
  message: z.string().trim()
    .min(MESSAGE_MIN, `Please write at least ${MESSAGE_MIN} characters`)
    .max(MESSAGE_MAX, `Please keep it under ${MESSAGE_MAX} characters`),
  is_anonymous: z.boolean().optional().default(false),
  // A data URL (the same shape every other upload in this app sends).
  // Bounded here so an absurd payload is refused before it is decoded.
  photo: z.string().max(Math.ceil(PHOTO_MAX_BYTES * 1.4) + 100).nullish(),
}).strict();

const statusSchema = z.object({
  status: z.enum(/** @type {[string, ...string[]]} */ ([...CONCERN_STATUSES])),
}).strict();

const ownerListQuery = z.object({
  status: z.enum(/** @type {[string, ...string[]]} */ ([...CONCERN_STATUSES])).optional(),
  category: z.enum(/** @type {[string, ...string[]]} */ ([...CONCERN_CATEGORIES])).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});

const trainerListQuery = z.object({
  status: z.enum(/** @type {[string, ...string[]]} */ ([...CONCERN_STATUSES])).optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
  offset: z.coerce.number().int().min(0).max(100000).default(0),
});

/** COUNT() is a bigint string on Postgres. @param {unknown} v */
const int = (v) => { const n = Number(v); return Number.isFinite(n) ? n : 0; };

/** Concern responses are personal: never cached by a browser, proxy or CDN.
 *  @param {Response} res */
function privateNoStore(res) {
  res.setHeader('Cache-Control', 'private, no-store');
}

/** Is a photo something this deployment can store? 'local' cannot persist
 *  anything in production (see storage.js), so the form hides the picker. */
function photosEnabled() {
  return !(config.nodeEnv === 'production' && STORAGE_DRIVER === 'local');
}

/**
 * Validate a photo data URL by declared type, by real file signature and by
 * decoded size. Returns null when it is acceptable, else a message.
 * @param {string} dataUrl
 */
function photoProblem(dataUrl) {
  const m = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/=]+)$/i.exec(dataUrl);
  if (!m) return 'That photo could not be read. Use a JPG, PNG or WebP image.';
  const mime = m[1].toLowerCase();
  if (!PHOTO_MIME_TYPES.includes(mime)) return 'Photos must be JPG, PNG or WebP.';
  const buf = Buffer.from(m[2], 'base64');
  if (!buf.length) return 'That photo is empty.';
  if (buf.length > PHOTO_MAX_BYTES) return 'Photos must be 5 MB or smaller.';
  const isJpeg = buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  const isPng = buf.length > 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  const isWebp = buf.length > 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP';
  const ok = (mime === 'image/jpeg' && isJpeg) || (mime === 'image/png' && isPng) || (mime === 'image/webp' && isWebp);
  return ok ? null : "That file doesn't look like the image type it claims to be.";
}

/** @param {Db} db */
export default function concernRoutes(db) {
  const r = Router();
  r.use(requireAuth);
  r.use((_req, res, next) => { privateNoStore(res); next(); });

  /** @param {Request} req */
  const actorFor = (req) => resolveConcernActor(db, /** @type {{ sub?: string, org?: string | null }} */ (req.user));

  /** @param {string} concernId @returns {Promise<ConcernRow | null>} */
  const loadConcern = async (concernId) => {
    const row = await db.q1(`SELECT ${COLS} FROM private_concerns WHERE id = ?`, [concernId]);
    return /** @type {ConcernRow | null} */ (row);
  };

  /** The owner's view needs the author, read only when NOT anonymous --
   *  for an anonymous concern no identifying column is even selected.
   *  @param {ConcernRow} row */
  const ownerView = async (row) => {
    if (Number(row.is_anonymous)) return toOwner(row, null);
    const u = await db.q1('SELECT id, name, email, phone, avatar FROM users WHERE id = ?', [row.author_user_id]);
    return toOwner(row, u ? {
      id: String(u.id),
      name: u.name == null ? null : String(u.name),
      email: u.email == null ? null : String(u.email),
      phone: u.phone == null ? null : String(u.phone),
      avatar: u.avatar == null ? null : String(u.avatar),
    } : null);
  };

  /** @param {'author' | 'owner' | 'trainer'} audience @param {ConcernRow} row */
  const serialize = async (audience, row) => {
    if (audience === 'author') return toAuthor(row);
    if (audience === 'owner') return ownerView(row);
    return toTrainer(row);
  };

  // ---- the form ----
  r.get('/options', async (req, res) => {
    const actor = await actorFor(req);
    if (actor.kind !== 'client' && actor.kind !== 'trainer') return res.status(404).json(NOT_FOUND);
    res.json({ ...formOptions(actor.kind), photo_enabled: photosEnabled() });
  });

  // ---- raise a concern ----
  r.post('/', async (req, res) => {
    const actor = await actorFor(req);
    if (!canSubmit(actor) || !actor.userId || !actor.gymId) return res.status(404).json(NOT_FOUND);

    const parsed = createSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      // Issue paths and messages only -- never the submitted text.
      const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`);
      return res.status(422).json({ error: 'Validation failed', issues });
    }
    const body = parsed.data;
    if (!submittableCategories(actor).includes(/** @type {never} */ (body.category))) {
      return res.status(422).json({ error: 'Validation failed', issues: ['category: That category is not available to you'] });
    }
    if (body.is_anonymous && !anonymousAllowed(body.category)) {
      return res.status(422).json({ error: 'Validation failed', issues: ['is_anonymous: Only trainer feedback can be sent anonymously'] });
    }

    if (body.photo) {
      if (!photosEnabled()) return res.status(422).json({ error: 'Validation failed', issues: ['photo: Photos cannot be attached right now'] });
      const problem = photoProblem(body.photo);
      if (problem) return res.status(422).json({ error: 'Validation failed', issues: [`photo: ${problem}`] });
    }

    // Rolling 24h limit, counted in the database (no extra infrastructure).
    const since = new Date(Date.now() - DAILY_WINDOW_MS).toISOString();
    const recent = await db.q1(
      'SELECT COUNT(*) AS n FROM private_concerns WHERE author_user_id = ? AND created_at > ?',
      [actor.userId, since]);
    if (int(recent?.n) >= DAILY_LIMIT) {
      return res.status(429).json({
        error: 'rate_limited',
        message: `You've sent ${DAILY_LIMIT} concerns in the last 24 hours. Please try again tomorrow, or speak to the front desk if it's urgent.`,
      });
    }

    const concernId = id('cnc');
    let photoKey = null;
    if (body.photo) {
      try {
        // Key: concerns/<gym>/<random concern id>.<ext>. Never served by
        // the generic /uploads route (it refuses this prefix); only by
        // GET /:id/photo below.
        const saved = await saveImage({ dataUrl: body.photo, clientId: actor.gymId, scope: 'concerns', fileId: concernId });
        photoKey = saved.storageKey;
      } catch (e) {
        const msg = e instanceof Error ? e.message : 'That photo could not be saved';
        return res.status(422).json({ error: 'Validation failed', issues: [`photo: ${msg}`] });
      }
    }

    const ts = now();
    try {
      await db.run(
        `INSERT INTO private_concerns
           (id, org_id, author_user_id, category, message, photo_key, is_anonymous, status, author_unseen_update, created_at, updated_at, status_updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'open', 0, ?, ?, ?)`,
        [concernId, actor.gymId, actor.userId, body.category, body.message, photoKey, body.is_anonymous ? 1 : 0, ts, ts, ts]);
    } catch (e) {
      if (photoKey) await deleteObject(photoKey);
      throw e;
    }
    const row = await loadConcern(concernId);
    if (!row) return res.status(500).json({ error: 'Could not save your concern' });
    res.status(201).json({ concern: toAuthor(row) });
  });

  // ---- my concerns ----
  r.get('/mine', async (req, res) => {
    const actor = await actorFor(req);
    if (actor.kind === 'none' || !actor.userId) return res.status(404).json(NOT_FOUND);
    const rows = /** @type {ConcernRow[]} */ (await db.q(
      `SELECT ${COLS} FROM private_concerns WHERE author_user_id = ? ORDER BY created_at DESC LIMIT 100`,
      [actor.userId]));
    const concerns = rows.map(toAuthor);
    res.json({ concerns, unseen_count: concerns.filter((c) => c.has_unseen_update).length });
  });

  // ---- the owner's list ----
  r.get('/gym', async (req, res) => {
    const actor = await actorFor(req);
    const filter = actor.kind === 'owner' ? gymListFilter(actor) : null;
    if (!filter) return res.status(404).json(NOT_FOUND);
    const q = ownerListQuery.safeParse(req.query);
    if (!q.success) return res.status(422).json({ error: 'Validation failed', issues: q.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
    const { status, category, limit, offset } = q.data;

    let where = filter.where;
    /** @type {(string | number)[]} */
    const params = [...filter.params];
    if (status) { where += ' AND status = ?'; params.push(status); }
    if (category) { where += ' AND category = ?'; params.push(category); }

    // Author identity is joined in SQL and NULLed for anonymous rows
    // inside the query, so an anonymous author's details never leave the
    // database on this path.
    const rows = await db.q(
      `SELECT c.id, c.org_id, c.author_user_id, c.category, c.message, c.photo_key, c.is_anonymous, c.status,
              c.author_unseen_update, c.created_at, c.updated_at, c.status_updated_at,
              CASE WHEN c.is_anonymous = 0 THEN u.id END     AS a_id,
              CASE WHEN c.is_anonymous = 0 THEN u.name END   AS a_name,
              CASE WHEN c.is_anonymous = 0 THEN u.email END  AS a_email,
              CASE WHEN c.is_anonymous = 0 THEN u.phone END  AS a_phone,
              CASE WHEN c.is_anonymous = 0 THEN u.avatar END AS a_avatar
         FROM (SELECT ${COLS} FROM private_concerns WHERE ${where}) c
         LEFT JOIN users u ON u.id = c.author_user_id
        ORDER BY c.created_at DESC
        LIMIT ? OFFSET ?`,
      [...params, limit + 1, offset]);
    const page = rows.slice(0, limit);
    const concerns = page.map((row) => {
      const a = row.a_id ? {
        id: String(row.a_id),
        name: row.a_name == null ? null : String(row.a_name),
        email: row.a_email == null ? null : String(row.a_email),
        phone: row.a_phone == null ? null : String(row.a_phone),
        avatar: row.a_avatar == null ? null : String(row.a_avatar),
      } : null;
      return toOwner(/** @type {ConcernRow} */ (/** @type {unknown} */ (row)), a);
    });
    const open = await db.q1(`SELECT COUNT(*) AS n FROM private_concerns WHERE ${filter.where} AND status = 'open'`, filter.params);
    res.json({ concerns, open_count: int(open?.n), has_more: rows.length > limit, limit, offset });
  });

  // ---- a trainer's read-only list ----
  r.get('/trainer', async (req, res) => {
    const actor = await actorFor(req);
    const filter = actor.kind === 'trainer' ? gymListFilter(actor) : null;
    if (!filter) return res.status(404).json(NOT_FOUND);
    const q = trainerListQuery.safeParse(req.query);
    if (!q.success) return res.status(422).json({ error: 'Validation failed', issues: q.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
    const { status, limit, offset } = q.data;
    let where = filter.where;
    /** @type {(string | number)[]} */
    const params = [...filter.params];
    if (status) { where += ' AND status = ?'; params.push(status); }
    const rows = /** @type {ConcernRow[]} */ (await db.q(
      `SELECT ${COLS} FROM private_concerns WHERE ${where} ORDER BY created_at DESC LIMIT ? OFFSET ?`,
      [...params, limit + 1, offset]));
    res.json({ concerns: rows.slice(0, limit).map(toTrainer), has_more: rows.length > limit, limit, offset });
  });

  // ---- one concern ----
  r.get('/:id', async (req, res) => {
    const actor = await actorFor(req);
    const row = await loadConcern(String(req.params.id));
    const audience = row ? concernAudience(actor, row) : null;
    if (!row || !audience) return res.status(404).json(NOT_FOUND);
    res.json({ concern: await serialize(audience, row), audience });
  });

  // ---- its photo ----
  r.get('/:id/photo', async (req, res) => {
    const actor = await actorFor(req);
    const row = await loadConcern(String(req.params.id));
    if (!row || !concernAudience(actor, row) || !row.photo_key) return res.status(404).json(NOT_FOUND);
    if (STORAGE_DRIVER === 's3') {
      const obj = await getObjectStream(row.photo_key);
      if (!obj) return res.status(404).json(NOT_FOUND);
      res.setHeader('Content-Type', obj.contentType);
      /** @type {NodeJS.ReadableStream} */ (obj.body).pipe(res);
      return;
    }
    const abs = localObjectPath(row.photo_key);
    if (!abs || !fs.existsSync(abs)) return res.status(404).json(NOT_FOUND);
    // Streamed directly rather than res.sendFile, whose dotfile rule
    // refuses any path with a dot-folder in it (a checkout under .claude/).
    const ext = path.extname(abs).slice(1).toLowerCase();
    res.setHeader('Content-Type', PHOTO_CONTENT_TYPES[ext] || 'application/octet-stream');
    fs.createReadStream(abs).on('error', () => { if (!res.headersSent) res.status(404).json(NOT_FOUND); else res.end(); }).pipe(res);
  });

  // ---- status (owner only) ----
  r.patch('/:id/status', async (req, res) => {
    const actor = await actorFor(req);
    const row = await loadConcern(String(req.params.id));
    // Not the owner of this concern's gym: indistinguishable from "no such
    // concern" -- including for the trainer who can read it.
    if (!row || !canChangeStatus(actor, row)) return res.status(404).json(NOT_FOUND);
    const parsed = statusSchema.safeParse(req.body ?? {});
    if (!parsed.success) return res.status(422).json({ error: 'Validation failed', issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
    const next = parsed.data.status;
    if (next !== row.status) {
      const ts = now();
      await db.run(
        `UPDATE private_concerns SET status = ?, status_updated_at = ?, updated_at = ?, author_unseen_update = 1
          WHERE id = ? AND org_id = ?`,
        [next, ts, ts, row.id, actor.gymId]);
      await notifyAuthor(db, row, /** @type {keyof typeof STATUS_LABELS} */ (next));
    }
    const fresh = await loadConcern(row.id);
    if (!fresh) return res.status(404).json(NOT_FOUND);
    res.json({ concern: await ownerView(fresh) });
  });

  // ---- the author has seen the update ----
  r.post('/:id/seen', async (req, res) => {
    const actor = await actorFor(req);
    const row = await loadConcern(String(req.params.id));
    if (!row || concernAudience(actor, row) !== 'author') return res.status(404).json(NOT_FOUND);
    await db.run('UPDATE private_concerns SET author_unseen_update = 0 WHERE id = ? AND author_user_id = ?', [row.id, actor.userId]);
    res.json({ ok: true });
  });

  return r;
}

/**
 * Tell the author their concern moved, through the app's existing in-app
 * notification list. The note says WHICH concern by category and date
 * only -- never the message -- and goes to the author alone. Best-effort:
 * the "Updated" badge in My concerns is the record that never fails.
 * @param {Db} db
 * @param {ConcernRow} row
 * @param {'open' | 'in_progress' | 'resolved'} status
 */
async function notifyAuthor(db, row, status) {
  try {
    const author = await db.q1('SELECT role FROM users WHERE id = ?', [row.author_user_id]);
    const link = author?.role === 'TRAINER' ? '/app/trainer/concerns' : '/app/client/profile#my-concerns';
    const what = isKnownCategory(row.category) ? CATEGORY_LABELS[/** @type {keyof typeof CATEGORY_LABELS} */ (row.category)].toLowerCase() : 'concern';
    await db.run(
      `INSERT INTO notifications (id, org_id, user_id, type, title, body, data_json, read, created_at)
       VALUES (?, ?, ?, 'concern_status', ?, ?, ?, 0, ?)`,
      [id('ntf'), row.org_id, row.author_user_id, 'Update on your concern',
        `Your ${what} report is now ${STATUS_LABELS[status].toLowerCase()}.`,
        JSON.stringify({ link, concern_id: row.id }), now()]);
  } catch { /* best-effort: never fail the status change */ }
}
