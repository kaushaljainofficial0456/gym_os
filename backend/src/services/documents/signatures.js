// ============================================================
// GYM DOCUMENTS -- the member side (reading and signing) and signature
// records (viewing, revoking, gates for later features).
//
// What a signature records, and why (docs/GYM_OPERATIONS.md §5.3):
//   * the exact version (id + number) and its content hash, so the record
//     proves which text was accepted even after the document changes;
//   * the typed name, the account's email, the exact consent sentence;
//   * server time, IP and user agent -- never taken from the request body;
//   * an optional drawn signature;
//   * evidence_sha256 over all of the above, so any later change to the
//     row is detectable (and a database trigger refuses such changes).
// This is an electronic acceptance record, not a certified digital
// signature, and nothing in the product claims legal validity for it.
// ============================================================
import { id, now } from '../../ids.js';
import { audit } from '../manager/audit.js';
import { ServiceError } from '../../utils/serviceError.js';
import {
  consentText, computeExpiresAt, evaluateDocuments, evidenceFromRow, evidenceHash, evidenceIntact, sha256, KIND_LABEL,
} from './status.js';
import { documentOut, loadDocument, signatureHistory, signatureSummary, versionOut, isUniqueViolation, SIG_LIST_COLS } from './documents.js';

/** Drawn signatures: PNG only, size-capped (kept in the database). */
export const SIGNATURE_IMAGE_MAX_CHARS = 200_000;

/** The member (clients row) behind a signed-in CLIENT at this gym. */
export async function memberContext(q, { orgId, userId }) {
  return q.q1(
    `SELECT c.id, c.user_id, u.name, u.email FROM clients c JOIN users u ON u.id = c.user_id
      WHERE c.user_id = ? AND c.org_id = ?`, [userId, orgId]);
}

async function evaluationFor(q, orgId, clientId, docs) {
  const docIds = docs.map((d) => d.id);
  if (!docIds.length) return new Map();
  const ph = docIds.map(() => '?').join(', ');
  const [versions, assignments, signatures, renewals] = await Promise.all([
    q.q(`SELECT document_id, version_number, status, requires_resign FROM gym_document_versions
          WHERE org_id = ? AND document_id IN (${ph}) AND status IN ('PUBLISHED','SUPERSEDED')`, [orgId, ...docIds]),
    q.q(`SELECT document_id, client_id, due_on FROM gym_document_assignments
          WHERE org_id = ? AND client_id = ? AND status = 'ACTIVE'`, [orgId, clientId]),
    q.q(`SELECT ${SIG_LIST_COLS} FROM gym_document_signatures WHERE org_id = ? AND client_id = ? AND status = 'VALID'`, [orgId, clientId]),
    q.q(`SELECT document_id, client_id, requested_at FROM gym_document_renewals
          WHERE org_id = ? AND (client_id IS NULL OR client_id = ?)`, [orgId, clientId]),
  ]);
  return evaluateDocuments({ docs, versions, memberIds: [clientId], assignments, signatures, renewals });
}

/* ─────────────── member: what do I need to sign? ─────────────── */

/** The member's documents (what applies, with status) and their history. */
export async function memberDocuments(q, { orgId, clientId, today = null }) {
  const docs = await q.q(`SELECT * FROM gym_documents WHERE org_id = ? AND status = 'ACTIVE' AND current_version_id IS NOT NULL`, [orgId]);
  const [ev, history, versions] = await Promise.all([
    evaluationFor(q, orgId, clientId, docs),
    signatureHistory(q, orgId, clientId),
    docs.length
      ? q.q(`SELECT id, version_number, format, published_at FROM gym_document_versions WHERE org_id = ? AND id IN (${docs.map(() => '?').join(', ')})`,
        [orgId, ...docs.map((d) => d.current_version_id)])
      : [],
  ]);
  const vBy = new Map(versions.map((v) => [v.id, v]));
  const items = [];
  for (const d of docs) {
    const m = ev.get(d.id)?.members[0];
    if (!m) continue;
    const v = vBy.get(d.current_version_id);
    const overdue = !!(m.dueOn && today && m.dueOn < today && m.status !== 'SIGNED');
    items.push({
      document: memberDocumentOut(d),
      currentVersion: v ? { id: v.id, versionNumber: Number(v.version_number), format: v.format, publishedAt: v.published_at } : null,
      status: m.status, reason: m.reason, dueOn: m.dueOn, overdue, signature: signatureSummary(m.signature),
    });
  }
  const order = { PENDING: 0, EXPIRED: 1, OUTDATED: 2, SIGNED: 3 };
  items.sort((a, b) => (order[a.status] - order[b.status]) || a.document.title.localeCompare(b.document.title));
  return { items, history, needsAction: items.filter((i) => i.status !== 'SIGNED').length };
}

