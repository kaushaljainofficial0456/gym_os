// ============================================================
// ACCESS EVENTS UNDER CONCURRENCY
//
// A door controller, a vendor cloud or the poller can deliver the same
// event several times at once (a retry fired before the first answer
// came back; two serverless instances). Run with TEST_DATABASE_URL set
// for the case that matters: a warm PostgreSQL pool, where the requests
// really do run in parallel. On SQLite the same calls interleave at
// every await on one connection, which exercises the same race path.
//
// What holds, and is asserted:
//   - with a provider (every production caller passes one), N identical
//     deliveries store one event, open one visit, and every duplicate
//     points at the stored event. The unique index on
//     (org_id, provider_id, external_event_id) is what guarantees it.
//   - with NO provider (null, omitted or ''), the same holds. That index
//     cannot cover it (NULLs are distinct in both engines), so the row id
//     is derived from (org, event id) and the primary key guarantees it.
//   - at a gym with no branches (branch_id NULL), N simultaneous entries
//     with different ids open one visit. idx_presence_one_open cannot
//     cover it (same NULL rule); idx_presence_one_open_no_branch does,
//     created by scripts/lib/accessIntegritySchema.js as db:init does.
//   - N simultaneous exits close the visit once and record one -1.
//   - an event whose processing failed (ERROR) is processed by the next
//     redelivery; N simultaneous redeliveries, racing the maintenance
//     sweep, process it exactly once (one atomic claim; see
//     services/access/ingest.js retryStoredEvent).
//
// The crash, lease, partial-effect and replay cases are in
// accessRetry.test.js.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { ingestAccessEvent } from '../src/services/access/ingest.js';
import { memDb } from './helpers/followupsDb.js';
import { PG_URL, pgPoolDb } from './helpers/accessDb.js';
import { applyAccessIntegritySqlite, applyAccessIntegrityPg } from '../scripts/lib/accessIntegritySchema.js';

const ts = '2026-01-01T00:00:00Z';
const N = 8;

