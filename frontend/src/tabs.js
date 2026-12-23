/**
 * THE MAIN SCREENS' CODE AND FIRST READS, started early.
 *
 * Opening the app used to be a queue: the session check, then the shell,
 * then the screen's code, then the screen's data -- four waits on a phone's
 * connection, each starting when the one before had finished. For a returning
 * user all four are known the moment the app starts, so all four start then.
 * Afterwards, once the first screen has settled, the other tabs' code is
 * fetched while the app sits idle, so the first tap on a tab is quick too
 * (warmTabs.js, itself loaded then: this file is in everyone's first download).
 *
 * A signed-out visitor has no stored user and gets none of this
 * (e2e/performance.spec.js holds that).
 */
import { readAhead } from './api.js';

/** By address, so the screen being opened is found by looking it up. */
export const TAB = {
  '/app/trainer': () => import('./pages/trainer/Dashboard.jsx'),
  '/app/trainer/clients': () => import('./pages/trainer/Clients.jsx'),
  '/app/client': () => import('./pages/client/Home.jsx'),
  '/app/client/workout': () => import('./pages/client/Workout.jsx'),
  '/app/client/nutrition': () => import('./pages/client/Nutrition.jsx'),
  '/app/client/progress': () => import('./pages/client/Progress.jsx'),
};

/** What the shell and the first screen will ask for. */
const READS = {
  CLIENT: ['/tracking/me/home', '/intel/coach/brief', '/intel/coach/weekly'],
  '/app/trainer': ['/dashboard/overview', '/dashboard/attention', '/dashboard/pulse'],
  '/app/trainer/clients': ['/clients'],
};

/** `role` is the stored one: nobody signed in, nothing fetched. */
export function startScreen(role, path = window.location.pathname) {
  if (!path.startsWith('/app/')) return;
  TAB[path]?.().catch(() => { /* the screen itself will report it */ });
  readAhead(READS[role] || (role === 'GYM_OWNER' && READS[path]) || []);
}

/** Tabs being fetched for later (warmTabs.js). While there are any, main.jsx
 *  must not reload the page over a download nobody is waiting for. */
export const warming = { now: 0 };
