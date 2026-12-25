/**
 * The way into Tournaments from where people already are. In Community it is
 * a full row, always there, because that is where someone goes looking for
 * other people. On Home it is one quiet row that only appears when something
 * is on, and says what: "Winter Cup, live now" rather than "1 live".
 *
 * Home is the app's most-opened screen, so the request waits until the
 * browser is idle, and the last answer is kept for the session so the row is
 * there from the first paint after that. Standalone on purpose: importing the
 * tournament pages here would pull their code and stylesheet into Home.
 */
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import Icon from './Icon.jsx';
import { ChevronRightIcon } from './UI.jsx';

const HUE = { ember: '#FF7A4D', neon: '#FF5FA8', ocean: '#4FB3FF', volt: '#3FD9A4', royal: '#B497FF' };
const CACHE = 'tournament-pulse';
const read = () => { try { return JSON.parse(sessionStorage.getItem(CACHE) || 'null'); } catch { return null; } };

export default function TournamentPulse({ home = false, className = '' }) {
  const [pulse, setPulse] = useState(read);
  useEffect(() => {
    let alive = true;
    const load = () => api('/tournaments/pulse').then((p) => {
      if (!alive) return;
      setPulse(p);
      try { sessionStorage.setItem(CACHE, JSON.stringify(p)); } catch { /* the banner just loads next time */ }
    }).catch(() => {});
    const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 900));
    const cancel = window.cancelIdleCallback || clearTimeout;
    const handle = idle(load, { timeout: 2500 });
    return () => { alive = false; cancel(handle); };
  }, []);

  const { live = 0, upcoming = 0, invites = 0, next = null } = pulse || {};
  const link = !invites && next && live + upcoming === 1 ? `/app/client/tournaments/${next.id}` : '/app/client/tournaments';

  if (home && !live && !upcoming && !invites) return null;
  const title = invites ? 'You were asked to co-host' : next ? next.name : 'Tournaments';
  const sub = invites ? 'Tap to answer'
    : live ? `${live} live now`
      : upcoming ? `${upcoming} coming up`
        : 'Host one at your gym';
  if (home) {
    return (
      <Link to={link} className={`card p-4 flex items-center gap-3.5 ${className}`}>
        <span className="cl-chip" style={{ '--t': 'var(--gold)' }}><Icon name="trophy" size={18} /></span>
        <span className="flex-1 min-w-0">
          <span className="block text-[14px] font-semibold truncate" style={{ color: 'var(--ink)' }}>{title}</span>
          <span className="flex items-center gap-1.5 text-[12px] mt-0.5" style={{ color: 'var(--mute)' }}>
            {live > 0 && !invites && <span aria-hidden="true" className="rounded-full" style={{ width: 6, height: 6, background: 'var(--good)' }} />}
            {live === 1 && !invites ? 'Tournament, live now' : !live && !invites && upcoming === 1 ? 'Tournament, coming up' : sub}
          </span>
        </span>
        <span className="cl-chev"><ChevronRightIcon /></span>
      </Link>
    );
  }
  return (
    <Link to={link} className={`flex items-center gap-3 rounded-2xl px-3.5 py-3 ${className}`}
      style={{ background: `radial-gradient(90% 180% at 100% 0, ${HUE[next?.theme] || '#FFB800'}33, transparent 70%), var(--panel)`, border: '1px solid var(--line)' }}>
      <span className="shrink-0 grid place-items-center rounded-xl" style={{ width: 38, height: 38, color: '#fff', background: `linear-gradient(145deg, ${HUE[next?.theme] || '#FFB800'}, #FF541E)` }}><Icon name="trophy" size={19} /></span>
      <span className="flex-1 min-w-0">
        <span className="block text-[13.5px] font-bold truncate" style={{ color: 'var(--ink)' }}>{title}</span>
        <span className="block text-[12px]" style={{ color: 'var(--mute)' }}>{sub}</span>
      </span>
      <span className="shrink-0" style={{ color: 'var(--faint)' }}>›</span>
    </Link>
  );
}
