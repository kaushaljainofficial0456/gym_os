// ============================================================
// WHO HOLDS WHICH EMPLOYEE NO. -- mapping rules shared by the Access
// screens (routes/access.js), the member import and account claiming.
//
// A "terminal connection" is one to a fingerprint / face / card terminal,
// which numbers its own people: Hikvision, eSSL, ZKTeco (`terminal: true` in
// providers/builtin.js). The same two rules hold for all of them:
//
//   1. a member who has no login yet can be mapped. Such a member is a
//      clients row with user_id NULL; the mapping carries client_id alone;
//   2. a number may be held by a DIFFERENT person on ANOTHER connection:
//      "1001" on the Hikvision and "1001" on the eSSL are two people. Scans
//      are resolved by connection (ingest.resolveMember), so neither is ever
//      read as the other.
//
// Webhook, REST and CSV connections name people by whatever ID the gym's own
// software uses, so there one ID stays one person.
//
// A mapping for "any connection" (provider_id NULL) claims its number
// everywhere and therefore still conflicts with everything.
// ============================================================
import { randomUUID } from 'node:crypto';
import { getProvider } from './providers/index.js';
import './providers/builtin.js';   // registers the adapters: the import must know a terminal connection without the Access routes loaded
import { writeAudit } from './audit.js';
import { closeSession } from './presence.js';

const nowIso = () => new Date().toISOString();
const safeParse = (s) => { try { return s ? JSON.parse(s) : null; } catch { return null; } };

/** What a terminal accepts as an Employee No. (hikvision.js PERSON). */
export const EMPLOYEE_NO = /^[A-Za-z0-9._-]{1,64}$/;

/** Reached through the Barbell Connector on a gym PC (today: Hikvision). */
export const usesConnector = (provider) => !!getProvider(provider?.provider_key)?.connectorSecret;
export const isTerminal = (provider) => !!getProvider(provider?.provider_key)?.terminal;

/** This gym's live terminal connections, oldest first. */
export async function terminalConnections(db, orgId) {
  const rows = await db.q(
    "SELECT * FROM access_providers WHERE org_id = ? AND status != 'DISABLED' ORDER BY created_at, id", [orgId]);
  return rows.filter(isTerminal);
}

const samePerson = (m, { userId, clientId }) => (!!userId && m.user_id === userId) || (!!clientId && m.client_id === clientId);

/** Every mapping of this gym (or of one number), with who holds it. */
const mappingRows = (db, orgId, externalUserId = null) => db.q(
  `SELECT m.id, m.user_id, m.client_id, m.provider_id, m.external_user_id, p.provider_key, p.status AS provider_status,
          COALESCE(u.name, c.display_name) AS name
     FROM access_member_mappings m
     LEFT JOIN access_providers p ON p.id = m.provider_id
     LEFT JOIN users u ON u.id = m.user_id
     LEFT JOIN clients c ON c.id = m.client_id
    WHERE m.org_id = ?${externalUserId === null ? '' : ' AND m.external_user_id = ?'}
    ORDER BY m.created_at, m.id`, externalUserId === null ? [orgId] : [orgId, externalUserId]);

/** Does mapping `m` stop someone else taking its number on `provider`
 *  (an access_providers row, or null = any connection)? */
function blocks(m, provider) {
  const separate = provider && m.provider_id && m.provider_id !== provider.id;
  return !(separate && (isTerminal(provider) || isTerminal(m)));
}

/** The mapping that stops this person taking this number, or null. */
export async function findMappingConflict(db, { orgId, provider = null, externalUserId, userId = null, clientId = null }) {
  const rows = await mappingRows(db, orgId, String(externalUserId));
  return rows.find((m) => !samePerson(m, { userId, clientId }) && blocks(m, provider)) || null;
}

/** Numbers nobody new may take on this connection: Map(number -> holder's name). */
export async function takenNumbers(db, { orgId, provider }) {
  const out = new Map();
  for (const m of await mappingRows(db, orgId)) {
    if (blocks(m, provider) && !out.has(m.external_user_id)) out.set(m.external_user_id, m.name || 'another member');
  }
  return out;
}

/** Map a member on a terminal connection. Never throws on a conflict (a
 *  failed INSERT would poison the caller's Postgres transaction).
 *  Returns { status: 'mapped' | 'already' | 'conflict', holder? }. */
export async function mapOnTerminal(db, { orgId, provider, externalUserId, userId = null, clientId = null, actorUserId = null, actorRole = null, via }) {
  const mine = await db.q1(
    'SELECT id FROM access_member_mappings WHERE org_id = ? AND provider_id = ? AND (user_id = ? OR client_id = ?)',
    [orgId, provider.id, userId, clientId]);
  if (mine) return { status: 'already' };
  const conflict = await findMappingConflict(db, { orgId, provider, externalUserId, userId, clientId });
  if (conflict) return { status: 'conflict', holder: conflict.name || 'another member' };
  const ts = nowIso();
  const r = await db.run(
    `INSERT INTO access_member_mappings
       (id, org_id, user_id, client_id, provider_id, external_user_id, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?)
     ON CONFLICT (org_id, provider_id, external_user_id) DO NOTHING`,
    [randomUUID(), orgId, userId, clientId, provider.id, externalUserId, ts, ts]);
  if (r.changes !== 1) return { status: 'conflict', holder: 'another member' };
  await writeAudit(db, {
    orgId, actorUserId, actorRole, action: 'access.member.mapped',
    entityType: userId ? 'user' : 'member', entityId: userId || clientId,
    after: { externalUserId, providerId: provider.id, via },
  });
  return { status: 'mapped' };
}

