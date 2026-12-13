/**
 * MANAGERS -- owner only. Add a manager (they get a one-time link to choose
 * their own password; nobody types or sends a password for them), choose
 * what each one can do, and deactivate or reactivate them. A permission
 * change applies on the manager's very next request: the server reads
 * permissions fresh every time, not from their sign-in token.
 *
 * At a gym with branches the owner can also limit a manager to some
 * branches (their classes, bookings, branch details and home-branch
 * changes). Members, memberships, payments and plans stay gym-wide.
 */
import { useState } from 'react';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { PageHeader, Spinner, ErrorState, Empty, Modal, Button, Toast, Card } from '../../components/UI.jsx';
import { usePortal, Field, Notice, Chip, fmtDate, fmtDateTime, errText, inviteNotice, actionText, Forbidden } from './portal.jsx';

export default function Staff() {
  const portal = usePortal();
  const { data, loading, error, reload } = useFetch(() => (portal.isOwner ? api('/manager/staff') : Promise.resolve(null)), []);
  const audit = useFetch(() => (portal.isOwner ? api('/manager/audit') : Promise.resolve(null)), []);
  const [dialog, setDialog] = useState(null);
  const [auditAll, setAuditAll] = useState(false);
  const [toast, setToast] = useState('');
  const [notice, setNotice] = useState(null);

  if (!portal.isOwner) return <Forbidden what="manager accounts" />;
  const catalogue = portal.catalogue.permissions.filter((p) => !p.ownerOnly);
  const branched = (portal.branches || []).length > 0;
  const branchName = (id) => (portal.branches || []).find((b) => b.id === id)?.name || 'a removed branch';

  const act = async (s, action) => {
    setNotice(null);
    try {
      const out = await api(`/manager/staff/${s.id}/${action}`, { method: 'POST' });
      if (action === 'invite') setNotice({ tone: out.invite?.delivered ? 'good' : 'warn', text: inviteNotice(out.invite, s.email) });
      else setToast(action === 'deactivate' ? `${s.name} deactivated` : `${s.name} reactivated`);
      reload({ silent: true }); audit.reload({ silent: true });
    } catch (e) { setNotice({ tone: 'bad', text: errText(e) }); }
  };

  return (
    <div className="grid gap-5">
      <Toast message={toast} onDone={() => setToast('')} />
      <PageHeader title="Managers" sub="People who run the front desk for you."
        right={<button className="btn-primary" onClick={() => setDialog({ t: 'add' })}>Add manager</button>} />
      {notice && <Notice tone={notice.tone} onClose={() => setNotice(null)}>{notice.text}</Notice>}

      {error ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <Spinner /> : !data.staff.length ? (
        <Empty title="No managers yet" hint="Add a manager to let someone register members and record payments without your owner login."
          action={<button className="btn-primary" onClick={() => setDialog({ t: 'add' })}>Add manager</button>} />
      ) : (
        <div className="grid gap-3">
          {data.staff.map((s) => (
            <Card key={s.id}>
              <div className="flex items-start justify-between gap-3 flex-wrap">
                <div className="min-w-0">
                  <div className="font-semibold">{s.name} <Chip tone={s.status === 'ACTIVE' ? 'good' : 'mute'}>{s.status === 'ACTIVE' ? 'Active' : 'Deactivated'}</Chip> {!s.accountSetUp && <Chip tone="warn">Invite pending</Chip>}</div>
                  <div className="t-sub text-sm">{s.email}{s.phone ? ` · ${s.phone}` : ''} · added {fmtDate(s.joinedAt)}</div>
                  <div className="t-sub mt-1" style={{ fontSize: '.78rem' }}>
                    {s.permissions.length ? `${s.permissions.length} of ${catalogue.length} permissions` : 'No permissions yet'}
                    {branched && ` · ${s.branchIds ? s.branchIds.map((id) => branchName(id)).join(', ') : 'All branches'}`}
                  </div>
                </div>
                <div className="flex gap-2 flex-wrap">
                  <button className="btn-secondary btn-sm" onClick={() => setDialog({ t: 'perms', staff: s })}>Permissions</button>
                  {branched && <button className="btn-secondary btn-sm" onClick={() => setDialog({ t: 'scope', staff: s })}>Branches</button>}
                  {!s.accountSetUp && s.status === 'ACTIVE' && <button className="btn-secondary btn-sm" onClick={() => act(s, 'invite')}>Resend invite</button>}
                  {s.status === 'ACTIVE'
                    ? <button className="btn-danger-quiet btn-sm" onClick={() => setDialog({ t: 'deactivate', staff: s })}>Deactivate</button>
                    : <button className="btn-secondary btn-sm" onClick={() => act(s, 'reactivate')}>Reactivate</button>}
                </div>
              </div>
            </Card>
          ))}
        </div>
      )}

      <Card>
        <div className="mp-section-title">Activity log</div>
        {audit.error ? <p className="t-sub text-sm">Couldn't load the audit log.</p> : !audit.data ? <Spinner /> : !audit.data.entries.length ? <p className="t-sub text-sm">Nothing recorded yet.</p> : (
          <ul className="grid gap-1.5 text-sm">
            {audit.data.entries.slice(0, auditAll ? undefined : 15).map((e) => <li key={e.id}><b>{e.actor || 'Someone'}</b> {actionText(e.action)}{e.subject ? <> <b>{e.subject}</b></> : ''} <span className="t-sub">· {fmtDateTime(e.at)}</span></li>)}
          </ul>
        )}
        {audit.data?.entries.length > 15 && !auditAll && <button className="btn-ghost btn-sm mt-3" onClick={() => setAuditAll(true)}>Show all {audit.data.entries.length}</button>}
      </Card>

      {dialog?.t === 'add' && (
        <AddManager catalogue={catalogue} defaults={data?.defaults || []} onClose={() => setDialog(null)}
          onDone={(out, email) => { setDialog(null); setNotice({ tone: out.invite?.delivered ? 'good' : 'warn', text: `Manager added. ${inviteNotice(out.invite, email) || ''}` }); reload({ silent: true }); audit.reload({ silent: true }); }} />
      )}
      {dialog?.t === 'perms' && (
        <PermsModal staff={dialog.staff} catalogue={catalogue} onClose={() => setDialog(null)}
          onDone={() => { setDialog(null); setToast('Permissions saved'); reload({ silent: true }); audit.reload({ silent: true }); }} />
      )}
      {dialog?.t === 'scope' && (
        <ScopeModal staff={dialog.staff} branches={portal.branches} onClose={() => setDialog(null)}
          onDone={() => { setDialog(null); setToast('Branches saved'); reload({ silent: true }); }} />
      )}
      {dialog?.t === 'deactivate' && (
        <Modal open onClose={() => setDialog(null)} title={`Deactivate ${dialog.staff.name}?`}
          footer={<div className="flex gap-2 justify-end"><button className="btn-secondary" onClick={() => setDialog(null)}>Cancel</button><Button variant="danger" onClick={() => { const s = dialog.staff; setDialog(null); act(s, 'deactivate'); }}>Deactivate</Button></div>}>
          <p className="t-sub text-sm">They are signed out and can't sign in again until you reactivate them. Everything they recorded stays.</p>
        </Modal>
      )}
    </div>
  );
}

