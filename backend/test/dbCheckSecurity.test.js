// ============================================================
// db:check's row-level-security half, without a database: the
// requirements parsed from the real database/rls.sql, and the comparison
// against a catalog -- so every way a production database can be unsafe
// fails here, in the SQLite job, before anything is deployed.
// (dbCheckPg.test.js runs the same check against real PostgreSQL.)
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildRlsRequirements, parseRlsRequirements, compareSecurity, compareColumns, requiredIndexNames,
} from '../scripts/db-check.js';

const req = buildRlsRequirements();

/** A catalog exactly as a correctly migrated database reports it. */
function healthyCatalog() {
  const rls = new Map([...req.enabled].map((t) => [t, { enabled: true, forced: true }]));
  rls.set('users', rls.get('users') || { enabled: true, forced: true });
  const policies = [];
  for (const [table, wanted] of req.policies) {
    for (const [name, cmd] of wanted) policies.push({ table, name, cmd, roles: ['public'], permissive: 'PERMISSIVE' });
  }
  return {
    rls, policies,
    indexes: new Set(requiredIndexNames()),
    userRoleChecks: [`CHECK ((role = ANY (ARRAY['SUPER_ADMIN'::text, 'GYM_OWNER'::text, 'TRAINER'::text, 'CLIENT'::text, 'MANAGER'::text])))`],
  };
}

test('rls.sql parses into a complete, consistent requirement set', () => {
  assert.ok(req.enabled.size >= 100, `found ${req.enabled.size} RLS tables`);
  for (const t of req.enabled) {
    assert.ok(req.forced.has(t), `${t} is FORCED as well as enabled`);
    assert.ok(req.policies.get(t)?.size > 0, `${t} has at least one policy (RLS with none hides every row)`);
  }
  for (const t of ['payment_adjustments', 'gym_audit_logs', 'account_invites', 'member_notes', 'gym_leads']) {
    assert.equal(req.policies.get(t)?.get('tenant_isolation'), 'ALL', `${t}: tenant_isolation FOR ALL`);
  }
  assert.deepEqual([...req.policies.get('health_declarations')].sort(), [
    ['member_self_delete', 'DELETE'], ['member_self_read', 'SELECT'], ['tenant_isolation', 'ALL'],
  ]);
});

test('a correctly migrated database passes', () => {
  assert.deepEqual(compareSecurity(req, healthyCatalog()), []);
});

test('a missing policy fails -- health declarations included', () => {
  const cat = healthyCatalog();
  cat.policies = cat.policies.filter((p) => !(p.table === 'health_declarations' && p.name === 'member_self_delete'));
  cat.policies = cat.policies.filter((p) => !(p.table === 'member_notes' && p.name === 'tenant_isolation'));
  const out = compareSecurity(req, cat);
  assert.ok(out.includes('policy member_self_delete is missing on health_declarations'), out.join('\n'));
  assert.ok(out.includes('policy tenant_isolation is missing on member_notes'), out.join('\n'));
});

test('the old single health policy (self exception inside FOR ALL) fails', () => {
  const cat = healthyCatalog();
  cat.policies = cat.policies.filter((p) => !(p.table === 'health_declarations' && p.name.startsWith('member_self')));
  const out = compareSecurity(req, cat);
  assert.ok(out.some((s) => /member_self_read is missing on health_declarations/.test(s)));
});

test('a policy on the wrong command, or limited to some roles, fails', () => {
  const cat = healthyCatalog();
  cat.policies.find((p) => p.table === 'health_declarations' && p.name === 'member_self_read').cmd = 'ALL';
  cat.policies.find((p) => p.table === 'gym_leads' && p.name === 'tenant_isolation').roles = ['skos_app'];
  const out = compareSecurity(req, cat);
  assert.ok(out.includes('policy member_self_read on health_declarations applies to ALL, expected SELECT'), out.join('\n'));
  assert.ok(out.some((s) => /tenant_isolation on gym_leads is limited to roles skos_app/.test(s)), out.join('\n'));
});

test('an extra permissive policy widens access and fails; an extra restrictive one does not', () => {
  const cat = healthyCatalog();
  cat.policies.push({ table: 'health_declarations', name: 'open_door', cmd: 'SELECT', roles: ['public'], permissive: 'PERMISSIVE' });
  cat.policies.push({ table: 'member_notes', name: 'narrower', cmd: 'ALL', roles: ['public'], permissive: 'RESTRICTIVE' });
  const out = compareSecurity(req, cat);
  assert.deepEqual(out, ['unexpected permissive policy open_door on health_declarations widens access (not in database/rls.sql)']);
});

test('RLS switched off or not forced fails', () => {
  const cat = healthyCatalog();
  cat.rls.set('health_declarations', { enabled: false, forced: false });
  cat.rls.set('payments', { enabled: true, forced: false });
  const out = compareSecurity(req, cat);
  assert.ok(out.includes('row-level security is OFF on health_declarations'));
  assert.ok(out.some((s) => s.startsWith('row-level security is not FORCED on payments')));
});

test('a missing idempotency index or a users.role CHECK without MANAGER fails', () => {
  const cat = healthyCatalog();
  cat.indexes.delete('idx_payments_idem');
  cat.userRoleChecks = [`CHECK ((role = ANY (ARRAY['SUPER_ADMIN'::text, 'GYM_OWNER'::text, 'TRAINER'::text, 'CLIENT'::text])))`];
  const out = compareSecurity(req, cat);
  assert.ok(out.includes('index idx_payments_idem is missing'));
  assert.ok(out.some((s) => /users\.role CHECK does not allow MANAGER/.test(s)));
});

test('missing tables and columns are reported', () => {
  const out = compareColumns(
    { health_declarations: ['id', 'org_id'], gym_settings: ['org_id', 'health_form_in_app'] },
    new Map([['gym_settings', new Set(['org_id'])]]));
  assert.deepEqual(out, { missingTables: ['health_declarations'], missingColumns: ['gym_settings.health_form_in_app'] });
});

test('the parser reads loop policies, explicit FOR commands and ignores comments', () => {
  const r = parseRlsRequirements(`
    ALTER TABLE a ENABLE ROW LEVEL SECURITY; ALTER TABLE a FORCE ROW LEVEL SECURITY;
    -- ALTER TABLE ghost ENABLE ROW LEVEL SECURITY;
    DO $$ DECLARE t text; BEGIN FOREACH t IN ARRAY ARRAY['a','b'] LOOP
      EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (true)', t);
    END LOOP; END $$;
    CREATE POLICY only_read ON b FOR SELECT USING (true);`);
  assert.deepEqual([...r.enabled], ['a']);
  assert.deepEqual([...r.policies.get('b')], [['tenant_isolation', 'ALL'], ['only_read', 'SELECT']]);
});
