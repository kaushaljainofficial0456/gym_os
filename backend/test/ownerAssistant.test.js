// ============================================================
// OWNER ASSISTANT ("Ask Barbell") — services/assistant/ + routes/assistant.js
//
// What these hold, in order of how badly it would hurt to get wrong:
//
//  * The assistant and the dashboard AGREE. "Outstanding" here is the
//    same number gymPulse shows; an owner who sees two different totals
//    stops trusting both.
//  * Nothing crosses a gym boundary -- not in an answer, not in a send.
//  * The chat never sends. A reminder is a draft until the owner calls
//    /reminders, which re-checks every id and never double-sends a day.
//  * It works with NO AI provider (the default): the common questions,
//    in English and Hinglish, are answered by the deterministic router.
//  * When a model IS configured it only picks tools; a model outage
//    degrades to the instant answers, never to a 500.
//  * Honesty: a gym that records no visits is told so, instead of being
//    shown every member as "stopped coming".
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../src/config.js';
import { routeIntent, parseDaysAhead } from '../src/services/assistant/intentRouter.js';
import { runOwnerTool, periodRange } from '../src/services/assistant/ownerTools.js';
import { answerOwner } from '../src/services/assistant/ownerAssistant.js';
import { sendMemberReminders } from '../src/services/assistant/reminders.js';
import { gymPulse } from '../src/services/gymPulse.js';
import { callProviderWithTools } from '../src/services/intelligence/aiProvider.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const schema = fs.readFileSync(path.resolve(__dirname, '..', '..', 'database', 'schema.sql'), 'utf8');
const TZ = 'Asia/Kolkata';
const ts = '2026-01-01T00:00:00Z';

async function memDb() {
  const { DatabaseSync } = await import('node:sqlite');
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');
  raw.exec(schema);
  // Guarded-migration column (init-db.js), not in base schema.sql -- applied
  // the same way every other subscription-touching test file does.
  raw.exec(`ALTER TABLE subscriptions ADD COLUMN lifecycle_status TEXT CHECK (lifecycle_status IN ('PENDING_PAYMENT','ACTIVE','PAUSED','SUSPENDED','EXPIRED','CANCELLED','REFUND_PENDING','REFUNDED','TRANSFERRED'))`);
  const mk = () => ({
    driver: 'sqlite',
    async q(sql, p = []) { const st = raw.prepare(sql); return p.length ? st.all(...p) : st.all(); },
    async q1(sql, p = []) { const rows = await mk().q(sql, p); return rows[0] || null; },
    async run(sql, p = []) { const st = raw.prepare(sql); const r = p.length ? st.run(...p) : st.run(); return { changes: Number(r.changes) }; },
    raw,
  });
  return mk();
}

let n = 0;
const uid = (p) => `${p}${n += 1}`;
const todayIn = () => new Date().toLocaleDateString('en-CA', { timeZone: TZ });
const shift = (days) => new Date(Date.parse(`${todayIn()}T00:00:00Z`) + days * 86400000).toISOString().slice(0, 10);
const ctxFor = (orgId, extra = {}) => ({ orgId, userId: `owner_${orgId}`, tz: TZ, today: todayIn(), gymName: 'Iron House', ...extra });

async function gym(db, orgId) {
  await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?,?,?,?)', [orgId, `Gym ${orgId}`, orgId, ts]);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
                VALUES (?,?,?,'x','GYM_OWNER','Owner',1,?)`, [`owner_${orgId}`, orgId, `owner@${orgId}.in`, ts]);
  return orgId;
}

async function member(db, orgId, name, { phone = null, createdAt = ts } = {}) {
  const u = uid('u'); const c = uid('c');
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, phone, active, created_at)
                VALUES (?,?,?,'x','CLIENT',?,?,1,?)`, [u, orgId, `${u}@x.in`, name, phone, createdAt]);
  await db.run('INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?,?,?,?)', [c, u, orgId, createdAt]);
  return c;
}

async function sub(db, orgId, clientId, { end, start = '2026-01-01', amount = 2000, status = 'active', pay = 'paid', lifecycle = 'ACTIVE', plan = 'Monthly', settled }) {
  const s = uid('s');
  await db.run(
    `INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, start_date, end_date, renewal_date, status, payment_status, lifecycle_status)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`, [s, orgId, clientId, plan, amount, start, end, end, status, pay, lifecycle]);
  // Paid means the money is on record, as every real way of selling a
  // membership does -- dated long ago, outside every period tested here.
  if (settled ?? pay === 'paid') {
    await db.run(`INSERT INTO payments (id, org_id, client_id, subscription_id, amount, method, status, paid_at) VALUES (?,?,?,?,?,'cash','paid','2020-01-01T00:00:00Z')`,
      [uid('p'), orgId, clientId, s, amount]);
  }
  return s;
}

