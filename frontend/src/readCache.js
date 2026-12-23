/**
 * WHAT A SCREEN LAST SHOWED, kept for this visit.
 *
 * Every screen used to start from nothing each time it was opened: going
 * Home -> Members -> Home drew the grey placeholders again and waited for
 * the network, though the answer had been on screen seconds before. With a
 * phone's round trip that wait is most of what "the app feels slow" is.
 *
 * So a read that opts in (useFetch's `keep`, a key: the path it reads) is
 * remembered in memory. Opening the screen again shows it at once and asks
 * the server at the same time; the fresh answer replaces it when it lands.
 *
 * What keeps it honest:
 *   - Any change this app makes (every request that is not a read, Jarvis's
 *     included) forgets everything, so a screen never shows the time before
 *     something you just did.
 *   - A read that was already on its way when a change was made is not kept.
 *   - Signing in or out forgets everything. Nothing is written to storage.
 *   - Nothing older than five minutes is shown.
 *
 * Do not opt in a screen that STARTS something from what it reads (a form
 * filled once, a workout session restored): it would start from the old
 * answer and ignore the new one.
 */
const MAX_AGE_MS = 5 * 60_000;

let kept = new Map();
let changes = 0;

/** The remembered answer for a key, or undefined. */
export function recall(key, now = Date.now()) {
  if (!key) return undefined;
  const hit = kept.get(key);
  if (!hit) return undefined;
  if (now - hit.at > MAX_AGE_MS) { kept.delete(key); return undefined; }
  return hit.value;
}

/** Taken before a read is sent; hand it to remember() with the answer. */
export const readMark = () => changes;

export function remember(key, value, mark, now = Date.now()) {
  if (!key || value == null || mark !== changes) return;
  kept.set(key, { value, at: now });
}

/** Something changed (or someone else is signed in): start again. */
export function forgetReads() {
  changes += 1;
  kept = new Map();
}

/* Sent by the app itself on opening a screen; it changes nothing a screen
   shows, so it must not empty the memory on every visit to Home. */
const NOT_A_CHANGE = '/notifications/generate';

export const isChange = (path, method = 'GET') => !/^(get|head)$/i.test(method) && path !== NOT_A_CHANGE;
