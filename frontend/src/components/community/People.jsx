/** Everyone in the community. A tap opens one person. */
import { useMemo, useState } from 'react';
import Icon from '../Icon.jsx';
import { Avatar, ErrorState, Skeleton } from '../UI.jsx';
import { Nothing } from '../../pages/client/progress/parts.jsx';
import { useRoom } from './room.js';
import { Search } from './bits.jsx';
import { fmt, lastTrained, plural } from './format.js';

export const ROLE = { owner: 'Owner', admin: 'Admin' };

export default function People() {
  const { room, o, t, members, open } = useRoom();
  const [q, setQ] = useState('');
  const [only, setOnly] = useState('all');
  const following = useMemo(() => new Set(members.data?.following || []), [members.data]);
  const list = members.data?.list || [];
  const term = q.trim().toLowerCase();
  const shown = list.filter((m) => (!term || m.name.toLowerCase().includes(term))
    && (only === 'all' || (only === 'following' ? following.has(m.clientId) : m.stats?.lastActive >= t.today)));
  const tools = list.length > 8;

  if (!members.data && members.loading) return <div className="card cm-pad"><Skeleton lines={8} /></div>;
  if (!members.data && members.error) return <ErrorState error={members.error} onRetry={members.reload} />;
  return (
    <>
      <div className="cm-tools">
        {tools
          ? <Search value={q} onChange={setQ} />
          : <p className="cm-count">{plural(list.length, 'member')}</p>}
        {o.can?.invite && <button type="button" className="btn-primary" onClick={() => open('invite')}><Icon name="plus" size={16} strokeWidth={2.4} />Invite</button>}
      </div>
      {tools && (
        <div className="cm-scope" role="radiogroup" aria-label="Who to show">
          {[['all', `Everyone ${fmt(list.length)}`], ['today', 'Trained today'], ...(members.data?.following ? [['following', `Following ${fmt(following.size)}`]] : [])].map(([k, label]) => <button key={k} type="button" role="radio" aria-checked={only === k} onClick={() => setOnly(k)}>{label}</button>)}
        </div>
      )}
      {shown.length === 0 ? (
        <div className="card cm-pad"><Nothing icon="users">{term ? `Nobody called “${q.trim()}”.` : only === 'following' ? 'You are not following anyone yet. Open a person to follow them.' : 'Nobody has trained yet today.'}</Nothing></div>
      ) : (
        <ul className="cm-members">
          {shown.map((m) => (
            <li key={m.clientId}>
              <button type="button" className="card" onClick={() => open('member', { clientId: m.clientId })}>
                <Avatar name={m.name} src={m.avatar} size={44} />
                <span>
                  <b>{m.isYou ? 'You' : m.name}</b>
                  <small>{[ROLE[m.role], following.has(m.clientId) && 'Following', m.gym, m.stats ? lastTrained(m.stats.lastActive, t.today) : 'Stats not shared'].filter(Boolean).join(' · ')}</small>
                </span>
                {m.stats && <span className="cm-month"><strong><em>{fmt(m.stats.workoutsThisMonth)}</em> {m.stats.workoutsThisMonth === 1 ? 'workout' : 'workouts'}</strong><small>this month</small></span>}
              </button>
            </li>
          ))}
        </ul>
      )}
      {room.kind === 'friend' && !tools && !o.can?.invite && <p className="pg-hint cm-under">An owner or admin can invite more people.</p>}
    </>
  );
}
