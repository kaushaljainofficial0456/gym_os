// ============================================================
// PRIVATE CONCERNS -- the one access helper.
//
// Every concern endpoint (create, list, read, photo, status, seen) asks
// this file, and this file asks the visibility table in policy.js.
//
// WHO THE CALLER IS comes from the database, never from the request body
// and never from the token's role/org claims alone:
//   * users.role and users.org_id are read fresh;
//   * a CLIENT must have a clients row in that gym, a TRAINER a trainers
//     row in that gym, an owner must be GYM_OWNER of it;
//   * the gym must be a real gym (organizations.type = 'gym') -- the shared
//     independent pseudo-org is not one;
//   * the session's org claim must match users.org_id. A session switched
//     to another gym (POST /auth/switch-gym) is a per-session context the
//     primary record does not describe, so it gets no concern access at
//     all rather than access decided from two disagreeing sources.
// Anything that does not fit is { kind: 'none' }: sees nothing.
// ============================================================
import { trainerMayView, TRAINER_VISIBLE_CATEGORIES, categoriesFor } from './policy.js';

/**
 * @typedef {object} ConcernActor
 * @property {'client' | 'trainer' | 'owner' | 'none'} kind
 * @property {string | null} userId
 * @property {string | null} gymId
 */

/**
 * @typedef {object} ConcernRow
 * @property {string} id
 * @property {string} org_id
 * @property {string} author_user_id
 * @property {string} category
 * @property {string} message
 * @property {string | null} photo_key
 * @property {number} is_anonymous
 * @property {string} status
 * @property {number} author_unseen_update
 * @property {string} created_at
 * @property {string} updated_at
 * @property {string} status_updated_at
 */

/**
 * @typedef {object} Db
 * @property {(sql: string, params?: unknown[]) => Promise<Record<string, unknown>[]>} q
 * @property {(sql: string, params?: unknown[]) => Promise<Record<string, unknown> | null>} q1
 * @property {(sql: string, params?: unknown[]) => Promise<{ changes: number }>} run
 */

/** @type {ConcernActor} */
const NOBODY = Object.freeze({ kind: 'none', userId: null, gymId: null });

/**
 * Resolve the caller from the database.
 * @param {Db} db
 * @param {{ sub?: string, org?: string | null } | undefined} claims  req.user (verified JWT)
 * @returns {Promise<ConcernActor>}
 */
export async function resolveConcernActor(db, claims) {
  if (!claims?.sub) return NOBODY;
  const user = await db.q1('SELECT id, role, org_id, active FROM users WHERE id = ?', [claims.sub]);
  if (!user || !Number(user.active) || !user.org_id) return NOBODY;
  if ((claims.org || null) !== user.org_id) return NOBODY;
  const org = await db.q1('SELECT type FROM organizations WHERE id = ?', [user.org_id]);
  if (!org || org.type !== 'gym') return NOBODY;

  const userId = String(user.id);
  const gymId = String(user.org_id);
  if (user.role === 'GYM_OWNER') return { kind: 'owner', userId, gymId };
  if (user.role === 'TRAINER') {
    const t = await db.q1('SELECT 1 AS ok FROM trainers WHERE user_id = ? AND org_id = ?', [userId, gymId]);
    return t ? { kind: 'trainer', userId, gymId } : NOBODY;
  }
  if (user.role === 'CLIENT') {
    const c = await db.q1('SELECT 1 AS ok FROM clients WHERE user_id = ? AND org_id = ?', [userId, gymId]);
    return c ? { kind: 'client', userId, gymId } : NOBODY;
  }
  return NOBODY; // MANAGER, SUPER_ADMIN, anything new: no access by default
}

/** @param {ConcernActor} actor */
export function canSubmit(actor) {
  return actor.kind === 'client' || actor.kind === 'trainer';
}

/** Categories this actor may submit (empty if they may not submit).
 *  @param {ConcernActor} actor */
export function submittableCategories(actor) {
  if (actor.kind === 'client' || actor.kind === 'trainer') return categoriesFor(actor.kind);
  return [];
}

/**
 * Which audience the caller reads this concern as, or null for no access.
 * The ONE decision every single-concern endpoint uses -- read, photo,
 * status and seen all go through here.
 *
 * Order matters: the author check comes first, so an author always sees
 * their own concern in full (including as the owner, should an owner ever
 * be an author in future data). A trainer who authored an equipment issue
 * reads it as its author, not as a trainer.
 *
 * @param {ConcernActor} actor
 * @param {Pick<ConcernRow, 'org_id' | 'author_user_id' | 'category'>} concern
 * @returns {'author' | 'owner' | 'trainer' | null}
 */
export function concernAudience(actor, concern) {
  if (actor.kind === 'none' || !actor.userId) return null;
  if (concern.author_user_id === actor.userId) return 'author';
  if (concern.org_id !== actor.gymId) return null;
  if (actor.kind === 'owner') return 'owner';
  if (actor.kind === 'trainer' && trainerMayView(concern.category)) return 'trainer';
  return null;
}

/** @param {ConcernActor} actor @param {Pick<ConcernRow, 'org_id' | 'author_user_id' | 'category'>} concern */
export function canViewConcern(actor, concern) {
  return concernAudience(actor, concern) !== null;
}

/** Only the owner of the concern's gym. Never a trainer, never the author.
 *  @param {ConcernActor} actor @param {Pick<ConcernRow, 'org_id'>} concern */
export function canChangeStatus(actor, concern) {
  return actor.kind === 'owner' && concern.org_id === actor.gymId;
}

/**
 * The SQL filter for a gym-wide list, applied IN THE QUERY (never
 * fetch-then-filter). Owners: the gym. Trainers: the gym AND the
 * allowlisted categories. Anyone else: null (no list at all).
 *
 * @param {ConcernActor} actor
 * @returns {{ where: string, params: string[] } | null}
 */
export function gymListFilter(actor) {
  if (!actor.gymId) return null;
  if (actor.kind === 'owner') return { where: 'org_id = ?', params: [actor.gymId] };
  if (actor.kind === 'trainer') {
    const cats = [...TRAINER_VISIBLE_CATEGORIES];
    return { where: `org_id = ? AND category IN (${cats.map(() => '?').join(', ')})`, params: [actor.gymId, ...cats] };
  }
  return null;
}
