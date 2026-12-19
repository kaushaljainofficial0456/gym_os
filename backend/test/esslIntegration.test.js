// ============================================================
// eSSL eBioServerNew INTEGRATION, end to end through the real routes.
//
// Two gyms, a real Express app with the real access routes, an in-memory
// database built from schema.sql, and a SIMULATED eBioServerNew behind the
// SOAP transport. What this proves is Barbell's side of the contract --
// tenant isolation, idempotency, field ownership, the command queue's
// honesty -- against eSSL's DOCUMENTED interface. It does not prove a real
// eBioServer or terminal behaves as documented; that is the physical test
// checklist in docs/integrations/ESSL_TESTING.md. Results from this file
// are SIMULATED.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import { encryptWebhookData } from '../src/services/access/essl/webhook.js';
import { setSoapTransportForTests } from '../src/services/access/essl/soap.js';

import {
  ts, EBIO_URL, istWall, istDay, fakeEbioServer, startApi, connectEbio, addDevice, subscription, fakeState,
} from './helpers/esslHarness.js';

/* ══ connecting ═══════════════════════════════════════════════════════ */

test('connecting: the web hook token and key are shown once and never again; managers cannot connect', async (t) => {
  const { call, close } = await startApi();
  t.after(close);
  const res = await connectEbio(call);
  assert.equal(res.status, 201);
  const once = res.json.esslWebhookShownOnce;
  assert.match(once.path, /^\/api\/access\/essl\/hook\/[0-9a-f-]{36}\/[A-Za-z0-9_-]{43}$/);
  assert.equal(once.key.length, 32);
  assert.equal(res.json.provider.config.membership_source, 'barbell', 'Barbell owns dates by default');
  assert.equal(res.json.provider.config.access_control, 'off', 'blocking is opt-in');

  const token = once.path.split('/').pop();
  for (const url of ['/api/admin/access/providers', `/api/admin/access/essl/providers/${res.json.provider.id}/webhook`, '/api/admin/access/essl/overview']) {
    const r = await call('own1', 'GET', url);
    assert.equal(r.status, 200, url);
    assert.ok(!r.text.includes(token), `${url} must not repeat the token`);
    assert.ok(!r.text.includes(once.key), `${url} must not repeat the key`);
  }
  const mgr = await connectEbio(call, { who: 'mgr1' });
  assert.equal(mgr.status, 403, 'connecting a door system is the owner\'s alone');
});

test('connecting: an API address needs https, a public host, and a full login', async (t) => {
  const { call, close } = await startApi();
  t.after(close);
  const priv = await call('own1', 'POST', '/api/admin/access/providers', {
    providerKey: 'essl_ebioserver', displayName: 'x', config: { baseUrl: 'https://192.168.1.20/webservice.asmx', username: 'admin' }, secrets: { password: 'p' },
  });
  assert.equal(priv.status, 400);
  const half = await call('own1', 'POST', '/api/admin/access/providers', {
    providerKey: 'essl_ebioserver', displayName: 'y', config: { baseUrl: EBIO_URL },
  });
  assert.equal(half.status, 400);
  assert.match(half.json.error, /user name and password/);
  const junk = await call('own1', 'POST', '/api/admin/access/providers', {
    providerKey: 'essl_ebioserver', displayName: 'z', config: { access_control: 'yes please' },
  });
  assert.equal(junk.status, 400, 'settings are validated, not stored as typed');
});

test('the rollout gate: a gym outside the pilot cannot connect, and an existing connection goes quiet', async (t) => {
  const { call, hook, db, close } = await startApi();
  t.after(close);
  const res = await connectEbio(call);
  const prev = { e: process.env.ESSL_EBIOSERVER_ENABLED, p: process.env.ESSL_PILOT_ORG_IDS };
  t.after(() => {
    if (prev.e === undefined) delete process.env.ESSL_EBIOSERVER_ENABLED; else process.env.ESSL_EBIOSERVER_ENABLED = prev.e;
    if (prev.p === undefined) delete process.env.ESSL_PILOT_ORG_IDS; else process.env.ESSL_PILOT_ORG_IDS = prev.p;
  });
  process.env.ESSL_EBIOSERVER_ENABLED = 'true';
  process.env.ESSL_PILOT_ORG_IDS = 'o2';
  const cat = await call('own1', 'GET', '/api/admin/access/providers/catalogue');
  const ebio = cat.json.providers.find((p) => p.key === 'essl_ebioserver');
  assert.equal(ebio.implemented, false);
  assert.equal(ebio.pilotLocked, true);
  assert.equal((await connectEbio(call)).status, 403);
  const body = encryptWebhookData(JSON.stringify({ EmployeeCode: '1', LogDate: istWall(1), Direction: 'IN' }), res.json.esslWebhookShownOnce.key);
  const r = await hook(res.json.esslWebhookShownOnce.path, JSON.stringify({ data: body }));
  assert.equal(r.status, 404);
  assert.equal((await db.q1('SELECT COUNT(*) AS n FROM access_events')).n, 0);
  assert.equal((await connectEbio(call, { who: 'own2' })).status, 201, 'the pilot gym can');
});

/* ══ the web hook ═════════════════════════════════════════════════════ */

