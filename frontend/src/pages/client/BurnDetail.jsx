/**
 * BURNED: the itemized day.
 *
 * "What did I actually burn, and where did every calorie come from", as a
 * list you can check line by line rather than one number you have to trust.
 * It reads GET /health/burn-breakdown, which puts together what is already
 * settled: opening this page never works anything out again.
 *
 * The honesty rules it follows:
 *  - resting, workouts and moving about are SEPARATE and add up to the total.
 *  - a measured figure and an estimated one never look alike.
 *  - when a watch measured a session, Barbell's own estimate is shown NEXT
 *    TO it: that difference is information, not an error to hide.
 *  - what is not known is "—" with the reason, never 0.
 */
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api.js';
import { localDateKey, useFetch } from '../../utils.js';
import { warmReads } from '../../warmReads.js';
import { PageHeader, PageSkeleton, ErrorState, Empty, ChevronRightIcon } from '../../components/UI.jsx';
import Art from '../../components/Art.jsx';
import Icon from '../../components/Icon.jsx';
import { DateField } from '../../components/pick/index.js';
import { PROVIDER_LABEL } from '../../healthProviderLabels.js';
import { Roll } from '../../design/motion/roll.jsx';
import { useGlide } from '../../design/motion/glide.js';
import { shiftDay } from './progress/model.js';
import './burn.css';

// These are GOALS, not measurements, and are named as such.
const GOALS = { move: 500, exercise: 30, steps: 10000 };
const KIND = {
  resting: { icon: 'body', color: 'color-mix(in srgb, var(--m-energy) 34%, var(--panel2))' },
  workout: { icon: 'strength', color: 'var(--m-energy)' },
  movement: { icon: 'run', color: 'var(--m-strength)' },
};
const urlFor = (date) => `/health/burn-breakdown?date=${date}`;
const n0 = (v) => Math.round(v).toLocaleString('en-IN');

const clock = (iso) => {
  const d = iso ? new Date(iso) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : null;
};
const sourceOf = (e) => (e.source === 'skos_steps' ? 'Step count' : PROVIDER_LABEL[e.source] || 'Barbell');

/** The total as what it is made of, end to end. */
function Parts({ t }) {
  const parts = [
    { key: 'resting', label: 'Resting', v: t.resting },
    { key: 'workout', label: 'Workouts', v: t.workouts },
    { key: 'movement', label: 'Moving', v: t.movement },
  ];
  return (
    <>
      <span className="bd-parts" aria-hidden="true">
        {parts.map((p) => <i key={p.key} style={{ flexGrow: Math.max(0.0001, p.v || 0), background: KIND[p.key].color }} data-none={!(p.v > 0) || undefined} />)}
      </span>
      <dl className="bd-key">
        {parts.map((p) => (
          <div key={p.key}>
            <dt><i style={{ background: KIND[p.key].color }} aria-hidden="true" />{p.label}</dt>
            <dd>{p.v == null ? '—' : <Roll value={p.v} from={p.v} format={n0} />}</dd>
          </div>
        ))}
      </dl>
    </>
  );
}

/** Midnight to midnight, with each session where it happened. The taller the
 *  mark, the harder the minutes were. */
function DayLine({ entries }) {
  const marks = entries.filter((e) => e.type === 'workout' && e.startTime && e.durationSeconds > 0 && e.kcal > 0).map((e) => {
    const d = new Date(e.startTime);
    return { key: e.startTime + e.label, label: e.label, from: d.getHours() * 60 + d.getMinutes(), min: e.durationSeconds / 60, rate: e.kcal / (e.durationSeconds / 60) };
  });
  if (!marks.length) return null;
  const top = Math.max(...marks.map((m) => m.rate));
  return (
    <div className="bd-line" role="img" aria-label={`Sessions at ${marks.map((m) => `${clock(entries.find((e) => e.startTime + e.label === m.key).startTime)}, ${m.label}`).join('; ')}`}>
      <div>
        {marks.map((m) => <i key={m.key} style={{ left: `${(m.from / 1440) * 100}%`, width: `max(7px, ${(m.min / 1440) * 100}%)`, height: `${35 + 65 * (m.rate / top)}%` }} />)}
      </div>
      <p aria-hidden="true"><span>12 AM</span><span>6 AM</span><span>12 PM</span><span>6 PM</span><span>12 AM</span></p>
    </div>
  );
}

const RINGS = [
  { key: 'move', label: 'Active energy', unit: 'kcal', color: 'var(--m-energy)', r: 44 },
  { key: 'exercise', label: 'Exercise', unit: 'min', color: 'var(--m-nutrition)', r: 32.5 },
  { key: 'steps', label: 'Steps', unit: '', color: 'var(--m-strength)', r: 21 },
];
/** Only what is known gets a ring: "no step data" and "did not move" are
 *  different things and must not look the same. */
function Goals({ values }) {
  const known = RINGS.filter((g) => values[g.key] != null);
  if (!known.some((g) => values[g.key] > 0)) return null;
  return (
    <section className="card bd-goals" data-glide aria-labelledby="bd-goals-h">
      <svg viewBox="0 0 100 100" aria-hidden="true">
        {known.map((g) => {
          const full = 2 * Math.PI * g.r;
          return (
            <g key={g.key} style={{ color: g.color }}>
              <circle cx="50" cy="50" r={g.r} className="is-track" />
              <circle cx="50" cy="50" r={g.r} strokeDasharray={`${full} ${full}`} style={{ strokeDashoffset: full * (1 - Math.min(1, values[g.key] / GOALS[g.key])), opacity: values[g.key] > 0 ? 1 : 0 }} />
            </g>
          );
        })}
      </svg>
      <div>
        <h2 id="bd-goals-h">Daily goals</h2>
        <dl>
          {known.map((g) => (
            <div key={g.key}><dt><i style={{ background: g.color }} aria-hidden="true" />{g.label}</dt><dd>{n0(values[g.key])}<small> of {n0(GOALS[g.key])}{g.unit && ` ${g.unit}`}</small></dd></div>
          ))}
        </dl>
      </div>
    </section>
  );
}

