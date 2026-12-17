// ============================================================
// db:check (the gate in Vercel's build command) must require every
// table and column the code needs -- including the Manager Portal's own
// columns, which init-db.js adds through lib/managerPortalSchema.js rather
// than its MIGRATIONS list, and which db:check once never looked at.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRequired, mergeColumnList } from '../scripts/db-check.js';
import { MANAGER_PORTAL_COLUMNS } from '../scripts/lib/managerPortalSchema.js';

test('db:check requires every Manager Portal column init-db adds', () => {
  const required = buildRequired();
  const missing = MANAGER_PORTAL_COLUMNS
    .filter(([table, col]) => !required[table]?.includes(col))
    .map(([table, col]) => `${table}.${col}`);
  assert.deepEqual(missing, [], 'portal columns db:check would not notice missing');
  assert.ok(required.gym_settings.includes('health_form_in_app'));
  assert.ok(required.subscriptions.includes('lifecycle_status'));
});

test('db:check requires the Manager Portal tables, health declarations included', () => {
  const required = buildRequired();
  for (const t of ['health_declarations', 'payment_adjustments', 'gym_audit_logs', 'account_invites', 'member_notes', 'gym_leads', 'gym_memberships']) {
    assert.ok(Array.isArray(required[t]) && required[t].length > 0, `${t} is required`);
  }
  for (const c of ['org_id', 'client_id', 'answers_json', 'waiver_version', 'waiver_text', 'signed_name', 'source']) {
    assert.ok(required.health_declarations.includes(c), `health_declarations.${c} is required`);
  }
});

test('mergeColumnList adds only to known tables and never duplicates', () => {
  const t = mergeColumnList({ a: ['x'] }, [['a', 'x'], ['a', 'y'], ['nope', 'z']]);
  assert.deepEqual(t, { a: ['x', 'y'] });
});