test('web hook: encrypted punches are taken once, attributed, and become attendance; plaintext and wrong keys are refused', async (t) => {
  const { call, hook, db, close } = await startApi();
  t.after(close);
  const res = await connectEbio(call);
  const { path: hookPath, key } = res.json.esslWebhookShownOnce;
  const providerId = res.json.provider.id;
  await addDevice(call, providerId, 'SN1');
  assert.equal((await call('own1', 'POST', '/api/admin/access/mappings', { userId: 'cli1', providerId, externalUserId: '101' })).status, 201);

  const punches = [
    { EmployeeCode: '101', DownloadDate: istWall(0), LogDate: istWall(40), DeviceName: 'Front', SerialNumber: 'SN1', Direction: 'IN', DeviceDirection: 'Device', WorkCode: '0', VerificationType: 'Finger', GPS: '12.9,77.6' },
    { EmployeeCode: '101', DownloadDate: istWall(0), LogDate: istWall(5), DeviceName: 'Front', SerialNumber: 'SN1', Direction: 'OUT', DeviceDirection: 'Device', WorkCode: '0', VerificationType: 'Finger', GPS: '12.9,77.6' },
  ];
  const plain = await hook(hookPath, JSON.stringify(punches));
  assert.equal(plain.status, 400, 'encryption is required by default');
  assert.equal(plain.text, 'Error');
  const wrongKey = await hook(hookPath, JSON.stringify({ data: encryptWebhookData(JSON.stringify(punches), 'not-the-key') }));
  assert.equal(wrongKey.status, 400);
  assert.equal((await db.q1('SELECT COUNT(*) AS n FROM access_events')).n, 0);

  const enc = JSON.stringify({ data: encryptWebhookData(JSON.stringify(punches), key) });
  const first = await hook(hookPath, enc);
  assert.equal(first.status, 200);
  assert.equal(first.text, 'Success', 'eBioServerNew expects the word Success');
  const events = await db.q('SELECT * FROM access_events ORDER BY occurred_at');
  assert.deepEqual(events.map((e) => e.event_type), ['ENTRY', 'EXIT']);
  assert.ok(events.every((e) => e.verification_status === 'unverified' && e.processing_status === 'PROCESSED' && e.device_id));
  assert.ok(events.every((e) => !e.payload_json.includes('12.9')), 'GPS is never stored');

  // The daily attendance register now shows the visit -- once.
  const att = await db.q("SELECT * FROM attendance WHERE org_id = 'o1' AND client_id = 'c1'");
  assert.equal(att.length, 1);
  assert.equal(att[0].present, 1);

  const again = await hook(hookPath, enc);
  assert.equal(again.text, 'Success', 'a resend is acknowledged so it stops');
  assert.equal((await db.q1('SELECT COUNT(*) AS n FROM access_events')).n, 2, 'and changes nothing');
  assert.equal((await db.q1('SELECT COUNT(*) AS n FROM attendance')).n, 1);
});

test('web hook: wrong tokens, other gyms and unknown connections all look the same from outside', async (t) => {
  const { call, hook, db, close } = await startApi();
  t.after(close);
  const one = await connectEbio(call);
  const two = await connectEbio(call, { who: 'own2' });
  const p1 = one.json.esslWebhookShownOnce.path;
  const p2 = two.json.esslWebhookShownOnce.path;
  const tok1 = p1.split('/').pop();
  const id2 = two.json.provider.id;
  const body = JSON.stringify({ data: encryptWebhookData('{"EmployeeCode":"1","LogDate":"2026-01-01 06:00:00"}', one.json.esslWebhookShownOnce.key) });
  for (const p of [p1.replace(tok1, 'x'.repeat(43)), `/api/access/essl/hook/${id2}/${tok1}`, `/api/access/essl/hook/nope/${tok1}`]) {
    const r = await hook(p, body);
    assert.equal(r.status, 404, p);
    assert.equal(r.text, 'Unknown endpoint');
  }
  assert.equal((await db.q1('SELECT COUNT(*) AS n FROM access_events')).n, 0);
  assert.ok((await db.q1("SELECT COUNT(*) AS n FROM access_audit_logs WHERE action = 'access.essl.webhook_rejected' AND org_id = 'o1'")).n >= 1);
  assert.equal((await hook(p2, body)).status, 400, 'gym two\'s own path works with gym two\'s key only');
});

test('web hook: an unregistered terminal is kept as rejected and replayed when registered; another connection\'s terminal is refused', async (t) => {
  const { call, hook, db, close } = await startApi();
  t.after(close);
  const res = await connectEbio(call, { config: { webhook_encryption: 'optional' } });
  const providerId = res.json.provider.id;
  const hookPath = res.json.esslWebhookShownOnce.path;
  // A terminal (ADMS) connection owns SN2 already.
  const adms = await call('own1', 'POST', '/api/admin/access/providers', { providerKey: 'essl', displayName: 'Terminal' });
  await addDevice(call, adms.json.provider.id, 'SN2');
  await call('own1', 'POST', '/api/admin/access/mappings', { userId: 'cli1', providerId, externalUserId: '101' });

  const r = await hook(hookPath, JSON.stringify([
    { EmployeeCode: '101', LogDate: istWall(30), SerialNumber: 'SN9', Direction: 'IN' },
    { EmployeeCode: '101', LogDate: istWall(20), SerialNumber: 'SN2', Direction: 'IN' },
    { EmployeeCode: '101', LogDate: istWall(-60), Direction: 'IN' },     // an hour in the future
    { EmployeeCode: '', LogDate: istWall(10), Direction: 'IN' },
    { EmployeeCode: '202', LogDate: istWall(10), Direction: 'IN' },     // no serial, unknown person
  ]));
  assert.equal(r.text, 'Success');
  const rows = await db.q('SELECT external_user_id, processing_status, error_reason FROM access_events ORDER BY received_at, occurred_at');
  const reasons = rows.map((x) => x.error_reason || x.processing_status);
  assert.ok(reasons.includes('terminal SN9 is not registered under Devices'));
  assert.ok(reasons.includes('terminal SN2 is registered to a different connection'), 'one punch is never counted by two connections');
  assert.ok(reasons.some((x) => /ahead of the server clock/.test(x)));
  assert.ok(reasons.includes('UNMATCHED'), 'an unknown member is kept, not dropped');
  assert.equal((await db.q1("SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE status = 'OPEN'")).n, 0);

  // Who the terminals know shows up in the directory.
  const dir = await call('own1', 'GET', '/api/admin/access/essl/directory');
  assert.deepEqual(dir.json.members.map((m) => m.externalUserId).sort(), ['101', '202']);
  const ov = await call('own1', 'GET', '/api/admin/access/essl/overview');
  assert.deepEqual(ov.json.unregisteredTerminals.map((x) => x.serial), ['SN9']);

  const reg = await addDevice(call, providerId, 'SN9');
  assert.equal(reg.status, 201);
  assert.equal(reg.json.replayed.replayed, 1, 'registering the terminal replays what it sent before');
  assert.ok((await db.q1('SELECT last_event_at FROM access_providers WHERE id = ?', [providerId])).last_event_at,
    'and the connection no longer reads as "waiting for first data"');
  assert.equal((await db.q1("SELECT COUNT(*) AS n FROM gym_presence_sessions WHERE status = 'OPEN'")).n, 1);
  const stillRefused = await db.q1("SELECT processing_status FROM access_events WHERE error_reason = 'terminal SN2 is registered to a different connection'");
  assert.equal(stillRefused.processing_status, 'REJECTED');
});

