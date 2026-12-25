/**
 * THE LARGE TITLE, iOS-STYLE. Each page opens on its big title; on a
 * phone, once that has scrolled under the top bar, the bar shows the title
 * small. Pages render their h1 after their data arrives, so the h1 is
 * looked for as the page fills in, then watched. Used by the owner &
 * trainer workspace, the Manager Portal and the member app.
 */
import { useEffect, useState } from 'react';

export default function useCompactTitle(pathname, { root: frame = '.ws-content', page = '.ws-route' } = {}) {
  const [title, setTitle] = useState('');
  useEffect(() => {
    setTitle('');
    const root = document.querySelector(frame);
    if (!root) return undefined;
    let io = null;
    let watched = null;
    // A page's skeleton has its own h1 that the loaded page replaces, so
    // the heading is re-found whenever the page's DOM changes.
    const watch = () => {
      const h = root.querySelector(`${page} h1`);
      if (h === watched) return;
      io?.disconnect();
      watched = h;
      if (!h) { setTitle(''); return; }
      io = new IntersectionObserver(([e]) => {
        if (!h.isConnected) return;
        // Under the bar, or still further down the page? It reports the
        // moment it leaves, when a slow scroll has it only just under.
        setTitle(e.isIntersecting || e.boundingClientRect.top > window.innerHeight / 2 ? '' : h.textContent.trim());
      }, { rootMargin: '-64px 0px 0px 0px' });
      io.observe(h);
    };
    watch();
    const mo = new MutationObserver(watch);
    mo.observe(root, { childList: true, subtree: true });
    return () => { mo.disconnect(); io?.disconnect(); };
  }, [pathname, frame, page]);
  return title;
}
