// ============================================================
// GYM AUDIT LOG -- one append-only row per consequential thing a gym's
// staff did through the Manager Portal: who, what, to which record, the
// before and after. Written inside the same transaction as the change it
// describes, so a change cannot happen without its audit row (or vice
// versa). Nothing in the product updates or deletes these rows.
// ============================================================
import { id, now } from '../../ids.js';

/** Keys never copied into an audit snapshot. */
const SECRET_KEYS = new Set(['password', 'password_hash', 'token', 'token_hash', 'secret']);

function snapshot(obj) {
  if (obj == null) return null;
  const clean = {};
  for (const [k, v] of Object.entries(obj)) if (!SECRET_KEYS.has(k)) clean[k] = v;
  return JSON.stringify(clean);
}

export async function audit(db, { orgId, actor, action, entityType = null, entityId = null, before = null, after = null, ip = null }) {
  await db.run(
    `INSERT INTO gym_audit_logs (id, org_id, actor_id, actor_role, action, entity_type, entity_id, before_json, after_json, ip, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [id('gal'), orgId, actor?.id || null, actor?.role || null, action, entityType, entityId, snapshot(before), snapshot(after), ip, now()]);
}