const pay = (db, orgId, clientId, amount, paidAt, method = 'cash') => db.run(
  `INSERT INTO payments (id, org_id, client_id, amount, method, status, paid_at) VALUES (?,?,?,?,?,'paid',?)`,
  [uid('p'), orgId, clientId, amount, method, paidAt]);

// ---------------------------------------------------------------- router

test('router: the questions owners actually ask, English and Hinglish', () => {
  const cases = [
    ['Who is due this week?', 'memberships_expiring', { days: 7 }],
    ['whose membership expires today', 'memberships_expiring', { days: 0 }],
    ['renewals in the next 10 days', 'memberships_expiring', { days: 10 }],
    ["Who hasn't paid?", 'dues_pending', {}],
    ['kiska fees baaki hai', 'dues_pending', {}],
    ['How much did we collect this month?', 'collections', { period: 'this_month' }],
    ['aaj kitna collection hua', 'collections', { period: 'today' }],
    ['is mahine ka hisaab', 'collections', { period: 'this_month' }],
    ['revenue last month', 'collections', { period: 'last_month' }],
    ['Who stopped coming?', 'inactive_members', {}],
    ['kaun nahi aa raha 3 weeks se', 'inactive_members', { days: 21 }],
    ["Who didn't renew last month?", 'lapsed_members', { days: 30 }],
    ['new members this month', 'new_joins', { period: 'this_month' }],
    ['who is drifting', 'at_risk_members', {}],
    ['how are my trainers doing', 'trainers_overview', {}],
    ["How's the gym today?", 'gym_today', {}],
    ['status of sanjay kumar', 'find_member', { query: 'sanjay kumar' }],
  ];
  for (const [text, tool, args] of cases) {
    const got = routeIntent(text, { today: '2026-10-29' });
    assert.ok(got, `"${text}" should route somewhere`);
    assert.equal(got.tool, tool, `"${text}" -> ${got.tool}, expected ${tool}`);
    assert.deepEqual(got.args, args, `"${text}" args`);
  }
  assert.equal(routeIntent('what is the meaning of life'), null, 'unknown questions fall through, never guessed');
});

test('router: "remind them" acts on the list on screen; a reminder is never routed as a question', () => {
  const last = { tool: 'dues_pending', args: {} };
  assert.deepEqual(routeIntent('remind them', { last }), { tool: 'propose_reminders', args: { group: 'dues' } });
  assert.deepEqual(routeIntent('Remind them', { last: { tool: 'memberships_expiring', args: { days: 14 } } }),
    { tool: 'propose_reminders', args: { group: 'expiring', days: 14 } });
  assert.deepEqual(routeIntent('send a reminder to everyone with pending fees'), { tool: 'propose_reminders', args: { group: 'dues' } });
  assert.deepEqual(routeIntent('remind sanjay to renew'), { tool: 'propose_reminders', args: { group: 'expiring', member_name: 'sanjay' } });
  assert.equal(parseDaysAhead('this month', '2026-10-29'), 2, 'this month = days left in the month');
});

// ---------------------------------------------------------------- tools

test('expiring: active memberships ending inside the window only', async () => {
  const db = await memDb();
  const o = await gym(db, 'o1');
  const soon = await member(db, o, 'Sanjay Kumar');
  const later = await member(db, o, 'Ananya Iyer');
  const gone = await member(db, o, 'Nikhil Varma');
  const cancelled = await member(db, o, 'Cancelled Person');
  await sub(db, o, soon, { end: shift(2) });
  await sub(db, o, later, { end: shift(10) });
  await sub(db, o, gone, { end: shift(-1) });
  await sub(db, o, cancelled, { end: shift(3), status: 'cancelled', lifecycle: 'CANCELLED' });

  const week = await runOwnerTool(db, ctxFor(o), 'memberships_expiring', { days: 7 });
  assert.deepEqual(week.items.map((i) => i.name), ['Sanjay Kumar']);
  assert.match(week.headline, /1 membership ends in the next 7 days — ₹2,000/);

  const fortnight = await runOwnerTool(db, ctxFor(o), 'memberships_expiring', { days: 14 });
  assert.equal(fortnight.items.length, 2);
  const silly = await runOwnerTool(db, ctxFor(o), 'memberships_expiring', { days: 99999 });
  assert.equal(silly.args.days, 90, 'a model passing nonsense gets clamped, not an unbounded query');
});

