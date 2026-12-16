/**
 * BRANCHES -- the gym's locations, members' home branches and members'
 * requests to change home branch (multi-location; docs/GYM_OPERATIONS.md).
 *
 * Who sees what (GET/POST /api/branches/* decide every one of these):
 *   * the owner: everything -- add, edit, close and reopen branches;
 *   * a manager with branches.manage: edits the details of their branches;
 *   * a manager with branches.transfers: sets home branches and approves or
 *     rejects change requests, for the branches in their scope.
 * Members, memberships, plans and payments are shared by every branch; a
 * gym that never adds a branch keeps working as one location.
 */
import { useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { PageHeader, Spinner, ErrorState, Empty, Modal, Button, Toast, Seg } from '../../components/UI.jsx';
import { usePortal, Field, Notice, Chip, Table, errText, fmtDate, Forbidden } from './portal.jsx';
import { inMyScope } from './branchBits.jsx';

const STATUS = { PENDING: ['Waiting', 'warn'], APPROVED: ['Approved', 'good'], REJECTED: ['Rejected', 'bad'], CANCELLED: ['Withdrawn', 'mute'] };
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export default function Branches() {
  const portal = usePortal();
  const allowed = portal.isOwner || portal.can('branches.manage', 'branches.transfers');
  const [params, setParams] = useSearchParams();
  const { data, loading, error, reload } = useFetch(() => (allowed ? api('/branches') : Promise.resolve(null)), [allowed]);
  const [toast, setToast] = useState('');
  if (!allowed) return <Forbidden what="branches" />;
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Spinner />;

  const pending = data.branches.filter((b) => inMyScope(portal, b.id)).reduce((n, b) => n + b.pendingTransfers, 0);
  const tabs = [
    { value: 'list', label: 'Branches' },
    ...(data.canTransfer && data.branches.length ? [
      { value: 'home', label: 'Home branches' },
      { value: 'requests', label: pending ? `Change requests · ${pending}` : 'Change requests' },
    ] : []),
  ];
  const tab = tabs.some((t) => t.value === params.get('tab')) ? params.get('tab') : 'list';
  const setTab = (v) => setParams(v === 'list' ? {} : { tab: v }, { replace: true });
  const changed = (msg) => { setToast(msg); reload({ silent: true }); portal.reload?.({ silent: true }); };

  return (
    <div className="grid gap-5">
      <Toast message={toast} onDone={() => setToast('')} />
      <PageHeader title="Branches" sub="Your gym's locations and members' home branches" />
      {tabs.length > 1 && <Seg options={tabs} value={tab} onChange={setTab} />}
      {tab === 'list' && <BranchList data={data} onChanged={changed} onUnassigned={data.canTransfer ? () => setTab('home') : null} />}
      {tab === 'home' && <HomeBranches branches={data.branches} onChanged={changed} />}
      {tab === 'requests' && <Requests onChanged={changed} />}
    </div>
  );
}

/* ─────────────── branches ─────────────── */

function BranchList({ data, onChanged, onUnassigned }) {
  const portal = usePortal();
  const [dialog, setDialog] = useState(null);
  const open = data.branches.filter((b) => b.status === 'ACTIVE');
  const add = data.canCreate && <button className="btn-primary" onClick={() => setDialog({ t: 'edit', branch: null })}>Add a branch</button>;

  if (!data.branches.length) {
    return (
      <>
        <Empty icon="globe" title="Your gym is one location"
          hint={data.canCreate
            ? 'Nothing to set up here. Add branches only if you run more than one location. Members, plans and payments stay shared by every branch.'
            : 'The gym owner has not added any branches.'}
          action={add} />
        {dialog && <BranchModal branch={null} onClose={() => setDialog(null)} onDone={() => { setDialog(null); onChanged('Branch added'); }} />}
      </>
    );
  }

  return (
    <div className="grid gap-4">
      {data.unassignedMembers > 0 && open.length > 0 && (
        <Notice>
          {plural(data.unassignedMembers, 'member has', 'members have')} no home branch.{' '}
          {onUnassigned && <button className="btn-ghost btn-sm" onClick={onUnassigned}>Set home branches</button>}
        </Notice>
      )}
      {add && <div className="flex justify-end">{add}</div>}
      <Table head={['Branch', 'Status', { label: 'Home members', right: true }, { label: 'Upcoming classes', right: true }, '']} list>
        {data.branches.map((b) => (
          <tr key={b.id}>
            <td data-ls="primary">
              <div className="font-semibold truncate">{b.name}</div>
              <div className="t-sub truncate" style={{ fontSize: '.75rem', fontWeight: 400 }}>{[b.address, b.phone, b.timezone].filter(Boolean).join(' · ') || '—'}</div>
            </td>
            <td data-ls="value">
              <Chip tone={b.status === 'ACTIVE' ? 'good' : 'mute'}>{b.status === 'ACTIVE' ? 'Open' : 'Closed'}</Chip>
              {b.pendingTransfers > 0 && <> <Chip tone="warn">{plural(b.pendingTransfers, 'request')}</Chip></>}
            </td>
            {/* On a phone the column headings are hidden, so each number says what it counts. */}
            <td data-ls="meta" className="mp-num">{b.homeMembers}<span className="sm:hidden"> home {b.homeMembers === 1 ? 'member' : 'members'}</span></td>
            <td data-ls="meta" className="mp-num">{b.upcomingSessions}<span className="sm:hidden"> upcoming {b.upcomingSessions === 1 ? 'class' : 'classes'}</span></td>
            <td data-ls="end" className="whitespace-nowrap text-right">
              {b.canEdit && <button className="btn-ghost btn-sm" onClick={() => setDialog({ t: 'edit', branch: b })}>Edit</button>}
              {portal.isOwner && (b.status === 'ACTIVE'
                ? <button className="btn-ghost btn-sm" onClick={() => setDialog({ t: 'close', branch: b })}>Close</button>
                : <button className="btn-ghost btn-sm" onClick={() => setDialog({ t: 'reopen', branch: b })}>Reopen</button>)}
            </td>
          </tr>
        ))}
      </Table>
      {dialog?.t === 'edit' && <BranchModal branch={dialog.branch} onClose={() => setDialog(null)} onDone={() => { setDialog(null); onChanged(dialog.branch ? 'Branch saved' : 'Branch added'); }} />}
      {dialog?.t === 'close' && <CloseModal branch={dialog.branch} onClose={() => setDialog(null)} onDone={() => { setDialog(null); onChanged(`${dialog.branch.name} closed`); }} />}
      {dialog?.t === 'reopen' && <ReopenModal branch={dialog.branch} onClose={() => setDialog(null)} onDone={() => { setDialog(null); onChanged(`${dialog.branch.name} reopened`); }} />}
    </div>
  );
}

function useSend(onDone) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const send = async (fn) => {
    if (busy) return;
    setBusy(true); setError('');
    try { const out = await fn(); setBusy(false); onDone(out); } catch (e) { setError(errText(e)); setBusy(false); }
  };
  return { busy, error, setError, send };
}

