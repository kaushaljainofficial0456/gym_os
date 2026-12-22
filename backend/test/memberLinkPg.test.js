// Linking an existing Barbell account to a member the gym imported, on a
// real PostgreSQL server with row-level security enforced (every statement
// runs as a NOSUPERUSER NOBYPASSRLS role). SQLite has no RLS, so the two
// failures this guards against cannot be seen there:
//
//   1. The request runs under the CALLER's gym context (requireAuth ->
//      runWithOrg). For an account training alone that is the independent
//      org, which hid the gym's record from the link transaction: every
//      link from an independent account was refused as "already used".
//   2. health_declarations has a STRICT policy: with no gym context its
//      rows are invisible, so the merge neither moved them nor noticed them,
//      and deleting the gym's record cascaded them away.
//
// Self-skips without TEST_DATABASE_URL. NEVER point it at production.
import test from 'node:test';
import assert from 'node:assert/strict';
import { restrictedPgDb, PG_URL } from './helpers/followupsDb.js';
import { applyManagerPortalPg } from '../scripts/lib/managerPortalSchema.js';
import { applyMemberOnboardingPg } from '../scripts/lib/memberOnboardingSchema.js';
import { currentOrg, runWithOrg } from '../src/db.js';
import { linkExistingAccount } from '../src/services/onboarding/linkAccount.js';

test('postgres + RLS: linking an independent account keeps the gym\'s health declaration', { skip: !PG_URL && 'set TEST_DATABASE_URL to run against PostgreSQL' }, async (t) => {
  const { db: raw, admin, grant, whoami } = await restrictedPgDb({ t });
  await applyManagerPortalPg((s) => admin.query(s));
  await applyMemberOnboardingPg((s) => admin.query(s));
  await grant();
  assert.equal((await whoami()).bypass, false, 'statements run without BYPASSRLS');

  // Same rule as db.js: a transaction with no explicit org takes the
  // request's context (requireAuth's runWithOrg).
  const db = { ...raw, tx: (fn, opts = {}) => raw.tx(fn, { ...opts, orgId: opts.orgId || currentOrg() || undefined }) };

  const ts = '2026-12-01T00:00:00Z';
  await db.run(`INSERT INTO organizations (id, name, slug, type, created_at) VALUES ('G', 'Gym G', 'gym-g', 'gym', ?)`, [ts]);
  await db.run(`INSERT INTO organizations (id, name, slug, type, created_at) VALUES ('IND', 'Independent', 'independent', 'independent', ?)`, [ts]);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES ('owner_G', 'G', 'owner@g.in', 'x', 'GYM_OWNER', 'Owner', 1, ?)`, [ts]);
  // The person: trains alone, has their own member record.
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, email_verified, created_at) VALUES ('u1', 'IND', 'asha@example.in', 'x', 'CLIENT', 'Asha', 1, 1, ?)`, [ts]);
  await db.run(`INSERT INTO clients (id, user_id, org_id, created_at) VALUES ('c_own', 'u1', 'IND', ?)`, [ts]);
  // The gym's imported copy of the same person: no login, a note, a signed declaration.
  await db.run(`INSERT INTO clients (id, user_id, org_id, display_name, email, created_at) VALUES ('c_imp', NULL, 'G', 'Asha', 'asha@example.in', ?)`, [ts]);
  await db.run(`INSERT INTO member_notes (id, org_id, client_id, body, created_at) VALUES ('n1', 'G', 'c_imp', 'knee', ?)`, [ts]);
  await db.tx((tx) => tx.run(`INSERT INTO health_declarations (id, org_id, client_id, answers_json, details, flagged, waiver_version, waiver_text, signed_name, source, created_at)
    VALUES ('h1', 'G', 'c_imp', '{}', 'asthma', 1, 'v1', 'w', 'Asha', 'DESK', ?)`, [ts]), { orgId: 'G' });

  // The request is the member's own, signed in under the independent org.
  const out = await runWithOrg('IND', () => linkExistingAccount(db, { userId: 'u1', orgId: 'G', clientId: 'c_imp', via: 'test', ip: '127.0.0.1' }));
  assert.equal(out.ok, true, `link succeeds from an independent account (got ${JSON.stringify(out)})`);
  assert.equal(out.clientId, 'c_own');
  assert.equal(out.merged, true);

  assert.equal(await db.q1(`SELECT id FROM clients WHERE id = 'c_imp'`), null, 'the gym\'s copy is gone');
  const own = await db.q1(`SELECT org_id FROM clients WHERE id = 'c_own'`);
  assert.equal(own.org_id, 'G', 'the member record moved into the gym');
  assert.equal((await db.q1(`SELECT org_id FROM users WHERE id = 'u1'`)).org_id, 'G');
  assert.equal((await db.q1(`SELECT client_id FROM member_notes WHERE id = 'n1'`)).client_id, 'c_own', 'gym notes moved');
  const decl = await db.tx((tx) => tx.q1(`SELECT client_id, details FROM health_declarations WHERE id = 'h1'`), { orgId: 'G' });
  assert.ok(decl, 'the health declaration still exists');
  assert.equal(decl.client_id, 'c_own', 'and now belongs to the linked member');

  // Context is not left set: after the link, a no-context read of a strict
  // table still sees nothing (the policy is untouched).
  assert.equal(Number((await db.q1('SELECT COUNT(*) AS n FROM health_declarations')).n), 0);
});
