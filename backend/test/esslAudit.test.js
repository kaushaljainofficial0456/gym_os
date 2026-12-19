// ============================================================
// PRODUCTION-READINESS AUDIT FIXES (docs/integrations/ESSL_PRODUCTION_READINESS_AUDIT.md),
// each pinned so it cannot quietly come back. SIMULATED: in-memory
// database, real routes, simulated eBioServer.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptWebhookData } from '../src/services/access/essl/webhook.js';
import { setSoapTransportForTests } from '../src/services/access/essl/soap.js';
import {
  isDeployed, providerGloballyEnabled, providerEnabledFor, doorAttendanceEnabledFor, ebioserverGloballyEnabled,
} from '../src/services/access/essl/feature.js';
import { redactUrl } from '../src/utils/redactUrl.js';
import {
  istWall, istDay, fakeEbioServer, startApi, connectEbio, addDevice, subscription, fakeState,
} from './helpers/esslHarness.js';

const withEnv = (t, vars) => {
  const prev = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  t.after(() => { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; } });
};

/* ── CRITICAL: gates default OFF wherever it could matter ─────────── */

test('C1: unverified providers are off by default in production, preview and on Vercel; on only locally', () => {
  for (const key of ['essl_ebioserver', 'hikvision_isapi']) {
    assert.equal(providerGloballyEnabled(key, {}, 'production'), false, `${key} production`);
    assert.equal(providerGloballyEnabled(key, {}, 'staging'), false, `${key} preview (staging)`);
    assert.equal(providerGloballyEnabled(key, { VERCEL: '1' }, 'development'), false, `${key} anything on Vercel`);
    assert.equal(providerGloballyEnabled(key, {}, 'development'), true, `${key} local development`);
  }
  assert.equal(ebioserverGloballyEnabled({ ESSL_EBIOSERVER_ENABLED: 'true' }, 'production'), true, 'explicitly enabled');
  assert.equal(providerEnabledFor('hikvision_isapi', 'o1', { HIKVISION_ISAPI_ENABLED: 'true', HIKVISION_PILOT_ORG_IDS: 'o2' }, 'production'), false);
  assert.equal(providerEnabledFor('essl', 'o1', {}, 'production'), true, 'the live ADMS terminal path is never gated');
  assert.equal(isDeployed({}, 'production'), true);
  assert.equal(isDeployed({}, 'development'), false);
});

test('M5: door attendance stays opt-in for pre-existing providers when deployed', () => {
  assert.equal(doorAttendanceEnabledFor('essl', {}, 'production'), false);
  assert.equal(doorAttendanceEnabledFor('essl', { ACCESS_DOOR_ATTENDANCE_ENABLED: 'true' }, 'production'), true);
  assert.equal(doorAttendanceEnabledFor('essl_ebioserver', {}, 'production'), true);
  assert.equal(doorAttendanceEnabledFor('hikvision_isapi', {}, 'production'), true);
});

/* ── HIGH: credentials ─────────────────────────────────────────────── */

test('H5: deployed without ACCESS_SECRET_KEY, a credential is refused; what was stored still decrypts', async (t) => {
  const { encryptSecret, decryptSecret } = await import('../src/services/access/secrets.js');
  withEnv(t, { ACCESS_SECRET_KEY: undefined, VERCEL: undefined });
  const legacy = encryptSecret('stored-under-the-old-behaviour');   // local: derived key
  withEnv(t, { VERCEL: '1' });
  assert.throws(() => encryptSecret('new'), { code: 'access_secret_key_missing' });
  assert.equal(decryptSecret(legacy), 'stored-under-the-old-behaviour', 'existing connections keep working');
  withEnv(t, { ACCESS_SECRET_KEY: 'k'.repeat(40) });
  const fresh = encryptSecret('new');
  assert.equal(decryptSecret(fresh), 'new');
  assert.equal(decryptSecret(legacy), 'stored-under-the-old-behaviour', 'setting the key later strands nothing');
});

