// JARVIS 2.0 -- the new actions, workflows, follow-ups, the stop control,
// the daily reminder cap, the structured model path, and the two route
// hardenings that came out of the security audit (trainer_id on a client,
// money on the gym's own day). Every write is checked in the database,
// not in Jarvis's reply: a reply that says "done" proves nothing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, member, monthlyStartEndingOn, count, owner, tokenFor, today } from './helpers/jarvisWorld.js';
import { shiftDayKey, dayStartUtc } from '../src/utils/time.js';
import { allActions, getAction, describeAll } from '../src/services/jarvis/registry.js';
import { NAV_IDS } from '../src/services/jarvis/nav.js';
import { NAV_ROUTES } from '../../frontend/src/pages/jarvis/navRegistry.js';
import { parse } from '../src/services/jarvis/parser.js';
import { plan } from '../src/services/jarvis/planner.js';
import { planSchema, systemPrompt, validatePlan } from '../src/services/jarvis/llm.js';
import { EVALSET } from '../src/services/jarvis/evalset.js';
import { writeAudit } from '../src/services/jarvis/store.js';

const K = (d) => shiftDayKey(today, d);
const env = { today: '2026-12-11', tz: 'Asia/Kolkata' };
const ownerPortal = { permissions: ['members.view', 'members.create', 'members.edit', 'members.deactivate', 'memberships.manage', 'payments.record', 'payments.adjust', 'reports.financial', 'dashboard.view', 'attendance.view', 'checkin.record', 'staff.manage', 'leads.manage', 'plans.manage', 'receipts.generate'] };

/* ───────────────────────── the registry ───────────────────────── */

test('registry 2.0: every action is complete, and every page it opens exists on both sides', () => {
  const actions = allActions();
  assert.ok(actions.length >= 77, `${actions.length} actions`);
  for (const a of actions) {
    assert.ok(a.module && a.title && a.description, a.id);
    assert.ok(['L1', 'L2', 'L3'].includes(a.risk), a.id);
    assert.ok(Array.isArray(a.permissions), a.id);
    if (a.risk === 'L3') assert.notEqual(a.confirm, false, `${a.id}: L3 always confirms`);
    if (a.nav) assert.ok(NAV_IDS.includes(a.nav), `${a.id} opens unknown page ${a.nav}`);
  }
  assert.deepEqual(Object.keys(NAV_ROUTES).sort(), [...NAV_IDS].sort(), 'browser and server page lists match');
  const matrix = describeAll();
  assert.equal(matrix.length, actions.length);
  for (const row of matrix) assert.ok(['always', 'never', 'depends'].includes(row.confirm), row.id);
  for (const id of ['plans.create', 'plans.archive']) assert.equal(getAction(id).risk, 'L3');
});

test('planner 2.0: the rules pass every labelled request', () => {
  const failures = [];
  for (const c of EVALSET) {
    const steps = parse(c.text, env).steps || [];
    const got = steps.map((s) => s.action);
    const sub = (want, have) => Object.entries(want || {}).every(([k, v]) => (v && typeof v === 'object' ? sub(v, have?.[k]) : have?.[k] === v));
    if (JSON.stringify(got) !== JSON.stringify(c.plan) || (c.params && !sub(c.params, steps[0]?.params))) failures.push(`${c.text} -> ${got.join(' > ') || '(nothing)'}`);
  }
  assert.deepEqual(failures, []);
});

