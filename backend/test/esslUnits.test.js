// ============================================================
// eSSL INTEGRATION — the exact parts, tested exactly.
//
// Everything here is pure: date formats (where a guess costs a member a
// month of access), the SOAP envelope (where an unescaped "<" in a name
// becomes a broken request or an injected element), the web hook
// decryption eSSL documents only partly, and the capability flags the
// owner UI renders from. No network, no database.
//
// SIMULATED, NOT HARDWARE: the web hook vector below is generated with the
// scheme verified against eSSL's own published sample (AES-256-CBC, key =
// the 32-character password right-padded with '1', all-zero IV). Nothing
// in this file has talked to a real eBioServer or terminal.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DATE_FORMATS, parseDateIn, formatDateAs, parseLocalDateTime, isIsoDate, classifyResult, splitRecords,
  parseDeviceLogs, directionOf, phoneLast10, EMPLOYEE_CODE,
} from '../src/services/access/essl/formats.js';
import { soapEnvelope, elementText, xmlUnescape, soapCall, assertSoapUrl } from '../src/services/access/essl/soap.js';
import {
  webhookKeyBytes, encryptWebhookData, decryptWebhookData, readDelivery, parseLenientJson, pickPunch, generateWebhookPassword,
} from '../src/services/access/essl/webhook.js';
import { ebioserverEnabledFor, ebioserverGloballyEnabled, providerTrafficAllowed } from '../src/services/access/essl/feature.js';
import { parseRoster, resolveColumns } from '../src/services/access/essl/roster.js';
import { backoffMs, accessStateFrom } from '../src/services/access/essl/commands.js';
import { membershipSourceOf } from '../src/services/access/essl/validity.js';

/* ── dates: named formats, never guessed ──────────────────────────── */

test('the same text means different days under different declared formats -- and never a guess', () => {
  assert.equal(parseDateIn('03/04/2026', 'dd/MM/yyyy'), '2026-04-03');
  assert.equal(parseDateIn('03/04/2026', 'MM/dd/yyyy'), '2026-03-04');
  assert.equal(parseDateIn('2026-04-03', 'yyyy-MM-dd'), '2026-04-03');
  assert.equal(parseDateIn('03-04-2026', 'dd-MM-yyyy'), '2026-04-03');
  // The wrong shape for the declared format is refused, not reinterpreted.
  assert.equal(parseDateIn('2026-04-03', 'dd/MM/yyyy'), null);
  assert.equal(parseDateIn('03/04/2026', 'yyyy-MM-dd'), null);
  assert.equal(parseDateIn('anything', 'not-a-format'), null);
});

test('impossible and out-of-range dates are refused rather than rolled over', () => {
  assert.equal(parseDateIn('30/02/2026', 'dd/MM/yyyy'), null, 'February 30th does not become March 2nd');
  assert.equal(parseDateIn('2026-13-01', 'yyyy-MM-dd'), null);
  assert.equal(parseDateIn('1999-12-31', 'yyyy-MM-dd'), null);
  assert.equal(parseDateIn('29/02/2028', 'dd/MM/yyyy'), '2028-02-29', 'a real leap day is fine');
  assert.equal(isIsoDate('2026-02-29'), false);
  assert.equal(isIsoDate('2026-12-31'), true);
});

test('dates written for eBioServer round-trip in every declared format', () => {
  for (const f of DATE_FORMATS) {
    const out = formatDateAs('2026-12-31', f);
    assert.equal(parseDateIn(out, f), '2026-12-31', f);
  }
  assert.equal(formatDateAs('2026-12-31', 'dd/MM/yyyy'), '31/12/2026');
  assert.equal(formatDateAs('not a date', 'dd/MM/yyyy'), null);
});

test('device wall times stay local and are validated', () => {
  assert.equal(parseLocalDateTime('2025-01-18 16:27:09'), '2025-01-18 16:27:09');
  assert.equal(parseLocalDateTime('2025-01-18T16:27'), '2025-01-18 16:27:00');
  assert.equal(parseLocalDateTime('18/01/2025 06:05:00', 'dd/MM/yyyy'), '2025-01-18 06:05:00');
  assert.equal(parseLocalDateTime('2025-01-18 24:00:00'), null);
  assert.equal(parseLocalDateTime('2025-01-18'), null, 'a date alone is not a punch time');
});

/* ── eSSL answers ─────────────────────────────────────────────────── */

test('an eSSL answer is success only when it plainly is', () => {
  assert.equal(classifyResult('Success').ok, true);
  assert.equal(classifyResult('Employee Updated Successfully').ok, true);
  for (const bad of ['', '   ', 'Error', 'Invalid User Name or Password', 'Employee not found', 'Failed to send command',
    'Unauthorized', 'Object reference exception']) {
    assert.equal(classifyResult(bad).ok, false, `"${bad}" must not read as success`);
  }
});