/* ══ tenant isolation ═════════════════════════════════════════════════ */

test('tenant isolation: gym two cannot see or act on anything of gym one\'s eSSL integration', async (t) => {
  const { call, hook, db, close } = await startApi();
  t.after(close);
  const res = await connectEbio(call, { config: { webhook_encryption: 'optional', membership_source: 'essl' } });
  const providerId = res.json.provider.id;
  await hook(res.json.esslWebhookShownOnce.path, JSON.stringify({ EmployeeCode: '777', LogDate: istWall(3), Direction: 'IN' }));
  await subscription(db, { id: 's1', client: 'c1', end: '2026-12-31' });
  await call('own1', 'POST', `/api/admin/access/providers/${providerId}/import-roster`, {
    dateFormat: 'yyyy-MM-dd', csv: 'code,name,phone,expiry\n101,Rahul,9876543210,2026-06-30\n',
  });
  const change = await db.q1("SELECT id FROM access_membership_changes WHERE org_id = 'o1' AND status = 'PROPOSED'");
  assert.ok(change, 'gym one has a proposal to protect');
  await db.run(`INSERT INTO access_device_commands (id, org_id, provider_id, external_user_id, operation, idempotency_key, status, expires_at, created_at, updated_at)
                VALUES ('cmd1','o1',?,'101','BLOCK','k1','FAILED',?,?,?)`, [providerId, ts, ts, ts]);
  const dirRow = await db.q1("SELECT id FROM access_external_members WHERE org_id = 'o1' AND external_user_id = '777'");

  for (const url of ['/api/admin/access/essl/directory', '/api/admin/access/essl/membership-changes', '/api/admin/access/essl/commands']) {
    const r = await call('own2', 'GET', url);
    assert.equal(r.status, 200);
    assert.ok(!r.text.includes('777') && !r.text.includes('cmd1') && !r.text.includes(change.id), `${url} leaks nothing`);
  }
  const ov = await call('own2', 'GET', '/api/admin/access/essl/overview');
  assert.equal(ov.json.connections.length, 0);
  const attempts = [
    ['GET', `/api/admin/access/essl/providers/${providerId}/webhook`],
    ['POST', `/api/admin/access/essl/directory/${dirRow.id}/map`, { userId: 'cli21' }],
    ['POST', `/api/admin/access/essl/directory/${dirRow.id}/ignore`, { ignored: true }],
    ['POST', `/api/admin/access/essl/membership-changes/${change.id}/decide`, { decision: 'apply' }],
    ['POST', '/api/admin/access/essl/commands/cmd1/retry'],
    ['POST', `/api/admin/access/providers/${providerId}/member-sync`],
    ['POST', `/api/admin/access/providers/${providerId}/import-roster`, { dateFormat: 'yyyy-MM-dd', csv: 'code\n1\n' }],
    ['POST', `/api/admin/access/providers/${providerId}/rotate-secret`, { kind: 'bearer' }],
  ];
  for (const [m, url, body] of attempts) {
    const r = await call('own2', m, url, body);
    assert.equal(r.status, 404, `${m} ${url} -> ${r.status} ${r.text}`);
  }
  // Nothing moved.
  assert.equal((await db.q1('SELECT status FROM access_membership_changes WHERE id = ?', [change.id])).status, 'PROPOSED');
  assert.equal((await db.q1("SELECT status FROM access_device_commands WHERE id = 'cmd1'")).status, 'FAILED');
  assert.equal((await db.q1("SELECT match_status FROM access_external_members WHERE id = ?", [dirRow.id])).match_status, 'UNMATCHED');
  // And gym one's member import never matched gym two's member with the same phone.
  const rahul = await db.q1("SELECT matched_user_id FROM access_external_members WHERE org_id = 'o1' AND external_user_id = '101'");
  assert.equal(rahul.matched_user_id, 'cli1');
});

/* ══ member import (API) ══════════════════════════════════════════════ */

