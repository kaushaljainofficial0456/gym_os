import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole, orgScope } from '../auth.js';
import { requirePermission } from '../permissions.js';
import { validate } from '../validate.js';
import { rateLimit } from '../rateLimit.js';
import { dayKey, DEFAULT_TZ } from '../utils/time.js';
import { answerOwner, assistantStatus } from '../services/assistant/ownerAssistant.js';
import { sendMemberReminders, MAX_REMINDERS_PER_SEND } from '../services/assistant/reminders.js';
import { REMINDER_GROUPS } from '../services/assistant/ownerTools.js';

/* ---- /api/assistant — "Ask Barbell", the owner's assistant ----
 *
 * Owner-only for the same reason /dashboard/pulse is: every answer is
 * gym-wide money and roster data. Gated here, not in the UI, so a
 * trainer or member calling the endpoint directly gets a 403, not data.
 *
 * Two endpoints, deliberately split: /ask can only READ (and draft), and
 * /reminders is the one write, with its own permission, a tighter rate
 * limit, and its own re-validation of every member id. A chat answer can
 * never send anything by itself. See services/assistant/ for the rest.
 *
 * `deps` exists for tests (an injected model call); production passes
 * nothing and gets the configured provider.
 */
export default function assistantRoutes(db, deps = {}) {
  const r = Router();
  r.use(requireAuth, requireRole('GYM_OWNER', 'SUPER_ADMIN'), orgScope);
  // SUPER_ADMIN's token carries no org, and every answer here is about
  // exactly one gym -- there is nothing meaningful to say without one.
  r.use((req, res, next) => (req.orgId ? next()
    : res.status(400).json({ error: 'The assistant answers for one gym. Sign in as that gym\'s owner.' })));

  async function context(req) {
    const [settings, org] = await Promise.all([
      db.q1('SELECT brand_name FROM gym_settings WHERE org_id = ?', [req.orgId]).catch(() => null),
      db.q1('SELECT name FROM organizations WHERE id = ?', [req.orgId]),
    ]);
    // 'Barbell' is the settings default, not something the owner chose.
    const brand = settings?.brand_name && settings.brand_name !== 'Barbell' ? settings.brand_name : null;
    const tz = req.tz || DEFAULT_TZ;
    return { orgId: req.orgId, userId: req.user.sub, tz, today: dayKey(new Date(), tz), gymName: brand || org?.name || null };
  }

  r.get('/status', async (_req, res) => {
    res.json(await assistantStatus());
  });

  const askLimit = rateLimit({ windowMs: 60_000, max: 30, keyFn: (req) => req.user?.sub || 'anon' });
  r.post('/ask', askLimit, requirePermission('members.view'), validate(z.object({
    text: z.string().max(500),
    history: z.array(z.object({
      role: z.enum(['user', 'assistant']),
      text: z.string().max(4000),
      tool: z.string().max(40).nullable().optional(),
      args: z.record(z.any()).nullable().optional(),
    })).max(20).optional(),
  })), async (req, res) => {
    const ctx = await context(req);
    res.json(await answerOwner(db, ctx, req.body, deps));
  });

  const sendLimit = rateLimit({ windowMs: 60_000, max: 10, keyFn: (req) => req.user?.sub || 'anon' });
  r.post('/reminders', sendLimit, requirePermission('members.manage'), validate(z.object({
    reason: z.enum(REMINDER_GROUPS),
    memberIds: z.array(z.string().min(1).max(64)).min(1).max(MAX_REMINDERS_PER_SEND),
  })), async (req, res) => {
    const ctx = await context(req);
    const out = await sendMemberReminders(db, {
      orgId: ctx.orgId, senderId: req.user.sub, reason: req.body.reason,
      memberIds: req.body.memberIds, today: ctx.today, gymName: ctx.gymName,
    });
    if (!out.ok) return res.status(422).json({ error: out.error });
    res.json(out);
  });

  return r;
}
