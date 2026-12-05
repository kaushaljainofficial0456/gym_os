// ============================================================
// AI COMMUNICATION -- FINANCIAL INTEGRITY (reconciliation).
//
//   P1  a failed look-up is never proof the call did not happen
//   P2  late results: released is not settled; settled once, audited
//   P3  "not found" is not proof; results are verified against their call;
//       a missing duration is never settled at zero
//   P4  unknown placement outcomes: kept, searched for, never retried blindly
//   P5  durations: capped at the authorised maximum, impossible ones rejected
//   P6  refused credentials pause the provider for everyone, no retry storm
//   P7  provider health is shared by every gym, with one trial request
//   P8  the founder's reconciliation view: one item is enough to show
//
// Runs on in-memory SQLite by default and, unchanged, on real PostgreSQL when
// TEST_DATABASE_URL is set. No provider is ever called: every adapter the
// engine uses here is a stub.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { memDb } from './helpers/followupsDb.js';
import { seedGym, addMember, enableGym, voiceCampaign, owner, admin, startApi, today, noon } from './helpers/followupsSeed.js';

const wallet = await import('../src/services/followups/wallet.js');
const engine = await import('../src/services/followups/engine.js');
const recon = await import('../src/services/followups/reconcile.js');
const health = await import('../src/services/followups/health.js');
const conv = await import('../src/services/followups/conversations.js');
const mock = await import('../src/services/followups/providers/mock.js');
const { saveAgent } = await import('../src/services/followups/studio.js');
const { jobToken } = await import('../src/services/followups/config.js');

const MIN = 60_000;
const HOUR = 3600_000;
const num = (v) => Number(v || 0);
const bal = async (db, org, unit = 'voice:standard') => (await wallet.getWallet(db, org))[unit];
const getJob = (db, jobId) => db.q1('SELECT * FROM followup_jobs WHERE id = ?', [jobId]);
const item = (db, jobId) => db.q1('SELECT * FROM followup_reconciliations WHERE job_id = ?', [jobId]);
const eventTypes = async (db, jobId) => JSON.parse((await item(db, jobId)).events_json).map((e) => e.type);
const ledger = (db, jobId, reason) => db.q('SELECT * FROM followup_ledger WHERE job_id = ? AND reason = ?', [jobId, reason]);

async function withStub(obj, key, fn, body) {
  const prev = obj[key];
  obj[key] = fn;
  try { return await body(); } finally { obj[key] = prev; }
}
async function withEnv(vars, body) {
  const prev = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  try { return await body(); } finally { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } }
}

async function gym(db, org, units = { 'voice:standard': 10 }, values = {}) {
  await seedGym(db, org);
  await enableGym(db, org);
  await wallet.creditUnits(db, org, units, { values, reason: 'purchase' });
}

/** A contact claimed at `since` and holding `hold` units, as dispatch leaves it. */
async function heldJob(db, { id, org, channel = 'call', unit = 'voice:standard', hold = 2, ref = null, provider = 'plivo', since = Date.now(), maxSecs = null, to = '+919876511111', clientId = null, callbackId = null }) {
  const ts = new Date(since).toISOString();
  await db.run(`INSERT INTO followup_jobs (id, org_id, client_id, callback_id, channel, dedupe_key, day_key, status, provider, provider_ref, unit, to_number, max_secs, created_at, dialed_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, 'dialing', ?, ?, ?, ?, ?, ?, ?, ?)`, [id, org, clientId, callbackId, channel, id, today, provider, ref, unit, to, maxSecs, ts, ts, ts]);
  if (hold) assert.equal(await wallet.holdUnits(db, org, unit, hold, { jobId: id }), true);
  return getJob(db, id);
}

let seq = 0;
async function agentGym(db, org) {
  await gym(db, org, { 'agent:standard': 100 });
  const agent = await saveAgent(db, org, `owner_${org}`, { name: 'Renewals helper', language: 'en', purpose: 'Remind members to renew and answer their questions.', knowledge: 'Open 6 am to 10 pm.' });
  const rid = await voiceCampaign(db, org, { kind: 'membership_ending', sequence: [{ channel: 'agent' }], extra: { agent_id: agent.id, agent_tier: 'standard' } });
  const m = await addMember(db, org, { endIn: 5, lastVisit: 1 });
  return { org, agent, rid, m };
}
async function agentJob(db, g, { id = `fj_${g.org}_${++seq}`, since = Date.now(), hold = 3, ref = `conv_${seq}`, maxSecs = null } = {}) {
  const ts = new Date(since).toISOString();
  await db.run(`INSERT INTO followup_jobs (id, org_id, rule_id, client_id, channel, dedupe_key, day_key, attempt, language, status, provider, provider_ref, to_number, unit, max_secs, created_at, dialed_at, updated_at)
                VALUES (?, ?, ?, ?, 'agent', ?, ?, 1, 'en', 'dialing', 'test', ?, ?, 'agent:standard', ?, ?, ?, ?)`, [id, g.org, g.rid, g.m.cid, id, today, ref, g.m.phone, maxSecs, ts, ts, ts]);
  if (hold) assert.equal(await wallet.holdUnits(db, g.org, 'agent:standard', hold, { jobId: id }), true);
  const job = await getJob(db, id);
  await conv.ensureConversation(db, job, { agentId: g.agent.id, provider: 'test', providerRef: ref });
  return job;
}
const agentResult = (job, extra = {}) => ({
  status: 'completed', duration: 100, ref: job.provider_ref, token: jobToken(job.id), outcome: 'renewing',
  summary: 'Said they will renew on Friday.', transcript: [{ role: 'agent', text: 'Hi, this is the gym assistant.' }, { role: 'member', text: 'I will renew on Friday.' }], ...extra,
});

/** A telephony adapter that never leaves the process. */
const tel = (fetchCall, findCall) => ({ id: 'plivo', fetchCall, ...(findCall ? { findCall } : {}) });
const noConversation = () => ({ fetchResult: async () => null });
const providerDown = () => Object.assign(new Error('Reading the call failed (503)'), { status: 502, upstream: 503 });

/* ═══════════════════════ P1: look-up errors ═══════════════════════ */