test('GetDeviceLogsByLogId records parse in the documented field order, commas in names included', () => {
  const raw = '101,2025-01-18 06:05:00,E101,Front Desk,Main,IN;'
    + '102,2025-01-18 07:10:12,E202,Gym, Floor 1,Annex,OUT;'
    + 'garbage;'
    + '103,18-01-2025 08:00,E303,Back,Main,IN;';
  const { punches, bad } = parseDeviceLogs(raw);
  assert.equal(punches.length, 2);
  assert.equal(bad, 2, 'a malformed record and a date in the wrong format are both counted, not guessed');
  assert.deepEqual(punches[0], { logId: '101', local: '2025-01-18 06:05:00', code: 'E101', deviceName: 'Front Desk', location: 'Main', direction: 'IN' });
  assert.equal(punches[1].deviceName, 'Gym');
  assert.equal(punches[1].direction, 'OUT');
  assert.equal(splitRecords('a,b;;c,d;').length, 2);
});

test('directions and phone numbers', () => {
  assert.equal(directionOf('IN'), 'ENTRY');
  assert.equal(directionOf('out'), 'EXIT');
  assert.equal(directionOf('Break'), null, 'an unknown state is not guessed into an entry');
  assert.equal(phoneLast10('+91 98765-43210'), '9876543210');
  assert.equal(phoneLast10('098765 43210'), '9876543210');
  assert.equal(phoneLast10('12345'), null);
  assert.ok(EMPLOYEE_CODE.test('GYM-0042'));
  assert.ok(!EMPLOYEE_CODE.test('a,b'), 'separators cannot hide inside a code');
  assert.ok(!EMPLOYEE_CODE.test('<x>'));
});

/* ── SOAP ─────────────────────────────────────────────────────────── */

test('the SOAP envelope escapes every value and refuses odd element names', () => {
  const xml = soapEnvelope('UpdateEmployee', [['UserName', 'admin'], ['EmployeeName', 'Ravi <b>&"\'</b>'], ['BlockUser', true]]);
  assert.match(xml, /<UpdateEmployee xmlns="http:\/\/tempuri.org\/">/);
  assert.match(xml, /<EmployeeName>Ravi &lt;b&gt;&amp;&quot;&apos;&lt;\/b&gt;<\/EmployeeName>/);
  assert.match(xml, /<BlockUser>true<\/BlockUser>/);
  assert.throws(() => soapEnvelope('Bad Method', []));
  assert.throws(() => soapEnvelope('Ok', [['x><y', '1']]));
});

test('results are read from any namespace prefix, empty elements and entities included', () => {
  assert.equal(elementText('<a:GetDeviceListResult>1,2&amp;3</a:GetDeviceListResult>', 'GetDeviceListResult'), '1,2&3');
  assert.equal(elementText('<GetDeviceListResult />', 'GetDeviceListResult'), '');
  assert.equal(elementText('<Other>x</Other>', 'GetDeviceListResult'), null);
  assert.equal(xmlUnescape('&#65;&#x42;&lt;'), 'AB<');
});

test('soapCall: result, SOAP fault and HTTP error are told apart; the envelope carries the SOAPAction', async () => {
  const seen = [];
  const ok = async (url, opts) => {
    seen.push(opts);
    return { ok: true, status: 200, text: '<soap:Envelope><soap:Body><GetDeviceListResponse><GetDeviceListResult>Success</GetDeviceListResult></GetDeviceListResponse></soap:Body></soap:Envelope>' };
  };
  const r1 = await soapCall({ url: 'https://ebio.example.in/webservice.asmx', method: 'GetDeviceList', params: [['Location', '']], fetchImpl: ok });
  assert.equal(r1.ok, true);
  assert.equal(r1.result, 'Success');
  assert.equal(seen[0].headers.SOAPAction, '"http://tempuri.org/GetDeviceList"');
  assert.equal(seen[0].method, 'POST');

  const fault = async () => ({ ok: false, status: 500, text: '<soap:Fault><faultcode>soap:Server</faultcode><faultstring>Server was unable to process request.</faultstring></soap:Fault>' });
  const r2 = await soapCall({ url: 'https://ebio.example.in/webservice.asmx', method: 'GetDeviceList', fetchImpl: fault });
  assert.equal(r2.ok, false);
  assert.match(r2.fault, /unable to process/);

  const redirect = async () => ({ ok: false, status: 302, redirected: true, text: '' });
  const r3 = await soapCall({ url: 'https://ebio.example.in/webservice.asmx', method: 'GetDeviceList', fetchImpl: redirect });
  assert.equal(r3.ok, false);
  assert.match(r3.fault, /redirect/);
});

