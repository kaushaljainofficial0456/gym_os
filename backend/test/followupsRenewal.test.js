// ============================================================
// SUBSCRIPTION RENEWAL CALLING -- the four-stage workflow.
//
//   Stage 1  exactly N days before the end   prerecorded call (no AI)
//   Stage 2  exactly M days before the end   prerecorded call (no AI)
//   Stage 3  exactly K days after the end    AI conversation, 10 intents
//   Stage 4  the follow-up the member AGREED to on stage 3, capped
//
// Plus what each call used (billing pulse, TTS characters, provider-reported
// price / credits / tokens), the owner's settings, usage and member history
// endpoints, tenant isolation, and 600 members planned in one tick.
//
// Everything runs in TEST mode: no phone rings, no provider is paid. The AI
// side is simulator.js playing a member against the SAME server tools a live
// agent calls. Provider payload shapes are checked against their docs with a
// stubbed fetch; that is NOT proof a live account accepts them.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { memDb } from './helpers/followupsDb.js';
import { seedGym, addMember, enableGym, owner, startApi, today, noon, K } from './helpers/followupsSeed.js';

const wallet = await import('../src/services/followups/wallet.js');
const engine = await import('../src/services/followups/engine.js');
const conv = await import('../src/services/followups/conversations.js');
const cbs = await import('../src/services/followups/callbacks.js');
const recs = await import('../src/services/followups/recordings.js');
const schedule = await import('../src/services/followups/schedule.js');
const eleven = await import('../src/services/followups/providers/elevenlabs.js');
const { simulateConversation } = await import('../src/services/followups/simulator.js');
const { saveAgent } = await import('../src/services/followups/studio.js');
const { jobToken } = await import('../src/services/followups/config.js');
const { usageReport } = await import('../src/services/followups/usageReport.js');

const num = (v) => Number(v || 0);
let n = 0;

/** A short test tone as a PCM WAV (what an owner uploads). */
function tone(secs = 2) {
  const rate = 8000;
  const frames = rate * secs;
  const data = Buffer.alloc(frames * 2);
  for (let i = 0; i < frames; i++) data.writeInt16LE(Math.round(0.5 * 32767 * Math.sin((2 * Math.PI * 440 * i) / rate)), i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0, 'ascii'); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8, 'ascii');
  h.write('fmt ', 12, 'ascii'); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22);
  h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34);
  h.write('data', 36, 'ascii'); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

/** A gym with two recordings, an AI agent, capacity, and the workflow saved the way the owner's form saves it. */
async function renewalGym(db, org, { followups = true, maxFollowups = 2, first = 7, second = 5, after = 1, active = true } = {}) {
  await seedGym(db, org);
  await enableGym(db, org);                                   // 09:00-21:00 every day, compliance accepted
  await wallet.creditUnits(db, org, { 'voice:standard': 500, 'agent:standard': 500 }, { reason: 'purchase' });
  const r1 = await recs.saveRecording(db, org, `owner_${org}`, { buffer: tone(2), name: 'Seven days left', language: 'en' });
  const r2 = await recs.saveRecording(db, org, `owner_${org}`, { buffer: tone(3), name: 'Five days left', language: 'en' });
  const agent = await saveAgent(db, org, `owner_${org}`, { name: 'Renewals', language: 'en', purpose: 'Help members renew and answer their questions.' });
  const config = schedule.renewalConfig({
    first: { days_before: first, recording_id: r1.id }, second: { days_before: second, recording_id: r2.id }, after: { days_after: after, agent_id: agent.id },
    followups, max_followups: maxFollowups,
  });
  const rid = `fr_${org}_${++n}`;
  const ts = new Date().toISOString();
  await db.run(
    `INSERT INTO followup_rules (id, org_id, name, kind, status, config_json, sequence_json, per_day, gap_hours, language, voice_tier, agent_tier, recording_id, agent_id, purpose, created_at, updated_at)
     VALUES (?, ?, 'Renewal calls', 'membership_ending', ?, ?, ?, 1, 3, 'en', 'standard', 'standard', ?, ?, 'service', ?, ?)`,
    [rid, org, active ? 'active' : 'paused', JSON.stringify(config), JSON.stringify([{ channel: 'call', after_hours: 0 }]), r1.id, agent.id, ts, ts]);
  return { org, rid, r1, r2, agent };
}

const jobsOf = (db, org) => db.q('SELECT * FROM followup_jobs WHERE org_id = ? ORDER BY created_at', [org]);

/** One stage-3 AI call for member `m`, played by the simulator with a chosen member script. */
async function aiCall(db, g, m, scenario, { at = noon, stepKey = 'a1' } = {}) {
  const jid = `fj_rn_${g.org}_${++n}`;
  const ts = new Date().toISOString();
  await db.run(
    `INSERT INTO followup_jobs (id, org_id, rule_id, client_id, channel, dedupe_key, cycle_key, step_key, day_key, attempt, language, status, to_number, unit, variables_json, created_at, dialed_at, updated_at)
     VALUES (?, ?, ?, ?, 'agent', ?, ?, ?, ?, 1, 'en', 'dialing', ?, 'agent:standard', ?, ?, ?, ?)`,
    [jid, g.org, g.rid, m.cid, jid, `s:s_${m.cid}`, stepKey, today, m.phone, JSON.stringify({ name: 'Priya', gym: `Gym ${g.org}`, end_date: K(-1) }), ts, ts, ts]);
  await wallet.holdUnits(db, g.org, 'agent:standard', 3, { jobId: jid, ruleId: g.rid });
  await db.run('UPDATE followup_jobs SET units_held = 3 WHERE id = ?', [jid]);
  const job = await db.q1('SELECT * FROM followup_jobs WHERE id = ?', [jid]);
  await conv.ensureConversation(db, job, { agentId: g.agent.id, provider: 'test', simulated: true });
  const result = await simulateConversation(db, job, { kind: 'membership_ending', scenario, at, plans: [] });
  await engine.applyAgentResult(db, job, result);
  return {
    job: await db.q1('SELECT * FROM followup_jobs WHERE id = ?', [jid]),
    c: await db.q1('SELECT * FROM followup_conversations WHERE job_id = ?', [jid]),
    result,
  };
}
const autoCallbacks = (db, cid) => db.q(`SELECT * FROM followup_callbacks WHERE client_id = ? AND mode != 'human' ORDER BY created_at`, [cid]);

