/**
 * FUEL RINGS: the day's calories and macros as four concentric rings.
 *
 * Outer ring: calories against the target. Inside it: protein, carbs, fat.
 * A plate that is being put together shows as a paler length ahead of each
 * ring, so you see what it would do before it is logged.
 *
 * THEY ARE THERE AT ONCE. The rings are drawn at their value on the page's
 * first frame, and start moving in the same frame as the tap that changed
 * them. They used to be 3D: downloading and starting that engine took up to
 * a second and a half of a phone's time on every visit, and the rings then
 * filled from empty. Four strokes need none of it.
 *
 * The number they mean is written beside them, large. The middle of the
 * dial only says how far round it is.
 */
import { memo, useId } from 'react';
import './fuelRings.css';

const RINGS = [
  { key: 'calories', color: 'var(--m-nutrition)', r: 65.5, w: 13 },
  { key: 'protein', color: 'var(--mac-p)', r: 51.5, w: 8 },
  { key: 'carbs', color: 'var(--mac-c)', r: 41, w: 8 },
  { key: 'fat', color: 'var(--mac-f)', r: 30.5, w: 8 },
];

/** How much of a ring is filled. A missing number (a macro never logged) is
 *  0, never NaN. */
export const frac = (v, max) => {
  const n = Number(v); const m = Number(max);
  return Number.isFinite(n) && m > 0 ? Math.max(0, Math.min(n / m, 1)) : 0;
};

/** @param after what the day would come to with the plate being prepared */
export default memo(function FuelRings({ eaten, after = eaten, target, size = 148, children }) {
  const id = useId().replace(/:/g, '');
  return (
    <div className="fr" style={{ width: size, height: size }}>
      <svg viewBox="0 0 148 148" aria-hidden="true">
        <defs>
          {RINGS.map((g) => (
            <linearGradient key={g.key} id={`${id}${g.key}`} x1="1" y1="0" x2="0" y2="1" style={{ color: g.color }}>
              <stop offset="0" stopColor="currentColor" />
              <stop offset="1" stopColor="currentColor" stopOpacity=".74" />
            </linearGradient>
          ))}
        </defs>
        {RINGS.map((g) => {
          const full = 2 * Math.PI * g.r;
          const now = frac(eaten?.[g.key], target?.[g.key]);
          const then = frac(after?.[g.key], target?.[g.key]);
          const arc = { cx: 74, cy: 74, r: g.r, strokeWidth: g.w, strokeDasharray: `${full} ${full}` };
          return (
            <g key={g.key} style={{ color: g.color }}>
              <circle className="fr-track" cx="74" cy="74" r={g.r} strokeWidth={g.w} />
              <circle className="fr-then" {...arc} style={{ strokeDashoffset: full * (1 - then), opacity: then > now ? 0.36 : 0 }} />
              <circle className="fr-now" {...arc} stroke={`url(#${id}${g.key})`} style={{ strokeDashoffset: full * (1 - now), opacity: now ? 1 : 0 }} />
            </g>
          );
        })}
      </svg>
      <div className="fr-in">{children}</div>
    </div>
  );
});
