// ============================================================
// TOGETHER — who trained today, cheers, planned sessions, duels.
//   node --test backend/test/communityTogether.test.js
//
// The same feature runs in a gym community and in a friend community, so
// most of these run in both. What they guard is what a wrong screen would
// hide: someone seeing a person they should not, a score nobody could
// explain, a request that cannot be taken back.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { resetRateLimits } from '../src/rateLimit.js';
import {
  startApi, makeCommunity, joinViaCode, completeSession, dayShift, cid, uid, today, daysAgo, TZ,
} from './helpers/friendCommunityWorld.js';

test.beforeEach(() => { resetRateLimits(); });

const tomorrow = () => dayShift(today(), 1);
const notes = (db, who, type) => db.q('SELECT title, body, data_json, read FROM notifications WHERE user_id = ? AND type = ? ORDER BY created_at', [uid(who), type]);

/** A gym room (Rahul + Neha) and a friend room (Rahul, Sambhav, Kaushal). */
async function rooms(t) {
  const api = await startApi();
  t.after(() => api.close());
  const id = await makeCommunity(api.call, 'rahul');
  await joinViaCode(api.call, id, 'rahul', 'sambhav');
  await joinViaCode(api.call, id, 'rahul', 'kaushal');
  return { ...api, gym: '/api/community', friends: `/api/communities/${id}`, id };
}

test('trained today lists only counted members who finished a session today, you first', async (t) => {
  const { db, call, gym, friends, id } = await rooms(t);
  await completeSession(db, 'rahul', { date: today() });
  await completeSession(db, 'sambhav', { date: today() });
  await completeSession(db, 'kaushal', { date: daysAgo(1) });
  await completeSession(db, 'neha', { date: today() });

  const inGym = (await call('GET', `${gym}/together`, undefined, 'neha')).json;
  assert.deepEqual(inGym.trained.people.map((p) => p.name), ['Neha Shah', 'Rahul Mehta']);
  assert.equal(inGym.trained.youTrained, true);
  assert.equal(inGym.today, today());

  const inGroup = (await call('GET', `${friends}/together`, undefined, 'kaushal')).json;
  assert.deepEqual(inGroup.trained.people.map((p) => p.name).sort(), ['Rahul Mehta', 'Sambhav Jain']);
  assert.equal(inGroup.trained.youTrained, false, 'yesterday is not today');

  // Turning stats off takes them out, like every other number here.
  await call('PATCH', `${friends}/me`, { share_stats: false }, 'sambhav');
  const after = (await call('GET', `${friends}/together`, undefined, 'kaushal')).json;
  assert.deepEqual(after.trained.people.map((p) => p.name), ['Rahul Mehta']);
  assert.equal(after.trained.count, 1);

  // Nothing about the session itself travels.
  assert.deepEqual(Object.keys(after.trained.people[0]).sort(), ['cheered', 'cheers', 'clientId', 'isYou', 'name']);
  assert.ok(id);
});

test('only members get in: strangers see a community that does not exist, staff are refused', async (t) => {
  const { db, call, gym, friends } = await rooms(t);
  assert.equal((await call('GET', `${friends}/together`, undefined, 'vikram')).status, 404);
  assert.equal((await call('POST', `${friends}/plans`, { title: 'Leg day', day: tomorrow(), time: '19:00' }, 'vikram')).status, 404);
  assert.equal((await call('GET', `${gym}/together`, undefined, 'coach')).status, 403);
  await db.run('UPDATE community_members SET enabled = 0 WHERE client_id = ?', [cid('neha')]);
  const out = await call('GET', `${gym}/together`, undefined, 'neha');
  assert.equal(out.status, 403);
  assert.equal(out.json.reason, 'not_joined');
});

