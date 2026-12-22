import { useEffect } from 'react';

const SITE = 'https://www.barbell.co.in';

function upsert(selector, create) {
  let el = document.head.querySelector(selector);
  const created = !el;
  if (!el) {
    el = create();
    document.head.appendChild(el);
  }
  return { el, created };
}

/**
 * Per-page <title>, description and canonical for the client-rendered public
 * pages (/about, /contact, /demo and the policy pages). The app shell ships
 * one title for every route, so without this each of those pages shows up in
 * search results, and in a shared link, under the same generic name.
 *
 * Everything is put back on unmount, so a gym's white-label title set by
 * BrandProvider, or the shell's own title, is never left behind by a public page.
 */
export default function usePageMeta({ title, description, path }) {
  useEffect(() => {
    const prevTitle = document.title;
    document.title = title;

    const desc = upsert('meta[name="description"]', () => {
      const m = document.createElement('meta');
      m.setAttribute('name', 'description');
      return m;
    });
    const prevDesc = desc.el.getAttribute('content');
    if (description) desc.el.setAttribute('content', description);

    const canon = upsert('link[rel="canonical"]', () => {
      const l = document.createElement('link');
      l.setAttribute('rel', 'canonical');
      return l;
    });
    const prevCanon = canon.el.getAttribute('href');
    if (path) canon.el.setAttribute('href', `${SITE}${path}`);

    return () => {
      document.title = prevTitle;
      if (desc.created) desc.el.remove();
      else if (prevDesc === null) desc.el.removeAttribute('content');
      else desc.el.setAttribute('content', prevDesc);
      if (canon.created) canon.el.remove();
      else if (prevCanon === null) canon.el.removeAttribute('href');
      else canon.el.setAttribute('href', prevCanon);
    };
  }, [title, description, path]);
}