test('dues: the assistant reports the SAME outstanding total as the dashboard', async () => {
  const db = await memDb();
  const o = await gym(db, 'o1');
  const a = await member(db, o, 'A One'); const b = await member(db, o, 'B Two'); const c = await member(db, o, 'C Three');
  await sub(db, o, a, { end: shift(20), pay: 'pending', amount: 1500 });
  await sub(db, o, b, { end: shift(-5), pay: 'overdue', amount: 2500 });
  await sub(db, o, c, { end: shift(20), pay: 'paid', amount: 9999 });

  const dues = await runOwnerTool(db, ctxFor(o), 'dues_pending');
  const pulse = await gymPulse(db, o, { tz: TZ });
  assert.equal(dues.raw.reduce((s, r) => s + r.amount, 0), pulse.money.outstandingAmount);
  assert.equal(dues.items.length, pulse.money.outstandingCount);
  assert.equal(dues.items[0].name, 'B Two', 'overdue is listed before merely pending');
  assert.match(dues.headline, /2 members owe ₹4,000/);
});

test('lapsed: ended and not renewed; renewals and cancellations are not "lost"', async () => {
  const db = await memDb();
  const o = await gym(db, 'o1');
  const lost = await member(db, o, 'Lost Member');
  const renewed = await member(db, o, 'Renewed Member');
  const cancelled = await member(db, o, 'Cancelled Member');
  await sub(db, o, lost, { end: shift(-5) });
  await sub(db, o, renewed, { end: shift(-5) });
  await sub(db, o, renewed, { start: shift(-5), end: shift(25) });
  await sub(db, o, cancelled, { end: shift(-5), status: 'cancelled', lifecycle: 'CANCELLED' });

  const r = await runOwnerTool(db, ctxFor(o), 'lapsed_members', { days: 30 });
  assert.deepEqual(r.items.map((i) => i.name), ['Lost Member']);
});

test('collections: bucketed by the GYM\'s day, compared with the matching period', async () => {
  const db = await memDb();
  const o = await gym(db, 'o1');
  const m = await member(db, o, 'Payer');
  const today = todayIn();
  // 00:30 IST today is 19:00 UTC YESTERDAY -- a UTC string compare would
  // file this under yesterday.
  await pay(db, o, m, 1000, new Date(`${today}T00:30:00+05:30`).toISOString(), 'upi');
  await pay(db, o, m, 500, new Date(`${today}T12:00:00+05:30`).toISOString(), 'cash');
  await pay(db, o, m, 3000, new Date(`${shift(-1)}T12:00:00+05:30`).toISOString(), 'cash');

  const r = await runOwnerTool(db, ctxFor(o), 'collections', { period: 'today' });
  assert.equal(r.raw.total, 1500);
  assert.equal(r.raw.prevTotal, 3000);
  assert.equal(r.raw.change, -50);
  assert.match(r.headline, /₹1,500 today from 2 payments.*down 50% on yesterday/);
});

test('periods: month-to-date is compared with the same days of last month', () => {
  const r = periodRange('this_month', '2026-10-05');
  assert.deepEqual([r.from, r.to], ['2026-10-01', '2026-10-05']);
  assert.deepEqual([r.prev.from, r.prev.to], ['2026-09-01', '2026-09-05']);
  const mar = periodRange('this_month', '2026-03-31');
  assert.equal(mar.prev.to, '2026-02-28', 'clamped to the shorter month');
  const wk = periodRange('this_week', '2026-10-29'); // a Thursday
  assert.deepEqual([wk.from, wk.prev.from, wk.prev.to], ['2026-10-26', '2026-10-19', '2026-10-22']);
});