test('member import over the API: idempotent, names only suggest, cards are never stored', async (t) => {
  const { call, db, close } = await startApi();
  t.after(close);
  const state = fakeState();
  state.employees = {
    101: { name: 'Rahul Sharma' },         // unique name -> suggestion only
    102: { name: 'Asha Rao' },             // two members called this -> unmatched
    103: { name: 'New Person' },
    104: { raw: 'something,unexpected' },  // not the documented shape
  };
  setSoapTransportForTests(fakeEbioServer(state));
  t.after(() => setSoapTransportForTests(null));
  const res = await connectEbio(call, { api: true });
  const providerId = res.json.provider.id;

  const test1 = await call('own1', 'POST', `/api/admin/access/providers/${providerId}/test`);
  assert.equal(test1.json.ok, true);
  assert.equal(test1.json.details.deviceRecords.length, 2, 'device records are shown raw, not parsed by guesswork');

  const run = await call('mgr1', 'POST', `/api/admin/access/providers/${providerId}/member-sync`);
  assert.equal(run.status, 202);
  assert.equal(run.json.job.status, 'SUCCEEDED');
  assert.equal(run.json.job.total, 4);
  const rows = await db.q("SELECT * FROM access_external_members WHERE org_id = 'o1' ORDER BY external_user_id");
  assert.deepEqual(rows.map((r) => [r.external_user_id, r.match_status]), [
    ['101', 'SUGGESTED'], ['102', 'UNMATCHED'], ['103', 'UNMATCHED'], ['104', 'UNMATCHED'],
  ]);
  assert.equal(rows[0].suggested_user_id, 'cli1');
  assert.equal(rows[0].matched_user_id, null, 'a name alone never maps anyone');
  assert.equal((await db.q1('SELECT COUNT(*) AS n FROM access_member_mappings')).n, 0);
  assert.equal(rows[3].display_name, null, 'an unrecognised answer does not become a name');
  assert.ok(!JSON.stringify(rows).includes('CARD-'), 'card numbers are dropped');
  assert.ok(state.calls.every((c) => c.params.Password === 'ebio-pass-123' && c.url === EBIO_URL));

  const rerun = await call('own1', 'POST', `/api/admin/access/providers/${providerId}/member-sync`);
  assert.equal(rerun.json.job.status, 'SUCCEEDED');
  assert.equal((await db.q1('SELECT COUNT(*) AS n FROM access_external_members')).n, 4, 'a second import adds no one twice');

  // The owner confirms the suggestion; that is what creates the mapping.
  const map = await call('own1', 'POST', `/api/admin/access/essl/directory/${rows[0].id}/map`, { userId: 'cli1' });
  assert.equal(map.status, 200);
  assert.equal((await db.q1("SELECT match_status, match_method FROM access_external_members WHERE id = ?", [rows[0].id])).match_method, 'manual');
  const clash = await call('own1', 'POST', `/api/admin/access/essl/directory/${rows[2].id}/map`, { userId: 'cli1' });
  assert.equal(clash.status, 409, 'one member, one code per connection');
});

test('a temporary eBioServer failure is retried automatically with backoff; a bad login is reported', async (t) => {
  const { call, db, close } = await startApi();
  t.after(close);
  const state = fakeState();
  state.fail = (method) => (method === 'GetEmployeeCodes' ? { ok: false, status: 503, text: '' } : null);
  setSoapTransportForTests(fakeEbioServer(state));
  t.after(() => setSoapTransportForTests(null));
  const res = await connectEbio(call, { api: true });
  const run = await call('own1', 'POST', `/api/admin/access/providers/${res.json.provider.id}/member-sync`);
  assert.equal(run.json.job.status, 'PENDING', 'not FAILED: it will try again');
  assert.equal(run.json.job.retries, 1);
  assert.match(run.json.job.error, /Will retry at/);
  const job = await db.q1('SELECT cursor_json FROM access_sync_jobs WHERE id = ?', [run.json.job.id]);
  assert.ok(Date.parse(JSON.parse(job.cursor_json).retryAt) > Date.now());

  state.password = 'changed-on-the-server';
  state.fail = null;
  const t2 = await call('own1', 'POST', `/api/admin/access/providers/${res.json.provider.id}/test`);
  assert.equal(t2.json.ok, false);
  assert.match(t2.json.message, /Invalid User Name or Password/);
  assert.ok(!t2.text.includes('ebio-pass-123'), 'the password never comes back in an error');

  // Pointing the connection at another server drops the saved password:
  // the login is never sent to a host the owner did not type it for.
  const moved = await call('own1', 'PATCH', `/api/admin/access/providers/${res.json.provider.id}`, { config: { baseUrl: 'https://elsewhere.example/webservice.asmx' } });
  assert.equal(moved.status, 200);
  assert.match(moved.json.note, /password was deleted/);
  const before = state.calls.length;
  const t3 = await call('own1', 'POST', `/api/admin/access/providers/${res.json.provider.id}/test`);
  assert.equal(t3.json.ok, false);
  assert.match(t3.json.message, /No eBioServer password/);
  assert.equal(state.calls.length, before, 'nothing was sent to the new host');
});

/* ══ membership expiry ═══════════════════════════════════════════════ */

