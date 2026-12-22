// ============================================================
// LINK AN EXISTING BARBELL ACCOUNT TO A MEMBER THE GYM IMPORTED.
//
// The person already has a Barbell login (their own workouts, meals and
// profile). The gym separately added them from its member list (a clients
// row with no user_id, holding the gym's memberships, payments and
// check-ins). Linking makes these ONE member, without a second account and
// without touching anything the person owns:
//
//   - their users row (name, email, phone, password) is never changed,
//     except users.org_id, which says which gym they belong to;
//   - their own clients row stays THE member record. The gym's rows
//     (memberships, payments, check-ins, notes, invites, import history)
//     are moved onto it, so dates and payment history are kept exactly;
//   - gym-side fields (trainer, emergency contact, the gym's copy of the
//     name/phone/email) are filled in only where the person's record is
//     empty: never overwritten;
//   - the gym's now-empty row is removed. If ANY of its rows could not be
//     moved (a clash on a unique key), nothing is changed at all.
//
// WHO MAY LINK. Only the account holder, signed in, and only after proving
// they control the email address the GYM has for this member (or holding
// the gym's single-use invite when the gym has no email). Staff can send
// the invitation; they can never pick the account (see memberClaim.js).
//
// ONE GYM PER ACCOUNT. clients.user_id is unique and users.org_id is a
// single gym, so an account that already belongs to ANOTHER real gym is
// refused (as QR joining does): it leaves that gym first. An independent
// account (training alone) is moved into the gym, history included,
// exactly as joining by QR does.
// ============================================================
import { id, now } from '../../ids.js';
import { syncPrimaryMembership } from '../enterprise/gymMemberships.js';
import { isIndependentOrg } from '../orgKind.js';
import { audit } from '../manager/audit.js';
import { attachAccount } from '../access/identity.js';
import { lockMemberWrites } from './importEngine.js';
import { runWithOrg } from '../../db.js';

/** One-row-per-member tables whose row for the gym's copy is a default
 *  that the person's own row supersedes (import creates an empty profile). */
const SUPERSEDED_BY_OWN_ROW = new Set(['client_profiles']);

/** Gym-side fields copied onto the person's record only where it is empty. */
const GYM_FIELDS = ['trainer_id', 'emergency_contact_name', 'emergency_contact_phone', 'referral_source', 'registration_notes', 'display_name', 'phone', 'email'];

const REASONS = {
  not_member_account: 'Only a member account can hold a gym membership. Sign in with your member account.',
  inactive: 'This account is switched off. Contact Barbell support.',
  other_gym: 'Your Barbell account already belongs to another gym. A Barbell account can belong to one gym at a time: leave that gym in the app first, then use this link again.',
  used: 'This membership is already linked to a Barbell account.',
  merge_conflict: 'This membership could not be linked automatically. Nothing was changed. Ask the front desk to contact Barbell support.',
};
export const linkReasonText = (reason) => REASONS[reason] || REASONS.used;

/** Every (table, column) that points at a clients row: foreign keys to
 *  clients, plus any column named client_id (some tables carry the id with
 *  no constraint). Read from the live database, so a table added later is
 *  never left behind. */