test('inactive: honest when the gym records no visits at all', async () => {
  const db = await memDb();
  const o = await gym(db, 'o1');
  const m = await member(db, o, 'Someone');
  await sub(db, o, m, { end: shift(20) });
  const r = await runOwnerTool(db, ctxFor(o), 'inactive_members', { days: 14 });
  assert.equal(r.items.length, 0, 'must not list every member as "stopped coming"');
  assert.match(r.headline, /hasn't recorded any visits/);
});

test('inactive: paying members away 14+ days; new joiners and paused members are not "stopped"', async () => {
  const db = await memDb();
  const o = await gym(db, 'o1');
  const away = await member(db, o, 'Away Member');
  const regular = await member(db, o, 'Regular Member');
  const newbie = await member(db, o, 'New Member', { createdAt: `${shift(-3)}T10:00:00Z` });
  const paused = await member(db, o, 'Paused Member');
  await sub(db, o, away, { end: shift(20) });
  await sub(db, o, regular, { end: shift(20) });
  await sub(db, o, newbie, { start: shift(-3), end: shift(27) });
  await sub(db, o, paused, { end: shift(20), lifecycle: 'PAUSED' });
  await db.run('INSERT INTO attendance (id, org_id, client_id, date, present) VALUES (?,?,?,?,1)', [uid('a'), o, away, shift(-20)]);
  await db.run('INSERT INTO attendance (id, org_id, client_id, date, present) VALUES (?,?,?,?,1)', [uid('a'), o, regular, shift(-2)]);

  const r = await runOwnerTool(db, ctxFor(o), 'inactive_members', { days: 14 });
  assert.deepEqual(r.items.map((i) => i.name), ['Away Member']);
  assert.match(r.items[0].detail, /20 days ago/);
});

test('find_member: by name or phone, and never another gym\'s member', async () => {
  const db = await memDb();
  const o1 = await gym(db, 'o1'); const o2 = await gym(db, 'o2');
  const s = await member(db, o1, 'Sanjay Kumar', { phone: '+91 98765-43210' });
  await member(db, o2, 'Sanjay Other');
  await sub(db, o1, s, { end: shift(4), pay: 'pending', amount: 7500 });
  await pay(db, o1, s, 2000, new Date().toISOString());

  const byName = await runOwnerTool(db, ctxFor(o1), 'find_member', { query: 'sanjay' });
  assert.deepEqual(byName.items.map((i) => i.name), ['Sanjay Kumar'], 'the other gym\'s Sanjay must not appear');
  assert.match(byName.headline, /Sanjay Kumar is on Monthly \(active\).*₹7,500 is pending.*Paid ₹2,000/);
  const byPhone = await runOwnerTool(db, ctxFor(o1), 'find_member', { query: '98765 43210' });
  assert.equal(byPhone.items[0]?.name, 'Sanjay Kumar');
});

test('imported members (no Barbell account yet) are found and listed by the gym\'s own record', async () => {
  const db = await memDb();
  const o1 = await gym(db, 'o1');
  // Added from the gym's sheet: a clients row with no login (user_id NULL).
  const c = uid('c');
  await db.run(`INSERT INTO clients (id, user_id, org_id, display_name, phone, email, created_at)
                VALUES (?, NULL, ?, 'Priya Imported', '+91 90000 11122', 'priya@x.in', ?)`, [c, o1, ts]);
  await sub(db, o1, c, { end: shift(3) });

  const byName = await runOwnerTool(db, ctxFor(o1), 'find_member', { query: 'priya' });
  assert.deepEqual(byName.items.map((i) => i.name), ['Priya Imported']);
  const byPhone = await runOwnerTool(db, ctxFor(o1), 'find_member', { query: '90000 11122' });
  assert.equal(byPhone.items[0]?.name, 'Priya Imported');
  const expiring = await runOwnerTool(db, ctxFor(o1), 'memberships_expiring', { days: 7 });
  assert.ok(expiring.items.some((i) => i.name === 'Priya Imported'), 'an imported member whose membership ends soon is listed by name');
});

// ---------------------------------------------------------------- orchestration

test('answerOwner: instant answers with no AI provider, and "remind them" drafts — never sends', async () => {
  const db = await memDb();
  const o = await gym(db, 'o1');
  const a = await member(db, o, 'Sanjay Kumar');
  const b = await member(db, o, 'Ananya Iyer');
  await sub(db, o, a, { end: shift(2) });
  await sub(db, o, b, { end: shift(5) });

  const first = await answerOwner(db, ctxFor(o), { text: 'Who is due this week?' });
  assert.equal(first.mode, 'instant');
  assert.equal(first.tool, 'memberships_expiring');
  assert.equal(first.results[0].items.length, 2);
  assert.equal(first.results[0].raw, undefined, 'raw rows stay on the server');

  const history = [{ role: 'user', text: 'Who is due this week?' }, { role: 'assistant', text: first.reply, tool: first.tool, args: first.args }];
  const second = await answerOwner(db, ctxFor(o), { text: 'remind them', history });
  assert.equal(second.proposal.type, 'send_reminders');
  assert.equal(second.proposal.reason, 'expiring');
  assert.deepEqual(new Set(second.proposal.memberIds), new Set([a, b]));
  assert.match(second.proposal.preview, /Hi Sanjay, your Monthly membership at Iron House ends on/);
  const sentSoFar = await db.q('SELECT * FROM notifications');
  assert.equal(sentSoFar.length, 0, 'a draft writes nothing');
});

test('answerOwner: a member named in an unrecognised question is looked up', async () => {
  const db = await memDb();
  const o = await gym(db, 'o1');
  await member(db, o, 'Ananya Iyer');
  const out = await answerOwner(db, ctxFor(o), { text: "when does Ananya's plan finish" });
  assert.equal(out.tool, 'find_member');
  assert.equal(out.results[0].items[0].name, 'Ananya Iyer');
});

test('answerOwner: with a model, the model picks the tool and the server runs it', async () => {
  const db = await memDb();
  const o = await gym(db, 'o1');
  const m = await member(db, o, 'Payer');
  await pay(db, o, m, 1200, new Date().toISOString(), 'upi');
  const calls = [];
  const llm = async (req) => {
    calls.push(req);
    if (calls.length === 1) return { content: '', toolCalls: [{ id: 't1', name: 'collections', arguments: { period: 'today' } }] };
    return { content: 'Aaj ₹1,200 aaye hain.', toolCalls: [] };
  };
  // A phrasing the router does not know -- only then is a model consulted.
  const out = await answerOwner(db, ctxFor(o), { text: 'compare weekday and weekend footfall' }, { llm });
  assert.equal(out.mode, 'ai');
  assert.equal(out.reply, 'Aaj ₹1,200 aaye hain.');
  assert.equal(out.results[0].tool, 'collections');
  const toolMsg = calls[1].messages.find((x) => x.role === 'tool');
  assert.match(toolMsg.content, /₹1,200/, 'the model is handed the server-computed figure');
  assert.ok(calls[0].tools.some((t) => t.name === 'propose_reminders'));
});

test('answerOwner: a model outage degrades to the instant fallback, not an error', async () => {
  const db = await memDb();
  const o = await gym(db, 'o1');
  const out = await answerOwner(db, ctxFor(o), { text: 'compare weekday and weekend footfall' }, { llm: async () => { throw new Error('boom'); } });
  assert.equal(out.mode, 'instant');
  assert.match(out.reply, /can't answer that one yet/);
  assert.ok(out.suggestions.length);
});

// ---------------------------------------------------------------- sending

test('reminders: sends once per member per day, skips paused, ignores other gyms', async () => {
  const db = await memDb();
  const o1 = await gym(db, 'o1'); const o2 = await gym(db, 'o2');
  const a = await member(db, o1, 'Sanjay Kumar');
  const p = await member(db, o1, 'Paused Person');
  const foreign = await member(db, o2, 'Not Yours');
  await sub(db, o1, a, { end: shift(3) });
  await sub(db, o1, p, { end: shift(3), lifecycle: 'PAUSED' });
  await sub(db, o2, foreign, { end: shift(3) });

  const args = { orgId: o1, senderId: 'owner_o1', reason: 'expiring', memberIds: [a, p, foreign], today: todayIn(), gymName: 'Iron House' };
  const first = await sendMemberReminders(db, args);
  assert.equal(first.sent, 1);
  assert.equal(first.notFound, 1, 'the other gym\'s member is not found, not messaged');
  assert.deepEqual(first.skipped.map((s) => s.why), ['membership is paused']);

  const notes = await db.q('SELECT * FROM notifications');
  assert.equal(notes.length, 1);
  assert.equal(JSON.parse(notes[0].data_json).link, '/app/client/membership');
  assert.match(notes[0].body, /Monthly membership at Iron House ends on/);
  assert.equal((await db.q('SELECT * FROM messages')).length, 1, 'also lands in their message thread, so they can reply');

  const again = await sendMemberReminders(db, args);
  assert.equal(again.sent, 0, 'a second tap the same day sends nothing');
  assert.ok(again.skipped.some((s) => s.why === 'already reminded today'));
});

// ---------------------------------------------------------------- route

async function startApi() {
  const db = await memDb();
  await gym(db, 'o1');
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES ('t1','o1','t@x.in','x','TRAINER','T',1,?)`, [ts]);
  const c = await member(db, 'o1', 'Sanjay Kumar');
  await sub(db, 'o1', c, { end: shift(2) });
  const assistantRoutes = (await import('../src/routes/assistant.js')).default;
  const app = express();
  app.set('db', db);
  app.use(express.json());
  app.use('/api/assistant', assistantRoutes(db));
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (role, sub, method, p, body) => {
    const token = jwt.sign({ sub, role, org: 'o1', name: 'X' }, config.jwtSecret, { expiresIn: '1h' });
    const res = await fetch(`${base}${p}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json().catch(() => null) };
  };
  const close = () => new Promise((r) => { server.closeAllConnections(); server.close(r); });
  return { db, call, close, clientId: c };
}

