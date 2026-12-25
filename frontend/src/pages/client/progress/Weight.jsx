/** Weight: where it is, which way it is going, how far the goal is, and
 *  the box to log today's. */
import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../../api.js';
import { weightJump } from '../../../utils.js';
import { useUnits } from '../../../unitsContext.jsx';
import { useConfirm } from '../../../components/UI.jsx';
import TrendArea from '../../../components/TrendArea.jsx';
import { Section, Figure, Change, Roll, Track, Nothing } from './parts.jsx';
import { daily, fmtDay, fmtWeekday, fmtWeeks, midSentence, relDay } from './model.js';

const WeightSheet = lazy(() => import('./WeightSheet.jsx'));

const one = (v) => (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '');

export default function Weight({ intel, clientId, onLogged }) {
  const u = useUnits();
  const [history, setHistory] = useState(false);
  const { weight, today, period } = intel;
  const { series, from, current, currentDate, change, goal, direction, trend } = weight;

  const points = useMemo(() => {
    const start = from && from.date < period.since ? from.date : period.since;
    return daily(series.filter((p) => p.date >= start && p.date <= today)).map((p) => ({
      label: fmtDay(p.date),
      tip: `${fmtWeekday(p.date)} ${fmtDay(p.date, today)}`,
      value: p.value == null ? null : u.weightNum(p.value, { decimals: 1 }),
    }));
  }, [series, from, period.since, today, u.system]); // eslint-disable-line react-hooks/exhaustive-deps
  const readings = points.filter((p) => p.value != null).length;

  return (
    <Section id="weight" title="Weight" aside={current != null && (
      <span className="pg-aside">
        {currentDate !== today && <span>Last weighed {midSentence(relDay(currentDate, today))}</span>}
        {clientId && <button type="button" className="pg-link" onClick={() => setHistory(true)}>History</button>}
      </span>
    )}>
      <div className="card pg-card">
        {current == null ? (
          <Nothing icon="chart">Your weight and how it changes will show here once you log it.</Nothing>
        ) : (
          <>
            <Figure
              unit={u.weightUnit}
              note={change == null ? null : change === 0
                ? `Same as ${fmtDay(from.date, today)}`
                : <Change value={change} good={direction}>{u.fmtWeight(Math.abs(change), { decimals: 1 })} {change < 0 ? 'down' : 'up'} since {fmtDay(from.date, today)}</Change>}
            >
              <Roll value={u.weightNum(current, { decimals: 1 })} from={u.weightNum(from?.value ?? current, { decimals: 1 })} format={one} />
            </Figure>

            {readings >= 2
              ? <TrendArea data={points} color="var(--m-body)" height={170} domain={['auto', 'auto']} snap format={(v) => `${one(v)} ${u.weightUnit}`} axis={one} name="Body weight" />
              : <p className="pg-hint">{readings ? 'One more weigh-in in this period and you will see a line.' : `Nothing weighed in this period. The last was ${u.fmtWeight(current, { decimals: 1 })}.`}</p>}

            {goal ? <Goal goal={goal} trend={trend} today={today} u={u} /> : (
              <p className="pg-hint">No target weight set. <Link to="/app/client/profile" className="pg-link">Set one</Link></p>
            )}
          </>
        )}
        {clientId && <LogWeight clientId={clientId} current={current} onLogged={onLogged} />}
      </div>
      {history && (
        <Suspense fallback={null}>
          <WeightSheet clientId={clientId} today={today} onClose={() => setHistory(false)} onChanged={onLogged} />
        </Suspense>
      )}
    </Section>
  );
}

function Goal({ goal, trend, today, u }) {
  const kg = (v) => u.fmtWeight(v, { decimals: 1 });
  const weeks = fmtWeeks(goal.weeksToTarget);
  const pace = !trend ? null
    : trend.flat ? 'Holding steady lately'
      : `${trend.ratePerWeek < 0 ? 'Losing' : 'Gaining'} ${kg(Math.abs(trend.ratePerWeek))} a week lately`;
  return (
    <div className="pg-goal">
      <p className="pg-goal-top">
        <b>{goal.reached ? 'Goal reached' : `${kg(Math.abs(goal.remaining))} to go`}</b>
        {!goal.reached && weeks && <span>{weeks} at this pace</span>}
      </p>
      <Track percent={goal.percent} color="var(--m-body)" label={`${Math.round(goal.percent || 0)} percent of the way from ${kg(goal.start)} to ${kg(goal.target)}`} />
      <p className="pg-goal-ends"><span>Start {kg(goal.start)}</span><span>Goal {kg(goal.target)}{goal.date ? ` by ${fmtDay(goal.date, today)}` : ''}</span></p>
      {pace && <p className="pg-goal-pace">{pace}</p>}
    </div>
  );
}

function LogWeight({ clientId, current, onLogged }) {
  const u = useUnits();
  const [confirm, confirmDialog] = useConfirm();
  const [value, setValue] = useState('');
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null);

  useEffect(() => {
    if (msg?.tone !== 'good') return undefined;
    const t = setTimeout(() => setMsg(null), 2600);
    return () => clearTimeout(t);
  }, [msg]);

  const submit = async (e) => {
    e.preventDefault();
    if (!value.trim()) { setMsg({ text: 'Enter your weight first', tone: 'bad' }); return; }
    // Typed in the reader's unit, stored in kilograms: converted here, at
    // the one place a person entered it. The limits are the server's.
    const kg = u.toKg(value.trim());
    if (!Number.isFinite(kg) || kg <= 0) { setMsg({ text: 'Enter a weight above 0', tone: 'bad' }); return; }
    if (kg > 500 || kg < 20) { setMsg({ text: `That looks too ${kg > 500 ? 'high' : 'low'}. Check it?`, tone: 'bad' }); return; }
    const jump = weightJump(kg, current);
    if (jump != null && !(await confirm({
      title: `Log ${u.fmtWeight(kg)}?`,
      body: `That's ${u.fmtWeight(Math.abs(jump))} ${jump < 0 ? 'below' : 'above'} your last weigh-in (${u.fmtWeight(current)}).`,
      confirmLabel: 'Yes, log it',
      cancelLabel: 'Fix it',
      danger: false,
    }))) return;
    setSaving(true);
    try {
      await api(`/clients/${clientId}/weights`, { method: 'POST', body: JSON.stringify({ weight: kg, source: 'manual' }) });
      setMsg({ text: `Logged ${u.fmtWeight(kg)}`, tone: 'good' });
      setValue('');
      onLogged?.();
    } catch (err) { setMsg({ text: err.message, tone: 'bad' }); }
    setSaving(false);
  };

  return (
    <form onSubmit={submit} className="pg-log" noValidate>
      {confirmDialog}
      <label htmlFor="pg-log-weight">Today&apos;s weight</label>
      <input id="pg-log-weight" type="number" inputMode="decimal" step="0.1" min="0" value={value} placeholder={u.weightUnit}
        onChange={(e) => setValue(e.target.value)} aria-label={u.isImperial ? 'Weight in pounds' : 'Weight in kilograms'} className="input tabular-nums" />
      <button type="submit" className="btn-primary btn-sm" disabled={saving}>{saving ? 'Saving…' : 'Log'}</button>
      {msg && <p role="status" data-tone={msg.tone}>{msg.text}</p>}
    </form>
  );
}
