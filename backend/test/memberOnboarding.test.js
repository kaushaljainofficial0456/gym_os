// ============================================================
// EXISTING-MEMBER ONBOARDING -- "Barbell Fitness Test Gym", end to end.
//
// Synthetic data only. Builds a gym with 1 owner, 1 manager, 2
// receptionists (managers with front-desk permissions), 4 trainers and four
// plans, then imports 300 members from a CSV that contains duplicate
// phones, missing emails, expired memberships, payments, family members
// sharing a phone, and broken rows -- through the real HTTP routes. Then:
// invitations, claiming with the emailed code, a member declining, renewal,
// payment, check-in, permissions, a second gym trying to reach in, and the
// set-up checklist.
//
// Runs on in-memory SQLite by default; with TEST_DATABASE_URL set, the same
// tests run on PostgreSQL (plus a concurrent-import race on a pooled,
// row-level-security database).
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import express from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../src/config.js';
import { memDb, pgPoolDb, PG_URL } from './helpers/followupsDb.js';
import { applyManagerPortalSqlite, applyManagerPortalPg } from '../scripts/lib/managerPortalSchema.js';
import { applyMemberOnboardingSqlite, applyMemberOnboardingPg } from '../scripts/lib/memberOnboardingSchema.js';
import managerRoutes from '../src/routes/manager.js';
import memberClaimRoutes from '../src/routes/memberClaim.js';
import authRoutes from '../src/routes/auth.js';
import enrollmentRoutes from '../src/routes/enrollment.js';
import dashboardRoutes from '../src/routes/dashboard.js';
import clientRoutes from '../src/routes/clients.js';
import workoutRoutes from '../src/routes/workouts.js';
import alertRoutes from '../src/routes/alerts.js';
import reportRoutes from '../src/routes/reports.js';
import messageRoutes from '../src/routes/messages.js';
import adminRoutes from '../src/routes/admin.js';
import trainerRoutes from '../src/routes/trainer.js';
import { JWT_ALGORITHM } from '../src/auth.js';
import { resetRateLimits } from '../src/rateLimit.js';
import { dayKey, shiftDayKey } from '../src/utils/time.js';
import { _mockOutbox as outbox } from '../src/services/notifications/emailProvider.js';
import { readSheet, parseCsv, csvCell, decodeText, SheetError } from '../src/services/onboarding/sheet.js';
import { normalizePhone, parseDate, detectDateOrder, suggestMapping, normalizeRow, looksLikeFormula, startFromEnd } from '../src/services/onboarding/normalize.js';
import { onboardingStatus, maskEmail } from '../src/services/onboarding/memberInvites.js';
import { importChunk } from '../src/services/onboarding/importEngine.js';
import { hashPassword } from '../src/auth.js';
import { ensureIndependentOrgId } from '../src/services/enterprise/gymExit.js';
import { issueEnrollmentToken } from '../src/services/enterprise/enrollmentToken.js';

const today = dayKey(new Date());
const K = (d) => shiftDayKey(today, d);
const dmy = (key) => { const [y, m, d] = key.split('-'); return `${d}/${m}/${y}`; };

/* ─────────────── unit: reading sheets ─────────────── */

test('csv: quotes, embedded commas and newlines, semicolons, BOM, Windows-1252', () => {
  assert.deepEqual(parseCsv('a,b\r\n"x, y","he said ""hi"""\n'), [['a', 'b'], ['x, y', 'he said "hi"']]);
  assert.deepEqual(parseCsv('name;phone\nRiya;98765\n'), [['name', 'phone'], ['Riya', '98765']]);
  assert.deepEqual(parseCsv('a,b\n"line1\nline2",2\n'), [['a', 'b'], ['line1\nline2', '2']]);
  assert.equal(decodeText(Buffer.from('﻿name', 'utf8')), 'name');
  assert.equal(decodeText(Buffer.from([0x52, 0xe9, 0x6e, 0x75])), 'Rénu', 'not UTF-8: read as Windows-1252');
  assert.equal(decodeText(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('ab', 'utf16le')])), 'ab');
  const s = readSheet(Buffer.from('Name,Name,\nA,B,C\n'), 'x.csv');
  assert.deepEqual(s.headers, ['Name', 'Name (2)', 'Column 3']);
  assert.throws(() => readSheet(Buffer.from('Name\n'), 'x.csv'), SheetError);
  assert.throws(() => readSheet(Buffer.alloc(6 * 1024 * 1024, 65), 'x.csv'), /larger than 5 MB/);
  assert.throws(() => readSheet(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0, 0, 0, 0, 0]), 'old.xls'), /old Excel/);
});

/** A minimal .xlsx (zip of XML) built here, so the reader is tested on a real file shape. */
function makeXlsx(rows) {
  const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const shared = [];
  const sheetRows = rows.map((r, i) => `<row r="${i + 1}">${r.map((v, j) => {
    const ref = `${String.fromCharCode(65 + j)}${i + 1}`;
    if (typeof v === 'number') return `<c r="${ref}"><v>${v}</v></c>`;
    shared.push(v);
    return `<c r="${ref}" t="s"><v>${shared.length - 1}</v></c>`;
  }).join('')}</row>`).join('');
  const files = {
    'xl/workbook.xml': '<workbook xmlns:r="r"><sheets><sheet name="Members" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
    'xl/sharedStrings.xml': `<sst>${shared.map((s) => `<si><t>${esc(s)}</t></si>`).join('')}</sst>`,
    'xl/worksheets/sheet1.xml': `<worksheet><sheetData>${sheetRows}</sheetData></worksheet>`,
  };
  const locals = []; const centrals = []; let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const data = zlib.deflateRawSync(Buffer.from(text));
    const nameBuf = Buffer.from(name);
    const local = Buffer.alloc(30); local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18); local.writeUInt16LE(nameBuf.length, 26);
    const central = Buffer.alloc(46); central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(8, 10);
    central.writeUInt32LE(data.length, 20); central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(offset, 42);
    locals.push(local, nameBuf, data); centrals.push(central, nameBuf);
    offset += 30 + nameBuf.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

test('xlsx: shared strings, numbers, Excel day numbers', () => {
  const buf = makeXlsx([['Name', 'Mobile', 'Expiry'], ['Arjun Rao', 9876543210, 46387], ['Neha & Co', '9123456789', '31/12/2026']]);
  const s = readSheet(buf, 'members.xlsx');
  assert.deepEqual(s.headers, ['Name', 'Mobile', 'Expiry']);
  assert.deepEqual(s.rows[0], ['Arjun Rao', '9876543210', '46387']);
  assert.equal(s.rows[1][0], 'Neha & Co');
  assert.equal(parseDate('46387').value, '2026-12-31');
});

test('phones, dates, formulas, mapping', () => {
  assert.equal(normalizePhone('98765 43210').value, '+919876543210');
  assert.equal(normalizePhone('+91-98765-43210').key, '9876543210');
  assert.equal(normalizePhone('09876543210').value, '+919876543210');
  assert.equal(normalizePhone('+44 7700 900123').value, '+447700900123');
  assert.match(normalizePhone('9.87654E+09').error, /Excel/);
  assert.ok(normalizePhone('12345').error);
  assert.equal(parseDate('05/12/2026').value, '2026-12-05');
  assert.equal(parseDate('05/12/2026', 'MDY').value, '2026-05-12');
  assert.equal(parseDate('5 Dec 2026').value, '2026-12-05');
  assert.equal(parseDate('Dec 5, 2026').value, '2026-12-05');
  assert.equal(parseDate('2026-02-30').error !== undefined, true);
  assert.equal(detectDateOrder(['12/25/2026', '01/02/2026']), 'MDY');
  assert.equal(detectDateOrder(['25/12/2026']), 'DMY');
  assert.equal(startFromEnd('2026-03-31', 3, 'month'), '2026-01-01');
  assert.ok(looksLikeFormula('=HYPERLINK("x")'));
  assert.ok(looksLikeFormula('@SUM(A1)'));
  assert.ok(!looksLikeFormula('+919876543210'));
  assert.equal(csvCell('=1+1'), "'=1+1");
  assert.equal(csvCell('-cmd'), "'-cmd");
  const m = suggestMapping(['Member Name', 'Mobile No', 'Email ID', 'Valid Till', 'Package', 'DOJ']);
  assert.deepEqual(m, { name: 'Member Name', phone: 'Mobile No', email: 'Email ID', plan: 'Package', endDate: 'Valid Till', joinedDate: 'DOJ' });
  assert.equal(maskEmail('riya.sharma@gmail.com'), 'r***a@g***.com');
});

test('a row: dates kept, no invented payments, problems explained', () => {
  const ctx = { plans: [{ id: 'q', name: 'Quarterly', durationCount: 3, durationUnit: 'month', price: 3000 }], trainers: [], today: '2026-12-17', dateOrder: 'DMY', hasPaidColumn: false };
  const ok = normalizeRow({ name: 'Riya', phone: '9876543210', plan: 'quarterly', startDate: '01/11/2026', endDate: '31/01/2027', totalFee: '3000' }, ctx);
  assert.deepEqual(ok.issues, []);
  assert.deepEqual(ok.data.membership, { start: '2026-11-01', end: '2027-01-31', expired: false, startDerived: false });
  assert.equal(ok.data.payment, null, 'no "amount paid" column: nothing assumed paid');
  const derived = normalizeRow({ name: 'Riya', phone: '9876543210', plan: 'Quarterly', endDate: '31/03/2026' }, ctx);
  assert.equal(derived.data.membership.start, '2026-01-01');
  assert.equal(derived.data.membership.expired, true);
  assert.ok(derived.issues.some((i) => i.level === 'warning' && /worked out/.test(i.message)));
  const noStart = normalizeRow({ name: 'Riya', phone: '9876543210', endDate: '31/03/2026' }, ctx);
  assert.equal(noStart.data.membership, null, 'no start and no plan length: no membership invented');
  const bad = normalizeRow({ name: '', phone: 'abc', endDate: '31/02/2026' }, ctx);
  assert.ok(bad.issues.filter((i) => i.level === 'error').length >= 3);
  const paid = normalizeRow({ name: 'Riya', phone: '9876543210', plan: 'Quarterly', startDate: '01/11/2026', endDate: '31/01/2027', totalFee: '3000', amountPaid: '₹2,000' }, { ...ctx, hasPaidColumn: true });
  assert.deepEqual(paid.data.payment, { amount: 2000, paidOn: '2026-11-01', method: 'other' });
  const over = normalizeRow({ name: 'Riya', phone: '9876543210', startDate: '01/11/2026', endDate: '31/01/2027', totalFee: '1000', amountPaid: '2000' }, { ...ctx, hasPaidColumn: true });
  assert.ok(over.issues.some((i) => i.field === 'amountPaid' && i.level === 'error'));
});

