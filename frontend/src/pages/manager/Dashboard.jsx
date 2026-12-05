/**
 * MANAGER DASHBOARD -- every number from GET /api/manager/dashboard, which
 * computes it from the gym's own members, memberships and payments. The
 * money cards render only when the server sent the finance section (the
 * account holds reports.financial); nothing here is a placeholder.
 */
import { lazy, Suspense, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, PageSkeleton, ErrorState, Empty } from '../../components/UI.jsx';
import { usePortal, inr, fmtDate, fmtDateTime, METHOD_LABEL, PayStatus, Forbidden, actionText } from './portal.jsx';


// recharts stays in its own chunk: loaded only when there is a trend to draw.
const TrendChart = lazy(() => import('../../components/charts.jsx').then((m) => ({ default: m.TrendChart })));

const ICONS = {
  people: 'M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6M22 19v-1a4 4 0 0 0-3-3.9M16 4.1a3 3 0 0 1 0 5.8',
  check: 'M20 6 9 17l-5-5',
  clock: 'M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18',
  x: 'M18 6 6 18M6 6l12 12',
  wallet: 'M3 7h16a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h12M16 13.5h.01',
  pause: 'M10 9v6M14 9v6M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18',
  plus: 'M12 5v14M5 12h14',
  repeat: 'M17 2l4 4-4 4M3 11V9a3 3 0 0 1 3-3h15M7 22l-4-4 4-4M21 13v2a3 3 0 0 1-3 3H3',
  door: 'M15 3h4a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2h-4M10 17l5-5-5-5M15 12H3',
  rupee: 'M6 3h12M6 8h12M6 13l8.5 8M6 13h3a5 5 0 0 0 0-10',
  alert: 'M12 9v4M12 17h.01M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0',
};

function Stat({ label, value, sub, to, tone, icon }) {
  const color = tone || 'var(--accent)';
  const body = (
    <>
      {icon && (
        <span className="mp-stat-icon" style={{ background: `color-mix(in srgb, ${color} 14%, transparent)`, color }} aria-hidden="true">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={ICONS[icon]} /></svg>
        </span>
      )}
      <div className="stat-label mb-2 pr-9">{label}</div>
      <div className="mp-stat-value" style={{ color: tone || 'var(--ink)' }}>{value}</div>
      {sub && <div className="t-sub mt-1" style={{ fontSize: '.75rem' }}>{sub}</div>}
    </>
  );
  return to ? <Link to={to} className="mp-stat h-full">{body}</Link> : <div className="mp-stat h-full">{body}</div>;
}

const MONTH = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const compactInr = (v) => (v >= 100000 ? `₹${(v / 100000).toFixed(v >= 1000000 ? 0 : 1)}L` : v >= 1000 ? `₹${Math.round(v / 1000)}k` : `₹${Math.round(v)}`);

const today = () => new Date().toISOString().slice(0, 10);

