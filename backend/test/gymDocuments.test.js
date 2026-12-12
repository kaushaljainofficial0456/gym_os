// ============================================================
// GYM DOCUMENTS -- waivers, contracts and policies (routes/documents.js,
// services/documents/*, scripts/lib/gymOperationsSchema.js).
//
// Runs on in-memory SQLite by default; set TEST_DATABASE_URL to run the
// same tests on PostgreSQL (CI does), where the concurrency and row-level
// security tests at the bottom also run. Every route test builds its own
// database and two gyms (A and B), so cross-tenant checks always have a
// real neighbour to try to reach.
// ============================================================
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import jwt from 'jsonwebtoken';
import PDFDocument from 'pdfkit';
import { config } from '../src/config.js';
import { JWT_ALGORITHM } from '../src/auth.js';
import { memDb, pgPoolDb, PG_URL, schemaSql, rlsSql } from './helpers/followupsDb.js';
import { applyManagerPortalSqlite, applyManagerPortalPg } from '../scripts/lib/managerPortalSchema.js';
import {
  applyGymOperationsSqlite, applyGymOperationsPg, GYM_DOCUMENTS_ROLLBACK_SQLITE, GYM_DOCUMENTS_ROLLBACK_PG, GYM_DOCUMENT_TABLES,
} from '../scripts/lib/gymOperationsSchema.js';
import { buildRequired } from '../scripts/db-check.js';
import documentsRoutes, { documentUploadBodyParser } from '../src/routes/documents.js';
import {
  computeExpiresAt, memberStatus, resignFloor, renewalLookup, evidenceHash, evidenceFromRow, evidenceIntact,
  consentText, normalizeBodyText, sha256, evaluateDocuments,
} from '../src/services/documents/status.js';
import { checkSignatureImage, pendingGates, signDocument, memberContext } from '../src/services/documents/signatures.js';
import { parsePdfDataUrl, deleteObject, PDF_MAX_BYTES } from '../src/storage.js';
import { DEFAULT_MANAGER_PERMISSIONS, GRANTABLE } from '../src/services/manager/permissions.js';
import { resetDemoTenant } from '../src/services/demo/seed.js';
import { invalidateOrgKindCache } from '../src/services/orgKind.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..', '..');

/* ─────────────── fixtures: a real PDF and a real PNG ─────────────── */

async function tinyPdf(text = 'Waiver') {
  const doc = new PDFDocument({ size: 'A6' });
  const chunks = [];
  doc.on('data', (c) => chunks.push(c));
  const done = new Promise((r) => doc.on('end', () => r(Buffer.concat(chunks))));
  doc.text(text);
  doc.end();
  return done;
}
const pdfDataUrl = (buf) => `data:application/pdf;base64,${buf.toString('base64')}`;

function png(width = 60, height = 24) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'latin1'), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; ihdr[9] = 0; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0; // 8-bit greyscale
  const raw = Buffer.alloc((width + 1) * height, 0xff);
  for (let y = 0; y < height; y++) raw[y * (width + 1)] = 0; // filter byte per row
  const buf = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
  return `data:image/png;base64,${buf.toString('base64')}`;
}

/* ─────────────── unit: the rules ─────────────── */

test('expiry: calendar months from signing, clamped to month end, none without renewal', () => {
  assert.equal(computeExpiresAt('2026-01-15T10:00:00.000Z', 12), '2027-01-15T10:00:00.000Z');
  assert.equal(computeExpiresAt('2026-01-31T10:00:00.000Z', 1), '2026-02-28T10:00:00.000Z');
  assert.equal(computeExpiresAt('2028-01-31T10:00:00.000Z', 1), '2028-02-29T10:00:00.000Z');
  assert.equal(computeExpiresAt('2026-11-30T23:00:00.000Z', 3), '2027-02-28T23:00:00.000Z');
  assert.equal(computeExpiresAt('2026-01-15T10:00:00.000Z', null), null);
  assert.equal(computeExpiresAt('2026-01-15T10:00:00.000Z', 0), null);
  assert.equal(computeExpiresAt('not a date', 6), null);
});

test('member status: pending, signed, outdated (new version / renewal), expired', () => {
  const sig = { version_number: 2, signed_at: '2026-03-01T00:00:00.000Z', expires_at: '2027-03-01T00:00:00.000Z' };
  const at = new Date('2026-06-01T00:00:00Z');
  assert.deepEqual(memberStatus({ signature: null, now: at }), { status: 'PENDING', reason: null });
  assert.equal(memberStatus({ signature: sig, floor: 2, now: at }).status, 'SIGNED');
  assert.deepEqual(memberStatus({ signature: sig, floor: 3, now: at }), { status: 'OUTDATED', reason: 'new_version' });
  assert.deepEqual(memberStatus({ signature: sig, floor: 1, latestRenewalAt: '2026-04-01T00:00:00.000Z', now: at }), { status: 'OUTDATED', reason: 'renewal_requested' });
  assert.equal(memberStatus({ signature: sig, latestRenewalAt: '2026-02-01T00:00:00.000Z', now: at }).status, 'SIGNED', 'a renewal before signing is satisfied');
  assert.deepEqual(memberStatus({ signature: sig, now: new Date('2027-03-01T00:00:00Z') }), { status: 'EXPIRED', reason: 'expired' });
  assert.equal(memberStatus({ signature: { ...sig, expires_at: null }, now: new Date('2099-01-01') }).status, 'SIGNED');
});

test('re-sign floor: only versions published with requires_resign count; drafts never do', () => {
  assert.equal(resignFloor([]), 0);
  assert.equal(resignFloor([
    { version_number: 1, status: 'SUPERSEDED', requires_resign: 1 },
    { version_number: 2, status: 'SUPERSEDED', requires_resign: 0 },
    { version_number: 3, status: 'PUBLISHED', requires_resign: 0 },
    { version_number: 4, status: 'DRAFT', requires_resign: 1 },
  ]), 1);
  assert.equal(resignFloor([{ version_number: 5, status: 'PUBLISHED', requires_resign: 1 }]), 5);
  const look = renewalLookup([
    { client_id: null, requested_at: '2026-01-01' },
    { client_id: 'c1', requested_at: '2026-02-01' },
    { client_id: 'c2', requested_at: '2025-12-01' },
  ]);
  assert.equal(look('c1'), '2026-02-01');
  assert.equal(look('c2'), '2026-01-01', 'the everyone-request is newer');
  assert.equal(look('c3'), '2026-01-01');
  assert.equal(renewalLookup([])('c1'), null);
});

test('evidence hash: stable, and changes when any evidence field changes', () => {
  const row = {
    id: 's1', org_id: 'o', document_id: 'd', version_id: 'v', version_number: 1, content_sha256: 'h', client_id: 'c', user_id: 'u',
    signer_name: 'Riya Sharma', signer_email: 'r@x.in', consent_text: 'I agree', signature_image: null, signed_at: '2026-01-01T00:00:00.000Z',
    ip: '1.2.3.4', user_agent: 'UA', expires_at: null,
  };
  const h = evidenceHash(evidenceFromRow(row));
  assert.equal(h, evidenceHash(evidenceFromRow({ ...row })));
  assert.equal(evidenceIntact({ ...row, evidence_sha256: h }), true);
  for (const [k, v] of [['signer_name', 'Riya S'], ['consent_text', 'I agree.'], ['content_sha256', 'h2'], ['signed_at', '2026-01-02T00:00:00.000Z'], ['ip', '5.6.7.8'], ['signature_image', 'data:x']]) {
    assert.notEqual(evidenceHash(evidenceFromRow({ ...row, [k]: v })), h, `${k} is covered by the hash`);
  }
  assert.match(consentText({ title: 'Liability waiver', versionNumber: 3 }), /"Liability waiver" \(version 3\)/);
  assert.doesNotMatch(consentText({ title: 'X', versionNumber: 1 }), /legally binding|legal/i, 'no legal-validity claim');
  assert.equal(normalizeBodyText('a\r\nb\rc  \n\n'), 'a\nb\nc');
});

