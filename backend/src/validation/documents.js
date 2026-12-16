// ============================================================
// GYM DOCUMENTS -- request body schemas (zod), used with validate() by
// routes/documents.js. Shapes only: business rules (does this member
// belong to the gym, is this version still current, ...) live in
// services/documents/*.
// ============================================================
import { z } from 'zod';
import { DOCUMENT_KINDS, REQUIREMENTS, MEMBER_STATUSES } from '../services/documents/status.js';

const id = z.string().min(1).max(64);
const dayKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-01-31');
const title = z.string().trim().min(2, 'Give the document a title').max(160);
const description = z.string().max(2000).nullable().optional();
const renewalMonths = z.number().int().min(1).max(120).nullable().optional();

/** Text: bodyText. PDF: fileDataUrl (data:application/pdf;base64,...) + fileName. */
const content = z.discriminatedUnion('format', [
  z.object({ format: z.literal('TEXT'), bodyText: z.string().max(110_000) }),
  // ~3 MB of PDF as base64 is ~4 MB of text; the service checks the real size.
  z.object({ format: z.literal('PDF'), fileDataUrl: z.string().max(4_400_000), fileName: z.string().max(200).optional() }),
]);

export const createDocumentSchema = z.object({
  kind: z.enum(DOCUMENT_KINDS),
  title,
  description,
  requirement: z.enum(REQUIREMENTS).default('ASSIGNED'),
  requiredForBooking: z.boolean().optional(),
  requiredForCheckin: z.boolean().optional(),
  renewalMonths,
  branchId: id.nullable().optional(),
  content,
  publish: z.boolean().optional(),
});

export const updateDocumentSchema = z.object({
  kind: z.enum(DOCUMENT_KINDS).optional(),
  title: title.optional(),
  description,
  requirement: z.enum(REQUIREMENTS).optional(),
  requiredForBooking: z.boolean().optional(),
  requiredForCheckin: z.boolean().optional(),
  renewalMonths,
  branchId: id.nullable().optional(),
});

export const createVersionSchema = z.object({
  content,
  changeNote: z.string().max(500).nullable().optional(),
});

export const updateVersionSchema = z.object({
  content: content.optional(),
  changeNote: z.string().max(500).nullable().optional(),
});

export const publishVersionSchema = z.object({
  requiresResign: z.boolean().default(true),
  changeNote: z.string().max(500).nullable().optional(),
});

export const assignSchema = z.object({
  clientIds: z.array(id).min(1, 'Choose at least one member').max(500),
  dueOn: dayKey.nullable().optional(),
  note: z.string().max(500).nullable().optional(),
});

export const renewalSchema = z.object({
  clientIds: z.array(id).max(500).optional(),
  note: z.string().max(500).nullable().optional(),
});

export const revokeSchema = z.object({
  reason: z.string().trim().min(3, 'Say why the signature is being revoked').max(500),
});

export const signSchema = z.object({
  versionId: id,
  signerName: z.string().max(200),
  agree: z.literal(true, { error: 'Tick the box to confirm you agree' }),
  signatureImage: z.string().max(200_000).nullable().optional(),
});

/** Desk signing: the member reads and signs on the gym's device, in person.
 *  memberPresent is the staff member's confirmation that the member is the
 *  one typing -- staff never sign for them. */
export const deskSignSchema = signSchema.extend({
  memberPresent: z.literal(true, { error: 'The member must be here and sign themselves' }),
});

export const memberListQuery = z.object({
  status: z.enum(MEMBER_STATUSES).optional(),
  q: z.string().max(100).optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});
