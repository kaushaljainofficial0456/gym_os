/**
 * GYM CROWD LIVE — the owner's command centre.
 *
 * Two questions, answered in that order:
 *   1. What is happening in my building right now?
 *   2. Can I trust that number?
 *
 * That is why freshness, device health, alerts and the reconciliation
 * queue sit ON this screen rather than behind a settings tab. An occupancy
 * figure with no provenance is worse than no figure: it gets used.
 *
 * EVERY NUMBER IS LABELLED FOR WHAT IT IS (see backend analytics.js):
 * entries and exits are MEASURED door events; occupancy by hour is what
 * we RECORDED at the time (snapshots), never reconstructed afterwards;
 * comparisons are CALCULATED like-for-like -- entries so far today versus
 * entries by the same hour yesterday, never against a whole day.
 *
 * PRIVACY: aggregate by default. Names of the people inside appear only in
 * the operational view, which is opt-in per visit, and each look is
 * written to the access audit log on the server.
 *
 * POLLING, NOT SOCKETS: this codebase has no WebSocket or SSE, and
 * inventing one for a screen would be shared plumbing built for one
 * caller. The poll pauses when the tab is hidden and stops on unmount.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown } from 'lucide-react';
import { api } from '../../api.js';
import { PageHeader, ErrorState, PageSkeleton, Empty, Modal } from '../../components/UI.jsx';
import { AlertList } from '../../components/access/OpsPanels.jsx';
import { Field, ErrorLine, When, useToast } from '../../components/access/shared.jsx';

const TONE = {
  none: 'var(--faint)', info: 'var(--accent)', low: 'var(--good)',
  medium: 'var(--warn)', high: 'var(--gold)', critical: 'var(--bad)',
};
const REFRESH_MS = 20_000;
const SIDE_REFRESH_MS = 60_000;
const hourLabel = (h) => `${h % 12 === 0 ? 12 : h % 12}${h < 12 ? 'a' : 'p'}`;

function useLivePoll(fn, ms) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const saved = useRef(fn);
  saved.current = fn;
  const run = useCallback(async () => {
    try { setState({ data: await saved.current(), error: null, loading: false }); }
    catch (e) { setState((s) => ({ data: s.data, error: e, loading: false })); }
  }, []);
  useEffect(() => {
    let timer = null;
    let cancelled = false;
    const tick = async () => {
      if (cancelled) return;
      if (document.visibilityState === 'visible') await run();
      if (!cancelled) timer = setTimeout(tick, ms);
    };
    tick();
    const onVisible = () => { if (document.visibilityState === 'visible') run(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { cancelled = true; if (timer) clearTimeout(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [run, ms]);
  return { ...state, refresh: run };
}

function Ring({ pct, tone, centre, sub, size = 168 }) {
  const stroke = 14;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const [shown, setShown] = useState(0);
  useEffect(() => {
    const t = requestAnimationFrame(() => setShown(Math.max(0, Math.min(1, (pct ?? 0) / 100))));
    return () => cancelAnimationFrame(t);
  }, [pct]);
  return (
    <div className="relative grid place-items-center shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--line)" strokeWidth={stroke} />
        {pct != null && (
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={tone} strokeWidth={stroke}
                  strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - shown)}
                  style={{ transform: 'rotate(-90deg)', transformOrigin: '50% 50%', transition: 'stroke-dashoffset .9s cubic-bezier(.22,.61,.36,1)' }} />
        )}
      </svg>
      <div className="absolute inset-0 grid place-content-center text-center">
        <div className="font-black tabular-nums leading-none" style={{ fontSize: 40, color: 'var(--ink)' }}>{centre}</div>
        {sub && <div className="mt-1.5" style={{ fontSize: 14, color: 'var(--mute)' }}>{sub}</div>}
      </div>
    </div>
  );
}

function Freshness({ freshness }) {
  if (!freshness) return null;
  const tone = freshness.isLive ? 'var(--good)' : freshness.state === 'stale' ? 'var(--bad)' : 'var(--warn)';
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full px-2.5" style={{ minHeight: 28, border: `1px solid ${tone}` }}>
      <span className="rounded-full" style={{ width: 6, height: 6, background: tone }} aria-hidden="true" />
      <span className="font-semibold" style={{ fontSize: 13, color: tone }}>{freshness.label}</span>
    </span>
  );
}

/** A number with a word under it, on the main card. */
const Fact = ({ value, label }) => (
  <div className="min-w-0">
    <div className="font-bold tabular-nums" style={{ fontSize: 22, letterSpacing: '-.02em', color: 'var(--ink)' }}>{value}</div>
    <div style={{ fontSize: 14, color: 'var(--mute)' }}>{label}</div>
  </div>
);

