// ============================================================
// PEOPLE: who has a Barbell account and who is using it, for the Admin
// Console (routes/consoleUsers.js). Read-only.
//
// Left out everywhere: administrators, the demo gym's made-up members, and
// deleted accounts (they are anonymised; only their number is reported).
//
// What a person logs about their body or food stays out of here: this
// counts that a meal was logged, never what it was.
// ============================================================
import { dayKey, dayStartUtc, shiftDayKey } from '../../utils/time.js';
import { SECURITY_EVENT } from '../securityEvents.js';
import { listDemoOrgIds } from '../demo/seed.js';
import { APP_ACTIVE } from './activity.js';

const LOGIN = SECURITY_EVENT.LOGIN_SUCCEEDED;

// Written only when a person made their own account.
const SELF_SIGNUP = [
  'client_self_registered', 'client_self_registered_pending_gym', 'client_google_registered',
  'client_independent_registered', 'trainer_self_registered_pending_gym', 'org_created', 'org_created_via_google',
];
const FEATURES = {
  Meals: ['meal_logged', 'intel_food_logged'],
  Workouts: ['workout_completed', 'intel_workout_logged', 'cardio_logged'],
  'Check-ins': ['checkin_completed'],
  'Plans and templates': ['workout_template_created', 'workout_assigned', 'program_assigned', 'nutrition_plan_created', 'client_workout_created', 'custom_workout_created'],
  'Members added': ['client_created'],
  Sharing: ['app_share_sent', 'meals_shared', 'workout_shared'],
};
// Events whose user_id is the person who ACTED. An allow-list on purpose:
// a failed sign-in carries the id of the account being tried, and
// 'first_meal_logged' the member's id even when their trainer logged it.
// Neither means the person was here.
const ACTIVE_TYPES = [...new Set([APP_ACTIVE, LOGIN, ...SELF_SIGNUP, ...Object.values(FEATURES).flat(), 'client_profile_updated'])];

const marks = (list) => list.map(() => '?').join(',');
const num = (v) => Number(v || 0);
const parse = (json) => { try { return JSON.parse(json || '{}') || {}; } catch { return {}; } };

export const PEOPLE_STATUS = ['active7', 'quiet', 'never'];
export const PEOPLE_ROLES = ['CLIENT', 'TRAINER', 'GYM_OWNER', 'MANAGER'];

async function realPeople(db) {
  const demo = await listDemoOrgIds(db);
  return {
    sql: `u.role <> 'SUPER_ADMIN' AND u.email NOT LIKE 'deleted-%@deleted.invalid'
          ${demo.length ? `AND (u.org_id IS NULL OR u.org_id NOT IN (${marks(demo)}))` : ''}`,
    params: demo,
  };
}

/** The UTC instant at which the last `days` days, today included, began. */
const windowStart = (days, at) => dayStartUtc(shiftDayKey(dayKey(at), -(days - 1)));