test('staff attendance: a trainer with no shift set is never called absent, and no raw status shows', () => {
  const a = allActions().find((x) => x.id === 'staff.attendance_today');
  const out = a.summarize({ today: '2026-12-11' }, {}, { date: '2026-12-11', summary: { present: 0 }, roster: [{ name: 'Arjun Mehta', status: 'NO_RECORD' }] });
  assert.match(out.text, /^Today, of 1 trainer: 0 in, 1 with no check-in and no shift set\. Without a shift I can't call a missing check-in absent\.$/);
  assert.equal(out.display.items[0].sub, 'no check-in · no shift set');
  assert.doesNotMatch(JSON.stringify(out), /no_record/i);
});

test('planner 2.0: the fixes from the model scores keep their details', () => {
  const one = (t) => parse(t, env).steps;
  // a renewal keeps who, how long and how they paid; ", he paid cash" is not a second request
  assert.deepEqual(one('give kabir another 3 months, he paid cash'), [{ action: 'memberships.renew', params: { member: { name: 'kabir' }, plan: { months: 3 }, method: 'cash', amount: null } }]);
  assert.equal(one('add 2 more months for Rahul Sharma')[0].params.plan.months, 2);
  assert.equal(one('give asha another quarter')[0].params.plan.months, 3);
  // free days are an extension, which says "extend": no renewal is guessed
  assert.notEqual(parse('give rahul 2 extra months free, gym was closed', env).steps?.[0]?.action, 'memberships.renew');
  // a reminder to "the guys whose plans end tomorrow" finds them first
  assert.deepEqual(one('ping the guys whose plans end tomorrow about renewing').map((s) => [s.action, s.params.day || s.params.members]), [['members.expiring', '2026-12-12'], ['messages.remind', { ref: true }]]);
  // a coach's clients are members, not staff attendance
  assert.notEqual(one("which trainer's clients haven't come in this week")[0].action, 'staff.attendance_today');
  assert.equal(one('is any coach absent today')[0].action, 'staff.attendance_today');
  // "contacted" leads are a stage; leads not contacted yet are due
  assert.equal(one('show contacted leads')[0].action, 'leads.list');
  assert.equal(one("show the leads we haven't contacted yet")[0].action, 'leads.due');
});

test('planner 2.0: follow-ups re-ask the last question with one thing changed', async () => {
  const cfg = { llmProvider: 'rules' };
  const context = { lastIntent: { action: 'finance.revenue', params: { range: { from: '2026-12-01', to: '2026-12-11', label: 'this month' } } } };
  let r = await plan('what about last month?', { cfg, env, context });
  assert.deepEqual(r.steps, [{ action: 'finance.revenue', params: { range: { from: '2026-11-01', to: '2026-11-30', label: 'last month' } } }]);
  r = await plan('and for 30 days', { cfg, env, context: { lastIntent: { action: 'insights.inactive_members', params: { days: 15 } } } });
  assert.deepEqual(r.steps, [{ action: 'insights.inactive_members', params: { days: 30 } }]);
  r = await plan('what about last month?', { cfg, env, context: {} });
  assert.ok(!r.steps?.length, 'nothing to follow up on: no guess');
  r = await plan('what about him?', { cfg, env, context: { lastIntent: { action: 'memberships.renew', params: {} } } });
  assert.ok(!r.steps?.length, 'a write is never repeated from a follow-up');
});

/* ───────────────────── the optional local model ───────────────────── */

test('model: Ollama gets a JSON schema limited to this person\'s actions, and the plan is still validated', async (t) => {
  const schema = planSchema({ permissions: ['members.view'] });
  const ids = schema.properties.steps.items.properties.action.enum;
  assert.ok(ids.includes('members.count'));
  assert.ok(!ids.includes('payments.refund'), 'no money actions without the permission');
  assert.ok(!ids.includes('plans.create'));
  assert.match(systemPrompt(ownerPortal, { lists: ['renewal_ready'], lastAction: 'finance.revenue' }, '2026-12-11'), /renewal_ready[\s\S]*Examples:/);

  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  let sent = null;
  globalThis.fetch = async (url, init) => {
    sent = { url: String(url), body: JSON.parse(init.body) };
    // A model that tries to grant itself a refund and to run SQL.
    return new Response(JSON.stringify({ message: { content: JSON.stringify({ steps: [
      { action: 'members.count', params: { status: 'ACTIVE' } },
      { action: 'payments.refund', params: { member: { id: 'cl_other_gym' }, amount: 99999 } },
      { action: 'sql.run', params: { q: 'DROP TABLE clients' } },
    ] }) } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const cfg = { llmProvider: 'ollama', llmMode: 'primary', llmTimeoutMs: 2000, maxSteps: 6, maxTextChars: 600 };
  const r = await plan('how many members are active and refund everyone', { cfg, env, portal: { permissions: ['members.view'] }, context: {} });
  assert.match(sent.url, /\/api\/chat$/);
  assert.equal(sent.body.stream, false);
  assert.equal(sent.body.format.properties.steps.items.properties.action.enum.includes('payments.refund'), false);
  assert.deepEqual(r.steps.map((s) => s.action), ['members.count'], 'the refund and the SQL are dropped');
  assert.equal(r.brain, 'model:ollama');

  // Validation never accepts ids the model made up.
  const v = validatePlan({ steps: [{ action: 'members.profile', params: { member: { id: 'cl_x', name: 'Asha' } } }] }, { ...env, portal: ownerPortal }, { maxSteps: 6 });
  assert.equal(v[0]?.params?.member?.id, undefined);
});

test('model: unreachable model falls back to the rules and says so', async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async () => { throw new Error('connect ECONNREFUSED'); };
  const r = await plan('blorp the frobnicator', { cfg: { llmProvider: 'ollama', llmMode: 'fallback', llmTimeoutMs: 1000, maxSteps: 6, maxTextChars: 600 }, env, portal: ownerPortal, context: {} });
  assert.equal(r.brain, 'rules');
  assert.match(r.brainNote, /not reachable/);
  const ok = await plan("what's today's revenue", { cfg: { llmProvider: 'ollama', llmMode: 'fallback', llmTimeoutMs: 1000, maxSteps: 6, maxTextChars: 600 }, env, portal: ownerPortal, context: {} });
  assert.deepEqual(ok.steps.map((s) => s.action), ['finance.revenue'], 'the rules answered; the model was not needed');
});

/* ──────────────────────────── workflows ──────────────────────────── */

test('renewal desk: expiring this week, keep those who paid, remind only them', async (t) => {
  const w = await world(t);
  const paid = await member(w, 'A', { name: 'Paid Pooja', plan: 'monthly', start: monthlyStartEndingOn(K(3)) });
  const owes = await member(w, 'A', { name: 'Owing Omkar', plan: 'monthly', start: monthlyStartEndingOn(K(4)), paid: false });
  await member(w, 'A', { name: 'Annual Anil', plan: 'annual' });
  await member(w, 'B', { name: 'Other Gym Ojas', plan: 'monthly', start: monthlyStartEndingOn(K(3)) });

  const r = await w.say('A', 'Find memberships expiring this week, separate the members who still owe money, and send renewal reminders to those who have cleared their dues');
  assert.deepEqual(r.items.map((i) => [i.actionId, i.status]).slice(0, 2), [['workflows.renewal_desk', 'ok'], ['lists.filter', 'ok']], JSON.stringify(r.items.map((i) => i.text)));
  assert.match(r.items[0].text, /2 /);
  assert.ok(r.pending, 'the reminder waits for a yes');
  assert.deepEqual(r.pending.preview.items.at(-1).recipients.map((x) => x.name), ['Paid Pooja']);
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM messages'), 0);

  const c = await w.confirm('A', r.pending.runId);
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM messages WHERE client_id = ?', [paid.memberId]), 1);
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM messages WHERE client_id = ?', [owes.memberId]), 0);
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM messages'), 1, 'nobody else, and nobody in gym B');
});

test('workflows: briefing and monthly review are read-only reports built from real data', async (t) => {
  const w = await world(t);
  await member(w, 'A', { name: 'Asha Verma', plan: 'monthly', start: monthlyStartEndingOn(K(2)) });
  await member(w, 'A', { name: 'Ravi Kumar', plan: 'quarterly', paid: false });
  const before = await count(w.db, 'SELECT COUNT(*) AS n FROM payments');
  let r = await w.say('A', 'Give me a complete overview of my gym today');
  assert.equal(r.items[0].actionId, 'workflows.briefing');
  assert.equal(r.items[0].status, 'ok');
  assert.equal(r.items[0].display.type, 'report');
  assert.ok(r.items[0].display.sections.length >= 3);
  r = await w.say('A', 'Generate a complete monthly business report');
  assert.equal(r.items[0].actionId, 'workflows.monthly_review');
  assert.match(JSON.stringify(r.items[0]), /expenses/i, 'no profit figure without recorded expenses');
  assert.doesNotMatch(r.items[0].text, /profit (is|was|of) ₹/i);
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM payments'), before, 'reports write nothing');
});

test('insights: at-risk is labelled an estimate; collection is actual money', async (t) => {
  const w = await world(t);
  await member(w, 'A', { name: 'Never Came', plan: 'monthly', start: monthlyStartEndingOn(K(5)), paid: false });
  let r = await w.say('A', 'Which members are at risk of leaving?');
  assert.equal(r.items[0].actionId, 'insights.at_risk');
  assert.equal(r.items[0].display?.basis?.kind, 'estimate');
  assert.match(JSON.stringify(r.items[0]), /Never Came/);
  r = await w.say('A', 'how is collection going');
  assert.equal(r.items[0].actionId, 'insights.collection');
  assert.equal(r.items[0].display?.basis?.kind, 'actual');
  assert.match(JSON.stringify(r.items[0].display), /1,200|1200/, 'the unpaid monthly fee is owed');
});

test('parallel reads: two questions in one sentence run together and are both audited', async (t) => {
  const w = await world(t);
  await member(w, 'A', { name: 'Asha Verma' });
  const r = await w.say('A', "What's today's revenue and who hasn't visited in 2 weeks?");
  assert.deepEqual(r.items.map((i) => i.actionId), ['finance.revenue', 'insights.inactive_members']);
  assert.ok(r.items.every((i) => i.status === 'ok' && i.parallel));
  assert.equal(await count(w.db, "SELECT COUNT(*) AS n FROM jarvis_audit WHERE org_id = 'A' AND status = 'ok'"), 2);
});

test('follow-up in a real conversation: "what about last month?"', async (t) => {
  const w = await world(t);
  await member(w, 'A', { name: 'Asha Verma' });
  let r = await w.say('A', "What's this month's revenue?");
  assert.equal(r.items[0].actionId, 'finance.revenue');
  r = await w.say('A', 'what about last month?');
  assert.equal(r.items[0].actionId, 'finance.revenue');
  assert.match(r.items[0].text, /last month/i);
});

test('list refinement with nothing on screen works on the whole directory, and "exclude" refuses', async (t) => {
  const w = await world(t);
  await member(w, 'A', { name: 'Owing Omkar', paid: false });
  await member(w, 'A', { name: 'Paid Pooja' });
  let r = await w.say('A', 'only the ones who owe money', { fresh: true });
  assert.equal(r.items[0].status, 'ok', r.items[0].text);
  assert.match(r.items[0].text, /Owing Omkar/);
  assert.doesNotMatch(r.items[0].text, /Paid Pooja/);
  r = await w.say('A', 'exclude those who have already paid', { fresh: true });
  assert.notEqual(r.items[0]?.status, 'ok');
});

/* ──────────────────────────── new writes ──────────────────────────── */

test('enquiry stage: changed directly, verified, and undone', async (t) => {
  const w = await world(t);
  const made = await w.call('POST', '/manager/leads', { token: owner('A'), body: { name: 'Meera Iyer', phone: '9123456789', interest: 'yoga' } });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const id = made.body.lead.id;
  const r = await w.say('A', "mark Meera's enquiry as contacted");
  assert.equal(r.items[0].actionId, 'leads.update');
  assert.equal(r.items[0].status, 'ok', r.items[0].text);
  assert.equal((await w.db.q1('SELECT status FROM gym_leads WHERE id = ?', [id])).status, 'CONTACTED');
  const u = await w.call('POST', `/jarvis/undo/${r.items[0].undo.auditId}`, { token: owner('A') });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.equal((await w.db.q1('SELECT status FROM gym_leads WHERE id = ?', [id])).status, 'NEW');
});

test('plans: creating one is L3, needs a yes, saves the price, and undo archives it', async (t) => {
  const w = await world(t);
  const r = await w.say('A', 'create a 6 month plan called Half Year for 7000');
  assert.ok(r.pending, 'L3 always confirms');
  assert.equal(r.pending.preview.risk, 'L3');
  assert.equal(await count(w.db, "SELECT COUNT(*) AS n FROM packages WHERE name = 'Half Year'"), 0, 'nothing before the yes');
  const c = await w.confirm('A', r.pending.runId);
  assert.equal(c.status, 200, JSON.stringify(c.body));
  const row = await w.db.q1("SELECT * FROM packages WHERE name = 'Half Year' AND org_id = 'A'");
  assert.equal(Number(row.amount), 7000);
  const item = c.body.reply.items[0];
  const u = await w.call('POST', `/jarvis/undo/${item.undo.auditId}`, { token: owner('A') });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.equal(String((await w.db.q1('SELECT status FROM packages WHERE id = ?', [row.id])).status).toLowerCase(), 'archived');
  const again = await w.say('A', 'create a plan called Monthly for 1500');
  assert.notEqual(again.items[0]?.status, 'ok', 'a duplicate name is refused');
});

test('member contact edit: confirmed, verified in the record, and undone', async (t) => {
  const w = await world(t);
  const m = await member(w, 'A', { name: 'Rahul Sharma' });
  const before = (await w.call('GET', `/manager/members/${m.memberId}`, { token: owner('A') })).body.member.phone;
  const r = await w.say('A', "change Rahul's phone to 9876500001");
  assert.ok(r.pending, JSON.stringify(r.items));
  const c = await w.confirm('A', r.pending.runId);
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.match((await w.call('GET', `/manager/members/${m.memberId}`, { token: owner('A') })).body.member.phone, /9876500001/);
  const u = await w.call('POST', `/jarvis/undo/${c.body.reply.items[0].undo.auditId}`, { token: owner('A') });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.equal((await w.call('GET', `/manager/members/${m.memberId}`, { token: owner('A') })).body.member.phone, before);
  const bad = await w.say('A', "change Rahul's email to not-an-email");
  assert.ok(!bad.pending || bad.ask, 'an invalid email is asked about, not sent');
});

test('staff: a trainer\'s correction request is approved through Jarvis', async (t) => {
  const w = await world(t);
  const trainer = tokenFor({ sub: 'trainer_A', role: 'TRAINER', org: 'A' });
  const req = await w.call('POST', '/attendance/me/corrections', { token: trainer, body: { date: K(-1), check_in: '07:00', check_out: '15:00', reason: 'Forgot to check in' } });
  assert.equal(req.status, 201, JSON.stringify(req.body));
  let r = await w.say('A', 'any attendance corrections pending');
  assert.equal(r.items[0].actionId, 'staff.corrections');
  assert.match(r.items[0].text, /Vikram A/);
  r = await w.say('A', "approve Vikram's attendance correction");
  assert.ok(r.pending, JSON.stringify(r.items));
  const c = await w.confirm('A', r.pending.runId);
  assert.equal(c.status, 200, JSON.stringify(c.body));
  const left = await w.call('GET', '/attendance/corrections', { token: owner('A') });
  assert.equal(left.body.corrections.length, 0, 'no longer pending');
});

/* ─────────────────────── control and limits ─────────────────────── */

test('stop: a waiting request is cancelled, a finished one cannot be stopped, another gym cannot see it', async (t) => {
  const w = await world(t);
  await member(w, 'A', { name: 'Asha Verma' });
  const r = await w.say('A', 'send Asha Verma a renewal reminder');
  assert.ok(r.pending);
  assert.equal((await w.call('POST', `/jarvis/runs/${r.pending.runId}/stop`, { token: owner('B') })).status, 404);
  const s = await w.call('POST', `/jarvis/runs/${r.pending.runId}/stop`, { token: owner('A') });
  assert.equal(s.status, 200, JSON.stringify(s.body));
  assert.equal((await w.db.q1('SELECT status FROM jarvis_runs WHERE id = ?', [r.pending.runId])).status, 'cancelled');
  assert.equal((await w.confirm('A', r.pending.runId)).status, 409, 'a stopped request cannot be confirmed afterwards');
  assert.equal((await w.call('POST', `/jarvis/runs/${r.pending.runId}/stop`, { token: owner('A') })).status, 409);
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM messages'), 0);
});

test('daily cap: reminders stop at the gym\'s daily limit, counted across requests', async (t) => {
  const w = await world(t);
  const prev = process.env.JARVIS_DAILY_MESSAGE_CAP;
  process.env.JARVIS_DAILY_MESSAGE_CAP = '10';
  t.after(() => { if (prev === undefined) delete process.env.JARVIS_DAILY_MESSAGE_CAP; else process.env.JARVIS_DAILY_MESSAGE_CAP = prev; });
  await member(w, 'A', { name: 'Asha Verma' });
  await writeAudit(w.db, { orgId: 'A', userId: 'owner_A', actionId: 'messages.remind', risk: 'L3', params: { recipients: Array.from({ length: 10 }, (_, i) => ({ id: `cl_${i}` })) }, status: 'ok' });
  const r = await w.say('A', 'send Asha Verma a renewal reminder');
  assert.ok(!r.pending, 'nothing to confirm');
  assert.match(r.items[0].text, /limit of 10/);
  // Gym B has its own allowance.
  await member(w, 'B', { name: 'Bina Rao' });
  const b = await w.say('B', 'send Bina Rao a renewal reminder');
  assert.ok(b.pending);
});

/* ───────────────────── route hardening (audit) ───────────────────── */

test('trainer_id on a client: only an active coach of the same gym, audited, null unassigns', async (t) => {
  const w = await world(t);
  const m = await member(w, 'A', { name: 'Rahul Sharma' });
  const patch = (trainerId, token = owner('A')) => w.call('PATCH', `/clients/${m.memberId}`, { token, body: { trainer_id: trainerId } });
  let r = await patch('trainer_B');
  assert.equal(r.status, 422, 'gym B\'s trainer');
  assert.equal(r.body.code, 'trainer_not_in_gym');
  r = await patch(m.memberId);
  assert.equal(r.status, 422, 'a member id is not a coach');
  await w.db.run("UPDATE users SET active = 0 WHERE id = 'trainer2_A'");
  assert.equal((await patch('trainer2_A')).status, 422, 'a deactivated coach');
  assert.equal((await w.db.q1('SELECT trainer_id FROM clients WHERE id = ?', [m.memberId])).trainer_id ?? null, null, 'nothing was stored');
  r = await patch('trainer_A');
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await w.db.q1('SELECT trainer_id FROM clients WHERE id = ?', [m.memberId])).trainer_id, 'trainer_A');
  assert.equal(await count(w.db, "SELECT COUNT(*) AS n FROM gym_audit_logs WHERE org_id = 'A' AND action = 'client.trainer_changed'"), 1);
  r = await patch(null);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal((await w.db.q1('SELECT trainer_id FROM clients WHERE id = ?', [m.memberId])).trainer_id ?? null, null);
  assert.equal((await patch('trainer_A', owner('B'))).status >= 400, true, 'gym B cannot touch gym A\'s client');
  // The member's own coach may still edit the record, but not who coaches it.
  await patch('trainer_A');
  const asCoach = tokenFor({ sub: 'trainer_A', role: 'TRAINER', org: 'A' });
  assert.equal((await patch('trainer2_A', asCoach)).status, 403, 'a coach cannot hand the client on');
  assert.equal((await patch(null, asCoach)).status, 403, 'or drop them');
  assert.equal((await w.call('PATCH', `/clients/${m.memberId}`, { token: asCoach, body: { target_weight: 70 } })).status, 200, 'other edits still work for the coach');
  assert.equal((await w.db.q1('SELECT trainer_id FROM clients WHERE id = ?', [m.memberId])).trainer_id, 'trainer_A');
  const self = await w.db.q1('SELECT user_id FROM clients WHERE id = ?', [m.memberId]);
  assert.equal((await patch('trainer_A', tokenFor({ sub: self.user_id, role: 'CLIENT', org: 'A' }))).status, 403, 'members never reach this route');
});

test('money on the gym\'s day: a payment at 01:00 IST counts today, not yesterday', async (t) => {
  const w = await world(t);
  const m = await member(w, 'A', { name: 'Early Bird' });
  const oneAm = new Date(Date.parse(dayStartUtc(today, 'Asia/Kolkata')) + 60 * 60_000).toISOString();
  await w.db.run('UPDATE payments SET paid_at = ? WHERE client_id = ?', [oneAm, m.memberId]);
  const todays = await w.call('GET', `/manager/payments?from=${today}&to=${today}`, { token: owner('A') });
  assert.equal(todays.status, 200);
  assert.equal(todays.body.payments.filter((p) => p.memberId === m.memberId).length, 1);
  const yesterdays = await w.call('GET', `/manager/payments?from=${K(-1)}&to=${K(-1)}`, { token: owner('A') });
  assert.equal(yesterdays.body.payments.filter((p) => p.memberId === m.memberId).length, 0);
});
