/**
 * What is on in Tournaments, in one small answer. Home is the app's most
 * opened screen, so the request waits until the browser is idle, and the
 * last answer is kept for the session: the row is there from the first paint
 * after that.
 */
import { useEffect, useState } from 'react';
import { api } from '../../api.js';

const CACHE = 'tournament-pulse';
const read = () => { try { return JSON.parse(sessionStorage.getItem(CACHE) || 'null'); } catch { return null; } };

export function usePulse() {
  const [pulse, setPulse] = useState(read);
  useEffect(() => {
    let alive = true;
    const load = () => api('/tournaments/pulse').then((p) => {
      if (!alive) return;
      setPulse(p);
      try { sessionStorage.setItem(CACHE, JSON.stringify(p)); } catch { /* it just loads next time */ }
    }).catch(() => {});
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 900));
    const cancel = window.cancelIdleCallback || clearTimeout;
    const handle = idle(load, { timeout: 2500 });
    return () => { alive = false; cancel(handle); };
  }, []);
  return pulse;
}

/** Where it leads: the one tournament that is on, or the list. */
export function pulseLink({ live = 0, upcoming = 0, invites = 0, next = null } = {}) {
  return !invites && next && live + upcoming === 1 ? `/app/client/tournaments/${next.id}` : '/app/client/tournaments';
}
