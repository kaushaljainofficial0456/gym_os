import { useId, useMemo, useRef, useState } from 'react';
import './trend-area.css';

/**
 * AREA CHART, 2 kB. A line over time with an axis, a grid and a reading
 * under the finger.
 *
 * It replaced Recharts, which cost a 105 kB (gzipped) download plus about a
 * second and a half of drawing-in to show two charts of this exact shape.
 *
 * No measuring: the curve lives in a stretched 0-100 viewBox with a
 * non-scaling stroke, and every label is HTML placed by percentage. So it is
 * right on the first frame at any width, never re-lays-out on resize, and
 * text never stretches.
 */

/** Round tick values covering [lo, hi], 3-5 of them. */
export function niceTicks(lo, hi, count = 4) {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1];
  if (hi <= lo) hi = lo + (Math.abs(lo) || 1);
  const raw = (hi - lo) / Math.max(1, count - 1);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw * 0.999);
  const out = [];
  const from = Math.floor(lo / step + 1e-9) * step;
  for (let i = 0; i < 12; i += 1) {
    const v = +(from + i * step).toFixed(10);
    out.push(v);
    if (v >= hi - step * 1e-6) break;
  }
  return out;
}

/** Monotone cubic through the points: smooth, and never overshoots a value
 *  that was not recorded (a plain spline dips below zero between days). */
export function monotonePath(pts) {
  const n = pts.length;
  if (!n) return '';
  if (n === 1) return `M0,${pts[0][1]}H100`;
  const f = (v) => +v.toFixed(3);
  const dx = []; const m = [];
  for (let i = 0; i < n - 1; i += 1) { dx[i] = pts[i + 1][0] - pts[i][0]; m[i] = (pts[i + 1][1] - pts[i][1]) / dx[i]; }
  const t = [m[0]];
  for (let i = 1; i < n - 1; i += 1) t[i] = m[i - 1] * m[i] <= 0 ? 0 : (3 * (dx[i - 1] + dx[i])) / ((2 * dx[i] + dx[i - 1]) / m[i - 1] + (dx[i] + 2 * dx[i - 1]) / m[i]);
  t[n - 1] = m[n - 2];
  let d = `M${f(pts[0][0])},${f(pts[0][1])}`;
  for (let i = 0; i < n - 1; i += 1) {
    const h = dx[i] / 3;
    d += `C${f(pts[i][0] + h)},${f(pts[i][1] + t[i] * h)} ${f(pts[i + 1][0] - h)},${f(pts[i + 1][1] - t[i + 1] * h)} ${f(pts[i + 1][0])},${f(pts[i + 1][1])}`;
  }
  return d;
}

const plain = (v) => Number(v).toLocaleString('en-IN', { maximumFractionDigits: 1 });

/**
 * @param {{label: string, value: number, tip?: string}[]} data
 * @param {[number|'auto', number|'auto']} domain  'auto' fits the data
 * @param {string} name  what the numbers are, for screen readers
 */
