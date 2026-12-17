/**
 * Today's muscles, on the 3D body (BodyPreview3DImpl), front and back.
 *
 * The flat figures (BodyFocus) are drawn first, in the same box, so there
 * is never an empty space or a jump: the 3D body fades in over them once
 * its first frame is on screen.
 *
 * DRAWN ONCE, KEPT AS A PICTURE. The 3D body is a still image -- it never
 * moves -- yet every visit to Workout used to start three.js, compile its
 * shaders and open a GPU context to draw it: about a second of a busy main
 * thread on a mid-range phone, and the reason the tab felt slow to open.
 * Now its first frame is saved (per muscles, theme, colour and size, a few
 * kept) and every later visit shows that picture instantly; the 3D engine
 * is not loaded at all. A new combination draws live once, after the page
 * has painted and the browser is idle, then is photographed too.
 */
import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react';
import BodyFocus from './BodyFocus.jsx';
import { hasWebGL } from '../../design/three/webgl.js';
import { useMuscleMap } from '../anatomy/MuscleBody3D.jsx';

const Impl = lazy(() => import('../anatomy/BodyPreview3DImpl.jsx'));

// Bump when the model or its look changes, so old pictures are not reused.
const VERSION = 'body-v2.1';
const PREFIX = 'sk-body-snap:';
const KEEP = 6;
const INDEX = `${PREFIX}index`;

function snapKey(muscles, el) {
  const root = document.documentElement;
  const css = getComputedStyle(root);
  const r = el?.getBoundingClientRect();
  return [
    VERSION,
    [...new Set(muscles.map(String))].sort().join(','),
    root.classList.contains('dark') ? 'd' : 'l',
    css.getPropertyValue('--m-energy-rgb').trim() || css.getPropertyValue('--m-energy').trim(),
    r ? `${Math.round(r.width)}x${Math.round(r.height)}@${Math.min(2, window.devicePixelRatio || 1)}` : '',
  ].join('|');
}

function readSnap(key) {
  try { return localStorage.getItem(PREFIX + key); } catch { return null; }
}

function writeSnap(key, url) {
  // A picture too big to be worth keeping (an old browser's PNG) is not kept.
  if (!url || url.length > 350_000) return;
  try {
    const index = JSON.parse(localStorage.getItem(INDEX) || '[]').filter((k) => k !== key);
    index.unshift(key);
    for (const old of index.splice(KEEP)) localStorage.removeItem(PREFIX + old);
    localStorage.setItem(PREFIX + key, url);
    localStorage.setItem(INDEX, JSON.stringify(index));
  } catch { /* storage full or blocked: the live body still works */ }
}

export default function BodyFocus3D({ muscles = [] }) {
  const box = useRef(null);
  const map = useMuscleMap();
  const [use3D] = useState(() => hasWebGL());
  const [key, setKey] = useState(null);
  const [snap, setSnap] = useState(null);
  const [ready, setReady] = useState(false);
  const [live, setLive] = useState(false);
  const muscleSig = muscles.join(',');

  // Before the first paint: is this exact picture already saved?
  useLayoutEffect(() => {
    const k = snapKey(muscles, box.current);
    setKey(k);
    setSnap(readSnap(k));
    setReady(false);
    setLive(false);
  }, [muscleSig]); // eslint-disable-line react-hooks/exhaustive-deps

  // No picture yet: draw live, but only once the page has painted and the
  // browser has a moment, so the 3D start-up never delays the tab itself.
  useEffect(() => {
    if (snap || !use3D || !key) return undefined;
    let id;
    const go = () => setLive(true);
    if (window.requestIdleCallback) id = window.requestIdleCallback(go, { timeout: 900 });
    else id = setTimeout(go, 250);
    return () => (window.cancelIdleCallback && window.requestIdleCallback ? window.cancelIdleCallback(id) : clearTimeout(id));
  }, [snap, use3D, key]);

  const onSnapshot = (url) => {
    writeSnap(key, url);
    setSnap(url);
  };

  return (
    <div ref={box} className={`wk-body3d${ready || snap ? ' is-ready' : ''}`} aria-hidden="true">
      <div className="wk-body3d__flat"><BodyFocus muscles={muscles} /></div>
      {snap ? (
        <img className="wk-body3d__canvas wk-body3d__snap" src={snap} alt="" decoding="async" draggable="false" />
      ) : use3D && map && live && (
        <Suspense fallback={null}>
          <Impl map={map} muscles={muscles} onReady={() => setReady(true)} onSnapshot={onSnapshot} />
        </Suspense>
      )}
    </div>
  );
}
