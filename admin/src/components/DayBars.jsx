import { useState } from 'react';
import { formatInTz } from '../utils.js';

const label = (day) => formatInTz(`${day}T12:00:00Z`, undefined, { time: false });

/** One count per day as bars from zero, with a readout for the day under the
 *  pointer, and the same numbers as a table. */
export default function DayBars({ data, field, unit }) {
  const [at, setAt] = useState(null);
  const max = Math.max(1, ...data.map((d) => d[field]));
  const shown = at !== null ? data[at] : null;
  return (
    <div>
      <div className="daybars-readout" aria-live="polite">
        {shown ? <><strong>{shown[field]}</strong> {unit} on {label(shown.day)}</> : <>Busiest day: <strong>{Math.max(...data.map((d) => d[field]))}</strong></>}
      </div>
      <div className="daybars" onMouseLeave={() => setAt(null)}>
        {data.map((d, i) => (
          <button type="button" key={d.day} tabIndex={-1} aria-label={`${label(d.day)}: ${d[field]} ${unit}`} className={at === i ? 'at' : ''}
            onMouseEnter={() => setAt(i)} onClick={() => setAt(i)}>
            <span style={{ height: d[field] ? `max(3px, ${(d[field] / max) * 100}%)` : 0 }} />
          </button>
        ))}
      </div>
      <div className="day-axis faint"><span>{label(data[0].day)}</span><span>Today</span></div>
      <details className="daybars-table">
        <summary>Show as a table</summary>
        <div><table>
          <thead><tr><th>Day</th><th className="num">{unit}</th></tr></thead>
          <tbody>{[...data].reverse().map((d) => <tr key={d.day}><td>{label(d.day)}</td><td className="num">{d[field]}</td></tr>)}</tbody>
        </table></div>
      </details>
    </div>
  );
}
