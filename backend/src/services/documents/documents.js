// ============================================================
// GYM DOCUMENTS -- the staff side: documents, versions, assignments,
// renewal requests, and who has signed what.
//
// Every function takes `q` (the db, or a transaction from utils/orgTx.js)
// and the org id from the verified token; every query filters by that org,
// and every id from a request is re-read with the org filter before use, so
// another gym's ids answer "not found". Writes that change more than one
// row run inside one transaction (the caller passes the tx) and write
// their gym_audit_logs row in that same transaction.
//
// Integrity: a version is editable only while it is a DRAFT. Publishing
// freezes it (its content hash is recorded, and a database trigger refuses
// any later change -- scripts/lib/gymOperationsSchema.js). Nothing here
// ever updates or deletes a signature's evidence.
// ============================================================
import { id, now } from '../../ids.js';
import { audit } from '../manager/audit.js';
import { ServiceError } from '../../utils/serviceError.js';
import { parsePdfDataUrl, savePdf } from '../../storage.js';
import { evaluateDocuments, normalizeBodyText, sha256, statusCounts, KIND_LABEL } from './status.js';

/** Signature columns safe for lists (never the drawn image). */
export const SIG_LIST_COLS = `id, org_id, document_id, version_id, version_number, client_id, user_id, signer_name,
  signer_email, signed_at, expires_at, status, superseded_at, revoked_at, revoke_reason, source`;

export const MAX_TEXT_CHARS = 100_000;

const notFound = (what = 'Document') => new ServiceError(404, 'not_found', `${what} not found.`);

/* ─────────────── views ─────────────── */

export function documentOut(d, branchName = null) {
  return {
    id: d.id,
    kind: d.kind,
    kindLabel: KIND_LABEL[d.kind] || d.kind,
    title: d.title,
    description: d.description || '',
    status: d.status,
    requirement: d.requirement,
    requiredForBooking: !!Number(d.required_for_booking),
    requiredForCheckin: !!Number(d.required_for_checkin),
    renewalMonths: d.renewal_months == null ? null : Number(d.renewal_months),
    branchId: d.branch_id || null,
    branchName,
    currentVersionId: d.current_version_id || null,
    createdAt: d.created_at,
    updatedAt: d.updated_at,
  };
}

export function versionOut(v, { withBody = false } = {}) {
  return {
    id: v.id,
    documentId: v.document_id,
    versionNumber: Number(v.version_number),
    format: v.format,
    status: v.status,
    requiresResign: !!Number(v.requires_resign),
    changeNote: v.change_note || '',
    fileName: v.file_name || null,
    fileSize: v.file_size == null ? null : Number(v.file_size),
    contentSha256: v.content_sha256 || null,
    createdAt: v.created_at,
    updatedAt: v.updated_at,
    publishedAt: v.published_at || null,
    ...(withBody && v.format === 'TEXT' ? { bodyText: v.body_text || '' } : {}),
  };
}

export function signatureSummary(s) {
  if (!s) return null;
  return {
    id: s.id,
    versionId: s.version_id,
    versionNumber: Number(s.version_number),
    signerName: s.signer_name,
    signedAt: s.signed_at,
    expiresAt: s.expires_at || null,
    status: s.status,
    source: s.source || 'MEMBER',
  };
}

/* ─────────────── loaders ─────────────── */

export async function loadDocument(q, orgId, documentId) {
  const d = await q.q1('SELECT * FROM gym_documents WHERE id = ? AND org_id = ?', [documentId, orgId]);
  if (!d) throw notFound();
  return d;
}

export async function loadVersion(q, orgId, versionId) {
  const v = await q.q1('SELECT * FROM gym_document_versions WHERE id = ? AND org_id = ?', [versionId, orgId]);
  if (!v) throw notFound('Version');
  return v;
}

async function branchNames(q, orgId) {
  const rows = await q.q('SELECT id, name FROM branches WHERE org_id = ?', [orgId]).catch(() => []);
  return new Map(rows.map((b) => [b.id, b.name]));
}

