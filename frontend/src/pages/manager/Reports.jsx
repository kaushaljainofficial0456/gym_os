/**
 * REPORTS -- registrations, renewals, collections and dues for a date
 * range (GET /api/manager/reports), plus CSV exports built by the server
 * from the same data.
 */
import { useState } from 'react';
import { api, downloadFile } from '../../api.js';
import { useFetch } from '../../utils.js';
import { Card, PageHeader, Spinner, ErrorState } from '../../components/UI.jsx';
import { usePortal, inr, fmtDate, METHOD_LABEL, Table, Notice, errText, Forbidden } from './portal.jsx';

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
      <PageHeader title="Reports" sub={data ? `${fmtDate(data.range.from)} – ${fmtDate(data.range.to)}` : ' '}
        right={(
          <div className="flex gap-2 flex-wrap items-end">
            {presets.map(([l, a, b]) => <button key={l} className="btn-secondary btn-sm" onClick={() => { setFrom(a); setTo(b); }}>{l}</button>)}
            <label className="field"><span className="field-label">From</span><input className="input" type="date" value={from} max={to} onChange={(e) => e.target.value && setFrom(e.target.value)} /></label>
            <label className="field"><span className="field-label">To</span><input className="input" type="date" value={to} min={from} onChange={(e) => e.target.value && setTo(e.target.value)} /></label>
          </div>
        )} />

      <Card>
        <div className="mp-section-title">Export (CSV)</div>
        <div className="flex gap-2 flex-wrap">
          <button className="btn-secondary btn-sm" disabled={!!busy} onClick={() => exportCsv('members')}>{busy === 'members' ? 'Preparing…' : 'All members'}</button>
          <button className="btn-secondary btn-sm" disabled={!!busy} onClick={() => exportCsv('payments')}>{busy === 'payments' ? 'Preparing…' : 'Payments in range'}</button>
          <button className="btn-secondary btn-sm" disabled={!!busy} onClick={() => exportCsv('dues')}>{busy === 'dues' ? 'Preparing…' : 'Outstanding dues'}</button>
        </div>
      </Card>
      {problem && <Notice tone="bad" onClose={() => setProblem('')}>{problem}</Notice>}

      {error ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <Spinner /> : (
        <>
          <div className="mp-grid">
            <Box label="New registrations" value={data.members.newRegistrations} />
            <Box label="Memberships ended" value={data.members.expirations} />
            <Box label="Renewed (within 30 days)" value={data.members.renewals} sub={data.members.renewalRate != null ? `${data.members.renewalRate}% renewal rate` : 'Nothing ended in this range'} />
            <Box label="Active members now" value={data.members.active} sub={`${data.members.total} total`} />
            <Box label="Collected (net)" value={inr(data.finance.collected)} sub={`${data.finance.payments} payment${data.finance.payments === 1 ? '' : 's'}`} />
            <Box label="Gross received" value={inr(data.finance.gross)} />
            <Box label="Refunded" value={inr(data.finance.refunds)} />
            <Box label="Outstanding dues now" value={inr(data.finance.pendingDues)} />
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <div className="mp-section-title">Collections by month</div>
              <Rows rows={data.finance.byMonth.map((x) => [monthName(x.key), inr(x.amount)])} empty="No payments in this range." />
            </Card>
            <Card>
              <div className="mp-section-title">Registrations by month</div>
              <Rows rows={data.registrationsByMonth.map((x) => [monthName(x.key), x.count])} empty="No registrations in this range." />
            </Card>
            <Card>
              <div className="mp-section-title">Collections by method</div>
              <Rows rows={data.finance.byMethod.map((x) => [METHOD_LABEL[x.key] || x.key, inr(x.amount)])} empty="No payments in this range." />
            </Card>
            <Card>
              <div className="mp-section-title">Collections by plan</div>
              <Rows rows={data.finance.byPlan.map((x) => [x.key, inr(x.amount)])} empty="No payments in this range." />
            </Card>
            <Card>
              <div className="mp-section-title">Active members by plan</div>
              <Rows rows={data.planDistribution.map((x) => [x.key, x.count])} empty="No active members." />
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

function Box({ label, value, sub }) {
  return (
    <div className="card p-4">
      <div className="stat-label mb-2">{label}</div>
      <div className="font-grotesk tabular-nums" style={{ fontSize: '1.4rem', fontWeight: 800 }}>{value}</div>
      {sub && <div className="t-sub mt-1" style={{ fontSize: '.75rem' }}>{sub}</div>}
    </div>
  );
}

function Rows({ rows, empty }) {
  if (!rows.length) return <p className="t-sub text-sm">{empty}</p>;
  return (
    <Table head={['', { label: '', right: true }]}>
      {rows.map(([a, b], i) => <tr key={i}><td>{a}</td><td className="mp-num"><b>{b}</b></td></tr>)}
    </Table>
  );
}
