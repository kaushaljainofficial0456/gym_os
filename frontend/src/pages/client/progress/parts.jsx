/**
 * What every section of the Progress page is made of: the section frame, a
 * number that rolls to its new value, and the three small charts.
 *
 * MOTION. A chart is drawn once, when it first comes on screen, and its
 * bars move to their new heights when the period changes, so you see what
 * changed. Bars slide inside a clipped column (transform only) and keep
 * their rounded ends. Nothing here runs again on its own, and with Reduce
 * Motion everything is simply there.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import Icon from '../../../components/Icon.jsx';
import { niceTicks, monotonePath } from '../../../components/TrendArea.jsx';

export const still = () => {
  try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { return false; }
};

/** True from the moment the element is first on screen. */
export function useSeen(amount = 0.3) {
  const ref = useRef(null);
  const [seen, setSeen] = useState(() => still() || typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (seen || !ref.current) return undefined;
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setSeen(true); io.disconnect(); }
    }, { threshold: amount });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [seen, amount]);
  return [ref, seen];
}

/** Wide enough for two columns: the same width progress.css splits at. */
const twoUp = typeof window === 'undefined' || !window.matchMedia ? null : window.matchMedia('(min-width: 1024px)');
export function useTwoUp() {
  const [wide, setWide] = useState(() => !!twoUp?.matches);
  useEffect(() => {
    const on = () => setWide(!!twoUp?.matches);
    twoUp?.addEventListener?.('change', on);
    return () => twoUp?.removeEventListener?.('change', on);
  }, []);
  return wide;
}

