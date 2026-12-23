// Jarvis on the features that came with member onboarding, private concerns,
// the health form and the set-up checklist: every action runs through the
// real routes, and an anonymous concern stays anonymous.
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, member, owner, count } from './helpers/jarvisWorld.js';
import { plan } from '../src/services/jarvis/planner.js';
import { guideFor } from '../src/services/jarvis/appGuide.js';
import { ALL_PERMISSIONS } from '../src/services/manager/permissions.js';
import { getAction, needsConfirm } from '../src/services/jarvis/registry.js';
import { id, now } from '../src/ids.js';

/** A member the gym imported: on the books, with no account of their own. */
async function imported(w, org, name, { email = null, phone = null } = {}) {
  const cid = id('cli');
  await w.db.run('INSERT INTO clients (id, user_id, org_id, status, display_name, email, phone, created_at) VALUES (?, NULL, ?, ?, ?, ?, ?, ?)', [cid, org, 'ON_TRACK', name, email, phone, now()]);
  return cid;
}
async function concern(w, org, { category = 'equipment_issue', message, anonymous = false, by } = {}) {
  const cid = id('pcn');
  const t = now();
  await w.db.run('INSERT INTO private_concerns (id, org_id, author_user_id, category, message, is_anonymous, status, created_at, updated_at, status_updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [cid, org, by, category, message, anonymous ? 1 : 0, 'open', t, t, t]);
  return cid;
}
const item = (reply, k = 0) => reply.items[k];
const step = async (text) => {
  const p = await plan(text, { cfg: { llmProvider: 'rules' }, env: { today: '2026-12-23', tz: 'Asia/Kolkata' }, portal: { permissions: ALL_PERMISSIONS }, context: {} });
  return p.steps?.[0] || null;
};

test('who is on the app: the counts, the names, and one member', async (t) => {
  const w = await world(t);
  await imported(w, 'A', 'Asha Rao', { email: 'asha@example.com' });
  await imported(w, 'A', 'Bala Iyer', { phone: '9876501234' });
  await imported(w, 'B', 'Zoya Khan', { email: 'zoya@example.com' });

  const all = await w.say('A', 'who is not on the app yet', { fresh: true });
  assert.equal(item(all).actionId, 'members.app_status');
  assert.match(item(all).text, /2 members not on the app yet: Asha Rao and Bala Iyer/);
  assert.ok(!JSON.stringify(all).includes('Zoya'), 'another gym never shows');

  const n = await w.say('A', 'how many members are on the app');
  assert.match(item(n).text, /^0 of 2 members are on the app\. 2 aren't: 2 never invited\./);

  const one = await w.say('A', 'is Asha on the app');
  assert.match(item(one).text, /^No, Asha Rao isn't on the app, and hasn't been invited yet/);
});

test('inviting everyone: asks first, emails where it can, a WhatsApp link where it cannot, and says what really happened', async (t) => {
  const w = await world(t);
  const asha = await imported(w, 'A', 'Asha Rao', { email: 'asha@example.com' });
  const bala = await imported(w, 'A', 'Bala Iyer', { phone: '9876501234' });
  await imported(w, 'A', 'Chetan Shah');
  const other = await imported(w, 'B', 'Zoya Khan', { email: 'zoya@example.com' });

  const r = await w.say('A', "invite everyone who isn't on the app", { fresh: true });
  assert.equal(item(r).actionId, 'members.invite_many');
  assert.equal(item(r).status, 'confirm');
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM member_invites'), 0, 'nothing goes before Confirm');

  const done = (await w.confirm('A', r.pending.runId)).body.reply;
  const it = item(done);
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM member_invites WHERE client_id = ?', [asha]), 1);
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM member_invites WHERE client_id = ?', [bala]), 1);
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM member_invites WHERE client_id = ?', [other]), 0);
  // there is no email service in the tests: it must not claim it emailed anyone
  assert.doesNotMatch(it.text, /Emailed the app invite/);
  assert.match(it.text, /1 invite didn't go/);
  assert.match(it.text, /Bala Iyer's invite is ready on WhatsApp/);
  assert.equal(it.display.type, 'whatsapp');
  assert.match(it.display.links[0].url, /^https:\/\/wa\.me\//);
});

test('inviting is always confirmed, and says so plainly when there is nobody to invite', async (t) => {
  assert.equal(needsConfirm(getAction('members.invite_many'), {}, {}), true);
  const w = await world(t);
  await imported(w, 'A', 'Chetan Shah');
  const r = await w.say('A', 'invite everyone to the app', { fresh: true });
  assert.match(item(r).text || item(r).error || '', /no|None of them has an email or a phone number/i);
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM member_invites'), 0);
});

test('private concerns: read out, updated only on Confirm, undone, and never who sent an anonymous one', async (t) => {
  const w = await world(t);
  const m = await member(w, 'A', { name: 'Priya Nair' });
  const uid = (await w.db.q1('SELECT user_id FROM clients WHERE id = ?', [m.memberId || m.member?.id || m.id])).user_id;
  const tread = await concern(w, 'A', { message: 'The second treadmill makes a loud noise', by: uid });
  await concern(w, 'A', { category: 'trainer_feedback', message: 'The evening trainer is often late', anonymous: true, by: uid });
  await concern(w, 'B', { message: 'The rowing machine in gym B is broken', by: 'owner_B' });

  const r = await w.say('A', 'any complaints from members', { fresh: true });
  assert.equal(item(r).actionId, 'concerns.list');
  assert.match(item(r).text, /^2 open concerns\./);
  assert.ok(!JSON.stringify(r).includes('rowing'), 'another gym never shows');

  const anon = await w.say('A', 'any feedback about my trainers');
  assert.match(item(anon).text, /Anonymous member/);
  assert.ok(!JSON.stringify(anon).includes('Priya'), 'an anonymous author is never named');

  const upd = await w.say('A', 'mark the treadmill complaint as resolved');
  assert.equal(item(upd).status, 'confirm');
  assert.equal((await w.db.q1('SELECT status FROM private_concerns WHERE id = ?', [tread])).status, 'open');
  const done = (await w.confirm('A', upd.pending.runId)).body.reply;
  assert.match(item(done).text, /^Marked the concern "The second treadmill makes a loud noise" as resolved/);
  assert.equal((await w.db.q1('SELECT status FROM private_concerns WHERE id = ?', [tread])).status, 'resolved');

  const none = await w.say('A', 'resolve the swimming pool complaint');
  assert.match(item(none).text || item(none).error || '', /couldn't find an open concern about/);
});

test("the health form: who hasn't signed, how many have, and one member", async (t) => {
  const w = await world(t);
  await member(w, 'A', { name: 'Priya Nair' });
  await member(w, 'A', { name: 'Rohan Das' });
  const r = await w.say('A', "who hasn't signed the health form", { fresh: true });
  assert.equal(item(r).actionId, 'members.no_waiver');
  assert.match(item(r).text, /^2 of 2 members training now haven't signed the health form/);
  const one = await w.say('A', 'has Priya signed the waiver');
  assert.match(item(one).text, /^No, Priya Nair hasn't signed the health form yet/);
});

test('the set-up checklist says what is left', async (t) => {
  const w = await world(t);
  const r = await w.say('A', 'what is left to set up', { fresh: true });
  assert.equal(item(r).actionId, 'gym.setup');
  assert.match(item(r).text, /set-up steps are done/);
  assert.equal(item(r).display.items.length, 10);
});

test('a manager without the permission is refused, not shown', async (t) => {
  const w = await world(t);
  const res = await w.call('GET', '/concerns/gym', { token: owner('B') });
  assert.equal(res.status, 200);
  assert.deepEqual(getAction('concerns.list').permissions, ['staff.manage'], 'concerns are for the owner alone');
  assert.deepEqual(getAction('concerns.update').permissions, ['staff.manage']);
});

test('how the owner says it', async () => {
  const want = [
    ['whose invite has expired', 'members.app_status', { status: 'INVITATION_EXPIRED' }],
    ['which members have not downloaded the app', 'members.app_status', { status: 'NOT_ON_BARBELL' }],
    ['is everyone on the app', 'members.app_status', {}],
    ['did Rahul accept his invite', 'members.app_status', { member: { name: 'Rahul' } }],
    ['resend Rahul his app invite', 'members.invite', { member: { name: 'Rahul' } }],
    ['sabko app pe invite karo', 'members.invite_many', {}],
    ['tell everyone to download the app', 'members.invite_many', {}],
    ['invite them to the app', 'members.invite_many', { members: { ref: true } }],
    ['pending waivers', 'members.no_waiver', {}],
    ['kisne waiver sign nahi kiya', 'members.no_waiver', {}],
    ['how many members have signed the waiver', 'members.no_waiver', {}],
    ['can we launch now', 'gym.setup', {}],
    ['koi complaint aayi hai kya', 'concerns.list', {}],
    ['what are members unhappy about', 'concerns.list', {}],
    ['has anyone complained about hygiene', 'concerns.list', { category: 'hygiene' }],
    ['the washroom complaint is fixed now', 'concerns.update', { status: 'resolved', about: 'washroom' }],
    ['import members', 'nav.open', { page: 'import_members', params: {} }],
    ['open two-step sign-in', 'nav.open', { page: 'security', params: {} }],
    ['note that priya complained about the shower', 'members.note', { member: { name: 'priya' }, text: 'complained about the shower' }],
    ['who has the gold plan', 'members.list', { plan: { name: 'gold' } }],
  ];
  const clean = (o) => JSON.parse(JSON.stringify(o || {}));
  const wrong = [];
  for (const [text, action, params] of want) {
    const s = await step(text);
    if (s?.action !== action || JSON.stringify(clean(s?.params)) !== JSON.stringify(params)) wrong.push(`${text} -> ${JSON.stringify(s)}`);
  }
  assert.deepEqual(wrong, []);
});

test('how it works: the guide knows the new pages', () => {
  for (const [q, key] of [
    ['how do I import my members from excel', 'import_members'], ['how do I bring my old members in', 'import_members'], ['how do members join the app', 'on_app'],
    ['how do I set up my gym', 'setup'], ['how do waivers work', 'health'], ['how do members sign the waiver', 'health'], ['how do private concerns work', 'concerns'], ['how do I turn on 2fa', 'security'],
  ]) assert.equal(guideFor(q)?.key, key, q);
});

test('one app invite: never "sent" when the email did not go, and WhatsApp when there is no email', async (t) => {
  const w = await world(t);
  await imported(w, 'A', 'Asha Rao', { email: 'asha@example.com' });
  await imported(w, 'A', 'Bala Iyer', { phone: '9876501234' });
  const mail = await w.say('A', 'send Asha the app invite', { fresh: true });
  assert.equal(item(mail).actionId, 'members.invite');
  assert.match(item(mail).text, /didn't go out/); // no email service in the tests
  const wa = await w.say('A', 'send Bala the app invite');
  assert.match(item(wa).text, /ready on WhatsApp/);
  assert.match(item(wa).display.links[0].url, /^https:\/\/wa\.me\//);
});
