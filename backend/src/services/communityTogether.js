// ============================================================
// COMMUNITY TOGETHER — who trained today, cheers, planned sessions, duels.
//
// Gym communities and friend communities get the same feature from the same
// code. The route layer resolves WHO is asking and WHERE into a "room"
// (routes/communityTogether.js); nothing here reads a request.
//
// WHAT MEMBERS LEARN ABOUT EACH OTHER HERE IS NOT NEW. "Trained today" is
// the last-active day the member list already shows, for the same people:
// opted-in members in a gym, members who share their stats in a friend
// group. No session name, time or exercise is sent -- those reach a
// community only when someone shares them. There is deliberately no list of
// who has NOT trained.
//
// SCORES ARE DERIVED. A duel stores its terms; the score is the same
// measure the challenges and boards use, read when asked. Someone who
// leaves or stops sharing drops out of every query here by the join.
// ============================================================
import { id, now } from '../ids.js';
import { shiftDayKey, todayKey } from '../utils/time.js';
import { memberValues } from './communitySocial.js';
import {
  fail, int, cleanText, clientName, notifyClient, notifyMember, notifyMembers,
} from './friendCommunities/core.js';

export const DUEL_METRICS = Object.freeze(['workouts', 'active_days', 'volume', 'prs']);
export const DUEL_DAYS = Object.freeze([3, 7, 14, 30]);
/** How long an unanswered request stays open, and a result stays up. */
const DUEL_ANSWER_DAYS = 7;
const DUEL_RESULT_DAYS = 7;
const MAX_OPEN_DUELS = 5;
const OTHERS_DUELS = 6;

const PLAN_AHEAD_DAYS = 14;
const MAX_OPEN_PLANS = 5;
const PLANS_SHOWN = 12;
/** A session that started an hour ago is still one you can walk into. */
const PLAN_LINGERS_MIN = 90;

const TRAINED_SHOWN = 40;

/** Everyone who can see this room, whether or not they share their stats. */
function present(room, alias, col) {
  if (room.kind === 'gym') return room.scope.member(alias, col, { strict: true });
  return {
    sql: `JOIN community_memberships ${alias} ON ${alias}.client_id = ${col}`
      + ` AND ${alias}.community_id = ? AND ${alias}.status = 'active'`,
    params: [room.communityId],
  };
}

/** Members whose training counts here (they opted in, or share stats). */
const counted = (room, alias, col) => room.scope.member(alias, col, { strict: true });

const nameJoin = (col) => `JOIN clients nc ON nc.id = ${col} JOIN users nu ON nu.id = nc.user_id`;
const marks = (list) => list.map(() => '?').join(',');

/** Minutes since midnight, now, where the member is. */
function minutesNow(tz) {
  const [h, m] = new Date().toLocaleTimeString('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit' }).split(':');
  return (Number(h) % 24) * 60 + Number(m);
}
const minutesOf = (time) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

// ---------------- who trained today, and cheers ----------------

async function trainedToday(db, room, today) {
  const m = counted(room, 'cm', 'w.client_id');
  const from = present(room, 'pm', 'ch.client_id');
  const [rows, cheers, follows] = await Promise.all([
    db.q(
      `SELECT w.client_id, nu.name, MAX(w.completed_at) AS at
         FROM workouts w ${m.sql} ${nameJoin('w.client_id')}
        WHERE w.status = 'completed' AND w.scheduled_date = ?
        GROUP BY w.client_id, nu.name`,
      [...m.params, today]),
    db.q(
      `SELECT ch.to_client_id, ch.client_id, nu.name
         FROM community_cheers ch ${from.sql} ${nameJoin('ch.client_id')}
        WHERE ch.scope_key = ? AND ch.day = ?
        ORDER BY ch.created_at ASC, ch.id ASC`,
      [...from.params, room.key, today]),
    room.kind === 'gym'
      ? db.q('SELECT following_id FROM community_follows WHERE follower_id = ? AND org_id = ?', [room.clientId, room.orgId])
      : [],
  ]);
  const followed = new Set(follows.map((f) => f.following_id));
  const cheerOf = new Map();
  for (const c of cheers) {
    if (!cheerOf.has(c.to_client_id)) cheerOf.set(c.to_client_id, []);
    cheerOf.get(c.to_client_id).push(c);
  }
  // You, then the people you follow, then whoever finished most recently.
  const place = (r) => (r.client_id === room.clientId ? 0 : followed.has(r.client_id) ? 1 : 2);
  const sorted = [...rows].sort((a, b) => place(a) - place(b)
    || String(b.at || '').localeCompare(String(a.at || ''))
    || a.client_id.localeCompare(b.client_id));
  return {
    count: rows.length,
    youTrained: rows.some((r) => r.client_id === room.clientId),
    yourCheers: (cheerOf.get(room.clientId) || []).map((c) => c.name || 'Member'),
    people: sorted.slice(0, TRAINED_SHOWN).map((r) => ({
      clientId: r.client_id,
      name: r.name || 'Member',
      isYou: r.client_id === room.clientId,
      cheers: cheerOf.get(r.client_id)?.length || 0,
      cheered: (cheerOf.get(r.client_id) || []).some((c) => c.client_id === room.clientId),
    })),
  };
}

