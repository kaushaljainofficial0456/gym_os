/**
 * PROGRESS: what changed.
 *
 * One period, chosen at the top, for every figure that depends on time:
 * the four at the top, then a section each for weight, training, strength
 * and food. Consistency, milestones, measurements and photos are all-time
 * and say so. Every figure is worked out by the server
 * (services/progress/progressIntel.js); this page only draws.
 *
 * Deep links: ?section=prs (Workout's "My PRs") and ?section=measurements.
 */
import { lazy, memo, Suspense, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { useOutletContext, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { warmReads } from '../../warmReads.js';
import { useLater } from '../../design/motion/later.js';
import { useUnits } from '../../unitsContext.jsx';
import { Empty, ErrorState, Seg } from '../../components/UI.jsx';
import { shortNumber } from '../../components/workout/volume.js';
import { Change, MiniBars, Roll, Spark, still, useTwoUp } from './progress/parts.jsx';
import { PERIODS, average, blocks, fill, fmtDay, periodName, sum } from './progress/model.js';
import WeightSection from './progress/Weight.jsx';
import TrainingSection from './progress/Training.jsx';
import StrengthSection from './progress/Strength.jsx';
import FoodSection from './progress/Food.jsx';
import ConsistencySection from './progress/Consistency.jsx';
import BodySection from './progress/Body.jsx';
import PhotosSection from './progress/Photos.jsx';
import RecoverySection from './progress/Recovery.jsx';
import './progress/progress.css';

// Each section draws again when its own figures change, not when a sheet opens.
const Weight = memo(WeightSection);
const Training = memo(TrainingSection);
const Strength = memo(StrengthSection);
const Food = memo(FoodSection);
const Consistency = memo(ConsistencySection);
const Body = memo(BodySection);
const Photos = memo(PhotosSection);
const Recovery = memo(RecoverySection);

const LiftSheet = lazy(() => import('./progress/LiftSheet.jsx'));
const MilestonesSheet = lazy(() => import('./progress/MilestonesSheet.jsx'));

const intelAt = (days) => `/tracking/me/progress/intel?days=${days}`;
const scrollTo = (el) => el?.scrollIntoView({ behavior: still() ? 'auto' : 'smooth', block: 'start' });

export default function Progress() {
  const home = useOutletContext();
  const [params] = useSearchParams();
  const [period, setPeriod] = useState(30);
  const [lift, setLift] = useState(null);
  const [milestones, setMilestones] = useState(false);
  const url = intelAt(period);
  const fetched = useFetch(() => api(url), [period], { keep: url });
  const photos = useFetch(() => api('/tracking/me/progress'), [], { keep: '/tracking/me/progress' });
  const intel = fetched.data;
  const clientId = home?.data?.client?.id;
  const strengthRef = useRef(null);
  const bodyRef = useRef(null);
  const wide = useTwoUp();

  // "My PRs" and "Measurements" open on their section, once.
  const want = params.get('section');
  const rest = useLater();
  const ready = !!intel && rest;
  useEffect(() => {
    const ref = { prs: strengthRef, measurements: bodyRef }[want];
    if (!ref || !ready) return undefined;
    const t = setTimeout(() => scrollTo(ref.current), 120);
    return () => clearTimeout(t);
  }, [want, ready]);

  const { reload: again } = fetched;
  const homeAgain = home?.reload;
  const reload = useCallback(() => { again({ silent: true }); homeAgain?.({ silent: true }); }, [again, homeAgain]);
  const openMilestones = useCallback(() => setMilestones(true), []);

  // The other periods are read while nothing is going on, so choosing one
  // changes the page on that frame and not after a round trip.
  useEffect(() => {
    if (!intel) return undefined;
    const t = setTimeout(() => warmReads(PERIODS.map((p) => intelAt(p.value))), 1200);
    return () => clearTimeout(t);
  }, [intel]);

  // The figures at the top answer first; the charts follow in the same
  // breath, without holding up a finger that is already scrolling.
  const calm = useDeferredValue(intel) || intel;

  if (fetched.error && intel?.period.days !== period) return <div className="pg"><Head /><ErrorState error={fetched.error} onRetry={fetched.reload} /></div>;
  if (!intel) return <Loading />;

  const caps = intel.capabilities;
  const started = caps.weight.available || caps.workouts.available || caps.nutrition.available;
  if (!started) {
    return (
      <div className="pg">
        <Head />
        <Empty art="trophy" title="Nothing to show yet" hint="Log a workout, a meal or your weight and it will show up here." />
        <Weight intel={intel} clientId={clientId} onLogged={reload} />
        <Body intel={intel} sectionRef={bodyRef} clientId={clientId} photos={photos.data?.photos} onLogged={reload} />
      </div>
    );
  }

  return (
    <div className="pg" aria-busy={intel.period.days !== period || undefined}>
      <Head since={intel.period.since} today={intel.today} />
      <div className="pg-periods"><Seg label="Period" options={PERIODS} value={period} onChange={setPeriod} /></div>
      <Glance intel={intel} />
      <div className="pg-cols">
        <div>
          {rest && <Weight intel={calm} clientId={clientId} onLogged={reload} />}
          {rest && <Training intel={calm} />}
          {rest && <Strength intel={calm} sectionRef={strengthRef} onOpen={setLift} />}
          {/* The left column is the shorter one, so on a laptop these sit under it. */}
          {rest && wide && <Photos photos={photos.data?.photos} today={calm.today} apart />}
          {rest && wide && <Recovery intel={calm} />}
        </div>
        {rest && (
          <div>
            <Food intel={calm} />
            <Consistency intel={calm} onMilestones={openMilestones} />
            <Body intel={calm} sectionRef={bodyRef} clientId={clientId} photos={photos.data?.photos} photosApart={wide} onLogged={reload} />
            {!wide && <Recovery intel={calm} />}
          </div>
        )}
      </div>
      <Suspense fallback={null}>
        {lift && <LiftSheet lift={lift} today={intel.today} onClose={() => setLift(null)} />}
        {milestones && <MilestonesSheet lifetime={intel.lifetime} onClose={() => setMilestones(false)} />}
      </Suspense>
    </div>
  );
}

function Head({ since, today }) {
  return (
    <header className="pg-head">
      <h1>Progress</h1>
      {since && <p>{fmtDay(since, today)} to {fmtDay(today)}</p>}
    </header>
  );
}

/** The four answers most visits come for. Each one opens its section. */
function Glance({ intel }) {
  const u = useUnits();
  const { weight, training, strength, food, period, today } = intel;
  const name = periodName(period.days);
  const minis = useMemo(() => {
    const cols = blocks(period.since, today);
    const bars = (rows, read) => fill(cols, rows, read).map((c) => c.value);
    return {
      weight: weight.series.filter((p) => p.date >= period.since).map((p) => p.value),
      training: bars(training.days, (r) => sum(r, 'sets')),
      strength: bars(strength.bestDays.map((date) => ({ date })), (r) => r.length),
      food: bars(food.days, (r) => average(r, 'calories')),
    };
  }, [intel]); // eslint-disable-line react-hooks/exhaustive-deps
  const improved = strength.lifts.filter((l) => l.newBest).length;
  const before = (n) => (n == null ? null : `${n} the ${name} before`);

  const tiles = [
    {
      id: 'weight', label: 'Weight', color: 'var(--m-body)',
      value: weight.current == null ? null : <Roll value={u.weightNum(weight.current, { decimals: 1 })} from={u.weightNum(weight.current, { decimals: 1 })} format={(v) => (Math.round(v * 10) / 10).toFixed(1).replace(/\.0$/, '')} />,
      unit: u.weightUnit,
      note: weight.current == null ? 'Not logged yet' : weight.change == null ? 'First weigh-in' : weight.change === 0 ? 'No change'
        : <Change value={weight.change} good={weight.direction}>{u.fmtWeight(Math.abs(weight.change), { decimals: 1 })}</Change>,
      mini: <Spark values={minis.weight} color="var(--m-body)" className="pg-spark is-wide" />,
    },
    {
      id: 'training', label: 'Training', color: 'var(--m-training)',
      value: <Roll value={training.now.trained} />, unit: training.now.trained === 1 ? 'day' : 'days',
      note: training.before ? before(training.before.trained) : `${shortNumber(training.now.sets)} sets`,
      mini: <MiniBars values={minis.training} color="var(--m-training)" />,
    },
    {
      id: 'strength', label: 'New bests', color: 'var(--m-strength)',
      value: <Roll value={strength.newBestCount} />,
      note: before(strength.newBestsBefore) || (improved ? `on ${improved} exercise${improved === 1 ? '' : 's'}` : 'None yet'),
      mini: <MiniBars values={minis.strength} color="var(--m-strength)" />,
    },
    {
      id: 'food', label: 'Calories a day', color: 'var(--m-nutrition)',
      value: food.now.calories == null ? null : <Roll value={food.now.calories} />,
      note: food.now.calories == null ? (food.days.length ? 'After your first full day' : 'Nothing logged') : food.targets?.calories ? `Target ${Math.round(food.targets.calories).toLocaleString('en-IN')}` : `${food.days.length} days logged`,
      mini: <MiniBars values={minis.food} color="var(--m-nutrition)" />,
    },
  ];
  return (
    <div className="pg-glance">
      {tiles.map((t) => (
        <button key={t.id} type="button" className="card" onClick={() => scrollTo(document.getElementById(`pg-${t.id}`))}>
          <span className="pg-glance-l"><i style={{ background: t.color }} aria-hidden="true" />{t.label}</span>
          <span className="pg-glance-v">{t.value ?? '—'}{t.value != null && t.unit && <small>{t.unit}</small>}</span>
          <span className="pg-glance-n">{t.note}</span>
          {t.mini}
        </button>
      ))}
    </div>
  );
}

function Loading() {
  return (
    <div className="pg" aria-busy="true" aria-label="Loading your progress">
      <Head />
      <div className="skeleton" style={{ height: 46, borderRadius: 14 }} />
      <div className="pg-glance">{[0, 1, 2, 3].map((i) => <div key={i} className="skeleton" style={{ height: 146, borderRadius: 20 }} />)}</div>
      <div className="skeleton" style={{ height: 380, borderRadius: 20 }} />
    </div>
  );
}