test('evaluate: ALL_MEMBERS vs ASSIGNED, archived and unpublished documents apply to no one', () => {
  const docs = [
    { id: 'all', status: 'ACTIVE', requirement: 'ALL_MEMBERS', current_version_id: 'v' },
    { id: 'asg', status: 'ACTIVE', requirement: 'ASSIGNED', current_version_id: 'v2' },
    { id: 'arc', status: 'ARCHIVED', requirement: 'ALL_MEMBERS', current_version_id: 'v3' },
    { id: 'draft', status: 'ACTIVE', requirement: 'ALL_MEMBERS', current_version_id: null },
  ];
  const ev = evaluateDocuments({
    docs, memberIds: ['c1', 'c2'], today: '2026-05-10',
    assignments: [{ document_id: 'asg', client_id: 'c2', due_on: '2026-05-01' }, { document_id: 'asg', client_id: 'stranger' }],
    signatures: [{ document_id: 'all', client_id: 'c1', version_number: 1, signed_at: '2026-01-01', expires_at: null }],
  });
  assert.deepEqual(ev.get('all').counts, { total: 2, SIGNED: 1, PENDING: 1, OUTDATED: 0, EXPIRED: 0 });
  assert.deepEqual(ev.get('asg').members.map((m) => [m.clientId, m.status, m.overdue]), [['c2', 'PENDING', true]], 'assigned members in scope only');
  assert.equal(ev.get('arc').counts.total, 0);
  assert.equal(ev.get('draft').counts.total, 0);
});

test('pdf uploads: only real PDFs, at most 3 MB', async () => {
  const ok = parsePdfDataUrl(pdfDataUrl(await tinyPdf()));
  assert.ok(ok.buf && !ok.error);
  assert.match(parsePdfDataUrl('data:image/png;base64,AAAA').error, /Only PDF/);
  assert.match(parsePdfDataUrl(pdfDataUrl(Buffer.from('<html>not a pdf</html>'))).error, /not a valid PDF/);
  assert.match(parsePdfDataUrl('data:application/pdf;base64,').error, /Only PDF|empty/);
  const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(PDF_MAX_BYTES)]);
  assert.match(parsePdfDataUrl(pdfDataUrl(big)).error, /larger than 3 MB/);
  assert.match(parsePdfDataUrl(42).error, /Choose a PDF/);
});

test('drawn signatures: PNG only, size and dimension checked', () => {
  assert.equal(checkSignatureImage(null), null);
  assert.equal(checkSignatureImage(''), null);
  assert.equal(checkSignatureImage(png()), png());
  assert.throws(() => checkSignatureImage('data:image/jpeg;base64,AAAA'), /could not be read/);
  assert.throws(() => checkSignatureImage(`data:image/png;base64,${Buffer.from('nope').toString('base64')}`), /could not be read/);
  assert.throws(() => checkSignatureImage(png(5000, 20)), /could not be read/);
  assert.throws(() => checkSignatureImage(`data:image/png;base64,${'A'.repeat(250_000)}`), /too large/);
});

test('permissions: managers can see documents by default, but not change them (least privilege)', () => {
  assert.ok(DEFAULT_MANAGER_PERMISSIONS.includes('documents.view'));
  assert.ok(!DEFAULT_MANAGER_PERMISSIONS.includes('documents.manage'));
  assert.ok(GRANTABLE.has('documents.manage'), 'the owner can grant it');
});

test('db-check knows the new tables, so a deploy against an unmigrated database fails the build', () => {
  const req = buildRequired();
  for (const t of GYM_DOCUMENT_TABLES) assert.ok(req[t]?.length > 3, t);
  assert.ok(req.gym_document_signatures.includes('evidence_sha256'));
});

/* ─────────────── schema: triggers, idempotency, rollback ─────────────── */

async function prepareDb(db) {
  if (db.driver === 'sqlite') {
    applyManagerPortalSqlite(db.raw);
    applyGymOperationsSqlite(db.raw);
    for (const ddl of [['notifications', `channel TEXT NOT NULL DEFAULT 'in_app'`], ['organizations', 'is_demo INTEGER NOT NULL DEFAULT 0']]) {
      try { db.raw.exec(`ALTER TABLE ${ddl[0]} ADD COLUMN ${ddl[1]}`); } catch { /* already there */ }
    }
  } else {
    await applyManagerPortalPg((s) => db.exec(s));
    await applyGymOperationsPg((s) => db.exec(s));
    await db.exec(`ALTER TABLE notifications ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'in_app'`);
    await db.exec('ALTER TABLE organizations ADD COLUMN IF NOT EXISTS is_demo INTEGER NOT NULL DEFAULT 0');
  }
}