async function assertBranch(q, orgId, branchId) {
  if (!branchId) return null;
  const b = await q.q1(`SELECT id FROM branches WHERE id = ? AND org_id = ? AND status = 'ACTIVE'`, [branchId, orgId]);
  if (!b) throw new ServiceError(422, 'invalid_branch', 'Choose one of your active branches, or the whole gym.');
  return branchId;
}

/** Client ids of this gym's members whose accounts are active. */
async function activeMemberIds(q, orgId) {
  const rows = await q.q(`SELECT c.id FROM clients c JOIN users u ON u.id = c.user_id WHERE c.org_id = ? AND u.active = 1`, [orgId]);
  return rows.map((r) => r.id);
}

/** Everything evaluateDocuments needs for the gym's documents. */
async function loadEvaluationRows(q, orgId, { documentId = null, clientId = null } = {}) {
  const docFilter = documentId ? ' AND document_id = ?' : '';
  const clientFilter = clientId ? ' AND client_id = ?' : '';
  const p = (...extra) => [orgId, ...(documentId ? [documentId] : []), ...extra];
  const [versions, assignments, signatures, renewals] = await Promise.all([
    q.q(`SELECT document_id, version_number, status, requires_resign FROM gym_document_versions
          WHERE org_id = ?${docFilter} AND status IN ('PUBLISHED','SUPERSEDED')`, p()),
    q.q(`SELECT document_id, client_id, due_on, assigned_at FROM gym_document_assignments
          WHERE org_id = ?${docFilter}${clientFilter} AND status = 'ACTIVE'`, p(...(clientId ? [clientId] : []))),
    q.q(`SELECT ${SIG_LIST_COLS} FROM gym_document_signatures
          WHERE org_id = ?${docFilter}${clientFilter} AND status = 'VALID'`, p(...(clientId ? [clientId] : []))),
    q.q(`SELECT document_id, client_id, requested_at FROM gym_document_renewals
          WHERE org_id = ?${docFilter}${clientId ? ' AND (client_id IS NULL OR client_id = ?)' : ''}`, p(...(clientId ? [clientId] : []))),
  ]);
  return { versions, assignments, signatures, renewals };
}

/* ─────────────── content (text or PDF) ─────────────── */

/**
 * Validate a version's content and, for a PDF, store its bytes. Runs
 * BEFORE the database transaction (storage is I/O); if the transaction
 * then fails, the caller removes the stored file.
 * @returns {{ format, bodyText, fileKey, fileName, fileSize, contentSha256 }}
 */
export async function prepareContent(orgId, input) {
  if (input.format === 'TEXT') {
    const bodyText = normalizeBodyText(input.bodyText);
    if (!bodyText.trim()) throw new ServiceError(422, 'empty_text', 'Write the document text before saving.');
    if (bodyText.length > MAX_TEXT_CHARS) throw new ServiceError(422, 'text_too_long', 'The document text is too long (100,000 characters at most).');
    return { format: 'TEXT', bodyText, fileKey: null, fileName: null, fileSize: null, contentSha256: sha256(bodyText) };
  }
  if (input.format === 'PDF') {
    const parsed = parsePdfDataUrl(input.fileDataUrl);
    if (parsed.error) throw new ServiceError(422, 'invalid_pdf', parsed.error);
    let saved;
    try {
      saved = await savePdf({ buf: parsed.buf, orgId, fileId: id('gdf') });
    } catch (e) {
      // The reason (e.g. STORAGE_DRIVER=local in production, missing S3
      // credentials) is for the operator's log, not the gym's screen.
      console.error('[documents] PDF storage failed:', e?.message || e);
      throw new ServiceError(503, 'storage_unavailable', 'PDF uploads are not available on this server right now. Text documents still work.');
    }
    const fileName = String(input.fileName || 'document.pdf').replace(/[^\w .()-]+/g, '_').slice(0, 120) || 'document.pdf';
    return { format: 'PDF', bodyText: null, fileKey: saved.storageKey, fileName, fileSize: saved.size, contentSha256: sha256(parsed.buf) };
  }
  throw new ServiceError(422, 'invalid_format', 'Choose text or a PDF file.');
}