/** What a member sees of a document (no staff-only settings). */
function memberDocumentOut(d) {
  const o = documentOut(d);
  return { id: o.id, kind: o.kind, kindLabel: o.kindLabel, title: o.title, description: o.description, renewalMonths: o.renewalMonths };
}

/** One document for the member to read: the current version, the consent
 *  sentence they would agree to, and their status. 404 when it does not
 *  apply to them (another member's assigned document, an archived one). */
export async function memberDocument(q, { orgId, clientId, documentId, inPerson = false }) {
  const d = await q.q1(`SELECT * FROM gym_documents WHERE id = ? AND org_id = ? AND status = 'ACTIVE' AND current_version_id IS NOT NULL`, [documentId, orgId]);
  if (!d) throw new ServiceError(404, 'not_found', 'Document not found.');
  const m = (await evaluationFor(q, orgId, clientId, [d])).get(d.id)?.members[0];
  if (!m) throw new ServiceError(404, 'not_found', 'Document not found.');
  const v = await q.q1('SELECT * FROM gym_document_versions WHERE id = ? AND org_id = ?', [d.current_version_id, orgId]);
  return {
    document: memberDocumentOut(d),
    version: versionOut(v, { withBody: true }),
    consentText: consentText({ title: d.title, versionNumber: Number(v.version_number), inPerson }),
    status: m.status, reason: m.reason, dueOn: m.dueOn, signature: signatureSummary(m.signature),
  };
}

/* ─────────────── member: sign ─────────────── */

/** Validate an optional drawn signature. Returns the data URL or null. */
export function checkSignatureImage(dataUrl) {
  if (dataUrl == null || dataUrl === '') return null;
  if (typeof dataUrl !== 'string' || dataUrl.length > SIGNATURE_IMAGE_MAX_CHARS) {
    throw new ServiceError(422, 'invalid_signature_image', 'The drawn signature is too large. Clear it and draw again.');
  }
  const m = dataUrl.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
  const buf = m ? Buffer.from(m[1], 'base64') : null;
  if (!buf || buf.length < 24 || buf.readUInt32BE(0) !== 0x89504e47 || buf.readUInt32BE(12) !== 0x49484452) {
    throw new ServiceError(422, 'invalid_signature_image', 'The drawn signature could not be read. Clear it and draw again.');
  }
  const w = buf.readUInt32BE(16);
  const h = buf.readUInt32BE(20);
  if (w < 20 || h < 10 || w > 2400 || h > 1200) throw new ServiceError(422, 'invalid_signature_image', 'The drawn signature could not be read. Clear it and draw again.');
  return dataUrl;
}

/**
 * Record a member's acceptance of the CURRENT version of a document.
 *
 * Idempotent: signing a document you have already signed (and that is
 * still current) returns the existing signature. A re-sign (outdated or
 * expired) closes the old signature as SUPERSEDED and records a new one,
 * in one transaction. Two concurrent taps cannot both record: the partial
 * unique index allows one VALID signature per member and document, and the
 * loser returns the winner's signature.
 *
 * @param db       the database (this opens its own transaction)
 * @param orgTx    utils/orgTx.js#orgWrite bound to this org: (fn) => Promise
 */