/**
 * Cheer members who trained today (or take it back). Only people the
 * "trained today" list would show can be cheered, so an id from anywhere
 * else is simply not in the answer.
 */
export async function setCheers(db, room, { clientIds, on, tz }) {
  const today = todayKey(tz);
  const wanted = [...new Set(clientIds)].filter((c) => c !== room.clientId);
  if (!wanted.length) fail(422, 'no_one_to_cheer', 'Choose someone else to cheer');
  if (!on) {
    await db.run(
      `DELETE FROM community_cheers WHERE scope_key = ? AND day = ? AND client_id = ? AND to_client_id IN (${marks(wanted)})`,
      [room.key, today, room.clientId, ...wanted]);
    return { cheered: [] };
  }
  const m = counted(room, 'cm', 'w.client_id');
  const valid = (await db.q(
    `SELECT DISTINCT w.client_id FROM workouts w ${m.sql}
      WHERE w.status = 'completed' AND w.scheduled_date = ? AND w.client_id IN (${marks(wanted)})`,
    [...m.params, today, ...wanted])).map((r) => r.client_id);
  if (!valid.length) fail(409, 'not_trained', 'They have not finished a workout today');

  const fresh = [];
  for (const to of valid) {
    const r = await db.run(
      `INSERT INTO community_cheers (id, scope_key, org_id, community_id, day, client_id, to_client_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (scope_key, day, to_client_id, client_id) DO NOTHING`,
      [id('chr'), room.key, room.orgId, room.communityId, today, room.clientId, to, now()]);
    if (r.changes) fresh.push(to);
  }
  await notifyCheered(db, room, { today, to: fresh });
  return { cheered: valid };
}

/** One unread notification per person per day: the second cheer rewrites
 *  the first ("Priya and 3 others"), it does not add a row. */
async function notifyCheered(db, room, { today, to }) {
  if (!to.length) return;
  try {
    const who = await clientName(db, room.clientId);
    const totals = new Map((await db.q(
      `SELECT to_client_id, COUNT(*) AS n FROM community_cheers
        WHERE scope_key = ? AND day = ? AND to_client_id IN (${marks(to)}) GROUP BY to_client_id`,
      [room.key, today, ...to])).map((r) => [r.to_client_id, int(r.n)]));
    const tag = `${room.key}:${today}`;
    await Promise.all(to.map(async (clientId) => {
      const others = (totals.get(clientId) || 1) - 1;
      const title = `${who}${others > 0 ? ` and ${others} ${others === 1 ? 'other' : 'others'}` : ''} cheered your workout`;
      const unread = await db.q1(
        `SELECT n.id FROM notifications n JOIN clients c ON c.user_id = n.user_id
          WHERE c.id = ? AND n.type = 'community_cheer' AND n.read = 0 AND n.data_json LIKE ?`,
        [clientId, `%"cheers":"${tag}"%`]);
      if (unread) {
        await db.run('UPDATE notifications SET title = ?, created_at = ? WHERE id = ?', [title, now(), unread.id]);
        return;
      }
      await tell(db, room, clientId, { type: 'community_cheer', title, body: room.name, data: { cheers: tag } });
    }));
  } catch { /* best effort, like every notification */ }
}

