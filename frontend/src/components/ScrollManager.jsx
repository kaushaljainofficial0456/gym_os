/**
 * Where the page is scrolled when you move around the app.
 *
 *   - A new screen opens at the top. (Before, tapping Payments after
 *     scrolling Members opened Payments halfway down.)
 *   - Back and Forward return to where you were on that screen.
 *   - Changing only the ?query or #hash of the same screen (a tab, a filter)
 *     leaves the scroll alone: the screens that want to move do it themselves.
 *
 * BrowserRouter has no <ScrollRestoration>, so this is the small version of
 * it. Positions are kept per history entry, in memory only.
 */
import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

const positions = new Map();   // history entry key -> y

export default function ScrollManager() {
  const loc = useLocation();
  const type = useNavigationType();
  const prev = useRef(loc);

  // The browser's own restoring fights ours (and fires before React draws).
  useEffect(() => {
    if ('scrollRestoration' in window.history) {
      const was = window.history.scrollRestoration;
      window.history.scrollRestoration = 'manual';
      return () => { window.history.scrollRestoration = was; };
    }
    return undefined;
  }, []);

  // Remember where each entry is scrolled to, as the user scrolls. The key
  // switches at commit (below), so a late scroll event from the old screen
  // shrinking can never overwrite where that screen was left.
  const current = useRef(loc.key);
  // Leaving a screen: note where it was, while its page is still drawn (this
  // runs before React changes the page). Scroll events alone are not enough:
  // a browser that is not painting (a background tab) may never send them.
  if (current.current !== loc.key && typeof window !== 'undefined') positions.set(current.current, window.scrollY);
  useEffect(() => {
    const onScroll = () => { positions.set(current.current, window.scrollY); };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useLayoutEffect(() => {
    const before = prev.current;
    prev.current = loc;
    current.current = loc.key;
    if (before.key === loc.key) return undefined;
    if (before.pathname === loc.pathname) return undefined;   // same screen, new ?tab or filter
    if (type === 'POP') {
      const y = positions.get(loc.key);
      if (!y) { window.scrollTo(0, 0); return undefined; }
      // The screen may still be drawing its list: try for up to a second
      // until the page is tall enough to scroll there.
      let tries = 0;
      let timer = 0;
      const attempt = () => {
        const room = document.documentElement.scrollHeight - window.innerHeight;
        if (room >= y || tries > 60) { window.scrollTo(0, Math.min(y, Math.max(0, room))); return; }
        tries += 1;
        timer = window.setTimeout(attempt, 16);
      };
      // After this commit's microtasks (a remembered screen is drawn in one),
      // still before the browser paints.
      queueMicrotask(() => queueMicrotask(attempt));
      return () => window.clearTimeout(timer);
    }
    if (!loc.hash) window.scrollTo(0, 0);
    return undefined;
  }, [loc, type]);

  return null;
}
