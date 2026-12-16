// ============================================================
// HEALTH DECLARATION + GYM DOCUMENTS -- the integration (docs/GYM_OPERATIONS.md §14).
//
// The two stay separate modules: health answers live in health_declarations
// (strict RLS, health.view), and every versioned document and signature --
// including the gym's liability waiver -- lives in Person 3's document
// system. These tests pin the joins and the privacy rules between them:
//   * permissions: health.view / health.record are off for managers by default
//   * privacy: members.view sees status only; nothing health-related leaks
//     into the audit log, activity feeds, notifications or application logs
//   * desk signing: the member signs in person; evidence stays verifiable
//   * one "Before you train" sheet; other documents are a count, not pop-ups
//   * legacy declarations are kept, never converted into signatures
//   * export and deletion; the migration on an older database
//
// Runs on in-memory SQLite by default and on PostgreSQL with TEST_DATABASE_URL.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import PDFDocument from 'pdfkit';
import { deleteObject } from '../src/storage.js';
import jwt from 'jsonwebtoken';
import { config } from '../src/config.js';
import { JWT_ALGORITHM } from '../src/auth.js';
import { memDb, pgPoolDb, PG_URL } from './helpers/followupsDb.js';
import { applyManagerPortalSqlite, applyManagerPortalPg } from '../scripts/lib/managerPortalSchema.js';
import { applyGymOperationsSqlite, applyGymOperationsPg } from '../scripts/lib/gymOperationsSchema.js';
import { buildRequired } from '../scripts/db-check.js';
import managerRoutes from '../src/routes/manager.js';
import authRoutes from '../src/routes/auth.js';
import meRoutes from '../src/routes/me.js';
import documentsRoutes, { documentUploadBodyParser } from '../src/routes/documents.js';
import { QUESTIONS, ATTESTATION_VERSION } from '../src/services/manager/healthDeclaration.js';
import { DEFAULT_MANAGER_PERMISSIONS, GRANTABLE, parseStoredPermissions } from '../src/services/manager/permissions.js';
import { evidenceHash, evidenceFromRow, evidenceIntact, sha256 } from '../src/services/documents/status.js';
import { pendingGates } from '../src/services/documents/signatures.js';
import { createStandardWaiver } from '../src/services/documents/standardWaiver.js';
import { _mockOutbox as outbox } from '../src/services/notifications/emailProvider.js';

/* ─────────────── harness ─────────────── */

async function prepareDb(db) {
  if (db.driver === 'sqlite') {
    applyManagerPortalSqlite(db.raw);
    applyGymOperationsSqlite(db.raw);
    for (const [t, ddl] of [['gym_settings', 'address TEXT'], ['gym_settings', 'city TEXT'], ['gym_settings', 'contact_phone TEXT'],
      ['organizations', 'is_demo INTEGER NOT NULL DEFAULT 0'], ['notifications', `channel TEXT NOT NULL DEFAULT 'in_app'`]]) {
      try { db.raw.exec(`ALTER TABLE ${t} ADD COLUMN ${ddl}`); } catch { /* already there */ }
    }
  } else {
    await applyManagerPortalPg((s) => db.exec(s));
    await applyGymOperationsPg((s) => db.exec(s));
    for (const ddl of ['address TEXT', 'city TEXT', 'contact_phone TEXT']) await db.exec(`ALTER TABLE gym_settings ADD COLUMN IF NOT EXISTS ${ddl}`);
    await db.exec('ALTER TABLE organizations ADD COLUMN IF NOT EXISTS is_demo INTEGER NOT NULL DEFAULT 0');
    await db.exec(`ALTER TABLE notifications ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'in_app'`);
  }
}