const TS = '2026-01-01T00:00:00.000Z';
async function seedGym(db, org, { type = 'gym' } = {}) {
  await db.run(`INSERT INTO organizations (id, name, slug, type, created_at) VALUES (?, ?, ?, ?, ?)`, [org, `Gym ${org}`, `gym-${org.toLowerCase()}`, type, TS]);
  const user = (uid, role, name) => db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?, ?, ?, 'x', ?, ?, 1, ?)`,
    [uid, org, `${uid}@${org.toLowerCase()}.in`, role, name, TS]);
  await user(`owner_${org}`, 'GYM_OWNER', `Owner ${org}`);
  await user(`trainer_${org}`, 'TRAINER', `Trainer ${org}`);
  for (const [mid, perms] of [[`mgr_${org}`, null], [`mgrdocs_${org}`, JSON.stringify(['documents.view', 'documents.manage'])], [`mgrnone_${org}`, JSON.stringify(['members.view'])]]) {
    await user(mid, 'MANAGER', `Manager ${mid}`);
    await db.run(`INSERT INTO gym_memberships (id, user_id, org_id, role, status, joined_at, created_at, updated_at, permissions_json) VALUES (?, ?, ?, 'MANAGER', 'ACTIVE', ?, ?, ?, ?)`,
      [`gm_${mid}`, mid, org, TS, TS, TS, perms]);
  }
  for (const n of [1, 2, 3]) {
    await user(`m${n}_${org}`, 'CLIENT', `Member ${n} ${org}`);
    await db.run(`INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?, ?, ?, ?)`, [`c${n}_${org}`, `m${n}_${org}`, org, TS]);
  }
  // A deactivated member: never counted, never notified.
  await db.run(`INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES (?, ?, ?, 'x', 'CLIENT', 'Gone', 0, ?)`, [`gone_${org}`, org, `gone@${org.toLowerCase()}.in`, TS]);
  await db.run(`INSERT INTO clients (id, user_id, org_id, created_at) VALUES (?, ?, ?, ?)`, [`cgone_${org}`, `gone_${org}`, org, TS]);
}

async function seededDb() {
  const db = await memDb();
  await prepareDb(db);
  await seedGym(db, 'A');
  await seedGym(db, 'B');
  return db;
}

/** A published TEXT document + a signature, straight through SQL (for the trigger tests). */
async function rawSignedDoc(db) {
  await db.run(`INSERT INTO gym_documents (id, org_id, kind, title, status, requirement, created_at, updated_at) VALUES ('d1', 'A', 'WAIVER', 'W', 'ACTIVE', 'ALL_MEMBERS', ?, ?)`, [TS, TS]);
  await db.run(`INSERT INTO gym_document_versions (id, org_id, document_id, version_number, format, body_text, content_sha256, status, created_at, updated_at, published_by, published_at)
                VALUES ('v1', 'A', 'd1', 1, 'TEXT', 'Body', ?, 'PUBLISHED', ?, ?, 'owner_A', ?)`, [sha256('Body'), TS, TS, TS]);
  await db.run(`INSERT INTO gym_document_signatures (id, org_id, document_id, version_id, version_number, client_id, user_id, signer_name, consent_text, content_sha256, signed_at, evidence_sha256, status)
                VALUES ('s1', 'A', 'd1', 'v1', 1, 'c1_A', 'm1_A', 'Member One', 'I agree', ?, ?, 'e', 'VALID')`, [sha256('Body'), TS]);
}

test('triggers: published content and signature evidence cannot be changed; only VALID closes', async () => {
  const db = await seededDb();
  await rawSignedDoc(db);
  const refuses = async (sql, re) => assert.rejects(db.run(sql), re);
  await refuses(`UPDATE gym_document_versions SET body_text = 'Changed' WHERE id = 'v1'`, /published version cannot be changed/);
  await refuses(`UPDATE gym_document_versions SET content_sha256 = 'x' WHERE id = 'v1'`, /published version cannot be changed/);
  await refuses(`UPDATE gym_document_versions SET status = 'DRAFT' WHERE id = 'v1'`, /invalid status change/);
  await refuses(`UPDATE gym_document_signatures SET signer_name = 'Someone else' WHERE id = 's1'`, /signed evidence cannot be changed/);
  await refuses(`UPDATE gym_document_signatures SET signed_at = '2020-01-01' WHERE id = 's1'`, /signed evidence cannot be changed/);
  await refuses(`UPDATE gym_document_signatures SET status = 'VALID' WHERE id = 's1'`, /only a VALID signature/);
  // Allowed: closing a VALID signature; staff deletion setting published_by NULL.
  await db.run(`UPDATE gym_document_signatures SET status = 'REVOKED', revoked_at = ?, revoked_by = 'owner_A', revoke_reason = 'test' WHERE id = 's1'`, [TS]);
  await refuses(`UPDATE gym_document_signatures SET status = 'VALID' WHERE id = 's1'`, /only a VALID signature/);
  await refuses(`UPDATE gym_document_signatures SET revoke_reason = 'edited' WHERE id = 's1'`, /only a VALID signature/);
  await db.run(`UPDATE gym_document_versions SET published_by = NULL WHERE id = 'v1'`);
  await db.run(`UPDATE gym_document_versions SET status = 'SUPERSEDED' WHERE id = 'v1'`);
  // Deletes still cascade: removing the member, then the gym, works.
  await db.run(`DELETE FROM clients WHERE id = 'c1_A'`);
  assert.equal((await db.q1(`SELECT COUNT(*) AS n FROM gym_document_signatures`)).n * 1, 0);
  await db.run(`DELETE FROM organizations WHERE id = 'A'`);
  assert.equal((await db.q1(`SELECT COUNT(*) AS n FROM gym_documents`)).n * 1, 0);
});

test('migration: applying twice is a no-op; rollback removes only this feature; re-apply works', async () => {
  const db = await seededDb();
  await prepareDb(db); // second run
  await rawSignedDoc(db);
  if (db.driver === 'sqlite') {
    for (const s of GYM_DOCUMENTS_ROLLBACK_SQLITE) db.raw.exec(s);
    const left = db.raw.prepare(`SELECT name FROM sqlite_schema WHERE name LIKE 'gym_doc%' OR name LIKE 'trg_gym_doc%'`).all();
    assert.deepEqual(left, []);
    db.raw.exec(schemaSql);
    applyGymOperationsSqlite(db.raw);
  } else {
    for (const s of GYM_DOCUMENTS_ROLLBACK_PG) await db.exec(s);
    assert.equal((await db.q1(`SELECT COUNT(*) AS n FROM pg_tables WHERE schemaname = current_schema() AND tablename LIKE 'gym_doc%'`)).n * 1, 0);
    await db.exec(schemaSql);
    await applyGymOperationsPg((s) => db.exec(s));
  }
  // Everything else survived the rollback.
  assert.equal((await db.q1(`SELECT COUNT(*) AS n FROM clients`)).n * 1, 8);
  assert.equal((await db.q1(`SELECT COUNT(*) AS n FROM gym_documents`)).n * 1, 0);
  await rawSignedDoc(db);
  await assert.rejects(db.run(`UPDATE gym_document_signatures SET signer_name = 'x' WHERE id = 's1'`), /signed evidence/);
});

test('demo reset removes the demo gym\'s documents with everything else', async () => {
  const db = await seededDb();
  await db.run('UPDATE organizations SET is_demo = 1 WHERE id = ?', ['A']);
  await rawSignedDoc(db);
  await resetDemoTenant(db, 'A');
  assert.equal((await db.q1(`SELECT COUNT(*) AS n FROM gym_documents WHERE org_id = 'A'`)).n * 1, 0);
  assert.equal((await db.q1(`SELECT COUNT(*) AS n FROM gym_documents WHERE org_id = 'B'`)).n * 1, 0);
});

/* ─────────────── routes ─────────────── */

const tokenFor = (sub, role, org) => jwt.sign({ sub, role, org, name: 'Tester' }, config.jwtSecret, { algorithm: JWT_ALGORITHM, expiresIn: '1h' });
const T = {
  owner: (o) => tokenFor(`owner_${o}`, 'GYM_OWNER', o),
  trainer: (o) => tokenFor(`trainer_${o}`, 'TRAINER', o),
  manager: (o) => tokenFor(`mgr_${o}`, 'MANAGER', o),
  managerDocs: (o) => tokenFor(`mgrdocs_${o}`, 'MANAGER', o),
  managerNone: (o) => tokenFor(`mgrnone_${o}`, 'MANAGER', o),
  member: (o, n = 1) => tokenFor(`m${n}_${o}`, 'CLIENT', o),
};

async function world(t, { db: given } = {}) {
  const db = given || await seededDb();
  const app = express();
  app.set('db', db);
  app.use('/api/documents', documentUploadBodyParser);
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/documents', documentsRoutes(db));
  // eslint-disable-next-line no-unused-vars
  app.use((err, _req, res, _next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Request body too large' });
    res.status(500).json({ error: String(err?.message || err) });
  });
  const server = app.listen(0);
  await new Promise((r) => server.on('listening', r));
  t.after(() => new Promise((r) => server.close(r)));
  const base = `http://127.0.0.1:${server.address().port}/api/documents`;
  const call = async (method, p, { token, body, headers = {} } = {}) => {
    const res = await fetch(base + p, {
      method,
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : Buffer.from(await res.arrayBuffer());
    return { status: res.status, body: data, headers: res.headers };
  };
  return { db, call };
}

const WAIVER_TEXT = 'I understand that exercise carries a risk of injury.\n\nI will follow the gym rules and staff instructions.';
const textDoc = (over = {}) => ({
  kind: 'WAIVER', title: 'Liability waiver', description: 'Read before training', requirement: 'ALL_MEMBERS',
  content: { format: 'TEXT', bodyText: WAIVER_TEXT }, ...over,
});

async function createPublished(w, over = {}, token = T.owner('A')) {
  const res = await w.call('POST', '/', { token, body: textDoc({ publish: true, ...over }) });
  assert.equal(res.status, 201, JSON.stringify(res.body));
  return res.body;
}

async function sign(w, docId, { token = T.member('A'), name = 'Member One', image } = {}) {
  const view = await w.call('GET', `/mine/${docId}`, { token });
  assert.equal(view.status, 200, JSON.stringify(view.body));
  return w.call('POST', `/mine/${docId}/sign`, { token, body: { versionId: view.body.version.id, signerName: name, agree: true, ...(image ? { signatureImage: image } : {}) } });
}

test('owner: create a draft, edit it, publish it; published versions are frozen', async (t) => {
  const w = await world(t);
  const created = await w.call('POST', '/', { token: T.owner('A'), body: textDoc() });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const doc = created.body;
  assert.equal(doc.currentVersionId, null, 'a draft is not live');
  assert.equal(doc.versions.length, 1);
  const v1 = doc.versions[0];
  assert.equal(v1.status, 'DRAFT');
  assert.equal(v1.bodyText, WAIVER_TEXT);

  // Members see nothing until it is published.
  assert.equal((await w.call('GET', '/mine', { token: T.member('A') })).body.items.length, 0);

  const edited = await w.call('PATCH', `/versions/${v1.id}`, { token: T.owner('A'), body: { content: { format: 'TEXT', bodyText: `${WAIVER_TEXT}\r\nSigned copies are kept.  ` } } });
  assert.equal(edited.status, 200, JSON.stringify(edited.body));
  assert.equal(edited.body.bodyText, `${WAIVER_TEXT}\nSigned copies are kept.`, 'line endings and trailing space normalised');

  const pub = await w.call('POST', `/versions/${v1.id}/publish`, { token: T.owner('A'), body: {} });
  assert.equal(pub.status, 200, JSON.stringify(pub.body));
  assert.equal(pub.body.currentVersionId, v1.id);
  assert.equal(pub.body.versions[0].status, 'PUBLISHED');
  assert.equal(pub.body.versions[0].contentSha256, sha256(`${WAIVER_TEXT}\nSigned copies are kept.`));
  assert.deepEqual(pub.body.counts, { total: 3, SIGNED: 0, PENDING: 3, OUTDATED: 0, EXPIRED: 0 }, 'three active members; the deactivated one is not counted');

  assert.equal((await w.call('PATCH', `/versions/${v1.id}`, { token: T.owner('A'), body: { content: { format: 'TEXT', bodyText: 'x' } } })).status, 409);
  assert.equal((await w.call('DELETE', `/versions/${v1.id}`, { token: T.owner('A') })).status, 409);
  assert.equal((await w.call('POST', `/versions/${v1.id}/publish`, { token: T.owner('A'), body: {} })).status, 409);

  // One open draft at a time; a draft can be deleted once a published version exists.
  const v2 = await w.call('POST', `/${doc.id}/versions`, { token: T.owner('A'), body: { content: { format: 'TEXT', bodyText: 'Version two' } } });
  assert.equal(v2.status, 201);
  assert.equal(v2.body.versionNumber, 2);
  const dup = await w.call('POST', `/${doc.id}/versions`, { token: T.owner('A'), body: { content: { format: 'TEXT', bodyText: 'Version three' } } });
  assert.equal(dup.status, 409);
  assert.equal(dup.body.code, 'draft_exists');
  assert.equal((await w.call('DELETE', `/versions/${v2.body.id}`, { token: T.owner('A') })).status, 200);

  // Validation.
  assert.equal((await w.call('POST', '/', { token: T.owner('A'), body: textDoc({ title: '' }) })).status, 422);
  assert.equal((await w.call('POST', '/', { token: T.owner('A'), body: textDoc({ content: { format: 'TEXT', bodyText: '   ' } }) })).status, 422);
  assert.equal((await w.call('POST', '/', { token: T.owner('A'), body: textDoc({ kind: 'TERMS' }) })).status, 422);
  assert.equal((await w.call('POST', '/', { token: T.owner('A'), body: textDoc({ branchId: 'br_nope' }) })).body.code, 'invalid_branch');

  // Audit trail.
  const actions = (await w.db.q(`SELECT action FROM gym_audit_logs WHERE org_id = 'A' ORDER BY created_at, action`)).map((r) => r.action);
  for (const a of ['document.created', 'document.version_published', 'document.version_drafted', 'document.draft_deleted']) assert.ok(actions.includes(a), a);
});

test('member: sees what to sign, reads it, signs it once; the record is exact and verifiable', async (t) => {
  const w = await world(t);
  const doc = await createPublished(w, { renewalMonths: 12 });
  const list = await w.call('GET', '/mine', { token: T.member('A') });
  assert.equal(list.status, 200);
  assert.equal(list.body.enabled, true);
  assert.equal(list.body.needsAction, 1);
  assert.equal(list.body.items[0].status, 'PENDING');
  assert.equal(list.body.items[0].document.title, 'Liability waiver');
  assert.equal(list.body.items[0].document.requirement, undefined, 'staff-only settings are not sent to members');

  const view = await w.call('GET', `/mine/${doc.id}`, { token: T.member('A') });
  assert.equal(view.body.version.bodyText, WAIVER_TEXT);
  assert.match(view.body.consentText, /"Liability waiver" \(version 1\)/);

  // Refusals before anything is recorded.
  const bad = (body) => w.call('POST', `/mine/${doc.id}/sign`, { token: T.member('A'), body: { versionId: view.body.version.id, signerName: 'Member One', agree: true, ...body } });
  assert.equal((await bad({ agree: false })).status, 422);
  assert.equal((await bad({ signerName: ' ' })).body.code, 'name_required');
  assert.equal((await bad({ versionId: 'gdv_old' })).body.code, 'version_changed');
  assert.equal((await bad({ signatureImage: 'data:image/gif;base64,R0lGOD' })).body.code, 'invalid_signature_image');
  assert.equal((await w.db.q1('SELECT COUNT(*) AS n FROM gym_document_signatures')).n * 1, 0);

  const signed = await w.call('POST', `/mine/${doc.id}/sign`, {
    token: T.member('A'), headers: { 'user-agent': 'TestPhone/1.0' },
    body: { versionId: view.body.version.id, signerName: '  Member   One ', agree: true, signatureImage: png() },
  });
  assert.equal(signed.status, 201, JSON.stringify(signed.body));
  assert.equal(signed.body.status, 'SIGNED');
  assert.equal(signed.body.alreadySigned, false);
  const again = await sign(w, doc.id);
  assert.equal(again.status, 200);
  assert.equal(again.body.alreadySigned, true);
  assert.equal(again.body.signatureId, signed.body.signatureId, 'signing twice records once');

  const row = await w.db.q1('SELECT * FROM gym_document_signatures WHERE id = ?', [signed.body.signatureId]);
  assert.equal(row.signer_name, 'Member One');
  assert.equal(row.signer_email, 'm1_A@a.in');
  assert.equal(row.user_agent, 'TestPhone/1.0');
  assert.equal(row.content_sha256, sha256(WAIVER_TEXT));
  assert.equal(row.consent_text, view.body.consentText);
  assert.equal(row.expires_at, computeExpiresAt(row.signed_at, 12));
  assert.ok(evidenceIntact(row));
  assert.ok(row.signature_image.startsWith('data:image/png;base64,'));

  // Staff record, with integrity check, and both PDFs.
  const rec = await w.call('GET', `/signatures/${row.id}`, { token: T.owner('A') });
  assert.equal(rec.status, 200);
  assert.deepEqual(rec.body.integrity, { evidenceIntact: true, versionMatches: true });
  assert.equal(rec.body.member.name, 'Member 1 A');
  for (const [p, token] of [[`/signatures/${row.id}/record.pdf`, T.owner('A')], [`/mine/signatures/${row.id}/record.pdf`, T.member('A')]]) {
    const pdf = await w.call('GET', p, { token });
    assert.equal(pdf.status, 200, p);
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    assert.match(pdf.headers.get('cache-control'), /no-store/);
    assert.equal(pdf.body.subarray(0, 4).toString(), '%PDF');
  }
  // Another member cannot read this member's record.
  assert.equal((await w.call('GET', `/mine/signatures/${row.id}/record.pdf`, { token: T.member('A', 2) })).status, 404);

  const counts = (await w.call('GET', `/${doc.id}`, { token: T.owner('A') })).body.counts;
  assert.deepEqual(counts, { total: 3, SIGNED: 1, PENDING: 2, OUTDATED: 0, EXPIRED: 0 });
  const hist = (await w.call('GET', '/mine', { token: T.member('A') })).body.history;
  assert.equal(hist.length, 1);
  assert.equal(hist[0].documentTitle, 'Liability waiver');
  assert.ok((await w.db.q(`SELECT action FROM gym_audit_logs WHERE action = 'document.signed'`)).length === 1);
});

test('versions: a re-sign version makes members re-sign; a minor one does not; history is kept', async (t) => {
  const w = await world(t);
  const doc = await createPublished(w);
  const first = await sign(w, doc.id);
  const oldSig = first.body.signatureId;

  // Minor correction: still signed.
  const minor = await w.call('POST', `/${doc.id}/versions`, { token: T.owner('A'), body: { content: { format: 'TEXT', bodyText: `${WAIVER_TEXT} (typo fixed)` }, changeNote: 'Typo' } });
  await w.call('POST', `/versions/${minor.body.id}/publish`, { token: T.owner('A'), body: { requiresResign: false } });
  assert.equal((await w.call('GET', '/mine', { token: T.member('A') })).body.items[0].status, 'SIGNED');

  // Major change: outdated, until signed again.
  const major = await w.call('POST', `/${doc.id}/versions`, { token: T.owner('A'), body: { content: { format: 'TEXT', bodyText: 'New rules: towels required.' } } });
  const pub = await w.call('POST', `/versions/${major.body.id}/publish`, { token: T.owner('A'), body: { requiresResign: true, changeNote: 'New rules' } });
  assert.deepEqual(pub.body.versions.map((v) => [v.versionNumber, v.status]), [[3, 'PUBLISHED'], [2, 'SUPERSEDED'], [1, 'SUPERSEDED']]);
  const mine = (await w.call('GET', '/mine', { token: T.member('A') })).body.items[0];
  assert.equal(mine.status, 'OUTDATED');
  assert.equal(mine.reason, 'new_version');

  const resigned = await sign(w, doc.id);
  assert.equal(resigned.status, 201);
  const rows = await w.db.q('SELECT id, status, version_number, superseded_by_id FROM gym_document_signatures ORDER BY signed_at');
  assert.deepEqual(rows.map((r) => [r.status, r.version_number * 1]), [['SUPERSEDED', 1], ['VALID', 3]]);
  assert.equal(rows[0].id, oldSig);
  assert.equal(rows[0].superseded_by_id, resigned.body.signatureId);
  // The old record still reads, with the version-1 text it accepted.
  const oldRec = await w.call('GET', `/signatures/${oldSig}`, { token: T.owner('A') });
  assert.equal(oldRec.body.status, 'SUPERSEDED');
  assert.equal(oldRec.body.version.bodyText, WAIVER_TEXT);
  assert.equal(oldRec.body.integrity.evidenceIntact, true);
  // Notifications went to the members who need to act, with a link.
  const notes = await w.db.q(`SELECT user_id, type, data_json FROM notifications WHERE org_id = 'A' AND type = 'document_signature_needed'`);
  assert.ok(notes.length >= 3);
  assert.ok(!notes.some((n) => n.user_id === 'gone_A'), 'deactivated members are not notified');
  assert.equal(JSON.parse(notes[0].data_json).link, `/app/client/documents/${doc.id}`);
});

test('assigned documents: only assigned members see or sign them; assignment history is kept', async (t) => {
  const w = await world(t);
  const doc = await createPublished(w, { requirement: 'ASSIGNED', kind: 'CONTRACT', title: 'PT contract' });
  assert.equal((await w.call('GET', '/mine', { token: T.member('A') })).body.items.length, 0);
  assert.equal((await w.call('GET', `/mine/${doc.id}`, { token: T.member('A') })).status, 404);
  const view = await w.call('POST', `/mine/${doc.id}/sign`, { token: T.member('A'), body: { versionId: doc.currentVersionId, signerName: 'Member One', agree: true } });
  assert.equal(view.status, 404, 'cannot sign what does not apply to you');

  const asg = await w.call('POST', `/${doc.id}/assignments`, { token: T.owner('A'), body: { clientIds: ['c1_A', 'c2_A'], dueOn: '2026-01-02' } });
  assert.deepEqual(asg.body, { assigned: 2, alreadyAssigned: 0 });
  assert.deepEqual((await w.call('POST', `/${doc.id}/assignments`, { token: T.owner('A'), body: { clientIds: ['c1_A'] } })).body, { assigned: 0, alreadyAssigned: 1 });
  assert.equal((await w.call('POST', `/${doc.id}/assignments`, { token: T.owner('A'), body: { clientIds: ['c1_B'] } })).status, 404, 'another gym\'s member');

  const item = (await w.call('GET', '/mine', { token: T.member('A') })).body.items[0];
  assert.equal(item.status, 'PENDING');
  assert.equal(item.overdue, true);
  const members = await w.call('GET', `/${doc.id}/members`, { token: T.owner('A') });
  assert.equal(members.body.total, 2);
  assert.equal((await w.call('GET', `/${doc.id}/members?status=SIGNED`, { token: T.owner('A') })).body.items.length, 0);
  assert.equal((await w.call('GET', `/${doc.id}/members?q=member%202`, { token: T.owner('A') })).body.items[0].clientId, 'c2_A');
  assert.equal((await w.call('GET', `/${doc.id}/members?status=NOPE`, { token: T.owner('A') })).status, 422);

  assert.equal((await sign(w, doc.id)).status, 201);
  assert.equal((await w.call('DELETE', `/${doc.id}/assignments/c1_A`, { token: T.owner('A') })).status, 200);
  assert.equal((await w.call('DELETE', `/${doc.id}/assignments/c1_A`, { token: T.owner('A') })).status, 404);
  assert.equal((await w.call('GET', '/mine', { token: T.member('A') })).body.items.length, 0);
  assert.equal((await w.call('GET', '/mine', { token: T.member('A') })).body.history.length, 1, 'their signed copy stays');
  assert.equal((await w.db.q(`SELECT status FROM gym_document_assignments WHERE client_id = 'c1_A'`))[0].status, 'REMOVED');

  // ALL_MEMBERS documents are not assignable.
  const all = await createPublished(w, { title: 'House rules', kind: 'POLICY' });
  assert.equal((await w.call('POST', `/${all.id}/assignments`, { token: T.owner('A'), body: { clientIds: ['c1_A'] } })).body.code, 'applies_to_all');
});

test('renewal, expiry, revocation and archiving all send the member back to "needs signing"', async (t) => {
  const w = await world(t);
  const doc = await createPublished(w);
  await sign(w, doc.id);
  await sign(w, doc.id, { token: T.member('A', 2), name: 'Member Two' });

  // Renewal for one member only.
  const ren = await w.call('POST', `/${doc.id}/renewal-requests`, { token: T.owner('A'), body: { clientIds: ['c1_A'], note: 'Annual renewal' } });
  assert.deepEqual(ren.body, { requested: true, affected: 1 });
  assert.equal((await w.call('GET', '/mine', { token: T.member('A') })).body.items[0].reason, 'renewal_requested');
  assert.equal((await w.call('GET', '/mine', { token: T.member('A', 2) })).body.items[0].status, 'SIGNED');
  assert.equal((await sign(w, doc.id)).status, 201);
  assert.equal((await w.call('GET', '/mine', { token: T.member('A') })).body.items[0].status, 'SIGNED');

  // Expiry: a signature whose expiry has passed (recorded that way at signing).
  await w.db.run(`INSERT INTO gym_document_signatures (id, org_id, document_id, version_id, version_number, client_id, user_id, signer_name, consent_text, content_sha256, signed_at, expires_at, evidence_sha256, status)
                  VALUES ('s_old', 'A', ?, ?, 1, 'c3_A', 'm3_A', 'Member Three', 'I agree', ?, '2024-01-01T00:00:00.000Z', '2025-01-01T00:00:00.000Z', 'e', 'VALID')`,
  [doc.id, doc.currentVersionId, sha256(WAIVER_TEXT)]);
  assert.equal((await w.call('GET', '/mine', { token: T.member('A', 3) })).body.items[0].status, 'EXPIRED');
  const rec = await w.call('GET', '/signatures/s_old', { token: T.owner('A') });
  assert.equal(rec.body.integrity.evidenceIntact, false, 'a row whose hash does not match is flagged');

  // Revocation (reason required; only VALID; member notified).
  const sid = (await w.call('GET', '/mine', { token: T.member('A', 2) })).body.items[0].signature.id;
  assert.equal((await w.call('POST', `/signatures/${sid}/revoke`, { token: T.owner('A'), body: { reason: '' } })).status, 422);
  const rv = await w.call('POST', `/signatures/${sid}/revoke`, { token: T.owner('A'), body: { reason: 'Signed for a minor' } });
  assert.equal(rv.status, 200, JSON.stringify(rv.body));
  assert.equal(rv.body.status, 'REVOKED');
  assert.equal((await w.call('POST', `/signatures/${sid}/revoke`, { token: T.owner('A'), body: { reason: 'again' } })).status, 409);
  assert.equal((await w.call('GET', '/mine', { token: T.member('A', 2) })).body.items[0].status, 'PENDING');
  assert.ok(await w.db.q1(`SELECT id FROM notifications WHERE user_id = 'm2_A' AND type = 'document_signature_revoked'`));
  const pdf = await w.call('GET', `/mine/signatures/${sid}/record.pdf`, { token: T.member('A', 2) });
  assert.equal(pdf.body.subarray(0, 4).toString(), '%PDF', 'a revoked record still downloads');

  // Archive: no longer asked; records kept; restore brings it back.
  await w.call('POST', `/${doc.id}/archive`, { token: T.owner('A') });
  assert.equal((await w.call('GET', '/mine', { token: T.member('A', 2) })).body.items.length, 0);
  assert.equal((await w.call('GET', `/mine/${doc.id}`, { token: T.member('A', 2) })).status, 404);
  assert.equal((await w.call('POST', `/${doc.id}/versions`, { token: T.owner('A'), body: { content: { format: 'TEXT', bodyText: 'x' } } })).body.code, 'archived');
  await w.call('POST', `/${doc.id}/restore`, { token: T.owner('A') });
  assert.equal((await w.call('GET', '/mine', { token: T.member('A', 2) })).body.items.length, 1);
});

test('PDF documents: stored privately, served only through the documents routes', async (t) => {
  const w = await world(t);
  const bytes = await tinyPdf('Membership contract');
  const created = await w.call('POST', '/', { token: T.owner('A'), body: textDoc({ kind: 'CONTRACT', title: 'Contract', publish: true, content: { format: 'PDF', fileDataUrl: pdfDataUrl(bytes), fileName: 'contract <v1>.pdf' } }) });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  const v = created.body.versions[0];
  t.after(async () => { const row = await w.db.q1('SELECT file_key FROM gym_document_versions WHERE id = ?', [v.id]); await deleteObject(row?.file_key); });
  assert.equal(v.format, 'PDF');
  assert.equal(v.fileName, 'contract _v1_.pdf');
  assert.equal(v.contentSha256, sha256(bytes));
  const key = (await w.db.q1('SELECT file_key FROM gym_document_versions WHERE id = ?', [v.id])).file_key;
  assert.match(key, /^documents\/A\/gdf_[A-Za-z0-9]+\.pdf$/);

  const asMember = await w.call('GET', `/mine/${created.body.id}/file`, { token: T.member('A') });
  assert.equal(asMember.status, 200);
  assert.ok(asMember.body.equals(bytes), 'the member gets the exact bytes');
  assert.equal((await w.call('GET', `/versions/${v.id}/file`, { token: T.manager('A') })).status, 200, 'default manager can view');
  assert.equal((await w.call('GET', `/versions/${v.id}/file`, { token: T.owner('B') })).status, 404);
  assert.equal((await w.call('GET', `/mine/${created.body.id}/file`, { token: T.member('B') })).status, 404);

  const signed = await sign(w, created.body.id);
  assert.equal(signed.status, 201);
  const signedFile = await w.call('GET', `/mine/signatures/${signed.body.signatureId}/file`, { token: T.member('A') });
  assert.ok(signedFile.body.equals(bytes));
  assert.equal((await w.call('GET', `/signatures/${signed.body.signatureId}/record.pdf`, { token: T.owner('A') })).body.subarray(0, 4).toString(), '%PDF');

  // Not a PDF / too big.
  assert.equal((await w.call('POST', '/', { token: T.owner('A'), body: textDoc({ content: { format: 'PDF', fileDataUrl: pdfDataUrl(Buffer.from('hello')) } }) })).body.code, 'invalid_pdf');
  const big = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(PDF_MAX_BYTES + 10)]);
  const tooBig = await w.call('POST', '/', { token: T.owner('A'), body: textDoc({ content: { format: 'PDF', fileDataUrl: pdfDataUrl(big) } }) });
  assert.equal(tooBig.status, 422, 'a 3 MB+ PDF fits the upload body limit and is refused by the size check');
  // The bigger body limit applies to uploads only.
  const huge = await w.call('POST', `/mine/${created.body.id}/sign`, { token: T.member('A'), body: { versionId: 'x', signerName: 'x'.repeat(1_200_000), agree: true } });
  assert.equal(huge.status, 413);
});