/* ─────────────── documents ─────────────── */

/** Every document of the gym with its current version and signing counts. */
export async function listDocuments(q, orgId, { today = null } = {}) {
  const docs = await q.q('SELECT * FROM gym_documents WHERE org_id = ? ORDER BY status, created_at DESC', [orgId]);
  if (!docs.length) return [];
  const [memberIds, rows, branches, currents, drafts] = await Promise.all([
    activeMemberIds(q, orgId),
    loadEvaluationRows(q, orgId),
    branchNames(q, orgId),
    q.q(`SELECT id, document_id, version_number, format, published_at FROM gym_document_versions WHERE org_id = ? AND status = 'PUBLISHED'`, [orgId]),
    q.q(`SELECT document_id, version_number FROM gym_document_versions WHERE org_id = ? AND status = 'DRAFT'`, [orgId]),
  ]);
  const evaluated = evaluateDocuments({ docs, memberIds, today, ...rows });
  const currentBy = new Map(currents.map((v) => [v.document_id, v]));
  const draftBy = new Map(drafts.map((v) => [v.document_id, v]));
  return docs.map((d) => {
    const cur = currentBy.get(d.id);
    return {
      ...documentOut(d, branches.get(d.branch_id) || null),
      currentVersion: cur ? { id: cur.id, versionNumber: Number(cur.version_number), format: cur.format, publishedAt: cur.published_at } : null,
      draftVersionNumber: draftBy.get(d.id) ? Number(draftBy.get(d.id).version_number) : null,
      counts: evaluated.get(d.id).counts,
    };
  });
}

/** One document with all its versions (text included) and counts. */
export async function getDocument(q, orgId, documentId, { today = null } = {}) {
  const d = await loadDocument(q, orgId, documentId);
  const [versions, memberIds, rows, branches, assignedCount] = await Promise.all([
    q.q('SELECT * FROM gym_document_versions WHERE org_id = ? AND document_id = ? ORDER BY version_number DESC', [orgId, documentId]),
    activeMemberIds(q, orgId),
    loadEvaluationRows(q, orgId, { documentId }),
    branchNames(q, orgId),
    q.q1(`SELECT COUNT(*) AS n FROM gym_document_assignments WHERE org_id = ? AND document_id = ? AND status = 'ACTIVE'`, [orgId, documentId]),
  ]);
  const ev = evaluateDocuments({ docs: [d], memberIds, today, ...rows }).get(d.id);
  return {
    ...documentOut(d, branches.get(d.branch_id) || null),
    versions: versions.map((v) => versionOut(v, { withBody: true })),
    counts: ev.counts,
    assignedCount: Number(assignedCount?.n || 0),
  };
}

/**
 * Create a document and its first version (a draft, or published at once
 * when input.publish is true). `content` comes from prepareContent().
 */