/** A database where calls really run concurrently: a warm pool on PostgreSQL. */
async function concurrentDb(t) {
  let db;
  if (PG_URL) {
    const pool = await pgPoolDb({ max: N + 4, t });
    db = pool.db;
    await applyAccessIntegrityPg((sql) => pool.admin.query(sql)); // what init-db.js adds
  } else {
    db = await memDb();
    applyAccessIntegritySqlite(db.raw);
  }
  await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?,?,?,?)', ['o1', 'Gym', 'gym', ts]);
  await db.run('INSERT INTO gym_settings (org_id, crowd_capacity) VALUES (?,?)', ['o1', 100]);
  await db.run(`INSERT INTO access_providers (id, org_id, provider_key, display_name, status, created_at, updated_at)
                VALUES ('p1','o1','generic_webhook','Main door','ACTIVE',?,?)`, [ts, ts]);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at)
                VALUES ('u0','o1','u0@x.in','x','CLIENT','Member',1,?)`, [ts]);
  await db.run("INSERT INTO clients (id, user_id, org_id, created_at) VALUES ('c0','u0','o1',?)", [ts]);
  // The same member under the door's provider, and under no provider.
  for (const [id, providerId, ext] of [['m1', 'p1', 'ext0'], ['m2', null, 'any0']]) {
    await db.run(`INSERT INTO access_member_mappings (id, org_id, user_id, client_id, provider_id, external_user_id, created_at, updated_at)
                  VALUES (?,?,?,?,?,?,?,?)`, [id, 'o1', 'u0', 'c0', providerId, ext, ts, ts]);
  }
  return db;
}

const count = async (db, sql) => Number((await db.q1(sql)).n);
const openVisits = (db) => count(db, "SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE status = 'OPEN'");
const atOnce = (fn) => Promise.all(Array.from({ length: N }, (_, i) => fn(i)));
const tenMinutesAgo = () => new Date(Date.now() - 10 * 60 * 1000).toISOString();

test(`${N} copies of one event delivered at once are stored once`, async (t) => {
  const db = await concurrentDb(t);
  const occurredAt = tenMinutesAgo();
  const results = await atOnce(() => ingestAccessEvent(db, {
    orgId: 'o1', providerId: 'p1', externalUserId: 'ext0', externalEventId: 'same-1', eventType: 'ENTRY', occurredAt,
  }));

  const accepted = results.filter((r) => r.status === 'accepted');
  const duplicates = results.filter((r) => r.status === 'duplicate');
  assert.equal(accepted.length, 1, JSON.stringify(results.map((r) => r.status)));
  assert.equal(duplicates.length, N - 1);
  assert.ok(duplicates.every((r) => r.eventId === accepted[0].eventId), 'every duplicate points at the stored event');
  assert.ok(duplicates.every((r) => r.occupancyDelta === 0));
  assert.equal(await count(db, 'SELECT COUNT(*) AS n FROM access_events'), 1);
  assert.equal(await openVisits(db), 1);
});

test(`${N} different events delivered at once are all stored`, async (t) => {
  // The other side of the same guarantee: the race path must not merge
  // events that are genuinely different. Two members, four scans each.
  const db = await concurrentDb(t);
  await db.run(`INSERT INTO access_member_mappings (id, org_id, user_id, client_id, provider_id, external_user_id, created_at, updated_at)
                VALUES ('m3','o1',NULL,NULL,'p1','ext-unmapped',?,?)`, [ts, ts]);
  const base = Date.now() - 60 * 60 * 1000;
  const results = await atOnce((i) => ingestAccessEvent(db, {
    orgId: 'o1', providerId: 'p1', externalUserId: i % 2 ? 'ext0' : 'ext-unmapped', externalEventId: `evt-${i}`,
    eventType: 'ENTRY', occurredAt: new Date(base + i * 1000).toISOString(),
  }));
  assert.ok(results.every((r) => r.status === 'accepted'), JSON.stringify(results.map((r) => r.status)));
  assert.equal(await count(db, 'SELECT COUNT(*) AS n FROM access_events'), N);
});

/* ── events with no provider ───────────────────────────────────────── */

// Omitted, null and '' are all "no provider", and all must deduplicate.
for (const [label, providerArg] of [['null', { providerId: null }], ['omitted', {}], ["''", { providerId: '' }]]) {
  test(`${N} copies of one event with NO provider (${label}) are stored once`, async (t) => {
    const db = await concurrentDb(t);
    const occurredAt = tenMinutesAgo();
    const results = await atOnce(() => ingestAccessEvent(db, {
      orgId: 'o1', ...providerArg, externalUserId: 'any0', externalEventId: 'same-2', eventType: 'ENTRY', occurredAt,
    }));
    const accepted = results.filter((r) => r.status === 'accepted');
    assert.equal(accepted.length, 1, JSON.stringify(results.map((r) => r.status)));
    assert.ok(results.every((r) => r.eventId === accepted[0].eventId), 'every duplicate points at the stored event');
    assert.equal(await count(db, 'SELECT COUNT(*) AS n FROM access_events'), 1);
    assert.equal(await count(db, 'SELECT COUNT(*) AS n FROM access_events WHERE provider_id IS NULL'), 1);
    assert.equal(await openVisits(db), 1);
  });
}

test('with no provider, a later redelivery is a duplicate, and the scope is the gym', async (t) => {
  const db = await concurrentDb(t);
  await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?,?,?,?)', ['o2', 'Other gym', 'other', ts]);
  const event = { orgId: 'o1', externalUserId: 'any0', externalEventId: 'np-1', eventType: 'ENTRY', occurredAt: tenMinutesAgo() };
  const first = await ingestAccessEvent(db, event);
  const again = await ingestAccessEvent(db, { ...event, providerId: '' });
  assert.equal(first.status, 'accepted');
  assert.equal(again.status, 'duplicate');
  assert.equal(again.eventId, first.eventId);
  // The same id at another gym is another event.
  const elsewhere = await ingestAccessEvent(db, { ...event, orgId: 'o2' });
  assert.equal(elsewhere.status, 'accepted');
  assert.notEqual(elsewhere.eventId, first.eventId);
  // And under a provider it is that provider's event, not this one.
  const underProvider = await ingestAccessEvent(db, { ...event, providerId: 'p1', externalUserId: 'ext0' });
  assert.equal(underProvider.status, 'accepted');
  assert.equal(await count(db, 'SELECT COUNT(*) AS n FROM access_events'), 3);
});

test('a provider-less event row still has a UUID-shaped id; provider events keep random ids', async (t) => {
  const db = await concurrentDb(t);
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
  const at = tenMinutesAgo();
  const np = await ingestAccessEvent(db, { orgId: 'o1', externalUserId: 'any0', externalEventId: 'shape-1', eventType: 'DENIED', occurredAt: at });
  assert.match(np.eventId, uuid);
  const p = await ingestAccessEvent(db, { orgId: 'o1', providerId: 'p1', externalUserId: 'ext0', externalEventId: 'shape-1', eventType: 'DENIED', occurredAt: at });
  assert.match(p.eventId, uuid);
  assert.notEqual(p.eventId, np.eventId);
  // Events with no id at all are not deduplicated, with or without a provider.
  const a = await ingestAccessEvent(db, { orgId: 'o1', externalUserId: 'any0', eventType: 'DENIED', occurredAt: at });
  const b = await ingestAccessEvent(db, { orgId: 'o1', externalUserId: 'any0', eventType: 'DENIED', occurredAt: at });
  assert.equal(a.status, 'accepted');
  assert.equal(b.status, 'accepted');
  assert.notEqual(a.eventId, b.eventId);
});

test(`${N} copies of an event with an unusable timestamp are recorded once, and never throw`, async (t) => {
  const db = await concurrentDb(t);
  for (const providerId of ['p1', null]) {
    const results = await atOnce(() => ingestAccessEvent(db, {
      orgId: 'o1', providerId, externalUserId: 'ext0', externalEventId: `bad-time-${providerId}`, eventType: 'ENTRY', occurredAt: 'not a time',
    }));
    assert.equal(results.filter((r) => r.status === 'rejected').length, 1, JSON.stringify(results.map((r) => r.status)));
    assert.equal(results.filter((r) => r.status === 'duplicate').length, N - 1);
  }
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM access_events WHERE processing_status = 'REJECTED'"), 2);
});

/* ── known gaps, recorded as todo ──────────────────────────────────── */

/* ── a gym without branches (branch_id NULL) ───────────────────────── */

const visitStatuses = async (db) => Object.fromEntries((await db.q(
  'SELECT processing_status AS s, COUNT(*) AS n FROM access_events GROUP BY processing_status')).map((r) => [r.s, Number(r.n)]));

test(`at a gym with no branches, ${N} simultaneous entries open one visit`, async (t) => {
  // One arrival reported under several ids at once: a face and a
  // fingerprint match on the same scan, two readers, or the poller and a
  // webhook both delivering it.
  const db = await concurrentDb(t);
  const occurredAt = tenMinutesAgo();
  const results = await atOnce((i) => ingestAccessEvent(db, {
    orgId: 'o1', providerId: 'p1', externalUserId: 'ext0', externalEventId: `scan-${i}`, eventType: 'ENTRY', occurredAt,
  }));
  assert.equal(await openVisits(db), 1);
  assert.equal(results.filter((r) => r.outcome === 'entered').length, 1, JSON.stringify(results.map((r) => r.outcome)));
  assert.equal(results.filter((r) => r.outcome === 'duplicate_entry').length, N - 1);
  assert.equal(results.reduce((sum, r) => sum + r.occupancyDelta, 0), 1, 'occupancy moved by exactly one');
  // Every scan is still on record, each with the reason it moved nothing.
  assert.deepEqual(await visitStatuses(db), { PROCESSED: 1, IGNORED_DUPLICATE: N - 1 });
});

test(`at a gym with no branches, ${N} simultaneous re-entries after a missed exit replace the visit once`, async (t) => {
  const db = await concurrentDb(t);
  const fiveHoursAgo = new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString();
  const first = await ingestAccessEvent(db, {
    orgId: 'o1', providerId: 'p1', externalUserId: 'ext0', externalEventId: 'morning', eventType: 'ENTRY', occurredAt: fiveHoursAgo,
  });
  assert.equal(first.outcome, 'entered');
  const occurredAt = tenMinutesAgo();
  await atOnce((i) => ingestAccessEvent(db, {
    orgId: 'o1', providerId: 'p1', externalUserId: 'ext0', externalEventId: `back-${i}`, eventType: 'ENTRY', occurredAt,
  }));
  assert.equal(await openVisits(db), 1);
  const morning = await db.q1("SELECT status, closure_reason FROM gym_presence_sessions WHERE entered_at = ?", [fiveHoursAgo]);
  assert.deepEqual({ ...morning }, { status: 'CLOSED', closure_reason: 'next_entry_reconciliation' });
});

test(`${N} simultaneous exits close the one visit once`, async (t) => {
  const db = await concurrentDb(t);
  await ingestAccessEvent(db, {
    orgId: 'o1', providerId: 'p1', externalUserId: 'ext0', externalEventId: 'in', eventType: 'ENTRY', occurredAt: tenMinutesAgo(),
  });
  const occurredAt = new Date(Date.now() - 60 * 1000).toISOString();
  const results = await atOnce((i) => ingestAccessEvent(db, {
    orgId: 'o1', providerId: 'p1', externalUserId: 'ext0', externalEventId: `out-${i}`, eventType: 'EXIT', occurredAt,
  }));
  assert.equal(await openVisits(db), 0);
  assert.equal(await count(db, "SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE status = 'CLOSED'"), 1);
  // One exit closes it. The rest -- including any that read the same open
  // visit before it was closed -- are duplicates and record no second -1.
  const exited = results.filter((r) => r.outcome === 'exited');
  assert.equal(exited.length, 1, JSON.stringify(results.map((r) => r.outcome)));
  assert.equal(results.filter((r) => r.outcome === 'duplicate_exit').length, N - 1);
  assert.equal(results.reduce((sum, r) => sum + r.occupancyDelta, 0), -1);
  const closed = await db.q1("SELECT exit_event_id FROM gym_presence_sessions WHERE status = 'CLOSED'");
  assert.equal(closed.exit_event_id, exited[0].eventId);
});

test('one member at a branch and at no branch is still two visits (existing behaviour)', async (t) => {
  const db = await concurrentDb(t);
  await db.run("INSERT INTO branches (id, org_id, name, created_at, updated_at) VALUES ('b1','o1','North',?,?)", [ts, ts]);
  const occurredAt = tenMinutesAgo();
  await Promise.all([
    ingestAccessEvent(db, { orgId: 'o1', providerId: 'p1', branchId: 'b1', externalUserId: 'ext0', externalEventId: 'at-b1', eventType: 'ENTRY', occurredAt }),
    ingestAccessEvent(db, { orgId: 'o1', providerId: 'p1', externalUserId: 'ext0', externalEventId: 'no-branch', eventType: 'ENTRY', occurredAt }),
  ]);
  assert.equal(await openVisits(db), 2);
});

/* ── retrying an event whose processing failed ─────────────────────── */

/** db, with `run` throwing once on the statement that writes the visit. */
function failingOnce(db, match = /INSERT INTO gym_presence_sessions/i) {
  let failOnce = true;
  return {
    ...db,
    run: async (sql, p) => {
      if (failOnce && match.test(sql)) { failOnce = false; throw new Error('connection lost'); }
      return db.run(sql, p);
    },
  };
}

test('an event whose processing failed is processed when it is retried', async (t) => {
  const db = await concurrentDb(t);
  // Processing fails once, after the event row is written: a crash, a
  // serverless timeout, a dropped connection.
  const event = { orgId: 'o1', providerId: 'p1', externalUserId: 'ext0', externalEventId: 'crash-1', eventType: 'ENTRY', occurredAt: tenMinutesAgo() };
  await assert.rejects(ingestAccessEvent(failingOnce(db), event));

  const retry = await ingestAccessEvent(db, event);
  assert.equal(retry.status, 'accepted');
  assert.equal(await openVisits(db), 1);
});

test(`${N} simultaneous redeliveries of a failed event process it exactly once`, async (t) => {
  const db = await concurrentDb(t);
  const event = { orgId: 'o1', providerId: 'p1', externalUserId: 'ext0', externalEventId: 'crash-2', eventType: 'ENTRY', occurredAt: tenMinutesAgo() };
  await assert.rejects(ingestAccessEvent(failingOnce(db), event));

  const results = await atOnce(() => ingestAccessEvent(db, event));
  const retried = results.filter((r) => r.retried);
  assert.equal(retried.length, 1, JSON.stringify(results.map((r) => r.status)));
  assert.equal(results.filter((r) => r.status === 'duplicate').length, N - 1);
  assert.ok(results.every((r) => r.eventId === retried[0].eventId));
  assert.equal(await openVisits(db), 1);
  const row = await db.q1("SELECT processing_status, retry_count FROM access_events WHERE external_event_id = 'crash-2'");
  assert.equal(row.processing_status, 'PROCESSED');
  assert.equal(Number(row.retry_count), 1, 'claimed once');
});

test('redeliveries racing the maintenance sweep process a failed event exactly once', async (t) => {
  const db = await concurrentDb(t);
  const { retryStuckEvents } = await import('../src/services/access/ingest.js');
  const event = { orgId: 'o1', providerId: 'p1', externalUserId: 'ext0', externalEventId: 'crash-3', eventType: 'ENTRY', occurredAt: tenMinutesAgo() };
  await assert.rejects(ingestAccessEvent(failingOnce(db), event));

  const [sweeps, deliveries] = await Promise.all([
    Promise.all([retryStuckEvents(db, 'o1'), retryStuckEvents(db, 'o1')]),
    atOnce(() => ingestAccessEvent(db, event)),
  ]);
  const processed = sweeps.reduce((n, s) => n + s.retried, 0) + deliveries.filter((r) => r.retried).length;
  assert.equal(processed, 1);
  assert.equal(await openVisits(db), 1);
  assert.equal(Number((await db.q1("SELECT retry_count AS n FROM access_events WHERE external_event_id = 'crash-3'")).n), 1);
});
