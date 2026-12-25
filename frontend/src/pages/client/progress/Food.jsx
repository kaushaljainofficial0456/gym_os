/** Food: what a logged day looks like on average, against the target.
 *  Today is drawn but never averaged: it is not over. */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import InfoDot from '../../../components/InfoDot.jsx';
import { shortNumber } from '../../../components/workout/volume.js';
import { Section, Figure, Roll, Switcher, Columns, Nothing } from './parts.jsx';
import { average, blocks, fill, periodName } from './model.js';

const n0 = (v) => Math.round(v).toLocaleString('en-IN');
const signed = (v) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${n0(Math.abs(v))}`;
const list = (xs) => xs.join(', ').replace(/, ([^,]*)$/, ' and $1');

export default function Food({ intel }) {
  const [show, setShow] = useState('calories');
  const { food, period, today, capabilities } = intel;
  const { now, before, targets, balance } = food;
  const name = periodName(period.days);

  const columns = useMemo(() => {
    const cols = blocks(period.since, today);
    const rows = show === 'balance' ? balance.days : food.days;
    // A half-eaten today would drag this week's average down.
    const done = cols[0].size > 1 && rows.length > 1 ? rows.filter((d) => d.date < today) : rows;
    return fill(cols, done, (r) => average(r, show === 'balance' ? 'net' : show));
  }, [food, balance, show, period.since, today]);

  if (!capabilities.nutrition.available) {
    return (
      <Section id="food" title="Food">
        <div className="card pg-card">
          <Nothing icon="food" action={<Link to="/app/client/nutrition" className="btn btn-sm">Log food</Link>}>
            Log what you eat and your daily calories and protein will show here.
          </Nothing>
        </div>
      </Section>
    );
  }

  const target = show === 'balance' ? null : targets?.[show] || null;
  const unit = show === 'protein' ? 'g' : 'kcal';
  const perDay = columns.length && period.days > 31 ? ' a day' : '';
  const format = (v) => `${show === 'balance' ? signed(v) : n0(v)} ${unit}${perDay}`;
  const days = food.days.length;
  const tile = (v, u) => (v == null ? { value: '—' } : { value: n0(v), unit: u });

  return (
    <Section id="food" title="Food">
      <div className="card pg-card">
        <Figure unit={days === 1 ? 'day logged' : 'days logged'} note={before ? `${before.loggedDays} the ${name} before` : `in the last ${name}`}>
          <Roll value={days} />
        </Figure>
        <p className="pg-sub">An average day
          <InfoDot label="balance"><p>Balance is what you ate minus what you burned: your resting energy, your workouts and your cardio. Below zero, you are eating less than you use. Only days with food logged count.</p></InfoDot>
        </p>
        <Switcher
          label="What the chart shows" value={show} onChange={setShow}
          options={[
            { key: 'calories', label: 'Calories', ...tile(now.calories, ''), note: targets?.calories ? `of ${n0(targets.calories)}` : null },
            { key: 'protein', label: 'Protein', ...tile(now.protein, 'g'), note: targets?.protein ? `of ${n0(targets.protein)} g` : null },
            { key: 'balance', label: 'Balance', value: balance.average == null ? '—' : signed(balance.average), note: 'vs burned' },
          ]}
        />
        {show === 'balance' && balance.missing.length > 0 ? (
          <p className="pg-hint">Add your {list(balance.missing)} to see what you burn. <Link to="/app/client/profile" className="pg-link">Open profile</Link></p>
        ) : (
          <>
            <Columns data={columns} color={show === 'balance' ? 'var(--m-energy)' : 'var(--m-nutrition)'} target={target} signed={show === 'balance'}
              format={format} axis={(v) => (show === 'balance' ? `${v > 0 ? '+' : v < 0 ? '−' : ''}${shortNumber(Math.abs(v))}` : shortNumber(v))}
              name={{ calories: 'Calories', protein: 'Protein', balance: 'Eaten minus burned' }[show]} />
            {target != null && <p className="pg-key"><i aria-hidden="true" />Your target, {n0(target)} {unit}</p>}
            <p className="pg-hint">{note({ show, now, targets, balance })}</p>
          </>
        )}
      </div>
    </Section>
  );
}

function note({ show, now, targets, balance }) {
  const n = now.loggedDays;
  if (show === 'balance') {
    if (balance.average == null) return 'Shows after your first full day of logged food.';
    if (Math.abs(balance.average) < 50) return 'You eat about as much as you burn.';
    return `You eat about ${n0(Math.round(Math.abs(balance.average) / 10) * 10)} kcal a day ${balance.average < 0 ? 'less' : 'more'} than you burn.`;
  }
  if (!n) return 'Averages show after your first full day of logged food.';
  const of = `${n} finished day${n === 1 ? '' : 's'}`;
  if (show === 'calories') return targets?.calories ? `Within 10% of your target on ${now.caloriesOnTarget} of ${of}.` : `Average of ${of}.`;
  return targets?.protein ? `Reached 90% of your target or more on ${now.proteinOnTarget} of ${of}.` : `Average of ${of}.`;
}
