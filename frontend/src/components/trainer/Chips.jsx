/**
 * A row of choices, one picked: "All · Owes money · Ending soon". The same
 * pills on every owner page, so filtering is learned once. Scrolls sideways
 * on a phone instead of wrapping into a block of buttons.
 */
export default function Chips({ options, value, onChange, label }) {
  return (
    <div className="ws-chips" role="group" aria-label={label}>
      {options.map(([v, text, count]) => (
        <button key={v || 'all'} type="button" aria-pressed={value === v} onClick={() => onChange(v)}>
          {text}{count != null && <b>{count}</b>}
        </button>
      ))}
    </div>
  );
}
