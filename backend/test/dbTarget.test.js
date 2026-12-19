// Unit tests for the migration / deployment target guard (scripts/lib/dbTarget.js).
// The PostgreSQL end-to-end version is in dbCheckPg.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isLocalDatabase, requestedTarget, migrationDecision, deployDecision, ownLabel } from '../scripts/lib/dbTarget.js';

const ident = (over = {}) => ({ user: 'neondb_owner', db: 'neondb', timeline: 'tl-prod', schemaOwner: 'neondb_owner', isSchemaOwner: true, label: null, ...over });
const prodLabel = { environment: 'production', timeline: 'tl-prod' };

test('local databases are recognised by host only', () => {
  assert.equal(isLocalDatabase('postgres://u:p@localhost:5432/x'), true);
  assert.equal(isLocalDatabase('postgres://u:p@127.0.0.1/x'), true);
  assert.equal(isLocalDatabase('postgres://u:p@[::1]:5432/x'), true);
  assert.equal(isLocalDatabase('postgres://u:p@ep-x.ap-southeast-1.aws.neon.tech/x'), false);
  assert.equal(isLocalDatabase('postgres://u:p@localhost.evil.com/x'), false);
  assert.equal(isLocalDatabase('not a url'), false);
});

test('the target comes from --target or DB_TARGET', () => {
  assert.equal(requestedTarget(['node', 'x', '--target=Production'], {}), 'production');
  assert.equal(requestedTarget(['node', 'x'], { DB_TARGET: 'preview' }), 'preview');
  assert.equal(requestedTarget(['node', 'x'], {}), null);
});

test('db:init: refused in Vercel, refused for a non-owner role, refused without a target on a remote database', () => {
  assert.match(migrationDecision({ identity: ident(), target: 'production', local: false, onVercel: true }).reason, /Vercel/);
  assert.match(migrationDecision({ identity: ident({ isSchemaOwner: false, user: 'skos_app' }), target: 'production', local: false, onVercel: false }).reason, /does not own/);
  assert.match(migrationDecision({ identity: ident(), target: null, local: false, onVercel: false }).reason, /--target=production/);
  assert.match(migrationDecision({ identity: ident(), target: 'PROD; drop', local: false, onVercel: false }).reason, /short lowercase/);
});

test('db:init: the label must match; a first labelled run writes it; local needs none', () => {
  assert.deepEqual(migrationDecision({ identity: ident(), target: null, local: true, onVercel: false }), { ok: true, writeLabel: null });
  assert.deepEqual(migrationDecision({ identity: ident(), target: 'production', local: false, onVercel: false }), { ok: true, writeLabel: 'production' });
  assert.deepEqual(migrationDecision({ identity: ident({ label: prodLabel }), target: 'production', local: false, onVercel: false }), { ok: true, writeLabel: null });
  const wrong = migrationDecision({ identity: ident({ label: prodLabel }), target: 'preview', local: false, onVercel: false });
  assert.equal(wrong.ok, false);
  assert.match(wrong.reason, /labelled "production", not "preview"/);
  // A preview branch copied from production carries the label with the wrong timeline.
  const copy = ident({ timeline: 'tl-preview', label: prodLabel });
  assert.equal(ownLabel(copy), null);
  assert.deepEqual(migrationDecision({ identity: copy, target: 'preview', local: false, onVercel: false }), { ok: true, writeLabel: 'preview' });
  // A brand-new database (no users table yet) has no owner to compare.
  assert.equal(migrationDecision({ identity: ident({ isSchemaOwner: null }), target: 'preview', local: false, onVercel: false }).ok, true);
});

test('deploy: Preview on production fails, Production on a non-production database fails, unlabelled passes', () => {
  assert.equal(deployDecision({ identity: ident({ label: prodLabel }), vercelEnv: 'preview' }).ok, false);
  assert.equal(deployDecision({ identity: ident({ label: prodLabel }), vercelEnv: 'production' }).ok, true);
  assert.equal(deployDecision({ identity: ident({ label: { environment: 'preview', timeline: 'tl-prod' } }), vercelEnv: 'production' }).ok, false);
  assert.equal(deployDecision({ identity: ident(), vercelEnv: 'preview' }).ok, true, 'unlabelled: nothing to compare');
  assert.equal(deployDecision({ identity: ident({ timeline: 'tl-preview', label: prodLabel }), vercelEnv: 'preview' }).ok, true, 'copied label ignored');
  assert.equal(deployDecision({ identity: ident({ label: prodLabel }), vercelEnv: '' }).ok, true, 'local build');
});
