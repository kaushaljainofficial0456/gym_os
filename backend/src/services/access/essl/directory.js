// ============================================================
// THE eSSL MEMBER DIRECTORY — who the gym's eSSL system knows, and which
// Barbell member each of them is.
//
// MATCHING ORDER (ESSL_ARCHITECTURE.md, "Member matching"), strongest
// first, and the only ways a row becomes MATCHED:
//
//   1. an existing access mapping for this connection and code;
//   2. (Barbell has no gym member number to match on -- users and
//      clients carry none -- so the spec's "verified gym member ID" step
//      is the mapping itself);
//   3. an exact phone match (last ten digits) to EXACTLY ONE active
//      member of THE SAME GYM who is not already mapped to another code
//      on this connection;
//   4. an owner's explicit choice.
//
// A NAME IS NEVER ENOUGH. Two "Rahul Sharma"s at one gym is ordinary. A
// unique exact-name match becomes a SUGGESTION the owner confirms; it
// never writes a mapping on its own.
//
// Nothing here creates a Barbell login. An eSSL employee with no Barbell
// account stays in the directory as UNMATCHED until an owner maps or
// ignores them -- which is the "pending mapping record" business rule:
// Barbell accounts are created through enrollment, with consent, not
// conjured from a door controller's user list.
// ============================================================
import { randomUUID } from 'node:crypto';
import { writeAudit } from '../audit.js';
import { phoneLast10, EMPLOYEE_CODE, isIsoDate } from './formats.js';

const nowIso = () => new Date().toISOString();
const normName = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

/**
 * Phone and name indexes of a gym's active members, built once per sync
 * run rather than once per imported row.
 */
export async function memberIndex(db, orgId) {
  const rows = await db.q(
    `SELECT u.id, u.name, u.phone, c.id AS client_id FROM users u
       LEFT JOIN clients c ON c.user_id = u.id AND c.org_id = u.org_id
      WHERE u.org_id = ? AND u.role = 'CLIENT' AND u.active = 1`, [orgId]);
  const byPhone = new Map();
  const byName = new Map();
  for (const r of rows) {
    const p = phoneLast10(r.phone);
    if (p) { if (!byPhone.has(p)) byPhone.set(p, []); byPhone.get(p).push(r); }
    const n = normName(r.name);
    if (n) { if (!byName.has(n)) byName.set(n, []); byName.get(n).push(r); }
  }
  return { byPhone, byName };
}

/**
 * Map one external code to one Barbell member -- with the same rule the
 * owner's own Mappings screen enforces: one identifier, one person.
 * Returns { ok, mappingId } or { ok: false, conflict }.
 */
