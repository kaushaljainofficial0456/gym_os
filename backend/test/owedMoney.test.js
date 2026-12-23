// ============================================================
// WHAT THE GYM IS OWED IS ONE NUMBER, ON EVERY SCREEN.
//
// Home said "₹9,998 to collect" in a gym where Members, the Manager Portal
// and Jarvis all said nobody owed anything: Home added up the full price of
// every membership whose payment_status said pending or overdue, whatever had
// been paid on it, and even if it had been cancelled.
//
// One gym holds every awkward case at once; each screen's real route is then
// asked, and all must give the same total from the same number of people.
//
// SQLite by default; with TEST_DATABASE_URL the same tests run on PostgreSQL
// (CI does), through db.js's own placeholder translation.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, member, owner, tokenFor, key, today, TZ } from './helpers/jarvisWorld.js';
import { gymPulse } from '../src/services/gymPulse.js';
import { runOwnerTool } from '../src/services/assistant/ownerTools.js';
import { sendMemberReminders } from '../src/services/assistant/reminders.js';
import { shiftDayKey } from '../src/utils/time.js';

const ctx = { orgId: 'A', userId: 'owner_A', tz: TZ, today, gymName: 'Gym A' };
const setSub = (w, id, cols) => w.db.run(
  `UPDATE subscriptions SET ${Object.keys(cols).map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...Object.values(cols), id]);

/** A quarterly (₹3,000) member who has paid `amount` of it at the desk. */
async function partPaid(w, org, name, amount) {
  const m = await member(w, org, { name, paid: false });
  const r = await w.call('POST', `/manager/memberships/${m.membershipId}/payments`, {
    token: owner(org), body: { amount, method: 'cash', idempotencyKey: key() },
  });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  return m;
}

/** Every screen that says what the gym is owed: { total, people }. */
async function everyScreen(w, org = 'A') {
  const token = owner(org);
  const get = async (p) => { const r = await w.call('GET', p, { token }); assert.equal(r.status, 200, `${p} ${JSON.stringify(r.body)}`); return r.body; };
  const sum = (rows) => Math.round(rows.reduce((s, m) => s + Math.round(m.outstanding * 100), 0)) / 100;

  const pulse = await get('/dashboard/pulse');
  const owes = await get('/manager/members?owes=1&pageSize=100');
  const dash = await get('/manager/dashboard');
  const reports = await get('/manager/reports');
  const todayList = await get('/manager/today');
  const payments = (await get('/admin/members')).members.filter((m) => m.owes);
  const overview = await get('/admin/overview');
  const roster = (await get('/clients')).clients.filter((c) => c.membership?.owes);
  const c = { ...ctx, orgId: org, userId: `owner_${org}` };
  const dues = await runOwnerTool(w.db, c, 'dues_pending');
  const jarvis = await w.say(org, 'who owes money', { fresh: true });

  return {
    screens: {
      home: { total: pulse.money.outstandingAmount, people: pulse.money.outstandingCount },
      members: { total: sum(owes.members), people: owes.counts.OWES },
      managerDashboard: { total: dash.finance.pendingAmount, people: dash.membership.owing },
      reports: { total: reports.finance.pendingDues, people: reports.finance.owingMembers },
      today: { total: sum(todayList.dues), people: todayList.dues.length },
      payments: { total: sum(payments), people: payments.length },
      askBarbell: { total: dues.raw.reduce((s, r) => s + r.amount, 0), people: dues.items.length },
    },
    counts: { overview: overview.overdue, roster: roster.length },
    pulse, jarvis, dues,
  };
}

test('one gym, one figure: part-paid, paid but still marked pending, cancelled, refunded, deactivated', async (t) => {
  const w = await world(t);

  await member(w, 'A', { name: 'Paid Priya' });
  const part = await partPaid(w, 'A', 'Part Paid Pooja', 1000);                 // owes 2,000

  const settled = await partPaid(w, 'A', 'Settled Sana', 3000);                 // owes nothing...
  await setSub(w, settled.membershipId, { payment_status: 'pending' });         // ...whatever the label says

  const cancelled = await member(w, 'A', { name: 'Cancelled Charu', paid: false });
  const c = await w.call('POST', `/admin/members/${cancelled.memberId}/membership/cancel`, { token: owner('A'), body: {} });
  assert.equal(c.status, 200, JSON.stringify(c.body));
  const refunded = await member(w, 'A', { name: 'Refunded Ritu', paid: false });
  await setSub(w, refunded.membershipId, { lifecycle_status: 'REFUNDED', status: 'cancelled' });
  for (const m of [cancelled, refunded]) {
    assert.equal((await w.db.q1('SELECT payment_status FROM subscriptions WHERE id = ?', [m.membershipId])).payment_status, 'pending', 'the label is still there to mislead');
  }

  const late = await member(w, 'A', { name: 'Late Leela', plan: 'monthly', paid: false }); // owes 1,200
  await setSub(w, late.membershipId, { payment_status: 'overdue' });

  // One person, two unpaid memberships: 3,000 + 1,200, counted once.
  const twice = await member(w, 'A', { name: 'Twice Tara', paid: false });
  await w.db.run(
    `INSERT INTO subscriptions (id, org_id, client_id, plan_name, amount, start_date, end_date, status, payment_status, lifecycle_status)
     VALUES ('sub_old', 'A', ?, 'Monthly', 1200, ?, ?, 'expired', 'pending', 'EXPIRED')`, [twice.memberId, shiftDayKey(today, -60), shiftDayKey(today, -31)]);

  // Money given back is owed again: paid 3,000, 500 refunded.
  const back = await member(w, 'A', { name: 'Refund Rhea' });
  await w.db.run(
    `INSERT INTO payment_adjustments (id, org_id, client_id, subscription_id, kind, amount, reason, created_by, created_at)
     VALUES ('adj1', 'A', ?, ?, 'REFUND', -500, 'test', 'owner_A', ?)`, [back.memberId, back.membershipId, new Date().toISOString()]);

  // Switched off by the gym: off the to-collect list everywhere, but the
  // balance is still on their own page.
  const gone = await member(w, 'A', { name: 'Gone Gauri', paid: false });
  assert.equal((await w.call('POST', `/manager/members/${gone.memberId}/deactivate`, { token: owner('A'), body: { reason: 'left town' } })).status, 200);

  await member(w, 'B', { name: 'Other Gym', plan: 'annual', paid: false }); // 10,000, and none of A's business

  const want = { total: 2000 + 1200 + 4200 + 500, people: 4 };
  const got = await everyScreen(w);
  for (const [screen, figure] of Object.entries(got.screens)) assert.deepEqual(figure, want, screen);
  assert.deepEqual(got.counts, { overview: 4, roster: 4 });
  assert.equal(got.pulse.money.overdueCount, 1, 'only Leela was marked overdue');
  assert.match(got.jarvis.text, /4 members owe ₹7,900 in total/);
  assert.match(got.dues.headline, /4 members owe ₹7,900 in total — 1 overdue or failed/);
  assert.equal(got.dues.items[0].name, 'Late Leela', 'overdue first');
  assert.equal(got.dues.items.find((i) => i.name === 'Twice Tara').detail.split(' · ')[0], '2 memberships');

  const page = await w.call('GET', `/manager/members/${gone.memberId}`, { token: owner('A') });
  assert.equal(page.body.outstanding, 3000);

  // The dues spreadsheet adds up to the same figure.
  const csv = await w.call('GET', '/manager/reports/export/dues.csv', { token: owner('A') });
  const lines = String(csv.body).trim().split('\r\n').slice(1).map((l) => l.split(','));
  assert.equal(lines.reduce((s, l) => s + Number(l[7]), 0), want.total);
  assert.equal(new Set(lines.map((l) => l[0])).size, want.people);

  assert.deepEqual((await everyScreen(w, 'B')).screens.home, { total: 10000, people: 1 }, "gym B's own debt, and only that");

  // The member's own profile, for the owner and for their trainer.
  const mine = await w.call('GET', `/clients/${part.memberId}/account`, { token: owner('A') });
  assert.equal(mine.body.membership.owes, true);
  assert.equal(mine.body.membership.outstanding, 2000);
  assert.equal((await w.call('GET', `/clients/${settled.memberId}/account`, { token: owner('A') })).body.membership.owes, false);
  await w.db.run(`UPDATE clients SET trainer_id = 'trainer_A' WHERE id = ?`, [part.memberId]);
  const coach = await w.call('GET', `/clients/${part.memberId}/account`, { token: tokenFor({ sub: 'trainer_A', role: 'TRAINER', org: 'A' }) });
  assert.equal(coach.status, 200, JSON.stringify(coach.body));
  assert.equal(coach.body.membership.owes, true);
  assert.equal('outstanding' in coach.body.membership, false, 'a trainer is not told how much');
});

test('a gym where nothing is left to pay says so everywhere, whatever the labels say', async (t) => {
  // The seeded demo gym: two members marked overdue, every rupee recorded.
  const w = await world(t);
  for (const name of ['Asha Verma', 'Ravi Kumar']) {
    const m = await member(w, 'A', { name });
    await setSub(w, m.membershipId, { payment_status: 'overdue', status: 'overdue' });
  }
  const got = await everyScreen(w);
  for (const [screen, figure] of Object.entries(got.screens)) assert.deepEqual(figure, { total: 0, people: 0 }, screen);
  assert.deepEqual(got.counts, { overview: 0, roster: 0 });
  assert.equal(got.pulse.money.overdueCount, 0);
  assert.match(got.jarvis.text, /Nobody owes anything/);
});

test('paise add up: three thirds of a membership leave nothing owing', async (t) => {
  const w = await world(t);
  const m = await member(w, 'A', { name: 'Thirds', plan: 'monthly', paid: false });
  await setSub(w, m.membershipId, { amount: 0.3 });
  for (const [i, amount] of [0.1, 0.1, 0.1].entries()) {
    await w.db.run(`INSERT INTO payments (id, org_id, client_id, subscription_id, amount, status, paid_at) VALUES (?, 'A', ?, ?, ?, 'paid', ?)`,
      [`third${i}`, m.memberId, m.membershipId, amount, new Date().toISOString()]);
  }
  const p = await gymPulse(w.db, 'A', { tz: TZ });
  assert.deepEqual([p.money.outstandingAmount, p.money.outstandingCount], [0, 0]);
});

test('a payment reminder asks for what is still owed, and nobody who has paid gets one', async (t) => {
  const w = await world(t);
  const part = await partPaid(w, 'A', 'Pooja Shah', 1000);
  const settled = await partPaid(w, 'A', 'Sana Khan', 3000);
  await setSub(w, settled.membershipId, { payment_status: 'pending' });

  const draft = await runOwnerTool(w.db, ctx, 'propose_reminders', { group: 'dues' });
  assert.deepEqual(draft.proposal.memberIds, [part.memberId]);
  assert.match(draft.proposal.preview, /a payment of ₹2,000 is pending for your Quarterly membership/);

  const out = await sendMemberReminders(w.db, { orgId: 'A', senderId: 'owner_A', reason: 'dues', memberIds: [part.memberId, settled.memberId], today, gymName: 'Gym A' });
  assert.equal(out.sent, 1);
  assert.deepEqual(out.skipped, [{ name: 'Sana Khan', why: 'nothing left to pay' }]);
  const sent = await w.db.q('SELECT body FROM messages');
  assert.deepEqual(sent.map((s) => s.body), [draft.proposal.preview], 'the owner sends exactly what they were shown');
});