test('H1: the web hook token never reaches a log line', () => {
  assert.equal(redactUrl('/api/access/essl/hook/abc-123/SECRETTOKEN'), '/api/access/essl/hook/abc-123/***');
  assert.equal(redactUrl('/api/access/essl/hook/abc/SECRET?token=x'), '/api/access/essl/hook/abc/***?token=***');
  assert.equal(redactUrl('/api/access/connector/abc/events'), '/api/access/connector/abc/events', 'the connector path carries no secret');
});

test('L1: an eBioServer answer that echoes the login is scrubbed before anyone sees it', async (t) => {
  const { call, close } = await startApi();
  t.after(close);
  const state = fakeState();
  state.fail = (method, params) => (method === 'GetDeviceList'
    ? { ok: false, status: 500, text: `<soap:Fault><faultstring>Bad value for Password=${params.Password} user ${params.UserName}</faultstring></soap:Fault>` }
    : null);
  setSoapTransportForTests(fakeEbioServer(state));
  t.after(() => setSoapTransportForTests(null));
  const res = await connectEbio(call, { api: true });
  const r = await call('own1', 'POST', `/api/admin/access/providers/${res.json.provider.id}/test`);
  assert.equal(r.json.ok, false);
  assert.ok(!r.text.includes('ebio-pass-123') && !r.text.includes('user admin'), r.text);
  assert.match(r.json.message, /••••/);
});

/* ── HIGH: who may change membership dates ─────────────────────────── */

test('H2: while eSSL owns dates, only the owner may import a roster; a manager\'s mapping only proposes', async (t) => {
  const { call, db, close } = await startApi();
  t.after(close);
  const res = await connectEbio(call, { config: { membership_source: 'essl' } });
  const pid = res.json.provider.id;
  await subscription(db, { id: 's1', client: 'c1', end: '2026-12-31' });
  await subscription(db, { id: 's4', client: 'c4', end: '2026-12-31' });
  const csv = 'code,name,expiry\n101,Rahul,2027-06-30\n104,Priya,2027-06-30\n';
  const byManager = await call('mgr1', 'POST', `/api/admin/access/providers/${pid}/import-roster`, { dateFormat: 'yyyy-MM-dd', csv });
  assert.equal(byManager.status, 403);
  assert.equal(byManager.json.code, 'owner_only');
  const byOwner = await call('own1', 'POST', `/api/admin/access/providers/${pid}/import-roster`, { dateFormat: 'yyyy-MM-dd', csv });
  assert.equal(byOwner.status, 202);
  assert.equal((await db.q1("SELECT end_date FROM subscriptions WHERE id = 's1'")).end_date, '2026-12-31', 'no phones -> nobody mapped -> nothing applied');
  const rows = await db.q("SELECT id, external_user_id FROM access_external_members ORDER BY external_user_id");
  // The manager maps 101 onto Rahul: the extension is proposed, not applied.
  assert.equal((await call('mgr1', 'POST', `/api/admin/access/essl/directory/${rows[0].id}/map`, { userId: 'cli1' })).status, 200);
  assert.equal((await db.q1("SELECT end_date FROM subscriptions WHERE id = 's1'")).end_date, '2026-12-31');
  assert.equal((await db.q1("SELECT status, kind FROM access_membership_changes WHERE client_id = 'c1'")).status, 'PROPOSED');
  // The owner maps 104 onto Priya: applied.
  assert.equal((await call('own1', 'POST', `/api/admin/access/essl/directory/${rows[1].id}/map`, { userId: 'cli4' })).status, 200);
  assert.equal((await db.q1("SELECT end_date FROM subscriptions WHERE id = 's4'")).end_date, '2027-06-30');
});

/* ── HIGH: every member is eventually re-evaluated ─────────────────── */