/** To one member, honouring a friend community's mute. */
async function tell(db, room, clientId, { data, ...message }) {
  const full = { ...message, data: { link: room.link, ...(room.communityId ? { communityId: room.communityId } : {}), ...data } };
  if (room.kind === 'friend') await notifyMember(db, room.communityId, clientId, full);
  else await notifyClient(db, clientId, full);
}

// ---------------- planned sessions ----------------

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const isOver = (plan, today, minute) => plan.day < today
  || (plan.day === today && minute > minutesOf(plan.time) + PLAN_LINGERS_MIN);

/** "today, 7:00 pm" / "Thu 1 Jan, 7:00 pm", for a notification. */
function whenText(plan, today) {
  const day = plan.day === today ? 'Today' : plan.day === shiftDayKey(today, 1) ? 'Tomorrow'
    : new Date(`${plan.day}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
  const h = Number(plan.time.slice(0, 2));
  return `${day}, ${h % 12 || 12}:${plan.time.slice(3, 5)} ${h < 12 ? 'am' : 'pm'}`;
}

async function listPlans(db, room, tz) {
  const today = todayKey(tz);
  const minute = minutesNow(tz);
  const by = present(room, 'pm', 'p.client_id');
  const rows = (await db.q(
    `SELECT p.id, p.client_id, p.title, p.day, p.time, p.place, nu.name
       FROM community_plans p ${by.sql} ${nameJoin('p.client_id')}
      WHERE p.scope_key = ? AND p.day >= ?
      ORDER BY p.day ASC, p.time ASC, p.id ASC
      LIMIT 60`,
    [...by.params, room.key, today])).filter((p) => !isOver(p, today, minute)).slice(0, PLANS_SHOWN);
  if (!rows.length) return [];

  const who = present(room, 'pm', 'pp.client_id');
  const people = await db.q(
    `SELECT pp.plan_id, pp.client_id, nu.name
       FROM community_plan_people pp ${who.sql} ${nameJoin('pp.client_id')}
      WHERE pp.plan_id IN (${marks(rows)})
      ORDER BY pp.created_at ASC, pp.client_id ASC`,
    [...who.params, ...rows.map((r) => r.id)]);
  const goingBy = new Map(rows.map((r) => [r.id, []]));
  for (const p of people) goingBy.get(p.plan_id).push({ clientId: p.client_id, name: p.name || 'Member' });

  return rows.map((p) => {
    const going = goingBy.get(p.id);
    return {
      id: p.id,
      title: p.title,
      day: p.day,
      time: p.time,
      place: p.place || null,
      by: { clientId: p.client_id, name: p.name || 'Member' },
      isYours: p.client_id === room.clientId,
      canCancel: p.client_id === room.clientId || room.moderator,
      started: p.day === today && minute >= minutesOf(p.time),
      going: going.slice(0, 8),
      goingCount: going.length,
      youGoing: going.some((g) => g.clientId === room.clientId),
    };
  });
}

export async function createPlan(db, room, { title, day, time, place, tz }) {
  const cleanTitle = cleanText(title, { field: 'What you are training', min: 2, max: 60 });
  const cleanPlace = cleanText(place, { field: 'Place', min: 0, max: 60, optional: true });
  const today = todayKey(tz);
  if (!DAY_RE.test(String(day)) || shiftDayKey(day, 0) !== day) fail(422, 'bad_day', 'Choose a day');
  if (day < today || day > shiftDayKey(today, PLAN_AHEAD_DAYS)) {
    fail(422, 'bad_day', `Choose a day in the next ${PLAN_AHEAD_DAYS} days`);
  }
  if (!TIME_RE.test(String(time))) fail(422, 'bad_time', 'Choose a time');
  if (day === today && minutesOf(time) < minutesNow(tz)) fail(422, 'bad_time', 'That time has already passed today');

  const open = await db.q1(
    'SELECT COUNT(*) AS n FROM community_plans WHERE scope_key = ? AND client_id = ? AND day >= ?',
    [room.key, room.clientId, today]);
  if (int(open?.n) >= MAX_OPEN_PLANS) fail(409, 'plan_limit', `You can have ${MAX_OPEN_PLANS} sessions planned at once`);

  const planId = id('cpl');
  const ts = now();
  await db.tx(async (tx) => {
    await tx.run(
      `INSERT INTO community_plans (id, scope_key, org_id, community_id, client_id, title, day, time, place, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [planId, room.key, room.orgId, room.communityId, room.clientId, cleanTitle, day, time, cleanPlace, ts]);
    await tx.run('INSERT INTO community_plan_people (plan_id, client_id, created_at) VALUES (?, ?, ?)', [planId, room.clientId, ts]);
  });

  const message = {
    type: 'community_plan',
    title: `${await clientName(db, room.clientId)} is training: ${cleanTitle}`,
    body: `${whenText({ day, time }, today)}${cleanPlace ? ` · ${cleanPlace}` : ''}`,
    data: { planId },
  };
  // A friend group is a handful of people who train together, so they are
  // all told. A gym is not: there, only the members who follow you are.
  if (room.kind === 'friend') {
    await notifyMembers(db, room.communityId, { excludeClientId: room.clientId },
      { ...message, data: { link: room.link, communityId: room.communityId, planId } });
  } else {
    const m = present(room, 'pm', 'f.follower_id');
    const followers = await db.q(
      `SELECT f.follower_id FROM community_follows f ${m.sql} WHERE f.following_id = ? AND f.org_id = ? LIMIT 100`,
      [...m.params, room.clientId, room.orgId]);
    for (const f of followers) await tell(db, room, f.follower_id, message);
  }
  return { id: planId };
}

