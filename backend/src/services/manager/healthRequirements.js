// ============================================================
// HEALTH DECLARATION + GYM DOCUMENTS: how the two meet (docs/GYM_OPERATIONS.md §14).
//
// The two stay separate modules. The health declaration (healthDeclaration.js,
// table health_declarations, strict RLS, health.view) holds health answers.
// Person 3's document system (services/documents/*) holds every versioned
// document and signature, including the gym's liability waiver. This file
// only joins them, and only by READING the document system:
//
//  * linkedWaiver -- which gym document is the waiver signed with the health
//    form (gym_settings.health_waiver_document_id). It must be an active,
//    published WAIVER of the same gym; anything else counts as "none".
//  * memberRequirements -- the ONE answer the member app asks to decide
//    whether to show the single "Before you train" sheet: the health form
//    (if the gym asks in the app and it is due), the linked waiver (if not
//    signed), and a count of any OTHER documents to sign, which the sheet
//    links to instead of opening more pop-ups.
//
// Nothing here changes booking, QR check-in or door eligibility: those read
// pendingGates() as before, and the health form never blocks anything.
// ============================================================
import { ServiceError } from '../../utils/serviceError.js';
import { memberDocuments } from '../documents/signatures.js';
import { latestDeclaration, declarationStatus } from './healthDeclaration.js';

/** The gym's settings row, read defensively (missing columns = defaults). */
async function healthSettings(q, orgId) {
  const row = await q.q1('SELECT health_form_in_app, health_waiver_document_id FROM gym_settings WHERE org_id = ?', [orgId]).catch(() => null);
  return { inApp: !!Number(row?.health_form_in_app), waiverDocumentId: row?.health_waiver_document_id || null };
}

/** Is this document usable as the health waiver? Returns the row or null. */
async function usableWaiver(q, orgId, documentId) {
  if (!documentId) return null;
  const d = await q.q1('SELECT id, title, kind, status, current_version_id FROM gym_documents WHERE id = ? AND org_id = ?', [documentId, orgId]);
  return d && d.kind === 'WAIVER' && d.status === 'ACTIVE' && d.current_version_id ? d : null;
}

/** The waiver linked to the health form, or null. */
export async function linkedWaiver(q, orgId) {
  const { waiverDocumentId } = await healthSettings(q, orgId);
  const d = await usableWaiver(q, orgId, waiverDocumentId);
  return d ? { id: d.id, title: d.title, versionId: d.current_version_id } : null;
}

/** Owner: link a waiver (or null to unlink). `tx` is scoped to the gym. */
export async function setLinkedWaiver(tx, orgId, documentId) {
  if (documentId !== null) {
    const d = await usableWaiver(tx, orgId, documentId);
    if (!d) throw new ServiceError(422, 'invalid_waiver', 'Choose an active, published waiver from your documents.');
  }
  const row = await tx.q1('SELECT org_id FROM gym_settings WHERE org_id = ?', [orgId]);
  if (row) await tx.run('UPDATE gym_settings SET health_waiver_document_id = ? WHERE org_id = ?', [documentId, orgId]);
  else await tx.run('INSERT INTO gym_settings (org_id, health_waiver_document_id) VALUES (?, ?)', [orgId, documentId]);
}

/** The settings the owner sees (no member data). */
export async function healthFormSettings(q, orgId) {
  const s = await healthSettings(q, orgId);
  return { healthFormInApp: s.inApp, healthWaiver: await linkedWaiver(q, orgId) };
}

/**
 * What a member still has to do before training, in one answer.
 *   health:  { asked, status }   asked = the gym asks in the app
 *   waiver:  { documentId, title, versionId, status } | null   (the linked waiver)
 *   otherDocuments: how many OTHER documents still need signing
 *   showSheet: true when the "Before you train" sheet has something to ask
 * No answers or flags: only what the sheet needs.
 */
export async function memberRequirements(q, { orgId, clientId, nowMs = Date.now() }) {
  const settings = await healthSettings(q, orgId);
  const [latest, waiverDoc, docs] = await Promise.all([
    latestDeclaration(q, orgId, clientId),
    usableWaiver(q, orgId, settings.waiverDocumentId),
    memberDocuments(q, { orgId, clientId }),
  ]);
  const healthStatus = declarationStatus(latest, nowMs);
  const waiverItem = waiverDoc ? docs.items.find((i) => i.document.id === waiverDoc.id) : null;
  const waiver = waiverItem
    ? { documentId: waiverDoc.id, title: waiverItem.document.title, versionId: waiverItem.currentVersion?.id || null, status: waiverItem.status }
    : null;
  const otherDocuments = docs.items.filter((i) => i.status !== 'SIGNED' && i.document.id !== waiver?.documentId).length;
  const healthDue = settings.inApp && healthStatus !== 'CURRENT';
  const waiverDue = settings.inApp && !!waiver && waiver.status !== 'SIGNED';
  return {
    health: { asked: settings.inApp, status: healthStatus },
    waiver,
    otherDocuments,
    showSheet: healthDue || waiverDue,
  };
}