export function Section({ id, title, aside, children, innerRef }) {
  return (
    <section className="pg-sec" id={`pg-${id}`} ref={innerRef} aria-labelledby={`pg-${id}-h`}>
      <header className="pg-sec-head">
        <h2 id={`pg-${id}-h`}>{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

/** A number that rolls from what it was to what it is. The text is written
 *  straight into the element, so sixty steps are not sixty renders. */
export function Roll({ value, format = (v) => Math.round(v).toLocaleString('en-IN'), from = 0 }) {
  const el = useRef(null);
  const shown = useRef(null);
  const print = useRef(format);
  print.current = format;
  useLayoutEffect(() => {
    const to = Number(value) || 0;
    const start = shown.current ?? from;
    const put = (v) => { shown.current = v; if (el.current) el.current.textContent = print.current(v); };
    if (still() || start === to) { put(to); return undefined; }
    let raf = 0; let t0 = 0;
    const step = (t) => {
      t0 ||= t;
      const k = Math.min(1, (t - t0) / 650);
      put(k === 1 ? to : start + (to - start) * (1 - 2 ** (-10 * k)));
      if (k < 1) raf = requestAnimationFrame(step);
    };
    put(start);
    raf = requestAnimationFrame(step);
    return () => { cancelAnimationFrame(raf); shown.current = to; };
  }, [value, from]);
  return <span ref={el} className="tabular-nums" />;
}

/** The big figure of a section, its unit, and one line that puts it in
 *  context. */
export function Figure({ children, unit, note, tone }) {
  return (
    <div className="pg-fig">
      <p className="pg-fig-num">{children}{unit && <small>{unit}</small>}</p>
      {note && <p className="pg-fig-note" data-tone={tone}>{note}</p>}
    </div>
  );
}

/** "Same" is said in words; up and down get an arrow and words, never a
 *  colour alone. `good` is the direction this person wants, if any. */
export function Change({ value, children, good }) {
  const dir = value > 0 ? 'up' : value < 0 ? 'down' : null;
  const tone = !dir || !good ? undefined : dir === good ? 'good' : 'warn';
  return (
    <span className="pg-change" data-tone={tone}>
      {dir && <svg width="11" height="11" viewBox="0 0 12 12" aria-hidden="true" className={dir}><path d="M6 10V2.4M2.6 5.6 6 2.2l3.4 3.4" /></svg>}
      {children}
    </span>
  );
}

/** Two to four figures that choose what the chart beneath them shows. */
export function Switcher({ label, options, value, onChange }) {
  const move = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const i = options.findIndex((o) => o.key === value);
    const next = options[(i + step + options.length) % options.length];
    onChange(next.key);
    e.currentTarget.querySelector(`[data-key="${next.key}"]`)?.focus();
  };
  return (
    <div className="pg-switch" role="tablist" aria-label={label} onKeyDown={move} style={{ '--n': options.length, '--at': options.findIndex((o) => o.key === value) }}>
      <i className="pg-switch-thumb" aria-hidden="true" />
      {options.map((o) => (
        <button key={o.key} type="button" role="tab" data-key={o.key} aria-selected={o.key === value} tabIndex={o.key === value ? 0 : -1} onClick={() => onChange(o.key)}>
          <span className="pg-switch-l">{o.label}</span>
          <span className="pg-switch-v" style={{ '--len': String(o.value ?? '').length + (o.unit ? o.unit.length * 0.7 + 0.3 : 0) }}>{o.value}{o.unit && <small>{o.unit}</small>}</span>
          {o.note && <span className="pg-switch-n">{o.note}</span>}
        </button>
      ))}
    </div>
  );
}

const plain = (v) => Math.round(v).toLocaleString('en-IN');

/**
 * COLUMNS over time. Drag or use the arrow keys to read one.
 *
 * @param data    [{ label, tip, value }], value null where nothing was logged
 * @param target  a dashed line; say what it is in the legend under the chart
 * @param signed  values can be below zero; the zero line is drawn strong
 * @param steps   gridline gaps to choose from, when tens read badly (minutes)
 */
export function Columns({ data, color, height = 150, target = null, format = plain, axis = format, name, empty = 'Nothing logged', signed = false, steps = null }) {
  const [ref, seen] = useSeen();
  const [at, setAt] = useState(null);
  const n = data.length;
  const ticks = useMemo(() => {
    const vals = data.map((d) => d.value).filter((v) => v != null);
    const hi = Math.max(0, target ?? 0, ...vals);
    const lo = signed ? Math.min(0, ...vals) : 0;
    return niceTicks(lo, hi || (lo ? 0 : 1), signed ? 4 : 3, steps);
  }, [data, target, signed, steps]);
  const lo = ticks[0]; const hi = ticks[ticks.length - 1];
  const y = (v) => ((hi - v) / (hi - lo)) * 100;
  const zero = y(0);
  const labels = ticks.map(axis);
  const every = n <= 7 ? 1 : Math.ceil(n / 4);
  const known = data.filter((d) => d.value != null);

  const read = (e) => {
    const r = e.currentTarget.getBoundingClientRect();
    if (r.width) setAt(Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - r.left) / r.width) * n))));
  };
  const key = (e) => {
    const step = { ArrowRight: 1, ArrowLeft: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    setAt((i) => Math.max(0, Math.min(n - 1, (i ?? (step > 0 ? -1 : n)) + step)));
  };
  const point = at == null ? null : data[at];
  const said = (d) => (d.value == null ? empty : format(d.value));
  const x = at == null ? 0 : ((at + 0.5) / n) * 100;

  return (
    <figure className="ta pgc" style={{ '--ta': color }} data-wait={!seen || undefined}>
      <div className="ta-y" aria-hidden="true" style={{ height }}>
        <span className="ta-size">{labels.reduce((a, b) => (b.length > a.length ? b : a), '')}</span>
        {ticks.map((v, i) => <span key={v} style={{ top: `${y(v)}%` }}>{labels[i]}</span>)}
      </div>
      <div className="ta-plot" ref={ref} style={{ height }} tabIndex={0} role="img" data-reading={at != null || undefined}
        aria-label={`${name}: ${n} columns, ${known.length} with something logged.${known.length ? ` Highest ${format(Math.max(...known.map((d) => d.value)))}.` : ''}${target != null ? ` Target ${format(target)}.` : ''}${point ? ` ${point.tip}: ${said(point)}.` : ''}`}
        onPointerMove={read} onPointerDown={read} onPointerLeave={() => setAt(null)} onPointerCancel={() => setAt(null)} onKeyDown={key} onBlur={() => setAt(null)}>
        {ticks.map((v) => <i key={v} className={v === 0 ? 'ta-grid pgc-zero' : 'ta-grid'} style={{ top: `${y(v)}%` }} />)}
        {data.map((d, i) => {
          const v = d.value ?? 0;
          const up = v >= 0;
          const room = up ? zero : 100 - zero;                       // % of the plot on that side of zero
          const size = room ? Math.min(100, (Math.abs(v) / (hi - lo)) * 10000 / room) : 0; // % of that side
          const away = v ? 100 - Math.max(size, 2) : 100;
          return (
            <span key={i} className="pgc-col" data-on={i === at || undefined} style={{ left: `${(i / n) * 100}%`, width: `${100 / n}%`, '--i': i }}>
              <i style={up ? { top: 0, height: `${zero}%` } : { top: `${zero}%`, bottom: 0 }} className={up ? undefined : 'neg'}>
                <b style={{ transform: `translateY(${up ? away : -away}%)` }} />
              </i>
            </span>
          );
        })}
        {target != null && <i className="pgc-target" style={{ top: `${y(target)}%` }} />}
        {point && (
          <div className="ta-tip" style={{ left: `${x}%`, transform: `translateX(${-x}%)` }}>
            <strong>{said(point)}</strong><span>{point.tip}</span>
          </div>
        )}
      </div>
      <div className="ta-x" aria-hidden="true">
        {data.map((d, i) => ((n - 1 - i) % every ? null : (
          <span key={i} style={{ left: `${((i + 0.5) / n) * 100}%`, transform: `translateX(${n <= 7 ? -50 : -((i + 0.5) / n) * 100}%)` }}>{d.label}</span>
        )))}
      </div>
    </figure>
  );
}

