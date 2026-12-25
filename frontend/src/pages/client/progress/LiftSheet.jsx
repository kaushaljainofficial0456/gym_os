/** One exercise, session by session. Opened from Strength. */
import { api } from '../../../api.js';
import { useFetch } from '../../../utils.js';
import { useUnits } from '../../../unitsContext.jsx';
import { ErrorState, Modal } from '../../../components/UI.jsx';
import TrendArea from '../../../components/TrendArea.jsx';
import { setText } from './Strength.jsx';
import { daily, fmtDay, relDay } from './model.js';

const one = (v) => (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '');

export default function LiftSheet({ lift, today, onClose }) {
  const u = useUnits();
  const { data, error, reload } = useFetch(() => api(`/tracking/me/progress/exercise/${lift.exerciseId}`), [lift.exerciseId]);
  const history = data?.history || [];
  const weighted = history.some((h) => h.est1rm != null);
  const worth = (h) => (weighted ? h.est1rm : h.reps) || 0;
  const best = history.reduce((a, h) => (a && worth(a) >= worth(h) ? a : h), null);
  const heaviest = history.reduce((a, h) => (a && a.topWeight >= h.topWeight ? a : h), null);
  const points = daily(history.map((h) => ({
    date: h.date, tip: `${setText(h, u)}, ${fmtDay(h.date, today)}`, mark: h.isPr,
    value: weighted ? u.weightNum(h.est1rm, { decimals: 1 }) : h.reps,
  }))).map((p) => ({ ...p, label: fmtDay(p.date) }));

  return (
    <Modal open onClose={onClose} title={lift.exercise} sub={history.length ? `${history.length} session${history.length === 1 ? '' : 's'}` : ' '}>
      {error ? <ErrorState error={error} onRetry={reload} />
        : !data ? <div className="space-y-3" aria-busy="true" aria-label="Loading sessions"><div className="skeleton" style={{ height: 72 }} /><div className="skeleton" style={{ height: 190 }} /></div>
          : !history.length ? <p className="pg-hint">Nothing logged for this exercise yet.</p> : (
            <div className="pg-sheet">
              <dl className="cl-stats">
                <div><dt>Best set</dt><dd>{setText(best, u)}</dd></div>
                {weighted && <div><dt>Heaviest</dt><dd>{u.fmtWeight(heaviest.topWeight, { decimals: 1 })}</dd></div>}
                {weighted && <div><dt>Estimated max</dt><dd>{u.fmtWeight(best.est1rm, { decimals: 1 })}</dd></div>}
              </dl>
              {history.length > 1 && (
                <div>
                  <h3>{weighted ? 'Estimated max' : 'Most reps in a set'}</h3>
                  <TrendArea data={points} snap color="var(--m-strength)" height={170} domain={['auto', 'auto']} axis={one}
                    format={(v) => (weighted ? `${one(v)} ${u.weightUnit}` : `${one(v)} reps`)} name={weighted ? 'Estimated max' : 'Most reps'} />
                  <p className="pg-hint">{weighted ? 'The most you could probably lift once, worked out from each session’s best set. ' : ''}Rings are new bests.</p>
                </div>
              )}
              <div>
                <h3>Sessions</h3>
                <ul className="pg-sessions">
                  {history.slice(-10).reverse().map((h) => (
                    <li key={h.date}>
                      <span>{relDay(h.date, today)}</span>
                      <span>{h.isPr && <em>New best</em>}<b>{setText(h, u)}</b><small>{h.sets} set{h.sets === 1 ? '' : 's'}</small></span>
                    </li>
                  ))}
                </ul>
              </div>
            </div>
          )}
    </Modal>
  );
}
