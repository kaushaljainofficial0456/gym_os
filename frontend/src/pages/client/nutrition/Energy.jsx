/**
 * EATEN AGAINST BURNED. Today is held against what the whole day will burn,
 * not against the hours so far (day.js `energy` says why). When a detail it
 * needs is missing it asks for that detail; it never guesses one.
 */
import { memo } from 'react';
import { Link } from 'react-router-dom';
import { Roll } from '../../../design/motion/roll.jsx';
import { energy, n0 } from './day.js';

const NAMES = { weight: 'weight', height: 'height', age: 'age', sex: 'sex', gender: 'sex' };
const list = (a) => (a.length > 1 ? `${a.slice(0, -1).join(', ')} and ${a[a.length - 1]}` : a[0]);

export default memo(function Energy({ balance, eaten }) {
  if (!balance?.today) return null;
  if (balance.missing?.length) {
    return (
      <Link to="/app/client/profile?section=goal" className="card nt-ask">
        <span><b>See what you burn</b><small>Add your {list(balance.missing.map((k) => NAMES[k] || k))}</small></span>
        <svg className="cl-chev" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6" /></svg>
      </Link>
    );
  }
  // The day's food is on this page already; only the burn comes from there.
  const e = energy({ ...balance, today: { ...balance.today, intakeKcal: eaten } });
  if (!e || (!e.running && !e.eaten)) return null;
  const top = Math.max(e.eaten, e.burn, 1);
  const over = e.gap < 0;
  const parts = [['at rest', e.resting], ['workout', e.moved], ['cardio', e.cardio]].filter(([, v]) => v > 0);
  return (
    <section className="card nt-energy" aria-label="Eaten and burned">
      <h2>Eaten and burned</h2>
      {e.eaten > 0
        ? <p className="nt-energy-say"><b><Roll value={Math.abs(e.gap)} from={Math.abs(e.gap)} /> kcal {over ? 'more' : 'less'}</b> than you {e.running ? 'will burn today' : 'burned'}</p>
        : <p className="nt-energy-say">You will burn about <b>{n0(e.burn)} kcal</b> today</p>}
      {[['Eaten', e.eaten, 'var(--m-nutrition)'], [e.running ? 'Burn by tonight' : 'Burned', e.burn, 'var(--m-energy)']].map(([label, v, color]) => (
        <div key={label} className="nt-energy-row">
          <span>{label}</span><b>{n0(v)}</b>
          <span className="nt-bar" aria-hidden="true" style={{ '--c': color }}><b data-fill style={{ transform: `translateX(${(v / top - 1) * 100}%)` }} /></span>
        </div>
      ))}
      <p className="nt-energy-how">Estimated: {parts.map(([k, v]) => `${n0(v)} ${k}`).join(', ')}</p>
    </section>
  );
});
