// Jarvis on the owner pages as they are since 2026-12-23: the AI reminders
// switch, the members who want to talk to a person, what is left, and
// marking someone done on Needs attention. Everything runs through the
// pages' own routes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, member, owner, tokenFor, count, today } from './helpers/jarvisWorld.js';
import { shiftDayKey } from '../src/utils/time.js';
import { plan } from '../src/services/jarvis/planner.js';
import { guideFor } from '../src/services/jarvis/appGuide.js';
import { NAV_PAGES } from '../src/services/jarvis/nav.js';
import { ALL_PERMISSIONS } from '../src/services/manager/permissions.js';
import { getAction, needsConfirm } from '../src/services/jarvis/registry.js';
import * as fuEngine from '../src/services/followups/engine.js';
import * as fuWallet from '../src/services/followups/wallet.js';
import { recordConsent } from '../src/services/followups/consent.js';
import { id, now } from '../src/ids.js';

const item = (reply, k = 0) => reply.items[k];
const steps = async (text) => {
  const p = await plan(text, { cfg: { llmProvider: 'rules' }, env: { today: '2026-12-23', tz: 'Asia/Kolkata' }, portal: { permissions: ALL_PERMISSIONS }, context: {} });
  return p.steps || [p.guide ? { guide: p.guide.key } : { none: true }];
};
const step = async (text) => (await steps(text))[0];

/** A gym that has finished the AI reminders set-up, with `n` members who agreed. */
async function setUp(w, org, members) {
  const s = await fuEngine.getSettings(w.db, org);
  await w.db.run('UPDATE followup_settings SET compliance_json = ?, enabled = 0 WHERE org_id = ?', [JSON.stringify({ ...s.compliance, accepted_terms: true }), org]);
  for (const m of members) await recordConsent(w.db, { orgId: org, clientId: m.memberId, channels: ['call', 'whatsapp'], action: 'granted', source: 'owner', evidence: 'Signed membership form', actorId: `owner_${org}` });
}
async function reminder(w, org, name, kind, status = 'active') {
  const rid = id('fr');
  await w.db.run(`INSERT INTO followup_rules (id, org_id, name, kind, status, config_json, sequence_json, language, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, '{}', ?, 'en', ?, ?, ?)`,
    [rid, org, name, kind, status, JSON.stringify([{ channel: 'call', after_hours: 0 }]), `owner_${org}`, now(), now()]);
  return rid;
}
async function callback(w, org, m, reason = 'Wants to know about annual plans') {
  const cid = id('fcb');
  await w.db.run(`INSERT INTO followup_callbacks (id, org_id, client_id, channel, reason, status, created_at, updated_at) VALUES (?, ?, ?, 'call', ?, 'new', ?, ?)`, [cid, org, m.memberId, reason, now(), now()]);
  return cid;
}
test('AI reminders on and off: on always asks first, off does not contact anyone, and it is the page\'s own switch', async (t) => {
  const w = await world(t);
  const rahul = await member(w, 'A', { name: 'Rahul Sharma' });
  const enabled = async (org = 'A') => !!Number((await w.db.q1('SELECT enabled FROM followup_settings WHERE org_id = ?', [org]))?.enabled);

  // nothing is switched on before the set-up, and it says why
  const early = await w.say('A', 'turn on ai reminders', { fresh: true });
  assert.match(item(early).text, /set-up first/);
  assert.ok(!early.pending, 'nothing to confirm');

  await setUp(w, 'A', [rahul]);
  await reminder(w, 'A', 'Payment pending', 'payment_due');
  const on = await w.say('A', 'turn on ai reminders', { fresh: true });
  assert.equal(item(on).actionId, 'followups.power');
  assert.equal(item(on).status, 'confirm');
  assert.equal(await enabled(), false, 'nothing before Confirm');
  await w.confirm('A', on.pending.runId);
  assert.equal(await enabled(), true);
  assert.equal(needsConfirm(getAction('followups.power'), { on: true }, {}), true);

  const again = await w.say('A', 'switch on ai reminders', { fresh: true });
  assert.match(item(again).text, /already on/);
  const off = await w.say('A', 'turn off all ai reminders', { fresh: true });
  if (off.pending) await w.confirm('A', off.pending.runId);
  assert.equal(await enabled(), false);
  assert.equal(await enabled('B'), false);
});