test('credentials never go to a private address, nor over plain http in production', async () => {
  assert.throws(() => assertSoapUrl('https://192.168.1.10/webservice.asmx', { isProd: false }), /private|internal/);
  assert.throws(() => assertSoapUrl('https://localhost/webservice.asmx', { isProd: false }));
  assert.throws(() => assertSoapUrl('http://ebio.example.in/webservice.asmx', { isProd: true }), /https/);
  assert.equal(assertSoapUrl('https://ebio.example.in/webservice.asmx', { isProd: true }), 'https://ebio.example.in/webservice.asmx');
  let called = false;
  await assert.rejects(soapCall({ url: 'http://10.0.0.5/webservice.asmx', method: 'GetDeviceList', fetchImpl: async () => { called = true; } }));
  assert.equal(called, false, 'the guard runs before any request leaves');
});

/* ── the web hook ─────────────────────────────────────────────────── */

test('the web hook key is the password right-padded with "1" to 32 characters, as eSSL documents', () => {
  assert.equal(webhookKeyBytes('essl1234').toString('utf8'), `essl1234${'1'.repeat(24)}`);
  assert.equal(webhookKeyBytes('x'.repeat(40)).length, 32);
  assert.throws(() => webhookKeyBytes(''));
  const g = generateWebhookPassword();
  assert.equal(g.length, 32);
  assert.match(g, /^[A-Za-z0-9]{32}$/, 'typeable by hand, exactly 32 single-byte characters');
});

test('encrypted deliveries decrypt with AES-256-CBC and a zero IV; a wrong key is refused, not garbled', () => {
  const punch = { EmployeeCode: 'S1123', DownloadDate: '2025-01-18 16:28:37', LogDate: '2025-01-18 16:27:09', DeviceName: 'SilkBio',
    SerialNumber: 'AEXY182960104', Direction: 'IN', DeviceDirection: 'Device', WorkCode: '0', VerificationType: 'Finger', GPS: '0,0' };
  const data = encryptWebhookData(JSON.stringify(punch, null, 2), 'essl1234');
  // Deterministic: the zero IV means the same punch always encrypts the same way.
  assert.equal(encryptWebhookData(JSON.stringify(punch, null, 2), 'essl1234'), data);
  assert.deepEqual(JSON.parse(decryptWebhookData(data, 'essl1234')), punch);
  const ok = readDelivery(JSON.stringify({ data }), { password: 'essl1234', requireEncryption: true });
  assert.equal(ok.error, null);
  assert.equal(ok.encrypted, true);
  assert.equal(ok.punches[0].EmployeeCode, 'S1123');
  const wrong = readDelivery(JSON.stringify({ data }), { password: 'someone-else', requireEncryption: true });
  assert.match(wrong.error, /could not decrypt/);
  assert.equal(wrong.punches.length, 0);
});

test('plaintext, batches and eSSL-style curly quotes are read; plaintext is refused when encryption is required', () => {
  const one = '{"EmployeeCode":"7","LogDate":"2025-01-18 06:00:00","Direction":"IN"}';
  assert.equal(readDelivery(one).punches.length, 1);
  assert.equal(readDelivery(`[${one},${one}]`).punches.length, 2);
  assert.equal(readDelivery(one, { requireEncryption: true }).error, 'this connection only accepts encrypted deliveries');
  // eSSL's own manual prints “DownloadDate":"…” with typographic quotes.
  assert.equal(parseLenientJson('{ “EmployeeCode": "7” }').EmployeeCode, '7');
  assert.equal(readDelivery('not json').error, 'body is not JSON');
  assert.equal(readDelivery(JSON.stringify({ data: 'abc' })).error, 'encrypted delivery, but no webhook key is set for this connection');
});

test('only the documented punch fields are kept -- GPS is dropped', () => {
  const p = pickPunch({ EmployeeCode: ' 9 ', LogDate: '2025-01-18 06:00:00', SerialNumber: 'SN1', Direction: 'IN', GPS: '12.9,77.6', Finger: 'AAAA' });
  assert.deepEqual(Object.keys(p).sort(), ['code', 'deviceDirection', 'deviceName', 'direction', 'logDate', 'serial', 'workCode']);
  assert.equal(p.code, '9');
});

/* ── rollout gate ─────────────────────────────────────────────────── */