const Line = ({ label, sub, value, tone, children }) => (
  <div className="ws-row ws-row--static ws-row--plain">
    <span className="ws-row-main"><span className="ws-row-title">{label}</span>{sub && <span className="ws-row-sub">{sub}</span>}</span>
    {value != null && <b className="tabular-nums" style={{ fontSize: 15.5, color: tone || 'var(--ink)' }}>{value}</b>}
    {children}
  </div>
);

/**
 * Entries per hour, today as bars and yesterday as a line, both in the
 * gym's local hours. Separate series for separate facts: entries are
 * counted, and are not drawn on the same axis as occupancy.
 */
function HourlyChart({ today, yesterday, nowHour }) {
  const max = Math.max(1, ...today.map((h) => h.entries), ...yesterday.map((h) => h.entries));
  const peak = today.reduce((b, h) => (h.entries > (b?.entries ?? -1) ? h : b), null);
  // Yesterday's line runs through the middle of each hour's bar, in a
  // stretched 0-100 box whose stroke keeps its width at any size.
  const line = yesterday.map((h, i) => `${i ? 'L' : 'M'}${((i + 0.5) / 24) * 100},${100 - (h.entries / max) * 94}`).join('');
  return (
    <div>
      <div className="hc" role="img"
        aria-label={`Entries by hour today${peak?.entries ? `, busiest around ${hourLabel(peak.hour)} with ${peak.entries}` : ''}. Yesterday shown as a line.`}>
        {today.map((h, i) => (
          <i key={h.hour} className={i === nowHour ? 'is-now' : i < nowHour ? 'is-past' : undefined} style={{ '--h': `${(h.entries / max) * 94}%`, animationDelay: `${i * 12}ms` }}
            title={`${hourLabel(h.hour)}: ${h.entries} in, ${h.exits} out today; yesterday ${yesterday[i].entries} in`} />
        ))}
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          <path d={line} fill="none" stroke="var(--ink)" strokeWidth="1.5" strokeOpacity=".5" strokeDasharray="4 4" vectorEffect="non-scaling-stroke" />
        </svg>
      </div>
      <div className="hc-x" aria-hidden="true">
        {today.map((h, i) => <span key={h.hour}>{i % 6 === 0 || i === 23 ? hourLabel(i) : ''}</span>)}
      </div>
      <div className="flex gap-4 mt-2 text-[13px]" style={{ color: 'var(--mute)' }}>
        <span className="flex items-center gap-1"><span style={{ width: 8, height: 8, background: 'var(--accent)', borderRadius: 2 }} /> Today</span>
        <span className="flex items-center gap-1"><span style={{ width: 12, height: 0, borderTop: '1.5px dashed var(--ink)', opacity: 0.55 }} /> Yesterday</span>
      </div>
    </div>
  );
}