test('one reminder by what it is about: "turn off the fee reminder" pauses it, and never sends one', async (t) => {
  const w = await world(t);
  const rahul = await member(w, 'A', { name: 'Rahul Sharma' });
  await setUp(w, 'A', [rahul]);
  const fees = await reminder(w, 'A', 'Payment pending', 'payment_due');
  const plans = await reminder(w, 'A', 'Membership ending', 'membership_ending');
  const status = async (rid) => (await w.db.q1('SELECT status FROM followup_rules WHERE id = ?', [rid])).status;

  const r = await w.say('A', 'turn off the fee reminder', { fresh: true });
  assert.equal(item(r).actionId, 'followups.campaign');
  if (r.pending) await w.confirm('A', r.pending.runId);
  assert.equal(await status(fees), 'paused');
  assert.equal(await status(plans), 'active');
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM messages'), 0, 'no reminder was sent');

  const none = await w.say('A', 'start the welcome reminder', { fresh: true });
  assert.match(item(none).text, /no new member reminder yet/);
});

test('who wants to talk to you, and marking a call back done: only this gym\'s', async (t) => {
  const w = await world(t);
  const rahul = await member(w, 'A', { name: 'Rahul Sharma' });
  const priya = await member(w, 'A', { name: 'Priya Nair' });
  const zoya = await member(w, 'B', { name: 'Zoya Khan' });
  assert.match(item(await w.say('A', 'who wants to talk to me', { fresh: true })).text, /Nobody is waiting/);
  const cb = await callback(w, 'A', rahul);
  await callback(w, 'A', priya);
  const other = await callback(w, 'B', zoya);

  const list = await w.say('A', 'who asked for a call back', { fresh: true });
  assert.equal(item(list).actionId, 'followups.callbacks');
  assert.match(item(list).text, /^2 members want to talk to you: /);
  assert.ok(!JSON.stringify(list).includes('Zoya'), 'another gym never shows');

  const done = await w.say('A', "mark Rahul's call back done", { fresh: true });
  if (done.pending) await w.confirm('A', done.pending.runId);
  const st = async (x) => (await w.db.q1('SELECT status FROM followup_callbacks WHERE id = ?', [x])).status;
  assert.equal(await st(cb), 'completed');
  assert.equal(await st(other), 'new');
  assert.match(item(await w.say('A', 'I called Zoya back', { fresh: true })).text, /isn't waiting for a call back/);
});

test('what is left, the hours and who can be contacted come from the page\'s own numbers', async (t) => {
  const w = await world(t);
  const rahul = await member(w, 'A', { name: 'Rahul Sharma' });
  await member(w, 'A', { name: 'Priya Nair' });
  await setUp(w, 'A', [rahul]);
  await fuWallet.creditUnits(w.db, 'A', { whatsapp: 20 }, { values: { whatsapp: 20 }, reason: 'purchase' });
  const ov = (await w.call('GET', '/followups/overview', { token: owner('A') })).body;
  const bal = item(await w.say('A', 'how many call minutes are left', { fresh: true }));
  assert.equal(bal.actionId, 'followups.overview');
  assert.ok(bal.text.includes(`${ov.wallet.whatsapp} WhatsApp`), bal.text);
  assert.match(item(await w.say('A', 'how many members can be contacted', { fresh: true })).text, /^1 of 2 members can be contacted/);
  assert.match(item(await w.say('A', 'what are the calling hours', { fresh: true })).text, /^Members are contacted .+ (?:am|pm) to .+ (?:am|pm)\.$/);
});

test('Needs attention: one row per person in plain words, and marking them done keeps them off the list', async (t) => {
  const w = await world(t);
  const rahul = await member(w, 'A', { name: 'Rahul Sharma' });
  const priya = await member(w, 'A', { name: 'Priya Nair' });
  const zoya = await member(w, 'B', { name: 'Zoya Khan' });
  // really slipping: the last thing any of them logged was 20 days ago
  for (const m of [rahul, priya, zoya]) await w.db.run('INSERT INTO weight_logs (id, client_id, date, weight, created_at) VALUES (?, ?, ?, 80, ?)', [id('wl'), m.memberId, shiftDayKey(today, -20), now()]);
  const open = (m) => count(w.db, "SELECT COUNT(*) AS n FROM alerts WHERE client_id = ? AND status = 'open'", [m.memberId]);

  const list = item(await w.say('A', 'any alerts', { fresh: true }));
  assert.equal(list.actionId, 'alerts.list');
  assert.match(list.text, /^2 people need attention, 2 serious: /);
  assert.match(list.text, /Rahul Sharma \(has not used the app\)/);
  assert.equal(list.display.items.length, 2, 'one row per person');
  assert.ok(await open(rahul) > 0);

  const r = await w.say('A', 'mark Rahul as done in needs attention', { fresh: true });
  assert.equal(item(r).actionId, 'alerts.done');
  if (r.pending) await w.confirm('A', r.pending.runId);
  assert.equal(await open(rahul), 0);
  assert.equal((await w.db.q1("SELECT status FROM alerts WHERE client_id = ? AND type = 'INACTIVE'", [rahul.memberId])).status, 'followed_up');
  // looking again raises nothing: he stays off the list, the others stay on theirs
  assert.match(item(await w.say('A', 'any alerts', { fresh: true })).text, /^1 person needs attention, 1 serious: Priya Nair/);
  assert.match(item(await w.say('A', "Rahul's alert is not a problem", { fresh: true })).text, /isn't on the Needs attention list/);
  await w.say('B', 'any alerts', { fresh: true });
  assert.ok(await open(zoya) > 0, 'another gym is untouched');
});

test('a manager without the staff permission is refused, and a trainer never gets the switch', async (t) => {
  const w = await world(t);
  const trainer = tokenFor({ sub: 'trainer_A', role: 'TRAINER', org: 'A' });
  assert.equal((await w.call('PUT', '/followups/settings', { token: trainer, body: { enabled: true } })).status, 403);
  for (const a of ['followups.power', 'followups.callbacks', 'followups.callback_done', 'followups.overview']) assert.deepEqual(getAction(a).permissions, ['staff.manage'], a);
});

test('the pages under their new names, and the old names still work', async () => {
  for (const [said, page] of [
    ['open ai reminders', 'communication'], ['open ai communication', 'communication'], ['open the needs attention page', 'alerts'], ['open app invites', 'onboarding'],
    ['open on barbell', 'onboarding'], ['open join codes', 'qr'], ['open getting paid', 'payouts'], ['open insights', 'analytics'], ['open analytics', 'analytics'],
    ['open plan and billing', 'billing'], ['open gym and member app', 'gym_settings'], ['open managers', 'staff'], ['open branding', 'branding'], ['open concerns', 'concerns'],
  ]) assert.deepEqual([await step(said)].map((s) => [s.action, s.params?.page]), [['nav.open', page]], said);
  for (const old of ['AI Communication', 'On Barbell', 'Access control', 'Join QR codes']) assert.ok(!NAV_PAGES.some((p) => p.label === old), `${old} is not what the page is called any more`);
  assert.equal(guideFor('what is ai reminders')?.key, 'ai_comm');
});

test('a reminder to send is still a reminder to send', async () => {
  assert.equal((await steps('send a fee reminder to Rahul')).at(-1).action, 'messages.remind');
  assert.equal((await steps('remind everyone who owes money')).at(-1).action, 'messages.remind');
  assert.equal((await step('which leads need a call back')).action, 'leads.due');
  // stopping them for one member is about that member, never everybody's reminders
  assert.equal((await step('stop reminders for Rahul')).action, 'nav.open');
  assert.equal((await step('what are our timings')).action, 'gym.hours');
});