export async function peopleSummary(db, { days = 30, at = new Date() } = {}) {
  const who = await realPeople(db);
  const span = Math.max(days, 30);
  const since = windowStart(span, at);
  const [roles, methods, recent, seen, everSeen, deleted, tracking, devices] = await Promise.all([
    db.q(`SELECT u.role, COUNT(*) AS n FROM users u WHERE ${who.sql} GROUP BY u.role`, who.params),
    db.q(`SELECT u.auth_provider AS method, COUNT(*) AS n FROM users u WHERE ${who.sql} GROUP BY u.auth_provider`, who.params),
    db.q(`SELECT u.created_at FROM users u WHERE ${who.sql} AND u.created_at >= ?`, [...who.params, since]),
    // Ten-minute steps ('2026-12-26T18:3'): few rows, and every timezone's
    // midnight still falls between two of them.
    db.q(`SELECT DISTINCT e.user_id, SUBSTR(e.created_at, 1, 15) AS slot
            FROM events e JOIN users u ON u.id = e.user_id
           WHERE e.type IN (${marks(ACTIVE_TYPES)}) AND e.created_at >= ? AND ${who.sql}`, [...ACTIVE_TYPES, since, ...who.params]),
    db.q1(`SELECT COUNT(DISTINCT e.user_id) AS n FROM events e JOIN users u ON u.id = e.user_id
            WHERE e.type IN (${marks(ACTIVE_TYPES)}) AND ${who.sql}`, [...ACTIVE_TYPES, ...who.params]),
    db.q1(`SELECT COUNT(*) AS n FROM users WHERE email LIKE 'deleted-%@deleted.invalid'`),
    db.q1('SELECT MIN(created_at) AS since FROM events WHERE type = ?', [APP_ACTIVE]),
    db.q(`SELECT e.user_id, e.data_json FROM events e JOIN users u ON u.id = e.user_id
           WHERE e.type IN (?, ?) AND e.created_at >= ? AND ${who.sql}`, [APP_ACTIVE, LOGIN, windowStart(30, at), ...who.params]),
  ]);

  const today = dayKey(at);
  const keys = Array.from({ length: span }, (_, i) => shiftDayKey(today, i - span + 1));
  const signups = new Map(keys.map((k) => [k, 0]));
  const active = new Map(keys.map((k) => [k, new Set()]));
  for (const r of recent) {
    const k = dayKey(new Date(r.created_at));
    if (signups.has(k)) signups.set(k, signups.get(k) + 1);
  }
  for (const r of seen) active.get(dayKey(new Date(`${r.slot}0:00Z`)))?.add(r.user_id);
  const newIn = (n) => keys.slice(-n).reduce((sum, k) => sum + signups.get(k), 0);
  const activeIn = (n) => new Set(keys.slice(-n).flatMap((k) => [...active.get(k)])).size;

  const kinds = {};
  for (const r of devices) {
    const kind = parse(r.data_json).client || 'other';
    (kinds[kind] ||= new Set()).add(r.user_id);
  }
  const total = roles.reduce((sum, r) => sum + num(r.n), 0);
  return {
    total,
    byRole: Object.fromEntries(PEOPLE_ROLES.map((role) => [role, num(roles.find((r) => r.role === role)?.n)])),
    byMethod: Object.fromEntries(methods.map((m) => [m.method || 'local', num(m.n)])),
    byDevice: Object.fromEntries(Object.entries(kinds).map(([k, set]) => [k, set.size])),
    signups: { today: newIn(1), week: newIn(7), month: newIn(30) },
    active: { today: activeIn(1), week: activeIn(7), month: activeIn(30) },
    neverUsed: Math.max(0, total - num(everSeen?.n)),
    deletedAccounts: num(deleted?.n),
    trackingSince: tracking?.since || null,
    series: keys.slice(-days).map((day) => ({ day, signups: signups.get(day), active: active.get(day).size })),
  };
}

export async function listPeople(db, { search = '', role = null, status = null, limit = 50, offset = 0, at = new Date() } = {}) {
  const who = await realPeople(db);
  const where = [who.sql];
  const params = [...who.params];
  if (role) { where.push('u.role = ?'); params.push(role); }
  if (search) {
    const like = `%${search.toLowerCase().replace(/[\\%_]/g, '\\$&')}%`;
    where.push(`(LOWER(u.name) LIKE ? ESCAPE '\\' OR LOWER(u.email) LIKE ? ESCAPE '\\'
                 OR COALESCE(u.phone, c.phone, '') LIKE ? ESCAPE '\\' OR LOWER(COALESCE(o.name, '')) LIKE ? ESCAPE '\\')`);
    params.push(like, like, like, like);
  }
  if (status === 'active7') { where.push('a.last_active >= ?'); params.push(windowStart(7, at)); }
  if (status === 'quiet') { where.push('a.last_active < ?'); params.push(windowStart(7, at)); }
  if (status === 'never') where.push('a.last_active IS NULL');

  const from = `
      FROM users u
      LEFT JOIN organizations o ON o.id = u.org_id
      LEFT JOIN clients c ON c.user_id = u.id
      LEFT JOIN (SELECT user_id, MAX(created_at) AS last_active,
                        SUM(CASE WHEN type = ? THEN 1 ELSE 0 END) AS sign_ins,
                        MAX(CASE WHEN type IN (${marks(SELF_SIGNUP)}) THEN 1 ELSE 0 END) AS joined_self
                   FROM events WHERE type IN (${marks(ACTIVE_TYPES)}) GROUP BY user_id) a ON a.user_id = u.id
     WHERE ${where.join(' AND ')}`;
  const all = [LOGIN, ...SELF_SIGNUP, ...ACTIVE_TYPES, ...params];
  const [count, rows] = await Promise.all([
    db.q1(`SELECT COUNT(*) AS n ${from}`, all),
    db.q(`SELECT u.id, u.name, u.email, COALESCE(u.phone, c.phone) AS phone, u.role, u.active, u.email_verified,
                 u.auth_provider, u.created_at, u.org_id, o.name AS org_name, o.type AS org_type,
                 a.last_active, a.sign_ins, a.joined_self
          ${from} ORDER BY u.created_at DESC, u.id LIMIT ? OFFSET ?`, [...all, limit, offset]),
  ]);
  return { total: num(count?.n), people: rows.map(view) };
}

