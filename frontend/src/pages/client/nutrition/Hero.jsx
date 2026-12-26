/**
 * WHAT IS LEFT. The one number the page is opened for, large, with the
 * day's rings beside it and what is left of each macro under it.
 *
 * While food is being put together the whole card already answers "what if
 * I eat this": the number rolls to what would be left, and the rings and
 * bars show the plate as a paler length ahead. Logging it turns that solid.
 *
 * On a day that is over nothing is "left": it says what was eaten.
 */
import { memo } from 'react';
import FuelRings from '../../../components/nutrition/FuelRings.jsx';
import { Roll } from '../../../design/motion/roll.jsx';
import { MACROS, grams, left, n0 } from './day.js';

export default memo(function Hero({ eaten, after, target, past, note, onOpen, onTarget }) {
  const trying = after.calories !== eaten.calories;
  const c = left(target?.calories, after.calories);
  const counting = !past && c.has;
  const unit = !counting ? 'kcal eaten' : `kcal ${c.over ? 'over' : 'left'}${trying ? ' after this' : ''}`;
  return (
    <section className="card nt-hero" data-tour="nutrition-hero" aria-label="The day's food" data-trying={trying || undefined}>
      <button type="button" className="nt-hero-open" onClick={onOpen} aria-label="See where it came from" />
      <div className="nt-hero-top">
        <div className="nt-hero-say">
          <p className="nt-big" style={{ '--len': n0(counting ? c.amount : eaten.calories).length }}><Roll value={counting ? c.amount : eaten.calories} from={counting ? c.amount : eaten.calories} format={n0} /></p>
          <p className="nt-unit">{unit}</p>
          {c.has
            ? <p className="nt-of">{past ? <>of {n0(target.calories)}</> : <><b>{n0(eaten.calories)}</b> of {n0(target.calories)} eaten</>}</p>
            : <button type="button" className="btn-primary btn-sm nt-set" onClick={onTarget}>Set your daily target</button>}
          {note && <p className="nt-note">{note}</p>}
        </div>
        <FuelRings eaten={eaten} after={after} target={target} size={148}>
          {c.has && <span className="nt-pct"><Roll value={left(target.calories, after.calories).share * 100} from={left(target.calories, after.calories).share * 100} /><small>%</small></span>}
        </FuelRings>
      </div>
      <dl className="nt-macros">
        {MACROS.map((m) => {
          const l = left(target?.[m.key], after[m.key]);
          const now = Math.min(1, left(target?.[m.key], eaten[m.key]).share);
          const plain = past || !l.has;
          return (
            <div key={m.key} style={{ '--c': m.color }}>
              <dt><i aria-hidden="true" />{m.label}</dt>
              <dd><Roll value={plain ? eaten[m.key] : l.amount} from={plain ? eaten[m.key] : l.amount} /><small> g{plain ? '' : l.over ? ' over' : ' left'}</small></dd>
              {l.has && (
                <>
                  <span className="nt-bar" aria-hidden="true">
                    <u style={{ transform: `translateX(${(Math.min(1, l.share) - 1) * 100}%)` }} />
                    <b style={{ transform: `translateX(${(now - 1) * 100}%)` }} />
                  </span>
                  <dd className="nt-macro-of">{grams(eaten[m.key])} of {grams(target[m.key])} g</dd>
                </>
              )}
            </div>
          );
        })}
      </dl>
    </section>
  );
});