/** The plan, only if it is in this room and not over. */
async function openPlan(db, room, planId, tz) {
  const by = present(room, 'pm', 'p.client_id');
  const plan = await db.q1(
    `SELECT p.* FROM community_plans p ${by.sql} WHERE p.id = ? AND p.scope_key = ?`,
    [...by.params, String(planId), room.key]);
  if (!plan || isOver(plan, todayKey(tz), minutesNow(tz))) fail(404, 'plan_not_found', 'That session is no longer planned');
  return plan;
}

export async function setGoing(db, room, { planId, on, tz }) {
  const plan = await openPlan(db, room, planId, tz);
  if (!on) {
    if (plan.client_id === room.clientId) fail(409, 'your_plan', 'You planned this one. Cancel it instead');
    await db.run('DELETE FROM community_plan_people WHERE plan_id = ? AND client_id = ?', [plan.id, room.clientId]);
    return { going: false };
  }
  const r = await db.run(
    `INSERT INTO community_plan_people (plan_id, client_id, created_at) VALUES (?, ?, ?)
     ON CONFLICT (plan_id, client_id) DO NOTHING`,
    [plan.id, room.clientId, now()]);
  if (r.changes && plan.client_id !== room.clientId) {
    await tell(db, room, plan.client_id, {
      type: 'community_plan_join',
      title: `${await clientName(db, room.clientId)} is in for ${plan.title}`,
      body: whenText(plan, todayKey(tz)),
      data: { planId: plan.id },
    });
  }
  return { going: true };
}

export async function cancelPlan(db, room, { planId, tz }) {
  const plan = await openPlan(db, room, planId, tz);
  if (plan.client_id !== room.clientId && !room.moderator) fail(403, 'forbidden', 'Only the person who planned it can cancel it');
  const people = await db.q('SELECT client_id FROM community_plan_people WHERE plan_id = ?', [plan.id]);
  await db.run('DELETE FROM community_plans WHERE id = ?', [plan.id]);
  for (const p of people) {
    if (p.client_id === room.clientId) continue;
    await tell(db, room, p.client_id, {
      type: 'community_plan_cancelled', title: `Cancelled: ${plan.title}`, body: whenText(plan, todayKey(tz)), data: {},
    });
  }
  return { cancelled: true };
}

// ---------------- duels ----------------

