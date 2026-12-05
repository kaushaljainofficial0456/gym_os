/**
 * MANAGER DASHBOARD -- every number from GET /api/manager/dashboard, which
 * computes it from the gym's own members, memberships and payments. The
 * money cards render only when the server sent the finance section (the
 * account holds reports.financial); nothing here is a placeholder.
 */
import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, PageHeader, PageSkeleton, ErrorState, Empty } from '../../components/UI.jsx';
import { usePortal, inr, fmtDate, fmtDateTime, METHOD_LABEL, PayStatus, Forbidden, actionText } from './portal.jsx';


function Stat({ label, value, sub, to, tone }) {
  const body = (
    <div className="card p-4 h-full">
      <div className="stat-label mb-2">{label}</div>
      <div className="font-grotesk tabular-nums" style={{ fontSize: '1.55rem', fontWeight: 800, letterSpacing: '-.02em', color: tone || 'var(--ink)' }}>{value}</div>
      {sub && <div className="t-sub mt-1" style={{ fontSize: '.75rem' }}>{sub}</div>}
    </div>
  );
  return to ? <Link to={to} className="block">{body}</Link> : body;
}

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
      <PageHeader title="Dashboard" sub={`${portal.gym?.name} · ${fmtDate(data.today)}`}
        right={(
          <div className="flex gap-2 flex-wrap items-end">
            <label className="field"><span className="field-label">From</span><input className="input" type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
            <label className="field"><span className="field-label">To</span><input className="input" type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
            {portal.can('members.create') && <button className="btn-primary" onClick={() => nav('/manager/members/new')}>Register member</button>}
          </div>
        )} />

      <section>
        <div className="mp-section-title">Members</div>
        <div className="mp-grid">
          <Stat label="Total members" value={m.total.toLocaleString('en-IN')} to="/manager/members" />
          <Stat label="Active" value={m.active} to="/manager/members?status=ACTIVE" tone="rgb(var(--good-rgb))" />
          <Stat label="Expiring in 7 days" value={m.expiringSoon} to="/manager/members?status=EXPIRING" tone={m.expiringSoon ? 'rgb(var(--warn-rgb))' : undefined} />
          <Stat label="Expired" value={m.expired} to="/manager/members?status=EXPIRED" tone={m.expired ? 'rgb(var(--bad-rgb))' : undefined} />
          <Stat label="Awaiting payment" value={m.pendingPayment} sub="Not active until paid" to="/manager/members?status=PENDING_PAYMENT" />
          <Stat label="Inactive" value={m.inactive} sub="Expired, cancelled, none or deactivated" to="/manager/members?status=INACTIVE" />
          <Stat label="New in range" value={m.newInRange} sub={`${fmtDate(data.range.from)} – ${fmtDate(data.range.to)}`} />
          <Stat label="Renewals in range" value={m.renewalsInRange} />
          {data.checkinsToday != null && <Stat label="Check-ins today" value={data.checkinsToday} />}
        </div>
      </section>

      {f && (
        <section>
          <div className="mp-section-title">Collections</div>
          <div className="mp-grid">
            <Stat label="Collected in range" value={inr(f.collectedInRange)} sub={f.refundsInRange ? `after ${inr(f.refundsInRange)} refunded` : 'net of refunds'} to="/manager/payments" />
            <Stat label="Total collected" value={inr(f.totalCollected)} sub="All time, net" />
            <Stat label="Outstanding dues" value={inr(f.pendingAmount)} to="/manager/members?payment=PARTIAL" tone={f.pendingAmount ? 'rgb(var(--warn-rgb))' : undefined} />
            <Stat label="Partly paid · unpaid" value={`${f.partiallyPaid} · ${f.unpaid}`} sub="memberships" to="/manager/members?payment=UNPAID" />
          </div>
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