export async function createMapping(db, { orgId, providerId, userId, externalUserId }) {
  const user = await db.q1("SELECT id FROM users WHERE id = ? AND org_id = ? AND role IN ('CLIENT','TRAINER')", [userId, orgId]);
  if (!user) return { ok: false, conflict: 'That member is not at this gym.' };
  const heldByAnother = await db.q1(
    'SELECT user_id FROM access_member_mappings WHERE org_id = ? AND external_user_id = ? AND user_id != ? LIMIT 1',
    [orgId, externalUserId, userId]);
  if (heldByAnother) return { ok: false, conflict: 'That eSSL code is already mapped to another member.' };
  const otherCode = await db.q1(
    'SELECT external_user_id FROM access_member_mappings WHERE org_id = ? AND provider_id = ? AND user_id = ? AND external_user_id != ?',
    [orgId, providerId, userId, externalUserId]);
  if (otherCode) return { ok: false, conflict: `That member is already mapped to eSSL code ${otherCode.external_user_id} on this connection.` };
  const existing = await db.q1(
    'SELECT id FROM access_member_mappings WHERE org_id = ? AND provider_id = ? AND external_user_id = ?',
    [orgId, providerId, externalUserId]);
  if (existing) return { ok: true, mappingId: existing.id, existed: true };
  const client = await db.q1('SELECT id FROM clients WHERE user_id = ? AND org_id = ?', [userId, orgId]);
  const id = randomUUID();
  const ts = nowIso();
  try {
    await db.run(
      `INSERT INTO access_member_mappings (id, org_id, user_id, client_id, provider_id, external_user_id, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      [id, orgId, userId, client?.id || null, providerId, externalUserId, ts, ts]);
  } catch (e) {
    if (/UNIQUE|duplicate key/i.test(String(e?.message || ''))) {
      return { ok: false, conflict: 'That eSSL code was mapped by someone else a moment ago.' };
    }
    throw e;
  }
  return { ok: true, mappingId: id };
}

/**
 * Decide how one directory row matches. Pure apart from the reads; the
 * caller persists the verdict. Never downgrades a MATCHED or IGNORED row.
 */
export async function decideMatch(db, row, index) {
  const mapping = await db.q1(
    `SELECT id, user_id FROM access_member_mappings
      WHERE org_id = ? AND external_user_id = ? AND (provider_id = ? OR provider_id IS NULL)
      ORDER BY CASE WHEN provider_id = ? THEN 0 ELSE 1 END LIMIT 1`,
    [row.org_id, row.external_user_id, row.provider_id, row.provider_id]);
  if (mapping?.user_id) {
    return { status: 'MATCHED', method: row.match_method === 'manual' ? 'manual' : 'existing_mapping', userId: mapping.user_id, note: null };
  }
  if (row.match_status === 'IGNORED') return { status: 'IGNORED', method: null, userId: null, note: row.match_note };

  if (row.phone_last10) {
    const hits = index.byPhone.get(row.phone_last10) || [];
    if (hits.length === 1) {
      return { status: 'MATCHED', method: 'phone', userId: hits[0].id, note: null, createMapping: true };
    }
    if (hits.length > 1) {
      return { status: 'CONFLICT', method: null, userId: null, note: `This phone number belongs to ${hits.length} members of this gym -- choose one.` };
    }
  }
  const n = normName(row.display_name);
  const byName = n ? (index.byName.get(n) || []) : [];
  if (byName.length === 1) {
    return { status: 'SUGGESTED', method: null, userId: null, suggestedUserId: byName[0].id, note: 'Same name as a Barbell member. Names alone are never matched automatically -- confirm it is the same person.' };
  }
  if (byName.length > 1) {
    return { status: 'UNMATCHED', method: null, userId: null, note: `${byName.length} Barbell members have this name -- map by hand.` };
  }
  return { status: 'UNMATCHED', method: null, userId: null, note: null };
}

/**
 * Insert or refresh one person the eSSL system reported. Idempotent:
 * re-importing the same code updates the same row. Only fields the source
 * actually supplied are overwritten -- a member list without phone
 * numbers does not erase a phone number a CSV supplied earlier.
 *
 * Returns { row, created, matched, autoMapped, rejected? }.
 */
export async function upsertExternalMember(db, {
  orgId, providerId, externalUserId, name = undefined, phone = undefined, branchCode = undefined,
  validFrom = undefined, validTo = undefined, source, index = null, actorUserId = null,
}) {
  const code = String(externalUserId ?? '').trim();
  if (!EMPLOYEE_CODE.test(code)) return { rejected: 'unreadable employee code' };
  for (const d of [validFrom, validTo]) {
    if (d != null && d !== undefined && !isIsoDate(d)) return { rejected: 'validity dates must be YYYY-MM-DD' };
  }
  if (validFrom && validTo && validFrom > validTo) return { rejected: 'valid-from is after valid-to' };

  const ts = nowIso();
  let row = await db.q1('SELECT * FROM access_external_members WHERE org_id = ? AND provider_id = ? AND external_user_id = ?',
    [orgId, providerId, code]);
  let created = false;
  if (!row) {
    const id = randomUUID();
    try {
      await db.run(
        `INSERT INTO access_external_members (id, org_id, provider_id, external_user_id, display_name, phone_last10, branch_code,
           valid_from, valid_to, match_status, source, first_seen_at, last_seen_at, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,'UNMATCHED',?,?,?,?,?)`,
        [id, orgId, providerId, code, name ? String(name).slice(0, 120) : null, phone === undefined ? null : phoneLast10(phone),
          branchCode ? String(branchCode).slice(0, 40) : null, validFrom ?? null, validTo ?? null, source, ts, ts, ts, ts]);
      created = true;
    } catch (e) {
      if (!/UNIQUE|duplicate key/i.test(String(e?.message || ''))) throw e;
      // A concurrent import got there first; continue as an update.
    }
    row = await db.q1('SELECT * FROM access_external_members WHERE org_id = ? AND provider_id = ? AND external_user_id = ?',
      [orgId, providerId, code]);
  }
  if (!created) {
    const patch = { last_seen_at: ts, updated_at: ts };
    if (name !== undefined && name) patch.display_name = String(name).slice(0, 120);
    if (phone !== undefined && phoneLast10(phone)) patch.phone_last10 = phoneLast10(phone);
    if (branchCode !== undefined && branchCode) patch.branch_code = String(branchCode).slice(0, 40);
    if (validFrom !== undefined) patch.valid_from = validFrom;
    if (validTo !== undefined) patch.valid_to = validTo;
    const cols = Object.keys(patch);
    await db.run(`UPDATE access_external_members SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`,
      [...cols.map((c) => patch[c]), row.id]);
    row = { ...row, ...patch };
  }

  const verdict = await decideMatch(db, row, index || await memberIndex(db, orgId));
  let autoMapped = false;
  if (verdict.createMapping) {
    const m = await createMapping(db, { orgId, providerId, userId: verdict.userId, externalUserId: code });
    if (m.ok) {
      autoMapped = !m.existed;
      if (autoMapped) {
        await writeAudit(db, {
          orgId, actorUserId, action: 'access.member.auto_mapped', entityType: 'user', entityId: verdict.userId,
          reason: 'exact phone match within this gym', after: { externalUserId: code, providerId },
        });
      }
    } else {
      verdict.status = 'CONFLICT';
      verdict.method = null;
      verdict.userId = null;
      verdict.note = m.conflict;
    }
  }
  await db.run(
    `UPDATE access_external_members SET match_status = ?, match_method = ?, matched_user_id = ?, suggested_user_id = ?, match_note = ?, updated_at = ?
      WHERE id = ?`,
    [verdict.status, verdict.method || null, verdict.userId || null, verdict.suggestedUserId || null, verdict.note || null, ts, row.id]);
  row = await db.q1('SELECT * FROM access_external_members WHERE id = ?', [row.id]);
  return { row, created, matched: row.match_status === 'MATCHED', autoMapped };
}

/** An owner says "this eSSL code is this member". */
export async function confirmMatch(db, { orgId, externalMemberId, userId, actorUserId }) {
  const row = await db.q1('SELECT * FROM access_external_members WHERE id = ? AND org_id = ?', [externalMemberId, orgId]);
  if (!row) return { status: 404, error: 'Not found.' };
  const m = await createMapping(db, { orgId, providerId: row.provider_id, userId, externalUserId: row.external_user_id });
  if (!m.ok) return { status: 409, error: m.conflict };
  await db.run(
    `UPDATE access_external_members SET match_status = 'MATCHED', match_method = 'manual', matched_user_id = ?, suggested_user_id = NULL,
       match_note = NULL, updated_at = ? WHERE id = ?`, [userId, nowIso(), row.id]);
  await writeAudit(db, {
    orgId, actorUserId, action: 'access.member.mapped', entityType: 'user', entityId: userId,
    reason: 'confirmed from the eSSL directory', after: { externalUserId: row.external_user_id, providerId: row.provider_id },
  });
  return { row: await db.q1('SELECT * FROM access_external_members WHERE id = ?', [row.id]), mappingId: m.mappingId };
}

export async function setIgnored(db, { orgId, externalMemberId, ignored, actorUserId }) {
  const row = await db.q1('SELECT * FROM access_external_members WHERE id = ? AND org_id = ?', [externalMemberId, orgId]);
  if (!row) return null;
  if (row.match_status === 'MATCHED' && ignored) return { error: 'Remove the mapping first; a mapped member cannot be ignored.' };
  await db.run('UPDATE access_external_members SET match_status = ?, match_note = ?, updated_at = ? WHERE id = ?',
    [ignored ? 'IGNORED' : 'UNMATCHED', ignored ? 'Ignored by the gym (staff, test user, or not a member).' : null, nowIso(), row.id]);
  await writeAudit(db, {
    orgId, actorUserId, action: ignored ? 'access.directory.ignored' : 'access.directory.unignored',
    entityType: 'access_external_member', entityId: row.id, after: { externalUserId: row.external_user_id },
  });
  return { row: await db.q1('SELECT * FROM access_external_members WHERE id = ?', [row.id]) };
}

export default { memberIndex, createMapping, decideMatch, upsertExternalMember, confirmMatch, setIgnored };
