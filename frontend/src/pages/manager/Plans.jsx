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
import { ChevronRight } from 'lucide-react';
import { api } from '../../api.js';
import { useFetch } from '../../utils.js';
import { PageHeader, Spinner, ErrorState, Empty, Modal, Button, Toast } from '../../components/UI.jsx';
import { usePortal, Field, Notice, inr, Chip, errText, Forbidden } from './portal.jsx';
import { SelectField } from '../../components/pick/index.js';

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
      <PageHeader title="Plans" sub="What members can buy, and for how long."
        right={(
          canEdit && <button className="btn-primary" onClick={() => setEditing({})}>New plan</button>
        )} />
      {problem && <Notice tone="bad" onClose={() => setProblem('')}>{problem}</Notice>}
      {error ? <ErrorState error={error} onRetry={reload} /> : loading && !data ? <Spinner /> : (
        !data.plans.length ? <Empty art="clipboard" title="No plans yet" hint="Create the memberships your gym sells." action={canEdit && <button className="btn-primary" onClick={() => setEditing({})}>New plan</button>} /> : (
          <div className="ws-group">
            {data.plans.map((p) => (
              <PlanRow key={p.id} plan={p} onEdit={canEdit ? () => setEditing(p) : null} />
            ))}
          </div>
        )
      )}
      <button type="button" className="btn-ghost btn-sm justify-self-start" aria-pressed={showArchived} onClick={() => setShowArchived((v) => !v)}>{showArchived ? 'Hide archived plans' : 'Show archived plans'}</button>
      {editing && <PlanModal plan={editing.id ? editing : null} onArchive={() => { toggleArchive(editing); setEditing(null); }} onClose={() => setEditing(null)} onDone={() => { setEditing(null); setToast('Plan saved'); reload({ silent: true }); }} />}
    </div>
  );
}

/** A plan. Tapping it opens everything that can be changed, archiving included. */
function PlanRow({ plan: p, onEdit }) {
  const body = (
    <>
      <span className="ws-row-main">
        <span className="ws-row-title">{p.name} {p.archived && <Chip>Archived</Chip>}</span>
        <span className="ws-row-sub">{[p.durationLabel, p.description, p.benefits.join(', ')].filter(Boolean).join(' · ')}</span>
      </span>
      <b className="tabular-nums" style={{ fontSize: 17 }}>{inr(p.price)}</b>
    </>
  );
  if (!onEdit) return <div className="ws-row ws-row--plain ws-row--static">{body}</div>;
  return <button type="button" className="ws-row ws-row--plain" aria-label={`Edit ${p.name}, ${inr(p.price)}`} onClick={onEdit}>{body}<ChevronRight className="ws-row-chev" size={18} strokeWidth={2} aria-hidden="true" /></button>;
}

function PlanModal({ plan, onClose, onDone, onArchive }) {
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
      footer={<div className="flex gap-2 justify-end flex-wrap">{plan && <button className="btn-ghost mr-auto" onClick={onArchive} disabled={busy}>{plan.archived ? 'Restore' : 'Archive'}</button>}<button className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button><Button loading={busy} onClick={save}>Save plan</Button></div>}>
      <div className="grid gap-4">
        <Field label="Name"><input className="input" maxLength={80} value={f.name} onChange={on('name')} placeholder="e.g. Monthly" /></Field>
        <Field label="Price (₹)" hint={plan ? 'Applies to memberships sold from now on. Existing members keep their price.' : null}>
          <input className="input" type="number" min="0" step="0.01" value={f.price} onChange={on('price')} />
        </Field>
        <div className="grid grid-cols-2 gap-3">
          <Field label="Duration"><input className="input" type="number" min="1" max="3650" value={f.durationCount} onChange={on('durationCount')} /></Field>
          <Field label="Unit"><SelectField value={f.durationUnit} onChange={on('durationUnit')}>{UNITS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</SelectField></Field>
        </div>
        <Field label="Description" optional><input className="input" maxLength={500} value={f.description} onChange={on('description')} /></Field>
        <Field label="Benefits" optional hint="One per line."><textarea className="input" rows={4} value={f.benefits} onChange={on('benefits')} /></Field>
      </div>
      {error && <div className="mt-3"><Notice tone="bad">{error}</Notice></div>}
    </Modal>
  );
}
