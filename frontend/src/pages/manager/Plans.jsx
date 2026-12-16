/**
 * MEMBERSHIP PLANS -- the gym's price list (the same `packages` the owner
 * workspace and QR enrolment use, so there is one list, not two).
 *
 * Durations are a count and a unit -- 1 month, 6 weeks, 1 year -- and a
 * month is a calendar month. Changing a price affects memberships sold
 * from then on; every existing membership keeps the price it was sold at.
 * Plans are archived, never deleted, because past memberships refer to them.
 *
 * Multi-location: at a gym with branches each plan shows which branches it
 * covers, and the owner sets that rule here. A new rule applies to
 * memberships sold from then on; current members keep their access unless
 * the owner then chooses "Apply to current members", which shows how many
 * members it changes and asks the server to apply exactly that number.
 */
import { useState } from 'react';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { PageHeader, Spinner, ErrorState, Empty, Modal, Button, Toast } from '../../components/UI.jsx';
import { usePortal, Field, Notice, inr, Table, Chip, errText, Forbidden } from './portal.jsx';
import { openBranches, ruleText } from './branchBits.jsx';

const UNITS = [['day', 'Days'], ['week', 'Weeks'], ['month', 'Months'], ['year', 'Years']];

export default function Plans() {
  const portal = usePortal();
  const canEdit = portal.can('plans.manage');
  const [showArchived, setShowArchived] = useState(false);
  const { data, loading, error, reload } = useFetch(() => api(`/manager/plans${showArchived ? '?archived=1' : ''}`), [showArchived]);
  const [editing, setEditing] = useState(null);
  const [access, setAccess] = useState(null);
  const [toast, setToast] = useState('');
  const [problem, setProblem] = useState('');

  if (!portal.can('members.view', 'plans.manage')) return <Forbidden what="plans" />;
  const branched = (portal.branches || []).length > 0;

  const toggleArchive = async (p) => {
    setProblem('');
    try {
      await api(`/manager/plans/${p.id}/${p.archived ? 'unarchive' : 'archive'}`, { method: 'POST' });
      setToast(p.archived ? 'Plan restored' : 'Plan archived'); reload({ silent: true });
    } catch (e) { setProblem(errText(e)); }
  };

  return (
    <div className="grid gap-5">
      <Toast message={toast} onDone={() => setToast('')} />
      <PageHeader title="Membership plans" sub="What members can buy, and for how long."
        right={(
          <div className="flex gap-2 items-center">
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived</label>
            {canEdit && <button className="btn-primary" onClick={() => setEditing({})}>New plan</button>}
          </div>
        )} />
      {problem && <Notice tone="bad" onClose={() => setProblem('')}>{problem}</Notice>}
      {error ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <Spinner /> : (
        <Table head={['Plan', 'Duration', { label: 'Price', right: true }, ...(branched ? ['Branches'] : []), ...(data.plans.some((p) => p.benefits.length) ? ['Benefits'] : []), '']}
          empty={!data.plans.length && <Empty title="No plans yet" hint="Create the memberships your gym sells." action={canEdit && <button className="btn-primary" onClick={() => setEditing({})}>New plan</button>} />}>
          {data.plans.map((p) => (
            <tr key={p.id}>
              <td><div className="font-semibold">{p.name} {p.archived && <Chip>Archived</Chip>}</div>{p.description && <div className="t-sub" style={{ fontSize: '.75rem' }}>{p.description}</div>}</td>
              <td className="whitespace-nowrap">{p.durationLabel}</td>
              <td className="mp-num"><b>{inr(p.price)}</b></td>
              {branched && <td>{p.branchAccess ? ruleText(portal, p.branchAccess) : '—'}</td>}
              {data.plans.some((x) => x.benefits.length) && <td>{p.benefits.length ? <span className="t-sub" style={{ fontSize: '.8rem' }}>{p.benefits.join(' · ')}</span> : <span className="t-sub">—</span>}</td>}
              <td className="whitespace-nowrap text-right">
                {canEdit && <button className="btn-ghost btn-sm" onClick={() => setEditing(p)}>Edit</button>}
                {branched && portal.isOwner && p.branchAccess && <button className="btn-ghost btn-sm" onClick={() => setAccess(p)}>Branches</button>}
                {canEdit && <button className="btn-ghost btn-sm" onClick={() => toggleArchive(p)}>{p.archived ? 'Restore' : 'Archive'}</button>}
              </td>
            </tr>
          ))}
        </Table>
      )}
      {access && <PlanBranchesModal plan={access} onClose={() => setAccess(null)} onSaved={() => reload({ silent: true })}
        onDone={(msg) => { setAccess(null); setToast(msg); reload({ silent: true }); }} />}
      {editing && <PlanModal plan={editing.id ? editing : null} onClose={() => setEditing(null)} onDone={() => { setEditing(null); setToast('Plan saved'); reload({ silent: true }); }} />}
    </div>
  );
}