test('P1 a failed look-up is never proof: retried on a bounded backoff, the hold kept to the window, then released (not settled) and handed to the founder', async () => {
  const db = await memDb();
  await gym(db, 'p1');
  const T0 = Date.now() - 40 * MIN;
  await heldJob(db, { id: 'p1a', org: 'p1', ref: 'CA_p1a', since: T0 });
  assert.equal(await bal(db, 'p1'), 8);
  let looks = 0;
  const failing = tel(async () => { looks += 1; throw providerDown(); });

  const t1 = T0 + 35 * MIN;
  await engine.sweep(db, 'p1', { telephony: failing, at: t1 });
  let j = await getJob(db, 'p1a');
  assert.equal(j.status, 'dialing', 'not failed, not refunded');
  assert.equal(num(j.units_held), 2, 'hold kept');
  let it = await item(db, 'p1a');
  assert.deepEqual({ kind: it.kind, status: it.status, attempts: num(it.attempts) }, { kind: 'lookup_failed', status: 'open', attempts: 1 });
  assert.match(it.last_error, /503/);
  assert.equal(Date.parse(it.next_check_at), t1 + 5 * MIN, 'asked again in 5 minutes');

  await engine.sweep(db, 'p1', { telephony: failing, at: t1 + 2 * MIN });
  assert.equal(looks, 1, 'not before the backoff');
  await engine.sweep(db, 'p1', { telephony: failing, at: t1 + 5 * MIN });
  assert.equal(looks, 2);
  it = await item(db, 'p1a');
  assert.equal(num(it.attempts), 2);
  assert.equal(Date.parse(it.next_check_at), t1 + 15 * MIN, 'then 10 minutes later');
  assert.deepEqual([1, 2, 3, 4, 5, 6, 12].map((n) => recon.backoffMs(n) / MIN), [5, 10, 20, 40, 80, 120, 120], 'bounded at 2 hours');

  // Just inside the window: still held.
  await engine.sweep(db, 'p1', { telephony: failing, at: T0 + 6 * HOUR - MIN });
  assert.equal(num((await getJob(db, 'p1a')).units_held), 2, 'never released before the window');
  assert.equal(await bal(db, 'p1'), 8);

  // The window: the hold goes back RELEASED -- no usage row, nothing called
  // "nothing owed" -- and the item stays open, still looked up.
  await engine.sweep(db, 'p1', { telephony: failing, at: T0 + 6 * HOUR + MIN });
  j = await getJob(db, 'p1a');
  assert.equal(j.status, 'failed');
  assert.equal(j.error, engine.CALL_LOST_NOTE);
  assert.equal(await bal(db, 'p1'), 10);
  assert.equal((await ledger(db, 'p1a', 'release')).length, 1);
  assert.equal((await ledger(db, 'p1a', 'usage')).length, 0, 'released, not settled');
  it = await item(db, 'p1a');
  assert.equal(it.status, 'open');
  assert.ok(it.hold_released_at);
  assert.ok(it.next_check_at, 'still looked up after the release');
  assert.equal(it.provider_ref, 'CA_p1a', 'its reference kept for a late result');
  assert.ok((await eventTypes(db, 'p1a')).includes('hold_released'));

  // After FOLLOWUP_RECON_MAX_HOURS automatic look-ups stop: the founder decides.
  const before = looks;
  await engine.sweep(db, 'p1', { telephony: failing, at: T0 + 73 * HOUR });
  assert.equal(looks, before, 'no more look-ups');
  it = await item(db, 'p1a');
  assert.equal(it.status, 'open');
  assert.equal(it.next_check_at, null);
  assert.ok((await eventTypes(db, 'p1a')).includes('lookups_stopped'));
  const [listed] = await recon.listItems(db, { orgId: 'p1' });
  assert.equal(listed.lookups_stopped, true, 'shown to the founder as waiting for a decision');
});

test('P1 an AI call whose result look-up fails keeps its hold and its conversation open', async () => {
  const db = await memDb();
  const g = await agentGym(db, 'p1b');
  const T0 = Date.now() - 40 * MIN;
  const job = await agentJob(db, g, { since: T0 });
  const failing = () => ({ fetchResult: async () => { throw providerDown(); } });
  await engine.sweep(db, 'p1b', { conversation: failing, at: T0 + 35 * MIN });
  assert.equal(num((await getJob(db, job.id)).units_held), 3);
  assert.equal((await item(db, job.id)).kind, 'lookup_failed');
  assert.equal((await db.q1('SELECT status FROM followup_conversations WHERE job_id = ?', [job.id])).status, 'in_progress');
  assert.equal(await bal(db, 'p1b', 'agent:standard'), 97);
});

/* ═══════════════════════ P2: late results ═══════════════════════ */

test('P2 late results at 6, 7 and 24 hours: inside the window settled as usual; after the release settled late, exactly once, with its trail', async () => {
  const db = await memDb();
  await gym(db, 'p2', { 'voice:standard': 20 });
  const T0 = Date.now() - 40 * MIN;
  const silent = tel(async () => null);
  await heldJob(db, { id: 'p2a', org: 'p2', ref: 'CA_p2a', since: T0 });
  await heldJob(db, { id: 'p2b', org: 'p2', ref: 'CA_p2b', since: T0 });
  await heldJob(db, { id: 'p2c', org: 'p2', ref: 'CA_p2c', since: T0 });
  assert.equal(await bal(db, 'p2'), 14);

  // Just before 6 hours: nothing from the provider yet, every hold kept.
  await engine.sweep(db, 'p2', { telephony: silent, at: T0 + 6 * HOUR - MIN });
  for (const id of ['p2a', 'p2b', 'p2c']) assert.equal(num((await getJob(db, id)).units_held), 2);
  assert.equal((await item(db, 'p2b')).kind, 'result_missing');
  // A's result arrives inside the window: the normal settlement.
  assert.equal(await engine.applyCallStatus(db, { id: 'p2a' }, { status: 'completed', duration: 70, ref: 'CA_p2a' }), 'settled');
  assert.equal((await item(db, 'p2a')).resolution, 'auto:result');

  // 6 hours: B and C released (not settled), their items open.
  await engine.sweep(db, 'p2', { telephony: silent, at: T0 + 6 * HOUR });
  for (const id of ['p2b', 'p2c']) {
    const j = await getJob(db, id);
    assert.deepEqual({ status: j.status, held: num(j.units_held), units: num(j.units) }, { status: 'failed', held: 0, units: 0 });
    assert.equal((await ledger(db, id, 'usage')).length, 0);
    const it = await item(db, id);
    assert.equal(it.status, 'open');
    assert.ok(it.hold_released_at);
  }
  assert.equal(await bal(db, 'p2'), 18, 'only A charged (2 minutes)');

  // 7 hours: B's status callback finally arrives -- charged once.
  assert.equal(await engine.applyCallStatus(db, { id: 'p2b' }, { status: 'completed', duration: 70, ref: 'CA_p2b' }), 'late');
  assert.equal(await engine.applyCallStatus(db, { id: 'p2b' }, { status: 'completed', duration: 70, ref: 'CA_p2b' }), 'ignored', 'the provider retries the callback');
  const b = await getJob(db, 'p2b');
  assert.deepEqual({ status: b.status, units: num(b.units), billable: num(b.billable_secs) }, { status: 'completed', units: 2, billable: 70 });
  const usageB = await ledger(db, 'p2b', 'usage');
  assert.equal(usageB.length, 1);
  assert.equal(usageB[0].note, engine.LATE_NOTE);
  assert.equal((await item(db, 'p2b')).resolution, 'auto:late_result');
  assert.ok((await eventTypes(db, 'p2b')).includes('late_result'));
  assert.equal(await bal(db, 'p2'), 16);

  // 24 hours: the sweep's own look-up finds C's record -- charged once; the
  // webhook arriving after that changes nothing.
  const found = tel(async (ref) => (ref === 'CA_p2c' ? { ref, status: 'completed', duration: 95 } : null));
  await engine.sweep(db, 'p2', { telephony: found, at: T0 + 24 * HOUR });
  assert.equal(await engine.applyCallStatus(db, { id: 'p2c' }, { status: 'completed', duration: 95, ref: 'CA_p2c' }), 'ignored');
  assert.equal((await ledger(db, 'p2c', 'usage')).length, 1);
  assert.equal(num((await getJob(db, 'p2c')).units), 2);
  assert.equal(await bal(db, 'p2'), 14);
  const trail = (await db.q(`SELECT reason FROM followup_ledger WHERE job_id = 'p2c'`)).map((r) => r.reason).sort();
  assert.deepEqual(trail, ['hold', 'release', 'usage'], 'an auditable ledger: hold, release, late usage');
});

