/** Add a set of measurements, or see, correct and delete old ones. */
import { useEffect, useState } from 'react';
import { api } from '../../../api.js';
import { localDateKey } from '../../../utils.js';
import { useUnits } from '../../../unitsContext.jsx';
import { Modal, useConfirm } from '../../../components/UI.jsx';
import { SITES, wanted } from './Body.jsx';
import { Change } from './parts.jsx';
import { fmtDay } from './model.js';
import { DateField } from '../../../components/pick/index.js';

/* The usual adult range in centimetres. Not a limit (the server owns that):
   outside it a hint asks for a second look, which is what catches an inch
   typed as a centimetre or a slipped decimal. */
const FIELDS = [
  { key: 'waist', lo: 50, hi: 160 }, { key: 'chest', lo: 60, hi: 160 }, { key: 'arms', lo: 18, hi: 60 },
  { key: 'thighs', lo: 30, hi: 90 }, { key: 'hips', lo: 60, hi: 170 }, { key: 'neck', lo: 25, hi: 55 },
];

export default function MeasureSheet({ mode, clientId, intel, onClose, onChanged }) {
  const [editing, setEditing] = useState(null);
  const [version, setVersion] = useState(0);
  const { measurements, weight, today } = intel;
  const saved = () => { onChanged?.(); if (mode === 'add') onClose(); else { setEditing(null); setVersion((v) => v + 1); } };

  if (mode === 'add' || editing) {
    return (
      <Modal open onClose={onClose} onBack={editing ? () => setEditing(null) : undefined}
        title={editing ? 'Edit measurements' : 'Add measurements'}
        sub={editing ? 'Clear a box to remove that reading.' : 'Fill in only what you measured.'}>
        <Form key={editing?.id || 'new'} clientId={clientId} editing={editing} last={measurements} direction={weight.direction} onSaved={saved} />
      </Modal>
    );
  }
  return (
    <Modal open onClose={onClose} title="Measurement history">
      <History clientId={clientId} today={today} version={version} onEdit={setEditing} onChanged={onChanged} />
    </Modal>
  );
}

function Form({ clientId, editing, last, direction, onSaved }) {
  const u = useUnits();
  const [vals, setVals] = useState(() => Object.fromEntries(FIELDS.filter((f) => editing?.[f.key] != null)
    .map((f) => [f.key, String(u.lengthNum(editing[f.key], { decimals: 1 }))])));
  // The date is part of the reading: measured on Sunday and typed in on
  // Tuesday, it belongs to Sunday.
  const [on, setOn] = useState(() => (editing?.taken_at ? String(editing.taken_at).slice(0, 10) : localDateKey()));
  const [saving, setSaving] = useState(false);
  const [err, setErr] = useState(null);

  const submit = async (e) => {
    e.preventDefault();
    const body = {};
    for (const { key } of FIELDS) {
      const raw = (vals[key] ?? '').trim();
      const cm = u.toCm(raw); // typed in the reader's unit, stored in cm
      if (Number.isFinite(cm) && cm > 0) body[key] = cm;
      else if (editing?.[key] != null && !raw) body[key] = null; // emptied on purpose
    }
    if (!Object.keys(body).length) { setErr('Enter at least one measurement'); return; }
    body.taken_at = `${on}T12:00:00.000Z`; // midday: the same day everywhere
    setSaving(true); setErr(null);
    try {
      await api(`/clients/${clientId}/measurements${editing ? `/${editing.id}` : ''}`, { method: editing ? 'PATCH' : 'POST', body: JSON.stringify(body) });
      onSaved();
    } catch (e2) { setErr(e2.message); setSaving(false); }
  };

  const odd = FIELDS.filter((f) => { const cm = u.toCm(vals[f.key]); return Number.isFinite(cm) && cm > 0 && (cm < f.lo || cm > f.hi); });

  return (
    <form onSubmit={submit} className="pg-form" noValidate>
      <label><span>Measured on</span>
        <DateField required value={on} max={localDateKey()} onChange={(e) => setOn(e.target.value)} />
      </label>
      <div>
        {FIELDS.map(({ key }) => {
          const s = last?.[key];
          const was = editing ? null : s?.length ? s[s.length - 1].value : null;
          const now = u.toCm(vals[key]);
          const diff = was != null && Number.isFinite(now) && now > 0 ? Math.round((now - was) * 10) / 10 : null;
          return (
            <label key={key}><span>{SITES[key]}</span>
              <input type="number" inputMode="decimal" step="0.1" min="0" placeholder={u.lengthUnit} value={vals[key] || ''}
                aria-label={`${SITES[key]} in ${u.isImperial ? 'inches' : 'centimetres'}`}
                onChange={(e) => setVals((v) => ({ ...v, [key]: e.target.value }))} className="input tabular-nums" />
              <small>{diff ? <Change value={diff} good={wanted(direction, key)}>{u.lengthNum(Math.abs(diff), { decimals: 1 })} {u.lengthUnit}</Change>
                : diff === 0 ? 'Same as last time' : was != null ? `Last time ${u.lengthNum(was, { decimals: 1 })}` : ' '}</small>
            </label>
          );
        })}
      </div>
      {odd.length > 0 && <p data-tone="warn">{odd.map((f) => SITES[f.key]).join(' and ')} {odd.length === 1 ? 'looks' : 'look'} unusual for {u.isImperial ? 'inches' : 'centimetres'}. Check before you save.</p>}
      {err && <p data-tone="bad" role="alert">{err}</p>}
      <button type="submit" className="btn-primary w-full" disabled={saving}>{saving ? 'Saving…' : editing ? 'Save changes' : 'Save'}</button>
    </form>
  );
}