test('H3: access re-evaluation rotates through every mapping, however many', async (t) => {
  const { call, db, close } = await startApi();
  t.after(close);
  const adms = await call('own1', 'POST', '/api/admin/access/providers', { providerKey: 'essl', displayName: 'T' });
  const pid = adms.json.provider.id;
  for (let i = 0; i < 10; i += 1) {
    await db.run(`INSERT INTO access_member_mappings (id, org_id, user_id, client_id, provider_id, external_user_id, access_status, created_at, updated_at)
                  VALUES (?, 'o1', 'cli1', 'c1', ?, ?, 'PENDING_SYNC', ?, ?)`, [`m${i}`, pid, `X${i}`, '2026-01-01', '2026-01-01']);
  }
  const { evaluateOrgAccess } = await import('../src/services/access/membershipSync.js');
  for (let tick = 0; tick < 3; tick += 1) await evaluateOrgAccess(db, 'o1', { limit: 4, now: new Date(Date.now() + tick * 1000) });
  const never = await db.q1("SELECT COUNT(*) AS n FROM access_member_mappings WHERE org_id = 'o1' AND last_evaluated_at IS NULL");
  assert.equal(never.n, 0, 'three ticks of four reach all ten');
});

/* ── HIGH: a removed mapping takes its queued commands with it ─────── */

test('H4: unmapping cancels queued commands, and a command whose mapping is gone is never sent', async (t) => {
  const { call, db, close } = await startApi();
  t.after(close);
  const state = fakeState();
  setSoapTransportForTests(fakeEbioServer(state));
  t.after(() => setSoapTransportForTests(null));
  const res = await connectEbio(call, { api: true, config: { access_control: 'on' } });
  const pid = res.json.provider.id;
  await addDevice(call, pid, 'SN1');
  await call('own1', 'POST', '/api/admin/access/mappings', { userId: 'cli1', providerId: pid, externalUserId: '101' });
  const m = await db.q1("SELECT id FROM access_member_mappings WHERE external_user_id = '101'");
  const dev = await db.q1("SELECT id FROM access_devices WHERE device_identifier = 'SN1'");
  const future = new Date(Date.now() + 3600_000).toISOString();
  await db.run(`INSERT INTO access_device_commands (id, org_id, provider_id, device_id, mapping_id, external_user_id, operation, idempotency_key, status, next_attempt_at, expires_at, created_at, updated_at)
                VALUES ('q1','o1',?,?,?,'101','BLOCK','k-q1','REQUESTED',?,?,?,?)`, [pid, dev.id, m.id, future, future, istDay(0), istDay(0)]);
  const del = await call('own1', 'DELETE', `/api/admin/access/mappings/${m.id}`);
  assert.equal(del.json.cancelledCommands, 1);
  assert.equal((await db.q1("SELECT status FROM access_device_commands WHERE id = 'q1'")).status, 'CANCELLED');
  // Belt and braces at send time.
  await db.run(`INSERT INTO access_device_commands (id, org_id, provider_id, device_id, mapping_id, external_user_id, operation, idempotency_key, status, next_attempt_at, expires_at, created_at, updated_at)
                VALUES ('q2','o1',?,?,NULL,'101','BLOCK','k-q2','REQUESTED',?,?,?,?)`, [pid, dev.id, istDay(-1), future, istDay(0), istDay(0)]);
  const { processDueCommands } = await import('../src/services/access/essl/commands.js');
  await processDueCommands(db, 'o1');
  assert.equal((await db.q1("SELECT status FROM access_device_commands WHERE id = 'q2'")).status, 'CANCELLED');
  assert.equal(state.calls.filter((c) => c.method === 'DeviceCommand_BlockUnBlockUser').length, 0, 'nothing reached eBioServer');
});