test('a cheer is one per person per day, can be taken back, and sends one notification that counts', async (t) => {
  const { db, call, friends } = await rooms(t);
  await completeSession(db, 'rahul', { date: today() });

  for (let i = 0; i < 2; i += 1) {
    const r = await call('POST', `${friends}/cheers`, { client_ids: [cid('rahul')] }, 'sambhav');
    assert.equal(r.status, 200);
  }
  let you = (await call('GET', `${friends}/together`, undefined, 'rahul')).json.trained;
  assert.deepEqual(you.yourCheers, ['Sambhav Jain'], 'the second tap is not a second cheer');
  let sent = await notes(db, 'rahul', 'community_cheer');
  assert.deepEqual(sent.map((n) => n.title), ['Sambhav Jain cheered your workout']);

  await call('POST', `${friends}/cheers`, { client_ids: [cid('rahul')] }, 'kaushal');
  sent = await notes(db, 'rahul', 'community_cheer');
  assert.deepEqual(sent.map((n) => n.title), ['Kaushal Rao and 1 other cheered your workout'], 'it rewrites the unread one');

  const seen = (await call('GET', `${friends}/together`, undefined, 'sambhav')).json.trained.people[0];
  assert.deepEqual([seen.cheers, seen.cheered], [2, true]);

  await call('POST', `${friends}/cheers`, { client_ids: [cid('rahul')], on: false }, 'sambhav');
  you = (await call('GET', `${friends}/together`, undefined, 'rahul')).json.trained;
  assert.deepEqual(you.yourCheers, ['Kaushal Rao']);
});

test('you can only cheer people the list would show you', async (t) => {
  const { db, call, friends, gym } = await rooms(t);
  await completeSession(db, 'rahul', { date: today() });
  await completeSession(db, 'vikram', { date: today() });
  assert.equal((await call('POST', `${friends}/cheers`, { client_ids: [cid('rahul')] }, 'rahul')).status, 422, 'not yourself');
  assert.equal((await call('POST', `${friends}/cheers`, { client_ids: [cid('kaushal')] }, 'rahul')).status, 409, 'not someone who has not trained');
  assert.equal((await call('POST', `${friends}/cheers`, { client_ids: [cid('vikram')] }, 'rahul')).status, 409, 'not someone outside the group');
  assert.equal((await notes(db, 'vikram', 'community_cheer')).length, 0);
  // A cheer in one community is not a cheer in the other.
  await call('POST', `${gym}/cheers`, { client_ids: [cid('rahul')] }, 'neha');
  assert.equal((await call('GET', `${friends}/together`, undefined, 'sambhav')).json.trained.people[0].cheers, 0);
});

test('a planned session: everyone in a friend group is told, people say they are in, the planner hears about it', async (t) => {
  const { db, call, friends } = await rooms(t);
  const made = await call('POST', `${friends}/plans`, { title: ' Leg   day ', day: tomorrow(), time: '19:00', place: 'Iron Temple' }, 'rahul');
  assert.equal(made.status, 201);
  assert.deepEqual((await notes(db, 'sambhav', 'community_plan')).map((n) => [n.title, n.body]),
    [['Rahul Mehta is training: Leg day', 'Tomorrow, 7:00 pm · Iron Temple']]);

  const join = await call('POST', `${friends}/plans/${made.json.id}/going`, { on: true }, 'sambhav');
  assert.deepEqual(join.json, { going: true });
  await call('POST', `${friends}/plans/${made.json.id}/going`, { on: true }, 'sambhav');
  assert.equal((await notes(db, 'rahul', 'community_plan_join')).length, 1, 'joining twice tells them once');

  const [plan] = (await call('GET', `${friends}/together`, undefined, 'sambhav')).json.plans;
  assert.equal(plan.title, 'Leg day');
  assert.deepEqual(plan.going.map((g) => g.name), ['Rahul Mehta', 'Sambhav Jain']);
  assert.deepEqual([plan.goingCount, plan.youGoing, plan.isYours, plan.canCancel], [2, true, false, false]);

  await call('POST', `${friends}/plans/${made.json.id}/going`, { on: false }, 'sambhav');
  assert.equal((await call('GET', `${friends}/together`, undefined, 'sambhav')).json.plans[0].youGoing, false);
  assert.equal((await call('POST', `${friends}/plans/${made.json.id}/going`, { on: false }, 'rahul')).status, 409);
});

