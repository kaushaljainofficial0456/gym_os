/**
 * WATER. The card is the glass: it fills as you drink, and the surface
 * swings once when something is added, then lies still.
 *
 * The target is a line to reach, not a ceiling: four litres on a hot day is
 * four litres (nextWaterLitres).
 */
import { memo, useEffect, useRef } from 'react';
import { Glyph } from '../../../components/nutrition/logger/glyphs.jsx';
import { Roll, still } from '../../../design/motion/roll.jsx';
import { nextWaterLitres } from './day.js';

const litres = (v) => (Math.round(v * 100) / 100).toLocaleString('en-IN', { maximumFractionDigits: 2 });

export default memo(function Water({ value, target, onChange }) {
  const wave = useRef(null);
  const was = useRef(value);
  useEffect(() => {
    if (was.current === value) return;
    was.current = value;
    if (still()) return;
    wave.current?.querySelectorAll('path').forEach((p, i) => p.animate(
      { transform: [`translateX(0)`, `translateX(${i ? 14 : -22}%)`, `translateX(${i ? -6 : 9}%)`, 'translateX(0)'] },
      { duration: 1900 + i * 300, easing: 'cubic-bezier(.3,.6,.3,1)' },
    ));
  }, [value]);
  const full = target > 0 ? Math.min(1, value / target) : 0;
  const add = (d) => onChange(nextWaterLitres(value, d));
  return (
    <section className="card nt-water" data-tour="nutrition-water" aria-label="Water">
      <div className="nt-sea" aria-hidden="true" ref={wave} style={{ transform: `translateY(${(1 - full) * 100}%)`, opacity: value ? 1 : 0 }}>
        <svg viewBox="0 0 400 20" preserveAspectRatio="none">
          <path d="M-200 12 Q-150 2 -100 12 T0 12 T100 12 T200 12 T300 12 T400 12 T500 12 T600 12 V22 H-200Z" />
          <path d="M-200 11 Q-140 19 -80 11 T40 11 T160 11 T280 11 T400 11 T520 11 T640 11 V22 H-200Z" />
        </svg>
      </div>
      <div className="nt-water-in">
        <div className="nt-water-say">
          <h2>Water</h2>
          <p><Roll value={value} from={value} format={litres} /><small> of {litres(target)} L</small></p>
        </div>
        <div className="nt-water-do">
          <button type="button" className="is-less" onClick={() => add(-0.25)} disabled={!value} aria-label="Remove 250 ml of water"><Glyph name="minus" size={17} /></button>
          {[250, 500].map((ml) => <button key={ml} type="button" onClick={() => add(ml / 1000)} aria-label={`Add ${ml} ml of water`}>+{ml} ml</button>)}
        </div>
      </div>
    </section>
  );
});
