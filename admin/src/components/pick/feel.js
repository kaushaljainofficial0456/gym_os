/** Small shared pieces of how the pickers behave. No other imports, so the
 *  same folder works in the member app and in the Admin Console. */
import { useEffect, useState, useSyncExternalStore } from 'react';

const query = (q) => { try { return window.matchMedia(q); } catch { return null; } };
export const calm = () => !!query('(prefers-reduced-motion: reduce)')?.matches;
/** A tick you can feel, on phones that have one. */
export const tick = () => { try { navigator.vibrate?.(3); } catch { /* not every phone */ } };

const PHONE = '(max-width: 639px)';
const watchPhone = (tell) => {
  const m = query(PHONE);
  m?.addEventListener?.('change', tell);
  return () => m?.removeEventListener?.('change', tell);
};
/** Small screens get a sheet under the thumb, larger ones a panel at the field. */
export const useIsPhone = () => useSyncExternalStore(watchPhone, () => !!query(PHONE)?.matches, () => false);

/** What a field is called on the page, for the top of its sheet: its label
 *  without the field's own words. */
export function labelOf(el) {
  const l = el?.labels?.[0];
  if (!l) return '';
  const first = l.contains(el) ? [...l.childNodes].find((n) => !n.contains(el) && n.textContent.trim()) : l;
  return (first?.textContent || '').trim().replace(/\s*[·*(].*$/, '');
}

/** Keeps something closed on screen until it has finished leaving. */
export function useLeaving(open, ms) {
  const [shown, setShown] = useState(open);
  useEffect(() => {
    if (open) { setShown(true); return undefined; }
    if (!shown) return undefined;
    const t = setTimeout(() => setShown(false), calm() ? 0 : ms);
    return () => clearTimeout(t);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  return { mounted: open || shown, leaving: !open && shown };
}