test('onboarding status rules', () => {
  const t = '2026-12-17T00:00:00.000Z';
  assert.equal(onboardingStatus({ hasUser: false }, t), 'IMPORTED');
  assert.equal(onboardingStatus({ hasUser: false, invite: { status: 'AVAILABLE', expires_at: '2026-12-30' } }, t), 'INVITATION_SENT');
  assert.equal(onboardingStatus({ hasUser: false, invite: { status: 'AVAILABLE', expires_at: '2026-12-30', opened_at: t } }, t), 'PENDING_VERIFICATION');
  assert.equal(onboardingStatus({ hasUser: false, invite: { status: 'AVAILABLE', expires_at: '2026-12-01' } }, t), 'INVITATION_EXPIRED');
  assert.equal(onboardingStatus({ hasUser: false, declinedAt: t }, t), 'DECLINED');
  assert.equal(onboardingStatus({ hasUser: true, verified: true }, t), 'ACTIVE');
});

/* ─────────────── harness ─────────────── */

async function prepareDb(db, exec = (sql) => db.exec(sql)) {
  if (db.driver === 'sqlite') {
    applyManagerPortalSqlite(db.raw);
    applyMemberOnboardingSqlite(db.raw);
    for (const ddl of ['address TEXT', 'city TEXT', 'contact_phone TEXT']) { try { db.raw.exec(`ALTER TABLE gym_settings ADD COLUMN ${ddl}`); } catch { /* */ } }
    try { db.raw.exec('ALTER TABLE organizations ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0'); } catch { /* */ }
  } else {
    await applyManagerPortalPg(exec);
    await applyMemberOnboardingPg(exec);
    for (const ddl of ['address TEXT', 'city TEXT', 'contact_phone TEXT']) await exec(`ALTER TABLE gym_settings ADD COLUMN IF NOT EXISTS ${ddl}`);
    await exec('ALTER TABLE organizations ADD COLUMN IF NOT EXISTS is_demo INTEGER NOT NULL DEFAULT 0');
  }
}

const ts0 = '2026-01-01T00:00:00Z';
const TRAINERS = ['Vikram Singh', 'Pooja Nair', 'Rahul Mehta', 'Sana Khan'];
async function seedGym(db, org, name) {
  await db.run('INSERT INTO organizations (id, name, slug, created_at) VALUES (?, ?, ?, ?)', [org, name, org.toLowerCase(), ts0]);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, email_verified, created_at) VALUES (?, ?, ?, 'x', 'GYM_OWNER', ?, 1, 1, ?)`,
    [`owner_${org}`, org, `owner@${org.toLowerCase()}.test`, `Owner ${org}`, ts0]);
  // Trainers join through the gym QR in real life (enrollment.js); seeded directly here.
  for (const [i, t] of TRAINERS.entries()) {
    await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, email_verified, created_at) VALUES (?, ?, ?, 'x', 'TRAINER', ?, 1, 1, ?)`,
      [`tr${i}_${org}`, org, `trainer${i}@${org.toLowerCase()}.test`, t, ts0]);
  }
}

const tokenFor = (claims) => jwt.sign({ name: 'Tester', ...claims }, config.jwtSecret, { algorithm: JWT_ALGORITHM, expiresIn: '1h' });
const ownerTok = (org) => tokenFor({ sub: `owner_${org}`, role: 'GYM_OWNER', org });

