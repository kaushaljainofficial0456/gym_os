/** The supplements someone takes: add one, take one off. Ticking them is on
 *  the page. */
import { useState } from 'react';
import { api } from '../../../api.js';
import { Sheet, useConfirm } from '../../../components/UI.jsx';
import { Glyph, Wait } from '../../../components/nutrition/logger/glyphs.jsx';
import { Field } from './bits.jsx';

export default function SupplementsSheet({ open, clientId, list, onChanged, onClose }) {
  const [name, setName] = useState('');
  const [dose, setDose] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirm, confirmDialog] = useConfirm();
  const url = `/tracking/clients/${clientId}/supplements`;
  const act = async (work) => { setBusy(true); setError(''); try { await work(); onChanged(); return true; } catch (e) { setError(e.message || 'That did not save. Try again.'); return false; } finally { setBusy(false); } };
  const add = async (e) => {
    e.preventDefault();
    if (!name.trim()) { setError('Give it a name.'); return; }
    if (await act(() => api(url, { method: 'POST', body: JSON.stringify({ name: name.trim().slice(0, 60), dose: dose.trim().slice(0, 40) || undefined }) }))) { setName(''); setDose(''); }
  };
  const drop = async (s) => { if (await confirm({ title: `Take ${s.name} off your list?`, confirmLabel: 'Take off' })) act(() => api(`${url}/${s.id}`, { method: 'DELETE' })); };
  return (
    <>
      <Sheet open={open} onClose={onClose} title="Supplements">
        <div className="nt-sheet">
          {list.length > 0 && <ul className="nt-list">{list.map((s) => <li key={s.id}><div><span><b>{s.name}</b>{s.dose && <small>{s.dose}</small>}</span></div><button type="button" className="nt-pen" disabled={busy} onClick={() => drop(s)} aria-label={`Take ${s.name} off`}><Glyph name="close" size={16} /></button></li>)}</ul>}
          <form className="nt-form" onSubmit={add} noValidate>
            <div className="nt-form-for"><Field text label="Name" value={name} onChange={(v) => { setName(v); setError(''); }} placeholder="Creatine" maxLength={60} /><Field text label="Dose (optional)" value={dose} onChange={setDose} placeholder="5 g" maxLength={40} /></div>
            {error && <p data-tone="bad" role="alert">{error}</p>}
            <button type="submit" className="btn-primary btn-lg" disabled={busy}>{busy ? <Wait /> : 'Add'}</button>
          </form>
        </div>
      </Sheet>
      {confirmDialog}
    </>
  );
}
