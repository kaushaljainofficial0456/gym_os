/** The other tabs' code, fetched while the first screen sits idle (see tabs.js). */
import { TAB, warming } from './tabs.js';

const messages = () => import('./pages/trainer/Messages.jsx');
const OWNER_TABS = [TAB['/app/trainer'], TAB['/app/trainer/clients'], () => import('./pages/trainer/Business.jsx'), messages,
  () => import('./pages/trainer/AttendanceHub.jsx'), () => import('./pages/jarvis/JarvisMode.jsx')];
const TRAINER_TABS = [TAB['/app/trainer'], TAB['/app/trainer/clients'], messages];
const CLIENT_TABS = [TAB['/app/client'], TAB['/app/client/nutrition'], TAB['/app/client/workout'], () => import('./pages/client/CommunityHub.jsx'), TAB['/app/client/progress'],
  // What Home's own answer does not already fill, so those tabs open full.
  () => import('./warmReads.js').then((m) => m.warmReads(['/tracking/me/progress/intel?days=30', '/tracking/me/today', '/tracking/me/week', '/tracking/me/week-glance', '/tracking/me/workouts', '/me/permissions']))];

/** One tab at a time, each in its own idle moment. Not on Save-Data or 2G. */
export function warmAll(loaders, { delay = 0 } = {}) {
  const conn = navigator.connection;
  if (conn?.saveData || /(^|-)2g$/.test(conn?.effectiveType || '')) return () => {};
  const queue = [...loaders];
  const idle = window.requestIdleCallback || ((f) => setTimeout(f, 200));
  let stopped = false;
  const next = () => {
    const load = queue.shift();
    if (stopped || !load) return;
    warming.now += 1;
    load().catch(() => { queue.length = 0; }).finally(() => { warming.now -= 1; if (!stopped) idle(next, { timeout: 4000 }); });
  };
  const timer = setTimeout(() => idle(next, { timeout: 4000 }), delay);
  return () => { stopped = true; clearTimeout(timer); };
}

export const warmTabs = (role, opts) => warmAll({ GYM_OWNER: OWNER_TABS, TRAINER: TRAINER_TABS, CLIENT: CLIENT_TABS }[role] || [], opts);