async function seedGym(db, org) {
  const ts = '2026-01-01T00:00:00Z';
  await db.run(`INSERT INTO organizations (id, name, slug, created_at) VALUES (?, ?, ?, ?)`, [org, `Gym ${org}`, org, ts]);
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?, ?, ?, 'x', 'GYM_OWNER', ?, 1, ?)`,
    [`owner_${org}`, org, `owner@${org}.in`, `Owner ${org}`, ts]);
  await db.run(`INSERT INTO packages (id, org_id, name, amount, currency, period_days, duration_count, duration_unit, status) VALUES (?, ?, 'Quarterly', 3000, 'INR', 30, 3, 'month', 'active')`,
    [`quarterly_${org}`, org]);
}

const tokenFor = (claims) => jwt.sign({ name: 'Tester', ...claims }, config.jwtSecret, { algorithm: JWT_ALGORITHM, expiresIn: '1h' });
const owner = (org) => tokenFor({ sub: `owner_${org}`, role: 'GYM_OWNER', org });

async function world(t) {
  const db = await memDb();
  await prepareDb(db);
  await seedGym(db, 'A');
  await seedGym(db, 'B');
  const app = express();
  app.set('db', db);
  app.use('/api/documents', documentUploadBodyParser);
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/auth', authRoutes(db));
  app.use('/api/manager', managerRoutes(db));
  app.use('/api/me', meRoutes(db));
  app.use('/api/documents', documentsRoutes(db));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => { res.status(err.status || 500).json({ error: String(err?.message || err), code: err?.code }); });
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (method, path, { token, body } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, body: data };
  };
  return { db, call };
}

let seq = 0;
const today = new Date().toISOString().slice(0, 10);
const registration = (over = {}) => ({
  name: 'Riya Sharma', email: `hd${++seq}-${process.pid}@example.com`, phone: `97${String(10000000 + seq).slice(-8)}`,
  gender: 'female', planId: 'quarterly_A', startDate: today, discount: 0,
  payment: { status: 'PAID', amount: 3000, method: 'upi', reference: 'UPI1' },
  sendInvite: false, idempotencyKey: `hd-${process.pid}-${Date.now()}-${seq}`, ...over,
});

/** Register a member at gym A through the real route; returns ids and a member token. */
async function newMember(w, over = {}) {
  const reg = await w.call('POST', '/manager/members', { token: owner('A'), body: registration(over) });
  assert.equal(reg.status, 201, JSON.stringify(reg.body));
  const u = await w.db.q1('SELECT u.id, u.email FROM clients c JOIN users u ON u.id = c.user_id WHERE c.id = ?', [reg.body.memberId]);
  return { id: reg.body.memberId, userId: u.id, email: u.email, token: tokenFor({ sub: u.id, role: 'CLIENT', org: 'A' }) };
}

/** A manager provisioned through the real owner flow, invite and login. */
async function managerOf(w, org, permissions) {
  const email = `mgr${++seq}-${process.pid}@${org.toLowerCase()}.in`;
  const created = await w.call('POST', '/manager/staff', { token: owner(org), body: { name: `Manager ${seq}`, email, ...(permissions ? { permissions } : {}) } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const mail = outbox().filter((m) => m.to === email).pop();
  const invite = decodeURIComponent(/token=([^\s"<]+)/.exec(mail.text)[1]);
  assert.equal((await w.call('POST', '/manager/invites/accept', { body: { token: invite, password: 'correct horse 42' } })).status, 200);
  const login = await w.call('POST', '/auth/login', { body: { email, password: 'correct horse 42' } });
  assert.equal(login.status, 200, JSON.stringify(login.body));
  return { token: login.body.token, userId: login.body.user.id };
}

const allNo = () => Object.fromEntries(QUESTIONS.map((q) => [q.id, false]));
const SECRET = 'Old knee injury from football';
const declaration = (over = {}) => ({
  answers: allNo(), details: '', agree: true, signedName: 'Riya Sharma', version: ATTESTATION_VERSION, memberPresent: true, ...over,
});
const flaggedDeclaration = () => declaration({ answers: { ...allNo(), joints: true }, details: SECRET });

async function standardWaiver(w) {
  const res = await w.call('POST', '/manager/settings/standard-waiver', { token: owner('A') });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body.document;
}

async function signAsMember(w, member, documentId) {
  const view = await w.call('GET', `/documents/mine/${documentId}`, { token: member.token });
  assert.equal(view.status, 200, JSON.stringify(view.body));
  return w.call('POST', `/documents/mine/${documentId}/sign`, { token: member.token, body: { versionId: view.body.version.id, signerName: 'Riya Sharma', agree: true } });
}

/* ─────────────── permissions ─────────────── */

test('permissions: health.view and health.record exist, are grantable, and are OFF for managers by default', async (t) => {
  for (const p of ['health.view', 'health.record']) {
    assert.ok(GRANTABLE.has(p), `${p} can be granted by the owner`);
    assert.ok(!DEFAULT_MANAGER_PERMISSIONS.includes(p), `${p} is not a manager default`);
    assert.ok(!parseStoredPermissions(null).includes(p), `${p} is not given to a manager with no stored permissions`);
  }
  const w = await world(t);
  const s = await w.call('GET', '/manager/session', { token: owner('A') });
  assert.ok(s.body.permissions.includes('health.view') && s.body.permissions.includes('health.record'), 'owners have both');
  const mgr = await managerOf(w, 'A');
  const ms = await w.call('GET', '/manager/session', { token: mgr.token });
  assert.equal(ms.body.permissions.includes('health.view'), false, 'a default manager does not');
  assert.equal(ms.body.permissions.includes('health.record'), false);
});

/* ─────────────── privacy ─────────────── */

test('health privacy: members.view sees CURRENT/DUE/NONE only; health.view sees flags; health.record only takes the form', async (t) => {
  const w = await world(t);
  const m = await newMember(w);

  // The desk takes a flagged declaration (owner: has health.record). Nothing
  // the member answered may reach the application log.
  const logged = [];
  const orig = { log: console.log, warn: console.warn, error: console.error, info: console.info };
  for (const k of Object.keys(orig)) console[k] = (...a) => { logged.push(a.map(String).join(' ')); orig[k](...a); };
  let saved;
  try {
    saved = await w.call('POST', `/manager/members/${m.id}/health`, { token: owner('A'), body: flaggedDeclaration() });
  } finally { Object.assign(console, orig); }
  assert.equal(saved.status, 201, JSON.stringify(saved.body));
  assert.equal(saved.body.health.flagged, true, 'the owner (health.view) sees the flag');
  assert.ok(!logged.some((l) => l.includes(SECRET) || /joints/.test(l)), 'no health answers in application logs');

  const viewer = await managerOf(w, 'A', ['members.view', 'dashboard.view']);
  const reader = await managerOf(w, 'A', ['members.view', 'dashboard.view', 'health.view']);
  const recorder = await managerOf(w, 'A', ['members.view', 'health.record']);

  // members.view: status only, everywhere.
  const vDetail = await w.call('GET', `/manager/members/${m.id}`, { token: viewer.token });
  assert.equal(vDetail.status, 200);
  assert.deepEqual(vDetail.body.health, { status: 'CURRENT' });
  assert.equal(vDetail.body.activity.some((a) => a.action === 'member.health_declared'), false, 'no health entry in the member activity');
  const vList = await w.call('GET', '/manager/members', { token: viewer.token });
  const row = vList.body.members.find((x) => x.id === m.id);
  assert.equal(row.healthForm, 'CURRENT');
  assert.equal('flagged' in row, false);
  const vDash = await w.call('GET', '/manager/dashboard', { token: viewer.token });
  assert.equal(vDash.body.activity.some((a) => a.action === 'member.health_declared'), false, 'nor in the dashboard activity');
  for (const res of [vDetail, vList, vDash]) assert.ok(!JSON.stringify(res.body).includes(SECRET), 'no answers anywhere');
  assert.equal((await w.call('GET', `/manager/members/${m.id}/health`, { token: viewer.token })).status, 403);
  assert.equal((await w.call('GET', `/manager/members/${m.id}/health/form`, { token: viewer.token })).status, 403);
  assert.equal((await w.call('POST', `/manager/members/${m.id}/health`, { token: viewer.token, body: declaration() })).status, 403);

  // health.view: the flag, the answers and the history -- but not recording.
  const rDetail = await w.call('GET', `/manager/members/${m.id}`, { token: reader.token });
  assert.equal(rDetail.body.health.flagged, true);
  assert.equal(rDetail.body.health.source, 'DESK');
  assert.equal(rDetail.body.health.answers, undefined, 'the member page carries the summary, not the answers');
  assert.ok(rDetail.body.activity.some((a) => a.action === 'member.health_declared'), 'health.view sees the activity entry');
  const full = await w.call('GET', `/manager/members/${m.id}/health`, { token: reader.token });
  assert.equal(full.status, 200);
  assert.equal(full.body.current.details, SECRET);
  assert.equal(full.body.history.length, 1);
  assert.equal(full.body.history[0].flagged, true);
  assert.ok((await w.call('GET', '/manager/dashboard', { token: reader.token })).body.activity.some((a) => a.action === 'member.health_declared'));
  assert.equal((await w.call('POST', `/manager/members/${m.id}/health`, { token: reader.token, body: declaration() })).status, 403);

  // health.record: the blank form and the member's status; saving returns status only.
  assert.equal((await w.call('GET', `/manager/members/${m.id}/health`, { token: recorder.token })).status, 403);
  const form = await w.call('GET', `/manager/members/${m.id}/health/form`, { token: recorder.token });
  assert.equal(form.status, 200, JSON.stringify(form.body));
  assert.deepEqual(form.body.current, { status: 'CURRENT' });
  assert.equal(form.body.form.questions.length, QUESTIONS.length);
  assert.ok(!JSON.stringify(form.body).includes(SECRET));
  assert.equal((await w.call('POST', `/manager/members/${m.id}/health`, { token: recorder.token, body: declaration({ memberPresent: false }) })).status, 400,
    'refused unless the member is there to answer themselves');
  const rec = await w.call('POST', `/manager/members/${m.id}/health`, { token: recorder.token, body: declaration() });
  assert.equal(rec.status, 201, JSON.stringify(rec.body));
  assert.deepEqual(rec.body.health, { status: 'CURRENT' }, 'the recorder does not get the answers back');
  assert.deepEqual((await w.call('GET', `/manager/members/${m.id}`, { token: recorder.token })).body.health, { status: 'CURRENT' });

  // Another gym: nothing.
  assert.equal((await w.call('GET', `/manager/members/${m.id}/health`, { token: owner('B') })).status, 404);
  assert.equal((await w.call('GET', `/manager/members/${m.id}/health/form`, { token: owner('B') })).status, 404);

  // The audit log and notifications carry neither the answers nor the flag.
  const logs = await w.db.q(`SELECT action, before_json, after_json FROM gym_audit_logs WHERE org_id = 'A'`);
  const health = logs.filter((l) => l.action === 'member.health_declared');
  assert.equal(health.length, 2);
  for (const l of health) {
    assert.doesNotMatch(String(l.after_json), /flag|joints|knee|answers|details/i, l.after_json);
    assert.match(String(l.after_json), /"source":"DESK"/);
  }
  assert.ok(!logs.some((l) => String(l.after_json).includes(SECRET) || String(l.before_json).includes(SECRET)));
  const notes = await w.db.q('SELECT title, body FROM notifications');
  assert.ok(!notes.some((n) => `${n.title} ${n.body}`.includes(SECRET) || /health/i.test(`${n.title} ${n.body}`)), 'no health notifications');
});

/* ─────────────── the waiver is a gym document ─────────────── */

test('standard waiver: created as an ordinary gym document, linked by the owner, gates off', async (t) => {
  const w = await world(t);
  const mgr = await managerOf(w, 'A', ['members.view', 'documents.manage']);
  assert.equal((await w.call('POST', '/manager/settings/standard-waiver', { token: mgr.token })).status, 403, 'owner only');

  const doc = await standardWaiver(w);
  const settings = (await w.call('GET', '/manager/settings', { token: owner('A') })).body;
  assert.equal(settings.healthWaiver.id, doc.id);
  assert.equal(settings.healthWaiver.title, 'Liability waiver');
  const d = await w.db.q1('SELECT * FROM gym_documents WHERE id = ?', [doc.id]);
  assert.equal(d.kind, 'WAIVER');
  assert.equal(d.requirement, 'ALL_MEMBERS');
  assert.equal(Number(d.required_for_booking), 0, 'does not gate booking');
  assert.equal(Number(d.required_for_checkin), 0, 'does not gate check-in');
  assert.equal(Number(d.renewal_months), 12, 'renewed yearly, as the health form is');
  const v = await w.db.q1('SELECT * FROM gym_document_versions WHERE id = ?', [d.current_version_id]);
  assert.equal(v.status, 'PUBLISHED');
  assert.match(v.body_text, /Gym A/);
  assert.equal(v.content_sha256, sha256(v.body_text));

  // Booking and QR check-in eligibility are unchanged by it.
  const m = await newMember(w);
  for (const purpose of ['BOOKING', 'CHECKIN']) {
    assert.deepEqual(await pendingGates(w.db, { orgId: 'A', clientId: m.id, purpose }), [], `${purpose}: no new gate`);
  }

  // Linking: only an active, published waiver of this gym.
  const put = (body, token = owner('A')) => w.call('PUT', '/manager/settings', { token, body });
  assert.equal((await put({ healthWaiverDocumentId: 'nope' })).status, 422);
  const other = await w.db.tx((tx) => createStandardWaiver(tx, { orgId: 'B', actor: { id: 'owner_B', role: 'GYM_OWNER' }, ip: null, gymName: 'Gym B' }), { orgId: 'B' });
  assert.equal((await put({ healthWaiverDocumentId: other.id })).status, 422, 'not another gym\'s');
  const policy = await w.call('POST', '/documents', { token: owner('A'), body: { kind: 'POLICY', title: 'House rules', requirement: 'ALL_MEMBERS', publish: true, content: { format: 'TEXT', bodyText: 'Re-rack your weights.' } } });
  assert.equal(policy.status, 201, JSON.stringify(policy.body));
  assert.equal((await put({ healthWaiverDocumentId: policy.body.id })).status, 422, 'only a WAIVER');
  assert.equal((await put({ healthWaiverDocumentId: doc.id }, mgr.token)).status, 403);
  assert.equal((await put({ healthWaiverDocumentId: null })).status, 200);
  assert.equal((await w.call('GET', '/manager/settings', { token: owner('A') })).body.healthWaiver, null);
  assert.equal((await put({ healthWaiverDocumentId: doc.id })).status, 200);
  // Archived on the Documents screen: no longer counts as linked.
  assert.equal((await w.call('POST', `/documents/${doc.id}/archive`, { token: owner('A') })).status, 200);
  assert.equal((await w.call('GET', '/manager/settings', { token: owner('A') })).body.healthWaiver, null);
});

/* ─────────────── desk signing ─────────────── */

test('desk signing: the member signs in person with their own name; marked DESK; evidence verifies', async (t) => {
  const w = await world(t);
  const doc = await standardWaiver(w);
  const m = await newMember(w);
  const desk = await managerOf(w, 'A', ['members.view', 'members.edit']);
  const viewOnly = await managerOf(w, 'A', ['members.view']);
  const path = `/documents/clients/${m.id}/${doc.id}/sign-in-person`;

  const view = await w.call('GET', path, { token: desk.token });
  assert.equal(view.status, 200, JSON.stringify(view.body));
  assert.match(view.body.consentText, /in person on the gym.s device/, 'the member confirms they are signing in person');
  assert.match(view.body.version.bodyText, /Gym A/);
  const body = { versionId: view.body.version.id, signerName: 'Riya Sharma', agree: true, memberPresent: true };

  assert.equal((await w.call('GET', path, { token: viewOnly.token })).status, 403);
  assert.equal((await w.call('POST', path, { token: viewOnly.token, body })).status, 403, 'members.edit is required');
  assert.equal((await w.call('POST', path, { token: desk.token, body: { ...body, memberPresent: undefined } })).status, 422, 'the member must be present');
  assert.equal((await w.call('POST', path, { token: desk.token, body: { ...body, agree: false } })).status, 422);
  assert.equal((await w.call('POST', path, { token: owner('B'), body })).status, 404, 'another gym cannot');

  const signed = await w.call('POST', path, { token: desk.token, body });
  assert.equal(signed.status, 201, JSON.stringify(signed.body));
  assert.equal(signed.body.status, 'SIGNED');
  const row = await w.db.q1('SELECT * FROM gym_document_signatures WHERE client_id = ?', [m.id]);
  assert.equal(row.source, 'DESK');
  assert.equal(row.recorded_by, desk.userId, 'who opened the form is recorded');
  assert.equal(row.user_id, m.userId, 'the signature is the member\'s, not the staff member\'s');
  assert.equal(row.signer_name, 'Riya Sharma');
  assert.match(row.consent_text, /in person/);
  assert.equal(evidenceIntact(row), true, 'the evidence hash verifies');
  assert.notEqual(evidenceHash(evidenceFromRow({ ...row, source: 'MEMBER', recorded_by: null })), row.evidence_sha256,
    'where it was signed and by whose hand is part of the evidence');
  const audit = await w.db.q1(`SELECT actor_id, after_json FROM gym_audit_logs WHERE action = 'document.signed' AND entity_id = ?`, [row.id]);
  assert.equal(audit.actor_id, desk.userId);
  assert.match(audit.after_json, /"source":"DESK"/);
  const record = await w.call('GET', `/documents/signatures/${row.id}`, { token: owner('A') });
  assert.equal(record.status, 200);
  assert.deepEqual(record.body.integrity, { evidenceIntact: true, versionMatches: true }, 'the staff record screen re-verifies it');
  assert.equal(record.body.source, 'DESK');

  // The member sees it as signed; signing again is a no-op.
  const mine = await w.call('GET', '/documents/mine', { token: m.token });
  assert.equal(mine.body.items.find((i) => i.document.id === doc.id).status, 'SIGNED');
  assert.equal((await w.call('POST', path, { token: desk.token, body })).status, 200);

  // The guard trigger protects the new evidence columns too.
  await assert.rejects(w.db.run(`UPDATE gym_document_signatures SET source = 'MEMBER' WHERE id = ?`, [row.id]));
  await assert.rejects(w.db.run(`UPDATE gym_document_signatures SET recorded_by = NULL WHERE id = ?`, [row.id]));

  // A member who deleted their account cannot be signed back in.
  const gone = await newMember(w);
  assert.equal((await w.call('POST', '/me/delete-account', { token: gone.token, body: { confirm: gone.email } })).status, 200);
  const r = await w.call('POST', `/documents/clients/${gone.id}/${doc.id}/sign-in-person`, { token: desk.token, body });
  assert.equal(r.status, 409, JSON.stringify(r.body));
});

test('desk signing: a PDF document can be opened on the gym device by desk staff only', async (t) => {
  const w = await world(t);
  const m = await newMember(w);
  const doc = new PDFDocument({ size: 'A6' });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((r) => doc.on('end', r));
  doc.text('Contract'); doc.end(); await done;
  const pdf = Buffer.concat(chunks);
  const created = await w.call('POST', '/documents', { token: owner('A'), body: {
    kind: 'CONTRACT', title: 'Membership contract', requirement: 'ALL_MEMBERS', publish: true,
    content: { format: 'PDF', fileDataUrl: `data:application/pdf;base64,${pdf.toString('base64')}`, fileName: 'contract.pdf' } } });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const v = await w.db.q1('SELECT file_key FROM gym_document_versions WHERE document_id = ?', [created.body.id]);
  t.after(() => deleteObject(v.file_key).catch(() => {}));
  const desk = await managerOf(w, 'A', ['members.view', 'members.edit']);
  const viewOnly = await managerOf(w, 'A', ['members.view']);
  const path = `/documents/clients/${m.id}/${created.body.id}/sign-in-person/file`;
  const ok = await w.call('GET', path, { token: desk.token });
  assert.equal(ok.status, 200);
  assert.ok(Buffer.isBuffer(ok.body) && ok.body.subarray(0, 5).toString() === '%PDF-', 'the PDF itself');
  assert.equal((await w.call('GET', path, { token: viewOnly.token })).status, 403);
  assert.equal((await w.call('GET', path, { token: owner('B') })).status, 404, 'another gym cannot');
});

test('member signatures hash exactly as before desk signing existed', async (t) => {
  // A row as Person 3 stored it, with no source / recorded_by columns at all.
  const legacy = {
    id: 's1', org_id: 'o', document_id: 'd', version_id: 'v', version_number: 1, content_sha256: 'h', client_id: 'c', user_id: 'u',
    signer_name: 'Riya Sharma', signer_email: 'r@x.in', consent_text: 'I agree', signature_image: null, signed_at: '2026-01-01T00:00:00.000Z',
    ip: '1.2.3.4', user_agent: 'UA', expires_at: null,
  };
  // The original algorithm: canonical JSON of the sixteen evidence fields.
  const { source: _s, recordedBy: _r, ...original } = evidenceFromRow(legacy);
  const before = sha256(JSON.stringify(original));
  assert.equal(evidenceHash(evidenceFromRow(legacy)), before);
  assert.equal(evidenceHash(evidenceFromRow({ ...legacy, source: 'MEMBER', recorded_by: null })), before, 'after the migration (source defaults to MEMBER)');
  assert.equal(evidenceIntact({ ...legacy, source: 'MEMBER', recorded_by: null, evidence_sha256: before }), true);

  // And through the real route.
  const w = await world(t);
  const doc = await standardWaiver(w);
  const m = await newMember(w);
  assert.equal((await signAsMember(w, m, doc.id)).status, 201);
  const row = await w.db.q1('SELECT * FROM gym_document_signatures WHERE client_id = ?', [m.id]);
  assert.equal(row.source, 'MEMBER');
  assert.equal(row.recorded_by, null);
  assert.doesNotMatch(row.consent_text, /in person/);
  assert.equal(evidenceIntact(row), true);
});

/* ─────────────── one sheet, no duplicate prompts ─────────────── */

test('before you train: one sheet for the health form and its linked waiver; other documents are a count', async (t) => {
  const w = await world(t);
  const m = await newMember(w);
  const req = async () => {
    const r = await w.call('GET', '/me/gym-requirements', { token: m.token });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.ok(!/flagged|answers|details/.test(JSON.stringify(r.body)), 'statuses only');
    return r.body;
  };

  let r = await req();
  assert.equal(r.showSheet, false, 'nothing is asked until the owner turns the health form on');
  assert.equal(r.health.asked, false);

  assert.equal((await w.call('PUT', '/manager/settings', { token: owner('A'), body: { healthFormInApp: true } })).status, 200);
  r = await req();
  assert.equal(r.showSheet, true);
  assert.deepEqual(r.health, { asked: true, status: 'NONE' });
  assert.equal(r.waiver, null);
  assert.equal(r.otherDocuments, 0);

  const doc = await standardWaiver(w);
  const contract = await w.call('POST', '/documents', { token: owner('A'), body: { kind: 'CONTRACT', title: 'Membership terms', requirement: 'ALL_MEMBERS', publish: true, content: { format: 'TEXT', bodyText: 'Fees are due monthly.' } } });
  assert.equal(contract.status, 201, JSON.stringify(contract.body));
  r = await req();
  assert.equal(r.waiver.documentId, doc.id);
  assert.equal(r.waiver.status, 'PENDING');
  assert.equal(r.otherDocuments, 1, 'the contract is counted (a link to Documents), not a second sheet');

  assert.equal((await w.call('POST', '/me/health-declaration', { token: m.token, body: declaration() })).status, 201);
  r = await req();
  assert.equal(r.health.status, 'CURRENT');
  assert.equal(r.showSheet, true, 'the waiver is still to sign');

  assert.equal((await signAsMember(w, m, doc.id)).status, 201);
  r = await req();
  assert.equal(r.waiver.status, 'SIGNED');
  assert.equal(r.showSheet, false, 'done: the sheet does not come back for the other document');
  assert.equal(r.otherDocuments, 1);

  // A member of another gym sees their own gym's state, not gym A's.
  const bReg = await w.call('POST', '/manager/members', { token: owner('B'), body: registration({ planId: 'quarterly_B' }) });
  const bUser = (await w.db.q1('SELECT user_id FROM clients WHERE id = ?', [bReg.body.memberId])).user_id;
  const b = await w.call('GET', '/me/gym-requirements', { token: tokenFor({ sub: bUser, role: 'CLIENT', org: 'B' }) });
  assert.equal(b.body.showSheet, false);
  assert.equal(b.body.waiver, null);
});

/* ─────────────── legacy rows ─────────────── */

test('legacy declarations (old combined form) are kept as history and never turned into signatures', async (t) => {
  const w = await world(t);
  const m = await newMember(w);
  const at = new Date(Date.now() - 30 * 86_400_000).toISOString();
  await w.db.tx((tx) => tx.run(`INSERT INTO health_declarations (id, org_id, client_id, answers_json, details, flagged, waiver_version, waiver_text, signed_name, source, created_at)
    VALUES ('h_legacy', 'A', ?, ?, NULL, 0, 'v1', 'The old waiver words', 'Riya Sharma', 'MEMBER', ?)`, [m.id, JSON.stringify(allNo()), at]), { orgId: 'A' });

  const row = (await w.call('GET', '/manager/members', { token: owner('A') })).body.members.find((x) => x.id === m.id);
  assert.equal(row.healthForm, 'CURRENT', 'still counts until it lapses');
  const full = (await w.call('GET', `/manager/members/${m.id}/health`, { token: owner('A') })).body;
  assert.equal(full.current.legacy, true);
  assert.equal(full.current.formVersion, 'v1');
  assert.equal(full.current.legacyWaiverText, 'The old waiver words', 'the words they signed are shown as signed');
  assert.equal(full.history[0].legacy, true);
  assert.equal(Number((await w.db.q1('SELECT COUNT(*) AS n FROM gym_document_signatures WHERE client_id = ?', [m.id])).n), 0, 'not converted');

  await standardWaiver(w);
  assert.equal((await w.call('POST', `/manager/members/${m.id}/health`, { token: owner('A'), body: declaration() })).status, 201);
  const rows = await w.db.tx((tx) => tx.q('SELECT id, waiver_version, waiver_text, attestation_version FROM health_declarations WHERE client_id = ? ORDER BY created_at', [m.id]), { orgId: 'A' });
  assert.equal(rows.length, 2);
  assert.deepEqual([rows[0].id, rows[0].waiver_version, rows[0].waiver_text, rows[0].attestation_version], ['h_legacy', 'v1', 'The old waiver words', null], 'untouched');
  assert.equal(rows[1].waiver_version, null);
  assert.equal(rows[1].attestation_version, ATTESTATION_VERSION);
  assert.equal(Number((await w.db.q1('SELECT COUNT(*) AS n FROM gym_document_signatures WHERE client_id = ?', [m.id])).n), 0);
});

/* ─────────────── export and deletion ─────────────── */

test('export includes signed documents and health declarations; deletion removes health, keeps signed evidence', async (t) => {
  const w = await world(t);
  const doc = await standardWaiver(w);
  const m = await newMember(w);
  assert.equal((await w.call('PUT', '/manager/settings', { token: owner('A'), body: { healthFormInApp: true } })).status, 200);
  assert.equal((await signAsMember(w, m, doc.id)).status, 201);
  assert.equal((await w.call('POST', '/me/health-declaration', { token: m.token, body: flaggedDeclaration() })).status, 201);

  const exp = await w.call('GET', '/me/export', { token: m.token });
  assert.equal(exp.status, 200);
  const data = (Buffer.isBuffer(exp.body) ? JSON.parse(exp.body.toString('utf8')) : exp.body).data;
  assert.equal(data.gym_document_signatures.length, 1);
  assert.equal(data.gym_document_signatures[0].document_title, 'Liability waiver');
  assert.match(data.gym_document_signatures[0].document_text, /Gym A/, 'the words they agreed to');
  assert.ok(data.gym_document_signatures[0].evidence_sha256);
  assert.equal(data.health_declarations.length, 1);
  assert.equal(data.health_declarations[0].details, SECRET, 'their own answers are theirs');

  const sigBefore = await w.db.q1('SELECT * FROM gym_document_signatures WHERE client_id = ?', [m.id]);
  assert.equal((await w.call('POST', '/me/delete-account', { token: m.token, body: { confirm: m.email } })).status, 200);
  const left = await w.db.tx((tx) => tx.q('SELECT id FROM health_declarations WHERE client_id = ?', [m.id]), { orgId: 'A' });
  assert.equal(left.length, 0, 'health answers are deleted with the account');
  // Signed waivers are the gym's legal evidence and are kept unchanged
  // (retention policy pending legal approval: docs/GYM_OPERATIONS.md §14).
  const sigAfter = await w.db.q1('SELECT * FROM gym_document_signatures WHERE client_id = ?', [m.id]);
  assert.ok(sigAfter, 'kept');
  assert.equal(sigAfter.evidence_sha256, sigBefore.evidence_sha256);
  assert.equal(evidenceIntact(sigAfter), true, 'and still verifies');
});

/* ─────────────── migration ─────────────── */

test('db-check requires the new columns', () => {
  const req = buildRequired();
  for (const c of ['source', 'recorded_by']) assert.ok(req.gym_document_signatures.includes(c), c);
  for (const c of ['attestation_version', 'attestation_text']) assert.ok(req.health_declarations.includes(c), c);
  assert.ok(req.gym_settings.includes('health_waiver_document_id'));
});

/** Recreate the two tables as a database made before this integration had them. */
const OLD_HEALTH = `CREATE TABLE health_declarations (
  id TEXT PRIMARY KEY, org_id TEXT NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  client_id TEXT NOT NULL REFERENCES clients(id) ON DELETE CASCADE, answers_json TEXT NOT NULL, details TEXT,
  flagged INTEGER NOT NULL DEFAULT 0, waiver_version TEXT NOT NULL, waiver_text TEXT NOT NULL, signed_name TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('MEMBER','DESK')), recorded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  ip TEXT, created_at TEXT NOT NULL)`;

async function seedLegacyRows(db) {
  const ts = '2026-02-01T00:00:00.000Z';
  await seedGym(db, 'A');
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES ('u1', 'A', 'm1@a.in', 'x', 'CLIENT', 'Member One', 1, ?)`, [ts]);
  await db.run(`INSERT INTO clients (id, user_id, org_id, created_at) VALUES ('c1', 'u1', 'A', ?)`, [ts]);
  await db.run(`INSERT INTO gym_documents (id, org_id, kind, title, status, requirement, current_version_id, created_at, updated_at) VALUES ('d1', 'A', 'WAIVER', 'W', 'ACTIVE', 'ALL_MEMBERS', 'v1', ?, ?)`, [ts, ts]);
  await db.run(`INSERT INTO gym_document_versions (id, org_id, document_id, version_number, format, body_text, content_sha256, status, created_at, updated_at, published_at) VALUES ('v1', 'A', 'd1', 1, 'TEXT', 'Body', ?, 'PUBLISHED', ?, ?, ?)`, [sha256('Body'), ts, ts, ts]);
  const sig = {
    id: 'sig1', org_id: 'A', document_id: 'd1', version_id: 'v1', version_number: 1, content_sha256: sha256('Body'), client_id: 'c1', user_id: 'u1',
    signer_name: 'Member One', signer_email: 'm1@a.in', consent_text: 'I agree', signature_image: null, signed_at: ts, ip: '1.2.3.4', user_agent: 'UA', expires_at: null,
  };
  const { source: _s, recordedBy: _r, ...original } = evidenceFromRow(sig);
  sig.evidence_sha256 = sha256(JSON.stringify(original)); // exactly as Person 3 computed it
  await db.run(`INSERT INTO gym_document_signatures (id, org_id, document_id, version_id, version_number, client_id, user_id, signer_name, signer_email,
      consent_text, content_sha256, signature_image, signed_at, ip, user_agent, expires_at, evidence_sha256, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'VALID')`,
  [sig.id, sig.org_id, sig.document_id, sig.version_id, sig.version_number, sig.client_id, sig.user_id, sig.signer_name, sig.signer_email,
    sig.consent_text, sig.content_sha256, sig.signature_image, sig.signed_at, sig.ip, sig.user_agent, sig.expires_at, sig.evidence_sha256]);
  await db.run(`INSERT INTO health_declarations (id, org_id, client_id, answers_json, details, flagged, waiver_version, waiver_text, signed_name, source, created_at)
    VALUES ('h1', 'A', 'c1', '{}', 'legacy details', 1, 'v1', 'Old waiver text', 'Member One', 'MEMBER', ?)`, [ts]);
}

