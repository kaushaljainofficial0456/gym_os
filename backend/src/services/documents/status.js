// ============================================================
// GYM DOCUMENTS -- the pure rules (no database, no I/O), so every surface
// (member app, Manager Portal, signature record, later the booking and
// check-in gates) derives a member's document status the same way.
//
// A member must accept a document when ALL of these hold:
//   * the document is ACTIVE and has a published version;
//   * it applies to them: requirement ALL_MEMBERS, or they have an ACTIVE
//     assignment (requirement ASSIGNED).
//
// Their status for it, from their VALID signature (at most one exists):
//   PENDING   no valid signature (never signed, or staff revoked it)
//   OUTDATED  signed, but a later version was published that requires
//             re-signing, or staff requested a renewal after they signed
//   EXPIRED   signed, but its expiry (signed_at + renewal_months, fixed at
//             signing) has passed
//   SIGNED    signed and still current
// Only SIGNED counts as accepted. Everything is derived at read time from
// stored rows, so nothing needs a scheduler to "expire" a signature.
// ============================================================
import crypto from 'node:crypto';

export const DOCUMENT_KINDS = ['WAIVER', 'CONTRACT', 'POLICY'];
export const REQUIREMENTS = ['ALL_MEMBERS', 'ASSIGNED'];
export const MEMBER_STATUSES = ['PENDING', 'OUTDATED', 'EXPIRED', 'SIGNED'];

export const KIND_LABEL = { WAIVER: 'Waiver', CONTRACT: 'Contract', POLICY: 'Policy' };

export const sha256 = (input) => crypto.createHash('sha256').update(input).digest('hex');

/** Text as stored and hashed: Unix line endings, no trailing whitespace at
 *  the very end. Applied before saving, so the stored text IS what was
 *  hashed and what the member read. */
export function normalizeBodyText(text) {
  return String(text ?? '').replace(/\r\n?/g, '\n').replace(/\s+$/, '');
}

/**
 * The exact sentence a member agrees to. Built by the server, shown to the
 * member before signing, and stored verbatim on the signature, so the
 * record proves which words were accepted. Deliberately claims nothing
 * about legal effect.
 */
export function consentText({ title, versionNumber, inPerson = false }) {
  return `I have read and agree to "${title}" (version ${versionNumber}). `
    + 'I understand that typing my name and selecting "Sign" records my electronic acceptance of this document.'
    + (inPerson ? ' I am signing in person on the gym\u2019s device, and I typed my own name.' : '');
}

/** signed_at + renewal_months, as an ISO timestamp; null when the document
 *  never lapses. Month arithmetic clamps to the end of shorter months
 *  (31 Jan + 1 month = 28/29 Feb), in UTC. */
export function computeExpiresAt(signedAtIso, renewalMonths) {
  const months = Number(renewalMonths);
  if (!renewalMonths || !Number.isInteger(months) || months < 1) return null;
  const d = new Date(signedAtIso);
  if (Number.isNaN(d.getTime())) return null;
  const day = d.getUTCDate();
  const out = new Date(d.getTime());
  out.setUTCDate(1);
  out.setUTCMonth(out.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(out.getUTCFullYear(), out.getUTCMonth() + 1, 0)).getUTCDate();
  out.setUTCDate(Math.min(day, lastDay));
  return out.toISOString();
}

/** The fields an evidence hash covers, in a fixed order. */
const EVIDENCE_FIELDS = [
  'id', 'orgId', 'documentId', 'versionId', 'versionNumber', 'contentSha256',
  'clientId', 'userId', 'signerName', 'signerEmail', 'consentText',
  'signatureImageSha256', 'signedAt', 'ip', 'userAgent', 'expiresAt',
];

/** Evidence fields from a stored signature row. */
export function evidenceFromRow(row) {
  return {
    id: row.id,
    orgId: row.org_id,
    documentId: row.document_id,
    versionId: row.version_id,
    versionNumber: Number(row.version_number),
    contentSha256: row.content_sha256,
    clientId: row.client_id,
    userId: row.user_id,
    signerName: row.signer_name,
    signerEmail: row.signer_email ?? null,
    consentText: row.consent_text,
    signatureImageSha256: row.signature_image ? sha256(row.signature_image) : null,
    signedAt: row.signed_at,
    ip: row.ip ?? null,
    userAgent: row.user_agent ?? null,
    expiresAt: row.expires_at ?? null,
    source: row.source || 'MEMBER',
    recordedBy: row.recorded_by ?? null,
  };
}

/** SHA-256 over the canonical JSON of the evidence (fixed key order). */
export function evidenceHash(evidence) {
  const canonical = {};
  for (const k of EVIDENCE_FIELDS) canonical[k] = evidence[k] ?? null;
  // A desk signature also proves where it was signed and who opened the
  // form. Member signatures hash exactly as they always have, so every
  // record made before desk signing existed still verifies.
  if (evidence.source === 'DESK') { canonical.source = 'DESK'; canonical.recordedBy = evidence.recordedBy ?? null; }
  return sha256(JSON.stringify(canonical));
}

/** Does a stored signature still hash to what was recorded at signing? */
export function evidenceIntact(row) {
  return evidenceHash(evidenceFromRow(row)) === row.evidence_sha256;
}

/**
 * The highest version number a member must have signed: the newest
 * published-or-superseded version that was published with
 * requires_resign = 1. A signature of an older version is OUTDATED.
 * @param {Array<{version_number:number, status:string, requires_resign:number}>} versions
 */
