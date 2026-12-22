/**
 * MEMBERSHIP PLANS -- the gym's price list (the same `packages` the owner
 * workspace and QR enrolment use, so there is one list, not two).
 *
 * Durations are a count and a unit -- 1 month, 6 weeks, 1 year -- and a
 * month is a calendar month. Changing a price affects memberships sold
 * from then on; every existing membership keeps the price it was sold at.
 * Plans are archived, never deleted, because past memberships refer to them.
 */
import { useState } from 'react';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { PageHeader, Spinner, ErrorState, Empty, Modal, Button, Toast } from '../../components/UI.jsx';
import { usePortal, Field, Notice, inr, Table, Chip, errText, Forbidden } from './portal.jsx';

const UNITS = [['day', 'Days'], ['week', 'Weeks'], ['month', 'Months'], ['year', 'Years']];

export default function Plans() {
  const portal = usePortal();
  const canEdit = portal.can('plans.manage');
  const [showArchived, setShowArchived] = useState(false);
  const { data, loading, error, reload } = useFetch(() => api(`/manager/plans${showArchived ? '?archived=1' : ''}`), [showArchived], { keep: `/manager/plans:${showArchived}` });
  const [editing, setEditing] = useState(null);
  const [toast, setToast] = useState('');
  const [problem, setProblem] = useState('');

  if (!portal.can('members.view', 'plans.manage')) return <Forbidden what="plans" />;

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
        <Table head={['Plan', 'Duration', { label: 'Price', right: true }, ...(data.plans.some((p) => p.benefits.length) ? ['Benefits'] : []), '']}
          empty={!data.plans.length && <Empty title="No plans yet" hint="Create the memberships your gym sells." action={canEdit && <button className="btn-primary" onClick={() => setEditing({})}>New plan</button>} />}>
          {data.plans.map((p) => (
            <tr key={p.id}>
              <td><div className="font-semibold">{p.name} {p.archived && <Chip>Archived</Chip>}</div>{p.description && <div className="t-sub" style={{ fontSize: '.75rem' }}>{p.description}</div>}</td>
              <td className="whitespace-nowrap">{p.durationLabel}</td>
              <td className="mp-num"><b>{inr(p.price)}</b></td>
              {data.plans.some((x) => x.benefits.length) && <td>{p.benefits.length ? <span className="t-sub" style={{ fontSize: '.8rem' }}>{p.benefits.join(' · ')}</span> : <span className="t-sub">—</span>}</td>}
              <td className="whitespace-nowrap text-right">
                {canEdit && <button className="btn-ghost btn-sm" onClick={() => setEditing(p)}>Edit</button>}
                {canEdit && <button className="btn-ghost btn-sm" onClick={() => toggleArchive(p)}>{p.archived ? 'Restore' : 'Archive'}</button>}
              </td>
            </tr>
          ))}
        </Table>
      )}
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
