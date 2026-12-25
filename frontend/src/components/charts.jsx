import { WEEKDAY } from '../utils.js';
import TrendArea from './TrendArea.jsx';

export function WeightChart({ data }) {
  if (!data || !data.length) return null;
  /* One reading per day (the last), only plausible body weights, to one
     decimal. A unit mix-up stored 0.18 kg next to 45.3 kg on the same day,
     and the line dived to the floor and back with the axis at -1. */
  const byDay = new Map();
  for (const d of data) {
    const w = Number(d.weight);
    if (!d.date || !Number.isFinite(w) || w < 20 || w > 500) continue;
    byDay.set(String(d.date).slice(0, 10), Math.round(w * 10) / 10);
  }
  if (!byDay.size) return null;
  // "9 Aug", not "08-09": the two-digit form reads as either order.
  const rows = [...byDay].map(([date, value]) => ({
    value,
    label: new Date(`${date}T12:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }),
  }));
  return <TrendArea data={rows} height={200} domain={['auto', 'auto']} format={(v) => `${+Number(v).toFixed(1)} kg`} name="Body weight" />;
}

export function TrendChart({ data, color = 'var(--accent)', domain = [0, 100], formatY, name }) {
  if (!data?.some((d) => d.value != null)) return null;
  return <TrendArea data={data} color={color} domain={domain} format={formatY} name={name} />;
}

export function WeekBars({ days, valueKey, max = 10, color = '#9B7CFF', format }) {
  if (!days || !days.length) return null;
  return (
    <div className="flex items-end gap-2 h-28">
      {days.map((d, i) => {
        const v = d[valueKey] ?? 0;
        const h = Math.max(3, (v / max) * 100);
        return (
          <div key={i} className="flex-1 flex flex-col items-center gap-1.5 h-full justify-end min-w-0">
            <span className="text-[12px] font-grotesk" style={{ color: 'var(--mute)' }}>{format ? format(v) : v}</span>
            <div className="w-full rounded-t-md" style={{ height: `${h}%`, background: `linear-gradient(180deg, ${color}, ${color}44)`, transition: 'height .8s ease' }} />
            <span className="text-[12px] font-grotesk" style={{ color: 'var(--faint)' }}>{d.label || WEEKDAY[i]}</span>
          </div>
        );
      })}
    </div>
  );
}

export function AdherenceBreakdown({ components }) {
  /* The previous literals had two
     problems: three of the six rows resolved to the SAME accent (workout,
     nutrition and check-in were all terracotta-family), so a breakdown
     whose entire purpose is telling components apart drew half of them
     in one colour; and 'Protein' was hard-coded #FF8C42, a pure orange
     that survived the dark-mode repaint because it never came from a
     token at all.

     Each component now takes the metric hue that already means that
     thing everywhere else in the product, which makes the breakdown
     both colourful and consistent with the rings and charts beside it. */
  const rows = [
    ['Workout', components?.workout, 'var(--m-training)'],
    ['Nutrition', components?.nutrition, 'var(--m-nutrition)'],
    ['Protein', components?.protein, 'var(--m-body)'],
    ['Water', components?.water, 'var(--m-recovery)'],
    ['Sleep', components?.sleep, 'var(--m-strength)'],
    ['Check-in', components?.checkin, 'var(--m-energy)']
  ].filter(r => r[1] !== null && r[1] !== undefined);
  return (
    <div className="space-y-2.5">
      {rows.map(([label, val, color]) => (
        <div key={label}>
          <div className="flex justify-between items-baseline mb-1">
            <span className="font-grotesk text-xs" style={{ color: 'var(--mute)' }}>{label}</span>
            <span className="font-grotesk text-xs font-bold" style={{ color: 'var(--ink)' }}>{val}%</span>
          </div>
          <div className="h-1.5 rounded-full overflow-hidden" style={{ background: 'var(--line)' }}>
            <div data-fill className="h-full rounded-full" style={{ width: `${Math.min(100, val)}%`, background: color, transition: 'width .7s ease' }} />
          </div>
        </div>
      ))}
    </div>
  );
}