test('in a gym only the members who follow you are told about a session', async (t) => {
  const { db, call, gym } = await rooms(t);
  await call('POST', `${gym}/plans`, { title: 'Push day', day: tomorrow(), time: '06:30' }, 'rahul');
  assert.equal((await notes(db, 'neha', 'community_plan')).length, 0);
  assert.equal((await call('GET', `${gym}/together`, undefined, 'neha')).json.plans.length, 1, 'but it is there to see');
  await call('POST', `${gym}/follows/${cid('rahul')}`, undefined, 'neha');
  await call('POST', `${gym}/plans`, { title: 'Pull day', day: tomorrow(), time: '06:30' }, 'rahul');
  assert.equal((await notes(db, 'neha', 'community_plan')).length, 1);
});

test('plans refuse bad days, times and words, and stop at five', async (t) => {
  const { call, friends } = await rooms(t);
  const plan = (over) => call('POST', `${friends}/plans`, { title: 'Leg day', day: tomorrow(), time: '19:00', ...over }, 'rahul');
  assert.equal((await plan({ day: daysAgo(1) })).status, 422);
  assert.equal((await plan({ day: dayShift(today(), 15) })).status, 422);
  assert.equal((await plan({ day: '2026-02-31' })).status, 422);
  assert.equal((await plan({ time: '25:00' })).status, 422);
  assert.equal((await plan({ title: ' ' })).status, 422);
  assert.equal((await plan({ title: 'x'.repeat(61) })).status, 422);
  for (let i = 0; i < 5; i += 1) assert.equal((await plan()).status, 201);
  assert.equal((await plan()).json.reason, 'plan_limit');
});

test('a plan for today disappears once it is over, and cannot be joined', async (t) => {
  const { db, call, friends, id } = await rooms(t);
  const late = new Date().toLocaleTimeString('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit' });
  const insert = (pid, day, time) => db.run(
    `INSERT INTO community_plans (id, scope_key, community_id, client_id, title, day, time, created_at) VALUES (?,?,?,?,?,?,?,?)`,
    [pid, `friend:${id}`, id, cid('rahul'), pid, day, time, new Date().toISOString()]);
  await insert('gone', daysAgo(1), '23:59');
  await insert('now', today(), late);
  if (late >= '02:00') await insert('early', today(), '00:00');
  const plans = (await call('GET', `${friends}/together`, undefined, 'sambhav')).json.plans;
  assert.deepEqual(plans.map((p) => p.id), ['now']);
  assert.equal(plans[0].started, true);
  assert.equal((await call('POST', `${friends}/plans/gone/going`, {}, 'sambhav')).status, 404);
});

test('cancelling a plan: its planner or a moderator, and the people in it are told', async (t) => {
  const { db, call, friends } = await rooms(t);
  const made = (await call('POST', `${friends}/plans`, { title: 'Leg day', day: tomorrow(), time: '19:00' }, 'sambhav')).json;
  await call('POST', `${friends}/plans/${made.id}/going`, {}, 'kaushal');
  assert.equal((await call('DELETE', `${friends}/plans/${made.id}`, undefined, 'kaushal')).status, 403);
  assert.equal((await call('DELETE', `${friends}/plans/${made.id}`, undefined, 'rahul')).status, 200, 'the owner may');
  assert.equal((await notes(db, 'kaushal', 'community_plan_cancelled')).length, 1);
  assert.equal((await notes(db, 'sambhav', 'community_plan_cancelled')).length, 1);
  assert.equal((await db.q('SELECT * FROM community_plan_people')).length, 0);
});

