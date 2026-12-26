/**
 * HOW FULL, on an arc cut where the gym cuts it: quiet, moderate, busy,
 * full. The part you are in is lit, and the knob sits at the number.
 */
const R = 108;
const SWEEP = 220;                       // degrees of arc
const FROM = -(SWEEP / 2);               // 0 is straight up
const GAP = 2.6;
const point = (deg) => { const a = ((deg - 90) * Math.PI) / 180; return [130 + R * Math.cos(a), 124 + R * Math.sin(a)]; };
const arc = (a, b) => {
  const [x0, y0] = point(a); const [x1, y1] = point(b);
  return `M${x0.toFixed(2)} ${y0.toFixed(2)}A${R} ${R} 0 ${b - a > 180 ? 1 : 0} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
};

export default function Gauge({ pct, tone, levels, children }) {
  const cuts = [0, ...[levels?.quiet, levels?.moderate, levels?.busy].filter((v) => v > 0 && v < 100), 100];
  const at = pct == null ? null : Math.max(0, Math.min(100, pct));
  const deg = (v) => FROM + (v / 100) * SWEEP;
  return (
    <div className="cr-gauge" style={{ '--c': tone }}>
      <svg viewBox="0 0 260 186" aria-hidden="true">
        {cuts.slice(1).map((to, i) => {
          const from = cuts[i];
          const here = at != null && at >= from && (at < to || to === 100);
          return <path key={to} d={arc(deg(from) + (from ? GAP : 0), deg(to) - (to < 100 ? GAP : 0))} data-here={here || undefined} data-past={at != null && at >= to ? '' : undefined} />;
        })}
        {at != null && <g className="cr-knob" style={{ transform: `rotate(${deg(at)}deg)` }}><circle cx="130" cy={124 - R} r="11" /></g>}
      </svg>
      <div className="cr-gauge-in">{children}</div>
    </div>
  );
}
