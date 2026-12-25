/** Where the day's calories (or protein, carbs, fat) came from: each food by
 *  how much it brought, most first. */
import { useState } from 'react';
import { Empty, Sheet } from '../../../components/UI.jsx';
import { Switcher, Track } from '../progress/parts.jsx';
import '../progress/progress.css';
import { MACROS, dayName, grams, left, n0, ranked } from './day.js';

const ALL = [{ key: 'calories', label: 'Calories', color: 'var(--m-nutrition)' }, ...MACROS];

export default function BreakdownSheet({ open, day, today, meals, eaten, target, onClose, onTarget }) {
  const [key, setKey] = useState('calories');
  const what = ALL.find((x) => x.key === key);
  const { rows } = ranked(meals, key);
  const say = (k, v) => (k === 'calories' ? n0(v) : `${grams(v)} g`);
  const l = left(target?.[key], eaten[key]);
  return (
    <Sheet open={open} onClose={onClose} title={dayName(day, today)} wide>
      <div className="nt-sheet pg-sheet nt-break">
        <Switcher label="Show" value={key} onChange={setKey} options={ALL.map((x) => ({ key: x.key, label: x.label, value: say(x.key, eaten[x.key]) }))} />
        {l.has && <p>{l.over ? `${say(key, l.amount)} over` : `${say(key, l.amount)} left`} of {say(key, target[key])}{key === 'calories' ? ' kcal' : ''} <button type="button" className="pg-link" onClick={onTarget}>Change target</button></p>}
        {rows.length ? (
          <ol key={key}>
            {rows.map((r) => (
              <li key={r.id}>
                <span>{r.name}{r.times > 1 && <small> ×{r.times}</small>}</span><b>{say(key, r.value)}</b>
                <Track percent={(r.value / rows[0].value) * 100} color={what.color} label={`${Math.round(r.share * 100)}%`} /><small>{Math.round(r.share * 100)}%</small>
              </li>
            ))}
          </ol>
        ) : <Empty art="bowl" title="Nothing logged" hint="Foods show up here once you log them." />}
      </div>
    </Sheet>
  );
}