test('a duel: asked, accepted, scored from real workouts, seen by the group, then a result', async (t) => {
  const { db, call, friends } = await rooms(t);
  const asked = await call('POST', `${friends}/duels`, { client_id: cid('sambhav'), metric: 'workouts', days: 7 }, 'rahul');
  assert.equal(asked.status, 201);
  assert.deepEqual((await notes(db, 'sambhav', 'community_duel')).map((n) => n.title), ['Rahul Mehta wants a duel']);

  const duels = async (who) => (await call('GET', `${friends}/together`, undefined, who)).json.duels;
  assert.equal((await duels('kaushal')).length, 0, 'a request is between two people');
  const [incoming] = await duels('sambhav');
  assert.deepEqual([incoming.state, incoming.incoming, incoming.left.name], ['asked', true, 'Sambhav Jain']);

  assert.equal((await call('POST', `${friends}/duels/${asked.json.id}/answer`, { accept: true }, 'rahul')).status, 403, 'you cannot accept your own');
  assert.equal((await call('POST', `${friends}/duels/${asked.json.id}/answer`, { accept: true }, 'sambhav')).status, 200);
  assert.equal((await call('POST', `${friends}/duels/${asked.json.id}/answer`, { accept: true }, 'sambhav')).status, 409);

  await completeSession(db, 'rahul', { date: today() });
  await completeSession(db, 'rahul', { date: today() });
  await completeSession(db, 'sambhav', { date: today() });
  await completeSession(db, 'sambhav', { date: daysAgo(1) });      // before it began
  const [mine] = await duels('sambhav');
  assert.deepEqual([mine.state, mine.left.value, mine.right.value, mine.daysLeft], ['active', 1, 2, 6]);
  const [watched] = await duels('kaushal');
  assert.deepEqual([watched.yours, watched.left.value + watched.right.value], [false, 3]);

  await db.run('UPDATE community_duels SET start_date = ?, end_date = ?', [daysAgo(7), daysAgo(1)]);
  assert.equal((await duels('sambhav'))[0].result, 'won');
  assert.equal((await duels('rahul'))[0].result, 'lost');
  assert.equal((await duels('kaushal')).length, 0, 'a result belongs to the two of them');
  assert.equal((await call('DELETE', `${friends}/duels/${asked.json.id}`, undefined, 'rahul')).status, 409, 'the loser cannot erase it');
});

test('duels refuse: yourself, people who do not share, a second one with the same person, odd terms', async (t) => {
  const { db, call, friends } = await rooms(t);
  const ask = (who, over, as = 'rahul') => call('POST', `${friends}/duels`, { client_id: cid(who), metric: 'volume', days: 7, ...over }, as);
  assert.equal((await ask('rahul')).status, 422);
  assert.equal((await ask('vikram')).status, 404);
  assert.equal((await ask('sambhav', { metric: 'body_weight' })).status, 422);
  assert.equal((await ask('sambhav', { days: 5 })).status, 422);
  await call('PATCH', `${friends}/me`, { share_stats: false }, 'kaushal');
  assert.equal((await ask('kaushal')).status, 404);
  assert.equal((await ask('rahul', {}, 'kaushal')).json.reason, 'not_sharing');
  assert.equal((await ask('sambhav')).status, 201);
  assert.equal((await ask('rahul', {}, 'sambhav')).json.reason, 'already_open', 'from either side');

  // Saying no removes it and sends nothing.
  const [d] = await db.q('SELECT id FROM community_duels');
  await call('POST', `${friends}/duels/${d.id}/answer`, { accept: false }, 'sambhav');
  assert.equal((await db.q('SELECT id FROM community_duels')).length, 0);
  assert.equal((await db.q("SELECT id FROM notifications WHERE type LIKE 'community_duel_%'")).length, 0);
});