export async function clientRefs(tx) {
  const out = new Map();
  if (tx.driver === 'postgres') {
    const rows = await tx.q(
      `SELECT c.conrelid::regclass::text AS tbl, a.attname AS col
         FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey)
        WHERE c.contype = 'f' AND c.confrelid = to_regclass('clients')
       UNION
       SELECT k.table_name AS tbl, k.column_name AS col
         FROM information_schema.columns k
         JOIN information_schema.tables t ON t.table_schema = k.table_schema AND t.table_name = k.table_name AND t.table_type = 'BASE TABLE'
        WHERE k.column_name = 'client_id' AND k.table_schema = current_schema()`);
    for (const r of rows) out.set(`${r.tbl}.${r.col}`, { table: r.tbl, column: r.col });
  } else {
    const tables = await tx.q(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'`);
    for (const { name } of tables) {
      if (!/^[A-Za-z0-9_]+$/.test(name)) continue;
      for (const fk of await tx.q(`PRAGMA foreign_key_list(${name})`)) {
        if (fk.table === 'clients') out.set(`${name}.${fk.from}`, { table: name, column: fk.from });
      }
      for (const c of await tx.q(`PRAGMA table_info(${name})`)) {
        if (c.name === 'client_id') out.set(`${name}.client_id`, { table: name, column: 'client_id' });
      }
    }
  }
  out.delete('clients.id');
  return [...out.values()].filter((r) => r.table !== 'clients' && /^[A-Za-z0-9_."]+$/.test(r.table) && /^[A-Za-z0-9_]+$/.test(r.column));
}

let spSeq = 0;
/** Move every row of `fromId` onto `intoId`; throws merge_conflict (after
 *  the caller's transaction rolls back) if anything would be lost. */
async function moveRows(tx, fromId, intoId) {
  const moved = {};
  const blocked = [];
  for (const { table, column } of await clientRefs(tx)) {
    const sp = `lnk_${++spSeq}`;
    await tx.run(`SAVEPOINT ${sp}`);
    try {
      const r = await tx.run(`UPDATE ${table} SET ${column} = ? WHERE ${column} = ?`, [intoId, fromId]);
      await tx.run(`RELEASE SAVEPOINT ${sp}`);
      if (r.changes) moved[table] = (moved[table] || 0) + r.changes;
    } catch (e) {
      await tx.run(`ROLLBACK TO SAVEPOINT ${sp}`);
      await tx.run(`RELEASE SAVEPOINT ${sp}`);
      if (SUPERSEDED_BY_OWN_ROW.has(table)) continue;
      blocked.push({ table, column, error: String(e?.message || e).slice(0, 160) });
    }
  }
  // Nothing may be left on the gym's row except a superseded default.
  for (const { table, column } of await clientRefs(tx)) {
    if (SUPERSEDED_BY_OWN_ROW.has(table)) continue;
    const left = await tx.q1(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`, [fromId]);
    if (Number(left?.n || 0) > 0 && !blocked.some((b) => b.table === table)) blocked.push({ table, column, error: 'rows left' });
  }
  if (blocked.length) throw Object.assign(new Error('merge_conflict'), { reason: 'merge_conflict', blocked });
  return moved;
}

/**
 * Link `userId`'s account to the gym's member record `clientId` in `orgId`.
 * The caller has already proven the person controls the gym's contact for
 * this member. `invite` (optional) is consumed in the same transaction.
 * Returns { ok, clientId, merged } or { ok: false, reason }.
 */
export async function linkExistingAccount(db, { userId, orgId, clientId, invite = null, via, ip }) {
  const ts = now();
  try {
    // No inherited context: requireAuth runs the request under the CALLER's
    // gym (often the independent org), and on Postgres that context would
    // hide this gym's record and the caller's own user row from each other.
    // Every query below names its rows by id and org itself.
    const out = await runWithOrg(null, () => db.tx(async (tx) => {
      // One link at a time per person and per gym (in that order, always),
      // so two taps, two devices or two gyms cannot both win.
      if (tx.driver === 'postgres') await tx.q1('SELECT pg_advisory_xact_lock(hashtext(?))', [`account-link:${userId}`]);
      await lockMemberWrites(tx, orgId);

      const rec = await tx.q1('SELECT * FROM clients WHERE id = ? AND org_id = ?', [clientId, orgId]);
      if (!rec) throw Object.assign(new Error('used'), { reason: 'used' });
      if (rec.user_id) {
        if (rec.user_id === userId) return { clientId: rec.id, already: true };
        throw Object.assign(new Error('used'), { reason: 'used' });
      }
      if (invite) {
        const won = await tx.run(
          `UPDATE member_invites SET status = 'CONSUMED', consumed_at = ?, consumed_user_id = ?
            WHERE id = ? AND client_id = ? AND status = 'AVAILABLE' AND expires_at >= ?`, [ts, userId, invite.id, clientId, ts]);
        if (won.changes !== 1) throw Object.assign(new Error('used'), { reason: 'used' });
      }

      const user = await tx.q1('SELECT id, role, active, org_id, email FROM users WHERE id = ?', [userId]);
      if (!user || user.role !== 'CLIENT') throw Object.assign(new Error('role'), { reason: 'not_member_account' });
      if (!Number(user.active)) throw Object.assign(new Error('inactive'), { reason: 'inactive' });
      const mine = await tx.q1('SELECT * FROM clients WHERE user_id = ?', [userId]);
      const homeOrg = mine?.org_id || user.org_id || null;
      if (homeOrg && homeOrg !== orgId && !(await isIndependentOrg(tx, homeOrg))) {
        throw Object.assign(new Error('other_gym'), { reason: 'other_gym' });
      }

      let finalId;
      let moved = {};
      if (!mine) {
        // An account with no member record anywhere: it simply takes this one.
        const took = await tx.run('UPDATE clients SET user_id = ?, onboarding_declined_at = NULL WHERE id = ? AND user_id IS NULL', [userId, rec.id]);
        if (took.changes !== 1) throw Object.assign(new Error('used'), { reason: 'used' });
        finalId = rec.id;
      } else {
        finalId = mine.id;
        const sets = GYM_FIELDS.filter((f) => rec[f] != null && rec[f] !== '' && (mine[f] == null || mine[f] === ''));
        // The import marker is unique: free it on the gym's row first.
        await tx.run('UPDATE clients SET import_row_id = NULL WHERE id = ?', [rec.id]);
        await tx.run(
          `UPDATE clients SET ${[...sets.map((f) => `${f} = ?`), 'import_row_id = COALESCE(import_row_id, ?)', 'onboarding_declined_at = NULL'].join(', ')} WHERE id = ?`,
          [...sets.map((f) => rec[f]), rec.import_row_id || null, mine.id]);
        // Postgres: the gym's rows are moved with THIS gym's context set.
        // Tables with a strict policy (health_declarations) are invisible
        // without it, so their rows would be neither moved nor counted as
        // left behind, and the DELETE below would cascade them away.
        if (tx.driver === 'postgres') await tx.q1("SELECT set_config('app.org_id', ?, true)", [orgId]);
        try {
          moved = await moveRows(tx, rec.id, mine.id);
        } finally {
          if (tx.driver === 'postgres') await tx.q1("SELECT set_config('app.org_id', '', true)");
        }
        const gone = await tx.run('DELETE FROM clients WHERE id = ? AND user_id IS NULL', [rec.id]);
        if (gone.changes !== 1) throw Object.assign(new Error('used'), { reason: 'used' });
        if (mine.org_id !== orgId) {
          // Training alone until now: the account moves into the gym with its
          // whole history, as joining by QR does (enrollment.js).
          await tx.run(`UPDATE clients SET org_id = ?, status = 'ON_TRACK' WHERE id = ?`, [orgId, mine.id]);
          if (!moved.client_gym_periods) {
            await tx.run('INSERT INTO client_gym_periods (id, client_id, org_id, joined_at, created_at) VALUES (?, ?, ?, ?, ?)', [id('cgp'), mine.id, orgId, ts, ts]);
          }
        }
      }
      await tx.run('UPDATE users SET org_id = ? WHERE id = ?', [orgId, userId]);
      await attachAccount(tx, { orgId, clientId: finalId, userId });
      await syncPrimaryMembership(tx, { userId, orgId, role: 'CLIENT' });
      // Every other open link for this member stops working.
      await tx.run(`UPDATE member_invites SET status = 'REVOKED' WHERE client_id = ? AND status = 'AVAILABLE'`, [finalId]);
      await audit(tx, { orgId, actor: { id: userId, role: 'CLIENT' }, action: 'member.account_linked', entityType: 'member', entityId: finalId, ip,
        after: { via, inviteId: invite?.id || null, gymRecord: rec.id, memberRecord: finalId, merged: !!mine, movedFromIndependent: !!mine && mine.org_id !== orgId, moved } });
      return { clientId: finalId, merged: !!mine };
    }));
    return { ok: true, ...out };
  } catch (e) {
    if (e?.reason) return { ok: false, reason: e.reason, blocked: e.blocked };
    throw e;
  }
}

/** Unclaimed members of `orgId` whose gym email is `email` (at most two:
 *  one is a match, two is ambiguous and needs the gym's invite instead). */
export async function unclaimedByEmail(db, orgId, email) {
  if (!orgId || !email) return [];
  return db.q(`SELECT id, display_name, email FROM clients WHERE org_id = ? AND user_id IS NULL AND LOWER(email) = ? AND status != 'INACTIVE' ORDER BY created_at LIMIT 2`,
    [orgId, String(email).toLowerCase().trim()]);
}
