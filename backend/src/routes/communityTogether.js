// The routes a gym community and a friend community share: who trained
// today, cheers, planned sessions and duels. Mounted twice, under
// /api/community/... and /api/communities/:id/..., with the only thing that
// differs -- how the caller is let in -- passed as `room`.
import { z } from 'zod';
import { validate } from '../validate.js';
import { CommunityError } from '../services/friendCommunities/core.js';
import {
  together, setCheers, createPlan, setGoing, cancelPlan, askDuel, answerDuel, endDuel,
} from '../services/communityTogether.js';

const idParam = z.string().min(1).max(64);

/**
 * @param {import('express').Router} r
 * @param {object} o
 * @param {string} o.base          '' for the gym, '/:id' for a friend community
 * @param {Function} o.room        (req) => room, or throws CommunityError
 * @param {Function} o.writeLimit  the caller's own write limiter
 */
export function mountTogether(r, db, { base, room, writeLimit }) {
  const handle = (status, fn) => async (req, res, next) => {
    try {
      const out = await fn(await room(req), req);
      res.status(status).json(out);
    } catch (e) {
      if (e instanceof CommunityError) return res.status(e.status).json({ error: e.message, reason: e.code });
      return next(e);
    }
  };

  r.get(`${base}/together`, handle(200, (at, req) => together(db, at, { tz: req.tz })));

  r.post(`${base}/cheers`, writeLimit, validate(z.object({
    client_ids: z.array(idParam).min(1).max(40),
    on: z.boolean().default(true),
  })), handle(200, (at, req) => setCheers(db, at, { clientIds: req.body.client_ids, on: req.body.on, tz: req.tz })));

  r.post(`${base}/plans`, writeLimit, validate(z.object({
    title: z.string().max(200),
    day: z.string().max(10),
    time: z.string().max(5),
    place: z.string().max(200).nullish(),
  })), handle(201, (at, req) => createPlan(db, at, { ...req.body, tz: req.tz })));
  r.delete(`${base}/plans/:planId`, writeLimit,
    handle(200, (at, req) => cancelPlan(db, at, { planId: req.params.planId, tz: req.tz })));
  r.post(`${base}/plans/:planId/going`, writeLimit, validate(z.object({ on: z.boolean().default(true) })),
    handle(200, (at, req) => setGoing(db, at, { planId: req.params.planId, on: req.body.on, tz: req.tz })));

  r.post(`${base}/duels`, writeLimit, validate(z.object({
    client_id: idParam,
    metric: z.string().max(20),
    days: z.number().int(),
  })), handle(201, (at, req) => askDuel(db, at, {
    opponentId: req.body.client_id, metric: req.body.metric, days: req.body.days, tz: req.tz,
  })));
  r.post(`${base}/duels/:duelId/answer`, writeLimit, validate(z.object({ accept: z.boolean() })),
    handle(200, (at, req) => answerDuel(db, at, { duelId: req.params.duelId, accept: req.body.accept, tz: req.tz })));
  r.delete(`${base}/duels/:duelId`, writeLimit,
    handle(200, (at, req) => endDuel(db, at, { duelId: req.params.duelId, tz: req.tz })));
}
