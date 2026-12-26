// PUBLIC: one "somebody opened the site" note per page load, from the
// landing page and the app's signed-out pages (frontend/site/visit.js).
// Always answers 204: a page must never depend on it, and the caller learns
// nothing. What is and is not kept: services/platform/visits.js.
import { Router } from 'express';
import { z } from 'zod';
import { rateLimit } from '../rateLimit.js';
import { validate } from '../validate.js';
import { recordVisit } from '../services/platform/visits.js';

export default function visitRoutes(db) {
  const r = Router();
  r.post('/', rateLimit({ windowMs: 60_000, max: 30, keyFn: (req) => req.ip || 'anon' }), validate(z.object({
    path: z.string().max(300).optional(), referrer: z.string().max(1000).optional(), utm: z.string().max(200).optional(),
  })), async (req, res) => {
    // Signed in: already counted as an active person, not a visitor.
    if (!req.cookies?.sk_token) {
      await recordVisit(db, { ...req.body, ip: req.ip, userAgent: String(req.headers['user-agent'] || '').slice(0, 400) });
    }
    res.status(204).end();
  });
  return r;
}