test('P2 an AI call settled late keeps ONE conversation record and is charged once', async () => {
  const db = await memDb();
  const g = await agentGym(db, 'p2ai');
  const T0 = Date.now() - 40 * MIN;
  const job = await agentJob(db, g, { since: T0 });
  await engine.sweep(db, 'p2ai', { conversation: noConversation, at: T0 + 6 * HOUR });
  assert.equal((await db.q1('SELECT status FROM followup_conversations WHERE job_id = ?', [job.id])).status, 'failed');
  assert.equal(await bal(db, 'p2ai', 'agent:standard'), 100, 'released');

  // 24 hours later the provider's webhook is delivered.
  assert.equal(await engine.applyAgentResult(db, job, agentResult(job)), 'late');
  assert.equal(await engine.applyAgentResult(db, job, agentResult(job)), 'ignored', 'a retried webhook');
  const convs = await db.q('SELECT * FROM followup_conversations WHERE job_id = ?', [job.id]);
  assert.equal(convs.length, 1, 'the same record, reopened -- never a duplicate');
  assert.notEqual(convs[0].status, 'failed');
  assert.equal(num(convs[0].duration_secs), 100);
  assert.equal((await ledger(db, job.id, 'usage')).length, 1);
  assert.equal(await bal(db, 'p2ai', 'agent:standard'), 98);
  assert.equal((await item(db, job.id)).resolution, 'auto:late_result');
  assert.equal((await getJob(db, job.id)).status, 'completed');
});

/* ═══════════════════════ P3: not found, verification, missing duration ═══════════════════════ */

test('P3 one "not found" is not proof: re-queued only after the consistency window, by complete searches, twice in a row', async () => {
  await withEnv({ FOLLOWUP_LOOKUP_CONSISTENCY_MIN: '60' }, async () => {
    const db = await memDb();
    await gym(db, 'p3');
    const T0 = Date.now() - 40 * MIN;
    await heldJob(db, { id: 'p3n', org: 'p3', since: T0, to: '+919876522222' });
    let complete = true;
    let searched = null;
    const telephony = tel(async () => null, async (q) => { searched = q; return { complete, calls: [] }; });

    await engine.sweep(db, 'p3', { telephony, at: T0 + 31 * MIN });
    assert.equal(searched.to, '+919876522222', 'searched by the member\'s number');
    assert.equal(searched.token, jobToken('p3n'));
    let it = await item(db, 'p3n');
    assert.deepEqual({ kind: it.kind, misses: num(it.misses) }, { kind: 'unknown_outcome', misses: 1 });
    assert.equal((await getJob(db, 'p3n')).status, 'dialing', 'inside the consistency window: not evidence');

    complete = false;                                                // a search that could not cover every call
    await engine.sweep(db, 'p3', { telephony, at: T0 + 36 * MIN });
    assert.equal(num((await item(db, 'p3n')).misses), 0, 'an incomplete search resets the count');

    complete = true;
    await engine.sweep(db, 'p3', { telephony, at: T0 + 61 * MIN });
    assert.equal((await getJob(db, 'p3n')).status, 'dialing', 'one miss after the window is still not enough');
    await engine.sweep(db, 'p3', { telephony, at: T0 + 81 * MIN });
    const j = await getJob(db, 'p3n');
    assert.equal(j.status, 'queued', 'twice in a row, after the window: never placed -- queued again');
    assert.equal(num(j.units_held), 2, 'with its hold');
    it = await item(db, 'p3n');
    assert.deepEqual({ status: it.status, resolution: it.resolution }, { status: 'resolved', resolution: 'auto:not_placed' });

    // A call WITH a provider reference is never called "never happened".
    await heldJob(db, { id: 'p3r', org: 'p3', ref: 'CA_p3r', since: T0 });
    for (const m of [31, 36, 46, 66]) await engine.sweep(db, 'p3', { telephony, at: T0 + m * MIN });
    const r = await getJob(db, 'p3r');
    assert.equal(r.status, 'dialing');
    assert.equal(num(r.units_held), 2);
    assert.equal((await item(db, 'p3r')).kind, 'result_missing');
    assert.ok(num((await item(db, 'p3r')).misses) >= 2);

    // A search that fails is not evidence either.
    await heldJob(db, { id: 'p3s', org: 'p3', since: T0, to: '+919876533333' });
    const broken = tel(async () => null, async () => { throw providerDown(); });
    for (const m of [31, 70, 100]) await engine.sweep(db, 'p3', { telephony: broken, at: T0 + m * MIN });
    assert.equal((await getJob(db, 'p3s')).status, 'dialing');
    assert.match((await item(db, 'p3s')).last_error, /Searching the provider failed/);
  });
});

