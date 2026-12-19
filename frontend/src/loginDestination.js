// Where signing in on /login lands, given the account's real role (from the
// server's login response) and the tab picked on the sign-in screen.
//
// The tab is only a navigation preference. It never grants anything: a
// trainer or client who picks "Manager" still lands in their own app, and
// the Manager Portal itself asks the server (GET /api/manager/session)
// whether this account may use it on every load.

export const ROLE_KEY = 'barbell-last-role';

/** The tab last picked on this device, or null. */
export function readPickedRole() {
  try { return localStorage.getItem(ROLE_KEY); } catch { return null; }
}

/** Should this account open the Manager Portal rather than its usual home?
 *  A MANAGER account always does (it has no other app). A gym owner does
 *  when they picked "Manager". Nobody else does -- including SUPER_ADMIN,
 *  whom the portal refuses. */
export function opensManagerPortal(userRole, pickedRole) {
  return userRole === 'MANAGER' || (userRole === 'GYM_OWNER' && pickedRole === 'MANAGER');
}

/** /login's "already signed in" destination: the usual home, except that a
 *  portal-bound account bound for the workspace goes to the portal. Terms,
 *  gym-join and every other home win unchanged. */
export function loginHome(userRole, pickedRole, home) {
  return home === '/app/trainer' && opensManagerPortal(userRole, pickedRole) ? '/manager' : home;
}
