// ============================================================
// MULTI-LOCATION -- request schemas (zod), used by routes/branches.js.
// Shapes and sizes only; every rule lives in services/branches/*.
// ============================================================
import { z } from 'zod';

const id = z.string().min(1).max(64);
const text = (max) => z.string().trim().max(max).nullable().optional();

export const createBranchSchema = z.object({
  name: z.string().trim().min(1, 'Give the branch a name').max(120),
  address: text(300),
  phone: text(30),
  timezone: text(60),
}).strict();

export const updateBranchSchema = z.object({
  name: z.string().trim().min(1, 'Give the branch a name').max(120).optional(),
  address: text(300),
  phone: text(30),
  timezone: text(60),
}).strict();

export const branchStatusSchema = z.object({ status: z.enum(['ACTIVE', 'INACTIVE']) }).strict();

export const setHomeSchema = z.object({ branchId: id }).strict();

export const bulkHomeSchema = z.object({
  branchId: id,
  clientIds: z.array(id).min(1, 'Choose at least one member').max(500, 'At most 500 members at a time'),
}).strict();

export const decideSchema = z.object({ note: text(300) }).strict();

export const planAccessSchema = z.object({
  access: z.enum(['ALL', 'HOME', 'SELECTED']),
  branchIds: z.array(id).max(50).optional().default([]),
}).strict();

export const applyToCurrentSchema = z.object({
  confirmMembers: z.number().int().min(0).max(1_000_000),
}).strict();

export const managerScopeSchema = z.object({
  branchIds: z.array(id).min(1, 'Choose at least one branch, or all branches').max(50).nullable(),
}).strict();

export const transferRequestSchema = z.object({
  toBranchId: id,
  reason: text(300),
}).strict();

export const transfersQuery = z.object({
  status: z.enum(['PENDING', 'APPROVED', 'REJECTED', 'CANCELLED', 'ALL']).optional(),
});