function PermissionList({ catalogue, value, onChange }) {
  const groups = [...new Set(catalogue.map((c) => c.group))];
  const toggle = (k) => onChange(value.includes(k) ? value.filter((x) => x !== k) : [...value, k]);
  return (
    <div className="grid gap-4">
      {groups.map((g) => (
        <div key={g}>
          <div className="field-label">{g}</div>
          <div className="grid gap-2">
            {catalogue.filter((c) => c.group === g).map((c) => (
              <label key={c.key} className="flex items-center gap-2.5 text-sm">
                <input type="checkbox" checked={value.includes(c.key)} onChange={() => toggle(c.key)} />
                {c.label}
              </label>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function AddManager({ catalogue, defaults, onClose, onDone }) {
  const [f, setF] = useState({ name: '', email: '', phone: '' });
  const [perms, setPerms] = useState(defaults);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    if (f.name.trim().length < 2) { setError('Enter their name.'); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) { setError('Enter a valid email address.'); return; }
    setBusy(true); setError('');
    try {
      const out = await api('/manager/staff', { method: 'POST', body: JSON.stringify({ name: f.name.trim(), email: f.email.trim(), phone: f.phone.trim() || null, permissions: perms }) });
      onDone(out, f.email.trim());
    } catch (e) { setError(errText(e)); setBusy(false); }
  };
  return (
    <Modal open wide onClose={onClose} title="Add a manager"
      footer={<div className="flex gap-2 justify-end"><button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button><Button loading={busy} onClick={save}>Add and send invite</Button></div>}>
      <div className="mp-form mb-5">
        <Field label="Name"><input className="input" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
        <Field label="Email" hint="Must not already have a Barbell account."><input className="input" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
        <Field label="Phone" optional><input className="input" type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></Field>
      </div>
      <PermissionList catalogue={catalogue} value={perms} onChange={setPerms} />
      <p className="t-sub mt-4" style={{ fontSize: '.78rem' }}>They'll get an email with a one-time link to choose their password. Only you can add managers or change permissions.</p>
      {error && <div className="mt-3"><Notice tone="bad">{error}</Notice></div>}
    </Modal>
  );
}

function PermsModal({ staff, catalogue, onClose, onDone }) {
  const [perms, setPerms] = useState(staff.permissions);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const save = async () => {
    setBusy(true); setError('');
    try { await api(`/manager/staff/${staff.id}`, { method: 'PATCH', body: JSON.stringify({ permissions: perms }) }); onDone(); }
    catch (e) { setError(errText(e)); setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Permissions" sub={staff.name}
      footer={<div className="flex gap-2 justify-end"><button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button><Button loading={busy} onClick={save}>Save</Button></div>}>
      <PermissionList catalogue={catalogue} value={perms} onChange={setPerms} />
      {error && <div className="mt-3"><Notice tone="bad">{error}</Notice></div>}
    </Modal>
  );
}

/** Which branches a manager looks after: all (the default) or some. */
function ScopeModal({ staff, branches, onClose, onDone }) {
  const [all, setAll] = useState(!staff.branchIds);
  const [ids, setIds] = useState(staff.branchIds || []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const toggle = (id) => setIds(ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
  const save = async () => {
    if (!all && !ids.length) { setError('Choose at least one branch, or all branches.'); return; }
    setBusy(true); setError('');
    try { await api(`/branches/staff/${staff.id}/scope`, { method: 'PUT', body: JSON.stringify({ branchIds: all ? null : ids }) }); onDone(); }
    catch (e) { setError(errText(e)); setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title="Branches" sub={staff.name}
      footer={<div className="flex gap-2 justify-end"><button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button><Button loading={busy} onClick={save}>Save</Button></div>}>
      <div className="grid gap-3 text-sm">
        <label className="flex items-start gap-2.5"><input type="radio" name="scope" className="mt-1" checked={all} onChange={() => setAll(true)} /><span><b>All branches</b><span className="t-sub block">Classes, bookings and home branches at every branch.</span></span></label>
        <label className="flex items-start gap-2.5"><input type="radio" name="scope" className="mt-1" checked={!all} onChange={() => setAll(false)} /><span><b>Only these branches</b><span className="t-sub block">Classes, bookings, branch details and home-branch changes at the branches you tick. Members, payments and plans stay gym-wide.</span></span></label>
        {!all && (
          <div className="grid gap-2 pl-6">
            {branches.map((b) => <label key={b.id} className="flex items-center gap-2.5"><input type="checkbox" checked={ids.includes(b.id)} onChange={() => toggle(b.id)} />{b.name}{b.status === 'ACTIVE' ? '' : ' (closed)'}</label>)}
          </div>
        )}
        <p className="t-sub">What they can do at those branches still depends on their permissions.</p>
      </div>
      {error && <div className="mt-3"><Notice tone="bad">{error}</Notice></div>}
    </Modal>
  );
}
