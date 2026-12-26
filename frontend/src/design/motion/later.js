/**
 * LATER: the part of a page nobody can see yet, drawn right after the part
 * they can. A long page drawn in one go holds the phone still for all of
 * it; this way the top is there on the first frame, and the rest is drawn
 * in small slices that give way to a finger.
 */
import { startTransition, useEffect, useState } from 'react';

/** False on the first draw, true once that is on screen. */
export function useLater() {
  const [on, setOn] = useState(false);
  useEffect(() => {
    let t = 0;
    const go = () => startTransition(() => setOn(true));
    const f = requestAnimationFrame(() => { t = setTimeout(go, 0); });
    // A tab in the background gets no frames, and is still to be finished.
    const sure = setTimeout(go, 400);
    return () => { cancelAnimationFrame(f); clearTimeout(t); clearTimeout(sure); };
  }, []);
  return on;
}

/** The same for a part of a page: `<Later>{(rest) => ...}</Later>`. */
export const Later = ({ children }) => children(useLater());