function Entry({ e }) {
  const kind = KIND[e.type] || KIND.workout;
  const resting = e.type === 'resting';
  const start = clock(e.startTime); const end = clock(e.endTime);
  const when = resting ? 'What your body uses anyway' : start ? (end ? `${start} – ${end}` : start) : 'Through the day';
  return (
    <li className="cl-row bd-entry" data-glide="in">
      <span className="cl-chip" style={{ '--t': resting ? 'var(--mute)' : kind.color }}><Icon name={kind.icon} size={18} /></span>
      <span className="cl-row-body">
        <b>{e.label}</b>
        <small>{when}{e.type === 'movement' && e.sublabel ? `, ${e.sublabel}` : ''}</small>
        <small>{e.isEstimate ? `Estimated by ${sourceOf(e)}` : `Measured by ${sourceOf(e)}`}</small>
        {e.comparison?.skosEstimateKcal != null && <small>Barbell would have said {n0(e.comparison.skosEstimateKcal)}</small>}
        {e.dataQuality === 'suspicious' && <small style={{ color: 'var(--warn)' }}>The length looks wrong, so it was not counted</small>}
      </span>
      <span className="bd-kcal">{e.kcal == null ? '—' : n0(e.kcal)}{e.kcal != null && <small>kcal</small>}</span>
    </li>
  );
}

export default function BurnDetail() {
  const nav = useNavigate();
  const today = localDateKey();
  const [date, setDate] = useState(today);
  const url = urlFor(date);
  const fetched = useFetch(() => api(url), [url], { keep: url });
  const glide = useGlide();
  const isToday = date === today;
  const b = fetched.data?.breakdown;
  // The last day's figures stay, dimmed, for the moment the next day's take:
  // they are never read under the wrong date.
  const old = !!b && b.date !== date;

  // The day before is the next one asked for.
  useEffect(() => {
    if (!b || old) return undefined;
    const t = setTimeout(() => warmReads([urlFor(shiftDay(date, -1))]), 400);
    return () => clearTimeout(t);
  }, [b, old, date]);

  const step = (d) => { const to = shiftDay(date, d); if (to <= today) setDate(to); };
  const minutes = b?.entries.filter((e) => e.type === 'workout' && e.durationSeconds).reduce((s, e) => s + e.durationSeconds / 60, 0);
  return (
    <div className="bd" ref={glide}>
      <PageHeader title="Burned" onBack={() => nav(-1)} />
      <div className="bd-day">
        <button type="button" onClick={() => step(-1)} aria-label="The day before"><ChevronRightIcon style={{ transform: 'scaleX(-1)' }} /></button>
        <DateField value={date} max={today} required bare title="Which day?" onChange={(e) => e.target.value && setDate(e.target.value)} className="input" aria-label="Day" />
        <button type="button" onClick={() => step(1)} disabled={isToday} aria-label="The day after"><ChevronRightIcon /></button>
      </div>

      {!b && fetched.loading && <PageSkeleton variant="list" label="Loading your day" />}
      {fetched.error && !fetched.loading && <ErrorState error={fetched.error} onRetry={fetched.reload} />}
      {!fetched.loading && !fetched.error && !b && (
        <Empty art="flame" title="Nothing recorded yet" hint="Log a workout or connect a watch and this day will fill in." />
      )}

      {b && !fetched.error && (
        <div className="bd-in" data-old={old || undefined} aria-busy={old || undefined}>
          <section className="card bd-total" data-glide>
            <Art name="flame" size={118} eager className="bd-art" />
            <p className="bd-num">{b.totals.total == null ? '—' : <Roll value={b.totals.total} from={b.totals.total} format={n0} />}<small>kcal</small></p>
            <p className="bd-say">{b.totals.total == null ? 'Add your height, weight, age and sex in Profile for the full day.' : isToday ? 'so far today' : 'over the whole day'}</p>
            <Parts t={b.totals} />
            <DayLine entries={b.entries} />
            {b.activeSource === 'wearable_daily_total' && <p className="bd-note">Active energy comes from your watch. The sessions below are already in it.</p>}
          </section>
          <Goals values={{ move: b.totals.active, exercise: minutes || null, steps: b.steps }} />
          <section data-glide className="bd-list">
            <h2 className="cl-list-title">Where it came from</h2>
            {b.entries.length
              ? <ul className="card cl-list">{b.entries.map((e, i) => <Entry key={`${e.type}${e.startTime || i}`} e={e} />)}</ul>
              : <p className="card bd-none">Nothing recorded for this day yet.</p>}
            <Link to="/app/client/health" className="card cl-row bd-devices">
              <span className="cl-chip"><Icon name="heart" size={18} /></span>
              <span className="cl-row-body"><b>Watch and phone</b><small>{b.providers?.some((p) => PROVIDER_LABEL[p]) ? b.providers.filter((p) => PROVIDER_LABEL[p]).map((p) => PROVIDER_LABEL[p]).join(', ') : 'Connect one to count steps and heart rate'}</small></span>
              <span className="cl-chev"><ChevronRightIcon /></span>
            </Link>
          </section>
        </div>
      )}
    </div>
  );
}