export async function signDocument(db, orgTx, {
  orgId, member, documentId, versionId, signerName, signatureImage, ip, userAgent,
  // Desk signing (signInPerson below): the member signs on the gym's device.
  source = 'MEMBER', recordedBy = null, actor = null,
}) {
  const desk = source === 'DESK';
  const name = String(signerName || '').replace(/\s+/g, ' ').trim();
  if (name.length < 2) throw new ServiceError(422, 'name_required', 'Type your full name to sign.');
  if (name.length > 120) throw new ServiceError(422, 'name_too_long', 'That name is too long.');
  const image = checkSignatureImage(signatureImage);

  const attempt = () => orgTx(async (tx) => {
    const d = await tx.q1('SELECT * FROM gym_documents WHERE id = ? AND org_id = ?', [documentId, orgId]);
    if (!d || d.status !== 'ACTIVE' || !d.current_version_id) throw new ServiceError(404, 'not_found', 'This document is not available to sign.');
    if (d.current_version_id !== versionId) {
      throw new ServiceError(409, 'version_changed', 'This document was just updated. Please read the latest version before signing.', { currentVersionId: d.current_version_id });
    }
    const v = await tx.q1(`SELECT * FROM gym_document_versions WHERE id = ? AND org_id = ? AND status = 'PUBLISHED'`, [versionId, orgId]);
    if (!v) throw new ServiceError(409, 'version_changed', 'This document was just updated. Please read the latest version before signing.');
    const m = (await evaluationFor(tx, orgId, member.id, [d])).get(d.id)?.members[0];
    if (!m) throw new ServiceError(404, 'not_found', 'This document is not available to sign.');
    if (m.status === 'SIGNED') return { signatureId: m.signature.id, alreadySigned: true };

    const signedAt = now();
    const row = {
      id: id('gds'),
      org_id: orgId,
      document_id: d.id,
      version_id: v.id,
      version_number: Number(v.version_number),
      client_id: member.id,
      user_id: member.user_id,
      signer_name: name,
      signer_email: member.email || null,
      consent_text: consentText({ title: d.title, versionNumber: Number(v.version_number), inPerson: desk }),
      content_sha256: v.content_sha256,
      signature_image: image,
      signed_at: signedAt,
      ip: ip ? String(ip).slice(0, 64) : null,
      user_agent: userAgent ? String(userAgent).slice(0, 300) : null,
      expires_at: computeExpiresAt(signedAt, d.renewal_months),
      source: desk ? 'DESK' : 'MEMBER',
      recorded_by: desk ? recordedBy : null,
    };
    row.evidence_sha256 = evidenceHash(evidenceFromRow(row));

    if (m.signature) {
      // Close the previous acceptance first (the trigger allows exactly this).
      const closed = await tx.run(
        `UPDATE gym_document_signatures SET status = 'SUPERSEDED', superseded_at = ?, superseded_by_id = ?
          WHERE id = ? AND org_id = ? AND status = 'VALID'`, [signedAt, row.id, m.signature.id, orgId]);
      if (!closed.changes) throw new ServiceError(409, 'retry', 'Please try again.');
    }
    await tx.run(
      `INSERT INTO gym_document_signatures (id, org_id, document_id, version_id, version_number, client_id, user_id,
         signer_name, signer_email, consent_text, content_sha256, signature_image, signed_at, ip, user_agent,
         expires_at, evidence_sha256, status, source, recorded_by)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'VALID', ?, ?)`,
      [row.id, row.org_id, row.document_id, row.version_id, row.version_number, row.client_id, row.user_id,
        row.signer_name, row.signer_email, row.consent_text, row.content_sha256, row.signature_image, row.signed_at,
        row.ip, row.user_agent, row.expires_at, row.evidence_sha256, row.source, row.recorded_by]);
    await audit(tx, {
      orgId, actor: desk && actor ? actor : { id: member.user_id, role: 'CLIENT' }, action: 'document.signed', entityType: 'gym_document_signature', entityId: row.id,
      after: { documentId: d.id, versionNumber: row.version_number, clientId: member.id, replaced: m.signature?.id || null, ...(desk ? { source: 'DESK' } : {}) }, ip: row.ip,
    });
    return { signatureId: row.id, alreadySigned: false };
  });

  try {
    return await attempt();
  } catch (e) {
    // A concurrent tap won the race: the unique index refused our row.
    // Answer with the signature that did get recorded.
    if (!isUniqueViolation(e) && e?.code !== 'retry') throw e;
    const winner = await db.q1(`SELECT id FROM gym_document_signatures WHERE org_id = ? AND document_id = ? AND client_id = ? AND status = 'VALID'`, [orgId, documentId, member.id]);
    if (!winner) throw e;
    return { signatureId: winner.id, alreadySigned: true };
  }
}

