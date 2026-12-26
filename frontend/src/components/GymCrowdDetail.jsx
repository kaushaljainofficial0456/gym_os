/**
 * GYM NOW: how busy it is, and when it is not. The screen behind Home's
 * card.
 *
 * THE RULE HERE: no number appears unless the server sent it. The first
 * version of this file carried a made-up day of 24 hours, and every gym's
 * members read the same invented peak and the same advice to train at
 * midnight.
 *
 *   * Usual hours need MIN_DAYS_FOR_TYPICAL days of real history. Under that
 *     the server returns `sufficient: false`: today is drawn on its own, and
 *     the screen says how many days are still needed. An average over two
 *     days is not a usual day.
 *   * How busy a number is (the word, and the cuts on the gauge) is the
 *     server's: a gym sets its own levels.
 *   * "Live" is said only when `freshness.isLive`, never because a request
 *     has just come back.
 *   * No percentage without a capacity set by the gym.
 *
 * PRIVACY: everything here is a head-count per hour. No member, no session,
 * no device, no event. That is why the member-facing endpoints return
 * aggregates and never rows.
 */
import { useEffect, useState } from 'react';
import { Sheet } from './UI.jsx';
import InfoDot from './InfoDot.jsx';
import Icon from './Icon.jsx';
import { api } from '../api.js';
import Gauge from './crowd/Gauge.jsx';
import HourChart from './crowd/HourChart.jsx';
import { hourLabel, toneOf, windowLabel } from './crowd/words.js';
import './crowd/crowd.css';

/** The ONLY place this screen is allowed to say "Live". */
function Fresh({ freshness }) {
  if (!freshness) return null;
  const tone = freshness.isLive ? 'var(--good)' : freshness.state === 'stale' ? 'var(--bad)' : 'var(--warn)';
  return <span className="cr-fresh" style={{ '--c': tone }}><i aria-hidden="true" />{freshness.label}</span>;
}

const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const DOW_LONG = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/** Seven columns, Monday first: each weekday's usual busiest point. */
function Week({ days, tone }) {
  const known = days.filter((d) => d.averagePeak != null);
  if (known.length < 3) return null;
  const max = Math.max(1, ...known.map((d) => d.averagePeak));
  const busiest = known.reduce((a, b) => (b.averagePeak > a.averagePeak ? b : a));
  const quietest = known.reduce((a, b) => (b.averagePeak < a.averagePeak ? b : a));
  const today = new Date().getDay();
  return (
    <section className="cr-week" style={{ '--c': tone }}>
      <h3>Through the week</h3>
      <p>Busiest on {DOW_LONG[busiest.dow]}s, quietest on {DOW_LONG[quietest.dow]}s</p>
      <div aria-hidden="true">
        {[1, 2, 3, 4, 5, 6, 0].map((dow) => {
          const v = days.find((x) => x.dow === dow)?.averagePeak;
          return <span key={dow} data-today={dow === today || undefined}><i style={{ height: v == null ? 3 : `${Math.max(6, (v / max) * 100)}%` }} data-none={v == null || undefined} /><small>{DOW[dow]}</small></span>;
        })}
      </div>
    </section>
  );
}

const Notice = ({ children }) => <p className="cr-notice">{children}</p>;