test('eSSL-owned expiry: an extension is applied once; an earlier date waits for the owner; replays change nothing', async (t) => {
  const { call, db, close } = await startApi();
  t.after(close);
  const res = await connectEbio(call, { config: { membership_source: 'essl' } });
  const providerId = res.json.provider.id;
  await subscription(db, { id: 's1', client: 'c1', end: '2026-12-31' });
  await subscription(db, { id: 's4', client: 'c4', end: '2026-01-10', status: 'expired', lifecycle: 'EXPIRED' });
  const roster = (rows) => call('own1', 'POST', `/api/admin/access/providers/${providerId}/import-roster`, {
    dateFormat: 'dd/MM/yyyy', csv: `Employee Code,Name,Mobile,Start Date,Expiry Date\n${rows}`,
  });

  // Rahul renews in eSSL to 31 March; Priya (lapsed) renews to 30 June.
  const first = await roster('101,Rahul,+91 98765 43210,01/01/2026,31/03/2027\n104,Priya,9111111111,01/01/2026,30/06/2027\n');
  assert.equal(first.status, 202);
  assert.equal(first.json.job.status, 'SUCCEEDED');
  assert.equal(first.json.job.result.autoMapped, 2, 'exact phone match within the gym');
  assert.equal(first.json.job.result.extended, 2);
  const s1 = await db.q1("SELECT end_date, renewal_date, status FROM subscriptions WHERE id = 's1'");
  assert.deepEqual([s1.end_date, s1.renewal_date], ['2027-03-31', '2027-03-31'], 'a calendar date, not shifted through UTC');
  const s4 = await db.q1("SELECT end_date, status, lifecycle_status FROM subscriptions WHERE id = 's4'");
  assert.deepEqual([s4.end_date, s4.status, s4.lifecycle_status], ['2027-06-30', 'active', 'ACTIVE']);
  assert.equal((await db.q1("SELECT COUNT(*) AS n FROM membership_status_history WHERE subscription_id = 's4' AND new_status = 'ACTIVE'")).n, 1);

  // The same file again: nothing new.
  await roster('101,Rahul,+91 98765 43210,01/01/2026,31/03/2027\n104,Priya,9111111111,01/01/2026,30/06/2027\n');
  assert.equal((await db.q1("SELECT COUNT(*) AS n FROM access_membership_changes WHERE kind = 'EXTENSION'")).n, 2);

  // eSSL now says Rahul ends EARLIER: proposed, not applied.
  const shorter = await roster('101,Rahul,,01/01/2026,28/02/2027\n');
  assert.equal(shorter.json.job.result.proposed, 1);
  assert.equal((await db.q1("SELECT end_date FROM subscriptions WHERE id = 's1'")).end_date, '2027-03-31');
  const prop = await db.q1("SELECT * FROM access_membership_changes WHERE status = 'PROPOSED'");
  assert.equal(prop.kind, 'REDUCTION');
  const byManager = await call('mgr1', 'POST', `/api/admin/access/essl/membership-changes/${prop.id}/decide`, { decision: 'apply' });
  assert.equal(byManager.status, 403, 'shortening a membership is the owner\'s call');
  const apply = await call('own1', 'POST', `/api/admin/access/essl/membership-changes/${prop.id}/decide`, { decision: 'apply' });
  assert.equal(apply.status, 200);
  assert.equal((await db.q1("SELECT end_date FROM subscriptions WHERE id = 's1'")).end_date, '2027-02-28');
  const twice = await call('own1', 'POST', `/api/admin/access/essl/membership-changes/${prop.id}/decide`, { decision: 'apply' });
  assert.equal(twice.status, 409);
  assert.ok((await db.q1("SELECT COUNT(*) AS n FROM access_audit_logs WHERE action = 'membership.extended_from_essl'")).n >= 2);
});

test('eSSL-owned expiry: no Barbell membership is never invented; a paused one is not auto-extended; a stale proposal is not applied', async (t) => {
  const { call, db, close } = await startApi();
  t.after(close);
  const res = await connectEbio(call, { config: { membership_source: 'essl' } });
  const providerId = res.json.provider.id;
  await subscription(db, { id: 's1', client: 'c1', end: '2026-12-31', lifecycle: 'PAUSED' });
  await call('own1', 'POST', `/api/admin/access/providers/${providerId}/import-roster`, {
    dateFormat: 'yyyy-MM-dd', csv: 'pin,name,phone,valid_till\n101,Rahul,9876543210,2027-03-31\n104,Priya,9111111111,2027-03-31\n',
  });
  assert.equal((await db.q1("SELECT COUNT(*) AS n FROM subscriptions WHERE client_id = 'c4'")).n, 0, 'no subscription conjured');
  const changes = await db.q("SELECT kind, status, client_id FROM access_membership_changes ORDER BY client_id");
  assert.deepEqual(changes.map((c) => [c.client_id, c.kind, c.status]), [['c1', 'EXTENSION', 'PROPOSED'], ['c4', 'NO_MEMBERSHIP', 'PROPOSED']]);
  assert.equal((await db.q1("SELECT end_date FROM subscriptions WHERE id = 's1'")).end_date, '2026-12-31', 'paused stays as it was');
  const nm = await db.q1("SELECT id FROM access_membership_changes WHERE kind = 'NO_MEMBERSHIP'");
  assert.equal((await call('own1', 'POST', `/api/admin/access/essl/membership-changes/${nm.id}/decide`, { decision: 'apply' })).status, 400);
  // The desk renews Rahul meanwhile; the proposal is now stale.
  await db.run("UPDATE subscriptions SET end_date = '2027-01-31' WHERE id = 's1'");
  const ext = await db.q1("SELECT id FROM access_membership_changes WHERE kind = 'EXTENSION'");
  const stale = await call('own1', 'POST', `/api/admin/access/essl/membership-changes/${ext.id}/decide`, { decision: 'apply' });
  assert.equal(stale.status, 409);
  assert.equal((await db.q1("SELECT end_date FROM subscriptions WHERE id = 's1'")).end_date, '2027-01-31');
});

