/** The small cards: what the day has burned, the way to the goal, and how
 *  busy the gym is. Each opens the full picture. */
import { memo } from 'react';
import { Link } from 'react-router-dom';
import { ChevronRightIcon } from '../../../components/UI.jsx';
import { Roll, useSeen } from '../../../design/motion/roll.jsx';
import { hourLabel, toneOf } from '../../../components/crowd/words.js';
import { goalView } from './model.js';

const n0 = (v) => Math.round(v).toLocaleString('en-IN');
const Head = ({ id, children }) => <h2 id={id}>{children}<ChevronRightIcon /></h2>;

export const TileWaiting = () => <div className="skeleton hm-tile" aria-hidden="true" />;

/** Total is the headline: "active only" was being read as a whole-day
 *  figure, which it never was. */
export const Burn = memo(function Burn({ intel }) {
  const active = Math.round(intel.active_energy || 0);
  const whole = intel.total_energy != null;
  const total = whole ? intel.total_energy : active;
  return (
    <Link to="/app/client/burn" className="card hm-tile" aria-labelledby="hm-burn-h hm-burn-v">
      <Head id="hm-burn-h">Burned</Head>
      <p className="hm-num" id="hm-burn-v"><Roll value={total} from={total} format={n0} /><small>kcal</small></p>
      <p className="hm-note">{whole ? `${n0(active)} from moving` : 'Finish your profile for the full day'}</p>
      {whole && total > 0 && (
        <span className="hm-split" aria-hidden="true">
          <b style={{ flexGrow: Math.max(0.0001, active) }} data-none={active < 1 || undefined} /><i style={{ flexGrow: Math.max(1, total - active) }} />
        </span>
      )}
    </Link>
  );
});

export const Goal = memo(function Goal({ client, units }) {
  const g = goalView(client);
  const kg = (v) => units.fmtWeight(v, { unit: false });
  if (!g) {
    return (
      <Link to="/app/client/profile?section=goal" className="card hm-tile" aria-labelledby="hm-goal-h">
        <Head id="hm-goal-h">Goal</Head>
        <p className="hm-num">{client.currentWeight ? kg(client.currentWeight) : '—'}<small>{units.weightUnit}</small></p>
        <p className="hm-note">Set a goal weight</p>
      </Link>
    );
  }
  return (
    <Link to="/app/client/progress" className="card hm-tile" aria-labelledby="hm-goal-h hm-goal-v">
      <Head id="hm-goal-h">Goal</Head>
      <p className="hm-num" id="hm-goal-v">{g.reached ? 'Reached' : <>{kg(g.togo)}<small>{units.weightUnit} to go</small></>}</p>
      <p className="hm-note">{kg(g.now)} now, goal{'\u00a0'}{kg(g.to)}</p>
      <span className="hm-way" aria-hidden="true">
        <u><b data-fill style={{ transform: `translateX(${(g.share - 1) * 100}%)` }} /></u>
        <i style={{ left: `clamp(7px, ${g.share * 100}%, calc(100% - 7px))` }} />
      </span>
    </Link>
  );
});

/** The day so far, hour by hour, with the latest hour lit. */
function Hours({ hours, tone }) {
  const [ref, seen] = useSeen(0.6);
  const max = Math.max(1, ...hours.map((h) => h.count));
  return (
    <span className="hm-hours" ref={ref} data-seen={seen || undefined} aria-hidden="true" style={{ '--c': tone }}>
      {hours.map((h, i) => <i key={h.hour} data-now={i === hours.length - 1 || undefined} style={{ '--h': Math.max(0.08, h.count / max), '--i': i }} />)}
    </span>
  );
}

/** Every word and level is the server's (services/crowdStatus.js): this only
 *  turns a severity into a colour. "Live" is said only when it is, and a gym
 *  that does not publish its head-count shows none. */
export const Gym = memo(function Gym({ crowd, onOpen }) {
  const c = crowd.crowd || {};
  const closed = c.status === 'closed';
  const tone = toneOf(c.severity);
  const inside = c.occupancyCount != null
    ? (c.capacity != null ? `${c.occupancyCount} of ${c.capacity} inside` : `${c.occupancyCount} inside`)
    : c.occupancyPercentage != null ? `${c.occupancyPercentage}% full` : null;
  const hours = crowd.byHour || [];
  return (
    <button type="button" className="card hm-tile" onClick={onOpen} aria-labelledby="hm-gym-h hm-gym-v" aria-haspopup="dialog">
      <Head id="hm-gym-h">Gym now</Head>
      <p className="hm-num" id="hm-gym-v">
        {!closed && <i className="hm-dot" style={{ background: tone }} aria-hidden="true" />}
        {closed ? 'Closed' : c.label || '—'}
      </p>
      <p className="hm-note">
        {closed ? (crowd.hours?.open ? `Opens ${crowd.hours.open}` : 'See usual hours')
          : crowd.freshness && !crowd.freshness.isLive ? crowd.freshness.label : inside}
      </p>
      {!closed && hours.length > 2 && <Hours hours={hours} tone={tone} />}
      {!closed && hours.length > 2 && <span className="sr-only">Busiest today around {hourLabel(crowd.peakHour)}</span>}
    </button>
  );
});
