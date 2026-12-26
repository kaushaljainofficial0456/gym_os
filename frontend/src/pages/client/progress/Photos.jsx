/** The first and the latest photo in one frame; drag across it to compare.
 *  Side by side, each would be 45% of a phone: too small to see anything. */
import { useState } from 'react';
import { Seg } from '../../../components/UI.jsx';
import { daysBetween, fmtDay } from './model.js';
import { Section } from './parts.jsx';

const NAME = { front: 'Front', side: 'Side', back: 'Back' };
const key = (p) => String(p.taken_at).slice(0, 10);

/** `apart`: on a wide screen the photos are a section of their own, in the
 *  shorter column, instead of the last card of Body. */
export default function Photos({ photos, today, apart: alone }) {
  const [pct, setPct] = useState(50);
  const [pick, setPick] = useState(null);
  if (!photos?.length) return null;
  const views = [...new Set(photos.map((p) => p.view || 'front'))];
  const view = views.includes(pick) ? pick : views[0];
  const set = photos.filter((p) => (p.view || 'front') === view).sort((a, b) => key(a).localeCompare(key(b)));
  const first = set[0]; const last = set[set.length - 1];
  const apart = daysBetween(key(first), key(last));
  const drag = (e) => {
    if (e.type === 'pointermove' && !e.buttons) return;
    const r = e.currentTarget.getBoundingClientRect();
    setPct(Math.max(0, Math.min(100, ((e.clientX - r.left) / r.width) * 100)));
  };
  const card = (
    <div className="card pg-card">
      {!alone && <h3>Photos</h3>}
      {views.length > 1 && <div className={alone ? undefined : 'mt-3'}><Seg label="Side" options={views.map((v) => ({ value: v, label: NAME[v] || v }))} value={view} onChange={setPick} /></div>}
      {set.length > 1 ? (
        <>
          <div className="pg-photo" onPointerDown={drag} onPointerMove={drag}>
            <img src={last.imageUrl} alt={`Latest photo, ${view}`} loading="lazy" draggable="false" />
            <img src={first.imageUrl} alt={`First photo, ${view}`} loading="lazy" draggable="false" style={{ clipPath: `inset(0 ${100 - pct}% 0 0)` }} />
            <i style={{ left: `${pct}%` }} aria-hidden="true"><svg width="18" height="18" viewBox="0 0 18 18"><path d="M6.5 5 3 9l3.5 4M11.5 5 15 9l-3.5 4" /></svg></i>
            <input type="range" min="0" max="100" value={Math.round(pct)} onChange={(e) => setPct(Number(e.target.value))} aria-label="How much of the first photo to show" />
          </div>
          <p className="pg-goal-ends"><span>{fmtDay(key(first), today)}</span><span>{apart} day{apart === 1 ? '' : 's'} apart</span><span>{fmtDay(key(last), today)}</span></p>
        </>
      ) : (
        <>
          <div className="pg-photo"><img src={first.imageUrl} alt={`Photo, ${view}`} loading="lazy" /></div>
          <p className="pg-hint">{fmtDay(key(first), today)}. Add another to compare them.</p>
        </>
      )}
    </div>
  );
  return alone ? <Section id="photos" title="Photos">{card}</Section> : card;
}
