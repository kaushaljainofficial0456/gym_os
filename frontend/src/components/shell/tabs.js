/* A tab is lit on its own route, or -- when it carries `match` -- on any of
   those route patterns, so a tab can stand for a whole section (the owner's
   Members tab stays lit on Attendance and Live crowd). */
import { matchPath } from 'react-router-dom';

export const isTabActive = (it, pathname) => (it.match
  ? it.match.some((path) => !!matchPath({ path, end: true }, pathname))
  : !!matchPath({ path: it.to, end: !!it.end }, pathname));

/** Which way a page arrives: 'next' (from the right), 'prev' (the left) or null. */
export function wayTo(from, to, type, tabs = []) {
  if (!from || from === to) return null;
  const a = tabs.findIndex((t) => isTabActive(t, from));
  const b = tabs.findIndex((t) => isTabActive(t, to));
  if (a >= 0 && b >= 0 && a !== b) return b > a ? 'next' : 'prev';
  if (from.startsWith(`${to}/`)) return 'prev';
  if (to.startsWith(`${from}/`)) return 'next';
  // Two pages of one section: their order in the section.
  const at = (path) => (a >= 0 && a === b ? tabs[a].match?.findIndex((m) => !!matchPath({ path: m, end: true }, path)) ?? -1 : -1);
  const i = at(from); const j = at(to);
  if (i >= 0 && j >= 0 && i !== j) return j > i ? 'next' : 'prev';
  return type === 'POP' ? 'prev' : 'next';
}