/**
 * Members whose import row carried an Employee No. The number stays on the
 * import row, so a gym may import first and connect its terminal later.
 * Closed and deactivated members are left out.
 */
export async function savedEmployeeNumbers(db, orgId) {
  const rows = await db.q(
    `SELECT r.client_id, r.data_json, c.user_id, COALESCE(u.name, c.display_name) AS name
       FROM member_import_rows r
       JOIN clients c ON c.id = r.client_id AND c.org_id = r.org_id
       LEFT JOIN users u ON u.id = c.user_id
      WHERE r.org_id = ? AND r.status = 'IMPORTED' AND r.data_json LIKE ?
        AND c.status != 'INACTIVE' AND (c.user_id IS NULL OR u.active = 1)
      ORDER BY r.batch_id, r.row_number`, [orgId, '%"employeeNo":"%']);
  const out = new Map();
  for (const r of rows) {
    const employeeNo = safeParse(r.data_json)?.employeeNo;
    if (employeeNo) out.set(r.client_id, { clientId: r.client_id, userId: r.user_id || null, name: r.name, employeeNo });
  }
  return [...out.values()];
}

/** Saved numbers whose member is not mapped on any live terminal connection. */
export async function pendingSavedNumbers(db, orgId) {
  const saved = await savedEmployeeNumbers(db, orgId);
  if (!saved.length) return [];
  const live = (await mappingRows(db, orgId)).filter((m) => isTerminal(m) && m.provider_status !== 'DISABLED');
  const users = new Set(live.map((m) => m.user_id).filter(Boolean));
  const clients = new Set(live.map((m) => m.client_id).filter(Boolean));
  return saved.filter((p) => !clients.has(p.clientId) && !(p.userId && users.has(p.userId)));
}

/** Map the saved numbers on one terminal connection, up to `limit` a call
 *  (a big gym takes several short requests). Safe to repeat. */
export async function applySavedNumbers(db, { orgId, provider, actorUserId, actorRole, limit = 200 }) {
  const pending = await pendingSavedNumbers(db, orgId);
  const taken = await takenNumbers(db, { orgId, provider });
  const conflicts = [];
  let mapped = 0;
  let remaining = 0;
  for (const p of pending) {
    if (taken.has(p.employeeNo)) { conflicts.push({ name: p.name, employeeNo: p.employeeNo, heldBy: taken.get(p.employeeNo) }); continue; }
    if (mapped >= limit) { remaining += 1; continue; }
    const r = await mapOnTerminal(db, {
      orgId, provider, externalUserId: p.employeeNo, userId: p.userId, clientId: p.clientId, actorUserId, actorRole, via: 'member_import',
    });
    if (r.status === 'mapped') { mapped += 1; taken.set(p.employeeNo, p.name); }
    else if (r.status === 'conflict') conflicts.push({ name: p.name, employeeNo: p.employeeNo, heldBy: r.holder });
  }
  return { mapped, remaining, conflicts };
}

/** The owner unmapped this member by hand: "map imported numbers" must not
 *  quietly bring the same number back. */
export async function forgetSavedNumber(db, { orgId, clientId, externalUserId }) {
  if (!clientId) return;
  const rows = await db.q(
    'SELECT id, data_json FROM member_import_rows WHERE org_id = ? AND client_id = ? AND data_json LIKE ?', [orgId, clientId, '%"employeeNo":"%']);
  for (const r of rows) {
    const data = safeParse(r.data_json);
    if (data?.employeeNo !== externalUserId) continue;
    await db.run('UPDATE member_import_rows SET data_json = ?, updated_at = ? WHERE id = ? AND org_id = ?',
      [JSON.stringify({ ...data, employeeNo: null }), nowIso(), r.id, orgId]);
  }
}

/**
 * The member now has a login (they claimed the gym's record, or linked an
 * account to it). Their mapping, scans and visits were recorded under the
 * member alone; put the account on them, so the next scan finds the visit
 * they are in the middle of and their history stays one history.
 * Runs inside the claim's transaction.
 */
export async function attachAccount(tx, { orgId, clientId, userId }) {
  const inside = await tx.q(
    "SELECT * FROM gym_presence_sessions WHERE org_id = ? AND client_id = ? AND user_id IS NULL AND status = 'OPEN'", [orgId, clientId]);
  for (const s of inside) {
    // One open visit per person per branch is a database constraint. If the
    // account is already inside, that visit stands and this one is closed.
    const other = await tx.q1(
      `SELECT id FROM gym_presence_sessions WHERE org_id = ? AND user_id = ? AND status = 'OPEN'
          AND COALESCE(branch_id, '') = ?`, [orgId, userId, s.branch_id || '']);
    if (other) await closeSession(tx, s, { exitedAt: null, reason: 'provider_correction', confidence: 'estimated' });
  }
  for (const table of ['access_member_mappings', 'access_events', 'gym_presence_sessions']) {
    await tx.run(`UPDATE ${table} SET user_id = ? WHERE org_id = ? AND client_id = ? AND user_id IS NULL`, [userId, orgId, clientId]);
  }
}