export async function createDocument(tx, { orgId, actor, ip, input, content }) {
  const branchId = await assertBranch(tx, orgId, input.branchId || null);
  const ts = now();
  const docId = id('gdoc');
  const verId = id('gdv');
  await tx.run(
    `INSERT INTO gym_documents (id, org_id, kind, title, description, status, requirement, required_for_booking,
       required_for_checkin, renewal_months, branch_id, current_version_id, created_by, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
    [docId, orgId, input.kind, input.title.trim(), input.description?.trim() || null, input.requirement,
      input.requiredForBooking ? 1 : 0, input.requiredForCheckin ? 1 : 0, input.renewalMonths ?? null,
      branchId, actor.id, ts, ts]);
  await tx.run(
    `INSERT INTO gym_document_versions (id, org_id, document_id, version_number, format, body_text, file_key, file_name,
       file_size, content_sha256, status, requires_resign, change_note, created_by, created_at, updated_at)
     VALUES (?, ?, ?, 1, ?, ?, ?, ?, ?, ?, 'DRAFT', 1, NULL, ?, ?, ?)`,
    [verId, orgId, docId, content.format, content.bodyText, content.fileKey, content.fileName, content.fileSize,
      content.contentSha256, actor.id, ts, ts]);
  await audit(tx, { orgId, actor, action: 'document.created', entityType: 'gym_document', entityId: docId, after: { title: input.title, kind: input.kind, requirement: input.requirement }, ip });
  if (input.publish) await publishVersion(tx, { orgId, actor, ip, versionId: verId, requiresResign: true, changeNote: null });
  return { id: docId, versionId: verId };
}

const DOC_FIELDS = {
  kind: 'kind', title: 'title', description: 'description', requirement: 'requirement',
  requiredForBooking: 'required_for_booking', requiredForCheckin: 'required_for_checkin',
  renewalMonths: 'renewal_months', branchId: 'branch_id',
};

/** Edit a document's settings (not its text: that is a new version). */
export async function updateDocument(tx, { orgId, actor, ip, documentId, patch }) {
  const before = await loadDocument(tx, orgId, documentId);
  const sets = [];
  const params = [];
  for (const [k, col] of Object.entries(DOC_FIELDS)) {
    if (!(k in patch)) continue;
    let v = patch[k];
    if (k === 'branchId') v = await assertBranch(tx, orgId, v || null);
    if (k === 'title') v = String(v).trim();
    if (k === 'description') v = v ? String(v).trim() : null;
    if (k === 'requiredForBooking' || k === 'requiredForCheckin') v = v ? 1 : 0;
    if (k === 'renewalMonths') v = v ?? null;
    sets.push(`${col} = ?`);
    params.push(v);
  }
  if (!sets.length) return before;
  sets.push('updated_at = ?');
  params.push(now(), documentId, orgId);
  await tx.run(`UPDATE gym_documents SET ${sets.join(', ')} WHERE id = ? AND org_id = ?`, params);
  const after = await loadDocument(tx, orgId, documentId);
  await audit(tx, { orgId, actor, action: 'document.updated', entityType: 'gym_document', entityId: documentId, before: documentOut(before), after: documentOut(after), ip });
  return after;
}

/** Archive (members no longer asked to sign; records kept) or restore. */
export async function setDocumentStatus(tx, { orgId, actor, ip, documentId, status }) {
  const d = await loadDocument(tx, orgId, documentId);
  if (d.status === status) return d;
  await tx.run('UPDATE gym_documents SET status = ?, updated_at = ? WHERE id = ? AND org_id = ?', [status, now(), documentId, orgId]);
  await audit(tx, { orgId, actor, action: status === 'ARCHIVED' ? 'document.archived' : 'document.restored', entityType: 'gym_document', entityId: documentId, before: { status: d.status }, after: { status }, ip });
  return { ...d, status };
}

/* ─────────────── versions ─────────────── */

/** Start the next version as a draft. One open draft per document. */
export async function createDraft(tx, { orgId, actor, ip, documentId, content, changeNote }) {
  const d = await loadDocument(tx, orgId, documentId);
  if (d.status !== 'ACTIVE') throw new ServiceError(409, 'archived', 'Restore this document before adding a version.');
  const open = await tx.q1(`SELECT id FROM gym_document_versions WHERE org_id = ? AND document_id = ? AND status = 'DRAFT'`, [orgId, documentId]);
  if (open) throw new ServiceError(409, 'draft_exists', 'This document already has a draft. Edit or delete it first.', { draftId: open.id });
  const last = await tx.q1('SELECT MAX(version_number) AS n FROM gym_document_versions WHERE org_id = ? AND document_id = ?', [orgId, documentId]);
  const verId = id('gdv');
  const ts = now();
  try {
    await tx.run(
      `INSERT INTO gym_document_versions (id, org_id, document_id, version_number, format, body_text, file_key, file_name,
         file_size, content_sha256, status, requires_resign, change_note, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'DRAFT', 1, ?, ?, ?, ?)`,
      [verId, orgId, documentId, Number(last?.n || 0) + 1, content.format, content.bodyText, content.fileKey, content.fileName,
        content.fileSize, content.contentSha256, changeNote?.trim() || null, actor.id, ts, ts]);
  } catch (e) {
    if (isUniqueViolation(e)) throw new ServiceError(409, 'draft_exists', 'Someone else just started a draft of this document. Refresh to see it.');
    throw e;
  }
  await audit(tx, { orgId, actor, action: 'document.version_drafted', entityType: 'gym_document', entityId: documentId, after: { versionId: verId, versionNumber: Number(last?.n || 0) + 1 }, ip });
  return { id: verId };
}

/** Edit a draft. Returns the replaced file key (to delete after commit). */
export async function updateDraft(tx, { orgId, versionId, content, changeNote }) {
  const v = await loadVersion(tx, orgId, versionId);
  if (v.status !== 'DRAFT') throw new ServiceError(409, 'not_draft', 'Only a draft can be edited. Start a new version instead.');
  const sets = ['updated_at = ?'];
  const params = [now()];
  if (content) {
    sets.push('format = ?', 'body_text = ?', 'file_key = ?', 'file_name = ?', 'file_size = ?', 'content_sha256 = ?');
    params.push(content.format, content.bodyText, content.fileKey, content.fileName, content.fileSize, content.contentSha256);
  }
  if (changeNote !== undefined) { sets.push('change_note = ?'); params.push(changeNote?.trim() || null); }
  params.push(versionId, orgId);
  // status = 'DRAFT' in the WHERE: a publish that landed in between wins.
  const r = await tx.run(`UPDATE gym_document_versions SET ${sets.join(', ')} WHERE id = ? AND org_id = ? AND status = 'DRAFT'`, params);
  if (!r.changes) throw new ServiceError(409, 'not_draft', 'This draft was just published. Start a new version instead.');
  return { replacedFileKey: content && v.file_key && v.file_key !== content.fileKey ? v.file_key : null };
}

/** Delete a draft. Returns its file key (to delete after commit). */
export async function deleteDraft(tx, { orgId, actor, ip, versionId }) {
  const v = await loadVersion(tx, orgId, versionId);
  if (v.status !== 'DRAFT') throw new ServiceError(409, 'not_draft', 'Published versions are kept forever and cannot be deleted.');
  const published = await tx.q1(`SELECT id FROM gym_document_versions WHERE org_id = ? AND document_id = ? AND status <> 'DRAFT'`, [orgId, v.document_id]);
  if (!published) throw new ServiceError(409, 'only_version', 'This is the document\'s only version. Archive the document instead.');
  const r = await tx.run(`DELETE FROM gym_document_versions WHERE id = ? AND org_id = ? AND status = 'DRAFT'`, [versionId, orgId]);
  if (!r.changes) throw new ServiceError(409, 'not_draft', 'This draft was just published.');
  await audit(tx, { orgId, actor, action: 'document.draft_deleted', entityType: 'gym_document', entityId: v.document_id, before: { versionId, versionNumber: Number(v.version_number) }, ip });
  return { fileKey: v.file_key || null };
}

/**
 * Publish a draft: the previous published version becomes SUPERSEDED, the
 * draft becomes the one members sign, and its content hash is fixed.
 * requiresResign = true asks everyone who signed an earlier version to sign
 * again (their status becomes OUTDATED); false is a minor correction.
 * The first version always requires signing.
 */
export async function publishVersion(tx, { orgId, actor, ip, versionId, requiresResign, changeNote }) {
  const v = await loadVersion(tx, orgId, versionId);
  if (v.status !== 'DRAFT') throw new ServiceError(409, 'not_draft', 'This version is already published.');
  const d = await loadDocument(tx, orgId, v.document_id);
  if (d.status !== 'ACTIVE') throw new ServiceError(409, 'archived', 'Restore this document before publishing.');
  // Re-derive the hash from what is stored (text), so the recorded hash is
  // always of the exact content members will read. Text is normalised when
  // saved, so this is the hash of body_text exactly as stored.
  const contentSha256 = v.format === 'TEXT' ? sha256(String(v.body_text || '')) : v.content_sha256;
  if (!contentSha256 || (v.format === 'TEXT' && !String(v.body_text || '').trim()) || (v.format === 'PDF' && !v.file_key)) {
    throw new ServiceError(422, 'empty_version', 'This draft has no content to publish.');
  }
  const prior = await tx.q1(`SELECT id, version_number FROM gym_document_versions WHERE org_id = ? AND document_id = ? AND status = 'PUBLISHED'`, [orgId, d.id]);
  const resign = prior ? !!requiresResign : true;
  const ts = now();
  if (prior) {
    await tx.run(`UPDATE gym_document_versions SET status = 'SUPERSEDED', updated_at = ? WHERE id = ? AND org_id = ? AND status = 'PUBLISHED'`, [ts, prior.id, orgId]);
  }
  const r = await tx.run(
    `UPDATE gym_document_versions
        SET status = 'PUBLISHED', content_sha256 = ?, requires_resign = ?, change_note = COALESCE(?, change_note),
            published_by = ?, published_at = ?, updated_at = ?
      WHERE id = ? AND org_id = ? AND status = 'DRAFT'`,
    [contentSha256, resign ? 1 : 0, changeNote?.trim() || null, actor.id, ts, ts, versionId, orgId]);
  if (!r.changes) throw new ServiceError(409, 'not_draft', 'This version was just published by someone else.');
  await tx.run('UPDATE gym_documents SET current_version_id = ?, updated_at = ? WHERE id = ? AND org_id = ?', [versionId, ts, d.id, orgId]);
  await audit(tx, {
    orgId, actor, action: 'document.version_published', entityType: 'gym_document', entityId: d.id,
    before: prior ? { versionId: prior.id, versionNumber: Number(prior.version_number) } : null,
    after: { versionId, versionNumber: Number(v.version_number), requiresResign: resign, contentSha256 }, ip,
  });
  return { documentId: d.id, versionNumber: Number(v.version_number), requiresResign: resign, firstVersion: !prior };
}

/* ─────────────── assignments & renewals ─────────────── */

/** Re-read a list of client ids with the org filter; throws on any stranger. */
async function assertMembers(q, orgId, clientIds) {
  const ids = [...new Set(clientIds)];
  if (!ids.length) return [];
  const rows = await q.q(`SELECT c.id, c.user_id FROM clients c WHERE c.org_id = ? AND c.id IN (${ids.map(() => '?').join(', ')})`, [orgId, ...ids]);
  if (rows.length !== ids.length) throw new ServiceError(404, 'member_not_found', 'One or more members were not found at this gym.');
  return rows;
}

export async function assignMembers(tx, { orgId, actor, ip, documentId, clientIds, dueOn = null, note = null }) {
  const d = await loadDocument(tx, orgId, documentId);
  if (d.status !== 'ACTIVE') throw new ServiceError(409, 'archived', 'Restore this document before assigning it.');
  if (d.requirement !== 'ASSIGNED') throw new ServiceError(409, 'applies_to_all', 'This document already applies to every member.');
  const members = await assertMembers(tx, orgId, clientIds);
  const ts = now();
  let assigned = 0;
  const newlyAssigned = [];
  for (const m of members) {
    // ON CONFLICT DO NOTHING: the partial unique index (one ACTIVE
    // assignment per member) turns a repeat into a no-op on both engines.
    const r = await tx.run(
      `INSERT INTO gym_document_assignments (id, org_id, document_id, client_id, status, due_on, note, assigned_by, assigned_at)
       VALUES (?, ?, ?, ?, 'ACTIVE', ?, ?, ?, ?) ON CONFLICT DO NOTHING`,
      [id('gda'), orgId, documentId, m.id, dueOn, note?.trim() || null, actor.id, ts]);
    if (r.changes) { assigned += 1; newlyAssigned.push(m); }
  }
  if (assigned) {
    await audit(tx, { orgId, actor, action: 'document.assigned', entityType: 'gym_document', entityId: documentId, after: { clientIds: newlyAssigned.map((m) => m.id), dueOn }, ip });
  }
  return { assigned, alreadyAssigned: members.length - assigned, userIds: newlyAssigned.map((m) => m.user_id), live: !!d.current_version_id, title: d.title };
}

export async function removeAssignment(tx, { orgId, actor, ip, documentId, clientId }) {
  await loadDocument(tx, orgId, documentId);
  const r = await tx.run(
    `UPDATE gym_document_assignments SET status = 'REMOVED', removed_by = ?, removed_at = ?
      WHERE org_id = ? AND document_id = ? AND client_id = ? AND status = 'ACTIVE'`,
    [actor.id, now(), orgId, documentId, clientId]);
  if (!r.changes) throw new ServiceError(404, 'not_assigned', 'This member is not assigned this document.');
  await audit(tx, { orgId, actor, action: 'document.unassigned', entityType: 'gym_document', entityId: documentId, before: { clientId }, ip });
  return { removed: true };
}

/**
 * Ask members to accept the current version again. clientIds empty/absent
 * = everyone the document applies to. Returns the user ids to notify (the
 * members whose status this changed from SIGNED).
 */
export async function requestRenewal(tx, { orgId, actor, ip, documentId, clientIds = null, note = null }) {
  const d = await loadDocument(tx, orgId, documentId);
  if (d.status !== 'ACTIVE' || !d.current_version_id) throw new ServiceError(409, 'not_live', 'Publish this document before requesting renewals.');
  const targets = clientIds?.length ? await assertMembers(tx, orgId, clientIds) : null;
  // Who is SIGNED right now (before the request) -- they are the ones to tell.
  const memberIds = await activeMemberIds(tx, orgId);
  const before = evaluateDocuments({ docs: [d], memberIds, ...(await loadEvaluationRows(tx, orgId, { documentId })) }).get(d.id);
  const ts = now();
  if (targets) {
    for (const m of targets) {
      await tx.run(`INSERT INTO gym_document_renewals (id, org_id, document_id, client_id, note, requested_by, requested_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id('gdr'), orgId, documentId, m.id, note?.trim() || null, actor.id, ts]);
    }
  } else {
    await tx.run(`INSERT INTO gym_document_renewals (id, org_id, document_id, client_id, note, requested_by, requested_at) VALUES (?, ?, ?, NULL, ?, ?, ?)`,
      [id('gdr'), orgId, documentId, note?.trim() || null, actor.id, ts]);
  }
  const targetSet = targets ? new Set(targets.map((m) => m.id)) : null;
  const affected = before.members.filter((m) => m.status === 'SIGNED' && (!targetSet || targetSet.has(m.clientId))).map((m) => m.clientId);
  await audit(tx, { orgId, actor, action: 'document.renewal_requested', entityType: 'gym_document', entityId: documentId, after: { scope: targets ? targets.map((m) => m.id) : 'everyone', affected: affected.length, note }, ip });
  const users = affected.length
    ? await tx.q(`SELECT user_id FROM clients WHERE org_id = ? AND id IN (${affected.map(() => '?').join(', ')})`, [orgId, ...affected])
    : [];
  return { requested: true, affected: affected.length, userIds: users.map((u) => u.user_id), title: d.title };
}

