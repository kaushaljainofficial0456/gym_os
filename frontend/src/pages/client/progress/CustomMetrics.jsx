/** Anything else with a number. The unit is the member's own word, so it
 *  is shown exactly as typed and never converted. */
import { useState } from 'react';
import { api } from '../../../api.js';
import { useFetch } from '../../../utils.js';
import { ErrorState, Modal, useConfirm } from '../../../components/UI.jsx';
import { Spark } from './parts.jsx';
import { midSentence, relDay } from './model.js';
import { SelectField } from '../../../components/pick/index.js';

const plain = (v) => Number(v).toLocaleString('en-IN', { maximumFractionDigits: 2 });
const BLANK = { name: '', unit: '', frequency: 'weekly', target: '' };

export default function CustomMetrics({ today }) {
  const { data, error, reload } = useFetch(() => api('/me/metrics'), []);
  const [confirm, confirmDialog] = useConfirm();
  const [form, setForm] = useState(null);
  const [log, setLog] = useState(null); // { id, value }
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const rows = data?.metrics || [];
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const act = async (fn) => {
    setBusy(true); setErr('');
    try { await fn(); reload({ silent: true }); } catch (e) { setErr(e.message); }
    setBusy(false);
  };
  const create = (e) => {
    e.preventDefault();
    if (!form.name.trim()) { setErr('Give it a name'); return; }
    act(async () => {
      await api('/me/metrics', { method: 'POST', body: JSON.stringify({ name: form.name.trim(), unit: form.unit.trim() || null, type: 'number', frequency: form.frequency, target: form.target === '' ? null : Number(form.target) }) });
      setForm(null);
    });
  };
  const save = (e) => {
    e.preventDefault();
    const v = Number(log.value);
    if (log.value.trim() === '' || !Number.isFinite(v)) { setErr('Enter a number'); return; }
    act(async () => { await api(`/me/metrics/${log.id}/entries`, { method: 'POST', body: JSON.stringify({ value: v }) }); setLog(null); });
  };
  const remove = async (m) => {
    if (await confirm({ title: `Delete “${m.name}”?`, body: 'Every reading you recorded for it goes too. This cannot be undone.', confirmLabel: 'Delete' })) {
      act(() => api(`/me/metrics/${m.id}`, { method: 'DELETE' }));
    }
  };

  return (
    <div className="card pg-card">
      {confirmDialog}
      <div className="pg-card-head"><h3>Anything else you track</h3>
        <button type="button" className="pg-link" onClick={() => { setErr(''); setForm(BLANK); }}>Add</button>
      </div>
      {error && <ErrorState error={error} onRetry={reload} />}
      {!error && data && !rows.length && <p className="pg-hint">Resting heart rate, steps, a sprint time: anything with a number.</p>}
      {err && !form && <p className="pg-hint" data-tone="bad" role="alert">{err}</p>}
      {rows.length > 0 && (
        <ul className="pg-metrics">
          {rows.map((m) => {
            const unit = m.unit ? ` ${m.unit}` : '';
            return (
              <li key={m.id}>
                <div>
                  <span><b>{m.name}</b><small>{m.latest ? relDay(String(m.latest.date).slice(0, 10), today) : 'Nothing recorded yet'}{m.target != null && `, target ${plain(m.target)}${unit}`}</small></span>
                  <Spark values={(m.entries || []).map((x) => Number(x.value)).reverse()} color="var(--m-body)" />
                  {m.latest && <strong className="tabular-nums">{plain(m.latest.value)}<small>{m.unit}</small></strong>}
                </div>
                {log?.id === m.id ? (
                  <form onSubmit={save}>
                    <input type="number" inputMode="decimal" step="any" autoFocus value={log.value} placeholder={m.unit || 'Value'} aria-label={`New reading for ${m.name}`}
                      onChange={(e) => setLog({ id: m.id, value: e.target.value })} className="input tabular-nums" />
                    <button type="submit" className="btn-primary btn-sm" disabled={busy}>Save</button>
                    <button type="button" className="btn btn-sm" onClick={() => setLog(null)}>Cancel</button>
                  </form>
                ) : (
                  <p>
                    <button type="button" className="pg-link" onClick={() => { setErr(''); setLog({ id: m.id, value: '' }); }} aria-label={`Log a reading for ${m.name}, last ${m.latest ? midSentence(relDay(String(m.latest.date).slice(0, 10), today)) : 'never'}`}>Log</button>
                    <button type="button" className="pg-link is-quiet" onClick={() => remove(m)} aria-label={`Delete ${m.name}`}>Delete</button>
                  </p>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {form && (
        <Modal open onClose={() => setForm(null)} title="Track something new">
          <form onSubmit={create} className="pg-form" noValidate>
            <label><span>What</span><input className="input" autoFocus placeholder="Resting heart rate" value={form.name} onChange={set('name')} /></label>
            <div className="pg-form-2">
              <label><span>Unit</span><input className="input" placeholder="bpm" value={form.unit} onChange={set('unit')} /></label>
              <label><span>Target (optional)</span><input className="input tabular-nums" type="number" inputMode="decimal" step="any" value={form.target} onChange={set('target')} /></label>
            </div>
            <label><span>How often</span>
              <SelectField value={form.frequency} onChange={set('frequency')}><option value="daily">Daily</option><option value="weekly">Weekly</option><option value="monthly">Monthly</option></SelectField>
            </label>
            {err && <p data-tone="bad" role="alert">{err}</p>}
            <button type="submit" className="btn-primary w-full" disabled={busy}>{busy ? 'Adding…' : 'Add'}</button>
          </form>
        </Modal>
      )}
    </div>
  );
}