export default function ManagerDashboard() {
  const portal = usePortal();
  const nav = useNavigate();
  const monthStart = `${(portal.today || today()).slice(0, 7)}-01`;
  const [from, setFrom] = useState(monthStart);
  const [to, setTo] = useState(portal.today || today());
  const { data, loading, error, reload } = useFetch(
    () => api(`/manager/dashboard?from=${from}&to=${to}`), [from, to]);

  if (!portal.can('dashboard.view')) return <Forbidden what="the dashboard" />;
  if (loading && !data) return <PageSkeleton variant="dashboard" />;
  if (error) return <ErrorState error={error} onRetry={reload} />;

  const m = data.membership;
  const f = data.finance;
  return (
    <div className="grid gap-6">
      <div className="mp-hero">
        <div className="flex gap-4 flex-wrap items-end justify-between">
          <div>
            <div className="t-sub" style={{ fontSize: '.8rem' }}>{fmtDate(data.today)}</div>
            <h1>{portal.gym?.name}</h1>
            <p className="t-sub mt-1">
              {m.active.toLocaleString('en-IN')} active of {m.total.toLocaleString('en-IN')} members
              {data.checkinsToday != null ? ` · ${data.checkinsToday} checked in today` : ''}
              {m.expiringSoon ? ` · ${m.expiringSoon} ending this week` : ''}
            </p>
          </div>
          <div className="flex gap-2 flex-wrap items-end">
            <label className="field"><span className="field-label">From</span><input className="input" type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
            <label className="field"><span className="field-label">To</span><input className="input" type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
            {portal.can('members.create') && <button className="btn-primary" onClick={() => nav('/manager/members/new')}>Register member</button>}
          </div>
        </div>
      </div>

      <section>
        <div className="mp-section-title">Members</div>
        <div className="mp-grid">
          <Stat label="Total members" icon="people" value={m.total.toLocaleString('en-IN')} to="/manager/members" />
          <Stat label="Active" icon="check" value={m.active} to="/manager/members?status=ACTIVE" tone="rgb(var(--good-rgb))" />
          <Stat label="Expiring in 7 days" icon="clock" value={m.expiringSoon} to="/manager/members?status=EXPIRING" tone={m.expiringSoon ? 'rgb(var(--warn-rgb))' : undefined} />
          <Stat label="Expired" icon="x" value={m.expired} to="/manager/members?status=EXPIRED" tone={m.expired ? 'rgb(var(--bad-rgb))' : undefined} />
          <Stat label="Awaiting payment" icon="wallet" value={m.pendingPayment} sub="Not active until paid" to="/manager/members?status=PENDING_PAYMENT" />
          <Stat label="Inactive" icon="pause" value={m.inactive} sub="Expired, cancelled, none or deactivated" to="/manager/members?status=INACTIVE" />
          <Stat label="New in range" icon="plus" value={m.newInRange} sub={`${fmtDate(data.range.from)} – ${fmtDate(data.range.to)}`} />
          <Stat label="Renewals in range" icon="repeat" value={m.renewalsInRange} />
          {data.checkinsToday != null && <Stat label="Check-ins today" icon="door" value={data.checkinsToday} to="/manager/checkin" />}
        </div>
      </section>

      {f && (
        <section>
          <div className="mp-section-title">Collections</div>
          <div className="mp-grid">
            <Stat label="Collected in range" icon="rupee" value={inr(f.collectedInRange)} sub={f.refundsInRange ? `after ${inr(f.refundsInRange)} refunded` : 'net of refunds'} to="/manager/payments" />
            <Stat label="Total collected" icon="rupee" value={inr(f.totalCollected)} sub="All time, net" />
            <Stat label="Outstanding dues" icon="alert" value={inr(f.pendingAmount)} to="/manager/members?payment=PARTIAL" tone={f.pendingAmount ? 'rgb(var(--warn-rgb))' : undefined} />
            <Stat label="Partly paid · unpaid" icon="wallet" value={`${f.partiallyPaid} · ${f.unpaid}`} sub="memberships" to="/manager/members?payment=UNPAID" />
          </div>
          {f.trend?.length > 0 && (
            <Card className="mt-4">
              <div className="mp-card-head">
                <div className="mp-section-title mb-0">Money in, last six months</div>
                <span className="t-sub text-sm tabular-nums">{inr(f.trend.reduce((a, x) => a + x.amount, 0))} total</span>
              </div>
              {f.trend.some((x) => x.amount) ? (
                <Suspense fallback={<div style={{ height: 150 }} />}>
                  <TrendChart data={f.trend.map((x) => ({ label: `${MONTH[Number(x.key.slice(5)) - 1]} ${x.key.slice(2, 4)}`, value: x.amount }))}
                    domain={[0, 'auto']} formatY={compactInr} />
                </Suspense>
              ) : <p className="t-sub text-sm">No payments in the last six months.</p>}
            </Card>
          )}
          <div className="grid gap-4 mt-4 lg:grid-cols-2">
            <Card>
              <div className="mp-section-title">By payment method</div>
              {f.byMethod.length ? f.byMethod.map((x) => <Breakdown key={x.key} label={METHOD_LABEL[x.key] || x.key} value={x.amount} max={f.byMethod[0].amount} />)
                : <p className="t-sub text-sm">No payments in this range.</p>}
            </Card>
            <Card>
              <div className="mp-section-title">By plan</div>
              {f.byPlan.length ? f.byPlan.map((x) => <Breakdown key={x.key} label={x.key} value={x.amount} max={f.byPlan[0].amount} />)
                : <p className="t-sub text-sm">No payments in this range.</p>}
            </Card>
          </div>
        </section>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <div className="mp-section-title">Expiring in the next 14 days</div>
          {data.upcomingExpirations.length ? (
            <ul className="grid gap-2">
              {data.upcomingExpirations.map((x) => (
                <li key={x.id}>
                  <Link to={`/manager/members/${x.id}`} className="flex items-center justify-between gap-3 text-sm">
                    <span className="min-w-0 truncate"><b>{x.name}</b> <span className="t-sub">· {x.planName}</span></span>
                    <span className="shrink-0 t-sub">{x.daysLeft === 0 ? 'ends today' : `${x.daysLeft} day${x.daysLeft === 1 ? '' : 's'} · ${fmtDate(x.endDate)}`}</span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : <p className="t-sub text-sm">No memberships end in the next two weeks.</p>}
        </Card>
        <Card>
          <div className="mp-section-title">Recent registrations</div>
          {data.recentRegistrations.length ? (
            <ul className="grid gap-2">
              {data.recentRegistrations.map((x) => (
                <li key={x.id}>
                  <Link to={`/manager/members/${x.id}`} className="flex items-center justify-between gap-3 text-sm">
                    <span className="min-w-0 truncate"><b>{x.name}</b> <span className="t-sub">· {x.planName || 'No plan'}</span></span>
                    <span className="shrink-0 flex items-center gap-2"><PayStatus state={x.paymentState} /><span className="t-sub">{fmtDate(x.registeredAt)}</span></span>
                  </Link>
                </li>
              ))}
            </ul>
          ) : <Empty title="No members yet" hint="Register your first member to see them here." />}
        </Card>
        {f && (
          <Card>
            <div className="mp-section-title">Recent payments</div>
            {f.recentPayments.length ? (
              <ul className="grid gap-2">
                {f.recentPayments.map((p) => (
                  <li key={p.id}>
                    <Link to={`/manager/members/${p.memberId}`} className="flex items-center justify-between gap-3 text-sm">
                      <span className="min-w-0 truncate"><b>{p.memberName}</b> <span className="t-sub">· {METHOD_LABEL[p.method] || p.method || '—'}</span></span>
                      <span className="shrink-0"><b className="tabular-nums">{inr(p.amount)}</b> <span className="t-sub">{fmtDate(p.paidAt)}</span></span>
                    </Link>
                  </li>
                ))}
              </ul>
            ) : <p className="t-sub text-sm">No payments recorded yet.</p>}
          </Card>
        )}
        <Card>
          <div className="mp-section-title">Recent activity</div>
          {data.activity.length ? (
            <ul className="grid gap-2 text-sm">
              {data.activity.map((a, i) => (
                <li key={i} className="flex justify-between gap-3">
                  <span className="min-w-0">
                    <b>{a.actor || 'Someone'}</b> {actionText(a.action)}{' '}
                    {a.memberName ? <Link to={`/manager/members/${a.memberId}`} style={{ color: 'var(--accent)' }}>{a.memberName}</Link> : 'a member'}
                  </span>
                  <span className="t-sub shrink-0">{fmtDateTime(a.at)}</span>
                </li>
              ))}
            </ul>
          ) : <p className="t-sub text-sm">Nothing yet.</p>}
        </Card>
      </div>
    </div>
  );
}

function Breakdown({ label, value, max }) {
  const pct = max > 0 ? Math.max(2, Math.round((Math.max(0, value) / max) * 100)) : 0;
  return (
    <div className="mb-3">
      <div className="flex justify-between text-sm mb-1"><span>{label}</span><b className="tabular-nums">{inr(value)}</b></div>
      <div className="mp-bar"><span style={{ width: `${pct}%` }} /></div>
    </div>
  );
}
