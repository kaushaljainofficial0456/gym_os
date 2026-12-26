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
import { ChevronRightIcon } from './UI.jsx';
import { pulseLink, usePulse } from './tournaments/pulse.js';

export default function TournamentPulse({ className = '' }) {
  const pulse = usePulse() || {};
  const { live = 0, upcoming = 0, invites = 0, next = null } = pulse;
  const title = invites ? 'You were asked to co-host' : next ? next.name : 'Tournaments';
  const sub = invites ? 'Tap to answer'
    : live ? `${live} live now`
      : upcoming ? `${upcoming} coming up`
        : 'Host one at your gym';
  return (
    <Link to={pulseLink(pulse)} className={`cl-row ${className}`}>
      <span className="cl-chip" style={{ '--t': 'var(--m-strength)' }}><Icon name="trophy" size={18} /></span>
      <span className="flex-1 min-w-0">
        <span className="block text-[15px] font-semibold line-clamp-2 break-words" style={{ color: 'var(--ink)', letterSpacing: '-.014em' }}>{title}</span>
        <span className="block text-[13px]" style={{ color: 'var(--mute)' }}>{sub}</span>
      </span>
      <span className="cl-chev"><ChevronRightIcon /></span>
    </Link>
  );
}