const footer = (onClose, s, label, onClick, danger) => (
  <div className="flex gap-2 justify-end">
    <button className="btn-secondary" onClick={onClose} disabled={s.busy}>Cancel</button>
    <Button variant={danger ? 'danger' : 'primary'} loading={s.busy} onClick={onClick}>{label}</Button>
  </div>
);

export function BranchModal({ branch, onClose, onDone }) {
  const portal = usePortal();
  const [f, setF] = useState({ name: branch?.name || '', address: branch?.address || '', phone: branch?.phone || '', timezone: branch?.timezone || '' });
  const s = useSend(onDone);
  const on = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = () => {
    if (!f.name.trim()) { s.setError('Give the branch a name.'); return; }
    const body = { name: f.name.trim(), address: f.address.trim() || null, phone: f.phone.trim() || null };
    // The time zone is the owner's to change (it moves every class time).
    if (portal.isOwner) body.timezone = f.timezone.trim() || null;
    s.send(() => api(branch ? `/branches/${branch.id}` : '/branches', { method: branch ? 'PATCH' : 'POST', body: JSON.stringify(body) }));
  };
  return (
    <Modal open onClose={onClose} title={branch ? `Edit ${branch.name}` : 'Add a branch'} footer={footer(onClose, s, 'Save branch', save)}>
      <div className="grid gap-4">
        <Field label="Name"><input className="input" maxLength={120} value={f.name} onChange={on('name')} placeholder="e.g. Andheri West" /></Field>
        <Field label="Address" optional><input className="input" maxLength={300} value={f.address} onChange={on('address')} /></Field>
        <Field label="Phone" optional><input className="input" type="tel" maxLength={30} value={f.phone} onChange={on('phone')} /></Field>
        {portal.isOwner && (
          <Field label="Time zone" optional hint="Leave empty to use the gym's time zone. Example: Asia/Kolkata.">
            <input className="input" maxLength={60} value={f.timezone} onChange={on('timezone')} />
          </Field>
        )}
      </div>
      {s.error && <div className="mt-3"><Notice tone="bad">{s.error}</Notice></div>}
    </Modal>
  );
}