/**
 * DESK SIGNING. The member signs a document in person on the gym's device:
 * they read it there and type their OWN name; staff only open the form
 * (memberPresent must be confirmed). Recorded with source = 'DESK' and the
 * staff account (recorded_by), both covered by the evidence hash. Refused
 * for an account the member deleted. Everything else -- current version
 * only, one VALID signature, renewal, the race on a double tap -- is
 * exactly signDocument's.
 */
export async function signInPerson(db, orgTx, { orgId, clientId, documentId, versionId, signerName, signatureImage, staff, ip, userAgent }) {
  const member = await orgTx((q) => q.q1(
    `SELECT c.id, c.user_id, u.name, u.email FROM clients c JOIN users u ON u.id = c.user_id WHERE c.id = ? AND c.org_id = ?`,
    [clientId, orgId]));
  if (!member) throw new ServiceError(404, 'member_not_found', 'Member not found.');
  if (/^deleted-.+@deleted\.invalid$/i.test(String(member.email || ''))) {
    throw new ServiceError(409, 'account_deleted', 'This member deleted their Barbell account.');
  }
  return signDocument(db, orgTx, {
    orgId, member, documentId, versionId, signerName, signatureImage, ip, userAgent,
    source: 'DESK', recordedBy: staff.id, actor: staff,
  });
}

/* ─────────────── signature records ─────────────── */

/** A full signature row (with evidence), scoped to the org -- and to one
 *  member when clientId is given (a member reading their own). */
export async function loadSignature(q, orgId, signatureId, { clientId = null } = {}) {
  const s = await q.q1(
    `SELECT * FROM gym_document_signatures WHERE id = ? AND org_id = ?${clientId ? ' AND client_id = ?' : ''}`,
    clientId ? [signatureId, orgId, clientId] : [signatureId, orgId]);
  if (!s) throw new ServiceError(404, 'not_found', 'Signature record not found.');
  return s;
}

/**
 * Everything the record screen and the record PDF show, re-verified:
 * the evidence hash is recomputed and the version's content hash compared.
 */
export async function signatureRecord(q, orgId, signatureId, { clientId = null } = {}) {
  const s = await loadSignature(q, orgId, signatureId, { clientId });
  const [d, v, member, gym] = await Promise.all([
    loadDocument(q, orgId, s.document_id),
    q.q1('SELECT * FROM gym_document_versions WHERE id = ? AND org_id = ?', [s.version_id, orgId]),
    q.q1(`SELECT c.id, u.name, u.email, u.phone FROM clients c JOIN users u ON u.id = c.user_id WHERE c.id = ? AND c.org_id = ?`, [s.client_id, orgId]),
    q.q1('SELECT name FROM organizations WHERE id = ?', [orgId]),
  ]);
  const versionHashNow = v?.format === 'TEXT' ? sha256(String(v.body_text || '')) : v?.content_sha256;
  return {
    id: s.id,
    status: s.status,
    gymName: gym?.name || 'Gym',
    document: { id: d.id, title: d.title, kind: d.kind, kindLabel: KIND_LABEL[d.kind] || d.kind },
    version: v ? versionOut(v, { withBody: true }) : null,
    member: { id: s.client_id, name: member?.name || '', email: member?.email || '', phone: member?.phone || '' },
    signerName: s.signer_name,
    signerEmail: s.signer_email || null,
    source: s.source || 'MEMBER',
    consentText: s.consent_text,
    contentSha256: s.content_sha256,
    signatureImage: s.signature_image || null,
    signedAt: s.signed_at,
    ip: s.ip || null,
    userAgent: s.user_agent || null,
    expiresAt: s.expires_at || null,
    evidenceSha256: s.evidence_sha256,
    supersededAt: s.superseded_at || null,
    revokedAt: s.revoked_at || null,
    revokeReason: s.revoke_reason || null,
    integrity: {
      evidenceIntact: evidenceIntact(s),
      versionMatches: !!v && versionHashNow === s.content_sha256 && v.content_sha256 === s.content_sha256,
    },
  };
}

