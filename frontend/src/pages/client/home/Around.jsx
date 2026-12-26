/** Other people, one quiet row each, and only when there is something to
 *  say: a tournament that is on, and the communities this member is in. */
import { memo } from 'react';
import { Link } from 'react-router-dom';
import Icon from '../../../components/Icon.jsx';
import { ChevronRightIcon } from '../../../components/UI.jsx';
import { pulseLink } from '../../../components/tournaments/pulse.js';

function Row({ to, icon, title, sub, live, hue }) {
  return (
    <Link to={to} className="card hm-row">
      <span className="cl-chip" style={{ '--t': `var(--m-${hue})`, '--tb': `var(--m-${hue}-bg)` }}><Icon name={icon} size={19} /></span>
      <span className="hm-row-say"><b>{title}</b><small>{live && <i aria-hidden="true" />}{sub}</small></span>
      <ChevronRightIcon />
    </Link>
  );
}

/** Null when nothing is on: no card advertises a feature on Home. */
export function tournamentRow(pulse) {
  const { live = 0, upcoming = 0, invites = 0, next = null } = pulse || {};
  if (!live && !upcoming && !invites) return null;
  return {
    to: pulseLink(pulse), icon: 'trophy', hue: 'strength', live: live > 0 && !invites,
    title: invites ? 'You were asked to co-host' : next ? next.name : 'Tournaments',
    sub: invites ? 'Tap to answer' : live === 1 ? 'Tournament, live now' : live ? `${live} live now`
      : upcoming === 1 ? 'Tournament, coming up' : `${upcoming} coming up`,
  };
}

export function communityRow(data) {
  const gym = data?.gym?.available && data.gym.joined ? data.gym : null;
  const list = data?.communities || [];
  const total = list.length + (gym ? 1 : 0);
  const invites = data?.invites?.length || 0;
  if (!total && !invites) return null;
  return {
    to: '/app/client/community', icon: 'users', hue: 'recovery', live: invites > 0,
    title: invites ? (invites === 1 ? 'You have an invitation' : `${invites} invitations`)
      : total === 1 ? (gym || list[0]).name : 'Your communities',
    sub: invites ? 'Tap to accept or decline' : total === 1 ? 'Leaderboards, challenges and workouts' : `${total} communities`,
  };
}

export default memo(Row, (a, b) => a.to === b.to && a.title === b.title && a.sub === b.sub && a.live === b.live);
