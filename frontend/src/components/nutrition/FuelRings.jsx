/**
 * FUEL RINGS: the day's calories and macros as four concentric rings.
 *
 * Outer ring: calories against the target. Inside it: protein, carbs, fat.
 * A plate that is being put together shows as a paler length ahead of each
 * ring, so you see what it would do before it is logged.
 *
 * On a device that can afford it the rings are real 3D (tilted, lit, at rest
 * once filled); everywhere else -- reduced motion, no WebGL, the three.js
 * chunk still downloading -- they are the same rings in SVG, so the screen
 * is finished either way.
 *
 * The number they mean is written beside them, large. The middle of the
 * dial only says how far round it is.
 *
 * THIS FILE MUST NOT IMPORT three.js. The scene is behind React.lazy, for
 * the reason design/three/AmbientBackdrop.jsx documents: importing it here
 * statically would put the whole renderer into the Nutrition page chunk.
 */
import { Suspense, useEffect, useState } from 'react';
import { lazyWithReload as lazy } from '../../lazyWithReload.js';
import { useReducedMotion } from 'framer-motion';
import { hasWebGL } from '../../design/three/webgl.js';

const Scene = lazy(() => import('./FuelRingsScene.jsx'));

const VARS = { calories: '--m-nutrition', protein: '--mac-p', carbs: '--mac-c', fat: '--mac-f' };
export const RING_KEYS = Object.keys(VARS);

/** The rings' colours as values WebGL can use, read again when the theme
 *  flips (the <html> class changes). */
export function useRingColors() {
  const read = () => {
    const root = getComputedStyle(document.documentElement);
    const out = { track: document.documentElement.classList.contains('light') ? 'rgb(0,0,0)' : 'rgb(255,255,255)' };
    for (const k of RING_KEYS) out[k] = root.getPropertyValue(VARS[k]).trim() || '#999999';
    return out;
  };
  const [colors, setColors] = useState(read);
  useEffect(() => {
    if (typeof MutationObserver === 'undefined') return undefined;
    const obs = new MutationObserver(() => setColors(read()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme'] });
    return () => obs.disconnect();
  }, []);
  return colors;
}

// A missing number (a macro never logged: undefined, null) is 0, never NaN.
// NaN reached the 3D rings as a target they could never reach, and they
// asked for a new frame forever: Nutrition redrew ~60 times a second while
// nobody touched it.
export const frac = (v, max) => {
  const n = Number(v); const m = Number(max);
  return Number.isFinite(n) && m > 0 ? Math.max(0, Math.min(n / m, 1)) : 0;
};
const parts = (values, target) => Object.fromEntries(RING_KEYS.map((k) => [k, frac(values?.[k], target?.[k])]));

/** The flat version: the fallback, and the whole thing without WebGL. */
const FLAT = [['calories', 0.445, 0.085], ['protein', 0.352, 0.05], ['carbs', 0.288, 0.05], ['fat', 0.224, 0.05]];
export function SvgRings({ size, progress, ghost }) {
  return (
    <svg width={size} height={size} viewBox="0 0 1 1" className="-rotate-90" aria-hidden="true">
      {FLAT.map(([key, r, w]) => {
        const C = 2 * Math.PI * r;
        const arc = { cx: '.5', cy: '.5', r, fill: 'none', strokeWidth: w, stroke: `var(${VARS[key]})`, strokeLinecap: 'round', strokeDasharray: C, style: { transition: 'stroke-dashoffset .9s cubic-bezier(.22,.8,.3,1), opacity .2s' } };
        return (
          <g key={key}>
            <circle cx=".5" cy=".5" r={r} fill="none" stroke="currentColor" strokeOpacity=".08" strokeWidth={w} />
            <circle {...arc} strokeDashoffset={C * (1 - ghost[key])} opacity={ghost[key] > progress[key] ? 0.34 : 0} />
            <circle {...arc} strokeDashoffset={C * (1 - progress[key])} opacity={progress[key] ? 1 : 0} />
          </g>
        );
      })}
    </svg>
  );
}

/** @param after what the day would come to with the plate being prepared */
export default function FuelRings({ eaten, after = eaten, target, size = 148, children }) {
  const reduced = useReducedMotion();
  const [webgl] = useState(() => hasWebGL());
  const progress = parts(eaten, target);
  const ghost = parts(after, target);
  const flat = <SvgRings size={size} progress={progress} ghost={ghost} />;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size, color: 'var(--ink)' }}>
      {reduced || !webgl ? flat : (
        <Suspense fallback={flat}>
          <Scene size={size} progress={progress} ghost={ghost} fallback={flat} />
        </Suspense>
      )}
      <div className="absolute inset-0 grid place-items-center pointer-events-none">{children}</div>
    </div>
  );
}