test('permissions: owner and granted managers only; trainers and members never reach staff routes', async (t) => {
  const w = await world(t);
  const doc = await createPublished(w);
  const cases = [
    ['GET', '/', T.manager('A'), 200],
    ['GET', `/${doc.id}`, T.manager('A'), 200],
    ['GET', `/${doc.id}/members`, T.manager('A'), 200],
    ['POST', '/', T.manager('A'), 403, textDoc()],
    ['POST', `/${doc.id}/archive`, T.manager('A'), 403],
    ['POST', `/${doc.id}/assignments`, T.manager('A'), 403, { clientIds: ['c1_A'] }],
    ['POST', '/', T.managerDocs('A'), 201, textDoc({ title: 'By manager' })],
    ['GET', '/', T.managerNone('A'), 403],
    ['GET', '/', T.trainer('A'), 403],
    ['GET', '/', T.member('A'), 403],
    ['GET', `/clients/c1_A`, T.member('A'), 403],
    ['GET', '/mine', T.owner('A'), 403],
    ['GET', '/mine', T.manager('A'), 403],
  ];
  for (const [method, p, token, want, body] of cases) {
    const res = await w.call(method, p, { token, body });
    assert.equal(res.status, want, `${method} ${p} -> ${res.status} ${JSON.stringify(res.body)}`);
  }
  assert.equal((await w.call('GET', '/', { token: T.trainer('A') })).body.code, 'portal_forbidden');
  assert.equal((await w.call('GET', '/')).status, 401);
  const list = await w.call('GET', '/', { token: T.manager('A') });
  assert.equal(list.body.canManage, false);
  // A manager whose membership ended loses access on the next request.
  await w.db.run(`UPDATE gym_memberships SET status = 'CANCELLED' WHERE user_id = 'mgrdocs_A'`);
  assert.equal((await w.call('GET', '/', { token: T.managerDocs('A') })).status, 403);
  // Staff view of one member.
  const cd = await w.call('GET', '/clients/c1_A', { token: T.manager('A') });
  assert.equal(cd.status, 200);
  assert.equal(cd.body.items.length, 1, 'the manager\'s new document is still a draft, so it applies to no one yet');
  assert.equal((await w.call('GET', '/clients/c1_B', { token: T.manager('A') })).status, 404);
});

