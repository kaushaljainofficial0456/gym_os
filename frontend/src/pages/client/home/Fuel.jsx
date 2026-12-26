/**
 * FOOD AND WATER. The day's rings, the one number that matters (what is
 * left), and what is left of each macro: the top of the Nutrition page, so
 * both say the same thing the same way. Beside it, water you can add
 * without leaving Home.
 */
import { memo, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../../api.js';
import FuelRings from '../../../components/nutrition/FuelRings.jsx';
import Icon from '../../../components/Icon.jsx';
import { Roll, still } from '../../../design/motion/roll.jsx';
import { MACROS, eatenOf, grams, left, n0, nextWaterLitres } from '../nutrition/day.js';

export const Fuel = memo(function Fuel({ nutrition }) {
  const target = nutrition.target || nutrition.plan;
  const eaten = eatenOf(nutrition.meals || []);
  const c = left(target?.calories, eaten.calories);
  const shown = c.has ? c.amount : eaten.calories;
  return (
    <section className="card hm-fuel" data-tour="home-fuel" aria-labelledby="hm-fuel-h">
      <Link className="hm-open" to="/app/client/nutrition" aria-label="Open Nutrition" />
      <div className="hm-fuel-top">
        <div className="hm-fuel-say">
          <h2 id="hm-fuel-h">Food today</h2>
          <p className="hm-big" data-over={c.over || undefined}><Roll value={shown} from={shown} format={n0} /></p>
          <p className="hm-unit">{c.has ? `kcal ${c.over ? 'over' : 'left'}` : 'kcal eaten'}</p>
          {c.has && <p className="hm-of"><b>{n0(eaten.calories)}</b> of {n0(target.calories)}<span> eaten</span></p>}
        </div>
        <FuelRings eaten={eaten} target={target} size={136}>
          {c.has && <span className="hm-pct"><Roll value={c.share * 100} from={c.share * 100} /><small>%</small></span>}
        </FuelRings>
      </div>
      <dl className="hm-macros">
        {MACROS.map((m) => {
          const l = left(target?.[m.key], eaten[m.key]);
          return (
            <div key={m.key} style={{ '--c': m.color }}>
              <dt><i aria-hidden="true" />{m.label}</dt>
              <dd>{grams(l.has ? l.amount : eaten[m.key])}<small> g{!l.has ? '' : l.over ? ' over' : ' left'}</small></dd>
              {l.has && <span className="hm-bar" aria-hidden="true"><b data-fill style={{ transform: `translateX(${(Math.min(1, l.share) - 1) * 100}%)` }} /></span>}
            </div>
          );
        })}
      </dl>
      <Link to={c.has ? '/app/client/nutrition?add=1' : '/app/client/nutrition?target=1'} className={`${c.has ? 'btn' : 'btn-primary'} btn-block hm-log`}>
        {c.has ? <><Icon name="plus" size={17} />Log food</> : 'Set your daily target'}
      </Link>
    </section>
  );
});

/** Ahead of the server while something is being saved, and back in step with
 *  it afterwards. Tap, tap, tap: the last amount is the one that is kept. */
function useWater(home) {
  const { data, reload } = home;
  const [mine, setMine] = useState(null);
  const [failed, setFailed] = useState(false);
  const next = useRef(null); const saving = useRef(false);
  useEffect(() => { if (!saving.current) setMine(null); }, [data]);
  const litres = mine ?? data.water.litres;
  const add = async (d) => {
    const v = nextWaterLitres(litres, d);
    setMine(v); setFailed(false);
    next.current = { date: data.today, litres: v };
    if (saving.current) return;
    saving.current = true;
    try {
      while (next.current) {
        const w = next.current; next.current = null;
        await api(`/tracking/clients/${data.client.id}/water`, { method: 'POST', body: JSON.stringify(w) });
      }
    } catch { next.current = null; setMine(null); setFailed(true); }
    saving.current = false;
    reload({ silent: true });
  };
  return { litres, add, failed };
}

const fmt = (v) => (Math.round(v * 100) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });

/** The card is the glass: it fills as you drink, and the surface swings once
 *  when something is added, then lies still. */
export const Water = memo(function Water({ home }) {
  const { litres, add, failed } = useWater(home);
  const target = home.data.water.target || 3;
  const sea = useRef(null);
  const was = useRef(litres);
  useEffect(() => {
    if (was.current === litres) return;
    was.current = litres;
    if (still()) return;
    sea.current?.querySelectorAll('path').forEach((p, i) => p.animate(
      { transform: ['translateX(0)', `translateX(${i ? 14 : -22}%)`, `translateX(${i ? -6 : 9}%)`, 'translateX(0)'] },
      { duration: 1900 + i * 300, easing: 'cubic-bezier(.3,.6,.3,1)' },
    ));
  }, [litres]);
  return (
    <section className="card hm-tile hm-water" aria-labelledby="hm-water-h">
      <div className="hm-sea" aria-hidden="true" ref={sea} style={{ transform: `translateY(${(1 - Math.min(1, litres / target)) * 100}%)`, opacity: litres ? 1 : 0 }}>
        <svg viewBox="0 0 400 20" preserveAspectRatio="none">
          <path d="M-200 12 Q-150 2 -100 12 T0 12 T100 12 T200 12 T300 12 T400 12 T500 12 T600 12 V22 H-200Z" />
          <path d="M-200 11 Q-140 19 -80 11 T40 11 T160 11 T280 11 T400 11 T520 11 T640 11 V22 H-200Z" />
        </svg>
      </div>
      <h2 id="hm-water-h">Water</h2>
      <p className="hm-num"><Roll value={litres} from={litres} format={fmt} /><small>L</small></p>
      <p className="hm-note" role={failed ? 'alert' : undefined}>{failed ? 'Not saved. Try again.' : `of ${fmt(target)} L`}</p>
      <div className="hm-water-do">
        <button type="button" onClick={() => add(0.25)} aria-label="Add 250 ml of water">+250 ml</button>
        <button type="button" className="is-more" onClick={() => add(0.5)} aria-label="Add 500 ml of water">+500 ml</button>
      </div>
    </section>
  );
});