test('P3 a result that names another call is never billed: wrong token, wrong reference, wrong call id, wrong look-up record', async () => {
  const db = await memDb();
  const g = await agentGym(db, 'p3v');
  const job = await agentJob(db, g, { ref: 'conv_mine' });
  assert.equal(await engine.applyAgentResult(db, job, agentResult(job, { token: jobToken('fj_someone_else') })), 'mismatch');
  assert.equal(await engine.applyAgentResult(db, job, { ...agentResult(job), token: null, ref: 'conv_other' }), 'mismatch');
  let j = await getJob(db, job.id);
  assert.equal(num(j.units_held), 3, 'nothing settled');
  assert.equal((await ledger(db, job.id, 'usage')).length, 0);
  assert.equal((await item(db, job.id)).kind, 'mismatch');
  assert.equal((await db.q1('SELECT status FROM followup_conversations WHERE job_id = ?', [job.id])).status, 'in_progress', 'no conversation recorded from it');
  // The real result still settles it.
  assert.equal(await engine.applyAgentResult(db, job, agentResult(job)), 'settled');
  assert.equal((await item(db, job.id)).status, 'resolved');
  assert.equal(await bal(db, 'p3v', 'agent:standard'), 98);

  // Voice: a look-up answering about another call is not applied.
  await wallet.creditUnits(db, 'p3v', { 'voice:standard': 10 }, { reason: 'purchase' });
  const T0 = Date.now() - 40 * MIN;
  await heldJob(db, { id: 'p3w', org: 'p3v', ref: 'CA_mine', since: T0 });
  await engine.sweep(db, 'p3v', { telephony: tel(async () => ({ ref: 'CA_other', status: 'completed', duration: 70 })), conversation: noConversation, at: T0 + 35 * MIN });
  j = await getJob(db, 'p3w');
  assert.deepEqual({ status: j.status, held: num(j.units_held) }, { status: 'dialing', held: 2 });
  assert.equal((await item(db, 'p3w')).kind, 'mismatch');
  assert.equal(engine.verifyResult({ id: 'x', provider_ref: 'CA_1' }, { ref: 'CA_2' }).ok, false);
  assert.equal(engine.verifyResult({ id: 'x', provider_ref: null }, { ref: 'CA_2' }).adoptRef, 'CA_2', 'a call placed without a reference adopts it');
});

test('P3 webhook: a Plivo hangup for another call is recorded, never applied', async () => {
  const api = await startApi();
  try {
    const { db } = api;
    await gym(db, 'p3x');
    await heldJob(db, { id: 'p3x', org: 'p3x', ref: 'CA_right', hold: 1 });
    const wrong = await api.call('POST', `/api/followups/hooks/plivo/status?j=${encodeURIComponent(jobToken('p3x'))}`, {}, { CallUUID: 'CA_wrong', RequestUUID: 'RQ_wrong', CallStatus: 'completed', BillDuration: '70' });
    assert.equal(wrong.json.ok, false);
    assert.equal(num((await getJob(db, 'p3x')).units_held), 1);
    assert.equal((await item(db, 'p3x')).kind, 'mismatch');
    const right = await api.call('POST', `/api/followups/hooks/plivo/status?j=${encodeURIComponent(jobToken('p3x'))}`, {}, { CallUUID: 'CA_right', CallStatus: 'completed', BillDuration: '40' });
    assert.equal(right.json.ok, true);
    const j = await getJob(db, 'p3x');
    assert.deepEqual({ status: j.status, units: num(j.units), held: num(j.units_held) }, { status: 'completed', units: 1, held: 0 });
  } finally { await api.close(); }
});

test('P3 a completed AI call with no duration is never settled at zero: hold kept, conversation recorded, settled once the length is known', async () => {
  const db = await memDb();
  const g = await agentGym(db, 'p3d');
  const job = await agentJob(db, g);
  assert.equal(await engine.applyAgentResult(db, job, agentResult(job, { duration: null })), 'rejected');
  assert.equal(await engine.applyAgentResult(db, job, agentResult(job, { duration: undefined })), 'rejected', 'again: still not zero');
  let j = await getJob(db, job.id);
  assert.deepEqual({ status: j.status, held: num(j.units_held), units: num(j.units) }, { status: 'completed', held: 3, units: 0 });
  assert.equal((await ledger(db, job.id, 'usage')).length, 0);
  assert.equal((await item(db, job.id)).kind, 'duration_missing');
  const c = await db.q1('SELECT status FROM followup_conversations WHERE job_id = ?', [job.id]);
  assert.notEqual(c.status, 'failed', 'the conversation happened');
  assert.notEqual(c.status, 'in_progress');

  // The sweep reads the result back with its length: settled, once.
  const withLength = () => ({ fetchResult: async () => ({ final: true, result: agentResult(job, { duration: 130 }) }) });
  await engine.sweep(db, 'p3d', { conversation: withLength, at: Date.now() + 10 * MIN });
  j = await getJob(db, job.id);
  assert.deepEqual({ held: num(j.units_held), units: num(j.units) }, { held: 0, units: 3 });
  assert.equal((await item(db, job.id)).status, 'resolved');
  assert.equal(await bal(db, 'p3d', 'agent:standard'), 97);

  // A voice call: completed without a length waits, it is not settled at zero.
  await wallet.creditUnits(db, 'p3d', { 'voice:standard': 5 }, { reason: 'purchase' });
  await heldJob(db, { id: 'p3dv', org: 'p3d', ref: 'CA_dv', hold: 1 });
  assert.equal(await engine.applyCallStatus(db, { id: 'p3dv' }, { status: 'completed', duration: '' }), 'waiting');
  assert.equal(num((await getJob(db, 'p3dv')).units_held), 1);
});

/* ═══════════════════════ P4: unknown placement outcomes ═══════════════════════ */