test('tenant isolation: another gym\'s ids are "not found" for every route', async (t) => {
  const w = await world(t);
  const doc = await createPublished(w);
  const signed = await sign(w, doc.id);
  const sid = signed.body.signatureId;
  const verId = doc.currentVersionId;
  const probes = [
    ['GET', `/${doc.id}`], ['PATCH', `/${doc.id}`, { title: 'Hijack' }], ['POST', `/${doc.id}/archive`], ['GET', `/${doc.id}/members`],
    ['POST', `/${doc.id}/versions`, { content: { format: 'TEXT', bodyText: 'x' } }], ['GET', `/versions/${verId}`],
    ['POST', `/versions/${verId}/publish`, {}], ['POST', `/${doc.id}/assignments`, { clientIds: ['c1_B'] }],
    ['POST', `/${doc.id}/renewal-requests`, {}], ['GET', `/signatures/${sid}`], ['GET', `/signatures/${sid}/record.pdf`],
    ['POST', `/signatures/${sid}/revoke`, { reason: 'Not yours' }], ['GET', '/clients/c1_A'],
  ];
  for (const [method, p, body] of probes) {
    const res = await w.call(method, p, { token: T.owner('B'), body });
    assert.equal(res.status, 404, `${method} ${p} -> ${res.status}`);
  }
  for (const p of [`/mine/${doc.id}`, `/mine/${doc.id}/file`, `/mine/signatures/${sid}/record.pdf`, `/mine/signatures/${sid}/file`]) {
    assert.equal((await w.call('GET', p, { token: T.member('B') })).status, 404, p);
  }
  assert.equal((await w.call('POST', `/mine/${doc.id}/sign`, { token: T.member('B'), body: { versionId: verId, signerName: 'Intruder', agree: true } })).status, 404);
  assert.equal((await w.call('GET', '/', { token: T.owner('B') })).body.documents.length, 0);
  const still = await w.db.q1('SELECT title, status FROM gym_documents WHERE id = ?', [doc.id]);
  assert.deepEqual({ ...still }, { title: 'Liability waiver', status: 'ACTIVE' });
});