test('M1 / M3: door overrides on a blocking connection are the owner\'s; mappings cannot name another gym\'s connection', async (t) => {
  const { call, db, close } = await startApi();
  t.after(close);
  const state = fakeState();
  setSoapTransportForTests(fakeEbioServer(state));
  t.after(() => setSoapTransportForTests(null));
  const res = await connectEbio(call, { api: true, config: { access_control: 'on' } });
  const pid = res.json.provider.id;
  await call('own1', 'POST', '/api/admin/access/mappings', { userId: 'cli1', providerId: pid, externalUserId: '101' });
  const m = await db.q1("SELECT id FROM access_member_mappings WHERE external_user_id = '101'");
  const byManager = await call('mgr1', 'POST', `/api/admin/access/mappings/${m.id}/override`, { access: 'DENIED', reason: 'testing' });
  assert.equal(byManager.status, 403);
  assert.equal(byManager.json.code, 'owner_only');
  assert.equal((await call('own1', 'POST', `/api/admin/access/mappings/${m.id}/override`, { access: 'DENIED', reason: 'testing' })).status, 200);
  assert.equal((await call('stf1', 'POST', `/api/admin/access/mappings/${m.id}/override`, { access: null })).status, 403, 'front desk never overrides');
  const two = await connectEbio(call, { who: 'own2' });
  const cross = await call('own1', 'POST', '/api/admin/access/mappings', { userId: 'cli4', providerId: two.json.provider.id, externalUserId: '555' });
  assert.equal(cross.status, 400);
});

test('M5: with door attendance off for existing providers, an ADMS entry writes no attendance row; eBioServer still does', async (t) => {
  const { call, db, port, hook, close } = await startApi();
  t.after(close);
  withEnv(t, { ACCESS_DOOR_ATTENDANCE_ENABLED: 'false' });
  const adms = await call('own1', 'POST', '/api/admin/access/providers', { providerKey: 'essl', displayName: 'T' });
  await addDevice(call, adms.json.provider.id, 'BJ1');
  await call('own1', 'POST', '/api/admin/access/mappings', { userId: 'cli1', providerId: adms.json.provider.id, externalUserId: '7' });
  await fetch(`http://127.0.0.1:${port}/iclock/cdata?SN=BJ1&table=ATTLOG`, { method: 'POST', body: `7\t${istWall(10)}\t0\t1\n`, headers: { 'Content-Type': 'text/plain' } });
  assert.equal((await db.q1("SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE status = 'OPEN'")).n, 1, 'the punch itself is processed');
  assert.equal((await db.q1("SELECT COUNT(*) AS n FROM attendance WHERE client_id = 'c1'")).n, 0, 'but existing behaviour is unchanged');
  const ebio = await connectEbio(call, { config: { webhook_encryption: 'optional' } });
  await addDevice(call, ebio.json.provider.id, 'SNE');
  await call('own1', 'POST', '/api/admin/access/mappings', { userId: 'cli4', providerId: ebio.json.provider.id, externalUserId: '104' });
  await hook(ebio.json.esslWebhookShownOnce.path, JSON.stringify({ EmployeeCode: '104', LogDate: istWall(5), SerialNumber: 'SNE', Direction: 'IN' }));
  assert.equal((await db.q1("SELECT COUNT(*) AS n FROM attendance WHERE client_id = 'c4'")).n, 1);
});

test('M7: a guessed web hook address cannot flood the audit log', async (t) => {
  const { call, hook, db, close } = await startApi();
  t.after(close);
  const res = await connectEbio(call);
  const wrong = res.json.esslWebhookShownOnce.path.replace(/[^/]+$/, 'x'.repeat(43));
  const body = JSON.stringify({ data: encryptWebhookData('{}', res.json.esslWebhookShownOnce.key) });
  for (let i = 0; i < 5; i += 1) assert.equal((await hook(wrong, body)).status, 404);
  assert.equal((await db.q1("SELECT COUNT(*) AS n FROM access_audit_logs WHERE action = 'access.essl.webhook_rejected'")).n, 1);
});

/* ── found by the Postgres rehearsal ────────────────────────────────── */

test('no SQL compares an untyped parameter to NULL (Postgres rejects it: "could not determine data type")', async () => {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const { fileURLToPath } = await import('node:url');
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'src');
  const offenders = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else if (p.endsWith('.js')) {
        fs.readFileSync(p, 'utf8').split('\n').forEach((line, i) => {
          if (/(^|[^)\w])\?\s+IS\s+(NOT\s+)?NULL/i.test(line)) offenders.push(`${path.relative(root, p)}:${i + 1}`);
        });
      }
    }
  };
  walk(root);
  assert.deepEqual(offenders, [], 'write CAST(? AS TEXT) IS NULL so Postgres knows the type');
});
