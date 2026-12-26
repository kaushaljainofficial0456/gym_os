/**
 * The way into Tournaments from Community: a full row, always there, because
 * that is where someone goes looking for other people. It says what is on:
 * "Winter Cup" rather than "1 live". Home has a quieter row of its own
 * (pages/client/home/Around.jsx) that only appears when something is on.
 * Standalone on purpose: importing the tournament pages here would pull
 * their code and stylesheet into Community.
 */
import { Link } from 'react-router-dom';
import Icon from './Icon.jsx';
import { pulseLink, usePulse } from './tournaments/pulse.js';

const HUE = { ember: '#FF7A4D', neon: '#FF5FA8', ocean: '#4FB3FF', volt: '#3FD9A4', royal: '#B497FF' };

export default function TournamentPulse({ className = '' }) {
  const pulse = usePulse() || {};
  const { live = 0, upcoming = 0, invites = 0, next = null } = pulse;
  const title = invites ? 'You were asked to co-host' : next ? next.name : 'Tournaments';
  const sub = invites ? 'Tap to answer'
    : live ? `${live} live now`
      : upcoming ? `${upcoming} coming up`
        : 'Host one at your gym';
  return (
    <Link to={pulseLink(pulse)} className={`flex items-center gap-3 rounded-2xl px-3.5 py-3 ${className}`}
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