function History({ clientId, today, version, onEdit, onChanged }) {
  const u = useUnits();
  const [confirm, confirmDialog] = useConfirm();
  const [rows, setRows] = useState(null);
  const [err, setErr] = useState(null);
  useEffect(() => {
    let alive = true;
    api(`/clients/${clientId}/measurements`)
      .then((r) => { if (alive) setRows([...(r.measurements || [])].sort((a, b) => String(b.taken_at).localeCompare(String(a.taken_at)))); })
      .catch((e) => { if (alive) setErr(e.message); });
    return () => { alive = false; };
  }, [clientId, version]);
  const when = (row) => fmtDay(String(row.taken_at).slice(0, 10), today);

  const remove = async (row) => {
    if (!(await confirm({ title: 'Delete these measurements?', body: `Every reading from ${when(row)} goes. This cannot be undone.`, confirmLabel: 'Delete' }))) return;
    try {
      await api(`/clients/${clientId}/measurements/${row.id}`, { method: 'DELETE' });
      setRows((rs) => rs.filter((x) => x.id !== row.id));
      onChanged?.();
    } catch (e) { setErr(e.message); }
  };

  return (
    <div className="pg-sheet">
      {confirmDialog}
      {err && <p data-tone="bad" role="alert">{err}</p>}
      {!rows && !err && <div className="skeleton" style={{ height: 160 }} aria-busy="true" aria-label="Loading measurements" />}
      {rows && !rows.length && <p className="pg-hint">Nothing recorded yet.</p>}
      {rows?.length > 0 && (
        <ul className="pg-history">
          {rows.map((row) => (
            <li key={row.id}>
              <div><b>{when(row)}</b>
                <button type="button" className="pg-link" onClick={() => onEdit(row)} aria-label={`Edit the measurements from ${when(row)}`}>Edit</button>
                <button type="button" className="pg-link" data-tone="bad" onClick={() => remove(row)} aria-label={`Delete the measurements from ${when(row)}`}>Delete</button>
              </div>
              <p>{FIELDS.filter((f) => row[f.key] != null).map((f) => <span key={f.key}>{SITES[f.key]} <b className="tabular-nums">{u.lengthNum(row[f.key], { decimals: 1 })} {u.lengthUnit}</b></span>)}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
