/** Every weigh-in, newest first, to correct or delete. */
import { useEffect, useState } from 'react';
import { api } from '../../../api.js';
import { useUnits } from '../../../unitsContext.jsx';
import { Modal, useConfirm } from '../../../components/UI.jsx';
import { fmtDay, fmtWeekday } from './model.js';

const FIRST = 30;

export default function WeightSheet({ clientId, today, onClose, onChanged }) {
  const u = useUnits();
  const [confirm, confirmDialog] = useConfirm();
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState(null);
  const [editing, setEditing] = useState(null);
  const [all, setAll] = useState(false);

  useEffect(() => {
    let alive = true;
    api(`/clients/${clientId}/weights`)
      .then((r) => { if (alive) setRows(r.weights || []); })
      .catch((e) => { if (alive) setErr(e.message); });
    return () => { alive = false; };
  }, [clientId]);

  const kg = (row) => u.fmtWeight(row.weight, { decimals: 1 });
  const when = (row) => fmtDay(row.date, today);

  const remove = async (row) => {
    if (!(await confirm({ title: 'Delete this weigh-in?', body: `${kg(row)} on ${when(row)}. This cannot be undone.`, confirmLabel: 'Delete' }))) return;
    setErr(null);
    try {
      await api(`/clients/${clientId}/weights/${row.id}`, { method: 'DELETE' });
      setRows((rs) => rs.filter((x) => x.id !== row.id));
      onChanged?.();
    } catch (e) { setErr(e.message); }
  };
  const saved = (weight) => {
    setRows((rs) => rs.map((x) => (x.id === editing.id ? { ...x, weight } : x)));
    setEditing(null);
    onChanged?.();
  };

  return (
    <Modal open onClose={onClose} onBack={editing ? () => setEditing(null) : undefined}
      title={editing ? `Weight on ${when(editing)}` : 'Weight history'}>
      {editing ? <Edit clientId={clientId} row={editing} onSaved={saved} /> : (
        <div className="pg-sheet">
          {confirmDialog}
          {err && <p data-tone="bad" role="alert">{err}</p>}
          {!rows && !err && <div className="skeleton" style={{ height: 160 }} aria-busy="true" aria-label="Loading weigh-ins" />}
          {rows && !rows.length && <p className="pg-hint">Nothing recorded yet.</p>}
          {rows?.length > 0 && (
            <ul className="pg-history">
              {(all ? rows : rows.slice(0, FIRST)).map((row) => (
                <li key={row.id}>
                  <div>
                    <b className="tabular-nums">{kg(row)}<small>{fmtWeekday(row.date)} {when(row)}</small></b>
                    <button type="button" className="pg-link" onClick={() => setEditing(row)} aria-label={`Edit ${kg(row)} on ${when(row)}`}>Edit</button>
                    <button type="button" className="pg-link" data-tone="bad" onClick={() => remove(row)} aria-label={`Delete ${kg(row)} on ${when(row)}`}>Delete</button>
                  </div>
                </li>
              ))}
            </ul>
          )}
          {!all && rows?.length > FIRST && <button type="button" className="btn btn-sm w-full" onClick={() => setAll(true)}>Show all {rows.length}</button>}
        </div>
      )}
    </Modal>
  );
}

function Edit({ clientId, row, onSaved }) {
  const u = useUnits();
  const was = String(u.weightNum(row.weight, { decimals: 1 }));
  const [value, setValue] = useState(was);
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState(null);

  const submit = async (e) => {
    e.preventDefault();
    // Unchanged is unchanged: 87.45 kg shown as 87.5 must not become 87.5.
    const kg = value.trim() === was ? row.weight : u.toKg(value.trim());
    if (!Number.isFinite(kg) || kg < 20 || kg > 500) { setErr('Enter a weight that looks right'); return; }
    setSaving(true); setErr(null);
    try {
      await api(`/clients/${clientId}/weights/${row.id}`, { method: 'PATCH', body: JSON.stringify({ weight: kg }) });
      onSaved(kg);
    } catch (e2) { setErr(e2.message); setSaving(false); }
  };

  return (
    <form onSubmit={submit} className="pg-form" noValidate>
      <label><span>{u.isImperial ? 'Weight in pounds' : 'Weight in kilograms'}</span>
        <input type="number" inputMode="decimal" step="0.1" min="0" value={value} onChange={(e) => setValue(e.target.value)} className="input tabular-nums" />
      </label>
      {err && <p data-tone="bad" role="alert">{err}</p>}
      <button type="submit" className="btn-primary w-full" disabled={saving}>{saving ? 'Saving…' : 'Save changes'}</button>
    </form>
  );
}
