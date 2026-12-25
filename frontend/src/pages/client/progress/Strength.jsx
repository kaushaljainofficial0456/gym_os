/** Strength: each lift trained in the period, what it was and what it is.
 *  Compared on estimated max, so 100 kg x 4 beats 100 kg x 2 and one light
 *  day is not lost strength (the server takes the best of three). */
import { useState } from 'react';
import { useUnits } from '../../../unitsContext.jsx';
import Art from '../../../components/Art.jsx';
import { ChevronRightIcon } from '../../../components/UI.jsx';
import { Section, Figure, Change, Roll, Spark, Nothing } from './parts.jsx';
import { midSentence, periodName, relDay } from './model.js';

const SHOWN = 6;

/** "100 kg × 4", or "26 reps" for an exercise without weight. */
export const setText = (s, u, kind = s.weight > 0 ? 'weight' : 'reps') => (kind === 'weight'
  ? `${u.fmtWeight(s.weight, { decimals: 1 })} × ${Math.round(s.reps)}`
  : `${Math.round(s.reps)} reps`);

export default function Strength({ intel, sectionRef, onOpen }) {
  const u = useUnits();
  const [all, setAll] = useState(false);
  const { strength, period, today } = intel;
  const { lifts, latestBest: latest, newBestCount, newBestsBefore } = strength;
  const name = periodName(period.days);
  const trained = lifts.filter((l) => l.sessions > 0);
  const rows = all ? [...trained, ...lifts.filter((l) => !l.sessions)] : trained.slice(0, SHOWN);

  if (!lifts.length) {
    return (
      <Section id="strength" title="Strength" innerRef={sectionRef}>
        <div className="card pg-card"><Nothing icon="trophy">Each exercise you log gets its best set and its progress here.</Nothing></div>
      </Section>
    );
  }
  return (
    <Section id="strength" title="Strength" innerRef={sectionRef}>
      {latest && (
        <button type="button" className="card pg-best" onClick={() => onOpen(latest)}>
          <span>
            <small>Latest new best</small>
            <b>{latest.exercise}</b>
            <em>{setText(latest, u)}, {midSentence(relDay(latest.date, today))}</em>
          </span>
          <Art name="trophy" size={92} />
        </button>
      )}
      <div className="card pg-card">
        <Figure
          unit={newBestCount === 1 ? 'new best' : 'new bests'}
          note={newBestsBefore == null ? `in the last ${name}` : `${newBestsBefore} the ${name} before`}
        >
          <Roll value={newBestCount} />
        </Figure>
        {!trained.length && !all && <p className="pg-hint">No lifts logged in this period.</p>}
        {rows.length > 0 && (
          <ul className="pg-lifts">
            {rows.map((l) => <Lift key={l.exerciseId} l={l} u={u} today={today} onOpen={onOpen} />)}
          </ul>
        )}
        {(lifts.length > trained.length || trained.length > SHOWN) && (
          <button type="button" className="btn btn-sm w-full mt-3" aria-expanded={all} onClick={() => setAll((v) => !v)}>
            {all ? 'Show fewer' : `Show all ${lifts.length} lifts`}
          </button>
        )}
      </div>
    </Section>
  );
}

function Lift({ l, u, today, onOpen }) {
  const pct = l.change == null ? null : Math.round(l.change);
  return (
    <li>
      <button type="button" onClick={() => onOpen(l)}>
        <span className="pg-lift-main">
          <b>{l.exercise}</b>
          <small>
            <strong>{setText(l.now, u, l.kind)}</strong>{' '}
            {l.from && l.sessions > 0 && l.change !== 0 && <span>was {setText(l.from, u, l.kind)}</span>}
          </small>
        </span>
        <Spark values={l.spark} color="var(--m-strength)" />
        <span className="pg-lift-end">
          {!l.sessions ? <small>{relDay(l.lastDate, today)}</small>
            : pct == null ? <small>First time</small>
              : pct === 0 ? <small>Same</small>
                : <Change value={pct} good="up">{Math.abs(pct)}%</Change>}
          {l.newBest && <em>New best</em>}
        </span>
        <ChevronRightIcon width="15" height="15" className="cl-chev" aria-hidden="true" />
      </button>
    </li>
  );
}
