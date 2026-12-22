/**
 * MANAGER DASHBOARD -- how the gym is doing, on one screen.
 *
 * Four headline numbers, each compared with the same-length period just
 * before; a "needs attention" list that shows only what is actually wrong
 * (nothing at all when nothing is); money in and visits as charts; and the
 * three short lists a manager glances at. Every number comes from
 * GET /api/manager/dashboard. Breakdowns by plan, method and month live in
 * Reports, not here.
 */
import { lazy, Suspense, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, PageSkeleton, ErrorState, Seg } from '../../components/UI.jsx';
import { usePortal, inr, fmtDate, fmtDateTime, METHOD_LABEL, Forbidden, actionText, addDays } from './portal.jsx';

// recharts stays in its own chunk: loaded only when there is a trend to draw.
const TrendChart = lazy(() => import('../../components/charts.jsx').then((m) => ({ default: m.TrendChart })));

const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const DOW = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const compactInr = (v) => (v >= 100000 ? `₹${(v / 100000).toFixed(v >= 1000000 ? 0 : 1)}L` : v >= 1000 ? `₹${Math.round(v / 1000)}k` : `₹${Math.round(v)}`);

/** The period presets, all ending today except "Last month". */
function periodRange(key, today) {
  const [y, m] = today.split('-').map(Number);
  if (key === 'last') {
    const first = `${today.slice(0, 7)}-01`;
    const end = addDays(first, -1);
    return { from: `${end.slice(0, 7)}-01`, to: end };
  }
  if (key === '30') return { from: addDays(today, -29), to: today };
  if (key === 'year') return { from: `${y}-01-01`, to: today };
  return { from: `${y}-${String(m).padStart(2, '0')}-01`, to: today };
}
const PERIODS = [{ value: 'month', label: 'This month' }, { value: 'last', label: 'Last month' }, { value: '30', label: '30 days' }, { value: 'year', label: 'This year' }, { value: 'custom', label: 'Custom' }];

/** Check-ins count everyone the desk let in -- including people whose
 *  membership has lapsed -- so the share of active members can pass 100%.
 *  Show a percentage only when it is one; otherwise say what it means. */
function checkinNote(checkins, active) {
  if (!active) return null;
  if (checkins > active) return 'More than your active members: some have lapsed memberships';
  return `${Math.round((checkins / active) * 100)}% of active members`;
}

function Delta({ now, before }) {
  if (before == null) return null;
  if (!before && !now) return <span className="mp-delta">no change</span>;
  if (!before) return <span className="mp-delta is-up">new</span>;
  const pct = Math.round(((now - before) / before) * 100);
  if (pct === 0) return <span className="mp-delta">no change</span>;
  return <span className={`mp-delta ${pct > 0 ? 'is-up' : 'is-down'}`}>{pct > 0 ? '▲' : '▼'} {Math.abs(pct)}%</span>;
}

function Kpi({ label, value, sub, delta, to }) {
  const body = (
    <>
      <div className="stat-label mb-2">{label}</div>
      <div className="mp-stat-value">{value}</div>
      <div className="flex items-center gap-2 flex-wrap mt-1.5" style={{ fontSize: '.75rem' }}>
        {delta}
        {sub && <span className="t-sub">{sub}</span>}
      </div>
    </>
  );
  return to ? <Link to={to} className="mp-stat h-full">{body}</Link> : <div className="mp-stat h-full">{body}</div>;
}

function Attention({ items }) {
  return (
    <Card className="h-full">
      <div className="mp-section-title">Needs attention</div>
      {items.length ? (
        <div className="mp-list">
          {items.map((it) => (
            <Link key={it.key} to={it.to} className="mp-row">
              <span className="mp-dot" style={{ background: it.tone }} aria-hidden="true" />
              <span className="mp-row-main"><span className="mp-row-title block">{it.title}</span>{it.sub && <span className="mp-row-sub block">{it.sub}</span>}</span>
              <span style={{ color: "var(--faint)" }} aria-hidden="true">›</span>
            </Link>
          ))}
        </div>
      ) : (
        <div className="mp-allclear">
          <span aria-hidden="true">✓</span>
          <div><b>All clear</b><div className="t-sub text-sm">No dues, no unpaid memberships, nothing ending this week.</div></div>
        </div>
      )}
    </Card>
  );
}