test('independent members (no gym) get the feature switched off, not an error', async (t) => {
  const db = await seededDb();
  await seedGym(db, 'IND', { type: 'independent' });
  invalidateOrgKindCache('IND');
  const w = await world(t, { db });
  const res = await w.call('GET', '/mine', { token: T.member('IND') });
  assert.equal(res.status, 200);
  assert.deepEqual(res.body, { enabled: false, reason: 'no_gym', items: [], history: [], needsAction: 0 });
  assert.equal((await w.call('GET', '/mine/anything', { token: T.member('IND') })).status, 404);
});

test('gates for booking and check-in: only flagged, applicable, unsigned documents, by branch', async (t) => {
  const w = await world(t);
  const ts = new Date().toISOString();
  await w.db.run(`INSERT INTO branches (id, org_id, name, status, created_at, updated_at) VALUES ('br1', 'A', 'North', 'ACTIVE', ?, ?), ('br2', 'A', 'South', 'ACTIVE', ?, ?)`, [ts, ts, ts, ts]);
  const gym = await createPublished(w, { requiredForBooking: true, title: 'Gym-wide' });
  await createPublished(w, { requiredForBooking: true, title: 'North only', branchId: 'br1' });
  await createPublished(w, { requiredForCheckin: true, title: 'Check-in only' });
  await createPublished(w, { title: 'Informational' });
  const gates = (branchId, purpose) => pendingGates(w.db, { orgId: 'A', clientId: 'c1_A', branchId, purpose }).then((g) => g.map((x) => x.title).sort());
  assert.deepEqual(await gates('br1', 'BOOKING'), ['Gym-wide', 'North only']);
  assert.deepEqual(await gates('br2', 'BOOKING'), ['Gym-wide']);
  assert.deepEqual(await gates(null, 'CHECKIN'), ['Check-in only']);
  await sign(w, gym.id);
  assert.deepEqual(await gates('br2', 'BOOKING'), []);
  await assert.rejects(pendingGates(w.db, { orgId: 'A', clientId: 'c1_A', purpose: 'DOOR' }), /unknown purpose/);
});