/* ─────────────── who has signed ─────────────── */

/**
 * The members a document applies to, with their status. Filter by status
 * and/or a search over name, email and phone; paginated.
 */
export async function documentMembers(q, orgId, documentId, { status = null, search = '', limit = 50, offset = 0, today = null } = {}) {
  const d = await loadDocument(q, orgId, documentId);
  const [members, rows] = await Promise.all([
    q.q(`SELECT c.id, c.user_id, u.name, u.email, u.phone FROM clients c JOIN users u ON u.id = c.user_id
          WHERE c.org_id = ? AND u.active = 1`, [orgId]),
    loadEvaluationRows(q, orgId, { documentId }),
  ]);
  const byId = new Map(members.map((m) => [m.id, m]));
  const ev = evaluateDocuments({ docs: [d], memberIds: members.map((m) => m.id), today, ...rows }).get(d.id);
  let list = ev.members.map((m) => {
    const p = byId.get(m.clientId);
    return {
      clientId: m.clientId, name: p?.name || '', email: p?.email || '', phone: p?.phone || '',
      status: m.status, reason: m.reason, dueOn: m.dueOn, overdue: m.overdue, signature: signatureSummary(m.signature),
    };
  });
  const counts = statusCounts(list);
  if (status) list = list.filter((m) => m.status === status);
  const s = String(search || '').trim().toLowerCase();
  if (s) list = list.filter((m) => m.name.toLowerCase().includes(s) || m.email.toLowerCase().includes(s) || m.phone.includes(s));
  const order = { PENDING: 0, EXPIRED: 1, OUTDATED: 2, SIGNED: 3 };
  list.sort((a, b) => (order[a.status] - order[b.status]) || a.name.localeCompare(b.name));
  return { counts, total: list.length, items: list.slice(offset, offset + limit), document: documentOut(d) };
}