export default function GymCrowdDetail({ open, onClose, crowd }) {
  const [history, setHistory] = useState(null);
  const [state, setState] = useState('idle');   // idle | loading | ready | error
  /* Branches. A gym with one site never sees a picker. Picking a branch
     re-asks the server for that branch's figure -- the server checks the
     branch belongs to this member's gym -- rather than slicing anything
     here. '' is the whole gym, which is what the Home card showed. */
  const [branches, setBranches] = useState([]);
  const [branchId, setBranchId] = useState('');
  const [branchCrowd, setBranchCrowd] = useState(null);
  const [branchState, setBranchState] = useState('idle');

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    api('/me/crowd/branches')
      .then((r) => { if (!cancelled) setBranches(r?.branches || []); })
      .catch(() => { if (!cancelled) setBranches([]); });
    return () => { cancelled = true; };
  }, [open]);

  useEffect(() => {
    if (!open || !branchId) { setBranchCrowd(null); setBranchState('idle'); return undefined; }
    let cancelled = false;
    setBranchState('loading');
    api(`/me/crowd?branchId=${encodeURIComponent(branchId)}`)
      .then((r) => { if (!cancelled) { setBranchCrowd(r); setBranchState('ready'); } })
      .catch(() => { if (!cancelled) setBranchState('error'); });
    return () => { cancelled = true; };
  }, [open, branchId]);

  /* The live figure keeps itself current while this screen is open: every
     30 seconds, and only while the tab is visible -- a phone in a pocket
     should not keep asking. Whole gym or the chosen branch. */
  const [fresh, setFresh] = useState(null);
  useEffect(() => {
    if (!open) { setFresh(null); return undefined; }
    let cancelled = false;
    const pull = () => {
      if (document.visibilityState !== 'visible') return;
      api(branchId ? `/me/crowd?branchId=${encodeURIComponent(branchId)}` : '/me/crowd')
        .then((r) => { if (!cancelled && r?.enabled !== false) setFresh({ branchId, data: r }); })
        .catch(() => {});
    };
    const h = setInterval(pull, 30000);
    document.addEventListener('visibilitychange', pull);
    return () => { cancelled = true; clearInterval(h); document.removeEventListener('visibilitychange', pull); };
  }, [open, branchId]);

  /* Fetched when the screen opens, not with the Home card: this replays up
     to 28 days of events and the card that links here re-polls for the
     live figure. */
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setState('loading');
    api('/me/crowd/history')
      .then((h) => { if (!cancelled) { setHistory(h); setState('ready'); } })
      .catch(() => { if (!cancelled) setState('error'); });
    return () => { cancelled = true; };
  }, [open]);

  if (!crowd) return null;

  // The figure on screen: the chosen branch's, or the whole gym's.
  const base = branchId && branchCrowd?.enabled ? branchCrowd : crowd;
  const live = fresh && fresh.branchId === branchId ? fresh.data : base;
  const status = live.crowd || null;
  const closed = status?.status === 'closed';
  const tone = toneOf(status?.severity);
  const pct = status?.occupancyPercentage ?? null;
  const count = status?.occupancyCount ?? null;

  /* A gym that hides its head-count gets the same curve rescaled to a
     percentage of capacity (see the /me/crowd/history route). The SHAPE is
     the point of this screen, so it survives the privacy setting -- but it
     must not then be captioned "people", which is how a privacy feature
     turns into a wrong number. */
  const unit = history?.unit === 'percent' ? 'percent' : 'people';
  const amount = (n) => (n == null ? '—' : unit === 'percent' ? `${Math.round(n)}% full` : `${Math.round(n)} ${Math.round(n) === 1 ? 'person' : 'people'}`);
  const typical = history?.sufficient ? history.typicalByHour : null;
  const today = history?.todayByHour || null;
  const best = history?.bestTime || null;
  const nowHour = history?.nowHour;
  const yesterdayNow = nowHour != null && history?.yesterdayByHour ? history.yesterdayByHour[nowHour]?.count : null;
  // Now against yesterday at this hour, in the same unit the history uses.
  const nowValue = unit === 'percent' ? pct : count;
  const vsYesterday = !closed && nowValue != null && yesterdayNow != null && !branchId
    ? Math.round(nowValue - yesterdayNow) : null;
  // Today on its own is still worth drawing while the usual day is being
  // learned, if anyone has been in.
  const chart = typical || (history?.enabled !== false && today?.some((d) => d.count > 0));

  return (
    <Sheet open={open} onClose={onClose} title="Gym now" wide>
      <div className="cr">
        {branches.length > 1 && (
          <div className="cr-branches" role="radiogroup" aria-label="Branch">
            {[{ id: '', name: 'Whole gym' }, ...branches].map((b) => (
              <button key={b.id || 'all'} type="button" role="radio" aria-checked={branchId === b.id} onClick={() => setBranchId(b.id)}>{b.name}</button>
            ))}
          </div>
        )}
        {branchState === 'error' && <Notice>That branch could not be loaded. Showing the whole gym.</Notice>}

        {/* ── now ── */}
        <section className="cr-now" aria-busy={branchState === 'loading'} data-old={branchState === 'loading' || undefined}>
          <Gauge pct={closed ? null : pct} tone={closed ? 'var(--faint)' : tone} levels={status?.thresholds}>
            <b className="cr-word">{closed ? 'Closed' : status?.label || '—'}</b>
            {!closed && (pct != null || count != null) && <span>{pct != null ? `${pct}% full` : `${count} inside`}</span>}
          </Gauge>
          {!closed && <Fresh freshness={live.freshness} />}
          {closed
            ? <p className="cr-say">{live.hours?.open ? <>Open {live.hours.open} to {live.hours.close}</> : status?.description}</p>
            : <p className="cr-say">{status?.recommendation || status?.description}</p>}
        </section>

        {/* ── when to go: the question most members open this to ask ── */}
        {best && !branchId && !closed && (
          <section className="cr-best">
            <span className="cl-chip" style={{ '--t': 'var(--good)', '--tb': 'rgb(var(--good-rgb) / .14)' }}><Icon name="clock" size={19} /></span>
            <div>
              <p>{best.when === 'today' ? 'Best time to go today' : 'Best time tomorrow'}</p>
              <b>{windowLabel(best)}</b>
            </div>
            <small>usually {amount(best.average)}</small>
          </section>
        )}

        {/* ── the day by the hour ── */}
        <section className="cr-day">
          <h3>{typical ? 'Today against a usual day' : 'Today by the hour'}</h3>
          {branchId && <p className="cr-hint">This part is for the whole gym.</p>}
          {state === 'loading' && !history && <div className="skeleton cr-wait" aria-busy="true" role="status" aria-label="Loading the day" />}
          {state === 'error' && <Notice>The day could not be loaded. The figure above is not affected.</Notice>}
          {chart && <HourChart typical={typical} today={today} now={nowHour} tone={tone} amount={amount} />}
          {state === 'ready' && history?.enabled === false && <Notice>Live crowd is not switched on for this gym.</Notice>}
          {state === 'ready' && history?.enabled !== false && !history?.sufficient && (
            <Notice>
              {history?.reason === 'counts_hidden_no_capacity'
                ? 'Your gym does not publish crowd numbers, and has not set a capacity to show them against.'
                : `The usual busy hours appear after ${history?.daysRequired ?? 7} days of attendance. Your gym has ${history?.daysOfHistory ?? 0} so far.`}
            </Notice>
          )}
        </section>

        {/* ── the figures, all measured. A gym that hides head-counts sends
              none, and the busiest HOUR is still safe to show. ── */}
        <dl className="cr-facts">
          <div>
            <dt>{live.peak != null ? 'Most today' : 'Busiest today'}</dt>
            <dd>{live.peak != null ? live.peak : live.peakHour != null ? hourLabel(live.peakHour) : '—'}</dd>
            {live.peak != null && live.peakHour != null && <small>around {hourLabel(live.peakHour)}</small>}
          </div>
          {vsYesterday != null && (
            <div>
              <dt>Vs yesterday</dt>
              <dd>{vsYesterday === 0 ? 'Same' : `${vsYesterday > 0 ? '+' : '−'}${Math.abs(vsYesterday)}`}</dd>
              <small>{unit === 'percent' ? `${yesterdayNow}% full` : `${yesterdayNow} inside`} at {hourLabel(nowHour)}</small>
            </div>
          )}
          <div>
            <dt>Holds{!status?.capacity && <InfoDot label="capacity" size={24}>Your gym has not told us how many people it holds, so no percentage is shown, only the head-count.</InfoDot>}</dt>
            <dd>{status?.capacity || 'Not set'}</dd>
            {!!status?.capacity && <small>people</small>}
          </div>
        </dl>

        {typical && (
          <dl className="cr-facts">
            <div><dt>Usually busiest</dt><dd>{windowLabel(history.busiestHours) || '—'}</dd>{history.busiestHours && <small>{amount(history.busiestHours.average)}</small>}</div>
            <div><dt>Usually quietest</dt><dd>{windowLabel(history.quietestHours) || '—'}</dd><small>{history.quietestHours ? amount(history.quietestHours.average) : 'not enough yet'}</small></div>
          </dl>
        )}
        {typical && history.byWeekday && <Week days={history.byWeekday} tone={tone} />}
        {typical && <p className="cr-hint">From {history.daysOfHistory} days of your gym&rsquo;s attendance.</p>}
      </div>
    </Sheet>
  );
}
