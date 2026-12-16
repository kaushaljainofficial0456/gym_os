/**
 * MEMBER DIRECTORY -- search, filter, sort and page through the gym's
 * members. Filtering, sorting and paging run on the server
 * (GET /api/manager/members), so the list is the same size problem at 20
 * members or 2,000. Filters live in the URL, so a dashboard card can link
 * straight to "expiring this week" and the back button keeps them.
 *
 * The everyday filters are the status tabs (with gym-wide counts); plan,
 * payment, registration dates and sort sit behind "Filters".
 */
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { PageHeader, ErrorState, Empty, Spinner, Avatar } from '../../components/UI.jsx';
import { usePortal, inr, fmtDate, MemberStatus, PayStatus, Table, Pager, Forbidden } from './portal.jsx';

// [key in the URL, label, key in counts]
const TABS = [
  ['', 'All', 'ALL'], ['ACTIVE', 'Active', 'ACTIVE'], ['EXPIRING', 'Ending soon', 'EXPIRING'], ['EXPIRED', 'Expired', 'EXPIRED'],
  ['PENDING_PAYMENT', 'Awaiting payment', 'PENDING_PAYMENT'], ['PAUSED', 'Frozen', 'PAUSED'], ['OWES', 'Owe money', 'OWES'],
];
const MORE_STATUSES = [['UPCOMING', 'Starts later'], ['INACTIVE', 'Inactive (all)'], ['NO_MEMBERSHIP', 'No membership'], ['DEACTIVATED', 'Deactivated']];
const PAY_FILTERS = [['', 'Any payment'], ['PAID', 'Paid'], ['PARTIAL', 'Partially paid'], ['UNPAID', 'Unpaid']];
const SORTS = [['registered', 'Newest first'], ['name', 'Name A–Z'], ['expiry', 'Ending soonest'], ['outstanding', 'Owes most']];
// The direction each sort reads naturally in; there is no separate toggle.
const SORT_DIR = { registered: 'desc', name: 'asc', expiry: 'asc', outstanding: 'desc' };