test('Barbell-owned expiry: eSSL dates are recorded as drift and never written', async (t) => {
  const { call, db, close } = await startApi();
  t.after(close);
  const res = await connectEbio(call);   // membership_source defaults to barbell
  await subscription(db, { id: 's1', client: 'c1', end: '2026-12-31' });
  const r = await call('own1', 'POST', `/api/admin/access/providers/${res.json.provider.id}/import-roster`, {
    dateFormat: 'yyyy-MM-dd', csv: 'code,phone,expiry\n101,9876543210,2025-01-31\n',
  });
  assert.equal(r.json.job.result.drift, 1);
  assert.equal((await db.q1("SELECT end_date FROM subscriptions WHERE id = 's1'")).end_date, '2026-12-31');
  assert.equal((await db.q1('SELECT status FROM access_membership_changes')).status, 'INFO');
});

test('roster import: shared phone numbers are a conflict, bad rows are listed by line', async (t) => {
  const { call, db, close } = await startApi();
  t.after(close);
  const res = await connectEbio(call);
  const r = await call('own1', 'POST', `/api/admin/access/providers/${res.json.provider.id}/import-roster`, {
    dateFormat: 'yyyy-MM-dd', csv: 'code,name,phone,expiry\n201,Shared,9222222222,2026-12-31\n202,Bad date,,31-12-2026\n',
  });
  assert.equal(r.status, 202);
  assert.deepEqual(r.json.rejectedRows, [{ line: 3, reason: 'expiry date "31-12-2026" is not yyyy-MM-dd' }]);
  const row = await db.q1("SELECT match_status, match_note FROM access_external_members WHERE external_user_id = '201'");
  assert.equal(row.match_status, 'CONFLICT');
  assert.match(row.match_note, /2 members/);
  assert.equal((await db.q1('SELECT COUNT(*) AS n FROM access_member_mappings')).n, 0);
});

/* ══ access control through the command queue ════════════════════════ */

test('access control: a lapsed member is blocked on every terminal -- reported as SENT, never as applied -- and never twice', async (t) => {
  const { call, db, close } = await startApi();
  t.after(close);
  const state = fakeState();
  setSoapTransportForTests(fakeEbioServer(state));
  t.after(() => setSoapTransportForTests(null));
  const res = await connectEbio(call, { api: true, config: { access_control: 'on' } });
  const providerId = res.json.provider.id;
  await addDevice(call, providerId, 'SN1');
  await addDevice(call, providerId, 'SN3');
  await call('own1', 'POST', '/api/admin/access/mappings', { userId: 'cli1', providerId, externalUserId: '101' });
  await call('own1', 'POST', '/api/admin/access/mappings', { userId: 'cli4', providerId, externalUserId: '104' });
  await subscription(db, { id: 's1', client: 'c1', end: istDay(-20) });   // lapsed
  await subscription(db, { id: 's4', client: 'c4', end: istDay(60) });    // active, never blocked

  const run = await call('mgr1', 'POST', '/api/admin/access/access-sync/run');
  assert.equal(run.status, 200);
  const blocks = state.calls.filter((c) => c.method === 'DeviceCommand_BlockUnBlockUser');
  assert.deepEqual(blocks.map((c) => [c.params.DeviceSerialNumber, c.params.EmployeeCode, c.params.BlockUser]).sort(),
    [['SN1', '101', 'true'], ['SN3', '101', 'true']]);
  const m1 = await db.q1("SELECT access_status, sync_status, desired_access FROM access_member_mappings WHERE external_user_id = '101'");
  assert.deepEqual([m1.desired_access, m1.access_status, m1.sync_status], ['DENIED', 'PENDING_SYNC', 'PENDING'], 'SENT is not DENIED');
  const cmds = (await call('own1', 'GET', '/api/admin/access/essl/commands')).json.commands;
  assert.equal(cmds.length, 2);
  assert.ok(cmds.every((c) => c.status === 'SENT' && c.deviceConfirmed === false));
  const m4 = await db.q1("SELECT access_status, sync_status FROM access_member_mappings WHERE external_user_id = '104'");
  assert.deepEqual([m4.access_status, m4.sync_status], ['ALLOWED', 'NEVER'], 'no UNBLOCK for someone Barbell never blocked');

  await call('own1', 'POST', '/api/admin/access/access-sync/run');
  await call('own1', 'POST', '/api/admin/access/access-sync/run');
  assert.equal(state.calls.filter((c) => c.method === 'DeviceCommand_BlockUnBlockUser').length, 2, 'the same command is never sent twice');

  // Renewal: access is restored on both terminals.
  await db.run("UPDATE subscriptions SET end_date = ? WHERE id = 's1'", [istDay(90)]);
  await call('own1', 'POST', '/api/admin/access/access-sync/run');
  const unblocks = state.calls.filter((c) => c.method === 'DeviceCommand_BlockUnBlockUser' && c.params.BlockUser === 'false');
  assert.equal(unblocks.length, 2);
  const after = await db.q1("SELECT desired_access, access_status FROM access_member_mappings WHERE external_user_id = '101'");
  assert.deepEqual([after.desired_access, after.access_status], ['ALLOWED', 'PENDING_SYNC']);
  assert.equal((await db.q1("SELECT COUNT(*) AS n FROM access_device_commands WHERE status = 'SENT' AND operation = 'UNBLOCK'")).n, 2);
});