/** Closing shows what it affects first. Nothing is cancelled or moved. */
function CloseModal({ branch, onClose, onDone }) {
  const { data, loading, error } = useFetch(() => api(`/branches/${branch.id}/impact`), [branch.id]);
  const s = useSend(onDone);
  const close = () => s.send(() => api(`/branches/${branch.id}/status`, { method: 'POST', body: JSON.stringify({ status: 'INACTIVE' }) }));
  const lines = data ? [
    data.homeMembers > 0 && `${plural(data.homeMembers, 'member has', 'members have')} it as their home branch. Members on home-branch plans can't use it while it is closed. Move them to another branch if they should keep training.`,
    data.plansListing > 0 && `${plural(data.plansListing, 'plan includes', 'plans include')} it. Members on those plans can't use it while it is closed.`,
    data.upcomingSessions > 0 && `${plural(data.upcomingSessions, 'upcoming class', 'upcoming classes')} (${plural(data.upcomingBookings, 'booking')}) stay on the timetable. Nothing is cancelled. Cancel them on the Classes page if they won't run.`,
    data.pendingTransfers > 0 && `${plural(data.pendingTransfers, 'request', 'requests')} to move here can't be approved while it is closed.`,
    data.scopedManagers > 0 && `${plural(data.scopedManagers, 'manager is', 'managers are')} limited to branches that include it.`,
    data.lastOpenBranch && 'This is your last open branch.',
  ].filter(Boolean) : [];
  return (
    <Modal open onClose={onClose} title={`Close ${branch.name}?`} footer={footer(onClose, s, 'Close branch', close, true)}>
      {error ? <Notice tone="bad">{errText(error)}</Notice> : loading ? <Spinner /> : (
        <div className="grid gap-3 text-sm">
          <p>Members can't book classes there or choose it as their home branch while it is closed. You can reopen it at any time.</p>
          {lines.length ? <ul className="grid gap-2" style={{ listStyle: 'disc', paddingLeft: '1.1rem' }}>{lines.map((l) => <li key={l}>{l}</li>)}</ul>
            : <p className="t-sub">Nothing else uses this branch right now.</p>}
        </div>
      )}
      {s.error && <div className="mt-3"><Notice tone="bad">{s.error}</Notice></div>}
    </Modal>
  );
}

function ReopenModal({ branch, onClose, onDone }) {
  const s = useSend(onDone);
  const reopen = () => s.send(() => api(`/branches/${branch.id}/status`, { method: 'POST', body: JSON.stringify({ status: 'ACTIVE' }) }));
  return (
    <Modal open onClose={onClose} title={`Reopen ${branch.name}?`} footer={footer(onClose, s, 'Reopen branch', reopen)}>
      <p className="t-sub text-sm">Members whose plans include it can use it again straight away.</p>
      {s.error && <div className="mt-3"><Notice tone="bad">{s.error}</Notice></div>}
    </Modal>
  );
}

/* ─────────────── home branches ─────────────── */