test('P4 a timeout is an unknown outcome: not retried, hold kept; the provider\'s callback with the call id settles it', async () => {
  const api = await startApi();
  try {
    const { db } = api;
    await gym(db, 'p4');
    const m = await addMember(db, 'p4', { lastVisit: 9 });
    await voiceCampaign(db, 'p4', { perDay: 3 });
    await engine.planOrg(db, 'p4', { at: noon });
    let requests = 0;
    const timeout = async () => { requests += 1; throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' }); };
    await withStub(mock.telephony, 'placeMessageCall', timeout, () => engine.dispatchOrg(db, 'p4', { at: noon }));
    const j = await db.q1('SELECT * FROM followup_jobs WHERE client_id = ?', [m.cid]);
    assert.equal(j.status, 'dialing');
    assert.equal(j.provider_ref, null);
    assert.equal(num(j.units_held), 1);
    assert.ok(j.error.startsWith(engine.UNKNOWN_OUTCOME_NOTE));
    assert.equal((await item(db, j.id)).kind, 'unknown_outcome');
    assert.equal((await engine.planOrg(db, 'p4', { at: new Date(noon.getTime() + 3 * HOUR) })).queued, 0, 'no second call while the first is unknown');
    await withStub(mock.telephony, 'placeMessageCall', timeout, () => engine.dispatchOrg(db, 'p4', { at: new Date(noon.getTime() + 3 * HOUR) }));
    assert.equal(requests, 1, 'never placed again');

    // Plivo's hangup callback carries its call id, and our signed token in its URL.
    const hook = await api.call('POST', `/api/followups/hooks/plivo/status?j=${encodeURIComponent(jobToken(j.id))}`, {}, { CallUUID: 'CA_timeout', RequestUUID: 'RQ_timeout', CallStatus: 'completed', BillDuration: '65' });
    assert.equal(hook.json.ok, true);
    const after = await getJob(db, j.id);
    assert.deepEqual({ ref: after.provider_ref, status: after.status, units: num(after.units), held: num(after.units_held) }, { ref: 'CA_timeout', status: 'completed', units: 2, held: 0 });
    assert.equal(await bal(db, 'p4'), 8);
    const it = await item(db, j.id);
    assert.equal(it.status, 'resolved');
    assert.ok((await eventTypes(db, j.id)).includes('reference_found'));
  } finally { await api.close(); }
});

test('P4 accepted without a call id: searched for -- one match adopted and settled, several left to a person, others\' calls ignored', async () => {
  const db = await memDb();
  await gym(db, 'p4f');
  const m = await addMember(db, 'p4f', { lastVisit: 9 });
  await voiceCampaign(db, 'p4f');
  await engine.planOrg(db, 'p4f', { at: noon });
  const accepted = async () => { throw Object.assign(new Error('Plivo accepted the call but returned no request id'), { status: 502, ambiguous: true, provider: 'plivo' }); };
  await withStub(mock.telephony, 'placeMessageCall', accepted, () => engine.dispatchOrg(db, 'p4f', { at: noon }));
  const j = await db.q1('SELECT * FROM followup_jobs WHERE client_id = ?', [m.cid]);
  assert.equal(j.status, 'dialing', 'accepted: it may be ringing');
  assert.equal((await item(db, j.id)).kind, 'unknown_outcome');

  const findCall = async (q) => ({ complete: true, calls: [{ ref: 'CA_found', to: q.to, status: 'completed', duration: 50 }] });
  const fetchCall = async (ref) => ({ ref, status: 'completed', duration: 50 });
  // Dispatch ran on the simulated clock (noon); the sweep looks after both it and the real claim time.
  await engine.sweep(db, 'p4f', { telephony: tel(fetchCall, findCall), at: Math.max(Date.now(), noon.getTime()) + 35 * MIN });
  const after = await getJob(db, j.id);
  assert.deepEqual({ ref: after.provider_ref, status: after.status, units: num(after.units) }, { ref: 'CA_found', status: 'completed', units: 1 });
  assert.ok((await eventTypes(db, j.id)).includes('call_found'));
  assert.equal((await item(db, j.id)).status, 'resolved');

  // Several matching calls: never guessed.
  const T0 = Date.now() - 40 * MIN;
  await heldJob(db, { id: 'p4two', org: 'p4f', since: T0, to: '+919876544444' });
  const two = async () => ({ complete: true, calls: [{ ref: 'CA_1' }, { ref: 'CA_2' }] });
  await engine.sweep(db, 'p4f', { telephony: tel(fetchCall, two), at: T0 + 35 * MIN });
  const it = await item(db, 'p4two');
  assert.match(it.last_error, /2 calls at the provider match/);
  assert.equal(it.next_check_at, null, 'waits for a person');
  assert.equal((await getJob(db, 'p4two')).status, 'dialing');
  assert.equal(num((await getJob(db, 'p4two')).units_held), 2);

  // A call already another contact's, or carrying another contact's token, is not a match.
  await heldJob(db, { id: 'p4oth', org: 'p4f', since: T0, to: '+919876555555' });
  const others = async () => ({ complete: true, calls: [{ ref: 'CA_found' }, { ref: 'CA_x', token: jobToken('someone_else') }] });
  await engine.sweep(db, 'p4f', { telephony: tel(fetchCall, others), at: T0 + 35 * MIN });
  assert.equal((await getJob(db, 'p4oth')).provider_ref, null);
  assert.equal(num((await item(db, 'p4oth')).misses), 1, 'counted as not found (inside the window: no action)');
});

test('P4 a call back whose call has an unknown outcome is handed to staff, never placed again automatically', async () => {
  const db = await memDb();
  await gym(db, 'p4c');
  const m = await addMember(db, 'p4c', { lastVisit: 9 });
  const T0 = Date.now() - 40 * MIN;
  const ts = new Date(T0).toISOString();
  await db.run(`INSERT INTO followup_callbacks (id, org_id, client_id, channel, status, mode, attempts, max_attempts, last_job_id, scheduled_for, created_at, updated_at)
                VALUES ('cb_p4c', 'p4c', ?, 'call', 'processing', 'call', 1, 2, 'p4cj', ?, ?, ?)`, [m.cid, ts, ts, ts]);
  await heldJob(db, { id: 'p4cj', org: 'p4c', since: T0, clientId: m.cid, callbackId: 'cb_p4c', to: m.phone });
  const unsearchable = tel(async () => null);                                    // cannot be searched: waits
  await engine.sweep(db, 'p4c', { telephony: unsearchable, at: T0 + 35 * MIN });
  assert.equal((await db.q1(`SELECT status FROM followup_callbacks WHERE id = 'cb_p4c'`)).status, 'processing', 'the member\'s attempt is kept while unknown');
  await engine.sweep(db, 'p4c', { telephony: unsearchable, at: T0 + 6 * HOUR });
  const cb = await db.q1(`SELECT * FROM followup_callbacks WHERE id = 'cb_p4c'`);
  assert.deepEqual({ mode: cb.mode, status: cb.status, priority: cb.priority }, { mode: 'human', status: 'new', priority: 'high' });
  assert.match(cb.last_error, /Could not confirm/);
  assert.equal((await item(db, 'p4cj')).status, 'open');
});

/* ═══════════════════════ P5: durations ═══════════════════════ */

test('P5 durations: capped at the authorised maximum, a small grace, impossible lengths rejected with the raw length kept', async () => {
  const b = (raw, max, grace) => recon.billableDuration(raw, max, grace);
  assert.deepEqual(b(null, 180, 30), { ok: false, reason: 'missing', raw: null });
  assert.equal(b('', 180, 30).reason, 'missing');
  assert.equal(b(-5, 180, 30).reason, 'missing');
  assert.equal(b('abc', 180, 30).reason, 'missing');
  assert.deepEqual(b(180, 180, 30), { ok: true, raw: 180, billable: 180, capped: false });
  assert.deepEqual(b(210, 180, 30), { ok: true, raw: 210, billable: 180, capped: true });
  assert.deepEqual(b(211, 180, 30), { ok: false, reason: 'impossible', raw: 211 });

  const db = await memDb();
  const g = await agentGym(db, 'p5');
  const max3 = { maxSecs: 180 };                                                 // an agent allowed 3 minutes
  const cases = [[180, 'settled', 3], [210, 'settled', 3], [211, 'rejected', 0], [5000, 'rejected', 0]];
  for (const [secs, expect, units] of cases) {
    const job = await agentJob(db, g, max3);
    assert.equal(await engine.applyAgentResult(db, job, agentResult(job, { duration: secs })), expect, `${secs} s`);
    const j = await getJob(db, job.id);
    assert.equal(num(j.duration_secs), secs, 'the raw length is kept');
    assert.equal(num(j.units), units, `${secs} s charges ${units}`);
    if (expect === 'settled') assert.equal(num(j.billable_secs), 180, 'billed at most the maximum');
    else {
      assert.equal(num(j.units_held), 3, 'nothing charged automatically; the hold waits for a person');
      const it = await item(db, job.id);
      assert.deepEqual({ kind: it.kind, raw: num(it.raw_duration_secs) }, { kind: 'duration_rejected', raw: secs });
      assert.equal((await ledger(db, job.id, 'usage')).length, 0);
    }
  }

  // A voice message call: allowed 120 s (the time_limit sent to Plivo).
  await wallet.creditUnits(db, 'p5', { 'voice:standard': 10 }, { reason: 'purchase' });
  await heldJob(db, { id: 'p5v1', org: 'p5', ref: 'CA_v1', hold: 1 });
  assert.equal(await engine.applyCallStatus(db, { id: 'p5v1' }, { status: 'completed', duration: 150 }), 'settled');
  assert.deepEqual(await db.q1(`SELECT duration_secs, billable_secs, units FROM followup_jobs WHERE id = 'p5v1'`).then((r) => [num(r.duration_secs), num(r.billable_secs), num(r.units)]), [150, 120, 2]);
  await heldJob(db, { id: 'p5v2', org: 'p5', ref: 'CA_v2', hold: 1 });
  assert.equal(await engine.applyCallStatus(db, { id: 'p5v2' }, { status: 'completed', duration: 151 }), 'rejected');
  assert.equal(num((await getJob(db, 'p5v2')).units_held), 1);
  assert.equal((await item(db, 'p5v2')).kind, 'duration_rejected');

  // The grace is configurable.
  await withEnv({ FOLLOWUP_DURATION_GRACE_SECS: '0' }, async () => {
    assert.equal(recon.billableDuration(181, 180).reason, 'impossible');
    assert.equal(recon.billableDuration(180, 180).ok, true);
  });
});

/* ═══════════════════════ P6: refused credentials ═══════════════════════ */

test('P6 a 401 pauses the provider for everyone -- the contact waits with its hold, no further requests, until resumed', async () => {
  const db = await memDb();
  await gym(db, 'p6');
  for (let i = 0; i < 3; i++) await addMember(db, 'p6', { lastVisit: 9 });
  await voiceCampaign(db, 'p6');
  assert.equal((await engine.planOrg(db, 'p6', { at: noon })).queued, 3);
  let requests = 0;
  const refused = async () => { requests += 1; throw Object.assign(new Error('Placing the call failed (401)'), { status: 502, upstream: 401 }); };
  const r = await withStub(mock.telephony, 'placeMessageCall', refused, () => engine.dispatchOrg(db, 'p6', { at: noon }));
  assert.equal(requests, 1);
  assert.deepEqual({ held: r.held_for_outage, channels: r.outage_channels }, { held: 2, channels: ['call'] });
  const jobs = await db.q(`SELECT * FROM followup_jobs WHERE org_id = 'p6' ORDER BY created_at`);
  assert.deepEqual(jobs.map((j) => j.status), ['queued', 'queued', 'queued'], 'nothing was placed: back in the queue');
  const first = jobs.find((j) => /Waiting for test/.test(String(j.error)));
  assert.ok(first, 'the refused contact says why it waits');
  assert.equal(num(first.units_held), 1, 'its hold kept');
  const rows = await health.listHealth(db);
  assert.deepEqual(rows.map((h) => [h.service, h.state, h.reason]), health.SERVICES.test.map((s) => [`test:${s}`, 'open', 'auth']).sort(), 'every service of the provider');

  // Hours later: still no request -- credentials do not heal by themselves.
  await withStub(mock.telephony, 'placeMessageCall', refused, () => engine.dispatchOrg(db, 'p6', { at: new Date(noon.getTime() + 2 * HOUR) }));
  assert.equal(requests, 1, 'no retry storm');

  // The founder fixes the key and resumes: everything goes, nothing held twice.
  await health.resetProvider(db, 'test', { by: 'founder' });
  const ok = async ({ seed }) => ({ ref: `CA_${seed}`, simulated: { status: 'no_answer', duration: 0 } });
  const r2 = await withStub(mock.telephony, 'placeMessageCall', ok, () => engine.dispatchOrg(db, 'p6', { at: new Date(noon.getTime() + 2 * HOUR) }));
  assert.equal(r2.placed, 3);
  assert.equal((await ledger(db, first.id, 'hold')).length, 1, 'the waiting contact kept its one hold');
  assert.equal(await bal(db, 'p6'), 10, 'unanswered: nothing charged');
});

test('P6 a member\'s own 4xx is not a provider problem; a changed key gets exactly one trial', async () => {
  const db = await memDb();
  await gym(db, 'p6m');
  for (let i = 0; i < 2; i++) await addMember(db, 'p6m', { lastVisit: 9 });
  await voiceCampaign(db, 'p6m');
  await engine.planOrg(db, 'p6m', { at: noon });
  let n = 0;
  const badNumber = async ({ seed }) => { n += 1; if (n === 1) throw Object.assign(new Error('Invalid number (400)'), { status: 502, upstream: 400 }); return { ref: `CA_${seed}`, simulated: { status: 'no_answer', duration: 0 } }; };
  const r = await withStub(mock.telephony, 'placeMessageCall', badNumber, () => engine.dispatchOrg(db, 'p6m', { at: noon }));
  assert.equal(r.placed, 2);
  assert.equal(r.outage_channels, undefined);
  assert.equal((await health.listHealth(db)).filter((h) => h.state !== 'healthy').length, 0, 'nothing paused');

  await withEnv({ PLIVO_AUTH_ID: 'MAacme', PLIVO_AUTH_TOKEN: 't_old' }, async () => {
    const t = Date.now();
    await health.tripProvider(db, { service: 'plivo:call', reason: 'auth', error: 'Placing the call failed (401)', orgId: 'p6m', atMs: t });
    for (const s of ['plivo:call', 'plivo:whatsapp']) assert.equal(await health.peekService(db, s, t + 48 * HOUR), 'blocked', `${s} stays closed`);
    const stored = await db.q1(`SELECT key_hash FROM followup_provider_health WHERE service = 'plivo:call'`);
    assert.ok(stored.key_hash && !/t_old/.test(stored.key_hash), 'only a hash of the key is kept');
    process.env.PLIVO_AUTH_TOKEN = 't_new';
    assert.equal(await health.peekService(db, 'plivo:call', t + MIN), 'probe', 'a new key is tried');
    assert.equal(await health.claimProbe(db, 'plivo:call', t + MIN), true);
    assert.equal(await health.claimProbe(db, 'plivo:call', t + MIN), false, 'exactly once');
    await health.recordSuccess(db, 'plivo:call', t + 2 * MIN);
    for (const s of ['plivo:call', 'plivo:whatsapp']) assert.equal(await health.peekService(db, s, t + 2 * MIN), 'ok');
  });
});

/* ═══════════════════════ P7: shared provider health ═══════════════════════ */

test('P7 one gym\'s provider failure pauses that service for every gym; other services carry on; one trial request after the cooldown', async () => {
  const db = await memDb();
  for (const org of ['p7a', 'p7b']) {
    await gym(db, org);
    for (let i = 0; i < 2; i++) await addMember(db, org, { lastVisit: 9 });
    await voiceCampaign(db, org);
    await engine.planOrg(db, org, { at: noon });
  }
  let requests = 0;
  const down = async () => { requests += 1; throw Object.assign(new Error('Placing the call failed (503)'), { status: 502, upstream: 503 }); };
  const ok = async ({ seed }) => { requests += 1; return { ref: `CA_${seed}`, simulated: { status: 'no_answer', duration: 0 } }; };
  await withStub(mock.telephony, 'placeMessageCall', down, () => engine.dispatchOrg(db, 'p7a', { at: noon }));
  assert.equal(requests, 1);

  // Gym B never sends a request into the same failure.
  const rb = await withStub(mock.telephony, 'placeMessageCall', ok, () => engine.dispatchOrg(db, 'p7b', { at: new Date(noon.getTime() + 30_000) }));
  assert.deepEqual({ placed: rb.placed, held: rb.held_for_outage }, { placed: 0, held: 2 });
  assert.equal(requests, 1);
  // Other services are independent.
  assert.equal((await health.admit(db, ['test:sms'], new Map(), noon.getTime() + 30_000)).ok, true);
  assert.equal((await health.admit(db, ['test:call'], new Map(), noon.getTime() + 30_000)).ok, false);

  // After the cooldown exactly one worker gets the trial.
  const t = noon.getTime() + 61_000;
  const w1 = await health.admit(db, ['test:call'], new Map(), t);
  const w2 = await health.admit(db, ['test:call'], new Map(), t);
  assert.deepEqual([w1.ok, w1.probes, w2.ok], [true, ['test:call'], false]);
  await health.releaseProbe(db, 'test:call', t);                                // that contact was skipped: the next may try

  // Gym B's first contact is the trial; it succeeds, so the rest follow.
  const rb2 = await withStub(mock.telephony, 'placeMessageCall', ok, () => engine.dispatchOrg(db, 'p7b', { at: new Date(noon.getTime() + 2 * MIN) }));
  assert.equal(rb2.placed, 2);
  assert.equal((await db.q1(`SELECT state FROM followup_provider_health WHERE service = 'test:call'`)).state, 'healthy');

  // A failed trial re-opens it for twice as long.
  const s = noon.getTime() + 10 * MIN;
  await health.tripProvider(db, { service: 'test:sms', reason: 'outage', atMs: s });
  assert.equal(await health.peekService(db, 'test:sms', s + 59_000), 'blocked');
  assert.equal(await health.claimProbe(db, 'test:sms', s + MIN), true);
  await health.tripProvider(db, { service: 'test:sms', reason: 'outage', atMs: s + MIN });
  assert.equal(num((await db.q1(`SELECT failures FROM followup_provider_health WHERE service = 'test:sms'`)).failures), 2);
  assert.equal(await health.peekService(db, 'test:sms', s + 2 * MIN), 'blocked');
  assert.equal(await health.peekService(db, 'test:sms', s + 3 * MIN), 'probe');
  assert.deepEqual([1, 2, 3, 6, 10].map((f) => health.cooldownMs(f) / MIN), [1, 2, 4, 30, 30]);
});

/* ═══════════════════════ P8: the founder's reconciliation view ═══════════════════════ */

test('P8 a founder decision on a call that a call back is waiting for hands that call back to staff, never to the dialler', async () => {
  const api = await startApi();
  try {
    const { db } = api;
    await gym(db, 'p8cb');
    const m = await addMember(db, 'p8cb', { lastVisit: 9 });
    const T0 = Date.now() - 40 * MIN;
    const ts = new Date(T0).toISOString();
    await db.run(`INSERT INTO followup_callbacks (id, org_id, client_id, channel, status, mode, attempts, max_attempts, last_job_id, scheduled_for, created_at, updated_at)
                  VALUES ('cb_p8', 'p8cb', ?, 'call', 'processing', 'call', 1, 2, 'p8cbj', ?, ?, ?)`, [m.cid, ts, ts, ts]);
    await heldJob(db, { id: 'p8cbj', org: 'p8cb', since: T0, clientId: m.cid, callbackId: 'cb_p8', to: m.phone });
    await engine.sweep(db, 'p8cb', { telephony: tel(async () => null), at: T0 + 35 * MIN });
    const it = await item(db, 'p8cbj');
    assert.equal(it.kind, 'unknown_outcome');
    const r = await api.call('POST', `/api/console/communication/reconciliation/${it.id}/resolve`, admin(), { action: 'write_off', note: 'Plivo has no record of it' });
    assert.equal(r.status, 200);
    const cb = await db.q1(`SELECT * FROM followup_callbacks WHERE id = 'cb_p8'`);
    assert.deepEqual({ mode: cb.mode, status: cb.status }, { mode: 'human', status: 'new' });
    assert.equal((await getJob(db, 'p8cbj')).status, 'failed');
    assert.equal(await bal(db, 'p8cb'), 10, 'the hold went back');
  } finally { await api.close(); }
});

test('P8 the founder sees ONE unresolved contact, with what it may owe; charges (capped) or writes off; both audited; resumes a provider', async () => {
  const api = await startApi();
  try {
    const { db } = api;
    await gym(db, 'p8', { 'voice:standard': 10 }, { 'voice:standard': 50 });   // Rs 5 a minute
    const T0 = Date.now() - 40 * MIN;
    await heldJob(db, { id: 'p8a', org: 'p8', ref: 'CA_p8a', since: T0 });
    await engine.sweep(db, 'p8', { telephony: tel(async () => { throw providerDown(); }), at: Date.now() });
    const A = admin();

    let res = await api.call('GET', '/api/console/communication/reconciliation', A);
    assert.equal(res.status, 200);
    assert.equal(res.json.summary.open, 1);
    assert.equal(res.json.summary.by_kind.lookup_failed, 1);
    assert.equal(res.json.summary.potential_owed_inr, 10, 'its authorised 2 minutes at Rs 5');
    assert.equal(res.json.items.length, 1);
    const it = res.json.items[0];
    assert.deepEqual({ job: it.job_id, gym: it.gym_name, ref: it.provider_ref, held: num(it.units_held) }, { job: 'p8a', gym: 'Gym p8', ref: 'CA_p8a', held: 2 });
    assert.ok(it.events.length >= 1);
    assert.ok(!JSON.stringify(res.json).includes('+919876511111'), 'no member numbers');

    const h = await api.call('GET', '/api/console/communication/health', A);
    const alert = h.json.alerts.find((a) => a.code === 'reconciliation_open');
    assert.ok(alert, 'a single item raises the alert');
    assert.match(alert.text, /^1 contact /);
    assert.equal(h.json.reconciliation.open, 1);

    for (const who of [owner('p8'), { sub: 'trainer_p8', role: 'TRAINER', org: 'p8' }]) {
      assert.equal((await api.call('GET', '/api/console/communication/reconciliation', who)).status, 403);
      assert.equal((await api.call('POST', `/api/console/communication/reconciliation/${it.id}/resolve`, who, { action: 'write_off', note: 'Not ours' })).status, 403);
    }

    const detail = await api.call('GET', `/api/console/communication/reconciliation/${it.id}`, A);
    assert.deepEqual(detail.json.ledger.map((l) => l.reason), ['hold']);

    // Charge: never above the authorised maximum; what was held counts.
    let r = await api.call('POST', `/api/console/communication/reconciliation/${it.id}/resolve`, A, { action: 'charge', units: 3, note: 'Plivo call log shows 70 s' });
    assert.equal(r.status, 422);
    assert.equal((await item(db, 'p8a')).status, 'open', 'a refused charge changes nothing');
    r = await api.call('POST', `/api/console/communication/reconciliation/${it.id}/resolve`, A, { action: 'charge', units: 2, note: 'Plivo call log shows 70 s' });
    assert.equal(r.status, 200);
    assert.equal(r.json.charged, 2);
    const j = await getJob(db, 'p8a');
    assert.deepEqual({ status: j.status, units: num(j.units), held: num(j.units_held) }, { status: 'completed', units: 2, held: 0 });
    assert.equal(await bal(db, 'p8'), 8);
    const settled = await item(db, 'p8a');
    assert.deepEqual({ status: settled.status, by: settled.resolved_by, how: settled.resolution }, { status: 'resolved', by: 'founder', how: 'founder:charge' });
    assert.equal((await api.call('POST', `/api/console/communication/reconciliation/${it.id}/resolve`, A, { action: 'charge', units: 2, note: 'Clicked twice by mistake' })).status, 409);
    const audit = await db.q(`SELECT * FROM admin_audit_logs WHERE entity_type = 'followup_reconciliations' AND entity_id = ?`, [it.id]);
    assert.equal(audit.length, 1);
    assert.equal(audit[0].action, 'ai_comms_reconciliation_charge');
    assert.equal(JSON.parse(audit[0].after_json).charged, 2);
    await engine.sweep(db, 'p8', { telephony: tel(async () => null), at: Date.now() + 10 * MIN });
    assert.equal((await item(db, 'p8a')).status, 'resolved', 'the sweep never reopens a decided item');

    // Write off a released one: nothing charged, audited.
    await heldJob(db, { id: 'p8b', org: 'p8', ref: 'CA_p8b', since: Date.now() - 7 * HOUR });
    await engine.sweep(db, 'p8', { telephony: tel(async () => null), at: Date.now() });
    assert.equal(await bal(db, 'p8'), 8, 'released at the window');
    const b = await item(db, 'p8b');
    r = await api.call('POST', `/api/console/communication/reconciliation/${b.id}/resolve`, A, { action: 'write_off', note: 'No record at Plivo' });
    assert.equal(r.status, 200);
    assert.equal((await item(db, 'p8b')).status, 'written_off');
    assert.equal(await bal(db, 'p8'), 8);
    assert.match((await getJob(db, 'p8b')).error, /^Written off by Barbell/);
    assert.equal((await db.q(`SELECT id FROM admin_audit_logs WHERE action = 'ai_comms_reconciliation_write_off' AND entity_id = ?`, [b.id])).length, 1);

    // A minimum already charged: the founder's charge adds only the difference, as one adjustment.
    await heldJob(db, { id: 'p8c', org: 'p8', ref: 'CA_p8c', since: T0 });
    await wallet.settleJob(db, await getJob(db, 'p8c'), { used: 1 });
    await recon.openItem(db, await getJob(db, 'p8c'), { kind: 'duration_missing', error: engine.UNKNOWN_DURATION_NOTE });
    const c = await item(db, 'p8c');
    r = await api.call('POST', `/api/console/communication/reconciliation/${c.id}/resolve`, A, { action: 'charge', units: 2, note: 'Ran 1 min 40 s per Plivo' });
    assert.equal(r.status, 200);
    assert.equal(r.json.charged, 1);
    const adj = await ledger(db, 'p8c', 'adjustment');
    assert.deepEqual(adj.map((x) => num(x.delta)), [-1]);
    assert.equal(num((await getJob(db, 'p8c')).units), 2);

    // Late results and adjustments are summed; a connected AI call with no transcript is listed.
    const ts = new Date().toISOString();
    await db.run(`INSERT INTO followup_conversations (id, org_id, job_id, status, simulated, created_at, updated_at, ended_at) VALUES ('fcv_p8', 'p8', 'fj_p8_conv', 'completed', 0, ?, ?, ?)`, [ts, ts, ts]);
    res = await api.call('GET', '/api/console/communication/reconciliation?status=all', A);
    assert.equal(res.json.summary.open, 0);
    assert.equal(res.json.items.length, 3);
    assert.deepEqual(res.json.summary.adjustments_7d, { count: 1, units: 1, inr: num(adj[0].charge_inr) });
    assert.equal(res.json.summary.missing_transcripts_7d, 1);
    assert.equal(res.json.missing_transcripts[0].job_id, 'fj_p8_conv');
    assert.equal((await api.call('GET', '/api/console/communication/health', A)).json.alerts.find((a) => a.code === 'reconciliation_open'), undefined);

    // Refused credentials: a critical alert per paused service; the founder resumes it, audited.
    await health.tripProvider(db, { service: 'plivo:call', reason: 'auth', error: 'Placing the call failed (401)', orgId: 'p8' });
    const paused = (await api.call('GET', '/api/console/communication/health', A)).json.alerts.filter((a) => a.code === 'provider_paused');
    assert.equal(paused.length, 2, 'calls and WhatsApp');
    assert.ok(paused.every((a) => a.level === 'critical'));
    assert.equal((await api.call('POST', '/api/console/communication/providers/nope/reset', A)).status, 404);
    assert.equal((await api.call('POST', `/api/console/communication/providers/${encodeURIComponent('plivo:fax')}/reset`, A)).status, 404);
    assert.equal((await api.call('POST', '/api/console/communication/providers/plivo/reset', owner('p8'))).status, 403);
    const reset = await api.call('POST', '/api/console/communication/providers/plivo/reset', A);
    assert.equal(reset.status, 200);
    assert.ok(reset.json.providers.filter((p) => p.provider === 'plivo').every((p) => p.state === 'healthy'));
    const log = await db.q1(`SELECT * FROM admin_audit_logs WHERE action = 'ai_comms_provider_reset'`);
    assert.equal(log.entity_id, 'plivo');
    assert.equal(JSON.parse(log.before_json).length, 2);
  } finally { await api.close(); }
});
