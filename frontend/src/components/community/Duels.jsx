/**
 * TWO PEOPLE, ONE MEASURE, A FEW DAYS.
 *
 * The bar is a tug of war: each side is as long as its share of what both
 * have done, so who is ahead and by how much is one glance.
 */
import { useState } from 'react';
import Icon from '../Icon.jsx';
import { Avatar } from '../UI.jsx';
import { Roll, Section, Nothing, useSeen } from '../../pages/client/progress/parts.jsx';
import { useUnits } from '../../unitsContext.jsx';
import { useRoom } from './room.js';
import { METRICS, firstName, fmt, fmtVolume, metricValue, plural } from './format.js';

const DAYS = (n) => (n === 7 ? 'a week' : n === 14 ? 'two weeks' : n === 30 ? 'a month' : plural(n, 'day'));

function Side({ who, you, metric, lead, u }) {
  return (
    <div className="cm-side" data-lead={lead || undefined}>
      <Avatar name={who.name} size={42} />
      <b>{you ? 'You' : firstName(who.name)}</b>
      <strong>{metric === 'volume' ? <Roll value={who.value} format={(v) => fmtVolume(v, u)} /> : <Roll value={who.value} />}</strong>
    </div>
  );
}

function Duel({ d }) {
  const u = useUnits();
  const { room, say, reloadTogether, ask } = useRoom();
  const [ref, seen] = useSeen(0.5);
  const [busy, setBusy] = useState(false);
  const { left: a, right: b, metric } = d;
  const m = METRICS[metric];
  const them = b;
  const act = async (run, done) => {
    setBusy(true);
    try { await run(); if (done) say(done); } catch (e) { say(e.message || 'Could not do that', 'error'); }
    await reloadTogether();
    setBusy(false);
  };
  const end = async () => {
    if (await ask({ title: 'End this duel?', body: `You and ${them.name} both stop here, with no result.`, confirmLabel: 'End duel' })) act(() => room.endDuel(d.id));
  };

  if (d.state === 'asked') {
    return (
      <li className="cm-duel is-asked">
        <div className="cm-asked">
          <Avatar name={them.name} size={42} />
          <p><b>{d.incoming ? `${them.name} wants a duel` : `Waiting for ${them.name}`}</b><small>{m.most} in {DAYS(d.days)}</small></p>
        </div>
        {d.incoming ? (
          <div className="cm-two">
            <button type="button" className="btn-secondary" disabled={busy} onClick={() => act(() => room.answerDuel(d.id, false))}>Decline</button>
            <button type="button" className="btn-primary" disabled={busy} onClick={() => act(() => room.answerDuel(d.id, true), 'Duel started')}>Accept</button>
          </div>
        ) : <button type="button" className="pg-link is-quiet" disabled={busy} onClick={() => act(() => room.endDuel(d.id), 'Request withdrawn')}>Withdraw</button>}
      </li>
    );
  }

  const total = a.value + b.value;
  const share = total ? (a.value / total) * 100 : 50;
  const gap = Math.abs(a.value - b.value);
  const ahead = a.value === b.value ? null : a.value > b.value ? a : b;
  const by = metric === 'volume' ? `${fmtVolume(gap, u)} ${u.weightUnit}` : plural(gap, ...m.unit);
  const line = d.state === 'finished'
    ? { won: `You won by ${by}`, lost: `${firstName(b.name)} won by ${by}`, tied: 'A draw' }[d.result]
    : !ahead ? (total ? 'Level' : 'Nothing logged yet') : d.yours ? (ahead === a ? `You lead by ${by}` : `${by} behind`) : `${firstName(ahead.name)} leads by ${by}`;
  return (
    <li className="cm-duel" style={{ '--t': m.color }} data-state={d.state}>
      <header><span>{m.label}{metric === 'volume' && `, ${u.weightUnit}`}</span><span>{d.state === 'finished' ? 'Finished' : d.daysLeft <= 0 ? 'Ends today' : d.daysLeft === 1 ? 'Ends tomorrow' : `${fmt(d.daysLeft)} days left`}</span></header>
      <div className="cm-sides">
        <Side who={a} you={d.yours} metric={metric} lead={ahead === a} u={u} />
        <Side who={b} metric={metric} lead={ahead === b} u={u} />
      </div>
      <div className="cm-tug" ref={ref} role="img" aria-label={`${d.yours ? 'You' : a.name} ${metricValue(metric, a.value, u)}, ${b.name} ${metricValue(metric, b.value, u)}`}>
        <span><i style={{ transform: `translateX(${(seen ? share : 50) - 100}%)` }} /></span>
        <em style={{ transform: `translateX(${seen ? share : 50}%)` }}><u /></em>
      </div>
      <p className="cm-duel-line" data-tone={d.result === 'won' ? 'good' : undefined}>
        {d.result === 'won' && <Icon name="trophy" size={16} strokeWidth={2} />}<span>{line}</span>
        {d.yours && d.state === 'active' && <button type="button" className="pg-link is-quiet" disabled={busy} onClick={end}>End</button>}
      </p>
    </li>
  );
}

export default function Duels() {
  const { t, o, open } = useRoom();
  const n = t.duels.length;
  if (!n && o.memberCount < 2) return null;
  return (
    <Section id="duels" title="Duels" aside={n > 0 && <button type="button" className="pg-link" onClick={() => open('duel')}>New duel</button>}>
      {n === 0 ? (
        <div className="card cm-pad"><Nothing icon="bolt" action={<button type="button" className="btn-secondary" onClick={() => open('duel')}>Start a duel</button>}>Pick one person, one measure and a few days. The higher number wins.</Nothing></div>
      ) : <ul className="cm-duels">{t.duels.map((d) => <Duel key={d.id} d={d} />)}</ul>}
    </Section>
  );
}
