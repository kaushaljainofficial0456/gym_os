/** Training: days in the gym, how much was done, and which muscles got it. */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useUnits } from '../../../unitsContext.jsx';
import { shortNumber } from '../../../components/workout/volume.js';
import { MUSCLE_REGIONS, regionForMuscle } from '../../../components/MuscleMap.jsx';
import { Section, Figure, Roll, Switcher, Columns, Nothing } from './parts.jsx';
import { blocks, fill, sum, fmtMinutes, muscleName, periodName } from './model.js';

const count = (n, one, many = `${one}s`) => `${Math.round(n).toLocaleString('en-IN')} ${Math.round(n) === 1 ? one : many}`;

const CLOCK = [15, 30, 60, 120, 180, 240, 300, 600, 1200, 3000];
/** Time for a narrow tile: 42 min, 1:12 h, 14 h. */
const clock = (min) => {
  const m = Math.round(min || 0);
  if (m < 60) return { value: m, unit: 'min' };
  return { value: m < 600 && m % 60 ? `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')}` : Math.round(m / 60), unit: 'h' };
};

export default function Training({ intel }) {
  const u = useUnits();
  const [show, setShow] = useState('sets');
  const { training, period, today, capabilities } = intel;
  const { now, before } = training;
  const name = periodName(period.days);

  const measures = useMemo(() => [
    { key: 'sets', label: 'Sets', read: (d) => d.sets, format: (v) => count(v, 'set'), axis: shortNumber, tile: (v) => ({ value: shortNumber(v) }) },
    {
      key: 'volume', label: now.minutes > 0 ? 'Weight' : 'Weight lifted', read: (d) => u.weightNum(d.volume, { decimals: 0 }) || 0,
      format: (v) => `${Math.round(v).toLocaleString('en-IN')} ${u.weightUnit}`, axis: shortNumber,
      tile: (v) => ({ value: shortNumber(u.weightNum(v, { decimals: 0 }) || 0), unit: u.weightUnit }),
    },
    { key: 'minutes', label: 'Time', read: (d) => d.minutes, format: fmtMinutes, axis: (v) => (v >= 60 ? `${v / 60} h` : v ? `${v} m` : '0'), steps: CLOCK, tile: clock },
  ].filter((m) => m.key === 'sets' || now[m.key] > 0), [u.system, now]); // eslint-disable-line react-hooks/exhaustive-deps
  const active = measures.find((m) => m.key === show) || measures[0];

  const columns = useMemo(() => fill(
    blocks(period.since, today),
    training.days.map((d) => ({ date: d.date, v: active.read(d) })),
    (rows) => sum(rows, 'v') || null,
  ), [training.days, period.since, today, active]);

  if (!capabilities.workouts.available) {
    return (
      <Section id="training" title="Training">
        <div className="card pg-card">
          <Nothing icon="strength" action={<Link to="/app/client/workout" className="btn btn-sm">Start a workout</Link>}>
            Log a workout and your sets, weight lifted and muscles trained will show here.
          </Nothing>
        </div>
      </Section>
    );
  }

  return (
    <Section id="training" title="Training">
      <div className="card pg-card">
        <Figure
          unit={now.trained === 1 ? 'day trained' : 'days trained'}
          note={before ? `${count(before.trained, 'day')} the ${name} before` : `in the last ${name}`}
        >
          <Roll value={now.trained} />
        </Figure>
        {now.sets || now.minutes ? (
          <>
            <Switcher
              label="What the chart shows" value={active.key} onChange={setShow}
              options={measures.map((m) => ({
                key: m.key, label: m.label, ...m.tile(now[m.key]),
                note: before ? `was ${m.tile(before[m.key]).value}${m.key === 'minutes' ? ` ${m.tile(before[m.key]).unit}` : ''}` : null,
              }))}
            />
            <Columns data={columns} color="var(--m-training)" format={active.format} axis={active.axis} steps={active.steps} name={active.label} empty="No training" />
          </>
        ) : <p className="pg-hint">No training logged in this period.</p>}
      </div>
      {training.muscles.length > 0 && <Muscles rows={training.muscles} />}
    </Section>
  );
}

const BODY = [
  <circle key="h" cx="100" cy="26" r="15" />,
  <rect key="n" x="92" y="42" width="16" height="16" rx="4" />,
  <path key="t" d="M70 58 Q100 44 130 58 L126 214 Q100 226 74 214 Z" />,
  <path key="la" d="M60 84 Q54 122 60 150 L56 214 L68 216 L76 150 Z" />,
  <path key="ra" d="M140 84 Q146 122 140 150 L144 214 L132 216 L124 150 Z" />,
  <path key="lg" d="M82 216 Q100 222 118 216 L112 390 Q100 396 88 390 Z" />,
];

/** Sets per muscle: how strongly a region is filled is how many sets it
 *  got. The list beside it says the same in numbers. */
function Muscles({ rows }) {
  const [all, setAll] = useState(false);
  const most = rows[0].sets;
  const byRegion = useMemo(() => {
    const out = {};
    for (const r of rows) { const id = regionForMuscle(r.muscle); if (id) out[id] = (out[id] || 0) + r.sets; }
    return out;
  }, [rows]);
  const peak = Math.max(1, ...Object.values(byRegion));
  const shown = all ? rows : rows.slice(0, 6);
  return (
    <div className="card pg-card pg-muscles">
      <h3>Sets per muscle</h3>
      <div className="pg-muscles-body">
        <div className="pg-body" aria-hidden="true">
          {['front', 'back'].map((view) => (
            <svg key={view} viewBox="40 6 120 388">
              <g className="pg-body-base">{BODY}</g>
              {MUSCLE_REGIONS[view].map((r) => (
                <path key={r.id} d={r.d} className="pg-body-part" style={{ fillOpacity: byRegion[r.id] ? 0.2 + 0.8 * (byRegion[r.id] / peak) : 0 }} />
              ))}
            </svg>
          ))}
        </div>
        <div className="pg-muscles-list">
          <ul>
            {shown.map((r) => (
              <li key={r.muscle}>
                <span>{muscleName(r.muscle)}</span><b className="tabular-nums">{r.sets}</b>
                <i style={{ '--w': r.sets / most }} aria-hidden="true" />
              </li>
            ))}
          </ul>
          {rows.length > 6 && <button type="button" className="pg-link" aria-expanded={all} onClick={() => setAll((v) => !v)}>{all ? 'Show fewer' : `Show all ${rows.length}`}</button>}
        </div>
      </div>
    </div>
  );
}
