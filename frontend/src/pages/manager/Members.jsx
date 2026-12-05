/**
 * MEMBER DIRECTORY -- search, filter, sort and page through the gym's
 * members. Filtering, sorting and paging run on the server
 * (GET /api/manager/members), so the list is the same size problem at 20
 * members or 2,000. Filters live in the URL, so a dashboard card can link
 * straight to "expiring this week" and the back button keeps them.
 */
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { PageHeader, ErrorState, Empty, Spinner, Avatar } from '../../components/UI.jsx';
import { usePortal, inr, fmtDate, MemberStatus, PayStatus, Table, Pager, Forbidden } from './portal.jsx';

const STATUS_FILTERS = [
  ['', 'All members'], ['ACTIVE', 'Active'], ['EXPIRING', 'Expiring soon'], ['EXPIRED', 'Expired'],
  ['PENDING_PAYMENT', 'Awaiting payment'], ['PAUSED', 'Frozen'], ['UPCOMING', 'Starts later'],
  ['INACTIVE', 'Inactive (all)'], ['NO_MEMBERSHIP', 'No membership'], ['DEACTIVATED', 'Deactivated'],
];
const PAY_FILTERS = [['', 'Any payment'], ['PAID', 'Paid'], ['PARTIAL', 'Partially paid'], ['UNPAID', 'Unpaid']];
const SORTS = [['registered', 'Newest first'], ['name', 'Name'], ['expiry', 'Expiry date'], ['outstanding', 'Amount owed']];

export default function Members() {
  const portal = usePortal();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') || '');
  const { data: plans } = useFetch(() => api('/manager/plans').catch(() => ({ plans: [] })), []);

  // Search waits for typing to pause, so every keystroke is not a request.
  useEffect(() => {
    const t = setTimeout(() => {
      if ((params.get('q') || '') !== q) update({ q, page: '' });
    }, 300);
    return () => clearTimeout(t);
  }, [q]); // eslint-disable-line react-hooks/exhaustive-deps

  const qs = params.toString();
  const { data, loading, error, reload } = useFetch(() => api(`/manager/members?${qs}`), [qs]);

  function update(patch) {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(patch)) { if (v) next.set(k, v); else next.delete(k); }
    setParams(next, { replace: true });
  }

  if (!portal.can('members.view')) return <Forbidden what="members" />;
  const sort = params.get('sort') || 'registered';
  const dir = params.get('dir') || (sort === 'name' || sort === 'expiry' ? 'asc' : 'desc');
  const filtered = ['status', 'payment', 'plan', 'from', 'to', 'q'].some((k) => params.get(k));

  return (
    <div className="grid gap-5">
      <PageHeader title="Members" sub={data ? `${data.total.toLocaleString('en-IN')} ${filtered ? 'matching' : 'in total'}` : ' '}
        right={portal.can('members.create') && <button className="btn-primary" onClick={() => nav('/manager/members/new')}>Register member</button>} />

      <div className="card p-4 grid gap-3">
        <input className="input" type="search" placeholder="Search by name, email or phone" aria-label="Search members"
          value={q} onChange={(e) => setQ(e.target.value)} />
        <div className="grid gap-3 grid-cols-2 md:grid-cols-4 lg:grid-cols-7">
          <select className="input" aria-label="Membership status" value={params.get('status') || ''} onChange={(e) => update({ status: e.target.value, page: '' })}>
            {STATUS_FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <select className="input" aria-label="Payment" value={params.get('payment') || ''} onChange={(e) => update({ payment: e.target.value, page: '' })}>
            {PAY_FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <select className="input" aria-label="Plan" value={params.get('plan') || ''} onChange={(e) => update({ plan: e.target.value, page: '' })}>
            <option value="">Any plan</option>
            {(plans?.plans || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <input className="input" type="date" aria-label="Registered from" title="Registered from" value={params.get('from') || ''} onChange={(e) => update({ from: e.target.value, page: '' })} />
          <input className="input" type="date" aria-label="Registered to" title="Registered to" value={params.get('to') || ''} onChange={(e) => update({ to: e.target.value, page: '' })} />
          <select className="input" aria-label="Sort by" value={sort} onChange={(e) => update({ sort: e.target.value, dir: '', page: '' })}>
            {SORTS.map(([v, l]) => <option key={v} value={v}>Sort: {l}</option>)}
          </select>
          <button className="btn-secondary" onClick={() => update({ dir: dir === 'asc' ? 'desc' : 'asc', page: '' })} aria-label="Reverse sort order">
            {dir === 'asc' ? 'Ascending ↑' : 'Descending ↓'}
          </button>
        </div>
        {filtered && <button className="btn-ghost btn-sm justify-self-start" onClick={() => { setQ(''); setParams(new URLSearchParams(), { replace: true }); }}>Clear filters</button>}
      </div>

      {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <Spinner /> : (
        <>
          <Table head={['Member', 'Phone', 'Plan', 'Expiry', 'Status', 'Payment', { label: 'Owes', right: true }]}
            empty={!data.members.length && (
              <Empty title={filtered ? 'No members match' : 'No members yet'}
                hint={filtered ? 'Try a different search or clear the filters.' : 'Register your first member to get started.'}
                action={!filtered && portal.can('members.create') && <button className="btn-primary" onClick={() => nav('/manager/members/new')}>Register member</button>} />
            )}>
            {data.members.map((m) => (
              <tr key={m.id} className="mp-click" onClick={() => nav(`/manager/members/${m.id}`)} tabIndex={0}
                onKeyDown={(e) => { if (e.key === 'Enter') nav(`/manager/members/${m.id}`); }}>
                <td><div className="flex items-center gap-3"><Avatar name={m.name} size={32} /><div className="min-w-0"><div className="font-semibold">{m.name}</div><div className="t-sub" style={{ fontSize: '.75rem' }}>{m.email}</div></div></div></td>
                <td className="whitespace-nowrap">{m.phone || '—'}</td>
                <td>{m.plan?.name || <span className="t-sub">—</span>}</td>
                <td className="whitespace-nowrap">{fmtDate(m.endDate)}</td>
                <td><MemberStatus status={m.status} /></td>
                <td><PayStatus state={m.paymentState} /></td>
                <td className="mp-num">{m.outstanding > 0 ? <b style={{ color: 'rgb(var(--warn-rgb))' }}>{inr(m.outstanding)}</b> : <span className="t-sub">—</span>}</td>
              </tr>
            ))}
          </Table>
          {loading && <div className="t-sub text-sm">Updating…</div>}
          <Pager page={data.page} pages={data.pages} total={data.total} noun="members" onPage={(p) => update({ page: String(p) })} />
        </>
      )}
    </div>
  );
}
