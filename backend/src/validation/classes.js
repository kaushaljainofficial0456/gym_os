// ============================================================
// CLASS BOOKING -- request schemas (zod), used by routes/classes.js.
// Shapes and ranges only (the same ranges as the CHECKs in schema.sql);
// every business rule lives in services/classes/*.
// ============================================================
import { z } from 'zod';

const id = z.string().min(1).max(64);
const dayKey = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use a date like 2026-01-31')
  .refine((s) => { const d = new Date(`${s}T00:00:00Z`); return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s; }, 'Not a real date');
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a 24-hour time like 07:30');
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'Use a colour like #2f6fed').nullable().optional();
const durationMin = z.number().int().min(5, 'At least 5 minutes').max(480, 'At most 8 hours');
const capacity = z.number().int().min(1, 'At least one place').max(500);
const waitlistCapacity = z.number().int().min(0).max(500);
const bookingWindowDays = z.number().int().min(1).max(60);
const cancelCutoffMin = z.number().int().min(0).max(10080);
const name = z.string().trim().min(2, 'Give the class a name').max(80);
const description = z.string().trim().max(1000).nullable().optional();
const category = z.string().trim().max(40).nullable().optional();
const notes = z.string().trim().max(500).nullable().optional();
const reason = z.string().trim().max(300).optional();

export const createTypeSchema = z.object({
  name, description, category, color,
  defaultDurationMin: durationMin.optional(),
  defaultCapacity: capacity.optional(),
}).strict();

export const updateTypeSchema = z.object({
  name: name.optional(), description, category, color,
  defaultDurationMin: durationMin.optional(),
  defaultCapacity: capacity.optional(),
}).strict();

export const typeStatusSchema = z.object({ status: z.enum(['ACTIVE', 'ARCHIVED']) }).strict();

export const createScheduleSchema = z.object({
  classTypeId: id,
  branchId: id.nullable().optional(),
  trainerId: id.nullable().optional(),
  weekday: z.number().int().min(0).max(6),
  startTime: time,
  durationMin: durationMin.optional(),
  capacity: capacity.optional(),
  waitlistCapacity: waitlistCapacity.optional(),
  bookingWindowDays: bookingWindowDays.optional(),
  cancelCutoffMin: cancelCutoffMin.optional(),
  validFrom: dayKey.optional(),
  validUntil: dayKey.nullable().optional(),
}).strict();

export const updateScheduleSchema = z.object({
  branchId: id.nullable().optional(),
  trainerId: id.nullable().optional(),
  weekday: z.number().int().min(0).max(6).optional(),
  startTime: time.optional(),
  durationMin: durationMin.optional(),
  capacity: capacity.optional(),
  waitlistCapacity: waitlistCapacity.optional(),
  bookingWindowDays: bookingWindowDays.optional(),
  cancelCutoffMin: cancelCutoffMin.optional(),
  validUntil: dayKey.nullable().optional(),
}).strict();

export const endScheduleSchema = z.object({ endDate: dayKey.optional() }).strict();

export const createSessionSchema = z.object({
  classTypeId: id,
  kind: z.enum(['GROUP', 'PT']).default('GROUP'),
  branchId: id.nullable().optional(),
  trainerId: id.nullable().optional(),
  date: dayKey,
  startTime: time,
  durationMin: durationMin.optional(),
  capacity: capacity.optional(),
  waitlistCapacity: waitlistCapacity.optional(),
  bookingWindowDays: bookingWindowDays.optional(),
  cancelCutoffMin: cancelCutoffMin.optional(),
  notes,
}).strict();

export const updateSessionSchema = z.object({
  branchId: id.nullable().optional(),
  trainerId: id.nullable().optional(),
  date: dayKey.optional(),
  startTime: time.optional(),
  durationMin: durationMin.optional(),
  capacity: capacity.optional(),
  waitlistCapacity: waitlistCapacity.optional(),
  bookingWindowDays: bookingWindowDays.optional(),
  cancelCutoffMin: cancelCutoffMin.optional(),
  notes,
}).strict().refine((v) => Object.keys(v).length > 0, 'Nothing to change');

export const cancelSessionSchema = z.object({ reason }).strict();

export const staffBookSchema = z.object({ clientId: id }).strict();
export const staffCancelSchema = z.object({ reason, waiveLate: z.boolean().optional() }).strict();
export const attendanceSchema = z.object({ status: z.enum(['ATTENDED', 'NO_SHOW', 'BOOKED']) }).strict();

/** ?from=&to= (local dates) for listings; at most 62 days at a time. */
export const rangeQuery = z.object({
  from: dayKey.optional(),
  to: dayKey.optional(),
  branchId: id.optional(),
  trainerId: id.optional(),
  classTypeId: id.optional(),
}).refine((v) => !v.from || !v.to || v.from <= v.to, 'from must not be after to');
