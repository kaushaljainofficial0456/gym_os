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
//
// What does not hold yet, recorded as `todo` tests: they run, and show
// in the output as TODO, but cannot fail the build. Each needs a schema
// or ingest change, which is a decision of its own:
//   - at a gym with no branches (branch_id NULL), the "one open visit"
//     index does not apply either, so simultaneous ENTRY events with
//     different ids can open more than one visit for one member;
//   - the event row is stored before it is processed. If processing
//     fails in between, the row stays PENDING and every retry is
//     answered "duplicate": the visit is never recorded.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { ingestAccessEvent } from '../src/services/access/ingest.js';
import { memDb } from './helpers/followupsDb.js';
import { PG_URL, pgPoolDb } from './helpers/accessDb.js';

const ts = '2026-01-01T00:00:00Z';
const N = 8;

/** A database where calls really run concurrently: a warm pool on PostgreSQL. */
async function concurrentDb(t) {
  const db = PG_URL ? (await pgPoolDb({ max: N + 4, t })).db : await memDb();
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

test(`known gap: at a gym with no branches, ${N} simultaneous entries open one visit`, {
  todo: 'idx_presence_one_open is (org_id, branch_id, user_id) and NULL branch_id values are distinct',
}, async (t) => {
  // One arrival reported under several ids at once: a face and a
  // fingerprint match on the same scan, two readers, or the poller and a
  // webhook both delivering it.
  const db = await concurrentDb(t);
  const occurredAt = tenMinutesAgo();
  await atOnce((i) => ingestAccessEvent(db, {
    orgId: 'o1', providerId: 'p1', externalUserId: 'ext0', externalEventId: `scan-${i}`, eventType: 'ENTRY', occurredAt,
  }));
  assert.equal(await openVisits(db), 1);
});

test('known gap: an event whose processing failed is processed when it is retried', {
  todo: 'the row is stored PENDING before processing; nothing re-processes a PENDING row, and a retry is a duplicate',
}, async (t) => {
  const db = await concurrentDb(t);
  // Processing fails once, after the event row is written: a crash, a
  // serverless timeout, a dropped connection.
  let failOnce = true;
  const flaky = {
    ...db,
    run: async (sql, p) => {
      if (failOnce && /INSERT INTO gym_presence_sessions/i.test(sql)) { failOnce = false; throw new Error('connection lost'); }
      return db.run(sql, p);
    },
  };
  flaky.tx = db.tx ? (fn) => db.tx(() => fn(flaky)) : undefined;
  const event = { orgId: 'o1', providerId: 'p1', externalUserId: 'ext0', externalEventId: 'crash-1', eventType: 'ENTRY', occurredAt: tenMinutesAgo() };
  await assert.rejects(ingestAccessEvent(flaky, event));

  const retry = await ingestAccessEvent(db, event);
  assert.equal(retry.status, 'accepted');
  assert.equal(await openVisits(db), 1);
});
