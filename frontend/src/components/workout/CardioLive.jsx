/**
 * Cardio, live. One panel wherever cardio is running -- on its own, or
 * alongside a lifting session.
 *
 * The machine's settings are on it, with a less and a more: a change is
 * taken a moment after the last tap, and closes the piece you were on, so a
 * run that went from 8 to 10 km/h is costed as both (cardioSession.js). The
 * timer never stops for it.
 *
 * It keeps its own time. The page around it is not drawn again each second.
 */
import { useEffect, useRef, useState } from 'react';
import Icon from '../Icon.jsx';
import Stepper from './Stepper.jsx';
import { clock } from './SessionView.jsx';
import { settingsText, stepFor } from './cardioSession.js';

const clean = (fields, vals) => Object.fromEntries(fields.map((f) => [f.key, vals[f.key]]).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)]));

/** An activity's settings as numbers to turn up and down. */
export function CardioFields({ fields, vals, onChange, idPrefix }) {
  const set = (f, by) => {
    const from = vals[f.key] === '' || vals[f.key] == null ? null : Number(vals[f.key]);
    const to = from == null || Number.isNaN(from) ? Number(f.placeholder) || f.min || 0 : from + by * stepFor(f);
    onChange({ ...vals, [f.key]: String(Math.round(Math.min(f.max ?? Infinity, Math.max(f.min ?? 0, to)) * 10) / 10) });
  };
  return (
    <div className="wk-dials" data-one={fields.length === 1 || undefined}>
      {fields.map((f) => (
        <Stepper key={f.key} label={`${f.label}${f.unit && f.unit !== 'level' ? `, ${f.unit}` : ''}`} name={f.label.toLowerCase()} onStep={(by) => set(f, by)}
          less={vals[f.key] == null || vals[f.key] === '' || Number(vals[f.key]) > (f.min ?? 0)}>
          <input id={`${idPrefix}-${f.key}`} type="number" inputMode="decimal" min={f.min} max={f.max} step="any" value={vals[f.key] ?? ''} placeholder="–" aria-label={`${f.label}${f.unit ? ` in ${f.unit}` : ''}`}
            onChange={(e) => onChange({ ...vals, [f.key]: e.target.value })} />
        </Stepper>
      ))}
    </div>
  );
}

/** Setting an activity up: start it now, or line it up for after another. */
export function CardioSetup({ fields = [], initial = {}, running, onStart, onQueue, idPrefix }) {
  const [vals, setVals] = useState(() => ({ ...initial }));
  const go = running ? onQueue : onStart;
  return (
    <form className="wk-sheet" onSubmit={(e) => { e.preventDefault(); go(clean(fields, vals)); }}>
      {fields.length > 0 && <CardioFields fields={fields} vals={vals} onChange={setVals} idPrefix={idPrefix} />}
      <div className="wk-go is-stack">
        <button type="submit" className="btn-primary btn-lg">{running ? 'Do this next' : <><Icon name="play" size={18} className="wk-solid" />Start now</>}</button>
        {!running && <button type="button" className="btn btn-lg" onClick={() => onQueue(clean(fields, vals))}>Add to a list</button>}
      </div>
    </form>
  );
}

export default function CardioLive({ id, name, before = 0, since, kcalAt, fields = [], currentParams = {}, segments = [], onAdjust, onEnd, next, onNext, idPrefix = 'cardio' }) {
  const [piece, setPiece] = useState(() => Math.max(0, Math.floor((Date.now() - since) / 1000)));
  useEffect(() => {
    const tick = () => setPiece(Math.max(0, Math.floor((Date.now() - since) / 1000)));
    tick();
    const h = setInterval(tick, 1000);
    return () => clearInterval(h);
  }, [since]);

  const [vals, setVals] = useState(currentParams);
  const wait = useRef(0);
  const take = useRef(onAdjust);
  take.current = onAdjust;
  useEffect(() => () => clearTimeout(wait.current), []);
  const change = (v) => {
    setVals(v);
    clearTimeout(wait.current);
    wait.current = setTimeout(() => take.current(clean(fields, v)), 1100);
  };
  const kcal = kcalAt(piece);
  return (
    <section className="card wk-cardio" data-glide aria-label={`Cardio: ${name}`}>
      <div className="wk-cardio__top">
        <div>
          <p>{name}</p>
          <div className="wk-clock is-big" role="timer">{clock(before + piece)}</div>
        </div>
        <p className="wk-cardio__kcal"><Icon name="flame" size={18} /><span><b>{kcal}</b> kcal</span><small>estimated</small></p>
      </div>
      {fields.length > 0 && <CardioFields fields={fields} vals={vals} onChange={change} idPrefix={`${idPrefix}-now`} />}
      {segments.length > 0 && (
        <ol className="wk-pieces-list">
          {segments.map((s, i) => <li key={i}><span>{clock(s.durationSec)}</span>{settingsText(s.params, id)}</li>)}
        </ol>
      )}
      <div className="wk-go">
        <button type="button" className="btn-primary btn-lg" onClick={onEnd}>Finish cardio</button>
        {next && <button type="button" className="btn btn-lg" onClick={onNext}>Next: {next}</button>}
      </div>
    </section>
  );
}