test('route: owners get answers; trainers and members get 403, not data', async (t) => {
  const { call, close } = await startApi();
  t.after(close);
  const ok = await call('GYM_OWNER', 'owner_o1', 'POST', '/api/assistant/ask', { text: 'who is due this week' });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.results[0].items[0].name, 'Sanjay Kumar');
  assert.equal((await call('TRAINER', 't1', 'POST', '/api/assistant/ask', { text: 'who is due this week' })).status, 403);
  assert.equal((await call('CLIENT', 'u_x', 'POST', '/api/assistant/ask', { text: 'who is due this week' })).status, 403);
  const status = await call('GYM_OWNER', 'owner_o1', 'GET', '/api/assistant/status');
  assert.equal(status.status, 200);
  assert.ok(Array.isArray(status.json.starters));
});

test('route: /reminders validates its input and sends', async (t) => {
  const { call, close, db, clientId } = await startApi();
  t.after(close);
  assert.equal((await call('GYM_OWNER', 'owner_o1', 'POST', '/api/assistant/reminders', { reason: 'spam', memberIds: [clientId] })).status, 422);
  assert.equal((await call('GYM_OWNER', 'owner_o1', 'POST', '/api/assistant/reminders', { reason: 'expiring', memberIds: [] })).status, 422);
  const sent = await call('GYM_OWNER', 'owner_o1', 'POST', '/api/assistant/reminders', { reason: 'expiring', memberIds: [clientId] });
  assert.equal(sent.status, 200);
  assert.equal(sent.json.sent, 1);
  assert.equal((await db.q('SELECT * FROM notifications WHERE client_id = ?', [clientId])).length, 1);
});

