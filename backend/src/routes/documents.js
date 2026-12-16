// ============================================================
// GYM DOCUMENTS -- /api/documents (docs/GYM_OPERATIONS.md §5.3).
//
// Waivers, contracts and policies a gym asks its members to accept.
// Separate from the platform's own terms (/api/auth/terms/*).
//
//   /api/documents/mine/*   the signed-in MEMBER (role CLIENT): what they
//                           must sign, reading, signing, their records
//   /api/documents/*        the gym's STAFF: the owner always; a manager
//                           with documents.view (read) / documents.manage
//                           (write) -- the Manager Portal's own gate and
//                           permission set (permissions.js#requirePortalAccess)
//
// Thin on purpose: validation lives in validation/documents.js, every rule
// in services/documents/*. The org always comes from the verified token.
// On PostgreSQL every read and write runs in db.tx() with app.org_id set
// (utils/orgTx.js), so row-level security backs up each query's own org
// filter. Files are served ONLY from here (never /uploads), after the
// caller's gym and permission are checked.
// ============================================================
import express, { Router } from 'express';
import { requireAuth, requireRole, orgScope } from '../auth.js';
import { requirePortalAccess, requirePortalPermission } from '../permissions.js';
import { validate } from '../validate.js';
import { rateLimit } from '../rateLimit.js';
import { dayKey } from '../utils/time.js';
import { orgRead, orgWrite } from '../utils/orgTx.js';
import { ServiceError, serviceErrorHandler } from '../utils/serviceError.js';
import { isIndependentOrg } from '../services/orgKind.js';
import { notify, notifyMany } from '../services/enterprise/notifications.js';
import { deleteObject, readObjectBuffer } from '../storage.js';
import * as V from '../validation/documents.js';
import {
  activeBranches, assignMembers, clientDocuments, createDocument, createDraft, deleteDraft, documentMembers, getDocument,
  listDocuments, loadDocument, loadVersion, membersNeedingSignature, prepareContent, publishVersion, removeAssignment,
  requestRenewal, setDocumentStatus, updateDocument, updateDraft, versionOut,
} from '../services/documents/documents.js';
import {
  memberContext, memberDocument, memberDocuments, memberSignedVersion, revokeSignature, signDocument, signatureRecord,
  signInPerson,
} from '../services/documents/signatures.js';
import { renderSignatureRecordPdf } from '../services/documents/evidencePdf.js';

/** Base64 PDF uploads need more than the global 1 MB JSON limit: 3 MB of
 *  PDF is ~4 MB of base64. Mounted in index.js BEFORE the global parser,
 *  and applied only to the three requests that can carry a file. */
const uploadJson = express.json({ limit: '4500kb' });
const UPLOAD_ROUTE = /^\/(?:|[^/]+\/versions|versions\/[^/]+)\/?$/;
export const documentUploadBodyParser = (req, res, next) => (
  (req.method === 'POST' || req.method === 'PATCH') && UPLOAD_ROUTE.test(req.path) ? uploadJson(req, res, next) : next());

const safeName = (s) => String(s || 'document').replace(/[^\w.-]+/g, '-').replace(/-+/g, '-').slice(0, 80) || 'document';

function sendPdf(res, buf, filename, inline) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `${inline ? 'inline' : 'attachment'}; filename="${safeName(filename)}"`);
  res.setHeader('Cache-Control', 'private, no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.send(buf);
}

/** A stored version file, served after the caller was authorized. */
async function sendVersionFile(res, v, inline) {
  if (v.format !== 'PDF' || !v.file_key) throw new ServiceError(404, 'no_file', 'This version has no file.');
  const buf = await readObjectBuffer(v.file_key);
  if (!buf) throw new ServiceError(404, 'file_missing', 'The file for this version could not be found.');
  sendPdf(res, buf, v.file_name || `document-v${v.version_number}.pdf`, inline);
}