const duelState = (d, today) => (!d.start_date ? 'asked' : d.end_date < today ? 'finished' : 'active');
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / 86_400_000);
const answerableSince = () => new Date(Date.now() - DUEL_ANSWER_DAYS * 86_400_000).toISOString();

async function listDuels(db, room, tz) {
  const today = todayKey(tz);
  const a = counted(room, 'ma', 'd.client_id');
  const b = counted(room, 'mb', 'd.opponent_id');
  const rows = await db.q(
    `SELECT d.id, d.client_id, d.opponent_id, d.metric, d.days, d.start_date, d.end_date, d.created_at,
            ua.name AS a_name, ub.name AS b_name
       FROM community_duels d ${a.sql} ${b.sql}
       JOIN clients ca ON ca.id = d.client_id JOIN users ua ON ua.id = ca.user_id
       JOIN clients cb ON cb.id = d.opponent_id JOIN users ub ON ub.id = cb.user_id
      WHERE d.scope_key = ?
        AND (d.end_date >= ? OR (d.start_date IS NULL AND d.created_at >= ?))
      ORDER BY d.end_date ASC, d.id ASC
      LIMIT 200`,
    [...a.params, ...b.params, room.key, shiftDayKey(today, -DUEL_RESULT_DAYS), answerableSince()]);

  const mine = (d) => d.client_id === room.clientId || d.opponent_id === room.clientId;
  // A request and a result belong to the two people in them. While it is
  // running, the whole room can watch.
  const own = rows.filter(mine);
  const others = rows.filter((d) => !mine(d) && duelState(d, today) === 'active').slice(0, OTHERS_DUELS);
  const shown = [...own, ...others];

  const scores = await Promise.all(shown.map((d) => (d.start_date
    ? memberValues(db, { scope: room.scope, metric: d.metric, start: d.start_date, end: d.end_date, clientIds: [d.client_id, d.opponent_id] })
    : null)));

  const order = { asked: 0, active: 1, finished: 2 };
  return shown.map((d, i) => {
    const state = duelState(d, today);
    const value = (cid) => (scores[i] ? Math.round(Number(scores[i].find((s) => s.cid === cid)?.v) || 0) : null);
    const one = { clientId: d.client_id, name: d.a_name || 'Member', value: value(d.client_id) };
    const two = { clientId: d.opponent_id, name: d.b_name || 'Member', value: value(d.opponent_id) };
    const yours = mine(d);
    // You are always on the left of your own.
    const [left, right] = yours && d.opponent_id === room.clientId ? [two, one] : [one, two];
    return {
      id: d.id,
      metric: d.metric,
      days: d.days,
      state,
      yours,
      incoming: state === 'asked' && d.opponent_id === room.clientId,
      startDate: d.start_date,
      endDate: d.end_date,
      daysLeft: state === 'active' ? daysBetween(today, d.end_date) : null,
      left,
      right,
      result: state === 'finished' ? (left.value > right.value ? 'won' : left.value < right.value ? 'lost' : 'tied') : null,
    };
  }).sort((x, y) => Number(y.incoming) - Number(x.incoming) || Number(y.yours) - Number(x.yours) || order[x.state] - order[y.state]);
}

async function isCounted(db, room, clientId) {
  const m = counted(room, 'cm', 'c.id');
  return !!(await db.q1(`SELECT c.id FROM clients c ${m.sql} WHERE c.id = ?`, [...m.params, clientId]));
}