function HomeBranches({ branches, onChanged }) {
  const portal = usePortal();
  const { data, loading, error, reload } = useFetch(() => api('/branches/members/unassigned'), []);
  const choices = branches.filter((b) => b.status === 'ACTIVE' && inMyScope(portal, b.id));
  const [branchId, setBranchId] = useState('');
  const [picked, setPicked] = useState(() => new Set());
  const s = useSend((out) => {
    setPicked(new Set()); reload({ silent: true }); s.setError('');
    onChanged(`${plural(out.assigned, 'member')} assigned${out.skipped ? ` · ${out.skipped} already had one` : ''}`);
  });
  if (error) return <ErrorState error={error} onRetry={reload} />;
  if (loading && !data) return <Spinner />;
  if (!data.members.length) return <Empty icon="users" title="Every member has a home branch" hint="New members get one when they are registered at the desk." />;
  const toggle = (id) => { const n = new Set(picked); if (n.has(id)) n.delete(id); else n.add(id); setPicked(n); };
  const all = picked.size === data.members.length;
  const assign = () => {
    if (!branchId) { s.setError('Choose a branch.'); return; }
    s.send(() => api('/branches/members/home', { method: 'POST', body: JSON.stringify({ branchId, clientIds: [...picked] }) }));
  };
  const homePlans = data.members.filter((m) => m.homePlan).length;
  return (
    <div className="grid gap-4">
      <p className="t-sub text-sm">
        {plural(data.total, 'member has', 'members have')} no home branch.
        {homePlans > 0 && <> <b>{homePlans}</b> of them {homePlans === 1 ? 'is' : 'are'} on a home-branch plan and can't use any branch until they have one.</>}
      </p>
      <div className="mp-toolbar">
        <select className="input" style={{ flex: 'none', width: 'auto' }} value={branchId} onChange={(e) => setBranchId(e.target.value)} aria-label="Home branch to give">
          <option value="">Choose a branch…</option>
          {choices.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
        </select>
        <Button loading={s.busy} disabled={!picked.size} onClick={assign}>{picked.size ? `Assign ${plural(picked.size, 'member')}` : 'Select members'}</Button>
      </div>
      {s.error && <Notice tone="bad" onClose={() => s.setError('')}>{s.error}</Notice>}
      <Table head={[<input key="all" type="checkbox" aria-label="Select all" checked={all} onChange={() => setPicked(all ? new Set() : new Set(data.members.map((m) => m.id)))} />, 'Member', '']}>
        {data.members.map((m) => (
          <tr key={m.id}>
            <td style={{ width: 36 }}><input type="checkbox" aria-label={`Select ${m.name}`} checked={picked.has(m.id)} onChange={() => toggle(m.id)} /></td>
            <td><div className="font-semibold">{m.name}</div><div className="t-sub" style={{ fontSize: '.75rem' }}>{m.phone || m.email}</div></td>
            <td className="text-right">{m.homePlan && <Chip tone="warn">Home-branch plan</Chip>}</td>
          </tr>
        ))}
      </Table>
    </div>
  );
}

/* ─────────────── change requests ─────────────── */

function Requests({ onChanged }) {
  const portal = usePortal();
  const [status, setStatus] = useState('PENDING');
  const { data, loading, error, reload } = useFetch(() => api(`/branches/transfers?status=${status}`), [status]);
  const [deciding, setDeciding] = useState(null);
  return (
    <div className="grid gap-4">
      <Seg options={[{ value: 'PENDING', label: 'Waiting' }, { value: 'ALL', label: 'All' }]} value={status} onChange={setStatus} />
      {error ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <Spinner /> : !data.requests.length ? (
        <Empty icon="inbox" title={status === 'PENDING' ? 'No requests waiting' : 'No requests yet'} hint="Members ask to change their home branch from their Membership page." />
      ) : (
        <div className="mp-list">
          {data.requests.map((r) => {
            const [label, tone] = STATUS[r.status] || [r.status, 'mute'];
            return (
              <div key={r.id} className="mp-row" style={{ cursor: 'default' }}>
                <span className="mp-row-main">
                  <span className="mp-row-title flex items-center gap-2 flex-wrap">
                    {portal.can('members.view') ? <Link to={`/manager/members/${r.clientId}`} style={{ color: 'var(--ink)' }}>{r.memberName}</Link> : r.memberName}
                    <Chip tone={tone}>{label}</Chip>
                  </span>
                  <span className="mp-row-sub block">
                    {r.fromBranch ? `${r.fromBranch.name} → ` : 'No home branch → '}<b>{r.toBranch.name}</b> · asked {fmtDate(r.createdAt)}
                    {r.reason ? ` · “${r.reason}”` : ''}{r.decisionNote ? ` · Note: ${r.decisionNote}` : ''}
                  </span>
                </span>
                {r.status === 'PENDING' && (
                  <span className="flex gap-2 shrink-0">
                    <button className="btn-secondary btn-sm" onClick={() => setDeciding({ r, decision: 'reject' })}>Reject</button>
                    <button className="btn-primary btn-sm" onClick={() => setDeciding({ r, decision: 'approve' })}>Approve</button>
                  </span>
                )}
              </div>
            );
          })}
        </div>
      )}
      {deciding && (
        <DecideModal {...deciding} onClose={() => setDeciding(null)}
          onDone={() => { const d = deciding; setDeciding(null); reload({ silent: true }); onChanged(d.decision === 'approve' ? `${d.r.memberName} moved to ${d.r.toBranch.name}` : 'Request rejected'); }} />
      )}
    </div>
  );
}

function DecideModal({ r, decision, onClose, onDone }) {
  const [note, setNote] = useState('');
  const s = useSend(onDone);
  const approve = decision === 'approve';
  const go = () => s.send(() => api(`/branches/transfers/${r.id}/${decision}`, { method: 'POST', body: JSON.stringify({ note: note.trim() || null }) }));
  return (
    <Modal open onClose={onClose} title={approve ? `Move ${r.memberName} to ${r.toBranch.name}?` : `Reject ${r.memberName}'s request?`}
      footer={footer(onClose, s, approve ? 'Approve' : 'Reject', go, !approve)}>
      <p className="t-sub text-sm mb-3">
        {approve ? `${r.toBranch.name} becomes their home branch now. Home-branch plans then cover ${r.toBranch.name} instead.` : 'Their home branch stays as it is.'} They are told either way.
      </p>
      <Field label="Note to the member" optional><input className="input" maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
      {s.error && <div className="mt-3"><Notice tone="bad">{s.error}</Notice></div>}
    </Modal>
  );
}