export default function Members() {
  const portal = usePortal();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const [q, setQ] = useState(params.get('q') || '');
  const [showFilters, setShowFilters] = useState(() => ['plan', 'payment', 'healthForm', 'from', 'to', 'branch'].some((k) => params.get(k)) || MORE_STATUSES.some(([v]) => v === params.get('status')));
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
  const tab = params.get('owes') === '1' ? 'OWES' : (params.get('status') || '');
  const extra = ['payment', 'plan', 'healthForm', 'from', 'to', 'branch'].filter((k) => params.get(k)).length + (MORE_STATUSES.some(([v]) => v === tab) ? 1 : 0);
  const branches = portal.branches || [];
  const filtered = !!(tab || extra || params.get('q'));
  const counts = data?.counts || {};

  const pickTab = (key) => update({ status: key === 'OWES' ? '' : key, owes: key === 'OWES' ? '1' : '', page: '' });

  return (
    <div className="grid gap-5">
      <PageHeader title="Members" sub={data ? `${data.total.toLocaleString('en-IN')} ${filtered ? 'shown' : 'in total'}` : ' '}
        right={portal.can('members.create') && <button className="btn-primary" onClick={() => nav('/manager/members/new')}>Register member</button>} />

      <div className="card p-4 grid gap-3">
        <div className="mp-tabs" role="tablist" aria-label="Membership status">
          {TABS.map(([key, label, ck]) => (
            <button key={key || 'all'} role="tab" aria-selected={tab === key} onClick={() => pickTab(key)}>
              {label}{data && <b>{counts[ck] ?? 0}</b>}
            </button>
          ))}
        </div>
        <div className="mp-toolbar">
          <input className="input" type="search" placeholder="Search by name, email or phone" aria-label="Search members"
            value={q} onChange={(e) => setQ(e.target.value)} />
          <select className="input" style={{ flex: 'none', width: 'auto' }} aria-label="Sort by" value={sort} onChange={(e) => update({ sort: e.target.value, dir: SORT_DIR[e.target.value], page: '' })}>
            {SORTS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <button className={showFilters || extra ? 'btn-secondary' : 'btn-ghost'} onClick={() => setShowFilters((s) => !s)} aria-expanded={showFilters}>
            Filters{extra ? ` · ${extra}` : ''}
          </button>
        </div>
        {showFilters && (
          <div className="mp-filter-row">
            <label className="field"><span className="field-label">Plan</span>
              <select className="input" value={params.get('plan') || ''} onChange={(e) => update({ plan: e.target.value, page: '' })}>
                <option value="">Any plan</option>
                {(plans?.plans || []).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
              </select></label>
            {branches.length > 0 && (
              <label className="field"><span className="field-label">Home branch</span>
                <select className="input" value={params.get('branch') || ''} onChange={(e) => update({ branch: e.target.value, page: '' })}>
                  <option value="">Any branch</option>
                  {branches.map((b) => <option key={b.id} value={b.id}>{b.name}{b.status === 'ACTIVE' ? '' : ' (closed)'}</option>)}
                  <option value="none">No home branch</option>
                </select></label>
            )}
            <label className="field"><span className="field-label">Payment</span>
              <select className="input" value={params.get('payment') || ''} onChange={(e) => update({ payment: e.target.value, page: '' })}>
                {PAY_FILTERS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select></label>
            <label className="field"><span className="field-label">Health form</span>
              <select className="input" value={params.get('healthForm') || ''} onChange={(e) => update({ healthForm: e.target.value, page: '' })}>
                <option value="">Any</option>
                <option value="due">Training, form due{data?.counts?.HEALTH_FORM_DUE ? ` (${data.counts.HEALTH_FORM_DUE})` : ''}</option>
              </select></label>
            <label className="field"><span className="field-label">Other status</span>
              <select className="input" value={MORE_STATUSES.some(([v]) => v === tab) ? tab : ''} onChange={(e) => update({ status: e.target.value, owes: '', page: '' })}>
                <option value="">—</option>
                {MORE_STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select></label>
            <label className="field"><span className="field-label">Joined from</span>
              <input className="input" type="date" value={params.get('from') || ''} onChange={(e) => update({ from: e.target.value, page: '' })} /></label>
            <label className="field"><span className="field-label">Joined to</span>
              <input className="input" type="date" value={params.get('to') || ''} onChange={(e) => update({ to: e.target.value, page: '' })} /></label>
          </div>
        )}
        {filtered && <button className="btn-ghost btn-sm justify-self-start" onClick={() => { setQ(''); setParams(new URLSearchParams(), { replace: true }); }}>Clear all</button>}
      </div>

      {error ? <ErrorState error={error} onRetry={reload} /> : !data ? <Spinner /> : (
        <>
          <Table head={['Member', 'Plan', 'Ends', 'Status', { label: 'Balance', right: true }]}
            empty={!data.members.length && (
              <Empty title={filtered ? 'No members match' : 'No members yet'}
                hint={filtered ? 'Try a different search or clear the filters.' : 'Register your first member to get started.'}
                action={!filtered && portal.can('members.create') && <button className="btn-primary" onClick={() => nav('/manager/members/new')}>Register member</button>} />
            )}>
            {data.members.map((m) => (
              <tr key={m.id} className="mp-click" onClick={() => nav(`/manager/members/${m.id}`)} tabIndex={0}
                onKeyDown={(e) => { if (e.key === 'Enter') nav(`/manager/members/${m.id}`); }}>
                <td>
                  <div className="flex items-center gap-3">
                    <Avatar name={m.name} size={34} />
                    <div className="min-w-0">
                      <div className="font-semibold truncate">{m.name}</div>
                      <div className="t-sub truncate" style={{ fontSize: '.75rem' }}>{m.phone || m.email}</div>
                    </div>
                  </div>
                </td>
                <td>{m.plan?.name || <span className="t-sub">—</span>}</td>
                <td className="whitespace-nowrap">{fmtDate(m.endDate)}</td>
                <td><MemberStatus status={m.status} /></td>
                <td className="mp-num">
                  {m.outstanding > 0 ? <b style={{ color: 'rgb(var(--warn-rgb))' }}>{inr(m.outstanding)} due</b>
                    : m.paymentState ? <PayStatus state={m.paymentState} /> : <span className="t-sub">—</span>}
                </td>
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