export function resignFloor(versions) {
  let floor = 0;
  for (const v of versions || []) {
    if ((v.status === 'PUBLISHED' || v.status === 'SUPERSEDED') && Number(v.requires_resign)) {
      floor = Math.max(floor, Number(v.version_number));
    }
  }
  return floor;
}

/** Does this document apply to this member right now? */
export function documentApplies(doc, { hasActiveAssignment }) {
  if (!doc || doc.status !== 'ACTIVE' || !doc.current_version_id) return false;
  return doc.requirement === 'ALL_MEMBERS' || !!hasActiveAssignment;
}

/**
 * One member's status for one document that applies to them.
 * @param {object} p
 *   signature        their VALID signature row, or null
 *   floor            resignFloor(...) of the document's versions
 *   latestRenewalAt  ISO time of the newest renewal request covering them, or null
 *   now              Date (default: now)
 * @returns {{ status: string, reason: string|null }}
 */
export function memberStatus({ signature, floor = 0, latestRenewalAt = null, now = new Date() }) {
  if (!signature) return { status: 'PENDING', reason: null };
  if (Number(signature.version_number) < Number(floor || 0)) return { status: 'OUTDATED', reason: 'new_version' };
  if (latestRenewalAt && String(latestRenewalAt) > String(signature.signed_at)) return { status: 'OUTDATED', reason: 'renewal_requested' };
  if (signature.expires_at && new Date(signature.expires_at).getTime() <= now.getTime()) return { status: 'EXPIRED', reason: 'expired' };
  return { status: 'SIGNED', reason: null };
}

/** Newest renewal request time per client for one document, given its
 *  renewal rows. Rows with client_id NULL cover everyone. */
export function renewalLookup(renewals) {
  let everyone = null;
  const perClient = new Map();
  for (const r of renewals || []) {
    if (r.client_id == null) { if (!everyone || r.requested_at > everyone) everyone = r.requested_at; continue; }
    const prev = perClient.get(r.client_id);
    if (!prev || r.requested_at > prev) perClient.set(r.client_id, r.requested_at);
  }
  return (clientId) => {
    const own = perClient.get(clientId) || null;
    if (!own) return everyone;
    if (!everyone) return own;
    return own > everyone ? own : everyone;
  };
}

/** Counts per status for a list of { status } items. */
export function statusCounts(items) {
  const out = { total: 0, SIGNED: 0, PENDING: 0, OUTDATED: 0, EXPIRED: 0 };
  for (const it of items || []) { out.total += 1; out[it.status] = (out[it.status] || 0) + 1; }
  return out;
}

/**
 * Status of every member a set of documents applies to, from rows already
 * loaded (the loaders in documents.js/signatures.js fetch them in a handful
 * of queries, whatever the number of members).
 *
 * @param {object} p
 *   docs         gym_documents rows
 *   versions     { document_id, version_number, status, requires_resign } rows
 *   memberIds    client ids in scope (ALL_MEMBERS documents apply to all of them)
 *   assignments  ACTIVE { document_id, client_id, due_on } rows
 *   signatures   VALID signature rows (without signature_image)
 *   renewals     { document_id, client_id, requested_at } rows
 *   today        the gym's day key (YYYY-MM-DD), for "overdue"
 *   now          Date
 * @returns {Map<string, { doc, floor, members: Array, counts }>}
 */
export function evaluateDocuments({ docs, versions = [], memberIds = [], assignments = [], signatures = [], renewals = [], today = null, now = new Date() }) {
  const versionsByDoc = new Map();
  for (const v of versions) { if (!versionsByDoc.has(v.document_id)) versionsByDoc.set(v.document_id, []); versionsByDoc.get(v.document_id).push(v); }
  const renewalsByDoc = new Map();
  for (const r of renewals) { if (!renewalsByDoc.has(r.document_id)) renewalsByDoc.set(r.document_id, []); renewalsByDoc.get(r.document_id).push(r); }
  const assignByDoc = new Map();
  for (const a of assignments) { if (!assignByDoc.has(a.document_id)) assignByDoc.set(a.document_id, new Map()); assignByDoc.get(a.document_id).set(a.client_id, a); }
  const sigByKey = new Map();
  for (const s of signatures) sigByKey.set(`${s.document_id}|${s.client_id}`, s);
  const memberSet = new Set(memberIds);

  const out = new Map();
  for (const doc of docs) {
    const floor = resignFloor(versionsByDoc.get(doc.id));
    const renewalAt = renewalLookup(renewalsByDoc.get(doc.id));
    const assigned = assignByDoc.get(doc.id) || new Map();
    const live = doc.status === 'ACTIVE' && !!doc.current_version_id;
    const targets = !live ? [] : doc.requirement === 'ALL_MEMBERS'
      ? [...memberSet]
      : [...assigned.keys()].filter((c) => memberSet.has(c));
    const members = targets.map((clientId) => {
      const signature = sigByKey.get(`${doc.id}|${clientId}`) || null;
      const s = memberStatus({ signature, floor, latestRenewalAt: renewalAt(clientId), now });
      const assignment = assigned.get(clientId) || null;
      const dueOn = assignment?.due_on || null;
      return { clientId, ...s, signature, dueOn, overdue: !!(dueOn && today && dueOn < today && s.status !== 'SIGNED') };
    });
    out.set(doc.id, { doc, floor, members, counts: statusCounts(members) });
  }
  return out;
}