const parseQuery = (schema, req) => {
  const out = schema.safeParse({ ...req.query });
  if (!out.success) throw new ServiceError(422, 'invalid_query', 'Validation failed', { issues: out.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
  return out.data;
};

export default function documentsRoutes(db) {
  const r = Router();
  const read = (req, fn) => orgRead(db, req.orgId, fn);
  const write = (req, fn) => orgWrite(db, req.orgId, fn);
  const today = (req) => dayKey(new Date(), req.tz);
  const userLimit = (max) => rateLimit({ windowMs: 60_000, max, keyFn: (req) => req.user?.sub || req.ip || 'anon' });
  const signLimit = userLimit(20);
  const uploadLimit = userLimit(20);
  const writeLimit = userLimit(60);
  const wrap = (fn) => async (req, res, next) => { try { await fn(req, res, next); } catch (e) { next(e); } };

  r.use(requireAuth);

  /* ─────────────── member ─────────────── */
  const mine = Router();
  mine.use(requireRole('CLIENT'), orgScope);
  /** The member's clients row at this gym, or a 404 for every member route. */
  const withMember = wrap(async (req, res, next) => {
    if (await isIndependentOrg(db, req.orgId)) throw new ServiceError(404, 'no_gym', 'Documents are available for gym members only.');
    const member = await read(req, (q) => memberContext(q, { orgId: req.orgId, userId: req.user.sub }));
    if (!member) throw new ServiceError(404, 'not_a_member', 'No gym membership found for this account.');
    req.member = member;
    next();
  });

  mine.get('/', wrap(async (req, res) => {
    // Independent members (no gym) get an explicit "off", not an error, so
    // the app can hide the feature entirely.
    if (await isIndependentOrg(db, req.orgId)) return res.json({ enabled: false, reason: 'no_gym', items: [], history: [], needsAction: 0 });
    const member = await read(req, (q) => memberContext(q, { orgId: req.orgId, userId: req.user.sub }));
    if (!member) return res.json({ enabled: false, reason: 'not_a_member', items: [], history: [], needsAction: 0 });
    const out = await read(req, (q) => memberDocuments(q, { orgId: req.orgId, clientId: member.id, today: today(req) }));
    res.json({ enabled: true, ...out });
  }));

  mine.get('/signatures/:sid/record.pdf', withMember, wrap(async (req, res) => {
    const rec = await read(req, (q) => signatureRecord(q, req.orgId, req.params.sid, { clientId: req.member.id }));
    sendPdf(res, await renderSignatureRecordPdf(rec, { tz: req.tz }), `acceptance-record-${rec.document.title}.pdf`, req.query.inline === '1');
  }));

  /** The original file of a version the member signed (PDF documents). */
  mine.get('/signatures/:sid/file', withMember, wrap(async (req, res) => {
    const v = await read(req, (q) => memberSignedVersion(q, { orgId: req.orgId, clientId: req.member.id, signatureId: req.params.sid }));
    await sendVersionFile(res, v, req.query.inline === '1');
  }));

  mine.get('/:documentId', withMember, wrap(async (req, res) => {
    res.json(await read(req, (q) => memberDocument(q, { orgId: req.orgId, clientId: req.member.id, documentId: req.params.documentId })));
  }));

  /** The current version's PDF, for a document that applies to the member. */
  mine.get('/:documentId/file', withMember, wrap(async (req, res) => {
    const out = await read(req, (q) => memberDocument(q, { orgId: req.orgId, clientId: req.member.id, documentId: req.params.documentId }));
    const v = await read(req, (q) => loadVersion(q, req.orgId, out.version.id));
    await sendVersionFile(res, v, req.query.inline === '1');
  }));

  mine.post('/:documentId/sign', signLimit, withMember, validate(V.signSchema), wrap(async (req, res) => {
    const out = await signDocument(db, (fn) => write(req, fn), {
      orgId: req.orgId,
      member: req.member,
      documentId: req.params.documentId,
      versionId: req.body.versionId,
      signerName: req.body.signerName,
      signatureImage: req.body.signatureImage,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });
    const doc = await read(req, (q) => memberDocument(q, { orgId: req.orgId, clientId: req.member.id, documentId: req.params.documentId }));
    res.status(out.alreadySigned ? 200 : 201).json({ ...out, ...doc });
  }));

  mine.use((req, res) => res.status(404).json({ error: 'Not found' }));
  r.use('/mine', mine);

  /* ─────────────── staff ─────────────── */
  const staff = Router();
  staff.use(requirePortalAccess(db));
  const canView = requirePortalPermission('documents.view', 'documents.manage');
  const canManage = requirePortalPermission('documents.manage');
  const actorOf = (req) => ({ id: req.user.sub, role: req.portal.role });

  /** Tell members a document needs their signature (best-effort, after commit). */
  const tellMembers = (req, userIds, { title, body, documentId, type = 'document_signature_needed' }) => notifyMany(db, {
    orgId: req.orgId, userIds, type, title, body, data: { link: `/app/client/documents/${documentId}`, documentId },
  });

  const needingSignature = (req, documentId) => read(req, (q) => membersNeedingSignature(q, req.orgId, documentId));

  staff.get('/', canView, wrap(async (req, res) => {
    const documents = await read(req, (q) => listDocuments(q, req.orgId, { today: today(req) }));
    const branches = await read(req, (q) => activeBranches(q, req.orgId));
    res.json({ documents, branches, canManage: req.portal.permissions.includes('documents.manage') });
  }));

  staff.post('/', uploadLimit, canManage, validate(V.createDocumentSchema), wrap(async (req, res) => {
    const content = await prepareContent(req.orgId, req.body.content);
    let out;
    try {
      out = await write(req, (tx) => createDocument(tx, { orgId: req.orgId, actor: actorOf(req), ip: req.ip, input: req.body, content }));
    } catch (e) {
      if (content.fileKey) await deleteObject(content.fileKey);
      throw e;
    }
    if (req.body.publish) {
      const { title, userIds } = await needingSignature(req, out.id);
      await tellMembers(req, userIds, { title: `Please review and sign: ${title}`, body: 'Your gym has asked you to accept a document.', documentId: out.id });
    }
    res.status(201).json(await read(req, (q) => getDocument(q, req.orgId, out.id, { today: today(req) })));
  }));

  staff.get('/clients/:clientId', canView, wrap(async (req, res) => {
    res.json(await read(req, (q) => clientDocuments(q, req.orgId, req.params.clientId, { today: today(req) })));
  }));

  /* In person at the desk (docs/GYM_OPERATIONS.md §14): front-desk staff
     (members.edit) hand the gym's device to the member, who reads the
     document and signs it with their OWN name. The signature is the
     member's, marked source DESK with the staff account that opened it. */
  const canDesk = requirePortalPermission('members.edit');
  const deskMember = async (req) => {
    const m = await read(req, (q) => q.q1('SELECT id FROM clients WHERE id = ? AND org_id = ?', [req.params.clientId, req.orgId]));
    if (!m) throw new ServiceError(404, 'member_not_found', 'Member not found.');
    return m;
  };
  staff.get('/clients/:clientId/:documentId/sign-in-person', canDesk, wrap(async (req, res) => {
    const m = await deskMember(req);
    res.json(await read(req, (q) => memberDocument(q, { orgId: req.orgId, clientId: m.id, documentId: req.params.documentId, inPerson: true })));
  }));
  /** The PDF the member reads at the desk (PDF documents only). */
  staff.get('/clients/:clientId/:documentId/sign-in-person/file', canDesk, wrap(async (req, res) => {
    const m = await deskMember(req);
    const out = await read(req, (q) => memberDocument(q, { orgId: req.orgId, clientId: m.id, documentId: req.params.documentId }));
    const v = await read(req, (q) => loadVersion(q, req.orgId, out.version.id));
    await sendVersionFile(res, v, req.query.inline === '1');
  }));
  staff.post('/clients/:clientId/:documentId/sign-in-person', signLimit, canDesk, validate(V.deskSignSchema), wrap(async (req, res) => {
    const out = await signInPerson(db, (fn) => write(req, fn), {
      orgId: req.orgId,
      clientId: req.params.clientId,
      documentId: req.params.documentId,
      versionId: req.body.versionId,
      signerName: req.body.signerName,
      signatureImage: req.body.signatureImage,
      staff: actorOf(req),
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });
    const doc = await read(req, (q) => memberDocument(q, { orgId: req.orgId, clientId: req.params.clientId, documentId: req.params.documentId, inPerson: true }));
    res.status(out.alreadySigned ? 200 : 201).json({ ...out, ...doc });
  }));

  staff.get('/versions/:vid', canView, wrap(async (req, res) => {
    const v = await read(req, (q) => loadVersion(q, req.orgId, req.params.vid));
    res.json(versionOut(v, { withBody: true }));
  }));

  staff.get('/versions/:vid/file', canView, wrap(async (req, res) => {
    const v = await read(req, (q) => loadVersion(q, req.orgId, req.params.vid));
    await sendVersionFile(res, v, req.query.inline === '1');
  }));

  staff.patch('/versions/:vid', uploadLimit, canManage, validate(V.updateVersionSchema), wrap(async (req, res) => {
    // Refuse early (before storing a file) if it is not a draft of this gym.
    const existing = await read(req, (q) => loadVersion(q, req.orgId, req.params.vid));
    if (existing.status !== 'DRAFT') throw new ServiceError(409, 'not_draft', 'Only a draft can be edited. Start a new version instead.');
    const content = req.body.content ? await prepareContent(req.orgId, req.body.content) : null;
    let out;
    try {
      out = await write(req, (tx) => updateDraft(tx, { orgId: req.orgId, versionId: req.params.vid, content, changeNote: req.body.changeNote }));
    } catch (e) {
      if (content?.fileKey) await deleteObject(content.fileKey);
      throw e;
    }
    if (out.replacedFileKey) await deleteObject(out.replacedFileKey);
    const v = await read(req, (q) => loadVersion(q, req.orgId, req.params.vid));
    res.json(versionOut(v, { withBody: true }));
  }));

  staff.delete('/versions/:vid', writeLimit, canManage, wrap(async (req, res) => {
    const out = await write(req, (tx) => deleteDraft(tx, { orgId: req.orgId, actor: actorOf(req), ip: req.ip, versionId: req.params.vid }));
    if (out.fileKey) await deleteObject(out.fileKey);
    res.json({ ok: true });
  }));

  staff.post('/versions/:vid/publish', writeLimit, canManage, validate(V.publishVersionSchema), wrap(async (req, res) => {
    const out = await write(req, (tx) => publishVersion(tx, {
      orgId: req.orgId, actor: actorOf(req), ip: req.ip, versionId: req.params.vid,
      requiresResign: req.body.requiresResign, changeNote: req.body.changeNote,
    }));
    if (out.firstVersion || out.requiresResign) {
      const { title, userIds } = await needingSignature(req, out.documentId);
      await tellMembers(req, userIds, {
        title: out.firstVersion ? `Please review and sign: ${title}` : `Updated document to sign: ${title}`,
        body: out.firstVersion ? 'Your gym has asked you to accept a document.' : `Version ${out.versionNumber} needs your acceptance.`,
        documentId: out.documentId,
      });
    }
    res.json(await read(req, (q) => getDocument(q, req.orgId, out.documentId, { today: today(req) })));
  }));

  staff.get('/signatures/:sid', canView, wrap(async (req, res) => {
    const rec = await read(req, (q) => signatureRecord(q, req.orgId, req.params.sid));
    res.json(rec);
  }));

  staff.get('/signatures/:sid/record.pdf', canView, wrap(async (req, res) => {
    const rec = await read(req, (q) => signatureRecord(q, req.orgId, req.params.sid));
    sendPdf(res, await renderSignatureRecordPdf(rec, { tz: req.tz }), `acceptance-record-${rec.member.name}-${rec.document.title}.pdf`, req.query.inline === '1');
  }));

  staff.post('/signatures/:sid/revoke', writeLimit, canManage, validate(V.revokeSchema), wrap(async (req, res) => {
    const out = await write(req, (tx) => revokeSignature(tx, { orgId: req.orgId, actor: actorOf(req), ip: req.ip, signatureId: req.params.sid, reason: req.body.reason }));
    await notify(db, {
      orgId: req.orgId, userId: out.userId, type: 'document_signature_revoked',
      title: `Please sign again: ${out.title}`, body: 'Your gym asked you to accept this document again.',
      data: { link: `/app/client/documents/${out.documentId}`, documentId: out.documentId },
    });
    res.json(await read(req, (q) => signatureRecord(q, req.orgId, req.params.sid)));
  }));

  staff.get('/:id', canView, wrap(async (req, res) => {
    res.json(await read(req, (q) => getDocument(q, req.orgId, req.params.id, { today: today(req) })));
  }));

  staff.patch('/:id', writeLimit, canManage, validate(V.updateDocumentSchema), wrap(async (req, res) => {
    await write(req, (tx) => updateDocument(tx, { orgId: req.orgId, actor: actorOf(req), ip: req.ip, documentId: req.params.id, patch: req.body }));
    res.json(await read(req, (q) => getDocument(q, req.orgId, req.params.id, { today: today(req) })));
  }));

  staff.post('/:id/archive', writeLimit, canManage, wrap(async (req, res) => {
    await write(req, (tx) => setDocumentStatus(tx, { orgId: req.orgId, actor: actorOf(req), ip: req.ip, documentId: req.params.id, status: 'ARCHIVED' }));
    res.json(await read(req, (q) => getDocument(q, req.orgId, req.params.id, { today: today(req) })));
  }));

  staff.post('/:id/restore', writeLimit, canManage, wrap(async (req, res) => {
    await write(req, (tx) => setDocumentStatus(tx, { orgId: req.orgId, actor: actorOf(req), ip: req.ip, documentId: req.params.id, status: 'ACTIVE' }));
    res.json(await read(req, (q) => getDocument(q, req.orgId, req.params.id, { today: today(req) })));
  }));

  staff.post('/:id/versions', uploadLimit, canManage, validate(V.createVersionSchema), wrap(async (req, res) => {
    // Refuse early (before storing a file) when the document is not this gym's.
    await read(req, (q) => loadDocument(q, req.orgId, req.params.id));
    const content = await prepareContent(req.orgId, req.body.content);
    let out;
    try {
      out = await write(req, (tx) => createDraft(tx, { orgId: req.orgId, actor: actorOf(req), ip: req.ip, documentId: req.params.id, content, changeNote: req.body.changeNote }));
    } catch (e) {
      if (content.fileKey) await deleteObject(content.fileKey);
      throw e;
    }
    const v = await read(req, (q) => loadVersion(q, req.orgId, out.id));
    res.status(201).json(versionOut(v, { withBody: true }));
  }));

  staff.get('/:id/members', canView, wrap(async (req, res) => {
    const qy = parseQuery(V.memberListQuery, req);
    res.json(await read(req, (q) => documentMembers(q, req.orgId, req.params.id, {
      status: qy.status || null, search: qy.q || '', limit: qy.limit, offset: qy.offset, today: today(req),
    })));
  }));

  staff.post('/:id/assignments', writeLimit, canManage, validate(V.assignSchema), wrap(async (req, res) => {
    const out = await write(req, (tx) => assignMembers(tx, {
      orgId: req.orgId, actor: actorOf(req), ip: req.ip, documentId: req.params.id,
      clientIds: req.body.clientIds, dueOn: req.body.dueOn || null, note: req.body.note || null,
    }));
    if (out.live && out.userIds.length) {
      await tellMembers(req, out.userIds, { title: `Please review and sign: ${out.title}`, body: req.body.dueOn ? `Please sign by ${req.body.dueOn}.` : 'Your gym has asked you to accept a document.', documentId: req.params.id });
    }
    res.json({ assigned: out.assigned, alreadyAssigned: out.alreadyAssigned });
  }));

  staff.delete('/:id/assignments/:clientId', writeLimit, canManage, wrap(async (req, res) => {
    res.json(await write(req, (tx) => removeAssignment(tx, { orgId: req.orgId, actor: actorOf(req), ip: req.ip, documentId: req.params.id, clientId: req.params.clientId })));
  }));

  staff.post('/:id/renewal-requests', writeLimit, canManage, validate(V.renewalSchema), wrap(async (req, res) => {
    const out = await write(req, (tx) => requestRenewal(tx, {
      orgId: req.orgId, actor: actorOf(req), ip: req.ip, documentId: req.params.id,
      clientIds: req.body.clientIds?.length ? req.body.clientIds : null, note: req.body.note || null,
    }));
    if (out.userIds.length) {
      await tellMembers(req, out.userIds, { title: `Please sign again: ${out.title}`, body: req.body.note || 'Your gym asked you to renew your acceptance of this document.', documentId: req.params.id, type: 'document_renewal_requested' });
    }
    res.json({ requested: true, affected: out.affected });
  }));

  r.use('/', staff);
  r.use(serviceErrorHandler);
  return r;
}