// ---------------------------------------------------------------- provider wiring

test('callProviderWithTools (ollama): sends tool specs, maps tool turns, returns parsed arguments', async (t) => {
  const realFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = realFetch; });
  let sent = null;
  globalThis.fetch = async (url, opts) => {
    sent = { url, body: JSON.parse(opts.body) };
    return new Response(JSON.stringify({ model: 'llama3.2', message: { content: '', tool_calls: [{ function: { name: 'dues_pending', arguments: { } } }] } }), { status: 200 });
  };
  const out = await callProviderWithTools('ollama', {
    system: 'sys',
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'a', name: 'collections', arguments: { period: 'today' } }] },
      { role: 'tool', toolCallId: 'a', name: 'collections', content: '{"headline":"x"}' },
    ],
    tools: [{ name: 'dues_pending', description: 'd', parameters: { type: 'object', properties: {} } }],
  });
  assert.match(sent.url, /\/api\/chat$/);
  assert.equal(sent.body.tools[0].function.name, 'dues_pending');
  assert.deepEqual(sent.body.messages[2].tool_calls[0].function.arguments, { period: 'today' }, 'ollama takes arguments as an object');
  assert.equal(sent.body.messages[3].role, 'tool');
  assert.deepEqual(out.toolCalls, [{ id: 'call_0', name: 'dues_pending', arguments: {} }]);
});

test('callProviderWithTools: paid providers stay behind the zero-cost gate', async () => {
  if (process.env.ALLOW_PAID_AI === 'true') return;
  await assert.rejects(() => callProviderWithTools('openai', { system: 's', messages: [], tools: [] }), /Zero-cost policy/);
});