/* ─────────────── /uploads never serves gym documents ─────────────── */

test('/uploads refuses documents/ keys even when a matching client id exists (real app)', async () => {
  const scratch = path.join(os.tmpdir(), `skos-docs-uploads-${process.pid}-${Date.now()}.db`).replace(/\\/g, '/');
  const R = ROOT.replace(/\\/g, '/');
  const script = `
    const fs = await import('node:fs');
    const jwt = (await import('file://${R}/backend/node_modules/jsonwebtoken/index.js')).default;
    const { buildApp } = await import('file://${R}/backend/src/index.js');
    const { getDb } = await import('file://${R}/backend/src/db.js');
    const { savePdf, deleteObject } = await import('file://${R}/backend/src/storage.js');
    const http = await import('node:http');
    const app = await buildApp();
    const db = await getDb();
    db.exec(fs.readFileSync('${R}/database/schema.sql', 'utf8'));
    const ts = new Date().toISOString();
    await db.run("INSERT INTO organizations (id, name, slug, created_at) VALUES ('ORGX', 'G', 'g', ?)", [ts]);
    await db.run("INSERT INTO users (id, org_id, email, password_hash, role, name, active, created_at) VALUES ('u1', 'ORGX', 'u@x.in', 'x', 'CLIENT', 'U', 1, ?)", [ts]);
    // A client whose id is literally "documents": without the explicit guard,
    // /uploads would treat it as the owner of every documents/... key.
    await db.run("INSERT INTO clients (id, user_id, org_id, created_at) VALUES ('documents', 'u1', 'ORGX', ?)", [ts]);
    const saved = await savePdf({ buf: Buffer.from('%PDF-1.4 test'), orgId: 'ORGX', fileId: 'probe' });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const token = jwt.sign({ sub: 'u1', role: 'CLIENT', org: 'ORGX' }, process.env.JWT_SECRET, { algorithm: 'HS256', expiresIn: '5m' });
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/uploads/' + saved.storageKey, { headers: { authorization: 'Bearer ' + token } });
    console.log('RESULT_JSON:' + JSON.stringify({ status: res.status, body: await res.text() }));
    await deleteObject(saved.storageKey);
    server.close();
  `;
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
    env: { PATH: process.env.PATH, NODE_ENV: 'development', JWT_SECRET: 'y'.repeat(32), SQLITE_PATH: scratch },
    encoding: 'utf8', timeout: 60_000,
  });
  for (const s of ['', '-wal', '-shm']) fs.rmSync(scratch + s, { force: true });
  const line = (r.stdout || '').split('\n').find((l) => l.startsWith('RESULT_JSON:'));
  assert.ok(line, `no result: ${r.stderr}`);
  const out = JSON.parse(line.slice('RESULT_JSON:'.length));
  assert.equal(out.status, 404);
  assert.doesNotMatch(out.body, /%PDF/);
});