async function checkMigrated(db, { cols }) {
  for (const [t, c] of [['gym_document_signatures', 'source'], ['gym_document_signatures', 'recorded_by'], ['health_declarations', 'attestation_version'],
    ['health_declarations', 'attestation_text'], ['gym_settings', 'health_waiver_document_id']]) {
    assert.ok((await cols(t)).includes(c), `${t}.${c} added`);
  }
  const sig = await db.q1(`SELECT * FROM gym_document_signatures WHERE id = 'sig1'`);
  assert.equal(sig.source, 'MEMBER', 'existing signatures read as member-signed');
  assert.equal(sig.recorded_by, null);
  assert.equal(evidenceIntact(sig), true, 'an existing signature still verifies after the migration');
  const h = await db.q1(`SELECT * FROM health_declarations WHERE id = 'h1'`);
  assert.deepEqual([h.waiver_version, h.waiver_text, h.details, Number(h.flagged)], ['v1', 'Old waiver text', 'legacy details', 1], 'the legacy declaration is untouched');
  // New-style rows can now be written (the legacy columns are optional).
  await db.run(`INSERT INTO health_declarations (id, org_id, client_id, answers_json, flagged, attestation_version, attestation_text, signed_name, source, created_at)
    VALUES ('h2', 'A', 'c1', '{}', 0, ?, 'words', 'Member One', 'MEMBER', '2026-03-01T00:00:00.000Z')`, [ATTESTATION_VERSION]);
  // The evidence guard covers the new columns.
  await assert.rejects(db.run(`UPDATE gym_document_signatures SET source = 'DESK' WHERE id = 'sig1'`));
  await assert.rejects(db.run(`UPDATE gym_document_signatures SET recorded_by = 'u1' WHERE id = 'sig1'`));
  await assert.rejects(db.run(`UPDATE gym_document_signatures SET signer_name = 'X' WHERE id = 'sig1'`), 'existing guard still in force');
  assert.equal(Number((await db.q1('SELECT COUNT(*) AS n FROM gym_document_signatures')).n), 1, 'no declaration became a signature');
}