/* ═══════════════════════ the schedule: exact days only ═══════════════════════ */

test('schedule: each stage fires ONLY on its exact day -- no catch-up that would play the wrong recording', () => {
  const cfg = schedule.normalizeConfig('membership_ending', schedule.renewalConfig({
    first: { days_before: 7, recording_id: 'r1' }, second: { days_before: 5, recording_id: 'r2' }, after: { days_after: 1, agent_id: 'ag' },
  }));
  const facts = (endIn) => ({ membership: { id: 'mem1', startKey: K(-60), endKey: K(endIn), status: 'active' } });
  const step = (endIn) => schedule.dueStep('membership_ending', cfg, facts(endIn), today)?.stepKey ?? null;
  assert.equal(step(8), null);
  assert.equal(step(7), 'b7', 'stage 1: exactly 7 days before');
  assert.equal(step(6), null, 'day 6 is NOT a late stage 1');
  assert.equal(step(5), 'b5', 'stage 2: exactly 5 days before');
  for (const d of [4, 3, 2, 1, 0]) assert.equal(step(d), null, `${d} days before: nothing`);
  assert.equal(step(-1), 'a1', 'stage 3: exactly 1 day after the end');
  for (const d of [-2, -3, -10]) assert.equal(step(d), null, `${-d} days after: nothing (follow-ups are only the ones agreed)`);
  // Each stage brings its own mode and content.
  const rule = { id: 'r', kind: 'membership_ending', config: cfg, sequence: [{ channel: 'call', after_hours: 0 }], recording_id: 'r1', agent_id: 'ag' };
  assert.deepEqual(engine.ruleForStep(rule, 'b7').sequence, [{ channel: 'call', after_hours: 0 }]);
  assert.equal(engine.ruleForStep(rule, 'b5').recording_id, 'r2');
  assert.deepEqual(engine.ruleForStep(rule, 'a1').sequence, [{ channel: 'agent', after_hours: 0 }]);
  assert.equal(engine.ruleForStep(rule, 'a1').agent_id, 'ag');
  // An ordinary campaign without stages is unchanged.
  const plain = { ...rule, config: schedule.normalizeConfig('membership_ending', {}) };
  assert.equal(engine.ruleForStep(plain, 'b7'), plain);
  assert.match(schedule.describeSchedule('membership_ending', cfg), /^7 days before it ends \(prerecorded call\), 5 days before it ends \(prerecorded call\), 1 day after it ends \(AI conversation\); follow-up calls the member agrees to \(up to 2\)$/);
});

test('schedule: the owner form and the stored config round-trip; junk stage keys and modes are dropped', () => {
  const form = { first: { days_before: 10, recording_id: 'ra' }, second: { days_before: 3, recording_id: 'rb' }, after: { days_after: 2, agent_id: 'ag' }, followups: false, max_followups: 0 };
  const back = schedule.renewalForm(schedule.renewalConfig(form));
  assert.deepEqual(back, form);
  const cleaned = schedule.cleanStages({ b7: { mode: 'call', recording_id: 'x' }, zz: { mode: 'call' }, a1: { mode: 'sms' }, b5: { mode: 'agent', agent_id: 'bad id; drop table' } });
  assert.deepEqual(cleaned, { b7: { mode: 'call', recording_id: 'x', script_group_id: null }, b5: { mode: 'agent', agent_id: null } });
  assert.equal(schedule.renewalForm({ before: [7] }), null, 'not a workflow');
});

/* ═══════════════════════ planning and placing the stages ═══════════════════════ */

test('stages 1-3: one tick calls each member with the right stage, recording or AI -- and nobody else', async () => {
  const db = await memDb();
  const g = await renewalGym(db, 'w1');
  const m7 = await addMember(db, 'w1', { name: 'Seven', endIn: 7 });
  const m5 = await addMember(db, 'w1', { name: 'Five', endIn: 5 });
  const mA = await addMember(db, 'w1', { name: 'After', endIn: -1, unpaid: 1 });
  for (const d of [8, 6, 4, 1, 0, -2, 30]) await addMember(db, 'w1', { endIn: d });
  const noConsent = await addMember(db, 'w1', { endIn: 7, consent: [] });

  const plan = await engine.planOrg(db, 'w1', { at: noon });
  assert.equal(plan.queued, 3, JSON.stringify(plan));
  const queued = await jobsOf(db, 'w1');
  const by = Object.fromEntries(queued.map((j) => [j.client_id, j]));
  assert.equal(by[m7.cid].step_key, 'b7');
  assert.equal(by[m7.cid].channel, 'call');
  assert.equal(by[m5.cid].step_key, 'b5');
  assert.equal(by[m5.cid].channel, 'call');
  assert.equal(by[mA.cid].step_key, 'a1');
  assert.equal(by[mA.cid].channel, 'agent');
  assert.ok(!by[noConsent.cid], 'no permission for calls: not called');
  assert.equal((await engine.planOrg(db, 'w1', { at: noon })).queued, 0, 'a second tick queues nothing (dedupe)');

  await engine.dispatchOrg(db, 'w1', { at: noon });
  const placed = Object.fromEntries((await jobsOf(db, 'w1')).map((j) => [j.client_id, j]));
  assert.match(placed[m7.cid].message_text, /\[Recording: Seven days left, 2s\]/, 'stage 1 plays the first recording');
  assert.match(placed[m5.cid].message_text, /\[Recording: Five days left, 3s\]/, 'stage 2 plays the second recording');
  for (const cid of [m7.cid, m5.cid]) {
    assert.equal(placed[cid].unit, 'voice:standard', 'billed as a prerecorded voice minute');
    assert.equal(num(placed[cid].tts_chars), 0, 'test mode: no speech generated');
    assert.ok(!(await db.q1('SELECT id FROM followup_conversations WHERE job_id = ?', [placed[cid].id])), 'no AI, no conversation record');
  }
  assert.equal(placed[mA.cid].unit, 'agent:standard');
  const c = await db.q1('SELECT * FROM followup_conversations WHERE job_id = ?', [placed[mA.cid].id]);
  assert.ok(c, 'stage 3 is an AI conversation');
  assert.equal(num(c.simulated), 1);
});