test('an unanswered duel closes after a week', async (t) => {
  const { db, call, gym } = await rooms(t);
  const d = await call('POST', `${gym}/duels`, { client_id: cid('neha'), metric: 'prs', days: 30 }, 'rahul');
  assert.equal(d.status, 201);
  await db.run('UPDATE community_duels SET created_at = ?', [new Date(Date.now() - 8 * 86_400_000).toISOString()]);
  assert.equal((await call('GET', `${gym}/together`, undefined, 'neha')).json.duels.length, 0);
  assert.equal((await call('POST', `${gym}/duels/${d.json.id}/answer`, { accept: true }, 'neha')).status, 404);
  assert.equal((await call('POST', `${gym}/duels`, { client_id: cid('neha'), metric: 'prs', days: 30 }, 'rahul')).status, 201, 'and can be asked again');
});

test('leaving takes your cheers, plans and duels with you', async (t) => {
  const { db, call, friends, gym } = await rooms(t);
  await completeSession(db, 'rahul', { date: today() });
  await completeSession(db, 'neha', { date: today() });
  await call('POST', `${friends}/cheers`, { client_ids: [cid('rahul')] }, 'sambhav');
  await call('POST', `${friends}/plans`, { title: 'Leg day', day: tomorrow(), time: '19:00' }, 'sambhav');
  await call('POST', `${friends}/duels`, { client_id: cid('sambhav'), metric: 'prs', days: 3 }, 'rahul');
  await call('POST', `${gym}/cheers`, { client_ids: [cid('neha')] }, 'rahul');
  assert.equal((await call('POST', `${friends}/leave`, undefined, 'sambhav')).status, 200);
  const left = async (table) => (await db.q(`SELECT * FROM ${table}`)).length;
  assert.deepEqual([await left('community_cheers'), await left('community_plans'), await left('community_duels'), await left('community_plan_people')], [1, 0, 0, 0]);
  // The gym cheer is still there until the gym community is left too.
  await call('PUT', `${gym}/membership`, { enabled: false }, 'rahul');
  assert.equal(await left('community_cheers'), 0);
});

test('your place says who is next and by how much, and a tie is not ahead', async (t) => {
  const { db, call, friends } = await rooms(t);
  await completeSession(db, 'rahul', { date: today() });
  await completeSession(db, 'sambhav', { date: today() });
  let p = (await call('GET', `${friends}/overview`, undefined, 'rahul')).json.position;
  assert.equal(p.ahead, null);
  await completeSession(db, 'sambhav', { date: today() });
  p = (await call('GET', `${friends}/overview`, undefined, 'rahul')).json.position;
  assert.deepEqual(p.ahead, { clientId: cid('sambhav'), value: 2, name: 'Sambhav Jain' });
});

test('every mark the page offers can be saved', async (t) => {
  const { call, id } = await rooms(t);
  const { marks } = (await call('GET', '/api/communities', undefined, 'rahul')).json.options;
  assert.ok(marks.includes('flame'));
  for (const mark of marks) {
    assert.equal((await call('PATCH', `/api/communities/${id}`, { mark }, 'rahul')).status, 200, mark);
  }
  assert.equal((await call('PATCH', `/api/communities/${id}`, { mark: 'skull' }, 'rahul')).status, 422);
});

test('the gym overview says who you are and what is running; a session from a program can be shared', async (t) => {
  const { db, call, gym } = await rooms(t);
  const w = await completeSession(db, 'rahul', { date: today(), name: 'Trainer session' });
  const o = (await call('GET', `${gym}/overview`, undefined, 'rahul')).json;
  assert.deepEqual([o.you, o.today, o.challenges.active], [cid('rahul'), today(), []]);
  let list = (await call('GET', `${gym}/shareable-workouts`, undefined, 'rahul')).json.workouts;
  assert.deepEqual(list.map((x) => [x.id, x.name, x.sharedHere]), [[w, 'Trainer session', false]]);
  await call('POST', `${gym}/shares`, { workout_id: w }, 'rahul');
  list = (await call('GET', `${gym}/shareable-workouts`, undefined, 'rahul')).json.workouts;
  assert.equal(list[0].sharedHere, true);
});
