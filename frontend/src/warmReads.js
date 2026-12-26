/**
 * A SCREEN'S FIRST ANSWER, asked for while nothing is going on, so the
 * screen is full on the frame it opens. It lands in the same memory a visit
 * fills (readCache.js) and follows its rules: anything the app changes
 * empties it, and the screen still asks for a fresh answer when it opens.
 */
import { api } from './api.js';
import { readMark, recall, remember } from './readCache.js';

export function warmReads(paths) {
  for (const path of paths) {
    if (recall(path) !== undefined) continue;
    const mark = readMark();
    // A probe: it was nobody's tap, so it must not sign anyone out.
    api(path, { probe: true }).then((d) => remember(path, d, mark)).catch(() => { /* asked for when it is opened */ });
  }
}
