// ============================================================
// A DEMO GYM WITH A HIKVISION TERMINAL -- for trying onboarding and door
// attendance on your own machine, without a terminal.
//
// Used by scripts/seed-hikvision-demo.js (which refuses anything but the
// local SQLite database) and by its test.
//
// Nothing here writes a visit or an attendance row itself: members come in
// through the real member import, and every scan goes through the same code
// a real terminal's scan does (processConnectorBatch), at the time it
// "happened". What the screens show is therefore what the product does.
//
// Invented people only. Emails end in .example / .test (reserved, never
// delivered) and phone numbers are made up.
// ============================================================
import { hashPassword } from '../../src/auth.js';
import { createBatch, validateBatch, importChunk } from '../../src/services/onboarding/importEngine.js';
import { processConnectorBatch } from '../../src/services/access/hikvision.js';
import { mapOnConnector } from '../../src/services/access/identity.js';
import { evaluateOrgAccess } from '../../src/services/access/membershipSync.js';
import { dayKey, shiftDayKey } from '../../src/utils/time.js';

export const DEMO = Object.freeze({
  orgId: 'org_hikdemo', slug: 'hikvision-demo', gym: 'Hikvision Demo Gym',
  ownerEmail: 'owner@hikvision-demo.test', password: 'demo1234',
  providerId: 'hikvision-demo-connection', deviceId: 'dev_hikdemo', serial: 'DEMO-DS-K1T320EFWX-0001', tz: 'Asia/Kolkata',
});
const MIN = 60_000;
const DAY = 86400_000;

// On Barbell already, with their own login. [key, name, Employee No.]
const WITH_LOGIN = [['asha', 'Asha Rao', '1001'], ['vikram', 'Vikram Jain', '1002'], ['neha', 'Neha Kapoor', '1003']];
// Imported from the gym's list, no login. The last two have no Employee No.:
// they scan as 1021 and 1022 and wait to be mapped.
const IMPORTED = [
  ['Rohan Iyer', '1004'], ['Isha Bose', '1005'], ['Kabir Das', '1006'], ['Meera Nair', '1007'], ['Arjun Menon', '1008'],
  ['Diya Kulkarni', '1009'], ['Aditya Pillai', '1010'], ['Kavya Reddy', '1011'], ['Dhruv Malhotra', '1012'], ['Tara Chopra', '1013'],
  ['Sana Shaikh', ''], ['Farhan Ali', ''],
];
export const UNMAPPED = Object.freeze({ 1021: 'Sana Shaikh', 1022: 'Farhan Ali' });
export const LAPSED = '1013';          // Tara's membership ended last week; she still comes
const TRAINER_NO = '9001';