export default function TrendArea({ data, color = 'var(--accent)', height = 160, domain = [0, 'auto'], format = plain, name = 'Trend' }) {
  const id = useId().replace(/[^a-zA-Z0-9]/g, '');
  const box = useRef(null);
  const [at, setAt] = useState(null);

  const { ticks, pts, line, xs, ends } = useMemo(() => {
    // A null value is a day with nothing logged: the line passes over it
    // instead of dropping to zero, which would read as "ate nothing".
    const vals = data.map((d) => (d.value == null ? null : Number(d.value) || 0));
    const known = vals.filter((v) => v != null);
    const lo = domain[0] === 'auto' ? Math.min(...known) : domain[0];
    const hi = domain[1] === 'auto' ? Math.max(...known) : domain[1];
    const tk = niceTicks(lo, hi);
    const a = tk[0]; const b = tk[tk.length - 1];
    const p = vals.map((v, i) => [data.length === 1 ? 50 : (i / (data.length - 1)) * 100, v == null ? null : 100 - ((v - a) / (b - a)) * 100]);
    const drawn = p.filter(([, py]) => py != null);
    const idx = vals.flatMap((v, i) => (v == null ? [] : [i]));
    // At most five dates, evenly spread, the last one always shown.
    const want = Math.min(data.length, 5);
    const pick = [...new Set(Array.from({ length: want }, (_, i) => Math.round((i / Math.max(1, want - 1)) * (data.length - 1))))];
    return { ticks: tk, pts: p, line: drawn.length > 1 || data.length === 1 ? monotonePath(drawn) : '', xs: pick, ends: [idx[0], idx[idx.length - 1]] };
  }, [data, domain[0], domain[1]]); // eslint-disable-line react-hooks/exhaustive-deps

  const y = (v) => 100 - ((v - ticks[0]) / (ticks[ticks.length - 1] - ticks[0])) * 100;
  const read = (e) => {
    const r = box.current?.getBoundingClientRect();
    if (!r?.width) return;
    setAt(Math.max(0, Math.min(data.length - 1, Math.round(((e.clientX - r.left) / r.width) * (data.length - 1)))));
  };
  const key = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    setAt((i) => Math.max(0, Math.min(data.length - 1, (i ?? (step > 0 ? -1 : data.length)) + step)));
  };
  const labels = ticks.map((v) => format(v));
  const [first, last] = ends.map((i) => data[i]);
  const dot = pts[at ?? ends[1]];
  const point = at == null ? null : data[at];

  return (
    <figure className="ta" style={{ '--ta': color }}>
      {/* The longest label, invisible, is what sizes the axis column. */}
      <div className="ta-y" aria-hidden="true" style={{ height }}>
        <span className="ta-size">{labels.reduce((a, b) => (b.length > a.length ? b : a), '')}</span>
        {ticks.map((v, i) => <span key={v} style={{ top: `${y(v)}%` }}>{labels[i]}</span>)}
      </div>
      <div className="ta-plot" ref={box} style={{ height }} tabIndex={0} role="img"
        aria-label={`${name}: ${data.length} points, from ${format(first.value)} on ${first.label} to ${format(last.value)} on ${last.label}.${point ? ` ${point.label}: ${point.value == null ? 'not logged' : format(point.value)}.` : ''}`}
        onPointerMove={read} onPointerDown={read} onPointerLeave={() => setAt(null)} onPointerCancel={() => setAt(null)}
        onKeyDown={key} onBlur={() => setAt(null)}>
        {ticks.map((v) => <i key={v} className="ta-grid" style={{ top: `${y(v)}%` }} />)}
        <svg className="ta-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <defs>
            <linearGradient id={id} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0" stopColor={color} stopOpacity=".34" /><stop offset="1" stopColor={color} stopOpacity="0" />
            </linearGradient>
          </defs>
          {line && <path d={`${line}L${pts[ends[1]][0]},100L${pts[ends[0]][0]},100Z`} fill={`url(#${id})`} />}
          {line && <path d={line} fill="none" stroke={color} strokeWidth="2.4" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
        </svg>
        {dot[1] != null && <b className="ta-dot" style={{ left: `${dot[0]}%`, top: `${dot[1]}%` }} />}
        {point && (
          <>
            <i className="ta-cross" style={{ left: `${pts[at][0]}%` }} />
            <div className="ta-tip" style={{ left: `${pts[at][0]}%`, transform: `translateX(${-pts[at][0]}%)` }}>
              <strong>{point.value == null ? 'Not logged' : format(point.value)}</strong><span>{point.tip || point.label}</span>
            </div>
          </>
        )}
      </div>
      <div className="ta-x" aria-hidden="true">
        {xs.map((i) => {
          const x = pts[i][0];
          return <span key={i} style={{ left: `${x}%`, transform: `translateX(${data.length === 1 ? -50 : -x}%)` }}>{data[i].label}</span>;
        })}
      </div>
    </figure>
  );
}