/** Average arrivals per weekday × hour. On narrow screens it scrolls. */
function WeeklyHeat({ weekly }) {
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const max = Math.max(1, ...weekly.grid.flatMap((d) => d.hours.map((v) => v || 0)));
  return (
    <div className="overflow-x-auto">
      <table className="text-[12px]" style={{ borderCollapse: 'separate', borderSpacing: 2, minWidth: 520 }}>
        <thead>
          <tr>
            <th />
            {Array.from({ length: 24 }, (_, h) => <th key={h} className="font-normal" style={{ color: 'var(--faint)' }}>{h % 3 === 0 ? hourLabel(h) : ''}</th>)}
          </tr>
        </thead>
        <tbody>
          {weekly.grid.map((d) => (
            <tr key={d.dow}>
              <th className="font-normal pr-1 text-left" style={{ color: 'var(--mute)' }}>{days[d.dow]}</th>
              {d.hours.map((v, h) => (
                <td key={h} title={v == null ? 'No data' : `${days[d.dow]} ${hourLabel(h)}: about ${v} arrivals`}
                    style={{ width: 16, height: 16, borderRadius: 3, background: v == null ? 'transparent' : `rgb(var(--accent-rgb) / ${0.08 + (v / max) * 0.85})`, border: v == null ? '1px dashed var(--line)' : 'none' }} />
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CloseSessionSheet({ session, onClose, onDone }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true); setError('');
    try {
      await api(`/admin/access/sessions/${session.id}/close`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) });
      onDone();
    } catch (e) { setError(e.message || 'Could not close the session.'); }
    setBusy(false);
  };
  return (
    <Modal open onClose={onClose} title={`Mark ${session.name} as left`}>
      <div className="space-y-3">
        <p className="t-sub">Use this when somebody left without scanning out.</p>
        <Field label="Reason" help="Kept in the door history.">
          <input className="input" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Seen leaving, forgot to scan out" />
        </Field>
        <ErrorLine>{error}</ErrorLine>
        <button className="btn btn-primary w-full" onClick={save} disabled={busy || reason.trim().length < 3}>{busy ? 'Saving…' : 'Mark as left'}</button>
      </div>
    </Modal>
  );
}

export default function GymCrowd() {
  const live = useLivePoll(() => api('/admin/access/live'), REFRESH_MS);
  /* Alerts, analytics and the event feed on their own slower poll. Loading
     them once on mount was wrong in a way that only shows on a screen left
     open: an alert raised at 10:04 stayed invisible until the owner
     reloaded, on the one screen whose job is to say something needs
     attention. They also run a beat behind /live deliberately -- the alert
     evaluation happens inside the tick that /live triggers. */
  const side = useLivePoll(async () => {
    const [a, al, e] = await Promise.all([
      api('/admin/access/analytics').catch(() => null),
      api('/admin/access/alerts').catch(() => null),
      api('/admin/access/events?limit=15').catch(() => null),
    ]);
    return { analytics: a, alerts: al?.alerts || [], events: e?.events || [] };
  }, SIDE_REFRESH_MS);
  const analytics = side.data?.analytics || null;
  // Ones already seen stay in Door access; here only what is new.
  const alerts = side.data?.alerts?.filter((a) => a.status !== 'ACKNOWLEDGED') || null;
  const events = side.data?.events || null;
  const [view, setView] = useState('aggregate');
  const [sessions, setSessions] = useState(null);
  const [closing, setClosing] = useState(null);
  const [busy, setBusy] = useState(false);
  const [toast, showToast] = useToast();

  const loadSessions = useCallback(async () => {
    try { setSessions((await api('/admin/access/sessions')).sessions); } catch (e) { showToast(e.message); setView('aggregate'); }
  }, [showToast]);
  useEffect(() => { if (view === 'detail') loadSessions(); }, [view, loadSessions]);

  const d = live.data;
  const crowd = d?.crowd;
  const tone = TONE[crowd?.severity] || 'var(--accent)';
  /* The gym's hour, not the browser's: the bars are bucketed in the gym's
     timezone, and an owner checking in from abroad should still see the
     right hours greyed out as not-yet-happened. */
  const nowHour = useMemo(() => {
    try {
      return Number(new Intl.DateTimeFormat('en-GB', { hour: 'numeric', hourCycle: 'h23', timeZone: analytics?.timezone || undefined })
        .format(new Date())) % 24;
    } catch { return new Date().getHours(); }
  }, [analytics, d]);

  const refreshAll = () => { live.refresh(); side.refresh(); if (view === 'detail') loadSessions(); };

  const runReconcile = async () => {
    setBusy(true);
    try {
      const r = await api('/admin/access/reconciliation/run', { method: 'POST', body: JSON.stringify({ maxHours: 12 }) });
      showToast(r.closed === 0 ? 'Everyone inside is still inside.' : `${r.closed} ${r.closed === 1 ? 'person' : 'people'} marked as left.`);
      refreshAll();
    } catch (e) { showToast(e.message || 'That did not work. Try again.'); }
    setBusy(false);
  };

  const ack = async (a) => {
    try { await api(`/admin/access/alerts/${a.id}/acknowledge`, { method: 'POST' }); side.refresh(); }
    catch (e) { showToast(e.message); }
  };

  if (live.loading && !d) return <PageSkeleton variant="dashboard" label="Loading live occupancy" />;
  if (live.error && !d) return <ErrorState error={live.error} onRetry={live.refresh} />;

  const unresolved = (d?.unresolved?.unmatched || 0) + (d?.unresolved?.rejected || 0) + (d?.unresolved?.staleSessions || 0);

  const devices = d?.devices;
  // Nothing has ever scanned in and no door is connected: one card that says
  // what to do, instead of eight that say zero.
  const notConnected = !devices?.total && !d?.inside && !d?.entriesToday && (!analytics || analytics.source === 'none') && !events?.length;
  const free = d?.capacity ? Math.max(0, d.capacity - (d.inside || 0)) : null;

  if (side.data && notConnected) {
    return (
      <div className="space-y-5">
        <PageHeader title="Live crowd" sub="Who is in the gym right now." />
        <div className="card p-6">
          <Empty art="people" title="Connect your door first" hint="When members scan in, you see how full the gym is, and so do they."
            action={<Link className="btn-primary" to="/app/trainer/access">Connect a door</Link>} />
        </div>
        {toast}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <PageHeader title="Live crowd" sub="Who is in the gym right now." right={<Freshness freshness={d?.freshness} />} />

      {/* ── now ── */}
      <div className="card p-5 sm:p-6 flex flex-col sm:flex-row items-center gap-6">
        <Ring pct={crowd?.occupancyPercentage} tone={tone}
              centre={d?.inside ?? '—'} sub={d?.capacity ? `of ${d.capacity} inside` : 'inside'} />
        <div className="flex-1 min-w-0 w-full text-center sm:text-left">
          <div className="font-bold" style={{ fontSize: 24, letterSpacing: '-.025em', color: tone }}>{crowd?.label || '—'}</div>
          <p className="t-sub mt-1">{crowd?.description}</p>
          <div className="grid grid-cols-3 gap-3 mt-5">
            <Fact value={d?.entriesToday ?? 0} label="came today" />
            <Fact value={d?.exitsToday ?? 0} label="left today" />
            {free != null ? <Fact value={free} label="places free" /> : (
              <Link to="/app/trainer/access?tab=settings" className="self-center font-semibold" style={{ fontSize: 14, color: 'var(--accent)' }}>Set how many fit</Link>
            )}
          </div>
          {d?.simulatedInside > 0 && <p className="mt-3" style={{ fontSize: 13.5, color: 'var(--warn)' }}>Plus {d.simulatedInside} pretend {d.simulatedInside === 1 ? 'person' : 'people'} from the demo door. Members never see them.</p>}
        </div>
      </div>

      {alerts && alerts.length > 0 && (
        <section className="ws-group-wrap">
          <h2 className="ws-group-title">Needs a look</h2>
          <AlertList alerts={alerts} onAcknowledge={ack} />
        </section>
      )}

      {/* ── who is inside ── */}
      {d?.inside > 0 && <section className="ws-group-wrap">
        <div className="ws-group-head">
          <h2 className="ws-group-title">Who is inside</h2>
          {/* Names are asked for, not shown: each look is written to the door history. */}
          <button type="button" className="btn-ghost btn-sm" aria-expanded={view === 'detail'} onClick={() => setView((v) => (v === 'detail' ? 'aggregate' : 'detail'))}>{view === 'detail' ? 'Hide names' : 'Show names'}</button>
        </div>
        {view === 'detail' && (
          <div className="ws-group">
            {!sessions ? <Line label="Loading…" /> : !sessions.length ? <Line label="Nobody right now" /> : sessions.map((s) => (
              <Line key={s.id} label={<>{s.name}{s.demo && <span style={{ color: 'var(--warn)' }}> · demo</span>}</>}
                sub={<>Since <When at={s.enteredAt} />{s.branch ? ` · ${s.branch}` : ''}</>}>
                <button type="button" className="btn-secondary btn-sm" onClick={() => setClosing(s)}>Left</button>
              </Line>
            ))}
          </div>
        )}
      </section>}

      {/* ── hourly ── */}
      <div className="card p-5">
        <h2 className="ws-section-title mb-1">Busy hours today</h2>
        <p className="t-sub mb-3" style={{ fontSize: 14 }}>
          {analytics?.peakToday?.occupancy ? `Busiest around ${hourLabel(analytics.peakToday.hour)}m, with ${analytics.peakToday.occupancy} inside.` : 'Nobody has come in yet today.'}
        </p>
        {!analytics ? <div className="h-28" /> : analytics.source === 'none' ? null : (
          <HourlyChart today={analytics.today} yesterday={analytics.yesterday} nowHour={nowHour} />
        )}
      </div>

      {d?.branches?.length > 1 && (
        <section className="ws-group-wrap">
          <h2 className="ws-group-title">By branch</h2>
          <div className="ws-group">
            {[...d.branches].sort((x, y) => y.occupancy - x.occupancy).map((b) => <Line key={b.id} label={b.name} value={`${b.occupancy} inside`} />)}
          </div>
        </section>
      )}

      {/* ── everything else, for whoever wants it ── */}
      <details className="ws-more-info">
        <summary>More details<ChevronDown size={20} strokeWidth={2} aria-hidden="true" /></summary>
        <div className="grid gap-5 mt-5">
          <div className="ws-group">
            {analytics?.avgVisitMin != null && <Line label="Average visit" value={`${analytics.avgVisitMin} min`} />}
            {analytics?.week && <Line label="Visits this week" sub={analytics.week.pctChange != null ? `${Math.abs(analytics.week.pctChange)}% ${analytics.week.pctChange >= 0 ? 'more' : 'fewer'} than last week by now` : null} value={analytics.week.thisWeekSoFar} />}
            <Line label="Door devices" sub={devices?.total ? (devices.online === devices.total ? 'All working' : 'Some have stopped sending') : 'None added yet'}
              value={devices?.total ? `${devices.online} of ${devices.total}` : null} tone={devices?.total && devices.online < devices.total ? 'var(--warn)' : undefined}>
              {!devices?.total && <Link className="btn-secondary btn-sm" to="/app/trainer/access?tab=devices">Add one</Link>}
            </Line>
            {unresolved > 0 && (
              <Line label="Scans we could not match" value={unresolved} tone="var(--warn)"
                sub={[d.unresolved.unmatched > 0 && `${d.unresolved.unmatched} not recognised`, d.unresolved.staleSessions > 0 && `${d.unresolved.staleSessions} never scanned out`, d.unresolved.rejected > 0 && `${d.unresolved.rejected} not readable`].filter(Boolean).join(' · ')} />
            )}
            {d?.unresolved?.staleSessions > 0 && <button type="button" className="ws-row ws-row--plain" onClick={runReconcile} disabled={busy}><span className="ws-row-main"><span className="ws-row-title" style={{ color: 'var(--accent)' }}>{busy ? 'Saving…' : 'Mark them all as left'}</span></span></button>}
          </div>

          {analytics?.weekly && (
            <div className="card p-5">
              <h2 className="ws-section-title mb-3">Busy times in a week</h2>
              {analytics.weekly.sufficient ? <WeeklyHeat weekly={analytics.weekly} /> : (
                <p className="t-sub">Shows after {analytics.weekly.daysRequired} days of scans. {analytics.weekly.daysWithData} so far.</p>
              )}
            </div>
          )}

          {events?.length > 0 && (
            <section className="ws-group-wrap">
              <div className="ws-group-head">
                <h2 className="ws-group-title">Latest scans</h2>
                <Link to="/app/trainer/access?tab=events" className="btn-ghost btn-sm">See all</Link>
              </div>
              <div className="ws-group">
                {events.slice(0, 8).map((e) => (
                  <Line key={e.id} label={e.member || 'Not recognised'}
                    sub={<>{e.type === 'EXIT' ? 'Left' : e.type === 'ENTRY' ? 'Came in' : e.type.toLowerCase()} · <When at={e.occurredAt} />{e.source === 'demo' ? ' · demo' : ''}</>}
                    value={e.status === 'PROCESSED' ? null : e.status === 'IGNORED_DUPLICATE' ? 'Repeat' : e.status === 'UNMATCHED' ? 'Unknown' : 'Problem'} tone={e.status === 'IGNORED_DUPLICATE' ? 'var(--mute)' : 'var(--warn)'} />
                ))}
              </div>
            </section>
          )}
        </div>
      </details>

      {closing && (
        <CloseSessionSheet session={closing} onClose={() => setClosing(null)}
                           onDone={() => { setClosing(null); showToast('Marked as left.'); refreshAll(); }} />
      )}
      {toast}
    </div>
  );
}