function PlanModal({ plan, onClose, onDone }) {
  const [f, setF] = useState({
    name: plan?.name || '', description: plan?.description || '', price: plan ? String(plan.price) : '',
    durationCount: plan ? String(plan.durationCount) : '1', durationUnit: plan?.durationUnit || 'month',
    benefits: (plan?.benefits || []).join('\n'),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const on = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async () => {
    const price = Number(f.price);
    const count = Number(f.durationCount);
    if (!f.name.trim()) { setError('Give the plan a name.'); return; }
    if (f.price === '' || Number.isNaN(price) || price < 0) { setError('Enter a valid price.'); return; }
    if (!Number.isInteger(count) || count < 1) { setError('Duration must be a whole number of at least 1.'); return; }
    setBusy(true); setError('');
    try {
      const body = {
        name: f.name.trim(), description: f.description.trim() || null, price: Math.round(price * 100) / 100,
        durationCount: count, durationUnit: f.durationUnit,
        benefits: f.benefits.split('\n').map((s) => s.trim()).filter(Boolean),
      };
      await api(plan ? `/manager/plans/${plan.id}` : '/manager/plans', { method: plan ? 'PATCH' : 'POST', body: JSON.stringify(body) });
      onDone();
    } catch (e) { setError(errText(e)); setBusy(false); }
  };
  return (
    <Modal open onClose={onClose} title={plan ? 'Edit plan' : 'New plan'}
      footer={<div className="flex gap-2 justify-end"><button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button><Button loading={busy} onClick={save}>Save plan</Button></div>}>
      <div className="grid gap-4">
        <Field label="Name"><input className="input" maxLength={80} value={f.name} onChange={on('name')} placeholder="e.g. Monthly" /></Field>
        <Field label="Price (₹)" hint={plan ? 'Applies to memberships sold from now on. Existing members keep their price.' : null}>
          <input className="input" type="number" min="0" step="0.01" value={f.price} onChange={on('price')} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Duration"><input className="input" type="number" min="1" max="3650" value={f.durationCount} onChange={on('durationCount')} /></Field>
          <Field label="Unit"><select className="input" value={f.durationUnit} onChange={on('durationUnit')}>{UNITS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        </div>
        <Field label="Description" optional><input className="input" maxLength={500} value={f.description} onChange={on('description')} /></Field>
        <Field label="Benefits" optional hint="One per line."><textarea className="input" rows={4} value={f.benefits} onChange={on('benefits')} /></Field>
      </div>
      {error && <div className="mt-3"><Notice tone="bad">{error}</Notice></div>}
    </Modal>
  );
}

/**
 * The owner sets which branches a plan covers. Step 1 saves the rule for
 * future sales. Step 2, only if current members would change, offers to
 * apply it to them, showing the number of members it changes. The server
 * applies it only if that number is still right.
 */
function PlanBranchesModal({ plan, onClose, onSaved, onDone }) {
  const portal = usePortal();
  const open = openBranches(portal);
  const [f, setF] = useState({ access: plan.branchAccess.access, branchIds: plan.branchAccess.branchIds });
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (fn) => {
    setBusy(true); setError('');
    try { await fn(); } catch (e) {
      if (e.data?.code === 'preview_changed') setPreview((p) => ({ ...p, affectedMembers: e.data.affectedMembers, affectedMemberships: e.data.affectedMemberships }));
      setError(errText(e));
    } finally { setBusy(false); }
  };
  const save = () => run(async () => {
    if (f.access === 'SELECTED' && !f.branchIds.length) throw new Error('Choose at least one branch.');
    const out = await api(`/branches/plans/${plan.id}/access`, { method: 'PUT', body: JSON.stringify({ access: f.access, branchIds: f.access === 'SELECTED' ? f.branchIds : [] }) });
    onSaved();
    if (out.preview.affectedMembers > 0) setPreview(out.preview); else onDone('Branch rule saved');
  });
  const apply = () => run(async () => {
    const out = await api(`/branches/plans/${plan.id}/access/apply`, { method: 'POST', body: JSON.stringify({ confirmMembers: preview.affectedMembers }) });
    onDone(`Applied to ${out.affectedMembers} current member${out.affectedMembers === 1 ? '' : 's'}`);
  });
  const toggle = (id) => setF({ ...f, branchIds: f.branchIds.includes(id) ? f.branchIds.filter((x) => x !== id) : [...f.branchIds, id] });
  const ruleNow = ruleText(portal, f);

  if (preview) {
    const n = preview.affectedMembers;
    return (
      <Modal open onClose={() => onDone('Branch rule saved')} title="Saved for new memberships" sub={plan.name}
        footer={(
          <div className="flex gap-2 justify-end flex-wrap">
            <button className="btn-secondary" onClick={() => onDone('Branch rule saved')} disabled={busy}>Keep current members as they are</button>
            <Button loading={busy} onClick={apply}>Apply to {n} current member{n === 1 ? '' : 's'}</Button>
          </div>
        )}>
        <div className="grid gap-3 text-sm">
          <p>Memberships sold from now on cover: <b>{ruleNow}</b>.</p>
          <p><b>{n} current member{n === 1 ? '' : 's'}</b> ({preview.affectedMemberships} membership{preview.affectedMemberships === 1 ? '' : 's'}) on this plan {n === 1 ? 'has' : 'have'} different branch access. Their access stays as it is unless you apply the new rule to them. Applying it is recorded in the activity log.</p>
        </div>
        {error && <div className="mt-3"><Notice tone="bad">{error}</Notice></div>}
      </Modal>
    );
  }

  return (
    <Modal open onClose={onClose} title="Branches this plan covers" sub={plan.name}
      footer={<div className="flex gap-2 justify-end"><button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button><Button loading={busy} onClick={save}>Save</Button></div>}>
      <div className="grid gap-3 text-sm" role="radiogroup" aria-label="Branch access">
        {[['ALL', 'Every branch', 'Members can use any open branch.'],
          ['HOME', 'Home branch only', "Members use the branch set as their home branch. You'll be asked for it when you sell the plan; a member without one can use every branch until one is set."],
          ['SELECTED', 'Chosen branches', 'Members can use only the branches you tick.']].map(([v, l, hint]) => (
          <label key={v} className="flex items-start gap-2.5">
            <input type="radio" name="access" className="mt-1" checked={f.access === v} onChange={() => setF({ ...f, access: v })} />
            <span><b>{l}</b><span className="t-sub block">{hint}</span></span>
          </label>
        ))}
        {f.access === 'SELECTED' && (
          <div className="grid gap-2 pl-6">
            {open.map((b) => (
              <label key={b.id} className="flex items-center gap-2.5"><input type="checkbox" checked={f.branchIds.includes(b.id)} onChange={() => toggle(b.id)} />{b.name}</label>
            ))}
          </div>
        )}
        <p className="t-sub">Applies to memberships sold from now on. Current members keep their access.</p>
      </div>
      {error && <div className="mt-3"><Notice tone="bad">{error}</Notice></div>}
    </Modal>
  );
}
