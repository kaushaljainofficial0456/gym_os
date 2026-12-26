/** Group challenges: everyone together, or each member on their own. */
import Icon from '../Icon.jsx';
import { Nothing, Section, Track } from '../../pages/client/progress/parts.jsx';
import { useUnits } from '../../unitsContext.jsx';
import { useRoom } from './room.js';
import { Chevron } from './bits.jsx';
import { METRICS, daysBetween, dateShort, fmt, metricValue, plural } from './format.js';

export function timeLeft(c, today) {
  if (c.status === 'upcoming') return `Starts ${dateShort(c.startDate)}`;
  const d = daysBetween(today, c.endDate);
  if (c.status === 'ended' || d < 0) return `Ended ${dateShort(c.endDate)}`;
  return d === 0 ? 'Ends today' : d === 1 ? 'Ends tomorrow' : `${plural(d, 'day')} left`;
}

export function Challenge({ c, today, onOpen }) {
  const u = useUnits();
  const m = METRICS[c.metric] || METRICS.workouts;
  const together = c.scope === 'community';
  const value = together ? c.value : c.yourValue;
  const percent = together ? c.percent : c.yourPercent;
  const As = onOpen ? 'button' : 'div';
  return (
    <As className="cm-goal" {...(onOpen ? { type: 'button', onClick: onOpen } : {})} style={{ '--t': m.color }}>
      <span className="cl-chip"><Icon name={m.icon} size={18} /></span>
      <span className="cm-goal-main">
        <b>{c.name}</b>
        <small>{together ? 'Everyone together' : 'Each member'} · {timeLeft(c, today)}</small>
        {c.status !== 'upcoming' && <Track percent={percent} color={m.color} label={`${percent}% done`} />}
        <span className="cm-goal-n"><strong>{metricValue(c.metric, value, u)}</strong><span>of {metricValue(c.metric, c.goal, u)}</span></span>
        {!together && c.membersCompleted > 0 && <small>{fmt(c.membersCompleted)} finished</small>}
      </span>
      {onOpen && <Chevron />}
    </As>
  );
}

export default function Challenges() {
  const { room, o, t, open } = useRoom();
  const live = [...(o.challenges?.active || []), ...(o.challenges?.upcoming || [])];
  const over = (o.challenges?.ended || []).slice(0, 2);
  const can = !!o.can?.manageChallenges;
  if (!live.length && !over.length && !can) return null;
  return (
    <Section id="goals" title="Challenges" aside={can && live.length + over.length > 0 && <button type="button" className="pg-link" onClick={() => open('challenge')}>New challenge</button>}>
      <div className="card cm-goals">
        {live.length + over.length === 0
          ? <div className="cm-pad"><Nothing icon="target" action={<button type="button" className="btn-secondary" onClick={() => open('challenge')}>New challenge</button>}>Set one target for the group.</Nothing></div>
          : [...live, ...over].map((c) => <Challenge key={c.id} c={c} today={t.today} onOpen={room.challenge ? () => open('goal', { c }) : undefined} />)}
      </div>
    </Section>
  );
}