test('migration (sqlite): an older database gains the columns, keeps every row, and stays verifiable; twice is safe', { skip: !!PG_URL && 'sqlite only' }, async () => {
  const db = await memDb();
  applyManagerPortalSqlite(db.raw);
  applyGymOperationsSqlite(db.raw);
  // Back to the shape before this integration.
  db.raw.exec('DROP TABLE health_declarations');
  db.raw.exec(OLD_HEALTH);
  for (const tr of db.raw.prepare(`SELECT name FROM sqlite_schema WHERE type = 'trigger' AND tbl_name = 'gym_document_signatures'`).all()) db.raw.exec(`DROP TRIGGER ${tr.name}`);
  db.raw.exec('ALTER TABLE gym_document_signatures DROP COLUMN recorded_by');
  db.raw.exec('ALTER TABLE gym_document_signatures DROP COLUMN source');
  await seedLegacyRows(db);
  for (let i = 0; i < 2; i += 1) {
    applyManagerPortalSqlite(db.raw);
    applyGymOperationsSqlite(db.raw);
  }
  const cols = async (t) => db.raw.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
  assert.equal(db.raw.prepare('PRAGMA table_info(health_declarations)').all().find((c) => c.name === 'waiver_version').notnull, 0);
  assert.equal(db.raw.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
  await checkMigrated(db, { cols });
});

test('migration (postgres): an older database gains the columns, keeps every row, and stays verifiable; twice is safe', { skip: !PG_URL && 'needs TEST_DATABASE_URL' }, async (t) => {
  const { db, admin } = await pgPoolDb({ t, max: 2 });
  const apply = async () => {
    await applyManagerPortalPg((s) => admin.query(s));
    await applyGymOperationsPg((s) => admin.query(s));
  };
  await apply();
  await admin.query('ALTER TABLE organizations ADD COLUMN IF NOT EXISTS is_demo INTEGER NOT NULL DEFAULT 0');
  // Back to the shape before this integration.
  await admin.query('ALTER TABLE health_declarations DROP COLUMN attestation_version, DROP COLUMN attestation_text');
  await admin.query('ALTER TABLE health_declarations ALTER COLUMN waiver_version SET NOT NULL, ALTER COLUMN waiver_text SET NOT NULL');
  await admin.query('ALTER TABLE gym_settings DROP COLUMN health_waiver_document_id');
  await admin.query('DROP TRIGGER IF EXISTS trg_gym_doc_sig_guard ON gym_document_signatures');
  await admin.query('ALTER TABLE gym_document_signatures DROP COLUMN source, DROP COLUMN recorded_by');
  // Seed in the gym's context (health_declarations is strict under RLS).
  const scoped = { ...db, run: (sql, p) => db.tx((tx) => tx.run(sql, p), { orgId: 'A' }), q1: (sql, p) => db.tx((tx) => tx.q1(sql, p), { orgId: 'A' }) };
  await seedLegacyRows(scoped);
  await apply();
  await apply();
  const cols = async (tbl) => (await admin.query(
    `SELECT column_name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1`, [tbl])).rows.map((r) => r.column_name);
  const nn = (await admin.query(`SELECT is_nullable FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = 'health_declarations' AND column_name = 'waiver_version'`)).rows[0];
  assert.equal(nn.is_nullable, 'YES');
  await checkMigrated(scoped, { cols });
});
