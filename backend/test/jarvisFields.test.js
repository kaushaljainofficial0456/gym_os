// EVERY FIGURE JARVIS SAYS COMES FROM A FIELD THE APP REALLY SENDS.
//
// "How is collection going" answered "₹0 collected this month" on the live
// site: it read `money.total` from the report, and the report calls it
// `finance.collected`. `rep.money?.total || 0` hides that: no error, a zero
// that reads like a fact. So this file does two things:
//
//  1. checks those answers against the report itself, and
//  2. asks every read-only question with the app's replies wrapped, and
//     fails on any field Jarvis reads that the reply does not have.
import test from 'node:test';
import assert from 'node:assert/strict';
import { world, member, monthlyStartFor, owner, today, TZ } from './helpers/jarvisWorld.js';
import { allActions } from '../src/services/jarvis/registry.js';
import { inr } from '../src/services/jarvis/text.js';
import { makeTokenCaller } from '../src/services/jarvis/inject.js';
import { ALL_PERMISSIONS } from '../src/services/manager/permissions.js';
import { shiftDayKey } from '../src/utils/time.js';

const K = (d) => shiftDayKey(today, d);

/** Fields a route leaves out on purpose when there is nothing to say. Each
 *  is read with that in mind; add one only after checking the route. */
const OPTIONAL = new Set([
  '/followups/overview.settings.compliance.accepted_terms', // only there once the gym has accepted them
  '/manager/members/:id.trainer', // Jarvis adds it itself, when the question is about the trainer
]);

const plain = (v) => v !== null && typeof v === 'object';
/** The same reply, noting every named field that is read and is not there. */
function watched(value, where, missing) {
  if (!plain(value)) return value;
  return new Proxy(value, {
    get(target, prop, self) {
      if (typeof prop === 'symbol' || prop in target) {
        const got = Reflect.get(target, prop, self);
        if (typeof prop === 'symbol' || typeof got === 'function') return got;
        return watched(got, `${where}${Array.isArray(target) ? '[]' : `.${prop}`}`, missing);
      }
      if (!Array.isArray(target) && prop !== 'toJSON' && prop !== 'then') missing.add(`${where}.${prop}`);
      return undefined;
    },
  });
}

/** A gym with something in every report: paid, unpaid, ending, ended. */
async function busyGym(t) {
  const w = await world(t);
  const paid = await member(w, 'A', { name: 'Asha Verma', plan: 'quarterly' });
  await member(w, 'A', { name: 'Kabir Rao', plan: 'annual' });
  await member(w, 'A', { name: 'Owing Omkar', plan: 'monthly', paid: false });
  await member(w, 'A', { name: 'Ending Esha', plan: 'monthly', endsOn: K(4) });
  await member(w, 'A', { name: 'Ended Dev', plan: 'monthly', endsOn: K(-9) });
  return { w, paid };
}

test('collection and revenue by plan say what the report says, not ₹0', async (t) => {
  const { w } = await busyGym(t);
  const from = `${today.slice(0, 7)}-01`;
  const { finance } = (await w.call('GET', `/manager/reports?from=${from}&to=${today}`, { token: owner('A') })).body;
  assert.ok(finance.collected > 0 && finance.byPlan.length > 1, 'the gym in this test has taken money');

  let item = (await w.say('A', 'how is collection going', { fresh: true })).items[0];
  assert.equal(item.actionId, 'insights.collection');
  assert.ok(item.text.startsWith(`${inr(finance.collected)} collected this month.`), item.text);
  assert.equal(item.display.sections[0].display.items[0].value, inr(finance.collected));

  item = (await w.say('A', 'which plan generates the most revenue', { fresh: true })).items[0];
  assert.equal(item.actionId, 'insights.plan_revenue');
  const top = finance.byPlan[0];
  assert.ok(item.text.startsWith(`${top.key} brought in the most this month: ${inr(top.amount)} (${Math.round((top.amount / finance.collected) * 100)}% of ${inr(finance.collected)})`), item.text);
  assert.deepEqual(item.display.items.map((x) => [x.label, x.value]), finance.byPlan.filter((x) => x.amount > 0).map((x) => [x.key, x.amount]));

  item = (await w.say('A', 'monthly review', { fresh: true })).items[0];
  assert.equal(item.actionId, 'workflows.monthly_review');
  assert.ok(item.text.includes(`${inr(finance.collected)} collected this month`), item.text);

  item = (await w.say('A', 'give me the monthly finance report', { fresh: true })).items[0];
  assert.match(item.text, /^Report for \w+ so far: /, 'it names the month, not two dates');
});

