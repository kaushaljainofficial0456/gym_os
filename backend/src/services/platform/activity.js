// ============================================================
// LAST SEEN: one row per person per day in the existing `events` table
// (type 'app_active'), so the founder can tell who is really using Barbell
// from who only signed up. No migration.
//
// The row's id is made of the day and the user, so two server instances
// noting the same person can only ever update the one row; created_at is
// moved forward to the latest time they were seen that day. Stored: the
// user, their gym, the time and the kind of client. Not the page they were
// on, not the address they came from.
// ============================================================
import { dayKey } from '../../utils/time.js';
import { clientKind } from '../securityEvents.js';

export const APP_ACTIVE = 'app_active';
const EVERY_MS = 10 * 60_000;
const MAX_REMEMBERED = 20_000;
const lastTouch = new Map();

export function resetActivityThrottle() { lastTouch.clear(); }

/** Note that this person is using the app now, at most once per ten
 *  minutes per server instance. Never throws; callers need not await it. */
export async function touchActivity(db, { userId, orgId = null, userAgent = '', at = new Date() }) {
  if (!db || !userId) return;
  const ms = at.getTime();
  const last = lastTouch.get(userId);
  if (last !== undefined && ms - last < EVERY_MS) return;
  if (lastTouch.size >= MAX_REMEMBERED) lastTouch.clear();
  lastTouch.set(userId, ms);
  try {
    await db.run(
      `INSERT INTO events (id, org_id, user_id, type, data_json, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET created_at = excluded.created_at, org_id = excluded.org_id, data_json = excluded.data_json`,
      [`act_${dayKey(at)}_${userId}`, orgId, userId, APP_ACTIVE, JSON.stringify({ client: clientKind(userAgent) }), at.toISOString()]);
  } catch {
    // Usage numbers must never break a request. Let the next one try again.
    lastTouch.delete(userId);
  }
}
