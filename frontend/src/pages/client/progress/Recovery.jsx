/** Sleep, recovery and steps, from a connected health source. Without one
 *  there is no section, only the row that connects it. */
import { Link } from 'react-router-dom';
import Icon from '../../../components/Icon.jsx';
import { ChevronRightIcon } from '../../../components/UI.jsx';
import { Section } from './parts.jsx';
import { fmtMinutes } from './model.js';

const mean = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

export default function Recovery({ intel }) {
  const { capabilities: caps, health, training } = intel;
  const days = health?.days || [];
  const avg = (field) => mean(days.map((d) => d[field]).filter((v) => v != null).map(Number));
  const sleep = avg('sleep_duration_seconds');
  const tiles = [
    sleep != null && ['Sleep a night', fmtMinutes(Math.round(sleep / 60))],
    avg('recovery_score') != null && ['Recovery', `${Math.round(avg('recovery_score'))}%`],
    avg('readiness_score') != null && ['Readiness', Math.round(avg('readiness_score'))],
    avg('steps') != null && ['Steps a day', Math.round(avg('steps')).toLocaleString('en-IN')],
  ].filter(Boolean);

  // Said only with a real sample on both sides, and only as what happened.
  const trained = new Set(training.days.filter((d) => d.trained).map((d) => d.date));
  const nights = days.filter((d) => d.sleep_duration_seconds != null).map((d) => ({ h: d.sleep_duration_seconds / 3600, on: trained.has(d.date) }));
  const on = nights.filter((n) => n.on).map((n) => n.h); const off = nights.filter((n) => !n.on).map((n) => n.h);
  const diff = on.length >= 4 && off.length >= 4 ? Math.round((mean(on) - mean(off)) * 60) : 0;

  if (!tiles.length) {
    return ['sleep', 'recovery', 'steps', 'energy'].every((k) => caps[k]?.available) ? null : (
      <Link to="/app/client/health" className="card pg-connect">
        <span className="cl-chip"><Icon name="heart" size={18} /></span>
        <span><b>Connect a health app or watch</b><small>Adds your sleep, recovery and steps</small></span>
        <ChevronRightIcon width="16" height="16" className="cl-chev" aria-hidden="true" />
      </Link>
    );
  }
  return (
    <Section id="recovery" title="Recovery" aside={caps.sleep?.source && <span className="pg-aside">From {caps.sleep.source}</span>}>
      <div className="card pg-card">
        <dl className="pg-tiles">{tiles.map(([k, v]) => <div key={k}><dt>{k}</dt><dd className="tabular-nums">{v}</dd></div>)}</dl>
        {Math.abs(diff) >= 24 && <p className="pg-hint">You slept about {Math.abs(diff)} minutes {diff > 0 ? 'more' : 'less'} on days you trained.</p>}
      </div>
    </Section>
  );
}