test('the eBioServer rollout gate: off unless enabled, and limited to pilot gyms when a list is given', () => {
  assert.equal(ebioserverGloballyEnabled({ ESSL_EBIOSERVER_ENABLED: 'false' }), false);
  assert.equal(ebioserverEnabledFor('o1', { ESSL_EBIOSERVER_ENABLED: 'true' }), true);
  assert.equal(ebioserverEnabledFor('o1', { ESSL_EBIOSERVER_ENABLED: 'true', ESSL_PILOT_ORG_IDS: 'o2, o3' }), false);
  assert.equal(ebioserverEnabledFor('o2', { ESSL_EBIOSERVER_ENABLED: 'true', ESSL_PILOT_ORG_IDS: 'o2, o3' }), true);
  // The terminal (ADMS) path is never behind this gate.
  assert.equal(providerTrafficAllowed({ provider_key: 'essl', org_id: 'o1' }, { ESSL_EBIOSERVER_ENABLED: 'false' }), true);
  assert.equal(providerTrafficAllowed({ provider_key: 'essl_ebioserver', org_id: 'o1' }, { ESSL_EBIOSERVER_ENABLED: 'false' }), false);
});

/* ── capability declarations ──────────────────────────────────────── */

test('eBioServer declares only what eSSL documents, and the config decides what is switched on', async () => {
  const { getProvider, effectiveCapabilities, listProviders } = await import('../src/services/access/providers/index.js');
  await import('../src/services/access/providers/builtin.js');
  const a = getProvider('essl_ebioserver');
  assert.ok(a, 'registered');
  assert.equal(a.capabilities.supportsValidityRead, false, 'no documented way to READ expiry dates');
  assert.equal(a.capabilities.supportsCommandAck, false, 'no documented way to confirm a terminal applied a block');

  const hookOnly = effectiveCapabilities(a, {});
  assert.equal(hookOnly.supportsWebhooks, true);
  for (const c of ['supportsMemberSync', 'supportsPolling', 'supportsAccessPermissionSync', 'supportsValidityWrite']) {
    assert.equal(hookOnly[c], false, `${c} needs the API`);
  }
  const api = { baseUrl: 'https://ebio.example.in/webservice.asmx', username: 'admin' };
  assert.equal(effectiveCapabilities(a, api).supportsMemberSync, true);
  assert.equal(effectiveCapabilities(a, api).supportsAccessPermissionSync, false, 'block/unblock is an explicit opt-in');
  assert.equal(effectiveCapabilities(a, { ...api, access_control: 'on' }).supportsAccessPermissionSync, true);
  assert.equal(effectiveCapabilities(a, { ...api, validity_push: 'on' }).supportsValidityWrite, false, 'no date format, no push');
  assert.equal(effectiveCapabilities(a, { ...api, validity_push: 'on', expiry_date_format: 'dd/MM/yyyy', location_code: 'L1' }).supportsValidityWrite, true);

  const etl = listProviders().find((p) => p.key === 'essl_etimetracklite');
  assert.equal(etl.implemented, false, 'eTimeTrackLite is recognised, not claimed');
});

/* ── roster, queue, ownership helpers ─────────────────────────────── */

test('a roster file: columns by common names, bad rows rejected with their line, duplicates refused', () => {
  const csv = 'Employee Code,Name,Mobile,Start Date,Expiry Date\n'
    + 'E1,Rahul,+91 98765 43210,01/01/2026,31/12/2026\n'
    + 'E2,Asha,,01/01/2026,31/02/2026\n'
    + ',NoCode,,,\n'
    + 'E1,Rahul again,,,\n'
    + 'E3,Late,,01/12/2026,01/01/2026\n';
  const { rows, errors, columns } = parseRoster(csv, { dateFormat: 'dd/MM/yyyy' });
  assert.deepEqual(rows.map((r) => [r.code, r.validFrom, r.validTo]), [['E1', '2026-01-01', '2026-12-31']]);
  assert.deepEqual(errors.map((e) => e.line), [3, 4, 5, 6]);
  assert.equal(columns.phone, 'Mobile');
  assert.throws(() => parseRoster('Name\nRahul\n', { dateFormat: 'yyyy-MM-dd' }), /employee code column/);
  assert.deepEqual(resolveColumns(['PIN', 'Valid Till']), { code: 'PIN', validTo: 'Valid Till' });
});

test('command backoff doubles; access state never claims more than the commands prove', () => {
  assert.deepEqual([1, 2, 3, 4].map(backoffMs), [60_000, 120_000, 240_000, 480_000]);
  assert.equal(accessStateFrom([{ status: 'SENT' }, { status: 'SENT' }], 'DENIED').accessStatus, 'PENDING_SYNC', 'SENT is not DENIED');
  assert.equal(accessStateFrom([{ status: 'ACKNOWLEDGED' }], 'DENIED').accessStatus, 'DENIED');
  assert.equal(accessStateFrom([{ status: 'ACKNOWLEDGED' }, { status: 'FAILED', last_error: 'x' }], 'DENIED').accessStatus, 'SYNC_FAILED');
  assert.equal(accessStateFrom([], 'DENIED'), null);
  assert.equal(membershipSourceOf({}), 'barbell', 'Barbell owns dates unless the owner says otherwise');
  assert.equal(membershipSourceOf({ membership_source: 'nonsense' }), 'barbell');
});