export async function askDuel(db, room, { opponentId, metric, days, tz }) {
  if (opponentId === room.clientId) fail(422, 'self', 'Choose someone else');
  if (!DUEL_METRICS.includes(metric)) fail(422, 'bad_metric', 'Choose what to compete on');
  if (!DUEL_DAYS.includes(days)) fail(422, 'bad_days', 'Choose how long it runs');
  if (!(await isCounted(db, room, room.clientId))) fail(409, 'not_sharing', 'Turn on sharing your stats here first');
  if (!(await isCounted(db, room, opponentId))) fail(404, 'member_not_found', 'They are not sharing their training here');

  const today = todayKey(tz);
  const open = await db.q(
    `SELECT client_id, opponent_id FROM community_duels
      WHERE scope_key = ? AND (client_id = ? OR opponent_id = ?)
        AND (end_date >= ? OR (start_date IS NULL AND created_at >= ?))`,
    [room.key, room.clientId, room.clientId, today, answerableSince()]);
  if (open.some((d) => d.client_id === opponentId || d.opponent_id === opponentId)) {
    fail(409, 'already_open', 'You two already have one going');
  }
  if (open.length >= MAX_OPEN_DUELS) fail(409, 'duel_limit', `You can have ${MAX_OPEN_DUELS} going at once`);

  const duelId = id('cdl');
  await db.run(
    `INSERT INTO community_duels (id, scope_key, org_id, community_id, client_id, opponent_id, metric, days, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [duelId, room.key, room.orgId, room.communityId, room.clientId, opponentId, metric, days, now()]);
  await tell(db, room, opponentId, {
    type: 'community_duel',
    title: `${await clientName(db, room.clientId)} wants a duel`,
    body: `${DUEL_WORDS[metric]} over ${days} days · ${room.name}`,
    data: { duelId },
  });
  return { id: duelId };
}

const DUEL_WORDS = { workouts: 'Most workouts', active_days: 'Most days trained', volume: 'Most weight lifted', prs: 'Most records' };

async function openDuel(db, room, duelId) {
  const d = await db.q1('SELECT * FROM community_duels WHERE id = ? AND scope_key = ?', [String(duelId), room.key]);
  if (!d || (d.client_id !== room.clientId && d.opponent_id !== room.clientId)) fail(404, 'duel_not_found', 'That duel is no longer open');
  return d;
}

export async function answerDuel(db, room, { duelId, accept, tz }) {
  const d = await openDuel(db, room, duelId);
  if (d.opponent_id !== room.clientId) fail(403, 'forbidden', 'Only the person you asked can answer');
  if (d.start_date) fail(409, 'already_answered', 'You already said yes to this one');
  if (!accept) {
    // Saying no is private: the other person is not sent a message about it.
    await db.run('DELETE FROM community_duels WHERE id = ? AND start_date IS NULL', [d.id]);
    return { accepted: false };
  }
  if (d.created_at < answerableSince()) fail(404, 'duel_not_found', 'That duel is no longer open');
  if (!(await isCounted(db, room, room.clientId))) fail(409, 'not_sharing', 'Turn on sharing your stats here first');
  const today = todayKey(tz);
  const r = await db.run('UPDATE community_duels SET start_date = ?, end_date = ? WHERE id = ? AND start_date IS NULL',
    [today, shiftDayKey(today, d.days - 1), d.id]);
  if (!r.changes) fail(409, 'already_answered', 'You already said yes to this one');
  await tell(db, room, d.client_id, {
    type: 'community_duel_accepted',
    title: `${await clientName(db, room.clientId)} accepted your duel`,
    body: `${DUEL_WORDS[d.metric]}. It runs for ${d.days} days from today`,
    data: { duelId: d.id },
  });
  return { accepted: true };
}

/** Withdraw a request, or stop one that is running. A finished one is a
 *  result, and neither side gets to erase it. */
export async function endDuel(db, room, { duelId, tz }) {
  const d = await openDuel(db, room, duelId);
  const state = duelState(d, todayKey(tz));
  if (state === 'finished') fail(409, 'finished', 'That one has already finished');
  await db.run('DELETE FROM community_duels WHERE id = ?', [d.id]);
  if (state === 'active') {
    const other = d.client_id === room.clientId ? d.opponent_id : d.client_id;
    await tell(db, room, other, {
      type: 'community_duel_ended', title: `${await clientName(db, room.clientId)} ended your duel`, body: room.name, data: {},
    });
  }
  return { ended: true };
}

// ---------------- the lot ----------------

export async function together(db, room, { tz }) {
  const today = todayKey(tz);
  const [trained, plans, duels] = await Promise.all([
    trainedToday(db, room, today), listPlans(db, room, tz), listDuels(db, room, tz),
  ]);
  return { today, trained, plans, duels };
}