/* ─────────────── PostgreSQL only: concurrency and RLS ─────────────── */

test('postgres: ten simultaneous taps on "Sign" record exactly one signature', { skip: !PG_URL && 'needs TEST_DATABASE_URL' }, async (t) => {
  const { db, admin } = await pgPoolDb({ t });
  await applyManagerPortalPg((s) => admin.query(s));
  await applyGymOperationsPg((s) => admin.query(s));
  await admin.query(`ALTER TABLE notifications ADD COLUMN IF NOT EXISTS channel TEXT NOT NULL DEFAULT 'in_app'`);
  await admin.query('ALTER TABLE organizations ADD COLUMN IF NOT EXISTS is_demo INTEGER NOT NULL DEFAULT 0');
  await seedGym(db, 'A');
  await db.run(`INSERT INTO gym_documents (id, org_id, kind, title, status, requirement, current_version_id, created_at, updated_at) VALUES ('d1', 'A', 'WAIVER', 'W', 'ACTIVE', 'ALL_MEMBERS', 'v1', ?, ?)`, [TS, TS]);
  await db.run(`INSERT INTO gym_document_versions (id, org_id, document_id, version_number, format, body_text, content_sha256, status, created_at, updated_at, published_at) VALUES ('v1', 'A', 'd1', 1, 'TEXT', 'Body', ?, 'PUBLISHED', ?, ?, ?)`, [sha256('Body'), TS, TS, TS]);
  const member = await memberContext(db, { orgId: 'A', userId: 'm1_A' });
  const orgTx = (fn) => db.tx(fn, { orgId: 'A' });
  const results = await Promise.all(Array.from({ length: 10 }, () => signDocument(db, orgTx, { orgId: 'A', member, documentId: 'd1', versionId: 'v1', signerName: 'Member One' })));
  const rows = await db.q(`SELECT id, status FROM gym_document_signatures WHERE client_id = 'c1_A'`);
  assert.equal(rows.length, 1);
  assert.equal(new Set(results.map((r) => r.signatureId)).size, 1);
  assert.equal(results.filter((r) => !r.alreadySigned).length, 1);
});

test('postgres: row-level security hides another gym\'s documents inside an org-scoped transaction', { skip: !PG_URL && 'needs TEST_DATABASE_URL' }, async (t) => {
  const { db, pool, schema } = await pgPoolDb({ t, max: 2 });
  assert.ok(rlsSql.includes("'gym_documents'"));
  for (const org of ['A', 'B']) {
    await db.run(`INSERT INTO organizations (id, name, slug, created_at) VALUES (?, ?, ?, ?)`, [org, org, `s-${org}`, TS]);
    await db.run(`INSERT INTO gym_documents (id, org_id, kind, title, status, requirement, created_at, updated_at) VALUES (?, ?, 'WAIVER', 'W', 'ACTIVE', 'ALL_MEMBERS', ?, ?)`, [`d_${org}`, org, TS, TS]);
  }
  // Superusers bypass RLS, so check as a plain role, the way production's
  // application role does (same technique as financialRls.test.js).
  const role = `gymdocs_${process.pid}_app`;
  await pool.query(`DROP ROLE IF EXISTS ${role}`).catch(() => {});
  await pool.query(`CREATE ROLE ${role} NOLOGIN NOBYPASSRLS`);
  try {
    await pool.query(`GRANT ${role} TO CURRENT_USER`);
    await pool.query(`GRANT USAGE ON SCHEMA ${schema} TO ${role}`);
    await pool.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA ${schema} TO ${role}`);
    const asApp = async (orgId, sql, params = []) => {
      const c = await pool.connect();
      try {
        await c.query('BEGIN');
        await c.query(`SET LOCAL ROLE ${role}`);
        await c.query(`SELECT set_config('app.org_id', $1, true)`, [orgId]);
        const out = await c.query(sql, params);
        await c.query('COMMIT');
        return out.rows;
      } catch (e) { await c.query('ROLLBACK').catch(() => {}); throw e; } finally { c.release(); }
    };
    assert.deepEqual((await asApp('A', 'SELECT id FROM gym_documents ORDER BY id')).map((r) => r.id), ['d_A']);
    assert.deepEqual(await asApp('A', `SELECT id FROM gym_documents WHERE id = 'd_B'`), []);
    await assert.rejects(asApp('A', `INSERT INTO gym_documents (id, org_id, kind, title, status, requirement, created_at, updated_at) VALUES ('x', 'B', 'WAIVER', 'W', 'ACTIVE', 'ALL_MEMBERS', $1, $1)`, [TS]), /row-level security/);
  } finally {
    await pool.query(`REVOKE ALL ON ALL TABLES IN SCHEMA ${schema} FROM ${role}`).catch(() => {});
    await pool.query(`REVOKE ALL ON SCHEMA ${schema} FROM ${role}`).catch(() => {});
    await pool.query(`DROP ROLE IF EXISTS ${role}`).catch(() => {});
  }
});