test('the list of missing health forms says which plan each member is on', async (t) => {
  const { w } = await busyGym(t);
  const item = (await w.say('A', 'who has not signed the health form', { fresh: true })).items[0];
  assert.equal(item.actionId, 'members.no_waiver');
  assert.equal(item.display.items.find((x) => x.title === 'Kabir Rao').sub, 'Annual');
});

test('two members whose names sound alike are told apart by their plan', async (t) => {
  const w = await world(t);
  await member(w, 'A', { name: 'Rahul Shah', plan: 'monthly' });
  await member(w, 'A', { name: 'Rahul Jain', plan: 'annual' });
  const r = await w.say('A', 'show me the profile of Raul', { fresh: true });
  const labels = (r.ask?.options || []).map((o) => o.label).sort();
  assert.equal(labels.length, 2, JSON.stringify(r).slice(0, 400));
  assert.match(labels[0], /^Rahul Jain · Annual · …\d{4}$/);
  assert.match(labels[1], /^Rahul Shah · Monthly · …\d{4}$/);
});

test('no question reads a field the app does not send', async (t) => {
  const { w, paid } = await busyGym(t);
  const caller = makeTokenCaller(w.app, owner('A'), { readOnly: true });
  const missing = new Map();
  const ctx = {
    db: w.db, orgId: 'A', userId: 'owner_A', tz: TZ, today, conv: { id: 'c', context: {} },
    portal: { role: 'OWNER', isOwner: true, permissions: [...ALL_PERMISSIONS] },
  };
  const given = {
    member: { id: paid.memberId, name: 'Asha Verma', resolved: true }, trainer: { id: 'trainer_A', name: 'Vikram A', resolved: true },
    text: 'Asha', page: 'members', enum: null,
  };
  const failed = [];
  let asked = 0;
  for (const a of allActions().filter((x) => x.risk === 'L1')) {
    if (a.module === 'lists') continue; // they work on a list already on screen
    const slots = Object.entries(a.slots || {});
    const p = {};
    for (const [k, s] of slots) if (s.default !== undefined) p[k] = s.default; else if (s.required) p[k] = given[s.type];
    // once as asked plainly, and once for each choice a question offers
    const ways = [p, ...slots.flatMap(([k, s]) => (s.type === 'enum' ? (s.values || s.options || []).map((v) => ({ ...p, [k]: v?.value ?? v })) : []))];
    const seen = new Set();
    ctx.call = async (method, path, opts) => {
      const res = await caller(method, path, opts);
      return res.status < 400 ? { ...res, body: watched(res.body, path.replace(/(cli|user|usr)_[\w-]+/g, ':id'), seen) } : res;
    };
    for (const way of ways) {
      try {
        const r = await a.run(ctx, way);
        await a.summarize(ctx, way, r);
        asked += 1;
      } catch (e) { failed.push(`${a.id} ${JSON.stringify(way)}: ${e.message}`); }
    }
    for (const f of seen) if (!OPTIONAL.has(f)) missing.set(f, [...(missing.get(f) || []), a.id]);
  }
  assert.deepEqual(failed, []);
  assert.ok(asked >= 45, `only ${asked} questions were asked`);
  assert.deepEqual([...missing].map(([f, by]) => `${f}  (${by.join(', ')})`), []);
});

test('a member can be given any end date, whatever day the suite runs on', async (t) => {
  for (let i = 0; i < 365; i += 1) {
    const end = shiftDayKey(today, i);
    assert.ok(monthlyStartFor(end) < end, end);
  }
  const w = await world(t);
  for (let i = 1; i <= 9; i += 1) {
    const m = await member(w, 'A', { name: `Ends ${i}`, plan: 'monthly', endsOn: shiftDayKey(today, i) });
    const row = await w.db.q1('SELECT end_date FROM subscriptions WHERE id = ?', [m.membershipId]);
    assert.equal(String(row.end_date).slice(0, 10), shiftDayKey(today, i));
  }
});
