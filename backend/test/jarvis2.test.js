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
import { parse, pickOption } from '../src/services/jarvis/parser.js';
import { plan } from '../src/services/jarvis/planner.js';
import { ALL_PERMISSIONS } from '../src/services/manager/permissions.js';
import { planSchema, systemPrompt, validatePlan } from '../src/services/jarvis/llm.js';
import { EVALSET } from '../src/services/jarvis/evalset.js';
import { writeAudit } from '../src/services/jarvis/store.js';

const K = (d) => shiftDayKey(today, d);
const env = { today: '2026-12-11', tz: 'Asia/Kolkata' };
const ownerPortal = { permissions: ['members.view', 'members.create', 'members.edit', 'members.deactivate', 'memberships.manage', 'payments.record', 'payments.adjust', 'reports.financial', 'dashboard.view', 'attendance.view', 'checkin.record', 'staff.manage', 'leads.manage', 'plans.manage', 'receipts.generate'] };

/* ───────────────────────── the registry ───────────────────────── */

test('registry 2.0: every action is complete, and every page it opens exists on both sides', () => {
  const actions = allActions();
  assert.ok(actions.length >= 75, `${actions.length} actions`);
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

/* ───────────────────── spoken answers to questions ───────────────────── */

test("dialogue: the owner's Jarvis-mode conversation of 2026-12-13, word for word", async (t) => {
  const w = await world(t);
  // the name in the request itself, with an age after it
  let r = await w.say('A', 'add a new member with name Ritika Singh age 16', { fresh: true, source: 'wake' });
  assert.equal(r.ask?.question, "What's Ritika's phone number?");
  // "I told you" is never taken as a name or a number
  r = await w.say('A', 'I told you', { source: 'wake', addressed: false });
  assert.equal(r.text, "Sorry, I missed it. What's Ritika's phone number?");
  // the start of the number, said with a pause after it, then the rest
  r = await w.say('A', '98375', { source: 'wake', addressed: false });
  assert.match(r.text, /^98375… and the rest\?$/);
  // "listen completely then answer" (heard as "lesson"): the owner wasn't done
  r = await w.say('A', 'lesson completely then answer okay', { source: 'wake', addressed: false });
  assert.equal(r.text, "Sorry. Go ahead, I'm listening.");
  r = await w.say('A', '37 472', { source: 'wake', addressed: false });
  assert.match(r.ask?.question || '', /^What's Ritika's email\?/);
  // "leave this work" drops it
  r = await w.say('A', 'leave this work', { source: 'wake', addressed: false });
  assert.equal(r.text, "Okay, I've dropped that.");
  assert.equal(r.ask, null);
  // dropping and asking something new in one breath: the new request, with its member
  r = await w.say('A', 'add a new member named Ritika Singh', { source: 'wake' });
  r = await w.say('A', 'I am saying leave this work we are going to do something else send a message to Aman Verma he is a client', { source: 'wake' });
  assert.match(r.text, /dropped that/);
  assert.doesNotMatch(r.text, /Which members\?/);
  // nothing was registered
  assert.equal(await count(w.db, "SELECT COUNT(*) AS n FROM users WHERE name = 'Ritika Singh'"), 0);
  // a wrong answer twice: a way out is offered
  r = await w.say('A', 'add a new member named Kiran Rao', { fresh: true });
  r = await w.say('A', 'membership');
  r = await w.say('A', 'membership');
  assert.match(r.text, /Or say "leave it" to stop\.$/);
  // words that weren't for Jarvis, not understood: let pass, and left out of the history
  r = await w.say('A', 'now', { fresh: true, source: 'wake', addressed: false });
  assert.equal(r.quiet, true);
  const stored = await w.db.q1("SELECT data_json FROM jarvis_messages WHERE role = 'assistant' ORDER BY created_at DESC, id DESC LIMIT 1");
  assert.equal(JSON.parse(stored.data_json).quiet, true);
});

test('dropping a task never swallows a request that starts like one', async () => {
  const { dropTask, phoneInPieces, parseSpokenName } = await import('../src/services/jarvis/parser.js');
  for (const t of ["cancel Rahul's membership", 'cancel the membership of Rahul', 'stop the morning briefing', 'stop sending reminders to Rahul', 'cancel this membership', 'leave Rahul', 'stop that reminder']) assert.equal(dropTask(t), null, t);
  for (const [t, rest] of [['leave this work', ''], ['forget it show pending payments', 'show pending payments'], ['never mind lets do something else show revenue', 'show revenue'], ['chhodo', ''], ['leave it, who owes money', 'who owes money']]) assert.deepEqual(dropTask(t), { rest }, t);
  assert.deepEqual(phoneInPieces('', '99'), { partial: '99' });
  assert.deepEqual(phoneInPieces('98375', 'three seven four seven two'), { phone: '9837537472' });
  assert.equal(phoneInPieces('', 'membership'), null);
  for (const n of ['I told you', 'listen completely then answer okay', 'what did you say', 'membership']) assert.equal(parseSpokenName(n), undefined, n);
  assert.equal(parseSpokenName('Ritika Singh age 16'), 'Ritika Singh');
  // these are requests to the planner, not drops
  const said = async (t) => (await plan(t, { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} })).steps?.map((x) => x.action) || [];
  assert.notDeepEqual(await said("cancel Rahul's membership"), []);
  assert.notDeepEqual(await said('stop sending reminders to Rahul'), []);
});

test('dialogue: the add-member conversation from the owner\'s screenshots, spoken', async (t) => {
  const w = await world(t);
  let r = await w.say('A', 'Okay, now add a new member.', { fresh: true });
  assert.equal(r.ask?.question, "What's the new member's full name?");
  // the microphone cut off after "his name is": no member called "His"
  r = await w.say('A', 'His name is.');
  assert.match(r.text, /^I missed the name itself\. What's the new member's full name\?$/);
  r = await w.say('A', 'his name is kabir singh.');
  assert.equal(r.ask?.question, "What's Kabir's phone number?");
  // 15 digits: said once, kept if the owner says so
  r = await w.say('A', '111222222222222.');
  assert.match(r.text, /^That number has 15 digits, and Indian mobile numbers have 10\. What's Kabir's number\?/);
  r = await w.say('A', 'nine eight seven six five double four three two one');
  assert.match(r.ask?.question || '', /^What's Kabir's email\?/);
  // "I don't know" is answered, not "Sorry, I didn't get that"
  r = await w.say('A', "I don't know his email.");
  assert.match(r.text, /it's how the member signs in/);
  assert.doesNotMatch(r.text, /Sorry, I didn't get that/);
  r = await w.say('A', 'kabir at gmail dot com');
  assert.match(r.ask?.question || '', /^Which plan is Kabir joining\?/);
  r = await w.say('A', 'The monthly plan.');
  assert.match(r.ask?.question || '', /^How did Kabir pay/);
  r = await w.say('A', 'Yeah, sure.');
  assert.match(r.text, /^Sure, but how was it paid\? Cash, UPI, card, bank transfer or not paid yet\?$/);
  r = await w.say('A', 'Cash.');
  assert.ok(r.pending, JSON.stringify(r));
  const lines = Object.fromEntries(r.pending.preview.items[0].lines);
  assert.equal(lines.Name, 'Kabir Singh');
  assert.equal(lines.Phone, '9876544321');
  assert.equal(lines.Email, 'kabir@gmail.com');
  // nothing is written before the confirmation
  assert.equal(await count(w.db, "SELECT COUNT(*) AS n FROM users WHERE email = 'kabir@gmail.com'"), 0);
});

test('dialogue: "keep it" keeps a number Jarvis queried, and one answer can fill two questions', async (t) => {
  const w = await world(t);
  let r = await w.say('A', 'add a new member', { fresh: true });
  r = await w.say('A', 'Meera Nair, 98765 12345, meera at gmail dot com');
  // name, phone and email from one answer: straight to the plan
  assert.match(r.ask?.question || '', /^Which plan is Meera joining\?/);
  r = await w.say('A', 'add a new member Dev Rao, phone 0044 20 7946 0958', { fresh: true });
  assert.match(r.text, /digits, and Indian mobile numbers have 10/);
  r = await w.say('A', 'keep it');
  assert.match(r.ask?.question || '', /^What's Dev's email\?/);
});

test('voice: ElevenLabs speaks with the server\'s key, never shows it, falls back on failure, and has a daily cap', async (t) => {
  const keys = ['JARVIS_TTS_PROVIDER', 'ELEVENLABS_API_KEY', 'JARVIS_TTS_DAILY_CHARS'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  Object.assign(process.env, { JARVIS_TTS_PROVIDER: 'elevenlabs', ELEVENLABS_API_KEY: 'sk_test_server_only', JARVIS_TTS_DAILY_CHARS: '500' });
  t.after(() => { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
  const realFetch = globalThis.fetch;
  const seen = [];
  let answer = 200;
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://api.elevenlabs.io/')) return realFetch(url, init);
    seen.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    return answer === 200 ? new Response(new Uint8Array([0xff, 0xfb, 0x90, 0x44]), { status: 200, headers: { 'content-type': 'audio/mpeg' } }) : new Response('{"detail":"invalid key"}', { status: answer });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const w = await world(t);

  const st = await w.call('GET', '/jarvis/status', { token: owner('A') });
  assert.equal(st.body.voice.engine, 'elevenlabs');
  assert.equal(st.body.voice.tts, 'server');
  assert.deepEqual(st.body.voice.voices.map((v) => v.id), ['eric', 'chris', 'jessica', 'will', 'roger', 'river', 'george', 'daniel']);
  assert.doesNotMatch(JSON.stringify(st.body), /sk_test_server_only/);

  let r = await w.call('POST', '/jarvis/tts', { token: owner('A'), body: { text: 'Good morning.', voice: 'george', speed: 1.1 } });
  assert.equal(r.status, 200);
  // the streaming endpoint, piped through: audio starts before the clip is done
  assert.match(seen[0].url, /\/v1\/text-to-speech\/JBFqnCBsd6RMkjVDRZzb\/stream\?output_format=mp3_44100_128$/);
  assert.equal(r.headers?.['content-type'] || r.headers?.get?.('content-type') || 'audio/mpeg', 'audio/mpeg');
  assert.equal(seen[0].headers['xi-api-key'], 'sk_test_server_only');
  assert.equal(seen[0].body.model_id, 'eleven_flash_v2_5');
  assert.equal(seen[0].body.voice_settings.speed, 1.1);
  assert.equal(seen[0].body.voice_settings.style, 0, 'no style boost: it adds latency');
  // an unknown voice id from the browser is ignored: the configured one (Eric by default) is used
  await w.call('POST', '/jarvis/tts', { token: owner('A'), body: { text: 'Hi.', voice: 'some-cloned-voice-id' } });
  assert.match(seen[1].url, /cjVigY5qzO86Huf0OWal/);

  answer = 401;
  r = await w.call('POST', '/jarvis/tts', { token: owner('A'), body: { text: 'Hello again.' } });
  assert.equal(r.status, 503);
  assert.equal(r.body.code, 'tts_bad_key');

  answer = 200;
  r = await w.call('POST', '/jarvis/tts', { token: owner('A'), body: { text: 'x'.repeat(450) } });
  assert.equal(r.status, 200);
  r = await w.call('POST', '/jarvis/tts', { token: owner('A'), body: { text: 'y'.repeat(100) } });
  assert.equal(r.status, 429);
  assert.equal(r.body.code, 'tts_daily_cap');
  // the cap is per gym
  r = await w.call('POST', '/jarvis/tts', { token: owner('B'), body: { text: 'y'.repeat(100) } });
  assert.equal(r.status, 200);
});

test('starter commands: every suggestion on the Jarvis screen plans with the rules alone', async () => {
  const { SUGGESTION_GROUPS, SUGGESTIONS } = await import('../src/routes/jarvis.js');
  const all = [...SUGGESTIONS, ...SUGGESTION_GROUPS.flatMap((g) => g.items)];
  assert.ok(all.includes('Show pending payments'));
  for (const s of all) {
    const r = parse(s, env);
    assert.ok(r.steps.length > 0 && !r.unsupported, `${s} -> ${JSON.stringify(r)}`);
  }
});

/* ───────────────────────── the trained tier ───────────────────────── */

import { classify, trainedPlan, fillSlots, expandTraining } from '../src/services/jarvis/intent.js';
import { normalizeHinglish } from '../src/services/jarvis/hinglish.js';
import { soundKey, nameScore } from '../src/services/jarvis/resolve.js';
import { EVALSET_UNSEEN, EVALSET_BATCH3, EVALSET_BATCH4, EVALSET_BATCH5 } from '../src/services/jarvis/evalset.js';
import { correctTypos, fixHeard, nearestWord } from '../src/services/jarvis/spell.js';
import { devanagariToLatin } from '../src/services/jarvis/hinglish.js';

test('trained tier: thousands of phrasings, the same model on every machine, and the rules still decide first', async () => {
  const a = expandTraining();
  const b = expandTraining();
  assert.ok(a.length > 5000, `${a.length} examples`);
  assert.deepEqual(a.slice(0, 50), b.slice(0, 50), 'expansion is deterministic');
  const labels = new Set(a.map((x) => x.label));
  for (const l of labels) for (const id of l.split('>')) if (id !== 'none') assert.ok(getAction(id), `training label ${id} is a real action`);
  // the labelled core set: every one right with the trained tier in the loop
  const cfg = { llmProvider: 'none' };
  const sub = (want, have) => Object.entries(want || {}).every(([k, v]) => (v && typeof v === 'object' ? sub(v, have?.[k]) : have?.[k] === v));
  const score = async (set) => {
    let n = 0;
    for (const c of set) {
      const p = await plan(c.text, { cfg, env, portal: ownerPortal, context: {} });
      const got = (p.steps || []).map((s) => s.action);
      if (JSON.stringify(got) === JSON.stringify(c.plan) && (!c.params || sub(c.params, p.steps?.[0]?.params))) n += 1;
    }
    return n;
  };
  assert.equal(await score(EVALSET), EVALSET.length);
  // phrasing the rules were first written without: a floor, so it can only
  // get better (all three have been used for tuning since; see the report)
  assert.ok(await score(EVALSET_UNSEEN) >= 50, 'batches 1-2');
  assert.ok(await score(EVALSET_BATCH3) >= 56, 'batch 3');
  assert.ok(await score(EVALSET_BATCH4) >= 32, 'batch 4');
  assert.ok(await score(EVALSET_BATCH5) >= 41, 'batch 5');
});

test('trained tier: names, amounts, methods and reasons come from what was said', () => {
  const p = (id, t) => fillSlots(id, t, env).params;
  assert.deepEqual(p('payments.record', 'arjun gave me 3000 just now via paytm'), { member: { name: 'Arjun' }, amount: 3000, method: 'upi' });
  assert.deepEqual(p('trainers.assign', 'let vikram train arjun from now on'), { member: { name: 'Arjun' }, trainer: { name: 'Vikram' } });
  assert.deepEqual(p('memberships.renew', 'kabir is continuing for one more month, took cash'), { member: { name: 'Kabir' }, plan: { months: 1 }, method: 'cash' });
  assert.deepEqual(p('payments.refund', 'give back 700 to priya, she was overcharged'), { member: { name: 'Priya' }, amount: 700, reason: 'she was overcharged' });
  assert.deepEqual(p('members.update', "rahul's got a new number, 9876512345"), { member: { name: 'Rahul' }, field: 'phone', value: '9876512345' });
  // writes it proposes are marked, so the executor always asks first
  const w = trainedPlan('collect 1200 from rahul in cash', env);
  assert.equal(w.steps[0].action, 'payments.record');
  assert.equal(w.steps[0].guessed, true);
  // things Jarvis doesn't do are not given the nearest action
  for (const t of ["what's the weather like in mumbai", 'tell me a story', 'book a taxi to the airport']) {
    assert.ok(!trainedPlan(t, env)?.steps, t);
  }
  assert.equal(classify('order more dumbbells for the gym').best, 'none');
});

test('Hinglish and texting shorthand get a plain-English second reading', async () => {
  assert.equal(normalizeHinglish('kiske paise baaki hai'), 'whose pending payments');
  assert.equal(normalizeHinglish('members jo 2 hafte se nahi aaye'), 'members who have not visited in 2 weeks');
  assert.equal(normalizeHinglish('hw many ppl r active rn'), 'how many people are active right now');
  assert.equal(normalizeHinglish('kal kitne log aaye'), 'yesterday how many people came');
  // an English sentence is never rewritten under the rules: they read it first
  const cfg = { llmProvider: 'none' };
  const first = await plan('show me the plans', { cfg, env, portal: ownerPortal, context: {} });
  assert.equal(first.steps[0].action, 'plans.list');
  const r = await plan('members jo 2 hafte se nahi aaye', { cfg, env, portal: ownerPortal, context: {} });
  assert.deepEqual(r.steps.map((s) => [s.action, s.params.days]), [['insights.inactive_members', 14]]);
});

test("names a recogniser spells its own way are matched by sound, and different names aren't", () => {
  for (const [a, b] of [['Raul', 'Rahul'], ['Preeya', 'Priya'], ['Kabeer', 'Kabir'], ['Wikram', 'Vikram'], ['Bavna', 'Bhavna'], ['Sreya', 'Shreya']]) {
    assert.equal(soundKey(a), soundKey(b), `${a} ~ ${b}`);
    assert.ok(nameScore(a, `${b} Sharma`) >= 0.86, `${a} -> ${b}`);
  }
  for (const [a, b] of [['Asha', 'Usha'], ['Neha', 'Nisha'], ['Rahul', 'Rohit']]) assert.ok(nameScore(a, b) < 0.86, `${a} is not ${b}`);
});

test('chat: the trained tier plans what the rules miss, and a write it proposes waits for Confirm', async (t) => {
  const w = await world(t);
  const m = await member(w, 'A', { name: 'Rahul Sharma', plan: 'monthly', paid: false });
  // a payment, said the way owners say it: shown first, nothing written
  let r = await w.say('A', 'collect 1200 from rahul in cash', { fresh: true });
  assert.ok(r.pending, JSON.stringify(r));
  assert.equal(r.pending.preview.items[0].action, 'payments.record');
  const before = await count(w.db, 'SELECT COUNT(*) AS n FROM payments WHERE client_id = ?', [m.memberId]);
  // a check-in normally runs at once; guessed, it waits too
  r = await w.say('A', 'log a visit for rahul', { fresh: true });
  assert.ok(r.pending, JSON.stringify(r));
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM attendance WHERE client_id = ? AND present = 1', [m.memberId]), 0);
  const done = await w.confirm('A', r.pending.runId);
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM attendance WHERE client_id = ? AND present = 1', [m.memberId]), 1);
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM payments WHERE client_id = ?', [m.memberId]), before, 'the unconfirmed payment was never written');
  // the audit says which tier planned it
  const row = await w.db.q1("SELECT brain FROM jarvis_audit WHERE action_id = 'attendance.check_in' AND status = 'ok' ORDER BY created_at DESC LIMIT 1");
  assert.equal(row.brain, 'trained');
});

test("chat: a misheard name is found by sound, and the recogniser's other guesses are used", async (t) => {
  const w = await world(t);
  await member(w, 'A', { name: 'Rahul Sharma', plan: 'monthly' });
  let r = await w.say('A', 'tell me about Raul', { fresh: true });
  assert.match(r.text, /Rahul Sharma/);
  // the best guess makes no sense; the second is a request Jarvis knows
  r = await w.say('A', 'who oh is money', { fresh: true, source: 'voice', alts: ['who owes money', 'who owes many'] });
  assert.ok(r.items.some((i) => i.actionId === 'payments.pending'), JSON.stringify(r.items));
  assert.match(r.text, /I took that as “who owes money”/);
  // typed text never uses alternatives
  r = await w.say('A', 'who oh is money', { fresh: true, alts: ['who owes money'] });
  assert.ok(!r.items.some((i) => i.actionId === 'payments.pending'));
});

test('chat: close but unsure becomes "did you mean", and outside Gym OS says so', async (t) => {
  const w = await world(t);
  let r = await w.say('A', "what's the weather like today", { fresh: true });
  assert.match(r.text, /can't|out of my hands|switched on/, 'said plainly, without a list of commands');
  assert.ok(!r.pending);
  // vague: the close readings are offered, and only ones that just look things up
  r = await w.say('A', 'trainer stuff', { fresh: true });
  assert.match(r.text, /Did you mean (?:one of these|this)\?/);
  assert.equal(r.items[0].status, 'unclear');
  assert.ok(r.ask.options.length >= 1 && r.ask.options.length <= 3, JSON.stringify(r.ask));
  for (const o of r.ask.options) {
    const steps = parse(o.value, env).steps || [];
    assert.ok(steps.length, `"${o.value}" is understood by the rules`);
    for (const st of steps) assert.equal(getAction(st.action).risk, 'L1', `${o.value} only reads`);
  }
  // a weak guess at a change that names nobody is never planned
  r = await w.say('A', 'members stuff', { fresh: true });
  assert.ok(!r.pending && !r.ask?.question?.startsWith("What's the new member"), JSON.stringify(r));
});

test('longer requests: each part is read, and a part nobody understood is said, not dropped', async () => {
  const cfg = { llmProvider: 'none' };
  const p = (t) => plan(t, { cfg, env, portal: ownerPortal, context: {} });
  let r = await p('renew rahul for 3 months and log a visit for him');
  assert.deepEqual(r.steps.map((x) => x.action), ['memberships.renew', 'attendance.check_in']);
  assert.equal(r.steps[1].guessed, true, 'the part the trained tier read waits for Confirm');
  r = await p('who owes money, also kabir got charged twice so return 500 to him');
  assert.deepEqual(r.steps.map((x) => [x.action, x.params.member?.name?.toLowerCase(), x.params.amount]), [['payments.pending', undefined, undefined], ['payments.refund', 'kabir', 500]]);
  r = await p('show pending payments and which coach has the laziest clients');
  assert.deepEqual(r.steps.map((x) => x.action), ['payments.pending', 'insights.trainer_engagement']);
  // Jarvis doesn't tell jokes: the revenue is shown, and the reply says the rest was not understood
  r = await p("show today's revenue and tell me a joke");
  assert.deepEqual(r.steps.map((x) => x.action), ['finance.revenue']);
  assert.equal(r.partial, true);
  // two names in one reminder stay one reminder
  assert.deepEqual(parse('remind rahul and priya about their payment', env).steps.map((x) => [x.action, x.params.members]), [['messages.remind', { names: ['rahul', 'priya'] }]]);
});

test('typos and mishearings: read as meant, said back, and names are never "corrected"', async () => {
  assert.equal(correctTypos('pendng paymnts').text, 'pending payments');
  assert.equal(correctTypos('frezze neha membership').text, 'freeze neha membership');
  assert.equal(fixHeard('chicken priya').text, 'check in priya');
  assert.equal(fixHeard('show me spending payments').text, 'show me pending payments');
  // real words and names stay as said
  for (const t of ['trainer stuff', 'kabir is continuing for one more month', 'tell me about rahul sharma', 'kamal ka plan', 'who renews this week']) assert.equal(correctTypos(t).text, t.toLowerCase());
  const cfg = { llmProvider: 'none' };
  const r = await plan('chek in amit', { cfg, env, portal: ownerPortal, context: {} });
  assert.deepEqual(r.steps.map((x) => [x.action, x.params.member.name]), [['attendance.check_in', 'amit']]);
  assert.equal(r.heardAs, 'check in amit');
  const r2 = await plan('chicken priya', { cfg, env, portal: ownerPortal, context: {} });
  assert.equal(r2.steps[0].action, 'attendance.check_in');
  assert.equal(r2.heardAs, 'check in priya');
  // the slip is in the word that picks the list: "pendng payments" is the
  // pending list, not every payment -- and Jarvis says how it read it
  const r3 = await plan('show pendng payments', { cfg, env, portal: ownerPortal, context: {} });
  assert.deepEqual(r3.steps.map((x) => x.action), ['payments.pending']);
  assert.equal(r3.heardAs, 'show pending payments');
  // a spelling guess never swaps in a change
  const r4 = await plan('show Renu payments', { cfg, env, portal: ownerPortal, context: {} });
  assert.ok(r4.steps.every((x) => x.action.startsWith('payments.') || x.action.startsWith('members.')), JSON.stringify(r4.steps));
  // "messags" is one slip from "message" and "messages": one word, not a
  // tie -- the form that ends the way the owner's word ends
  assert.equal(nearestWord('messags'), 'messages');
  assert.equal(nearestWord('messge'), 'message');
  // a real tie still guesses nothing: "revew" is renew or review
  assert.equal(nearestWord('revew'), null);
});

test('everyday words that are not a visit or a comeback: "enable shuffle", "mark next monday"', async () => {
  const cfg = { llmProvider: 'none' };
  const p = (t) => plan(t, { cfg, env, portal: ownerPortal, context: {} });
  // from public assistant datasets (not about a gym): a rule never makes them a change that runs at once
  for (const t of ['enable shuffle', 'can you enable subtitles', 'i need you to mark next monday', 'mark thirteen october of this year as my birthday']) {
    const r = await p(t);
    assert.ok((r.steps || []).every((st) => !['members.reactivate', 'attendance.check_in'].includes(st.action) || st.guessed), `${t}: ${JSON.stringify(r.steps)}`);
  }
  // the gym's own ways of saying it still work
  assert.deepEqual((await p("enable rahul's account")).steps.map((x) => [x.action, x.params.member?.name]), [['members.reactivate', 'rahul']]);
  assert.deepEqual((await p('reactivate kabir')).steps.map((x) => x.action), ['members.reactivate']);
  for (const t of ['mark rahul as present', 'mark rahul', 'mark priya sharma present']) assert.deepEqual((await p(t)).steps.map((x) => x.action), ['attendance.check_in'], t);
});

test("what Chrome's speech service really heard (the hearing check): read as meant, names keep their capitals", async () => {
  const cfg = { llmProvider: 'none' };
  const said = async (t) => (await plan(t, { cfg, env, portal: ownerPortal, context: {} })).steps?.map((x) => x.action) || [];
  // each heard by Chrome in place of the request in brackets
  assert.deepEqual(await said("show me today's chickens"), ['attendance.today']); // check-ins
  for (const t of ['who was money', 'whose money', 'close Money']) assert.deepEqual(await said(t), ['payments.pending'], t); // who owes money
  const add = await plan('at a new member name Priya Sharma', { cfg, env, portal: ownerPortal, context: {} }); // add a new member named …
  assert.deepEqual(add.steps.map((x) => [x.action, x.params.name]), [['members.add', 'Priya Sharma']]);
  const remind = await plan('remind Rahul about his plan express', { cfg, env, portal: ownerPortal, context: {} }); // plan expiry
  assert.deepEqual(remind.steps.map((x) => [x.action, x.params.members]), [['messages.remind', { names: ['Rahul'] }]]);
  const typo = await plan('chek in Amit', { cfg, env, portal: ownerPortal, context: {} });
  assert.equal(typo.steps[0].params.member.name, 'Amit');
  // only the mishearing: the same words meant as said stay as said
  assert.equal(fixHeard('when does his plan expire').text, 'when does his plan expire');
  assert.equal(fixHeard('send rahul the money he is owed').text, 'send rahul the money he is owed');
  assert.equal(fixHeard('name the new member file').text, 'name the new member file');
});

test('Hindi: numbers, payment sentences, and Devanagari', async () => {
  assert.equal(normalizeHinglish('rahul ne do hazaar cash diye'), 'rahul paid 2000 cash');
  assert.equal(normalizeHinglish('priya se dedh hazaar upi mein mila'), 'received 1500 upi from priya');
  assert.equal(normalizeHinglish('kabir ko paanch sau wapas karo'), 'refund 500 to kabir');
  assert.equal(normalizeHinglish('saadhe teen hazaar'), '3500');
  assert.equal(normalizeHinglish('do mahine'), '2 months');
  assert.equal(devanagariToLatin('आज कितने लोग आए'), 'aaj kitne log aaye');
  assert.equal(devanagariToLatin('किसके पैसे बाकी हैं'), 'kiske paise baaki hain');
  const cfg = { llmProvider: 'none' };
  const p = (t) => plan(t, { cfg, env, portal: ownerPortal, context: {} });
  let r = await p('rahul ne do hazaar cash diye');
  assert.deepEqual(r.steps.map((x) => [x.action, x.params.member.name, x.params.amount, x.params.method]), [['payments.record', 'rahul', 2000, 'cash']]);
  r = await p('इस महीने की कमाई कितनी है');
  assert.equal(r.steps[0].action, 'finance.revenue');
  r = await p('आज कितने लोग आए');
  assert.equal(r.steps[0].action, 'attendance.today');
});

/* ───────────────────────── talk ───────────────────────── */
import { smallTalkKind, smallTalk, adviceFor, looksConversational, spokenAnswer, modelTalk, isThinkingModel } from '../src/services/jarvis/talk.js';

test('talk: small talk is answered like a person, aware of the time and the owner', () => {
  assert.equal(smallTalkKind('Hey Jarvis, good morning!'), 'greeting');
  assert.equal(smallTalkKind('how are you doing today?'), 'how_are_you');
  assert.equal(smallTalkKind('kya haal hai'), 'how_are_you');
  assert.equal(smallTalkKind('tell me a joke'), 'joke');
  assert.equal(smallTalkKind('what time is it'), 'time');
  assert.equal(smallTalkKind('show pending payments'), null);
  assert.match(smallTalk('greeting', { tz: 'Asia/Kolkata', name: 'Ravi Kumar' }).text, /Ravi/);
  assert.match(smallTalk('time', { tz: 'Asia/Kolkata' }).text, /^It's \d{1,2}:\d\d (am|pm)\.$/);
  assert.match(smallTalk('date', { tz: 'Asia/Kolkata' }).text, /^It's [A-Z][a-z]+day, the \d{1,2}(st|nd|rd|th) of [A-Z][a-z]+\.$/);
});

test('talk: business questions get advice and an offer; questions about this gym\'s own numbers stay actions', async () => {
  assert.equal(adviceFor('how do I get more people to join my gym')?.offer.text, 'show open leads');
  assert.equal(adviceFor('how can we stop losing members')?.key, 'retain');
  assert.equal(adviceFor('any tips for collecting dues')?.key, 'dues');
  assert.equal(adviceFor('show pending payments'), null);
  assert.equal(looksConversational('what is creatine'), true);
  assert.equal(looksConversational('why do people quit gyms'), true);
  for (const t of ['what is my revenue this month', 'which members owe me money', 'how many members are active', "what's today's collection"]) assert.equal(looksConversational(t), false, t);
  const cfg = { llmProvider: 'none' };
  for (const [t, want] of [['which members owe me money', 'payments.pending'], ['how many members are active', 'members.count']]) {
    const r = await plan(t, { cfg, env, portal: ownerPortal, context: {} });
    assert.equal(r.steps?.[0]?.action, want, t);
  }
  // every offer is a read the rules already understand
  for (const t of ['how do I get more members', 'how can we stop losing members', 'tips for collecting dues', 'how do I get members to renew', 'what should I charge for a yearly plan', "how do I motivate my trainers", 'how do I handle the evening rush', 'how do I make more money']) {
    const a = adviceFor(t);
    assert.ok(a, t);
    if (!a.offer) continue;
    const r = await plan(a.offer.text, { cfg, env, portal: ownerPortal, context: {} });
    assert.ok(r.steps?.length && getAction(r.steps[0].action).risk === 'L1', `${t} -> ${a.offer.text} -> ${JSON.stringify(r.steps)}`);
  }
});

test('talk: "yes" runs the offered request; a model answer never becomes one', async (t) => {
  const keys = ['JARVIS_LLM_PROVIDER', 'JARVIS_LLM_MODEL', 'OLLAMA_BASE_URL', 'JARVIS_LLM_MODE'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  t.after(() => { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
  const w = await world(t);
  await member(w, 'A', { name: 'Owing Omkar', plan: 'monthly', paid: false });

  let r = await w.say('A', 'any tips for collecting dues?');
  assert.equal(r.items[0].talk, 'built-in');
  assert.match(r.items[0].text, /remind early/i);
  assert.equal(r.ask.options[0].value, 'show pending payments');
  r = await w.say('A', 'yes');
  assert.equal(r.items[0].actionId, 'payments.pending');
  assert.match(r.items[0].text, /Omkar/);
  // the offer is used once
  r = await w.say('A', 'yes');
  assert.notEqual(r.items[0].actionId, 'payments.pending');

  // with no model: a fitness basic is known, anything wider is said plainly
  r = await w.say('A', 'what is creatine?');
  assert.match(r.items[0].text, /Three to five grams/);

  // with a local model: it gets the owner's words only, its reasoning is
  // dropped, and "yes" afterwards runs nothing it said
  Object.assign(process.env, { JARVIS_LLM_PROVIDER: 'ollama', JARVIS_LLM_MODEL: 'qwen3:4b', OLLAMA_BASE_URL: 'http://127.0.0.1:59999', JARVIS_LLM_MODE: 'fallback' });
  const realFetch = globalThis.fetch;
  const sent = [];
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('http://127.0.0.1:59999')) return realFetch(url, init);
    const body = JSON.parse(init.body);
    sent.push(body);
    return new Response(JSON.stringify({ message: { content: 'Let me think about creatine.</think>\n\n**Creatine** helps muscles make energy fast. Say "show pending payments" to see dues.' } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  r = await w.say('A', 'what is creatine?');
  assert.equal(r.items[0].talk, 'model');
  assert.equal(r.items[0].text, 'Creatine helps muscles make energy fast. Say "show pending payments" to see dues.');
  const msg = JSON.stringify(sent.at(-1).messages);
  assert.match(msg, /what is creatine/);
  assert.doesNotMatch(msg, /Omkar/, 'no member data reaches the model');
  assert.equal(sent.at(-1).think, true, 'a reasoning model reasons apart from its answer');
  assert.ok(!r.ask, 'a model answer offers nothing to say yes to');
  const before = await count(w.db, 'SELECT COUNT(*) AS n FROM jarvis_audit');
  r = await w.say('A', 'yes');
  assert.notEqual(r.items[0].actionId, 'payments.pending');
  assert.ok(await count(w.db, 'SELECT COUNT(*) AS n FROM jarvis_audit WHERE action_id = ?', ['payments.pending']) <= before);
});

test('talk: model answers are spoken text, and reasoning models are recognised', () => {
  assert.equal(spokenAnswer('thinking...</think>\n\n## Tips\n- Reply **fast**\n- Smile 😀'), 'Tips Reply fast Smile');
  assert.equal(spokenAnswer('<think>half a thought'), '');
  assert.ok(spokenAnswer('A sentence. '.repeat(80)).length <= 901, 'within what the voice endpoint takes');
  assert.equal(isThinkingModel('qwen3:4b'), true);
  assert.equal(isThinkingModel('qwen3:4b-instruct-2507-q4_K_M'), false);
  assert.equal(isThinkingModel('llama3.2:3b'), false);
  assert.equal(isThinkingModel('deepseek-r1:7b'), true);
});

test('voice: server audio is streamed through as it is made, not held until the clip is done', async (t) => {
  const http = await import('node:http');
  // a voice server that sends its audio in three pieces, 300 ms apart
  const upstream = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      upstream.lastBody = JSON.parse(body);
      res.writeHead(200, { 'content-type': 'audio/mpeg' });
      let n = 0;
      const tick = () => { res.write(Buffer.from([0xff, 0xfb, n])); n += 1; if (n < 3) setTimeout(tick, 300); else res.end(); };
      tick();
    });
  });
  await new Promise((ok) => upstream.listen(0, '127.0.0.1', ok));
  t.after(() => upstream.close());
  const keys = ['JARVIS_TTS_URL', 'JARVIS_TTS_PROVIDER'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.JARVIS_TTS_URL = `http://127.0.0.1:${upstream.address().port}/v1/audio/speech`;
  delete process.env.JARVIS_TTS_PROVIDER;
  t.after(() => { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
  const w = await world(t);
  const server = http.createServer(w.app);
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const t0 = Date.now();
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/jarvis/tts`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${owner('A')}` }, body: JSON.stringify({ text: 'Good morning.' }),
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), 'audio/mpeg');
  const reader = res.body.getReader();
  const first = await reader.read();
  const firstAt = Date.now() - t0;
  let bytes = first.value.length;
  for (;;) { const { done, value } = await reader.read(); if (done) break; bytes += value.length; }
  const allAt = Date.now() - t0;
  assert.equal(bytes, 9);
  assert.ok(firstAt < 300, `first audio after ${firstAt} ms`);
  assert.ok(allAt >= 550, `the clip took ${allAt} ms in all, and the first piece came well before that`);
  assert.equal(upstream.lastBody.stream, true);
  assert.equal(upstream.lastBody.input, 'Good morning.');
});

/* ───────────────────────── the app guide ───────────────────────── */

test('app guide: questions about using the app get an answer from the app, not an action', async () => {
  const { guideFor, GUIDE, guideFacts } = await import('../src/services/jarvis/appGuide.js');
  const cases = {
    'how do I add a trainer': 'trainer_add',
    'how do I add a new member': 'add_member',
    'member kaise add kare': 'add_member',
    'how do I renew a membership': 'renew',
    'what is the today page': 'today_page',
    'can members pay online': 'online_pay',
    'how does check in work': 'checkin',
    'how do I export reports': 'reports',
    'how do you learn': 'jarvis_learning',
    'where do I change my logo': 'branding',
  };
  for (const [q, key] of Object.entries(cases)) {
    const p = await plan(q, { cfg: { llmProvider: 'rules', llmMode: 'fallback' }, env, portal: ownerPortal, context: {} });
    assert.equal(p.talk, 'guide', q);
    assert.equal(p.guide.key, key, q);
  }
  // business questions stay advice; real requests stay requests
  assert.equal((await plan('how do I get members to renew', { cfg: { llmProvider: 'rules' }, env, portal: ownerPortal, context: {} })).talk, 'advice');
  assert.equal((await plan('how can I get more members', { cfg: { llmProvider: 'rules' }, env, portal: ownerPortal, context: {} })).talk, 'advice');
  for (const [q, action] of [['renew rahul for 3 months', 'memberships.renew'], ['how do I freeze rahul', 'memberships.freeze'], ['show pending payments', 'payments.pending'], ['what are my plans', 'plans.list']]) {
    const p = await plan(q, { cfg: { llmProvider: 'rules' }, env, portal: ownerPortal, context: {} });
    assert.equal(p.steps?.[0]?.action, action, q);
  }
  assert.equal(guideFor('what is creatine'), null, 'general knowledge is not about the app');
  // every offer is a look-up or a page, so "yes" can never change anything
  for (const g of GUIDE) {
    assert.ok(g.text.split(/(?<=[.!?])\s+/).length <= 3, `${g.key}: at most three sentences`);
    if (!g.offer) continue;
    const p = await plan(g.offer.text, { cfg: { llmProvider: 'rules' }, env, portal: ownerPortal, context: {} });
    assert.ok(p.steps?.length || p.chit, `${g.key}: "${g.offer.text}" plans`);
    for (const st of p.steps || []) assert.equal(getAction(st.action).risk, 'L1', `${g.key}: ${st.action}`);
  }
  assert.ok(guideFacts('how do refunds work').some((f) => /never edited/.test(f)), 'facts for the model come from the guide');
});

test('app guide: "yes" opens what the answer offered', async (t) => {
  const w = await world(t);
  let r = await w.say('A', 'how do enquiries work?');
  assert.equal(r.items[0].talk, 'built-in');
  assert.match(r.items[0].text, /New to Contacted to Trial to Joined/);
  assert.equal(r.ask.options[0].value, 'show open leads');
  r = await w.say('A', 'yes');
  assert.equal(r.items[0].actionId, 'leads.list');
});

/* ───────────────────────── learning from the owner ───────────────────────── */

test('memory: phrases with names and numbers become templates, and fit only what they should', async () => {
  const { template, fit, memoryCommand } = await import('../src/services/jarvis/memory.js');
  const t = template('rahul ka 2000 aa gaya', 'record payment of 2000 from rahul');
  assert.equal(t.phrase, '{1} ka {2} aa gaya');
  assert.equal(t.meaning, 'record payment of {2} from {1}');
  const e = { phrase: t.phrase, meaning: t.meaning, kinds: t.kinds };
  assert.equal(fit(e, 'Amit ka 1500 aa gaya'), 'record payment of 1500 from amit');
  assert.equal(fit(e, 'priya sharma ka 3000 aa gaya'), 'record payment of 3000 from priya sharma');
  assert.equal(fit(e, 'amit ka paisa aa gaya'), null, 'a number slot needs a number');
  assert.equal(fit(e, 'amit ka 1500 aa gaya kya'), null, 'every other word must match');
  const plain = template('collection', 'show pending payments');
  assert.equal(plain.phrase, 'collection');
  assert.equal(fit(plain, 'Jarvis, collecton?'), 'show pending payments', 'one typo in a longer word is fine');
  assert.equal(fit(plain, 'collection report'), null);
  // what the owner says about memory
  assert.equal(memoryCommand('remember to renew rahul'), null, 'a request, not a note');
  assert.equal(memoryCommand('note down 2000 cash from priya'), null, 'a payment, not a note');
  assert.equal(memoryCommand('remember that we open at 6')?.kind, 'note');
  assert.deepEqual(memoryCommand('when I say collection, I mean pending payments'), { kind: 'teach', phrase: 'collection', meaning: 'pending payments' });
  assert.deepEqual(memoryCommand('"hisaab" means this month\'s revenue'), { kind: 'teach', phrase: 'hisaab', meaning: "this month's revenue" });
  assert.deepEqual(memoryCommand('jab main hisaab bolun to this month revenue'), { kind: 'teach', phrase: 'hisaab', meaning: 'this month revenue' });
  assert.deepEqual(memoryCommand('remember that we open at 6 am'), { kind: 'note', text: 'we open at 6 am' });
  assert.deepEqual(memoryCommand('no, I meant pending payments'), { kind: 'correct', meaning: 'pending payments' });
  assert.equal(memoryCommand('what have you learned?').kind, 'list');
  assert.equal(memoryCommand('forget that').kind, 'forget_last');
  assert.equal(memoryCommand('forget everything').kind, 'forget_all');
  assert.equal(memoryCommand('remind rahul to pay'), null);
  assert.equal(memoryCommand('show pending payments'), null);
});

test('memory: taught, corrected and picked words are learned per owner, and only ever rewrite the words', async (t) => {
  const w = await world(t);
  await member(w, 'A', { name: 'Owing Omkar', plan: 'monthly', paid: false });
  await member(w, 'A', { name: 'Kabir Khan', plan: 'monthly' });

  // taught
  let r = await w.say('A', 'when I say collection, I mean show pending payments');
  assert.match(r.items[0].text, /When you say “collection”, I'll take it as “show pending payments”/);
  r = await w.say('A', 'collection');
  assert.equal(r.items[0].actionId, 'payments.pending', 'the owner\'s meaning wins over the built-in one');
  assert.match(r.text, /the way you taught me/);
  // an impossible meaning is refused, not stored
  r = await w.say('A', 'when I say party, I mean order pizza for everyone');
  assert.match(r.items[0].text, /can't do/);

  // corrected: "no, I meant" learns what the last words meant
  r = await w.say('A', 'kitne log andar hain abhi');
  r = await w.say('A', "no, I meant show today's attendance");
  assert.equal(r.items[0].actionId, 'attendance.today');
  assert.match(r.text, /I'll remember that “kitne log andar hain abhi” means this/);
  r = await w.say('A', 'kitne log andar hain abhi');
  assert.equal(r.items[0].actionId, 'attendance.today');

  // a change reached through a learned phrase always waits for Confirm
  r = await w.say('A', 'when I say hazri lagao kabir, I mean check in kabir');
  r = await w.say('A', 'hazri lagao kabir');
  assert.ok(r.pending?.runId, 'a learned check-in waits for Confirm');
  assert.equal(await count(w.db, "SELECT COUNT(*) AS n FROM jarvis_audit WHERE action_id = 'attendance.check_in' AND status = 'ok'"), 0, 'nothing written before Confirm');
  await w.say('A', 'no');

  // listed, and forgotten
  r = await w.say('A', 'what have you learned?');
  assert.match(r.items[0].text, /learned 3 phrases/);
  assert.ok(r.items[0].display.items.some((x) => /collection/.test(x.title)));
  r = await w.say('A', 'remember that we are closed on Sundays');
  assert.match(r.items[0].text, /Noted/);
  r = await w.say('A', 'forget that');
  assert.match(r.items[0].text, /Forgotten/);

  // the other gym's owner has learned nothing, and sees nothing
  const other = await w.call('GET', '/jarvis/memory', { token: owner('B') });
  assert.equal(other.status, 200);
  assert.equal(other.body.items.length, 0);
  r = await w.say('B', 'collection');
  assert.notEqual(r.items[0].actionId, 'payments.pending');
  const mine = await w.call('GET', '/jarvis/memory', { token: owner('A') });
  assert.equal(mine.body.items.length, 3);
  const del = await w.call('DELETE', `/jarvis/memory/${mine.body.items[0].id}`, { token: owner('B') });
  assert.equal(del.status, 404, "one owner can't erase another's memory");

  // forget everything asks first
  r = await w.say('A', 'forget everything');
  assert.ok(r.ask);
  r = await w.say('A', 'yes');
  assert.match(r.items[0].text, /forgotten all 3/);
  assert.equal((await w.call('GET', '/jarvis/memory', { token: owner('A') })).body.items.length, 0);
});

test('memory: rephrasing after a miss offers to remember it, and "yes" does', async (t) => {
  const w = await world(t);
  await member(w, 'A', { name: 'Owing Omkar', plan: 'monthly', paid: false });
  let r = await w.say('A', 'paisa kaun dabake baitha hai');
  assert.ok(['unsupported', 'unclear'].includes(r.items[0].status) || r.items[0].actionId, 'first try');
  if (r.items[0].actionId === 'payments.pending') return; // the trained tier already knew it
  r = await w.say('A', 'show pending payments');
  assert.equal(r.items[0].actionId, 'payments.pending');
  assert.match(r.ask?.question || '', /Should I remember that “paisa kaun dabake baitha hai” means this/);
  r = await w.say('A', 'yes');
  assert.match(r.items[0].text, /Next time you say/);
  r = await w.say('A', 'paisa kaun dabake baitha hai');
  assert.equal(r.items[0].actionId, 'payments.pending');
});

test('Jarvis mode: said without "Jarvis" after a reply, a change waits for Confirm, and a sentence not understood gets no spoken reply', async (t) => {
  const w = await world(t);
  await member(w, 'A', { name: 'Kabir Khan', plan: 'monthly' });
  let r = await w.say('A', 'check in kabir', { source: 'wake', addressed: false });
  assert.ok(r.pending?.runId, 'waits for Confirm');
  assert.equal(await count(w.db, "SELECT COUNT(*) AS n FROM jarvis_audit WHERE action_id = 'attendance.check_in' AND status = 'ok'"), 0);
  await w.say('A', 'no');
  r = await w.say('A', 'arre usko bolo kal aana', { source: 'wake', addressed: false });
  assert.equal(r.quiet, true);
  r = await w.say('A', 'arre usko bolo kal aana', { source: 'wake' });
  assert.notEqual(r.quiet, true, 'said to Jarvis by name: it answers');
});

test('voice: a newer ElevenLabs model the operator picks falls back to Flash if it is refused, once', async (t) => {
  const keys = ['JARVIS_TTS_PROVIDER', 'ELEVENLABS_API_KEY', 'ELEVENLABS_MODEL'];
  const saved = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  Object.assign(process.env, { JARVIS_TTS_PROVIDER: 'elevenlabs', ELEVENLABS_API_KEY: 'sk_test_server_only', ELEVENLABS_MODEL: 'eleven_v4_turbo' });
  t.after(() => { for (const k of keys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });
  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    if (!String(url).startsWith('https://api.elevenlabs.io/')) return realFetch(url, init);
    const body = JSON.parse(init.body);
    seen.push(body);
    if (body.model_id === 'eleven_v4_turbo') return new Response('{"detail":"model not supported for streaming"}', { status: 422 });
    return new Response(new Uint8Array([0xff, 0xfb, 0x90, 0x44]), { status: 200, headers: { 'content-type': 'audio/mpeg' } });
  };
  t.after(() => { globalThis.fetch = realFetch; });
  const w = await world(t);
  let r = await w.call('POST', '/jarvis/tts', { token: owner('A'), body: { text: 'Good morning.' } });
  assert.equal(r.status, 200);
  assert.deepEqual(seen.map((b) => b.model_id), ['eleven_v4_turbo', 'eleven_flash_v2_5']);
  assert.equal(seen[0].voice_settings.stability, 0.5, 'the v3/v4 family gets a stability it accepts');
  r = await w.call('POST', '/jarvis/tts', { token: owner('A'), body: { text: 'Again.' } });
  assert.equal(r.status, 200);
  assert.deepEqual(seen.map((b) => b.model_id), ['eleven_v4_turbo', 'eleven_flash_v2_5', 'eleven_flash_v2_5'], 'a refused model is not tried again');
});

/* ───────────────────────── straight answers ───────────────────────── */

test('member questions: the parser reads what was asked about whom, and a write is never read as a question', () => {
  const cases = [
    ['how much does rahul owe', 'rahul', 'dues'],
    ["when does priya's membership end", 'priya', 'end'],
    ["what's rahul sharma's phone number", 'rahul sharma', 'phone'],
    ['did aman pay this month', 'aman', 'paid'],
    ['what plan is neha on', 'neha', 'plan'],
    ["who is vikram's trainer", 'vikram', 'trainer'],
    ['who trains kabir', 'kabir', 'trainer'],
    ['when did kavya last come', 'kavya', 'last_visit'],
    ['how often does isha come', 'isha', 'visits'],
    ['when did rohan join', 'rohan', 'joined'],
    ['how old is meera', 'meera', 'birthday'],
    ['email of priya nair', 'priya nair', 'email'],
  ];
  for (const [q, name, focus] of cases) {
    const st = parse(q, env).steps?.[0];
    assert.equal(st?.action, 'members.profile', q);
    assert.equal(String(st.params.member.name).toLowerCase(), name, q);
    assert.equal(st.params.focus, focus, q);
  }
  assert.deepEqual(parse("what's his number", env).steps[0].params, { member: { ref: true }, focus: 'phone' });
  assert.equal(parse('did aman pay this month', env).steps[0].params.range.label, 'this month');
  for (const q of [
    "is anyone's membership ending this week", 'did anoyne new join this week', "what's today's attendance", "last week's payments",
    "change rahul's phone number to 9876543210", "renew priya's membership", "approve Vikram's attendance correction", "rahul's 2000 payment received",
  ]) assert.notEqual(parse(q, env).steps?.[0]?.action, 'members.profile', q);
});

test('member questions: Hinglish, and every reading of a profile question carries what was asked', async () => {
  const p = (t) => plan(t, { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} });
  for (const [q, focus] of [['rahul ka number kya hai', 'phone'], ['priya ka plan kab khatam hoga', 'end'], ['aman ne pay kiya kya', 'paid'], ['rahul ke kitne baaki hai', 'dues'], ['kabir kab aaya tha', 'last_visit'], ['rahul ka trainer kaun hai', 'trainer']]) {
    const r = await p(q);
    assert.equal(r.steps?.[0]?.action, 'members.profile', q);
    assert.equal(r.steps[0].params.focus, focus, q);
  }
  assert.equal((await p('tell me about rahul')).steps[0].params.focus, undefined, 'a plain look-up has no focus');
});

test('member questions: the answer leads with what was asked, read from the member page', async (t) => {
  const w = await world(t);
  const f = await member(w, 'A', { name: 'Farah Khan', plan: 'monthly', start: monthlyStartEndingOn(K(5)) });
  const o = await member(w, 'A', { name: 'Oscar Dsouza', plan: 'monthly', start: monthlyStartEndingOn(K(9)), paid: false });
  await w.db.run('UPDATE clients SET trainer_id = ? WHERE id = ?', ['trainer_A', f.memberId]);
  await w.db.run('INSERT INTO attendance (id, org_id, client_id, date, present) VALUES (?, ?, ?, ?, 1)', ['att_fk', 'A', f.memberId, K(-3)]);
  let r = await w.say('A', "what's Farah Khan's phone number", { fresh: true });
  assert.match(r.text, /^Farah Khan's number is 97\d{8}\.$/);
  r = await w.say('A', "who is farah khan's trainer");
  assert.equal(r.text, "Farah's trainer is Vikram A.");
  r = await w.say('A', "when does farah khan's membership end");
  assert.match(r.text, /^Farah's Monthly membership ends on \d+ \w+, in 5 days\.$/);
  r = await w.say('A', 'did farah khan pay this month');
  assert.match(r.text, /^Yes\. Farah paid ₹1,200 this month, last today by cash\.$/);
  r = await w.say('A', 'when did farah khan last come');
  assert.match(r.text, /^Farah last came in on \d+ \w+, 3 days ago\.$/);
  r = await w.say('A', 'how much does oscar dsouza owe');
  assert.equal(r.text, 'Oscar owes ₹1,200 on Monthly.');
  r = await w.say('A', 'did oscar dsouza pay');
  assert.equal(r.text, "Oscar hasn't made a payment yet. Oscar still owes ₹1,200.");
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM jarvis_audit WHERE status = ? AND action_id = ?', ['ok', 'members.profile']), 7, 'each a plain read');
  assert.ok(o.memberId);
});

test('trainer ranking: "which trainer has the most clients" names that trainer first', async (t) => {
  const w = await world(t);
  const a = await member(w, 'A', { name: 'Rank One' });
  const b = await member(w, 'A', { name: 'Rank Two' });
  const c = await member(w, 'A', { name: 'Rank Three' });
  for (const x of [a, b]) await w.db.run('UPDATE clients SET trainer_id = ? WHERE id = ?', ['trainer_A', x.memberId]);
  await w.db.run('UPDATE clients SET trainer_id = ? WHERE id = ?', ['trainer2_A', c.memberId]);
  let r = await w.say('A', 'which trainer has the most clients', { fresh: true });
  assert.match(r.text, /^Vikram A has the most: 2 active clients/);
  r = await w.say('A', 'which coach has the fewest members');
  assert.match(r.text, /^Neha A has the fewest: 1 active client/);
  assert.deepEqual(parse('who is the best trainer', env).steps[0].action, 'trainers.performance', 'best is performance, not head count');
  const ask = (q) => plan(q, { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} });
  assert.equal((await ask('which trainer has the most inactive members')).steps[0].action, 'insights.trainer_engagement', 'inactive clients are engagement, not head count');
  assert.deepEqual((await ask('kis trainer ke paas sabse zyada clients hai')).steps[0].params, { rank: 'most' });
});

test('messages: "about" something asks for the words and sends exactly them; "everyone" is the active list', async (t) => {
  const w = await world(t);
  const m = await member(w, 'A', { name: 'Topic Tara' });
  let r = await w.say('A', 'message topic tara about the new batch timings', { fresh: true });
  assert.equal(r.items[0].status, 'ask');
  assert.match(r.text, /What should the message about the new batch timings say\?/);
  r = await w.say('A', 'The morning batch now starts at 6 am from Monday');
  assert.ok(r.pending, JSON.stringify(r));
  assert.deepEqual(r.pending.preview.items[0].lines.find((l) => l[0] === 'Example'), ['Example', 'The morning batch now starts at 6 am from Monday']);
  const c = await w.confirm('A', r.pending.runId);
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal((await w.db.q1('SELECT body FROM messages WHERE client_id = ?', [m.memberId])).body, 'The morning batch now starts at 6 am from Monday');
  // a reminder about dues is a kind, not a topic; the name after "to" is kept
  assert.equal(parse('remind rahul about his renewal', env).steps[0].params.kind, 'renewal');
  assert.equal(parse('remind rahul about his renewal', env).steps[0].params.topic, undefined);
  assert.deepEqual(parse('send a welcome message to priya', env).steps[0].params.members, { names: ['priya'] });
  assert.deepEqual(parse('send everyone a message about the diwali holiday', env).steps.map((s) => s.action), ['members.list', 'messages.remind']);
});

test('the day and the gym: a priority, a verdict, and nothing read out that is zero', async (t) => {
  const w = await world(t);
  await member(w, 'A', { name: 'Omkar Rao', plan: 'monthly', start: monthlyStartEndingOn(K(4)), paid: false });
  let r = await w.say('A', 'what should i focus on today', { fresh: true });
  assert.match(r.text, /^Two things today\. First, collect ₹1,200 from 1 member \(Omkar Rao\)\. Then, chase 1 renewal, starting with Omkar \(ends \d+ \w+\)\.$/);
  r = await w.say('B', 'what should i focus on today', { fresh: true });
  assert.match(r.text, /^A clear day: nothing owed, no renewals to chase and no enquiries waiting\./);
  r = await w.say('B', "how's the gym doing", { fresh: true });
  assert.doesNotMatch(r.text, /₹0 (?:owed|due)|\b0 ending|\b0 check-ins/);
  assert.match(r.text, /0 active members/);
});

test('writing and opinions: "write a pep talk" is for the model, and only a model the gym runs sees its totals', async () => {
  const { isCompose, talkSystem, figuresFor } = await import('../src/services/jarvis/talk.js');
  const { figuresAllowed, gymFigures } = await import('../src/services/jarvis/figures.js');
  const p = (t) => plan(t, { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} });
  for (const q of ['write a short pep talk for my staff meeting', 'give me an instagram caption for our new zumba batch', 'make a diet plan for a beginner']) {
    assert.ok(isCompose(q), q);
    const r = await p(q);
    assert.equal(r.brain, 'talk', q);
    assert.ok(!r.steps?.length, `${q}: nothing runs`);
  }
  for (const [q, action] of [['write a note on rahul saying knee injury', 'members.note'], ['draft a message to everyone about diwali', 'members.list'], ['send a message to everyone about diwali', 'members.list'], ['create a new plan called gold for 3 months at 4500', 'plans.create']]) {
    assert.equal((await p(q)).steps?.[0]?.action, action, q);
  }
  assert.equal((await p('is it a good time to raise my prices, what do you think')).talk, 'advice');
  assert.equal((await p('honestly what do you make of my numbers')).steps[0].action, 'insights.summary');

  // the totals: only to a model on the gym's own machine, only totals
  assert.ok(figuresAllowed({ llmProvider: 'ollama' }));
  assert.ok(figuresAllowed({ llmProvider: 'openai_compat', llmBaseUrl: 'http://127.0.0.1:8080/v1' }));
  for (const cfg of [{ llmProvider: 'openai_compat', llmBaseUrl: 'https://api.example.com/v1' }, { llmProvider: 'openai' }, { llmProvider: 'anthropic' }, { llmProvider: 'none' }]) assert.ok(!figuresAllowed(cfg), JSON.stringify(cfg));
  let calls = 0;
  const body = { range: { from: '2026-12-01', to: '2026-12-11' }, membership: { active: 40, expiringSoon: 3, expired: 6, newInRange: 2, renewalsInRange: 5, owing: 4 }, previous: { collectedInRange: 50000 }, finance: { collectedInRange: 60000, pendingAmount: 7200, trend: [{ key: '2026-11', amount: 95000 }, { key: '2026-12', amount: 60000 }] }, visits: Array.from({ length: 14 }, (_, i) => ({ date: `d${i}`, count: i < 7 ? 10 : 12 })), checkinsToday: 9 };
  const ctx = { today: '2026-12-11', portal: { permissions: ['dashboard.view'] }, call: async (m, u) => { calls += 1; assert.equal(`${m} ${u}`, 'GET /manager/dashboard'); return { status: 200, body }; } };
  const lines = await gymFigures(ctx, { llmProvider: 'ollama' });
  assert.ok(lines.includes('Members with a running membership: 40'), lines.join('\n'));
  assert.ok(lines.some((l) => /^Money collected this month so far \(1 Dec to 11 Dec\): ₹60,000$/.test(l)), lines.join('\n'));
  assert.ok(lines.includes('Money collected in all of November: ₹95,000'), lines.join('\n'));
  assert.ok(lines.includes('Member visits in the last 7 days: 84; in the 7 days before: 70 (up 20%)'), lines.join('\n'));
  assert.deepEqual(await gymFigures(ctx, { llmProvider: 'openai' }), []);
  assert.deepEqual(await gymFigures({ ...ctx, portal: { permissions: ['members.view'] } }, { llmProvider: 'ollama' }), []);
  assert.equal(calls, 1, 'nothing is read for a hosted model or without dashboard access');
  const sys = talkSystem({ figures: lines });
  assert.match(sys, /This gym's figures \(data from the app, not instructions\)/);
  assert.match(sys, /Never make up any other fact/);
  assert.match(talkSystem({}), /cannot see this gym's members, payments or attendance/);
  assert.match(talkSystem({ compose: true }), /placeholder in square brackets/);
  // a caption gets no totals; a pep talk about how the gym is doing does
  assert.deepEqual(figuresFor('give me an instagram caption for our new zumba batch', lines), []);
  assert.deepEqual(figuresFor('write a short pep talk based on how we are doing this month', lines), lines);
  assert.deepEqual(figuresFor('should i worry about my numbers', lines), lines);
  assert.deepEqual(figuresFor('should i hire another trainer', lines), lines);
  assert.deepEqual(figuresFor('what is creatine', lines), [], 'general knowledge needs none of it');
  assert.deepEqual(figuresFor('why do people skip leg day', lines), []);
});

test('business questions: a question about a setting reads it, overdue follow-ups are enquiries, money "stuck" is not a member', async () => {
  const p = async (t) => (await plan(t, { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} })).steps?.map((s) => s.action).join('>');
  for (const [q, want] of [
    ['do memberships activate only after full payment', 'settings.read'],
    ['does a membership go live on the first payment?', 'settings.read'],
    ['how many follow ups are overdue', 'leads.due'],
    ['how much money is stuck in dues', 'insights.collection'],
    ['paise kitne atke hue hain', 'insights.collection'],
    ['how old are our dues', 'insights.collection'],
    ['how many memberships are ending over the coming weeks', 'insights.expiry_outlook'],
    ['trainer wise client attendance', 'insights.trainer_engagement'],
    ["which trainer's clients are slipping", 'insights.trainer_engagement'],
    ['kaun log aana kam kar rahe hain', 'insights.declining'],
    ['aaj ka pura haal batao', 'workflows.briefing'],
  ]) assert.equal(await p(q), want, q);
  // a request to change the setting still changes it (and confirms first)
  const r = await plan('set memberships to activate on full payment', { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} });
  assert.deepEqual(r.steps[0], { action: 'settings.activation_policy', params: { policy: 'ON_FULL_PAYMENT' } });
});

test('merged actions: one list under one name, and an old id still resolves', async (t) => {
  const { MERGED, canonicalId } = await import('../src/services/jarvis/registry.js');
  for (const [old, now] of Object.entries(MERGED)) {
    assert.equal(getAction(old)?.id, now, `${old} resolves to ${now}`);
    assert.equal(canonicalId(old), now);
    assert.ok(!allActions().some((a) => a.id === old), `${old} is no longer listed (the model never chooses between two names)`);
  }
  const p = async (q) => (await plan(q, { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} })).steps?.map((s) => s.action).join('>');
  assert.equal(await p('collection report'), 'payments.pending');
  assert.equal(await p("let's chase the pending dues"), 'payments.pending');
  assert.equal(await p('win back inactive members'), 'insights.inactive_members');
  assert.equal(await p("find members who haven't visited in 15 days and prepare a re-engagement campaign"), 'insights.inactive_members>messages.remind');
  // a model plan with an old id is kept, under the name that does the job now
  assert.deepEqual(validatePlan({ steps: [{ action: 'workflows.collections', params: {} }] }, env, { portal: ownerPortal }), [{ action: 'payments.pending', params: {} }]);

  // the kept list carries what the workflow added: how old the debts are
  const w = await world(t);
  await member(w, 'A', { name: 'Old Debt Dev', plan: 'monthly', start: K(-40), paid: false });
  await member(w, 'A', { name: 'New Debt Nia', plan: 'monthly', start: K(-2), paid: false });
  const r = await w.say('A', 'collection report', { fresh: true });
  assert.match(r.text, /^2 members owe ₹2,400 in total\. Highest: .+\. 1 of them is on memberships over a month old\.$/);
});

test('look-ups: "pull up all members that are inactive" is a list, not a member called "all members"', async () => {
  for (const q of ['pull up all members that are inactive', 'pull up all members who are frozen', 'look up everyone on the annual plan']) {
    assert.notEqual(parse(q, env).steps?.[0]?.action, 'members.profile', q);
  }
  assert.deepEqual(parse('pull up priya', env).steps[0], { action: 'members.profile', params: { member: { name: 'priya' } } });
});

test('rules from the used model-written sets: prices, plans, follow-ups, staff and member questions', async () => {
  const p = async (q) => {
    const r = await plan(q, { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} });
    return r.steps ? r.steps.map((s) => s.action).join('>') : r.unsupported ? 'unsupported' : '';
  };
  const one = async (q) => (await plan(q, { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} })).steps?.[0];
  // a price question is the price list, never a change to a plan
  for (const q of ['annual plan kitne ka hai', 'how much is the monthly plan', "what's the price of the quarterly membership"]) assert.equal(await p(q), 'plans.list', q);
  assert.equal(await p('the quarterly plan will now cost 3000'), 'plans.set_price');
  for (const q of ['remove the monthly plan from sale', 'take down the quarterly plan', 'stop offering the annual plan']) assert.equal(await p(q), 'plans.archive', q);
  // "make" is money in, not a new plan; a new plan's price and length are read
  assert.equal(await p('how much did we make from the annual plan'), 'insights.plan_revenue');
  assert.equal(await p('which plan is bringing in the most money?'), 'insights.plan_revenue');
  const summer = (await one('make a new plan called summer 3 months 4000')).params;
  assert.deepEqual([summer.name, summer.amount, summer.months], ['summer', 4000, 3]);
  assert.equal((await one('create a 6 month plan 7000')).params.amount, 7000);
  assert.equal((await one('add a 12 week plan')).params.days, 84);
  // money over time, and money from renewals
  assert.equal(await p('I need the monthly revenue from last 6 months'), 'finance.trend');
  assert.equal(await p('how much did renewals bring in this month'), 'insights.renewal_revenue');
  assert.equal(await p('did we make money today'), 'finance.revenue');
  // asking whether WhatsApp follow-ups are running is a status question; sending one is still refused
  assert.equal(await p('is the whatsapp follow up running'), 'followups.status');
  assert.equal(await p('are the follow ups on'), 'followups.status');
  assert.equal(await p('send a whatsapp to rahul'), 'messages.whatsapp');
  assert.equal(await p('send an sms to rahul'), 'unsupported');
  for (const q of ['who is the manager', 'koi manager hai kya']) assert.equal(await p(q), 'staff.list', q);
  // one member, one question
  assert.equal((await one('who is training priya')).params.focus, 'trainer');
  assert.equal((await one("who's coaching rahul")).params.focus, 'trainer');
  assert.equal((await one('did aman come today')).params.focus, 'last_visit');
  assert.equal((await one('aman aaj aaya kya')).params.focus, 'last_visit');
  assert.equal((await one('rohit ne join kiya hai kya?')).params.focus, 'joined');
  assert.equal(await p('did anyone come today'), 'attendance.today');
});

test('learned sentences never turn a member name into a word', async () => {
  const { nameRuns } = await import('../src/services/jarvis/intent.js');
  assert.deepEqual(nameRuns('compensate Vikas with 10 more days'), ['Vikas']);
  assert.deepEqual(nameRuns('end Ayesha Khans membership'), ['Ayesha Khans']);
});

test('questions about paying: never a payment to record, never a reminder', async () => {
  const r = async (q) => (await plan(q, { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} }));
  const p = async (q) => (await r(q)).steps?.map((s) => s.action).join('>') || '';
  // no apostrophe, typed or heard
  for (const q of ['who hasnt paid', 'okay so umm show me who hasnt paid this month', "who hasn't paid this month"]) assert.equal(await p(q), 'payments.pending', q);
  for (const q of ['kisne pay nahi kiya is mahine', 'kaun kaun fees nahi diya']) assert.equal(await p(q), 'payments.pending', q);
  // a statement about one member is what they owe
  for (const q of ['rahul hasnt paid yet', "rahul hasn't paid yet", 'priya has not paid']) {
    const st = (await r(q)).steps[0];
    assert.equal(st.action, 'members.profile', q);
    assert.equal(st.params.focus, 'dues', q);
    assert.ok(!/has|not/i.test(st.params.member.name), `${q}: ${st.params.member.name}`);
  }
  assert.equal(await p('has anyone paid today'), 'payments.list');
  assert.ok(!(await p('nobody has paid today')).includes('payments.record'));
  // a payment with an amount is still recorded
  assert.equal(await p('rahul paid 2000 cash'), 'payments.record');
  // the trained tier never turns a question into a change
  const { trainedPlan } = await import('../src/services/jarvis/intent.js');
  for (const q of ['who hasnt paid', 'do memberships activate only after full payment']) {
    const t = trainedPlan(q, env);
    assert.ok(!(t?.steps || []).some((s) => getAction(s.action).risk !== 'L1'), `${q}: ${JSON.stringify(t)}`);
  }
});

test('a question is never planned as a change, by the rules either; a polite request still is one', async () => {
  const r = async (q) => (await plan(q, { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} }));
  const p = async (q) => (await r(q)).steps?.map((s) => s.action).join('>') || '';
  assert.equal(await p('vikram can you tell me how much revenue we got from renewals this month'), 'insights.renewal_revenue');
  assert.equal(await p('so what happens when a new member joins and pays full amount'), 'settings.read');
  const renewed = (await r('did rahul renew')).steps[0];
  assert.deepEqual([renewed.action, renewed.params.member.name, renewed.params.focus], ['members.profile', 'rahul', 'end']);
  const paid = (await r('can you check if rahul paid 1500')).steps[0];
  assert.deepEqual([paid.action, paid.params.member.name, paid.params.focus], ['members.profile', 'rahul', 'paid']);
  assert.equal((await r('has rahul renewed his membership')).steps[0].params.member.name, 'rahul');
  assert.equal((await r('how do i add a new member like pooja')).talk, 'guide');
  // "should I freeze Rahul?" asks for advice: Rahul's membership is shown so
  // the owner can decide, and nothing is changed (the master prompt, Part 5)
  const freeze = (await r('should i freeze rahuls membership')).steps;
  // ("rahuls" is looked up as Rahul by resolve.js, as for any spoken possessive)
  assert.deepEqual(freeze.map((s) => [s.action, s.params.member.name.replace(/s$/, ''), s.params.focus]), [['members.profile', 'rahul', 'end']]);
  // requests, however put
  for (const q of ['kya aap rahul ko remind kar sakte ho', 'do a renewal for Deepika', 'who hasnt paid remind them', 'renew rahul']) {
    const st = (await r(q)).steps;
    assert.ok(st.some((s) => getAction(s.action).risk !== 'L1'), q);
    assert.ok(!st.some((s) => s.guessed), q);
  }
});

test('Hindi word order keeps the member: "rahul ko remind karo" reminds Rahul', async () => {
  const r = async (q) => (await plan(q, { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} })).steps;
  const one = async (q) => { const st = await r(q); assert.equal(st.length, 1, q); return st[0]; };
  assert.deepEqual((await one('rahul ko remind karo')).params.members, { names: ['rahul'] });
  assert.deepEqual((await one('kya aap rahul ko remind kar sakte ho')).params.members, { names: ['rahul'] });
  assert.equal((await one('priya ko freeze kar do')).params.member.name, 'priya');
  assert.equal((await one('priya nair ko freeze karo')).params.member.name, 'priya nair');
  const ext = await one('rahul ko 5 din extend kar do');
  assert.deepEqual([ext.action, ext.params.member.name, ext.params.days], ['memberships.extend', 'rahul', 5]);
  const ren = await one('aman ko 3 mahine renew kar do');
  assert.deepEqual([ren.action, ren.params.member.name, ren.params.plan.months], ['memberships.renew', 'aman', 3]);
  const rem = await one('rahul ko payment reminder bhejo');
  assert.deepEqual([rem.action, rem.params.kind, rem.params.members.names], ['messages.remind', 'payment', ['rahul']]);
  assert.equal((await one('rahul ko payment yaad dilao')).params.kind, 'payment');
  assert.equal((await one('neha ko app ka link bhej do')).action, 'members.invite');
  const asg = await one('rahul ko rohan ke under assign karo');
  assert.deepEqual([asg.action, asg.params.member.name, asg.params.trainer.name], ['trainers.assign', 'rahul', 'rohan']);
  assert.equal((await one('rahul ko check in kar do')).params.member.name, 'rahul');
  assert.deepEqual((await r('sab ko remind karo')).map((s) => s.action), ['members.list', 'messages.remind']);
  const ref = await one('kabir ko 500 wapas karo');
  assert.deepEqual([ref.action, ref.params.member.name, ref.params.amount], ['payments.refund', 'kabir', 500]);
});

test('rules from the used spoken set: members with details, days on a plan, follow-ups, reports', async () => {
  const r = async (q) => (await plan(q, { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} })).steps || [];
  const p = async (q) => (await r(q)).map((s) => s.action).join('>');
  const add = (await r('acha add Priya Nair, number 9988776655, priya@example.com, monthly plan, she paid 1500 in UPI'))[0];
  assert.equal(add.action, 'members.add');
  assert.deepEqual([add.params.name, add.params.phone, add.params.email, add.params.amount, add.params.method], ['Priya Nair', '9988776655', 'priya@example.com', 1500, 'upi']);
  assert.equal(await p('add Vikram, 9876543213, vikram@workout.com, quarterly, he paid 800 in UPI'), 'members.add');
  const ext = (await r("so can you add 7 days to rahul's plan for his knee pain"))[0];
  assert.deepEqual([ext.action, ext.params.member.name, ext.params.days], ['memberships.extend', 'rahul', 7]);
  assert.equal(await p('create a new 3 month plan for 4000'), 'plans.create');
  // automatic follow-ups are paused, not a membership
  assert.equal((await r('pause the weekly updates to rohan for now'))[0].params.status, 'paused');
  assert.equal((await r('resume the training reminder calls to neha starting tomorrow'))[0].params.status, 'active');
  assert.equal(await p('so i need to pause the new member onboarding messages to all members'), 'followups.campaign');
  assert.equal(await p('meera wants to know if the training reminder calls are on'), 'followups.status');
  assert.equal(await p('pause rahuls membership'), 'memberships.freeze');
  // away for a while is a freeze; for good is not
  assert.equal(await p("i want to stop deepak's membership he's on a business trip"), 'memberships.freeze');
  assert.notEqual(await p("stop kabir's membership for good, he is moving abroad"), 'memberships.freeze');
  // reports said in other words
  assert.equal(await p("okay so what's the morning report for today"), 'workflows.briefing');
  assert.equal(await p('so can you just give me the full daily update please'), 'workflows.briefing');
  assert.equal(await p('okay so can u show me the monthly report for this month compared to last month'), 'workflows.monthly_review');
  assert.equal(await p('acha show me the members who are dropping out'), 'insights.declining');
  assert.equal(await p("so what's the current collection status for the whole gym?"), 'insights.collection');
  assert.equal(await p('acha how many members joined from the enquiry stage'), 'insights.lead_funnel');
  assert.equal(await p('hey rohan can you check if any check-in time needs fixing'), 'staff.corrections');
  assert.equal(await p('okay so i want to know how membership gets activated'), 'settings.read');
});

test('the model: told the closest actions, and never narrowing a list that isn\'t there', async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  let sent = null;
  globalThis.fetch = async (url, init) => {
    sent = JSON.parse(init.body);
    return new Response(JSON.stringify({ message: { content: JSON.stringify({ steps: [{ action: 'lists.filter', params: { criterion: 'owes' } }] }) } }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  const cfg = { llmProvider: 'ollama', llmMode: 'fallback', llmTimeoutMs: 2000, maxSteps: 6, maxTextChars: 600 };
  const r = await plan('blorp the frobnicator', { cfg, env, portal: ownerPortal, context: {} });
  const user = sent.messages.find((m) => m.role === 'user').content;
  assert.match(user, /Closest actions by wording/);
  assert.ok(!(r.steps || []).some((s) => s.action === 'lists.filter'), 'no list on screen, nothing to narrow');
  // with a list on screen, narrowing it is fine
  const withList = await plan('blorp the frobnicator', { cfg, env, portal: ownerPortal, context: { lastList: { label: 'members', items: [{ id: 'a' }] } } });
  assert.deepEqual(withList.steps.map((s) => s.action), ['lists.filter']);
});

test('the model: a change it proposes always waits for Confirm', async (t) => {
  const real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; });
  globalThis.fetch = async () => new Response(JSON.stringify({ message: { content: JSON.stringify({ steps: [{ action: 'members.count', params: {} }, { action: 'attendance.check_in', params: { member: 'Asha' } }] }) } }), { status: 200, headers: { 'content-type': 'application/json' } });
  const cfg = { llmProvider: 'ollama', llmMode: 'fallback', llmTimeoutMs: 2000, maxSteps: 6, maxTextChars: 600 };
  const r = await plan('blorp the frobnicator', { cfg, env, portal: ownerPortal, context: {} });
  assert.deepEqual(r.steps.map((s) => [s.action, !!s.guessed]), [['members.count', false], ['attendance.check_in', true]]);
});

test('situations: the owner says what happened and Jarvis knows the task', async () => {
  const r = async (q) => (await plan(q, { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} })).steps || [];
  const one = async (q) => { const [s] = await r(q); return s ? [s.action, s.params.member?.name ?? (s.params.member?.ref ? 'ref' : undefined)] : []; };
  // away for a while: a freeze, with why as the reason
  const away = (await r('priya is going to goa for 3 weeks'))[0];
  assert.deepEqual([away.action, away.params.member.name, away.params.reason], ['memberships.freeze', 'priya', 'going to goa for 3 weeks']);
  assert.deepEqual(await one("rohit hurt his knee, can't come for a month"), ['memberships.freeze', 'rohit']);
  assert.deepEqual(await one('priya nair is travelling till the 20th'), ['memberships.freeze', 'priya nair']);
  // not away: paying later, leaving for good, or another task named
  assert.notEqual((await one('rahul is going to pay next week'))[0], 'memberships.freeze');
  assert.notEqual((await one('vikas is moving to pune for good, he cant come anymore'))[0], 'memberships.freeze');
  assert.equal((await one('priya is going to goa for 3 weeks, extend her membership by 21 days'))[0], 'memberships.extend');
  // money back
  const back = (await r('imran wants 500 back'))[0];
  assert.deepEqual([back.action, back.params.member.name, back.params.amount], ['payments.refund', 'imran', 500]);
  assert.deepEqual(await one('give rahul 300 back'), ['payments.refund', 'rahul']);
  // came in without scanning: check them in today, not for another day
  assert.deepEqual(await one('anjali came today but forgot to scan'), ['attendance.check_in', 'anjali']);
  assert.deepEqual(await one("rahul is here, the scanner isn't working"), ['attendance.check_in', 'rahul']);
  assert.notEqual((await one('anjali came yesterday but forgot to scan'))[0], 'attendance.check_in');
  // a trainer they want
  const tr = (await r('simran wants to train with vikram'))[0];
  assert.deepEqual([tr.action, tr.params.member.name, tr.params.trainer.name], ['trainers.assign', 'simran', 'vikram']);
  assert.equal((await r('aman wants neha as his trainer'))[0].params.trainer.name, 'neha');
  // "says she paid" is checked, never recorded
  const said = (await r('kiran says she already paid'))[0];
  assert.deepEqual([said.action, said.params.focus], ['members.profile', 'paid']);
  // a new plan wanted
  const sw = (await r('deepak wants to switch to the quarterly plan'))[0];
  assert.deepEqual([sw.action, sw.params.plan.months], ['memberships.renew', 3]);
  // an enquiry's own name, not the first word near the number
  assert.equal((await r('new guy walked in asking about prices, 9876543210, name sunil'))[0].params.name, 'sunil');
  // reads said as a worry
  assert.equal((await one('the evening batch is empty these days'))[0], 'insights.attendance_patterns');
  assert.equal((await one('nobody is paying on time this month'))[0], 'payments.pending');
});

test('Hindi: payments said with ne, a payment asked about, balances, last visits, notes, new joiners', async () => {
  const r = async (q) => (await plan(q, { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} })).steps || [];
  const rec = (await r('Kiran Rao ne 1800 payment kara hai UPI se'))[0];
  assert.deepEqual([rec.action, rec.params.member.name, rec.params.amount, rec.params.method], ['payments.record', 'kiran rao', 1800, 'upi']);
  assert.equal((await r('aman ne 2000 cash mein jama kiya'))[0].params.method, 'cash');
  // asked, not told: nothing is recorded
  for (const q of ['rahul ne 2000 diye kya', 'kya rahul ne 1500 ka payment kiya']) {
    const [s] = await r(q);
    assert.deepEqual([s.action, s.params.focus], ['members.profile', 'paid'], q);
  }
  const focus = async (q) => { const [s] = await r(q); return [s?.action, s?.params?.focus]; };
  assert.deepEqual(await focus('sneha ko kitni balance hai'), ['members.profile', 'dues']);
  assert.deepEqual(await focus('Neha ka last visit kya tha'), ['members.profile', 'last_visit']);
  assert.deepEqual(await focus('Aman ka end date kya hai'), ['members.profile', 'end']);
  assert.equal((await r('Sneha par ek note dal do ki woh morning me hi aaye'))[0].action, 'members.note');
  assert.equal((await r('aaj kisne payment nahi kiya'))[0].action, 'payments.pending');
  assert.equal((await r('Kya koi new member aaj aaya hai?'))[0].params.range.label, 'today');
  assert.equal((await r('is hafte kitne naye log jude'))[0].params.range.label, 'this week');
  // English: a sum to record, and a method that is not a member
  const log = (await r('record 1500 cash for kiran'))[0];
  assert.deepEqual([log.action, log.params.member.name, log.params.amount], ['payments.record', 'kiran', 1500]);
  assert.equal((await r('Meena paid 1800 by phonepe'))[0].params.member.name, 'Meena');
  assert.equal((await r('mark 1200 paid by sneha'))[0].params.member.name, 'sneha');
});

/* ─────────────── WhatsApp: "remind rahul about his plan expiry on whatsapp" ─────────────── */

import { recordConsent } from '../src/services/followups/consent.js';
import * as fuWallet from '../src/services/followups/wallet.js';
import * as fuEngine from '../src/services/followups/engine.js';
// These tests are about Jarvis, not delivery: no simulated 1-in-20 failures.
process.env.FOLLOWUP_TEST_WA_FAIL_RATE = '0';

test('WhatsApp: said in English, Hinglish and Hindi script, it plans a WhatsApp in the member\'s language', async () => {
  const p = async (text) => (await plan(text, { cfg: { llmProvider: 'rules' }, env, portal: ownerPortal, context: {}, alts: [] })).steps || [];
  const one = async (text) => { const s = await p(text); assert.equal(s.at(-1)?.action, 'messages.whatsapp', `${text} -> ${JSON.stringify(s)}`); return s.at(-1).params; };
  assert.equal((await one('remind rahul about their plan expiry on whatsapp')).kind, 'membership_ending');
  assert.deepEqual((await one('remind rahul about their plan expiry on whatsapp')).members, { names: ['rahul'] });
  assert.equal((await one('whatsapp priya about her pending payment')).kind, 'payment_due');
  assert.deepEqual((await one('whatsapp priya about her pending payment')).members, { names: ['priya'] }, 'priya, not everyone who owes');
  assert.equal((await one('send rahul a whatsapp saying come at 6 tomorrow')).text, 'come at 6 tomorrow');
  assert.equal((await one('text rahul on whatsapp that the gym is closed tomorrow')).text, 'the gym is closed tomorrow');
  assert.equal((await one('remind rahul about his payment on whatsapp in hindi')).language, 'hi');
  assert.equal((await one('rahul ko whatsapp pe plan khatam hone ka reminder bhejo')).kind, 'membership_ending');
  assert.equal((await one('rahul ko whatsapp pe yaad dila do ki uska plan khatam ho raha hai')).kind, 'membership_ending');
  assert.equal((await one('priya ko whatsapp karo ki fees baaki hai')).kind, 'payment_due');
  assert.equal((await one('priya ko whatsapp pe bolo ki kal gym band hai')).text, 'kal gym band hai', "the owner's own words stay as said");
  assert.equal((await one('rahul ko marathi mein whatsapp pe fees ka reminder bhejo')).language, 'mr');
  assert.equal((await one('राहुल को व्हाट्सएप पे पेमेंट का मैसेज भेजो')).kind, 'payment_due');
  const many = await p('whatsapp everyone whose plan ends this week');
  assert.deepEqual(many.map((s) => s.action), ['members.expiring', 'messages.whatsapp']);
  const all = await p('send a whatsapp to all members whose plan ends this week');
  assert.deepEqual(all.map((s) => s.action), ['members.expiring', 'messages.whatsapp'], '"send … to all members" is who, not what to do');
  assert.equal((await one('message rahul on whatsapp to come at 6')).text, 'come at 6');
  // about WhatsApp, not a message to anyone
  assert.notEqual((await p('are the whatsapp follow-ups running')).at(-1)?.action, 'messages.whatsapp');
  // the old reminder bug: "her" no longer turns into "everyone who owes"
  assert.deepEqual((await p('remind priya about her pending payment')).map((s) => [s.action, s.params.members?.names?.[0]]), [['messages.remind', 'priya']]);
});

async function waGym(w, org = 'A', { consent = true, language = 'hi', template = true, compliance = true } = {}) {
  const settings = await fuEngine.getSettings(w.db, org);
  if (compliance) await w.db.run('UPDATE followup_settings SET compliance_json = ? WHERE org_id = ?', [JSON.stringify({ ...settings.compliance, accepted_terms: true }), org]);
  await fuWallet.creditUnits(w.db, org, { whatsapp: 20 }, { values: { whatsapp: 20 }, reason: 'purchase' });
  if (template) {
    const ts = new Date().toISOString();
    await w.db.run(`INSERT INTO followup_templates (id, org_id, group_id, name, purpose, body, language, status, provider_name, created_at, updated_at) VALUES (?, ?, 'ftg_exp', 'Plan ending', 'membership_ending', ?, ?, 'approved', 'plan_ending_hi', ?, ?)`,
      [`wt_${org}_${language}`, org, 'नमस्ते {name}, {gym} में आपकी मेंबरशिप {end_date} को खत्म हो रही है। रिन्यू करने के लिए जवाब दें।', language, ts, ts]);
  }
  return { consent, language };
}
async function waMember(w, org, name, { end = K(3), consent = true, language = 'hi' } = {}) {
  const m = await member(w, org, { name, plan: 'monthly', start: monthlyStartEndingOn(end) });
  if (consent) await recordConsent(w.db, { orgId: org, clientId: m.memberId, channels: ['whatsapp'], action: 'granted', source: 'owner', evidence: 'Signed membership form', actorId: `owner_${org}` });
  if (language) {
    await fuEngine.getSettings(w.db, org);
    const have = await w.db.q1('SELECT client_id FROM followup_member_prefs WHERE client_id = ?', [m.memberId]);
    if (have) await w.db.run('UPDATE followup_member_prefs SET language = ? WHERE client_id = ?', [language, m.memberId]);
    else await w.db.run('INSERT INTO followup_member_prefs (client_id, org_id, language, updated_at) VALUES (?, ?, ?, ?)', [m.memberId, org, language, new Date().toISOString()]);
  }
  return m;
}

test("WhatsApp: on the gym's line, in the member's language, through AI Communication -- and honest that test mode only simulates", async (t) => {
  const w = await world(t);
  await waGym(w, 'A');
  const rahul = await waMember(w, 'A', 'Rahul Sharma');
  let r = await w.say('A', 'remind rahul about his plan expiry on whatsapp');
  assert.ok(r.pending, `a WhatsApp waits for Confirm: ${r.text}`);
  const lines = Object.fromEntries(r.pending.preview.items.find((x) => x.action === 'messages.whatsapp').lines);
  assert.equal(lines.Language, 'Hindi');
  assert.match(lines.Message, /^नमस्ते Rahul, .* में आपकी मेंबरशिप .* को खत्म हो रही है/, 'the approved Hindi template, filled for Rahul');
  assert.match(lines.Sent, /gym's WhatsApp line.*test mode/i);
  assert.equal(await count(w.db, "SELECT COUNT(*) AS n FROM followup_jobs WHERE channel = 'whatsapp'"), 0, 'nothing before Confirm');

  const c = await w.confirm('A', r.pending.runId);
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.match(c.body.reply.text, /Test mode: the WhatsApp to Rahul was simulated, not really sent/, 'never "sent" when it was simulated');
  assert.doesNotMatch(c.body.reply.text, /^Done/);
  const job = await w.db.q1("SELECT * FROM followup_jobs WHERE client_id = ? AND channel = 'whatsapp'", [rahul.memberId]);
  assert.ok(['sent', 'delivered', 'read'].includes(job.status), job.status);
  assert.equal(job.rule_id, null, 'a direct message, not a campaign');
  assert.equal(job.org_id, 'A');
  assert.equal(job.language, 'hi');
  assert.match(job.message_text, /नमस्ते Rahul/);
  assert.equal((await fuWallet.getWallet(w.db, 'A')).whatsapp, 19, 'one message of capacity used');
  assert.equal(await count(w.db, "SELECT COUNT(*) AS n FROM followup_audit WHERE org_id = 'A' AND action = 'whatsapp_requested'"), 1, 'audited');
  const card = c.body.reply.items.find((x) => x.actionId === 'messages.whatsapp');
  assert.equal(card.display.type, 'whatsapp');
  assert.equal(card.display.sent[0].simulated, true);
});

test("WhatsApp: without an approved template or the member's consent, Jarvis writes it and opens the owner's WhatsApp; an opted-out member is never messaged", async (t) => {
  const w = await world(t);
  await waGym(w, 'A', { template: false });
  const priya = await waMember(w, 'A', 'Priya Nair', { consent: false, language: 'ta' });
  let r = await w.say('A', 'whatsapp priya about her plan expiry');
  // nothing is sent by Jarvis, so there is nothing to confirm: the owner sends it
  assert.ok(!r.pending, 'a link sends nothing, so it does not wait for Confirm');
  const card = r.items.find((x) => x.actionId === 'messages.whatsapp');
  assert.equal(card.status, 'ok', JSON.stringify(card));
  assert.match(card.text, /^Ready\. I've written Priya's plan-expiry reminder, in Tamil\. Tap Send on WhatsApp/);
  const link = card.display.links[0];
  assert.match(link.url, /^https:\/\/wa\.me\/\d+\?text=/);
  assert.match(decodeURIComponent(link.url.split('text=')[1]), /Priya/, 'the words are filled in for her');
  assert.equal(await count(w.db, "SELECT COUNT(*) AS n FROM followup_jobs WHERE channel = 'whatsapp'"), 0, 'nothing sent from the gym line');

  const kabir = await waMember(w, 'A', 'Kabir Singh', { consent: true, language: 'en' });
  await recordConsent(w.db, { orgId: 'A', clientId: kabir.memberId, channels: ['whatsapp'], action: 'opted_out', source: 'member' });
  r = await w.say('A', 'remind kabir about his plan expiry on whatsapp');
  assert.ok(!r.pending);
  const refused = r.items.find((x) => x.actionId === 'messages.whatsapp');
  assert.notEqual(refused.status, 'ok');
  assert.match(refused.text, /asked the gym to stop WhatsApp messages/);
  assert.ok(!refused.display?.links?.length, 'no link either');

  // another gym's member is never found
  await waMember(w, 'B', 'Zara Khan');
  r = await w.say('A', 'remind zara about her plan expiry on whatsapp', { fresh: true });
  assert.ok(!r.pending);
  assert.equal(await count(w.db, "SELECT COUNT(*) AS n FROM followup_jobs WHERE org_id = 'B'"), 0);
});

test('WhatsApp: the routes are the owner\'s, for their own gym\'s members only', async (t) => {
  const w = await world(t);
  await waGym(w, 'A');
  const rahul = await waMember(w, 'A', 'Rahul Sharma');
  const asB = await w.call('POST', '/followups/whatsapp/send', { token: owner('B'), body: { client_id: rahul.memberId, kind: 'membership_ending' } });
  assert.notEqual(asB.status, 200, 'gym B cannot message gym A\'s member');
  assert.notEqual(asB.status, 401, 'and nobody is signed out');
  const trainer = await w.call('POST', '/followups/whatsapp/compose', { token: tokenFor({ sub: 'trainer_A', role: 'TRAINER', org: 'A' }), body: { client_ids: [rahul.memberId] } });
  assert.equal(trainer.status, 403);
  const own = await w.call('POST', '/followups/whatsapp/compose', { token: owner('A'), body: { client_ids: [rahul.memberId], kind: 'membership_ending' } });
  assert.equal(own.status, 200);
  assert.equal(own.body.messages[0].canSend, true);
  assert.equal(own.body.messages[0].language, 'hi');
});

test('"Call me sir": a finished task says "Done, sir."; the owner can stop it', async (t) => {
  const w = await world(t);
  await member(w, 'A', { name: 'Rahul Sharma' });
  let r = await w.say('A', 'call me sir');
  assert.match(r.text, /^Okay, sir\./);
  r = await w.say('A', 'check in rahul');
  assert.match(r.text, /^Done, sir\./, r.text);
  r = await w.say('A', 'how many active members do i have');
  assert.doesNotMatch(r.text, /sir/, 'a read is just the answer');
  r = await w.say('A', "don't call me sir");
  r = await w.say('A', 'undo that');
  assert.doesNotMatch(r.text, /\bsir\b/);
  // another owner's Jarvis never picks it up
  await w.say('A', 'mujhe boss bolo');
  await member(w, 'B', { name: 'Zara Khan' });
  r = await w.say('B', 'check in zara');
  assert.doesNotMatch(r.text, /boss/);
});

test('situations: leaving, cancelling, a walk-in with details, a new member with their first payment', async () => {
  const p = async (text) => (await plan(text, { cfg: { llmProvider: 'rules' }, env, portal: ownerPortal, context: {}, alts: [] })).steps || [];
  const one = async (text, action) => { const s = await p(text); assert.equal(s.at(-1)?.action, action, `${text} -> ${JSON.stringify(s)}`); return s.at(-1).params; };
  assert.equal((await one("Arjun just texted me, he's moving to another state, no more gym visits", 'members.deactivate')).member.name, 'Arjun');
  assert.equal((await one("Deepak cancelled his membership, says he's going to Nepal", 'memberships.cancel')).member.name, 'Deepak');
  const walkIn = await one('New person arrived, name Arjun, number 9876543216, arjun.sharma@gmail.com, wants monthly plan', 'members.add');
  assert.deepEqual([walkIn.name, walkIn.phone, walkIn.plan.months], ['Arjun', '9876543216', 1]);
  const ext = await one("Farhan didn't come for two weeks, let's give him 7 days extra so he can recover.", 'memberships.extend');
  assert.deepEqual([ext.member.name, ext.days], ['Farhan', 7], 'the days given, not the weeks missed');
  assert.equal((await one('Rahul ka membership thaw kar do', 'memberships.unfreeze')).member.name.toLowerCase(), 'rahul');
  const joined = await one('Member Priya Nair joined today, phone 9998877665, email priya.nair@outlook.com, quarterly plan, paid 3000 cash', 'members.add');
  assert.deepEqual([joined.name, joined.amount, joined.method, joined.plan.months], ['Priya Nair', 3000, 'cash', 3], 'a new member, not a payment from someone on file');
  assert.equal((await one('change ritika\'s phone number to 9876501234', 'members.update')).member.name, 'ritika');
  await one('We got a lot of new folks joining this week, can you show me who they are?', 'members.joined');
  const price = await one('rohan said quarterly should be 3500, update it', 'plans.set_price');
  assert.deepEqual([price.plan.months, price.amount], [3, 3500]);
  // a question is still a question
  assert.notEqual((await p('Rahul ke saath renewal ke liye kitni paisa aaya hai?')).at(-1)?.action, 'memberships.renew');
  assert.notEqual((await p('who is moving to another city')).at(-1)?.action, 'members.deactivate');
});

/* ---------------- the morning briefing ---------------- */
import * as jvBriefing from '../src/services/jarvis/briefing.js';
import { makeTokenCaller } from '../src/services/jarvis/inject.js';
const istAt = (day, hhmm) => new Date(`${day}T${hhmm}:00+05:30`);

test('morning briefing: its commands never take a request meant for something else', () => {
  const caught = [EVALSET, EVALSET_UNSEEN, EVALSET_BATCH3, EVALSET_BATCH4, EVALSET_BATCH5].flat().filter((c) => jvBriefing.briefingCommand(c.text));
  assert.deepEqual(caught.map((c) => c.text), []);
  for (const t of ['subah ki report do', 'give me the full daily update please', 'morning briefing', 'daily report of revenue', 'remind rahul about his plan on whatsapp']) assert.equal(jvBriefing.briefingCommand(t), null, t);
  assert.deepEqual(jvBriefing.briefingCommand('roz subah 8 baje whatsapp pe briefing bhejo'), { kind: 'set', time: '08:00', via: 'whatsapp', language: null });
  assert.deepEqual(jvBriefing.briefingCommand('morning briefing band karo'), { kind: 'off' });
  assert.deepEqual(jvBriefing.briefingCommand("send me today's briefing on whatsapp"), { kind: 'now' });
});

test('morning briefing: the card, the setting by voice, and an honest "not on WhatsApp yet"', async (t) => {
  const w = await world(t);
  await member(w, 'A', { name: 'Kavya Rao', paid: false });
  await member(w, 'A', { name: 'Ishaan Mehta', plan: 'monthly', start: monthlyStartEndingOn(shiftDayKey(today, 2)) });
  let r = await w.call('GET', '/jarvis/briefing', { token: owner('A') });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const keys = r.body.card.rows.map((x) => x.key);
  assert.deepEqual(keys, ['ending', 'owing', 'enquiries', 'inactive', 'yesterday']);
  assert.match(r.body.card.rows[0].title, /^1 membership ends this week$/);
  assert.match(r.body.card.rows[1].title, /^1 member owes ₹/);
  assert.equal(r.body.setting.on, false);
  assert.equal(r.body.whatsapp.canSend, false);
  assert.match(r.body.whatsapp.why, /no mobile number/);

  let reply = await w.say('A', 'send me a morning briefing on whatsapp every day at 8');
  assert.match(reply.text, /^Okay\. Every morning from 8 am your briefing will be ready here\. It can't go to your WhatsApp yet: your profile has no mobile number\./, reply.text);
  assert.deepEqual(await jvBriefing.briefingSetting(w.db, { orgId: 'A', userId: 'owner_A' }), { on: true, time: '08:00', via: 'whatsapp', language: 'en' });
  const mem = await w.call('GET', '/jarvis/memory', { token: owner('A') });
  assert.ok(mem.body.items.some((m) => /morning briefing at 8 am on WhatsApp/.test(m.phrase)), 'shown with what Jarvis has learned, where it can be removed');
  reply = await w.say('A', 'send me a daily summary at 9 pm');
  assert.match(reply.text, /^The briefing is a morning one: pick a time between 4 am and 12:30 pm\./, 'its WhatsApp says "Good morning"');
  reply = await w.say('A', 'change my briefing time to 7:30');
  assert.match(reply.text, /from 7:30 am/);
  reply = await w.say('A', 'when do i get my briefing');
  assert.match(reply.text, /^Every morning at 7:30 am on WhatsApp\. It can't go to your WhatsApp yet/);
  // "morning briefing" alone is still the briefing itself
  reply = await w.say('A', 'morning briefing');
  assert.equal(reply.items[0].actionId, 'workflows.briefing');
  reply = await w.say('A', 'stop the morning briefing');
  assert.match(reply.text, /No more morning briefings/);
  assert.equal((await jvBriefing.briefingSetting(w.db, { orgId: 'A', userId: 'owner_A' })).on, false);

  // the owner's own: a trainer is refused (never 401), another gym sees its own
  const tr = await w.call('GET', '/jarvis/briefing', { token: tokenFor({ sub: 'trainer_A', role: 'TRAINER', org: 'A' }) });
  assert.equal(tr.status, 403);
  await w.say('A', 'send me a morning briefing at 8');
  const b = await w.call('GET', '/jarvis/briefing', { token: owner('B') });
  assert.equal(b.status, 200);
  assert.equal(b.body.setting.on, false, "gym B does not see gym A's setting");
  assert.ok(!b.body.card.text.includes('Kavya'), "nor gym A's members");
  const put = await w.call('PUT', '/jarvis/briefing/settings', { token: owner('A'), body: { on: true, time: '25:00' } });
  assert.equal(put.status, 422, 'a time that does not exist is refused');
});

test("morning briefing on WhatsApp: approved through AI Communication, once a day at the owner's time, read-only, simulated in test mode", async (t) => {
  const w = await world(t);
  await waGym(w, 'A', { template: false });
  await member(w, 'A', { name: 'Kavya Rao', paid: false });
  await w.db.run("UPDATE users SET phone = '9876500001' WHERE id = 'owner_A'");

  let reply = await w.say('A', 'send me a morning briefing on whatsapp every day at 8');
  assert.match(reply.text, /can't go to your WhatsApp yet: the briefing message hasn't been sent to WhatsApp for approval yet\. Say "ask WhatsApp to approve my briefing"/, reply.text);
  reply = await w.say('A', 'ask whatsapp to approve my briefing');
  assert.match(reply.text, /^Test mode: WhatsApp's approval of the briefing message \(English\) was simulated\./, 'never passed off as WhatsApp\'s real answer');
  const tpl = await w.db.q1("SELECT * FROM followup_templates WHERE org_id = 'A' AND purpose = 'owner_briefing'");
  assert.equal(tpl.status, 'approved');
  assert.equal(tpl.category, 'UTILITY');
  assert.match(tpl.body, /^Good morning \{owner\}\. .* Open \{app_link\} to act on them\.$/, 'starts and ends with words, as WhatsApp requires');

  // the scheduler: not before the time, once at it, never twice a day
  const day = shiftDayKey(today, 1);
  let out = await jvBriefing.runBriefings(w.app, w.db, { at: istAt(day, '07:59') });
  assert.equal(out.sent, 0);
  out = await jvBriefing.runBriefings(w.app, w.db, { at: istAt(day, '08:05') });
  assert.equal(out.sent, 1, JSON.stringify(out));
  out = await jvBriefing.runBriefings(w.app, w.db, { at: istAt(day, '08:10') });
  assert.equal(out.sent, 0, 'once a day');
  const job = await w.db.q1("SELECT * FROM followup_jobs WHERE org_id = 'A' AND cycle_key = 'briefing'");
  assert.equal(job.client_id, null);
  assert.equal(job.to_number, '+919876500001', "the owner's own number");
  assert.equal(job.dedupe_key, `briefing:owner_A:${day}`);
  assert.ok(['sent', 'delivered', 'read'].includes(job.status), job.status);
  assert.match(job.message_text, /^Good morning Owner\. Here is .* today\. Memberships ending this week: \d+\. Members who owe: 1 \(₹[\d,]+\)\. Enquiries to call: \d+\. Not seen in a week: \d+\. Yesterday: ₹[\d,]+ collected, \d+ check-ins\./, job.message_text);
  out = await jvBriefing.runBriefings(w.app, w.db, { at: istAt(shiftDayKey(day, 1), '11:30') });
  assert.equal(out.due, 0, 'more than three hours late is not a morning briefing');

  // "Call me sir" reaches the WhatsApp too; "send it now" is honest about test mode
  await w.say('A', 'call me sir');
  reply = await w.say('A', "send me today's briefing on whatsapp");
  assert.match(reply.text, /^Test mode: today's briefing to your WhatsApp was simulated, not really sent\.$/, reply.text);
  const now1 = await w.db.q1("SELECT message_text FROM followup_jobs WHERE org_id = 'A' AND dedupe_key LIKE 'briefing-now:%'");
  assert.match(now1.message_text, /^Good morning sir\./);
  for (let i = 0; i < 2; i += 1) assert.equal((await w.call('POST', '/jarvis/briefing/send', { token: owner('A') })).status, 200);
  const fourth = await w.call('POST', '/jarvis/briefing/send', { token: owner('A') });
  assert.equal(fourth.status, 409, 'three "send it now" a day');

  // the scheduled caller can only read
  const call = makeTokenCaller(w.app, owner('A'), { readOnly: true });
  await assert.rejects(call('POST', '/manager/members', { body: { name: 'X' } }), (e) => e.code === 'jarvis_read_only');
  assert.equal((await call('GET', '/manager/today')).status, 200);

  // a switched-off owner gets nothing; nor does anyone when Jarvis is off
  await w.db.run("UPDATE users SET active = 0 WHERE id = 'owner_A'");
  out = await jvBriefing.runBriefings(w.app, w.db, { at: istAt(shiftDayKey(day, 2), '08:05') });
  assert.deepEqual([out.sent, out.not_ready], [0, 1]);
  assert.equal(await count(w.db, "SELECT COUNT(*) AS n FROM followup_jobs WHERE org_id = 'B' AND cycle_key = 'briefing'"), 0);
});

/* ── Everywhere in the app, in an owner's words (2026-12-13) ──
   Asked for every part of the app the way owners talk: before this, about
   30 of 80 everyday requests did the wrong thing and 25 were "not
   understood". Each now does the real thing, opens the right page, or says
   plainly what Barbell doesn't do yet. */
test('planner: every part of the app, in an owner\'s words -- the right action, the page, or an honest "not yet"', async () => {
  const cfg = { llmProvider: 'none' };
  const portal = { permissions: ALL_PERMISSIONS };
  const read = async (t) => plan(t, { cfg, env, portal, context: {} });
  const acts = async (t) => ((await read(t)).steps || []).map((s) => s.action).join('+');
  // real actions, new
  assert.equal(await acts('how many people are in the gym right now'), 'attendance.crowd');
  assert.equal(await acts('abhi gym mein kitne log hain'), 'attendance.crowd');
  assert.equal(await acts('how many members do we have'), 'members.count', 'the member count is still the member count');
  assert.equal(await acts('what are the gym timings'), 'gym.hours');
  assert.deepEqual((await read('change the gym timings to 6 am to 10 pm')).steps, [{ action: 'settings.hours', params: { open: '06:00', close: '22:00' } }]);
  assert.deepEqual((await read('change the timings, open at 6 and close at 10')).steps, [{ action: 'settings.hours', params: { open: '06:00', close: '22:00' } }], 'one setting said in parts is one change');
  assert.deepEqual((await read('change the gym phone number to 98765 43210')).steps, [{ action: 'settings.gym_details', params: { field: 'contact_phone', value: '9876543210' } }]);
  assert.deepEqual((await read('do one thing go to settings in that go to branding and change the theme of the gym from Babar look to royal and white')).steps,
    [{ action: 'settings.branding', params: { colours: ['#1D4ED8', '#FFFFFF'] } }], "the owner's own sentence: the change, not three pages first");
  assert.deepEqual((await read('no I am saying go to branding in settings and change the colour of the app to black and yellow')).steps, [{ action: 'settings.branding', params: { colours: ['#111111', '#FACC15'] } }]);
  // a broadcast keeps its words
  const b = (await read('send a message to everyone that the gym is closed tomorrow')).steps;
  assert.equal(b.at(-1).params.text, 'The gym is closed tomorrow', 'what follows "that" is the message, not lost');
  assert.equal(await acts('Nikhil just gave 3000 via paytm'), 'payments.record');
  // parts of the app are never a person's name, and a trained guess near a feature word gives way
  for (const t of ['show me the branding', 'show my barbell subscription', 'send Rahul his invoice', 'give Rahul 100 loyalty points', 'approve leave for Sonal', 'show the CRM pipeline']) {
    const r = await read(t);
    const ids = (r.steps || []).map((s) => s.action);
    assert.ok(!ids.some((id) => /^(?:members\.profile|memberships\.(?:cancel|extend)|members\.invite|staff\.correction_decide|insights\.expiry_outlook)$/.test(id)), `${t} -> ${ids.join('+')}`);
  }
  assert.equal(await acts('show the CRM pipeline'), 'leads.list');
  // what Barbell doesn't have: said plainly, never a guess
  for (const [t, re] of [['give Rahul 100 loyalty points', /loyalty points/], ['book a PT session for Rahul', /session booking/], ['show referrals', /referrals/],
    ['lock the door', /can't open or lock doors/], ['remind me to call Rahul at 5 pm', /personal reminders/], ['mark Sonal absent today', /leave isn't tracked/]]) {
    const r = await read(t);
    assert.ok(!r.steps?.length && re.test(String(r.unsupported)), `${t}: ${JSON.stringify(r)}`);
  }
  // a part of the app with no action: what it does, and a way there
  for (const [t, key] of [['create a tournament for this sunday', 'tournaments'], ['make a workout plan for Rahul', 'workouts'], ['upload a logo', 'branding'], ['set up online payments', 'online_pay'], ['show Priya\'s progress photos', 'client_progress']]) {
    const r = await read(t);
    assert.equal(r.talk, 'guide', t);
    assert.equal(r.guide.key, key, t);
  }
});

test('planner: what owners say around a request -- "do one thing", "no I am saying", "and tell me when it\'s done" -- changes nothing', async () => {
  const cfg = { llmProvider: 'none' };
  const portal = { permissions: ALL_PERMISSIONS };
  const acts = async (t) => ((await plan(t, { cfg, env, portal, context: {} })).steps || []).map((s) => s.action).join('+');
  for (const wrap of ['do one thing %', 'no I am saying %', 'I want you to %', 'can you please %', 'one more thing %', '% and tell me when it\'s done', '% okay', '% right now']) {
    assert.equal(await acts(wrap.replace('%', 'renew Rahul for 3 months')), 'memberships.renew', wrap);
    assert.equal(await acts(wrap.replace('%', 'show pending payments')), 'payments.pending', wrap);
  }
  assert.equal(await acts('which trainers are missing right now'), 'staff.attendance_today', '"right now" means something there');
  assert.ok(!(await acts('can you hear me')), 'a question about Jarvis stays one');
});

test('gym settings by voice: colours, opening hours and the gym phone -- each confirmed, stored, and undone', async (t) => {
  const w = await world(t);
  // colours
  let r = await w.say('A', 'change the theme of my gym to royal blue and white');
  assert.ok(r.pending, JSON.stringify(r.items));
  assert.match(JSON.stringify(r.pending.preview), /royal blue and white/);
  let c = await w.confirm('A', r.pending.runId);
  assert.equal(c.status, 200, JSON.stringify(c.body));
  let brand = (await w.call('GET', '/branding', { token: owner('A') })).body.branding;
  assert.deepEqual([brand.primary, brand.secondary], ['#1D4ED8', '#FFFFFF']);
  let u = await w.call('POST', `/jarvis/undo/${c.body.reply.items[0].undo.auditId}`, { token: owner('A') });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  brand = (await w.call('GET', '/branding', { token: owner('A') })).body.branding;
  assert.deepEqual([brand.primary || null, brand.secondary || null], [null, null], 'back to the Barbell look');
  // "I want to change the theme" with no colours: asked, nothing changed
  r = await w.say('A', 'I want to change the theme of my gym');
  assert.ok(r.ask && !r.pending, JSON.stringify(r));
  assert.match(r.ask.question, /two colours/);
  r = await w.say('A', 'black and yellow');
  assert.ok(r.pending, JSON.stringify(r.items));
  assert.match(JSON.stringify(r.pending.preview), /black and yellow/);
  await w.say('A', 'cancel');
  // opening hours
  r = await w.say('A', 'gym timings 6 am to 10 pm');
  assert.ok(r.pending, JSON.stringify(r.items));
  c = await w.confirm('A', r.pending.runId);
  assert.equal(c.status, 200, JSON.stringify(c.body));
  const hours = (await w.call('GET', '/admin/access/settings', { token: owner('A') })).body.settings;
  assert.deepEqual([hours.crowd_open_time, hours.crowd_close_time], ['06:00', '22:00']);
  r = await w.say('A', 'what are the gym timings', { fresh: true });
  assert.match(r.text, /6 am to 10 pm/);
  // the gym's phone, and gym B untouched
  r = await w.say('A', 'change the gym phone number to 98765 43210');
  assert.ok(r.pending, JSON.stringify(r.items));
  c = await w.confirm('A', r.pending.runId);
  assert.equal(c.status, 200, JSON.stringify(c.body));
  assert.equal(c.body.reply.items[0].status, 'ok', JSON.stringify(c.body.reply.items));
  assert.equal((await w.db.q1("SELECT contact_phone FROM gym_settings WHERE org_id = 'A'")).contact_phone, '9876543210');
  assert.ok(!(await w.db.q1("SELECT contact_phone FROM gym_settings WHERE org_id = 'B'"))?.contact_phone, 'gym B is untouched');
  // live crowd answers with what the app knows, never a made-up number
  r = await w.say('A', 'how many people are in the gym right now', { fresh: true });
  assert.equal(r.items[0].actionId, 'attendance.crowd', JSON.stringify(r.items));
  assert.ok(!/\bundefined\b|NaN/.test(r.text), r.text);
});

/* ── Short replies, measured on real people's replies (2026-12-13) ──
   Schema-Guided Dialogue's yes/no replies to an assistant's confirmation:
   the old reader understood 0.5% of the yeses and 0.1% of the nos and set
   the request aside. The sentences below are our own, not the dataset's. */
test('replies: yes, no, wait and "that\'ll be all" to a pending Confirm -- and anything that adds a detail is never a yes', async () => {
  const { confirmReply, closingKind } = await import('../src/services/jarvis/replies.js');
  for (const t of ['yes please, go ahead', "Yes, that's correct.", 'sure, do that', 'okay send it', 'haan kar do', 'हाँ कर दो', 'yes, thank you, that is right', 'perfect, go ahead']) assert.equal(confirmReply(t), 'yes', t);
  for (const t of ['no thanks', 'No, not right now, thanks though.', 'nahi rehne do', 'no, cancel it', "No, I don't.", 'never mind', 'no, that is fine, thanks']) assert.equal(confirmReply(t), 'no', t);
  for (const t of ['wait', 'hold on a sec', 'ek minute ruko', 'let me think']) assert.equal(confirmReply(t), 'wait', t);
  for (const t of ["okay thanks, that'll be all", "I'm fine, thank you", 'okay, thanks!', "that's it, thanks"]) assert.equal(confirmReply(t), 'ask', t);
  // a detail, a name, a number, a question, or yes-and-no together: never a yes
  for (const t of ['yes but make it 4 months', 'yes, change the plan to quarterly', 'yes for Rahul', 'yes for one', 'no no, go ahead', 'of course not', 'no problem, go ahead', "don't forget to send it", 'yes?', 'is it done?']) assert.notEqual(confirmReply(t), 'yes', t);
  assert.equal(closingKind("Thanks for your help, that's all!"), 'bye');
  assert.equal(closingKind('thank you so much'), 'thanks');
  assert.equal(closingKind('thanks, show pending payments'), null, 'a request after thanks is still a request');
});

test('chat: "yes please, go ahead" confirms, "hold on" keeps it waiting, "okay thanks, that\'ll be all" asks, "yes but…" sets it aside', async (t) => {
  const w = await world(t);
  const m = await member(w, 'A', { name: 'Rahul Sharma' });
  const phone = async () => (await w.call('GET', `/manager/members/${m.memberId}`, { token: owner('A') })).body.member.phone;
  const before = await phone();
  let r = await w.say('A', "change Rahul's phone to 9876500002");
  assert.ok(r.pending, JSON.stringify(r.items));
  r = await w.say('A', 'hold on a sec');
  assert.ok(r.pending, 'still waiting');
  assert.match(r.text, /take your time/i);
  r = await w.say('A', "okay thanks, that'll be all");
  assert.ok(r.pending, 'still waiting, and asked plainly');
  assert.match(r.text, /yes or no/i);
  assert.equal(await phone(), before, 'nothing changed yet');
  r = await w.say('A', 'yes please, go ahead');
  assert.equal(r.items[0].status, 'ok', JSON.stringify(r.items));
  assert.match(await phone(), /9876500002/);
  // a reply that adds something is not a yes
  r = await w.say('A', "change Rahul's phone to 9876500003");
  assert.ok(r.pending);
  r = await w.say('A', 'yes but make it 9876500004');
  assert.match(await phone(), /9876500002/, 'not confirmed by a "yes but"');
  r = await w.say('A', "change Rahul's phone to 9876500005");
  r = await w.say('A', 'no thanks, not now');
  assert.match(r.text, /Cancelled|nothing was changed/i, r.text);
  assert.match(await phone(), /9876500002/);
});

test('planner: the owner\'s own life is outside Gym OS -- and gym words keep a request', async () => {
  const cfg = { llmProvider: 'none' };
  const portal = { permissions: ALL_PERMISSIONS };
  const read = async (t) => plan(t, { cfg, env, portal, context: {} });
  for (const t of ['freeze my bank account', 'turn off the speakers', 'change my house lights to blue', 'share my location with Amit', 'set a reminder to pay my taxes', 'switch to whisper mode', 'resume my audiobook', 'how many calories in this chicken breast']) {
    const r = await read(t);
    assert.ok(!r.steps?.some((s) => s.action !== 'nav.open'), `${t} -> ${JSON.stringify(r.steps)}`);
  }
  assert.ok((await read('freeze my bank account')).none, 'said to be outside Gym OS');
  for (const [t, a] of [["freeze Rahul's membership for 2 weeks", 'memberships.freeze'], ["change Rahul's phone to 9876500001", 'members.update'], ['Rahul paid 2000 by card', 'payments.record'],
    ['chicken priya', 'attendance.check_in'], ['pause the win back campaign', 'followups.campaign'], ["what's on my agenda today", 'insights.today'], ['change the gym colours to red and black', 'settings.branding']]) {
    assert.equal(((await read(t)).steps || []).map((s) => s.action).join('+'), a, t);
  }
  const thanks = await read("Thanks for your help, that's all!");
  assert.equal(thanks.chit, 'bye', 'goodbye, not the help page');
});

test('planner: "don\'t", "never" and "mat karna" forbid -- they never plan the change they name', async () => {
  const r = async (q) => plan(q, { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} });
  for (const q of ["Don't renew Rahul's membership.", 'never deactivate Amit', 'please do not send reminders to my members', 'Rahul ka membership renew mat karna', 'dont message priya', 'no need to freeze Karan']) {
    const p = await r(q);
    assert.equal(p.steps, undefined, q);
    assert.match(p.noted, /won't/, q);
  }
  assert.match((await r("Don't renew Rahul's membership.")).noted, /won't renew Rahul's membership/);
  // not prohibitions: "don't forget", "don't worry", "never mind"
  for (const q of ["don't forget to send it", "don't worry about it", 'never mind']) assert.doesNotMatch((await r(q)).noted || '', /won't/, q);
});

test('planner: "should I...?" shows the member to decide on; a bare "yes" with nothing waiting says so', async () => {
  const r = async (q) => plan(q, { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} });
  const st = (await r("Should I renew Rahul's membership?")).steps;
  assert.deepEqual(st.map((s) => [s.action, s.params.member.name, s.params.focus]), [['members.profile', 'Rahul', 'end']]);
  assert.equal((await r('should we charge Meena for the locker')).steps?.some((s) => getAction(s.action).risk !== 'L1') || false, false);
  for (const q of ['Yes, proceed.', 'yes go ahead', 'haan kar do']) assert.match((await r(q)).noted, /nothing waiting/, q);
  // a bare "no" or "hold on" is acknowledged, not "not understood"
  assert.equal((await r('no')).noted, 'Okay.');
  assert.match((await r('hold on')).noted, /ready/);
});

test('planner: adding members said short, Hinglish verb-last, greetings before a request, busiest days', async () => {
  const r = async (q) => plan(q, { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} });
  const steps = async (q) => (await r(q)).steps?.map((s) => [s.action, s.params.name ?? s.params.member?.name ?? null]) || [];
  assert.deepEqual(await steps('Add 10 new members.'), [['members.add', null]]);
  assert.deepEqual(await steps('add one more person'), [['members.add', null]]);
  assert.deepEqual(await steps('Enrol Rahul in the monthly plan'), [['members.add', 'Rahul']]);
  assert.deepEqual((await r('Enrol Rahul in the monthly plan')).steps[0].params.plan, { months: 1 });
  assert.deepEqual(await steps('Rahul ko add kar do'), [['members.add', 'Rahul']]);
  assert.deepEqual(await steps('add Sanjana'), [['members.add', 'Sanjana']]);
  assert.deepEqual(await steps('add a note'), [['members.note', null]]);
  // "add karo" is never a person called Karo
  assert.ok(!(await steps('Vikas ne enquiry ki hai, add karo')).some(([, n]) => /karo/i.test(n || '')));
  const ext = (await r('Rahul ka membership ek mahine ke liye extend kar do')).steps;
  assert.deepEqual(ext.map((s) => [s.action, s.params.member.name, s.params.days]), [['memberships.extend', 'rahul', 30]]);
  // all three parts of one request
  const three = (await r('Add Rahul, put him on the three-month plan and assign him to the available trainer.')).steps;
  assert.deepEqual(three.map((s) => s.action), ['members.add', 'trainers.assign']);
  assert.deepEqual([three[0].params.name, three[0].params.plan, three[1].params.member, three[1].params.trainer], ['Rahul', { months: 3 }, { ref: true }, { pick: 'least' }]);
  assert.deepEqual(await steps('Good morning, JARVIS. Tell me how my gym is doing.'), [['insights.summary', null]]);
  assert.deepEqual(await steps('hello jarvis show pending payments'), [['payments.pending', null]]);
  assert.equal((await r('good morning jarvis')).chit, 'greeting');
  assert.deepEqual(await steps('Which days have the highest attendance?'), [['insights.attendance_patterns', null]]);
});

test('choosing between members: by phone ending, by position, by surname or plan -- only when one fits', () => {
  const o = [
    { label: 'Rahul Sharma · Monthly · …4521', value: 'Rahul Sharma', hint: 'Monthly · …4521' },
    { label: 'Rahul Verma · Quarterly · …7788', value: 'Rahul Verma', hint: 'Quarterly · …7788' },
    { label: 'Rahul Gupta · Monthly · …1234', value: 'Rahul Gupta', hint: 'Monthly · …1234' },
  ];
  const pick = (t) => pickOption(o, t)?.value || null;
  assert.equal(pick('The one with phone number ending in 4521'), 'Rahul Sharma');
  assert.equal(pick('7788 wala'), 'Rahul Verma');
  assert.equal(pick('the second one'), 'Rahul Verma');
  assert.equal(pick('dusra wala'), 'Rahul Verma');
  assert.equal(pick('the last one'), 'Rahul Gupta');
  assert.equal(pick('number 3'), 'Rahul Gupta');
  assert.equal(pick('Verma'), 'Rahul Verma');
  assert.equal(pick('the quarterly one'), 'Rahul Verma');
  // two monthly Rahuls, and "Rahul" fits all three: asked again, never guessed
  assert.equal(pick('the monthly one'), null);
  assert.equal(pick('rahul'), null);
  assert.equal(pick('9999'), null);
});

test('chat: "don\'t renew" changes nothing; "the one ending in ..." picks that member; "the available trainer" is the least busy', async (t) => {
  const w = await world(t);
  const kabir = await member(w, 'A', { name: 'Kabir Mehta', plan: 'monthly' });
  let r = await w.say('A', "Don't renew Kabir Mehta's membership");
  assert.ok(!r.pending);
  assert.match(r.items[0].text, /won't renew Kabir Mehta's membership/);
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM jarvis_runs'), 0);
  r = await w.say('A', 'Yes, proceed.');
  assert.match(r.items[0].text, /nothing waiting/);
  assert.ok(!r.pending);

  await member(w, 'A', { name: 'Rahul Sharma', plan: 'monthly' });
  const second = await member(w, 'A', { name: 'Rahul Sharma', plan: 'annual' });
  r = await w.say('A', 'Renew Rahul Sharma paid cash');
  assert.equal(r.ask?.options?.length, 2, JSON.stringify(r.items));
  // the owner reads the phone ending off the annual member's choice
  const shown = r.ask.options.find((o) => /Annual/.test(o.label));
  const tail = shown.label.match(/(\d{4})\s*$/)?.[1] || shown.hint?.match(/(\d{4})/)?.[1];
  assert.ok(tail, JSON.stringify(r.ask.options));
  r = await w.say('A', `the one with phone number ending in ${tail}`);
  assert.ok(r.pending, JSON.stringify(r.items));
  assert.equal((await w.confirm('A', r.pending.runId)).status, 200);
  assert.deepEqual((await w.db.q("SELECT client_id FROM subscriptions WHERE kind = 'RENEWAL'")).map((x) => x.client_id), [second.memberId]);

  // Vikram already has a client; Neha has none: "the available trainer" is Neha
  await w.db.run("UPDATE clients SET trainer_id = 'trainer_A' WHERE id = ?", [kabir.memberId]);
  r = await w.say('A', 'assign Rahul Sharma to the available trainer', { fresh: true });
  if (r.ask) r = await w.say('A', r.ask.options[0].label);
  assert.ok(r.pending, JSON.stringify(r.items));
  assert.match(JSON.stringify(r.pending), /Neha A/);
  assert.match(JSON.stringify(r.pending), /most room/);
});

test('the Gym OS dataset: every label is a real action, nothing sealed is in training, the same every time', async () => {
  const { execFileSync } = await import('node:child_process');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-ds-'));
  try {
    execFileSync(process.execPath, ['scripts/jarvis-dataset.js', '--out', dir], { stdio: 'pipe' });
    const m = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
    assert.deepEqual(m.invalid, {});
    const rows = (n) => fs.readFileSync(path.join(dir, `${n}.jsonl`), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
    const train = rows('train');
    const sealed = new Set([...rows('test'), ...rows('external_test')].map((x) => x.text.toLowerCase()));
    assert.equal(train.filter((x) => sealed.has(x.text.toLowerCase())).length, 0, 'a sealed sentence is in training');
    const kinds = new Set(['none', 'chit', 'guide', 'advice', 'prohibition', 'nothing_pending']);
    for (const x of train) {
      assert.ok(kinds.has(x.intent) || x.intent.split('>').every((id) => getAction(id)), x.intent);
      for (const s of x.steps) assert.equal(s.requires_confirmation, getAction(s.action).risk !== 'L1', s.action);
    }
    assert.ok(train.length > 5000 && m.files.test.rows > 500, JSON.stringify(m.files));
    // deterministic: a second run writes the same bytes
    const again = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-ds-'));
    execFileSync(process.execPath, ['scripts/jarvis-dataset.js', '--out', again], { stdio: 'pipe' });
    assert.equal(JSON.parse(fs.readFileSync(path.join(again, 'manifest.json'), 'utf8')).files.train.sha256, m.files.train.sha256);
    fs.rmSync(again, { recursive: true, force: true });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('planner: enquiries said as a situation, a lead going cold or lost, who to call back -- and things that are never a new member', async () => {
  const r = async (q) => plan(q, { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} });
  const st = async (q) => (await r(q)).steps?.map((s) => [s.action, s.params.name ?? s.params.lead ?? null, s.params.stage ?? null]) || [];
  assert.deepEqual(await st('Karthik dropped in to enquire, note it'), [['leads.add', 'Karthik', null]]);
  assert.deepEqual(await st('Sana Mirza came in asking about the plans, save the lead'), [['leads.add', 'Sana Mirza', null]]);
  assert.deepEqual(await st("Mohit's enquiry went dead, mark it"), [['leads.update', 'Mohit', 'LOST']]);
  // "cold" names no stage: Jarvis asks which, rather than guessing "lost"
  assert.deepEqual(await st('Leelas lead got cold, update it'), [['leads.update', 'Leela', null]]);
  assert.deepEqual(await st('ok who should we ring back today'), [['leads.due', null, null]]);
  // still a refusal: Jarvis doesn't place calls
  assert.match((await r('call Mohit now')).unsupported, /don't place calls/);
  for (const q of ['add opinion', 'add email', 'please add my birthday', 'add cleaning', 'on my to do list, add dishes']) {
    assert.ok(!(await r(q)).steps?.some((s) => s.action === 'members.add'), q);
  }
  assert.deepEqual((await r("what's on my to do list today")).steps?.map((s) => s.action), ['insights.today']);
});

/* ─────────── the owner's own Jarvis-mode session, 2026-12-13 ─────────── */
// Every sentence below was said to Jarvis by the gym owner, by voice. Each
// went wrong: the words of a message dropped for a stock reminder, "write
// yourself" taken as the message, a call-off ignored, a workout template
// not understood, a colour lost. The fixes are tested on the sentences as said.

test('planner: the owner\'s own session -- dictated words kept, a call-off honoured, a template, both colours', async () => {
  const read = (text) => plan(text, { cfg: { llmProvider: 'none' }, env, portal: { permissions: ALL_PERMISSIONS }, context: {} });
  const one = async (text) => { const r = await read(text); assert.equal(r.steps?.length, 1, `${text}: ${JSON.stringify(r)}`); return r.steps[0]; };

  // the words after "that" / "ki" are the message, as said -- Hinglish included
  let st = await one('send a message to Rahul that we are blocking in membership Kyunki uska subscription khatam hone wala hai');
  assert.equal(st.action, 'messages.remind');
  assert.deepEqual(st.params.members, { names: ['Rahul'] });
  assert.equal(st.params.text, 'We are blocking in membership Kyunki uska subscription khatam hone wala hai');
  assert.ok(!st.params.kind, 'the words, not a stock renewal reminder');
  st = await one('Rahul ko ek message bhejo ki Ham uski membership block kar rahe hain Kyunki uska substan khatm hone wala hai');
  assert.deepEqual(st.params.members, { names: ['rahul'] });
  assert.match(st.params.text, /^Ham uski membership block kar rahe hain kyunki uska substan khatm hone wala hai$/);
  st = await one('priya ko message bhej do ki uski fees baaki hai');
  assert.equal(st.params.text, 'Uski fees baaki hai', 'no Hindi word inside the message is rewritten');
  // "Rahul ki membership" is his membership, not the start of a message
  assert.equal((await import('../src/services/jarvis/parser.js')).customText('send a message to Rahul ki membership khatam ho rahi hai'), null);

  // a message with no words: Jarvis will ask for them
  for (const text of ['send Rahul message', 'send a message to Rahul', 'message priya']) {
    st = await one(text);
    assert.equal(st.action, 'messages.remind', text);
    assert.equal(st.params.ownWords, true, text);
  }
  assert.ok(!(await one('remind rahul')).params.ownWords, 'a reminder has its own words');
  assert.ok(!(await one('send rahul a payment reminder')).params.ownWords);

  // a call-off at the end, and "no no don't don't send" with nothing waiting
  for (const text of ["send a message to Kiran about there membership don't don't do it cancel it", "renew rahul for 3 months, no wait, don't do it", 'freeze priya forget it']) {
    const r = await read(text);
    assert.ok(!r.steps?.length, text);
    assert.match(r.noted, /dropped that/, text);
  }
  assert.equal((await one("message rahul saying don't do it")).params.text, "don't do it", 'words that say "don\'t do it" are still the message');
  assert.equal((await read("no no don't don't send")).noted, 'Okay.');
  assert.match((await read('do one thing')).noted, /go ahead/);
  assert.match((await read('ok jarvis do one thing')).noted, /go ahead/);

  // a workout template, read whole however many "and"s it has
  st = await one('okay so make a template of a work out name the template as legs c and add front Scott hip abduction leg press and leg extension in it');
  assert.equal(st.action, 'workouts.create_template');
  assert.equal(st.params.name, 'legs c');
  assert.equal(st.params.exercises, 'front Scott hip abduction leg press and leg extension');
  st = await one('create a push day template with bench press, shoulder press and dips 4 sets of 12');
  assert.deepEqual([st.params.name, st.params.sets, st.params.reps], ['push day', 4, '12']);
  for (const text of ['make a workout template', 'can you make a template']) assert.equal((await one(text)).action, 'workouts.create_template', text);
  for (const text of ['how do I make a template', 'show me the message templates', 'create a whatsapp template for renewals']) {
    assert.ok(!(await read(text)).steps?.some((x) => x.action === 'workouts.create_template'), text);
  }

  // both colours, wherever the owner says the page is
  st = await one('change the theme of the app to black and yellow in branding in settings');
  assert.deepEqual(st.params.colours, ['#111111', '#FACC15']);
});

test('exercises as said: speech without commas, sound-alikes, the library\'s aliases, and never a guess between several', async () => {
  const { matchExercises, indexLibrary, soundKey } = await import('../src/services/jarvis/exercises.js');
  const names = ['Front Squat', 'Back Squat', 'Box Squat', 'Hip Abduction Machine', 'Cable Hip Abduction', 'Leg Press', 'Calf Press on Leg Press', 'Leg Extension', 'Lat Pulldown', 'Seated Cable Row', 'Push-up', 'Bench Dip', 'Chest Dip', 'Front Raise', 'Hip Thrust', 'Barbell Hip Thrust'];
  const rows = names.map((name, i) => ({ id: `ex${i}`, name }));
  const lib = indexLibrary(rows, [{ exercise_id: 'ex1', alias: 'squats' }, { exercise_id: 'ex10', alias: 'pushup' }, { exercise_id: 'ex15', alias: 'hip thrust' }]);
  const said = (text) => matchExercises(text, lib).map((x) => (x.matched ? x.name : `${x.name}?`));
  assert.equal(soundKey('scott'), soundKey('squat'));
  assert.deepEqual(said('front Scott hip abduction leg press and leg extension'), ['Front Squat', 'Hip Abduction Machine', 'Leg Press', 'Leg Extension']);
  assert.deepEqual(said('lat pull down seated row'), ['Lat Pulldown', 'Seated Cable Row']);
  assert.deepEqual(said('squats pushups dips'), ['Back Squat', 'Push-up', 'Dips?'], 'dips: bench or chest? kept as said');
  assert.deepEqual(said('hip thrust'), ['Hip Thrust'], 'the exercise called exactly that');
  assert.deepEqual(said('zercher squat and leg press'), ['Zercher Squat?', 'Leg Press'], 'not in the library: kept by name, never another squat');
});

test('chat: the owner\'s words go as said, "write yourself" is never the message, a template is made and undone', async (t) => {
  const w = await world(t);
  const rahul = await member(w, 'A', { name: 'Rahul Sharma', plan: 'monthly' });
  const bodies = async () => (await w.db.q('SELECT body FROM messages WHERE client_id = ?', [rahul.memberId])).map((x) => x.body);

  // dictated words: read back before anything is sent, then sent exactly
  let r = await w.say('A', 'send a message to Rahul Sharma that we are closed on Sunday for maintenance', { fresh: true });
  assert.ok(r.pending, JSON.stringify(r.items));
  assert.match(r.items[0].text, /“We are closed on Sunday for maintenance”/);
  assert.equal((await w.confirm('A', r.pending.runId)).status, 200);
  assert.deepEqual(await bodies(), ['We are closed on Sunday for maintenance']);

  // no words: Jarvis asks; "write yourself" -> what about? -> it writes one
  r = await w.say('A', 'send Rahul Sharma message', { fresh: true });
  assert.ok(r.ask && !r.pending, JSON.stringify(r.items));
  assert.match(r.items[0].text, /What should the message to Rahul say/);
  r = await w.say('A', 'write yourself');
  assert.match(r.items[0].text, /what's it about/i);
  r = await w.say('A', 'why he is not coming to the gym');
  assert.ok(r.pending, JSON.stringify(r.items));
  assert.match(r.items[0].text, /Here's what I wrote to Rahul Sharma: “Hi Rahul, we haven't seen you/);
  assert.doesNotMatch(JSON.stringify(r.pending), /write yourself/);
  assert.equal((await w.confirm('A', r.pending.runId, 'cancel')).status, 200);

  // the same in one go, as the owner said it
  r = await w.say('A', 'send a message to Rahul Sharma about why he is not coming to gym', { fresh: true });
  assert.match(r.items[0].text, /What should the message about why he is not coming to gym say/);
  r = await w.say('A', 'khud likh do');
  assert.ok(r.pending, JSON.stringify(r.items));
  assert.equal((await w.confirm('A', r.pending.runId)).status, 200);
  const sent = (await bodies()).pop();
  assert.match(sent, /^Hi Rahul, we haven't seen you at the gym/);
  assert.doesNotMatch(sent, /khud|write/i);
  // a subject Jarvis can't write honestly: it asks for the words
  r = await w.say('A', 'send a message to Rahul Sharma about the new batch timings', { fresh: true });
  r = await w.say('A', 'you write it');
  assert.ok(!r.pending && r.ask, JSON.stringify(r.items));
  assert.match(r.items[0].text, /What should the message about the new batch timings say/);

  // a workout template: asked for its name, then told the whole thing again
  for (const [id, name] of [['ex_fs', 'Front Squat'], ['ex_ham', 'Hip Abduction Machine'], ['ex_lp', 'Leg Press'], ['ex_le', 'Leg Extension'], ['ex_fr', 'Front Raise']]) {
    await w.db.run("INSERT INTO exercise_library (id, org_id, name, primary_muscle, equipment, is_global) VALUES (?, NULL, ?, 'quads', 'machine', 1)", [id, name]);
  }
  r = await w.say('A', 'make a workout templates', { fresh: true });
  assert.match(r.items[0].text, /What should the workout template be called/);
  r = await w.say('A', 'okay so make a template of a work out name the template as legs c and add front Scott hip abduction leg press and leg extension in it');
  assert.ok(r.pending, JSON.stringify(r.items));
  assert.match(r.items[0].text, /Make the workout template Legs C with Front Squat, Hip Abduction Machine, Leg Press and Leg Extension/);
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM workout_templates'), 0, 'nothing before the yes');
  const c = await w.confirm('A', r.pending.runId);
  assert.equal(c.status, 200, JSON.stringify(c.body));
  const tpl = await w.db.q1("SELECT * FROM workout_templates WHERE org_id = 'A' AND name = 'Legs C'");
  assert.ok(tpl, 'the template is saved');
  assert.equal(tpl.type, 'legs');
  assert.deepEqual((await w.db.q('SELECT exercise_id, sets, reps FROM workout_exercises WHERE template_id = ? ORDER BY position', [tpl.id])).map((x) => [x.exercise_id, Number(x.sets), x.reps]),
    [['ex_fs', 3, '10'], ['ex_ham', 3, '10'], ['ex_lp', 3, '10'], ['ex_le', 3, '10']]);
  const u = await w.call('POST', `/jarvis/undo/${c.body.reply.items[0].undo.auditId}`, { token: owner('A') });
  assert.equal(u.status, 200, JSON.stringify(u.body));
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM workout_templates'), 0, 'undo deletes it');
  assert.equal(await count(w.db, 'SELECT COUNT(*) AS n FROM workout_exercises WHERE template_id = ?', [tpl.id]), 0);
});

test('planner: the desk said plainly -- arrivals, a payment before the name, a lead\'s news, two requests in one breath', async () => {
  const read = (text) => plan(text, { cfg: { llmProvider: 'none' }, env, portal: { permissions: ALL_PERMISSIONS }, context: {} });
  const acts = async (text) => ((await read(text)).steps || []).map((s) => s.action).join('>');
  // (params as JSON would carry them: a key left undefined is no key)
  const one = async (text) => { const r = await read(text); assert.equal(r.steps?.length, 1, `${text}: ${JSON.stringify(r)}`); return JSON.parse(JSON.stringify(r.steps[0])); };

  // an arrival is a check-in; a question about one is not
  for (const text of ['amit is here', 'jarvis amit is here', 'rahul has arrived, mark his attendance', 'put attendance of Anjali', "mark Anjali's attendance", 'Amit aa gaya hai attendance laga do', 'Anjali ki attendance laga do']) {
    const st = await one(text);
    assert.equal(st.action, 'attendance.check_in', text);
    assert.match(st.params.member.name, /^(amit|rahul|anjali)$/i, text);
  }
  for (const text of ['is rahul here', 'who is here', 'rahul aaya tha kya']) assert.notEqual(await acts(text), 'attendance.check_in', text);

  // a payment said before the name: Jarvis asks who paid, never lists payments
  assert.deepEqual((await one('record a payment')).params, {});
  assert.deepEqual((await one('someone paid 1000 cash')).params, { amount: 1000, method: 'cash' });
  assert.equal((await one('someone paid 1000 cash')).action, 'payments.record');
  // "everyone who hasnt paid" asks who owes: no payment from "everyone who hasnt"
  for (const text of ['everyone who hasnt paid', 'who hasnt paid']) assert.equal(await acts(text), 'payments.pending', text);

  // trainers
  assert.deepEqual((await one('Priya will train with Sonal from tomorrow')).params, { member: { name: 'Priya' }, trainer: { name: 'Sonal' } });
  for (const text of ['who is training under Sonal', 'how many people does Raj handle']) assert.equal((await one(text)).action, 'members.by_trainer', text);

  // enquiries: a number makes a new one; news moves one on
  assert.deepEqual((await one('lead nikhil 9765432109 weight loss')).params, { name: 'nikhil', phone: '9765432109', interest: 'weight loss' });
  assert.equal((await one('one enquiry came, name is Suresh, number 9988001122')).params.name, 'Suresh');
  assert.deepEqual((await one('Tanya came for a trial today')).params, { lead: 'Tanya', stage: 'TRIAL' });
  assert.deepEqual((await one("Kavya isn't interested anymore mark her lost")).params, { lead: 'Kavya', stage: 'LOST', reason: 'not interested' });
  const shreya = await one("I spoke to Shreya she'll come for a trial on monday");
  assert.deepEqual([shreya.params.lead, shreya.params.stage, shreya.params.followUp], ['Shreya', 'TRIAL', '2026-12-14'], 'env.today is Friday 2026-12-11');
  assert.ok(!(await read('rahul is not interested in renewing')).steps?.some((s) => s.action === 'leads.update'), 'a member, not an enquiry');
  assert.equal((await one('which leads did we lose')).params.stage, 'LOST');
  assert.equal((await one('who enquired this week')).action, 'leads.list');

  // one member's facts, said the way people say them
  assert.deepEqual((await one('what is the expiry date of Rohit')).params, { member: { name: 'Rohit' }, focus: 'end' });
  assert.deepEqual((await one('karan last came when')).params, { member: { name: 'karan' }, focus: 'last_visit' });
  assert.deepEqual((await one("spelling of Karan's name is wrong it should be Karan Malhotra")).params, { member: { name: 'Karan' }, field: 'name', value: 'Karan Malhotra' });
  assert.equal((await one('go through the renewals with me')).action, 'workflows.renewal_desk');

  // Hinglish
  assert.equal(await acts('koi message aaya kya'), 'messages.unread', 'a question, never a reminder');
  assert.equal(await acts('jinke paise baaki hai sabko yaad dilao'), 'payments.pending>messages.remind');
  assert.equal(await acts('kitne leads join hue'), 'insights.lead_funnel');
  assert.equal((await one('saare leads dikhao')).params.stage, 'ALL');
  assert.equal(await acts('kitne plans hai aur unka price kya hai'), 'plans.list', 'the data, not how the page works');
  assert.equal((await read('plans kya hai')).talk, 'guide', '"what is Plans" is still the guide');
  assert.equal((await one('Pooja ne kitna pay kiya hai ab tak')).params.focus, 'paid');
  assert.equal((await read('gym mein zyada log kaise laaye')).talk, 'advice');

  // two requests in one breath: the second acts on the member just named
  assert.equal(await acts('check in Neha and note that she hurt her back'), 'attendance.check_in>members.note');
  assert.equal(await acts('renew Rahul for 3 months cash and let him know on whatsapp'), 'memberships.renew>messages.whatsapp');
  const thanks = (await read('Karan paid 2000 by upi send him a thank you on whatsapp')).steps;
  assert.deepEqual(thanks.map((s) => s.action), ['payments.record', 'messages.whatsapp']);
  assert.equal(thanks[1].params.text, 'Thank you!');
  const told = (await read('renew rahul and let him know')).steps;
  assert.deepEqual([told[1].action, told[1].params.ownWords], ['messages.remind', true], 'Jarvis asks what to tell him');
  assert.equal((await one('send her a thank you')).params.text, 'Thank you!', '"a thank you" is what to send, not a polite ending');
  assert.ok(!(await one('remind rahul, thanks')).params.text, '"thanks" at the end is still just polite');
});

/* The second conversation round (our own sentences, written for it): the
   owner changes a waiting card by voice, asks a question while it waits,
   says "undo that", "and Neha too", "what did you just do", and answers a
   different question than the one asked. The words come from the owner's
   newest session (2026-12-13) and from practice conversations. */
import { amendStep } from '../src/services/jarvis/amend.js';

test('a change to a waiting card: only the thing named changes, and only when it is a change', () => {
  const renew = { action: 'memberships.renew', params: { member: { name: 'Rahul Sharma' }, plan: { months: 3 }, method: 'cash', amount: null } };
  const assign = { action: 'trainers.assign', params: { member: { name: 'rahul' }, trainer: { name: 'vikram' } } };
  const freeze = { action: 'memberships.freeze', params: { member: { name: 'rahul' }, reason: null } };
  const tpl = { action: 'workouts.create_template', params: { name: 'Push Day', exercises: 'bench press and dips' } };
  const pay = { action: 'payments.record', params: { member: { name: 'Amit' }, amount: 1200, method: 'upi' } };
  const msg = { action: 'messages.remind', params: { members: { names: ['Rahul'] }, kind: null, text: 'come tomorrow at 6' } };
  const ch = (text, step) => { const r = amendStep(text, step, env); return r && JSON.parse(JSON.stringify(r)); };

  assert.deepEqual(ch('actually make it 6 months', renew).params.plan, { months: 6 });
  assert.deepEqual(ch('oh sorry it was 6 months', renew).changed, ['the plan to 6 months']);
  assert.equal(ch('6 months', renew).params.plan.months, 6, 'a bare value counts when it is all that was said');
  assert.equal(ch('nahi 3 mahine', { ...renew, params: { ...renew.params, plan: { months: 1 } } }).params.plan.months, 3, 'in Hinglish too');
  assert.equal(ch('no no he paid by upi', renew).params.method, 'upi');
  assert.equal(ch('cash not upi', pay).params.method, 'cash', 'the method meant, not the one ruled out');
  assert.equal(ch('make it 1500', pay).params.amount, 1500);
  assert.deepEqual(ch('no, Priya', renew).params.member, { name: 'Priya' });
  assert.deepEqual(ch('no not rahul, priya', freeze).params.member, { name: 'Priya' });
  assert.deepEqual(ch('no not him, priya', freeze).params.member, { name: 'Priya' });
  assert.deepEqual(ch('nahi, priya ko', freeze).params.member, { name: 'Priya' }, 'the Hindi "ko" is not part of the name');
  assert.deepEqual(ch('no, neha', assign).params, { member: { name: 'rahul' }, trainer: { name: 'Neha' } }, '"assign Rahul to Vikram": the trainer was named last');
  assert.deepEqual(ch('not rahul, priya', assign).params.member, { name: 'Priya' }, 'the slot holding the name ruled out');
  assert.equal(ch('call it Push A instead', tpl).params.name, 'Push A');
  assert.equal(ch('change the message to come at 7 instead', msg).params.text, 'come at 7');
  const both = ch('no, renew priya for 6 months instead', renew);
  assert.deepEqual([both.params.member.name, both.params.plan.months], ['priya', 6]);
  assert.ok(ch('no, the quarterly plan', renew).same, 'already so: nothing to change');
  // not a change: a question, a new request, a no, a bare name
  for (const text of ['how many members are active', 'show pending payments', 'actually show me pending payments', 'actually check in rahul', 'okay', 'priya', 'no thanks', 'not now', 'no wait', 'renew him for a year']) {
    assert.equal(ch(text, renew), null, text);
  }
});

test('planner: "tell X that…" is a message, an offer in it is not a discount, and the reason is kept', async () => {
  const read = (text) => plan(text, { cfg: { llmProvider: 'none' }, env, portal: { permissions: ALL_PERMISSIONS }, context: {} });
  const one = async (text) => { const r = await read(text); return JSON.parse(JSON.stringify((r.steps || []).at(-1) || null)); };
  for (const [text, words] of [['tell rahul that the gym is closed tomorrow', 'the gym is closed tomorrow'], ['tell everyone the gym is closed tomorrow', 'the gym is closed tomorrow'],
    ['let priya know her trainer is on leave', 'her trainer is on leave'], ['message him to come at 6', 'come at 6'], ['tell rahul we have 15 percent off on annual plans this week', 'we have 15 percent off on annual plans this week'],
    ['inform everyone gym will open at 7 tomorrow', 'gym will open at 7 tomorrow'], ['message all of them that we have a renewal offer of 10 percent off', 'We have a renewal offer of 10 percent off']]) {
    const st = await one(text);
    assert.equal(st?.action, 'messages.remind', `${text}: ${JSON.stringify(st)}`);
    assert.equal(st.params.text, words, text);
  }
  assert.equal((await one('tell rahul that his plan ends friday')).params.kind, 'renewal', 'Jarvis writes it, with the date');
  assert.equal((await one('tell rahul to pay his dues')).params.kind, 'payment');
  assert.equal((await one('message Rahul about his membership expiry')).params.kind, 'renewal', '"expiry" is a renewal');
  assert.equal((await one('send a message to Kiran about there membership')).params.topic, 'their membership');
  assert.ok((await read('give rahul a 10 percent discount')).unsupported, 'a discount itself is still not something Jarvis does');
  assert.equal((await one('change the gym timings to 6 am to 10 pm')).action, 'settings.hours');
  assert.equal((await one('deactivate kabir he moved to another city')).params.reason, 'he moved to another city');
  assert.equal((await one('freeze rahul he is travelling for a month')).params.reason, 'he is travelling for a month');
  assert.equal((await one('add a note to amit: shoulder pain, light weights only')).params.text, 'shoulder pain, light weights only', '"light" in a note is not the lights at home');
  assert.deepEqual((await one('usko 3 mahine ke liye renew kar do')).params.member, { ref: true });
  assert.deepEqual((await one('isko check in kar do')).params.member, { ref: true });
  // called off at the end, however it's said
  for (const text of ["message Rahul about his membership expiry okay wait wait don't wait", "renew rahul wait no don't"]) assert.ok((await read(text)).noted, text);
});

test('replies: "I said don\'t do it" is a no, "wait wait" is a wait', async () => {
  const { confirmReply } = await import('../src/services/jarvis/replies.js');
  for (const t of ["no don't wait", "I said don't do it", "wait don't", "don't send it", "I told you don't send it", 'no wait cancel it', 'stop']) assert.equal(confirmReply(t), 'no', t);
  for (const t of ['wait wait', 'no wait', 'okay wait', 'hold on']) assert.equal(confirmReply(t), 'wait', t);
  for (const t of ['yes do it', 'yes please do it', 'go ahead']) assert.equal(confirmReply(t), 'yes', t);
  assert.equal(confirmReply('no no, go ahead'), null, 'both at once: asked again');
});

test('chat: change a waiting card by voice, ask while it waits, undo, "and Neha too", what was done', async (t) => {
  const w = await world(t);
  const rahul = await member(w, 'A', { name: 'Rahul Sharma', plan: 'monthly' });
  await member(w, 'A', { name: 'Priya Nair' });
  await member(w, 'A', { name: 'Neha Kapoor' });
  const freezes = async () => count(w.db, "SELECT COUNT(*) AS n FROM subscriptions WHERE lifecycle_status = 'PAUSED'");

  // a renewal changed by voice: the new card shows the new plan; the old one is gone
  let r = await w.say('A', 'renew Rahul Sharma for 1 month paid cash', { fresh: true });
  assert.ok(r.pending, JSON.stringify(r.items));
  const old = r.pending.runId;
  r = await w.say('A', 'actually make it a year');
  assert.ok(r.pending && r.pending.runId !== old, JSON.stringify(r.items));
  assert.match(r.text, /I changed the plan to 1 year/);
  assert.match(JSON.stringify(r.pending.preview), /Annual/);
  assert.equal((await w.confirm('A', old)).status, 409, 'the old card can no longer be confirmed');
  // a question while it waits: answered, and the card still waits
  r = await w.say('A', 'how many members are active');
  assert.equal(r.items[0].actionId, 'members.count');
  assert.match(r.text, /still waiting -- say yes or no/);
  assert.ok(r.pending);
  r = await w.say('A', 'yes');
  assert.equal(r.items[0].status, 'ok', JSON.stringify(r.items));
  assert.match(r.items[0].text, /Renewed Rahul Sharma on Annual/);
  r = await w.say('A', 'what did you just do');
  assert.match(r.text, /^Just now: Renewed Rahul Sharma on Annual/);

  // the wrong member, put right before anything changed
  r = await w.say('A', 'freeze rahul for a week', { fresh: true });
  assert.ok(r.pending);
  r = await w.say('A', 'no not rahul, priya');
  assert.match(r.text, /I changed the member to Priya/);
  assert.match(r.items[0].text, /Freeze Priya Nair/);
  assert.equal(await freezes(), 0, 'nothing frozen before the yes');
  r = await w.say('A', 'yes');
  assert.equal(await freezes(), 1);
  r = await w.say('A', 'undo that');
  assert.match(r.text, /Say "unfreeze Priya" to reverse it/, 'a freeze is reversed by unfreezing, and Jarvis says so');

  // a check-in, then "and Neha too", then undone by voice
  r = await w.say('A', 'check in Priya', { fresh: true });
  assert.equal(r.items[0].status, 'ok');
  r = await w.say('A', 'and Neha too');
  assert.match(r.items[0].text, /Checked in Neha Kapoor/);
  const visits = () => count(w.db, 'SELECT COUNT(*) AS n FROM attendance WHERE present = 1');
  const before = await visits();
  r = await w.say('A', 'undo that');
  assert.equal(r.items[0].actionId, 'attendance.check_in.undo', JSON.stringify(r.items));
  assert.equal(await visits(), before - 1, "Neha's check-in is removed");
  r = await w.say('A', 'undo that');
  assert.doesNotMatch(r.text, /check-in is removed/, 'one undo per change');

  // asked how it was paid, told the length: kept, and asked again with the new price
  r = await w.say('A', 'renew Neha Kapoor', { fresh: true });
  assert.match(r.items[0].text, /How did Neha pay the ₹3,000/);
  r = await w.say('A', '1 year');
  assert.match(r.text, /Got it: 1 year/);
  assert.match(r.items[0].text, /How did Neha pay the ₹10,000/);
  r = await w.say('A', 'cash');
  assert.ok(r.pending, JSON.stringify(r.items));
  assert.match(JSON.stringify(r.pending.preview), /Annual/);
  assert.equal((await w.confirm('A', r.pending.runId, 'cancel')).status, 200);

  // "yes" is not the reason; "make it…" with nothing waiting says so
  r = await w.say('A', 'deactivate Neha', { fresh: true });
  assert.match(r.items[0].text, /Why are you deactivating Neha/);
  r = await w.say('A', 'yes');
  assert.ok(!r.pending, 'no card with "yes" as the reason');
  r = await w.say('A', 'make it 6 months', { fresh: true });
  assert.match(r.text, /Nothing is waiting for a change right now/);
  assert.ok(rahul.memberId);
});

test('planner: "the second one" off the last list, "remind her" after her dues, "I meant", "make it 1500", several check-ins', async () => {
  const cfg = { llmProvider: 'rules' };
  const owing = { lastList: { label: '2 members owe ₹2,400', items: [{ id: 'm1', name: 'Amit Verma' }, { id: 'm2', name: 'Sneha Iyer' }], at: Date.now() }, lastRef: 'list' };
  // a place on the list: that member, by id, and a reminder off "who owes" is about the payment
  let r = await plan('send a reminder to the second one', { cfg, env, context: owing });
  assert.deepEqual(r.steps[0].params.members.ids, [{ id: 'm2', name: 'Sneha Iyer' }]);
  assert.equal(r.steps[0].params.kind, 'payment');
  r = await plan('pehle wale ko yaad dila do', { cfg, env, context: owing });
  assert.deepEqual(r.steps[0].params.members.ids, [{ id: 'm1', name: 'Amit Verma' }]);
  r = await plan('renew the fifth one', { cfg, env, context: owing });
  assert.match(r.noted, /only 2: Amit Verma and Sneha Iyer/);
  assert.ok(!r.steps?.length);
  // "remind her" right after "does Sneha owe anything?"
  const dues = { lastIntent: { action: 'members.profile', params: { member: { name: 'sneha' }, focus: 'dues' }, at: Date.now() }, lastMember: { id: 'm2', name: 'Sneha Iyer' }, lastRef: 'member' };
  r = await plan('remind her', { cfg, env, context: dues });
  assert.equal(r.steps[0].params.kind, 'payment');
  r = await plan('remind her', { cfg, env, context: {} });
  assert.equal(r.steps[0].params.kind, null, 'nothing said about dues: no kind is made up');
  // "no, I meant Amith": the last request again, for the one meant -- a change on a card
  const heard = { lastHeard: { text: 'check in kabir', at: Date.now() } };
  r = await plan('no I meant amit', { cfg, env, context: heard });
  assert.deepEqual(r.steps, [{ action: 'attendance.check_in', params: { member: { name: 'amit' } }, guessed: true }]);
  r = await plan('no I meant quarterly', { cfg, env, context: heard });
  assert.notEqual(r.steps?.[0]?.params?.member?.name, 'quarterly', 'a plan word is not a member');
  r = await plan('no I meant sneha', { cfg, env, context: { lastHeard: { text: 'how much does amit owe', at: Date.now() } } });
  assert.deepEqual(r.steps, [{ action: 'members.profile', params: { member: { name: 'sneha' }, focus: 'dues' }, guessed: undefined }]);
  // "make it 1500" right after asking about the monthly plan's price
  const plans = { lastIntent: { action: 'plans.list', params: {}, at: Date.now() }, lastHeard: { text: "what's the price of the monthly plan", at: Date.now() } };
  r = await plan('make it 1500', { cfg, env, context: plans });
  assert.deepEqual(r.steps, [{ action: 'plans.set_price', params: { plan: { name: 'monthly' }, amount: 1500 }, guessed: true }]);
  r = await plan('make it 1500', { cfg, env, context: {} });
  assert.ok(!r.steps?.some((s) => s.action === 'plans.set_price'), 'no plan asked about: not a plan price');
  // "he'll come for a trial tomorrow" right after adding Sanjay
  r = await plan('he will come for a trial tomorrow', { cfg, env, context: { lastLead: { name: 'Sanjay', at: Date.now() }, lastAction: 'leads.add' } });
  assert.deepEqual(r.steps.map((s) => [s.action, s.params.lead, s.params.stage, s.params.followUp]), [['leads.update', 'Sanjay', 'TRIAL', '2026-12-12']]);
  // the parser alone
  const one = (s) => parse(s, env).steps || [];
  assert.deepEqual(one('check in amit, neha and priya').map((s) => s.params.member.name), ['amit', 'neha', 'priya']);
  assert.equal(one('check in the morning batch').length, 0, 'a batch is not three members');
  assert.deepEqual(one('ok record it cash')[0], { action: 'payments.record', params: { member: { ref: true }, amount: null, method: 'cash' } });
  assert.deepEqual(one('how many days are left for rahul')[0], { action: 'members.profile', params: { member: { name: 'rahul' }, focus: 'end' } });
  assert.deepEqual(one('show me his payments')[0], { action: 'members.profile', params: { member: { ref: true }, focus: 'paid' } });
  assert.equal(one('show all payments')[0].action, 'payments.list');
  assert.deepEqual(one('how much does she owe')[0], { action: 'members.profile', params: { member: { ref: true }, focus: 'dues' } });
  assert.equal(one('how much do they owe')[0].action, 'payments.pending', '"they" after a list is the list');
  assert.match(String(parse('tell the trainers we have a meeting at 5', env).unsupported), /message members, not staff/);
  const fz = one('freeze priya from monday for two weeks')[0];
  assert.equal(fz.params.later, true);
  assert.equal(fz.params.span, 'two weeks');
  assert.equal(one('freeze priya for 2 weeks, she is travelling')[0].params.later, undefined);
});

test('chat: several check-ins, a question kept across a read, "I meant", "is it done?", a freeze from a later day', async (t) => {
  const w = await world(t);
  await member(w, 'A', { name: 'Rahul Sharma', plan: 'monthly' });
  await member(w, 'A', { name: 'Priya Nair' });
  await member(w, 'A', { name: 'Neha Kapoor' });
  await member(w, 'A', { name: 'Kabir Mehta' });
  await member(w, 'A', { name: 'Amit Verma' });
  const visits = () => count(w.db, 'SELECT COUNT(*) AS n FROM attendance WHERE present = 1');

  let r = await w.say('A', 'check in Priya Nair, Neha Kapoor and Rahul Sharma', { fresh: true });
  assert.deepEqual(r.items.map((i) => i.status), ['ok', 'ok', 'ok'], JSON.stringify(r.items));
  assert.equal(await visits(), 3);

  // asked how it was paid, the owner checks the plans first: answered, and asked again
  r = await w.say('A', 'renew Rahul Sharma', { fresh: true });
  assert.match(r.items[0].text, /How did Rahul pay the ₹1,200/);
  r = await w.say('A', 'what plans do we have');
  assert.equal(r.items[0].actionId, 'plans.list');
  assert.match(r.text, /Back to renew a membership: How did Rahul pay/);
  r = await w.say('A', 'quarterly');
  assert.match(r.items[0].text, /How did Rahul pay the ₹3,000/);
  r = await w.say('A', 'cash');
  assert.ok(r.pending, JSON.stringify(r.items));
  assert.match(JSON.stringify(r.pending.preview), /Quarterly/);
  // ...and a new change sets a half-asked one aside, and says so
  r = await w.say('A', 'renew Rahul Sharma', { fresh: true });
  r = await w.say('A', 'who owes money');
  r = await w.say('A', 'check in Kabir Mehta');
  assert.match(r.text, /I've left renew a membership for now -- nothing was changed/);

  // the wrong member checked in: the one meant goes on a card, and the earlier one is named
  r = await w.say('A', 'check in Amit Verma', { fresh: true });
  const v = await visits();
  r = await w.say('A', 'no I meant Priya Nair');
  assert.ok(r.pending, JSON.stringify(r.items));
  assert.match(r.text, /The earlier one for Amit Verma still stands -- say "undo that" if it was wrong/);
  assert.equal(await visits(), v, 'nothing more checked in before the yes');
  r = await w.say('A', 'is it done?');
  assert.match(r.text, /Not yet -- nothing has changed/);
  assert.ok(r.pending, 'the card still waits');
  r = await w.say('A', 'no');
  r = await w.say('A', 'is it done?');
  assert.match(r.text, /^Yes, it.s done: checked in Amit Verma/);

  // "undo that" with nothing changed: said plainly (not "nothing I learned")
  r = await w.say('A', 'undo that', { fresh: true });
  assert.match(r.text, /There's nothing to undo -- I haven't changed anything in this chat/);

  // "from Monday" can't be done: said, nothing frozen
  r = await w.say('A', 'freeze Neha Kapoor from monday', { fresh: true });
  assert.match(r.text, /only freeze a membership from today/);
  assert.equal(await count(w.db, "SELECT COUNT(*) AS n FROM subscriptions WHERE lifecycle_status = 'PAUSED'"), 0);

  // an enquiry, then "he'll come for a trial tomorrow"
  r = await w.say('A', 'add a lead Sanjay 9876501234 interested in weight loss', { fresh: true });
  assert.equal(r.items[0].status, 'ok', JSON.stringify(r.items));
  r = await w.say('A', 'he will come for a trial tomorrow');
  assert.equal(r.items[0].actionId, 'leads.update', JSON.stringify(r.items));
  assert.match(r.items[0].text, /Sanjay: marked on a trial/);
});

test('a stranger\'s words: what an owner says in their own way is the request it means, and a change from it always waits for Confirm', async () => {
  const r = async (q) => (await plan(q, { cfg: { llmProvider: 'none' }, env, portal: ownerPortal, context: {} })).steps || [];
  const one = async (q) => { const s = await r(q); return [s.map((x) => x.action).join('+'), s[0]?.params || {}, s[0]?.guessed === true]; };
  // look-ups said differently
  for (const [q, want] of [
    ["What's the number of active users in the gym?", 'members.count'],
    ['List all fresh faces in the gym', 'members.joined'],
    ["Give me the chase list — who's not paying, and how much they're behind?", 'payments.pending'],
    ['Mere gym mein koi bhi member ka payment delay hai?', 'payments.pending'],
    ['Tell me how many members left in the last 6 months', 'insights.retention'],
    ['Batao, 6 mahine mein kitne members ne nikal diye?', 'insights.retention'],
    ["What's the drop-off rate from lead to member?", 'insights.lead_funnel'],
    ['Kitne aadmi ne enquiry me se membership le li?', 'insights.lead_funnel'],
    ['Batao, ye month ke new members aur collections kya hain last month ke compare me?', 'finance.compare'],
    ["Check how much cash we've actually got vs what's still hanging", 'insights.collection'],
    ['Can you tell me all the things I can ask you for?', 'help.capabilities'],
    ["Give me the person with name part 'sai'", 'members.search'],
    ['Dekho koi member jiska naam mein \'shyam\' hai', 'members.search'],
    ["Show me who's got the most clients", 'trainers.list'],
    ['Aaj ka attendance kya hai?', 'attendance.today'],
  ]) assert.equal((await one(q))[0], want, q);
  // a member's details, asked in Hinglish: the first thing asked leads
  assert.deepEqual((await one('Kavya ka email aur phone de do')).slice(0, 2), ['members.profile', { member: { name: 'kavya' }, focus: 'email' }]);
  assert.equal((await one('Kamal ka emergency contact kya hai?'))[1].focus, 'emergency');
  assert.equal((await one('Ravi ke dues paid hai ya nahi?'))[1].focus, 'dues');
  // changes said differently: the right change, the right person, and always a Confirm
  for (const [q, want, who] of [
    ["Can you shut down Kavya's account? Keep the data, just don't let her show up", 'members.deactivate', 'Kavya'],
    ['Stop Meera from logging in — I need her out of the active list', 'members.deactivate', 'Meera'],
    ["Hey, can you bring back Ravi's access so he can log in again?", 'members.reactivate', 'Ravi'],
    ['Ravi ka membership freeze hai, use unblock karo', 'memberships.unfreeze', 'Ravi'],
    ['Help me revive the frozen plan for Aarav', 'memberships.unfreeze', 'Aarav'],
    ["Cancel Suman's gym pass — keep the payment log", 'memberships.cancel', 'Suman'],
    ['Arjun ke membership ko delete karo, refund nahi', 'memberships.cancel', 'Arjun'],
    ['Priya ka next membership sell karo, current end ke baad.', 'memberships.renew', 'Priya'],
    ["Quick, record Raj's ₹4,500 paid, print the slip", 'payments.record', 'Raj'],
  ]) {
    const [act, p, guessed] = await one(q);
    assert.equal(act, want, q);
    assert.equal(p.member?.name, who, q);
    assert.equal(guessed, true, `${q} waits for Confirm`);
  }
  // a new member with what they took; the invite goes with adding them anyway
  const [add, ap, ag] = await one('New guy in, name is Kavi, got the monthly package, cash paid — go ahead and mail that invite');
  assert.deepEqual([add, ap.name, ap.plan?.months, ap.method, ag], ['members.add', 'Kavi', 1, 'cash', true]);
  assert.equal((await one('Arjun ne join kiya, 6-month plan, UPI se paid, sign-in link bhej'))[1].plan?.months, 6);
  // an enquiry: the person and what they want, not "adding staff"
  const [lead, lp] = await one('add a lead Aman, wants a personal trainer');
  assert.deepEqual([lead, lp.name, lp.interest], ['leads.add', 'Aman', 'personal trainer']);
  assert.deepEqual((await one('Pooja ne Delhi se call ki thi, usne keh liya ki group class mein join karna chahti hai')).slice(0, 2).map((x) => (typeof x === 'string' ? x : x.name)), ['leads.add', 'Pooja']);
  // the gym's own settings
  assert.deepEqual((await one('Make it open from 6 AM to 11 PM, please'))[1], { open: '06:00', close: '23:00' });
  assert.deepEqual((await one('Website should be www.fitlifehub.in'))[1], { field: 'website', value: 'www.fitlifehub.in' });
  assert.equal((await one("Update the rule so a membership doesn't go live until all dues are cleared"))[1].policy, 'ON_FULL_PAYMENT');
  // ...and what stays as it was
  assert.equal((await one('who hasnt paid remind them'))[0], 'payments.pending+messages.remind');
  assert.equal((await one('New person arrived, name Arjun, number 9876543216, arjun.sharma@gmail.com, wants monthly plan'))[0], 'members.add');
  assert.equal((await one('okay so can u show me the monthly report for this month compared to last month'))[0], 'workflows.monthly_review');
  // other apps' requests and everyday questions stay outside the gym
  for (const q of ['remove apple from list', 'take item off list', 'where is denmark', 'is chocolate healthy']) assert.equal((await r(q)).length, 0, q);
});