test('stage 2 is cancelled when the member renewed after it was queued; stage 3 never starts for a renewed member', async () => {
  const db = await memDb();
  await renewalGym(db, 'w2');
  const m5 = await addMember(db, 'w2', { endIn: 5 });
  const mA = await addMember(db, 'w2', { endIn: -1 });
  await engine.planOrg(db, 'w2', { at: noon });
  assert.equal((await jobsOf(db, 'w2')).length, 2);
  // Both renew at the desk before the queue is placed.
  for (const m of [m5, mA]) {
    await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, start_date, end_date, status, payment_status) VALUES (?, 'w2', ?, 'Quarterly', 3000, ?, ?, 'active', 'paid')`,
      [`s_renew_${m.cid}`, m.cid, today, K(90)]);
  }
  await engine.dispatchOrg(db, 'w2', { at: noon });
  for (const j of await jobsOf(db, 'w2')) {
    assert.equal(j.status, 'skipped');
    assert.match(j.error, /No longer due/);
    assert.equal(num(j.units), 0, 'nothing charged');
  }
  assert.equal((await engine.planOrg(db, 'w2', { at: noon })).queued, 0);
});

test('calling hours and the paused workflow are respected', async () => {
  const db = await memDb();
  const g = await renewalGym(db, 'w3');
  await addMember(db, 'w3', { endIn: 7 });
  const late = new Date(`${today}T22:30:00+05:30`);
  assert.equal((await engine.planOrg(db, 'w3', { at: late })).reason, 'outside_hours');
  await engine.planOrg(db, 'w3', { at: noon });
  assert.equal((await engine.dispatchOrg(db, 'w3', { at: late })).reason, 'outside_hours', 'queued, but never placed after hours');
  await db.run(`UPDATE followup_rules SET status = 'paused' WHERE id = ?`, [g.rid]);
  await engine.dispatchOrg(db, 'w3', { at: noon });
  const [j] = await jobsOf(db, 'w3');
  assert.equal(j.status, 'skipped');
});

/* ═══════════════════════ stage 3: the ten intents ═══════════════════════ */

test('stage 3: every renewal intent is recognised and summarised for the owner', async () => {
  const db = await memDb();
  const g = await renewalGym(db, 'w4');
  const cases = [
    ['renew_yes', 'will_renew_now', 'renewing'],
    ['renew_later_no_reminder', 'will_renew_later', 'renewing_later'],
    ['busy_callback', 'request_callback', 'callback_scheduled'],
    ['price_question', 'ask_about_pricing', 'question_open'],
    ['membership_question', 'ask_about_membership', 'question_open'],
    ['wants_person', 'request_owner_callback', 'person_requested'],
    ['decline', 'not_interested', 'declined'],
    ['already_renewed', 'already_renewed', 'already_renewed'],
    ['stop', 'do_not_call', 'opted_out'],
    ['not_understood', 'unclear_response', 'not_understood'],
  ];
  for (const [scenario, intent, outcome] of cases) {
    const m = await addMember(db, 'w4', { endIn: -1 });
    const { c } = await aiCall(db, g, m, scenario);
    assert.equal(c.intent, intent, scenario);
    assert.equal(c.outcome, outcome, scenario);
    assert.ok(c.summary && c.summary.length > 10, `${scenario}: a summary`);
    assert.ok(conv.INTENTS.includes(c.intent));
  }
});

test('stage 3: "I will renew next Wednesday" -> the AI OFFERS a reminder; nothing is booked until the member says yes', async () => {
  const db = await memDb();
  const g = await renewalGym(db, 'w5');
  const m = await addMember(db, 'w5', { endIn: -1 });
  const { c, job } = await aiCall(db, g, m, 'renew_later');
  const transcript = JSON.parse(c.transcript_json);
  assert.ok(transcript.some((t) => t.role === 'agent' && /^Would you like me to call you on (tomorrow \()?Wednesday .* as a reminder\?/.test(t.text)), 'asked first, in those words');
  const tools = JSON.parse(c.tools_json);
  assert.deepEqual(tools.map((t) => t.result), ['offer', 'scheduled'], 'the offer books nothing; only the confirmed call does');
  const [cb] = await autoCallbacks(db, m.cid);
  assert.equal(cb.status, 'scheduled');
  assert.equal(cb.mode, 'agent');
  assert.match(cb.scheduled_local, / 18:00$/);
  assert.equal(c.intent, 'will_renew_later', 'the intent stays "will renew later"');
  assert.equal(c.outcome, 'callback_scheduled');
  assert.match(c.summary, /^Plans to renew later and agreed to a reminder call, booked for \w+day \d+ \w+ at 6 PM\.$/);
  assert.equal(job.outcome, 'callback_scheduled');

  // And straight through the tool, as a live agent would call it.
  const m2 = await addMember(db, 'w5', { endIn: -1 });
  const { job: j2 } = await aiCall(db, g, m2, 'hangup');
  const token = jobToken(j2.id);
  const offer = await conv.handleTool(db, { tool: 'schedule_callback', token, args: { when_text: 'next Wednesday at 6 pm', confirmed: false }, at: noon });
  assert.equal(offer.status, 'offer');
  assert.match(offer.ask, /^Would you like me to call you .*Wednesday.* at 6 PM as a reminder\?$/);
  assert.equal((await autoCallbacks(db, m2.cid)).length, 0, 'no booking without a yes');
});

test('stage 3: "no reminder, thanks" books nothing and says so', async () => {
  const db = await memDb();
  const g = await renewalGym(db, 'w6');
  const m = await addMember(db, 'w6', { endIn: -1 });
  const { c } = await aiCall(db, g, m, 'renew_later_no_reminder');
  assert.equal((await autoCallbacks(db, m.cid)).length, 0);
  assert.equal(c.intent, 'will_renew_later');
  assert.match(c.summary, /No reminder call was booked\.$/);
});

test('stage 3: "already renewed" asks the owner to check; a cut-off call and a time-limit call are reported honestly', async () => {
  const db = await memDb();
  const g = await renewalGym(db, 'w7');
  const a = await aiCall(db, g, await addMember(db, 'w7', { endIn: -1 }), 'already_renewed');
  assert.equal(num(a.c.owner_action_required), 1);
  assert.match(a.c.owner_action, /Check the renewal/);
  assert.match(a.c.summary, /Check the payment and update the membership/);
  const cut = await aiCall(db, g, await addMember(db, 'w7', { endIn: -1 }), 'interrupted');
  assert.equal(cut.c.status, 'incomplete');
  assert.equal(cut.c.intent, 'unclear_response');
  const long = await aiCall(db, g, await addMember(db, 'w7', { endIn: -1 }), 'time_limit');
  assert.equal(long.c.outcome, 'time_limit');
  assert.equal(long.c.status, 'incomplete');
  assert.match(long.c.summary, /reached its 3-minute limit/);
  assert.equal(num(long.job.units), 3, 'charged the 3 minutes talked');
});

test('stage 3: "stop calling me" opts the member out and cancels any booked follow-up', async () => {
  const db = await memDb();
  const g = await renewalGym(db, 'w8');
  const m = await addMember(db, 'w8', { endIn: -1 });
  await aiCall(db, g, m, 'renew_later');
  assert.equal((await autoCallbacks(db, m.cid))[0].status, 'scheduled');
  await aiCall(db, g, m, 'stop');
  assert.equal((await autoCallbacks(db, m.cid))[0].status, 'cancelled');
  const prefs = await db.q1('SELECT call_opted_out_at FROM followup_member_prefs WHERE client_id = ?', [m.cid]);
  assert.ok(prefs.call_opted_out_at);
});

/* ═══════════════════════ stage 4: the agreed follow-up ═══════════════════════ */

test('stage 4: the agreed follow-up runs at its time, as an AI call that refers to the previous call', async () => {
  const db = await memDb();
  const g = await renewalGym(db, 'w9');
  const m = await addMember(db, 'w9', { endIn: -1 });
  await aiCall(db, g, m, 'renew_later');
  const [cb] = await autoCallbacks(db, m.cid);
  const at = new Date(cb.scheduled_for);
  assert.equal((await cbs.queueDueCallbacks(db, 'w9', { at: new Date(at.getTime() - 60_000) })).queued, 0, 'not before its time');
  assert.equal((await cbs.queueDueCallbacks(db, 'w9', { at })).queued, 1);
  const job = await db.q1('SELECT * FROM followup_jobs WHERE callback_id = ?', [cb.id]);
  assert.equal(job.channel, 'agent');
  assert.equal(job.cycle_key, `s:s_${m.cid}`, 'tied to the same unrenewed membership');
  assert.match(JSON.parse(job.variables_json).callback_context, /asked to be called back .*Wednesday.* at 6 PM \(reminder to renew\)/);
  await engine.dispatchOrg(db, 'w9', { at });
  const done = await db.q1('SELECT * FROM followup_jobs WHERE id = ?', [job.id]);
  assert.notEqual(done.status, 'queued');
  const c = await db.q1('SELECT * FROM followup_conversations WHERE job_id = ?', [job.id]);
  if (c) assert.equal(c.from_callback_id, cb.id, 'the conversation knows it was the follow-up');
});

test('stage 4: never placed if the member renewed, opted out, or the follow-up was switched off', async () => {
  const db = await memDb();
  const g = await renewalGym(db, 'wa');
  const renewed = await addMember(db, 'wa', { endIn: -1 });
  await aiCall(db, g, renewed, 'renew_later');
  const [cb] = await autoCallbacks(db, renewed.cid);
  await db.run(`INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, start_date, end_date, status, payment_status) VALUES (?, 'wa', ?, 'Quarterly', 3000, ?, ?, 'active', 'paid')`,
    [`s_new_${renewed.cid}`, renewed.cid, today, K(90)]);
  const at = new Date(cb.scheduled_for);
  await cbs.queueDueCallbacks(db, 'wa', { at });
  await engine.dispatchOrg(db, 'wa', { at });
  const j = await db.q1('SELECT * FROM followup_jobs WHERE callback_id = ?', [cb.id]);
  assert.equal(j.status, 'skipped');
  assert.match(j.error, /renewed|paid|visited/);

  // Follow-ups switched off for the workflow: the agent cannot book one.
  const off = await renewalGym(db, 'wb', { followups: false });
  const m = await addMember(db, 'wb', { endIn: -1 });
  const { c } = await aiCall(db, off, m, 'renew_later');
  assert.equal((await autoCallbacks(db, m.cid)).length, 0);
  assert.deepEqual(JSON.parse(c.tools_json).map((t) => t.result), ['not_offered']);
});

test('stage 4: no endless loop -- a renewal gets at most max_followups booked calls', async () => {
  const db = await memDb();
  const g = await renewalGym(db, 'wc', { maxFollowups: 1 });
  const m = await addMember(db, 'wc', { endIn: -1 });
  await aiCall(db, g, m, 'renew_later');
  assert.equal((await autoCallbacks(db, m.cid)).length, 1);
  // The follow-up call itself: the member again says "next Wednesday".
  const second = await aiCall(db, g, m, 'renew_later');
  const results = JSON.parse(second.c.tools_json).map((t) => t.result);
  assert.ok(results.includes('limit'), `the cap stops a second booking (${results})`);
  const live = (await autoCallbacks(db, m.cid)).filter((x) => x.status === 'scheduled');
  assert.equal(live.length, 1, 'still only the first follow-up');
});

test('stage 4: past the owner\'s monthly spending limit, an agreed follow-up goes to the staff list instead of the automation', async () => {
  const db = await memDb();
  const g = await renewalGym(db, 'wd');
  const m = await addMember(db, 'wd', { endIn: -1 });
  await aiCall(db, g, m, 'renew_later');
  const [cb] = await autoCallbacks(db, m.cid);
  await db.run('UPDATE followup_settings SET monthly_cap_inr = 100 WHERE org_id = ?', ['wd']);
  await db.run(`INSERT INTO followup_ledger (id, org_id, unit, delta, reason, charge_inr, created_at) VALUES ('fl_cap', 'wd', 'agent:standard', -10, 'usage', 150, ?)`, [new Date().toISOString()]);
  const out = await cbs.queueDueCallbacks(db, 'wd', { at: new Date(cb.scheduled_for) });
  assert.equal(out.queued, 0);
  assert.equal(out.handed_to_staff, 1);
  assert.equal(out.spend_cap, 1);
  const after = await cbs.getCallback(db, 'wd', cb.id);
  assert.equal(after.mode, 'human', 'a person calls instead');
  assert.equal(after.status, 'new');
  assert.match(JSON.parse(after.events_json).at(-1).note, /spending limit/);
});

/* ═══════════════════════ what each call used ═══════════════════════ */

test('cost: billed seconds follow the provider pulse; TTS characters and the agent minute are priced per call', () => {
  const book = wallet.DEFAULT_PRICE_BOOK;
  const voice = `voice:${book.tiers.voice[0].id}`;
  const agent = `agent:${book.tiers.agent[0].id}`;
  assert.equal(book.costs.pulse_secs, 30, "the default pulse is Plivo India's 30 s");
  assert.equal(wallet.jobCost(book, voice, { secs: 0 }).billedSecs, 0, 'unanswered: nothing billed');
  assert.equal(wallet.jobCost(book, voice, { secs: 1 }).billedSecs, 30);
  assert.equal(wallet.jobCost(book, voice, { secs: 60 }).billedSecs, 60);
  assert.equal(wallet.jobCost(book, voice, { secs: 61 }).billedSecs, 90, 'a 61 s call is three 30 s pulses');
  const sixty = { ...book, costs: { ...book.costs, pulse_secs: 60 } };
  assert.equal(wallet.jobCost(sixty, voice, { secs: 61 }).billedSecs, 120, 'a 60 s pulse: two pulses');
  const fifteen = { ...book, costs: { ...book.costs, pulse_secs: 15 } };
  assert.equal(wallet.jobCost(fifteen, voice, { secs: 61 }).billedSecs, 75, 'a 15 s pulse');
  const cached = wallet.jobCost(book, voice, { secs: 45, ttsChars: 0 }).cost;
  const fresh = wallet.jobCost(book, voice, { secs: 45, ttsChars: 2000 }).cost;
  assert.ok(fresh > cached, 'newly generated speech costs more than cached audio');
  const infra = 1 + book.costs.infra_pct / 100;
  assert.equal(cached, Math.round(book.costs.telephony_per_min * infra * 100) / 100, '45 s = two 30 s pulses = one minute of telephony');
  const a = wallet.jobCost(book, agent, { secs: 125 });
  assert.equal(a.billedSecs, 150);
  assert.equal(a.cost, Math.round(2.5 * (book.tiers.agent[0].agent_per_min + book.costs.telephony_per_min) * infra * 100) / 100);
  assert.deepEqual(wallet.jobCost(book, 'sms', { secs: 10 }), { billedSecs: 30, cost: 0 });
  // Barbell's voice service: each part priced from what the call measured.
  const std = book.tiers.agent.find((t) => t.provider === 'voice');
  assert.ok(std, 'a voice-service agent tier exists');
  const v = wallet.jobCost(book, `agent:${std.id}`, { secs: 95, sttSecs: 95, ttsChars: 600, llmIn: 7200, llmOut: 480 });
  const tts = book.tiers.voice.find((t) => t.provider === 'sarvam').tts_per_1k_chars;
  const expect = (120 / 60 * book.costs.telephony_per_min + 95 / 60 * book.costs.stt_per_min + 0.6 * tts + 7200 / 1e6 * book.costs.llm_in_per_1m + 480 / 1e6 * book.costs.llm_out_per_1m) * infra;
  assert.equal(v.cost, Math.round(expect * 100) / 100);
  assert.ok(v.cost < 5, `about Rs 3.5-4 for a 95 s AI call (${v.cost})`);
  assert.equal(wallet.jobCost(book, `agent:${std.id}`, { secs: 95 }).cost, Math.round(2 * (std.agent_per_min + book.costs.telephony_per_min) * infra * 100) / 100, 'no measured usage: the per-minute fallback');
  // The pulse is part of the price book the console edits, and is validated.
  assert.equal(wallet.cleanPriceBook({ ...book, costs: { ...book.costs, pulse_secs: 15 } }).costs.pulse_secs, 15);
  assert.throws(() => wallet.cleanPriceBook({ ...book, costs: { ...book.costs, pulse_secs: -1 } }), /out of range/);
});

test('cost: a prerecorded call records billed seconds; Exotel\'s own price is kept apart and a late price never re-bills', async () => {
  const db = await memDb();
  await renewalGym(db, 'we');
  const m = await addMember(db, 'we', { endIn: 7 });
  const jid = 'fj_cost_1';
  const ts = new Date().toISOString();
  await db.run(`INSERT INTO followup_jobs (id, org_id, client_id, channel, dedupe_key, day_key, attempt, status, to_number, unit, tts_chars, created_at, updated_at)
                VALUES (?, 'we', ?, 'call', ?, ?, 1, 'dialing', ?, 'voice:standard', 0, ?, ?)`, [jid, m.cid, jid, today, m.phone, ts, ts]);
  await wallet.holdUnits(db, 'we', 'voice:standard', 1, { jobId: jid });
  await db.run('UPDATE followup_jobs SET units_held = 1 WHERE id = ?', [jid]);
  await engine.applyCallStatus(db, { id: jid }, { status: 'completed', duration: 61 });
  let j = await db.q1('SELECT * FROM followup_jobs WHERE id = ?', [jid]);
  assert.equal(num(j.units), 2, 'the gym pays per started minute');
  assert.equal(num(j.billed_secs), 90, 'three 30 s pulses');
  assert.equal(j.provider_cost, null, 'no price reported: null, never a guessed 0');
  const ledger = await db.q1(`SELECT cost_estimate FROM followup_ledger WHERE job_id = ? AND reason = 'usage'`, [jid]);
  assert.ok(num(ledger.cost_estimate) > 0, 'our estimate is on the ledger');
  // Exotel reports its price later: kept, nothing re-billed.
  await engine.applyCallStatus(db, { id: jid }, { status: 'completed', duration: 61, price: '2.40' });
  j = await db.q1('SELECT * FROM followup_jobs WHERE id = ?', [jid]);
  assert.equal(num(j.provider_cost), 2.4);
  assert.equal(num(j.units), 2);
  assert.equal((await db.q(`SELECT id FROM followup_ledger WHERE job_id = ? AND reason = 'usage'`, [jid])).length, 1, 'one usage row, ever');
});

test('cost: an AI call keeps the provider\'s credits and LLM tokens as reported; ElevenLabs payloads are read defensively', async () => {
  const db = await memDb();
  const g = await renewalGym(db, 'wf');
  const m = await addMember(db, 'wf', { endIn: -1 });
  const jid = 'fj_cost_ai';
  const ts = new Date().toISOString();
  await db.run(`INSERT INTO followup_jobs (id, org_id, rule_id, client_id, channel, dedupe_key, cycle_key, step_key, day_key, attempt, status, to_number, unit, created_at, updated_at)
                VALUES (?, 'wf', ?, ?, 'agent', ?, ?, 'a1', ?, 1, 'dialing', ?, 'agent:standard', ?, ?)`, [jid, g.rid, m.cid, jid, `s:s_${m.cid}`, today, m.phone, ts, ts]);
  await wallet.holdUnits(db, 'wf', 'agent:standard', 3, { jobId: jid });
  await db.run('UPDATE followup_jobs SET units_held = 3 WHERE id = ?', [jid]);
  const raw = JSON.stringify({
    type: 'post_call_transcription',
    data: {
      conversation_id: 'conv_1',
      conversation_initiation_client_data: { dynamic_variables: { followup_job: jobToken(jid) } },
      metadata: { call_duration_secs: 95, cost: 812, charging: { llm_usage: { irreversible_generation: { model_usage: { 'gemini-2.0-flash': { input: { tokens: 1200, price: 0.001 }, output_total: { tokens: 300, price: 0.002 } } } } } } },
      analysis: { data_collection_results: { outcome: { value: 'renewing' }, intent: { value: 'will_renew_now' }, reason: { value: 'Will renew today' } } },
      transcript: [{ role: 'agent', message: 'Hi', time_in_call_secs: 0 }, { role: 'user', message: 'I will renew today', time_in_call_secs: 4 }],
    },
  });
  const parsed = eleven.conversation.parseResult(raw);
  assert.equal(parsed.intent, 'will_renew_now');
  assert.equal(parsed.llm_tokens, 1500, 'input + output tokens of the billed generation');
  assert.equal(parsed.cost.credits, 812);
  await engine.applyAgentResult(db, { id: jid }, parsed);
  const j = await db.q1('SELECT * FROM followup_jobs WHERE id = ?', [jid]);
  assert.equal(num(j.units), 2, '95 s = 2 started minutes for the gym');
  assert.equal(num(j.billed_secs), 120);
  assert.equal(num(j.provider_credits), 812);
  assert.equal(num(j.llm_tokens), 1500);
  // Nothing reported: nothing invented.
  assert.equal(eleven.llmTokens(undefined), null);
  assert.equal(eleven.llmTokens({ irreversible_generation: { model_usage: {} } }), null);
  assert.equal(eleven.llmTokens({ some: { tokens: '12' }, other: { tokens: 3 } }), 15, 'no irreversible part: the whole object');
});

test('cost: placing a live-style recording call counts only the speech generated for it (cached audio is free)', async () => {
  const db = await memDb();
  await seedGym(db, 'wg');
  const rec = await recs.saveRecording(db, 'wg', 'owner_wg', { buffer: tone(2), name: 'Offer', language: 'en' });
  const crypto = await import('node:crypto');
  const voiceId = 'sarvam:priya';
  const notice = 'This is an automated call from Gym wg.';
  const menu = 'To talk to us, press 1.';
  for (const text of [notice, menu]) {
    const b = tone(1);
    const hash = crypto.createHash('sha256').update(`${voiceId}|en|${text}`).digest('hex');
    await db.run(`INSERT INTO followup_audio (id, org_id, hash, voice_id, chars, data_b64, bytes, created_at, last_used_at) VALUES (?, 'wg', ?, ?, ?, ?, ?, ?, ?)`,
      [`fa_${hash.slice(0, 8)}`, hash, voiceId, text.length, b.toString('base64'), b.length, new Date().toISOString(), new Date().toISOString()]);
  }
  const seen = [];
  await recs.callAudio(db, 'wg', { recordingId: rec.id, voiceId, language: 'en', notice, menu, onSynth: (c) => seen.push(c) });
  assert.deepEqual(seen, [0], 'notice and menu were already cached: 0 characters generated');
  await recs.callAudio(db, 'wg', { recordingId: rec.id, voiceId, language: 'en', notice, menu, onSynth: (c) => seen.push(c) });
  assert.deepEqual(seen, [0], 'the joined file itself was cached: nothing generated at all');
});

test('ElevenLabs agent: silence ends a call after 20 s, the LLM is chosen by env, language switching only when switched on', async () => {
  const sent = [];
  const prevFetch = globalThis.fetch;
  const prevEnv = { ELEVENLABS_API_KEY: process.env.ELEVENLABS_API_KEY };
  process.env.ELEVENLABS_API_KEY = 'xi_test';
  globalThis.fetch = async (url, init) => { sent.push({ url: String(url), body: JSON.parse(init.body) }); return new Response(JSON.stringify({ agent_id: 'ag_1' }), { status: 200 }); };
  try {
    await eleven.upsertAgent({ name: 'Gym · Renewals', prompt: 'p', firstMessage: 'Hi', language: 'en', voiceId: 'v1' });
    await eleven.upsertAgent({ name: 'Gym · Renewals', prompt: 'p', firstMessage: 'Hi', language: 'en', voiceId: 'v1', switchLanguages: ['hi'], llm: 'gemini-2.0-flash' });
  } finally {
    globalThis.fetch = prevFetch;
    if (prevEnv.ELEVENLABS_API_KEY === undefined) delete process.env.ELEVENLABS_API_KEY; else process.env.ELEVENLABS_API_KEY = prevEnv.ELEVENLABS_API_KEY;
  }
  const [plain, multi] = sent.map((s) => s.body.conversation_config);
  assert.deepEqual(plain.turn, { turn_timeout: 7, silence_end_call_timeout: 20 });
  assert.equal(plain.agent.prompt.llm, undefined, 'no LLM override unless configured');
  assert.equal(plain.agent.prompt.built_in_tools, undefined, 'no language switching unless switched on');
  assert.equal(multi.agent.prompt.llm, 'gemini-2.0-flash');
  assert.deepEqual(multi.agent.prompt.built_in_tools.language_detection, { type: 'system', name: 'language_detection', params: { system_tool_type: 'language_detection' } });
});

/* ═══════════════════════ the owner's screens (API) ═══════════════════════ */

test('owner API: the renewal workflow is saved as ONE campaign, validated, audited, and isolated per gym', async () => {
  const api = await startApi();
  try {
    const { db, call } = api;
    await seedGym(db, 'oa');
    await seedGym(db, 'ob');
    await engine.getSettings(db, 'oa');
    const r1 = await recs.saveRecording(db, 'oa', 'owner_oa', { buffer: tone(2), name: 'Seven', language: 'en' });
    const r2 = await recs.saveRecording(db, 'oa', 'owner_oa', { buffer: tone(3), name: 'Five', language: 'en' });
    const agent = await saveAgent(db, 'oa', 'owner_oa', { name: 'Renewals', language: 'en', purpose: 'Help members renew their membership.' });
    const otherRec = await recs.saveRecording(db, 'ob', 'owner_ob', { buffer: tone(2), name: 'Gym B offer', language: 'en' });
    const me = owner('oa');
    const body = { first: { days_before: 7, recording_id: r1.id }, second: { days_before: 5, recording_id: r2.id }, after: { days_after: 1, agent_id: agent.id }, agent_tier: 'standard' };

    assert.equal((await call('GET', '/api/followups/renewal-workflow', me)).json.workflow, null);
    assert.match((await call('PUT', '/api/followups/renewal-workflow', me, { ...body, second: { days_before: 7, recording_id: r2.id } })).json.error, /closer to the end date/);
    assert.equal((await call('PUT', '/api/followups/renewal-workflow', me, { ...body, second: { days_before: 5, recording_id: otherRec.id } })).status, 422, "another gym's recording");
    assert.equal((await call('PUT', '/api/followups/renewal-workflow', me, { ...body, after: { days_after: 1, agent_id: 'fa_nope' } })).status, 422);
    const blocked = await call('PUT', '/api/followups/renewal-workflow', me, { ...body, active: true });
    assert.equal(blocked.status, 409, 'compliance checklist first');
    assert.equal(blocked.json.code, 'compliance_required');

    const saved = await call('PUT', '/api/followups/renewal-workflow', me, body);
    assert.equal(saved.status, 200, JSON.stringify(saved.json));
    assert.equal(saved.json.workflow.status, 'paused', 'saved paused until switched on');
    assert.deepEqual(saved.json.workflow.first, { days_before: 7, recording_id: r1.id });
    assert.deepEqual(saved.json.workflow.after, { days_after: 1, agent_id: agent.id });
    assert.equal(saved.json.workflow.max_followups, 2);

    await db.run(`UPDATE followup_settings SET compliance_json = ? WHERE org_id = 'oa'`, [JSON.stringify({ accepted_terms: true })]);
    // Another active renewal campaign would call the same members.
    await db.run(`INSERT INTO followup_rules (id, org_id, name, kind, status, config_json, sequence_json, created_at, updated_at) VALUES ('fr_old', 'oa', 'Old reminders', 'membership_ending', 'active', '{}', '[{"channel":"call"}]', ?, ?)`, [new Date().toISOString(), new Date().toISOString()]);
    const clash = await call('PUT', '/api/followups/renewal-workflow', me, { ...body, active: true });
    assert.equal(clash.status, 409);
    assert.equal(clash.json.code, 'renewal_clash');
    await db.run(`UPDATE followup_rules SET status = 'paused' WHERE id = 'fr_old'`);
    const on = await call('PUT', '/api/followups/renewal-workflow', me, { ...body, max_followups: 1, active: true });
    assert.equal(on.json.workflow.status, 'active');
    assert.equal(on.json.workflow.max_followups, 1);
    const rules = await db.q(`SELECT id, config_json FROM followup_rules WHERE org_id = 'oa' AND id != 'fr_old'`);
    assert.equal(rules.length, 1, 'updated in place, never duplicated');
    assert.equal(JSON.parse(rules[0].config_json).workflow, 'renewal');
    const audit = await db.q(`SELECT action FROM followup_audit WHERE org_id = 'oa' AND action LIKE 'renewal_workflow%' ORDER BY created_at`);
    assert.deepEqual(audit.map((a) => a.action), ['renewal_workflow_created', 'renewal_workflow_updated']);
    const view = (await call('GET', '/api/followups/renewal-workflow', me)).json;
    assert.deepEqual(view.other_renewal_campaigns, [{ id: 'fr_old', name: 'Old reminders', status: 'paused' }]);

    // The generic on/off switch enforces the same rule both ways.
    const old = await call('POST', '/api/followups/rules/fr_old/status', me, { status: 'active' });
    assert.equal(old.status, 409, 'the old campaign cannot start while the workflow runs');
    assert.equal(old.json.code, 'renewal_clash');
    const wfId = on.json.workflow.id;
    assert.equal((await call('POST', `/api/followups/rules/${wfId}/status`, me, { status: 'paused' })).status, 200);
    assert.equal((await call('POST', '/api/followups/rules/fr_old/status', me, { status: 'active' })).status, 200, 'with the workflow paused it can');
    assert.equal((await call('POST', `/api/followups/rules/${wfId}/status`, me, { status: 'active' })).json.code, 'renewal_clash');
    await call('POST', '/api/followups/rules/fr_old/status', me, { status: 'paused' });

    // Isolation and roles.
    assert.equal((await call('GET', '/api/followups/renewal-workflow', owner('ob'))).json.workflow, null, "gym B never sees gym A's workflow");
    const trainer = { sub: 'trainer_oa', role: 'TRAINER', org: 'oa' };
    assert.equal((await call('PUT', '/api/followups/renewal-workflow', trainer, body)).status, 403);
    assert.equal((await call('GET', '/api/followups/renewal-workflow', {})).status, 401);
    // The generic campaign route validates stage content the same way.
    const viaRules = await call('POST', '/api/followups/rules', me, {
      name: 'Sneaky', kind: 'membership_ending', sequence: [{ channel: 'call' }], recording_id: r1.id,
      config: { workflow: 'renewal', exact_days: true, before: [7], after_every: 0, stages: { b7: { mode: 'call', recording_id: otherRec.id } } },
    });
    assert.equal(viaRules.status, 422);
  } finally { await api.close(); }
});

test('owner API: this month\'s usage by kind of call and stage, and a member\'s call history -- only their own gym', async () => {
  const api = await startApi();
  try {
    const { db, call } = api;
    const g = await renewalGym(db, 'ou');
    await seedGym(db, 'ov');
    const m7 = await addMember(db, 'ou', { endIn: 7 });
    const mA = await addMember(db, 'ou', { endIn: -1 });
    await engine.planOrg(db, 'ou', { at: noon });
    await engine.dispatchOrg(db, 'ou', { at: noon });
    const followed = await addMember(db, 'ou', { endIn: -1 });
    await aiCall(db, g, followed, 'renew_later');

    const s = (await call('GET', '/api/followups/usage/summary', owner('ou'))).json;
    const jobs = await jobsOf(db, 'ou');
    assert.equal(s.modes.prerecorded.calls, jobs.filter((j) => j.channel === 'call').length);
    assert.equal(s.modes.ai.calls, jobs.filter((j) => j.channel === 'agent').length);
    assert.equal(s.modes.followup.calls, 0, 'the follow-up has not run yet');
    assert.deepEqual(s.stages.map((x) => x.step).sort(), ['a1', 'b7'].filter((k) => jobs.some((j) => j.step_key === k)).sort());
    // The dispatched stage-3 call plays a scenario picked from its job id, so count from the rows.
    const later = await db.q1(`SELECT COUNT(*) AS n FROM followup_conversations WHERE org_id = 'ou' AND intent = 'will_renew_later'`);
    assert.ok(num(later.n) >= 1);
    assert.equal(s.intents.will_renew_later, num(later.n));
    const booked = await db.q1(`SELECT COUNT(*) AS n FROM followup_callbacks WHERE org_id = 'ou' AND mode != 'human' AND status = 'scheduled'`);
    assert.equal(s.followups.scheduled, num(booked.n));
    const charged = await db.q1(`SELECT SUM(charge_inr) AS v FROM followup_ledger WHERE org_id = 'ou' AND reason = 'usage'`);
    assert.equal(s.total_charged, Math.round(num(charged.v) * 100) / 100);
    assert.ok(!('cost' in s.modes.prerecorded), "the platform's own costs are not shown to the gym");
    const empty = (await call('GET', '/api/followups/usage/summary', owner('ov'))).json;
    assert.equal(empty.modes.prerecorded.calls + empty.modes.ai.calls + empty.modes.followup.calls, 0, "gym B sees none of gym A's calls");

    const h = (await call('GET', `/api/followups/members/${followed.cid}/history`, owner('ou'))).json;
    const row = h.jobs[0];
    assert.equal(row.stage, 'after_1');
    assert.equal(row.intent, 'will_renew_later');
    assert.equal(row.followup_status, 'scheduled');
    assert.match(row.followup_at, / 18:00$/);
    assert.ok(row.summary);
    const h7 = (await call('GET', `/api/followups/members/${m7.cid}/history`, owner('ou'))).json;
    assert.equal(h7.jobs[0].stage, 'before_7');
    assert.equal((await call('GET', `/api/followups/members/${mA.cid}/history`, owner('ov'))).status, 404, "another gym's member");
  } finally { await api.close(); }
});

test('founder report: measured usage per mode sits beside the money, provider-reported figures with how many calls carried them', async () => {
  const db = await memDb();
  await renewalGym(db, 'wr');
  await addMember(db, 'wr', { endIn: 7 });
  await addMember(db, 'wr', { endIn: 5 });
  await engine.planOrg(db, 'wr', { at: noon });
  await engine.dispatchOrg(db, 'wr', { at: noon });
  const connected = (await jobsOf(db, 'wr')).find((j) => j.status === 'completed');
  if (connected) await db.run('UPDATE followup_jobs SET provider_cost = 1.5 WHERE id = ?', [connected.id]);
  const r = await usageReport(db, { orgId: 'wr' });
  const mm = r.modes.prerecorded.measured;
  const jobs = await jobsOf(db, 'wr');
  assert.equal(mm.talk_secs, jobs.reduce((t, j) => t + num(j.duration_secs), 0));
  assert.equal(mm.billed_secs, jobs.reduce((t, j) => t + num(j.billed_secs), 0));
  assert.ok(mm.billed_secs >= mm.talk_secs, 'billed at the pulse, never less than talked');
  assert.equal(mm.provider_reported.calls, connected ? 1 : 0);
  if (connected) assert.equal(mm.provider_reported.cost_inr, 1.5);
  assert.deepEqual(r.modes.interactive.measured.llm_tokens, { calls: 0, total: 0, input: 0, output: 0 });
});

/* ═══════════════════════ performance ═══════════════════════ */

test('performance: 600 members are planned in one tick, only the due ones, and a second tick adds nothing', async () => {
  const db = await memDb();
  await renewalGym(db, 'wp');
  const ends = [7, 5, -1, 6, 3, 0, 30, -5, 10, 2];
  for (let i = 0; i < 600; i++) await addMember(db, 'wp', { endIn: ends[i % ends.length] });
  const t0 = Date.now();
  const plan = await engine.planOrg(db, 'wp', { at: noon });
  const ms = Date.now() - t0;
  assert.equal(plan.queued, 180, '60 each on day 7, day 5 and the day after');
  assert.ok(ms < 20_000, `planned in ${ms} ms`);
  const steps = await db.q(`SELECT step_key, COUNT(*) AS n FROM followup_jobs WHERE org_id = 'wp' GROUP BY step_key ORDER BY step_key`);
  assert.deepEqual(steps.map((x) => [x.step_key, num(x.n)]), [['a1', 60], ['b5', 60], ['b7', 60]]);
  assert.equal((await engine.planOrg(db, 'wp', { at: noon })).queued, 0);
});