test('access control: transient failures back off and dead-letter; a refusal fails at once; nothing is re-sent until the owner retries', async (t) => {
  const { call, db, close } = await startApi();
  t.after(close);
  const state = fakeState();
  setSoapTransportForTests(fakeEbioServer(state));
  t.after(() => setSoapTransportForTests(null));
  const res = await connectEbio(call, { api: true, config: { access_control: 'on' } });
  const providerId = res.json.provider.id;
  await addDevice(call, providerId, 'SN1');
  await call('own1', 'POST', '/api/admin/access/mappings', { userId: 'cli1', providerId, externalUserId: '101' });
  await subscription(db, { id: 's1', client: 'c1', end: istDay(-20) });

  state.fail = (m) => (m === 'DeviceCommand_BlockUnBlockUser' ? { ok: false, status: 503, text: '' } : null);
  await call('own1', 'POST', '/api/admin/access/access-sync/run');
  let cmd = await db.q1('SELECT * FROM access_device_commands');
  assert.equal(cmd.status, 'REQUESTED');
  assert.equal(cmd.attempts, 1);
  assert.ok(Date.parse(cmd.next_attempt_at) > Date.now() + 50_000, 'backed off about a minute');
  const m = await db.q1("SELECT access_status FROM access_member_mappings WHERE external_user_id = '101'");
  assert.equal(m.access_status, 'PENDING_SYNC', 'a network failure does not read as blocked');

  // Drive the remaining attempts past their backoff.
  const { processDueCommands } = await import('../src/services/access/essl/commands.js');
  for (let i = 0; i < 6; i += 1) {
    await processDueCommands(db, 'o1', { now: Date.now() + (i + 1) * 3600_000 });
  }
  cmd = await db.q1('SELECT * FROM access_device_commands');
  assert.equal(cmd.status, 'FAILED', 'dead letter after the retry budget');
  assert.equal(cmd.attempts, 5);
  const sentBefore = state.calls.length;
  await call('own1', 'POST', '/api/admin/access/access-sync/run');
  assert.equal(state.calls.length, sentBefore, 'a failed command is not re-issued by itself');
  assert.equal((await db.q1('SELECT COUNT(*) AS n FROM access_device_commands')).n, 1);

  state.fail = null;
  const retry = await call('own1', 'POST', `/api/admin/access/essl/commands/${cmd.id}/retry`);
  assert.equal(retry.status, 200);
  assert.equal(retry.json.command.status, 'SENT');

  // A refusal is final at once.
  await call('own1', 'POST', '/api/admin/access/mappings', { userId: 'cli4', providerId, externalUserId: '104' });
  await subscription(db, { id: 's4', client: 'c4', end: istDay(-30) });
  state.blockAnswer = 'Error: Employee not found on device';
  await call('own1', 'POST', '/api/admin/access/access-sync/run');
  const refused = await db.q1("SELECT status, attempts, last_error FROM access_device_commands WHERE external_user_id = '104'");
  assert.deepEqual([refused.status, refused.attempts], ['FAILED', 1]);
  assert.match(refused.last_error, /Employee not found/);
  assert.equal((await db.q1("SELECT access_status FROM access_member_mappings WHERE external_user_id = '104'")).access_status, 'SYNC_FAILED');
});

test('access control off, or the gym outside the rollout: nothing is sent and the owner is told why', async (t) => {
  const { call, db, close } = await startApi();
  t.after(close);
  const state = fakeState();
  setSoapTransportForTests(fakeEbioServer(state));
  t.after(() => setSoapTransportForTests(null));
  const res = await connectEbio(call, { api: true });   // access_control defaults off
  const providerId = res.json.provider.id;
  await addDevice(call, providerId, 'SN1');
  await call('own1', 'POST', '/api/admin/access/mappings', { userId: 'cli1', providerId, externalUserId: '101' });
  await subscription(db, { id: 's1', client: 'c1', end: istDay(-20) });
  await call('own1', 'POST', '/api/admin/access/access-sync/run');
  assert.equal(state.calls.filter((c) => c.method.startsWith('DeviceCommand')).length, 0);
  assert.equal((await db.q1("SELECT access_status FROM access_member_mappings")).access_status, 'NOT_SUPPORTED');

  await call('own1', 'PATCH', `/api/admin/access/providers/${providerId}`, { config: { access_control: 'on' } });
  const prev = process.env.ESSL_EBIOSERVER_ENABLED;
  process.env.ESSL_EBIOSERVER_ENABLED = 'false';
  t.after(() => { if (prev === undefined) delete process.env.ESSL_EBIOSERVER_ENABLED; else process.env.ESSL_EBIOSERVER_ENABLED = prev; });
  await call('own1', 'POST', '/api/admin/access/access-sync/run');
  assert.equal(state.calls.filter((c) => c.method.startsWith('DeviceCommand')).length, 0);
  assert.equal((await db.q1("SELECT access_status FROM access_member_mappings")).access_status, 'MANUAL_REVIEW');
});

test('Barbell-owned expiry is pushed as the terminal validity window, in the declared date format, once', async (t) => {
  const { call, db, close } = await startApi();
  t.after(close);
  const state = fakeState();
  setSoapTransportForTests(fakeEbioServer(state));
  t.after(() => setSoapTransportForTests(null));
  const res = await connectEbio(call, { api: true, config: { validity_push: 'on', expiry_date_format: 'dd/MM/yyyy', location_code: 'L1' } });
  const providerId = res.json.provider.id;
  await call('own1', 'POST', '/api/admin/access/mappings', { userId: 'cli1', providerId, externalUserId: '101' });
  await subscription(db, { id: 's1', client: 'c1', start: '2026-01-01', end: '2026-12-31' });
  await call('own1', 'POST', '/api/admin/access/access-sync/run');
  await call('own1', 'POST', '/api/admin/access/access-sync/run');
  const pushes = state.calls.filter((c) => c.method === 'UpdateEmployeewithExpiryDates');
  assert.equal(pushes.length, 1, 'the same window is sent once');
  assert.deepEqual(
    [pushes[0].params.EmployeeCode, pushes[0].params.EmployeeExpiryFrom, pushes[0].params.EmployeeExpiryTo, pushes[0].params.EmployeeRole, pushes[0].params.EmployeeLocation],
    ['101', '01/01/2026', '31/12/2026', '0', 'L1']);
  await db.run("UPDATE subscriptions SET end_date = '2027-03-31' WHERE id = 's1'");
  await call('own1', 'POST', '/api/admin/access/access-sync/run');
  const later = state.calls.filter((c) => c.method === 'UpdateEmployeewithExpiryDates');
  assert.equal(later.length, 2);
  assert.equal(later[1].params.EmployeeExpiryTo, '31/03/2027', 'a renewal pushes the new window');
});

