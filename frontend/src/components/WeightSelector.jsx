/**
 * WeightSelector — weight picker with lb ↔ kg unit switch.
 *
 * Internal storage is always kg; the toggle changes only what is DRAWN.
 *
 * It did not used to. Switching to "lb" called onChange with the pound
 * number, so `form.weight` -- submitted verbatim as `current_weight`, a
 * kilogram field -- became 154 for a 70 kg person, and the wheel then
 * re-converted that 154 and displayed 340. One tap corrupted both the
 * stored value and the number on screen. A unit toggle must never write
 * to the value it is displaying.
 */
import ScrollWheel from './ScrollWheel';
import UnitSwitch from './UnitSwitch.jsx';
import { kgToLb as exactKgToLb, lbToKg as exactLbToKg } from '../units.js';

const KG_MIN = 30;
const KG_MAX = 250;
const LB_MIN = 66;   // ~30 kg
const LB_MAX = 551;  // ~250 kg

/* Whole numbers, because the wheel only offers whole numbers -- but from
   the exact factors in units.js rather than a second rounded constant. */
function kgToLb(kg) { return Math.round(exactKgToLb(kg)); }
function lbToKg(lb) { return Math.round(exactLbToKg(lb)); }

export default function WeightSelector({ value, onChange, t, unit, onUnitChange }) {
  const kgVal = Number(value) || 70;
  const lbVal = kgToLb(kgVal);

  return (
    <div>
      {/* No "Weight" caption here: the question above already asks it. */}
      <UnitSwitch t={t} label="Weight unit" value={unit} onChange={onUnitChange}
        options={[['kg', 'kg'], ['lb', 'lb']]} />

      {/* Wheel */}
      <div className="flex flex-col items-center">
        <ScrollWheel
          value={unit === 'kg' ? kgVal : lbVal}
          onChange={(v) => onChange(unit === 'kg' ? v : lbToKg(v))}
          min={unit === 'kg' ? KG_MIN : LB_MIN}
          max={unit === 'kg' ? KG_MAX : LB_MAX}
          formatItem={(v) => `${v}`}
          label={unit === 'kg' ? 'Weight in kilograms' : 'Weight in pounds'}
          style={{ background: 'transparent' }}
        />
        <div
          className="font-grotesk text-[11px] uppercase tracking-[.14em] mt-1"
          style={{ color: t.faint }}
        >
          {unit}
        </div>
      </div>
    </div>
  );
}
