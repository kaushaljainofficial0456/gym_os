/**
 * PAYMENTS -- every payment the gym recorded, newest first, with any
 * refunds or corrections made against it. Read-only by design: payments
 * are never edited; an adjustment is made from the member's profile.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, downloadFile } from '../../api.js';
import { useFetch } from '../../utils.js';
import { PageHeader, Spinner, ErrorState, Empty } from '../../components/UI.jsx';
import { usePortal, inr, fmtDate, METHOD_OPTIONS, METHOD_LABEL, Table, Pager, Notice, errText, Forbidden } from './portal.jsx';
import { DateField, SelectField } from '../../components/pick/index.js';

export default function Payments() {
  const portal = usePortal();
  const [f, setF] = useState({ q: '', method: '', from: '', to: '', page: 1 });
  const [problem, setProblem] = useState('');
  const [showFilters, setShowFilters] = useState(false);
  const picked = ['method', 'from', 'to'].filter((k) => f[k]).length;
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v !== '' && v != null).map(([k, v]) => [k, String(v)])).toString();
  const { data, loading, error, reload } = useFetch(() => api(`/manager/payments?${qs}`), [qs], { keep: `/manager/payments?${qs}` });

  if (!portal.can('payments.record', 'reports.financial')) return <Forbidden what="payments" />;
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value, page: 1 });
  const receipt = (p) => downloadFile(`/manager/payments/${p.id}/receipt`, `receipt-${p.receiptNumber || p.id}.pdf`).catch((e) => setProblem(errText(e)));

  return (
    <div className="grid gap-5">
      <PageHeader title="Payments" sub={data ? `${data.total} payment${data.total === 1 ? '' : 's'} · ${inr(data.netTotal)} in all` : ' '} />
      <div className="grid gap-3">
        <div className="mp-toolbar">
          <input className="input" type="search" placeholder="Search a name or receipt number" aria-label="Search payments" value={f.q} onChange={set('q')} />
          <button className={showFilters || picked ? 'btn-secondary' : 'btn-ghost'} aria-expanded={showFilters} onClick={() => setShowFilters((x) => !x)}>Filters{picked ? ` · ${picked}` : ''}</button>
        </div>
        {showFilters && (
          <div className="card p-4 grid gap-3 grid-cols-2 md:grid-cols-3 items-end">
            <label className="field col-span-2 md:col-span-1"><span className="field-label">Paid by</span>
              <SelectField value={f.method} onChange={set('method')}>
                <option value="">Any way</option>
                {METHOD_OPTIONS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </SelectField></label>
            <label className="field"><span className="field-label">From</span><DateField value={f.from} onChange={set('from')} /></label>
            <label className="field"><span className="field-label">To</span><DateField value={f.to} onChange={set('to')} /></label>
          </div>
        )}
      </div>
      {problem && <Notice tone="bad" onClose={() => setProblem('')}>{problem}</Notice>}
      {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <Spinner /> : (
        <>
          <Table list head={['Date', 'Member', 'Plan', { label: 'Amount', right: true }, 'Method', 'Receipt', '']}
            empty={!data.payments.length && <Empty art="coins" title="No payments found" hint="Payments appear here as they are recorded." />}>
            {data.payments.map((p) => (
              <tr key={p.id}>
                <td data-ls="meta" className="whitespace-nowrap">{fmtDate(p.paidAt)}</td>
                <td data-ls="primary"><Link to={`/manager/members/${p.memberId}`} className="mp-link">{p.memberName}</Link></td>
                <td data-ls="meta">{p.planName || <span className="ls-dash">—</span>}</td>
                <td data-ls="value" className="mp-num"><b>{inr(p.amount)}</b>{p.adjusted !== 0 && <div className="t-sub" style={{ fontSize: '.72rem' }}>adjusted {p.adjusted < 0 ? '−' : '+'}{inr(Math.abs(p.adjusted))}</div>}</td>
                <td data-ls="meta">{METHOD_LABEL[p.method] || p.method || '—'}{p.reference && <div className="t-sub" style={{ fontSize: '.72rem' }}>{p.reference}</div>}</td>
                <td data-ls="meta" className="whitespace-nowrap max-sm:!hidden">{p.receiptNumber || '—'}{(p.recordedBy || !p.manual) && <div className="t-sub" style={{ fontSize: '.72rem' }}>{p.manual ? `by ${p.recordedBy}` : 'Paid online · verified'}</div>}</td>
                <td data-ls="end" className="text-right">{portal.can('receipts.generate') && <button className="btn-ghost btn-sm" onClick={() => receipt(p)}>Receipt</button>}</td>
              </tr>
            ))}
          </Table>
          {loading && <div className="t-sub text-sm">Updating…</div>}
          <Pager page={data.page} pages={data.pages} total={data.total} noun="payments" onPage={(page) => setF({ ...f, page })} />
        </>
      )}
    </div>
  );
}
