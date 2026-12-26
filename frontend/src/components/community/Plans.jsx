/** Sessions people have planned, and saying you will be there. */
import { useState } from 'react';
import Icon from '../Icon.jsx';
import { Section, Nothing } from '../../pages/client/progress/parts.jsx';
import { useRoom } from './room.js';
import { Faces } from './bits.jsx';
import { clock, dateShort, dayWord, weekday } from './format.js';

export function PlanWhen({ plan, today }) {
  return <>{dayWord(plan.day, today)}, {clock(plan.time)}</>;
}

export default function Plans() {
  const { room, o, t, me, open, say, putTogether, reloadTogether } = useRoom();
  const [busy, setBusy] = useState(null);
  const go = async (plan) => {
    const on = !plan.youGoing;
    const you = { clientId: o.you, name: me };
    setBusy(plan.id);
    putTogether({ ...t, plans: t.plans.map((p) => (p.id === plan.id ? { ...p, youGoing: on, goingCount: p.goingCount + (on ? 1 : -1), going: on ? [...p.going, you] : p.going.filter((g) => g.clientId !== o.you) } : p)) });
    try { await room.going(plan.id, on); } catch (e) { say(e.message || 'Could not save that', 'error'); }
    await reloadTogether();
    setBusy(null);
  };
  return (
    <Section id="plans" title="Train together" aside={t.plans.length > 0 && <button type="button" className="pg-link" onClick={() => open('plan')}>Plan a session</button>}>
      <div className="card">
        {t.plans.length === 0 ? (
          <div className="cm-pad"><Nothing icon="calendar" action={<button type="button" className="btn-secondary" onClick={() => open('plan')}>Plan a session</button>}>No sessions planned.</Nothing></div>
        ) : (
          <ul className="cm-plans">
            {t.plans.map((p) => (
              <li key={p.id}>
                <button type="button" className="cm-plan" onClick={() => open('planned', { id: p.id })}>
                  <span className="cm-date" aria-hidden="true"><small>{weekday(p.day)}</small><b>{Number(p.day.slice(8))}</b></span>
                  <span className="cm-plan-main">
                    <b>{p.title}</b>
                    <span className="sr-only">{dateShort(p.day)}</span>
                    <small>{p.started ? 'Started at' : dayWord(p.day, t.today) === 'Today' ? 'Today at' : dayWord(p.day, t.today) === 'Tomorrow' ? 'Tomorrow at' : ''} {clock(p.time)}{p.place && <> · {p.place}</>}</small>
                  </span>
                </button>
                <div className="cm-plan-foot">
                  <Faces people={p.going} total={p.goingCount} size={26} max={4} />
                  <span className="cm-plan-n">{p.goingCount} going</span>
                  {p.isYours
                    ? <span className="cm-tag">Your session</span>
                    : <button type="button" className="cm-in" aria-pressed={p.youGoing} disabled={busy === p.id} onClick={() => go(p)}>{p.youGoing && <Icon name="check" size={15} strokeWidth={2.6} />}{p.youGoing ? 'Going' : 'I’m in'}</button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Section>
  );
}