/** The same bars at the size of a word, for the figures at the top. */
export function MiniBars({ values, color }) {
  const [ref, seen] = useSeen(0.6);
  const top = Math.max(...values.map((v) => v || 0), 1e-9);
  return (
    <span className="pg-mini" ref={ref} data-wait={!seen || undefined} style={{ '--ta': color }} aria-hidden="true">
      {values.map((v, i) => <i key={i}><b style={{ transform: `translateY(${v ? 100 - Math.max(9, (v / top) * 100) : 94}%)`, transitionDelay: `${i * 14}ms` }} data-none={!v || undefined} /></i>)}
    </span>
  );
}

/** Which way a line went. The number beside it says how much. */
export function Spark({ values, color, className = 'pg-spark' }) {
  const v = values.filter((x) => x != null);
  if (v.length < 2) return <span className={className} aria-hidden="true" />;
  const lo = Math.min(...v); const span = Math.max(...v) - lo;
  const pts = v.map((x, i) => [(i / (v.length - 1)) * 100, span ? 90 - ((x - lo) / span) * 80 : 50]);
  const end = pts[pts.length - 1];
  return (
    <span className={className} aria-hidden="true" style={{ '--ta': color }}>
      <svg viewBox="0 0 100 100" preserveAspectRatio="none"><path d={monotonePath(pts)} vectorEffect="non-scaling-stroke" /></svg>
      <i style={{ left: `${end[0]}%`, top: `${end[1]}%` }} />
    </span>
  );
}

/** How far along something with an end is. */
export function Track({ percent, color, label }) {
  const [ref, seen] = useSeen(0.6);
  const p = Math.max(0, Math.min(100, percent || 0));
  return (
    <span className="pg-track" ref={ref} style={{ '--ta': color }} role="img" aria-label={label}>
      <b style={{ transform: `translateX(${(seen ? p : 0) - 100}%)` }} />
    </span>
  );
}

/** A section with nothing in it yet: what it will show, and how to start. */
export function Nothing({ icon, children, action }) {
  return (
    <div className="pg-none">
      <span className="cl-chip"><Icon name={icon} size={18} /></span>
      <p>{children}</p>
      {action}
    </div>
  );
}
