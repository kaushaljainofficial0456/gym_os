// ============================================================
// RETRYING ACCESS EVENTS WHOSE PROCESSING FAILED
//
// The event row is stored (PENDING) before it is processed. These tests
// break processing at each point it can break -- before the visit is
// written, after it, and so that even the failure mark is lost (a crash) --
// and check that the event is then processed exactly once: by the
// provider's redelivery, or by the maintenance sweep when no redelivery
// comes. Runs on SQLite, and on PostgreSQL with TEST_DATABASE_URL.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ingestAccessEvent, retryStuckEvents, PROCESSING_LEASE_MS, MAX_PROCESSING_RETRIES,
} from '../src/services/access/ingest.js';
import { runOrgMaintenance } from '../src/services/access/tick.js';
import { memDb } from './helpers/followupsDb.js';
import { applyAccessIntegritySqlite, applyAccessIntegrityPg } from '../scripts/lib/accessIntegritySchema.js';

const ts = '2026-01-01T00:00:00Z';
const minutesAgo = (m) => new Date(Date.now() - m * 60 * 1000).toISOString();

async function gymDb() {
  const db = await memDb();
  if (db.driver === 'postgres') {
    await db.exec('ALTER TABLE subscriptions ADD COLUMN IF NOT EXISTS lifecycle_status TEXT');
    await applyAccessIntegrityPg((s) => db.exec(s));
  } else {
    applyAccessIntegritySqlite(db.raw);
  }
  await db.run('INSERT INTO organizations (id, name, slug, timezone, created_at) VALUES (?,?,?,?,?)', ['o1', 'Gym', 'gym', 'Asia/Kolkata', ts]);
  await db.run('INSERT INTO gym_settings (org_id, crowd_capacity) VALUES (?,?)', ['o1', 100]);
  await db.run(`INSERT INTO access_providers (id, org_id, provider_key, display_name, status, created_at, updated_at)
                VALUES ('p1','o1','generic_webhook','Main door','ACTIVE',?,?)`, [ts, ts]);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
                VALUES ('u0','o1','u0@x.in','x','CLIENT','Member',1,?)`, [ts]);
  await db.run("INSERT INTO clients (id, user_id, org_id, created_at) VALUES ('c0','u0','o1',?)", [ts]);
  await db.run(`INSERT INTO access_member_mappings (id, org_id, user_id, client_id, provider_id, external_user_id, created_at, updated_at)
                VALUES ('m1','o1','u0','c0','p1','ext0',?,?)`, [ts, ts]);
  return db;
}

/**
 * The same database, but `run` throws for statements matching each rule,
 * `times` times (Infinity: always). Models a dropped connection or a crash
 * at exactly that statement; everything before it really happened.
 */
function breaking(db, rules) {
  const left = rules.map((r) => ({ ...r, times: r.times ?? 1 }));
  return {
    ...db,
    run: async (sql, p) => {
      const rule = left.find((r) => r.times > 0 && r.match.test(sql));
      if (rule) { rule.times -= 1; throw new Error('connection lost'); }
      return db.run(sql, p);
    },
  };
}
const AT_VISIT = /INSERT INTO gym_presence_sessions/i;
const AT_STATUS = /UPDATE access_events SET processing_status = \?/i;
const AT_ERROR_MARK = /SET processing_status = 'ERROR'/i;

const event = (over = {}) => ({
  orgId: 'o1', providerId: 'p1', externalUserId: 'ext0', externalEventId: 'evt-1', eventType: 'ENTRY', occurredAt: minutesAgo(10), ...over,
});
const row = (db, externalEventId = 'evt-1') => db.q1(
  'SELECT id, processing_status, error_reason, affected_occupancy, retry_count, processing_started_at FROM access_events WHERE external_event_id = ?',
  [externalEventId]);
const openVisits = async (db) => Number((await db.q1("SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE status = 'OPEN'")).n);
const visits = async (db) => Number((await db.q1('SELECT COUNT(*) AS n FROM gym_presence_sessions')).n);
/** Time passes for a stored row: its first attempt began `m` minutes ago. */
const age = (db, externalEventId, m) => db.run('UPDATE access_events SET received_at = ? WHERE external_event_id = ?', [minutesAgo(m), externalEventId]);

test('a failure while processing is recorded as ERROR, not left PENDING, and still reported to the caller', async () => {
  const db = await gymDb();
  await assert.rejects(ingestAccessEvent(breaking(db, [{ match: AT_VISIT }]), event()), /connection lost/);
  const r = await row(db);
  assert.equal(r.processing_status, 'ERROR');
  assert.match(r.error_reason, /processing failed/);
  assert.doesNotMatch(r.error_reason, /connection lost/, 'internal error text is logged, not shown in the owner queue');
  assert.equal(await openVisits(db), 0);
});

test('the provider redelivering a failed event processes it, once', async () => {
  const db = await gymDb();
  await assert.rejects(ingestAccessEvent(breaking(db, [{ match: AT_VISIT }]), event()));
  const retry = await ingestAccessEvent(db, event());
  assert.equal(retry.status, 'accepted');
  assert.equal(retry.outcome, 'entered');
  assert.equal(retry.retried, true);
  assert.equal(retry.occupancyDelta, 1);
  assert.equal(await openVisits(db), 1);
  const r = await row(db);
  assert.equal(r.processing_status, 'PROCESSED');
  assert.equal(r.retry_count, 1);
  assert.equal(r.id, retry.eventId, 'the stored event is the one processed; no second row');
  // Done now: a further redelivery is an ordinary duplicate.
  const again = await ingestAccessEvent(db, event());
  assert.equal(again.status, 'duplicate');
  assert.equal(await openVisits(db), 1);
});

test('a crash (even the failure mark is lost) leaves PENDING: in-flight until the lease lapses, then retried', async () => {
  const db = await gymDb();
  await assert.rejects(ingestAccessEvent(breaking(db, [{ match: AT_VISIT }, { match: AT_ERROR_MARK }]), event()));
  assert.equal((await row(db)).processing_status, 'PENDING');

  // Within the lease it may still be in progress elsewhere: not touched.
  assert.equal((await ingestAccessEvent(db, event())).status, 'duplicate');
  assert.equal(await openVisits(db), 0);

  await age(db, 'evt-1', PROCESSING_LEASE_MS / 60000 + 1);
  const retry = await ingestAccessEvent(db, event());
  assert.equal(retry.status, 'accepted');
  assert.equal(retry.outcome, 'entered');
  assert.equal(await openVisits(db), 1);
  assert.equal((await row(db)).processing_status, 'PROCESSED');
});

test('a crash after the visit was written is not applied twice when retried', async () => {
  const db = await gymDb();
  // The visit is written; the status update and the failure mark are lost.
  await assert.rejects(ingestAccessEvent(breaking(db, [{ match: AT_STATUS }, { match: AT_ERROR_MARK }]), event()));
  assert.equal(await openVisits(db), 1);
  assert.equal((await row(db)).processing_status, 'PENDING');

  await age(db, 'evt-1', PROCESSING_LEASE_MS / 60000 + 1);
  const retry = await ingestAccessEvent(db, event());
  // It IS the event that opened the visit -- not a duplicate of it.
  assert.equal(retry.outcome, 'entered');
  assert.equal(retry.occupancyDelta, 1);
  assert.equal(await visits(db), 1, 'no second visit');
  const r = await row(db);
  assert.equal(r.processing_status, 'PROCESSED');
  assert.equal(r.affected_occupancy, 1);
});

test('an exit that crashed after closing the visit is recorded as the exit when retried', async () => {
  const db = await gymDb();
  await ingestAccessEvent(db, event({ externalEventId: 'in', occurredAt: minutesAgo(60) }));
  await assert.rejects(ingestAccessEvent(breaking(db, [{ match: AT_STATUS }, { match: AT_ERROR_MARK }]),
    event({ externalEventId: 'out', eventType: 'EXIT', occurredAt: minutesAgo(5) })));
  assert.equal(await openVisits(db), 0, 'the visit was closed before the crash');
  await age(db, 'out', PROCESSING_LEASE_MS / 60000 + 1);
  const retry = await ingestAccessEvent(db, event({ externalEventId: 'out', eventType: 'EXIT', occurredAt: minutesAgo(5) }));
  assert.equal(retry.outcome, 'exited');
  assert.equal(retry.occupancyDelta, -1);
  assert.equal((await row(db, 'out')).processing_status, 'PROCESSED');
});

test(`a poison event is retried at most ${MAX_PROCESSING_RETRIES} times, then left ERROR for the owner`, async () => {
  const db = await gymDb();
  const broken = breaking(db, [{ match: AT_VISIT, times: Infinity }]);
  await assert.rejects(ingestAccessEvent(broken, event())); // the first attempt
  for (let i = 1; i <= MAX_PROCESSING_RETRIES; i++) {
    await assert.rejects(ingestAccessEvent(broken, event()), /connection lost/, `retry ${i}`);
  }
  const r = await row(db);
  assert.equal(r.processing_status, 'ERROR');
  assert.equal(r.retry_count, MAX_PROCESSING_RETRIES);
  // Out of retries: answered as a duplicate, without trying (or throwing) again.
  assert.equal((await ingestAccessEvent(broken, event())).status, 'duplicate');
  assert.equal((await retryStuckEvents(db, 'o1')).examined, 0);
});

test('maintenance retries ERROR and abandoned PENDING events, and leaves in-flight and old ones alone', async () => {
  const db = await gymDb();
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES ('u1','o1','u1@x.in','x','CLIENT','B',1,?)`, [ts]);
  await db.run("INSERT INTO clients (id, user_id, org_id, created_at) VALUES ('c1','u1','o1',?)", [ts]);
  await db.run(`INSERT INTO access_member_mappings (id, org_id, user_id, client_id, provider_id, external_user_id, created_at, updated_at)
                VALUES ('m2','o1','u1','c1','p1','ext1',?,?)`, [ts, ts]);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES ('u2','o1','u2@x.in','x','CLIENT','C',1,?)`, [ts]);
  await db.run(`INSERT INTO access_member_mappings (id, org_id, user_id, provider_id, external_user_id, created_at, updated_at)
                VALUES ('m3','o1','u2','p1','ext2',?,?)`, [ts, ts]);

  await assert.rejects(ingestAccessEvent(breaking(db, [{ match: AT_VISIT }]), event({ externalEventId: 'failed' })));
  await assert.rejects(ingestAccessEvent(breaking(db, [{ match: AT_VISIT }, { match: AT_ERROR_MARK }]),
    event({ externalEventId: 'crashed', externalUserId: 'ext1' })));
  await age(db, 'crashed', PROCESSING_LEASE_MS / 60000 + 1);
  await assert.rejects(ingestAccessEvent(breaking(db, [{ match: AT_VISIT }, { match: AT_ERROR_MARK }]),
    event({ externalEventId: 'in-flight', externalUserId: 'ext2' })));
  await assert.rejects(ingestAccessEvent(breaking(db, [{ match: AT_VISIT }]), event({ externalEventId: 'last-week', externalUserId: 'ext2', occurredAt: minutesAgo(7 * 24 * 60) })));
  await age(db, 'last-week', 7 * 24 * 60);

  // Through the real maintenance tick, as the cron / dashboard drive it.
  const summary = await runOrgMaintenance(db, 'o1', { tz: 'Asia/Kolkata' });
  assert.deepEqual(summary.stuckEvents, { examined: 2, retried: 2, failed: 0 });
  assert.equal((await row(db, 'failed')).processing_status, 'PROCESSED');
  assert.equal((await row(db, 'crashed')).processing_status, 'PROCESSED');
  assert.equal((await row(db, 'in-flight')).processing_status, 'PENDING', 'within its lease: not touched');
  assert.equal((await row(db, 'last-week')).processing_status, 'ERROR', 'older than the window: left for review');
  assert.equal(await openVisits(db), 2);

  // Idempotent: a second tick finds nothing new to do.
  assert.equal((await retryStuckEvents(db, 'o1')).retried, 0);
  assert.equal(await openVisits(db), 2);
});

test('an entry retried after the member left: the visit is recorded, and the exit that was a duplicate closes it', async () => {
  const db = await gymDb();
  await assert.rejects(ingestAccessEvent(breaking(db, [{ match: AT_VISIT }]), event({ externalEventId: 'in', occurredAt: minutesAgo(60) })));
  // With the entry missing, their exit had nobody to let out.
  const out = await ingestAccessEvent(db, event({ externalEventId: 'out', eventType: 'EXIT', occurredAt: minutesAgo(15) }));
  assert.equal(out.outcome, 'duplicate_exit');

  const summary = await retryStuckEvents(db, 'o1');
  assert.equal(summary.retried, 1);
  assert.equal(await openVisits(db), 0, 'they are not inside');
  const v = await db.q1('SELECT entered_at, exited_at, status, closure_reason FROM gym_presence_sessions');
  assert.equal(v.status, 'CLOSED');
  assert.equal(v.closure_reason, 'normal_exit');
  assert.ok(Date.parse(v.exited_at) > Date.parse(v.entered_at));
  assert.equal((await row(db, 'in')).processing_status, 'PROCESSED');
  assert.equal((await row(db, 'out')).processing_status, 'PROCESSED');
  assert.equal((await row(db, 'out')).affected_occupancy, -1);
});

test('an exit retried after the member came back: the old visit closes, and the re-entry opens a new one', async () => {
  const db = await gymDb();
  await ingestAccessEvent(db, event({ externalEventId: 'in', occurredAt: minutesAgo(120) }));
  await assert.rejects(ingestAccessEvent(breaking(db, [{ match: /UPDATE gym_presence_sessions/i }]),
    event({ externalEventId: 'out', eventType: 'EXIT', occurredAt: minutesAgo(90) })));
  // Still "inside", so their return was answered as a duplicate entry.
  assert.equal((await ingestAccessEvent(db, event({ externalEventId: 'back', occurredAt: minutesAgo(30) }))).outcome, 'duplicate_entry');

  await retryStuckEvents(db, 'o1');
  assert.equal(await openVisits(db), 1);
  const rows = await db.q('SELECT status, exited_at FROM gym_presence_sessions ORDER BY entered_at');
  assert.deepEqual(rows.map((r) => r.status), ['CLOSED', 'OPEN']);
  assert.equal((await row(db, 'back')).processing_status, 'PROCESSED');
});

test('an entry retried after a later visit was already recorded does not reopen anything', async () => {
  const db = await gymDb();
  await assert.rejects(ingestAccessEvent(breaking(db, [{ match: AT_VISIT }]), event({ externalEventId: 'scan-a', occurredAt: minutesAgo(60) })));
  // The same arrival read again under another id, then the way out.
  await ingestAccessEvent(db, event({ externalEventId: 'scan-b', occurredAt: minutesAgo(59) }));
  await ingestAccessEvent(db, event({ externalEventId: 'out', eventType: 'EXIT', occurredAt: minutesAgo(10) }));
  assert.equal(await openVisits(db), 0);

  await retryStuckEvents(db, 'o1');
  assert.equal(await openVisits(db), 0, 'no phantom visit from the past');
  assert.equal(await visits(db), 1);
  const r = await row(db, 'scan-a');
  assert.equal(r.processing_status, 'IGNORED_DUPLICATE');
  assert.match(r.error_reason, /superseded/);
});

test('before db:init adds the retry columns, a failed event is answered as before and nothing throws', async () => {
  const db = await gymDb();
  await db.exec('ALTER TABLE access_events DROP COLUMN processing_started_at');
  await db.exec('ALTER TABLE access_events DROP COLUMN retry_count');
  await assert.rejects(ingestAccessEvent(breaking(db, [{ match: AT_VISIT }]), event()));
  assert.equal((await db.q1('SELECT processing_status FROM access_events')).processing_status, 'ERROR');
  assert.equal((await ingestAccessEvent(db, event())).status, 'duplicate');
  assert.match((await retryStuckEvents(db, 'o1')).skipped, /run db:init/);
  // And the normal path does not depend on them at all.
  const ok = await ingestAccessEvent(db, event({ externalEventId: 'evt-2', occurredAt: minutesAgo(5) }));
  assert.equal(ok.status, 'accepted');
});
