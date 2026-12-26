/**
 * THE WEEK SO FAR, against last week: two lines that climb as people finish
 * workouts. Under it, where you stand and who is next.
 */
import { useMemo, useState } from 'react';
import Icon from '../Icon.jsx';
import { Avatar } from '../UI.jsx';
import { niceTicks, monotonePath } from '../TrendArea.jsx';
import { Change, Figure, Roll, useSeen } from '../../pages/client/progress/parts.jsx';
import { useRoom } from './room.js';
import { Go } from './bits.jsx';
import { daysBetween, fmt, ordinal, plural, shiftDay, weekday } from './format.js';

/** Running totals for the seven days from `start`; null after today. */
export function running(activity, start, today) {
  const by = new Map((activity || []).map((d) => [d.date, d.workouts]));
  let sum = 0;
  return Array.from({ length: 7 }, (_, i) => {
    const day = shiftDay(start, i);
    if (daysBetween(day, today) < 0) return null;
    sum += by.get(day) || 0;
    return sum;
  });
}

function Race({ now, before, start }) {
  const [ref, seen] = useSeen();
  const [at, setAt] = useState(null);
  const ticks = niceTicks(0, Math.max(4, ...before, ...now.filter((v) => v != null)), 3);
  const hi = ticks[ticks.length - 1];
  const x = (i) => (i / 6) * 100;
  const y = (v) => 100 - (v / hi) * 100;
  const pts = (list) => list.map((v, i) => [x(i), v]).filter(([, v]) => v != null).map(([a, v]) => [a, y(v)]);
  const line = pts(now);
  const end = line[line.length - 1];
  const read = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width) setAt(Math.max(0, Math.min(6, Math.round(((e.clientX - r.left) / r.width) * 6))));
  };
  const key = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    setAt((i) => Math.max(0, Math.min(6, (i ?? (step > 0 ? -1 : 7)) + step)));
  };
  const day = (i) => weekday(shiftDay(start, i), 'long');
  const said = at == null ? '' : `${day(at)}: ${now[at] == null ? '' : `${fmt(now[at])} this week, `}${fmt(before[at])} last week`;
  return (
    <figure className="ta cm-race" style={{ '--ta': 'var(--m-training)' }} data-wait={!seen || undefined}>
      <div className="ta-y" aria-hidden="true" style={{ height: 150 }}>
        <span className="ta-size">{fmt(hi)}</span>
        {ticks.map((v) => <span key={v} style={{ top: `${y(v)}%` }}>{fmt(v)}</span>)}
      </div>
      <div className="ta-plot" ref={ref} style={{ height: 150 }} tabIndex={0} role="img" aria-label={`Workouts by day, this week and last. ${said}`}
        onPointerMove={read} onPointerDown={read} onPointerLeave={() => setAt(null)} onPointerCancel={() => setAt(null)} onKeyDown={key} onBlur={() => setAt(null)}>
        {ticks.map((v) => <i key={v} className="ta-grid" style={{ top: `${y(v)}%` }} />)}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path className="is-before" d={monotonePath(pts(before))} vectorEffect="non-scaling-stroke" />
          {line.length > 1 && <path className="is-now" d={monotonePath(line)} vectorEffect="non-scaling-stroke" />}
        </svg>
        {end && <span className="ta-dot" style={{ left: `${end[0]}%`, top: `${end[1]}%` }} />}
        {at != null && (
          <>
            <i className="ta-cross" style={{ left: `${x(at)}%` }} />
            <div className="ta-tip" style={{ left: `${x(at)}%`, transform: `translateX(${-x(at)}%)` }}>
              {now[at] != null && <strong>{plural(now[at], 'workout')}</strong>}
              <span>{day(at)}, {fmt(before[at])} last week</span>
            </div>
          </>
        )}
      </div>
      <div className="ta-x" aria-hidden="true">
        {now.map((_, i) => <span key={i} style={{ left: `${x(i)}%`, transform: `translateX(${-x(i)}%)` }}>{weekday(shiftDay(start, i))}</span>)}
      </div>
    </figure>
  );
}

export default function Week() {
  const { o, t, goTab } = useRoom();
  const start = o.pulse?.week?.start;
  const [now, before, was] = useMemo(() => {
    if (!start) return [[], [], 0];
    const a = running(o.activity, start, t.today);
    const b = running(o.activity, shiftDay(start, -7), t.today);
    return [a, b, b[Math.max(0, Math.min(6, daysBetween(start, t.today)))] || 0];
  }, [o.activity, start, t.today]);
  if (!start) return null;
  const done = now.filter((v) => v != null).pop() || 0;
  const diff = done - was;
  const p = o.position;
  const gap = p?.ahead ? p.ahead.value - p.workouts : 0;
  const better = o.memberCount > 1 ? (o.recap?.mostImproved || []).filter((m) => m.delta > 0) : [];
  return (
    <section className="pg-sec cm-week" aria-labelledby="cm-week">
      <div className="card">
        <div className="cm-pad">
          <h2 id="cm-week">This week</h2>
          <Figure unit={done === 1 ? 'workout' : 'workouts'} note={<Change value={diff}>{diff ? `${fmt(Math.abs(diff))} ${diff > 0 ? 'more' : 'fewer'} than by ${weekday(t.today, 'long')} last week` : 'Same as by now last week'}</Change>}><Roll value={done} /></Figure>
          <Race now={now} before={before} start={start} />
          <p className="cm-key" aria-hidden="true"><i />This week<i className="is-before" />Last week</p>
        </div>
        {p?.rank && p.members > 1 && (
          <Go icon="medal" color="var(--m-strength)" title={`You are ${ordinal(p.rank)} of ${fmt(p.members)}`} onClick={() => goTab('ranks')}>
            {plural(p.workouts, 'workout')}{gap > 0 ? `, ${gap} behind ${p.ahead.name}` : p.rank === 1 && p.workouts > 0 ? ', the most of anyone' : ''}
          </Go>
        )}
      </div>
      {better.length > 0 && (
        <div className="card cm-pad cm-better">
          <h3><Icon name="trending" size={16} strokeWidth={2} />Most improved</h3>
          <ul>
            {better.map((m) => <li key={m.clientId}><Avatar name={m.name} size={30} /><b>{m.clientId === o.you ? 'You' : m.name}</b><span>{plural(m.workouts, 'workout')}, {fmt(m.delta)} more than last week</span></li>)}
          </ul>
        </div>
      )}
    </section>
  );
}