/**
 * One member's documents, for staff: what applies and its status, plus the
 * member's full signature history (including archived documents).
 */
export async function clientDocuments(q, orgId, clientId, { today = null } = {}) {
  const member = await q.q1('SELECT id FROM clients WHERE id = ? AND org_id = ?', [clientId, orgId]);
  if (!member) throw notFound('Member');
  const [docs, rows, history] = await Promise.all([
    q.q('SELECT * FROM gym_documents WHERE org_id = ?', [orgId]),
    loadEvaluationRows(q, orgId, { clientId }),
    signatureHistory(q, orgId, clientId),
  ]);
  const ev = evaluateDocuments({ docs, memberIds: [clientId], today, ...rows });
  const items = [];
  for (const d of docs) {
    const m = ev.get(d.id).members[0];
    if (!m) continue;
    items.push({ document: documentOut(d), status: m.status, reason: m.reason, dueOn: m.dueOn, overdue: m.overdue, signature: signatureSummary(m.signature) });
  }
  const order = { PENDING: 0, EXPIRED: 1, OUTDATED: 2, SIGNED: 3 };
  items.sort((a, b) => (order[a.status] - order[b.status]) || a.document.title.localeCompare(b.document.title));
  return { items, history, counts: statusCounts(items) };
}

/** Every signature a member ever made at this gym, newest first. */
export async function signatureHistory(q, orgId, clientId) {
  const rows = await q.q(
    `SELECT s.id, s.document_id, s.version_id, s.version_number, s.signer_name, s.signed_at, s.expires_at, s.status,
            s.revoked_at, s.revoke_reason, s.superseded_at, d.title, d.kind
       FROM gym_document_signatures s JOIN gym_documents d ON d.id = s.document_id
      WHERE s.org_id = ? AND s.client_id = ? ORDER BY s.signed_at DESC`, [orgId, clientId]);
  return rows.map((r) => ({
    ...signatureSummary(r),
    documentId: r.document_id,
    documentTitle: r.title,
    kind: r.kind,
    kindLabel: KIND_LABEL[r.kind] || r.kind,
    revokedAt: r.revoked_at || null,
    revokeReason: r.revoke_reason || null,
    supersededAt: r.superseded_at || null,
  }));
}

/** Members a document still needs a signature from (status not SIGNED),
 *  as user ids -- who to notify after a publish. */
export async function membersNeedingSignature(q, orgId, documentId) {
  const d = await loadDocument(q, orgId, documentId);
  const [members, rows] = await Promise.all([
    q.q(`SELECT c.id, c.user_id FROM clients c JOIN users u ON u.id = c.user_id WHERE c.org_id = ? AND u.active = 1`, [orgId]),
    loadEvaluationRows(q, orgId, { documentId }),
  ]);
  const ev = evaluateDocuments({ docs: [d], memberIds: members.map((m) => m.id), ...rows }).get(d.id);
  const userOf = new Map(members.map((m) => [m.id, m.user_id]));
  return { title: d.title, userIds: ev.members.filter((m) => m.status !== 'SIGNED').map((m) => userOf.get(m.clientId)) };
}

/** The gym's active branches, for the "which branch" picker. */
export const activeBranches = (q, orgId) => q.q(`SELECT id, name FROM branches WHERE org_id = ? AND status = 'ACTIVE' ORDER BY name`, [orgId]).catch(() => []);

export const isUniqueViolation = (e) => e?.code === '23505' || /UNIQUE constraint failed|duplicate key/i.test(String(e?.message || ''));