/* ══ polling ══════════════════════════════════════════════════════════ */

test('polling by log id: cursor advances, and a punch arriving by web hook AND poll counts once', async (t) => {
  const { call, hook, db, close } = await startApi();
  t.after(close);
  const state = fakeState();
  const a = istWall(50);
  const b = istWall(45);
  state.logs = [['11', a, '101', 'Front Desk', 'Main', 'IN'], ['12', b, '102', 'Front Desk', 'Main', 'IN']];
  setSoapTransportForTests(fakeEbioServer(state));
  t.after(() => setSoapTransportForTests(null));
  const res = await connectEbio(call, { api: true, config: { polling: 'on', webhook_encryption: 'optional' } });
  const providerId = res.json.provider.id;
  await call('own1', 'POST', '/api/admin/access/devices', { name: 'Front Desk', deviceIdentifier: 'SN1', providerId });
  await call('own1', 'POST', '/api/admin/access/mappings', { userId: 'cli1', providerId, externalUserId: '101' });

  // The same punch first arrives by web hook...
  await hook(res.json.esslWebhookShownOnce.path, JSON.stringify({ EmployeeCode: '101', LogDate: a, SerialNumber: 'SN1', Direction: 'IN' }));
  // ...then the poll reads the log.
  const sync = await call('own1', 'POST', `/api/admin/access/providers/${providerId}/sync`);
  assert.equal(sync.status, 202);
  assert.equal(sync.json.job.status, 'SUCCEEDED');
  assert.equal(sync.json.job.result.duplicates, 1, 'one punch, one event');
  assert.equal((await db.q1('SELECT COUNT(*) AS n FROM access_events')).n, 2);
  assert.equal((await db.q1('SELECT poll_cursor FROM access_providers WHERE id = ?', [providerId])).poll_cursor, '12');
  const polled = await db.q1("SELECT device_id, source FROM access_events WHERE external_user_id = '102'");
  assert.equal(polled.source, 'poll');
  assert.ok(polled.device_id, 'attributed by an exact, unique device name');

  state.logs.push(['13', istWall(1), '101', 'Front Desk', 'Main', 'OUT']);
  await call('own1', 'POST', `/api/admin/access/providers/${providerId}/sync`);
  const calls = state.calls.filter((c) => c.method === 'GetDeviceLogsByLogId');
  assert.equal(calls.at(-1).params.LogId, '12', 'asks only for what is new');
  assert.equal((await db.q1('SELECT COUNT(*) AS n FROM access_events')).n, 3);
});

/* ══ the existing terminal (ADMS) path ════════════════════════════════ */

test('terminal (ADMS) settings now save, firmware is recorded, and a visit reaches daily attendance', async (t) => {
  const { call, db, port, close } = await startApi();
  t.after(close);
  const adms = await call('own1', 'POST', '/api/admin/access/providers', { providerKey: 'essl', displayName: 'Reception' });
  const providerId = adms.json.provider.id;
  const patch = await call('own1', 'PATCH', `/api/admin/access/providers/${providerId}`, { config: { allowed_ips: '127.0.0.1', punch_mode: 'status' } });
  assert.equal(patch.status, 200);
  assert.deepEqual([patch.json.provider.config.allowed_ips, patch.json.provider.config.punch_mode], ['127.0.0.1', 'status'],
    'before this change both keys were silently dropped');
  await addDevice(call, providerId, 'BJ2C2014');
  await call('own1', 'POST', '/api/admin/access/mappings', { userId: 'cli1', providerId, externalUserId: '7' });
  const base = `http://127.0.0.1:${port}/iclock`;
  const hs = await fetch(`${base}/cdata?SN=BJ2C2014&options=all&pushver=2.4.1`);
  assert.equal(hs.status, 200);
  assert.equal((await db.q1("SELECT firmware FROM access_devices WHERE device_identifier = 'BJ2C2014'")).firmware, 'pushver 2.4.1');
  const body = `7\t${istWall(30)}\t0\t1\n7\t${istWall(20)}\t0\t1\n`;
  const post = await fetch(`${base}/cdata?SN=BJ2C2014&table=ATTLOG`, { method: 'POST', body, headers: { 'Content-Type': 'text/plain' } });
  assert.equal(await post.text(), 'OK: 2');
  const att = await db.q("SELECT date, present FROM attendance WHERE client_id = 'c1'");
  assert.equal(att.length, 1, 'two entries in one day are one attendance row');
  assert.equal(att[0].date, istWall(30).slice(0, 10), 'filed under the gym-local day of the punch');
  // A day staff already marked by hand is left exactly as it is.
  await db.run("INSERT INTO attendance (id, org_id, client_id, date, present) VALUES ('manual', 'o1', 'c4', ?, 0)", [istDay(0)]);
  const { markDailyAttendance } = await import('../src/services/access/ingest.js');
  assert.equal(await markDailyAttendance(db, { orgId: 'o1', clientId: 'c4', occurredAt: new Date().toISOString() }), false);
  assert.equal((await db.q1("SELECT present FROM attendance WHERE id = 'manual'")).present, 0);
});