const dmy = (key) => key.split('-').reverse().join('/');
/** Small, repeatable variety: same input, same number. */
const vary = (seed, n) => { let h = 7; for (const c of String(seed)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h % n; };

let serialNo = 0;
const scanAt = (employeeNo, ms, over = {}) => ({
  clientEventId: `demo-${employeeNo}-${ms}`, deviceSerial: DEMO.serial,
  occurredAt: new Date(ms).toISOString(), receivedAt: new Date(ms).toISOString(),
  majorEventType: 5, subEventType: 38, serialNo: ++serialNo, employeeNo, currentVerifyMode: 'fp', ...over,
});
/** One scan, handled as if it had just arrived. */
async function deliver(db, provider, ev) {
  const [r] = await processConnectorBatch(db, { provider, config: { direction_mode: 'toggle' }, events: [ev], now: Date.parse(ev.occurredAt) + 1000 });
  return r;
}

/**
 * Take the earlier copy out, whatever has been done in it since (signing in,
 * payments, invites...). Only rows of this gym's own fixed id, and rows that
 * point at its people. All or nothing: a foreign key left dangling fails the
 * commit and the gym stays as it was.
 */
async function removeDemoGym(db) {
  const { orgId } = DEMO;
  if (!(await db.q1('SELECT id FROM organizations WHERE id = ?', [orgId]))) return;
  const tables = (await db.q("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")).map((t) => t.name);
  const shape = [];
  for (const t of tables) {
    shape.push({ t, cols: (await db.q(`PRAGMA table_info("${t}")`)).map((c) => c.name), fks: await db.q(`PRAGMA foreign_key_list("${t}")`) });
  }
  await db.tx(async (tx) => {
    await tx.exec('PRAGMA defer_foreign_keys = ON');
    for (const parent of ['clients', 'users']) {
      for (const { t, fks } of shape) {
        if (t === 'clients' || t === 'users') continue;
        for (const f of fks.filter((x) => x.table === parent)) {
          await tx.run(`DELETE FROM "${t}" WHERE "${f.from}" IN (SELECT id FROM ${parent} WHERE org_id = ?)`, [orgId]);
        }
      }
    }
    for (const { t, cols } of shape) {
      if (cols.includes('org_id')) await tx.run(`DELETE FROM "${t}" WHERE org_id = ?`, [orgId]);
    }
    await tx.run('DELETE FROM organizations WHERE id = ?', [orgId]);
  });
}

/** Build the demo gym, replacing an earlier copy of it. */
export async function seedHikvisionDemo(db, { now = Date.now() } = {}) {
  if (db.driver !== 'sqlite') throw new Error('The Hikvision demo gym is for a local SQLite database only.');
  const { orgId, providerId } = DEMO;
  const taken = await db.q1('SELECT id FROM organizations WHERE slug = ? AND id != ?', [DEMO.slug, orgId]);
  if (taken) throw new Error(`Another gym already uses the address "${DEMO.slug}". Nothing was changed.`);
  await removeDemoGym(db);

  const ts = new Date(now).toISOString();
  const today = dayKey(new Date(now), DEMO.tz);
  await db.run(`INSERT INTO organizations (id, name, slug, type, timezone, created_at) VALUES (?, ?, ?, 'gym', ?, ?)`, [orgId, DEMO.gym, DEMO.slug, DEMO.tz, ts]);
  await db.run('INSERT INTO gym_settings (org_id, crowd_capacity) VALUES (?, 40)', [orgId]);
  const hash = await hashPassword(DEMO.password);
  const user = (key, role, name, email) => db.run(
    `INSERT INTO users (id, org_id, email, password_hash, role, name, active, email_verified, created_at) VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?)`,
    [`usr_hikdemo_${key}`, orgId, email, hash, role, name, ts]);
  await user('owner', 'GYM_OWNER', 'Demo Owner', DEMO.ownerEmail);
  await user('trainer', 'TRAINER', 'Pooja Nair', 'trainer@hikvision-demo.test');
  for (const [pid, name, amount, days] of [['pkg_hikdemo', 'Monthly', 1500, 30], ['pkg_hikdemo_y', 'Annual', 12000, 365]]) {
    await db.run(`INSERT INTO packages (id, org_id, name, amount, currency, period_days) VALUES (?, ?, ?, ?, 'INR', ?)`, [pid, orgId, name, amount, days]);
  }
  for (const [key, name] of WITH_LOGIN) {
    await user(key, 'CLIENT', name, `${key}@hikvision-demo.test`);
    await db.run('INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?, ?, ?, ?)', [`cli_hikdemo_${key}`, `usr_hikdemo_${key}`, orgId, ts]);
    await db.run(`INSERT INTO subscriptions (id, org_id, client_id, package_id, plan_name, amount, start_date, end_date, status, lifecycle_status, created_at)
                  VALUES (?, ?, ?, 'pkg_hikdemo', 'Monthly', 1500, ?, ?, 'active', 'ACTIVE', ?)`,
    [`sub_hikdemo_${key}`, orgId, `cli_hikdemo_${key}`, shiftDayKey(today, -10), shiftDayKey(today, 20), ts]);
  }

  // The terminal. No signing secret is made: a demo needs none, and none is
  // printed. To point a real connector at this gym, use "Rotate secret".
  await db.run(`INSERT INTO access_providers (id, org_id, provider_key, display_name, status, auth_type, config_json, created_at, updated_at)
                VALUES (?, ?, 'hikvision', 'Reception terminal', 'ACTIVE', 'hmac', '{"direction_mode":"toggle"}', ?, ?)`, [providerId, orgId, ts, ts]);
  await db.run(`INSERT INTO access_devices (id, org_id, provider_id, device_name, device_identifier, device_type, direction, status, created_at, updated_at)
                VALUES (?, ?, ?, 'Reception', ?, 'fingerprint', 'both', 'ACTIVE', ?, ?)`, [DEMO.deviceId, orgId, providerId, DEMO.serial, ts, ts]);
  const provider = await db.q1('SELECT * FROM access_providers WHERE id = ?', [providerId]);
  const by = { actorUserId: 'usr_hikdemo_owner', actorRole: 'GYM_OWNER', via: 'demo' };
  for (const [key, , no] of WITH_LOGIN) await mapOnConnector(db, { orgId, provider, externalUserId: no, userId: `usr_hikdemo_${key}`, clientId: `cli_hikdemo_${key}`, ...by });
  await mapOnConnector(db, { orgId, provider, externalUserId: TRAINER_NO, userId: 'usr_hikdemo_trainer', ...by });

  // The rest of the gym, through the real import.
  const headers = ['Name', 'Phone', 'Email', 'Plan', 'Start date', 'Expiry date', 'Employee No.'];
  const rows = IMPORTED.map(([name, no], i) => [
    name, `98200${String(10000 + i * 37)}`, `${name.toLowerCase().replace(/ /g, '.')}@gym.example`, 'Monthly',
    dmy(shiftDayKey(today, no === LAPSED ? -37 : -20)), dmy(shiftDayKey(today, no === LAPSED ? -7 : 25)), no]);
  const batchId = await createBatch(db, { orgId, source: 'file', fileName: 'demo-members.csv', headers, rows, createdBy: 'usr_hikdemo_owner' });
  const v = await validateBatch(db, {
    orgId, batchId, today, options: { dateOrder: 'DMY' },
    mapping: { name: 'Name', phone: 'Phone', email: 'Email', plan: 'Plan', startDate: 'Start date', endDate: 'Expiry date', employeeNo: 'Employee No.' },
  });
  if (v.error || v.counts.toImport !== rows.length) throw new Error(`The demo members did not pass the import check: ${JSON.stringify(v)}`);
  const done = await importChunk(db, { orgId, batchId, actor: { id: 'usr_hikdemo_owner', role: 'GYM_OWNER' }, limit: 100 });

  // A week at the door: most people most days, morning or evening, an hour
  // or so each, one stray repeat scan, and nobody after "now".
  const events = [];
  const everyone = [...WITH_LOGIN.map((x) => x[2]), ...IMPORTED.map((x) => x[1]).filter(Boolean), ...Object.keys(UNMAPPED), TRAINER_NO];
  const midnight = (key) => Date.parse(`${key}T00:00:00+05:30`);
  const insideNow = new Set(['1001', '1004', '1005', TRAINER_NO]);
  for (let d = 6; d >= 0; d -= 1) {
    const key = shiftDayKey(today, -d);
    for (const no of everyone) {
      if (d === 0 && insideNow.has(no)) continue;
      if (vary(`${no}-day-${d}`, 10) >= 7) continue;
      const hour = vary(`${no}-habit`, 2) ? 6 : 17;
      const inAt = midnight(key) + (hour * 60 + vary(`${no}-in-${d}`, 150)) * MIN;
      const outAt = inAt + (50 + vary(`${no}-stay-${d}`, 45)) * MIN;
      if (outAt > now - 2 * 60 * MIN) continue;
      events.push(scanAt(no, inAt), scanAt(no, outAt));
      if (vary(`${no}-again-${d}`, 6) === 0) events.push(scanAt(no, inAt + 20_000));
    }
  }
  [...insideNow].forEach((no, i) => events.push(scanAt(no, now - (55 - i * 13) * MIN)));
  // A finger the terminal refused.
  events.push(scanAt('1006', now - 30 * MIN, { subEventType: 39 }));
  events.sort((a, b) => Date.parse(a.occurredAt) - Date.parse(b.occurredAt));
  const outcomes = {};
  for (const ev of events) {
    const r = await deliver(db, provider, ev);
    const k = r.outcome || r.status;
    outcomes[k] = (outcomes[k] || 0) + 1;
  }
  await evaluateOrgAccess(db, orgId, { tz: DEMO.tz });
  return { orgId, providerId, today, imported: done.imported, scans: events.length, outcomes };
}

/** One more scan, right now -- the finger on the reader. */
export async function demoScan(db, employeeNo, { now = Date.now() } = {}) {
  if (db.driver !== 'sqlite') throw new Error('Demo scans are for a local SQLite database only.');
  const provider = await db.q1('SELECT * FROM access_providers WHERE id = ? AND org_id = ?', [DEMO.providerId, DEMO.orgId]);
  if (!provider) throw new Error('Create the demo gym first: npm run seed:hikvision');
  return deliver(db, provider, scanAt(String(employeeNo), now));
}
