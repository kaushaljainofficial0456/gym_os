/** Small parts the food sheets share. */
import { Roll } from '../../../design/motion/roll.jsx';
import { MACROS, n0, r1, split } from './day.js';

/** Calories large, then the macros, with where the calories come from as one
 *  bar. Rolls as the amount is changed. */
export function Numbers({ food }) {
  const parts = split(food);
  return (
    <div className="nt-numbers">
      <p><Roll value={food.calories} from={food.calories} format={n0} /><small> kcal</small></p>
      <span className="nt-split" aria-hidden="true">{parts && MACROS.map((m, i) => <i key={m.key} style={{ flexGrow: parts[i], background: m.color }} />)}</span>
      <dl>
        {MACROS.map((m) => (
          <div key={m.key}><dt><i style={{ background: m.color }} aria-hidden="true" />{m.label}</dt><dd><Roll value={food[m.key]} from={food[m.key]} format={(v) => String(r1(v))} /> g</dd></div>
        ))}
      </dl>
    </div>
  );
}

/** A number (or a word) someone types. The text stays theirs while they
 *  type: it can be emptied, and nothing is put back until it is saved. */
export function Field({ label, unit, note, value, onChange, text, ...rest }) {
  return (
    <label className="nt-field">
      <span>{label}</span>
      <span className="nt-field-in">
        <input className="input" type="text" inputMode={text ? undefined : 'decimal'} autoComplete="off" value={value} onChange={(e) => onChange(e.target.value)} {...rest} />
        {unit && <i aria-hidden="true">{unit}</i>}
      </span>
      {note && <small>{note}</small>}
    </label>
  );
}