function Visits({ days, today }) {
  const max = Math.max(1, ...days.map((d) => d.count));
  const total = days.reduce((a, d) => a + d.count, 0);
  return (
    <Card className="h-full">
      <div className="mp-card-head">
        <div className="mp-section-title mb-0">Visits, last 14 days</div>
        <span className="t-sub text-sm tabular-nums">{total} check-ins</span>
      </div>
      <div className="mp-visits" role="img" aria-label={`Check-ins per day for the last 14 days, ${total} in total`}>
        {days.map((d) => {
          const dow = new Date(`${d.date}T00:00:00Z`).getUTCDay();
          return (
            <div key={d.date} className={`mp-visit${d.date === today ? ' is-today' : ''}`} title={`${fmtDate(d.date)}: ${d.count}`}>
              <span className="mp-visit-n">{d.count || ''}</span>
              <span className="mp-visit-bar" style={{ height: `${Math.max(3, (d.count / max) * 100)}%` }} />
              <span className="mp-visit-day">{DOW[dow].slice(0, 1)}</span>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

export default function ManagerDashboard() {
  const portal = usePortal();
  const nav = useNavigate();
  const today = portal.today || new Date().toISOString().slice(0, 10);
  const [period, setPeriod] = useState('month');
  const [custom, setCustom] = useState(() => periodRange('month', today));
  const rg = period === 'custom' ? custom : periodRange(period, today);
  const { data, loading, error, reload } = useFetch(() => api(`/manager/dashboard?from=${rg.from}&to=${rg.to}`), [rg.from, rg.to], { keep: `/manager/dashboard:${rg.from}:${rg.to}` });

  if (!portal.can('dashboard.view')) return <Forbidden what="the dashboard" />;
  if (loading && !data) return <PageSkeleton variant="dashboard" />;
  if (error) return <ErrorState error={error} onRetry={reload} />;

  const m = data.membership;
  const f = data.finance;
  const p = data.previous || {};
  const periodName = PERIODS.find((x) => x.value === period)?.label.toLowerCase() || 'this period';
  const vs = 'vs previous period';

  const attention = [
    m.expiringSoon > 0 && { key: 'exp', tone: 'rgb(var(--warn-rgb))', title: `${m.expiringSoon} membership${m.expiringSoon === 1 ? '' : 's'} ending this week`, sub: 'Remind them to renew', to: '/manager/members?status=EXPIRING' },
    f && f.pendingAmount > 0 && { key: 'dues', tone: 'rgb(var(--warn-rgb))', title: `${inr(f.pendingAmount)} in dues`, sub: `${m.owing} member${m.owing === 1 ? '' : 's'} owe money`, to: '/manager/members?owes=1' },
    m.pendingPayment > 0 && { key: 'pend', tone: 'rgb(var(--bad-rgb))', title: `${m.pendingPayment} waiting for payment`, sub: 'Not active until they pay', to: '/manager/members?status=PENDING_PAYMENT' },
    m.noWaiver > 0 && { key: 'waiver', tone: 'rgb(var(--warn-rgb))', title: `${m.noWaiver} training without a health form`, sub: 'Ask them to fill in the declaration and waiver', to: '/manager/members?waiver=missing' },
    m.expired > 0 && { key: 'expd', tone: 'var(--faint)', title: `${m.expired} expired, not renewed`, sub: 'Win them back', to: '/manager/members?status=EXPIRED' },
  ].filter(Boolean);

  return (
    <div className="grid gap-5">
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <h1 className="t-title">Dashboard</h1>
          <p className="t-sub mt-1">{fmtDate(rg.from)} – {fmtDate(rg.to)}{loading ? ' · updating…' : ''}</p>
        </div>
        {portal.can('members.create') && <button className="btn-primary" onClick={() => nav('/manager/members/new')}>Register member</button>}
      </div>
      <div className="flex gap-3 flex-wrap items-end">
        <Seg options={PERIODS} value={period} onChange={setPeriod} />
        {period === 'custom' && (
        <div className="flex gap-2 flex-wrap items-end">
          <label className="field"><span className="field-label">From</span><input className="input" type="date" value={custom.from} max={custom.to} onChange={(e) => e.target.value && setCustom({ ...custom, from: e.target.value })} /></label>
          <label className="field"><span className="field-label">To</span><input className="input" type="date" value={custom.to} min={custom.from} max={today} onChange={(e) => e.target.value && setCustom({ ...custom, to: e.target.value })} /></label>
        </div>
        )}
      </div>

      <div className="mp-grid">
        <Kpi label="Active members" value={m.active.toLocaleString('en-IN')} sub={`of ${m.total.toLocaleString('en-IN')} registered`} to="/manager/members?status=ACTIVE" />
        {f ? <Kpi label={`Money in, ${periodName}`} value={inr(f.collectedInRange)} delta={<Delta now={f.collectedInRange} before={p.collectedInRange} />} sub={f.refundsInRange ? `after ${inr(f.refundsInRange)} refunds` : vs} to="/manager/payments" />
          : <Kpi label="Ending this week" value={m.expiringSoon} to="/manager/members?status=EXPIRING" />}
        <Kpi label="New members" value={m.newInRange} delta={<Delta now={m.newInRange} before={p.newInRange} />} sub={`${m.renewalsInRange} renewal${m.renewalsInRange === 1 ? '' : 's'}`} to="/manager/members" />
        {data.checkinsToday != null
          ? <Kpi label="Checked in today" value={data.checkinsToday} sub={checkinNote(data.checkinsToday, m.active)} to="/manager/checkin" />
          : <Kpi label="Renewals" value={m.renewalsInRange} delta={<Delta now={m.renewalsInRange} before={p.renewalsInRange} />} />}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        {f ? (
          <Card className="lg:col-span-2">
            <div className="mp-card-head">
              <div className="mp-section-title mb-0">Money in, last six months</div>
              <Link to="/manager/reports" className="btn-ghost btn-sm">Reports</Link>
            </div>
            {f.trend.some((x) => x.amount) ? (
              <Suspense fallback={<div style={{ height: 150 }} />}>
                <TrendChart data={f.trend.map((x) => ({ label: `${MONTH[Number(x.key.slice(5)) - 1]} ${x.key.slice(2, 4)}`, value: x.amount }))}
                  domain={[0, 'auto']} formatY={compactInr} />
              </Suspense>
            ) : <p className="t-sub text-sm">No payments in the last six months.</p>}
          </Card>
        ) : data.visits ? <div className="lg:col-span-2"><Visits days={data.visits} today={data.today} /></div> : null}
        <Attention items={attention} />
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        {f && data.visits && <Visits days={data.visits} today={data.today} />}
        <Card>
          <div className="mp-card-head">
            <div className="mp-section-title mb-0">Ending in the next 14 days</div>
            <Link to="/manager/today" className="btn-ghost btn-sm">Today</Link>
          </div>
          {data.upcomingExpirations.length ? (
            <div className="mp-list">
              {data.upcomingExpirations.slice(0, 6).map((x) => (
                <Link key={x.id} to={`/manager/members/${x.id}`} className="mp-row">
                  <span className="mp-row-main"><span className="mp-row-title block truncate">{x.name}</span><span className="mp-row-sub block">{x.planName}</span></span>
                  <span className={`mp-days${x.daysLeft <= 3 ? ' is-soon' : ''}`}>{x.daysLeft === 0 ? 'today' : `${x.daysLeft}d`}</span>
                </Link>
              ))}
            </div>
          ) : <p className="t-sub text-sm">No memberships end in the next two weeks.</p>}
        </Card>
        {f && (
          <Card>
            <div className="mp-card-head">
              <div className="mp-section-title mb-0">Latest payments</div>
              <Link to="/manager/payments" className="btn-ghost btn-sm">All</Link>
            </div>
            {f.recentPayments.length ? (
              <div className="mp-list">
                {f.recentPayments.slice(0, 6).map((x) => (
                  <Link key={x.id} to={`/manager/members/${x.memberId}`} className="mp-row">
                    <span className="mp-row-main"><span className="mp-row-title block truncate">{x.memberName}</span><span className="mp-row-sub block">{METHOD_LABEL[x.method] || x.method || '—'} · {fmtDate(x.paidAt)}</span></span>
                    <b className="tabular-nums">{inr(x.amount)}</b>
                  </Link>
                ))}
              </div>
            ) : <p className="t-sub text-sm">No payments recorded yet.</p>}
          </Card>
        )}
        {!f && (
          <Card>
            <div className="mp-section-title">Recent activity</div>
            <ActivityList items={data.activity} />
          </Card>
        )}
      </div>
      {f && (
        <Card>
          <div className="mp-section-title">Recent activity</div>
          <ActivityList items={data.activity.slice(0, 6)} />
        </Card>
      )}
    </div>
  );
}

function ActivityList({ items }) {
  if (!items.length) return <p className="t-sub text-sm">Nothing yet.</p>;
  return (
    <ul className="grid gap-2 text-sm">
      {items.map((a, i) => (
        <li key={i} className="flex justify-between gap-3">
          <span className="min-w-0">
            <b>{a.actor || 'Someone'}</b> {actionText(a.action)}{' '}
            {a.memberName ? <Link to={`/manager/members/${a.memberId}`} style={{ color: 'var(--accent)' }}>{a.memberName}</Link> : 'a member'}
          </span>
          <span className="t-sub shrink-0">{fmtDateTime(a.at)}</span>
        </li>
      ))}
    </ul>
  );
}
