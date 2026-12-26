/** Body: tape measurements, anything else you track, and photos. */
import { lazy, Suspense, useState } from 'react';
import { useUnits } from '../../../unitsContext.jsx';
import TrendArea from '../../../components/TrendArea.jsx';
import { Section, Change, Nothing } from './parts.jsx';
import { daily, fmtDay, fmtWeekday } from './model.js';
import CustomMetrics from './CustomMetrics.jsx';
import Photos from './Photos.jsx';

const MeasureSheet = lazy(() => import('./MeasureSheet.jsx'));

export const SITES = { waist: 'Waist', chest: 'Chest', arms: 'Arms', thighs: 'Thighs', hips: 'Hips', neck: 'Neck' };
const one = (v) => (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '');

/** Which way is good depends on what this person is after: smaller when
 *  losing, bigger when building (never the waist). Without a goal weight,
 *  neither is. */
export const wanted = (direction, site) => (direction === 'down' ? 'down' : direction === 'up' && site !== 'waist' ? 'up' : null);

export default function Body({ intel, sectionRef, clientId, photos, photosApart, onLogged }) {
  const u = useUnits();
  const [pick, setPick] = useState(null);
  const [sheet, setSheet] = useState(null); // 'add' | 'history'
  const { measurements, today, weight } = intel;
  const sites = Object.keys(SITES).filter((k) => measurements[k]?.length);
  const site = sites.includes(pick) ? pick : sites[0];
  const series = measurements[site] || [];
  const len = (cm) => `${u.lengthNum(cm, { decimals: 1 })} ${u.lengthUnit}`;

  return (
    <Section id="measurements" title="Body" innerRef={sectionRef}
      aside={sites.length > 0 && <button type="button" className="pg-link" onClick={() => setSheet('history')}>History</button>}>
      <div className="card pg-card">
        {!sites.length ? (
          <Nothing icon="ruler">Waist, chest and arms show changes your weight can’t.</Nothing>
        ) : (
          <>
            <div className="pg-sites">
              {sites.map((k) => {
                const s = measurements[k];
                const last = s[s.length - 1].value;
                const diff = s.length > 1 ? Math.round((last - s[0].value) * 10) / 10 : null;
                return (
                  <button key={k} type="button" aria-pressed={k === site} onClick={() => setPick(k)}>
                    <span>{SITES[k]}</span>
                    <b className="tabular-nums">{u.lengthNum(last, { decimals: 1 })}<small>{u.lengthUnit}</small></b>
                    {diff == null ? <em>First reading</em> : diff === 0 ? <em>Same</em>
                      : <Change value={diff} good={wanted(weight.direction, k)}>{len(Math.abs(diff))}</Change>}
                  </button>
                );
              })}
            </div>
            {series.length > 1 ? (
              <>
                <p className="pg-hint">{SITES[site]} since {fmtDay(series[0].date, today)}</p>
                <TrendArea key={site} data={daily(series).map((p) => ({
                  label: fmtDay(p.date), tip: `${fmtWeekday(p.date)} ${fmtDay(p.date, today)}`,
                  value: p.value == null ? null : u.lengthNum(p.value, { decimals: 1 }),
                }))} snap color="var(--m-body)" height={140} domain={['auto', 'auto']} axis={one} format={(v) => `${one(v)} ${u.lengthUnit}`} name={SITES[site]} />
              </>
            ) : <p className="pg-hint">Measure your {SITES[site].toLowerCase()} once more to see how it changes.</p>}
          </>
        )}
        {clientId && <button type="button" className="btn btn-sm w-full mt-4" onClick={() => setSheet('add')}>Add measurements</button>}
      </div>
      {clientId && <CustomMetrics today={today} />}
      {!photosApart && <Photos photos={photos} today={today} />}
      {sheet && (
        <Suspense fallback={null}>
          <MeasureSheet mode={sheet} clientId={clientId} intel={intel} onClose={() => setSheet(null)} onChanged={onLogged} />
        </Suspense>
      )}
    </Section>
  );
}