/** The version a member signed (to download its original PDF). */
export async function memberSignedVersion(q, { orgId, clientId, signatureId }) {
  const s = await loadSignature(q, orgId, signatureId, { clientId });
  const v = await q.q1('SELECT * FROM gym_document_versions WHERE id = ? AND org_id = ?', [s.version_id, orgId]);
  if (!v) throw new ServiceError(404, 'not_found', 'Version not found.');
  return v;
}

/** Staff revoke a VALID signature (the member must sign again). */
export async function revokeSignature(tx, { orgId, actor, ip, signatureId, reason }) {
  const s = await loadSignature(tx, orgId, signatureId);
  if (s.status !== 'VALID') throw new ServiceError(409, 'not_valid', 'Only a current signature can be revoked.');
  const r = await tx.run(
    `UPDATE gym_document_signatures SET status = 'REVOKED', revoked_at = ?, revoked_by = ?, revoke_reason = ?
      WHERE id = ? AND org_id = ? AND status = 'VALID'`, [now(), actor.id, reason.trim(), signatureId, orgId]);
  if (!r.changes) throw new ServiceError(409, 'not_valid', 'This signature was just changed. Refresh and try again.');
  await audit(tx, { orgId, actor, action: 'document.signature_revoked', entityType: 'gym_document_signature', entityId: signatureId, before: { status: 'VALID' }, after: { status: 'REVOKED', reason: reason.trim() }, ip });
  const d = await loadDocument(tx, orgId, s.document_id);
  return { userId: s.user_id, title: d.title, documentId: d.id };
}

/* ─────────────── gates (for class booking and QR check-in) ─────────────── */

/**
 * Documents a member must still accept before `purpose` ('BOOKING' |
 * 'CHECKIN') at `branchId`: active, published, applying to them, flagged
 * required for that purpose, for the whole gym or that branch -- and not
 * SIGNED. Read-only; used by the eligibility service in later features.
 * @returns {Promise<Array<{ documentId, title, status }>>}
 */
export async function pendingGates(q, { orgId, clientId, branchId = null, purpose }) {
  const col = purpose === 'BOOKING' ? 'required_for_booking' : purpose === 'CHECKIN' ? 'required_for_checkin' : null;
  if (!col) throw new Error(`pendingGates: unknown purpose ${purpose}`);
  const docs = await q.q(
    `SELECT * FROM gym_documents WHERE org_id = ? AND status = 'ACTIVE' AND current_version_id IS NOT NULL AND ${col} = 1
       AND (branch_id IS NULL${branchId ? ' OR branch_id = ?' : ''})`, branchId ? [orgId, branchId] : [orgId]);
  if (!docs.length) return [];
  const ev = await evaluationFor(q, orgId, clientId, docs);
  const out = [];
  for (const d of docs) {
    const m = ev.get(d.id)?.members[0];
    if (m && m.status !== 'SIGNED') out.push({ documentId: d.id, title: d.title, status: m.status });
  }
  return out;
}
