/**
 * REPORTS -- registrations, renewals, collections and dues for a date
 * range (GET /api/manager/reports), plus CSV exports built by the server
 * from the same data.
 */
import { useState } from 'react';
import { api, downloadFile } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, PageHeader, Spinner, ErrorState } from '../../components/UI.jsx';
import { usePortal, inr, fmtDate, METHOD_LABEL, Notice, errText, Forbidden, Stat } from './portal.jsx';
import { DateField } from '../../components/pick/index.js';

const monthName = (k) => {
  const [y, m] = String(k).split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, 1)).toLocaleString('en-IN', { month: 'short', year: 'numeric', timeZone: 'UTC' });
};

export default function Reports() {
  const portal = usePortal();
  const t = portal.today;
  const [from, setFrom] = useState(`${t.slice(0, 4)}-01-01`);
  const [to, setTo] = useState(t);
  const [problem, setProblem] = useState('');
  const [custom, setCustom] = useState(false);
  const [busy, setBusy] = useState('');
  const { data, loading, error, reload } = useFetch(() => api(`/manager/reports?from=${from}&to=${to}`), [from, to]);

  if (!portal.can('reports.financial')) return <Forbidden what="reports" />;

  const exportCsv = async (kind) => {
    setBusy(kind); setProblem('');
    try { await downloadFile(`/manager/reports/export/${kind}.csv?from=${from}&to=${to}`, `${kind}-${from}-to-${to}.csv`); }
    catch (e) { setProblem(errText(e)); } finally { setBusy(''); }
  };
  const presets = [
    ['This month', `${t.slice(0, 7)}-01`, t],
    ['Last 90 days', new Date(Date.parse(`${t}T00:00:00Z`) - 89 * 86_400_000).toISOString().slice(0, 10), t],
    ['This year', `${t.slice(0, 4)}-01-01`, t],
  ];

  return (
    <div className="grid gap-5">
      <PageHeader title="Reports" sub={data ? `${fmtDate(data.range.from)} – ${fmtDate(data.range.to)}` : ' '} />
      <div className="grid gap-3">
        <div className="mp-tabs" role="tablist" aria-label="Period">
          {presets.map(([l, a, b]) => <button key={l} role="tab" aria-selected={!custom && from === a && to === b} onClick={() => { setCustom(false); setFrom(a); setTo(b); }}>{l}</button>)}
          <button role="tab" aria-selected={custom} onClick={() => setCustom(true)}>Pick dates</button>
        </div>
        {custom && (
          <div className="grid grid-cols-2 gap-3 max-w-md">
            <label className="field"><span className="field-label">From</span><DateField required value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
            <label className="field"><span className="field-label">To</span><DateField required value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
          </div>
        )}
      </div>
      {problem && <Notice tone="bad" onClose={() => setProblem('')}>{problem}</Notice>}

      {error ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <Spinner /> : (
        <>
          <div className="mp-grid">
            <Stat label="New members" value={data.members.newRegistrations} />
            <Stat label="Renewed" value={data.members.renewals}
              sub={data.members.expirations ? `of ${data.members.expirations} that ended · ${data.members.renewalRate}%` : 'Nothing ended in this range'} />
            <Stat label="Active now" value={data.members.active} sub={`${data.members.total} total`} />
            <Stat label="Collected" value={inr(data.finance.collected)}
              sub={data.finance.refunds > 0 ? `${inr(data.finance.gross)} received − ${inr(data.finance.refunds)} refunded` : `${data.finance.payments} payment${data.finance.payments === 1 ? '' : 's'}`} />
            {data.finance.pendingDues > 0 && <Stat label="Still owed" value={inr(data.finance.pendingDues)} sub={`by ${data.finance.owingMembers} member${data.finance.owingMembers === 1 ? '' : 's'}`} />}
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <div className="mp-section-title">Money by month</div>
              <Rows rows={data.finance.byMonth.map((x) => [monthName(x.key), x.amount, inr(x.amount)])} empty="No payments in this range." />
            </Card>
            <Card>
              <div className="mp-section-title">New members by month</div>
              <Rows rows={data.registrationsByMonth.map((x) => [monthName(x.key), x.count])} empty="No new members in this range." />
            </Card>
            <Card>
              <div className="mp-section-title">How people paid</div>
              <Rows rows={data.finance.byMethod.map((x) => [METHOD_LABEL[x.key] || x.key, x.amount, inr(x.amount)])} empty="No payments in this range." />
            </Card>
            <Card>
              <div className="mp-section-title">Money by plan</div>
              <Rows rows={data.finance.byPlan.map((x) => [x.key, x.amount, inr(x.amount)])} empty="No payments in this range." />
            </Card>
            <Card>
              <div className="mp-section-title">Active members by plan</div>
              <Rows rows={data.planDistribution.map((x) => [x.key, x.count])} empty="No active members." />
            </Card>
          </div>
          <Card>
            <div className="mp-section-title">Download for Excel</div>
            <div className="flex gap-2 flex-wrap">
              {[['members', 'All members'], ['payments', 'Payments in these dates'], ['dues', 'Who owes money']].map(([k, l]) => (
                <button key={k} className="btn-secondary" disabled={!!busy} onClick={() => exportCsv(k)}>{busy === k ? 'Preparing…' : l}</button>
              ))}
            </div>
          </Card>
        </>
      )}
    </div>
  );
}

/** A short list with a bar behind each amount, so the biggest is seen first. */
function Rows({ rows, empty }) {
  if (!rows.length) return <p className="t-sub">{empty}</p>;
  const max = Math.max(1, ...rows.map(([, n]) => n));
  return (
    <ul className="grid gap-3.5">
      {rows.map(([label, n, text]) => (
        <li key={label}>
          <div className="flex items-baseline justify-between gap-3 mb-1.5" style={{ fontSize: 15 }}><span className="truncate">{label}</span><b className="tabular-nums">{text ?? n}</b></div>
          <div className="mp-bar" aria-hidden="true"><span style={{ width: `${(Math.max(0, n) / max) * 100}%` }} /></div>
        </li>
      ))}
    </ul>
  );
}
