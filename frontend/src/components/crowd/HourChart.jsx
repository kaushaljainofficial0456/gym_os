/**
 * THE DAY BY THE HOUR. A usual day is the pale column, today the solid one
 * inside it. Slide a finger along it (or use the arrow keys) to read an
 * hour; let go and it returns to now.
 */
import { useRef, useState } from 'react';
import { hourLabel } from './words.js';

export default function HourChart({ typical, today, now, tone, amount }) {
  const base = typical || today;
  // Only the hours anything happens in, so the columns have room.
  const busy = base.map((d, i) => (d.count > 0 || today?.[i]?.count > 0 ? i : -1)).filter((i) => i >= 0);
  const first = Math.max(0, Math.min(busy[0] ?? 6, now ?? 23) - (busy[0] > 0 ? 1 : 0));
  const last = Math.min(23, Math.max(busy.at(-1) ?? 21, now ?? 0) + 1);
  const hours = Array.from({ length: last - first + 1 }, (_, i) => first + i);
  const max = Math.max(1, ...hours.map((h) => Math.max(typical?.[h]?.count || 0, today?.[h]?.count || 0)));
  const [picked, setPicked] = useState(null);
  const box = useRef(null);
  const rest = now != null && hours.includes(now) ? now : null;
  const at = picked ?? rest;

  const read = (e) => {
    const b = box.current.getBoundingClientRect();
    setPicked(hours[Math.max(0, Math.min(hours.length - 1, Math.floor(((e.clientX - b.left) / b.width) * hours.length)))]);
  };
  const keys = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    setPicked(Math.max(first, Math.min(last, (at ?? first) + step)));
  };
  // An hour still to come has no figure yet: that is not "nobody".
  const seen = (h) => (today && (now == null || h <= now) ? today[h].count : null);
  const usual = at != null && typical ? typical[at].count : null;
  const real = at != null ? seen(at) : null;
  return (
    <div className="cr-chart" style={{ '--c': tone }}>
      <p className="cr-read" aria-live="polite">
        {at == null ? <span>Slide along to read an hour</span> : (
          <>
            <b>{hourLabel(at)}</b>
            {real != null && <span>{amount(real)}{at === now ? ' now' : ''}</span>}
            {usual != null && <span className="is-usual">usually {amount(usual)}</span>}
            {real == null && usual == null && <span>still to come</span>}
          </>
        )}
      </p>
      <div ref={box} className="cr-cols" role="slider" tabIndex={0} aria-label="Hour of the day" aria-valuemin={first} aria-valuemax={last} aria-valuenow={at ?? first}
        aria-valuetext={at == null ? 'No hour chosen' : `${hourLabel(at)}${real != null ? `, ${amount(real)}` : ''}${usual != null ? `, usually ${amount(usual)}` : ''}`}
        onPointerDown={(e) => { e.currentTarget.setPointerCapture?.(e.pointerId); read(e); }}
        onPointerMove={(e) => { if (e.pointerType === 'mouse' || e.buttons) read(e); }}
        onPointerUp={(e) => { if (e.pointerType !== 'mouse') setPicked(null); }} onPointerCancel={() => setPicked(null)} onPointerLeave={() => setPicked(null)}
        onKeyDown={keys} onBlur={() => setPicked(null)}>
        {hours.map((h, i) => (
          <span key={h} data-at={h === at || undefined} style={{ '--i': i }}>
            {typical && <i style={{ height: `${(typical[h].count / max) * 100}%` }} />}
            {seen(h) > 0 && <b style={{ height: `${(today[h].count / max) * 100}%` }} />}
          </span>
        ))}
      </div>
      <div className="cr-axis" aria-hidden="true">
        {hours.map((h) => <span key={h}>{h % 6 === 0 || (h === first && first % 6 < 4 && first % 6 > 0) ? hourLabel(h).replace(' ', '\u00a0') : ''}</span>)}
      </div>
      {typical && today && <p className="cr-legend" aria-hidden="true"><span><i className="is-usual" />A usual day</span><span><i />Today</span></p>}
    </div>
  );
}