function view(r) {
  return {
    id: r.id, name: r.name, email: r.email, phone: r.phone || null, role: r.role,
    enabled: num(r.active) === 1, emailVerified: num(r.email_verified) === 1,
    signupMethod: r.auth_provider === 'google' ? 'google' : 'email',
    joinedSelf: num(r.joined_self) === 1,
    joinedAt: r.created_at, lastActiveAt: r.last_active || null, signIns: num(r.sign_ins),
    // Everyone training on their own shares one internal organisation.
    gym: r.org_id && r.org_type !== 'independent' ? { id: r.org_id, name: r.org_name } : null,
    independent: r.org_type === 'independent',
  };
}

export async function getPerson(db, userId, { at = new Date() } = {}) {
  const who = await realPeople(db);
  const row = await db.q1(
    `SELECT u.id, u.name, u.email, COALESCE(u.phone, c.phone) AS phone, u.role, u.active, u.email_verified,
            u.auth_provider, u.created_at, u.org_id, o.name AS org_name, o.type AS org_type, c.onboarding_completed
       FROM users u LEFT JOIN organizations o ON o.id = u.org_id LEFT JOIN clients c ON c.user_id = u.id
      WHERE u.id = ? AND ${who.sql}`, [userId, ...who.params]);
  if (!row) return null;
  const since = windowStart(30, at);
  const [counts, logins, seen] = await Promise.all([
    db.q(`SELECT type, COUNT(*) AS n, MAX(created_at) AS last FROM events
           WHERE user_id = ? AND type IN (${marks(ACTIVE_TYPES)}) GROUP BY type`, [userId, ...ACTIVE_TYPES]),
    db.q('SELECT created_at, data_json FROM events WHERE user_id = ? AND type = ? ORDER BY created_at DESC LIMIT 20', [userId, LOGIN]),
    db.q(`SELECT DISTINCT SUBSTR(created_at, 1, 15) AS slot FROM events
           WHERE user_id = ? AND type IN (${marks(ACTIVE_TYPES)}) AND created_at >= ?`, [userId, ...ACTIVE_TYPES, since]),
  ]);
  const of = (types) => counts.filter((c) => types.includes(c.type));
  const activeDays = new Set(seen.map((s) => dayKey(new Date(`${s.slot}0:00Z`))));
  const today = dayKey(at);
  return {
    ...view({
      ...row,
      last_active: counts.map((c) => c.last).sort().at(-1),
      sign_ins: num(of([LOGIN])[0]?.n),
      joined_self: of(SELF_SIGNUP).length ? 1 : 0,
    }),
    setupFinished: row.role === 'CLIENT' ? num(row.onboarding_completed) === 1 : null,
    usage: Object.entries(FEATURES)
      .map(([label, types]) => ({ label, count: of(types).reduce((sum, c) => sum + num(c.n), 0) }))
      .filter((f) => f.count > 0),
    recentSignIns: logins.map((l) => { const d = parse(l.data_json); return { at: l.created_at, client: d.client || null, method: d.method || null }; }),
    days: Array.from({ length: 30 }, (_, i) => shiftDayKey(today, i - 29)).map((day) => ({ day, active: activeDays.has(day) })),
  };
}
