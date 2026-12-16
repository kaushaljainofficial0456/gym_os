// ============================================================
// QR CHECK-IN -- request schemas (zod), used by routes/checkins.js.
// Shapes and sizes only; every rule lives in services/checkins/*.
// ============================================================
import { z } from 'zod';

const id = z.string().min(1).max(64);
/** A scanned code. Bounded so a junk scan cannot be large. */
const code = z.string().trim().min(1, 'Scan a code first').max(600);

export const inspectSchema = z.object({ token: code, branchId: id.nullable().optional() }).strict();

export const admitSchema = z.object({
  token: code,
  branchId: id.nullable().optional(),
  override: z.object({ reason: z.string().trim().min(3, 'Say why you are letting them in').max(300) }).strict().nullable().optional(),
}).strict();

export const denySchema = z.object({
  token: code,
  branchId: id.nullable().optional(),
  reason: z.string().trim().max(300).nullable().optional(),
}).strict();

export const selfSchema = z.object({ code }).strict();

export const settingsSchema = z.object({ selfCheckinEnabled: z.boolean() }).strict();

export const displayQuery = z.object({ branchId: id.optional() }).strict();

/** A new entrance screen: which branch it stands at, and a name staff recognise. */
export const displayCreateSchema = z.object({
  branchId: id.nullable().optional(),
  label: z.string().trim().max(60).optional(),
}).strict();