async function world(t, db) {
  const app = express();
  app.set('db', db);
  app.use('/api/manager/onboarding/imports/upload', express.json({ limit: '8mb' }));
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/auth', authRoutes(db));
  app.use('/api/member-invite', memberClaimRoutes(db));
  app.use('/api/manager', managerRoutes(db));
  app.use('/api/enrollment', enrollmentRoutes(db));
  app.use('/api/dashboard', dashboardRoutes(db));
  app.use('/api/clients', clientRoutes(db));
  app.use('/api/workouts', workoutRoutes(db));
  app.use('/api/alerts', alertRoutes(db));
  app.use('/api/reports', reportRoutes(db));
  app.use('/api/messages', messageRoutes(db));
  app.use('/api/business', adminRoutes(db));
  app.use('/api/trainer', trainerRoutes(db));
  app.use((err, _req, res, _next) => { res.status(500).json({ error: String(err?.stack || err) }); });
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (method, path, { token, body } = {}) => {
    const res = await fetch(base + path, {
      method, headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : await res.text();
    return { status: res.status, body: data, headers: res.headers };
  };
  return { db, call };
}

let seq = 0;
async function staffOf(w, org, name, permissions) {
  const email = `staff${++seq}@${org.toLowerCase()}.test`;
  const created = await w.call('POST', '/manager/staff', { token: ownerTok(org), body: { name, email, ...(permissions ? { permissions } : {}) } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const mail = outbox().filter((m) => m.to === email).pop();
  const token = decodeURIComponent(/token=([^\s"<]+)/.exec(mail.text)[1]);
  assert.equal((await w.call('POST', '/manager/invites/accept', { body: { token, password: 'correct horse 42' } })).status, 200);
  const login = await w.call('POST', '/auth/login', { body: { email, password: 'correct horse 42' } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  return login.body.token;
}

/* The member list a real gym would hand over: 300 people, messy. */
const FIRST = ['Aarav', 'Diya', 'Kabir', 'Ananya', 'Rohan', 'Isha', 'Arjun', 'Meera', 'Vivaan', 'Saanvi', 'Aditya', 'Kavya', 'Reyansh', 'Myra', 'Ishaan', 'Anika', 'Dhruv', 'Riya', 'Krish', 'Tara'];
const LAST = ['Sharma', 'Patel', 'Iyer', 'Reddy', 'Gupta', 'Nair', 'Das', 'Joshi', 'Kulkarni', 'Bose', 'Menon', 'Chopra', 'Rao', 'Malhotra', 'Pillai'];
function memberSheet() {
  const header = ['Member Name', 'Mobile No', 'Email ID', 'Gender', 'Package', 'Start Date', 'Valid Till', 'Fees', 'Amount Paid', 'Trainer', 'Remarks'];
  const plans = ['Monthly', 'Quarterly', 'Half Yearly', 'Annual'];
  const lens = { Monthly: 1, Quarterly: 3, 'Half Yearly': 6, Annual: 12 };
  const prices = { Monthly: 1200, Quarterly: 3000, 'Half Yearly': 5500, Annual: 10000 };
  const rows = [];
  const expect = { valid: 0, duplicates: 0, errors: 0, expired: 0, withPaid: 0, noEmail: 0, family: 0, withTrainer: 0 };
  for (let i = 0; i < 280; i += 1) {
    const name = `${FIRST[i % 20]} ${LAST[Math.floor(i / 20) % 15]} ${i}`;
    const phone = `9${String(800000000 + i * 7919).padStart(9, '0')}`;
    const email = i % 7 === 0 ? '' : `member${i}@example.com`;
    const plan = plans[i % 4];
    const expired = i % 5 === 0;
    const endKey = expired ? K(-10 - (i % 50)) : K(5 + (i % 200));
    // Start = end - plan length + 1 day, the gym's own record.
    const [y, m, d] = endKey.split('-').map(Number);
    const after = new Date(Date.UTC(y, m - 1, d + 1));
    const back = new Date(Date.UTC(after.getUTCFullYear(), after.getUTCMonth() - lens[plan], Math.min(after.getUTCDate(), 28)));
    const startKey = back.toISOString().slice(0, 10);
    const paid = i % 3 === 0 ? String(prices[plan]) : i % 3 === 1 ? String(prices[plan] / 2) : '0';
    const trainer = i % 6 === 0 ? TRAINERS[i % 4] : '';
    rows.push([name, i % 11 === 0 ? `+91 ${phone.slice(0, 5)} ${phone.slice(5)}` : phone, email, i % 2 ? 'F' : 'M', plan, dmy(startKey), dmy(endKey), String(prices[plan]), paid, trainer, '']);
    expect.valid += 1; if (expired) expect.expired += 1; if (Number(paid) > 0) expect.withPaid += 1; if (!email) expect.noEmail += 1; if (trainer) expect.withTrainer += 1;
  }
  // 6 duplicates of earlier people (same phone, same name).
  for (let j = 0; j < 6; j += 1) { rows.push([...rows[j * 10]]); expect.duplicates += 1; }
  // 3 family members sharing a phone with someone already listed.
  for (let j = 0; j < 3; j += 1) { rows.push([`Family Member ${j}`, rows[j * 20 + 1][1], '', 'F', 'Monthly', dmy(K(-5)), dmy(K(25)), '1200', '1200', '', '']); expect.family += 1; }
  // 11 broken rows: no name, bad phone, impossible date, formula, paid > fee, expiry before start.
  rows.push(['', '9811111111', '', '', 'Monthly', dmy(K(-5)), dmy(K(25)), '', '', '', '']);
  rows.push(['Bad Phone', '12345', '', '', 'Monthly', dmy(K(-5)), dmy(K(25)), '', '', '', '']);
  rows.push(['Bad Date', '9811111112', '', '', 'Monthly', '31/02/2026', '31/02/2026', '', '', '', '']);
  rows.push(['=HYPERLINK("http://evil.example","x")', '9811111113', '', '', 'Monthly', dmy(K(-5)), dmy(K(25)), '', '', '', '']);
  rows.push(['Over Paid', '9811111114', '', '', 'Monthly', dmy(K(-5)), dmy(K(25)), '1000', '5000', '', '']);
  rows.push(['Backwards', '9811111115', '', '', 'Monthly', dmy(K(25)), dmy(K(-5)), '', '', '', '']);
  rows.push(['No Contact', '', '', '', 'Monthly', dmy(K(-5)), dmy(K(25)), '', '', '', '']);
  rows.push(['Excel Phone', '9.81111E+09', '', '', 'Monthly', dmy(K(-5)), dmy(K(25)), '', '', '', '']);
  rows.push(['Future Expiry', '9811111116', '', '', 'Monthly', dmy(K(-5)), '01/01/2099', '', '', '', '']);
  rows.push(['@cmd', '9811111117', '', '', 'Monthly', dmy(K(-5)), dmy(K(25)), '', '', '', '']);
  rows.push(['Bad Money', '9811111118', '', '', 'Monthly', dmy(K(-5)), dmy(K(25)), 'lots', '', '', '']);
  expect.errors = 11;
  const csv = [header, ...rows].map((r) => r.map((c) => (/[",\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c)).join(',')).join('\r\n');
  return { csv, expect, total: rows.length };
}

async function importAll(w, token, batchId, limit = 60) {
  let last;
  for (let i = 0; i < 50; i += 1) {
    last = await w.call('POST', `/manager/onboarding/imports/${batchId}/import`, { token, body: { limit } });
    assert.equal(last.status, 200, JSON.stringify(last.body));
    if (last.body.done) return last.body;
  }
  throw new Error('import never finished');
}

const codeFor = (email) => { const m = outbox().filter((x) => x.to === email).pop(); return m && /code is (\d{6})/.exec(m.text)?.[1]; };
const linkToken = (link) => decodeURIComponent(new URL(link).searchParams.get('token'));

/* ─────────────── the whole gym ─────────────── */

test('Barbell Fitness Test Gym: 300 members imported, invited, claimed -- no duplicates, nothing invented', async (t) => {
  resetRateLimits();
  const db = await memDb();
  await prepareDb(db);
  await seedGym(db, 'BFT', 'Barbell Fitness Test Gym');
  await seedGym(db, 'OTHER', 'Another Gym');
  const w = await world(t, db);
  const owner = ownerTok('BFT');

  // ── set-up checklist: launch is refused until the gym details and a plan exist ──
  let setup = await w.call('GET', '/manager/onboarding/setup', { token: owner });
  assert.equal(setup.status, 200);
  assert.equal(setup.body.launched, false);
  assert.deepEqual(setup.body.blocking.sort(), ['gym', 'plans']);
  assert.equal((await w.call('PUT', '/manager/onboarding/setup/launch', { token: owner, body: { state: 'DONE' } })).status, 422);
  assert.equal((await w.call('PUT', '/manager/onboarding/setup/plans', { token: owner, body: { state: 'SKIPPED' } })).status, 422, 'required steps cannot be skipped');
  assert.equal((await w.call('PUT', '/manager/onboarding/setup/branch', { token: owner, body: { state: 'SKIPPED' } })).status, 200);

  // ── plans, through the real plan route ──
  for (const [name, price, durationCount, durationUnit] of [['Monthly', 1200, 1, 'month'], ['Quarterly', 3000, 3, 'month'], ['Half Yearly', 5500, 6, 'month'], ['Annual', 10000, 1, 'year']]) {
    const p = await w.call('POST', '/manager/plans', { token: owner, body: { name, price, durationCount, durationUnit } });
    assert.equal(p.status, 201, JSON.stringify(p.body));
  }
  // ── staff: 1 manager (defaults), 2 receptionists (front desk only) ──
  const manager = await staffOf(w, 'BFT', 'Maya Manager');
  const desk = ['members.view', 'members.create', 'checkin.record', 'attendance.view', 'dashboard.view'];
  const recep1 = await staffOf(w, 'BFT', 'Rita Reception', desk);
  const recep2 = await staffOf(w, 'BFT', 'Ravi Reception', desk);
  let usersBefore = Number((await db.q1('SELECT COUNT(*) AS n FROM users')).n);

  // ── upload: permissions first ──
  const sheet = memberSheet();
  const upload = (token, csv = sheet.csv, fileName = 'members.csv') => w.call('POST', '/manager/onboarding/imports/upload', { token, body: { fileName, contentBase64: Buffer.from(csv).toString('base64') } });
  assert.equal((await upload(recep1)).status, 403, 'a receptionist cannot import');
  assert.equal((await upload(manager)).status, 403, 'members.import is not a default manager permission');
  assert.equal((await upload(owner, 'garbage', 'x.xls')).status, 422);
  const up = await upload(owner);
  assert.equal(up.status, 201, JSON.stringify(up.body));
  assert.equal(up.body.totalRows, sheet.total);
  assert.equal(up.body.alreadyImported, null);
  const mapping = up.body.suggestedMapping;
  assert.equal(mapping.name, 'Member Name');
  assert.equal(mapping.phone, 'Mobile No');
  assert.equal(mapping.endDate, 'Valid Till');
  assert.equal(mapping.amountPaid, 'Amount Paid');
  assert.equal(mapping.totalFee, 'Fees');
  const batchId = up.body.batchId;
  assert.equal((await w.call('POST', `/manager/onboarding/imports/${batchId}/import`, { token: owner, body: {} })).status, 409, 'cannot import before checking');

  // ── preview ──
  const v = await w.call('POST', `/manager/onboarding/imports/${batchId}/validate`, { token: owner, body: { mapping, options: { allowSharedPhones: true } } });
  assert.equal(v.status, 200, JSON.stringify(v.body));
  const c = v.body.counts;
  assert.equal(v.body.dateOrder, 'DMY');
  assert.equal(c.total, sheet.total);
  assert.equal(c.error, sheet.expect.errors, JSON.stringify(c));
  assert.equal(c.duplicate, sheet.expect.duplicates);
  assert.equal(c.toImport, sheet.expect.valid + sheet.expect.family);
  assert.equal(c.expired, sheet.expect.expired);
  const problems = await w.call('GET', `/manager/onboarding/imports/${batchId}?status=ERROR&pageSize=200`, { token: owner });
  assert.ok(problems.body.rows.some((r) => r.issues.some((i) => /formula/.test(i.message))));
  assert.ok(problems.body.rows.some((r) => r.issues.some((i) => /Excel turned/.test(i.message))));

  // ── import in chunks (many short requests, not one long one) ──
  const done = await importAll(w, owner, batchId, 60);
  assert.equal(done.counts.IMPORTED, sheet.expect.valid + sheet.expect.family);
  const members = Number((await db.q1(`SELECT COUNT(*) AS n FROM clients WHERE org_id = 'BFT'`)).n);
  assert.equal(members, sheet.expect.valid + sheet.expect.family);
  assert.equal(Number((await db.q1('SELECT COUNT(*) AS n FROM users')).n), usersBefore, 'importing created NO login accounts');
  // Dates exactly as the sheet said; expired ones expired; payments only where the sheet had them.
  const riya = await db.q1(`SELECT c.id, s.start_date, s.end_date, s.lifecycle_status, s.amount, s.kind FROM clients c JOIN subscriptions s ON s.client_id = c.id WHERE c.display_name = ?`, ['Aarav Sharma 0']);
  assert.equal(riya.lifecycle_status, 'EXPIRED');
  assert.equal(riya.kind, 'IMPORTED');
  const subs = Number((await db.q1(`SELECT COUNT(*) AS n FROM subscriptions WHERE org_id = 'BFT'`)).n);
  assert.equal(subs, members, 'every valid row had dates, so every member has their membership');
  const pays = Number((await db.q1(`SELECT COUNT(*) AS n FROM payments WHERE org_id = 'BFT'`)).n);
  assert.equal(pays, sheet.expect.withPaid + sheet.expect.family, 'one payment per row whose sheet said money was paid, none invented');
  const zeroPaid = await db.q1(`SELECT COUNT(*) AS n FROM clients c JOIN payments p ON p.client_id = c.id WHERE c.display_name = 'Kabir Sharma 2'`);
  assert.equal(Number(zeroPaid.n), 0);
  const trained = Number((await db.q1(`SELECT COUNT(*) AS n FROM clients WHERE org_id = 'BFT' AND trainer_id IS NOT NULL`)).n);
  assert.equal(trained, sheet.expect.withTrainer, 'trainer column assigned the trainers');

  // ── retry is safe: the same batch again creates nothing ──
  const again = await w.call('POST', `/manager/onboarding/imports/${batchId}/import`, { token: owner, body: {} });
  assert.equal(again.body.imported, 0);
  // The same FILE again: told, and every row is already a member.
  const up2 = await upload(owner);
  assert.ok(up2.body.alreadyImported, 'the same file is recognised');
  const v2 = await w.call('POST', `/manager/onboarding/imports/${up2.body.batchId}/validate`, { token: owner, body: { mapping, options: { allowSharedPhones: true } } });
  assert.equal(v2.body.counts.toImport, 0, JSON.stringify(v2.body.counts));
  assert.ok(v2.body.counts.existing >= sheet.expect.valid);
  // Simulated crash: a row put back to READY after it was imported is not imported twice.
  const oneRow = await db.q1(`SELECT id FROM member_import_rows WHERE batch_id = ? AND status = 'IMPORTED' LIMIT 1`, [batchId]);
  await db.run(`UPDATE member_import_rows SET status = 'READY', client_id = NULL WHERE id = ?`, [oneRow.id]);
  await importChunk(db, { orgId: 'BFT', batchId, actor: { id: 'owner_BFT', role: 'GYM_OWNER' }, limit: 10 });
  assert.equal(Number((await db.q1(`SELECT COUNT(*) AS n FROM clients WHERE org_id = 'BFT'`)).n), members, 'no duplicate after a retried row');

  // ── error report: downloadable, formulas neutralised ──
  const report = await w.call('GET', `/manager/onboarding/imports/${batchId}/errors.csv`, { token: owner });
  assert.equal(report.status, 200);
  assert.match(report.headers.get('content-type'), /text\/csv/);
  assert.ok(report.body.includes(`"'=HYPERLINK`), 'a formula comes back as text, never as a formula');
  assert.ok(report.body.includes('Not imported - duplicate in file'));

  // ── the desk sees them, filters them ──
  const list = await w.call('GET', '/manager/members?pageSize=100', { token: recep1 });
  assert.equal(list.status, 200);
  assert.equal(list.body.total, members);
  assert.ok(list.body.counts.EXPIRED >= sheet.expect.expired);
  const search = await w.call('GET', '/manager/members?q=Kavya', { token: recep1 });
  assert.ok(search.body.total > 0);
  let summary = await w.call('GET', '/manager/onboarding/summary', { token: recep1 });
  assert.equal(summary.body.total, members);
  assert.equal(summary.body.onBarbell, 0);
  assert.equal(summary.body.notOnBarbell, members);

  // ── owner screens still work with members who have no account ──
  for (const path of ['/dashboard/overview', '/dashboard/attention', '/dashboard/pulse', '/manager/dashboard', '/manager/today', '/manager/reports', '/manager/payments', '/manager/audit']) {
    const r0 = await w.call('GET', path, { token: owner });
    assert.equal(r0.status, 200, `${path}: ${JSON.stringify(r0.body).slice(0, 300)}`);
  }

  // ── invitations ──
  const pick = async (name) => (await db.q1('SELECT id, email, phone FROM clients WHERE display_name = ?', [name]));
  const withEmail = await pick('Diya Sharma 1');
  const noEmail = await pick('Aarav Sharma 0'); // i % 7 === 0: no email
  assert.equal(noEmail.email, null);
  // Whoever may register members may invite them (the desk's existing rule);
  // someone with view-only access may not.
  assert.equal((await w.call('POST', '/manager/onboarding/invites', { token: recep1, body: { memberIds: [withEmail.id], channel: 'link' } })).status, 200);
  const viewer = await staffOf(w, 'BFT', 'View Only', ['members.view']);
  usersBefore += 1;
  assert.equal((await w.call('POST', '/manager/onboarding/invites', { token: viewer, body: { memberIds: [withEmail.id], channel: 'link' } })).status, 403);
  assert.equal((await w.call('POST', '/manager/onboarding/invites', { token: manager, body: { memberIds: [withEmail.id], channel: 'sms' } })).status, 422, 'SMS is refused honestly when not configured');
  const byEmail = await w.call('POST', '/manager/onboarding/invites', { token: manager, body: { memberIds: [withEmail.id, noEmail.id], channel: 'email' } });
  assert.equal(byEmail.status, 200);
  assert.equal(byEmail.body.skipped, 1, 'no email on file: skipped with a reason');
  assert.equal(byEmail.body.notSent, 1, 'mock email provider: reported NOT sent, never "sent"');
  const firstLink = byEmail.body.results.find((r) => r.memberId === withEmail.id).link;
  assert.ok(outbox().some((m) => m.to === withEmail.email && m.text.includes('/claim?token=')));
  const wa = await w.call('POST', '/manager/onboarding/invites', { token: manager, body: { memberIds: [noEmail.id], channel: 'whatsapp' } });
  assert.match(wa.body.results[0].whatsappUrl, /^https:\/\/wa\.me\/91\d{10}\?text=/);
  // Bulk: 120 at once by link.
  const bulkIds = (await db.q(`SELECT id FROM clients WHERE org_id = 'BFT' AND email IS NOT NULL ORDER BY display_name LIMIT 120`)).map((x) => x.id);
  const bulk = await w.call('POST', '/manager/onboarding/invites', { token: owner, body: { memberIds: bulkIds, channel: 'link' } });
  assert.equal(bulk.body.links, bulkIds.length - (bulkIds.includes(withEmail.id) ? 0 : 0));
  summary = await w.call('GET', '/manager/onboarding/summary', { token: owner });
  assert.ok(summary.body.invitationsPending >= 2);

  // ── claiming: link + emailed code, and only the address the gym has ──
  const inv = await w.call('POST', '/manager/onboarding/invites', { token: owner, body: { memberIds: [withEmail.id], channel: 'link' } });
  const link = inv.body.results[0].link;
  assert.equal((await w.call('GET', `/member-invite/preview?token=${encodeURIComponent(linkToken(firstLink))}`)).status, 410, 'the older link was revoked by the newer one');
  const token = linkToken(link);
  const pv = await w.call('GET', `/member-invite/preview?token=${encodeURIComponent(token)}`);
  assert.equal(pv.status, 200);
  assert.equal(pv.body.gymName, 'Barbell Fitness Test Gym');
  assert.equal(pv.body.firstName, 'Diya');
  assert.equal(pv.body.emailOnFile, true);
  assert.ok(!JSON.stringify(pv.body).includes(withEmail.phone.slice(-6)), 'no phone number in the preview');
  assert.ok(!JSON.stringify(pv.body).includes(withEmail.email), 'email only masked');
  // Guessing: a made-up token, or the right id with a wrong secret.
  assert.equal((await w.call('GET', '/member-invite/preview?token=minv_abc.def')).status, 404);
  assert.equal((await w.call('GET', `/member-invite/preview?token=${encodeURIComponent(token.split('.')[0] + '.AAAA')}`)).status, 404);
  // Somebody else's email cannot claim this record.
  const wrong = await w.call('POST', '/member-invite/claim', { body: { token, email: 'attacker@example.com', password: 'longpassword1' } });
  assert.equal(wrong.status, 422);
  assert.equal(wrong.body.code, 'EMAIL_MISMATCH');
  // First call sends the code; nothing is created yet.
  const ask = await w.call('POST', '/member-invite/claim', { body: { token, email: withEmail.email, password: 'longpassword1' } });
  assert.equal(ask.status, 428, JSON.stringify(ask.body));
  assert.equal(Number((await db.q1('SELECT COUNT(*) AS n FROM users')).n), usersBefore);
  const bad = await w.call('POST', '/member-invite/claim', { body: { token, email: withEmail.email, password: 'longpassword1', emailCode: '000000' === codeFor(withEmail.email) ? '111111' : '000000' } });
  assert.equal(bad.status, 422, 'a wrong code claims nothing');
  // A wrong code spent the code's attempts budget by one; ask again after the cooldown is not needed for the right code.
  const claimed = await w.call('POST', '/member-invite/claim', { body: { token, email: withEmail.email, password: 'longpassword1', emailCode: codeFor(withEmail.email) } });
  assert.equal(claimed.status, 201, JSON.stringify(claimed.body));
  const linked = await db.q1('SELECT user_id FROM clients WHERE id = ?', [withEmail.id]);
  assert.equal(linked.user_id, claimed.body.user.id, 'the SAME member record now belongs to the verified account');
  assert.equal(Number((await db.q1(`SELECT COUNT(*) AS n FROM clients WHERE org_id = 'BFT'`)).n), members, 'no second member');
  const u = await db.q1('SELECT email_verified, role, org_id FROM users WHERE id = ?', [claimed.body.user.id]);
  assert.equal(Number(u.email_verified), 1);
  assert.equal(u.org_id, 'BFT');
  // Single use.
  assert.equal((await w.call('POST', '/member-invite/claim', { body: { token, email: withEmail.email, password: 'longpassword1', emailCode: '123456' } })).status, 410);
  // They sign in and see their own membership.
  const login = await w.call('POST', '/auth/login', { body: { email: withEmail.email, password: 'longpassword1' } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const mine = await w.call('GET', '/enrollment/client/membership', { token: login.body.token });
  assert.equal(mine.status, 200);
  assert.equal(mine.body.gym.id, 'BFT');
  assert.ok(mine.body.membership?.end_date);
  summary = await w.call('GET', '/manager/onboarding/summary', { token: owner });
  assert.equal(summary.body.onBarbell, 1);
  // Inviting someone already on Barbell is skipped.
  const again2 = await w.call('POST', '/manager/onboarding/invites', { token: owner, body: { memberIds: [withEmail.id], channel: 'link' } });
  assert.equal(again2.body.skipped, 1);

  // ── a member declines; the gym keeps managing them ──
  const decliner = await pick('Kabir Sharma 2');
  const dl = await w.call('POST', '/manager/onboarding/invites', { token: owner, body: { memberIds: [decliner.id], channel: 'link' } });
  const dTok = linkToken(dl.body.results[0].link);
  assert.equal((await w.call('POST', '/member-invite/decline', { body: { token: dTok } })).status, 200);
  assert.equal((await w.call('POST', '/member-invite/claim', { body: { token: dTok, email: decliner.email, password: 'longpassword1' } })).status, 410);
  const declined = await w.call('GET', '/manager/onboarding/members?status=DECLINED', { token: owner });
  assert.ok(declined.body.members.some((m) => m.id === decliner.id));
  // Still a member: renew, take money, check in.
  const quarterly = (await db.q1(`SELECT id FROM packages WHERE org_id = 'BFT' AND name = 'Quarterly'`)).id;
  const renew = await w.call('POST', `/manager/members/${decliner.id}/memberships`, { token: manager, body: {
    planId: quarterly, kind: 'RENEWAL', discount: 0, payment: { status: 'PARTIAL', amount: 1000, method: 'cash' }, idempotencyKey: `renew-${Date.now()}` } });
  assert.equal(renew.status, 201, JSON.stringify(renew.body));
  const renewId = renew.body.membershipId || renew.body.id;
  assert.ok(renewId);
  const pay = await w.call('POST', `/manager/memberships/${renewId}/payments`, { token: manager, body: { amount: 2000, method: 'upi', reference: 'UPI-1', idempotencyKey: `pay-${Date.now()}` } });
  assert.equal(pay.status, 201, JSON.stringify(pay.body));
  const detail = await w.call('GET', `/manager/members/${decliner.id}`, { token: manager });
  assert.equal(detail.status, 200);
  assert.equal(detail.body.member.account.hasAccount, false);
  assert.ok(detail.body.member.account.declinedAt);
  assert.equal(detail.body.payments.length >= 2, true);
  // Receptionist: check-in yes (twice = once), money no.
  const ci1 = await w.call('POST', `/manager/members/${decliner.id}/checkin`, { token: recep2 });
  assert.equal(ci1.status, 201, JSON.stringify(ci1.body));
  const ci2 = await w.call('POST', `/manager/members/${decliner.id}/checkin`, { token: recep2 });
  assert.equal(ci2.status, 200);
  assert.equal(ci2.body.already, true, 'a second check-in the same day is not counted twice');
  const expiredOne = await pick('Aarav Sharma 0');
  const ci3 = await w.call('POST', `/manager/members/${expiredOne.id}/checkin`, { token: recep2 });
  assert.ok(ci3.body.warnings.some((x) => x.code === 'expired'), 'the desk is told the membership has expired');
  assert.equal((await w.call('POST', `/manager/memberships/${renewId}/payments`, { token: recep1, body: { amount: 1, method: 'cash', idempotencyKey: `x-${Date.now()}` } })).status, 403);
  const checkins = await w.call('GET', '/manager/checkins', { token: recep2 });
  assert.ok(checkins.body.checkins.some((x) => x.memberId === decliner.id && x.name === 'Kabir Sharma 2'));
  // Edit and deactivate a member with no account.
  assert.equal((await w.call('PATCH', `/manager/members/${decliner.id}`, { token: manager, body: { emergencyContactName: 'Mother', emergencyContactPhone: '9800000001' } })).status, 200);
  assert.equal((await w.call('POST', `/manager/members/${decliner.id}/deactivate`, { token: owner, body: { reason: 'Moved city' } })).status, 200);
  assert.equal((await w.call('GET', `/manager/members/${decliner.id}`, { token: owner })).body.member.status, 'DEACTIVATED');
  assert.equal((await w.call('POST', `/manager/members/${decliner.id}/reactivate`, { token: owner, body: { reason: 'Came back' } })).status, 200);
  // A desk registration with an imported member's email is refused as a duplicate.
  const dupReg = await w.call('POST', '/manager/members', { token: manager, body: {
    name: 'Same Person', email: (await pick('Ananya Sharma 3')).email, phone: '9700000001', gender: 'female', planId: quarterly,
    payment: { status: 'UNPAID' }, sendInvite: false, idempotencyKey: `reg-${Date.now()}` } });
  assert.equal(dupReg.status, 409);
  assert.equal(dupReg.body.code, 'member_exists');
  // The same person signing up with the gym code, or a trainer adding them
  // as a client, would make a second record (their membership out of sight
  // on the first): both are pointed to the invite instead.
  const ananya = await pick('Ananya Sharma 3');
  const signupBody = { name: 'Ananya', email: ananya.email, password: 'longpassword1', gymCode: 'bft' };
  let self = await w.call('POST', '/auth/register', { body: signupBody });
  if (self.status === 428) self = await w.call('POST', '/auth/register', { body: { ...signupBody, emailCode: codeFor(ananya.email) } });
  assert.equal(self.status, 409, JSON.stringify(self.body));
  assert.equal(self.body.code, 'member_already_added');
  const coachAdd = await w.call('POST', '/clients', { token: tokenFor({ sub: 'tr0_BFT', role: 'TRAINER', org: 'BFT' }), body: {
    name: 'Ananya', email: ananya.email, password: 'longpassword1', goal: 'GENERAL' } });
  assert.equal(coachAdd.status, 409, JSON.stringify(coachAdd.body));
  assert.equal(coachAdd.body.code, 'member_already_added');
  assert.equal(Number((await db.q1('SELECT COUNT(*) AS n FROM users WHERE LOWER(email) = ?', [ananya.email.toLowerCase()])).n), 0, 'no second account');
  // A different gym's code is not affected by this gym's list.
  let elsewhere = await w.call('POST', '/auth/register', { body: { ...signupBody, gymCode: 'other' } });
  if (elsewhere.status === 428) elsewhere = await w.call('POST', '/auth/register', { body: { ...signupBody, gymCode: 'other', emailCode: codeFor(ananya.email) } });
  assert.equal(elsewhere.status, 201, JSON.stringify(elsewhere.body));

  // ── expiry: an invitation that ran out ──
  const late = await pick('Isha Sharma 5');
  const li = await w.call('POST', '/manager/onboarding/invites', { token: owner, body: { memberIds: [late.id], channel: 'link' } });
  await db.run(`UPDATE member_invites SET expires_at = '2020-01-01T00:00:00.000Z' WHERE client_id = ? AND status = 'AVAILABLE'`, [late.id]);
  assert.equal((await w.call('GET', `/member-invite/preview?token=${encodeURIComponent(linkToken(li.body.results[0].link))}`)).status, 410);
  const exp = await w.call('GET', '/manager/onboarding/members?status=INVITATION_EXPIRED', { token: owner });
  assert.ok(exp.body.members.some((m) => m.id === late.id));
  const hist = await w.call('GET', `/manager/onboarding/members/${late.id}/invites`, { token: owner });
  assert.equal(hist.body.invites[0].expired, true);

  // ── another gym cannot reach in ──
  const other = ownerTok('OTHER');
  assert.equal((await w.call('GET', `/manager/onboarding/imports/${batchId}`, { token: other })).status, 404);
  assert.equal((await w.call('GET', `/manager/onboarding/imports/${batchId}/errors.csv`, { token: other })).status, 404);
  assert.equal((await w.call('POST', `/manager/onboarding/imports/${batchId}/import`, { token: other, body: {} })).status, 404);
  const steal = await w.call('POST', '/manager/onboarding/invites', { token: other, body: { memberIds: [late.id], channel: 'link' } });
  assert.equal(steal.body.results[0].result, 'skipped');
  assert.equal((await w.call('GET', `/manager/members/${late.id}`, { token: other })).status, 404);
  assert.equal((await w.call('GET', '/manager/onboarding/summary', { token: other })).body.total, 1, 'only the member who signed up there');
  assert.equal((await w.call('GET', `/manager/onboarding/members/${late.id}/invites`, { token: other })).status, 404);

  // ── audit trail ──
  const actions = new Set((await db.q(`SELECT DISTINCT action FROM gym_audit_logs WHERE org_id = 'BFT'`)).map((x) => x.action));
  for (const a of ['members.import_uploaded', 'member.imported', 'members.import_completed', 'member.invite_created', 'member.claimed', 'member.invite_declined']) assert.ok(actions.has(a), `audited: ${a}`);

  // ── set-up checklist finishes ──
  setup = await w.call('GET', '/manager/onboarding/setup', { token: owner });
  const st = Object.fromEntries(setup.body.steps.map((s) => [s.key, s.state]));
  assert.equal(st.plans, 'DONE'); assert.equal(st.trainers, 'DONE'); assert.equal(st.staff, 'DONE'); assert.equal(st.members, 'DONE'); assert.equal(st.branch, 'SKIPPED');
  assert.equal((await w.call('PUT', '/manager/onboarding/setup/launch', { token: manager, body: { state: 'DONE' } })).status, 403);
  await db.run(`INSERT INTO gym_settings (org_id, address, city, contact_phone) VALUES ('BFT', '1 MG Road', 'Pune', '9800000000')`);
  const launch = await w.call('PUT', '/manager/onboarding/setup/launch', { token: owner, body: { state: 'DONE' } });
  assert.equal(launch.status, 200, JSON.stringify(launch.body));
  assert.equal(launch.body.launched, true);
  assert.ok(launch.body.progress.remaining.includes('attendance'), 'launched with optional steps still open');
});

test('manual entry: a few members typed in, same checks', async (t) => {
  resetRateLimits();
  const db = await memDb();
  await prepareDb(db);
  await seedGym(db, 'MAN', 'Manual Gym');
  await seedGym(db, 'OTHERMAN', 'Other Gym');
  const w = await world(t, db);
  const owner = ownerTok('MAN');
  await w.call('POST', '/manager/plans', { token: owner, body: { name: 'Monthly', price: 1000, durationCount: 1, durationUnit: 'month' } });
  const r = await w.call('POST', '/manager/onboarding/imports/manual', { token: owner, body: { rows: [
    { name: 'Typed One', phone: '9876500001', endDate: K(20), startDate: K(-10), plan: 'Monthly' },
    { name: 'Typed Two', phone: '9876500001', email: 'two@example.com' },
    { name: '', phone: '' },
  ] } });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  const v = await w.call('POST', `/manager/onboarding/imports/${r.body.batchId}/validate`, { token: owner, body: { mapping: r.body.suggestedMapping } });
  assert.equal(v.body.counts.total, 2, 'blank rows are dropped');
  assert.equal(v.body.counts.duplicate, 1, 'same phone, different name, no "family" tick: flagged');
  const done = await importAll(w, owner, r.body.batchId);
  assert.equal(done.counts.IMPORTED, 1);
  assert.equal(Number((await db.q1(`SELECT COUNT(*) AS n FROM users WHERE org_id = 'MAN' AND role = 'CLIENT'`)).n), 0);

  // ── fixing a row on screen, after the import finished ──
  const view = await w.call('GET', `/manager/onboarding/imports/${r.body.batchId}?status=DUPLICATE`, { token: owner });
  const dup = view.body.rows[0];
  const headers = view.body.batch.headers;
  const at = (k) => headers.indexOf(k);
  const imported = (await w.call('GET', `/manager/onboarding/imports/${r.body.batchId}?status=IMPORTED`, { token: owner })).body.rows[0];
  assert.equal((await w.call('PUT', `/manager/onboarding/imports/${r.body.batchId}/rows/${imported.row}`, { token: owner, body: { cells: imported.raw } })).status, 409, 'a row that became a member is edited as a member, not here');
  // Still the same phone: still refused. A formula: refused.
  let fx = await w.call('PUT', `/manager/onboarding/imports/${r.body.batchId}/rows/${dup.row}`, { token: owner, body: { cells: dup.raw } });
  assert.equal(fx.status, 200, JSON.stringify(fx.body));
  assert.equal(fx.body.status, 'EXISTING', 'row 1 is a member now, so the same phone is already here');
  const formula = [...dup.raw]; formula[at('name')] = '=cmd|calc';
  fx = await w.call('PUT', `/manager/onboarding/imports/${r.body.batchId}/rows/${dup.row}`, { token: owner, body: { cells: formula } });
  assert.equal(fx.body.status, 'ERROR');
  // Another gym cannot touch it.
  assert.equal((await w.call('PUT', `/manager/onboarding/imports/${r.body.batchId}/rows/${dup.row}`, { token: ownerTok('OTHERMAN'), body: { cells: dup.raw } })).status, 404);
  // Corrected phone: ready, and the finished import picks it up.
  const fixed = [...dup.raw]; fixed[at('phone')] = '9876500002';
  fx = await w.call('PUT', `/manager/onboarding/imports/${r.body.batchId}/rows/${dup.row}`, { token: owner, body: { cells: fixed } });
  assert.equal(fx.body.status, 'READY', JSON.stringify(fx.body));
  const again = await importAll(w, owner, r.body.batchId);
  assert.equal(again.counts.IMPORTED, 2);
  assert.equal(Number((await db.q1(`SELECT COUNT(*) AS n FROM clients WHERE org_id = 'MAN'`)).n), 2);
  assert.ok((await db.q('SELECT action FROM gym_audit_logs WHERE org_id = ?', ['MAN'])).some((a) => a.action === 'members.import_row_fixed'));

  // A member who signed up before sign-up codes existed (email_verified 0,
  // no registered_by) has their own account: "on Barbell", not "imported".
  // Found by opening the dashboard on the demo seed, where all 25 showed as
  // not on Barbell.
  const ts = new Date().toISOString();
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, email_verified, created_at) VALUES ('u_old', 'MAN', 'old@example.com', 'x', 'CLIENT', 'Old Signup', 1, 0, ?)`, [ts]);
  await db.run(`INSERT INTO clients (id, user_id, org_id, created_at) VALUES ('c_old', 'u_old', 'MAN', ?)`, [ts]);
  const s = await w.call('GET', '/manager/onboarding/summary', { token: owner });
  assert.equal(s.body.onBarbell, 1, JSON.stringify(s.body));
  assert.equal(s.body.neverInvited, 2, 'the two imported members');
});

test('imported members across Barbell: trainers, owner screens, alerts -- no fake accounts, no leaks', async (t) => {
  resetRateLimits();
  const db = await memDb();
  await prepareDb(db);
  await seedGym(db, 'VIS', 'Visibility Gym');
  await seedGym(db, 'VIS2', 'Other Gym');
  const w = await world(t, db);
  const owner = ownerTok('VIS');
  const coach = tokenFor({ sub: 'tr0_VIS', role: 'TRAINER', org: 'VIS' });
  const otherCoach = tokenFor({ sub: 'tr1_VIS', role: 'TRAINER', org: 'VIS' });
  const foreignOwner = ownerTok('VIS2');
  await w.call('POST', '/manager/plans', { token: owner, body: { name: 'Monthly', price: 1000, durationCount: 1, durationUnit: 'month' } });
  const r = await w.call('POST', '/manager/onboarding/imports/manual', { token: owner, body: { rows: [
    { name: 'Coached One', phone: '9876511101', email: 'one@example.com', trainer: 'Vikram Singh', endDate: K(20), startDate: K(-10), plan: 'Monthly' },
    { name: 'Coached Two', phone: '9876511102', trainer: 'Vikram Singh' },
    { name: 'Uncoached', phone: '9876511103' },
  ] } });
  await w.call('POST', `/manager/onboarding/imports/${r.body.batchId}/validate`, { token: owner, body: { mapping: r.body.suggestedMapping } });
  await importAll(w, owner, r.body.batchId);
  const one = await db.q1(`SELECT id FROM clients WHERE org_id = 'VIS' AND display_name = 'Coached One'`);
  const unc = await db.q1(`SELECT id FROM clients WHERE org_id = 'VIS' AND display_name = 'Uncoached'`);
  assert.equal(Number((await db.q1(`SELECT COUNT(*) AS n FROM users WHERE org_id = 'VIS' AND role = 'CLIENT'`)).n), 0, 'no accounts invented');

  // ── the trainer's roster: their imported members, by name, marked as not on Barbell ──
  const roster = await w.call('GET', '/clients', { token: coach });
  assert.equal(roster.status, 200, JSON.stringify(roster.body));
  assert.deepEqual(roster.body.clients.map((c) => c.name).sort(), ['Coached One', 'Coached Two']);
  for (const c of roster.body.clients) { assert.equal(c.hasAccount, false); assert.equal(c.status, 'NO_ACCOUNT'); assert.deepEqual(c.rules, []); }
  assert.equal(roster.body.clients.find((c) => c.name === 'Coached One').membership?.planName, 'Monthly');
  // Another trainer sees none of them, and cannot open one.
  assert.equal((await w.call('GET', '/clients', { token: otherCoach })).body.clients.length, 0);
  assert.equal((await w.call('GET', `/clients/${one.id}/overview`, { token: otherCoach })).status, 403);
  assert.equal((await w.call('GET', `/clients/${one.id}/overview`, { token: foreignOwner })).status, 403, 'another gym: no');
  // Their own trainer can open the profile and plan workouts ahead of the member joining.
  const ov = await w.call('GET', `/clients/${one.id}/overview`, { token: coach });
  assert.equal(ov.status, 200, JSON.stringify(ov.body));
  assert.equal(ov.body.client.name, 'Coached One');
  assert.equal((await w.call('GET', `/trainer/clients/${one.id}/dashboard`, { token: coach })).status, 200);
  const wo = await w.call('POST', `/workouts/clients/${one.id}/assign`, { token: coach, body: { name: 'Day 1', exercises: [] } });
  assert.equal(wo.status, 201, JSON.stringify(wo.body));
  // Things that need the member's app are refused plainly, not a crash.
  const rep = await w.call('POST', `/reports/clients/${one.id}/weekly-report/send`, { token: coach });
  assert.equal(rep.status, 409, JSON.stringify(rep.body));
  assert.equal(rep.body.code, 'no_account');
  const msg = await w.call('POST', '/messages', { token: coach, body: { client_id: one.id, body: 'See you Monday' } });
  assert.equal(msg.status, 201, 'a coach note waits for them on the client record');

  // ── no alert flood: app rules do not judge members who have no app ──
  const alerts = await w.call('GET', '/alerts', { token: owner });
  assert.equal(alerts.status, 200);
  assert.equal(Number((await db.q1(`SELECT COUNT(*) AS n FROM alerts WHERE org_id = 'VIS'`)).n), 0);
  const tdash = await w.call('GET', '/dashboard/trainer', { token: coach });
  assert.equal(tdash.status, 200);
  assert.equal(tdash.body.kpis.atRisk + tdash.body.kpis.needsAttention + tdash.body.kpis.inactive, 0);
  assert.equal(tdash.body.clients.find((c) => c.clientId === one.id).name, 'Coached One');
  const odash = await w.call('GET', '/dashboard/overview', { token: owner });
  assert.equal(odash.body.kpis.notOnBarbell, 3);
  assert.equal((await w.call('GET', '/dashboard/attention', { token: owner })).body.clients.length, 0);

  // ── owner's business screens list them by name ──
  const biz = await w.call('GET', '/business/members', { token: owner });
  assert.equal(biz.status, 200, JSON.stringify(biz.body));
  assert.ok(biz.body.members.some((m) => m.name === 'Uncoached'), JSON.stringify(biz.body).slice(0, 300));
  const att = await w.call('GET', '/business/attendance', { token: owner });
  assert.ok(att.body.attendance.some((a) => a.client_id === unc.id && a.client_name === 'Uncoached'));
  const csv = await w.call('GET', '/business/export/members.csv', { token: owner });
  assert.equal(csv.status, 200);
  assert.ok(String(csv.body).includes('Coached Two'));
  assert.ok(!String((await w.call('GET', '/business/export/members.csv', { token: foreignOwner })).body).includes('Coached'), 'other gym export has none of them');
  assert.equal((await w.call('GET', '/business/members', { token: coach })).status, 403, 'trainers do not get the business list');

  // ── once they claim, the plan their trainer made is theirs ──
  const inv = await w.call('POST', '/manager/onboarding/invites', { token: owner, body: { memberIds: [one.id], channel: 'link' } });
  const tok = linkToken(inv.body.results[0].link);
  await w.call('POST', '/member-invite/claim', { body: { token: tok, email: 'one@example.com', password: 'longpassword1' } });
  const ok = await w.call('POST', '/member-invite/claim', { body: { token: tok, email: 'one@example.com', password: 'longpassword1', emailCode: codeFor('one@example.com') } });
  assert.equal(ok.status, 201, JSON.stringify(ok.body));
  const after = await w.call('GET', '/clients', { token: coach });
  const now1 = after.body.clients.find((c) => c.id === one.id);
  assert.equal(now1.hasAccount, true);
  assert.notEqual(now1.status, 'NO_ACCOUNT');
  assert.equal(Number((await db.q1('SELECT COUNT(*) AS n FROM workouts WHERE client_id = ?', [one.id])).n), 1);
});

/* ─────────────── existing Barbell accounts ─────────────── */
const linkCodeFor = (email) => { const m = outbox().filter((x) => x.to === email && /link your gym membership/.test(x.subject || '')).pop(); return m && /account is (\d{6})/.exec(m.text)?.[1]; };

async function account(db, { email, org = null, verified = true, phone = null, name, meals = 4 }) {
  const userId = `u_${email.split('@')[0].replace(/\W/g, '')}`;
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, phone, active, email_verified, created_at) VALUES (?, ?, ?, ?, 'CLIENT', ?, ?, 1, ?, ?)`,
    [userId, org, email, await hashPassword('own password 1'), name, phone, verified ? 1 : 0, ts0]);
  let clientId = null;
  if (org) {
    clientId = `c_${userId}`;
    await db.run(`INSERT INTO clients (id, user_id, org_id, status, goal, current_weight, created_at) VALUES (?, ?, ?, 'ON_TRACK', 'STRENGTH', 71.5, ?)`, [clientId, userId, org, ts0]);
    await db.run('INSERT INTO client_profiles (client_id, meals_per_day, sleep_target_h, water_target_l) VALUES (?, ?, 7, 2)', [clientId, meals]);
  }
  return { userId, clientId, token: tokenFor({ sub: userId, role: 'CLIENT', org }) };
}

test('existing Barbell accounts: secure linking, no second account, nothing overwritten, no duplicates', async (t) => {
  resetRateLimits();
  // On PostgreSQL a POOLED database, like production: the races below need
  // real concurrent transactions, which one shared connection cannot hold.
  let db; let exec;
  if (PG_URL) { const p = await pgPoolDb({ t }); db = p.db; exec = (sql) => p.pool.query(sql); } else { db = await memDb(); exec = (sql) => db.raw.exec(sql); }
  await prepareDb(db, exec);
  await seedGym(db, 'LNK', 'Link Gym');
  await seedGym(db, 'LNK2', 'Second Gym');
  const solo = await ensureIndependentOrgId(db);
  const w = await world(t, db);
  const owner = ownerTok('LNK');
  for (const org of ['LNK', 'LNK2']) await w.call('POST', '/manager/plans', { token: ownerTok(org), body: { name: 'Monthly', price: 1000, durationCount: 1, durationUnit: 'month' } });
  const row = (name, email, phone, extra = {}) => ({ name, email, phone, plan: 'Monthly', startDate: K(-10), endDate: K(20), totalFee: '1000', amountPaid: '600', paymentMethod: 'cash', ...extra });
  const up = await w.call('POST', '/manager/onboarding/imports/manual', { token: owner, body: { rows: [
    row('Asha Link', 'asha@example.com', '9876511001', { emergencyContactName: 'Gym Contact', emergencyContactPhone: '9876511999' }),
    row('Bina Gym', 'bina.gym@example.com', '9876511002'),
    row('Chetan Twogym', 'chetan@example.com', '9876511003'),
    row('Dev Race', 'dev@example.com', '9876511004'),
    row('Esha Phone', '', '9876511005'),
    row('Farah Guard', 'farah@example.com', '9876511006'),
    row('Gita Qr', 'gita@example.com', '9876511007'),
    row('Hari Bearer', '', '9876511008'),
  ] } });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  await w.call('POST', `/manager/onboarding/imports/${up.body.batchId}/validate`, { token: owner, body: { mapping: up.body.suggestedMapping } });
  assert.equal((await importAll(w, owner, up.body.batchId)).counts.IMPORTED, 8);
  const rec = async (name) => db.q1('SELECT * FROM clients WHERE org_id = ? AND display_name = ?', ['LNK', name]);
  const gymMembers = async () => Number((await db.q1(`SELECT COUNT(*) AS n FROM clients WHERE org_id = 'LNK'`)).n);
  const invite = async (member, purpose = 'link', token = owner) => {
    const out = await w.call('POST', '/manager/onboarding/invites', { token, body: { memberIds: [member.id], channel: 'link', purpose } });
    assert.equal(out.status, 200, JSON.stringify(out.body));
    return out.body.results[0];
  };

  // ── staff: send the invitation, never choose the account ──
  const asha = await account(db, { email: 'asha@example.com', org: solo, name: 'Asha Own Name', phone: '+919000000001' });
  const ashaRec = await rec('Asha Link');
  const ashaSub = await db.q1('SELECT * FROM subscriptions WHERE client_id = ?', [ashaRec.id]);
  const ashaPay = await db.q1('SELECT * FROM payments WHERE client_id = ?', [ashaRec.id]);
  assert.ok(ashaSub && ashaPay, 'the import carried a membership and a payment');
  const viewOnly = await staffOf(w, 'LNK', 'Viewer', ['members.view']);
  assert.equal((await w.call('POST', '/manager/onboarding/invites', { token: viewOnly, body: { memberIds: [ashaRec.id], channel: 'link', purpose: 'link' } })).status, 403, 'no permission, no invitation');
  const inv = await invite(ashaRec);
  assert.match(inv.link, /mode=link/);
  const tok = linkToken(inv.link);
  assert.equal((await w.call('POST', '/member-invite/link', { token: owner, body: { token: tok } })).status, 403, 'a staff account cannot take a member record');
  assert.equal((await w.call('POST', '/member-invite/link', { token: tokenFor({ sub: 'tr0_LNK', role: 'TRAINER', org: 'LNK' }), body: { token: tok } })).status, 403);
  assert.equal((await w.call('POST', '/member-invite/link', { body: { token: tok } })).status, 401, 'signed in only');
  const userBefore = await db.q1('SELECT name, email, phone, password_hash, email_verified FROM users WHERE id = ?', [asha.userId]);
  const membersBefore = await gymMembers();

  // ── the account holder (same, verified email) links: no code needed ──
  const linked = await w.call('POST', '/member-invite/link', { token: asha.token, body: { token: tok } });
  assert.equal(linked.status, 200, JSON.stringify(linked.body));
  assert.equal(linked.body.linked, true);
  assert.equal(linked.body.memberId, asha.clientId, 'their own record stays THE member record');
  assert.deepEqual(await db.q1('SELECT name, email, phone, password_hash, email_verified FROM users WHERE id = ?', [asha.userId]), userBefore, 'account untouched');
  assert.equal(Number((await db.q1('SELECT COUNT(*) AS n FROM users WHERE LOWER(email) = ?', ['asha@example.com'])).n), 1, 'never a second account');
  const mine = await db.q1('SELECT * FROM clients WHERE user_id = ?', [asha.userId]);
  assert.equal(mine.org_id, 'LNK');
  assert.equal(mine.goal, 'STRENGTH'); assert.equal(Number(mine.current_weight), 71.5);
  assert.equal(mine.emergency_contact_name, 'Gym Contact', 'gym fields fill what was empty');
  assert.equal(Number((await db.q1('SELECT meals_per_day FROM client_profiles WHERE client_id = ?', [asha.clientId])).meals_per_day), 4, 'their profile, not the gym default');
  const subAfter = await db.q1('SELECT * FROM subscriptions WHERE id = ?', [ashaSub.id]);
  assert.equal(subAfter.client_id, asha.clientId);
  assert.equal(subAfter.start_date, ashaSub.start_date); assert.equal(subAfter.end_date, ashaSub.end_date);
  const payAfter = await db.q1('SELECT * FROM payments WHERE id = ?', [ashaPay.id]);
  assert.equal(payAfter.client_id, asha.clientId); assert.equal(Number(payAfter.amount), Number(ashaPay.amount));
  assert.equal(await db.q1('SELECT id FROM clients WHERE id = ?', [ashaRec.id]), null, 'the empty gym copy is gone');
  assert.equal(await gymMembers(), membersBefore, 'one member, not two');
  assert.equal(Number((await db.q1('SELECT org_id FROM users WHERE id = ?', [asha.userId]).then((u) => (u.org_id === 'LNK' ? 1 : 0)))), 1);
  assert.ok((await db.q(`SELECT action FROM gym_audit_logs WHERE org_id = 'LNK'`)).some((a) => a.action === 'member.account_linked'));
  assert.ok((await db.q(`SELECT action FROM gym_audit_logs WHERE org_id = 'LNK'`)).some((a) => a.action === 'member.link_invite_created'));
  // Same password still works, and they see the gym's membership.
  const login = await w.call('POST', '/auth/login', { body: { email: 'asha@example.com', password: 'own password 1' } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  const ms = await w.call('GET', '/enrollment/client/membership', { token: login.body.token });
  assert.equal(ms.body.gym?.id, 'LNK'); assert.equal(ms.body.membership?.end_date, ashaSub.end_date);
  // Reused invitation.
  assert.equal((await w.call('POST', '/member-invite/link', { token: asha.token, body: { token: tok } })).status, 410);
  // Second gym membership: one gym per account.
  const up2 = await w.call('POST', '/manager/onboarding/imports/manual', { token: ownerTok('LNK2'), body: { rows: [row('Asha Elsewhere', 'asha@example.com', '9876511001')] } });
  await w.call('POST', `/manager/onboarding/imports/${up2.body.batchId}/validate`, { token: ownerTok('LNK2'), body: { mapping: up2.body.suggestedMapping } });
  await importAll(w, ownerTok('LNK2'), up2.body.batchId);
  const other = await db.q1(`SELECT * FROM clients WHERE org_id = 'LNK2' AND display_name = 'Asha Elsewhere'`);
  const inv2 = await invite(other, 'link', ownerTok('LNK2'));
  const twoGyms = await w.call('POST', '/member-invite/link', { token: asha.token, body: { token: linkToken(inv2.link) } });
  assert.equal(twoGyms.status, 403); assert.equal(twoGyms.body.reason, 'other_gym');
  assert.equal((await db.q1('SELECT status FROM member_invites WHERE client_id = ? ORDER BY created_at DESC', [other.id])).status, 'AVAILABLE', 'refused: invitation still usable');
  assert.equal((await db.q1('SELECT org_id FROM clients WHERE user_id = ?', [asha.userId])).org_id, 'LNK');

  // ── cross-gym: a gym cannot invite another gym's member; link-gym matches only its own ──
  const steal = await w.call('POST', '/manager/onboarding/invites', { token: ownerTok('LNK2'), body: { memberIds: [(await rec('Bina Gym')).id], channel: 'link', purpose: 'link' } });
  assert.equal(steal.body.results[0].result, 'skipped');

  // ── account with a different email: must prove the GYM's address ──
  const bina = await account(db, { email: 'bina@example.com', org: solo, name: 'Bina' });
  const binaTok = linkToken((await invite(await rec('Bina Gym'))).link);
  const ask = await w.call('POST', '/member-invite/link', { token: bina.token, body: { token: binaTok } });
  assert.equal(ask.status, 428, JSON.stringify(ask.body));
  assert.ok(!ask.body.error.includes('bina.gym@example.com'), 'the gym address is shown masked only');
  assert.ok(linkCodeFor('bina.gym@example.com'), 'code went to the gym address');
  assert.equal(linkCodeFor('bina@example.com'), undefined, 'not to the account address');
  const wrongCode = linkCodeFor('bina.gym@example.com') === '000000' ? '111111' : '000000';
  assert.equal((await w.call('POST', '/member-invite/link', { token: bina.token, body: { token: binaTok, emailCode: wrongCode } })).status, 422, 'wrong code: nothing linked');
  assert.equal((await db.q1('SELECT user_id FROM clients WHERE display_name = ?', ['Bina Gym'])).user_id, null);
  const ok2 = await w.call('POST', '/member-invite/link', { token: bina.token, body: { token: binaTok, emailCode: linkCodeFor('bina.gym@example.com') } });
  assert.equal(ok2.status, 200, JSON.stringify(ok2.body));
  assert.equal((await db.q1('SELECT email FROM users WHERE id = ?', [bina.userId])).email, 'bina@example.com', 'their login email is not changed');

  // ── an account already in another real gym ──
  const chetan = await account(db, { email: 'chetan@example.com', org: 'LNK2', name: 'Chetan' });
  const chTok = linkToken((await invite(await rec('Chetan Twogym'))).link);
  const ch = await w.call('POST', '/member-invite/link', { token: chetan.token, body: { token: chTok } });
  assert.equal(ch.status, 403); assert.equal(ch.body.reason, 'other_gym');
  assert.equal((await rec('Chetan Twogym')).user_id, null);

  // ── many taps at once: one link, one member ──
  const dev = await account(db, { email: 'dev@example.com', org: solo, name: 'Dev' });
  const devRec = await rec('Dev Race');
  const devTok = linkToken((await invite(devRec)).link);
  const taps = await Promise.all(Array.from({ length: 6 }, () => w.call('POST', '/member-invite/link', { token: dev.token, body: { token: devTok } })));
  assert.equal(taps.filter((x) => x.status === 200 && x.body.linked).length, 1, JSON.stringify(taps.map((x) => [x.status, x.body.linked ?? x.body.reason ?? String(x.body.error).slice(0, 300)])));
  assert.ok(taps.every((x) => x.status === 200 || x.status === 410));
  assert.equal(Number((await db.q1('SELECT COUNT(*) AS n FROM clients WHERE user_id = ?', [dev.userId])).n), 1);
  assert.equal(await db.q1('SELECT id FROM clients WHERE id = ?', [devRec.id]), null);
  // Two different accounts racing one bearer invite (no email on file).
  const h1 = await account(db, { email: 'h1@example.com', org: solo, name: 'H One' });
  const h2 = await account(db, { email: 'h2@example.com', org: solo, name: 'H Two' });
  const hRec = await rec('Hari Bearer');
  const hTok = linkToken((await invite(hRec)).link);
  const both = await Promise.all([h1, h2].map((a) => w.call('POST', '/member-invite/link', { token: a.token, body: { token: hTok } })));
  assert.equal(both.filter((x) => x.status === 200).length, 1, JSON.stringify(both.map((x) => x.status)));
  assert.equal(both.filter((x) => x.status === 410).length, 1);
  assert.equal(Number((await db.q1('SELECT COUNT(*) AS n FROM subscriptions WHERE client_id IN (?, ?, ?)', [h1.clientId, h2.clientId, hRec.id])).n), 1, 'the membership landed once');

  // ── expired invitation ──
  const farahRec = await rec('Farah Guard');
  const fInv = await invite(farahRec);
  await db.run(`UPDATE member_invites SET expires_at = '2020-01-01T00:00:00.000Z' WHERE client_id = ? AND status = 'AVAILABLE'`, [farahRec.id]);
  const farah = await account(db, { email: 'farah@example.com', org: solo, name: 'Farah' });
  assert.equal((await w.call('POST', '/member-invite/link', { token: farah.token, body: { token: linkToken(fInv.link) } })).status, 410);

  // ── a clash that would lose data: nothing changes at all ──
  await exec('CREATE TABLE link_guard (client_id TEXT UNIQUE REFERENCES clients(id) ON DELETE CASCADE, note TEXT)');
  await db.run('INSERT INTO link_guard (client_id, note) VALUES (?, ?), (?, ?)', [farah.clientId, 'theirs', farahRec.id, 'gym']);
  const fTok = linkToken((await invite(farahRec)).link);
  const clash = await w.call('POST', '/member-invite/link', { token: farah.token, body: { token: fTok } });
  assert.equal(clash.status, 409, JSON.stringify(clash.body)); assert.equal(clash.body.reason, 'merge_conflict');
  assert.ok(await rec('Farah Guard'), 'gym record kept');
  assert.equal(Number((await db.q1('SELECT COUNT(*) AS n FROM subscriptions WHERE client_id = ?', [farahRec.id])).n), 1, 'membership untouched');
  assert.equal((await db.q1('SELECT status FROM member_invites WHERE client_id = ? ORDER BY created_at DESC', [farahRec.id])).status, 'AVAILABLE');
  assert.equal((await db.q1('SELECT org_id FROM clients WHERE id = ?', [farah.clientId])).org_id, solo);
  await db.run('DELETE FROM link_guard WHERE client_id = ?', [farahRec.id]);
  assert.equal((await w.call('POST', '/member-invite/link', { token: farah.token, body: { token: fTok } })).status, 200);

  // ── QR joining by an existing account ──
  const gitaRec = await rec('Gita Qr');
  const gita = await account(db, { email: 'gita@example.com', org: solo, verified: false, name: 'Gita' });
  const qr = await issueEnrollmentToken(db, { orgId: 'LNK', createdBy: 'owner_LNK', purpose: 'CLIENT' });
  const j = await w.call('POST', '/enrollment/client/join', { token: gita.token, body: { payload: qr.payload } });
  assert.equal(j.status, 409, JSON.stringify(j.body)); assert.equal(j.body.code, 'membership_waiting');
  assert.equal((await db.q1('SELECT status FROM enrollment_tokens WHERE id = ?', [qr.id])).status, 'AVAILABLE', 'the QR is not used up');
  assert.equal((await db.q1('SELECT org_id FROM clients WHERE user_id = ?', [gita.userId])).org_id, solo, 'refused join created and moved nothing');
  const gAsk = await w.call('POST', '/member-invite/link-gym', { token: gita.token, body: { orgId: 'LNK' } });
  assert.equal(gAsk.status, 428, 'unverified email: prove it first');
  assert.equal((await w.call('POST', '/member-invite/link-gym', { token: gita.token, body: { orgId: 'LNK2' } })).status, 404, 'no match in another gym');
  const gOk = await w.call('POST', '/member-invite/link-gym', { token: gita.token, body: { orgId: 'LNK', emailCode: linkCodeFor('gita@example.com') } });
  assert.equal(gOk.status, 200, JSON.stringify(gOk.body));
  assert.equal(await db.q1('SELECT id FROM clients WHERE id = ?', [gitaRec.id]), null);
  const again = await w.call('POST', '/enrollment/client/join', { token: tokenFor({ sub: gita.userId, role: 'CLIENT', org: 'LNK' }), body: { payload: qr.payload } });
  assert.equal(again.status, 409); assert.equal(again.body.code, 'already_member_here');
  // Same phone as an unclaimed member: asked, never silently duplicated.
  const esha = await account(db, { email: 'esha@example.com', org: solo, phone: '98765 11005', name: 'Esha' });
  const ej = await w.call('POST', '/enrollment/client/join', { token: esha.token, body: { payload: qr.payload } });
  assert.equal(ej.status, 409); assert.equal(ej.body.code, 'possible_member');
  const eYes = await w.call('POST', '/enrollment/client/join', { token: esha.token, body: { payload: qr.payload, confirmNewMember: true } });
  assert.notEqual(eYes.body.code, 'possible_member', 'they said they are someone else');

  // No account was ever created by linking.
  assert.equal(Number((await db.q1(`SELECT COUNT(*) AS n FROM users WHERE role = 'CLIENT'`)).n), 9);
});

test('postgres: two people pressing Import at once create each member once (pooled, RLS)', { skip: PG_URL ? false : 'set TEST_DATABASE_URL to run against PostgreSQL' }, async (t) => {
  resetRateLimits();
  const { db, pool } = await pgPoolDb({ t });
  await prepareDb(db, (sql) => pool.query(sql));
  await seedGym(db, 'RACE', 'Race Gym');
  const w = await world(t, db);
  const owner = ownerTok('RACE');
  await w.call('POST', '/manager/plans', { token: owner, body: { name: 'Monthly', price: 1000, durationCount: 1, durationUnit: 'month' } });
  const lines = ['Name,Phone,Start,Expiry,Plan'];
  for (let i = 0; i < 80; i += 1) lines.push(`Race ${i},98${String(10000000 + i)},${dmy(K(-3))},${dmy(K(27))},Monthly`);
  const up = await w.call('POST', '/manager/onboarding/imports/upload', { token: owner, body: { fileName: 'race.csv', contentBase64: Buffer.from(lines.join('\n')).toString('base64') } });
  assert.equal(up.status, 201, JSON.stringify(up.body));
  await w.call('POST', `/manager/onboarding/imports/${up.body.batchId}/validate`, { token: owner, body: { mapping: up.body.suggestedMapping } });
  await Promise.all([0, 1, 2, 3].map(() => importAll(w, owner, up.body.batchId, 25)));
  assert.equal(Number((await db.q1(`SELECT COUNT(*) AS n FROM clients WHERE org_id = 'RACE'`)).n), 80);
  assert.equal(Number((await db.q1(`SELECT COUNT(*) AS n FROM subscriptions WHERE org_id = 'RACE'`)).n), 80);
  // Two receptionists upload the SAME list and both press Import at once.
  // Before the per-gym lock every one of these people was added twice.
  const twin = ['Name,Phone,Start,Expiry,Plan'];
  for (let i = 0; i < 40; i += 1) twin.push(`Twin ${i},97${String(10000000 + i)},${dmy(K(-3))},${dmy(K(27))},Monthly`);
  const ids = [];
  for (const f of ['twin-a.csv', 'twin-b.csv']) {
    const u = await w.call('POST', '/manager/onboarding/imports/upload', { token: owner, body: { fileName: f, contentBase64: Buffer.from(twin.join(f === 'twin-a.csv' ? '\n' : '\r\n')).toString('base64') } });
    assert.equal(u.status, 201, JSON.stringify(u.body));
    await w.call('POST', `/manager/onboarding/imports/${u.body.batchId}/validate`, { token: owner, body: { mapping: u.body.suggestedMapping } });
    ids.push(u.body.batchId);
  }
  await Promise.all([...ids, ...ids].map((bid) => importAll(w, owner, bid, 10)));
  assert.equal(Number((await db.q1(`SELECT COUNT(*) AS n FROM clients WHERE org_id = 'RACE' AND display_name LIKE 'Twin %'`)).n), 40, 'each person once');
  // Row-level security: inside another gym's transaction the batch is
  // invisible. PostgreSQL never applies RLS to a superuser or a BYPASSRLS
  // role, so this is only meaningful as an ordinary owner (as on Neon).
  const me = await db.q1('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user');
  if (me.rolsuper || me.rolbypassrls) {
    t.diagnostic('RLS check skipped: TEST_DATABASE_URL connects as a superuser/BYPASSRLS role, which PostgreSQL exempts from row-level security');
  } else {
    const seen = await db.tx((tx) => tx.q('SELECT id FROM member_import_batches'), { orgId: 'SOMEONE_ELSE' });
    assert.equal(seen.length, 0);
  }
});
