/**
 * Load the code of the screens behind the bottom bar while the app is idle,
 * so the first tap on Members, Payments, Workout... opens at once instead of
 * waiting on a download behind a spinner.
 *
 * Only the signed-in layouts call this (a signed-out visitor on /login never
 * downloads app screens; e2e/performance.spec.js holds that). It waits for
 * the browser to be idle and for the page to settle, loads one screen at a
 * time, and skips it all on a slow or data-saver connection.
 */
const idle = (fn) => (typeof window.requestIdleCallback === 'function'
  ? window.requestIdleCallback(fn, { timeout: 4000 })
  : window.setTimeout(fn, 1500));

export function preloadScreens(loaders, { delay = 1200 } = {}) {
  const conn = navigator.connection;
  if (conn?.saveData || /(^|-)2g$/.test(conn?.effectiveType || '')) return () => {};
  let stopped = false;
  const timer = window.setTimeout(() => idle(async () => {
    for (const load of loaders) {
      if (stopped) return;
      try { await load(); } catch { /* a failed preload only means the tap loads it, as before */ }
    }
  }), delay);
  return () => { stopped = true; window.clearTimeout(timer); };
}
