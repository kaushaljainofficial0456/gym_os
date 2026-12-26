/** A few short options in a row, one chosen. The mark slides to it. */
import './choice.css';

export default function Choice({ label, value, options, onChange }) {
  const at = options.findIndex(([v]) => v === value);
  return (
    <div className="wk-choice" role="radiogroup" aria-label={label} style={{ '--n': options.length }}>
      <i aria-hidden="true" data-none={at < 0 || undefined} style={{ transform: `translateX(${Math.max(0, at) * 100}%)` }} />
      {options.map(([v, text]) => <button key={v} type="button" role="radio" aria-checked={v === value} onClick={() => onChange(v)}>{text}</button>)}
    </div>
  );
}
