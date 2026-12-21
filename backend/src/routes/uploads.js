// ============================================================
// PRIVATE UPLOADS -- GET /uploads/<key>
//
// Progress photos and label scans are served only to the person they
// belong to and to that gym's staff, re-checked on every request (never a
// public static mount, never a presigned URL). Keys look like
//   photos/<client_id>/<file>   tmp/<client_id>/<file>   (legacy) <client_id>/<file>
//
// WHY THE PATH IS PARSED STRICTLY (2026-12 audit). The handler used to read
// the owner from the raw path's segments and THEN resolve the path to a
// file. Express does not normalise dot segments, so
//   /uploads/photos/<my_client_id>/../<their_client_id>/<file>
// passed the ownership check as <my_client_id> while path.resolve() served
// <their_client_id>'s photo. A key the app wrote never contains '.', '..',
// an empty segment, a backslash or a percent escape, so any of those is
// refused before authorisation is even attempted -- the owner that is
// checked is then, by construction, the owner of the object that is read.
// ============================================================
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Router } from 'express';
import { requireAuth } from '../auth.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const UPLOADS_ROOT = path.resolve(__dirname, '..', '..', 'data', 'uploads');

// One segment of a stored key: starts with a letter or digit (so '.' and
// '..' can never match), then letters, digits, '_', '-', '.'.
const SEGMENT = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const SCOPES = new Set(['photos', 'tmp']);

/**
 * Parse the path under /uploads into the storage key and the client who
 * owns it, or null when it is not a key this app could have written.
 * Pure, so the rules are unit-testable without a server.
 */
export function parseUploadPath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  const rel = rawPath.replace(/^\/+/, '');
  if (!rel || rel.length > 400) return null;
  const seg = rel.split('/');
  if (!seg.every((s) => SEGMENT.test(s))) return null;
  // Private concern photos are served ONLY by GET /api/concerns/:id/photo,
  // which runs the concern's own access check. Never through here.
  if (seg[0] === 'concerns') return null;
  if (SCOPES.has(seg[0])) {
    if (seg.length !== 3) return null;
    return { rel, owner: seg[1] };
  }
  if (seg.length !== 2) return null;
  return { rel, owner: seg[0] };
}

/** Who may see a client's uploads: the client, their gym's owner (or the
 *  platform admin), or the trainer assigned to them. */
export function canViewUpload(user, client) {
  if (!user || !client) return false;
  if (client.user_id === user.sub) return true;
  if (user.role === 'SUPER_ADMIN') return true;
  if (user.role === 'GYM_OWNER' && client.org_id === user.org) return true;
  return user.role === 'TRAINER' && client.org_id === user.org && client.trainer_id === user.sub;
}

export default function uploadsRoutes(db, { uploadsRoot = UPLOADS_ROOT } = {}) {
  const r = Router();
  r.use(requireAuth, async (req, res) => {
    const parsed = parseUploadPath(req.path);
    if (!parsed) return res.status(400).json({ error: 'Bad upload path' });
    const client = await db.q1('SELECT id, org_id, user_id, trainer_id FROM clients WHERE id = ?', [parsed.owner]);
    if (!client) return res.status(404).json({ error: 'Not found' });
    if (!canViewUpload(req.user, client)) return res.status(403).json({ error: 'Forbidden' });

    // The s3 driver streams through this process rather than redirecting to
    // a presigned URL: a presigned URL is a bearer credential of its own,
    // and the ownership check above would stop being "on every access".
    const { STORAGE_DRIVER, getObjectStream } = await import('../storage.js');
    if (STORAGE_DRIVER === 's3') {
      const obj = await getObjectStream(parsed.rel);
      if (!obj) return res.status(404).json({ error: 'Not found' });
      res.setHeader('Content-Type', obj.contentType);
      obj.body.pipe(res);
      return;
    }

    const root = path.resolve(uploadsRoot) + path.sep;
    const abs = path.resolve(root, parsed.rel);
    // Belt and braces: parseUploadPath already makes escaping impossible.
    if (!abs.startsWith(root)) return res.status(403).json({ error: 'Forbidden' });
    res.sendFile(abs, (err) => { if (err && !res.headersSent) res.status(404).json({ error: 'Not found' }); });
  });
  return r;
}
